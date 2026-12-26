import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { Browser, createWorld, NOW, say, type State, type World } from "./harness.ts";

let w: World;
let frame: Browser;
let ip = 0;
beforeAll(async () => { w = await createWorld(); });
afterAll(() => w.stop());
beforeEach(() => { w.model.reset(); frame = new Browser(w, `203.0.113.${++ip}`); frame.framed = true; });
const ask = async (b: Browser) => { w.model.will(say("A tune-up is £48.", "price.tuneup")); return b.chat("How much is a tune-up?"); };

it("a chat in a frame gets a cookie that is kept per website; the page's own cookie stays as it was", async () => {
  await ask(frame);
  expect(frame.setCookie).toMatch(/^__Host-desk-frame=.*HttpOnly; Secure; SameSite=None; Partitioned$/);
  expect(((await frame.get("/api/state")) as State).messages).toHaveLength(2);
  const page = new Browser(w, `203.0.113.${++ip}`);
  await ask(page);
  expect(page.setCookie).toMatch(/^__Host-desk=.*SameSite=Lax$/);
});

it("page and frame never pick up each other's cookie", async () => {
  await ask(frame);
  const both = `__Host-desk-frame=${frame.cookie}`;
  const page = new Browser(w, frame.address);
  expect((await page.get("/api/state", { cookie: both })).visitor).toBeNull();
  await ask(page);
  frame.cookie = "";
  expect((await frame.get("/api/state", { cookie: `__Host-desk=${page.cookie}` })).visitor).toBeNull();
});

it("a pass opens the staff page as the same visitor, for two minutes", async () => {
  await ask(frame);
  const { pass } = await frame.post("/api/pass", {});
  const page = new Browser(w, frame.address);
  expect(((await page.post("/api/enter", { pass })) as State).messages).toHaveLength(2);
  expect((await page.get("/api/staff")).chats[0].messages).toHaveLength(2);
  // It is part of a link, so whoever finds it later must not get in with it.
  const second = new Browser(w, frame.address);
  await second.post("/api/enter", { pass });
  expect(second.status).toBe(404);
  expect(second.cookie).toBe("");
  const late = new Browser(w, frame.address);
  frame.now = NOW + 1; // a new pass, not the used one
  late.now = NOW + 2 * 60_000 + 2;
  await late.post("/api/enter", { pass: (await frame.post("/api/pass", {})).pass });
  expect(late.status).toBe(404);
  expect(late.cookie).toBe("");
});

it("a pass is not a session, and neither a session nor an invitation is a pass", async () => {
  const { invite } = await frame.post("/api/staff/open", {});
  const { pass } = await frame.post("/api/pass", {});
  const other = new Browser(w, frame.address);
  other.cookie = pass;
  expect((await other.get("/api/state")).visitor).toBeNull();
  other.cookie = "";
  const forged = `${frame.cookie.split(".")[0]}_zzzzzzzzz.${pass.split(".")[1]}`;
  for (const wrong of [frame.cookie, invite, forged, "", 7]) {
    await other.post("/api/enter", { pass: wrong });
    expect(other.status).toBe(404);
  }
});
