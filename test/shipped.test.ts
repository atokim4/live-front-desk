import { existsSync, readFileSync } from "node:fs";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { afterAll, beforeAll, expect, it } from "vitest";
import { Browser, bundle, last, type World } from "./harness.ts";

/** The file that is uploaded, with an `AI` binding that behaves like Cloudflare's: a `run` method, errors that are thrown. */
const AI = `import { WorkerEntrypoint } from "cloudflare:workers";
export default class extends WorkerEntrypoint {
  async run(model, body) {
    const text = body.messages.at(-1).content;
    if (text.includes("quota")) throw new Error("3036: you have used up your daily free allocation of 10,000 neurons");
    return { choices: [{ message: { role: "assistant", content: "A tune-up is £48.\\nFACTS: price.tuneup" } }], usage: { prompt_tokens: 2000, completion_tokens: 20 } };
  }
}`;
let mf: Miniflare;
let visitor: Browser;
beforeAll(async () => {
  const script = existsSync("dist/_worker.js") ? readFileSync("dist/_worker.js", "utf8") : await bundle("src/index.ts");
  const common = { modules: true, compatibilityDate: "2026-12-01" } as const;
  mf = new Miniflare(convertV4MiniflareOptions({ workers: [
    { name: "desk", script, ...common, d1Databases: { DB: "shipped" }, serviceBindings: { AI: "ai" } },
    { name: "ai", script: AI, ...common },
  ] }));
  visitor = new Browser({ mf } as World);
  visitor.now = Date.now();
});
afterAll(() => mf.dispose());

it("sets itself up on an empty database, answers and books", async () => {
  expect((await visitor.get("/api/state")).visitor).toBeNull();
  expect(last(await visitor.chat("How much is a tune-up?"))).toMatchObject({ role: "bot", body: "A tune-up is £48.", extra: { facts: [{ id: "price.tuneup" }] } });
  let card = "";
  for (let i = 1; !card && i < 8; i++) {
    const date = new Date(Date.now() + i * 86_400_000).toISOString().slice(0, 10);
    const { times } = await visitor.get(`/api/times?service=puncture&date=${date}`);
    if (times.length) card = await visitor.card("puncture", `${date}T${times[0]}`);
  }
  expect((await visitor.confirm(card)).bookings).toHaveLength(1);
});
it("says it when the free allowance is used up", async () => {
  expect(last(await visitor.chat("quota?"))).toMatchObject({ role: "notice", extra: { reason: "quota", form: true } });
});
it("has no way to set the clock from outside", async () => {
  const other = new Browser({ mf } as World);
  other.now = Date.parse("2031-01-01");
  const s = await other.post("/api/staff/open", {});
  expect(s.endsAt).toBeLessThan(Date.now() + 86_400_000 + 5_000);
});
