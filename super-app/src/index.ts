import { ENTITIES } from "./entities";
import * as db from "./db";
import { handleMcp } from "./mcp";
import { buildIcs } from "./ics";
import { serveStatic } from "./static";

export interface Env {
  DB: D1Database;
  /** "me:<key>,instant:<key>,muse:<key>" — one key per AI, so each can be revoked alone. */
  KEYS: string;
}

/** Returns the key's name (used as `source` on every row), or null. */
function who(env: Env, key: string | null): string | null {
  if (!key || key.length < 16) return null;
  for (const pair of (env.KEYS ?? "").split(",")) {
    const i = pair.indexOf(":");
    if (i > 0 && pair.slice(i + 1).trim() === key) return pair.slice(0, i).trim();
  }
  return null;
}

function keyFrom(req: Request, url: URL): string | null {
  const auth = req.headers.get("Authorization");
  if (auth?.startsWith("Bearer ")) return auth.slice(7).trim();
  return url.searchParams.get("key");
}

const RESERVED = new Set(["key", "q", "from", "to", "limit"]);

function paramsObject(url: URL): Record<string, string> {
  const o: Record<string, string> = {};
  for (const [k, v] of url.searchParams) if (k !== "key") o[k] = v;
  return o;
}

async function bodyOrParams(req: Request, url: URL): Promise<Record<string, unknown>> {
  if (req.method === "GET") return paramsObject(url);
  const ct = req.headers.get("Content-Type") ?? "";
  if (ct.includes("json")) return { ...paramsObject(url), ...((await req.json()) as object) };
  if (ct.includes("form")) return { ...paramsObject(url), ...Object.fromEntries(await req.formData()) };
  return paramsObject(url);
}

function describe(type: string, row: Record<string, unknown>): string {
  const e = ENTITIES[type];
  const main = ["title", "name", "description", "text"].find((f) => f in e.fields);
  return `${e.label} #${row.id}${main ? `: ${row[main]}` : ""}`;
}

function help(origin: string): string {
  const lines = [
    "VizionApp: como adicionar coisas por link.",
    "Troque SUA_CHAVE pela chave que você recebeu. Valores com espaço: use %20 ou +.",
    "Datas: YYYY-MM-DD ou YYYY-MM-DDTHH:MM (horário de São Paulo). Valores com ponto decimal.",
    "",
  ];
  for (const [type, e] of Object.entries(ENTITIES)) {
    const req = Object.entries(e.fields).filter(([, f]) => f.required).map(([n]) => `${n}=...`);
    lines.push(`${e.label} (${e.desc})`);
    lines.push(`  ${origin}/api/add/${type}?key=SUA_CHAVE&${req.join("&")}`);
    lines.push(`  campos: ${Object.entries(e.fields).map(([n, f]) => `${n}${f.required ? "*" : ""} (${f.desc})`).join("; ")}`);
    lines.push("");
  }
  lines.push(
    "Exemplos:",
    `  ${origin}/api/add/expense?key=SUA_CHAVE&amount=42.90&description=Almoço&category=restaurant`,
    `  ${origin}/api/add/person?key=SUA_CHAVE&name=Ana&birthday=03-12`,
    `  ${origin}/api/add/event?key=SUA_CHAVE&title=Jantar%20Fasano&start=2026-12-20T20:30&location=Fasano`,
    `  ${origin}/api/add/topic?key=SUA_CHAVE&text=Falar%20do%20aluguel&person=Pai`,
    `  ${origin}/api/add/shopping?key=SUA_CHAVE&item=Azeite&list=mercado&qty=2`,
    "",
    "Ler:",
    `  Resumo da semana: ${origin}/api/summary?key=SUA_CHAVE`,
    `  Listar/buscar: ${origin}/api/expense?key=SUA_CHAVE&from=2026-12-01&q=uber`,
    `  Alterar: ${origin}/api/update/topic/7?key=SUA_CHAVE&done=1`,
    `  Marcar compra como comprada: ${origin}/api/update/shopping/3?key=SUA_CHAVE&bought=1`,
  );
  return lines.join("\n");
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data, null, 1), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });

async function api(req: Request, env: Env, url: URL, source: string): Promise<Response> {
  const parts = url.pathname.split("/").filter(Boolean).slice(1); // drop "api"
  const [a, b, c] = parts;

  if (a === "help") return new Response(help(url.origin), { headers: { "Content-Type": "text/plain; charset=utf-8" } });
  if (a === "me") return json({ source });
  if (a === "schema") return json(ENTITIES);
  if (a === "summary") return json(await db.summary(env.DB, Number(url.searchParams.get("days")) || 7));

  // Link-friendly writes: /api/add/<type>?...  and /api/update/<type>/<id>?...
  if (a === "add" && b) {
    const { row, duplicate } = await db.create(env.DB, b, await bodyOrParams(req, url), source);
    const r = row as Record<string, unknown>;
    return json({ ok: true, duplicate, message: (duplicate ? "Já estava adicionado: " : "Adicionado: ") + describe(b, r), item: r });
  }
  if (a === "update" && b && c) {
    const row = await db.update(env.DB, b, Number(c), await bodyOrParams(req, url));
    return json({ ok: true, message: "Atualizado: " + describe(b, row), item: row });
  }

  // REST: /api/<type> and /api/<type>/<id>
  if (a && a in ENTITIES) {
    if (!b) {
      if (req.method === "GET") {
        const p = paramsObject(url);
        const filters = Object.fromEntries(Object.entries(p).filter(([k]) => !RESERVED.has(k)));
        return json(await db.list(env.DB, a, { q: p.q, from: p.from, to: p.to, limit: Number(p.limit), filters }));
      }
      if (req.method === "POST") {
        const { row, duplicate } = await db.create(env.DB, a, await bodyOrParams(req, url), source);
        return json({ ok: true, duplicate, item: row }, duplicate ? 200 : 201);
      }
    } else {
      const id = Number(b);
      if (req.method === "PATCH" || req.method === "PUT")
        return json({ ok: true, item: await db.update(env.DB, a, id, await bodyOrParams(req, url)) });
      if (req.method === "DELETE") return json({ ok: true, deleted: await db.remove(env.DB, a, id) });
    }
  }
  return json({ ok: false, error: "rota não encontrada; veja /api/help" }, 404);
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;

    try {
      if (path.startsWith("/mcp/")) {
        const source = who(env, path.split("/")[2] ?? null);
        if (!source) return new Response("Unauthorized", { status: 401 });
        return await handleMcp(req, env.DB, source);
      }

      if (path === "/calendar.ics") {
        if (!who(env, url.searchParams.get("key"))) return new Response("Unauthorized", { status: 401 });
        const [events, people, trips, tripItems] = await Promise.all(
          ["events", "people", "trips", "trip_items"].map(
            async (t) => (await env.DB.prepare(`SELECT * FROM ${t}`).all()).results,
          ),
        );
        return new Response(buildIcs({ events, people, trips, tripItems }), {
          headers: { "Content-Type": "text/calendar; charset=utf-8", "Cache-Control": "no-store" },
        });
      }

      if (path.startsWith("/api/")) {
        if (path === "/api/help") return api(req, env, url, "anon");
        const source = who(env, keyFrom(req, url));
        if (!source) return json({ ok: false, error: "chave inválida ou ausente (?key=...)" }, 401);
        return await api(req, env, url, source);
      }
    } catch (e) {
      return json({ ok: false, error: (e as Error).message }, 400);
    }

    return serveStatic(path);
  },
} satisfies ExportedHandler<Env>;
