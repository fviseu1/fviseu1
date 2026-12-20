// Worker do agente de WhatsApp: recebe o webhook da Meta, responde com o Claude.

import { askClaude, FALLBACK_REPLY } from "./agent.ts";
import { addMessage, isHandedOff, markSeen, recentMessages, setHandoff } from "./db.ts";
import { extractHandoff, toTurns } from "./history.ts";
import { allowedSenders, decide, modeOf } from "./gate.ts";
import { HANDOFF_MARKER } from "./prompt.ts";
import { markReadWithTyping, parseIncoming, parseStatuses, sendText, verifySignature, type IncomingMessage, type WhatsAppConfig } from "./whatsapp.ts";

export interface Env {
  DB: D1Database;
  GRAPH_API_VERSION: string;
  CLAUDE_MODEL: string;
  HISTORY_LIMIT: string;
  WHATSAPP_TOKEN: string;
  WHATSAPP_PHONE_ID: string;
  WHATSAPP_APP_SECRET: string;
  WEBHOOK_VERIFY_TOKEN: string;
  ANTHROPIC_API_KEY: string;
  OWNER_WHATSAPP?: string;
  AGENT_MODE?: string; // "simulate" (padrão) ou "live"
  ALLOWED_SENDERS?: string; // números permitidos, só dígitos com DDI, separados por vírgula
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== "/webhook") return new Response("WhatsApp agent online", { status: 200 });

    // 1. Verificação do webhook: a Meta chama uma vez quando você salva a URL no painel.
    if (request.method === "GET") {
      const ok = url.searchParams.get("hub.mode") === "subscribe" && url.searchParams.get("hub.verify_token") === env.WEBHOOK_VERIFY_TOKEN;
      return ok ? new Response(url.searchParams.get("hub.challenge") ?? "", { status: 200 }) : new Response("Forbidden", { status: 403 });
    }

    if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });

    // 2. Mensagens: só aceita o que veio assinado pela Meta.
    const raw = await request.text();
    if (!env.WHATSAPP_APP_SECRET || !(await verifySignature(raw, request.headers.get("x-hub-signature-256"), env.WHATSAPP_APP_SECRET))) {
      return new Response("Invalid signature", { status: 401 });
    }

    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch {
      return new Response("Bad JSON", { status: 400 });
    }

    // Avisos de entrega vão para os logs sem números nem conteúdo: só o status e o código de erro da Meta.
    for (const st of parseStatuses(payload)) {
      console.log("whatsapp status", st.status, st.errors.map((e) => `${e.code} ${e.title ?? ""}`.trim()).join("; "));
    }

    // Cada mensagem passa pelo portão (gate.ts) antes de qualquer gravação, chamada ou envio.
    for (const msg of parseIncoming(payload)) {
      const decision = decide(env, msg);
      if (decision.action === "ignore") {
        console.log("ignored", decision.reason);
      } else if (decision.action === "simulate") {
        // Simulação: assinatura e roteamento conferidos. Nada é gravado, chamado ou enviado.
        console.log("simulate ok", msg.type);
      } else {
        ctx.waitUntil(handleMessage(env, msg));
      }
    }
    // Responde 200 na hora; a Meta reenvia se demorar.
    return new Response("OK", { status: 200 });
  },
};

// Só é chamada no modo "live", depois do portão.
async function handleMessage(env: Env, msg: IncomingMessage): Promise<void> {
  if (modeOf(env) !== "live") return;
  const wa: WhatsAppConfig = { token: env.WHATSAPP_TOKEN, phoneNumberId: env.WHATSAPP_PHONE_ID, apiVersion: env.GRAPH_API_VERSION };
  try {
    if (!(await markSeen(env.DB, msg.id))) return; // mensagem repetida

    // Comandos do dono: "/retomar 5511999999999" devolve a conversa para o agente.
    if (env.OWNER_WHATSAPP && msg.from === env.OWNER_WHATSAPP && msg.text?.startsWith("/retomar")) {
      const target = msg.text.replace("/retomar", "").replace(/\D/g, "");
      if (target) await setHandoff(env.DB, target, false);
      await sendText(wa, msg.from, target ? `O agente voltou a responder ${target}.` : "Use: /retomar 5511999999999");
      return;
    }

    if (!msg.text) {
      await sendText(wa, msg.from, "Por enquanto eu só consigo ler mensagens de texto. Pode me escrever?");
      return;
    }

    await addMessage(env.DB, msg.from, "user", msg.text);
    if (await isHandedOff(env.DB, msg.from)) return; // uma pessoa da equipe está cuidando

    await markReadWithTyping(wa, msg.id).catch((e) => console.warn("typing indicator", e));

    const history = await recentMessages(env.DB, msg.from, Number(env.HISTORY_LIMIT) || 20);
    const reply = await askClaude(env.ANTHROPIC_API_KEY, env.CLAUDE_MODEL, toTurns(history), msg.name);
    const { text, handoff } = extractHandoff(reply.text, HANDOFF_MARKER);

    await sendText(wa, msg.from, text);
    await addMessage(env.DB, msg.from, "assistant", text);

    if (handoff || reply.refused) await handOff(env, wa, msg);
  } catch (err) {
    console.error("handleMessage", err instanceof Error ? err.message.slice(0, 300) : "unknown error");
    await sendText(wa, msg.from, FALLBACK_REPLY).catch(() => {});
  }
}

async function handOff(env: Env, wa: WhatsAppConfig, msg: IncomingMessage): Promise<void> {
  await setHandoff(env.DB, msg.from, true);
  // O aviso só vai para o dono se ele também estiver na lista de permitidos.
  if (!env.OWNER_WHATSAPP || !allowedSenders(env).has(env.OWNER_WHATSAPP)) return;
  // Só chega se você tiver mandado mensagem para o número do agente nas últimas 24h.
  const who = msg.name ? `${msg.name} (${msg.from})` : msg.from;
  await sendText(wa, env.OWNER_WHATSAPP, `Atendimento humano pedido por ${who}.\nÚltima mensagem: "${msg.text ?? ""}"\nPara devolver ao agente: /retomar ${msg.from}`).catch((e) =>
    console.warn("owner notify", e),
  );
}
