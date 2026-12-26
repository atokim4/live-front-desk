import type { Fact, Shop } from "./shop/shop.ts";
import { cellsOf } from "./shop/calendar.ts";
import { MAX_ACTIVE_BOOKINGS } from "./shop/shop.ts";

export interface Visitor {
  id: string; sandboxId: string; role: "owner" | "guest"; label: string; mode: "bot" | "human"; epoch: number;
  shop: Shop; shopVersion: number; expiresAt: number;
}
export interface Booking {
  id: number; number: number; visitorId: string | null; serviceId: string; serviceName: string; price: string;
  start: string; end: string; name: string; status: "active" | "cancelled";
}
/** What a visitor is asked to confirm. The server fills it in; nothing of it is taken from the page or the model at confirm time. */
export interface Offer {
  kind: "book" | "move" | "cancel";
  serviceId: string; serviceName: string; price: string; minutes: number; start: string; end: string; name: string;
  /** The booking that is moved or cancelled. */
  old?: { id: number; number: number; start: string };
}
export interface Proposal { id: string; visitorId: string; status: "open" | "done" | "dropped"; offer: Offer; createdAt: number }
/** A lookup of free times: which days, for which service. The times themselves are never kept, they go out of date. */
export interface Looked { service: string; from: string; days: number }
export interface Extra {
  facts?: Fact[];
  proposal?: { id: string; offer: Offer };
  /** Why the assistant did not answer, for the page and for the score. */
  reason?: "quota" | "down" | "slow" | "unsure" | "limit";
  /** What was wrong with an answer that was held back. Not on the page; it makes a bad score explainable. */
  why?: string;
  /** Tokens and time of each model call, kept for slow and odd turns only. */
  calls?: string;
  /** Days the model looked up in this turn. The next turn reads them from the calendar again. */
  looked?: Looked[];
  /** Offer the booking form that needs no AI. */
  form?: boolean;
}
export interface Message { id: number; role: "visitor" | "bot" | "staff" | "notice"; body: string; extra: Extra; at: number }

/** All a page needs after any request. `visitor` is null when the 24 hours ran out in the meantime. */
export interface Look { visitor: Visitor | null; messages: Message[]; bookings: Booking[]; open: string[] }
export interface OpenTurn { epoch: number; mode: "bot" | "human"; messageId: number; messages: Message[]; open: string[]; own: Booking[] }

type Row = Record<string, unknown>;
const toVisitor = (row: Row | undefined | null): Visitor | null => (row ? ({ ...row, shop: JSON.parse(row.shop as string) as Shop } as Visitor) : null);
const toMessages = (rows: Row[]): Message[] => [...rows].reverse().map((m) => ({ ...m, extra: m.extra ? (JSON.parse(m.extra as string) as Extra) : {} }) as Message);
const toProposal = (row: Row | undefined): Proposal | null => {
  if (!row) return null;
  const { payload, ...rest } = row;
  return { ...rest, offer: JSON.parse(payload as string) as Offer } as Proposal;
};

const BOOKING = `b.id, b.number, b.visitor_id AS visitorId, b.service_id AS serviceId, b.service_name AS serviceName, b.price,
  b.start, b."end" AS "end", b.name, b.status`;

const isUnique = (err: unknown) => /UNIQUE constraint failed/i.test(err instanceof Error ? err.message : String(err));

/**
 * Every trip to D1 costs the Worker one to two milliseconds of its own CPU time, whatever the query, and the free plan gives a
 * request ten. So queries are statements that travel together, and a write brings back what the page shows next.
 */
export class Store {
  constructor(private readonly db: D1Database) {}

  private readonly ask = {
    visitor: (id: string, now: number) => this.db
      .prepare(
        `SELECT v.id, v.sandbox_id AS sandboxId, v.role, v.label, v.mode, v.epoch, s.shop, s.version AS shopVersion, s.expires_at AS expiresAt
         FROM visitor v JOIN sandbox s ON s.id = v.sandbox_id WHERE v.id = ? AND s.expires_at > ?`,
      )
      .bind(id, now),
    messages: (visitorId: string, limit = 60) => this.db
      .prepare("SELECT id, role, body, extra, created_at AS at FROM message WHERE visitor_id = ? ORDER BY id DESC LIMIT ?")
      .bind(visitorId, limit),
    upcoming: (visitorId: string, nowStamp: string) => this.db
      .prepare(`SELECT ${BOOKING} FROM booking b WHERE b.visitor_id = ? AND b.status = 'active' AND b.start >= ? ORDER BY b.start`)
      .bind(visitorId, nowStamp),
    open: (visitorId: string) => this.db.prepare("SELECT id FROM proposal WHERE visitor_id = ? AND status = 'open'").bind(visitorId),
    proposal: (id: string, visitorId: string) => this.db
      .prepare("SELECT id, visitor_id AS visitorId, status, payload, created_at AS createdAt FROM proposal WHERE id = ? AND visitor_id = ?")
      .bind(id, visitorId),
  };

  /** Runs `first`, then reads the visitor's chat, in one trip and one transaction. */
  async look(visitorId: string, now: number, nowStamp: string, first: D1PreparedStatement[] = []): Promise<Look> {
    const all = await this.db.batch<Row>([...first, this.ask.visitor(visitorId, now), this.ask.messages(visitorId), this.ask.upcoming(visitorId, nowStamp), this.ask.open(visitorId)]);
    const [visitor, messages, bookings, open] = all.slice(first.length).map((r) => r.results) as [Row[], Row[], Row[], Row[]];
    return { visitor: toVisitor(visitor[0]), messages: toMessages(messages), bookings: bookings as unknown as Booking[], open: open.map((r) => r.id as string) };
  }

  // ---- visitors -------------------------------------------------------------------------------------------------

  async visitor(id: string, now: number): Promise<Visitor | null> {
    return toVisitor(await this.ask.visitor(id, now).first<Row>());
  }

  /** The visitor, and the counters this request has to pass. `within` is false when one of them is full. */
  async arrive(id: string, now: number, counters: D1PreparedStatement[]): Promise<{ visitor: Visitor | null; within: boolean }> {
    const [visitor, ...counted] = await this.db.batch<Row>([this.ask.visitor(id, now), ...counters]);
    return { visitor: toVisitor(visitor!.results[0]), within: counted.every((r) => r.results.length > 0) };
  }

  async createSandbox(input: { id: string; visitorId: string; shop: Shop; expiresAt: number; now: number; seed: { offer: Offer }[] }, counters: D1PreparedStatement[] = []): Promise<{ visitor: Visitor; within: boolean }> {
    const { id, visitorId, shop, now } = input;
    const made = await this.db.batch<Row>([
      this.db.prepare("INSERT INTO sandbox (id, shop, created_at, expires_at) VALUES (?, ?, ?, ?)").bind(id, JSON.stringify(shop), now, input.expiresAt),
      this.db.prepare("INSERT INTO visitor (id, sandbox_id, role, label, created_at) VALUES (?, ?, 'owner', 'Visitor 1', ?)").bind(visitorId, id, now),
      ...input.seed.flatMap(({ offer: o }, i) => [
        this.db
          .prepare(
            `INSERT INTO booking (sandbox_id, number, service_id, service_name, price, start, "end", name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(id, 101 + i, o.serviceId, o.serviceName, o.price, o.start, o.end, o.name, now),
        this.db
          .prepare("INSERT INTO cell (sandbox_id, cell, booking_id) SELECT b.sandbox_id, j.value, b.id FROM booking b, json_each(?) j WHERE b.sandbox_id = ? AND b.number = ?")
          .bind(JSON.stringify(cellsOf(o.start, o.minutes)), id, 101 + i),
      ]),
      ...counters,
      this.ask.visitor(visitorId, now),
    ]);
    return { visitor: toVisitor(made.at(-1)!.results[0])!, within: made.slice(made.length - 1 - counters.length, -1).every((r) => r.results.length > 0) };
  }

  async addGuest(id: string, sandboxId: string, now: number): Promise<boolean> {
    const r = await this.db
      .prepare(
        `INSERT INTO visitor (id, sandbox_id, role, label, created_at)
         SELECT ?, s.id, 'guest', 'Visitor ' || (SELECT COUNT(*) + 1 FROM visitor WHERE sandbox_id = s.id), ?
         FROM sandbox s WHERE s.id = ? AND s.expires_at > ? AND (SELECT COUNT(*) FROM visitor WHERE sandbox_id = s.id) < 6`,
      )
      .bind(id, now, sandboxId, now)
      .run();
    return r.meta.changes > 0;
  }

  /** Deletes a few expired sandboxes and everything in them. Expired ones are unreachable before that already. */
  async sweep(now: number): Promise<void> {
    await this.db.batch([
      this.db.prepare("DELETE FROM sandbox WHERE id IN (SELECT id FROM sandbox WHERE expires_at <= ? LIMIT 20)").bind(now),
      this.db.prepare("DELETE FROM usage WHERE day < ?").bind(new Date(now - 2 * 86_400_000).toISOString().slice(0, 10)),
    ]);
  }

  // ---- messages and turns --------------------------------------------------------------------------------------

  async messages(visitorId: string): Promise<Message[]> {
    return toMessages((await this.ask.messages(visitorId).all<Row>()).results);
  }

  /**
   * Stores what the visitor wrote and starts a turn. The new epoch is the ticket for the answer: anything that bumps it
   * later (a staff member, a newer message) makes that answer worthless. Null = this message was here already.
   */
  async startTurn(visitorId: string, body: string, key: string, now: number, nowStamp: string): Promise<OpenTurn | null> {
    try {
      const [message, visitor, messages, open, own] = await this.db.batch<Row>([
        this.db.prepare("INSERT INTO message (visitor_id, role, body, client_key, created_at) VALUES (?, 'visitor', ?, ?, ?) RETURNING id").bind(visitorId, body, `v:${key}`, now),
        this.db.prepare("UPDATE visitor SET epoch = epoch + 1 WHERE id = ? RETURNING epoch, mode").bind(visitorId),
        this.ask.messages(visitorId), this.ask.open(visitorId), this.ask.upcoming(visitorId, nowStamp),
      ]);
      return {
        ...(visitor!.results[0] as Pick<OpenTurn, "epoch" | "mode">), messageId: message!.results[0]!.id as number,
        messages: toMessages(messages!.results), open: open!.results.map((r) => r.id as string), own: own!.results as unknown as Booking[],
      };
    } catch (err) {
      if (isUnique(err)) return null;
      throw err;
    }
  }

  /**
   * Writes the answer of a turn, or nothing at all when the turn is no longer the current one.
   * `again`: the ticket in it is one the visitor has already. It is only shown, and only if nobody closed it in the meantime.
   * `closes`: a ticket that ends with this answer. In one step, so it never closes without a word, and nothing is said about one that
   * the button has just booked.
   */
  async finishTurn(
    visitorId: string,
    turn: { epoch: number; messageId: number },
    out: { role: "bot" | "notice"; body: string; extra: Extra; request?: { kind: "question" | "person"; text: string }; toHuman?: boolean; again?: boolean; closes?: string },
    now: number,
    nowStamp: string,
    also: D1PreparedStatement[] = [],
  ): Promise<Look> {
    const current = "EXISTS (SELECT 1 FROM visitor WHERE id = ? AND epoch = ? AND mode = 'bot')";
    const mustBeOpen = out.again ? out.extra.proposal!.id : (out.closes ?? null);
    const statements = [
      this.db
        .prepare(`INSERT INTO message (visitor_id, role, body, extra, client_key, created_at) SELECT ?, ?, ?, ?, ?, ? WHERE ${current}
                  AND (? IS NULL OR EXISTS (SELECT 1 FROM proposal WHERE id = ? AND status = 'open'))`)
        .bind(visitorId, out.role, out.body, JSON.stringify(out.extra), `r:${turn.messageId}`, now, visitorId, turn.epoch, mustBeOpen, mustBeOpen),
    ];
    if (out.extra.proposal && !out.again) {
      const { id, offer } = out.extra.proposal;
      statements.push(
        this.db.prepare(`UPDATE proposal SET status = 'dropped' WHERE visitor_id = ? AND status = 'open' AND ${current}`).bind(visitorId, visitorId, turn.epoch),
        this.db
          .prepare(`INSERT INTO proposal (id, visitor_id, kind, payload, created_at) SELECT ?, ?, ?, ?, ? WHERE ${current}`)
          .bind(id, visitorId, offer.kind, JSON.stringify(offer), now, visitorId, turn.epoch),
      );
    }
    if (out.closes) statements.push(this.db.prepare(`UPDATE proposal SET status = 'dropped' WHERE id = ? AND visitor_id = ? AND status = 'open' AND ${current}`).bind(out.closes, visitorId, visitorId, turn.epoch));
    if (out.request) {
      statements.push(
        this.db
          .prepare(`INSERT INTO request (visitor_id, kind, text, created_at) SELECT ?, ?, ?, ? WHERE ${current}`)
          .bind(visitorId, out.request.kind, out.request.text.slice(0, 400), now, visitorId, turn.epoch),
      );
    }
    // Last, because it ends the turn the statements above check for.
    if (out.toHuman) statements.push(this.db.prepare("UPDATE visitor SET mode = 'human', epoch = epoch + 1 WHERE id = ? AND epoch = ? AND mode = 'bot'").bind(visitorId, turn.epoch));
    return this.look(visitorId, now, nowStamp, [...statements, ...also]);
  }

  /** A message with a fixed key: written once however often the request is repeated. */
  async sayOnce(visitorId: string, key: string, body: string, extra: Extra, now: number, nowStamp: string): Promise<Look> {
    return this.look(visitorId, now, nowStamp, [
      this.db
        .prepare("INSERT OR IGNORE INTO message (visitor_id, role, body, extra, client_key, created_at) VALUES (?, 'bot', ?, ?, ?, ?)")
        .bind(visitorId, body, JSON.stringify(extra), key, now),
    ]);
  }

  // ---- bookings ------------------------------------------------------------------------------------------------

  async taken(sandboxId: string, from: string, to: string, exceptBooking = 0): Promise<Set<string>> {
    const { results } = await this.db
      .prepare("SELECT cell FROM cell WHERE sandbox_id = ? AND cell >= ? AND cell < ? AND booking_id <> ?")
      .bind(sandboxId, from, to, exceptBooking)
      .all<{ cell: string }>();
    return new Set(results.map((r) => r.cell));
  }

  async upcoming(visitorId: string, nowStamp: string): Promise<Booking[]> {
    return (await this.ask.upcoming(visitorId, nowStamp).all<Booking>()).results;
  }

  /** A card, only if it is this visitor's, together with their bookings. */
  async proposal(id: string, visitorId: string, nowStamp: string): Promise<{ card: Proposal | null; own: Booking[] }> {
    const [card, own] = await this.db.batch<Row>([this.ask.proposal(id, visitorId), this.ask.upcoming(visitorId, nowStamp)]);
    return { card: toProposal(card!.results[0]), own: own!.results as unknown as Booking[] };
  }

  async addProposal(p: { id: string; visitorId: string; offer: Offer }, body: string, now: number, nowStamp: string): Promise<Look> {
    return this.look(p.visitorId, now, nowStamp, [
      this.db.prepare("UPDATE proposal SET status = 'dropped' WHERE visitor_id = ? AND status = 'open'").bind(p.visitorId),
      this.db.prepare("INSERT INTO proposal (id, visitor_id, kind, payload, created_at) VALUES (?, ?, ?, ?, ?)").bind(p.id, p.visitorId, p.offer.kind, JSON.stringify(p.offer), now),
      this.db
        .prepare("INSERT INTO message (visitor_id, role, body, extra, client_key, created_at) VALUES (?, 'bot', ?, ?, ?, ?)")
        .bind(p.visitorId, body, JSON.stringify({ proposal: { id: p.id, offer: p.offer } } satisfies Extra), `p:${p.id}`, now),
    ]);
  }

  async dropProposal(id: string, visitorId: string): Promise<boolean> {
    const r = await this.db.prepare("UPDATE proposal SET status = 'dropped' WHERE id = ? AND visitor_id = ? AND status = 'open'").bind(id, visitorId).run();
    return r.meta.changes > 0;
  }

  /**
   * Carries out a confirmed proposal, exactly once. All of it is one batch, which D1 runs as one transaction:
   * a taken half hour breaks the unique key on `cell` and undoes the whole batch, a moved booking included.
   */
  async carryOut(p: Proposal, nowStamp: string, now: number): Promise<{ done: Booking } | { failed: "taken" | "closed" }> {
    const db = this.db;
    const { offer, id, visitorId } = p;
    const old = offer.old?.id ?? 0;
    const made = "EXISTS (SELECT 1 FROM booking WHERE proposal_id = ?)";
    const statements =
      offer.kind === "cancel"
        ? [
            db
              .prepare(
                `UPDATE booking SET status = 'cancelled', ended_by = ? WHERE id = ? AND visitor_id = ? AND status = 'active'
                 AND EXISTS (SELECT 1 FROM proposal WHERE id = ? AND status = 'open')`,
              )
              .bind(id, old, visitorId, id),
            db.prepare("DELETE FROM cell WHERE booking_id = ? AND EXISTS (SELECT 1 FROM booking WHERE id = ? AND ended_by = ?)").bind(old, old, id),
            db.prepare("UPDATE proposal SET status = 'done' WHERE id = ? AND EXISTS (SELECT 1 FROM booking WHERE ended_by = ?)").bind(id, id),
          ]
        : [
            db
              .prepare(
                `INSERT INTO booking (sandbox_id, number, visitor_id, proposal_id, service_id, service_name, price, start, "end", name, created_at)
                 SELECT v.sandbox_id, (SELECT COALESCE(MAX(number), 100) + 1 FROM booking WHERE sandbox_id = v.sandbox_id), v.id, p.id, ?, ?, ?, ?, ?, ?, ?
                 FROM visitor v JOIN proposal p ON p.visitor_id = v.id
                 WHERE v.id = ? AND p.id = ? AND p.status = 'open'
                   AND (SELECT COUNT(*) FROM booking b WHERE b.visitor_id = v.id AND b.status = 'active' AND b.start >= ? AND b.id <> ?) < ?
                   AND (? = 0 OR EXISTS (SELECT 1 FROM booking o WHERE o.id = ? AND o.visitor_id = v.id AND o.status = 'active'))`,
              )
              .bind(offer.serviceId, offer.serviceName, offer.price, offer.start, offer.end, offer.name, now, visitorId, id, nowStamp, old, MAX_ACTIVE_BOOKINGS, old, old),
            db.prepare(`DELETE FROM cell WHERE booking_id = ? AND ${made}`).bind(old, id),
            db.prepare(`UPDATE booking SET status = 'cancelled', ended_by = ? WHERE id = ? AND visitor_id = ? AND status = 'active' AND ${made}`).bind(id, old, visitorId, id),
            db
              .prepare(
                `INSERT INTO cell (sandbox_id, cell, booking_id)
                 SELECT b.sandbox_id, j.value, b.id FROM booking b, json_each(?) j WHERE b.proposal_id = ? AND b.status = 'active'`,
              )
              .bind(JSON.stringify(cellsOf(offer.start, offer.minutes)), id),
            db.prepare(`UPDATE proposal SET status = 'done' WHERE id = ? AND ${made}`).bind(id, id),
          ];
    // Asked by proposal, not by what this request did: a repeated or lost request gets the first one's result.
    // Closing the card in the same step makes a "no" final. Otherwise a second copy of this request could still succeed
    // when the time becomes free a moment later, after the visitor was told that nothing was booked.
    const result = [
      db.prepare("UPDATE proposal SET status = 'dropped' WHERE id = ? AND status = 'open'").bind(id),
      db.prepare(`SELECT ${BOOKING} FROM booking b WHERE ${offer.kind === "cancel" ? "b.ended_by" : "b.proposal_id"} = ?`).bind(id),
    ];
    let taken = false;
    const all = await db.batch<Booking>([...statements, ...result]).catch((err: unknown) => {
      if (!isUnique(err)) throw err;
      taken = true;
      return db.batch<Booking>(result);
    });
    const done = all.at(-1)!.results[0];
    return done ? { done } : { failed: taken ? "taken" : "closed" };
  }

  // ---- staff ---------------------------------------------------------------------------------------------------
  // Every method takes the staff member's sandbox and touches nothing outside it.

  async calendar(sandboxId: string, from: string): Promise<(Booking & { visitor: string | null })[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${BOOKING}, v.label AS visitor FROM booking b LEFT JOIN visitor v ON v.id = b.visitor_id
         WHERE b.sandbox_id = ? AND b.start >= ? ORDER BY b.start LIMIT 200`,
      )
      .bind(sandboxId, from)
      .all<Booking & { visitor: string | null }>();
    return results;
  }

  async chats(sandboxId: string) {
    const [visitors, requests] = await this.db.batch<Record<string, unknown>>([
      this.db.prepare("SELECT id, label, role, mode FROM visitor WHERE sandbox_id = ? ORDER BY label").bind(sandboxId),
      this.db
        .prepare(
          `SELECT r.id, r.visitor_id AS visitorId, r.kind, r.text, r.created_at AS at FROM request r JOIN visitor v ON v.id = r.visitor_id
           WHERE v.sandbox_id = ? AND r.status = 'open' ORDER BY r.id`,
        )
        .bind(sandboxId),
    ]);
    return {
      visitors: visitors!.results as { id: string; label: string; role: string; mode: "bot" | "human" }[],
      requests: requests!.results as { id: number; visitorId: string; kind: "question" | "person"; text: string; at: number }[],
    };
  }

  /** Taking over and handing back both bump the epoch, so an answer the model is still writing is never sent. */
  async setMode(sandboxId: string, visitorId: string, mode: "bot" | "human"): Promise<boolean> {
    const [r] = await this.db.batch([
      this.db.prepare("UPDATE visitor SET mode = ?, epoch = epoch + 1 WHERE id = ? AND sandbox_id = ?").bind(mode, visitorId, sandboxId),
      ...(mode === "bot" ? [this.closeRequests(sandboxId, visitorId)] : []),
    ]);
    return r!.meta.changes > 0;
  }

  async staffReply(sandboxId: string, visitorId: string, body: string, key: string, now: number): Promise<boolean> {
    try {
      const [r] = await this.db.batch([
        this.db
          .prepare("INSERT INTO message (visitor_id, role, body, client_key, created_at) SELECT id, 'staff', ?, ?, ? FROM visitor WHERE id = ? AND sandbox_id = ?")
          .bind(body, `s:${key}`, now, visitorId, sandboxId),
        this.db.prepare("UPDATE visitor SET epoch = epoch + 1 WHERE id = ? AND sandbox_id = ?").bind(visitorId, sandboxId),
        this.closeRequests(sandboxId, visitorId),
      ]);
      return r!.meta.changes > 0;
    } catch (err) {
      if (isUnique(err)) return true; // the same reply, sent twice
      throw err;
    }
  }

  private closeRequests(sandboxId: string, visitorId: string) {
    return this.db
      .prepare("UPDATE request SET status = 'closed' WHERE status = 'open' AND visitor_id = (SELECT id FROM visitor WHERE id = ? AND sandbox_id = ?)")
      .bind(visitorId, sandboxId);
  }

  async saveShop(sandboxId: string, shop: Shop, seenVersion: number): Promise<boolean> {
    const r = await this.db.prepare("UPDATE sandbox SET shop = ?, version = version + 1 WHERE id = ? AND version = ?").bind(JSON.stringify(shop), sandboxId, seenVersion).run();
    return r.meta.changes > 0;
  }
}
