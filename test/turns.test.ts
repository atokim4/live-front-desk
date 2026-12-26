import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { clauses, FreeTimes } from "../src/agent/lookups.ts";
import { sampleShop } from "../src/shop/shop.ts";
import { Browser, broken, call, createWorld, last, lastText, MON, say, TUE, WED, type State, type World } from "./harness.ts";

let w: World;
let visitor: Browser;
let ip = 0;
beforeAll(async () => { w = await createWorld(); });
afterAll(() => w.stop());
beforeEach(() => { w.model.reset(); visitor = new Browser(w, `203.0.113.${++ip}`); });

/** First turn: the model looks Tuesday up for a brake adjustment and offers times. */
async function offered(): Promise<State> {
  w.model.will(call("find_times", { service_id: "brakes", date: TUE }), say("On Tuesday 12 January 15:00 and 15:30 are free. Which one suits you, and what is your name?"));
  const s = await visitor.chat("I need new brakes adjusted on Tuesday");
  expect(lastText(s)).toContain("15:00 and 15:30 are free");
  return s;
}
/** Somebody else in the same shop books a time. */
async function takenByOther(service: string, start: string) {
  const { invite } = await visitor.post("/api/staff/open", {});
  const guest = new Browser(w, `198.51.100.${++ip}`);
  await guest.post("/api/join", { invite });
  await guest.confirm(await guest.card(service, start));
}
const system = () => w.model.requests.at(-1)!.messages[0]!.content;
const corrections = () => w.model.requests.flatMap((r) => r.messages).filter((m) => m.content?.startsWith("(Server check")).map((m) => m.content);

describe("a booking over several messages", () => {
  it("time first, name next: a card, without a second lookup by the model", async () => {
    await offered();
    w.model.will(say("Good, 15:00 on Tuesday 12 January is free. What is your name?"));
    const s = await visitor.chat("3 in the afternoon is good");
    expect(lastText(s)).toBe("Good, 15:00 on Tuesday 12 January is free. What is your name?");
    w.model.will(call("propose_booking", { service_id: "brakes", start: `${TUE}T15:00`, name: "Omar" }));
    const card = await visitor.chat("Omar");
    expect(lastText(card)).toBe("Please check: Brake adjustment, Tuesday 12 January, 15:00, for Omar, £22. Nothing is booked until you confirm.");
    expect((await visitor.chat("yes")).bookings).toMatchObject([{ start: `${TUE}T15:00`, name: "Omar" }]);
    expect(corrections()).toEqual([]);
    expect(w.model.left).toBe(0);
  });

  it("'we can do 15:00' needs no shop fact after a lookup, a claim about the shop still does", async () => {
    await offered();
    w.model.will(say("We can do 15:00 on Tuesday. What is your name?"));
    expect(lastText(await visitor.chat("Is 3pm still ok?"))).toBe("We can do 15:00 on Tuesday. What is your name?");
    w.model.will(...Array.from({ length: 3 }, () => say("Yes, we sell helmets.")));
    expect(lastText(await visitor.chat("Do you sell helmets?"))).toMatch(/^I don't have that in the shop's information/);
  });

  it("a time taken between two messages is not offered again", async () => {
    await offered();
    await takenByOther("brakes", `${TUE}T15:00`);
    w.model.will(say("15:00 on Tuesday is free. What is your name?"), say("Sorry, 15:00 on Tuesday has just been taken, but 15:30 is free."));
    const s = await visitor.chat("3 in the afternoon is good");
    expect(system()).toMatch(/Tuesday 2027-01-12: .*15:30/);
    expect(system()).not.toMatch(/Tuesday 2027-01-12: .*(15:00|14:30-1[5-9])/);
    expect(corrections().join()).toContain("the time 15:00");
    expect(lastText(s)).toBe("Sorry, 15:00 on Tuesday has just been taken, but 15:30 is free.");
    w.model.will(call("propose_booking", { service_id: "brakes", start: `${TUE}T15:00`, name: "Omar" }), say("15:00 is no longer free. Would 15:30 do?"));
    const after = await visitor.chat("Omar, I still want 3pm");
    expect(after.openCards).toHaveLength(0);
    expect(lastText(after)).toBe("15:00 is no longer free. Would 15:30 do?");
    expect(await broken(w.db)).toEqual([]);
  });

  it("a time that opened up between two messages can be offered", async () => {
    await visitor.confirm(await visitor.card("brakes", `${TUE}T15:00`));
    w.model.will(call("find_times", { service_id: "brakes", date: TUE }), say("On Tuesday 15:30 is free."));
    const s = await visitor.chat("What about brakes for my other bike on Tuesday");
    const id = (await visitor.post("/api/form", { kind: "cancel", number: s.bookings[0]!.number })).openCards[0];
    await visitor.confirm(id);
    w.model.will(say("Yes, 15:00 on Tuesday is free now."));
    expect(lastText(await visitor.chat("And now, is 3pm free?"))).toBe("Yes, 15:00 on Tuesday is free now.");
  });

  it.each([
    ["named in the answer", "Wednesday at 15:30 is free. What is your name?"],
    ["named only by the visitor", "15:30 is free. What is your name?"],
    ["with its date", "We can do Wednesday 13 January at 15:30. What is your name?"],
  ])("another day needs its own lookup: %s", async (_, wrong) => {
    await offered();
    w.model.will(say(wrong), call("find_times", { service_id: "brakes", date: WED }), say("On Wednesday 13 January 15:30 is free. What is your name?"));
    const s = await visitor.chat("Actually Wednesday is better, same time");
    expect(corrections().join()).toMatch(/free times for .+ without a lookup/);
    expect(lastText(s)).toBe("On Wednesday 13 January 15:30 is free. What is your name?");
    // From here on Wednesday is the day that is looked up again.
    w.model.will(say("What is your name?"));
    await visitor.chat("ok good");
    expect(system()).toContain("Wednesday 2027-01-13: ");
    expect(system()).not.toContain("Tuesday 2027-01-12: ");
  });

  it("the same weekday a week later needs its own lookup", async () => {
    await offered();
    w.model.will(say("Tuesday 19 January at 15:30 is free."), say("Which day do you mean?"));
    expect(lastText(await visitor.chat("Rather one week later"))).toBe("Which day do you mean?");
  });

  it("another service needs its own lookup", async () => {
    await offered();
    w.model.will(say("15:30 on Tuesday is free for that too."), call("find_times", { service_id: "service", date: TUE }), say("For a full service on Tuesday 15:30 is free."));
    const s = await visitor.chat("Make it a full service instead");
    expect(corrections().join()).toMatch(/free times for Full service without a lookup/);
    expect(lastText(s)).toBe("For a full service on Tuesday 15:30 is free.");
  });

  it("opening hours don't become free times because of an earlier lookup", async () => {
    await offered();
    const wrong = say("You can bring it on Tuesday between 09:00 and 17:30.", "hours");
    w.model.will(wrong, say("15:00 and 15:30 are free on Tuesday."));
    expect(lastText(await visitor.chat("When could I bring it?"))).toBe("15:00 and 15:30 are free on Tuesday.");
    expect(corrections().join()).toContain("the time 17:30");
    w.model.will(wrong, wrong, wrong);
    expect(last(await visitor.chat("So when could I bring it?")).extra).toMatchObject({ reason: "unsure", form: true });
    // Closing time itself may still be said.
    w.model.will(say("15:30 is free on Tuesday, and we close at 17:30.", "hours"));
    expect(lastText(await visitor.chat("And 3:30pm?"))).toBe("15:30 is free on Tuesday, and we close at 17:30.");
  });

  it("hours changed by staff between two messages count at once", async () => {
    await offered();
    const { shop, version } = await visitor.post("/api/staff/open", {});
    delete shop.hours[2];
    await visitor.post("/api/staff/shop", { version, hours: shop.hours });
    expect(visitor.status).toBe(200);
    w.model.will(say("15:00 on Tuesday is free."), say("Sorry, we are closed on Tuesday now. Which other day suits you?", "hours"));
    expect(lastText(await visitor.chat("3 in the afternoon is good"))).toMatch(/^Sorry, we are closed/);
    expect(system()).toContain("Tuesday 2027-01-12: The shop is closed on that day.");
  });

  it("works after the model's answer was held back", async () => {
    w.model.will(call("find_times", { service_id: "brakes", date: MON }), ...Array.from({ length: 3 }, () => say("Monday at 11:30 is free.")));
    expect(last(await visitor.chat("Brakes on Monday?")).extra).toMatchObject({ reason: "unsure" });
    w.model.will(say("On Monday 15:30 is free. What is your name?"));
    expect(lastText(await visitor.chat("Half past three?"))).toBe("On Monday 15:30 is free. What is your name?");
  });

  it("costs one more trip to the database, and none before a lookup", async () => {
    w.model.will(say("A tune-up is £48.", "price.tuneup"), say("A tune-up is £48.", "price.tuneup"));
    await visitor.chat("How much is a tune-up?");
    await visitor.chat("How much is a tune-up?");
    const plain = visitor.trips;
    await offered();
    w.model.will(say("What is your name?"));
    await visitor.chat("3 in the afternoon is good");
    expect(visitor.trips).toBe(plain + 1);
  });
});

describe("one answer against the days that were looked up", () => {
  const brakes = sampleShop.services[1]!;
  const day = { service: brakes, date: "2026-12-29", times: ["09:00", "09:30", "10:00", "12:30", "13:00", "13:30", "14:30", "17:00"] };
  const problems = (reply: string, question = "") => {
    const f = new FreeTimes([day], sampleShop.services, reply, question, "2026-12-25");
    return clauses(reply).filter((c) => /\d:\d/.test(c)).flatMap((c) => f.offerProblems(c, []));
  };
  const backed = (time: string, reply: string, question = "") => new FreeTimes([day], sampleShop.services, reply, question, "2026-12-25").backs(time, reply);

  // The first three are sentences of the live model.
  it.each([
    "We have availability for brake adjustments on Tuesday 29 December between 09:00-10:00 and 12:30-17:00.",
    "I am sorry, but 14:00 is not available on Tuesday 29 December. I have free slots at 09:00, 12:30, and from 14:30 onwards.",
    "I can certainly help with that brake adjustment on Tuesday 29 December at 09:00.",
    "Monday is full, but on Tuesday 09:00 is free.",
    "On December 29 we can do 09:30.",
    "09:00 is free on the 29th.",
  ])("fine: %s", (reply) => expect(problems(reply)).toEqual([]));

  it.each([
    ["You can come on Wednesday at 09:00.", "", "free times for Wednesday"],
    ["On Tuesday and Wednesday 09:00 is free.", "", "free times for Wednesday"],
    ["Tomorrow at 09:00 is free.", "", "free times for tomorrow"],
    ["09:00 is free.", "und am Mittwoch?", "free times for Mittwoch"],
    ["09:00 is free.", "а в среду?", "free times for среду"],
    ["Tuesday 5 January at 09:00 is free.", "", "free times for 5 January"],
    ["A full service is possible, 09:00 is free.", "", "free times for Full service"],
    ["On Tuesday 09:00 to 17:30 is available.", "", "the time 17:30"],
    ["No problem, 11:00 is free on Tuesday.", "", "the time 11:00"],
  ])("caught: %s %s", (reply, question, problem) => expect(problems(reply, question).join()).toContain(problem));

  it("a time may be called taken only when it was looked up and is", () => {
    expect(backed("14:00", "14:00 on Tuesday is taken.")).toBe(true);
    expect(backed("14:00", "14:00 on Wednesday is taken.")).toBe(false);
    expect(backed("11:00", "14:00 on Tuesday is taken, 11:00 is free.")).toBe(false);
  });
});
