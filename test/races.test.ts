import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Browser, broken, createWorld, lastText, MON, NOW, say, type State, type World } from "./harness.ts";

let w: World;
let visitor: Browser;
let ip = 0;
beforeAll(async () => { w = await createWorld(); });
afterAll(() => w.stop());
beforeEach(() => { w.model.reset(); visitor = new Browser(w, `203.0.113.${++ip}`); });
const count = async (sql: string, ...args: unknown[]) => (await w.db.prepare(sql).bind(...args).first<number>("n"))!;
/** A second person in the same shop. */
async function guestOf(owner: Browser): Promise<Browser> {
  const { invite } = await owner.post("/api/staff/open", {});
  const guest = new Browser(w, `198.51.100.${++ip}`);
  await guest.post("/api/join", { invite });
  expect(guest.status).toBe(200);
  return guest;
}

describe("races", () => {
  it("two visitors, one time: one booking, and the other one is told", async () => {
    const other = await guestOf(visitor);
    const cards = [await visitor.card("tuneup", `${MON}T15:30`), await other.card("tuneup", `${MON}T16:00`)];
    const [a, b] = await Promise.all([visitor.confirm(cards[0]!), other.confirm(cards[1]!)]);
    expect(a.bookings.length + b.bookings.length).toBe(1);
    expect([lastText(a), lastText(b)].filter((t) => /just been taken/.test(t))).toHaveLength(1);
    expect(await broken(w.db)).toEqual([]);
  });

  it("the unique key decides even when both requests saw the time as free", async () => {
    // Straight to the write, past the checks that only pick the wording.
    const other = await guestOf(visitor);
    const { Store } = await import("../src/store.ts");
    const store = new Store(w.db);
    const cards = [await visitor.card("tuneup", `${MON}T15:30`), await other.card("tuneup", `${MON}T16:00`)];
    const proposals = await Promise.all(cards.map(async (id) => (await store.proposal(id, (await w.db.prepare("SELECT visitor_id v FROM proposal WHERE id = ?").bind(id).first<string>("v"))!, "2027-01-08T08:00")).card!));
    const results = await Promise.all(proposals.map((p) => store.carryOut(p, "2027-01-08T08:00", NOW)));
    expect(results.filter((r) => "done" in r)).toHaveLength(1);
    expect(results.filter((r) => "failed" in r && r.failed === "taken")).toHaveLength(1);
    expect(await broken(w.db)).toEqual([]);
  });

  it("the same confirmation five times at once: one booking, one message", async () => {
    const card = await visitor.card("tuneup", `${MON}T15:30`);
    const all = await Promise.all(Array.from({ length: 5 }, () => visitor.confirm(card)));
    for (const s of all) expect(s.bookings).toHaveLength(1);
    const s: State = await visitor.get("/api/state");
    expect(s.messages.filter((m) => m.body.startsWith("Booked:"))).toHaveLength(1);
    expect(await count("SELECT COUNT(*) n FROM booking WHERE proposal_id = ?", card)).toBe(1);
  });

  it("a confirmation repeated after the booking was cancelled does not take the time again", async () => {
    const card = await visitor.card("tuneup", `${MON}T15:30`);
    const [b] = (await visitor.confirm(card)).bookings;
    const s: State = await visitor.post("/api/form", { kind: "cancel", number: b!.number });
    await visitor.confirm(s.openCards[0]!);
    await visitor.confirm(card);
    expect((await visitor.get(`/api/times?service=tuneup&date=${MON}`)).times).toContain("15:30");
    expect(await broken(w.db)).toEqual([]);
  });

  it("the same message sent twice is answered once", async () => {
    w.model.will({ ...say("A tune-up is £48.", "price.tuneup"), delayMs: 100 });
    await visitor.post("/api/staff/open", {});
    await Promise.all([visitor.chat("How much is a tune-up?", "same-key-1"), visitor.chat("How much is a tune-up?", "same-key-1")]);
    expect(w.model.requests).toHaveLength(1);
    expect(((await visitor.get("/api/state")) as State).messages).toHaveLength(2);
  });
});

describe("a refusal is final", () => {
  it("a second copy of a refused confirmation can't book after the time became free", async () => {
    const other = await guestOf(visitor);
    const { Store } = await import("../src/store.ts");
    const store = new Store(w.db);
    const [first, second] = [await visitor.card("tuneup", `${MON}T15:30`), await other.card("tuneup", `${MON}T15:30`)];
    const booked = await visitor.confirm(first);
    const p = (await store.proposal(second, (await visitor.get("/api/staff")).chats[1].id, "2027-01-08T08:00")).card!;
    expect(await store.carryOut(p, "2027-01-08T08:00", NOW)).toEqual({ failed: "taken" });
    const s: State = await visitor.post("/api/form", { kind: "cancel", number: booked.bookings[0]!.number });
    await visitor.confirm(s.openCards[0]!);
    expect(await store.carryOut(p, "2027-01-08T08:00", NOW)).toEqual({ failed: "closed" });
  });
});
