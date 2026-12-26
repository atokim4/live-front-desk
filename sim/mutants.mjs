// node sim/mutants.mjs: takes out one protection at a time in a copy and expects the named test file to fail.
// The unchanged code has to pass first, otherwise a failure would mean nothing.
import { execFile } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const M = [
  ["one row per half hour", "src/schema.ts", "PRIMARY KEY (sandbox_id, cell)) WITHOUT ROWID", "PRIMARY KEY (sandbox_id, cell, booking_id)) WITHOUT ROWID", "races"],
  ["a refusal closes the card", "src/store.ts", "SET status = 'dropped' WHERE id = ? AND status = 'open'\").bind(id),\n      db.prepare(`SELECT", "SET status = status WHERE id = ? AND status = 'open'\").bind(id),\n      db.prepare(`SELECT", "races"],
  ["a repeat after a cancel takes nothing", "src/store.ts", "WHERE b.proposal_id = ? AND b.status = 'active'`", "WHERE b.proposal_id = ?`", "races"],
  ["one card, one booking", "src/schema.ts", "proposal_id TEXT UNIQUE", "proposal_id TEXT", "races", "covered twice: the card's status too", ["src/store.ts", "AND p.id = ? AND p.status = 'open'", "AND p.id = ?"]],
  ["one message, one answer", "src/schema.ts", "UNIQUE (visitor_id, client_key))", "CHECK (1))", "races"],
  ["late answer is not sent", "src/store.ts", "WHERE id = ? AND epoch = ? AND mode = 'bot')\"", "WHERE id = ? AND epoch >= ? - 99)\"", "staff"],
  ["taking over ends the turn", "src/store.ts", "SET mode = ?, epoch = epoch + 1", "SET mode = ?, epoch = epoch + 0 * 1", "staff", "also needs the mode check gone", ["src/store.ts", "AND epoch = ? AND mode = 'bot')\"", "AND epoch = ?)\""]],
  ["quiet while a person has the chat", "src/desk.ts", "if (!turn || turn.mode === \"human\") return this.look(v);", "if (!turn) return this.look(v);", "staff"],
  ["cancel only your own", "src/agent/tools.ts", "return ctx.own.find((b) => b.number === n) ??", "return ctx.own.find((b) => b.number === n) ?? (n ? { id: 1, number: n, serviceName: \"x\", start: \"2027-01-11T15:30\", end: \"2027-01-11T16:30\", name: \"x\" } as never : null) ??", "isolation"],
  ["confirm only your own card", "src/store.ts", "FROM proposal WHERE id = ? AND visitor_id = ?\")", "FROM proposal WHERE id = ? OR visitor_id = ?\")", "isolation"],
  ["guests are not staff", "src/app.ts", "if (v.role !== \"owner\") throw new Refuse(403, \"Only the person who opened this demo shop can see its staff page.\");\n    return v;", "return v;", "isolation", "covered twice", ["src/app.ts", "if (v.role !== \"owner\") throw new Refuse(403, \"Only the person who opened this demo shop can see its staff page.\");\n    const", "const"]],
  ["staff stays in its shop", "src/store.ts", "epoch = epoch + 1 WHERE id = ? AND sandbox_id = ?\").bind(mode,", "epoch = epoch + 1 WHERE id = ? OR sandbox_id = ?\").bind(mode,", "isolation"],
  ["signed cookie", "src/session.ts", "return good ? m[1]! : null;", "return m[1]!;", "isolation"],
  ["a pass runs out", "src/session.ts", "until > now ?", "until > 0 ?", "frame"],
  ["frame and page have their own cookie", "src/app.ts", "const name = framed(c) ? FRAME_COOKIE : COOKIE;\n    return (", "const name = \"__Host-desk\";\n    return (", "frame"],
  ["a moved booking is not in its own way", "src/app.ts", "`${date}T99`, moved?.id)", "`${date}T99`)", "bookings"],
  ["same origin", "src/app.ts", "if (origin !== new URL(c.req.url).origin)", "if (!origin)", "isolation"],
  ["24 hours", "src/store.ts", "WHERE v.id = ? AND s.expires_at > ?", "WHERE v.id = ? AND ? > 0", "isolation"],
  ["a yes only to the last card", "src/desk.ts", "const card = before?.extra.proposal?.id;", "const card = messages.findLast((m) => m.extra.proposal)?.extra.proposal?.id;", "bookings"],
  ["a late yes shows the ticket, books nothing", "src/desk.ts", "return say(`${TEXTS.again}", "return (await this.confirm(v, p.id)).look;\n        return say(`${TEXTS.again}", "bookings"],
  ["a late yes with two tickets open", "src/desk.ts", "open.length === 1) {", "open.length >= 1) {", "bookings"],
  ["a ticket that can't be booked is not shown again", "src/desk.ts", "if (refused) return say(", "if (false as boolean && refused) return say(", "bookings"],
  ["no refusal after the button has booked", "src/store.ts", "(out.closes ?? null)", "null", "bookings"],
  ["a yes only to a ticket on the screen", "src/desk.ts", " && before.id <= seen", "", "bookings"],
  ["a ticket shown again stays the same one", "src/store.ts", "if (out.extra.proposal && !out.again)", "if (out.extra.proposal)", "bookings"],
  ["a plain yes only", "src/agent/intents.ts", "))*[\\\\s,.!]*$`", "))*[\\\\s,.!]*`", "ground"],
  ["a pass works once", "src/app.ts", "pass:${token.slice(-43)}`, 1, 1)", "pass:${token.slice(-43)}`, 1, 99)", "frame"],
  ["an address has its share", "src/desk.ts", "max: LIMITS.addressNeurons", "max: 1e9", "faults"],
  ["taken from both or from none", "src/limits.ts", "if (undo.length > 0) await this.db.batch(undo);", "", "faults"],
  ["one IPv6 network, one address", "src/session.ts", "groups.slice(0, 4)", "groups.slice(0, 8)", "faults"],
  ["a dearer call is charged in full", "src/desk.ts", "spent.back = hold - cost", "spent.back = Math.max(0, hold - cost)", "faults"],
  ["a name the visitor gave", "src/agent/tools.ts", "!words(name).every((w) => said.has(w))", "false", "bookings"],
  ["the price on the card", "src/desk.ts", "plan.offer.price === offer.price ? null", "true ? null", "bookings"],
  ["old cards", "src/desk.ts", "this.d.now() - p.createdAt > CARD_TTL_MS", "false", "bookings"],
  ["no false done", "src/agent/agent.ts", "r.problems.length === 0 && !r.claimsDone", "r.problems.length === 0", "bookings"],
  ["no card that isn't there", "src/agent/agent.ts", " || CLAIMS_CARD.test(text)", "", "bookings"],
  ["no promise without a card", "src/agent/agent.ts", "PROMISES.test(text) &&", "false &&", "bookings"],
  ["opening hours are not free times", "src/agent/agent.ts", "&& offersUnchecked(text)", "&& false", "bookings"],
  ["offered days are read again", "src/desk.ts", "await lookAgain(latestLookups(messages), ctx)", "await lookAgain([], ctx)", "turns"],
  ["read again, not remembered", "src/agent/lookups.ts", "const taken = await ctx.taken(`${from}T00:00`, `${to}T00:00`);", "const taken = new Set<string>(); await ctx.taken(`${from}T00:00`, `${to}T00:00`);", "turns"],
  ["a lookup counts for its day", "src/agent/lookups.ts", "if (missing) return { days: days.filter", "if (false as boolean && missing) return { days: days.filter", "turns"],
  ["a lookup counts for the day asked about", "src/agent/lookups.ts", "return left.length > 0 ? { days: left } : { days: left, missing: named[0]!.name };", "return { days };", "turns"],
  ["a lookup counts for its service", "src/agent/lookups.ts", "days = days.filter((d) => services.some((s) => s.id === d.service.id));", "", "turns"],
  ["opening hours stay no free times after a lookup", "src/agent/agent.ts", "if (days.length > 0 && !ASKS_HOURS", "if (false && !ASKS_HOURS", "turns"],
  ["an earlier lookup is no source for the shop", "src/agent/agent.ts", "!lookedUp && !answer.statesFree &&", "!lookedUp && days.length === 0 &&", "turns"],
  ["cancel on the card", "src/agent/agent.ts", "ctx.own.length === 1 && WANTS_CANCEL", "false && WANTS_CANCEL", "bookings"],
  ["figures need a source", "src/agent/agent.ts", "r.text !== \"\" && r.problems.length === 0", "r.text !== \"\"", "answers"],
  ["claims need a source", "src/agent/agent.ts", "if (clean(answer) && !noSource)", "if (clean(answer))", "answers"],
  ["no tool calls as text", "src/agent/agent.ts", "leak: TOOL_AS_TEXT.test(raw)", "leak: false", "answers"],
  ["calls in the model's own notation are read", "src/agent/model.ts", "calls.length === 0 ? writtenCalls(text, tools) : []", "[] as ReturnType<typeof writtenCalls>", "written"],
  ["a cut-off call is not guessed at", "src/agent/written.ts", "if (i >= text.length || !bare ||", "if (!bare ||", "written", "covered twice: the closing bracket too", ["src/agent/written.ts", "else if (text[i] !== close) return null;", "else if (text[i] !== close) return { args, end: i };"]],
  ["one unreadable call stops them all", "src/agent/written.ts", "if (!read) return [];", "if (!read) continue;", "written"],
  ["only known tools", "src/agent/written.ts", "if (!tools.includes(m[1]!)) continue;", "", "written"],
  ["an unreadable call is not copied back", "src/agent/agent.ts", "if (reply.text && !answer.leak)", "if (reply.text)", "written"],
  ["a failed turn leaves its times", "src/desk.ts", "{ reason, form: true, ...trace() }", "{ reason, form: true }", "written"],
  ["the site's daily limit", "src/limits.ts", "DO UPDATE SET n = n + excluded.n WHERE n + excluded.n <= ? RETURNING n", "DO UPDATE SET n = n + excluded.n WHERE ? > 0 RETURNING n", "faults"],
  ["stop after 3036", "src/desk.ts", "err.reason === \"quota\") await", "err.reason === \"none\" as never) await", "faults"],
  ["a time limit per call", "src/agent/model.ts", "await Promise.race([main, backup, late])", "await Promise.race([main, backup])", "faults"],
  ["a second try is paid for", "src/agent/model.ts", "!(await spare.allowed())", "false", "faults"],
  ["message limits", "src/app.ts", "if (!within) {", "if (false) {", "faults"],
];
const FILES = ["src", "test", "vitest.config.ts", "tsconfig.json", "package.json"];
const root = mkdtempSync(join(tmpdir(), "desk-mutants-"));
// The first failing test is enough to call a change noticed.
const run = (dir, files) => new Promise((ok) => execFile("npx", ["vitest", "run", "--maxWorkers=1", "--bail=1", ...files.map((f) => `test/${f}.test.ts`)], { cwd: dir, timeout: 90_000 }, (err, out) => ok({ failed: !!err, out: String(out) })));
const copy = (name) => { const dir = join(root, name); for (const f of FILES) cpSync(f, join(dir, f), { recursive: true }); symlinkSync(join(process.cwd(), "node_modules"), join(dir, "node_modules")); return dir; };
let bad = 0;
try {
  const only = process.argv[2];
  // "1/2" and "2/2" are halves, to run side by side.
  const half = /^(\d)\/(\d)$/.exec(only ?? "");
  const list = M.filter(([name], i) => (half ? i % Number(half[2]) === Number(half[1]) - 1 : !only || name.includes(only)));
  const clean = copy("clean");
  const used = [...new Set(list.map((m) => m[4]))];
  const first = await run(clean, used);
  if (first.failed) { console.log(first.out.slice(-2000)); throw new Error("the unchanged code does not pass"); }
  console.log(`unchanged code passes ${used.join(", ")}`);
  const queue = list.entries();
  await Promise.all(Array.from({ length: Number(process.env.JOBS) || 3 }, async () => {
    for (const [i, [name, file, from, to, test, , second]] of queue) {
      const dir = copy(`m${i}`);
      let missing = false;
      for (const [f, a, b] of [[file, from, to], ...(second ? [second] : [])]) {
        const text = readFileSync(join(dir, f), "utf8");
        if (!text.includes(a)) missing = true;
        writeFileSync(join(dir, f), text.replace(a, () => b));
      }
      const r = missing ? null : await run(dir, [test]);
      const hit = r?.out.match(/× (.+?)(?: \d+ms)?$/m)?.[1];
      if (!r?.failed || !hit) bad++;
      console.log(`${missing ? "TEXT NOT FOUND" : r.failed && hit ? "noticed" : r.failed ? "BROKE, NOT NOTICED" : "NOT NOTICED"}  ${name}${hit ? `  ->  ${test}: ${hit}` : ""}`);
      rmSync(dir, { recursive: true, force: true });
    }
  }));
  console.log(`${list.length - bad} of ${list.length} noticed`);
} finally { rmSync(root, { recursive: true, force: true }); }
process.exit(bad ? 1 : 0);
