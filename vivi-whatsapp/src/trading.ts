// Simulação de trading: posição e resultado de cada pessoa a partir dos trades registrados.

import type { Trade } from "./db.ts";

export interface Position {
  trader: string;
  pair: string;
  amount: number; // quantidade em aberto (negativa = vendido)
  avgPrice: number; // preço médio da posição em aberto
  realized: number; // resultado já realizado, na moeda de cotação
}

/** Preço médio: compras somam ao custo; vendas realizam resultado contra o preço médio. */
export function positions(trades: Trade[]): Position[] {
  const map = new Map<string, Position>();
  for (const t of trades) {
    const key = `${t.trader}|${t.pair}`;
    const p = map.get(key) ?? { trader: t.trader, pair: t.pair, amount: 0, avgPrice: 0, realized: 0 };
    const signed = t.side === "buy" ? t.amount : -t.amount;
    if (p.amount === 0 || Math.sign(signed) === Math.sign(p.amount)) {
      // aumenta a posição na mesma direção
      const total = Math.abs(p.amount) + Math.abs(signed);
      p.avgPrice = (p.avgPrice * Math.abs(p.amount) + t.price * Math.abs(signed)) / total;
      p.amount += signed;
    } else {
      // reduz ou inverte a posição
      const closing = Math.min(Math.abs(signed), Math.abs(p.amount));
      p.realized += closing * (t.price - p.avgPrice) * Math.sign(p.amount);
      const remaining = p.amount + signed;
      if (Math.sign(remaining) !== Math.sign(p.amount) && remaining !== 0) p.avgPrice = t.price;
      if (remaining === 0) p.avgPrice = 0;
      p.amount = remaining;
    }
    map.set(key, p);
  }
  return [...map.values()];
}

export const unrealized = (p: Position, price: number) => p.amount * (price - p.avgPrice);
