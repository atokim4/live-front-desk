import { runAgent, type Turn } from "./agent/agent.ts";
import { answerToCard, wantsPerson } from "./agent/intents.ts";
import { latestLookups, lookAgain } from "./agent/lookups.ts";
import { callModel, ceiling, ModelError, neurons, type AskModel, type RunModel } from "./agent/model.ts";
import { buildPrompt, toHistory } from "./agent/prompt.ts";
import { cancelOffer, planBooking, type ToolContext } from "./agent/tools.ts";
import { dayOf, LIMITS, type Limits } from "./limits.ts";
import { localNow, spoken, toStamp } from "./shop/time.ts";
import type { Extra, Look, Offer, Proposal, Store, Visitor } from "./store.ts";

export interface DeskDeps {
  store: Store;
  limits: Limits;
  run: RunModel;
  model: string;
  now: () => number;
  /** Longest wait for one model answer. */
  callTimeoutMs: number;
  /** A model call that takes longer than this is asked once more, and the first answer counts. */
  secondTryMs: number;
  /** No further model call is started after this long. */
  turnBudgetMs: number;
  siteNeurons: number;
  /** Hash of the address the request came from: it has its own share of the allowance. */
  address: () => Promise<string>;
  /** Log every turn with its token counts, not only the slow and the corrected ones. */
  logTurns: boolean;
  log: (event: string, data: Record<string, unknown>) => void;
}

/** What one turn asked of the model. `back` is allowance held for a call and not used (negative: used and not held); it returns with the next trip to the database. */
interface Spent { back: number; day: string; scopes: string[]; calls: string[] }

const CARD_TTL_MS = 30 * 60_000;

export const TEXTS = {
  person: "I've passed this chat to the shop. The assistant stops here and a person answers. (In this demo you are the staff too: open the staff page to reply.)",
  ask: "I don't have that in the shop's information, so I've asked the shop. The answer will appear here. (In this demo you are the staff too: open the staff page to reply.)",
  quota: "The assistant has used up today's free AI allowance and is back after midnight UTC. Booking still works with the form below, no AI needed.",
  down: "The AI model isn't answering right now. Booking still works with the form below, no AI needed.",
  slow: "The AI model took too long, so I stopped waiting. Try again in a moment, or book with the form below, no AI needed.",
  unsure: "I couldn't get a reliable answer to that. I've passed your message to the shop. You can also book with the form below, no AI needed.",
  dropped: "All right, nothing was changed.",
  noTime: "That time has just been taken, so nothing was changed. Please pick another one.",
  again: "Your ticket is still open and nothing was changed yet. If your yes was meant for it, say yes once more or press the button.",
  stale: "That card is out of date, so nothing was changed. Please ask again.",
} as const;

export function cardText(o: Offer): string {
  const what = `${o.serviceName}, ${spoken(o.start)}`;
  if (o.kind === "cancel") return `Please check: cancel booking #${o.old!.number}, ${what}, for ${o.name}. Nothing is cancelled until you confirm.`;
  if (o.kind === "move") return `Please check: move booking #${o.old!.number} (${o.serviceName}) from ${spoken(o.old!.start)} to ${spoken(o.start)}, for ${o.name}. Nothing is moved until you confirm.`;
  return `Please check: ${what}, for ${o.name}, ${o.price}. Nothing is booked until you confirm.`;
}

export class Desk {
  constructor(private readonly d: DeskDeps) {}

  context(v: Visitor, own: ToolContext["own"], visitorText: string): ToolContext {
    return { shop: v.shop, now: new Date(this.d.now()), own, visitorText, taken: (from, to, except) => this.d.store.taken(v.sandboxId, from, to, except) };
  }
  stamp(v: Visitor): string {
    return toStamp(localNow(v.shop.timeZone, new Date(this.d.now())));
  }
  look(v: Visitor): Promise<Look> {
    return this.d.store.look(v.id, this.d.now(), this.stamp(v));
  }

  /**
   * One message from a visitor, answered at most once. The caller has counted it against the limits already.
   * `seen` is the last message on the visitor's screen when they wrote it.
   */
  async message(v: Visitor, text: string, key: string, seen: number): Promise<Look> {
    const { store, log } = this.d;
    const turn = await store.startTurn(v.id, text, key, this.d.now(), this.stamp(v));
    if (!turn || turn.mode === "human") return this.look(v); // sent twice, or a person has this chat
    const { messages, open, own } = turn;
    const spent: Spent = { back: 0, day: "", scopes: [], calls: [] };

    const say = (body: string, extra: Extra = {}, more: { request?: { kind: "question" | "person"; text: string }; toHuman?: boolean; again?: boolean; closes?: string } = {}) =>
      store.finishTurn(v.id, turn, { role: extra.reason ? "notice" : "bot", body, extra, ...more }, this.d.now(), this.stamp(v), spent.back !== 0 ? spent.scopes.map((s) => this.d.limits.givingBack(spent.day, s, spent.back)) : []);

    const answer = answerToCard(text);
    // A typed yes or no counts only while the card is the last thing the visitor was shown, and they had it on the screen: a reply can
    // get lost on the way, and a second window can lag behind.
    const before = messages.filter((m) => m.id < turn.messageId).at(-1);
    const card = before?.extra.proposal?.id;
    if (card && open.includes(card) && before.id <= seen) {
      if (answer === "yes") return (await this.confirm(v, card)).look;
      if (answer === "no") {
        await store.dropProposal(card, v.id);
        return say(TEXTS.dropped);
      }
    }
    // Later than that a yes may be about something else said since. It books nothing: the one open ticket is shown again, and the next yes is for it.
    if (answer === "yes" && open.length === 1) {
      const { card: p, own: theirs } = await store.proposal(open[0]!, v.id, this.stamp(v));
      if (p && p.status !== "done") {
        const refused = await this.refusal(v, p, theirs);
        if (refused) return say(refused.text, { form: refused.form }, { closes: p.id });
        return say(`${TEXTS.again}\n\n${cardText(p.offer)}`, { proposal: { id: p.id, offer: p.offer } }, { again: true });
      }
    }

    const person = wantsPerson(text);
    if (person) return say(TEXTS.person, {}, { request: { kind: "person", text }, toHuman: true });

    const waiting = messages.findLast((m) => m.extra.proposal && open.includes(m.extra.proposal.id))?.extra.proposal?.offer ?? null;
    const visitorText = messages.filter((m) => m.role === "visitor").map((m) => m.body).join("\n");
    const started = this.d.now();
    const why: string[] = [];
    /** What an odd turn leaves behind, so that a failure can be explained afterwards from the chat itself. */
    const trace = (): Extra => ({ ...(why.length > 0 && { why: why.join(" | ").slice(0, 900) }), calls: spent.calls.join(" | ").slice(0, 400) });
    let result: Turn;
    try {
      const ctx = this.context(v, own, visitorText);
      const fresh = await lookAgain(latestLookups(messages), ctx);
      result = await runAgent(this.metered(started, spent), buildPrompt(v.shop, ctx.now, own, waiting, fresh), toHistory(messages), ctx, fresh, why);
    } catch (err) {
      const reason = err instanceof ModelError ? err.reason : "down";
      log("turn", { model: spent.calls, ms: this.d.now() - started, failed: reason, error: err instanceof Error ? err.message.slice(0, 300) : String(err), why });
      return say(TEXTS[reason], { reason, form: true, ...trace() });
    }
    // Only turns worth a look: writing a log line costs CPU time too.
    const ms = this.d.now() - started;
    const odd = why.length > 0 || ms > 8_000;
    if (this.d.logTurns || odd) log("turn", { model: spent.calls, ms, offer: result.offer?.kind, ask: !!result.ask, person: !!result.person, failed: result.failed, why });
    const kept: Extra = { ...(odd && trace()), ...(result.looked.length > 0 && { looked: result.looked }) };

    if (result.failed) return say(TEXTS.unsure, { reason: "unsure", form: true, ...kept }, { request: { kind: "question", text } });
    const with_ = (server: string) => [result.text, server].filter(Boolean).join("\n\n");
    const extra: Extra = { ...(result.facts.length ? { facts: result.facts } : {}), ...kept };
    if (result.person) return say(with_(TEXTS.person), extra, { request: { kind: "person", text: `${text}\n(${result.person})` }, toHuman: true });
    if (result.offer) return say(with_(cardText(result.offer)), { ...extra, proposal: { id: crypto.randomUUID(), offer: result.offer } }, result.ask ? { request: { kind: "question", text } } : {});
    if (result.ask) return say(with_(TEXTS.ask), extra, { request: { kind: "question", text } });
    return say(result.text, extra);
  }

  /** Takes the highest possible cost from the day's allowance before each call and gives back what was not used. */
  private metered(started: number, spent: Spent): AskModel {
    const { limits, model, run, siteNeurons } = this.d;
    return async (request) => {
      if (this.d.now() - started > this.d.turnBudgetMs) throw new ModelError("slow", "turn budget used up");
      const day = dayOf(this.d.now());
      const hold = ceiling(model, request);
      const left = spent.day === day ? spent.back : 0;
      const from = [{ scope: "neurons", max: siteNeurons }, { scope: `n:${await this.d.address()}`, max: LIMITS.addressNeurons }];
      spent.scopes = from.map((f) => f.scope);
      if (!(await limits.takeAll(day, hold - left, from))) throw new ModelError("quota", "the site's own daily limit");
      spent.day = day;
      spent.back = 0;
      const asked = this.d.now();
      let twice = "";
      const took = () => `${this.d.now() - asked} ms${twice}`;
      try {
        // A second try is paid for before it is sent, and never given back: what the slower one costs is not known.
        const reply = await callModel(run, model, request, this.d.callTimeoutMs, { afterMs: this.d.secondTryMs, allowed: async () => {
          const paid = await limits.takeAll(day, hold, from);
          if (paid) twice = ", asked twice";
          return paid;
        } });
        const cost = neurons(model, reply.tokensIn, reply.tokensOut);
        // No token count in the answer: keep the hold, it is the safe side.
        if (reply.tokensIn > 0) spent.back = hold - cost;
        spent.calls.push(`${reply.tokensIn} in, ${reply.tokensOut} out, ${cost.toFixed(1)} neurons, ${took()}`);
        return reply;
      } catch (err) {
        spent.calls.push(`${err instanceof ModelError ? err.reason : "error"}, ${took()}`);
        if (err instanceof ModelError && err.reason === "quota") await limits.exhaust(day, "neurons", siteNeurons);
        throw err;
      }
    };
  }

  /** Why a card can't be carried out any more. Hours or prices may have been edited, or the time may have passed, since it was shown. */
  private async refusal(v: Visitor, p: Proposal, own: ToolContext["own"]): Promise<{ text: string; form: boolean } | null> {
    const { offer } = p;
    const no = (text: string, form = false) => ({ text, form });
    if (this.d.now() - p.createdAt > CARD_TTL_MS) return no(TEXTS.stale);
    if (offer.kind === "cancel") return offer.start < this.stamp(v) ? no("That booking is in the past, so nothing was changed.") : null;
    const old = offer.old && own.find((b) => b.id === offer.old!.id);
    if (offer.old && !old) return no(TEXTS.stale);
    const plan = await planBooking(this.context(v, own, ""), offer.serviceId, offer.start, offer.name, old);
    if ("error" in plan) return no(plan.times.length || /Nothing is free/.test(plan.error) ? TEXTS.noTime : `${plan.error} Nothing was changed.`, true);
    return plan.offer.price === offer.price ? null : no(`The price has changed to ${plan.offer.price} in the meantime, so nothing was booked. Please ask again.`);
  }

  /** The visitor's yes. Everything comes from the stored card; the request only names it. */
  async confirm(v: Visitor, proposalId: string): Promise<{ look: Look; unknown?: true }> {
    const { store } = this.d;
    const now = this.d.now(), stamp = this.stamp(v);
    const { card: p, own } = await store.proposal(proposalId, v.id, stamp);
    if (!p) return { look: await this.look(v), unknown: true };
    const { offer } = p;
    if (p.status === "open") {
      const refused = await this.refusal(v, p, own);
      if (refused && (await store.dropProposal(p.id, v.id))) {
        return { look: await store.sayOnce(v.id, `x:${p.id}`, refused.text, { form: refused.form }, now, stamp) };
      }
    }
    const result = await store.carryOut(p, stamp, now);
    if ("failed" in result) {
      return { look: await store.sayOnce(v.id, `x:${p.id}`, result.failed === "taken" ? TEXTS.noTime : TEXTS.stale, { form: result.failed === "taken" }, now, stamp) };
    }
    const b = result.done;
    const what = `${b.serviceName}, ${spoken(b.start)}, for ${b.name}`;
    return { look: await store.sayOnce(
      v.id, `x:${p.id}`,
      offer.kind === "cancel" ? `Cancelled: booking #${b.number}, ${what}.`
        : offer.kind === "move" ? `Moved: ${what}. Your booking number is now #${b.number}, it replaces #${offer.old!.number}.`
        : `Booked: ${what}, ${b.price}. Your booking number is #${b.number}.`,
      {}, now, stamp,
    ) };
  }

  /** The way to book without any AI: same rules, same card, same confirmation. */
  async formOffer(v: Visitor, wish: { kind: "book" | "move" | "cancel"; serviceId: string; start: string; name: string; number: number }): Promise<{ error: string } | { look: Look }> {
    const own = await this.d.store.upcoming(v.id, this.stamp(v));
    const old = wish.kind === "book" ? undefined : own.find((b) => b.number === wish.number);
    if (wish.kind !== "book" && !old) return { error: "You have no upcoming booking with that number." };
    let offer: Offer;
    if (wish.kind === "cancel") offer = cancelOffer(old!);
    else {
      const plan = await planBooking(this.context(v, own, ""), old?.serviceId ?? wish.serviceId, wish.start, old?.name ?? wish.name, old);
      if ("error" in plan) return { error: plan.error };
      offer = plan.offer;
    }
    return { look: await this.d.store.addProposal({ id: crypto.randomUUID(), visitorId: v.id, offer }, cardText(offer), this.d.now(), this.stamp(v)) };
  }
}

