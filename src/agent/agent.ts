import type { Fact } from "../shop/shop.ts";
import { localNow } from "../shop/time.ts";
import type { Booking, Looked, Offer } from "../store.ts";
import { figures, sourcesOf, unbacked } from "./ground.ts";
import { isQuestion } from "./intents.ts";
import { clauses, FreeTimes, type DayTimes } from "./lookups.ts";
import type { AskModel, ChatMessage } from "./model.ts";
import { allFacts, bookingLine } from "./prompt.ts";
import { cancelOffer, runTool, toolSpecs, type Outcome, type ToolContext } from "./tools.ts";

export interface Turn {
  /** Checked words of the model. Empty when only the server has something to say. */
  text: string;
  facts: Fact[];
  offer?: Offer;
  ask?: string;
  person?: string;
  /** Why nothing the model gave was usable: a tool call written as text, no words at all, no end after the last call, or a time that was never checked. */
  failed?: "leak" | "empty" | "steps" | "times";
  /** Each answer that was sent back or held back, with the reason. */
  why: string[];
  /** Days looked up in this turn. */
  looked: Looked[];
  modelCalls: number;
}

const MAX_CALLS = 4;
/** "is booked", "I've cancelled", "вы записаны": said by a model that can't do any of it. */
const CLAIMS_DONE =
  /\b((is|are|has been|have been|was|now|been)\s+(now\s+|all\s+|successfully\s+)?(booked|confirmed|reserved|scheduled|cancell?ed|moved|rescheduled)|(i've|i have|we've|we have|i)\s+(just\s+|now\s+)?(booked|confirmed|reserved|scheduled|cancell?ed|moved|rescheduled)|you're\s+(all\s+)?(booked|set|confirmed)|successfully\s+\w+ed)\b|\b(ist|wurde|habe)\b[^.!?\n]{0,60}\b(gebucht|reserviert|storniert|abgesagt|verschoben)\b|(вы\s+записаны|записал[аи]?\s+вас|запись\s+(отменена|перенесена|подтверждена)|успешно)/i;
/** "Here's your booking card", "please confirm below": there is no card unless a propose tool made one. */
const CLAIMS_CARD = /\b(booking|confirmation|your|this|the|a) card\b(?! (or|payment|when)\b)[^.!?\n]{0,40}\b(below|here|ready|confirm|appear|shown|check)|\bhere(?:'s| is) (your|the|a) (booking |confirmation )?card\b|\bconfirm (it |this |the booking |your booking )?(below|on the card|in the card)\b/i;
/** "I'll book it for 09:00": a promise nothing stands behind. "I'll book it once I have your name" asks for something and is fine. */
const PROMISES = /\b(i'll|i will|i'm going to|let me)\s+(now\s+|just\s+|go ahead and\s+)?(book|cancel|move|reserve|reschedule|schedule)\b/i;
/** Opening hours passed off as free times: "we can do it between 09:00 and 17:30". Only a lookup knows what is free. */
const OFFERS_TIME = /\b(available|availability|free|slots?|openings|we can|you can|can do|fit you|bring|come in)\b/i;
const ASKS_HOURS = /\b(open|opening|close|closes|closing|hours)\b/i;
const offersUnchecked = (text: string) =>
  text.replace(/\b(feel free|no problem|no worries)\b/gi, " ").split(/(?<=[.!?])\s+|\n+/).some((s) => OFFERS_TIME.test(s) && /\d{1,2}(:\d{2}|\s?[ap]\.?m)/i.test(s) && !/\b(not|no|isn't|can't|unfortunately|closed)\b/i.test(s));
const WANTS_CANCEL = /\b(cancel|call off|can't (make|come)|cannot (make|come)|won't (make|come))\b/i;
const DENIED = /\b(not|nothing|no|isn't|aren't|hasn't|haven't|never|until|once|before|when|if)\b[^.!?\n]{0,40}\b(booked|confirmed|reserved|scheduled|cancell?ed|moved|rescheduled)\b/gi;
const TOOL_AS_TEXT = /<\/?tool_?call|<\|?tool|```|"arguments"\s*:|\b(find_times|propose_booking|propose_move|propose_cancel|ask_shop|hand_over)\b/i;
const SHOP_CLAIM = /\bwe(?:'re| are| can| do| don't| offer| have| sell| repair| fix| service| stock| also)\b/i;

/** "Your tune-up is on Tuesday at 10:30" and "you have no bookings" rest on the visitor's own list, not on a shop fact. */
const aboutOwnBookings = (text: string, own: Booking[]) =>
  own.length > 0
    ? own.some((b) => text.includes(`#${b.number}`) || text.includes(b.start.slice(11)) || text.toLowerCase().includes(b.serviceName.toLowerCase()))
    : /\b(no|not|any|don't)\b[^.!?]*\b(bookings?|appointments?)\b/i.test(text);

/** Splits off the "FACTS: a, b" line. */
export function readAnswer(raw: string): { text: string; ids: string[] } {
  const ids: string[] = [];
  const text = raw
    .replace(/[\s([*_]*\bFACTS\s*:\s*([\w., \[\]-]*)[\])*_]*\s*$/gim, (_, list: string) => {
      ids.push(...(list.match(/[a-z][\w.]*/gi) ?? []).map((id) => id.replace(/\.$/, "")));
      return "";
    })
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .trim();
  return { text, ids };
}

/**
 * The model's part of a turn. It can look things up and propose; it has no way to write. What it says is checked before
 * anybody sees it, it gets two chances to correct itself, and after that the shop's own words or a person take over.
 * `fresh` are the days of an earlier lookup, read again just now. `why` is filled as it goes, so it is there when a call fails.
 */
export async function runAgent(ask: AskModel, system: string, history: ChatMessage[], ctx: ToolContext, fresh: DayTimes[] = [], why: string[] = []): Promise<Turn> {
  const messages: ChatMessage[] = [{ role: "system", content: system }, ...history];
  const facts = allFacts(ctx.shop);
  const lastWords = history.at(-1)?.content ?? "";
  const known = ctx.own.map(bookingLine);
  const days = [...fresh];
  const looked: Looked[] = [];
  const today = localNow(ctx.shop.timeZone, ctx.now).date;
  let corrections = 0;
  let lookedUp = false;
  let calls = 0;

  const inspect = (raw: string) => {
    const { text, ids } = readAnswer(raw);
    const cited = sourcesOf(text, lastWords, ids, facts);
    const free = new FreeTimes(days, ctx.shop.services, text, lastWords, today);
    const problems = text ? unbacked(text, { cited, services: ctx.shop.services, backsTime: (t, s) => free.backs(t, s), known, visitorText: ctx.visitorText, today }) : [];
    for (const m of text.matchAll(/#\s*(\d+)/g)) if (!ctx.own.some((b) => b.number === Number(m[1])) && !ctx.visitorText.includes(m[1]!)) problems.push(`the booking number ${m[1]}`);
    if (days.length === 0 && !ASKS_HOURS.test(lastWords) && !aboutOwnBookings(text, ctx.own) && offersUnchecked(text)) problems.push("free times without a lookup (opening hours are not free times, call find_times)");
    if (days.length > 0 && !ASKS_HOURS.test(lastWords)) for (const c of clauses(text)) if (offersUnchecked(c)) problems.push(...free.offerProblems(c, ctx.own.map((b) => b.start.slice(11))));
    if (ctx.own.length === 1 && WANTS_CANCEL.test(lastWords) && !isQuestion(lastWords) && /cancel/i.test(text)) problems.push(`a cancellation without a card (call propose_cancel with booking_number ${ctx.own[0]!.number}, the card asks for the confirmation)`);
    const claim = text.replace(DENIED, " ");
    // "You're booked for Tuesday" is true when there is a booking; "cancelled" and "moved" never are at this point.
    const claimsDone = (CLAIMS_DONE.test(claim) && !(ctx.own.length > 0 && !/cancell?ed|moved|rescheduled|abgesagt|storniert|отменена|перенесена/i.test(claim))) || CLAIMS_CARD.test(text) || (PROMISES.test(text) && !/\?|\b(once|when|if|need|after|as soon as|your name)\b/i.test(text));
    const statesFree = days.length > 0 && [...figures(text).times].some((t) => free.backs(t, text));
    return { text, cited, problems, claimsDone, statesFree, leak: TOOL_AS_TEXT.test(raw) };
  };
  const clean = (r: ReturnType<typeof inspect>) => r.text !== "" && r.problems.length === 0 && !r.claimsDone && !r.leak;

  while (calls < MAX_CALLS) {
    calls++;
    const reply = await ask({ messages, tools: toolSpecs(ctx.shop) });

    if (reply.calls.length > 0) {
      messages.push({
        role: "assistant", content: reply.text,
        tool_calls: reply.calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args ?? {}) } })),
      });
      const ends: Exclude<Outcome, { say: string }>[] = [];
      for (const call of reply.calls.slice(0, 4)) {
        const outcome = await runTool(call, ctx);
        if ("say" in outcome) {
          lookedUp = true;
          if (outcome.days) days.push(...outcome.days);
          if (outcome.looked) looked.push(outcome.looked);
          known.push(outcome.say.replace(/\d{1,2}:\d{2}/g, " ")); // which time is free on which day is checked separately
          if (outcome.say.startsWith("Error")) why.push(`${call.name}: ${outcome.say}`);
          messages.push({ role: "tool", tool_call_id: call.id, content: outcome.say });
        } else {
          ends.push(outcome);
          messages.push({ role: "tool", tool_call_id: call.id, content: "Done." });
        }
      }
      for (const call of reply.calls.slice(4)) messages.push({ role: "tool", tool_call_id: call.id, content: "Error: too many calls at once." });
      if (ends.length === 0) continue;
      // The server says the rest itself. Words the model wrote beside the call are kept only if every check passes and they rest on a fact.
      const beside = inspect(reply.text);
      const keep = clean(beside) && beside.cited.length > 0;
      const turn: Turn = { text: keep ? beside.text : "", facts: keep ? beside.cited : [], modelCalls: calls, why, looked };
      for (const e of ends) {
        if ("offer" in e) turn.offer ??= e.offer; // one card at a time
        else if ("ask" in e) turn.ask ??= e.ask;
        else turn.person ??= e.person;
      }
      if (turn.person) delete turn.offer;
      return turn;
    }

    const answer = inspect(reply.text);
    const asksBack = /\?\s*$/.test(answer.text);
    const bare = answer.cited.length === 0 && !lookedUp && !answer.statesFree && !aboutOwnBookings(answer.text, ctx.own);
    const noSource = bare && ((isQuestion(lastWords) && !asksBack) || SHOP_CLAIM.test(answer.text));
    if (clean(answer) && !noSource) return { text: answer.text, facts: answer.cited, modelCalls: calls, why, looked };
    why.push(answer.leak ? `a tool call as text: ${reply.seen}` : !answer.text ? `empty: ${reply.seen}` : answer.claimsDone ? "claims a booking or a card" : answer.problems.length ? answer.problems.join("; ") : "names no fact");

    if (corrections < 2 && calls < MAX_CALLS) {
      corrections++;
      const why = answer.leak ? "you wrote a tool call as text. Call the tool instead"
        : !answer.text ? "your answer was empty"
        : answer.claimsDone ? "nothing was booked, moved or cancelled, and the visitor sees no card. Call the propose tool now if you have what it needs, or ask for what is missing"
        : answer.problems.length ? `your answer has things in it that no shop fact or tool result backs: ${answer.problems.join("; ")}. Leave them out, name the right fact, or call the tool`
        : "your answer names no shop fact. Name the fact it comes from, or call ask_shop if there is none";
      // An unreadable call is not shown to the model again: it would copy it.
      if (reply.text && !answer.leak) messages.push({ role: "assistant", content: reply.text });
      messages.push({ role: "user", content: `(Server check, not from the visitor: ${why}.)` });
      continue;
    }
    // One booking and a clear wish to cancel it: the server can show that card itself. Nothing happens without the click.
    if (answer.problems.some((p) => p.startsWith("a cancellation"))) return { text: "", facts: [], offer: cancelOffer(ctx.own[0]!), modelCalls: calls, why, looked };
    // About a time, a list of facts is no answer. The form shows what is really free.
    if (answer.problems.some((p) => /^(the time|free times)/.test(p))) return { text: "", facts: [], failed: "times", modelCalls: calls, why, looked };
    // Still not good enough. If it was about a known fact, the shop's own words are the answer.
    if (answer.cited.length > 0 && !answer.leak && !answer.claimsDone) {
      const quoted = answer.cited.slice(0, 2);
      return { text: `This is what the shop's information says: ${quoted.map((f) => f.text).join(" ")}`, facts: quoted, modelCalls: calls, why, looked };
    }
    if (!answer.text || answer.leak) return { text: "", facts: [], failed: answer.leak ? "leak" : "empty", modelCalls: calls, why, looked };
    return { text: "", facts: [], ask: lastWords, modelCalls: calls, why, looked };
  }
  return { text: "", facts: [], failed: "steps", modelCalls: calls, why, looked };
}
