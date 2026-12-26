/**
 * Checks an answer against what it may be based on: the facts it names, tool results of this turn and the visitor's own
 * bookings. It can't tell whether a sentence is true. It does catch every amount, time and number that stands nowhere,
 * a price given for the wrong service, and a weekday that doesn't fit its date.
 */
import type { Fact, Service } from "../shop/shop.ts";
import { addDays, MONTHS, weekdayName } from "../shop/time.ts";

export const MONTH = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
export const DAY = "(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?";
const WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, ninety: 90, hundred: 100 };
const WORD_NUMBER = new RegExp(`\\b(${Object.keys(WORDS).join("|")})\\b(?=[\\s-]+(?:pounds?|quid|days?|weeks?|months?|years?|hours?|minutes?|percent|spokes?|bikes?))`, "gi");

export interface Figures { money: Set<string>; times: Set<string>; other: Set<string> }
const num = (s: string) => String(Number(s.replace(",", ".")));
const pad = (n: number) => String(n).padStart(2, "0");

/** Every amount, clock time and other number in a text, each written one way ("9am", "9:00" and "09:00" are the same). */
export function figures(text: string): Figures {
  const out: Figures = { money: new Set(), times: new Set(), other: new Set() };
  let rest = text.replace(/#\s*\d+/g, " ").replace(/\b\d{4}-\d{2}-\d{2}(T(?=\d))?/g, " ");
  const eat = (re: RegExp, fn: (m: RegExpMatchArray) => void) => {
    for (const m of rest.matchAll(re)) fn(m);
    rest = rest.replace(re, " ");
  };
  eat(/[£$€]\s?(\d+(?:[.,]\d{1,2})?)/g, (m) => out.money.add(num(m[1]!)));
  eat(/\b(\d+(?:[.,]\d{1,2})?)\s?(?:pounds?|quid|gbp|euros?|dollars?|[£€])/gi, (m) => out.money.add(num(m[1]!)));
  const time = (h: string, min: string, half?: string) => {
    let hour = Number(h);
    if (half) hour = (hour % 12) + (/^p/i.test(half) ? 12 : 0);
    if (hour < 24 && Number(min) < 60) out.times.add(`${pad(hour)}:${min}`);
  };
  eat(/\b(\d{1,2})[:.](\d{2})\s?([ap])\.?m\b\.?/gi, (m) => time(m[1]!, m[2]!, m[3]));
  eat(/\b(\d{1,2})\s?([ap])\.?m\b\.?/gi, (m) => time(m[1]!, "00", m[2]));
  eat(/\b(\d{1,2}):(\d{2})\b/g, (m) => time(m[1]!, m[2]!));
  rest = rest
    .replace(new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?(?:${MONTH})\\b(?:\\s+\\d{4})?`, "gi"), " ")
    .replace(new RegExp(`\\b(?:${MONTH})\\s+\\d{1,2}(?:st|nd|rd|th)?\\b(?:,?\\s+\\d{4})?`, "gi"), " ")
    .replace(new RegExp(`\\b${DAY},?\\s+(?:the\\s+)?\\d{1,2}(?:st|nd|rd|th)?\\b`, "gi"), " ")
    .replace(/\b\d{1,2}(?:st|nd|rd|th)\b/gi, " ");
  eat(WORD_NUMBER, (m) => out.other.add(String(WORDS[m[1]!.toLowerCase()])));
  eat(/\d+(?:[.,]\d+)?/g, (m) => out.other.add(num(m[0])));
  return out;
}

/** What a source allows: its own figures, plus the same thing said another way ("60 minutes" is "1 hour"). */
function allowed(texts: string[]): Figures {
  const f = figures(texts.join("\n"));
  for (const t of f.times) {
    const h = Number(t.slice(0, 2));
    if (t.endsWith(":00")) f.other.add(String(h)).add(String(h % 12 || 12));
  }
  for (const m of texts.join("\n").matchAll(/(\d+) minutes/g)) if (Number(m[1]) % 30 === 0) f.other.add(String(Number(m[1]) / 60));
  for (const m of f.money) f.other.add(m);
  return f;
}

const NEGATED = /\b(not|no|isn't|aren't|don't|doesn't|can't|cannot|won't|unfortunately|closed|taken|past|only|sorry|already|earliest|latest|before|after)\b|n't\b/i;
export const flat = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}£$€.:]+/gu, " ").trim();
const sentences = (s: string) => s.split(/(?<=[.!?])\s+|\n+/).filter(Boolean);

export interface Basis {
  cited: Fact[];
  services: Service[];
  /** Whether the calendar, read during this turn, backs a time ("HH:mm") the way this sentence states it. */
  backsTime: (time: string, sentence: string) => boolean;
  /** Tool results without their times, the visitor's own bookings, and today's date line. */
  known: string[];
  visitorText: string;
  today: string;
}

/** Everything in `reply` that nothing backs, as short notes the model can act on. Empty = fine. */
export function unbacked(reply: string, b: Basis): string[] {
  const problems: string[] = [];
  const facts = allowed([...b.cited.map((f) => `${f.title}. ${f.text}`), ...b.known]);
  const visitor = allowed([b.visitorText]);
  const says = figures(reply);
  for (const m of says.money) if (!facts.money.has(m)) problems.push(`the amount ${m}`);
  for (const n of says.other) if (!facts.other.has(n) && !visitor.other.has(n)) problems.push(`the number ${n}`);
  for (const s of sentences(reply)) {
    for (const t of figures(s).times) {
      if (facts.times.has(t) || b.backsTime(t, s)) continue;
      // The visitor's own time may be repeated to say no to it, never to say yes.
      if (visitor.times.has(t) && NEGATED.test(s)) continue;
      problems.push(`the time ${t}`);
    }
    const line = flat(s);
    const named = b.services.filter((x) => line.includes(flat(x.name)));
    const amounts = [...figures(s).money];
    if (named.length === 1 && amounts.length > 0) {
      const own = figures(`${named[0]!.price} ${named[0]!.note}`).money;
      const elsewhere = figures(b.cited.filter((f) => !f.id.startsWith("price.")).map((f) => f.text).join(" ")).money;
      for (const m of amounts) if (!own.has(m) && !elsewhere.has(m)) problems.push(`the amount ${m} for ${named[0]!.name}`);
    }
  }
  problems.push(...wrongWeekdays(reply, b.today));
  return [...new Set(problems)];
}

function wrongWeekdays(text: string, today: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`\\b(${DAY}),?\\s+(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\b(?!\\s?(?:[:.]\\d|am|pm|a\\.m|p\\.m|-|–|to\\b))(?:\\s+(?:of\\s+)?(${MONTH})\\b)?`, "gi");
  for (const m of text.matchAll(re)) {
    const near = Array.from({ length: 45 }, (_, i) => addDays(today, i - 7)).filter(
      (d) => Number(d.slice(8)) === Number(m[2]) &&
        (!m[3] || MONTHS[Number(d.slice(5, 7)) - 1]!.toLowerCase().startsWith(m[3].slice(0, 3).toLowerCase())),
    );
    if (near.length > 0 && !near.some((d) => weekdayName(d).slice(0, 3).toLowerCase() === m[1]!.slice(0, 3).toLowerCase())) out.push(`"${m[0].trim()}" (that date is a ${weekdayName(near[0]!)})`);
  }
  return out;
}

const COMMON = new Set("about above after again also been before being both could does done each from have here into just like more most only other over same should some such than that their them then there these they this those through very want what when where which while will with would your you're yours bike bikes shop please thanks thank sure".split(" "));
const stems = (s: string) => new Set((s.toLowerCase().match(/\p{L}{3,}/gu) ?? []).filter((w) => !COMMON.has(w)).map((w) => w.slice(0, 5)));

/**
 * The facts an answer rests on: those the model named and that share a word with the answer or its question, and any other fact that
 * holds a figure of the answer and is clearly what it talks about. The visitor sees them under the answer.
 */
export function sourcesOf(reply: string, question: string, namedIds: string[], all: Fact[]): Fact[] {
  const words = stems(`${reply} ${question}`);
  const english = /\b(the|we|you|is|are|our|it|a)\b/i.test(reply);
  const related = (f: Fact) => [...stems(`${f.title} ${f.text}`)].some((w) => words.has(w));
  const says = figures(reply);
  const found = all.filter((f) => namedIds.includes(f.id) && (!english || related(f) || sharesFigure(says, f)));
  const covered = figures(found.map((f) => f.text).join("\n"));
  for (const f of all) {
    if (found.includes(f)) continue;
    const has = figures(f.text);
    const adds = [...says.money].some((m) => has.money.has(m) && !covered.money.has(m)) || (f.id === "hours" && [...says.times].some((t) => has.times.has(t) && !covered.times.has(t)));
    if (adds && [...stems(f.title)].some((w) => words.has(w))) found.push(f);
  }
  return found;
}

const sharesFigure = (says: Figures, f: Fact) => {
  const has = figures(f.text);
  return [...says.money].some((m) => has.money.has(m)) || [...says.times].some((t) => has.times.has(t));
};

