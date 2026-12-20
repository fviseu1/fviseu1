// Banco local (SQLite embutido no Node): histórico das conversas, trades e envios.

import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

export type Role = "user" | "assistant";

export interface Trade {
  id: number;
  chat_id: string;
  trader: string; // nome de quem operou
  side: "buy" | "sell";
  pair: string; // ex.: USD-BRL
  amount: number; // quantidade da moeda base
  price: number; // preço por unidade na moeda de cotação
  created_at: number;
}

export class Store {
  db: DatabaseSync;

  constructor(dataDir: string) {
    if (dataDir !== ":memory:") mkdirSync(dataDir, { recursive: true });
    this.db = new DatabaseSync(dataDir === ":memory:" ? ":memory:" : join(dataDir, "vivi.db"));
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS messages_chat ON messages (chat_id, id);
      CREATE TABLE IF NOT EXISTS trades (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT NOT NULL, trader TEXT NOT NULL, side TEXT NOT NULL CHECK (side IN ('buy','sell')), pair TEXT NOT NULL, amount REAL NOT NULL, price REAL NOT NULL, created_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS trades_chat ON trades (chat_id, id);
      CREATE TABLE IF NOT EXISTS outbound (id INTEGER PRIMARY KEY AUTOINCREMENT, to_number TEXT NOT NULL, created_at INTEGER NOT NULL);
    `);
  }

  addMessage(chatId: string, role: Role, content: string): void {
    this.db.prepare("INSERT INTO messages (chat_id, role, content, created_at) VALUES (?, ?, ?, ?)").run(chatId, role, content, Date.now());
  }

  recentMessages(chatId: string, limit: number): { role: Role; content: string }[] {
    const rows = this.db.prepare("SELECT role, content FROM messages WHERE chat_id = ? ORDER BY id DESC LIMIT ?").all(chatId, limit) as { role: Role; content: string }[];
    return rows.reverse();
  }

  addTrade(t: Omit<Trade, "id" | "created_at">): Trade {
    const created_at = Date.now();
    const r = this.db.prepare("INSERT INTO trades (chat_id, trader, side, pair, amount, price, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(t.chat_id, t.trader, t.side, t.pair, t.amount, t.price, created_at);
    return { ...t, id: Number(r.lastInsertRowid), created_at };
  }

  trades(chatId: string): Trade[] {
    return this.db.prepare("SELECT * FROM trades WHERE chat_id = ? ORDER BY id").all(chatId) as unknown as Trade[];
  }

  outboundToday(): number {
    const since = Date.now() - 24 * 3600 * 1000;
    return (this.db.prepare("SELECT COUNT(*) AS n FROM outbound WHERE created_at > ?").get(since) as { n: number }).n;
  }

  logOutbound(toNumber: string): void {
    this.db.prepare("INSERT INTO outbound (to_number, created_at) VALUES (?, ?)").run(toNumber, Date.now());
  }
}
