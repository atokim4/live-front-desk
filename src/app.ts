import { Hono, type Context } from "hono";
import type { RunModel } from "./agent/model.ts";
import { MODELS } from "./agent/model.ts";
import { Desk, TEXTS } from "./desk.ts";
import { dayOf, LIMITS, Limits } from "./limits.ts";
import { setUp } from "./schema.ts";
import { addressTag, COOKIE, FRAME_COOKIE, FRAME_HEADER, sign, signPass, verify, verifyPass } from "./session.ts";
import { offerFor } from "./agent/tools.ts";
import { cellsOf, dateProblem, freeTimes } from "./shop/calendar.ts";
import { editShop, sampleBookings, sampleShop, type Shop } from "./shop/shop.ts";
import { addDays, isoWeekday, localNow } from "./shop/time.ts";
import { Store, type Look, type Visitor } from "./store.ts";

export interface Env {
  DB: D1Database;
  ASSETS?: { fetch: (request: Request) => Promise<Response> };
  /** Optional settings, all with a default. */
  MODEL?: string;
  DAILY_NEURONS?: string;
  LOG_TURNS?: string;
}

export interface Platform<E extends Env> {
  run: (env: E) => RunModel;
  now: (request: Request) => number;
  callTimeoutMs?: number;
  secondTryMs?: number;
  turnBudgetMs?: number;
}

// Loading time zone data takes tens of milliseconds the first time. Here it counts as start-up, not as part of a 10 ms request.
localNow(sampleShop.timeZone, new Date(0));

const DAY_MS = 86_400_000;
export const SANDBOX_MS = DAY_MS;
const ENDED = "This chat has ended. Reload the page to start a new one.";

class Refuse extends Error {
  constructor(readonly status: 400 | 401 | 403 | 404 | 409 | 429, message: string, readonly extra: Record<string, unknown> = {}) { super(message); }
}

export function createApp<E extends Env>(platform: Platform<E>) {
  // Kept per running Worker so the check costs one read per start, not one per request. It holds no visitor's data.
  let ready: Promise<string> | null = null;
  const secretOf = (db: D1Database) => (ready ??= setUp(db).catch((err) => { ready = null; throw err; }));

  type C = Context<{ Bindings: E }>;
  const app = new Hono<{ Bindings: E }>();
  const log = (event: string, data: Record<string, unknown>) => console.log(JSON.stringify({ event, ...data }));

  const deskFor = (c: C) => {
    const store = new Store(c.env.DB);
    const limits = new Limits(c.env.DB);
    const now = () => platform.now(c.req.raw);
    const wanted = Number(c.env.DAILY_NEURONS);
    const desk = new Desk({
      store, limits, now, log,
      run: platform.run(c.env),
      model: modelOf(c.env),
      callTimeoutMs: platform.callTimeoutMs ?? 20_000,
      secondTryMs: platform.secondTryMs ?? 5_000,
      turnBudgetMs: platform.turnBudgetMs ?? 25_000,
      address: () => address(c),
      siteNeurons: wanted > 0 && wanted < 10_000 ? wanted : LIMITS.siteNeurons,
      logTurns: c.env.LOG_TURNS === "1",
    });
    return { store, limits, now, desk };
  };

  // Only our own script can set this header: a page elsewhere would need a permission this server never gives.
  const framed = (c: C) => c.req.header(FRAME_HEADER) !== undefined;
  const cookieOf = (c: C) => {
    const name = framed(c) ? FRAME_COOKIE : COOKIE;
    return (c.req.header("cookie") ?? "").split(/;\s*/).find((x) => x.startsWith(`${name}=`))?.slice(name.length + 1);
  };
  const visitorIdIn = async (c: C) => verify(await secretOf(c.env.DB), "session", cookieOf(c));
  const current = async (c: C): Promise<Visitor | null> => {
    const id = await visitorIdIn(c);
    return id ? new Store(c.env.DB).visitor(id, platform.now(c.req.raw)) : null;
  };
  const setCookie = async (c: C, visitorId: string, expiresAt: number) => {
    const maxAge = Math.max(1, Math.floor((expiresAt - platform.now(c.req.raw)) / 1000));
    const [name, site] = framed(c) ? [FRAME_COOKIE, "SameSite=None; Partitioned"] : [COOKIE, "SameSite=Lax"];
    c.header("set-cookie", `${name}=${await sign(await secretOf(c.env.DB), "session", visitorId)}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; ${site}`);
  };
  const address = async (c: C) => addressTag(await secretOf(c.env.DB), dayOf(platform.now(c.req.raw)), c.req.header("cf-connecting-ip") ?? "unknown");

  /** The visitor behind the cookie, or a new sandbox with this visitor as its owner. */
  const visitorOrNew = async (c: C): Promise<Visitor> => (await arrive(c, () => [])).visitor;
  /** The same, counted: `counters` travel with the first question to the database. */
  const arrive = async (c: C, counters: (visitorId: string) => D1PreparedStatement[]): Promise<{ visitor: Visitor; within: boolean }> => {
    const { store, limits } = deskFor(c);
    const knownId = await visitorIdIn(c);
    const known = knownId && (await store.arrive(knownId, platform.now(c.req.raw), counters(knownId)));
    if (known && known.visitor) return { visitor: known.visitor, within: known.within };
    const now = platform.now(c.req.raw);
    const day = dayOf(now);
    if (!(await limits.take(day, `new:${await address(c)}`, 1, LIMITS.addressSandboxes)) || !(await limits.take(day, "new", 1, LIMITS.siteSandboxes))) {
      throw new Refuse(429, "Too many new chats were started today. Please come back tomorrow.");
    }
    const id = crypto.randomUUID(), visitorId = crypto.randomUUID();
    const made = await store.createSandbox({ id, visitorId, shop: sampleShop, now, expiresAt: now + SANDBOX_MS, seed: seedFor(sampleShop, new Date(now)) }, counters(visitorId));
    await setCookie(c, visitorId, now + SANDBOX_MS);
    waitUntil(c, store.sweep(now));
    return made;
  };
  const mustKnow = async (c: C) => {
    const v = await current(c);
    if (!v) throw new Refuse(401, ENDED);
    return v;
  };
  const owner = async (c: C) => {
    const v = await mustKnow(c);
    if (v.role !== "owner") throw new Refuse(403, "Only the person who opened this demo shop can see its staff page.");
    return v;
  };

  const view = async (c: C, v: Visitor, look?: Look) => {
    const { visitor: fresh, messages, bookings, open } = look ?? (await deskFor(c).desk.look(v));
    if (!fresh) throw new Refuse(401, ENDED);
    return c.json({
      visitor: { label: fresh.label, role: fresh.role, mode: fresh.mode, endsAt: fresh.expiresAt },
      shop: shopView(fresh.shop), messages, bookings: bookings.map(({ visitorId: _v, id: _i, ...b }) => b), openCards: open, model: modelOf(c.env),
    });
  };

  app.use("/api/*", async (c, next) => {
    if (c.req.method !== "GET") {
      // The cookie alone must not be enough: another site's page can make a browser send it.
      const origin = c.req.header("origin");
      if (origin !== new URL(c.req.url).origin) throw new Refuse(403, "This request did not come from the shop's own page.");
      if (!c.req.header("content-type")?.startsWith("application/json")) throw new Refuse(400, "Send JSON.");
    }
    await next();
    c.header("cache-control", "no-store");
    c.header("x-content-type-options", "nosniff");
  });

  // ---- visitor ---------------------------------------------------------------------------------------------------

  app.get("/api/state", async (c) => {
    const v = await current(c);
    if (v) return view(c, v);
    // Looking costs nothing and stores nothing; a sandbox is made with the first message or booking.
    return c.json({ visitor: null, shop: shopView(sampleShop), messages: [], bookings: [], openCards: [], model: modelOf(c.env) });
  });

  app.post("/api/chat", async (c) => {
    const body = await json(c);
    const text = str(body.text, 600), key = keyIn(body.key);
    if (!text) throw new Refuse(400, "Write something first, up to 600 characters.");
    const { desk, limits } = deskFor(c);
    const day = dayOf(platform.now(c.req.raw)), from = await address(c);
    const { visitor: v, within } = await arrive(c, (id) => [limits.taking(day, `v:${id}`, 1, LIMITS.visitorMessages), limits.taking(day, `m:${from}`, 1, LIMITS.addressMessages)]);
    if (!within) {
      throw new Refuse(429, "That's the limit of messages for today. You can still book with the form.", { form: true });
    }
    return view(c, v, await desk.message(v, text, key, typeof body.seen === "number" ? body.seen : 0));
  });

  app.post("/api/confirm", async (c) => {
    const v = await mustKnow(c);
    const result = await deskFor(c).desk.confirm(v, str((await json(c)).card, 64));
    if (result.unknown) throw new Refuse(404, "There is no such card in this chat.");
    return view(c, v, result.look);
  });

  app.post("/api/drop", async (c) => {
    const v = await mustKnow(c);
    const card = str((await json(c)).card, 64);
    const { store, desk, now } = deskFor(c);
    return view(c, v, (await store.dropProposal(card, v.id)) ? await store.sayOnce(v.id, `x:${card}`, TEXTS.dropped, {}, now(), desk.stamp(v)) : undefined);
  });

  app.get("/api/times", async (c) => {
    const v = await current(c);
    const shop = v?.shop ?? sampleShop;
    const service = shop.services.find((s) => s.id === c.req.query("service"));
    const date = c.req.query("date") ?? "";
    if (!service) throw new Refuse(400, "Choose a service.");
    const now = new Date(platform.now(c.req.raw));
    const problem = dateProblem(shop, date, now);
    if (problem) return c.json({ times: [], problem });
    // A booking that is being moved doesn't stand in its own way.
    const moved = v && Number(c.req.query("move")) ? (await deskFor(c).store.upcoming(v.id, deskFor(c).desk.stamp(v))).find((b) => b.number === Number(c.req.query("move"))) : undefined;
    const taken = v ? await deskFor(c).store.taken(v.sandboxId, `${date}T00:00`, `${date}T99`, moved?.id) : new Set(seedFor(shop, now).flatMap((s) => cellsOf(s.offer.start, s.offer.minutes)));
    return c.json({ times: freeTimes(shop, service, date, taken, now), problem: null });
  });

  app.post("/api/form", async (c) => {
    const b = await json(c);
    const kind = b.kind === "move" || b.kind === "cancel" ? b.kind : "book";
    const name = str(b.name, 60);
    if (kind === "book" && name.length < 2) throw new Refuse(400, "Please give a name for the booking (a made-up one is fine).");
    const day = dayOf(platform.now(c.req.raw));
    const { visitor: v, within } = await arrive(c, (id) => [deskFor(c).limits.taking(day, `f:${id}`, 1, 60)]);
    if (!within) throw new Refuse(429, "That's the limit for today.");
    const r = await deskFor(c).desk.formOffer(v, { kind, name, serviceId: str(b.service, 40), start: str(b.start, 20), number: Number(b.number) || 0 });
    if ("error" in r) throw new Refuse(409, r.error);
    return view(c, v, r.look);
  });

  /** Lets a second person into the same made-up shop, as another visitor: how two people compete for one time. */
  app.post("/api/join", async (c) => {
    const sandboxId = await verify(await secretOf(c.env.DB), "invite", str((await json(c)).invite, 120));
    if (!sandboxId) throw new Refuse(404, "This invitation doesn't work.");
    const known = await current(c);
    if (known?.sandboxId === sandboxId) return view(c, known);
    const { store } = deskFor(c);
    const id = crypto.randomUUID(), now = platform.now(c.req.raw);
    if (!(await store.addGuest(id, sandboxId, now))) throw new Refuse(404, "This demo shop is closed or full.");
    const v = (await store.visitor(id, now))!;
    await setCookie(c, id, v.expiresAt);
    return view(c, v);
  });

  /** From the chat on another website to the shop's own pages, as the same visitor. */
  app.post("/api/pass", async (c) => c.json({ pass: await signPass(await secretOf(c.env.DB), (await visitorOrNew(c)).id, platform.now(c.req.raw)) }));
  app.post("/api/enter", async (c) => {
    const now = platform.now(c.req.raw);
    const token = str((await json(c)).pass, 160);
    const { store, limits } = deskFor(c);
    const pass = await verifyPass(await secretOf(c.env.DB), token, now);
    const v = pass && (await store.visitor(pass.visitorId, now));
    // Works once. Its signature is counted under the day it runs out, so midnight doesn't bring it back.
    if (!v || !(await limits.take(dayOf(pass.until), `pass:${token.slice(-43)}`, 1, 1))) throw new Refuse(404, "This link has expired. Open the staff page from the chat again.");
    await setCookie(c, v.id, v.expiresAt);
    return view(c, v);
  });

  // ---- staff: only the sandbox's owner, only that sandbox ----------------------------------------------------------

  app.post("/api/staff/open", async (c) => staffView(c, await visitorOrNew(c)));
  app.get("/api/staff", async (c) => staffView(c, await owner(c)));

  const staffView = async (c: C, v: Visitor) => {
    if (v.role !== "owner") throw new Refuse(403, "Only the person who opened this demo shop can see its staff page.");
    const { store, desk, limits, now } = deskFor(c);
    const { visitors, requests } = await store.chats(v.sandboxId);
    const [calendar, neuronsUsed, ...talks] = await Promise.all([
      store.calendar(v.sandboxId, desk.stamp(v).slice(0, 10)),
      limits.used(dayOf(now()), "neurons"),
      ...visitors.map((x) => store.messages(x.id)),
    ]);
    const chats = visitors.map((x, i) => ({ ...x, messages: talks[i], requests: requests.filter((r) => r.visitorId === x.id) }));
    return c.json({
      shop: v.shop, version: v.shopVersion, chats, neuronsUsed: Math.round(neuronsUsed), endsAt: v.expiresAt,
      bookings: calendar.map(({ id: _i, visitorId: _v, ...b }) => b), invite: await sign(await secretOf(c.env.DB), "invite", v.sandboxId),
    });
  };
  const inSandbox = (found: boolean) => { if (!found) throw new Refuse(404, "There is no such chat in this shop."); };

  const staffLimit = async (c: C, v: Visitor) => {
    if (!(await deskFor(c).limits.take(dayOf(platform.now(c.req.raw)), `s:${v.sandboxId}`, 1, 200))) throw new Refuse(429, "That's the limit for today.");
  };

  app.post("/api/staff/mode", async (c) => {
    const v = await owner(c), b = await json(c);
    await staffLimit(c, v);
    inSandbox(await deskFor(c).store.setMode(v.sandboxId, str(b.visitor, 64), b.mode === "bot" ? "bot" : "human"));
    return staffView(c, v);
  });
  app.post("/api/staff/reply", async (c) => {
    const v = await owner(c), b = await json(c);
    const text = str(b.text, 1000);
    if (!text) throw new Refuse(400, "Write something first.");
    const { store, now } = deskFor(c);
    await staffLimit(c, v);
    inSandbox(await store.staffReply(v.sandboxId, str(b.visitor, 64), text, keyIn(b.key), now()));
    return staffView(c, v);
  });
  app.post("/api/staff/shop", async (c) => {
    const v = await owner(c), b = await json(c);
    const edited = editShop(v.shop, b);
    if ("error" in edited) throw new Refuse(400, edited.error);
    await staffLimit(c, v);
    if (!(await deskFor(c).store.saveShop(v.sandboxId, edited.shop, Number(b.version)))) throw new Refuse(409, "Someone saved another change first. Reload and try again.");
    return staffView(c, await owner(c));
  });

  app.all("/api/*", () => { throw new Refuse(404, "Not found."); });
  app.all("*", (c) => (c.env.ASSETS ? c.env.ASSETS.fetch(c.req.raw) : c.text("Not found", 404)));

  app.onError((err, c) => {
    c.header("cache-control", "no-store");
    if (err instanceof Refuse) return c.json({ error: err.message, ...err.extra }, err.status);
    log("error", { path: new URL(c.req.url).pathname, error: err.message.slice(0, 300) });
    return c.json({ error: "Something went wrong on our side. Please try again." }, 500);
  });
  return app;
}

const modelOf = (env: Env) => (env.MODEL && MODELS.includes(env.MODEL) ? env.MODEL : MODELS[0]!);
const shopView = (s: Shop) => ({ name: s.name, hours: s.hours, timeZone: s.timeZone, services: s.services, facts: s.facts });
const str = (v: unknown, max: number): string => (typeof v === "string" && v.trim().length <= max ? v.trim() : "");
const keyIn = (v: unknown): string => {
  if (typeof v !== "string" || !/^[\w-]{8,64}$/.test(v)) throw new Refuse(400, "Every message needs its own key.");
  return v;
};
async function json(c: Context): Promise<Record<string, unknown>> {
  if (Number(c.req.header("content-length") ?? 0) > 20_000) throw new Refuse(400, "That is too long.");
  const raw = await c.req.text();
  // The header can be missing.
  if (raw.length > 20_000) throw new Refuse(400, "That is too long.");
  let body: unknown = null;
  try { body = JSON.parse(raw); } catch { /* answered below */ }
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new Refuse(400, "Send a JSON object.");
  return body as Record<string, unknown>;
}
/** Work that may finish after the answer. Outside a Worker request there is no context to hold it. */
function waitUntil(c: Context, work: Promise<unknown>): void {
  const quiet = work.catch((err: unknown) => console.log(JSON.stringify({ event: "sweep failed", error: String(err).slice(0, 200) })));
  c.executionCtx.waitUntil(quiet);
}

/** The made-up bookings of a new sandbox, on the next open days. Same input, same result. */
export function seedFor(shop: Shop, now: Date) {
  const openDays: string[] = [];
  for (let d = localNow(shop.timeZone, now).date; openDays.length < 5; d = addDays(d, 1)) if (shop.hours[isoWeekday(d)]) openDays.push(d);
  return sampleBookings.flatMap((b) => {
    const service = shop.services.find((s) => s.id === b.serviceId)!;
    const start = `${openDays[b.openDay]}T${b.time}`;
    return freeTimes(shop, service, start.slice(0, 10), new Set(), now).includes(b.time) ? [{ offer: offerFor(service, start, b.name) }] : [];
  });
}
