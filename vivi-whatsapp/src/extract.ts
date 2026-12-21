// Converte uma mensagem do WhatsApp (formato do Baileys) no formato simples do portão.

import type { proto } from "baileys";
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
  const m = msg.message ?? {};
  const inner = m.ephemeralMessage?.message ?? m.viewOnceMessage?.message ?? m;
  const text = inner.conversation ?? inner.extendedTextMessage?.text ?? inner.imageMessage?.caption ?? inner.videoMessage?.caption
    // formatos de conta comercial (botões, modelos e listas)
    ?? inner.documentWithCaptionMessage?.message?.documentMessage?.caption ?? inner.interactiveMessage?.body?.text ?? inner.buttonsMessage?.contentText
    ?? inner.templateMessage?.hydratedTemplate?.hydratedContentText ?? inner.listMessage?.description ?? "";
  const media = text ? "" : inner.audioMessage ? "áudio" : inner.imageMessage ? "imagem" : inner.videoMessage ? "vídeo" : inner.documentMessage || inner.documentWithCaptionMessage ? "documento" : inner.locationMessage ? "localização" : inner.contactMessage ? "contato" : "";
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

/** Troca "@<id da Vivi>" no texto pelo nome dela, para o Claude entender. */
export function cleanMentions(text: string, bot: BotIds, botName: string): string {
  let t = text;
  for (const id of [bot.pn, bot.lid].filter(Boolean)) t = t.split(`@${id}`).join(`@${botName}`);
  return t;
}
