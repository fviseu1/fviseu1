import { test } from "node:test";
import assert from "node:assert/strict";
import type { CustomRun } from "../src/agent.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { decide, type Incoming } from "../src/gate.ts";
import { CONSULT_TTL, looksLikeCode, looksLikeDecision, MAX_PER_CHAT_HOUR, OpenChats } from "../src/open.ts";

const OWNER = "5511999999999";
const env = { AGENT_MODE: "live", ANTHROPIC_API_KEY: "k", OWNER_NUMBERS: `${OWNER},5511988880001`, ALLOWED_SENDERS: OWNER, INSTINCT_NUMBERS: "15550001111" };
const cfg = loadConfig({ ...env, PRIVATE_CHATS: "all" });
const ANA = "5531977770002";
const CHAT = `${ANA}@s.whatsapp.net`;
const dm = (n: string, extra: Partial<Incoming> = {}): Incoming => ({ chatId: `${n}@s.whatsapp.net`, isGroup: false, senderNumber: n, senderId: n, text: "oi", fromMe: false, mentionsBot: false, ...extra });

type Step = (r: CustomRun, content: string) => Promise<string>;
function setup(steps: Step[]) {
  const store = new Store(":memory:");
  const clock = { t: Date.now() };
  const seen: string[] = [];
  let calls = 0;
  const open = new OpenChats({ store, cfg, log: () => {}, now: () => clock.t, flush: async () => {}, run: (r, c) => { calls++; seen.push(c); return (steps.shift() ?? (async () => "oi!"))(r, c); } });
  return { store, clock, open, seen, calls: () => calls, out: () => store.unsentMessages() };
}
const doubt: Step = async (r) => { await r.exec("ask_owner", { summary: "quer saber se o Felipe vai ao jantar" }); return "NADA"; };

test("portão: qualquer pessoa só passa com PRIVATE_CHATS=all; Felipe e Instinct seguem no caminho deles", () => {
  assert.deepEqual(decide(cfg, dm(ANA)), { action: "live", kind: "open" });
  assert.deepEqual(decide(cfg, dm("", { chatId: "777@lid", senderId: "777" })), { action: "live", kind: "open" });
  assert.deepEqual(decide(cfg, dm(ANA, { text: "", media: "áudio" })), { action: "live", kind: "open" });
  assert.deepEqual(decide(cfg, dm(ANA), true), { action: "live", kind: "contact" });
  assert.deepEqual(decide(cfg, dm(OWNER)), { action: "live", kind: "private" });
  assert.deepEqual(decide(cfg, dm("15550001111")), { action: "live", kind: "instinct" });
  for (const m of [dm(ANA, { text: "PEDIDO PARA VIVI\nNúmero: 1" }), dm(ANA, { senderName: "Instinct" }), dm("0", { chatId: "1@broadcast" })]) assert.equal(decide(cfg, m).action, "ignore");
  assert.deepEqual(decide(loadConfig({ ...env, PRIVATE_CHATS: "on" }), dm(ANA)), { action: "ignore", reason: "sender_not_allowed" });
  assert.deepEqual(decide(loadConfig(env), dm(ANA)), { action: "ignore", reason: "private_off" });
  assert.equal(decide(cfg, dm(ANA, { isGroup: true, chatId: "1@g.us" })).action, "ignore");
});

test("responde direto, só à própria pessoa, sem ferramenta de envio ou da liga", async () => {
  const s = setup([async (r) => {
    assert.deepEqual(r.tools.map((t) => t.name).sort(), ["ask_owner", "get_quote", "web_search"]);
    assert.match(await r.exec("start_task", {}), /desconhecida/);
    return "Oi, Ana!";
  }]);
  await s.open.onMessage(CHAT, ANA, "Ana", "oi");
  assert.deepEqual(s.out().map((m) => [m.chat_id, m.text]), [[CHAT, "Oi, Ana!"]]);
});

test("na dúvida pergunta ao Felipe; sim responde, não cala", async () => {
  const s = setup([doubt, async (_r, c) => { assert.match(c, /diz que eu vou/); return "Ele vai!"; }, doubt]);
  await s.open.onMessage(CHAT, ANA, "Ana", "o Felipe vem?");
  assert.equal(s.out().length, 1);
  assert.equal(s.out()[0].chat_id, `${OWNER}@s.whatsapp.net`);
  assert.match(s.out()[0].text, /Ana \(\+5531977770002\)[\s\S]*o Felipe vem\?[\s\S]*É pra responder\?/);
  assert.match(s.open.forOwner()!.note, /#1 Ana/);
  await s.open.forOwner()!.exec("answer_consult", { consult_id: 1, reply: true, instructions: "diz que eu vou" });
  assert.deepEqual([s.out()[1].chat_id, s.out()[1].text], [CHAT, "Ele vai!"]);
  assert.equal(s.open.forOwner(), null);
  await s.open.onMessage(CHAT, ANA, "Ana", "e amanhã?");
  await s.open.decide(2, false, "");
  assert.equal(s.out().length, 3); // só a segunda pergunta ao Felipe, nada para a Ana
  await s.open.onMessage(CHAT, ANA, "Ana", "??");
  assert.match(s.seen.at(-1)!, /mandou não responder/);
});

test("uma pergunta aberta por pessoa, e ela vence", async () => {
  const s = setup([doubt, doubt]);
  await s.open.onMessage(CHAT, ANA, "Ana", "1");
  await s.open.onMessage(CHAT, ANA, "Ana", "2");
  assert.equal(s.out().length, 1);
  s.clock.t += CONSULT_TTL + 1;
  assert.equal(s.open.forOwner(), null);
  assert.match(await s.open.decide(1, true, ""), /Não há/);
});

test("teto por conversa segura laço entre robôs, sem travar as outras pessoas", async () => {
  const s = setup([]);
  for (let i = 0; i < MAX_PER_CHAT_HOUR + 5; i++) await s.open.onMessage(CHAT, ANA, "Robô", "oi");
  assert.equal(s.calls(), MAX_PER_CHAT_HOUR);
  await s.open.onMessage("x@lid", "", "Bia", "oi");
  assert.equal(s.calls(), MAX_PER_CHAT_HOUR + 1);
});

test("códigos ficam de fora; sim e não valem como decisão", () => {
  assert.ok(looksLikeCode("Seu código de verificação é 000-000"));
  assert.ok(looksLikeCode("oi", "Instinct Sign-in"));
  assert.ok(!looksLikeCode("Oi, me liga no 11988887777?"));
  assert.ok(looksLikeDecision("Sim") && looksLikeDecision("não, ignora") && looksLikeDecision("fala que eu vou", "... É pra responder? ..."));
  assert.ok(!looksLikeDecision("nossa mesa é às 20h") && !looksLikeDecision("ok"));
});

test("religar descarta a fila antiga", () => {
  const s = new Store(":memory:");
  s.queueMessage(CHAT, "velho");
  assert.equal(s.dropUnsent(), 1);
  assert.equal(s.unsentMessages().length, 0);
});
