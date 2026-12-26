/**
 * Free times across messages. A visitor picks a time one message after it was offered, so the days the model looked up are
 * remembered (never the times) and read from the calendar again when the next turn starts. An offer is then checked against
 * the day and the service it is about: a lookup for Tuesday says nothing about Wednesday.
 */
import { compact, dateProblem, freeTimes } from "../shop/calendar.ts";
import type { Service } from "../shop/shop.ts";
import { addDays, isoWeekday, weekdayName } from "../shop/time.ts";
import type { Looked, Message } from "../store.ts";
import { DAY, figures, flat, MONTH } from "./ground.ts";
import type { ToolContext } from "./tools.ts";

/** What the calendar said about one service on one day during this turn. */
export interface DayTimes { service: Service; date: string; times: string[] }

const MAX_LOOKUPS = 4;

/** The lookups of the latest turn that made any. */
export const latestLookups = (messages: Message[]): Looked[] => (messages.findLast((m) => m.extra.looked)?.extra.looked ?? []).slice(-MAX_LOOKUPS);

/** The same days again, as they are now, in one trip to the database. */
export async function lookAgain(looked: Looked[], ctx: Pick<ToolContext, "shop" | "now" | "taken">): Promise<DayTimes[]> {
  if (looked.length === 0) return [];
  const from = looked.map((l) => l.from).sort()[0]!;
  const to = looked.map((l) => addDays(l.from, l.days)).sort().at(-1)!;
  const taken = await ctx.taken(`${from}T00:00`, `${to}T00:00`);
  return looked.flatMap((l) => {
    const service = ctx.shop.services.find((s) => s.id === l.service);
    return service ? Array.from({ length: l.days }, (_, i) => addDays(l.from, i)).map((date) => ({ service, date, times: freeTimes(ctx.shop, service, date, taken, ctx.now) })) : [];
  });
}

export const dayLine = (d: DayTimes, ctx: Pick<ToolContext, "shop" | "now">): string =>
  `${weekdayName(d.date)} ${d.date}: ${dateProblem(ctx.shop, d.date, ctx.now) ?? (d.times.length ? compact(d.times) : "nothing free")}`;

/** A day somebody named, and the dates it can mean. */
interface NamedDay { name: string; is: (date: string) => boolean }

const DATE = new RegExp(`(\\d{4}-\\d{2}-\\d{2})|\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH})\\b|\\b(${MONTH})\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?![:.]\\d)|\\b(\\d{1,2})(?:st|nd|rd|th)\\b`, "gi");
const WEEKDAY = new RegExp(`\\b${DAY}\\b(?!,?\\s*(?:the\\s+)?@)`, "gi");
const OTHER_WEEKDAYS = [/montag|понедельник/i, /dienstag|вторник/i, /mittwoch|(?<!\p{L})сред[ауы](?!\p{L})/iu, /donnerstag|четверг/i, /freitag|пятниц/i, /samstag|суббот/i, /sonntag|воскресень/i];
const MONTH_STARTS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function namedDays(text: string, today: string): NamedDay[] {
  const out: NamedDay[] = [];
  const rest = text.replace(DATE, (all, iso?: string, d1?: string, m1?: string, m2?: string, d2?: string, nth?: string) => {
    const month = m1 ?? m2;
    const end = month ? `-${String(MONTH_STARTS.indexOf(month.slice(0, 3).toLowerCase()) + 1).padStart(2, "0")}-${(d1 ?? d2)!.padStart(2, "0")}` : `-${(nth ?? "").padStart(2, "0")}`;
    out.push({ name: all, is: iso ? (d) => d === iso : (d) => d.endsWith(end) });
    return "@";
  });
  for (const m of rest.matchAll(WEEKDAY)) out.push({ name: m[0], is: (d) => weekdayName(d).slice(0, 3).toLowerCase() === m[0].slice(0, 3).toLowerCase() });
  OTHER_WEEKDAYS.forEach((re, i) => { const m = re.exec(rest); if (m) out.push({ name: m[0], is: (d) => isoWeekday(d) === i + 1 }); });
  if (/\b(today|tonight|heute)\b|сегодня/i.test(rest)) out.push({ name: "today", is: (d) => d === today });
  if (/\btomorrow\b|завтра/i.test(rest)) out.push({ name: "tomorrow", is: (d) => d === addDays(today, 1) });
  return out;
}

const DENIED = /(?<!\bwhy )\bnot\b|\bno longer\b|n't\b|\b(cannot|unavailable|taken|gone|booked|full)\b/i;
const OFFERED = /\b(is|are)\s+(still\s+)?(free|available|open|possible)\b/i;
/** Parts that can speak of different days: "Monday is full, but on Tuesday 09:00 is free". */
export const clauses = (text: string): string[] => text.split(/(?<=[.!?])\s+|\n+|;|,?\s+\b(?:but|however|though)\b|,\s+(?=(?:we|and|so|which)\b)/i).filter((s) => s?.trim());

/** Answers what the lookups of this turn say about one reply. */
export class FreeTimes {
  constructor(private readonly days: readonly DayTimes[], private readonly services: Service[], private readonly reply: string, private readonly question: string, private readonly today: string) {}

  /** The looked-up days a clause is about, and what it names that was not looked up. */
  private about(clause: string): { days: readonly DayTimes[]; missing?: string } {
    const naming = (text: string) => this.services.filter((s) => flat(text).includes(flat(s.name)));
    const services = [clause, this.reply, this.question].map(naming).find((l) => l.length > 0);
    let days = this.days;
    if (services) {
      days = days.filter((d) => services.some((s) => s.id === d.service.id));
      if (days.length === 0) return { days, missing: services[0]!.name };
    }
    // Every day the clause itself names has to be looked up. A day taken from the text around it only narrows the choice.
    const own = namedDays(clause, this.today);
    const missing = own.find((n) => !days.some((d) => n.is(d.date)));
    if (missing) return { days: days.filter((d) => own.some((n) => n.is(d.date))), missing: missing.name };
    const named = own.length > 0 ? own : [this.reply, this.question].map((t) => namedDays(t, this.today)).find((l) => l.length > 0);
    if (!named) return { days };
    const left = days.filter((d) => named.some((n) => n.is(d.date)));
    return left.length > 0 ? { days: left } : { days: left, missing: named[0]!.name };
  }

  /** True when the clause may state this time: it is free on that day, or the clause says that it isn't and that is right. */
  private backsIn(clause: string, time: string): boolean {
    const { days } = this.about(clause);
    if (days.some((d) => d.times.includes(time))) return true;
    const piece = clause.split(",").find((p) => figures(p).times.has(time)) ?? clause;
    return days.length > 0 && (DENIED.test(piece) || (DENIED.test(clause) && !OFFERED.test(piece)));
  }
  backs(time: string, text: string): boolean {
    const said = clauses(text).filter((c) => figures(c).times.has(time));
    return said.length > 0 && said.every((c) => this.backsIn(c, time));
  }

  /** What is wrong with a clause that offers times. `alsoFine` are start times known from elsewhere: the visitor's own bookings. */
  offerProblems(clause: string, alsoFine: string[]): string[] {
    const { missing } = this.about(clause);
    if (missing) return [`free times for ${missing} without a lookup (call find_times for that day and service)`];
    if (/\bclos(e|es|ing)\b/i.test(clause)) return [];
    return [...figures(clause).times].filter((t) => !alsoFine.includes(t) && !this.backsIn(clause, t)).map((t) => `the time ${t} as a free start time`);
  }
}
