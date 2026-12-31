// Liga de paper trading (VEFT Investing): cada participante começa com o mesmo caixa, sem taxas.
// Tudo é avaliado na moeda da temporada (2026 em reais, 2027 em dólar); os campos *Brl guardam valores nessa moeda.
// Ativos em outra moeda usam o câmbio do momento.
// Uma carteira = ponto de partida importado (opcional) + trades registrados depois.

import { readFileSync } from "node:fs";
import type { Adjustment, InterestRow, LeagueTrade, Store } from "./db.ts";
import { fxToBase, getAssetQuote, isFractional, multiplierFor, type AssetQuote } from "./market.ts";

export interface Participant {
  name: string;
  aliases?: string[]; // outros nomes de perfil no WhatsApp (ex.: "Antonio Barbosa" para o Tom)
  numbers: string[]; // telefones (só dígitos) que identificam a pessoa, se conhecidos
}

/** "Felipe Viseu:5511999734167;Ed Safdie;Felipe Rosset;Tom Barbosa" */
export function parseParticipants(v: string | undefined): Participant[] {
  return (v ?? "")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const [names, nums = ""] = s.split(":");
      const [name, ...aliases] = names.split("|").map((n) => n.trim()).filter(Boolean);
      return { name, aliases, numbers: nums.split(",").map((n) => n.replace(/\D/g, "")).filter(Boolean) };
    });
}

const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

/** Descobre quem é o remetente: pelo número, ou pelo nome do WhatsApp se não houver dúvida. */
export function resolveTrader(ps: Participant[], senderNumber: string | undefined, senderName: string | undefined): string | null {
  if (senderNumber) {
    const byNum = ps.find((p) => p.numbers.includes(senderNumber));
    if (byNum) return byNum.name;
  }
  const n = fold(senderName ?? "");
  if (!n) return null;
  const exact = ps.filter((p) => fold(p.name) === n || (p.aliases ?? []).some((a) => fold(a) === n));
  if (exact.length === 1) return exact[0].name;
  const words = n.split(/\s+/);
  const loose = ps.filter((p) => words.every((w) => fold(p.name).split(/\s+/).some((pw) => pw.startsWith(w) || (pw.length >= 2 && w.startsWith(pw)))));
  return loose.length === 1 ? loose[0].name : null;
}

export interface Leg {
  symbol: string; // símbolo do Yahoo (ação, ETF, opção OCC, futuro)
  qty: number; // negativo = vendido
  mult: number; // multiplicador do contrato (opção 100, MES 5...)
}

export interface Holding {
  id: string;
  label: string; // como aparece no grupo e no dashboard
  kind: "legs" | "accrual" | "manual";
  currency: string; // moeda das pernas
  legs?: Leg[];
  avgPrice?: number; // preço médio (só posição de uma perna)
  costBrl: number; // custo da posição aberta em reais (negativo se recebeu prêmio)
  entry?: string; // descrição da entrada, para estruturas importadas
  note?: string; // stops, observações
  lastValueBrl?: number; // última marca conhecida (reserva se a cotação falhar; valor fixo para "manual")
  lastMarkAt?: string;
  accrual?: { baseValueBrl: number; baseDate: string; rateAA: number; basis: "du252" | "act360" };
}

export interface Book {
  trader: string;
  cash: number; // reais
  realized: number; // resultado realizado em reais
  holdings: Holding[];
  closed?: string; // posições encerradas antes do início deste sistema
  orders?: string; // ordens condicionais anotadas
  interest?: number; // juros do caixa creditados na temporada
}

export interface LeagueStart {
  date: string; // AAAA-MM-DD da última marcação importada
  totals: Record<string, number>;
  books: Book[];
  /** Fechamentos das 19h antes do ponto de partida (dia -> participante -> patrimônio), do painel antigo. */
  history?: Record<string, Record<string, number>>;
}

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

/** Ponto de partida da liga (carteiras importadas do sistema anterior). LEAGUE_START=none desliga. */
export function loadStart(name = process.env.LEAGUE_START ?? "veft-start"): LeagueStart | null {
  if (!name || name === "none") return null;
  return JSON.parse(readFileSync(new URL(`./${name}.json`, import.meta.url), "utf8")) as LeagueStart;
}

/** Tudo que a liga sabe, num lugar só. */
export function storeBooks(store: Store, participants: string[], initialCash: number, start: LeagueStart | null): Map<string, Book> {
  const books = buildBooks(store.leagueTrades(), participants, initialCash, start, store.adjustments(), store.interest());
  // combinado mais recente de cada posição (stop, regra) substitui a nota importada
  for (const n of store.notes()) {
    if (!n.trader || !n.holding_id) continue;
    const h = books.get(n.trader)?.holdings.find((x) => x.id === n.holding_id);
    if (h) h.note = n.text;
  }
  return books;
}

/** Monta caixa e posições: ponto de partida + trades (preço médio; vendas realizam contra o custo médio em reais). */
export function buildBooks(trades: LeagueTrade[], participants: string[], initialCash: number, start?: LeagueStart | null, adjustments: Adjustment[] = [], interest: InterestRow[] = []): Map<string, Book> {
  const books = new Map<string, Book>();
  for (const p of participants) {
    const base = start?.books.find((b) => b.trader === p);
    books.set(p, base ? clone(base) : { trader: p, cash: initialCash, realized: 0, holdings: [] });
  }
  // rendimento do caixa (T-bill), creditado dia a dia
  for (const r of interest) {
    const b = books.get(r.trader);
    if (!b) continue;
    b.cash += r.amount;
    b.realized += r.amount;
    b.interest = (b.interest ?? 0) + r.amount;
  }
  // novas marcas e encerramentos de estruturas importadas
  for (const a of adjustments) {
    const b = books.get(a.trader);
    const h = b?.holdings.find((x) => x.id === a.holding_id);
    if (!b || !h) continue;
    if (a.type === "mark") {
      h.lastValueBrl = a.value_brl;
      h.lastMarkAt = new Date(a.created_at).toISOString().slice(0, 10);
    } else {
      b.cash += a.value_brl;
      b.realized += a.value_brl - h.costBrl;
      b.holdings = b.holdings.filter((x) => x !== h);
    }
  }
  for (const t of trades) {
    const b = books.get(t.trader) ?? { trader: t.trader, cash: initialCash, realized: 0, holdings: [] };
    books.set(t.trader, b);
    const mult = t.mult ?? 1;
    let h = b.holdings.find((x) => x.kind === "legs" && x.legs?.length === 1 && x.legs[0].symbol === t.symbol && x.legs[0].mult === mult);
    if (!h) {
      h = { id: `t${t.id}`, label: t.name, kind: "legs", currency: t.currency, legs: [{ symbol: t.symbol, qty: 0, mult }], avgPrice: 0, costBrl: 0 };
      b.holdings.push(h);
    }
    const leg = h.legs![0];
    const signed = t.side === "buy" ? t.qty : -t.qty;
    const valueBrl = t.qty * t.price * mult * t.fx;
    b.cash += t.side === "buy" ? -valueBrl : valueBrl;
    if (leg.qty === 0 || Math.sign(signed) === Math.sign(leg.qty)) {
      // aumenta a posição na mesma direção
      const n = Math.abs(leg.qty) + t.qty;
      h.avgPrice = ((h.avgPrice ?? 0) * Math.abs(leg.qty) + t.price * t.qty) / n;
      h.costBrl += signed * t.price * mult * t.fx;
      leg.qty += signed;
    } else {
      // reduz (ou inverte) a posição
      const closing = Math.min(t.qty, Math.abs(leg.qty));
      const costPerUnit = h.costBrl / leg.qty;
      const closeSigned = Math.sign(signed) * closing;
      b.realized += -closeSigned * t.price * mult * t.fx - -closeSigned * costPerUnit;
      h.costBrl += closeSigned * costPerUnit;
      leg.qty += closeSigned;
      const rest = t.qty - closing;
      if (rest > 1e-9) {
        leg.qty = Math.sign(signed) * rest;
        h.avgPrice = t.price;
        h.costBrl = leg.qty * t.price * mult * t.fx;
      }
    }
    if (Math.abs(leg.qty) < 1e-9) b.holdings = b.holdings.filter((x) => x !== h);
  }
  return books;
}

export interface MarkedHolding extends Holding {
  price: number | null; // preço atual (posição de uma perna)
  valueBrl: number | null;
  pnlBrl: number | null;
  pnlPct: number | null;
  dayPct: number | null;
  stale: boolean; // usou a última marca conhecida
}
export interface MarkedBook {
  trader: string;
  cash: number;
  realized: number;
  total: number;
  returnPct: number;
  holdings: MarkedHolding[];
  stale: boolean;
  closed?: string;
  orders?: string;
  interest?: number;
}

/** Dias úteis (seg-sex) entre duas datas AAAA-MM-DD. Sem feriados. */
export function businessDays(from: string, to: string): number {
  let n = 0;
  const d = new Date(`${from}T12:00:00Z`);
  const end = new Date(`${to}T12:00:00Z`);
  while (d < end) {
    d.setUTCDate(d.getUTCDate() + 1);
    const w = d.getUTCDay();
    if (w !== 0 && w !== 6) n++;
  }
  return n;
}

export function accrue(a: NonNullable<Holding["accrual"]>, today: string): number {
  if (a.basis === "du252") return a.baseValueBrl * Math.pow(1 + a.rateAA, businessDays(a.baseDate, today) / 252);
  const days = Math.max(0, (Date.parse(today) - Date.parse(a.baseDate)) / 86_400_000);
  return a.baseValueBrl * (1 + (a.rateAA * days) / 360);
}

export async function markBooks(books: Map<string, Book>, initialCash: number, fetchFn: typeof fetch = fetch, today = new Date().toISOString().slice(0, 10)): Promise<MarkedBook[]> {
  const out: MarkedBook[] = [];
  for (const b of books.values()) {
    let total = b.cash;
    let anyStale = false;
    const holdings: MarkedHolding[] = [];
    for (const h of b.holdings) {
      let valueBrl: number | null = null;
      let price: number | null = null;
      let dayPct: number | null = null;
      let stale = false;
      if (h.kind === "accrual" && h.accrual) valueBrl = accrue(h.accrual, today);
      else if (h.kind === "manual") valueBrl = h.lastValueBrl ?? h.costBrl;
      else {
        try {
          let v = 0;
          let fx = 1;
          for (const leg of h.legs ?? []) {
            const q = await getAssetQuote(leg.symbol, fetchFn, 60_000);
            fx = await fxToBase(q.currency, fetchFn);
            v += leg.qty * q.price * leg.mult * fx;
            if (h.legs!.length === 1) {
              price = q.price;
              dayPct = q.previousClose ? (q.regularPrice / q.previousClose - 1) * 100 : null;
            }
          }
          valueBrl = v;
        } catch {
          stale = true;
          valueBrl = h.lastValueBrl ?? h.costBrl;
        }
      }
      anyStale ||= stale;
      total += valueBrl ?? 0;
      const pnlBrl = valueBrl == null ? null : valueBrl - h.costBrl;
      holdings.push({ ...h, price, valueBrl, pnlBrl, pnlPct: pnlBrl == null || !h.costBrl ? null : (pnlBrl / Math.abs(h.costBrl)) * 100, dayPct, stale });
    }
    holdings.sort((a, b) => Math.abs(b.valueBrl ?? 0) - Math.abs(a.valueBrl ?? 0));
    out.push({ trader: b.trader, cash: b.cash, realized: b.realized, total, returnPct: (total / initialCash - 1) * 100, holdings, stale: anyStale, closed: b.closed, orders: b.orders, interest: b.interest });
  }
  return out.sort((a, b) => b.total - a.total);
}

export interface Proposal {
  trader: string;
  side: "buy" | "sell";
  quote: AssetQuote;
  qty: number;
  mult: number;
  fx: number;
  valueBrl: number;
  opensShort: boolean;
}

/** Calcula a operação com a cotação real e confere o caixa. Lança erro com a explicação se não der. */
export async function proposeTrade(
  store: Store,
  args: { trader: string; side: "buy" | "sell"; symbol: string; qty: number | null; brlAmount: number | null },
  participants: string[],
  initialCash: number,
  start?: LeagueStart | null,
  fetchFn: typeof fetch = fetch,
): Promise<Proposal> {
  const quote = await getAssetQuote(args.symbol, fetchFn, 15_000);
  if (quote.symbol.startsWith("^")) throw new Error("Índice não é negociável; use um ETF (ex.: BOVA11, SPY) ou futuro.");
  const fx = await fxToBase(quote.currency, fetchFn);
  const mult = multiplierFor(quote.symbol);
  const unitBrl = quote.price * mult * fx;
  let qty = args.qty ?? (args.brlAmount ? args.brlAmount / unitBrl : NaN);
  qty = isFractional(quote.symbol) ? Math.round(qty * 1e6) / 1e6 : Math.floor(qty);
  if (!(qty > 0)) throw new Error("Quantidade inválida (precisa ser maior que zero; ações e contratos são inteiros).");
  if (quote.symbol.endsWith("=F")) throw new Error("Futuro ainda não dá para operar por aqui; registre como estrutura (avise o Felipe).");
  const book = storeBooks(store, participants, initialCash, start ?? null).get(args.trader);
  if (!book) throw new Error(`${args.trader} não é participante.`);
  const valueBrl = qty * unitBrl;
  if (args.side === "buy" && valueBrl > book.cash + 0.01) {
    throw new Error(`Caixa insuficiente: ${args.trader} tem R$ ${book.cash.toFixed(2)} e a compra custa R$ ${valueBrl.toFixed(2)}.`);
  }
  const held = book.holdings.find((h) => h.kind === "legs" && h.legs?.length === 1 && h.legs[0].symbol === quote.symbol)?.legs![0].qty ?? 0;
  const opensShort = args.side === "sell" && qty > held + 1e-9;
  return { trader: args.trader, side: args.side, quote, qty, mult, fx, valueBrl, opensShort };
}
