// Cotações em tempo quase real. AwesomeAPI (grátis, sem chave) e, para dólar, o PTAX do Banco Central como reserva.

export interface Quote {
  pair: string; // "USD-BRL"
  bid: number; // preço de compra
  ask: number; // preço de venda
  time: string; // ISO
  source: string;
}

export function normalizePair(input: string): string {
  const s = input.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase().replace(/[^A-Z]/g, "");
  const aliases: Record<string, string> = { DOLAR: "USD", DOLLAR: "USD", EURO: "EUR", REAL: "BRL", REAIS: "BRL", BITCOIN: "BTC", LIBRA: "GBP" };
  for (const [k, v] of Object.entries(aliases)) if (s === k) return `${v}-BRL`;
  if (s.length === 6) return `${s.slice(0, 3)}-${s.slice(3)}`;
  if (s.length === 3) return `${s}-BRL`;
  return input.toUpperCase();
}

export function parseAwesome(pair: string, data: any): Quote | null {
  const q = data?.[pair.replace("-", "")];
  if (!q) return null;
  const bid = Number(q.bid), ask = Number(q.ask);
  if (!Number.isFinite(bid) || !Number.isFinite(ask)) return null;
  const time = q.timestamp ? new Date(Number(q.timestamp) * 1000).toISOString() : new Date().toISOString();
  return { pair, bid, ask, time, source: "AwesomeAPI" };
}

export async function getQuote(input: string, fetchFn: typeof fetch = fetch): Promise<Quote> {
  const pair = normalizePair(input);
  try {
    const res = await fetchFn(`https://economia.awesomeapi.com.br/json/last/${pair}`);
    if (res.ok) {
      const q = parseAwesome(pair, await res.json());
      if (q) return q;
    }
  } catch {
    // cai para a reserva
  }
  if (pair === "USD-BRL") {
    const res = await fetchFn("https://api.bcb.gov.br/dados/serie/bcdata.sgs.1/dados/ultimos/1?formato=json");
    const [row] = (await res.json()) as { data: string; valor: string }[];
    const v = Number(row.valor);
    const [d, m, y] = row.data.split("/");
    return { pair, bid: v, ask: v, time: `${y}-${m}-${d}`, source: "Banco Central (PTAX de fechamento)" };
  }
  throw new Error(`Não encontrei cotação para ${pair}`);
}
