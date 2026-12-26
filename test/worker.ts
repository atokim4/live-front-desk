/**
 * The same app with two things swapped: the model is an HTTP address (a scripted one in tests, a local llama.cpp server in
 * development) and the clock can be set per request. This file never goes into the build.
 */
import { createApp, type Env } from "../src/app.ts";

interface TestEnv extends Env { MODEL_URL: string; CALL_TIMEOUT_MS?: string; SECOND_TRY_MS?: string }

const make = (timeout: number, secondTryMs: number) => createApp<TestEnv>({
  run: (env) => async (model, body) => {
    const r = await fetch(env.MODEL_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model, ...body }) });
    const text = await r.text();
    if (!r.ok) throw new Error(text);
    return JSON.parse(text);
  },
  now: (request) => Number(request.headers.get("x-test-now")) || Date.now(),
  callTimeoutMs: timeout,
  secondTryMs,
  turnBudgetMs: timeout * 1.5,
});
/** Counts trips to the database: each costs CPU time on the hosted plan, so a test holds the number down. */
function counted(db: D1Database): { db: D1Database; trips: () => number } {
  let n = 0;
  const watch = (s: D1PreparedStatement): D1PreparedStatement => {
    for (const how of ["first", "all", "run"] as const) { const real = (s[how] as Function).bind(s); Object.assign(s, { [how]: (...a: unknown[]) => { n++; return real(...a); } }); }
    const bind = s.bind.bind(s);
    return Object.assign(s, { bind: (...a: unknown[]) => watch(bind(...a)) });
  };
  return { trips: () => n, db: { prepare: (sql: string) => watch(db.prepare(sql)), batch: (list: D1PreparedStatement[]) => { n++; return db.batch(list); } } as unknown as D1Database };
}
let app: ReturnType<typeof make> | null = null;
export default {
  fetch: async (request: Request, env: TestEnv, ctx: ExecutionContext) => {
    app ??= make(Number(env.CALL_TIMEOUT_MS) || 20_000, Number(env.SECOND_TRY_MS) || 600_000);
    const { db, trips } = counted(env.DB);
    const r = await app.fetch(request, { ...env, DB: db }, ctx);
    const out = new Response(r.body, r);
    out.headers.set("x-db-trips", String(trips()));
    return out;
  },
};
