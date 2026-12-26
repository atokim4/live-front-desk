import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Browser, call, createWorld, last, lastText, MON, say, type World } from "./harness.ts";

let w: World;
let visitor: Browser;
let ip = 0;
beforeAll(async () => { w = await createWorld(); });
afterAll(() => w.stop());
beforeEach(() => { w.model.reset(); visitor = new Browser(w, `203.0.113.${++ip}`); });

describe("answers", () => {
  it("carry the fact they came from", async () => {
    w.model.will(say("A tune-up is £48 and takes 60 minutes.", "price.tuneup"));
    const s = await visitor.chat("How much is a tune-up?");
    expect(lastText(s)).toBe("A tune-up is £48 and takes 60 minutes.");
    expect(last(s).extra.facts?.map((f) => f.id)).toEqual(["price.tuneup"]);
  });

  it("with a price from nowhere are sent back twice, then replaced by the shop's own words", async () => {
    w.model.will(say("A tune-up is £40.", "price.tuneup"), say("It's only £40!", "price.tuneup"), say("Just £40.", "price.tuneup"));
    const s = await visitor.chat("How much is a tune-up?");
    expect(lastText(s)).toContain("£48");
    expect(lastText(s)).not.toContain("40!");
    expect(w.model.requests[1]!.messages.at(-1)!.content).toContain("the amount 40");
  });

  it("about opening hours need no lookup", async () => {
    w.model.will(say("Yes, you can come in on Saturday from 10:00 to 15:00.", "hours"));
    expect(last(await visitor.chat("Are you open on Saturday?"))).toMatchObject({ role: "bot", extra: { facts: [{ id: "hours" }] } });
  });

  it("without any fact go to the shop, and land on the staff page", async () => {
    w.model.will(say("Yes, we sell helmets."), say("Sure, helmets are in stock."), say("We have helmets."));
    const s = await visitor.chat("Do you sell helmets?");
    expect(lastText(s)).toMatch(/^I don't have that in the shop's information/);
    const staff = await visitor.get("/api/staff");
    expect(staff.chats[0].requests).toMatchObject([{ kind: "question", text: "Do you sell helmets?" }]);
    expect(staff.chats[0].mode).toBe("bot");
  });

  it("can answer one half and ask the shop about the other", async () => {
    w.model.will(call("ask_shop", { question: "Do you sell helmets?" }, "A puncture repair is £14.\nFACTS: price.puncture"));
    const s = await visitor.chat("What does a puncture cost and do you sell helmets?");
    expect(lastText(s)).toMatch(/^A puncture repair is £14\.\n\nI don't have that/);
  });

  it("change as soon as staff edits a fact", async () => {
    const { shop, version } = await visitor.post("/api/staff/open", {});
    shop.services[2].price = "£55";
    await visitor.post("/api/staff/shop", { version, services: shop.services });
    expect(visitor.status).toBe(200);
    w.model.will(say("A tune-up is £55.", "price.tuneup"));
    expect(lastText(await visitor.chat("How much is a tune-up?"))).toBe("A tune-up is £55.");
    expect(w.model.requests[0]!.messages[0]!.content).toContain("Tune-up: £55");
    await visitor.post("/api/staff/shop", { version, services: shop.services });
    expect(visitor.status).toBe(409); // an old version must not overwrite a newer one
  });

  it("never show a tool call written as text", async () => {
    w.model.will({ text: '<tool_call>{"name":"find_times"}</tool_call>' }, { text: "```json\n{}\n```" }, { text: "find_times" });
    const s = await visitor.chat("Is Monday free?");
    expect(last(s)).toMatchObject({ role: "notice", extra: { reason: "unsure", form: true } });
  });

  it("switch the model's thinking off and send every tool result with its call's id", async () => {
    w.model.will(call("find_times", { service_id: "tuneup", date: MON }), say("On Monday you can come at 10:30."));
    await visitor.chat("Tune-up on Monday?");
    expect(w.model.requests[0]).toMatchObject({ model: "@cf/google/gemma-4-26b-a4b-it", chat_template_kwargs: { enable_thinking: false }, temperature: 0 });
    expect(w.model.requests[1]!.messages.at(-1)).toMatchObject({ role: "tool", tool_call_id: "c1_0" });
  });
});
