import { test } from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/db.ts";
import { accrue, businessDays, buildBooks, loadStart, markBooks, parseParticipants, proposeTrade, resolveTrader, storeBooks } from "../src/league.ts";
import { multiplierFor, normalizeSymbol, occSymbol, parseYahooChart } from "../src/market.ts";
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
  assert.deepEqual(ps[0], { name: "Felipe Viseu", aliases: [], numbers: ["5511999734167"] });
  assert.equal(resolveTrader(ps, "5511999734167", "Lipe"), "Felipe Viseu");
  assert.equal(resolveTrader(ps, "5511000000000", "Felipe"), null); // dois Felipes: pergunta
  assert.equal(resolveTrader(ps, undefined, "Felipe Rosset"), "Felipe Rosset");
  assert.equal(resolveTrader(ps, undefined, "Ed"), "Ed Safdie");
  assert.equal(resolveTrader(ps, undefined, "Tom barbosa"), "Tom Barbosa");
  const ps2 = parseParticipants("Tom Barbosa|Antonio Barbosa;Ed Safdie");
  assert.equal(resolveTrader(ps2, undefined, "Antonio Barbosa"), "Tom Barbosa");
});

test("carteira: caixa em reais, ativo em dólar e resultado realizado", () => {
  const base = { name: "x", session: "pregão", chat_id: "g", created_at: 0, mult: 1 };
  const trades = [
    { ...base, id: 1, trader: "Ed Safdie", side: "buy" as const, symbol: "AAPL", currency: "USD", qty: 100, price: 200, fx: 5 },
    { ...base, id: 2, trader: "Ed Safdie", side: "sell" as const, symbol: "AAPL", currency: "USD", qty: 50, price: 220, fx: 5 },
  ];
  const b = buildBooks(trades, NAMES, 1_000_000).get("Ed Safdie")!;
  assert.equal(b.cash, 1_000_000 - 100_000 + 55_000);
  assert.equal(b.realized, 5_000);
  assert.deepEqual([b.holdings[0].legs![0].qty, b.holdings[0].avgPrice, b.holdings[0].costBrl], [50, 200, 50_000]);
  assert.equal(buildBooks(trades, NAMES, 1_000_000).get("Tom Barbosa")!.cash, 1_000_000);
});

test("proposta usa cotação real, confere caixa e posição", async () => {
  const store = new Store(":memory:");
  const p = await proposeTrade(store, { trader: "Tom Barbosa", side: "buy", symbol: "aapl", qty: null, brlAmount: 50_000 }, NAMES, 1_000_000, null, fakeFetch);
  assert.deepEqual([p.quote.symbol, p.qty, p.fx, p.valueBrl], ["AAPL", 50, 5, 50_000]); // 50 mil / (200*5) = 50 ações
  const btc = await proposeTrade(store, { trader: "Tom Barbosa", side: "buy", symbol: "bitcoin", qty: 0.5, brlAmount: null }, NAMES, 1_000_000, null, fakeFetch);
  assert.equal(btc.valueBrl, 250_000);
  await assert.rejects(proposeTrade(store, { trader: "Tom Barbosa", side: "buy", symbol: "PETR4", qty: 30_000, brlAmount: null }, NAMES, 1_000_000, null, fakeFetch), /Caixa insuficiente/);
  const short = await proposeTrade(store, { trader: "Tom Barbosa", side: "sell", symbol: "PETR4", qty: 10, brlAmount: null }, NAMES, 1_000_000, null, fakeFetch);
  assert.equal(short.opensShort, true);
  await assert.rejects(proposeTrade(store, { trader: "Tom Barbosa", side: "buy", symbol: "XXXX9", qty: 1, brlAmount: null }, NAMES, 1_000_000, null, fakeFetch), /Não achei cotação/);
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
  s.addLeagueTrade({ trader: "Ed Safdie", side: "buy", symbol: "AAPL", name: "Apple", currency: "USD", qty: 100, price: 180, fx: 5, mult: 1, session: "pregão", chat_id: "g" });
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

test("opções e futuros: símbolo OCC e multiplicador", () => {
  assert.equal(occSymbol("MU", "2027-07-16", "C", 1000), "MU270716C01000000");
  assert.equal(occSymbol("ewz", "2027-03-19", "P", 30), "EWZ270319P00030000");
  assert.equal(multiplierFor("MU270716C01000000"), 100);
  assert.equal(multiplierFor("MES=F"), 5);
  assert.equal(multiplierFor("AAPL"), 1);
  assert.equal(normalizeSymbol("mu270716c01000000"), "MU270716C01000000");
});

test("vendido: abre short, recompra e realiza", () => {
  const base = { name: "x", session: "pregão", chat_id: "g", created_at: 0, currency: "BRL", fx: 1, mult: 1, trader: "Tom Barbosa", symbol: "PETR4.SA" };
  const b = buildBooks([{ ...base, id: 1, side: "sell", qty: 100, price: 40 }, { ...base, id: 2, side: "buy", qty: 60, price: 35 }], NAMES, 1_000_000).get("Tom Barbosa")!;
  assert.equal(b.realized, 300); // 60 × (40 − 35)
  assert.equal(b.cash, 1_000_000 + 4000 - 2100);
  assert.deepEqual([b.holdings[0].legs![0].qty, b.holdings[0].costBrl], [-40, -1600]);
});

test("carteiras importadas de 18/12 batem com a última marcação", async () => {
  const start = loadStart("veft-start")!;
  const offline = (async () => { throw new Error("offline"); }) as typeof fetch;
  const books = await markBooks(buildBooks([], NAMES, 1_000_000, start), 1_000_000, offline, start.date);
  for (const b of books) assert.ok(Math.abs(b.total - start.totals[b.trader]) < 0.02, `${b.trader}: ${b.total} vs ${start.totals[b.trader]}`);
  assert.deepEqual(books.map((b) => b.trader), ["Felipe Rosset", "Tom Barbosa", "Felipe Viseu", "Ed Safdie"]);
  const cdi = books[0].holdings.find((h) => h.id === "cdi")!;
  assert.ok(accrue(cdi.accrual!, "2026-12-21") > 180_365.95); // CDI rende
  assert.equal(businessDays("2026-12-18", "2026-12-21"), 1);
});

test("estrutura importada: nova marca e encerramento", () => {
  const s = new Store(":memory:");
  const start = loadStart("veft-start")!;
  s.addAdjustment({ trader: "Felipe Viseu", holding_id: "usdils", type: "mark", value_brl: 40_000 });
  s.addAdjustment({ trader: "Felipe Viseu", holding_id: "gold-dig", type: "close", value_brl: -1_000 });
  const b = storeBooks(s, NAMES, 1_000_000, start).get("Felipe Viseu")!;
  assert.equal(b.holdings.find((h) => h.id === "usdils")!.lastValueBrl, 40_000);
  assert.equal(b.holdings.some((h) => h.id === "gold-dig"), false);
  assert.ok(Math.abs(b.cash - (800_924.58 - 1_000)) < 1e-6);
  assert.ok(Math.abs(b.realized - (46_555.24 + (-1_000 - 26_822.77))) < 1e-6);
});

test("combinados e quem é quem ficam gravados", async () => {
  const { Store } = await import("../src/db.ts");
  const s = new Store(":memory:");
  s.linkSender("123lid", "Tom Barbosa");
  assert.equal(s.traderFor("123lid"), "Tom Barbosa");
  s.addNote("Tom Barbosa", "nvda", "stop 7% abaixo da máxima");
  const n2 = s.addNote("Tom Barbosa", "nvda", "stop 8% abaixo da máxima");
  s.addNote(null, null, "temporada 2027 começa 4/1");
  assert.deepEqual(s.notes("Tom Barbosa").map((n) => n.text), ["stop 8% abaixo da máxima", "temporada 2027 começa 4/1"]);
  assert.equal(s.notes("Ed Safdie").length, 1);
  assert.ok(s.removeNote(n2.id));
});

test("feriado e dia calmo: só a mensagem das 9h, sem updates nem ranking", () => {
  const kinds = (date: string, weekday: number, hour: number) => dueJobs({ date, weekday, hour, minute: 0 }).map((j) => `${j.kind}${j.hour}`);
  assert.deepEqual(kinds("2026-12-31", 4, 9), ["market9"]);
  assert.deepEqual(kinds("2026-12-31", 4, 12), []);
  assert.deepEqual(kinds("2026-12-31", 4, 19), ["snapshot19"]);
  assert.deepEqual(kinds("2027-01-18", 1, 16), []);
  assert.deepEqual(kinds("2027-01-04", 1, 12), ["market12"]);
});

test("temporada 2027: começa zerada em US$, caixa rende T-bill e o passado fica de fora", async () => {
  const { loadConfig } = await import("../src/config.ts");
  const { accrueInterest } = await import("../src/routines.ts");
  const { cashInterest, daysBetween } = await import("../src/season.ts");
  const cfg = loadConfig({ PARTICIPANTS: "Ana;Beto" });
  assert.equal(cfg.season.currency, "USD");
  assert.equal(cfg.season.start, "2027-01-04");
  const store = new Store(":memory:");
  store.addLeagueTrade({ trader: "Ana", side: "buy", symbol: "AAPL", name: "Apple", currency: "USD", qty: 10, price: 200, fx: 5.5, mult: 1, session: "pregão", chat_id: "g" }, 1000);
  store.saveSnapshot("2026-12-30", "Ana", 1_100_000);
  store.since = { at: 2000, day: "2027-01-04" };
  assert.equal(store.leagueTrades().length, 0);
  assert.equal(store.snapshots().length, 0);
  const rate = async () => 0.036;
  await accrueInterest(store, cfg, "2026-12-31", rate); // antes do início: nada
  assert.equal(store.interest().length, 0);
  await accrueInterest(store, cfg, "2027-01-04", rate);
  await accrueInterest(store, cfg, "2027-01-04", rate); // mesmo dia não credita duas vezes
  await accrueInterest(store, cfg, "2027-01-07", rate); // pulou dias: credita os 3
  const ana = store.interest().filter((r) => r.trader === "Ana");
  assert.equal(ana.length, 2);
  assert.ok(Math.abs(ana[0].amount - 100) < 1e-6); // 1M × 3,6% / 360
  assert.ok(Math.abs(ana[1].amount - cashInterest(1_000_100, 0.036, 3)) < 1e-6);
  const b = storeBooks(store, ["Ana", "Beto"], cfg.initialCash, null).get("Ana")!;
  assert.ok(Math.abs(b.cash - (1_000_000 + ana[0].amount + ana[1].amount)) < 1e-6);
  assert.equal(cashInterest(-5000, 0.04, 10), 0);
  assert.equal(daysBetween("2027-01-01", "2027-01-04"), 3);
});

test("ranking em dólar", () => {
  const t = rankingText([{ trader: "Ana", cash: 0, realized: 0, total: 1_010_000, returnPct: 1, holdings: [], stale: false }], "2027-01-04", "", "USD");
  assert.match(t, /US\$\s?1\.010\.000/);
});
