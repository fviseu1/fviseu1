// Temporadas da liga VEFT Investing. A de 2026 (em reais) foi treino e fica arquivada; a de 2027 é em dólar.

import { loadStart, type LeagueStart } from "./league.ts";

export interface Season {
  id: string;
  label: string;
  start: string; // AAAA-MM-DD do primeiro pregão
  currency: "BRL" | "USD"; // moeda em que tudo é avaliado
  initialCash: number;
  startFile: string | null; // carteiras importadas do sistema antigo (só 2026)
  cashYield: boolean; // caixa não investido rende T-bill de 3 meses
}

export const SEASONS: Record<string, Season> = {
  "2026": { id: "2026", label: "Temporada 2026 (treino)", start: "2026-11-30", currency: "BRL", initialCash: 1_000_000, startFile: "veft-start", cashYield: false },
  "2027": { id: "2027", label: "Temporada 2027", start: "2027-01-04", currency: "USD", initialCash: 1_000_000, startFile: null, cashYield: true },
};

export function currentSeason(env: Record<string, string | undefined> = process.env): Season {
  return SEASONS[env.SEASON?.trim() || "2027"] ?? SEASONS["2027"];
}

/** Carteiras importadas que valem para a temporada (só a de 2026 tem). */
export const seasonStart = (s: Season): LeagueStart | null => (s.startFile ? loadStart(s.startFile) : null);

export const money = (v: number, currency: string, digits = 0) =>
  v.toLocaleString("pt-BR", { style: "currency", currency, minimumFractionDigits: digits, maximumFractionDigits: digits });

export const currencyName = (c: string) => (c === "USD" ? "dólares" : "reais");

/** Juros simples do caixa (ACT/360) para um número de dias corridos. Caixa negativo não rende. */
export const cashInterest = (cash: number, rateAA: number, days: number) => (cash > 0 && days > 0 ? (cash * rateAA * days) / 360 : 0);

/** Dias corridos entre duas datas AAAA-MM-DD. */
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);
