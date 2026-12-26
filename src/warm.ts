import { runAgent } from "./agent/agent.ts";
import { answerToCard, wantsPerson } from "./agent/intents.ts";
import { ceiling, readReply, requestBody, type ModelRequest } from "./agent/model.ts";
import { lookAgain } from "./agent/lookups.ts";
import { buildPrompt, toHistory } from "./agent/prompt.ts";
import { cardText } from "./desk.ts";
import { sampleShop } from "./shop/shop.ts";
import { addDays, localNow, toStamp } from "./shop/time.ts";
import type { Booking, Message } from "./store.ts";

/**
 * Goes through a few made-up turns while the Worker starts. The engine translates each function and pattern when it is first used,
 * and a quiet site answers nearly every visitor from a new Worker, so without this every visitor's request pays for it. Start-up has
 * its own limit of a second. Touches no database, no model and no visitor; a fault here must never keep the site from starting.
 */
export async function warmUp(): Promise<void> {
  try {
    const now = new Date("2027-01-08T10:00:00Z"); // a Friday
    const monday = addDays(localNow(sampleShop.timeZone, now).date, 3);
    const booking: Booking = { id: 1, number: 101, visitorId: "v", serviceId: "tuneup", serviceName: "Tune-up", price: "£48", start: `${monday}T15:00`, end: `${monday}T16:00`, name: "Sam", status: "active" };
    const call = (name: string, args: object) => ({ choices: [{ message: { content: "", tool_calls: [{ id: "a", function: { name, arguments: JSON.stringify(args) } }] } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    const words = (content: string) => ({ choices: [{ message: { content } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
    const turns: [string, Booking[], unknown[]][] = [
      ["How much is a tune-up on Monday at 3pm?", [], [call("find_times", { service_id: "tuneup", date: monday }), words("A tune-up is £48 and takes 60 minutes. On Monday 11 January 15:00 is free. What name should I use?\nFACTS: price.tuneup")]],
      ["15:00 please, my name is Sam", [], [words(`<|tool_call>call:propose_booking{service_id:<|"|>tuneup<|"|>,start:<|"|>${monday}T15:00<|"|>,name:<|"|>Sam<|"|>}<tool_call|>`)]],
      ["Could we move it to 16:00?", [booking], [words("Your booking is moved."), call("propose_move", { booking_number: 101, start: `${monday}T16:00` })]],
    ];
    for (const [text, own, replies] of turns) {
      wantsPerson(text);
      answerToCard(text);
      const messages: Message[] = [{ id: 1, role: "bot", body: "Hello", extra: {}, at: 0 }, { id: 2, role: "visitor", body: text, extra: {}, at: 0 }];
      const ask = async (request: ModelRequest) => { ceiling("", request); JSON.stringify(requestBody(request)); return readReply(replies.shift(), request.tools.map((t) => t.function.name)); };
      const ctx = { shop: sampleShop, now, own, visitorText: text, taken: async () => new Set([`${monday}T09:00`]) };
      const fresh = await lookAgain([{ service: "tuneup", from: monday, days: 1 }], ctx);
      const turn = await runAgent(ask, buildPrompt(sampleShop, now, own, null, fresh), toHistory(messages), ctx, fresh);
      if (turn.offer) cardText(turn.offer);
    }
    toStamp(localNow(sampleShop.timeZone, now));
  } catch (err) {
    console.log(JSON.stringify({ event: "warm-up failed", error: String(err).slice(0, 200) }));
  }
}
