/**
 * Runs both ways of booking against the same local D1. `ours` is the shipped Store. `usual` is what most booking
 * tutorials do: read whether the time is free, then write. Same schema, but its rows skip the `cell` table.
 */
import { setUp } from "../src/schema.ts";
import { cellsOf } from "../src/shop/calendar.ts";
import { Store, type Offer } from "../src/store.ts";

interface Env { DB: D1Database }
interface Input { way: "ours" | "usual"; visitorId: string; sandboxId: string; proposalId: string; offer: Offer; nowStamp: string; now: number }

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (new URL(request.url).pathname === "/setup") { await setUp(env.DB); return Response.json({}); }
    const i = (await request.json()) as Input;
    const store = new Store(env.DB);
    if (i.way === "ours") {
      const { card: p } = await store.proposal(i.proposalId, i.visitorId, i.nowStamp);
      return Response.json(p ? await store.carryOut(p, i.nowStamp, i.now) : { failed: "closed" });
    }
    const o = i.offer;
    const clash = await env.DB.prepare(`SELECT id FROM booking WHERE sandbox_id = ? AND status = 'active' AND start < ? AND "end" > ? AND id <> ?`).bind(i.sandboxId, o.end, o.start, o.old?.id ?? 0).first();
    if (clash && o.kind !== "cancel") return Response.json({ failed: "taken" });
    if (o.old) await env.DB.prepare("UPDATE booking SET status = 'cancelled' WHERE id = ?").bind(o.old.id).run();
    if (o.kind === "cancel") return Response.json({ done: { id: o.old!.id } });
    const row = await env.DB
      .prepare(`INSERT INTO booking (sandbox_id, number, visitor_id, service_id, service_name, price, start, "end", name, created_at)
        SELECT ?, COALESCE(MAX(number), 100) + 1, ?, ?, ?, ?, ?, ?, ?, ? FROM booking WHERE sandbox_id = ? RETURNING id`)
      .bind(i.sandboxId, i.visitorId, o.serviceId, o.serviceName, o.price, o.start, o.end, i.proposalId, i.now, i.sandboxId)
      .first<{ id: number }>();
    return Response.json({ done: row, cells: cellsOf(o.start, o.minutes).length });
  },
};
