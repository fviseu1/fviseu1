// Monta o histórico no formato que a API do Claude aceita.

import type { StoredMessage } from "./db.ts";

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

/**
 * Junta mensagens seguidas do mesmo lado (o cliente costuma mandar várias em sequência)
 * e garante que a conversa começa pelo cliente.
 */
export function toTurns(history: StoredMessage[]): ChatTurn[] {
  const turns: ChatTurn[] = [];
  for (const m of history) {
    const last = turns.at(-1);
    if (last && last.role === m.role) last.content += "\n" + m.content;
    else turns.push({ role: m.role, content: m.content });
  }
  while (turns.length && turns[0].role !== "user") turns.shift();
  return turns;
}

/** Tira o marcador de atendimento humano da resposta e diz se ele estava lá. */
export function extractHandoff(reply: string, marker: string): { text: string; handoff: boolean } {
  if (!reply.includes(marker)) return { text: reply.trim(), handoff: false };
  return { text: reply.split(marker).join("").trim(), handoff: true };
}
