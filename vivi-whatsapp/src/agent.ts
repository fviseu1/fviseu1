// O cérebro da Vivi: chama o Claude com ferramentas de cotação, trades e envio de mensagens.

import Anthropic from "@anthropic-ai/sdk";
import type { Store } from "./db.ts";
import { markBooks, proposeTrade, storeBooks, type LeagueStart, type Proposal } from "./league.ts";
import { baseCurrency, fxToBase, getAssetQuote } from "./market.ts";
import { spTime } from "./routines.ts";
import { nowLine, personPrompt, systemPrompt } from "./prompt.ts";
import { digits, type Config, type Person } from "./config.ts";

type Tool = Anthropic.Beta.BetaTool;

/** Os campos internos terminam em Brl, mas guardam valores na moeda da liga: tira o sufixo para o modelo não se confundir. */
const neutral = (json: string) => (baseCurrency() === "BRL" ? json : json.replace(/(Brl|_brl)"/g, '"'));
type MessageParam = Anthropic.Beta.BetaMessageParam;

export const quoteTool: Tool = {
  name: "get_quote",
  description:
    "Cotação real de ação (B3 ou EUA), ETF, índice, cripto, câmbio, opção americana ou futuro. Tickers da B3 como PETR4, VALE3, BOVA11; EUA como AAPL, NVDA, SPY; cripto BTC-USD; câmbio USDBRL=X ou 'dólar'; futuros MES=F, ES=F, GC=F; opção americana no formato OCC: ativo + AAMMDD + C/P + strike×1000 em 8 dígitos, ex.: MU270716C01000000 = MU call 1000 vencendo 16/07/2027 (1 contrato = 100 ações). Mostra a sessão (pregão, after-market, fechado) e o valor na moeda da liga.",
  input_schema: { type: "object", properties: { symbol: { type: "string" } }, required: ["symbol"], additionalProperties: false },
  strict: true,
};
const proposeTool = (names: string[]): Tool => ({
  name: "propose_trade",
  description:
    "Prepara uma compra ou venda na liga com a cotação real de agora e confere caixa/posição. NÃO registra: depois mostre o preço e peça para a pessoa confirmar. Informe quantity OU amount (o outro null).",
  input_schema: {
    type: "object",
    properties: {
      trader: { type: "string", enum: names, description: "dono da carteira: sempre quem pediu" },
      side: { type: "string", enum: ["buy", "sell"] },
      symbol: { type: "string" },
      quantity: { type: ["number", "null"], description: "quantidade de ações/unidades" },
      amount: { type: ["number", "null"], description: "valor a investir/vender, na moeda da liga (US$ na temporada 2027)" },
    },
    required: ["trader", "side", "symbol", "quantity", "amount"],
    additionalProperties: false,
  },
  strict: true,
});
const confirmTool = (names: string[]): Tool => ({
  name: "confirm_trade",
  description: "Registra a última proposta de trade da pessoa, só depois que ela confirmou o preço nesta conversa. Propostas valem 15 minutos.",
  input_schema: { type: "object", properties: { trader: { type: "string", enum: names } }, required: ["trader"], additionalProperties: false },
  strict: true,
});
const cancelTool = (names: string[]): Tool => ({
  name: "cancel_trade",
  description: "Descarta a proposta de trade pendente da pessoa.",
  input_schema: { type: "object", properties: { trader: { type: "string", enum: names } }, required: ["trader"], additionalProperties: false },
  strict: true,
});
const portfolioTool: Tool = {
  name: "get_portfolio",
  description: "Carteiras da liga marcadas a mercado na moeda da liga (US$ na temporada 2027): caixa, posições, resultado e ranking. trader null traz todos.",
  input_schema: { type: "object", properties: { trader: { type: ["string", "null"] } }, required: ["trader"], additionalProperties: false },
  strict: true,
};
const linkTool = (names: string[]): Tool => ({
  name: "link_sender",
  description: "Grava de vez que a pessoa que está falando agora é o participante indicado. Use só quando ela disser claramente quem é (ex.: 'sou o Tom'). Depois disso ela é reconhecida sempre.",
  input_schema: { type: "object", properties: { trader: { type: "string", enum: names } }, required: ["trader"], additionalProperties: false },
  strict: true,
});
const noteTool = (names: string[]): Tool => ({
  name: "save_note",
  description:
    "Guarda um combinado para lembrar sempre: stop, regra de saída, preferência, acordo do grupo. trader null vale para o grupo todo. holding_id liga a nota a uma posição (ex.: o stop do NVDA) e substitui a nota anterior dessa posição. Escreva a regra completa, com números e data.",
  input_schema: {
    type: "object",
    properties: {
      trader: { type: ["string", "null"], description: `um de: ${names.join(", ")}; ou null para o grupo` },
      holding_id: { type: ["string", "null"], description: "id da posição, como em get_portfolio, ou null" },
      text: { type: "string" },
    },
    required: ["trader", "holding_id", "text"],
    additionalProperties: false,
  },
  strict: true,
});
const forgetTool: Tool = {
  name: "remove_note",
  description: "Apaga um combinado que deixou de valer, pelo id mostrado na lista de combinados.",
  input_schema: { type: "object", properties: { id: { type: "integer" } }, required: ["id"], additionalProperties: false },
  strict: true,
};
const structureTool = (names: string[]): Tool => ({
  name: "update_structure",
  description:
    "Para estruturas que não têm cotação automática (OTC, títulos, futuros importados) ou para encerrar uma posição importada: action 'mark' grava o valor atual na moeda da liga; 'close' encerra pelo valor recebido, na moeda da liga (negativo se pagou). Só com pedido explícito do dono da carteira e valor confirmado por ele.",
  input_schema: {
    type: "object",
    properties: {
      trader: { type: "string", enum: names },
      holding_id: { type: "string", description: "id da posição, como em get_portfolio" },
      action: { type: "string", enum: ["mark", "close"] },
      value_brl: { type: "number" },
    },
    required: ["trader", "holding_id", "action", "value_brl"],
    additionalProperties: false,
  },
  strict: true,
});
/** US$ por milhão de tokens: entrada, saída, leitura de cache. Escrita de cache = 1,25 × entrada. */
const PRICES: Record<string, [number, number, number]> = {
  "claude-opus-5-5": [4, 20, 0.2],
  "claude-sonnet-5-5": [2, 10, 0.1],
  "claude-haiku-5-5": [0.1, 0.5, 0.01],
};
const SEARCH_USD = 0.01;

export function costUsd(model: string, u: { input: number; cache_read: number; cache_write: number; output: number; searches: number }): number {
  const key = Object.keys(PRICES).find((k) => model.startsWith(k));
  const [i, o, r] = key ? PRICES[key] : PRICES["claude-opus-5-5"];
  return (u.input * i + u.cache_write * i * 1.25 + u.cache_read * r + u.output * o) / 1e6 + u.searches * SEARCH_USD;
}

const hasFallback = (model: string) => /^claude-(opus-5|fable-5|mythos-5|sonnet-5-5)/.test(model);

export const webSearchTool = { type: "web_search_20260318", name: "web_search", max_uses: 5 } as unknown as Tool;
const sendTool: Tool = {
  name: "send_whatsapp_message",
  description: "Envia uma mensagem de WhatsApp do número da Vivi para outro número, a pedido de quem está falando com você. Use só quando a pessoa pedir explicitamente.",
  input_schema: {
    type: "object",
    properties: { to_number: { type: "string", description: "número com DDI, ex.: 5511999999999" }, text: { type: "string" } },
    required: ["to_number", "text"],
    additionalProperties: false,
  },
  strict: true,
};

const personNoteTool: Tool = {
  name: "save_note",
  description: "Guarda algo que a pessoa pediu para lembrar ou uma preferência dela. Escreva completo, com datas e números.",
  input_schema: { type: "object", properties: { text: { type: "string" } }, required: ["text"], additionalProperties: false },
  strict: true,
};

export interface TurnContext {
  chatId: string;
  senderName: string;
  trader: string | null; // participante identificado pelo número/nome; null se não deu pra saber
  senderId?: string; // id do WhatsApp de quem falou, para gravar quem é quem
  person?: Person; // conversa privada de alguém fora da liga
  sendMessage?: (toNumber: string, text: string) => Promise<string>; // envio avulso para essa pessoa; ausente = sem permissão
  onWorking?: () => Promise<void>; // avisa "Checando" na primeira consulta
  /** Falar com outras pessoas (reservas, recados). Só para o dono, no privado. */
  errands?: { tools: Tool[]; exec: (name: string, input: any) => Promise<string>; note: string };
  image?: { data: string; mediaType: string }; // foto que veio na mensagem atual (base64)
  unprompted?: boolean; // ninguém chamou a Vivi: ela decide se vale comentar
}

/** Resposta da Vivi quando decide não comentar algo em que não foi chamada. */
export const QUIET = "[silêncio]";

/** Troca as instruções e as ferramentas do ciclo (usado pelos pedidos do Instinct, que não veem a liga). */
export interface CustomRun {
  kind: string; // nome no registro de custo
  system: string;
  tools: Tool[];
  exec: (name: string, input: any) => Promise<string>;
}

const withImage = (text: string, image?: TurnContext["image"]): MessageParam["content"] =>
  image ? [{ type: "image", source: { type: "base64", media_type: image.mediaType as "image/jpeg", data: image.data } }, { type: "text", text }] : text;

export class Agent {
  private client: Anthropic;
  private store: Store;
  private cfg: Config;
  private names: string[];
  private start: LeagueStart | null;
  constructor(store: Store, cfg: Config, start: LeagueStart | null) {
    this.start = start;
    this.client = new Anthropic({ apiKey: cfg.anthropicApiKey });
    this.store = store;
    this.cfg = cfg;
    this.names = cfg.participants.map((p) => p.name);
  }

  private checkTrader(input: any, ctx: TurnContext): string {
    const trader = String(input.trader);
    if (!this.names.includes(trader)) throw new Error(`${trader} não é participante da liga.`);
    if (ctx.trader && ctx.trader !== trader) throw new Error(`Só ${trader} pode operar a própria carteira; quem pediu foi ${ctx.trader}.`);
    return trader;
  }

  private async runTool(name: string, input: any, ctx: TurnContext): Promise<string> {
    switch (name) {
      case "get_quote": {
        const q = await getAssetQuote(String(input.symbol));
        const fx = await fxToBase(q.currency).catch(() => null);
        return JSON.stringify({ ...q, [`preco_em_${baseCurrency()}`]: fx ? q.price * fx : null });
      }
      case "propose_trade": {
        const trader = this.checkTrader(input, ctx);
        if (spTime().date < this.cfg.season.start) return `A ${this.cfg.season.label} só abre para operar em ${this.cfg.season.start.split("-").reverse().join("/")}. Até lá não dá para registrar trades.`;
        const p = await proposeTrade(
          this.store,
          { trader, side: input.side, symbol: String(input.symbol), qty: input.quantity ?? null, brlAmount: input.amount ?? null },
          this.names,
          this.cfg.initialCash,
          this.start,
        );
        this.store.setPending(trader, p);
        return neutral(JSON.stringify({ status: "aguardando confirmação", moeda_da_liga: baseCurrency(), ...p }));
      }
      case "confirm_trade": {
        const trader = this.checkTrader(input, ctx);
        const row = this.store.takePending(trader);
        if (!row) return "Não há proposta pendente (ou passou de 15 minutos). Cote de novo com propose_trade.";
        const p = JSON.parse(row.data) as Proposal;
        const t = this.store.addLeagueTrade({
          trader, side: p.side, symbol: p.quote.symbol, name: p.quote.name, currency: p.quote.currency,
          qty: p.qty, price: p.quote.price, fx: p.fx, mult: p.mult, session: p.quote.session, chat_id: ctx.chatId,
        });
        const book = storeBooks(this.store, this.names, this.cfg.initialCash, this.start).get(trader);
        return neutral(JSON.stringify({ registrado: t, moeda_da_liga: baseCurrency(), caixa_restante_brl: book?.cash }));
      }
      case "update_structure": {
        const trader = this.checkTrader(input, ctx);
        const book = storeBooks(this.store, this.names, this.cfg.initialCash, this.start).get(trader);
        const h = book?.holdings.find((x) => x.id === input.holding_id);
        if (!h) return `Não achei a posição ${input.holding_id} de ${trader}. Veja os ids com get_portfolio.`;
        if (h.kind === "legs" && input.action === "mark") return "Essa posição é marcada sozinha pela cotação; não precisa de marca manual.";
        this.store.addAdjustment({ trader, holding_id: h.id, type: input.action, value_brl: Number(input.value_brl) });
        const cur = baseCurrency();
        return input.action === "mark" ? `Nova marca de ${h.label}: ${cur} ${Number(input.value_brl).toFixed(2)}.` : `${h.label} encerrada por ${cur} ${Number(input.value_brl).toFixed(2)} (resultado ${cur} ${(Number(input.value_brl) - h.costBrl).toFixed(2)}).`;
      }
      case "cancel_trade": {
        const trader = this.checkTrader(input, ctx);
        return this.store.cancelPending(trader) ? "Proposta cancelada." : "Não havia proposta pendente.";
      }
      case "get_portfolio": {
        const books = await markBooks(storeBooks(this.store, this.names, this.cfg.initialCash, this.start), this.cfg.initialCash);
        const f = input.trader ? books.filter((b) => b.trader.toLowerCase().includes(String(input.trader).toLowerCase())) : books;
        return neutral(JSON.stringify({ temporada: this.cfg.season.label, moeda_da_liga: baseCurrency(), ranking: books.map((b, i) => `${i + 1}. ${b.trader}`), carteiras: f, dashboard: this.cfg.publicUrl ? `${this.cfg.publicUrl}/` : null }));
      }
      case "link_sender": {
        const trader = String(input.trader);
        if (!this.names.includes(trader)) return `${trader} não é participante.`;
        if (!ctx.senderId) return "Não consegui identificar o número de quem falou.";
        this.store.linkSender(ctx.senderId, trader);
        ctx.trader = trader;
        return `Pronto: essa pessoa é ${trader} daqui em diante.`;
      }
      case "save_note": {
        const trader = input.trader == null ? null : this.checkTrader(input, ctx);
        const n = this.store.addNote(trader, input.holding_id ?? null, String(input.text));
        return `Combinado #${n.id} guardado.`;
      }
      case "remove_note": {
        return this.store.removeNote(Number(input.id)) ? "Combinado apagado." : "Não achei esse combinado.";
      }
      default:
        if (ctx.errands?.tools.some((t) => t.name === name)) return ctx.errands.exec(name, input);
        return `Ferramenta desconhecida: ${name}`;
    }
  }

  /** Responde à mensagem atual; o histórico do chat já tem a mensagem do usuário gravada. */
  async reply(ctx: TurnContext): Promise<string> {
    const history = this.store.recentMessages(ctx.chatId, 50);
    const messages: MessageParam[] = [];
    for (const m of history) {
      const last = messages.at(-1);
      if (last && last.role === m.role && typeof last.content === "string") last.content += "\n" + m.content;
      else messages.push({ role: m.role, content: m.content });
    }
    while (messages.length && messages[0].role !== "user") messages.shift();
    const last = messages.at(-1);
    if (ctx.person) return this.replyToPerson(ctx.person, messages, ctx);
    const notes = this.store.notes(ctx.trader ?? null);
    const memo = notes.length
      ? `Combinados guardados (${ctx.trader ? `de ${ctx.trader} e do grupo` : "do grupo"}):\n${notes.map((n) => `#${n.id} ${n.trader ?? "Grupo"}${n.holding_id ? ` [${n.holding_id}]` : ""}: ${n.text}`).join("\n")}`
      : "Nenhum combinado guardado para essa pessoa ainda (veja também as notas das posições em get_portfolio).";
    const who = ctx.unprompted
      ? `Ninguém te chamou: a última mensagem, de ${ctx.trader ?? ctx.senderName}, foi para o grupo${ctx.image ? " (com a foto anexada)" : ""}. Entre na conversa só se tiver algo útil, certeiro e curto a acrescentar (um dado, a cotação, uma correção, um comentário sobre a foto, uma dúvida que você resolve). Não repita o que já foi dito, não puxe assunto à toa e não proponha trade sem pedirem. Se não for o caso, responda exatamente ${QUIET}.`
      : ctx.trader ? `Quem te chamou agora: ${ctx.trader} (carteira ${ctx.trader} na liga).` : `Quem te chamou agora: ${ctx.senderName} (não identificado como participante da liga).`;
    if (last && typeof last.content === "string") {
      last.content = withImage(`${last.content}\n\n${who}\n${memo}\n${ctx.errands ? `${ctx.errands.note}\n` : ""}${nowLine(new Date())}`, ctx.image);
    }

    const tools = [
      quoteTool, proposeTool(this.names), confirmTool(this.names), cancelTool(this.names), structureTool(this.names), portfolioTool, linkTool(this.names), noteTool(this.names), forgetTool, webSearchTool,
      ...(ctx.errands?.tools ?? []),
    ];
    const out = await this.loop(messages, tools, ctx, 8, ctx.unprompted ? "espontânea" : "reply");
    return ctx.unprompted && (!out || out.includes(QUIET)) ? "" : out;
  }

  /** Conversa privada de quem não é da liga: só estas ferramentas existem, e as notas são só da própria pessoa. */
  private async replyToPerson(person: Person, messages: MessageParam[], ctx: TurnContext): Promise<string> {
    const last = messages.at(-1);
    const notes = this.store.personNotes(person.number).map((n) => `#${n.id} ${n.text}`).join("\n") || "nenhuma";
    if (last && typeof last.content === "string") last.content = withImage(`${last.content}\n\nNotas guardadas de ${person.name}:\n${notes}\n${nowLine(new Date())}`, ctx.image);
    const tools = [quoteTool, personNoteTool, forgetTool, webSearchTool, ...(ctx.sendMessage ? [sendTool] : [])];
    return this.loop(messages, tools, ctx, 8, "reply", {
      kind: "reply",
      system: personPrompt(this.cfg, person.name, !!ctx.sendMessage),
      tools,
      exec: (name, input) => this.personTool(person, name, input, ctx),
    });
  }

  async personTool(person: Person, name: string, input: any, ctx: TurnContext): Promise<string> {
    if (name === "save_note") return `Nota #${this.store.addPersonNote(person.number, String(input.text)).id} guardada.`;
    if (name === "remove_note") return this.store.removePersonNote(person.number, Number(input.id)) ? "Nota apagada." : "Não achei essa nota.";
    if (name === "send_whatsapp_message") return ctx.sendMessage ? ctx.sendMessage(digits(String(input.to_number)), String(input.text)) : "Sem permissão para enviar mensagens.";
    if (name === "get_quote") return this.runTool(name, input, ctx);
    return `Ferramenta desconhecida: ${name}`;
  }

  /** Texto para as rotinas (resumo de mercado, agenda da semana). Sem trades nem envios. */
  async compose(task: string): Promise<string> {
    const ctx: TurnContext = { chatId: "rotina", senderName: "rotina", trader: null };
    const notes = this.store.notes();
    const memo = notes.length ? `\n\nCombinados guardados (se algum stop tiver sido atingido, avise o dono no texto):\n${notes.map((n) => `#${n.id} ${n.trader ?? "Grupo"}${n.holding_id ? ` [${n.holding_id}]` : ""}: ${n.text}`).join("\n")}` : "";
    return this.loop([{ role: "user", content: `${task}${memo}\n\n${nowLine(new Date())}` }], [quoteTool, portfolioTool, webSearchTool], ctx, 10, "rotina");
  }

  /** Um turno isolado, com instruções e ferramentas próprias. Não tem acesso às ferramentas da liga. */
  async runCustom(run: CustomRun, content: string): Promise<string> {
    const ctx: TurnContext = { chatId: run.kind, senderName: run.kind, trader: null };
    return this.loop([{ role: "user", content: `${content}\n\n${nowLine(new Date())}` }], run.tools, ctx, 8, run.kind, run);
  }

  private async loop(messages: MessageParam[], tools: Tool[], ctx: TurnContext, maxRounds = 8, kind = "reply", custom?: CustomRun): Promise<string> {
    const used = { input: 0, cache_read: 0, cache_write: 0, output: 0, searches: 0, cost: 0, model: this.cfg.claudeModel };
    try {
      return await this.rounds(messages, tools, ctx, maxRounds, used, custom);
    } finally {
      if (used.input + used.output > 0) {
        this.store.addUsage({ kind, model: used.model, input: used.input, cache_read: used.cache_read, cache_write: used.cache_write, output: used.output, searches: used.searches, cost_usd: used.cost });
        console.log(new Date().toISOString(), `custo ${kind}: US$ ${used.cost.toFixed(4)} (entrada ${used.input}, cache ${used.cache_read}, saída ${used.output}, buscas ${used.searches})`);
      }
    }
  }

  private async rounds(messages: MessageParam[], tools: Tool[], ctx: TurnContext, maxRounds: number, used: { input: number; cache_read: number; cache_write: number; output: number; searches: number; cost: number; model: string }, custom?: CustomRun): Promise<string> {
    let warned = false;
    for (let i = 0; i < maxRounds; i++) {
      const response = await this.client.beta.messages.create({
        model: this.cfg.claudeModel,
        max_tokens: 4000,
        output_config: { effort: "medium" },
        cache_control: { type: "ephemeral" },
        // Se o modelo recusar por política, a API tenta num modelo reserva na mesma chamada (o Haiku não tem reserva).
        ...(hasFallback(this.cfg.claudeModel) ? { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const } : {}),
        system: [{ type: "text", text: custom?.system ?? systemPrompt(this.cfg), cache_control: { type: "ephemeral" } }],
        tools,
        messages,
      });

      const u = response.usage;
      const round = {
        input: u.input_tokens ?? 0, cache_read: u.cache_read_input_tokens ?? 0, cache_write: u.cache_creation_input_tokens ?? 0,
        output: u.output_tokens ?? 0, searches: u.server_tool_use?.web_search_requests ?? 0,
      };
      used.model = response.model;
      used.input += round.input; used.cache_read += round.cache_read; used.cache_write += round.cache_write; used.output += round.output; used.searches += round.searches;
      used.cost += costUsd(response.model, round);

      if (response.stop_reason === "refusal") return "Desculpa, não consigo ajudar com isso.";
      messages.push({ role: "assistant", content: response.content });

      const calls = response.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
      if (response.stop_reason !== "tool_use" || calls.length === 0) {
        if (response.stop_reason === "pause_turn") continue;
        return response.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n").trim();
      }

      if (!warned && ctx.onWorking) {
        warned = true;
        await ctx.onWorking().catch(() => {});
      }
      const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
      for (const call of calls) {
        try {
          results.push({ type: "tool_result", tool_use_id: call.id, content: await (custom ? custom.exec(call.name, call.input) : this.runTool(call.name, call.input, ctx)) });
        } catch (e) {
          results.push({ type: "tool_result", tool_use_id: call.id, content: e instanceof Error ? e.message : "erro", is_error: true });
        }
      }
      messages.push({ role: "user", content: results });
    }
    return "Me perdi aqui, pode repetir?";
  }
}
