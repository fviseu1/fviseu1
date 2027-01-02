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

export interface LeagueTrade {
  id: number;
  trader: string;
  side: "buy" | "sell";
  symbol: string;
  name: string;
  currency: string;
  qty: number;
  price: number; // na moeda do ativo
  fx: number; // reais por unidade da moeda no momento do trade
  mult: number; // multiplicador do contrato (opção 100, MES 5); 1 para ações
  session: string; // pregão, after-market, fechado...
  chat_id: string;
  created_at: number;
}

export interface Pending {
  id: number;
  trader: string;
  data: string; // JSON da proposta
  expires_at: number;
}

export interface Adjustment {
  id: number;
  trader: string;
  holding_id: string;
  type: "mark" | "close"; // nova marca de uma estrutura, ou encerramento por um valor
  value_brl: number;
  created_at: number;
}

export interface NoteRow {
  id: number;
  trader: string | null; // null = vale para o grupo todo
  holding_id: string | null;
  text: string;
  active: number;
  created_at: number;
}

export interface UsageRow {
  kind: string; // reply | rotina
  model: string;
  input: number;
  cache_read: number;
  cache_write: number;
  output: number;
  searches: number;
  cost_usd: number;
  created_at: number;
}

/** Pedido do Instinct ou do Felipe: falar com um contato até cumprir um objetivo. */
export interface Task {
  id: number;
  requester_chat: string; // conversa de quem pediu, para onde vai o resultado
  contact_number: string; // só dígitos
  contact_jid: string;
  contact_lid: string; // id interno do contato, se o WhatsApp informar
  contact_name: string;
  objective: string;
  status: "open" | "done" | "failed" | "closed"; // closed: encerrado por falta de resposta
  out_count: number; // mensagens da Vivi para o contato
  attempts: number; // falhas seguidas ao tratar a última resposta
  notified: number; // 1 se já avisou quem pediu que está sem resposta
  last_in_at: number;
  handled_at: number; // até que instante as respostas do contato já foram tratadas
  due_at: number;
  created_at: number;
}

export interface Snapshot {
  day: string; // AAAA-MM-DD (Brasília)
  trader: string;
  total: number;
}

/** Pergunta ao dono: é para responder a esta pessoa? */
export interface Consult {
  id: number;
  chat_id: string;
  name: string;
  number: string;
  summary: string;
  status: "open" | "answered" | "ignored";
  created_at: number;
}

const PERSON_PREFIX = "pessoa:"; // dono de uma nota pessoal: "pessoa:<número>"

export interface InterestRow {
  day: string;
  trader: string;
  amount: number;
  rate: number;
}

export class Store {
  db: DatabaseSync;
  /** Temporada atual: trades, marcas e juros a partir deste instante; fechamentos a partir deste dia. */
  since = { at: 0, day: "" };

  constructor(dataDir: string) {
    if (dataDir !== ":memory:") mkdirSync(dataDir, { recursive: true });
    this.db = new DatabaseSync(dataDir === ":memory:" ? ":memory:" : join(dataDir, "vivi.db"));
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS messages_chat ON messages (chat_id, id);
      CREATE TABLE IF NOT EXISTS trades (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT NOT NULL, trader TEXT NOT NULL, side TEXT NOT NULL CHECK (side IN ('buy','sell')), pair TEXT NOT NULL, amount REAL NOT NULL, price REAL NOT NULL, created_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS trades_chat ON trades (chat_id, id);
      CREATE TABLE IF NOT EXISTS league_trades (id INTEGER PRIMARY KEY AUTOINCREMENT, trader TEXT NOT NULL, side TEXT NOT NULL CHECK (side IN ('buy','sell')), symbol TEXT NOT NULL, name TEXT NOT NULL, currency TEXT NOT NULL, qty REAL NOT NULL, price REAL NOT NULL, fx REAL NOT NULL, mult REAL NOT NULL DEFAULT 1, session TEXT NOT NULL, chat_id TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS pending (id INTEGER PRIMARY KEY AUTOINCREMENT, trader TEXT NOT NULL, data TEXT NOT NULL, expires_at INTEGER NOT NULL, done INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS snapshots (day TEXT NOT NULL, trader TEXT NOT NULL, total REAL NOT NULL, PRIMARY KEY (day, trader));
      CREATE TABLE IF NOT EXISTS adjustments (id INTEGER PRIMARY KEY AUTOINCREMENT, trader TEXT NOT NULL, holding_id TEXT NOT NULL, type TEXT NOT NULL CHECK (type IN ('mark','close')), value_brl REAL NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS jobs_done (job TEXT PRIMARY KEY, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS usage (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, model TEXT NOT NULL, input INTEGER NOT NULL, cache_read INTEGER NOT NULL, cache_write INTEGER NOT NULL, output INTEGER NOT NULL, searches INTEGER NOT NULL, cost_usd REAL NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS identities (sender_id TEXT PRIMARY KEY, trader TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY AUTOINCREMENT, trader TEXT, holding_id TEXT, text TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS outbound (id INTEGER PRIMARY KEY AUTOINCREMENT, to_number TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, requester_chat TEXT NOT NULL, contact_number TEXT NOT NULL, contact_jid TEXT NOT NULL, contact_lid TEXT NOT NULL DEFAULT '', contact_name TEXT NOT NULL, objective TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', out_count INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0, notified INTEGER NOT NULL DEFAULT 0, last_in_at INTEGER NOT NULL DEFAULT 0, handled_at INTEGER NOT NULL DEFAULT 0, due_at INTEGER NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS interest (day TEXT NOT NULL, trader TEXT NOT NULL, amount REAL NOT NULL, rate REAL NOT NULL, PRIMARY KEY (day, trader));
      CREATE TABLE IF NOT EXISTS consults (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT NOT NULL, name TEXT NOT NULL, number TEXT NOT NULL, summary TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS inbound (chat_id TEXT PRIMARY KEY, at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS deferred (id INTEGER PRIMARY KEY AUTOINCREMENT, requester_chat TEXT NOT NULL, input TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS held (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT NOT NULL, data TEXT NOT NULL, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id TEXT NOT NULL, text TEXT NOT NULL, sent_at INTEGER, created_at INTEGER NOT NULL);
    `);
  }

  addTask(t: Pick<Task, "requester_chat" | "contact_number" | "contact_jid" | "contact_lid" | "contact_name" | "objective" | "due_at">, now = Date.now()): Task {
    const r = this.db.prepare("INSERT INTO tasks (requester_chat, contact_number, contact_jid, contact_lid, contact_name, objective, due_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(t.requester_chat, t.contact_number, t.contact_jid, t.contact_lid, t.contact_name, t.objective, t.due_at, now);
    return this.task(Number(r.lastInsertRowid))!;
  }

  task(id: number): Task | null {
    return (this.db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as unknown as Task | undefined) ?? null;
  }

  openTasks(): Task[] {
    return this.db.prepare("SELECT * FROM tasks WHERE status = 'open' ORDER BY id").all() as unknown as Task[];
  }

  /** Os pedidos em aberto e os últimos encerrados. */
  recentTasks(limit = 15): Task[] {
    return (this.db.prepare("SELECT * FROM tasks ORDER BY (status = 'open') DESC, id DESC LIMIT ?").all(limit) as unknown as Task[]).reverse();
  }

  /** Pedido aberto com esse contato; ids = número, LID ou jid de quem escreveu. */
  openTaskFor(...ids: string[]): Task | null {
    const set = new Set(ids.filter(Boolean));
    return this.openTasks().find((t) => set.has(t.contact_number) || set.has(t.contact_jid) || (!!t.contact_lid && set.has(t.contact_lid))) ?? null;
  }

  updateTask(id: number, patch: Partial<Omit<Task, "id">>): void {
    const keys = Object.keys(patch) as (keyof typeof patch)[];
    if (keys.length) this.db.prepare(`UPDATE tasks SET ${keys.map((k) => `${k} = ?`).join(", ")} WHERE id = ?`).run(...keys.map((k) => patch[k] as string | number), id);
  }

  /** Avisos para o Instinct ficam na fila até o envio dar certo (sobrevivem a queda e reinício). */
  queueMessage(chatId: string, text: string): void {
    this.db.prepare("INSERT INTO outbox (chat_id, text, created_at) VALUES (?, ?, ?)").run(chatId, text, Date.now());
  }

  /** Aviso com mais de um dia já não interessa: não sai quando a Vivi volta de uma parada. */
  unsentMessages(): { id: number; chat_id: string; text: string }[] {
    return this.db.prepare("SELECT id, chat_id, text FROM outbox WHERE sent_at IS NULL AND created_at > ? ORDER BY id").all(Date.now() - 24 * 3600_000) as { id: number; chat_id: string; text: string }[];
  }

  markSent(id: number): void {
    this.db.prepare("UPDATE outbox SET sent_at = ? WHERE id = ?").run(Date.now(), id);
  }

  /** Mensagens privadas que chegaram com a conta restrita, para tratar depois (até 24 h). */
  hold(chatId: string, data: string): void {
    this.db.prepare("INSERT INTO held (chat_id, data, created_at) VALUES (?, ?, ?)").run(chatId, data, Date.now());
  }

  held(): { id: number; chat_id: string; data: string }[] {
    this.db.prepare("DELETE FROM held WHERE created_at < ?").run(Date.now() - 24 * 3600_000);
    return this.db.prepare("SELECT id, chat_id, data FROM held ORDER BY id").all() as { id: number; chat_id: string; data: string }[];
  }

  /** Quem já escreveu no privado da Vivi: responder a essa pessoa não é abrir conversa nova. */
  noteInbound(...chatIds: string[]): void {
    for (const c of new Set(chatIds.filter(Boolean))) this.db.prepare("INSERT INTO inbound (chat_id, at) VALUES (?, ?) ON CONFLICT (chat_id) DO UPDATE SET at = excluded.at").run(c, Date.now());
  }

  hasInbound(chatId: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM inbound WHERE chat_id = ?").get(chatId);
  }

  /** Pedidos que esperam o WhatsApp liberar contatos novos. */
  defer(requesterChat: string, input: unknown): void {
    this.db.prepare("INSERT INTO deferred (requester_chat, input) VALUES (?, ?)").run(requesterChat, JSON.stringify(input));
  }

  deferred(): { id: number; requester_chat: string; input: string }[] {
    return this.db.prepare("SELECT * FROM deferred ORDER BY id").all() as { id: number; requester_chat: string; input: string }[];
  }

  dropDeferred(id: number): void {
    this.db.prepare("DELETE FROM deferred WHERE id = ?").run(id);
  }

  dropHeld(id: number): void {
    this.db.prepare("DELETE FROM held WHERE id = ?").run(id);
  }

  /** Descarta avisos que ficaram na fila (usado ao religar o privado depois de uma queda). */
  dropUnsent(): number {
    return Number(this.db.prepare("UPDATE outbox SET sent_at = 0 WHERE sent_at IS NULL").run().changes);
  }

  addConsult(c: Pick<Consult, "chat_id" | "name" | "number" | "summary">, now = Date.now()): Consult {
    const r = this.db.prepare("INSERT INTO consults (chat_id, name, number, summary, created_at) VALUES (?, ?, ?, ?, ?)").run(c.chat_id, c.name, c.number, c.summary, now);
    return this.db.prepare("SELECT * FROM consults WHERE id = ?").get(Number(r.lastInsertRowid)) as unknown as Consult;
  }

  openConsults(since: number): Consult[] {
    return this.db.prepare("SELECT * FROM consults WHERE status = 'open' AND created_at > ? ORDER BY id").all(since) as unknown as Consult[];
  }

  consultsSince(since: number): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM consults WHERE created_at > ?").get(since) as { n: number }).n;
  }

  lastConsult(chatId: string): Consult | null {
    return (this.db.prepare("SELECT * FROM consults WHERE chat_id = ? ORDER BY id DESC LIMIT 1").get(chatId) as unknown as Consult | undefined) ?? null;
  }

  closeConsult(id: number, status: "answered" | "ignored"): void {
    this.db.prepare("UPDATE consults SET status = ? WHERE id = ?").run(status, id);
  }

  addMessage(chatId: string, role: Role, content: string): void {
    this.db.prepare("INSERT INTO messages (chat_id, role, content, created_at) VALUES (?, ?, ?, ?)").run(chatId, role, content, Date.now());
  }

  /** Última mensagem dessa conversa desde um instante. */
  messageSince(chatId: string, since: number): string | null {
    return (this.db.prepare("SELECT content FROM messages WHERE chat_id = ? AND created_at > ? ORDER BY id DESC LIMIT 1").get(chatId, since) as { content: string } | undefined)?.content ?? null;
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

  lastOutboundAt(): number {
    return (this.db.prepare("SELECT MAX(created_at) AS t FROM outbound").get() as { t: number | null }).t ?? -Infinity;
  }

  addUsage(u: Omit<UsageRow, "created_at">): void {
    this.db.prepare("INSERT INTO usage (kind, model, input, cache_read, cache_write, output, searches, cost_usd, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(u.kind, u.model, u.input, u.cache_read, u.cache_write, u.output, u.searches, u.cost_usd, Date.now());
  }

  /** Custo somado desde um instante (ms), com o número de respostas. */
  usageSince(since: number): { replies: number; cost_usd: number } {
    const r = this.db.prepare("SELECT COUNT(CASE WHEN kind = 'reply' THEN 1 END) AS n, COALESCE(SUM(cost_usd), 0) AS c FROM usage WHERE created_at >= ?").get(since) as { n: number; c: number };
    return { replies: r.n, cost_usd: r.c };
  }

  /** Quem é quem: id do WhatsApp (número ou LID) -> participante da liga. */
  traderFor(senderId: string): string | null {
    if (!senderId) return null;
    return (this.db.prepare("SELECT trader FROM identities WHERE sender_id = ?").get(senderId) as { trader: string } | undefined)?.trader ?? null;
  }

  linkSender(senderId: string, trader: string): void {
    if (!senderId) return;
    this.db.prepare("INSERT INTO identities (sender_id, trader, at) VALUES (?, ?, ?) ON CONFLICT (sender_id) DO UPDATE SET trader = excluded.trader, at = excluded.at").run(senderId, trader, Date.now());
  }

  /** Combinados que a Vivi precisa lembrar (stops, regras, preferências). holding_id liga a nota a uma posição. */
  addNote(trader: string | null, holdingId: string | null, text: string): NoteRow {
    if (holdingId) this.db.prepare("UPDATE notes SET active = 0 WHERE trader IS ? AND holding_id = ? AND active = 1").run(trader, holdingId);
    const r = this.db.prepare("INSERT INTO notes (trader, holding_id, text, created_at) VALUES (?, ?, ?, ?)").run(trader, holdingId, text, Date.now());
    return this.db.prepare("SELECT * FROM notes WHERE id = ?").get(Number(r.lastInsertRowid)) as unknown as NoteRow;
  }

  removeNote(id: number): boolean {
    return Number(this.db.prepare("UPDATE notes SET active = 0 WHERE id = ? AND active = 1").run(id).changes) > 0;
  }

  notes(trader?: string | null): NoteRow[] {
    const rows = this.db.prepare("SELECT * FROM notes WHERE active = 1 ORDER BY id").all() as unknown as NoteRow[];
    const league = rows.filter((n) => !n.trader?.startsWith(PERSON_PREFIX));
    return trader === undefined ? league : league.filter((n) => n.trader === trader || n.trader === null);
  }

  /** Lembretes de quem fala com a Vivi no privado e não é da liga. Ficam fora de notes(), que vai para o grupo. */
  personNotes(number: string): NoteRow[] {
    return this.db.prepare("SELECT * FROM notes WHERE active = 1 AND trader = ? ORDER BY id").all(PERSON_PREFIX + number) as unknown as NoteRow[];
  }

  addPersonNote(number: string, text: string): NoteRow {
    return this.addNote(PERSON_PREFIX + number, null, text);
  }

  removePersonNote(number: string, id: number): boolean {
    return this.personNotes(number).some((n) => n.id === id) && this.removeNote(id);
  }

  logOutbound(toNumber: string): void {
    this.db.prepare("INSERT INTO outbound (to_number, created_at) VALUES (?, ?)").run(toNumber, Date.now());
  }

  addLeagueTrade(t: Omit<LeagueTrade, "id" | "created_at">, at = Date.now()): LeagueTrade {
    const r = this.db
      .prepare("INSERT INTO league_trades (trader, side, symbol, name, currency, qty, price, fx, mult, session, chat_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(t.trader, t.side, t.symbol, t.name, t.currency, t.qty, t.price, t.fx, t.mult, t.session, t.chat_id, at);
    return { ...t, id: Number(r.lastInsertRowid), created_at: at };
  }

  leagueTrades(): LeagueTrade[] {
    return this.db.prepare("SELECT * FROM league_trades WHERE created_at >= ? ORDER BY created_at, id").all(this.since.at) as unknown as LeagueTrade[];
  }

  addAdjustment(a: Omit<Adjustment, "id" | "created_at">): void {
    this.db.prepare("INSERT INTO adjustments (trader, holding_id, type, value_brl, created_at) VALUES (?, ?, ?, ?, ?)").run(a.trader, a.holding_id, a.type, a.value_brl, Date.now());
  }

  adjustments(): Adjustment[] {
    return this.db.prepare("SELECT * FROM adjustments WHERE created_at >= ? ORDER BY id").all(this.since.at) as unknown as Adjustment[];
  }

  /** Guarda a proposta de trade; uma nova do mesmo participante substitui a anterior. */
  setPending(trader: string, data: unknown, ttlMs = 15 * 60_000): number {
    this.db.prepare("UPDATE pending SET done = 1 WHERE trader = ? AND done = 0").run(trader);
    const r = this.db.prepare("INSERT INTO pending (trader, data, expires_at) VALUES (?, ?, ?)").run(trader, JSON.stringify(data), Date.now() + ttlMs);
    return Number(r.lastInsertRowid);
  }

  takePending(trader: string): Pending | null {
    const row = this.db.prepare("SELECT id, trader, data, expires_at FROM pending WHERE trader = ? AND done = 0 AND expires_at > ? ORDER BY id DESC LIMIT 1").get(trader, Date.now()) as Pending | undefined;
    if (!row) return null;
    this.db.prepare("UPDATE pending SET done = 1 WHERE id = ?").run(row.id);
    return row;
  }

  hasPending(trader: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM pending WHERE trader = ? AND done = 0 AND expires_at > ?").get(trader, Date.now());
  }

  cancelPending(trader: string): boolean {
    return Number(this.db.prepare("UPDATE pending SET done = 1 WHERE trader = ? AND done = 0").run(trader).changes) > 0;
  }

  saveSnapshot(day: string, trader: string, total: number): void {
    this.db.prepare("INSERT INTO snapshots (day, trader, total) VALUES (?, ?, ?) ON CONFLICT (day, trader) DO UPDATE SET total = excluded.total").run(day, trader, total);
  }

  snapshots(): Snapshot[] {
    return this.db.prepare("SELECT day, trader, total FROM snapshots WHERE day >= ? ORDER BY day").all(this.since.day) as unknown as Snapshot[];
  }

  /** Juros do caixa creditados (rendimento de T-bill), na temporada atual. */
  addInterest(r: InterestRow): void {
    this.db.prepare("INSERT INTO interest (day, trader, amount, rate) VALUES (?, ?, ?, ?) ON CONFLICT (day, trader) DO UPDATE SET amount = excluded.amount, rate = excluded.rate").run(r.day, r.trader, r.amount, r.rate);
  }

  interest(): InterestRow[] {
    return this.db.prepare("SELECT day, trader, amount, rate FROM interest WHERE day >= ? ORDER BY day").all(this.since.day) as unknown as InterestRow[];
  }

  /** Quando o job rodou (null se nunca). */
  jobAt(job: string): number | null {
    const r = this.db.prepare("SELECT at FROM jobs_done WHERE job = ?").get(job) as { at: number } | undefined;
    return r ? r.at : null;
  }

  /** Cópia completa do banco (para arquivar uma temporada). */
  backup(path: string): void {
    this.db.exec(`VACUUM INTO '${path.replace(/'/g, "''")}'`);
  }

  /** true na primeira vez que o job roda (evita repetir o mesmo horário). */
  claimJob(job: string): boolean {
    return Number(this.db.prepare("INSERT OR IGNORE INTO jobs_done (job, at) VALUES (?, ?)").run(job, Date.now()).changes) > 0;
  }
}
