// Dashboard público (só leitura) da liga: GET / mostra a página, GET /api/dash traz os dados.

import { readFileSync } from "node:fs";
import type { Config } from "./config.ts";
import type { Store } from "./db.ts";
import { loadStart, markBooks, storeBooks, type Holding } from "./league.ts";
import { fxToBrl, isOccOption } from "./market.ts";
import { spTime } from "./routines.ts";

export const dashHtml = readFileSync(new URL("./dash.html", import.meta.url), "utf8");

/** Classe do ativo, para a alocação da carteira. */
export function assetClass(h: Holding): string {
  if (h.kind === "accrual" || /\bUST\b|T-bill|CDI/i.test(h.label)) return "Renda fixa";
  if (h.kind === "manual") return /MES|futuro/i.test(h.label) ? "Futuros" : "Estruturas";
  const syms = (h.legs ?? []).map((l) => l.symbol);
  if (syms.some(isOccOption)) return "Opções";
  if (syms.some((s) => s.endsWith("=F"))) return "Futuros";
  if (syms.some((s) => /-(USD|BRL)$/.test(s))) return "Cripto";
  if (syms.some((s) => s.endsWith("=X"))) return "Câmbio";
  if (syms.some((s) => s.endsWith(".SA"))) return "Ações BR";
  return "Ações e ETFs EUA";
}

let cached: { at: number; body: string } | null = null;

export async function dashData(store: Store, cfg: Config): Promise<string> {
  if (cached && Date.now() - cached.at < 60_000) return cached.body;
  const names = cfg.participants.map((p) => p.name);
  const marked = await markBooks(storeBooks(store, names, cfg.initialCash, loadStart()), cfg.initialCash);
  const today = spTime().date;
  const snaps = store.snapshots();
  const history = snaps.filter((s) => s.day !== today);
  const prevDay = history.map((s) => s.day).sort().at(-1) ?? null;
  const books = marked.map((b) => {
    const prev = history.find((s) => s.day === prevDay && s.trader === b.trader)?.total ?? cfg.initialCash;
    return { ...b, dayPnl: b.total - prev, holdings: b.holdings.map((h) => ({ ...h, cls: assetClass(h) })) };
  });
  for (const b of books) history.push({ day: today, trader: b.trader, total: b.total });
  const trades = store.leagueTrades().slice(-60).reverse().map(({ chat_id: _c, ...t }) => t);
  const usdbrl = await fxToBrl("USD").catch(() => null);
  const cost = {
    today: store.usageSince(new Date(`${today}T00:00:00-03:00`).getTime()),
    month: store.usageSince(new Date(`${today.slice(0, 7)}-01T00:00:00-03:00`).getTime()),
  };
  const body = JSON.stringify({ cost, updatedAt: new Date().toISOString(), initialCash: cfg.initialCash, participants: names, usdbrl, prevDay, books, history, trades });
  cached = { at: Date.now(), body };
  return body;
}
