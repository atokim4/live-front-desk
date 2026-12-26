// node sim/race.mjs [seeds=200] [workers=3]
// Each seed is one shop and one afternoon: 3 to 6 people want overlapping times, some requests arrive twice, some people
// move or cancel a booking meanwhile. All requests of a round go out at once. Afterwards the database is read and judged.
import { fork } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";

const NOW = Date.parse("2027-01-08T08:00:00Z"), STAMP = "2027-01-08T08:00", DAY = "2027-01-11";
const random = (seed) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
const at = (half) => `${DAY}T${String(13 + Math.floor(half / 2)).padStart(2, "0")}:${half % 2 ? "30" : "00"}`;

if (process.env.PART === undefined) {
  const seeds = Number(process.argv[2] ?? 200), workers = Number(process.argv[3] ?? 3), started = Date.now();
  const out = await build({ entryPoints: ["sim/worker.ts"], bundle: true, format: "esm", target: "es2023", write: false });
  const parts = await Promise.all(Array.from({ length: workers }, (_, part) => new Promise((ok, no) => {
    const child = fork(new URL(import.meta.url), { env: { ...process.env, PART: String(part), OF: String(workers), SEEDS: String(seeds) } });
    let result;
    child.on("message", (m) => { if (m === "ready") child.send(out.outputFiles[0].text); else result = m; });
    child.on("exit", (code) => (code === 0 && result ? ok(result) : no(new Error(`part ${part} ended with ${code}`))));
  })));
  const total = { seeds, seconds: Math.round((Date.now() - started) / 100) / 10 };
  for (const way of ["usual", "ours"]) {
    total[way] = {};
    for (const p of parts) for (const [k, v] of Object.entries(p[way])) total[way][k] = (total[way][k] ?? 0) + v;
  }
  mkdirSync("sim/results", { recursive: true });
  writeFileSync("sim/results/race.json", JSON.stringify(total, null, 2) + "\n");
  console.log(JSON.stringify(total, null, 2));
  process.exit(total.ours.badSeeds === 0 && total.usual.badSeeds > 0 && total.ours.booked > 0 ? 0 : 1);
}

const script = await new Promise((ok) => { process.once("message", ok); process.send("ready"); });
const mf = new Miniflare(convertV4MiniflareOptions({ modules: true, script, compatibilityDate: "2026-12-01", d1Databases: { DB: "race" } }));
await mf.dispatchFetch("http://x/setup", { method: "POST" });
const db = await mf.getD1Database("DB");
const all = async (sql, ...a) => (await db.prepare(sql).bind(...a).all()).results;
const result = { usual: {}, ours: {} };

for (let seed = Number(process.env.PART); seed < Number(process.env.SEEDS); seed += Number(process.env.OF)) {
  for (const way of ["usual", "ours"]) {
    const rnd = random(seed), int = (n) => Math.floor(rnd() * n), s = `${way}-${seed}`, tally = result[way];
    const add = (k, n = 1) => { tally[k] = (tally[k] ?? 0) + n; };
    const people = 3 + int(4);
    await db.batch([
      db.prepare("INSERT INTO sandbox (id, shop, created_at, expires_at) VALUES (?, '{}', 0, 9e15)").bind(s),
      ...Array.from({ length: people }, (_, i) => db.prepare("INSERT INTO visitor (id, sandbox_id, role, label, created_at) VALUES (?, ?, 'guest', ?, 0)").bind(`${s}-v${i}`, s, `V${i}`)),
    ]);
    let n = 0;
    const answers = [];
    for (let round = 0; round < 3; round++) {
      const requests = [], cards = [];
      const owns = await all("SELECT visitor_id v, id, number, start FROM booking WHERE sandbox_id = ? AND status = 'active' ORDER BY id DESC", s);
      const first = new Map(owns.map(({ v, ...b }) => [v, b])); // oldest wins
      for (let i = 0; i < people; i++) {
        const visitorId = `${s}-v${i}`, minutes = [30, 60, 120][int(3)], start = at(int(6)), dice = rnd(), twice = rnd() < 0.4;
        const own = first.get(visitorId);
        const kind = own && dice < 0.35 ? "move" : own && dice < 0.55 ? "cancel" : "book";
        const end = new Date(Date.parse(`${start}:00Z`) + minutes * 60_000).toISOString().slice(0, 16);
        const offer = { kind, serviceId: "x", serviceName: "X", price: "1", minutes, start, end, name: "N", ...(kind !== "book" && { old: own }) };
        const proposalId = `${s}-p${n++}`;
        cards.push(db.prepare("INSERT INTO proposal (id, visitor_id, kind, payload, created_at) VALUES (?, ?, ?, ?, ?)").bind(proposalId, visitorId, kind, JSON.stringify(offer), NOW));
        const body = JSON.stringify({ way, visitorId, sandboxId: s, proposalId, offer, nowStamp: STAMP, now: NOW });
        for (let k = 0; k < (twice ? 2 : 1); k++) requests.push({ body, proposalId, kind });
      }
      await db.batch(cards);
      for (let i = requests.length - 1; i > 0; i--) { const j = int(i + 1); [requests[i], requests[j]] = [requests[j], requests[i]]; }
      const got = await Promise.all(requests.map(async (r) => ({ ...r, ...(await (await mf.dispatchFetch("http://x/", { method: "POST", body: r.body })).json()) })));
      answers.push(...got);
      add("requests", got.length);
    }
    const doubles = (await all(`SELECT 1 FROM booking a JOIN booking b ON a.sandbox_id = b.sandbox_id AND a.id < b.id AND a.status = 'active' AND b.status = 'active'
      AND a.start < b."end" AND b.start < a."end" WHERE a.sandbox_id = ?`, s)).length;
    // One card, more than one booking: a request that arrived twice was carried out twice.
    const repeated = way === "ours"
      ? (await all("SELECT proposal_id FROM booking WHERE sandbox_id = ? GROUP BY proposal_id HAVING COUNT(*) > 1", s)).length
      : (await all("SELECT name FROM booking WHERE sandbox_id = ? GROUP BY name HAVING COUNT(*) > 1", s)).length;
    // Told "done" without a booking behind it, or told two different things about one card.
    let lied = 0;
    if (way === "ours") {
      const made = await all("SELECT id, proposal_id p, ended_by e FROM booking WHERE sandbox_id = ?", s);
      for (const a of answers) {
        const b = made.find((x) => (a.kind === "cancel" ? x.e : x.p) === a.proposalId);
        if (!!a.done !== !!b || (a.done && b.id !== a.done.id)) lied++;
      }
      const cells = await all(`SELECT b.id FROM booking b LEFT JOIN cell c ON c.booking_id = b.id WHERE b.sandbox_id = ? GROUP BY b.id
        HAVING COUNT(c.cell) <> CASE b.status WHEN 'active' THEN CAST(ROUND((julianday(b."end") - julianday(b.start)) * 48) AS INTEGER) ELSE 0 END`, s);
      add("halfHoursOff", cells.length);
      if (cells.length) lied++;
    }
    add("booked", (await all("SELECT 1 FROM booking WHERE sandbox_id = ?", s)).length);
    add("refused", answers.filter((a) => a.failed === "taken").length);
    add("doubleBooked", doubles); add("carriedOutTwice", repeated); add("wrongAnswers", lied);
    add("badSeeds", doubles + repeated + lied > 0 ? 1 : 0);
  }
}
await mf.dispose();
process.send(result, () => process.exit(0));
