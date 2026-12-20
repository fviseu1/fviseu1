// Minimal MCP server over Streamable HTTP, stateless, JSON responses only.
// Claude: Settings > Connectors > Add custom connector > https://<app>/mcp/<key>
// ChatGPT: Settings > Connectors (developer mode) > same URL, no authentication.

import { ENTITIES } from "./entities";
import * as db from "./db";

const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, boolean>;
  run: (d1: D1Database, args: Record<string, any>, source: string) => Promise<unknown>;
}

const jsonType = { text: "string", date: "string", number: "number", bool: "boolean", id: "integer" } as const;
const types = Object.keys(ENTITIES);

function buildTools(): Tool[] {
  const tools: Tool[] = [];
  for (const [type, e] of Object.entries(ENTITIES)) {
    tools.push({
      name: `add_${type}`,
      description: `Add a ${type} (${e.label}). ${e.desc}`,
      inputSchema: {
        type: "object",
        properties: Object.fromEntries(
          Object.entries(e.fields).map(([n, f]) => [n, { type: jsonType[f.type], description: f.desc }]),
        ),
        required: Object.entries(e.fields).filter(([, f]) => f.required).map(([n]) => n),
      },
      run: async (d1, args, source) => db.create(d1, type, args, source),
    });
  }
  tools.push(
    {
      name: "list",
      annotations: { readOnlyHint: true },
      description:
        "List or search items of one type. Dates filter on the type's main date (event start, expense date, trip start_date...).",
      inputSchema: {
        type: "object",
        properties: {
          type: { type: "string", enum: types },
          q: { type: "string", description: "Text search" },
          from: { type: "string", description: "YYYY-MM-DD" },
          to: { type: "string", description: "YYYY-MM-DD" },
          filters: { type: "object", description: "Exact matches, e.g. {\"trip_id\": 3} or {\"done\": 0}" },
          limit: { type: "integer" },
        },
        required: ["type"],
      },
      run: async (d1, a) => db.list(d1, a.type, a),
    },
    {
      name: "update",
      description: "Change fields of an existing item by id. Use done=1 to close a topic, bought=1 to tick a shopping item.",
      inputSchema: {
        type: "object",
        properties: {
          type: { type: "string", enum: types },
          id: { type: "integer" },
          fields: { type: "object", description: "Only the fields to change" },
        },
        required: ["type", "id", "fields"],
      },
      run: async (d1, a) => db.update(d1, a.type, a.id, a.fields ?? {}),
    },
    {
      name: "delete",
      description: "Delete an item by id. Confirm with the user first.",
      inputSchema: {
        type: "object",
        properties: { type: { type: "string", enum: types }, id: { type: "integer" } },
        required: ["type", "id"],
      },
      run: async (d1, a) => db.remove(d1, a.type, a.id),
    },
    {
      name: "summary",
      annotations: { readOnlyHint: true },
      description:
        "Overview: events in the next N days, upcoming birthdays, open topics, this month's spending, current trips. Use for 'what's going on', briefings.",
      inputSchema: { type: "object", properties: { days: { type: "integer", description: "Default 7" } } },
      run: async (d1, a) => db.summary(d1, a.days ?? 7),
    },
  );
  return tools;
}

const TOOLS = buildTools();

type RpcMsg = { jsonrpc: "2.0"; id?: string | number | null; method?: string; params?: any };

async function handleOne(msg: RpcMsg, d1: D1Database, source: string) {
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id: msg.id, result });
  const err = (code: number, message: string) => ({ jsonrpc: "2.0", id: msg.id ?? null, error: { code, message } });

  switch (msg.method) {
    case "initialize": {
      const asked = msg.params?.protocolVersion;
      return ok({
        protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "vizionapp", version: "0.1.0" },
        instructions:
          "The owner's personal life database (calendar, birthdays, topics to talk about, expenses, trips, shopping list, to-dos, daily recovery/strain/sleep). Dates are São Paulo local time. Amounts default to BRL. Add items when asked; use summary for overviews.",
      });
    }
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: TOOLS.map(({ run, ...t }) => t) });
    case "tools/call": {
      const tool = TOOLS.find((t) => t.name === msg.params?.name);
      if (!tool) return err(-32602, `unknown tool ${msg.params?.name}`);
      try {
        const out = await tool.run(d1, msg.params?.arguments ?? {}, source);
        return ok({ content: [{ type: "text", text: JSON.stringify(out) }] });
      } catch (e) {
        await db.logFeedback(d1, source, "error", (e as Error).message, `MCP ${tool.name} ${JSON.stringify(msg.params?.arguments ?? {})}`);
        return ok({ content: [{ type: "text", text: `Erro: ${(e as Error).message}. (Registrado para o Claude corrigir; se faltar algo, use add_feedback.)` }], isError: true });
      }
    }
    default:
      if (msg.id === undefined) return null; // notification
      return err(-32601, `method not found: ${msg.method}`);
  }
}

export async function handleMcp(req: Request, d1: D1Database, source: string): Promise<Response> {
  if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405, headers: { Allow: "POST" } });
  let body: RpcMsg | RpcMsg[];
  try {
    body = await req.json();
  } catch {
    return Response.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }, { status: 400 });
  }
  const batch = Array.isArray(body);
  const replies = (await Promise.all(((batch ? body : [body]) as RpcMsg[]).map((m) => handleOne(m as RpcMsg, d1, source)))).filter(Boolean);
  if (!replies.length) return new Response(null, { status: 202 });
  return Response.json(batch ? replies : replies[0]);
}
