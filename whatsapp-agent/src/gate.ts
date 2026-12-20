// Portão de segurança: decide se um evento do webhook pode ser processado, e como.
// Tudo que não passa aqui é ignorado antes de gravar no D1, chamar o Claude ou enviar mensagem.

import type { IncomingMessage } from "./whatsapp.ts";

export type Mode = "simulate" | "live";

export interface GateEnv {
  AGENT_MODE?: string;
  ALLOWED_SENDERS?: string; // números permitidos, só dígitos com DDI, separados por vírgula
  WHATSAPP_PHONE_ID?: string; // único Phone Number ID aceito
  WHATSAPP_APP_SECRET?: string;
  WEBHOOK_VERIFY_TOKEN?: string;
  WHATSAPP_TOKEN?: string;
  ANTHROPIC_API_KEY?: string;
}

export type Decision =
  | { action: "ignore"; reason: "missing_config" | "wrong_phone_number_id" | "sender_not_allowed" }
  | { action: "simulate" }
  | { action: "live" };

/** "live" só quando escrito exatamente assim; qualquer outro valor, ou nada, é simulação. */
export function modeOf(env: GateEnv): Mode {
  return env.AGENT_MODE?.trim() === "live" ? "live" : "simulate";
}

export function allowedSenders(env: GateEnv): Set<string> {
  return new Set(
    (env.ALLOWED_SENDERS ?? "")
      .split(",")
      .map((s) => s.replace(/\D/g, ""))
      .filter(Boolean),
  );
}

const filled = (v: string | undefined) => typeof v === "string" && v.trim() !== "";

export function decide(env: GateEnv, msg: IncomingMessage): Decision {
  const mode = modeOf(env);
  const base = [env.WHATSAPP_APP_SECRET, env.WEBHOOK_VERIFY_TOKEN, env.WHATSAPP_PHONE_ID, env.ALLOWED_SENDERS];
  const live = mode === "live" ? [env.WHATSAPP_TOKEN, env.ANTHROPIC_API_KEY] : [];
  if (![...base, ...live].every(filled) || allowedSenders(env).size === 0) return { action: "ignore", reason: "missing_config" };
  if (!msg.phoneNumberId || msg.phoneNumberId !== env.WHATSAPP_PHONE_ID!.trim()) return { action: "ignore", reason: "wrong_phone_number_id" };
  if (!allowedSenders(env).has(msg.from)) return { action: "ignore", reason: "sender_not_allowed" };
  return { action: mode };
}
