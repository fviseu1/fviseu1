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
}

export const ENTITIES: Record<string, Entity> = {
  event: {
    table: "events",
    label: "Evento",
    desc: "Calendar event: appointment, reservation, meeting, reminder.",
    fields: {
      title: { type: "text", required: true, desc: "What it is" },
      start: { type: "date", required: true, desc: "YYYY-MM-DD or YYYY-MM-DDTHH:MM, São Paulo time" },
      end: { type: "date", desc: "Same format as start" },
      all_day: { type: "bool", desc: "1 if it has no time" },
      location: { type: "text", desc: "Place or address" },
      notes: { type: "text", desc: "Details" },
    },
    orderBy: "start",
    searchable: ["title", "location", "notes"],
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
      title: { type: "text", required: true, desc: "E.g. LATAM GRU-CDG LA8084" },
      start: { type: "date", desc: "YYYY-MM-DD or YYYY-MM-DDTHH:MM" },
      end: { type: "date", desc: "Same format" },
      confirmation: { type: "text", desc: "Booking code" },
      link: { type: "text", desc: "URL" },
      notes: { type: "text", desc: "Details" },
    },
    orderBy: "start",
    searchable: ["title", "confirmation", "notes"],
  },
  shopping: {
    table: "shopping",
    label: "Compra",
    desc: "Something to buy: groceries, home, pharmacy, gifts, clothes or a wishlist item.",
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
      notes: { type: "text", desc: "Details: size, color, brand" },
    },
    orderBy: "bought, needed_by IS NULL, needed_by, created_at DESC",
    searchable: ["item", "list", "store", "for_whom", "notes"],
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
  if (!partial && entity.table === "expenses" && out.date == null) out.date = today();
  return out;
}
