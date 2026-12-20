import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { parseIncoming, parseStatuses, splitForWhatsApp, verifySignature } from "../src/whatsapp.ts";
import { extractHandoff, toTurns } from "../src/history.ts";

const secret = "app-secret";
const sign = (body: string) => "sha256=" + createHmac("sha256", secret).update(body).digest("hex");

test("aceita assinatura correta e recusa as erradas", async () => {
  const body = '{"a":1}';
  assert.equal(await verifySignature(body, sign(body), secret), true);
  assert.equal(await verifySignature(body + " ", sign(body), secret), false);
  assert.equal(await verifySignature(body, null, secret), false);
  assert.equal(await verifySignature(body, "sha1=abc", secret), false);
});

test("lê mensagem de texto e nome do contato; ignora status", () => {
  const payload = {
    object: "whatsapp_business_account",
    entry: [
      {
        changes: [
          {
            field: "messages",
            value: {
              metadata: { phone_number_id: "123" },
              contacts: [{ wa_id: "5511999999999", profile: { name: "Ana" } }],
              messages: [{ id: "wamid.1", from: "5511999999999", type: "text", text: { body: "Oi, vocês abrem sábado?" } }],
            },
          },
          { field: "messages", value: { statuses: [{ id: "wamid.0", status: "delivered" }] } },
        ],
      },
    ],
  };
  assert.deepEqual(parseIncoming(payload), [
    { id: "wamid.1", from: "5511999999999", name: "Ana", type: "text", text: "Oi, vocês abrem sábado?", phoneNumberId: "123" },
  ]);
  assert.deepEqual(parseIncoming({}), []);
});

test("mensagem de imagem chega sem texto", () => {
  const [m] = parseIncoming({ entry: [{ changes: [{ field: "messages", value: { messages: [{ id: "x", from: "1", type: "image", image: {} }] } }] }] });
  assert.equal(m.type, "image");
  assert.equal(m.text, undefined);
});

test("quebra textos longos sem passar do limite", () => {
  const long = Array.from({ length: 300 }, (_, i) => `linha ${i} com algum texto`).join("\n");
  const parts = splitForWhatsApp(long, 1000);
  assert.ok(parts.length > 1);
  assert.ok(parts.every((p) => p.length <= 1000));
  assert.equal(parts.join("\n"), long);
});

test("junta mensagens seguidas e começa pelo cliente", () => {
  const turns = toTurns([
    { role: "assistant", content: "olá" },
    { role: "user", content: "oi" },
    { role: "user", content: "tudo bem?" },
    { role: "assistant", content: "tudo!" },
  ]);
  assert.deepEqual(turns, [
    { role: "user", content: "oi\ntudo bem?" },
    { role: "assistant", content: "tudo!" },
  ]);
});

test("tira o marcador de atendimento humano", () => {
  assert.deepEqual(extractHandoff("Vou chamar alguém.\n[[HUMANO]]", "[[HUMANO]]"), { text: "Vou chamar alguém.", handoff: true });
  assert.deepEqual(extractHandoff("Abrimos às 9h.", "[[HUMANO]]"), { text: "Abrimos às 9h.", handoff: false });
});

test("lê aviso de falha de entrega com o motivo", () => {
  const payload = { entry: [{ changes: [{ field: "messages", value: { statuses: [
    { id: "wamid.9", status: "failed", recipient_id: "5511999999999", errors: [{ code: 131026, title: "Message undeliverable", error_data: { details: "x" } }] },
    { id: "wamid.8", status: "delivered", recipient_id: "5511999999999" },
  ] } }] }] };
  assert.deepEqual(parseStatuses(payload), [
    { messageId: "wamid.9", status: "failed", recipient: "5511999999999", errors: [{ code: 131026, title: "Message undeliverable", message: undefined, details: "x" }] },
    { messageId: "wamid.8", status: "delivered", recipient: "5511999999999", errors: [] },
  ]);
});
