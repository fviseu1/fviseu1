// O cérebro da Vivi: chama o Claude com ferramentas de cotação, trades e envio de mensagens.

import Anthropic from "@anthropic-ai/sdk";
import type { Store } from "./db.ts";
import { getQuote } from "./quotes.ts";
import { positions, unrealized } from "./trading.ts";
import { systemPrompt } from "./prompt.ts";
import { digits } from "./config.ts";

type Tool = Anthropic.Beta.BetaTool;
type MessageParam = Anthropic.Beta.BetaMessageParam;

const quoteTool: Tool = {
  name: "get_quote",
  description: "Cotação atual de um par de moedas ou cripto contra o real, ex.: USD-BRL, EUR-BRL, BTC-BRL. Aceita 'dólar', 'euro', 'bitcoin'.",
  input_schema: { type: "object", properties: { pair: { type: "string" } }, required: ["pair"], additionalProperties: false },
  strict: true,
};
const tradeTool: Tool = {
  name: "record_trade",
  description: "Registra uma compra ou venda simulada de quem enviou a mensagem atual. Sem preço, usa a cotação atual (venda para compras, compra para vendas).",
  input_schema: {
    type: "object",
    properties: {
      side: { type: "string", enum: ["buy", "sell"] },
      pair: { type: "string", description: "ex.: USD-BRL" },
      amount: { type: "number", description: "quantidade da moeda base, ex.: 1000 dólares" },
      price: { type: ["number", "null"], description: "preço por unidade, ou null para usar a cotação atual" },
    },
    required: ["side", "pair", "amount", "price"],
    additionalProperties: false,
  },
  strict: true,
};
const portfolioTool: Tool = {
  name: "get_portfolio",
  description: "Posições em aberto e resultado (realizado e não realizado) da simulação neste chat. Filtra por nome se informado.",
  input_schema: { type: "object", properties: { trader: { type: ["string", "null"] } }, required: ["trader"], additionalProperties: false },
  strict: true,
};
const sendTool: Tool = {
  name: "send_whatsapp_message",
  description: "Envia uma mensagem de WhatsApp do número da Vivi para outro número, a pedido do dono. Use só quando ele pedir explicitamente.",
  input_schema: {
    type: "object",
    properties: { to_number: { type: "string", description: "número com DDI, ex.: 5511999999999" }, text: { type: "string" } },
    required: ["to_number", "text"],
    additionalProperties: false,
  },
  strict: true,
};

export interface TurnContext {
  chatId: string;
  senderName: string;
  canSend: boolean; // só o dono, no privado
  sendMessage: (toNumber: string, text: string) => Promise<string>;
}

export class Agent {
  private client: Anthropic;
  private store: Store;
  private model: string;
  private botName: string;
  constructor(store: Store, apiKey: string, model: string, botName: string) {
    this.client = new Anthropic({ apiKey });
    this.store = store;
    this.model = model;
    this.botName = botName;
  }

  private async runTool(name: string, input: any, ctx: TurnContext): Promise<string> {
    switch (name) {
      case "get_quote": {
        const q = await getQuote(String(input.pair));
        return JSON.stringify(q);
      }
      case "record_trade": {
        const amount = Number(input.amount);
        if (!(amount > 0)) return "Quantidade inválida.";
        let price = input.price == null ? NaN : Number(input.price);
        let pair = String(input.pair).toUpperCase();
        if (!(price > 0)) {
          const q = await getQuote(pair);
          pair = q.pair;
          price = input.side === "buy" ? q.ask : q.bid;
        }
        const t = this.store.addTrade({ chat_id: ctx.chatId, trader: ctx.senderName, side: input.side, pair, amount, price });
        return JSON.stringify(t);
      }
      case "get_portfolio": {
        const all = positions(this.store.trades(ctx.chatId)).filter((p) => !input.trader || p.trader.toLowerCase().includes(String(input.trader).toLowerCase()));
        const out = [];
        for (const p of all) {
          let mark: number | null = null;
          if (p.amount !== 0) mark = await getQuote(p.pair).then((q) => (p.amount > 0 ? q.bid : q.ask)).catch(() => null);
          out.push({ ...p, mark, unrealized: mark == null ? null : unrealized(p, mark) });
        }
        return JSON.stringify(out);
      }
      case "send_whatsapp_message": {
        if (!ctx.canSend) return "Sem permissão para enviar mensagens.";
        return ctx.sendMessage(digits(String(input.to_number)), String(input.text));
      }
      default:
        return `Ferramenta desconhecida: ${name}`;
    }
  }

  /** Responde à mensagem atual; o histórico do chat já tem a mensagem do usuário gravada. */
  async reply(ctx: TurnContext): Promise<string> {
    const history = this.store.recentMessages(ctx.chatId, 20);
    const messages: MessageParam[] = [];
    for (const m of history) {
      const last = messages.at(-1);
      if (last && last.role === m.role && typeof last.content === "string") last.content += "\n" + m.content;
      else messages.push({ role: m.role, content: m.content });
    }
    while (messages.length && messages[0].role !== "user") messages.shift();

    const tools = [quoteTool, tradeTool, portfolioTool, ...(ctx.canSend ? [sendTool] : [])];
    for (let i = 0; i < 6; i++) {
      const response = await this.client.beta.messages.create({
        model: this.model,
        max_tokens: 4000,
        output_config: { effort: "low" },
        cache_control: { type: "ephemeral" },
        // Se o modelo recusar por política, a API tenta num modelo reserva na mesma chamada.
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        system: systemPrompt(this.botName, new Date()),
        tools,
        messages,
      });

      if (response.stop_reason === "refusal") return "Desculpa, não consigo ajudar com isso.";
      messages.push({ role: "assistant", content: response.content });

      const calls = response.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
      if (response.stop_reason !== "tool_use" || calls.length === 0) {
        if (response.stop_reason === "pause_turn") continue;
        return response.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n").trim();
      }

      const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
      for (const call of calls) {
        try {
          results.push({ type: "tool_result", tool_use_id: call.id, content: await this.runTool(call.name, call.input, ctx) });
        } catch (e) {
          results.push({ type: "tool_result", tool_use_id: call.id, content: e instanceof Error ? e.message : "erro", is_error: true });
        }
      }
      messages.push({ role: "user", content: results });
    }
    return "Me perdi aqui, pode repetir?";
  }
}
