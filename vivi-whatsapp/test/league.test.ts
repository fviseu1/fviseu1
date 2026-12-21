import { test } from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/db.ts";
import { buildBooks, markBooks, parseParticipants, proposeTrade, resolveTrader } from "../src/league.ts";
import { normalizeSymbol, parseYahooChart } from "../src/market.ts";
import { dueJobs, rankingText, spTime } from "../src/routines.ts";

const NAMES = ["Felipe Viseu", "Ed Safdie", "Felipe Rosset", "Tom Barbosa"];

// Resposta falsa do Yahoo: AAPL a 200 USD, PETR4 a 40 BRL, dólar a 5 BRL.
const prices: Record<string, { p: number; cur: string; prev: number }> = {
  AAPL: { p: 200, cur: "USD", prev: 190 },
  "PETR4.SA": { p: 40, cur: "BRL", prev: 41 },
  "USDBRL=X": { p: 5, cur: "BRL", prev: 5 },
  "BTC-USD": { p: 100000, cur: "USD", prev: 99000 },
};
const fakeFetch = (async (url: string) => {
  const sym = decodeURIComponent(String(url).split("/chart/")[1].split("?")[0]);
  const q = prices[sym];
  if (!q) return new Response("{}", { status: 404 });
  const now = Math.floor(Date.now() / 1000);
  return new Response(JSON.stringify({ chart: { result: [{ meta: { symbol: sym, currency: q.cur, regularMarketPrice: q.p, regularMarketTime: now, chartPreviousClose: q.prev, shortName: sym, currentTradingPeriod: { regular: { start: now - 3600, end: now + 3600 } } }, timestamp: [now - 60], indicators: { quote: [{ close: [q.p] }] } }] } }));
}) as typeof fetch;

test("símbolos: B3, EUA, apelidos", () => {
  assert.equal(normalizeSymbol("petr4"), "PETR4.SA");
  assert.equal(normalizeSymbol("BOVA11"), "BOVA11.SA");
  assert.equal(normalizeSymbol("PETR4F"), "PETR4.SA");
  assert.equal(normalizeSymbol("aapl"), "AAPL");
  assert.equal(normalizeSymbol("Dólar"), "USDBRL=X");
  assert.equal(normalizeSymbol("bitcoin"), "BTC-USD");
  assert.equal(normalizeSymbol("ibovespa"), "^BVSP");
});

test("Yahoo: pregão e after-market", () => {
  const now = 1_800_000_000;
  const meta = { symbol: "NVDA", currency: "USD", regularMarketPrice: 100, regularMarketTime: now - 7200, chartPreviousClose: 98, longName: "NVIDIA", currentTradingPeriod: { regular: { start: now - 30000, end: now - 7200 }, post: { start: now - 7200, end: now + 7200 } } };
  const q = parseYahooChart({ chart: { result: [{ meta, timestamp: [now - 8000, now - 600], indicators: { quote: [{ close: [100, 101.5] }] } }] } }, now)!;
  assert.equal(q.session, "after-market");
  assert.equal(q.price, 101.5);
  assert.equal(q.regularPrice, 100);
  const lse = parseYahooChart({ chart: { result: [{ meta: { ...meta, currency: "GBp", regularMarketPrice: 250 } }] } }, now)!;
  assert.deepEqual([lse.currency, lse.price], ["GBP", 2.5]);
  assert.equal(parseYahooChart({}), null);
});

test("participantes e quem é quem", () => {
  const ps = parseParticipants("Felipe Viseu:5511999734167;Ed Safdie;Felipe Rosset;Tom Barbosa");
  assert.deepEqual(ps[0], { name: "Felipe Viseu", numbers: ["5511999734167"] });
  assert.equal(resolveTrader(ps, "5511999734167", "Lipe"), "Felipe Viseu");
  assert.equal(resolveTrader(ps, "5511000000000", "Felipe"), null); // dois Felipes: pergunta
  assert.equal(resolveTrader(ps, undefined, "Felipe Rosset"), "Felipe Rosset");
  assert.equal(resolveTrader(ps, undefined, "Ed"), "Ed Safdie");
  assert.equal(resolveTrader(ps, undefined, "Tom barbosa"), "Tom Barbosa");
});

test("carteira: caixa em reais, ativo em dólar e resultado realizado", () => {
  const base = { name: "x", session: "pregão", chat_id: "g", created_at: 0 };
  const trades = [
    { ...base, id: 1, trader: "Ed Safdie", side: "buy" as const, symbol: "AAPL", currency: "USD", qty: 100, price: 200, fx: 5 },
    { ...base, id: 2, trader: "Ed Safdie", side: "sell" as const, symbol: "AAPL", currency: "USD", qty: 50, price: 220, fx: 5 },
  ];
  const b = buildBooks(trades, NAMES, 1_000_000).get("Ed Safdie")!;
  assert.equal(b.cash, 1_000_000 - 100_000 + 55_000);
  assert.equal(b.realized, 5_000);
  assert.deepEqual([b.holdings[0].qty, b.holdings[0].avgPrice, b.holdings[0].costBrl], [50, 200, 50_000]);
  assert.equal(buildBooks(trades, NAMES, 1_000_000).get("Tom Barbosa")!.cash, 1_000_000);
});

test("proposta usa cotação real, confere caixa e posição", async () => {
  const store = new Store(":memory:");
  const p = await proposeTrade(store, { trader: "Tom Barbosa", side: "buy", symbol: "aapl", qty: null, brlAmount: 50_000 }, NAMES, 1_000_000, fakeFetch);
  assert.deepEqual([p.quote.symbol, p.qty, p.fx, p.valueBrl], ["AAPL", 50, 5, 50_000]); // 50 mil / (200*5) = 50 ações
  const btc = await proposeTrade(store, { trader: "Tom Barbosa", side: "buy", symbol: "bitcoin", qty: 0.5, brlAmount: null }, NAMES, 1_000_000, fakeFetch);
  assert.equal(btc.valueBrl, 250_000);
  await assert.rejects(proposeTrade(store, { trader: "Tom Barbosa", side: "buy", symbol: "PETR4", qty: 30_000, brlAmount: null }, NAMES, 1_000_000, fakeFetch), /Caixa insuficiente/);
  await assert.rejects(proposeTrade(store, { trader: "Tom Barbosa", side: "sell", symbol: "PETR4", qty: 10, brlAmount: null }, NAMES, 1_000_000, fakeFetch), /venda a descoberto/);
  await assert.rejects(proposeTrade(store, { trader: "Tom Barbosa", side: "buy", symbol: "XXXX9", qty: 1, brlAmount: null }, NAMES, 1_000_000, fakeFetch), /Não achei cotação/);
});

test("pendência: confirma uma vez, nova substitui a antiga", () => {
  const s = new Store(":memory:");
  s.setPending("Ed Safdie", { a: 1 });
  s.setPending("Ed Safdie", { a: 2 });
  assert.equal(s.hasPending("Ed Safdie"), true);
  assert.deepEqual(JSON.parse(s.takePending("Ed Safdie")!.data), { a: 2 });
  assert.equal(s.takePending("Ed Safdie"), null);
  s.setPending("Tom Barbosa", {}, -1);
  assert.equal(s.hasPending("Tom Barbosa"), false); // vencida
});

test("marcação a mercado e ranking", async () => {
  const s = new Store(":memory:");
  s.addLeagueTrade({ trader: "Ed Safdie", side: "buy", symbol: "AAPL", name: "Apple", currency: "USD", qty: 100, price: 180, fx: 5, session: "pregão", chat_id: "g" });
  const books = await markBooks(buildBooks(s.leagueTrades(), NAMES, 1_000_000), 1_000_000, fakeFetch);
  assert.equal(books[0].trader, "Ed Safdie");
  assert.equal(books[0].total, 1_000_000 + 100 * (200 - 180) * 5);
  const txt = rankingText(books, "2026-12-21", "https://vivi.example");
  assert.match(txt, /fechamento 21\/12/);
  assert.match(txt, /🥇 Ed Safdie: R\$\s?1\.010\.000 \(\+1,00%\)/);
  assert.match(txt, /Dashboard: https:\/\/vivi\.example\//);
});

test("rotinas: horários de Brasília", () => {
  assert.deepEqual(spTime(new Date("2026-12-21T12:05:00Z")), { date: "2026-12-21", weekday: 1, hour: 9, minute: 5 });
  const at = (weekday: number, hour: number, minute = 0) => dueJobs({ date: "d", weekday, hour, minute }).map((j) => j.kind);
  assert.deepEqual(at(1, 9), ["market"]);
  assert.deepEqual(at(1, 8), ["weekly"]);
  assert.deepEqual(at(2, 8), []);
  assert.deepEqual(at(5, 19), ["snapshot", "report"]);
  assert.deepEqual(at(6, 19), ["snapshot"]);
  assert.deepEqual(at(6, 12), []);
  assert.deepEqual(at(3, 16, 20), []);
});
