import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Browser, call, createWorld, lastText, MON, say, type State, type World } from "./harness.ts";

let w: World;
let visitor: Browser;
let ip = 0;
beforeAll(async () => { w = await createWorld(); });
afterAll(() => w.stop());
beforeEach(() => { w.model.reset(); visitor = new Browser(w, `203.0.113.${++ip}`); });
async function visitorIdOf(owner: Browser, index: number): Promise<string> { return (await owner.get("/api/staff")).chats[index].id; }

describe("staff", () => {
  it("takes over while the model is still writing: that answer is never sent", async () => {
    await visitor.post("/api/staff/open", {});
    const id = await visitorIdOf(visitor, 0);
    w.model.will({ ...say("A tune-up is £48.", "price.tuneup"), delayMs: 400 });
    const answer = visitor.chat("How much is a tune-up?");
    await expect.poll(() => w.model.requests.length).toBe(1);
    await visitor.post("/api/staff/mode", { visitor: id, mode: "human" });
    const s = await answer;
    expect(s.messages.map((m) => m.role)).toEqual(["visitor"]);
    expect(s.visitor?.mode).toBe("human");
  });

  it("a late card is dropped together with its message", async () => {
    await visitor.post("/api/staff/open", {});
    const id = await visitorIdOf(visitor, 0);
    w.model.will({ ...call("propose_booking", { service_id: "tuneup", start: `${MON}T15:30`, name: "Sam" }), delayMs: 400 });
    const answer = visitor.chat("Tune-up Monday 15:30, Sam");
    await expect.poll(() => w.model.requests.length).toBe(1);
    await visitor.post("/api/staff/reply", { visitor: id, text: "Hi Sam, Monday is hard, how about Tuesday?", key: "staff-key-1" });
    const s = await answer;
    expect(s.openCards).toHaveLength(0);
    expect(s.messages.map((m) => m.role)).toEqual(["visitor", "staff"]);
  });

  it("answers while the model stays quiet, then hands the chat back", async () => {
    const s = await visitor.chat("Can I talk to a person?");
    expect(s.visitor?.mode).toBe("human");
    expect((await visitor.chat("hello?")).messages.map((m) => m.role)).toEqual(["visitor", "bot", "visitor"]);
    expect(w.model.requests).toHaveLength(0);
    const id = await visitorIdOf(visitor, 0);
    for (let i = 0; i < 2; i++) await visitor.post("/api/staff/reply", { visitor: id, text: "Hi, Ben here.", key: "staff-key-2" });
    await visitor.post("/api/staff/mode", { visitor: id, mode: "bot" });
    w.model.will(say("A tune-up is £48.", "price.tuneup"));
    const after = await visitor.chat("How much is a tune-up?");
    expect(after.messages.filter((m) => m.role === "staff")).toHaveLength(1);
    expect(lastText(after)).toBe("A tune-up is £48.");
  });

  it("a newer message of the visitor replaces the answer to the older one", async () => {
    w.model.will({ ...say("A tune-up is £48.", "price.tuneup"), delayMs: 500 });
    await visitor.post("/api/staff/open", {});
    const first = visitor.chat("How much is a tune-up?");
    await expect.poll(() => w.model.requests.length).toBe(1);
    w.model.will(say("A full service is £115.", "price.service"));
    await visitor.chat("Sorry, I meant a full service");
    await first;
    const s: State = await visitor.get("/api/state");
    expect(s.messages.filter((m) => m.role === "bot").map((m) => m.body)).toEqual(["A full service is £115."]);
  });
});
