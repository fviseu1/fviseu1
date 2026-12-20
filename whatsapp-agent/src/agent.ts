// Chama o Claude com as instruções do agente e o histórico da conversa.

import Anthropic from "@anthropic-ai/sdk";
import { SYSTEM_PROMPT } from "./prompt.ts";
import type { ChatTurn } from "./history.ts";

export const FALLBACK_REPLY = "Desculpe, não consegui responder agora. Vou chamar uma pessoa da equipe para te ajudar.";

export interface AgentReply {
  text: string;
  refused: boolean;
}

export async function askClaude(apiKey: string, model: string, turns: ChatTurn[], customerName?: string): Promise<AgentReply> {
  const client = new Anthropic({ apiKey });
  const system = customerName ? `${SYSTEM_PROMPT}\n\nO nome no perfil do cliente é: ${customerName}` : SYSTEM_PROMPT;

  const response = await client.beta.messages.create({
    model,
    max_tokens: 4000,
    // Conversa de atendimento: esforço baixo responde mais rápido e gasta menos.
    output_config: { effort: "low" },
    cache_control: { type: "ephemeral" },
    // Se o modelo recusar por política, a API tenta de novo num modelo reserva na mesma chamada.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    system,
    messages: turns,
  });

  if (response.stop_reason === "refusal") return { text: FALLBACK_REPLY, refused: true };
  const text = response.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("\n")
    .trim();
  return { text: text || FALLBACK_REPLY, refused: !text };
}
