// Liga de paper trading (VEFT Investing): cada participante começa com caixa em reais, sem taxas.
// Tudo é avaliado em reais; ativos em dólar usam o câmbio do momento.

import type { LeagueTrade, Store } from "./db.ts";
import { fxToBrl, getAssetQuote, isFractional, type AssetQuote } from "./market.ts";

export interface Participant {
  name: string;
  numbers: string[]; // telefones (só dígitos) que identificam a pessoa, se conhecidos
}

/** "Felipe Viseu:5511999734167;Ed Safdie;Felipe Rosset;Tom Barbosa" */
export function parseParticipants(v: string | undefined): Participant[] {
  return (v ?? "")
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const [name, nums = ""] = s.split(":");
      return { name: name.trim(), numbers: nums.split(",").map((n) => n.replace(/\D/g, "")).filter(Boolean) };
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
  const exact = ps.filter((p) => fold(p.name) === n);
  if (exact.length === 1) return exact[0].name;
  const words = n.split(/\s+/);
  const loose = ps.filter((p) => words.every((w) => fold(p.name).split(/\s+/).some((pw) => pw.startsWith(w))));
  return loose.length === 1 ? loose[0].name : null;
}

export interface Holding {
  symbol: string;
  name: string;
  currency: string;
  qty: number;
  avgPrice: number; // preço médio na moeda do ativo
  costBrl: number; // custo da posição aberta em reais
}

export interface Book {
  trader: string;
  cash: number; // reais
  realized: number; // resultado realizado em reais
  holdings: Holding[];
}

/** Monta caixa e posições a partir dos trades (preço médio; vendas realizam contra o custo médio em reais). */
export function buildBooks(trades: LeagueTrade[], participants: string[], initialCash: number): Map<string, Book> {
  const books = new Map<string, Book>();
  for (const p of participants) books.set(p, { trader: p, cash: initialCash, realized: 0, holdings: [] });
  for (const t of trades) {
    const b = books.get(t.trader) ?? { trader: t.trader, cash: initialCash, realized: 0, holdings: [] };
    books.set(t.trader, b);
    let h = b.holdings.find((x) => x.symbol === t.symbol);
    if (!h) {
      h = { symbol: t.symbol, name: t.name, currency: t.currency, qty: 0, avgPrice: 0, costBrl: 0 };
      b.holdings.push(h);
    }
    const valueBrl = t.qty * t.price * t.fx;
    if (t.side === "buy") {
      h.avgPrice = (h.avgPrice * h.qty + t.price * t.qty) / (h.qty + t.qty);
      h.qty += t.qty;
      h.costBrl += valueBrl;
      b.cash -= valueBrl;
    } else {
      const avgCostBrl = h.qty > 0 ? h.costBrl / h.qty : 0;
      b.realized += valueBrl - avgCostBrl * t.qty;
      h.costBrl -= avgCostBrl * t.qty;
      h.qty -= t.qty;
      b.cash += valueBrl;
      if (Math.abs(h.qty) < 1e-9) b.holdings = b.holdings.filter((x) => x !== h);
    }
  }
  return books;
}

export interface MarkedHolding extends Holding {
  price: number | null;
  valueBrl: number | null;
  pnlBrl: number | null;
  pnlPct: number | null;
  dayPct: number | null;
}
export interface MarkedBook {
  trader: string;
  cash: number;
  realized: number;
  total: number;
  returnPct: number;
  holdings: MarkedHolding[];
  stale: boolean; // alguma cotação falhou (usou o custo)
}

export async function markBooks(books: Map<string, Book>, initialCash: number, fetchFn: typeof fetch = fetch): Promise<MarkedBook[]> {
  const out: MarkedBook[] = [];
  for (const b of books.values()) {
    let total = b.cash;
    let stale = false;
    const holdings: MarkedHolding[] = [];
    for (const h of b.holdings) {
      try {
        const q = await getAssetQuote(h.symbol, fetchFn, 60_000);
        const fx = await fxToBrl(q.currency, fetchFn);
        const valueBrl = h.qty * q.price * fx;
        total += valueBrl;
        holdings.push({
          ...h,
          price: q.price,
          valueBrl,
          pnlBrl: valueBrl - h.costBrl,
          pnlPct: h.costBrl ? (valueBrl / h.costBrl - 1) * 100 : null,
          dayPct: q.previousClose ? (q.regularPrice / q.previousClose - 1) * 100 : null,
        });
      } catch {
        stale = true;
        total += h.costBrl;
        holdings.push({ ...h, price: null, valueBrl: null, pnlBrl: null, pnlPct: null, dayPct: null });
      }
    }
    holdings.sort((a, b) => (b.valueBrl ?? b.costBrl) - (a.valueBrl ?? a.costBrl));
    out.push({ trader: b.trader, cash: b.cash, realized: b.realized, total, returnPct: (total / initialCash - 1) * 100, holdings, stale });
  }
  return out.sort((a, b) => b.total - a.total);
}

export interface Proposal {
  trader: string;
  side: "buy" | "sell";
  quote: AssetQuote;
  qty: number;
  fx: number;
  valueBrl: number;
}

/** Calcula a operação com a cotação real e confere caixa/posição. Lança erro com a explicação se não der. */
export async function proposeTrade(
  store: Store,
  args: { trader: string; side: "buy" | "sell"; symbol: string; qty: number | null; brlAmount: number | null },
  participants: string[],
  initialCash: number,
  fetchFn: typeof fetch = fetch,
): Promise<Proposal> {
  const quote = await getAssetQuote(args.symbol, fetchFn, 15_000);
  if (quote.symbol.startsWith("^")) throw new Error("Índice não é negociável; use um ETF (ex.: BOVA11, SPY).");
  const fx = await fxToBrl(quote.currency, fetchFn);
  const unitBrl = quote.price * fx;
  let qty = args.qty ?? (args.brlAmount ? args.brlAmount / unitBrl : NaN);
  if (!isFractional(quote.symbol)) qty = Math.floor(qty);
  else qty = Math.round(qty * 1e6) / 1e6;
  if (!(qty > 0)) throw new Error("Quantidade inválida (precisa ser maior que zero; ações são inteiras).");
  const book = buildBooks(store.leagueTrades(), participants, initialCash).get(args.trader);
  if (!book) throw new Error(`${args.trader} não é participante.`);
  const valueBrl = qty * unitBrl;
  if (args.side === "buy" && valueBrl > book.cash + 0.01) {
    throw new Error(`Caixa insuficiente: ${args.trader} tem R$ ${book.cash.toFixed(2)} e a compra custa R$ ${valueBrl.toFixed(2)}.`);
  }
  if (args.side === "sell") {
    const held = book.holdings.find((h) => h.symbol === quote.symbol)?.qty ?? 0;
    if (qty > held + 1e-9) throw new Error(`${args.trader} tem só ${held} de ${quote.symbol} (venda a descoberto não é permitida).`);
  }
  return { trader: args.trader, side: args.side, quote, qty, fx, valueBrl };
}
