import { test } from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../src/config.ts";
import { callsBot, decide, type Incoming, marketChatter } from "../src/gate.ts";
import { extractIncoming } from "../src/extract.ts";
import { getQuote, normalizePair, parseAwesome } from "../src/quotes.ts";
import { Store } from "../src/db.ts";

const GROUP = "120363000000000001@g.us";
const cfg = (extra: Record<string, string> = {}) =>
  loadConfig({ PRIVATE_CHATS: "on", ALLOWED_GROUPS: GROUP, ALLOWED_SENDERS: "5511999999999", OWNER_NUMBERS: "5511999999999", ANTHROPIC_API_KEY: "k", ...extra });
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

test("privado desligado por padrão: ninguém passa, e os grupos seguem", () => {
  const off = { AGENT_MODE: "live", PRIVATE_CHATS: "" };
  const dm = { ...base, chatId: "5511999999999@s.whatsapp.net", isGroup: false, senderNumber: "5511999999999" };
  assert.deepEqual(decide(cfg(off), dm, true), { action: "ignore", reason: "private_off" });
  assert.deepEqual(decide(cfg(off), base), { action: "live", kind: "group" });
});

test("lê mensagem de grupo com LID, menção e número real", () => {
  const bot = { pn: "5511927504724", lid: "111222333" };
  const raw: any = {
    key: { remoteJid: GROUP, participant: "444555@lid", participantAlt: "5511888888888@s.whatsapp.net", fromMe: false },
    pushName: "Ana",
    message: { extendedTextMessage: { text: "@111222333 quanto tá o dólar?", contextInfo: { mentionedJid: ["111222333@lid"] } } },
  };
  assert.deepEqual(extractIncoming(raw, bot), { chatId: GROUP, isGroup: true, senderNumber: "5511888888888", senderId: "5511888888888", senderName: "Ana", text: "@111222333 quanto tá o dólar?", fromMe: false, mentionsBot: true });
  const reply: any = { key: { remoteJid: GROUP, participant: "5511888888888@s.whatsapp.net" }, message: { extendedTextMessage: { text: "e agora?", contextInfo: { participant: "5511927504724@s.whatsapp.net" } } } };
  assert.equal(extractIncoming(reply, bot)?.mentionsBot, true);
  assert.equal(extractIncoming({ key: { remoteJid: "status@broadcast" } } as any, bot), null);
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

test("custo: Sonnet 5.5 com cache e busca", async () => {
  const { costUsd } = await import("../src/agent.ts");
  const c = costUsd("claude-sonnet-5-5", { input: 1_000_000, cache_read: 1_000_000, cache_write: 0, output: 100_000, searches: 2 });
  assert.ok(Math.abs(c - (2 + 0.1 + 1 + 0.02)) < 1e-9);
});

test("pedido de trade sem marcar a Vivi", async () => {
  const { looksLikeTrade } = await import("../src/gate.ts");
  assert.equal(looksLikeTrade("Compra 100k BRL de ONON"), true);
  assert.equal(looksLikeTrade("vendo 50 NVDA"), true);
  assert.equal(looksLikeTrade("quanto tá o dólar?"), true);
  assert.equal(looksLikeTrade("compramos pizza hoje?"), false);
  assert.equal(looksLikeTrade("bom dia galera"), false);
});

test("Edmond vira Ed Safdie", async () => {
  const { resolveTrader, parseParticipants } = await import("../src/league.ts");
  const ps = parseParticipants("Felipe Viseu;Ed Safdie;Felipe Rosset;Tom Barbosa");
  assert.equal(resolveTrader(ps, undefined, "Edmond"), "Ed Safdie");
  assert.equal(resolveTrader(ps, undefined, "Felipe"), null);
});

test("resposta citando a Vivi traz o texto citado", () => {
  const raw: any = {
    key: { remoteJid: "120363@g.us", participant: "5511888@s.whatsapp.net", fromMe: false },
    pushName: "Edmond Safdie",
    message: { extendedTextMessage: { text: "Po preço piorou...", contextInfo: { participant: "5511927504724@s.whatsapp.net", quotedMessage: { conversation: "Ed, sua ordem de ONON..." } } } },
  };
  const m = extractIncoming(raw, { pn: "5511927504724", lid: "" })!;
  assert.equal(m.mentionsBot, true);
  assert.equal(m.quotedFromBot, true);
  assert.equal(m.quotedText, "Ed, sua ordem de ONON...");
});

test("conversa de mercado no grupo: a Vivi pode comentar mesmo sem ser chamada", () => {
  assert.equal(marketChatter("alguém viu o payroll hoje?"), true);
  assert.equal(marketChatter("o dólar disparou depois do Fed"), true);
  assert.equal(marketChatter("comprei mais NVDA ontem à noite"), true);
  assert.equal(marketChatter("feliz ano novo galera!!"), false);
  assert.equal(marketChatter("kkkkkk"), false);
  assert.equal(marketChatter("vamos jantar sexta"), false);
});
