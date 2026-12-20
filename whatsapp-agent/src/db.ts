// Histórico das conversas no D1.

export type Role = "user" | "assistant";
export interface StoredMessage {
  role: Role;
  content: string;
}

/** Registra o id da mensagem; devolve false se ela já foi processada (a Meta reenvia webhooks). */
export async function markSeen(db: D1Database, messageId: string): Promise<boolean> {
  const res = await db
    .prepare("INSERT OR IGNORE INTO seen_messages (message_id, created_at) VALUES (?, ?)")
    .bind(messageId, Date.now())
    .run();
  return (res.meta.changes ?? 0) > 0;
}

export async function addMessage(db: D1Database, waId: string, role: Role, content: string): Promise<void> {
  await db
    .prepare("INSERT INTO messages (wa_id, role, content, created_at) VALUES (?, ?, ?, ?)")
    .bind(waId, role, content, Date.now())
    .run();
}

/** As últimas `limit` mensagens da conversa, da mais antiga para a mais nova. */
export async function recentMessages(db: D1Database, waId: string, limit: number): Promise<StoredMessage[]> {
  const { results } = await db
    .prepare("SELECT role, content FROM messages WHERE wa_id = ? ORDER BY id DESC LIMIT ?")
    .bind(waId, limit)
    .all<StoredMessage>();
  return results.reverse();
}

export async function isHandedOff(db: D1Database, waId: string): Promise<boolean> {
  return (await db.prepare("SELECT 1 FROM handoffs WHERE wa_id = ?").bind(waId).first()) !== null;
}

export async function setHandoff(db: D1Database, waId: string, on: boolean): Promise<void> {
  if (on) {
    await db.prepare("INSERT OR REPLACE INTO handoffs (wa_id, created_at) VALUES (?, ?)").bind(waId, Date.now()).run();
  } else {
    await db.prepare("DELETE FROM handoffs WHERE wa_id = ?").bind(waId).run();
  }
}
