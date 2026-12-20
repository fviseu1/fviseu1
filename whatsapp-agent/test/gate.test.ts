import { test } from "node:test";
import assert from "node:assert/strict";
import { decide, modeOf } from "../src/gate.ts";
import type { IncomingMessage } from "../src/whatsapp.ts";

const env = {
  WHATSAPP_APP_SECRET: "s",
  WEBHOOK_VERIFY_TOKEN: "v",
  WHATSAPP_PHONE_ID: "1472271379308727",
  ALLOWED_SENDERS: "5511999999999",
};
const msg: IncomingMessage = { id: "wamid.1", from: "5511999999999", type: "text", text: "oi", phoneNumberId: "1472271379308727" };

test("modo padrão é simulação; só 'live' liga de verdade", () => {
  assert.equal(modeOf({}), "simulate");
  assert.equal(modeOf({ AGENT_MODE: "Live" }), "simulate");
  assert.equal(modeOf({ AGENT_MODE: "live" }), "live");
});

test("simulação aceita só o remetente e o Phone Number ID configurados", () => {
  assert.deepEqual(decide(env, msg), { action: "simulate" });
  assert.deepEqual(decide(env, { ...msg, from: "5511888888888" }), { action: "ignore", reason: "sender_not_allowed" });
  assert.deepEqual(decide(env, { ...msg, phoneNumberId: "999" }), { action: "ignore", reason: "wrong_phone_number_id" });
  assert.deepEqual(decide(env, { ...msg, phoneNumberId: undefined }), { action: "ignore", reason: "wrong_phone_number_id" });
});

test("configuração faltando ignora tudo", () => {
  for (const key of Object.keys(env)) {
    assert.deepEqual(decide({ ...env, [key]: "" }, msg), { action: "ignore", reason: "missing_config" }, key);
  }
  assert.deepEqual(decide({ ...env, ALLOWED_SENDERS: " , " }, msg), { action: "ignore", reason: "missing_config" });
});

test("modo live exige também o token do WhatsApp e a chave do Claude", () => {
  const live = { ...env, AGENT_MODE: "live" };
  assert.deepEqual(decide(live, msg), { action: "ignore", reason: "missing_config" });
  assert.deepEqual(decide({ ...live, WHATSAPP_TOKEN: "t", ANTHROPIC_API_KEY: "k" }, msg), { action: "live" });
});
