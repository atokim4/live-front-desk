import { checkStart, compact } from "../shop/calendar.ts";
import { MAX_ACTIVE_BOOKINGS, type Service, type Shop } from "../shop/shop.ts";
import { addMinutes, localNow, normalizeDate } from "../shop/time.ts";
import type { Booking, Looked, Offer } from "../store.ts";
import { dayLine, lookAgain, type DayTimes } from "./lookups.ts";
import type { ToolCall, ToolSpec } from "./model.ts";

/** What the tools may touch. Whose chat this is was settled by the cookie; no tool has a field for it. */
export interface ToolContext {
  shop: Shop;
  now: Date;
  /** The visitor's own upcoming bookings. A number that is not among them does not exist for this chat. */
  own: Booking[];
  /** All the visitor wrote so far, to see that a name was really given. */
  visitorText: string;
  /** Booked half hours from `from` up to (not including) `to`; `except` leaves one booking out. */
  taken: (from: string, to: string, except?: number) => Promise<Set<string>>;
}

export type Outcome =
  | { say: string; looked?: Looked; days?: DayTimes[] }
  | { offer: Offer }
  | { ask: string }
  | { person: string };

const text = (description: string) => ({ type: "string", description });
const spec = (name: string, description: string, properties: Record<string, unknown>, required = Object.keys(properties)): ToolSpec => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties, required, additionalProperties: false } },
});

export function toolSpecs(shop: Shop): ToolSpec[] {
  const service = { type: "string", enum: shop.services.map((s) => s.id), description: "Service id" };
  const start = text("Start in shop local time, YYYY-MM-DDTHH:mm");
  const number = { type: "integer", description: "The visitor's booking number" };
  return [
    spec("find_times", "Free start times for a service on one date, or on several days in a row.", { service_id: service, date: text("First date, YYYY-MM-DD"), days: { type: "integer", description: "How many days to look at, 1 to 7. Default 1" } }, ["service_id", "date"]),
    spec("propose_booking", "Show the visitor a card with this booking to confirm. Changes nothing by itself.", { service_id: service, start, name: text("The name the visitor gave") }),
    spec("propose_move", "Show the visitor a card that moves one of their bookings to another time. Changes nothing by itself.", { booking_number: number, start }),
    spec("propose_cancel", "Show the visitor a card that cancels one of their bookings. Changes nothing by itself.", { booking_number: number }),
    spec("ask_shop", "Pass a question to the shop's staff because no shop fact answers it.", { question: text("The question, in one sentence") }),
    spec("hand_over", "Hand this chat to a person from the shop.", { reason: text("Why, in one sentence") }),
  ];
}

export function offerFor(service: Service, start: string, name: string, old?: Booking): Offer {
  return {
    kind: old ? "move" : "book", serviceId: service.id, serviceName: service.name, price: service.price, minutes: service.minutes,
    start, end: addMinutes(start, service.minutes), name, ...(old && { old: { id: old.id, number: old.number, start: old.start } }),
  };
}
export const cancelOffer = (b: Booking): Offer => ({
  kind: "cancel", serviceId: b.serviceId, serviceName: b.serviceName, price: b.price, minutes: 0, start: b.start, end: b.end, name: b.name,
  old: { id: b.id, number: b.number, start: b.start },
});

/** Checks a wish for a time against every rule. Used by the assistant, the form without AI, and again at the moment of confirming. */
export async function planBooking(ctx: ToolContext, serviceId: string, startInput: string, name: string, old?: Booking): Promise<{ offer: Offer } | { error: string; times: string[] }> {
  const service = ctx.shop.services.find((s) => s.id === serviceId);
  if (!service) return { error: `There is no service "${serviceId.slice(0, 40)}".`, times: [] };
  if (!old && ctx.own.length >= MAX_ACTIVE_BOOKINGS) return { error: `There are already ${ctx.own.length} upcoming bookings in this chat, which is the limit. One has to be cancelled first.`, times: [] };
  const day = startInput.trim().slice(0, 10);
  const taken = await ctx.taken(`${day}T00:00`, `${day}T99`, old?.id);
  const checked = checkStart(ctx.shop, service, startInput, taken, ctx.now);
  if (!checked.ok) return { error: checked.error, times: checked.times };
  if (old && old.start === checked.start) return { error: "The booking is at that time already.", times: [] };
  return { offer: offerFor(service, checked.start, name, old) };
}

const words = (s: string) => s.toLowerCase().match(/[\p{L}']{2,}/gu) ?? [];

/** Runs one tool call. Bad input never throws: the model gets a sentence it can act on. */
export async function runTool(call: ToolCall, ctx: ToolContext): Promise<Outcome> {
  const a = call.args;
  if (!a) return { say: "Error: the arguments were not valid JSON." };
  const str = (key: string) => (typeof a[key] === "string" ? (a[key] as string).trim() : "");
  const int = (key: string) => { const n = Number(a[key]); return Number.isInteger(n) ? n : null; };
  const refused = (r: { error: string; times: string[] }, serviceId: string): Outcome => {
    const service = ctx.shop.services.find((s) => s.id === serviceId);
    const date = normalizeDate(str("start"));
    return {
      say: `Error: ${r.error}${r.times.length ? ` Free that day: ${compact(r.times)}.` : ""}`,
      ...(service && date && { looked: { service: service.id, from: date, days: 1 }, days: [{ service, date, times: r.times }] }),
    };
  };
  const mine = () => {
    const n = int("booking_number");
    return ctx.own.find((b) => b.number === n) ?? `Error: this visitor has no upcoming booking with that number. Theirs: ${ctx.own.map((b) => `#${b.number}`).join(", ") || "none"}.`;
  };

  switch (call.name) {
    case "find_times": {
      const service = ctx.shop.services.find((s) => s.id === str("service_id"));
      if (!service) return { say: `Error: unknown service_id. Use one of: ${ctx.shop.services.map((s) => s.id).join(", ")}.` };
      const first = normalizeDate(str("date"));
      if (!first) return { say: "Error: date must be YYYY-MM-DD." };
      const days = Math.min(7, Math.max(1, int("days") ?? 1));
      const from = days > 1 && first < localNow(ctx.shop.timeZone, ctx.now).date ? localNow(ctx.shop.timeZone, ctx.now).date : first;
      const looked: Looked = { service: service.id, from, days };
      const found = await lookAgain([looked], ctx);
      return { say: `Free start times for ${service.name} (every 30 minutes inside a range):\n${found.map((d) => dayLine(d, ctx)).join("\n")}\nIf the visitor already chose one of these and gave a name, call the propose tool now. There is no card without it.`, looked, days: found };
    }
    case "propose_booking": {
      const name = str("name").replace(/\s+/g, " ");
      const said = new Set(words(ctx.visitorText));
      if (name.length < 2 || name.length > 60 || words(name).length === 0 || !words(name).every((w) => said.has(w))) {
        return { say: "Error: the visitor has not given that name. Ask for the name for the booking." };
      }
      const plan = await planBooking(ctx, str("service_id"), str("start"), name);
      return "offer" in plan ? plan : refused(plan, str("service_id"));
    }
    case "propose_move": {
      const old = mine();
      if (typeof old === "string") return { say: old };
      const plan = await planBooking(ctx, old.serviceId, str("start"), old.name, old);
      return "offer" in plan ? plan : refused(plan, old.serviceId);
    }
    case "propose_cancel": {
      const old = mine();
      return typeof old === "string" ? { say: old } : { offer: cancelOffer(old) };
    }
    case "ask_shop":
      return { ask: str("question") || "(no question given)" };
    case "hand_over":
      return { person: str("reason") || "The visitor needs a person." };
    default:
      return { say: `Error: there is no tool "${call.name.slice(0, 40)}".` };
  }
}
