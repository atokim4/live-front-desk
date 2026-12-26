import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { COOKIE, FRAME_COOKIE, FRAME_HEADER } from "../src/session.ts";
import type { Message } from "../src/store.ts";

/** Friday 8 January 2027, 08:00 in London. */
export const NOW = Date.parse("2027-01-08T08:00:00Z");
export const MON = "2027-01-11";
export const TUE = "2027-01-12";
export const WED = "2027-01-13";
const ORIGIN = "https://desk.test";

export interface Script { text?: string; calls?: [string, Record<string, unknown> | string][]; status?: number; raw?: unknown; body?: string; delayMs?: number; usage?: [number, number] }
export const say = (text: string, facts = "none"): Script => ({ text: `${text}\nFACTS: ${facts}` });
export const call = (name: string, args: Record<string, unknown> | string, text = ""): Script => ({ calls: [[name, args]], text });

/** A model that says what the test wrote down for it. Answers are used up in order. */
export class ScriptedModel {
  readonly requests: { model: string; messages: { role: string; content: string }[]; tools: unknown[]; [k: string]: unknown }[] = [];
  private queue: Script[] = [];
  private server!: Server;
  url = "";
  async start() {
    this.server = createServer(async (req, res) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      this.requests.push(JSON.parse(raw));
      const s = this.queue.shift() ?? { status: 500, body: "the test wrote no answer for this call" };
      if (s.delayMs) await new Promise((ok) => setTimeout(ok, s.delayMs));
      res.writeHead(s.status ?? 200, { "content-type": "application/json" });
      if (s.body !== undefined) return res.end(s.body);
      const tool_calls = s.calls?.map(([name, args], i) => ({ id: `c${this.requests.length}_${i}`, type: "function", function: { name, arguments: typeof args === "string" ? args : JSON.stringify(args) } }));
      const [prompt_tokens, completion_tokens] = s.usage ?? [2000, 60];
      res.end(JSON.stringify(s.raw ?? { choices: [{ message: { role: "assistant", content: s.text ?? "", tool_calls } }], usage: { prompt_tokens, completion_tokens } }));
    });
    await new Promise<void>((ok) => this.server.listen(0, "127.0.0.1", ok));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/`;
  }
  will(...s: Script[]) { this.queue.push(...s); }
  get left() { return this.queue.length; }
  reset() { this.queue = []; this.requests.length = 0; }
  async stop() { this.server.closeAllConnections(); await new Promise((ok) => this.server.close(ok)); }
}

export interface State {
  visitor: { label: string; role: string; mode: string; endsAt: number } | null;
  messages: Message[];
  bookings: { number: number; start: string; name: string; serviceId: string; price: string }[];
  openCards: string[];
  shop: { services: { id: string; price: string }[] };
  error?: string;
}

export interface World { mf: Miniflare; model: ScriptedModel; db: D1Database; stop: () => Promise<void> }

export async function bundle(entry: string): Promise<string> {
  const out = await build({ entryPoints: [entry], bundle: true, format: "esm", target: "es2023", write: false, conditions: ["workerd", "worker", "browser"] });
  return out.outputFiles[0]!.text;
}

export async function createWorld(vars: Record<string, string> = {}, entry = "test/worker.ts"): Promise<World> {
  const model = new ScriptedModel();
  await model.start();
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: await bundle(entry), compatibilityDate: "2026-12-01", d1Databases: { DB: "desk" },
    bindings: { MODEL_URL: model.url, CALL_TIMEOUT_MS: "1200", ...vars },
    ...(process.env.SHOW_LOGS ? {} : { handleStructuredLogs: () => {} }),
  }));
  const db = (await mf.getD1Database("DB")) as unknown as D1Database;
  return { mf, model, db, stop: async () => { await mf.dispose(); await model.stop(); } };
}

/** One browser: keeps its cookie, sends what the page sends. */
export class Browser {
  cookie = "";
  now = NOW;
  /** The last message this browser shows. */
  seen = 0;
  status = 0;
  setCookie = "";
  /** Trips to the database the last request took. */
  trips = 0;
  /** True: the chat inside a frame on another website. */
  framed = false;
  constructor(private readonly world: World, public address = "203.0.113.1") {}

  async request(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<any> {
    const r = await this.world.mf.dispatchFetch(ORIGIN + path, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { ...(method === "GET" ? {} : { origin: ORIGIN, "content-type": "application/json" }), "cf-connecting-ip": this.address, "x-test-now": String(this.now), ...(this.framed && { [FRAME_HEADER]: "1" }), ...(this.cookie && { cookie: `${this.framed ? FRAME_COOKIE : COOKIE}=${this.cookie}` }), ...headers },
    });
    this.status = r.status;
    this.trips = Number(r.headers.get("x-db-trips"));
    const set = r.headers.get("set-cookie");
    if (set) { this.setCookie = set; this.cookie = set.slice(set.indexOf("=") + 1, set.indexOf(";")); }
    const data: any = await r.json();
    if (data.messages) this.seen = data.messages.at(-1)?.id ?? 0;
    return data;
  }
  get(path: string, headers?: Record<string, string>) { return this.request("GET", path, undefined, headers); }
  post(path: string, body: unknown, headers?: Record<string, string>) { return this.request("POST", path, body, headers); }
  chat(text: string, key: string = crypto.randomUUID()): Promise<State> { return this.post("/api/chat", { text, key, seen: this.seen }); }
  confirm(card: string): Promise<State> { return this.post("/api/confirm", { card }); }
  /** The form without AI: returns the id of the card it opened. */
  async card(service: string, start: string, name = "Sam Reed"): Promise<string> {
    const s: State = await this.post("/api/form", { service, start, name });
    if (!s.openCards?.[0]) throw new Error(`no card: ${JSON.stringify(s)}`);
    return s.openCards[0];
  }
}
export const last = (s: State) => s.messages.at(-1)!;
export const lastText = (s: State) => last(s).body;

/** Things that must hold in the database whatever happened before. Returns what is broken. */
export async function broken(db: D1Database): Promise<string[]> {
  const rows = async (sql: string) => (await db.prepare(sql).all<Record<string, unknown>>()).results;
  const out: string[] = [];
  const overlaps = await rows(`SELECT a.number a, b.number b FROM booking a JOIN booking b ON a.sandbox_id = b.sandbox_id AND a.id < b.id
    AND a.status = 'active' AND b.status = 'active' AND a.start < b."end" AND b.start < a."end"`);
  if (overlaps.length) out.push(`${overlaps.length} overlapping bookings`);
  const cells = await rows(`SELECT b.id FROM booking b LEFT JOIN cell c ON c.booking_id = b.id GROUP BY b.id
    HAVING COUNT(c.cell) <> CASE b.status WHEN 'active' THEN CAST(ROUND((julianday(b."end") - julianday(b.start)) * 48) AS INTEGER) ELSE 0 END`);
  if (cells.length) out.push(`${cells.length} bookings whose half hours don't match`);
  if ((await rows("SELECT visitor_id FROM booking WHERE status = 'active' AND visitor_id IS NOT NULL GROUP BY visitor_id HAVING COUNT(*) > 2")).length) out.push("a visitor over the limit");
  if ((await rows("SELECT b.id FROM booking b LEFT JOIN proposal p ON p.id = b.proposal_id WHERE b.visitor_id IS NOT NULL AND (p.id IS NULL OR p.status <> 'done' OR p.visitor_id <> b.visitor_id)")).length) out.push("a booking without a confirmed card");
  return out;
}
