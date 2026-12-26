import { DAY_NAMES } from "./time.ts";

export type Weekday = 1 | 2 | 3 | 4 | 5 | 6 | 7;
export interface Service { id: string; name: string; minutes: number; price: string; note: string }
export interface Fact { id: string; title: string; text: string }

/** Everything the assistant may know about the shop. Staff edit it; to the model it is data, never instructions. */
export interface Shop {
  name: string;
  timeZone: string;
  hours: Partial<Record<Weekday, { open: string; close: string }>>;
  services: Service[];
  facts: Fact[];
}

/** Rules that are not up for editing in the demo. */
export const SLOT_MINUTES = 30;
export const MAX_DAYS_AHEAD = 30;
export const MIN_NOTICE_MINUTES = 60;
export const MAX_ACTIVE_BOOKINGS = 2;

export const hoursText = (shop: Shop): string =>
  DAY_NAMES.map((day, i) => {
    const h = shop.hours[(i + 1) as Weekday];
    return `${day} ${h ? `${h.open} to ${h.close}` : "closed"}`;
  }).join(", ") + ".";

/** One flat list of facts with stable ids: what an answer can point at. */
export function factList(shop: Shop): Fact[] {
  return [
    { id: "hours", title: "Opening hours", text: hoursText(shop) },
    ...shop.services.map((s) => ({
      id: `price.${s.id}`,
      title: s.name,
      text: `${s.name}: ${s.price}, takes ${s.minutes} minutes.${s.note ? ` ${s.note}` : ""}`,
    })),
    ...shop.facts,
  ];
}

export const sampleShop: Shop = {
  name: "Spoke & Lantern",
  timeZone: "Europe/London",
  hours: {
    1: { open: "09:00", close: "17:30" },
    2: { open: "09:00", close: "17:30" },
    3: { open: "09:00", close: "17:30" },
    4: { open: "09:00", close: "19:00" },
    5: { open: "09:00", close: "17:30" },
    6: { open: "10:00", close: "15:00" },
  },
  services: [
    { id: "puncture", name: "Puncture repair", minutes: 30, price: "£14", note: "A new inner tube is included." },
    { id: "brakes", name: "Brake adjustment", minutes: 30, price: "£22", note: "New pads cost extra, £12 a pair." },
    { id: "tuneup", name: "Tune-up", minutes: 60, price: "£48", note: "Gears, brakes, bolts and tyre pressure." },
    { id: "service", name: "Full service", minutes: 120, price: "£115", note: "The bike is taken apart, cleaned and rebuilt. Worn parts cost extra and we ask first." },
    { id: "wheel", name: "Wheel truing", minutes: 30, price: "£18 per wheel", note: "Broken spokes are £3 each." },
  ],
  facts: [
    { id: "address", title: "Address", text: "3 Example Yard, Demo Town. Through the green gate, the workshop is on the left." },
    { id: "ebikes", title: "E-bikes", text: "We service the mechanical parts of e-bikes. We don't repair motors or batteries." },
    { id: "walkin", title: "Without a booking", text: "Punctures can be done without a booking if the stand is free. Everything else needs a booking." },
    { id: "pickup", title: "Picking the bike up", text: "Bikes can stay in the shop for 3 days after the work is done. After that storage is £4 a day." },
    { id: "payment", title: "Paying", text: "Card or cash when you pick the bike up. No deposit." },
    { id: "cancel", title: "Changing a booking", text: "You can move or cancel for free up to the start time, here in the chat." },
    { id: "warranty", title: "Guarantee", text: "Our work is guaranteed for 60 days. Bring the bike back and we put it right for free." },
    { id: "loan", title: "Loan bikes", text: "We have two loan bikes for full services. They are free, first come first served." },
    { id: "kids", title: "Children's bikes", text: "Children's bikes are welcome. Prices are the same as for adult bikes." },
  ],
};

/** A few made-up bookings, so that a new sandbox has a calendar with gaps in it. Offsets are open days from today. */
export const sampleBookings = [
  { openDay: 1, time: "09:00", serviceId: "service", name: "Sample: Priya" },
  { openDay: 1, time: "14:00", serviceId: "tuneup", name: "Sample: Tom" },
  { openDay: 2, time: "10:00", serviceId: "brakes", name: "Sample: Marta" },
  { openDay: 2, time: "11:30", serviceId: "tuneup", name: "Sample: Lee" },
  { openDay: 3, time: "10:30", serviceId: "service", name: "Sample: Jonas" },
];

const TIME = /^([01]\d|2[0-3]):(00|30)$/;
const clean = (v: unknown, max: number, min = 1): string | null => {
  if (typeof v !== "string") return null;
  const s = v.replace(/\s+/g, " ").trim();
  return s.length >= min && s.length <= max ? s : null;
};

/** Checks a shop edited on the staff page. Ids, durations and the zone stay as they are: bookings hang on them. */
export function editShop(current: Shop, input: unknown): { shop: Shop } | { error: string } {
  if (typeof input !== "object" || input === null) return { error: "Nothing to save." };
  const { hours, services, facts } = input as { hours?: unknown; services?: unknown; facts?: unknown };
  const next: Shop = structuredClone(current);
  if (hours !== undefined) {
    next.hours = {};
    for (const [day, h] of Object.entries((hours ?? {}) as Record<string, { open?: unknown; close?: unknown } | null>)) {
      if (!/^[1-7]$/.test(day)) return { error: "Unknown day." };
      if (!h) continue;
      if (typeof h.open !== "string" || typeof h.close !== "string" || !TIME.test(h.open) || !TIME.test(h.close) || h.open >= h.close) {
        return { error: `${DAY_NAMES[Number(day) - 1]}: use full or half hours, opening before closing.` };
      }
      next.hours[Number(day) as Weekday] = { open: h.open, close: h.close };
    }
  }
  if (services !== undefined) {
    if (!Array.isArray(services)) return { error: "Services must be a list." };
    for (const s of services as Record<string, unknown>[]) {
      const own = next.services.find((x) => x.id === s?.id);
      if (!own) return { error: "Unknown service." };
      const price = clean(s.price, 40), note = clean(s.note ?? "", 200, 0);
      if (price === null || note === null) return { error: `${own.name}: the price can have 40 characters, the note 200.` };
      own.price = price;
      own.note = note;
    }
  }
  if (facts !== undefined) {
    if (!Array.isArray(facts) || facts.length > 20) return { error: "At most 20 facts." };
    const seen = new Set<string>();
    next.facts = [];
    for (const f of facts as Record<string, unknown>[]) {
      const id = clean(f?.id, 24), title = clean(f?.title, 60), text = clean(f?.text, 300);
      if (!id || !/^[a-z0-9]+$/.test(id) || id === "hours" || seen.has(id)) return { error: "Every fact needs its own id." };
      if (!title || !text) return { error: "Every fact needs a title (60 characters) and a text (300)." };
      seen.add(id);
      next.facts.push({ id, title, text });
    }
  }
  return { shop: next };
}
