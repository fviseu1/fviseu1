// One entry per table. To add a module: write a migration, add an entry here.
// Everything else (REST API, link API, MCP tools, app) reads this list.

export type FieldType = "text" | "date" | "number" | "bool" | "id";

export interface Field {
  type: FieldType;
  required?: boolean;
  desc: string;
}

export interface Entity {
  table: string;
  label: string; // Portuguese, shown in the app and in tool descriptions
  desc: string;
  fields: Record<string, Field>;
  orderBy: string;
  searchable: string[];
  defaults?: Record<string, unknown>;
  /** Other names the AIs tend to use for a field: alias -> field. */
  aliases?: Record<string, string>;
}

export const ENTITIES: Record<string, Entity> = {
  event: {
    table: "events",
    label: "Evento",
    desc: "Calendar event: appointment, reservation, meeting, reminder. Weekly routines (gym, personal trainer, classes): one event with repeat=weekly and days.",
    fields: {
      title: { type: "text", required: true, desc: "What it is" },
      start: { type: "date", required: true, desc: "YYYY-MM-DD or YYYY-MM-DDTHH:MM, São Paulo time" },
      end: { type: "date", desc: "Same format as start" },
      all_day: { type: "bool", desc: "1 if it has no time" },
      location: { type: "text", desc: "Place or address" },
      notes: { type: "text", desc: "Details" },
      repeat: { type: "text", desc: "weekly for a routine that repeats every week (start = first time, with its hour)" },
      days: { type: "text", desc: "For weekly routines: weekdays, e.g. ter,qui or tue,thu (defaults to the weekday of start)" },
      until: { type: "date", desc: "Last day of a routine, YYYY-MM-DD (empty = no end)" },
    },
    orderBy: "start",
    searchable: ["title", "location", "notes"],
    aliases: { recorrencia: "repeat", "recorrência": "repeat", rotina: "repeat", dias: "days", weekdays: "days", ate: "until", "até": "until", fim: "until" },
  },
  person: {
    table: "people",
    label: "Pessoa",
    desc: "A person, mainly to track birthdays and context.",
    fields: {
      name: { type: "text", required: true, desc: "Name" },
      birthday: { type: "text", desc: "MM-DD, or YYYY-MM-DD if the year is known" },
      relation: { type: "text", desc: "Family, friend, work..." },
      phone: { type: "text", desc: "Phone" },
      notes: { type: "text", desc: "Gift ideas, preferences" },
    },
    orderBy: "name",
    searchable: ["name", "relation", "notes"],
  },
  topic: {
    table: "topics",
    label: "Tópico",
    desc: "Something to talk about or remember to bring up, optionally with a person.",
    fields: {
      text: { type: "text", required: true, desc: "The topic" },
      person: { type: "text", desc: "Who to talk to" },
      due: { type: "date", desc: "By when, YYYY-MM-DD" },
      done: { type: "bool", desc: "1 when done" },
    },
    orderBy: "done, created_at DESC",
    searchable: ["text", "person"],
  },
  expense: {
    table: "expenses",
    label: "Despesa",
    desc: "Money spent.",
    fields: {
      date: { type: "date", desc: "YYYY-MM-DD, defaults to today" },
      amount: { type: "number", required: true, desc: "Value, dot as decimal separator" },
      currency: { type: "text", desc: "BRL (default), USD, EUR..." },
      description: { type: "text", required: true, desc: "What it was" },
      category: { type: "text", desc: "food, restaurant, transport, travel, home, health, leisure, other" },
      payment: { type: "text", desc: "card, pix, cash" },
      trip_id: { type: "id", desc: "Trip id if it belongs to a trip" },
    },
    orderBy: "date DESC",
    searchable: ["description", "category"],
  },
  trip: {
    table: "trips",
    label: "Viagem",
    desc: "A trip. Flights, hotels and bookings go in trip_item.",
    fields: {
      name: { type: "text", required: true, desc: "Trip name" },
      destination: { type: "text", desc: "Where" },
      start_date: { type: "date", desc: "YYYY-MM-DD" },
      end_date: { type: "date", desc: "YYYY-MM-DD" },
      notes: { type: "text", desc: "Details" },
    },
    orderBy: "start_date DESC",
    searchable: ["name", "destination", "notes"],
  },
  trip_item: {
    table: "trip_items",
    label: "Item de viagem",
    desc: "Flight, hotel, restaurant reservation, car, activity or document of a trip.",
    fields: {
      trip_id: { type: "id", required: true, desc: "Trip id (list trips to find it)" },
      kind: { type: "text", required: true, desc: "flight, hotel, restaurant, car, activity, document, other" },
      title: { type: "text", required: true, desc: "E.g. LA 3944 CGH → SDU" },
      start: { type: "date", desc: "Departure / check-in: YYYY-MM-DDTHH:MM local time" },
      end: { type: "date", desc: "Arrival / check-out, same format" },
      confirmation: { type: "text", desc: "Booking code (localizador), e.g. MBOWSA" },
      airline: { type: "text", desc: "Flight: airline, e.g. LATAM, GOL, Azul, Delta" },
      flight_no: { type: "text", desc: "Flight: number, e.g. LA3944" },
      origin: { type: "text", desc: "Flight: departure airport code, e.g. CGH" },
      destination: { type: "text", desc: "Flight: arrival airport code, e.g. SDU" },
      seat: { type: "text", desc: "Seat(s), e.g. 4B" },
      terminal: { type: "text", desc: "Departure terminal" },
      gate: { type: "text", desc: "Gate" },
      address: { type: "text", desc: "Hotel, restaurant or car pickup address" },
      cost: { type: "number", desc: "Price paid, dot as decimal separator" },
      currency: { type: "text", desc: "BRL (default), USD, EUR..." },
      link: { type: "text", desc: "URL (booking, check-in)" },
      notes: { type: "text", desc: "Other details: baggage, class, passengers" },
    },
    orderBy: "start",
    searchable: ["title", "confirmation", "flight_no", "notes"],
    aliases: { code: "confirmation", booking: "confirmation", localizador: "confirmation", pnr: "confirmation",
      flight: "flight_no", number: "flight_no", from: "origin", to: "destination", price: "cost", amount: "cost",
      departure: "start", arrival: "end", check_in: "start", check_out: "end", type: "kind" },
  },
  feedback: {
    table: "feedback",
    label: "Feedback",
    desc: "Tell Claude (the app's builder) what went wrong, what field or feature is missing, or an idea. Claude reads these and improves the app.",
    fields: {
      kind: { type: "text", desc: "error, missing, idea, note" },
      text: { type: "text", required: true, desc: "What happened or what you need, in plain words" },
      context: { type: "text", desc: "What you tried: the link or tool and the data (never a key)" },
      status: { type: "text", desc: "open, done, wontfix (Claude sets it)" },
      reply: { type: "text", desc: "Claude's answer: what was fixed or how to do it" },
    },
    orderBy: "status = 'open' DESC, created_at DESC",
    searchable: ["text", "context", "reply"],
    aliases: { message: "text", error: "text", details: "context" },
  },
  shopping: {
    table: "shopping",
    label: "Compra",
    desc: "Something to buy (groceries, gifts, wishlist) or an online order: set status pedido / a caminho / entregue with order_date, eta, price, store, link, order_no, tracking.",
    fields: {
      item: { type: "text", required: true, desc: "What to buy" },
      qty: { type: "text", desc: "Quantity, e.g. 2 or 1 kg" },
      list: { type: "text", desc: "mercado, casa, farmácia, presente, roupa, desejo, outros" },
      store: { type: "text", desc: "Where to buy" },
      price: { type: "number", desc: "Expected price, dot as decimal separator" },
      currency: { type: "text", desc: "BRL (default), USD, EUR..." },
      link: { type: "text", desc: "Product URL" },
      for_whom: { type: "text", desc: "Who it is for (gifts)" },
      needed_by: { type: "date", desc: "By when, YYYY-MM-DD" },
      bought: { type: "bool", desc: "1 when bought" },
      status: { type: "text", desc: "Order state: quero (wish), pedido (ordered), a caminho (shipped), entregue (delivered), devolvido" },
      order_date: { type: "date", desc: "When it was ordered, YYYY-MM-DD" },
      eta: { type: "date", desc: "Expected delivery, YYYY-MM-DD" },
      delivered_at: { type: "date", desc: "When it arrived, YYYY-MM-DD" },
      order_no: { type: "text", desc: "Order number on the site" },
      tracking: { type: "text", desc: "Tracking code or tracking URL" },
      notes: { type: "text", desc: "Details: size, color, brand" },
    },
    orderBy: "bought, needed_by IS NULL, needed_by, created_at DESC",
    searchable: ["item", "list", "store", "for_whom", "order_no", "notes"],
    aliases: { title: "item", name: "item", produto: "item", site: "store", loja: "store", url: "link", cost: "price", amount: "price", valor: "price",
      delivery: "eta", previsao: "eta", entrega: "eta", pedido: "order_no", order: "order_no", rastreio: "tracking" },
  },
  todo: {
    table: "todos",
    label: "To-do",
    desc: "A task to do. list=diario for today's tasks (set due, or repeat=daily for every day); list=geral for open tasks without a fixed day. Put phone numbers, steps and links in notes.",
    fields: {
      text: { type: "text", required: true, desc: "What to do, short (e.g. Cancelar a matrícula na Estácio)" },
      notes: { type: "text", desc: "Details: phone number, steps, who to talk to, links" },
      list: { type: "text", desc: "diario (today / daily) or geral (general, default)" },
      due: { type: "date", desc: "By when or which day, YYYY-MM-DD" },
      priority: { type: "text", desc: "alta, media, baixa" },
      repeat: { type: "text", desc: "daily for a task that comes back every day" },
      done: { type: "bool", desc: "1 when done" },
      done_at: { type: "date", desc: "When it was done, YYYY-MM-DD (daily tasks reset the next day)" },
    },
    orderBy: "done, due IS NULL, due, priority = 'alta' DESC, created_at DESC",
    searchable: ["text", "notes"],
    defaults: { list: "geral" },
    aliases: { title: "text", task: "text", tarefa: "text", name: "text", details: "notes", detalhes: "notes", description: "notes",
      date: "due", prazo: "due", tipo: "list", type: "list", prioridade: "priority" },
  },
  health: {
    table: "health",
    label: "Saúde do dia",
    desc: "Daily recovery, strain and sleep from the fitness tracker. One row per day: sending the same date again updates that day.",
    fields: {
      date: { type: "date", desc: "Day the numbers are for, YYYY-MM-DD (defaults to today). Sleep counts for the morning it ended." },
      recovery: { type: "number", desc: "Recovery %, 0-100" },
      strain: { type: "number", desc: "Strain, 0-21 (yesterday's total, or today's so far)" },
      sleep_hours: { type: "number", desc: "Hours slept, decimal (7.5 = 7h30)" },
      sleep_performance: { type: "number", desc: "Sleep performance %, 0-100" },
      hrv: { type: "number", desc: "HRV in ms" },
      rhr: { type: "number", desc: "Resting heart rate, bpm" },
      notes: { type: "text", desc: "Anything else worth noting (naps, alcohol, tips from the app)" },
    },
    orderBy: "date DESC",
    searchable: ["notes"],
    aliases: { day: "date", dia: "date", data: "date", recuperacao: "recovery", "recuperação": "recovery", esforco: "strain", "esforço": "strain",
      sleep: "sleep_hours", sono: "sleep_hours", hours: "sleep_hours", horas: "sleep_hours", sleep_score: "sleep_performance", sleep_perf: "sleep_performance",
      desempenho_sono: "sleep_performance", resting_hr: "rhr", fc_repouso: "rhr", hr: "rhr", obs: "notes" },
  },
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?$/;

export function today(tz = "America/Sao_Paulo"): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
}

/** Validates and coerces input. Throws Error with a readable message. */
export function clean(
  entity: Entity,
  input: Record<string, unknown>,
  partial = false,
): Record<string, string | number | null> {
  const out: Record<string, string | number | null> = {};
  for (const [alias, field] of Object.entries(entity.aliases ?? {}))
    if (input[alias] !== undefined && input[field] === undefined) input = { ...input, [field]: input[alias] };
  for (const [name, f] of Object.entries(entity.fields)) {
    let v = input[name];
    if (v === undefined || v === "") {
      if (!partial && f.required) throw new Error(`campo obrigatório: ${name}`);
      continue;
    }
    if (v === null) {
      out[name] = null;
      continue;
    }
    switch (f.type) {
      case "number": {
        const n = typeof v === "number" ? v : Number(String(v).replace(",", "."));
        if (!Number.isFinite(n)) throw new Error(`${name} precisa ser número`);
        out[name] = n;
        break;
      }
      case "id": {
        const n = Number(v);
        if (!Number.isInteger(n)) throw new Error(`${name} precisa ser id`);
        out[name] = n;
        break;
      }
      case "bool":
        out[name] = v === true || v === 1 || v === "1" || v === "true" || v === "sim" ? 1 : 0;
        break;
      case "date": {
        const s = String(v).trim().replace(" ", "T");
        if (!DATE_RE.test(s)) throw new Error(`${name} precisa ser YYYY-MM-DD ou YYYY-MM-DDTHH:MM`);
        out[name] = s;
        break;
      }
      default:
        out[name] = String(v).trim().slice(0, 4000);
    }
  }
  if (!partial && (entity.table === "expenses" || entity.table === "health") && out.date == null) out.date = today();
  return out;
}

/** Input keys that are neither fields nor aliases (they get dropped). */
export function unknownKeys(entity: Entity, input: Record<string, unknown>): string[] {
  return Object.keys(input).filter((k) => k !== "key" && !(k in entity.fields) && !(k in (entity.aliases ?? {})));
}
