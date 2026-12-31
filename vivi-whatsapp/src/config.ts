// Configuração lida das variáveis de ambiente. Nada de senha neste arquivo.

import { parseParticipants, type Participant } from "./league.ts";
import { currentSeason, type Season } from "./season.ts";

export type Mode = "simulate" | "live";

export interface Config {
  mode: Mode;
  botName: string; // nome que ativa a Vivi no começo da mensagem ("Vivi, ...")
  phoneNumber: string; // número da Vivi, só dígitos com DDI, para o código de pareamento
  ownerNumbers: Set<string>; // quem pode pedir para a Vivi mandar mensagem a outros números
  allowedSenders: Set<string>; // quem pode falar com a Vivi no privado
  instinctNumbers: Set<string>; // número (ou LID) do Instinct: pede envios sem aprovação; vazio desliga o canal
  privateChats: boolean; // conversa e envio no privado; desligado por padrão, porque o WhatsApp derruba o aparelho conectado
  allowedGroups: Set<string>; // ids dos grupos onde a Vivi responde (terminam em @g.us)
  anthropicApiKey: string;
  claudeModel: string;
  dataDir: string;
  sendApiToken: string; // token do endpoint HTTP de envio (para o Instinct); vazio desliga
  port: number;
  maxOutboundPerDay: number; // teto de mensagens para números novos por dia
  participants: Participant[]; // participantes da liga de paper trading
  tradingGroup: string; // id do grupo da liga (VEFT Investing), onde saem as rotinas
  season: Season; // temporada atual da liga (2027: dólar, caixa rende T-bill)
  initialCash: number; // caixa inicial de cada participante, na moeda da temporada
  publicUrl: string; // endereço público do serviço (para o link do dashboard)
}

const list = (v: string | undefined, normalize: (s: string) => string) =>
  new Set((v ?? "").split(",").map((s) => normalize(s.trim())).filter(Boolean));
export const digits = (s: string) => s.replace(/\D/g, "");

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  return {
    mode: env.AGENT_MODE?.trim() === "live" ? "live" : "simulate",
    botName: (env.BOT_NAME ?? "Vivi").trim(),
    phoneNumber: digits(env.VIVI_PHONE_NUMBER ?? ""),
    ownerNumbers: list(env.OWNER_NUMBERS, digits),
    allowedSenders: list(env.ALLOWED_SENDERS, digits),
    instinctNumbers: list(env.INSTINCT_NUMBERS, digits),
    privateChats: env.PRIVATE_CHATS?.trim() === "on",
    allowedGroups: list(env.ALLOWED_GROUPS, (s) => s.toLowerCase()),
    anthropicApiKey: env.ANTHROPIC_API_KEY ?? "",
    claudeModel: env.CLAUDE_MODEL?.trim() || "claude-haiku-5-5",
    dataDir: env.DATA_DIR?.trim() || "./data",
    sendApiToken: env.SEND_API_TOKEN ?? "",
    port: Number(env.PORT) || 8080,
    maxOutboundPerDay: Number(env.MAX_OUTBOUND_PER_DAY) || 20,
    participants: parseParticipants(env.PARTICIPANTS ?? "Felipe Viseu;Ed Safdie|Edmond Safdie|Edmond;Felipe Rosset;Tom Barbosa|Antonio Barbosa|Antonio"),
    tradingGroup: (env.TRADING_GROUP ?? "").trim().toLowerCase(),
    season: currentSeason(env),
    initialCash: currentSeason(env).initialCash,
    publicUrl: (env.PUBLIC_URL ?? (env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : "")).replace(/\/$/, ""),
  };
}
