// Chama o Claude com as instruções do agente e o histórico da conversa.
// Usa a API HTTP direto (sem o SDK) para o Worker ficar pequeno o bastante
// para ser publicado pelo conector do Cloudflare.

import { SYSTEM_PROMPT } from "./prompt.ts";
import type { ChatTurn } from "./history.ts";

export const FALLBACK_REPLY = "Desculpe, não consegui responder agora. Vou chamar uma pessoa da equipe para te ajudar.";

export interface AgentReply {
  text: string;
  refused: boolean;
}

interface MessagesResponse {
  stop_reason?: string;
  content?: { type: string; text?: string }[];
}

export async function askClaude(apiKey: string, model: string, turns: ChatTurn[], customerName?: string): Promise<AgentReply> {
  const system = customerName ? `${SYSTEM_PROMPT}\n\nO nome no perfil do cliente é: ${customerName}` : SYSTEM_PROMPT;

  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2026-10-21",
      // Se o modelo recusar por política, a API tenta de novo num modelo reserva na mesma chamada.
      "anthropic-beta": "server-side-fallback-2026-07-01",
    },
    body: JSON.stringify({
      model,
      max_tokens: 4000,
      // Conversa de atendimento: esforço baixo responde mais rápido e gasta menos.
      output_config: { effort: "low" },
      cache_control: { type: "ephemeral" },
      fallbacks: "default",
      system,
      messages: turns,
    }),
  });
  if (!res.ok) throw new Error(`Claude API ${res.status}: ${await res.text()}`);

  const data = (await res.json()) as MessagesResponse;
  if (data.stop_reason === "refusal") return { text: FALLBACK_REPLY, refused: true };
  const text = (data.content ?? [])
    .flatMap((block) => (block.type === "text" && block.text ? [block.text] : []))
    .join("\n")
    .trim();
  return { text: text || FALLBACK_REPLY, refused: !text };
}
