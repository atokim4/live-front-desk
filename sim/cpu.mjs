// CPU time of the shipped dist/_worker.js per request, in a fresh workerd each round: a quiet site nearly always answers from a new
// isolate, where nothing is compiled yet. Read from V8's own profiler, so the database and the stand-in model don't count.
//   node sim/cpu.mjs [rounds=5] [--top]
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { WebSocket } from "ws";

setTimeout(() => { console.error("stopped after 100 s"); process.exit(1); }, 100_000).unref();
const top = process.argv.includes("--top"), rounds = Number(process.argv[2]) || 5, port = 9333;
const AI = `import { WorkerEntrypoint } from "cloudflare:workers";
const say = (content, tool_calls) => ({ choices: [{ message: { role: "assistant", content, tool_calls } }], usage: { prompt_tokens: 2000, completion_tokens: 30 } });
export default class extends WorkerEntrypoint {
  async run(model, body) {
    const last = body.messages.at(-1), t = last.content;
    if (last.role === "tool") return say("On that day 09:00 and 09:30 are free. What name should I use?\\nFACTS: none");
    if (t.includes("Wednesday")) return say("", [{ id: "a", type: "function", function: { name: "find_times", arguments: JSON.stringify({ service_id: "puncture", date: DAY }) } }]);
    if (t.includes("Alex")) return say("", [{ id: "b", type: "function", function: { name: "propose_booking", arguments: JSON.stringify({ service_id: "puncture", start: DAY + "T09:00", name: "Alex" }) } }]);
    return say("We service the mechanical parts of e-bikes. We don't repair motors or batteries.\\nFACTS: ebikes");
  }
}`;
const d = new Date(Date.now() + 86_400_000);
while (d.getUTCDay() !== 3) d.setUTCDate(d.getUTCDate() + 1); // a Wednesday: open
const day = d.toISOString().slice(0, 10);

async function inspector(name) {
  const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
  const ws = new WebSocket(list.find((t) => t.id.includes(name)).webSocketDebuggerUrl, { origin: "http://localhost" });
  await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = no; });
  await new Promise((ok) => setTimeout(ok, 60)); // the proxy's own connection to workerd has to be open too
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (m) => { const r = JSON.parse(m.data); waiting.get(r.id)?.(r.result); waiting.delete(r.id); };
  return { send: (method, params) => new Promise((ok, no) => { const t = setTimeout(() => no(new Error(`${method}: no answer`)), 5000); waiting.set(++id, (r) => { clearTimeout(t); ok(r); }); ws.send(JSON.stringify({ id, method, params })); }), close: () => ws.close() };
}
/** Busy time, and whose it is: the nearest caller with a script decides, so native work counts for the code that asked for it. */
function busy(profile) {
  const nodes = new Map(profile.nodes.map((n) => [n.id, n])), by = new Map();
  for (const n of profile.nodes) for (const c of n.children ?? []) nodes.get(c).parent = n;
  const owner = (n) => { for (; n; n = n.parent) if (n.callFrame.url) return /d1-api/.test(n.callFrame.url) ? "D1 client" : /^(cloudflare|node|workers)/.test(n.callFrame.url) ? n.callFrame.url : "our file"; return "runtime"; };
  let us = 0;
  profile.samples.forEach((s, i) => {
    const f = nodes.get(s).callFrame, t = profile.timeDeltas[i + 1] ?? 0;
    if (f.functionName === "(idle)") return;
    us += t;
    const who = `= ${owner(nodes.get(s))}`;
    by.set(who, (by.get(who) ?? 0) + t);
    const key = `${f.functionName || "(anonymous)"} ${f.lineNumber}:${f.columnNumber}`;
    by.set(key, (by.get(key) ?? 0) + t);
  });
  return { ms: us / 1000, by };
}

const STEPS = ["first question", "same again", "free times", "card", "confirm", "state"];
const all = Object.fromEntries(STEPS.map((s) => [s, []])), functions = new Map();
for (let r = 0; r < rounds; r++) {
  // "same again" in round 0 is warm; every other step gets its own fresh process, on the database the step before left behind.
  let cookie = "", card = "";
  const persist = mkdtempSync(join(tmpdir(), "desk-cpu-"));
  const step = async (name, path, body) => {
    const mf = new Miniflare(convertV4MiniflareOptions({ inspectorPort: port, resourcePersistencePath: persist, handleStructuredLogs: () => {}, workers: [
      { name: "desk", modules: true, script: readFileSync(process.env.WORKER ?? "dist/_worker.js", "utf8"), compatibilityDate: "2026-12-01", d1Databases: { DB: "cpu" }, serviceBindings: { AI: "ai" }, unsafeInspectorProxy: true },
      { name: "ai", modules: true, script: AI.replaceAll("DAY", JSON.stringify(day)), compatibilityDate: "2026-12-01" },
    ] }));
    await mf.ready;
    const once = async (label) => {
      const dev = await inspector("desk");
      await dev.send("Profiler.enable"); await dev.send("Profiler.setSamplingInterval", { interval: 100 }); await dev.send("Profiler.start");
      const res = await mf.dispatchFetch(`https://desk.test/api/${path}`, { method: body ? "POST" : "GET", body: body && JSON.stringify({ ...body, ...("text" in body && { key: crypto.randomUUID() }) }), headers: { origin: "https://desk.test", "content-type": "application/json", "cf-connecting-ip": "203.0.113.9", ...(cookie && { cookie }) } });
      const set = res.headers.get("set-cookie");
      if (set) cookie = set.split(";")[0];
      const data = await res.json();
      if (!res.ok) throw new Error(`${label}: ${data.error}`);
      const { profile } = await dev.send("Profiler.stop");
      dev.close();
      const b = busy(profile);
      all[label].push(b.ms);
      for (const [k, v] of b.by) functions.set(k, (functions.get(k) ?? 0) + v);
      return data;
    };
    const data = await once(name);
    if (name === "first question") await once("same again");
    await mf.dispose();
    return data;
  };
  await step("first question", "chat", { text: "Do you repair e-bike motors?" });
  await step("free times", "chat", { text: "I need a puncture fixed on Wednesday morning" });
  card = (await step("card", "chat", { text: "09:00 please, my name is Alex" })).openCards[0];
  if (!card) throw new Error("no card");
  await step("confirm", "confirm", { card });
  await step("state", "state");
  rmSync(persist, { recursive: true, force: true });
}
for (const s of STEPS) { const v = all[s].sort((a, b) => a - b); console.log(s.padEnd(16), `median ${v[v.length >> 1].toFixed(1)} ms`, `highest ${v.at(-1).toFixed(1)} ms`); }
if (top) for (const [k, v] of [...functions].sort((a, b) => b[1] - a[1]).slice(0, 40)) console.log((v / 1000 / rounds).toFixed(2).padStart(7), "ms", k);
