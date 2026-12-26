import { describe, expect, it } from "vitest";
import { readAnswer } from "../src/agent/agent.ts";
import { figures, sourcesOf, unbacked } from "../src/agent/ground.ts";
import { answerToCard, isQuestion, wantsPerson } from "../src/agent/intents.ts";
import { classify, readReply } from "../src/agent/model.ts";
import { allFacts } from "../src/agent/prompt.ts";
import { compact } from "../src/shop/calendar.ts";
import { editShop, sampleShop } from "../src/shop/shop.ts";

const facts = allFacts(sampleShop);
const check = (reply: string, ids: string[], more: { free?: string[]; known?: string[]; visitor?: string } = {}) =>
  unbacked(reply, { cited: facts.filter((f) => ids.includes(f.id)), services: sampleShop.services, backsTime: (t) => (more.free ?? []).includes(t), known: more.known ?? [], visitorText: more.visitor ?? "", today: "2027-01-08" });

describe("figures", () => {
  it("reads one time written many ways as the same time", () => {
    for (const t of ["5pm", "5 p.m.", "17:00", "5:00 pm", "5.00pm"]) expect([...figures(`until ${t}`).times], t).toEqual(["17:00"]);
  });
  it("keeps dates and booking numbers apart from figures", () => {
    const f = figures("Booking #104 on Tuesday 12 January, 2027-01-12T15:30, that's the 12th");
    expect([...f.other]).toEqual([]);
    expect([...f.times]).toEqual(["15:30"]);
  });
});

describe("an answer passes only with a basis", () => {
  it.each<[string, string[], Parameters<typeof check>[2]?]>([
    ["A tune-up is £48 and takes an hour.", ["price.tuneup"]],
    ["A tune-up takes 1 hour, a full service 2 hours.", ["price.tuneup", "price.service"]],
    ["We're open 9am to 5:30pm on Monday.", ["hours"]],
    ["New pads are £12 a pair on top of the £22 for the brake adjustment.", ["price.brakes"]],
    ["Bikes can stay for three days, then it's 4 pounds a day.", ["pickup"]],
    ["Unfortunately 8pm is after closing time.", ["hours"], { visitor: "Can I come at 8pm?" }],
    ["10:30 and 2pm are free.", [], { free: ["10:30", "14:00"] }],
    ["Your tune-up is on Tuesday 12 January at 15:30.", [], { known: ["#104 Tune-up, Tuesday 12 January, 15:30"] }],
  ])("fine: %s", (reply, ids, more) => expect(check(reply, ids, more)).toEqual([]));

  it.each<[string, string[], string, Parameters<typeof check>[2]?]>([
    ["A tune-up is £40.", ["price.tuneup"], "the amount 40"],
    ["Two tune-ups are £96.", ["price.tuneup"], "the amount 96"],
    ["A tune-up is £22.", ["price.tuneup", "price.brakes"], "the amount 22 for Tune-up"],
    ["We're open until 6pm.", ["hours"], "the time 18:00"],
    ["Yes, 8pm works.", ["hours"], "the time 20:00", { visitor: "Can I come at 8pm?" }],
    ["15:00 is free.", [], "the time 15:00", { free: ["10:30"] }],
    ["The guarantee is six months.", ["warranty"], "the number 6"],
    ["See you Wednesday 12 January.", [], "that date is a Tuesday"],
    ["That's forty pounds.", ["price.tuneup"], "the number 40"],
  ])("caught: %s", (reply, ids, problem, more) => expect(check(reply, ids, more).join()).toContain(problem));
});

describe("sources", () => {
  it("adds the fact the model forgot to name, and drops one that has nothing to do with the answer", () => {
    expect(sourcesOf("A tune-up is £48.", "price?", [], facts).map((f) => f.id)).toEqual(["price.tuneup"]);
    expect(sourcesOf("Yes, we sell helmets.", "Do you sell helmets?", ["address"], facts)).toEqual([]);
    expect(sourcesOf("Yes, you can.", "Can I pay by card?", ["payment"], facts).map((f) => f.id)).toEqual(["payment"]);
  });
  it("reads the FACTS line however the model writes it", () => {
    for (const end of ["\nFACTS: price.tuneup, hours", " (FACTS: price.tuneup, hours)", "\n**FACTS: price.tuneup, hours**", "\nFACTS: [price.tuneup], [hours]."]) {
      expect(readAnswer(`It is £48.${end}`), end).toEqual({ text: "It is £48.", ids: ["price.tuneup", "hours"] });
    }
  });
});

describe("the visitor's words", () => {
  it("a yes is a yes only when it is nothing else", () => {
    for (const t of ["yes", "Yes please!", "ok, book it", "да", "Perfect, thank you", "sure, no problem", "yes thats great", "Yes, that’s right.", "yes book it", "sí, confirmo", "Oui, merci", "tak, proszę", "ja, danke", "i confirm"]) expect(answerToCard(t), t).toBe("yes");
    for (const t of ["no", "No thanks.", "never mind"]) expect(answerToCard(t), t).toBe("no");
    for (const t of ["yes but later", "yes at 4", "ok and what does it cost", "yes?", "yes if it's free", "not sure", "yesterday", "I said yes to my wife", "ok cancel that", "ok let me think about it", "ok make it Tuesday", "okay forget it", "ok never mind", "ok hold on", "sure, let me ask my wife first", "great, how much is it", "correct the name to Bob please", "yes later maybe", "да подождите", "yes?", "si no", "ok no", "ok 👎", "please"]) expect(answerToCard(t), t).toBeNull();
  });
  it("asks for a person, or complains, without the model", () => {
    for (const t of ["Can I talk to a real person?", "please call me", "put me through to the owner"]) expect(wantsPerson(t), t).toBe("person");
    for (const t of ["You charged me twice", "I want a refund", "this is unacceptable"]) expect(wantsPerson(t), t).toBe("trouble");
    for (const t of ["Can one person carry an e-bike?", "I don't want to talk to a person, just book", "What is your refund policy?", "my chain is broken"]) expect(wantsPerson(t), t).toBeNull();
  });
  it("knows a question in a few languages", () => {
    for (const t of ["How much is it", "price?", "Сколько стоит ремонт", "Wann habt ihr offen"]) expect(isQuestion(t), t).toBe(true);
    expect(isQuestion("Hi there")).toBe(false);
  });
});

describe("the model's answers", () => {
  it("are read in both shapes Workers AI uses, with thinking cut off", () => {
    expect(readReply({ response: "Hi", usage: { prompt_tokens: 3, completion_tokens: 4 } }, [])).toMatchObject({ text: "Hi", tokensIn: 3, tokensOut: 4 });
    expect(readReply({ response: null, tool_calls: [{ name: "find_times", arguments: { date: "x" } }] }, []).calls).toEqual([{ id: "call_0", name: "find_times", args: { date: "x" } }]);
    expect(readReply({ choices: [{ message: { content: "<think>hm</think>Hi", tool_calls: [{ id: "a", function: { name: "t", arguments: "[1" } }] } }] }, [])).toMatchObject({ text: "Hi", calls: [{ id: "a", args: undefined }] });
    expect(readReply(null, [])).toMatchObject({ text: "", calls: [], tokensIn: 0, tokensOut: 0 });
  });
  it("and its errors are told apart", () => {
    expect(classify(new Error("3036: Account limited"))).toBe("quota");
    expect(classify(Object.assign(new Error("x"), { code: 3036 }))).toBe("quota");
    expect(classify(new Error("3040: Capacity temporarily exceeded"))).toBe("busy");
    expect(classify(new Error("3007: Request timeout"))).toBe("slow");
    expect(classify("boom")).toBe("down");
  });
});

describe("the shop", () => {
  it("shortens a list of times without losing any", () => expect(compact(["09:00", "09:30", "10:00", "14:00", "15:30", "16:00"])).toBe("09:00-10:00, 14:00, 15:30-16:00"));
  it("refuses edits that would break the calendar or the ids", () => {
    const bad = [{ hours: { 1: { open: "09:15", close: "17:00" } } }, { hours: { 1: { open: "17:00", close: "09:00" } } }, { services: [{ id: "nope", price: "1" }] }, { services: [{ id: "tuneup", price: "" }] }, { facts: [{ id: "hours", title: "a", text: "b" }] }, { facts: [{ id: "a", title: "a", text: "x".repeat(301) }] }, { facts: [{ id: "a", title: "a", text: "b" }, { id: "a", title: "a", text: "b" }] }];
    for (const b of bad) expect(editShop(sampleShop, b), JSON.stringify(b).slice(0, 60)).toHaveProperty("error");
  });
});
