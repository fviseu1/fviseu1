// Portão de segurança: decide se uma mensagem recebida pode ser processada.
// Nada passa daqui sem estar numa lista de permitidos e, nos grupos, sem chamar a Vivi.

import type { Config } from "./config.ts";

export interface Incoming {
  chatId: string; // grupo (@g.us) ou conversa privada
  isGroup: boolean;
  senderNumber: string; // só dígitos; vazio se não deu para descobrir
  senderId?: string; // id estável de quem mandou (número ou LID), para lembrar quem é quem
  senderName?: string;
  text: string;
  fromMe: boolean;
  mentionsBot: boolean; // a Vivi foi marcada com @ ou alguém respondeu uma mensagem dela
  quotedText?: string; // texto da mensagem que a pessoa respondeu (citou), se houver
  quotedFromBot?: boolean;
}

export type Decision =
  | { action: "ignore"; reason: string }
  | { action: "simulate"; kind: "group" | "private" }
  | { action: "live"; kind: "group" | "private" };

/** "Vivi, ..." / "vivi ..." / "@Vivi ..." no começo da mensagem também chama a Vivi. */
export function callsBot(text: string, botName: string): boolean {
  const name = botName.toLowerCase();
  const t = text.trim().toLowerCase().replace(/^@/, "");
  return t === name || t.startsWith(name + " ") || t.startsWith(name + ",") || t.startsWith(name + ":") || t.startsWith(name + "!") || t.startsWith(name + "?");
}

/** Pedido claro de trade ou cotação ("compra 100k BRL de ONON", "vendo 50 NVDA", "quanto tá o dólar"), mesmo sem chamar a Vivi. */
export function looksLikeTrade(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (!t || t.length > 200) return false;
  return /^(compra|compre|comprar|compro|comprando|vende|venda|vender|vendo|vendendo|zera|zerar|zero|zerando|encerra|encerrar|shorta|shortar|shorto|short|long|buy|sell|cota|cote|cotar|cotação|cotacao)(?![\p{L}\d])/u.test(t)
    || /^quanto (t[aá]|est[aá]|vale|custa)(?![\p{L}\d])/u.test(t);
}

export function decide(cfg: Config, m: Incoming): Decision {
  if (m.fromMe) return { action: "ignore", reason: "from_me" };
  if (!m.text.trim()) return { action: "ignore", reason: "no_text" };
  if (cfg.mode === "live" && !cfg.anthropicApiKey) return { action: "ignore", reason: "missing_config" };
  if (m.isGroup) {
    if (!cfg.allowedGroups.has(m.chatId.toLowerCase())) return { action: "ignore", reason: "group_not_allowed" };
    if (!m.mentionsBot && !callsBot(m.text, cfg.botName)) return { action: "ignore", reason: "not_called" };
    return { action: cfg.mode, kind: "group" };
  }
  if (!m.senderNumber || !cfg.allowedSenders.has(m.senderNumber)) return { action: "ignore", reason: "sender_not_allowed" };
  return { action: cfg.mode, kind: "private" };
}

export const isOwner = (cfg: Config, number: string) => !!number && cfg.ownerNumbers.has(number);
