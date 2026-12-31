// Converte uma mensagem do WhatsApp (formato do Baileys) no formato simples do portão.

import { normalizeMessageContent, proto } from "baileys";
import type { Incoming } from "./gate.ts";

const userPart = (jid?: string | null) => (jid ? jid.split("@")[0].split(":")[0] : "");
const isPn = (jid?: string | null) => !!jid && jid.endsWith("@s.whatsapp.net");

export interface BotIds {
  pn: string; // número da Vivi, só dígitos
  lid: string; // id interno (LID) da Vivi, só a parte antes do @
}

function quotedText(q: any): string {
  if (!q) return "";
  const inner = q.ephemeralMessage?.message ?? q.viewOnceMessage?.message ?? q;
  return (inner.conversation ?? inner.extendedTextMessage?.text ?? inner.imageMessage?.caption ?? inner.videoMessage?.caption ?? "").trim();
}

export function extractIncoming(msg: proto.IWebMessageInfo & { key: any }, bot: BotIds): Incoming | null {
  const key = msg.key ?? {};
  const chatId: string = key.remoteJid ?? "";
  if (!chatId || chatId === "status@broadcast" || chatId.endsWith("@newsletter")) return null;
  const isGroup = chatId.endsWith("@g.us");
  // Tira os envelopes (mensagem temporária, visualização única, documento com legenda...).
  const inner: proto.IMessage = normalizeMessageContent(msg.message) ?? {};
  const tpl = inner.templateMessage?.hydratedTemplate ?? inner.templateMessage?.hydratedFourRowTemplate;
  const text = inner.conversation ?? inner.extendedTextMessage?.text ?? inner.imageMessage?.caption ?? inner.videoMessage?.caption
    // formatos de conta comercial (botões, modelos e listas)
    ?? inner.documentMessage?.caption ?? inner.interactiveMessage?.body?.text ?? inner.templateMessage?.interactiveMessageTemplate?.body?.text ?? inner.buttonsMessage?.contentText
    ?? tpl?.hydratedContentText ?? inner.listMessage?.description ?? "";
  const media = text ? "" : inner.audioMessage ? "áudio" : inner.imageMessage ? "imagem" : inner.videoMessage ? "vídeo" : inner.documentMessage ? "documento" : inner.locationMessage ? "localização" : inner.contactMessage ? "contato" : "";
  const ctx = inner.extendedTextMessage?.contextInfo ?? inner.imageMessage?.contextInfo ?? undefined;

  // Quem mandou: em grupos vem em participant; o número real pode vir em participantAlt quando o WhatsApp usa LID.
  const senderJid: string = isGroup ? key.participant ?? "" : chatId;
  const senderAlt: string = isGroup ? key.participantAlt ?? "" : key.remoteJidAlt ?? "";
  const senderNumber = isPn(senderJid) ? userPart(senderJid) : isPn(senderAlt) ? userPart(senderAlt) : "";

  const botUsers = new Set([bot.pn, bot.lid].filter(Boolean));
  const mentioned = (ctx?.mentionedJid ?? []).some((j) => botUsers.has(userPart(j)));
  const repliedToBot = !!ctx?.participant && botUsers.has(userPart(ctx.participant));

  return {
    chatId,
    isGroup,
    senderNumber,
    senderId: senderNumber || userPart(senderJid),
    senderName: msg.pushName ?? undefined,
    text,
    ...(media ? { media } : {}),
    fromMe: !!key.fromMe,
    mentionsBot: mentioned || repliedToBot,
    ...(quotedText(ctx?.quotedMessage) ? { quotedText: quotedText(ctx?.quotedMessage), quotedFromBot: repliedToBot } : {}),
  };
}

/** Formato da mensagem para o log, sem conteúdo: ajuda a entender por que veio sem texto. */
export function messageKind(msg: proto.IWebMessageInfo): string {
  const kinds = Object.entries(normalizeMessageContent(msg.message) ?? {}).filter(([k, v]) => v != null && k !== "messageContextInfo").map(([k]) => k);
  return kinds.join("+") || (msg.messageStubType != null ? `sem conteúdo, código ${msg.messageStubType}` : "vazia");
}

/** Troca "@<id da Vivi>" no texto pelo nome dela, para o Claude entender. */
export function cleanMentions(text: string, bot: BotIds, botName: string): string {
  let t = text;
  for (const id of [bot.pn, bot.lid].filter(Boolean)) t = t.split(`@${id}`).join(`@${botName}`);
  return t;
}

/** Guarda a mensagem recebida como texto, com o que o portão precisa (inclusive o número alternativo), e a recupera. */
export const packMessage = (raw: any): string =>
  JSON.stringify({ key: { ...raw.key }, pushName: raw.pushName, verifiedBizName: raw.verifiedBizName, message: raw.message ? Buffer.from(proto.Message.encode(raw.message).finish()).toString("base64") : null });
export const unpackMessage = (data: string): any => {
  const o = JSON.parse(data);
  return { ...o, message: o.message ? proto.Message.decode(Buffer.from(o.message, "base64")) : null };
};
