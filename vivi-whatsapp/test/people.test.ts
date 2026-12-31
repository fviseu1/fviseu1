import { test } from "node:test";
import assert from "node:assert/strict";
import { Agent } from "../src/agent.ts";
import { loadConfig } from "../src/config.ts";
import { Store } from "../src/db.ts";
import { decide, isOwner, type Incoming } from "../src/gate.ts";
import { personPrompt } from "../src/prompt.ts";

const cfg = loadConfig({ PEOPLE: "Camila=+55 11 98888-0001; Gustavo=5531977770002;SemNumero=", ALLOWED_SENDERS: "5511999999999", OWNER_NUMBERS: "5511999999999,5511988880001", ANTHROPIC_API_KEY: "k", AGENT_MODE: "live", PRIVATE_CHATS: "on" });
const dm = (n: string): Incoming => ({ chatId: `${n}@s.whatsapp.net`, isGroup: false, senderNumber: n, text: "oi", fromMe: false, mentionsBot: false });
const camila = cfg.people.get("5511988880001")!;
const gustavo = cfg.people.get("5531977770002")!;

test("PEOPLE libera no privado, com ou sem o nono dígito, e mais ninguém", () => {
  for (const n of ["5511988880001", "5531977770002", "553177770002", "5511999999999"]) assert.equal(decide(cfg, dm(n)).action, "live", n);
  for (const n of ["5511988880009", ""]) assert.deepEqual(decide(cfg, dm(n)), { action: "ignore", reason: "sender_not_allowed" });
  assert.equal(cfg.people.get("553177770002")!.name, "Gustavo");
  assert.equal(loadConfig({}).people.size, 0);
  const off = loadConfig({ PEOPLE: "Camila=5511988880001", AGENT_MODE: "live", ANTHROPIC_API_KEY: "k" });
  assert.deepEqual(decide(off, dm("5511988880001")), { action: "ignore", reason: "private_off" });
});

test("envio a terceiros continua dependendo de OWNER_NUMBERS", () => {
  assert.equal(isOwner(cfg, camila.number), true);
  assert.equal(isOwner(cfg, gustavo.number), false);
  assert.match(personPrompt(cfg, "Camila", true), /send_whatsapp_message/);
  assert.doesNotMatch(personPrompt(cfg, "Gustavo", false), /send_whatsapp_message/);
});

test("notas pessoais não aparecem para outra pessoa nem nas rotinas do grupo", () => {
  const s = new Store(":memory:");
  s.addNote(null, null, "regra do grupo");
  const n = s.addPersonNote(camila.number, "aniversário da mãe 3/2");
  assert.deepEqual(s.personNotes(camila.number).map((x) => x.text), ["aniversário da mãe 3/2"]);
  assert.equal(s.personNotes(gustavo.number).length, 0);
  assert.deepEqual(s.notes().map((x) => x.text), ["regra do grupo"]);
  assert.deepEqual(s.notes(null).map((x) => x.text), ["regra do grupo"]);
  assert.equal(s.removePersonNote(gustavo.number, n.id), false);
  assert.equal(s.removePersonNote(camila.number, n.id), true);
});

test("quem não é da liga não alcança carteiras, e sem permissão não envia", async () => {
  const sent: string[] = [];
  const a = new Agent(new Store(":memory:"), cfg, null);
  const ctx = (canSend: boolean) => ({ chatId: "c", senderName: "x", trader: null, sendMessage: canSend ? async (to: string) => (sent.push(to), "Mensagem enviada.") : undefined });
  for (const t of ["get_portfolio", "propose_trade", "confirm_trade", "update_structure", "link_sender"]) assert.match(await a.personTool(camila, t, { trader: "Felipe Viseu" }, ctx(true)), /desconhecida/);
  assert.match(await a.personTool(gustavo, "send_whatsapp_message", { to_number: "5511", text: "oi" }, ctx(false)), /Sem permissão/);
  assert.equal(sent.length, 0);
  await a.personTool(camila, "send_whatsapp_message", { to_number: "5511", text: "oi" }, ctx(true));
  assert.deepEqual(sent, ["5511"]);
});
