// Vivi no WhatsApp: conecta como aparelho conectado da linha da Vivi e responde quando chamada.

import makeWASocket, { Browsers, DisconnectReason, downloadMediaMessage, fetchLatestBaileysVersion, normalizeMessageContent, useMultiFileAuthState, type WASocket } from "baileys";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pino from "pino";
import { Agent } from "./agent.ts";
import { digits, loadConfig } from "./config.ts";
import { Store } from "./db.ts";
import { cleanMentions, extractIncoming, messageKind, packMessage, unpackMessage, type BotIds } from "./extract.ts";
import { decide, isInstinct, isOwner, looksLikeTrade, marketChatter, seemsInstinct } from "./gate.ts";
import { resolveTrader } from "./league.ts";
import { setBaseCurrency } from "./market.ts";
import { SEASONS, seasonStart } from "./season.ts";
import { Tasks, type SendResult } from "./tasks.ts";
import { looksLikeCode, looksLikeDecision, OpenChats } from "./open.ts";
import { Hold } from "./hold.ts";
import { startRoutines } from "./routines.ts";
import { archivedSeasons, dashData, dashHtml } from "./dash.ts";

const cfg = loadConfig();
const store = new Store(cfg.dataDir);
const log = (...a: unknown[]) => console.log(new Date().toISOString(), ...a);

// Virada de temporada: na primeira vez que a de 2027 sobe, guarda a de 2026 (painel congelado + cópia do banco) e zera a liga.
const season = cfg.season;
if (season.id !== "2026") {
  const job = `season-${season.id}`;
  if (store.jobAt(job) == null) {
    const old = SEASONS["2026"];
    setBaseCurrency(old.currency);
    const frozen = await dashData(store, { ...cfg, season: old, initialCash: old.initialCash }, false).catch((e) => (log("arquivo 2026 falhou", e?.message), null));
    if (frozen) writeFileSync(join(cfg.dataDir, "season-2026.json"), frozen);
    store.backup(join(cfg.dataDir, `archive-2026-${Date.now()}.db`));
    store.claimJob(job);
    log(`temporada ${season.id}: 2026 arquivada e liga zerada`);
  }
  store.since = { at: store.jobAt(job)!, day: season.start };
}
if (existsSync(join(cfg.dataDir, "season-2026.json")) && season.id !== "2026") archivedSeasons.push({ id: "2026", label: SEASONS["2026"].label });
setBaseCurrency(season.currency);
const start = seasonStart(season);
// histórico: a última marcação importada vira o primeiro ponto do gráfico
if (start) {
  const have = new Set(store.snapshots().map((s) => `${s.day}|${s.trader}`));
  const seed = { ...(start.history ?? {}), [start.date]: start.totals };
  for (const [day, totals] of Object.entries(seed)) for (const [trader, total] of Object.entries(totals)) if (!have.has(`${day}|${trader}`)) store.saveSnapshot(day, trader, total);
}
// combinado que o Tom fez no grupo antes da memória existir (21/12)
if (store.claimJob("seed-tom-stop-2026-12-21")) store.addNote("Tom Barbosa", null, "Regra de stop do Tom (combinada no grupo em 21/12): stop móvel 7% abaixo da máxima desde a compra, nunca abaixo de 93% do preço de compra. Vale para as ações dele; atingiu, propor a venda para ele confirmar.");
const agent = new Agent(store, cfg, start);

let sock: WASocket | null = null;
let connected = false;
let connectedAt = 0;
let lastNewContactAt = 0;
let bot: BotIds = { pn: cfg.phoneNumber, lid: "" };
const queues = new Map<string, Promise<void>>(); // uma resposta por vez em cada chat
let repliesThisHour: number[] = [];
// Comentários espontâneos (sem chamarem a Vivi) no grupo da liga: no máximo 1 a cada 10 min e 12 por dia.
let unpromptedAt: number[] = [];
const canChimeIn = () => {
  const now = Date.now();
  unpromptedAt = unpromptedAt.filter((t) => t > now - 86_400_000);
  return unpromptedAt.length < 12 && !unpromptedAt.some((t) => t > now - 10 * 60_000);
};

/** Baixa a foto da mensagem (até 5 MB) para a Vivi ver. */
async function imageOf(raw: any): Promise<{ data: string; mediaType: string } | undefined> {
  const img = normalizeMessageContent(raw.message)?.imageMessage;
  if (!img || Number(img.fileLength ?? 0) > 5_000_000) return undefined;
  try {
    const buf = (await downloadMediaMessage(raw, "buffer", {})) as Buffer;
    const mediaType = /png|webp|gif/.test(img.mimetype ?? "") ? img.mimetype!.split(";")[0] : "image/jpeg";
    return { data: buf.toString("base64"), mediaType };
  } catch {
    return undefined;
  }
}
const MAX_REPLIES_PER_HOUR = 60;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const typingDelay = (text: string) => Math.min(6000, 1500 + text.length * 25);

/** Envio com "digitando..." antes, para parecer uma pessoa e não disparar alarmes. */
async function sendWithTyping(jid: string, text: string, quoted?: any): Promise<void> {
  if (jid.endsWith("@g.us")) return sendNow(jid, text, quoted);
  // No privado, uma mensagem de cada vez e com intervalo: rajada para várias pessoas parece spam.
  const mine = privateLine.then(async () => {
    await sleep(Math.max(0, lastPrivateAt + PRIVATE_GAP_MS - Date.now()));
    await sendNow(jid, text, quoted);
    lastPrivateAt = Date.now();
  });
  privateLine = mine.catch(() => {});
  return mine;
}

const PRIVATE_GAP_MS = 8000;
let privateLine: Promise<void> = Promise.resolve();
let lastPrivateAt = 0;

async function sendNow(jid: string, text: string, quoted?: any): Promise<void> {
  if (!sock) throw new Error("WhatsApp desconectado");
  if (!cfg.privateChats && !jid.endsWith("@g.us")) throw new Error("privado desligado (PRIVATE_CHATS)");
  if (!jid.endsWith("@g.us") && !canSendTo(jid)) throw new Error("privado pausado pelo WhatsApp");
  await sock.presenceSubscribe(jid).catch(() => {});
  await sock.sendPresenceUpdate("composing", jid).catch(() => {});
  await sleep(typingDelay(text));
  await sock.sendPresenceUpdate("paused", jid).catch(() => {});
  await sock.sendMessage(jid, { text }, quoted ? { quoted } : undefined);
}

/** Mensagem para um número que pode não ter falado com a Vivi: confere se tem WhatsApp e respeita o teto diário. */
async function sendToNew(toNumber: string, text: string): Promise<SendResult> {
  const fail = (message: string): SendResult => ({ ok: false, message });
  if (cfg.mode !== "live") return fail("Modo simulação: nada foi enviado.");
  if (!cfg.privateChats) return fail("Envio no privado desligado.");
  if (!cfg.newContacts && !store.hasInbound(`${toNumber}@s.whatsapp.net`)) return fail("Escrever a contato novo está desligado (NEW_CONTACTS): o WhatsApp remove a Vivi quando ela faz isso.");
  if (hold.locked()) return fail("O WhatsApp pausou os envios no privado por algumas horas. Tente de novo mais tarde.");
  if (!sock || !connected) return fail("WhatsApp desconectado.");
  if (store.outboundToday() >= cfg.maxOutboundPerDay) return fail(`Limite de ${cfg.maxOutboundPerDay} envios em 24h atingido.`);
  const [found] = (await sock.onWhatsApp(toNumber)) ?? [];
  if (!found?.exists) return fail("Esse número não tem WhatsApp.");
  if (!store.hasInbound(found.jid)) lastNewContactAt = Date.now();
  await sendWithTyping(found.jid, text);
  store.logOutbound(toNumber);
  // A resposta pode chegar só com o id interno (LID), então guarda os dois.
  const lid = await sock.signalRepository.lidMapping.getLIDForPN(found.jid).catch(() => null);
  return { ok: true, message: "Mensagem enviada.", jid: found.jid, lid: lid ?? "" };
}
const sendToNumber = async (toNumber: string, text: string) => (await sendToNew(toNumber, text)).message;

const hold = new Hold({
  store, log, connected: () => connected,
  strict: () => store.jobAt("hold-replies-2") != null,
  check: () => sock!.fetchAccountReachoutTimelock(),
  replay: (data, more) => {
    const raw = unpackMessage(data);
    return enqueue(raw.key?.remoteJid ?? "", () => handle(raw, { replay: true, more }));
  },
});
/** Com a restrição ativa, só dá para responder a quem já escreveu. */
const canSendTo = (jid: string) => !hold.blocked() && (!hold.locked() || store.hasInbound(jid));
const QUIET_START_MS = 60_000; // logo depois de conectar, a Vivi não puxa conversa: só envia a fila depois disso
const tasks = new Tasks({ store, cfg, log, run: (r, content) => agent.runCustom(r, content), sendNew: sendToNew, send: (jid, text) => sendWithTyping(jid, text), ready: () => connected && cfg.privateChats && !hold.blocked() && Date.now() - connectedAt > QUIET_START_MS, newLocked: () => hold.locked(), canSend: canSendTo });
const open = new OpenChats({ store, cfg, log, run: (r, content) => agent.runCustom(r, content), flush: () => tasks.flush() });
// Ao religar o privado depois da queda de 31/12, o que tinha ficado na fila não sai.
if (cfg.mode === "live" && cfg.privateChats && store.claimJob("private-relaunch-2026-12-31")) log(`privado religado: ${store.dropUnsent()} aviso(s) antigo(s) descartado(s)`);

async function handle(raw: any, opts: { replay?: boolean; more?: boolean } = {}): Promise<void> {
  const m = extractIncoming(raw, bot);
  if (!m) return;
  if (cfg.mode === "live" && cfg.privateChats && !m.isGroup && !m.fromMe && (m.text.trim() || m.media)) {
    if (opts.replay ? hold.blocked() && hold.keep(m.chatId, () => packMessage(raw)) : hold.keep(m.chatId, () => packMessage(raw))) return;
    store.noteInbound(m.chatId, m.senderNumber && `${m.senderNumber}@s.whatsapp.net`);
  }
  if (!m.isGroup && !m.senderNumber && m.chatId.endsWith("@lid")) {
    // O WhatsApp às vezes entrega só o id interno (LID): procura o número real para o portão reconhecer.
    const pn = await sock?.signalRepository.lidMapping.getPNForLID(m.chatId).catch(() => null);
    if (pn) m.senderNumber = digits(pn.split("@")[0].split(":")[0]);
  }
  // Quem está em PEOPLE conversa no privado como a própria pessoa, nunca como participante da liga.
  const person = m.isGroup ? undefined : cfg.people.get(m.senderNumber);
  // No privado, o nome do perfil não prova nada: só quem está liberado é reconhecido como participante.
  const outsider = !m.isGroup && !cfg.allowedSenders.has(m.senderNumber);
  let trader = person || outsider ? null : store.traderFor(m.senderId ?? "");
  if (!trader && !person && !outsider) {
    trader = resolveTrader(cfg.participants, m.senderNumber, m.senderName);
    if (trader && m.senderId) store.linkSender(m.senderId, trader); // aprende quem é quem uma vez e não esquece
  }
  const name = person?.name ?? trader ?? (m.senderName?.trim() || (m.senderNumber ? `+${m.senderNumber}` : "Alguém"));
  const quote = m.quotedText ? ` [respondendo a ${m.quotedFromBot ? "você (Vivi)" : "uma mensagem"}: "${m.quotedText.slice(0, 300)}"]` : "";
  const hasImage = !!normalizeMessageContent(raw.message)?.imageMessage;
  const line = `${name}: ${hasImage ? "[foto] " : ""}${cleanMentions(m.text, bot, cfg.botName) || (hasImage ? "(sem legenda)" : "")}${quote}`;
  // Nos grupos permitidos a Vivi guarda toda a conversa (texto e aviso de foto), para ter contexto quando for chamada.
  const keepContext = m.isGroup && cfg.allowedGroups.has(m.chatId) && !m.fromMe && (!!m.text.trim() || hasImage);
  if (keepContext) store.addMessage(m.chatId, "user", line);

  const owner = !m.isGroup && !person && isOwner(cfg, m.senderNumber);
  // Mesma conversa privada sempre pela mesma chave, venha a mensagem pelo número ou pelo LID.
  const chatKey = !m.isGroup && m.senderNumber ? `${m.senderNumber}@s.whatsapp.net` : m.chatId;
  const deciding = owner && open.pending().length > 0 && looksLikeDecision(m.text, m.quotedText);
  // Conversa que o Felipe começou à mão no celular da Vivi, para um pedido que estava guardado.
  if (cfg.mode === "live" && cfg.privateChats && !m.isGroup && !isInstinct(cfg, m) && !owner && (m.text.trim() || m.media)) tasks.onDirect(m.senderNumber, m.chatId, m.fromMe, m.text.trim() || `[${m.media}]`);
  const task = m.isGroup || deciding ? null : store.openTaskFor(m.senderNumber, m.senderId ?? "", m.chatId);
  let d = decide(cfg, m, !!task);
  // No grupo da liga, pedido claro de trade de um participante também vale sem marcar a Vivi.
  if (d.action === "ignore" && d.reason === "not_called") {
    const confirming = m.text.trim().length <= 40 && !!trader && store.hasPending(trader);
    const tradeAsk = m.isGroup && m.chatId === cfg.tradingGroup && looksLikeTrade(m.text);
    if (confirming || tradeAsk) d = decide(cfg, { ...m, mentionsBot: true });
  }
  // No grupo da liga, foto ou conversa de mercado: a Vivi olha e decide se vale comentar.
  let unprompted = false;
  if (m.isGroup && m.chatId === cfg.tradingGroup && !m.fromMe && d.action === "ignore" && (d.reason === "not_called" || (d.reason === "no_text" && hasImage))) {
    if ((hasImage || marketChatter(m.text)) && canChimeIn()) {
      d = decide(cfg, { ...m, text: m.text || "[foto]", mentionsBot: true });
      unprompted = d.action !== "ignore";
    }
  }
  if (d.action === "ignore") {
    if (d.reason === "not_called" && m.isGroup) log("grupo: mensagem sem chamar a Vivi");
    else if (!m.isGroup && (d.reason === "sender_not_allowed" || (d.reason === "no_text" && !isInstinct(cfg, m))) && seemsInstinct(m.text, raw.verifiedBizName || m.senderName)) {
      // Única exceção à regra de não registrar números: sem isto não dá para saber qual número liberar em INSTINCT_NUMBERS.
      log(`mensagem do Instinct (?) de remetente não liberado: ${m.senderNumber || "sem número"} (id ${m.chatId}, formato ${messageKind(raw)})`);
    } else if (d.reason === "no_text") log("ignored no_text", m.isGroup ? "grupo" : "privado", messageKind(raw));
    else if (d.reason !== "from_me") log("ignored", d.reason);
    return;
  }
  if (d.action === "simulate") {
    log("simulate ok", d.kind, m.isGroup ? m.chatId : "");
    return;
  }

  if (d.kind === "contact") {
    // Só guarda; quem responde é o ciclo dos pedidos, que espera a pessoa terminar de escrever.
    await sock?.readMessages([raw.key]).catch(() => {});
    return tasks.onContact(task!, m.text.trim() || `[enviou ${m.media} sem texto; você não consegue abrir]`);
  }

  if (d.kind === "open") {
    if (looksLikeCode(m.text, m.senderName)) return log("privado aberto: mensagem de código, ignorada");
    await sock?.readMessages([raw.key]).catch(() => {});
    const text = m.text.trim() ? `${hasImage ? "[foto que você não vê] " : ""}${m.text.trim()}${quote}` : `[enviou ${m.media} sem texto; você não consegue abrir]`;
    return open.onMessage(chatKey, m.senderNumber, m.senderName?.trim() ?? "", text, opts.more).catch((e) => log("privado aberto: erro", e instanceof Error ? e.message.slice(0, 200) : ""));
  }

  repliesThisHour = repliesThisHour.filter((t) => t > Date.now() - 3600_000);
  if (repliesThisHour.length >= MAX_REPLIES_PER_HOUR) return log("rate limited");
  repliesThisHour.push(Date.now());

  if (d.kind === "instinct") {
    await sock?.readMessages([raw.key]).catch(() => {});
    return tasks.onInstinct(chatKey, m.text);
  }

  if (!keepContext) store.addMessage(chatKey, "user", line);
  if (opts.more) return; // vem outra da mesma pessoa logo atrás: responde só na última
  await sock?.readMessages([raw.key]).catch(() => {});
  // O Felipe pode pedir recados e reservas, e decidir as mensagens que a Vivi perguntou se eram para responder.
  const errands = owner ? tasks.errands(chatKey, m.senderNumber) : undefined;
  const consults = owner ? open.forOwner() : null;
  try {
    const reply = await agent.reply({
      chatId: chatKey,
      senderName: name,
      senderId: m.senderId ?? "",
      trader,
      person,
      onWorking: unprompted ? undefined : () => sendWithTyping(m.chatId, "Checando 👀"),
      sendMessage: person && isOwner(cfg, person.number) ? sendToNumber : undefined,
      errands: errands && consults
        ? { tools: [...errands.tools, ...consults.tools], exec: (n, input) => (n === "answer_consult" ? consults.exec : errands.exec)(n, input), note: `${errands.note}\n${consults.note}` }
        : errands,
      image: hasImage ? await imageOf(raw) : undefined,
      unprompted,
    });
    if (unprompted) {
      unpromptedAt.push(Date.now());
      log(reply ? "grupo: comentou sem ser chamada" : "grupo: olhou e ficou quieta");
    }
    if (!reply) return;
    await sendWithTyping(m.chatId, reply, raw);
    store.addMessage(chatKey, "assistant", reply);
  } catch (e) {
    log("reply error", e instanceof Error ? e.message.slice(0, 300) : "unknown");
  }
}

const seen = new Set<string>(); // ids já tratados
/** Mensagem privada que chegou enquanto a Vivi reiniciava (o WhatsApp entrega como "append"). As que ela mesma manda têm id 3EB0... */
function missedPrivate(raw: any): boolean {
  const { remoteJid = "", fromMe, id = "" } = raw.key ?? {};
  return /@(s\.whatsapp\.net|lid)$/.test(remoteJid) && !(fromMe && id.startsWith("3EB0")) && Number(raw.messageTimestamp ?? 0) * 1000 > Date.now() - 6 * 3600_000;
}

/** Uma mensagem por vez em cada conversa. */
function enqueue(chat: string, job: () => Promise<void>): Promise<void> {
  const next = (queues.get(chat) ?? Promise.resolve()).then(job).catch((e) => log("handle error", e?.message));
  queues.set(chat, next);
  return next;
}

async function connect(): Promise<void> {
  const authDir = join(cfg.dataDir, "auth");
  // RESET_AUTH=<qualquer texto novo> apaga o login uma única vez (para parear de novo).
  const reset = process.env.RESET_AUTH?.trim();
  const marker = join(cfg.dataDir, "reset-done");
  if (reset && (!existsSync(marker) || readFileSync(marker, "utf8") !== reset)) {
    rmSync(authDir, { recursive: true, force: true });
    mkdirSync(cfg.dataDir, { recursive: true });
    writeFileSync(marker, reset);
    log("login apagado (RESET_AUTH), vou pedir código novo");
  }
  let { state, saveCreds } = await useMultiFileAuthState(authDir);
  if (!state.creds.registered) {
    // Ainda não pareado: começa do zero para não reaproveitar um pareamento pela metade.
    rmSync(authDir, { recursive: true, force: true });
    ({ state, saveCreds } = await useMultiFileAuthState(authDir));
  }
  const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined as any }));
  sock = makeWASocket({
    auth: state,
    version,
    browser: Browsers.macOS("Chrome"),
    logger: pino({ level: process.env.LOG_LEVEL || "warn" }),
    markOnlineOnConnect: false, // não aparece "online" o tempo todo no celular
    syncFullHistory: false,
  });
  sock.ev.on("creds.update", saveCreds);

  let pairingRequested = false;
  // Se em 40s não abrir nem pedir pareamento, derruba e tenta de novo.
  const watchdog = setTimeout(() => {
    log("watchdog: registrado?", state.creds.registered);
    if (!state.creds.registered) {
      log("sem resposta do WhatsApp em 40s; reinicie o serviço para tentar de novo");
    }
  }, 40_000);
  sock.ev.on("connection.update", async ({ connection, lastDisconnect, qr, reachoutTimeLock }) => {
    if (connection) connected = connection === "open";
    if (connection === "open") connectedAt = Date.now();
    if (reachoutTimeLock) {
      log("restrição do WhatsApp a novas conversas:", JSON.stringify(reachoutTimeLock));
      hold.update(reachoutTimeLock);
    }
    if (connection) log("conexão:", connection);
    // Primeira vez: em vez de QR code, pede um código para digitar no celular.
    if ((qr || connection === "connecting") && !state.creds.registered && !pairingRequested) {
      pairingRequested = true;
      await sleep(3000);
      if (!cfg.phoneNumber) {
        log("Defina VIVI_PHONE_NUMBER para gerar o código de pareamento.");
      } else {
        try {
          log("pedindo código de pareamento...");
          const code = await sock!.requestPairingCode(cfg.phoneNumber);
          clearTimeout(watchdog);
          const show = () => !state.creds.registered && log(`CÓDIGO DE PAREAMENTO: ${code}`);
          const again = setInterval(show, 20_000);
          setTimeout(() => clearInterval(again), 180_000);
          log(`CÓDIGO DE PAREAMENTO: ${code}  (WhatsApp Business > Aparelhos conectados > Conectar com número de telefone)`);
        } catch (e) {
          log("não consegui pedir o código de pareamento; tento de novo na reconexão", e instanceof Error ? e.message : "");
        }
      }
    }
    if (connection === "open") {
      clearTimeout(watchdog);
      const me = sock!.user;
      bot = { pn: digits((me?.id ?? "").split(":")[0].split("@")[0]) || cfg.phoneNumber, lid: (me?.lid ?? "").split(":")[0].split("@")[0] };
      log(`conectado (modo ${cfg.mode})`);
      // Aviso único no grupo da liga: ANNOUNCE_ID novo + ANNOUNCE_TEXT (use \n para quebrar linha).
      const annId = process.env.ANNOUNCE_ID?.trim();
      const annText = process.env.ANNOUNCE_TEXT?.replace(/\\n/g, "\n").trim();
      if (cfg.mode === "live" && cfg.tradingGroup && annId && annText && store.claimJob(`announce-${annId}`)) {
        setTimeout(() => sendWithTyping(cfg.tradingGroup, annText).then(() => { store.addMessage(cfg.tradingGroup, "assistant", annText); log("aviso enviado no grupo"); }).catch((e) => log("aviso falhou", e?.message)), 5000);
      }
      // Aprende o LID do Instinct, para reconhecê-lo mesmo quando a mensagem vier sem o número.
      for (const n of cfg.instinctNumbers) {
        const lid = await sock!.signalRepository.lidMapping.getLIDForPN(`${n}@s.whatsapp.net`).catch(() => null);
        log(`canal do Instinct ligado${lid ? " (LID conhecido)" : ""}`);
        // O Instinct pode segurar um pedido até a Vivi escrever. INSTINCT_HELLO_ID novo = ela escreve uma vez.
        const hello = process.env.INSTINCT_HELLO_ID?.trim();
        if (cfg.mode === "live" && cfg.privateChats && hello) setTimeout(() => void tasks.hello(`${n}@s.whatsapp.net`, hello), 5000);
      }
      log(`privado ${cfg.openPrivate ? "ligado para qualquer pessoa" : cfg.privateChats ? "ligado" : "desligado (só grupos)"}`);
      // Pergunta se o WhatsApp está limitando esta conta (o resultado chega em connection.update); até lá, o privado espera.
      await hold.recheck();
      const groups = await sock!.groupFetchAllParticipating().catch(() => ({}));
      for (const g of Object.values(groups) as any[]) {
        log(`grupo: ${g.subject} -> ${g.id}${cfg.allowedGroups.has(g.id) ? " (permitido)" : ""}`);
      }
    }
    if (connection === "close") {
      clearTimeout(watchdog);
      const code = (lastDisconnect?.error as any)?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        // Caiu com a restrição ativa: a partir do próximo pareamento, nem respostas saem enquanto houver restrição.
        // A não ser que a causa provável seja um contato novo que ela acabou de procurar.
        if (cfg.privateChats && connectedAt && hold.restricted() && Date.now() - lastNewContactAt > 10 * 60_000 && store.claimJob("hold-replies-2")) log("caiu durante a restrição: da próxima vez o privado inteiro espera");
        log("A Vivi foi desconectada no celular. Apague a pasta data/auth e pareie de novo.");
        return;
      }
      if (!state.creds.registered) {
        // Sem pareamento: não fica pedindo código sem parar (o WhatsApp bloqueia com rate-overlimit).
        log("não pareado; parado. Reinicie o serviço quando for digitar o código.", code ?? "");
        return;
      }
      log("conexão caiu, reconectando em 5s", code ?? "", (lastDisconnect?.error as any)?.message?.slice(0, 120) ?? "");
      await sleep(5000);
      connect().catch((e) => log("erro ao reconectar", e?.message));
    }
  });

  // Ao parear de novo, o WhatsApp manda o histórico recente: dele só interessam respostas a pedidos em aberto.
  sock.ev.on("messaging-history.set", async ({ messages }) => {
    if (cfg.mode !== "live" || !cfg.privateChats) return;
    const recent = messages.filter((r) => !r.key?.fromMe && Number(r.messageTimestamp ?? 0) * 1000 > Date.now() - 48 * 3600_000).sort((a, b) => Number(a.messageTimestamp) - Number(b.messageTimestamp));
    for (const raw of recent) {
      const m = extractIncoming(raw as any, bot);
      if (!m || m.isGroup || (!m.text.trim() && !m.media)) continue;
      const pn = m.senderNumber ? null : await sock?.signalRepository.lidMapping.getPNForLID(m.chatId).catch(() => null);
      const number = m.senderNumber || (pn ? digits(pn.split("@")[0].split(":")[0]) : "");
      const task = store.openTaskFor(number, m.senderId ?? "", m.chatId);
      if (!task || !tasks.onMissedContact(task, m.text.trim() || `[enviou ${m.media} sem texto; você não consegue abrir]`, Number(raw.messageTimestamp) * 1000)) continue;
      store.noteInbound(m.chatId, number && `${number}@s.whatsapp.net`, task.contact_jid);
      if (raw.key?.id) seen.add(raw.key.id);
      log(`pedido #${task.id}: resposta recuperada do histórico`);
    }
  });

  sock.ev.on("messages.upsert", ({ messages, type }) => {
    for (const raw of messages) {
      if (type !== "notify" && !missedPrivate(raw)) continue;
      const id = raw.key?.id;
      if (id && seen.has(id)) continue;
      if (id) seen.add(id);
      if (seen.size > 2000) seen.delete(seen.values().next().value!);
      void enqueue(raw.key?.remoteJid ?? "", () => handle(raw));
    }
  });
}

// Endpoint para outros apps (ex.: Instinct) pedirem envio: POST /send {"to":"5511...","text":"..."} com Authorization: Bearer <SEND_API_TOKEN>
createServer(async (req, res) => {
  if (req.url === "/health") return void res.end("ok");
  if (req.method === "GET" && (req.url === "/" || req.url === "/index.html")) {
    return void res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" }).end(dashHtml);
  }
  if (req.method === "GET" && req.url === "/api/dash/2026" && archivedSeasons.length) {
    return void res.writeHead(200, { "content-type": "application/json", "cache-control": "max-age=3600" }).end(readFileSync(join(cfg.dataDir, "season-2026.json")));
  }
  if (req.method === "GET" && req.url === "/api/dash") {
    try {
      return void res.writeHead(200, { "content-type": "application/json", "cache-control": "no-cache" }).end(await dashData(store, cfg));
    } catch (e) {
      return void res.writeHead(500).end("erro");
    }
  }
  if (req.method !== "POST" || req.url !== "/send") return void res.writeHead(404).end();
  if (cfg.sendApiToken.length < 24 || req.headers.authorization !== `Bearer ${cfg.sendApiToken}`) return void res.writeHead(401).end();
  let body = "";
  for await (const chunk of req) body += chunk;
  try {
    const { to, text } = JSON.parse(body);
    if (!to || !text) return void res.writeHead(400).end("to e text são obrigatórios");
    const result = await sendToNumber(digits(String(to)), String(text));
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ result }));
  } catch {
    res.writeHead(400).end("JSON inválido");
  }
}).listen(cfg.port, () => log(`http na porta ${cfg.port}`));

if (cfg.mode === "live") {
  tasks.start();
  // Pedidos registrados pela configuração: ERRANDS_ID novo + ERRANDS (lista JSON com os campos de start_task).
  const instinct = [...cfg.instinctNumbers][0];
  if (process.env.ERRANDS_ID && process.env.ERRANDS && instinct && cfg.privateChats) {
    try {
      await tasks.seed(`${instinct}@s.whatsapp.net`, process.env.ERRANDS_ID.trim(), JSON.parse(process.env.ERRANDS));
    } catch (e) {
      log("ERRANDS inválido", e instanceof Error ? e.message.slice(0, 120) : "");
    }
  }
  if (cfg.privateChats) setInterval(() => void hold.tick(), 20_000);
}
startRoutines({ store, cfg, agent, log, send: async (jid, text) => { await sendWithTyping(jid, text); store.addMessage(jid, "assistant", text); } });

connect().catch((e) => {
  log("falha ao iniciar", e?.message);
  process.exit(1);
});
