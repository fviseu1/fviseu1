// Cotações de ações (B3 e EUA), ETFs, cripto e câmbio pelo Yahoo Finance (sem chave).
// Nunca inventa preço: se a fonte não responder, devolve erro.

import { getQuote as getFxQuote } from "./quotes.ts";

export type Session = "pregão" | "pré-mercado" | "after-market" | "fechado";

export interface AssetQuote {
  symbol: string; // símbolo do Yahoo, ex.: PETR4.SA, AAPL, BTC-USD, USDBRL=X
  name: string;
  currency: string; // moeda do preço, ex.: BRL, USD
  price: number; // preço que vale agora (after-market se houver, senão último do pregão)
  regularPrice: number; // último preço do pregão regular
  previousClose: number | null;
  session: Session;
  time: string; // ISO do preço usado
  source: string;
}

/** "petr4" -> "PETR4.SA"; "aapl" -> "AAPL"; "bitcoin" -> "BTC-USD"; "dólar" -> "USDBRL=X". */
export function normalizeSymbol(input: string): string {
  const raw = input.trim();
  const plain = raw.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase();
  const aliases: Record<string, string> = {
    DOLAR: "USDBRL=X", DOLLAR: "USDBRL=X", USD: "USDBRL=X", EURO: "EURBRL=X", EUR: "EURBRL=X", LIBRA: "GBPBRL=X",
    BITCOIN: "BTC-USD", BTC: "BTC-USD", ETHEREUM: "ETH-USD", ETH: "ETH-USD", SOLANA: "SOL-USD", SOL: "SOL-USD",
    IBOV: "^BVSP", IBOVESPA: "^BVSP", "S&P": "^GSPC", SP500: "^GSPC", "S&P500": "^GSPC", NASDAQ: "^IXIC",
  };
  if (aliases[plain.replace(/\s/g, "")]) return aliases[plain.replace(/\s/g, "")];
  if (/^[A-Z]{4}\d{1,2}F?$/.test(plain)) return `${plain.replace(/F$/, "")}.SA`; // ticker da B3 (fracionário vira o normal)
  if (/^[A-Z]{3}-?BRL$/.test(plain)) return `${plain.replace("-", "")}=X`;
  return plain;
}

export const isFractional = (symbol: string) => symbol.endsWith("=X") || /-(USD|BRL|EUR)$/.test(symbol);

function sessionAt(meta: any, nowSec: number): Session {
  const p = meta?.currentTradingPeriod;
  const inside = (x: any) => x && nowSec >= x.start && nowSec < x.end;
  if (inside(p?.regular)) return "pregão";
  if (inside(p?.pre)) return "pré-mercado";
  if (inside(p?.post)) return "after-market";
  return "fechado";
}

/** Lê a resposta do endpoint chart do Yahoo. */
export function parseYahooChart(data: any, nowSec = Date.now() / 1000): AssetQuote | null {
  const r = data?.chart?.result?.[0];
  const meta = r?.meta;
  if (!meta || !Number.isFinite(Number(meta.regularMarketPrice))) return null;
  let currency = String(meta.currency ?? "").trim() || "USD";
  let scale = 1;
  if (currency === "GBp" || currency === "GBX") { currency = "GBP"; scale = 0.01; }
  const regularPrice = Number(meta.regularMarketPrice) * scale;
  let price = regularPrice;
  let time = new Date(Number(meta.regularMarketTime ?? nowSec) * 1000).toISOString();
  const session = sessionAt(meta, nowSec);
  // Último negócio fora do pregão (after-market/pré), se a série tiver.
  const ts: number[] = r.timestamp ?? [];
  const closes: (number | null)[] = r.indicators?.quote?.[0]?.close ?? [];
  const regEnd = meta.currentTradingPeriod?.regular?.end ?? Infinity;
  for (let i = ts.length - 1; i >= 0; i--) {
    const c = closes[i];
    if (c == null || !Number.isFinite(c)) continue;
    if (ts[i] >= regEnd || (session === "pré-mercado" && ts[i] < (meta.currentTradingPeriod?.regular?.start ?? 0))) {
      price = c * scale;
      time = new Date(ts[i] * 1000).toISOString();
    }
    break;
  }
  const prev = meta.chartPreviousClose ?? meta.previousClose;
  return {
    symbol: String(meta.symbol),
    name: String(meta.longName ?? meta.shortName ?? meta.symbol),
    currency,
    price,
    regularPrice,
    previousClose: prev == null ? null : Number(prev) * scale,
    session,
    time,
    source: "Yahoo Finance",
  };
}

const cache = new Map<string, { at: number; q: AssetQuote }>();

export async function getAssetQuote(input: string, fetchFn: typeof fetch = fetch, maxAgeMs = 30_000): Promise<AssetQuote> {
  const symbol = normalizeSymbol(input);
  const hit = cache.get(symbol);
  if (hit && Date.now() - hit.at < maxAgeMs) return hit.q;
  let q: AssetQuote | null = null;
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=5m&range=1d&includePrePost=true`;
    const res = await fetchFn(url, { headers: { "user-agent": "Mozilla/5.0", accept: "application/json" } });
    if (res.ok) q = parseYahooChart(await res.json());
  } catch {
    // tenta a reserva abaixo
  }
  if (!q && /^[A-Z]{3}BRL=X$/.test(symbol)) {
    const fx = await getFxQuote(`${symbol.slice(0, 3)}-BRL`, fetchFn);
    const mid = (fx.bid + fx.ask) / 2;
    q = { symbol, name: `${symbol.slice(0, 3)}/BRL`, currency: "BRL", price: mid, regularPrice: mid, previousClose: null, session: "pregão", time: fx.time, source: fx.source };
  }
  if (!q) throw new Error(`Não achei cotação para "${input}" (${symbol}). Confira o ticker.`);
  cache.set(symbol, { at: Date.now(), q });
  return q;
}

/** Quantos reais vale 1 unidade da moeda. */
export async function fxToBrl(currency: string, fetchFn: typeof fetch = fetch): Promise<number> {
  if (currency === "BRL") return 1;
  const q = await getAssetQuote(`${currency}BRL=X`, fetchFn, 60_000);
  return q.price;
}

let base = "BRL";
/** Moeda da liga (a temporada 2027 é em dólar). */
export const setBaseCurrency = (c: string) => void (base = c);
export const baseCurrency = () => base;

/** Quanto vale 1 unidade da moeda na moeda da liga. */
export async function fxToBase(currency: string, fetchFn: typeof fetch = fetch): Promise<number> {
  if (currency === base) return 1;
  if (base === "BRL") return fxToBrl(currency, fetchFn);
  if (currency === "BRL") return 1 / (await fxToBrl(base, fetchFn));
  try {
    return (await getAssetQuote(`${currency}${base}=X`, fetchFn, 60_000)).price;
  } catch {
    return (await fxToBrl(currency, fetchFn)) / (await fxToBrl(base, fetchFn));
  }
}

/** Opção listada nos EUA no formato OCC do Yahoo, ex.: MU270716C01000000. */
export const isOccOption = (symbol: string) => /^[A-Z]{1,6}\d{6}[CP]\d{8}$/.test(symbol);

const FUTURE_MULT: Record<string, number> = { "ES=F": 50, "MES=F": 5, "NQ=F": 20, "MNQ=F": 2, "GC=F": 100, "MGC=F": 10, "CL=F": 1000, "SI=F": 5000, "ZN=F": 1000 };

/** Quanto vale 1 ponto do preço: opção EUA = 100 ações, futuros pelo tamanho do contrato. */
export function multiplierFor(symbol: string): number {
  if (isOccOption(symbol)) return 100;
  return FUTURE_MULT[symbol] ?? 1;
}

/** Monta o símbolo OCC: occSymbol("MU", "2027-07-16", "C", 1000) = "MU270716C01000000". */
export function occSymbol(underlying: string, expiry: string, right: "C" | "P", strike: number): string {
  const [y, m, d] = expiry.split("-");
  return `${underlying.toUpperCase()}${y.slice(2)}${m}${d}${right}${String(Math.round(strike * 1000)).padStart(8, "0")}`;
}
