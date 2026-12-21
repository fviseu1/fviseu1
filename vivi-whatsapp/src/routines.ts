// Rotinas automáticas da liga (horário de Brasília):
// - seg a sex 9h, 12h, 16h: resumo de mercado no grupo
// - seg a sex 19h: carteiras marcadas a mercado, ranking e link do dashboard
// - segunda 8h: balanços da semana e agenda macro EUA/Brasil
// - todo dia 19h: guarda o valor de cada carteira (histórico do dashboard), mesmo em simulação

import type { Agent } from "./agent.ts";
import type { Config } from "./config.ts";
import type { Store } from "./db.ts";
import { loadStart, markBooks, storeBooks, type MarkedBook } from "./league.ts";

export interface SpTime {
  date: string; // AAAA-MM-DD
  weekday: number; // 0 domingo ... 6 sábado
  hour: number;
  minute: number;
}

export function spTime(d = new Date()): SpTime {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23" })
      .formatToParts(d)
      .map((p) => [p.type, p.value]),
  );
  const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday);
  return { date: `${parts.year}-${parts.month}-${parts.day}`, weekday: wd, hour: Number(parts.hour), minute: Number(parts.minute) };
}

export type JobKind = "market" | "report" | "weekly" | "snapshot";

/** Quais rotinas cabem neste minuto (janela de 15 min para não perder por reinício). */
export function dueJobs(t: SpTime): { key: string; kind: JobKind; hour: number }[] {
  const out: { key: string; kind: JobKind; hour: number }[] = [];
  const weekday = t.weekday >= 1 && t.weekday <= 5;
  if (t.minute >= 15) return out;
  if (weekday && [9, 12, 16].includes(t.hour)) out.push({ key: `${t.date}-market-${t.hour}`, kind: "market", hour: t.hour });
  if (t.hour === 19) out.push({ key: `${t.date}-snapshot`, kind: "snapshot", hour: 19 });
  if (weekday && t.hour === 19) out.push({ key: `${t.date}-report`, kind: "report", hour: 19 });
  if (t.weekday === 1 && t.hour === 8) out.push({ key: `${t.date}-weekly`, kind: "weekly", hour: 8 });
  return out;
}

const brl = (v: number) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL", maximumFractionDigits: 0 });
const pct = (v: number) => `${v >= 0 ? "+" : ""}${v.toFixed(2).replace(".", ",")}%`;

export function rankingText(books: MarkedBook[], date: string, url: string): string {
  const [y, m, d] = date.split("-");
  const medals = ["🥇", "🥈", "🥉"];
  const lines = books.map((b, i) => `${medals[i] ?? `${i + 1}.`} ${b.trader}: ${brl(b.total)} (${pct(b.returnPct)})${b.stale ? " *" : ""}`);
  const stale = books.some((b) => b.stale) ? "\n* alguma cotação falhou; usei o custo" : "";
  return `*VEFT Investing · fechamento ${d}/${m}*\n${lines.join("\n")}${stale}${url ? `\n\nDashboard: ${url}/` : ""}`;
}

export async function snapshot(store: Store, cfg: Config, date: string): Promise<MarkedBook[]> {
  const names = cfg.participants.map((p) => p.name);
  const books = await markBooks(storeBooks(store, names, cfg.initialCash, loadStart()), cfg.initialCash);
  for (const b of books) store.saveSnapshot(date, b.trader, b.total);
  return books;
}

export function marketTask(hour: number): string {
  return `Escreva o update de mercado das ${hour}h para o grupo VEFT Investing.
Use web_search e get_quote: Ibovespa, S&P 500, Nasdaq, dólar, Treasury de 10 anos, bitcoin e 2 ou 3 notícias que mexem com o mercado hoje.
Use get_portfolio e destaque ativos que estão nas carteiras da liga, se tiverem notícia ou variação forte.
No máximo 8 linhas, estilo WhatsApp, sem links e sem recomendação. Comece com "📊 Update ${hour}h".`;
}

export const weeklyTask = `Escreva a agenda da semana para o grupo VEFT Investing.
Use web_search: balanços desta semana (EUA e Brasil) com dia e se é antes ou depois do pregão, destacando os ativos que estão nas carteiras da liga (use get_portfolio);
e os principais dados econômicos dos EUA e do Brasil da semana (dia e horário de Brasília).
Estilo WhatsApp, listas curtas, sem links. Comece com "🗓️ Agenda da semana".`;

export function startRoutines(deps: {
  store: Store;
  cfg: Config;
  agent: Agent;
  send: (jid: string, text: string) => Promise<void>;
  log: (...a: unknown[]) => void;
}): void {
  const { store, cfg, agent, send, log } = deps;
  const tick = async () => {
    const t = spTime();
    for (const job of dueJobs(t)) {
      if (!store.claimJob(job.key)) continue;
      try {
        if (job.kind === "snapshot") {
          await snapshot(store, cfg, t.date);
          log("rotina: histórico salvo");
          continue;
        }
        if (cfg.mode !== "live" || !cfg.tradingGroup) {
          log(`rotina ${job.kind} pulada (modo ${cfg.mode}${cfg.tradingGroup ? "" : ", sem TRADING_GROUP"})`);
          continue;
        }
        let text: string;
        if (job.kind === "report") text = rankingText(await snapshot(store, cfg, t.date), t.date, cfg.publicUrl);
        else text = await agent.compose(job.kind === "market" ? marketTask(job.hour) : weeklyTask);
        if (text) await send(cfg.tradingGroup, text);
        log(`rotina ${job.kind} enviada`);
      } catch (e) {
        log(`rotina ${job.kind} falhou`, e instanceof Error ? e.message.slice(0, 200) : "");
      }
    }
  };
  setInterval(() => void tick(), 60_000);
  void tick();
}
