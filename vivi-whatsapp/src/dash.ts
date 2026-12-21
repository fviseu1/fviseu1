// Dashboard público (só leitura) da liga: GET / mostra a página, GET /api/dash traz os dados.

import { readFileSync } from "node:fs";
import type { Config } from "./config.ts";
import type { Store } from "./db.ts";
import { loadStart, markBooks, storeBooks } from "./league.ts";
import { spTime } from "./routines.ts";

export const dashHtml = readFileSync(new URL("./dash.html", import.meta.url), "utf8");

let cached: { at: number; body: string } | null = null;

export async function dashData(store: Store, cfg: Config): Promise<string> {
  if (cached && Date.now() - cached.at < 60_000) return cached.body;
  const names = cfg.participants.map((p) => p.name);
  const books = await markBooks(storeBooks(store, names, cfg.initialCash, loadStart()), cfg.initialCash);
  const today = spTime().date;
  // histórico: fechamentos salvos + o valor de agora como ponto de hoje
  const history = store.snapshots().filter((s) => s.day !== today);
  for (const b of books) history.push({ day: today, trader: b.trader, total: b.total });
  const trades = store.leagueTrades().slice(-40).reverse().map(({ chat_id: _c, ...t }) => t);
  const body = JSON.stringify({ updatedAt: new Date().toISOString(), initialCash: cfg.initialCash, participants: names, books, history, trades });
  cached = { at: Date.now(), body };
  return body;
}
