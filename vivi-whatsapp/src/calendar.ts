// Calendário de pregão da liga. A partir da temporada 2027 a liga é em dólar, então vale a bolsa de Nova York (NYSE).
// Fonte: NYSE Group, calendário 2027-2029 publicado em 22/12/2026.

/** Dias em que a NYSE fecha (seg-sex). */
export const NYSE_HOLIDAYS = new Set([
  "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31",
  "2027-06-18", "2027-07-05", "2027-09-06", "2027-11-25", "2027-12-24",
]);

/** Dias calmos por decisão do grupo: só a mensagem da manhã, sem updates nem ranking. */
export const QUIET_DAYS = new Set(["2026-12-31"]);

export const isWeekday = (weekday: number) => weekday >= 1 && weekday <= 5;

/** Dia normal de pregão: dia útil, bolsa aberta e não marcado como calmo. */
export function isTradingDay(date: string, weekday: number): boolean {
  return isWeekday(weekday) && !NYSE_HOLIDAYS.has(date) && !QUIET_DAYS.has(date);
}

/** Dia útil sem pregão (feriado ou dia calmo): só sai a mensagem da manhã. */
export function isLightDay(date: string, weekday: number): boolean {
  return isWeekday(weekday) && !isTradingDay(date, weekday);
}
