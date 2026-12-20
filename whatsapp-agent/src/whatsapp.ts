// Tudo que fala com a WhatsApp Cloud API: assinatura do webhook, leitura do payload e envio.

export interface IncomingMessage {
  id: string;
  from: string; // número do cliente, só dígitos com DDI
  name?: string; // nome do perfil do cliente, quando a Meta manda
  type: string; // "text", "image", "audio", ...
  text?: string;
  phoneNumberId?: string; // número do agente que recebeu
}

const encoder = new TextEncoder();

/** Confere o cabeçalho X-Hub-Signature-256: HMAC SHA-256 do corpo cru com o App Secret. */
export async function verifySignature(rawBody: string, header: string | null, appSecret: string): Promise<boolean> {
  if (!header || !header.startsWith("sha256=")) return false;
  const expected = header.slice("sha256=".length).toLowerCase();
  const key = await crypto.subtle.importKey("raw", encoder.encode(appSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(rawBody)));
  const actual = Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
  return timingSafeEqual(actual, expected);
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Tira as mensagens recebidas do payload do webhook. Eventos de status (entregue, lido) são ignorados. */
export function parseIncoming(payload: unknown): IncomingMessage[] {
  const out: IncomingMessage[] = [];
  const entries = (payload as any)?.entry;
  if (!Array.isArray(entries)) return out;
  for (const entry of entries) {
    for (const change of entry?.changes ?? []) {
      if (change?.field !== "messages") continue;
      const value = change.value ?? {};
      const names = new Map<string, string>();
      for (const c of value.contacts ?? []) {
        if (c?.wa_id && c?.profile?.name) names.set(c.wa_id, c.profile.name);
      }
      for (const m of value.messages ?? []) {
        if (!m?.id || !m?.from) continue;
        out.push({
          id: m.id,
          from: m.from,
          name: names.get(m.from),
          type: m.type ?? "unknown",
          text: m.type === "text" ? m.text?.body : m.type === "button" ? m.button?.text : m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title,
          phoneNumberId: value.metadata?.phone_number_id,
        });
      }
    }
  }
  return out;
}

/** O WhatsApp aceita até 4096 caracteres por mensagem de texto; quebra em parágrafos quando passa. */
export function splitForWhatsApp(text: string, max = 4000): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    let cut = rest.lastIndexOf("\n", max);
    if (cut < max / 2) cut = rest.lastIndexOf(" ", max);
    if (cut < max / 2) cut = max;
    parts.push(rest.slice(0, cut).trim());
    rest = rest.slice(cut).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

export interface WhatsAppConfig {
  token: string;
  phoneNumberId: string;
  apiVersion: string;
}

async function post(cfg: WhatsAppConfig, body: object): Promise<void> {
  const res = await fetch(`https://graph.facebook.com/${cfg.apiVersion}/${cfg.phoneNumberId}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${cfg.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`WhatsApp API ${res.status}: ${await res.text()}`);
}

export async function sendText(cfg: WhatsAppConfig, to: string, text: string): Promise<void> {
  for (const part of splitForWhatsApp(text)) {
    await post(cfg, { messaging_product: "whatsapp", recipient_type: "individual", to, type: "text", text: { body: part, preview_url: false } });
  }
}

/** Marca como lida e mostra "digitando..." enquanto o agente pensa. */
export async function markReadWithTyping(cfg: WhatsAppConfig, messageId: string): Promise<void> {
  await post(cfg, { messaging_product: "whatsapp", status: "read", message_id: messageId, typing_indicator: { type: "text" } });
}

export interface StatusUpdate {
  messageId: string;
  status: string; // "sent", "delivered", "read", "failed"
  recipient?: string;
  errors: { code?: number; title?: string; message?: string; details?: string }[];
}

/** Tira do payload os avisos de entrega (enviada, entregue, lida, falhou) com o motivo da falha. */
export function parseStatuses(payload: unknown): StatusUpdate[] {
  const out: StatusUpdate[] = [];
  for (const entry of (payload as any)?.entry ?? []) {
    for (const change of entry?.changes ?? []) {
      if (change?.field !== "messages") continue;
      for (const s of change.value?.statuses ?? []) {
        if (!s?.id || !s?.status) continue;
        out.push({
          messageId: s.id,
          status: s.status,
          recipient: s.recipient_id,
          errors: (s.errors ?? []).map((e: any) => ({ code: e?.code, title: e?.title, message: e?.message, details: e?.error_data?.details })),
        });
      }
    }
  }
  return out;
}
