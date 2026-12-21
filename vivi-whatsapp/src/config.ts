// Configuração lida das variáveis de ambiente. Nada de senha neste arquivo.

export type Mode = "simulate" | "live";

export interface Config {
  mode: Mode;
  botName: string; // nome que ativa a Vivi no começo da mensagem ("Vivi, ...")
  phoneNumber: string; // número da Vivi, só dígitos com DDI, para o código de pareamento
  ownerNumbers: Set<string>; // quem pode pedir para a Vivi mandar mensagem a outros números
  allowedSenders: Set<string>; // quem pode falar com a Vivi no privado
  allowedGroups: Set<string>; // ids dos grupos onde a Vivi responde (terminam em @g.us)
  anthropicApiKey: string;
  claudeModel: string;
  dataDir: string;
  sendApiToken: string; // token do endpoint HTTP de envio (para o Instinct); vazio desliga
  port: number;
  maxOutboundPerDay: number; // teto de mensagens para números novos por dia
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
    allowedGroups: list(env.ALLOWED_GROUPS, (s) => s.toLowerCase()),
    anthropicApiKey: env.ANTHROPIC_API_KEY ?? "",
    claudeModel: env.CLAUDE_MODEL?.trim() || "claude-opus-5-5",
    dataDir: env.DATA_DIR?.trim() || "./data",
    sendApiToken: env.SEND_API_TOKEN ?? "",
    port: Number(env.PORT) || 8080,
    maxOutboundPerDay: Number(env.MAX_OUTBOUND_PER_DAY) || 20,
  };
}
