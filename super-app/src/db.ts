import { ENTITIES, Entity, clean, today, unknownKeys } from "./entities";

export type Row = Record<string, unknown>;

export function entityOf(type: string): Entity {
  const e = ENTITIES[type];
  if (!e) throw new Error(`tipo desconhecido: ${type}. Use: ${Object.keys(ENTITIES).join(", ")}`);
  return e;
}

function dateField(e: Entity): string | undefined {
  return Object.entries(e.fields).find(([, f]) => f.type === "date")?.[0];
}

/** Inserts a row. If the same data from the same source arrived in the last 10 minutes
 *  (a retried link, a link preview), returns the existing row instead. */
export async function create(db: D1Database, type: string, input: Row, source: string) {
  const e = entityOf(type);
  const data = clean(e, input);
  const cols = Object.keys(data);
  const ignored = unknownKeys(e, input);
  if (ignored.length)
    await logFeedback(db, source, "missing", `campos ignorados em ${type}: ${ignored.join(", ")}`, JSON.stringify(input).slice(0, 1000));

  // Same online order sent again (by another AI or a daily import): same order number and the same store, order date
  // or price (AIs spell store names differently). Keep one row and only fill its empty fields.
  if (type === "shopping" && data.order_no) {
    const same = (await db
      .prepare(
        `SELECT * FROM shopping WHERE lower(trim(order_no)) = lower(trim(?4))
           AND (store IS NULL OR ?1 IS NULL OR lower(trim(store)) = lower(trim(?1))
                OR order_date = ?2 OR price = ?3) ORDER BY id LIMIT 1`,
      )
      .bind(data.store ?? null, data.order_date ?? null, data.price ?? null, data.order_no)
      .first()) as Row | null;
    if (same) {
      const fill = cols.filter((c) => data[c] !== null && (same[c] === null || same[c] === ""));
      const row = fill.length ? await update(db, type, Number(same.id), Object.fromEntries(fill.map((c) => [c, data[c]]))) : same;
      return { row, duplicate: true, ...(ignored.length ? { ignored } : {}) };
    }
  }

  // One health row per day: a second send for the same date updates that day.
  if (type === "health") {
    data.date = String(data.date).slice(0, 10);
    const same = (await db.prepare("SELECT * FROM health WHERE date = ?").bind(data.date).first()) as Row | null;
    if (same) {
      const set = Object.fromEntries(cols.filter((c) => c !== "date" && data[c] !== null).map((c) => [c, data[c]]));
      const row = Object.keys(set).length ? await update(db, type, Number(same.id), set) : same;
      return { row, duplicate: true, ...(ignored.length ? { ignored } : {}) };
    }
  }

  const where = cols.map((c) => (data[c] === null ? `${c} IS NULL` : `${c} = ?`)).join(" AND ");
  const vals = cols.filter((c) => data[c] !== null).map((c) => data[c]);
  const dup = await db
    .prepare(
      `SELECT * FROM ${e.table} WHERE ${where} AND source = ? AND created_at > datetime('now','-10 minutes') LIMIT 1`,
    )
    .bind(...vals, source)
    .first();
  if (dup) return { row: dup, duplicate: true, ...(ignored.length ? { ignored } : {}) };

  const row = await db
    .prepare(
      `INSERT INTO ${e.table} (${[...cols, "source"].join(", ")}) VALUES (${[...cols, "source"].map(() => "?").join(", ")}) RETURNING *`,
    )
    .bind(...cols.map((c) => data[c]), source)
    .first();
  return { row, duplicate: false, ...(ignored.length ? { ignored } : {}) };
}

export interface ListOpts {
  q?: string;
  from?: string;
  to?: string;
  limit?: number;
  filters?: Row;
}

export async function list(db: D1Database, type: string, opts: ListOpts = {}) {
  const e = entityOf(type);
  const where: string[] = [];
  const vals: unknown[] = [];
  const df = dateField(e);
  if (opts.from && df) {
    where.push(`${df} >= ?`);
    vals.push(opts.from);
  }
  if (opts.to && df) {
    where.push(`${df} <= ?`);
    vals.push(opts.to + "\uffff");
  }
  if (opts.q) {
    where.push("(" + e.searchable.map((c) => `${c} LIKE ?`).join(" OR ") + ")");
    for (const _ of e.searchable) vals.push(`%${opts.q}%`);
  }
  for (const [k, v] of Object.entries(opts.filters ?? {})) {
    if (k in e.fields && v !== undefined && v !== "") {
      where.push(`${k} = ?`);
      vals.push(v);
    }
  }
  const limit = Math.min(Math.max(Number(opts.limit) || 100, 1), 3000);
  // Weekly routines: listed by date range as one row per occurrence instead of their first date.
  const expand = type === "event" && !!opts.from;
  if (expand) where.push("repeat IS NULL");
  const sql = `SELECT * FROM ${e.table} ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY ${e.orderBy} LIMIT ${limit}`;
  const { results } = await db.prepare(sql).bind(...vals).all();
  if (!expand) return results;
  const to = opts.to || addDays(String(opts.from).slice(0, 10), 60);
  const { results: rec } = await db
    .prepare("SELECT * FROM events WHERE repeat IS NOT NULL AND start <= ? AND (until IS NULL OR until >= ?)")
    .bind(to + "\uffff", String(opts.from).slice(0, 10))
    .all();
  const occ = rec.flatMap((r) => occurrences(r, String(opts.from).slice(0, 10), to.slice(0, 10)));
  return [...results, ...occ].sort((a, b) => String(a.start).localeCompare(String(b.start))).slice(0, limit);
}

const WEEKDAY: Record<string, number> = { dom: 0, domingo: 0, sun: 0, seg: 1, segunda: 1, mon: 1, ter: 2, terca: 2, "terça": 2, tue: 2, qua: 3, quarta: 3, wed: 3,
  qui: 4, quinta: 4, thu: 4, sex: 5, sexta: 5, fri: 5, sab: 6, "sáb": 6, sabado: 6, "sábado": 6, sat: 6 };
export function weekdays(r: Row): number[] {
  const ds = String(r.days || "").toLowerCase().replace(/\be\b/g, " ").split(/[\s,;/]+/).map((x) => (x.trim() in WEEKDAY ? WEEKDAY[x.trim()] : /^[0-6]$/.test(x.trim()) ? Number(x) : -1)).filter((x) => x >= 0);
  return ds.length ? [...new Set(ds)] : [new Date(String(r.start).slice(0, 10) + "T12:00:00Z").getUTCDay()];
}
/** Dates of a weekly routine between from and to (inclusive), as event rows. */
export function occurrences(r: Row, from: string, to: string): Row[] {
  const first = String(r.start).slice(0, 10), t0 = String(r.start).slice(10), t1 = r.end ? String(r.end).slice(10) : "";
  const last = r.until ? String(r.until).slice(0, 10) : to;
  const wd = weekdays(r), out: Row[] = [];
  for (let d = from > first ? from : first; d <= to && d <= last; d = addDays(d, 1))
    if (wd.includes(new Date(d + "T12:00:00Z").getUTCDay())) out.push({ ...r, start: d + t0, end: t1 ? d + t1 : null, occurrence: 1 });
  return out;
}

export async function update(db: D1Database, type: string, id: number, input: Row) {
  const e = entityOf(type);
  const data = clean(e, input, true);
  const cols = Object.keys(data);
  if (!cols.length) throw new Error("nada para atualizar");
  const row = await db
    .prepare(`UPDATE ${e.table} SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ? RETURNING *`)
    .bind(...cols.map((c) => data[c]), id)
    .first();
  if (!row) throw new Error(`${type} ${id} não existe`);
  return row;
}

export async function remove(db: D1Database, type: string, id: number) {
  const e = entityOf(type);
  const row = await db.prepare(`DELETE FROM ${e.table} WHERE id = ? RETURNING *`).bind(id).first();
  if (!row) throw new Error(`${type} ${id} não existe`);
  return row;
}

function addDays(iso: string, n: number): string {
  const d = new Date(iso + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Birthdays in the next `days` days, with the date they fall on. */
export async function upcomingBirthdays(db: D1Database, from: string, days: number) {
  const { results } = await db.prepare("SELECT * FROM people WHERE birthday IS NOT NULL").all();
  const out: Row[] = [];
  for (const p of results) {
    const mmdd = String(p.birthday).slice(-5);
    for (let i = 0; i <= days; i++) {
      const d = addDays(from, i);
      if (d.slice(5) === mmdd) {
        const year = String(p.birthday).length === 10 ? Number(String(p.birthday).slice(0, 4)) : null;
        out.push({ ...p, on: d, in_days: i, turns: year ? Number(d.slice(0, 4)) - year : null });
        break;
      }
    }
  }
  return out.sort((a, b) => Number(a.in_days) - Number(b.in_days));
}

/** Everything the "Hoje" screen and the daily briefing need. */
export async function summary(db: D1Database, days = 7) {
  const t = today();
  const end = addDays(t, days);
  const monthStart = t.slice(0, 8) + "01";
  const [events, birthdays, topics, monthExpenses, trips] = await Promise.all([
    list(db, "event", { from: t, to: end }),
    upcomingBirthdays(db, t, Math.max(days, 14)),
    list(db, "topic", { filters: { done: 0 }, limit: 50 }),
    db
      .prepare(
        "SELECT currency, ROUND(SUM(amount),2) AS total, COUNT(*) AS n FROM expenses WHERE date >= ? GROUP BY currency",
      )
      .bind(monthStart)
      .all(),
    db
      .prepare("SELECT * FROM trips WHERE end_date >= ? OR end_date IS NULL ORDER BY start_date LIMIT 5")
      .bind(t)
      .all(),
  ]);
  const [recentExpenses, shopping, todos, health] = await Promise.all([
    list(db, "expense", { from: addDays(t, -6), limit: 20 }),
    list(db, "shopping", { filters: { bought: 0 }, limit: 50 }),
    db
      .prepare("SELECT * FROM todos WHERE done = 0 OR (repeat = 'daily' AND done_at < ?) ORDER BY due IS NULL, due, created_at DESC LIMIT 50")
      .bind(t)
      .all(),
    db.prepare("SELECT * FROM health WHERE date >= ? ORDER BY date DESC LIMIT 7").bind(addDays(t, -6)).all(),
  ]);
  return {
    today: t,
    events,
    birthdays,
    topics,
    expenses: { month: monthExpenses.results, recent: recentExpenses },
    trips: trips.results,
    shopping,
    todos: todos.results,
    health: health.results,
  };
}

/** Records an error or a gap the AIs hit, once a day per text and source, so Claude can fix it. */
export async function logFeedback(db: D1Database, source: string, kind: string, text: string, context = "") {
  try {
    const clip = text.slice(0, 500);
    const seen = await db
      .prepare("SELECT id FROM feedback WHERE text = ? AND source = ? AND created_at > datetime('now','-1 day') LIMIT 1")
      .bind(clip, source)
      .first();
    if (!seen)
      await db
        .prepare("INSERT INTO feedback (kind, text, context, source) VALUES (?, ?, ?, ?)")
        .bind(kind, clip, context.replace(/key=[^&\s"]+/g, "key=***").slice(0, 1000), source)
        .run();
  } catch {
    // never let logging break the request
  }
}
