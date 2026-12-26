import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Browser, call, createWorld, last, MON, NOW, say, type World } from "./harness.ts";
import { network } from "../src/session.ts";

let w: World;
let visitor: Browser;
let ip = 0;
beforeAll(async () => { w = await createWorld(); });
afterAll(() => w.stop());
beforeEach(async () => { w.model.reset(); visitor = new Browser(w, `203.0.113.${++ip}`); await w.db.prepare("DELETE FROM usage WHERE scope = 'neurons'").run().catch(() => {}); });

describe("when the model fails, the chat says so and the form still books", () => {
  it.each([
    ["quota", { status: 429, body: '{"errors":[{"code":3036,"message":"you have used up your daily free allocation of 10,000 neurons"}]}' }],
    ["down", { status: 500, body: "boom" }],
    ["slow", { ...say("too late"), delayMs: 2500 }],
  ] as const)("%s", async (reason, script) => {
    w.model.will(script);
    const s = await visitor.chat("How much is a tune-up?");
    expect(last(s)).toMatchObject({ role: "notice", extra: { reason, form: true } });
    expect((await visitor.confirm(await visitor.card("tuneup", `${MON}T15:30`))).bookings).toHaveLength(1);
  });

  it("rubbish: empty answers, broken arguments and unknown tools end in a plain sentence and a note for staff", async () => {
    for (const bad of [{ raw: {} }, call("find_times", "{not json"), call("drop_table", { x: 1 })]) {
      w.model.reset();
      w.model.will(bad, bad, bad, bad);
      expect(last(await visitor.chat("Is Monday free?"))).toMatchObject({ role: "notice", extra: { reason: "unsure" } });
    }
    expect((await visitor.get("/api/staff")).chats[0].requests).toHaveLength(3);
  });

  it("busy (3040) is tried once more", async () => {
    w.model.will({ status: 429, body: '{"code":3040,"message":"Capacity temporarily exceeded, please try again."}' }, say("A tune-up is £48.", "price.tuneup"));
    expect(last(await visitor.chat("How much is a tune-up?")).role).toBe("bot");
  });

  it("after 3036 the model is left alone until the next day (UTC)", async () => {
    w.model.will({ status: 429, body: '{"code":3036}' });
    await visitor.chat("How much is a tune-up?");
    await visitor.chat("Hello?");
    expect(w.model.requests).toHaveLength(1);
    visitor.now = NOW + 17 * 3_600_000; // past midnight UTC, still inside the 24 hours
    w.model.will(say("A tune-up is £48.", "price.tuneup"));
    expect(last(await visitor.chat("How much is a tune-up?")).role).toBe("bot");
  });
});

describe("limits are counted before the model is called", () => {
  it("per visitor", async () => {
    w.model.will(...Array.from({ length: 41 }, () => say("A tune-up is £48.", "price.tuneup")));
    for (let i = 0; i < 40; i++) await visitor.chat("How much is a tune-up?");
    const s = await visitor.chat("How much is a tune-up?");
    expect(visitor.status).toBe(429);
    expect(s).toMatchObject({ form: true });
    expect(w.model.requests).toHaveLength(40);
  });

  it("per address: new chats don't reset it", async () => {
    let refused = 0;
    for (let i = 0; i < 47; i++) {
      visitor.cookie = "";
      await visitor.post("/api/staff/open", {});
      if (visitor.status === 429) refused++;
    }
    expect(refused).toBe(2);
    const row = await w.db.prepare("SELECT GROUP_CONCAT(scope) s FROM usage").first<string>("s");
    expect(row).not.toContain("203.0.113"); // the address itself is never stored
  });

  it("one IPv6 network is one address", () => {
    const same = ["2001:db8:1:2::1", "2001:0db8:0001:0002:ffff:1:2:3", "2001:DB8:1:2:0:0:0:9"].map(network);
    expect(new Set(same)).toEqual(new Set(["2001:db8:1:2"]));
    expect(network("2001:db8:1:3::1")).not.toBe(same[0]);
    expect(network("2001:db8::1")).toBe("2001:db8:0:0");
    expect(network("203.0.113.7")).toBe("203.0.113.7");
  });

  it("one address can't use up the site's allowance, and one that can't pay leaves the site's counter alone", async () => {
    const day = new Date(NOW).toISOString().slice(0, 10);
    await w.db.prepare("DELETE FROM usage WHERE scope LIKE 'n:%'").run(); // other tests' addresses
    const used = (scope: string) => w.db.prepare("SELECT n FROM usage WHERE day = ? AND scope LIKE ?").bind(day, scope).first<number>("n");
    w.model.will(say("A tune-up is £48.", "price.tuneup"));
    await visitor.chat("How much is a tune-up?");
    expect(await used("n:%")).toBeCloseTo((await used("neurons"))!, 6);
    await w.db.prepare("UPDATE usage SET n = 2999 WHERE scope LIKE 'n:%'").run();
    const before = await used("neurons");
    const asked = w.model.requests.length;
    expect(last(await visitor.chat("And a full service?")).extra.reason).toBe("quota");
    expect(w.model.requests.length).toBe(asked);
    expect(await used("neurons")).toBeCloseTo(before!, 6);
  });

  it("a call that cost more than was held is charged in full", async () => {
    w.model.will({ text: "A tune-up is £48.\nFACTS: price.tuneup", usage: [30_000, 60] });
    await visitor.chat("How much is a tune-up?");
    expect(await w.db.prepare("SELECT n FROM usage WHERE scope = 'neurons'").first<number>("n")).toBeCloseTo((30_000 * 9_091 + 60 * 27_273) / 1e6, 3);
  });

  it("for the whole site, also when many ask at once", async () => {
    const small = await createWorld({ DAILY_NEURONS: "100" });
    try {
      // Each call may cost about 25 neurons at most, so four fit in at the same time.
      small.model.will(...Array.from({ length: 12 }, () => ({ ...say("A tune-up is £48.", "price.tuneup"), delayMs: 300 })));
      const people = Array.from({ length: 12 }, (_, i) => new Browser(small, `198.51.100.${i}`));
      await people[0]!.post("/api/staff/open", {});
      const all = await Promise.all(people.map((p) => p.chat("How much is a tune-up?")));
      const quiet = all.filter((s) => last(s).extra.reason === "quota").length;
      expect(small.model.requests.length).toBe(12 - quiet);
      expect(quiet).toBeGreaterThanOrEqual(6);
      const used = await small.db.prepare("SELECT n FROM usage WHERE scope = 'neurons'").first<number>("n");
      // 2,000 tokens in and 60 out on gemma are 19.8 neurons: the holds were given back.
      expect(used).toBeCloseTo((12 - quiet) * 19.8184, 1);
    } finally { await small.stop(); }
  });

  it("two first visitors at once set the database up once", async () => {
    const fresh = await createWorld();
    try {
      const two = [new Browser(fresh), new Browser(fresh)];
      await Promise.all(two.map((b) => b.post("/api/staff/open", {})));
      expect(two.map((b) => b.status)).toEqual([200, 200]);
      for (const b of two) expect((await b.get("/api/state")).visitor).not.toBeNull();
    } finally { await fresh.stop(); }
  });
});

describe("a model call that hangs", () => {
  let quick: World;
  beforeAll(async () => { quick = await createWorld({ SECOND_TRY_MS: "150", CALL_TIMEOUT_MS: "3000" }); });
  afterAll(() => quick.stop());
  const used = () => quick.db.prepare("SELECT n FROM usage WHERE scope = 'neurons'").first<number>("n");
  beforeEach(async () => { quick.model.reset(); visitor = new Browser(quick, visitor.address); await quick.db.prepare("DELETE FROM usage WHERE scope = 'neurons'").run().catch(() => {}); });

  it("is asked once more, and the first answer counts, once", async () => {
    quick.model.will({ ...say("A tune-up is £48.", "price.tuneup"), delayMs: 1500 }, say("The tune-up costs £48.", "price.tuneup"));
    const started = Date.now();
    const s = await visitor.chat("How much is a tune-up?");
    expect(Date.now() - started).toBeLessThan(1200);
    expect(s.messages.map((m) => m.body)).toEqual(["How much is a tune-up?", "The tune-up costs £48."]);
    expect(quick.model.requests).toHaveLength(2);
    expect(await used()).toBeGreaterThan(19.8184 + 15); // the slower call stays paid for
  });
  it("the first call still counts when the second one fails", async () => {
    quick.model.will({ ...say("A tune-up is £48.", "price.tuneup"), delayMs: 600 }, { status: 500, body: "boom" });
    expect(last(await visitor.chat("How much is a tune-up?")).body).toBe("A tune-up is £48.");
  });
  it("and the second one when the first fails late", async () => {
    quick.model.will({ status: 500, body: "boom", delayMs: 400 }, { ...say("A tune-up is £48.", "price.tuneup"), delayMs: 600 });
    expect(last(await visitor.chat("How much is a tune-up?")).body).toBe("A tune-up is £48.");
  });
  it("no second call when the day's allowance can't pay for it", async () => {
    const poor = await createWorld({ SECOND_TRY_MS: "150", CALL_TIMEOUT_MS: "3000", DAILY_NEURONS: "35" });
    try {
      poor.model.will({ ...say("A tune-up is £48.", "price.tuneup"), delayMs: 700 }, say("no"));
      expect(last(await new Browser(poor).chat("How much is a tune-up?")).body).toBe("A tune-up is £48.");
      expect(poor.model.requests).toHaveLength(1);
    } finally { await poor.stop(); }
  });
});

describe("trips to the database, each costs CPU time on the hosted plan", () => {
  it("few per request", async () => {
    await visitor.post("/api/staff/open", {});
    w.model.will(say("A tune-up is £48.", "price.tuneup"));
    await visitor.chat("How much is a tune-up?");
    expect(visitor.trips).toBeLessThanOrEqual(4);
    w.model.will(call("find_times", { service_id: "tuneup", date: MON }), say("15:30 is free. What name should I use?"));
    await visitor.chat("Is Monday at 15:30 free for a tune-up?");
    expect(visitor.trips).toBeLessThanOrEqual(6);
    await visitor.confirm(await visitor.card("tuneup", `${MON}T15:30`));
    expect(visitor.trips).toBeLessThanOrEqual(5);
    await visitor.get("/api/state");
    expect(visitor.trips).toBeLessThanOrEqual(2);
  });
  it("what a call didn't use comes back, over several calls and when nothing usable came", async () => {
    w.model.will(call("find_times", { service_id: "tuneup", date: MON }), say("15:30 is free. What name should I use?"));
    await visitor.chat("Is Monday at 15:30 free for a tune-up?");
    const used = () => w.db.prepare("SELECT n FROM usage WHERE scope = 'neurons'").first<number>("n");
    expect(await used()).toBeCloseTo(2 * 19.8184, 1);
    w.model.will({ raw: { usage: { prompt_tokens: 2000, completion_tokens: 60 } } }, { status: 500, body: "boom" });
    await visitor.chat("Hello?");
    expect(await used()).toBeGreaterThan(3 * 19.8184); // the failed call's cost is not known, so it stays paid for
  });
});
