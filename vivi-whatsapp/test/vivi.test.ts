import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.ts";
import { callsBot, decide, type Incoming } from "../src/gate.ts";
import { extractIncoming } from "../src/extract.ts";
import { positions, unrealized } from "../src/trading.ts";
import { getQuote, normalizePair, parseAwesome } from "../src/quotes.ts";
import { Store } from "../src/db.ts";

const GROUP = "120363000000000001@g.us";
const cfg = (extra: Record<string, string> = {}) =>
  loadConfig({ ALLOWED_GROUPS: GROUP, ALLOWED_SENDERS: "5511999999999", OWNER_NUMBERS: "5511999999999", ANTHROPIC_API_KEY: "k", ...extra });
const base: Incoming = { chatId: GROUP, isGroup: true, senderNumber: "5511888888888", text: "Vivi, compra 1000 dólares", fromMe: false, mentionsBot: false };

test("modo padrão é simulação", () => {
  assert.equal(cfg().mode, "simulate");
  assert.equal(cfg({ AGENT_MODE: "LIVE" }).mode, "simulate");
  assert.equal(cfg({ AGENT_MODE: "live" }).mode, "live");
});

test("chamar a Vivi pelo nome", () => {
  for (const t of ["Vivi, quero comprar dólar", "vivi quanto tá o euro?", "@Vivi oi", "VIVI!"]) assert.ok(callsBot(t, "Vivi"), t);
  for (const t of ["vivian chegou", "falei com a vivi ontem", ""]) assert.ok(!callsBot(t, "Vivi"), t);
});

test("grupos: só os permitidos e só quando chamam a Vivi", () => {
  assert.deepEqual(decide(cfg(), base), { action: "simulate", kind: "group" });
  assert.deepEqual(decide(cfg({ AGENT_MODE: "live" }), base), { action: "live", kind: "group" });
  assert.deepEqual(decide(cfg(), { ...base, text: "bom dia gente" }), { action: "ignore", reason: "not_called" });
  assert.deepEqual(decide(cfg(), { ...base, text: "olha isso", mentionsBot: true }), { action: "simulate", kind: "group" });
  assert.deepEqual(decide(cfg(), { ...base, chatId: "999@g.us" }), { action: "ignore", reason: "group_not_allowed" });
  assert.deepEqual(decide(cfg(), { ...base, fromMe: true }), { action: "ignore", reason: "from_me" });
});

test("privado: só remetentes permitidos; live exige a chave do Claude", () => {
  const dm = { ...base, chatId: "5511999999999@s.whatsapp.net", isGroup: false, senderNumber: "5511999999999" };
  assert.deepEqual(decide(cfg(), dm), { action: "simulate", kind: "private" });
  assert.deepEqual(decide(cfg(), { ...dm, senderNumber: "5511777777777" }), { action: "ignore", reason: "sender_not_allowed" });
  assert.deepEqual(decide(cfg(), { ...dm, senderNumber: "" }), { action: "ignore", reason: "sender_not_allowed" });
  assert.deepEqual(decide(cfg({ AGENT_MODE: "live", ANTHROPIC_API_KEY: "" }), dm), { action: "ignore", reason: "missing_config" });
});

test("lê mensagem de grupo com LID, menção e número real", () => {
  const bot = { pn: "5511927504724", lid: "111222333" };
  const raw: any = {
    key: { remoteJid: GROUP, participant: "444555@lid", participantAlt: "5511888888888@s.whatsapp.net", fromMe: false },
    pushName: "Ana",
    message: { extendedTextMessage: { text: "@111222333 quanto tá o dólar?", contextInfo: { mentionedJid: ["111222333@lid"] } } },
  };
  assert.deepEqual(extractIncoming(raw, bot), { chatId: GROUP, isGroup: true, senderNumber: "5511888888888", senderName: "Ana", text: "@111222333 quanto tá o dólar?", fromMe: false, mentionsBot: true });
  const reply: any = { key: { remoteJid: GROUP, participant: "5511888888888@s.whatsapp.net" }, message: { extendedTextMessage: { text: "e agora?", contextInfo: { participant: "5511927504724@s.whatsapp.net" } } } };
  assert.equal(extractIncoming(reply, bot)?.mentionsBot, true);
  assert.equal(extractIncoming({ key: { remoteJid: "status@broadcast" } } as any, bot), null);
});

test("posição e resultado com preço médio", () => {
  const t = (side: "buy" | "sell", amount: number, price: number, id = 0) => ({ id, chat_id: "g", trader: "Ana", side, pair: "USD-BRL", amount, price, created_at: 0 });
  const [p] = positions([t("buy", 1000, 5.0), t("buy", 1000, 6.0), t("sell", 500, 6.5)]);
  assert.equal(p.amount, 1500);
  assert.equal(p.avgPrice, 5.5);
  assert.equal(p.realized, 500);
  assert.equal(unrealized(p, 6.0), 750);
  const [flat] = positions([t("buy", 100, 5), t("sell", 100, 4)]);
  assert.deepEqual([flat.amount, flat.avgPrice, flat.realized], [0, 0, -100]);
  const [flip] = positions([t("buy", 100, 5), t("sell", 300, 6)]);
  assert.deepEqual([flip.amount, flip.avgPrice, flip.realized], [-200, 6, 100]);
});

test("cotação: pares e reserva do Banco Central", async () => {
  assert.equal(normalizePair("dólar"), "USD-BRL");
  assert.equal(normalizePair("usdbrl"), "USD-BRL");
  assert.equal(normalizePair("BTC"), "BTC-BRL");
  assert.deepEqual(parseAwesome("USD-BRL", { USDBRL: { bid: "5.61", ask: "5.62", timestamp: "1766246400" } })?.ask, 5.62);
  const fakeFetch = (async (url: string) => {
    if (url.includes("awesomeapi")) throw new Error("offline");
    return new Response(JSON.stringify([{ data: "18/12/2026", valor: "5.6807" }]));
  }) as typeof fetch;
  const q = await getQuote("dolar", fakeFetch);
  assert.equal(q.bid, 5.6807);
  assert.equal(q.time, "2026-12-18");
});

test("banco: histórico, trades e teto de envios", () => {
  const s = new Store(":memory:");
  s.addMessage("c", "user", "Ana: oi");
  s.addMessage("c", "assistant", "oi Ana");
  assert.deepEqual(s.recentMessages("c", 10).map((m) => m.role), ["user", "assistant"]);
  s.addTrade({ chat_id: "c", trader: "Ana", side: "buy", pair: "USD-BRL", amount: 10, price: 5 });
  assert.equal(s.trades("c").length, 1);
  s.logOutbound("5511");
  assert.equal(s.outboundToday(), 1);
});
