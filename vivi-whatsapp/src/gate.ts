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
  media?: string; // tipo do anexo, quando a mensagem veio sem texto ("áudio", "imagem"...)
  fromMe: boolean;
  mentionsBot: boolean; // a Vivi foi marcada com @ ou alguém respondeu uma mensagem dela
  quotedText?: string; // texto da mensagem que a pessoa respondeu (citou), se houver
  quotedFromBot?: boolean;
}

/** Conversa de mercado no grupo da liga que pode valer um comentário da Vivi mesmo sem chamarem: pergunta ou assunto de mercado. */
export function marketChatter(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (t.length < 12) return false;
  return /\?\s*$/.test(t) || /(?<![\p{L}\d])(bolsa|a[cç][aãoõ]o|a[cç][oõ]es|d[oó]lar|s&p|nasdaq|ibov|bitcoin|btc|fed|juros|treasury|t-bill|balan[cç]o|earnings|resultado|comprei|vendi|carteira|stop|ranking|liga|trade|short|call|put|op[cç][aã]o|etf|cripto|tarifa|infla[cç][aã]o|payroll|cpi)(?![\p{L}\d])/u.test(t);
}

/** group/private: conversa normal; instinct: pedido do Instinct; contact: resposta de quem a Vivi procurou a pedido dele; open: qualquer outra pessoa no privado. */
export type Kind = "group" | "private" | "instinct" | "contact" | "open";
export type Decision = { action: "ignore"; reason: string } | { action: "simulate"; kind: Kind } | { action: "live"; kind: Kind };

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

/** Parece vir do Instinct: tem "PEDIDO PARA VIVI" no texto ou o perfil se chama Instinct. Serve só para o log dizer qual número liberar; não libera ninguém. O perfil "Instinct Sign-in" (códigos de acesso) fica de fora. */
export const seemsInstinct = (text: string, name = "") => /pedido\s+para\s+(a\s+)?vivi(?![\p{L}\d])/iu.test(text) || /^\s*instinct\s*$/i.test(name);

/** Mensagem privada vinda do Instinct (pelo número ou pelo LID). */
export const isInstinct = (cfg: Config, m: Incoming) =>
  !m.isGroup && ((!!m.senderNumber && cfg.instinctNumbers.has(m.senderNumber)) || (!!m.senderId && cfg.instinctNumbers.has(m.senderId)));

/** hasTask: existe um pedido em aberto (do Instinct ou do Felipe) com esse contato. */
export function decide(cfg: Config, m: Incoming, hasTask = false): Decision {
  if (m.fromMe) return { action: "ignore", reason: "from_me" };
  if (!m.isGroup && !cfg.privateChats) return { action: "ignore", reason: "private_off" };
  const contact = hasTask && !m.isGroup;
  const known = !!m.senderNumber && cfg.allowedSenders.has(m.senderNumber);
  const open = cfg.openPrivate && !m.isGroup && !known && !isInstinct(cfg, m) && /@(s\.whatsapp\.net|lid)$/.test(m.chatId);
  if (!m.text.trim() && !((contact || open) && m.media)) return { action: "ignore", reason: "no_text" };
  if (cfg.mode === "live" && !cfg.anthropicApiKey) return { action: "ignore", reason: "missing_config" };
  if (m.isGroup) {
    if (!cfg.allowedGroups.has(m.chatId.toLowerCase())) return { action: "ignore", reason: "group_not_allowed" };
    if (!m.mentionsBot && !callsBot(m.text, cfg.botName)) return { action: "ignore", reason: "not_called" };
    return { action: cfg.mode, kind: "group" };
  }
  if (isInstinct(cfg, m)) return { action: cfg.mode, kind: "instinct" };
  // Quem já fala com a Vivi (o Felipe) também pode ser o contato de um pedido; "Vivi, ..." continua sendo conversa normal.
  if (contact && !(known && callsBot(m.text, cfg.botName))) return { action: cfg.mode, kind: "contact" };
  // Quem se passa pelo Instinct não é atendido: ou é o número novo dele (o log avisa), ou é golpe.
  if (open && !seemsInstinct(m.text, m.senderName)) return { action: cfg.mode, kind: "open" };
  if (!known) return { action: "ignore", reason: "sender_not_allowed" };
  return { action: cfg.mode, kind: "private" };
}

export const isOwner = (cfg: Config, number: string) => !!number && cfg.ownerNumbers.has(number);
