// Configuração lida das variáveis de ambiente. Nada de senha neste arquivo.

import { parseParticipants, type Participant } from "./league.ts";
import { currentSeason, type Season } from "./season.ts";

export type Mode = "simulate" | "live";

/** Pessoa liberada no privado que não é da liga (ex.: Camila): conversa própria, sem acesso às carteiras. */
export interface Person {
  name: string;
  number: string; // como foi escrito em PEOPLE, só dígitos
}

export interface Config {
  mode: Mode;
  botName: string; // nome que ativa a Vivi no começo da mensagem ("Vivi, ...")
  phoneNumber: string; // número da Vivi, só dígitos com DDI, para o código de pareamento
  ownerNumbers: Set<string>; // quem pode pedir para a Vivi mandar mensagem a outros números
  allowedSenders: Set<string>; // quem pode falar com a Vivi no privado
  people: Map<string, Person>; // número -> pessoa liberada em PEOPLE; já incluídas em allowedSenders
  instinctNumbers: Set<string>; // número (ou LID) do Instinct: pede envios sem aprovação; vazio desliga o canal
  privateChats: boolean; // conversa e envio no privado; desligado por padrão, porque o WhatsApp derruba o aparelho conectado
  newContacts: boolean; // NEW_CONTACTS=on: pode escrever a quem nunca escreveu para ela; é o que faz o WhatsApp removê-la
  openPrivate: boolean; // PRIVATE_CHATS=all: responde a qualquer pessoa no privado, com atendimento restrito (open.ts)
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

/** O WhatsApp entrega alguns celulares brasileiros sem o nono dígito: aceita as duas formas. */
export function brVariants(number: string): string[] {
  if (/^55\d{2}9\d{8}$/.test(number)) return [number, number.slice(0, 4) + number.slice(5)];
  if (/^55\d{2}[6-9]\d{7}$/.test(number)) return [number, `${number.slice(0, 4)}9${number.slice(4)}`];
  return [number];
}

/** "Camila=5511999998888;Gustavo=5511777776666" */
export function parsePeople(v: string | undefined): Map<string, Person> {
  const people = new Map<string, Person>();
  for (const item of (v ?? "").split(";")) {
    const [name, raw] = item.split("=").map((s) => s.trim());
    const number = digits(raw ?? "");
    if (!name || number.length < 10) continue;
    for (const n of brVariants(number)) people.set(n, { name, number });
  }
  return people;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const people = parsePeople(env.PEOPLE);
  return {
    mode: env.AGENT_MODE?.trim() === "live" ? "live" : "simulate",
    botName: (env.BOT_NAME ?? "Vivi").trim(),
    phoneNumber: digits(env.VIVI_PHONE_NUMBER ?? ""),
    ownerNumbers: list(env.OWNER_NUMBERS, digits),
    allowedSenders: new Set([...list(env.ALLOWED_SENDERS, digits), ...people.keys()]),
    people,
    instinctNumbers: list(env.INSTINCT_NUMBERS, digits),
    privateChats: ["on", "all"].includes(env.PRIVATE_CHATS?.trim() ?? ""),
    newContacts: env.NEW_CONTACTS?.trim() === "on",
    openPrivate: env.PRIVATE_CHATS?.trim() === "all",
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
