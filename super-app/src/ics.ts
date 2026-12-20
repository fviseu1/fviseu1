import { weekdays } from "./db";
// Calendar feed: subscribe on iPhone (Ajustes > Calendário > Contas > Adicionar Conta >
// Outra > Adicionar Calendário Assinado) with https://<app>/calendar.ics?key=<your key>

type Row = Record<string, unknown>;

const TZ = "America/Sao_Paulo";

function esc(s: unknown): string {
  return String(s ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/\n/g, "\\n")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;");
}

function fold(line: string): string {
  const out: string[] = [];
  let rest = line;
  while (rest.length > 74) {
    out.push(rest.slice(0, 74));
    rest = " " + rest.slice(74);
  }
  out.push(rest);
  return out.join("\r\n");
}

const compact = (d: string) => d.replace(/[-:]/g, "");

function dateProp(name: string, value: string, allDay: boolean): string {
  if (allDay || value.length === 10) return `${name};VALUE=DATE:${compact(value.slice(0, 10))}`;
  return `${name};TZID=${TZ}:${compact(value.slice(0, 16))}00`;
}

function nextDay(iso: string): string {
  const d = new Date(iso.slice(0, 10) + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

function vevent(uid: string, summary: string, start: string, end: string | null, allDay: boolean, extra: string[] = []) {
  const lines = [
    "BEGIN:VEVENT",
    `UID:${uid}@super-app`,
    `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}Z`,
    dateProp("DTSTART", start, allDay),
  ];
  if (end) lines.push(dateProp("DTEND", allDay || end.length === 10 ? nextDay(end) : end, allDay || end.length === 10));
  else if (allDay || start.length === 10) lines.push(dateProp("DTEND", nextDay(start), true));
  lines.push(`SUMMARY:${esc(summary)}`, ...extra, "END:VEVENT");
  return lines.map(fold).join("\r\n");
}

export function buildIcs(data: { events: Row[]; people: Row[]; trips: Row[]; tripItems: Row[] }): string {
  const parts: string[] = [];
  for (const e of data.events) {
    const extra: string[] = [];
    if (e.location) extra.push(`LOCATION:${esc(e.location)}`);
    if (e.notes) extra.push(`DESCRIPTION:${esc(e.notes)}`);
    if (e.repeat) {
      const BY = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
      extra.push(`RRULE:FREQ=WEEKLY;BYDAY=${weekdays(e).map((d) => BY[d]).join(",")}${e.until ? ";UNTIL=" + String(e.until).slice(0, 10).replace(/-/g, "") + "T235959" : ""}`);
    }
    parts.push(vevent(`event-${e.id}`, String(e.title), String(e.start), (e.end as string) || null, e.all_day === 1, extra));
  }
  for (const p of data.people) {
    if (!p.birthday) continue;
    const mmdd = String(p.birthday).slice(-5);
    const start = (String(p.birthday).length === 10 ? String(p.birthday).slice(0, 4) : "2000") + "-" + mmdd;
    parts.push(vevent(`bday-${p.id}`, `Aniversário: ${p.name}`, start, null, true, ["RRULE:FREQ=YEARLY"]));
  }
  for (const t of data.trips) {
    if (!t.start_date) continue;
    parts.push(vevent(`trip-${t.id}`, `Viagem: ${t.name}`, String(t.start_date), (t.end_date as string) || null, true));
  }
  for (const i of data.tripItems) {
    if (!i.start) continue;
    const extra = i.confirmation ? [`DESCRIPTION:${esc("Código: " + i.confirmation + (i.notes ? "\n" + i.notes : ""))}`] : [];
    parts.push(vevent(`tripitem-${i.id}`, String(i.title), String(i.start), (i.end as string) || null, String(i.start).length === 10, extra));
  }
  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//super-app//PT-BR",
    "CALSCALE:GREGORIAN",
    "X-WR-CALNAME:VizionApp",
    `X-WR-TIMEZONE:${TZ}`,
    ...parts,
    "END:VCALENDAR",
    "",
  ].join("\r\n");
}
