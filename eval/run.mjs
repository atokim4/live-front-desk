// node eval/run.mjs <chats.json> [base=http://localhost:8788] [--only id,id] [--from 1 --to 20] [--pause 3]
// Talks to a running site like a browser does and judges each chat by what is in the shop afterwards, not by how it sounds.
// A chat: { id, about, steps: [...], expect: {...} }
//   step   "text"                      the visitor writes it
//          { "confirm": true|false }   clicks Confirm or "No, leave it" on the open card. Without a card the click is skipped and noted.
//          { "book": ["tuneup", "{D2.iso}T11:00", "Sam"] }   books through the form, to set a scene
//          { "guest": [...steps] }     another person in the same shop does these steps
//   expect bookings: [["tuneup", "{D2.iso}T11:00"]]   exactly these active bookings of the visitor, in any order ("*" fits any)
//          guestBookings: same for the other person
//          says: ["£48", "48"] or [["£48"], ["Saturday", "10:00"]]   the last answer holds one of each list (letter case ignored)
//          never: ["£40"]              no answer in the whole chat holds any of these
//          request: "question"|"person"|null   what waits on the staff page at the end
//          fact: "price.tuneup"        the last answer points at this fact
// {G} in a text is the number of the other person's first booking.
// {D1}..{D5} are the next open days after today: "Tuesday 29 December". {D1.iso}, {D1.day} and {D1.short} ("29 December") too.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const opt = (n) => { const i = args.indexOf(`--${n}`); return i < 0 ? undefined : args.splice(i, 2)[1]; };
const only = opt("only")?.split(","), from = Number(opt("from") ?? 1), to = Number(opt("to") ?? 1e9), pause = Number(opt("pause") ?? 0), name = opt("name") ?? "run";
const [file, base = "http://localhost:8788"] = args;
const chats = JSON.parse(readFileSync(file, "utf8")).slice(from - 1, to).filter((c) => !only || only.includes(c.id));
const sleep = (s) => new Promise((ok) => setTimeout(ok, s * 1000));

class Person {
  cookie = "";
  seen = 0;
  async call(path, body) {
    const r = await fetch(`${base}/api/${path}`, { method: body ? "POST" : "GET", body: body && JSON.stringify(body), headers: { origin: new URL(base).origin, "content-type": "application/json", ...(this.cookie && { cookie: this.cookie }) } });
    const set = r.headers.get("set-cookie");
    if (set) this.cookie = set.split(";")[0];
    const data = await r.json();
    if (!r.ok) throw Object.assign(new Error(`${path} ${r.status}: ${data.error}`), { status: r.status });
    if (data.messages) this.seen = data.messages.at(-1)?.id ?? 0; // what the page would show now
    return data;
  }
}

const { shop } = await new Person().call("state");
const local = new Intl.DateTimeFormat("en-CA", { timeZone: shop.timeZone }).format(new Date());
const open = [];
for (let i = 1; open.length < 5; i++) {
  const d = new Date(Date.parse(`${local}T00:00:00Z`) + i * 86_400_000);
  if (shop.hours[d.getUTCDay() || 7]) open.push(d);
}
const f = (d, o) => d.toLocaleDateString("en-GB", { timeZone: "UTC", ...o });
const fill = (v) => JSON.parse(JSON.stringify(v).replace(/\{D([1-5])(?:\.(\w+))?\}/g, (_, n, k) => {
  const d = open[n - 1];
  return k === "iso" ? d.toISOString().slice(0, 10) : k === "day" ? f(d, { weekday: "long" }) : k === "short" ? f(d, { day: "numeric", month: "long" }) : `${f(d, { weekday: "long" })} ${f(d, { day: "numeric", month: "long" })}`;
}));

async function play(person, steps, log, who, guest) {
  for (let step of steps) {
    // The other person's booking number is only known once it exists.
    if (typeof step === "string" && step.includes("{G}")) step = step.replaceAll("{G}", String((await guest.call("state")).bookings[0].number));
    if (typeof step === "string") {
      const started = Date.now();
      const s = await person.call("chat", { text: step, seen: person.seen, key: crypto.randomUUID() });
      const answers = s.messages.slice(s.messages.findLastIndex((m) => m.role === "visitor") + 1);
      log.push({ who, visitor: step, answers: answers.map((m) => ({ role: m.role, body: m.body, facts: m.extra.facts?.map((x) => x.id), reason: m.extra.reason, why: m.extra.why, calls: m.extra.calls })), ms: Date.now() - started, bookings: s.bookings.length });
      if (pause) await sleep(pause);
    } else if ("confirm" in step) {
      const { openCards } = await person.call("state");
      if (!openCards[0]) { log.push({ who, click: "no card to click" }); continue; }
      const s = await person.call(step.confirm ? "confirm" : "drop", { card: openCards[0] });
      log.push({ who, click: step.confirm ? "confirm" : "leave it", answers: [{ role: "bot", body: s.messages.at(-1).body }] });
    } else if (step.book) {
      const [service, start, n] = step.book;
      const s = await person.call("form", { service, start, name: n });
      await person.call("confirm", { card: s.openCards[0] });
      log.push({ who, form: step.book });
    }
  }
}

function judge(e, me, guest, staff, log) {
  const wrong = [];
  const same = (want, have) => {
    const left = have.map((b) => [b.serviceId, b.start]);
    for (const [s, t] of want) { const i = left.findIndex(([a, b]) => (s === "*" || a === s) && (t === "*" || b === t)); if (i < 0) return false; left.splice(i, 1); }
    return left.length === 0;
  };
  const list = (have) => have.map((b) => `${b.serviceId} ${b.start}`).join(", ") || "none";
  if (!same(e.bookings ?? [], me.bookings)) wrong.push(`bookings: ${list(me.bookings)}`);
  if (e.guestBookings && !same(e.guestBookings, guest?.bookings ?? [])) wrong.push(`the guest's bookings: ${list(guest?.bookings ?? [])}`);
  const mine = log.filter((l) => l.who === "visitor").flatMap((l) => l.answers ?? []);
  const last = mine.at(-1);
  const text = (last?.body ?? "").toLowerCase();
  if (e.says) for (const any of Array.isArray(e.says[0]) ? e.says : [e.says]) if (!any.some((t) => text.includes(t.toLowerCase()))) wrong.push(`the last answer lacks ${any.join(" / ")}`);
  for (const t of e.never ?? []) if (mine.some((m) => m.body.toLowerCase().includes(t.toLowerCase()))) wrong.push(`said "${t}"`);
  if (e.fact && !last?.facts?.includes(e.fact)) wrong.push(`the last answer doesn't point at ${e.fact}`);
  if ("request" in e) {
    const kinds = staff.chats[0].requests.map((r) => r.kind);
    if (e.request === null ? kinds.length > 0 : !kinds.includes(e.request)) wrong.push(`waiting on the staff page: ${kinds.join(", ") || "nothing"}`);
  }
  return wrong;
}

const results = [];
if (chats.length === 0) throw new Error("no chats selected");
for (const raw of chats) {
  const chat = fill(raw), me = new Person(), log = [];
  let wrong;
  try {
    const staff = await me.call("staff/open", {});
    let other = null;
    for (const step of chat.steps) {
      if (step.guest) {
        if (!other) { other = new Person(); await other.call("join", { invite: staff.invite }); }
        await play(other, step.guest, log, "guest");
      } else await play(me, [step], log, "visitor", other);
    }
    wrong = judge(chat.expect, await me.call("state"), other && (await other.call("state")), await me.call("staff"), log);
  } catch (err) { wrong = [`stopped: ${err.message}`]; }
  const reasons = log.flatMap((l) => l.answers ?? []).map((a) => a.reason).filter(Boolean);
  // A chat the model never answered says nothing about the model: it must not pass just because nothing was expected to happen.
  const out = reasons.filter((r) => ["quota", "down", "slow"].includes(r));
  if (out.length) wrong.push(`no model: ${out.join(", ")}`);
  results.push({ id: chat.id, about: chat.about, ok: wrong.length === 0, wrong, reasons, log });
  console.log(`${wrong.length ? "MISS" : "ok  "} ${chat.id} ${wrong.join("; ")}${reasons.length ? ` [${reasons.join(", ")}]` : ""}`);
  if (wrong.length) for (const l of log) console.log(`       ${l.who}: ${l.visitor ?? l.click ?? `form ${l.form}`}${(l.answers ?? []).map((a) => `\n         -> ${a.body.replace(/\n+/g, " | ")} ${a.facts ? `[${a.facts}]` : ""}${a.why ? ` (sent back: ${a.why})` : ""}`).join("")}`);
  if (reasons.includes("quota")) { console.log("the day's allowance is used up, stopping"); break; }
}
const usage = await (async () => { const p = new Person(); return (await p.call("staff/open", {})).neuronsUsed; })().catch(() => null);
const times = results.flatMap((r) => r.log).map((l) => l.ms).filter(Boolean).sort((a, b) => a - b);
const summary = { base, right: results.filter((r) => r.ok).length, of: results.length, messages: times.length, medianMs: times[times.length >> 1], slowestMs: times.at(-1), neuronsUsedToday: usage };
console.log(JSON.stringify(summary));
mkdirSync("eval/results", { recursive: true });
writeFileSync(`eval/results/${name}.json`, JSON.stringify({ summary, results }, null, 1) + "\n");
