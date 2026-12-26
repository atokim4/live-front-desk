// node sim/steady.mjs <address> [name]: steady traffic on the hosted site without any model call, to see whether the free plan's CPU limit
// cuts requests off. One visitor books, confirms, cancels, confirms and writes to a person, while two pages poll. About 40 s, one new chat.
import { mkdirSync, writeFileSync } from "node:fs";
const base = process.argv[2], name = process.argv[3] ?? "steady";
if (!base) throw new Error("which address?");
const seen = {}, bad = [];
let cookie = "";
async function call(path, body) {
  const started = Date.now();
  const r = await fetch(`${base}/api/${path}`, { method: body ? "POST" : "GET", body: body && JSON.stringify(body), signal: AbortSignal.timeout(20_000), headers: { origin: new URL(base).origin, "content-type": "application/json", ...(cookie && { cookie }) } });
  const set = r.headers.get("set-cookie");
  if (set) cookie = set.split(";")[0];
  const text = await r.text(), at = path.split("?")[0];
  (seen[at] ??= []).push(Date.now() - started);
  if (r.status >= 500 || /error code: 1\d\d\d/i.test(text)) bad.push({ path: at, status: r.status, text: text.slice(0, 200) });
  try { return JSON.parse(text); } catch { return {}; }
}
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const { shop } = await call("state");
await call("staff/open", {});
let busy = true;
const poll = (async () => { while (busy) { await Promise.all([call("state"), call("staff")]); await sleep(250); } })();
await call("chat", { text: "Can I talk to a person?", key: crypto.randomUUID() });
for (let day = 1, round = 0; round < 12 && day < 28; day++) {
  const date = new Date(Date.now() + day * 86_400_000).toISOString().slice(0, 10);
  const { times = [] } = await call(`times?service=${shop.services[0].id}&date=${date}`);
  if (!times.length) continue;
  round++;
  const a = await call("form", { service: shop.services[0].id, start: `${date}T${times[0]}`, name: "Steady test" });
  const b = await call("confirm", { card: a.openCards?.[0] });
  const c = await call("form", { kind: "cancel", number: b.bookings?.[0]?.number });
  await call("confirm", { card: c.openCards?.[0] });
  await call("chat", { text: `Message ${round} for the shop`, key: crypto.randomUUID() });
}
busy = false;
await poll;
const paths = Object.fromEntries(Object.entries(seen).map(([p, t]) => { t.sort((x, y) => x - y); return [p, { requests: t.length, medianMs: t[t.length >> 1], slowestMs: t.at(-1) }]; }));
const out = { base, requests: Object.values(seen).flat().length, cutOffOrFailed: bad.length, paths, bad: bad.slice(0, 5) };
console.log(JSON.stringify(out, null, 1));
mkdirSync("eval/results", { recursive: true });
writeFileSync(`eval/results/${name}.json`, JSON.stringify(out, null, 1) + "\n");
process.exit(bad.length ? 1 : 0);
