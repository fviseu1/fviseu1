import { test } from "node:test";
import assert from "node:assert/strict";
import { proto } from "baileys";
import { Store } from "../src/db.ts";
import { extractIncoming, packMessage, unpackMessage } from "../src/extract.ts";
import { Hold, MARGIN_MS, RECHECK_MS } from "../src/hold.ts";

function setup(strict = true) {
  const store = new Store(":memory:");
  const clock = { t: 1_000_000 };
  const done: [string, boolean][] = [];
  let checks = 0;
  let answer: () => void = () => {};
  const hold = new Hold({ store, log: () => {}, connected: () => true, strict: () => strict, now: () => clock.t, check: async () => { checks++; answer(); }, replay: async (d, more) => void done.push([d, more]) });
  return { store, clock, done, hold, checks: () => checks, onCheck: (f: () => void) => { answer = f; } };
}

test("restrição: guarda, espera o fim, confere de novo e só então trata, uma por ciclo", async () => {
  const s = setup();
  assert.equal(s.hold.restricted(), false);
  assert.equal(s.hold.locked(), true); // antes da resposta do WhatsApp, espera
  const end = s.clock.t + 6 * 3600_000;
  s.onCheck(() => s.hold.update({ isActive: true, timeEnforcementEnds: new Date(end) }));
  await s.hold.recheck();
  assert.equal(s.hold.restricted(), true);
  for (const [c, d] of [["ana", "1"], ["ana", "2"], ["bia", "3"]]) assert.equal(s.hold.keep(c, () => d), true);
  s.clock.t = end + MARGIN_MS - 1;
  await s.hold.tick();
  assert.equal(s.checks(), 1);
  // ainda ativa no horário previsto: continua esperando
  s.clock.t = end + MARGIN_MS;
  await s.hold.tick();
  assert.equal(s.checks(), 2);
  assert.equal(s.done.length, 0);
  s.onCheck(() => s.hold.update({ isActive: false }));
  s.clock.t += RECHECK_MS;
  await s.hold.tick();
  assert.equal(s.hold.locked(), false);
  await s.hold.tick();
  assert.deepEqual(s.done, [["1", true]]);
  // com uma da Ana ainda na espera, a nova dela entra atrás; a de outra pessoa passa direto
  assert.equal(s.hold.keep("ana", () => "4"), true);
  assert.equal(s.hold.keep("caio", () => "5"), false);
  for (let i = 0; i < 5; i++) await s.hold.tick();
  assert.deepEqual(s.done, [["1", true], ["2", true], ["3", false], ["4", false]]);
});

test("se não der para consultar, segue em espera e tenta de novo", async () => {
  const s = setup();
  s.onCheck(() => { throw new Error("x"); });
  await s.hold.recheck();
  await s.hold.tick();
  assert.equal(s.checks(), 1);
  s.clock.t += RECHECK_MS;
  await s.hold.tick();
  assert.equal(s.checks(), 2);
  assert.equal(s.hold.locked(), true);
});

test("mensagem guardada volta igual, com o número alternativo", () => {
  const raw = { key: { remoteJid: "777@lid", remoteJidAlt: "5531977770002@s.whatsapp.net", id: "A", fromMe: false }, pushName: "Ana", message: proto.Message.fromObject({ extendedTextMessage: { text: "oi ✨" } }) };
  const back = unpackMessage(packMessage(raw));
  const bot = { pn: "1", lid: "2" };
  assert.deepEqual(extractIncoming(back, bot), extractIncoming(raw as any, bot));
  assert.equal(extractIncoming(back, bot)!.senderNumber, "5531977770002");
});

test("sem o modo estrito, respostas saem durante a restrição, mas só depois de saber o estado", async () => {
  const s = setup(false);
  assert.equal(s.hold.keep("ana", () => "1"), true); // ainda sem resposta do WhatsApp
  s.hold.update({ isActive: true, timeEnforcementEnds: new Date(s.clock.t + 3600_000) });
  assert.deepEqual([s.hold.locked(), s.hold.blocked()], [true, false]);
  assert.equal(s.hold.keep("bia", () => "2"), false);
  await s.hold.tick();
  assert.deepEqual(s.done, [["1", false]]);
});
