import { addDays, addMinutes, isoWeekday, isValidDate, localNow, normalizeStamp, toStamp } from "./time.ts";
import { MAX_DAYS_AHEAD, MIN_NOTICE_MINUTES, SLOT_MINUTES, type Service, type Shop } from "./shop.ts";

/** Half hours a visit covers. Each becomes one row in `cell`. */
export function cellsOf(start: string, minutes: number): string[] {
  return Array.from({ length: Math.ceil(minutes / SLOT_MINUTES) }, (_, i) => addMinutes(start, i * SLOT_MINUTES));
}

export function dateProblem(shop: Shop, date: string, now: Date): string | null {
  if (!isValidDate(date)) return "That is not a real date. Use YYYY-MM-DD.";
  const today = localNow(shop.timeZone, now).date;
  if (date < today) return "That date is in the past.";
  if (date > addDays(today, MAX_DAYS_AHEAD)) return `Bookings open ${MAX_DAYS_AHEAD} days ahead, up to ${addDays(today, MAX_DAYS_AHEAD)}.`;
  if (!shop.hours[isoWeekday(date)]) return "The shop is closed on that day.";
  return null;
}

/** Free start times on one day. `taken` holds the cells already booked. */
export function freeTimes(shop: Shop, service: Service, date: string, taken: ReadonlySet<string>, now: Date): string[] {
  if (dateProblem(shop, date, now)) return [];
  const hours = shop.hours[isoWeekday(date)]!;
  const closing = `${date}T${hours.close}`;
  const earliest = addMinutes(toStamp(localNow(shop.timeZone, now)), MIN_NOTICE_MINUTES);
  const out: string[] = [];
  for (let start = `${date}T${hours.open}`; addMinutes(start, service.minutes) <= closing; start = addMinutes(start, SLOT_MINUTES)) {
    if (start >= earliest && !cellsOf(start, service.minutes).some((c) => taken.has(c))) out.push(start.slice(11));
  }
  return out;
}

export type Checked = { ok: true; start: string; end: string } | { ok: false; error: string; times: string[] };

/** All rules for one start time. This picks the message a visitor sees; the unique key on `cell` is what decides. */
export function checkStart(shop: Shop, service: Service, input: string, taken: ReadonlySet<string>, now: Date): Checked {
  const start = normalizeStamp(input, shop.timeZone);
  if (!start) return { ok: false, error: "The start must be shop local time like 2027-01-13T11:00.", times: [] };
  const date = start.slice(0, 10);
  const problem = dateProblem(shop, date, now);
  if (problem) return { ok: false, error: problem, times: [] };
  const times = freeTimes(shop, service, date, taken, now);
  if (!times.includes(start.slice(11))) {
    return { ok: false, error: times.length ? `${start.slice(11)} is not free for this work on ${date}.` : `Nothing is free for this work on ${date}.`, times };
  }
  return { ok: true, start, end: addMinutes(start, service.minutes) };
}

/** "09:00-11:30, 14:00" for a list of half-hour starts: shorter for the model, and nothing is left out. */
export function compact(times: string[]): string {
  const groups: string[][] = [];
  for (const t of times) {
    const last = groups.at(-1);
    if (last && addMinutes(`2000-01-01T${last.at(-1)}`, SLOT_MINUTES).slice(11) === t) last.push(t);
    else groups.push([t]);
  }
  return groups.map((g) => (g.length > 1 ? `${g[0]}-${g.at(-1)}` : g[0])).join(", ");
}
