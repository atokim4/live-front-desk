// node sim/walk.mjs [folder for pictures]: walks the built pages in Chrome like a visitor, a member of staff and a rider on another website.
// The model is a small script here: this checks the pages and the faults, not the quality of answers.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { chromium } from "playwright-core";
import { serveSite } from "../scripts/site.mjs";

const SITE = "http://localhost:8791", OTHER = "http://127.0.0.1:8792", MODEL = 8793;
const shots = process.argv[2];
if (shots) mkdirSync(shots, { recursive: true });

// ---- a model that follows the visitor's words
const nextDay = (iso) => { const d = new Date(Date.now() + 86_400_000); while (d.getUTCDay() !== iso) d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };
const MONDAY = nextDay(1), WEDNESDAY = nextDay(3);
const model = createServer(async (req, res) => {
  let raw = "";
  for await (const c of req) raw += c;
  const { messages } = JSON.parse(raw);
  const price = /Tune-up: (£\d+)/.exec(messages[0].content)[1]; // what staff wrote last
  const asked = messages.findLast((m) => m.role === "user").content;
  const send = (message, status = 200) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(status === 200 ? { choices: [{ message: { role: "assistant", ...message } }], usage: { prompt_tokens: 2000, completion_tokens: 40 } } : message));
  if (/think about it/.test(asked)) return send({ content: "No problem, take your time.\nFACTS: none" });
  if (/^yes$/.test(asked)) return send({ content: "How can I help you?\nFACTS: none" }); // what the real model said to a late yes
  if (/slow/.test(asked)) return void setTimeout(() => send({ content: "Too late.\nFACTS: none" }), 9_000);
  if (/broken/.test(asked)) return send({ error: "boom" }, 500);
  if (/allowance/.test(asked)) return send({ errors: [{ code: 3036, message: "you have used up your daily free allocation of 10,000 neurons" }] }, 429);
  if (/wait for me/.test(asked)) return void setTimeout(() => send({ content: `A tune-up is ${price}.\nFACTS: price.tuneup` }), 3_000);
  if (/Wednesday/.test(asked)) return send({ content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "propose_booking", arguments: JSON.stringify({ service_id: "tuneup", start: `${WEDNESDAY}T15:30`, name: "Sam Reed" }) } }] });
  return send({ content: `A tune-up is ${price} and takes about an hour.\nFACTS: price.tuneup` });
});
await new Promise((ok) => model.listen(MODEL, "127.0.0.1", ok));
const site = await serveSite({ port: 8791, modelUrl: `http://127.0.0.1:${MODEL}/`, callTimeoutMs: 5_000, quiet: true });
// The other website allows its own style block and our address, nothing else.
const otherPage = readFileSync("examples/other-site/index.html", "utf8").replaceAll("https://spoke-and-lantern.pages.dev", SITE);
const itsStyle = createHash("sha256").update(/<style>([\s\S]*?)<\/style>/.exec(otherPage)[1]).digest("base64");
const other = createServer((_q, res) => res.writeHead(200, {
  "content-type": "text/html", "content-security-policy": `default-src 'none'; script-src ${SITE}; frame-src ${SITE}; style-src 'sha256-${itsStyle}'`,
}).end(otherPage));
await new Promise((ok) => other.listen(8792, "127.0.0.1", ok));

// Third-party cookies off: the frame has to live on its partitioned cookie, as in a careful browser.
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/usr/bin/google-chrome", args: ["--test-third-party-cookie-phaseout"] });
const problems = [];
let done = 0;
/** `expected` is a console error that belongs to the step, such as the browser's own line about a lost connection. */
const watch = (page, who, expected = /^$/) => {
  page.on("console", (m) => { if (m.type() === "error" && !expected.test(m.text())) problems.push(`${who}: ${m.text()}`); });
  page.on("pageerror", (e) => problems.push(`${who}: ${e.message}`));
  return page;
};
const check = async (name, work) => {
  try { await work(); done++; console.log(`ok    ${name}`); } catch (e) { problems.push(`${name}: ${e.message.split("\n").slice(0, 3).join(" | ")}`); console.log(`FAIL  ${name}`); }
};
const is = (what, ok) => { if (!ok) throw new Error(what); };
const open = async (size) => { const ctx = await browser.newContext({ viewport: size, reducedMotion: "reduce" }); ctx.setDefaultTimeout(12_000); return ctx; };
const shot = async (page, name, fullPage = false) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png`, fullPage }); };
/** Accessibility rules a program can check, WCAG 2 A and AA. Run through the debugger, so the page's own policy stays on. */
const AXE = readFileSync("node_modules/axe-core/axe.min.js", "utf8");
const accessible = async (page) => {
  await page.evaluate(AXE);
  const found = await page.evaluate(() => axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] }).then((x) => x.violations.map((v) => `${v.id}: ${v.nodes[0].target}`)));
  is(found.join("; "), found.length === 0);
};
const say = async (page, text) => { await page.getByLabel("Your message").fill(text); await page.getByRole("button", { name: "Send" }).click(); };
const fits = async (page) => is("the page scrolls sideways", await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

const sizes = [[1280, 800], [390, 844]];
const desk = async ([w, h]) => {
  const ctx = await open({ width: w, height: h });
  const page = watch(await ctx.newPage(), `shop ${w}`);
  await check(`${w}: the shop opens and nothing sticks out`, async () => { await page.goto(SITE); await page.getByRole("heading", { level: 1 }).waitFor(); await fits(page); await accessible(page); await shot(page, `shop-${w}`, true); });
  await check(`${w}: a price with its source`, async () => { await page.getByRole("button", { name: "How much is a tune-up?" }).click(); await page.getByText("takes about an hour").waitFor(); await page.getByText("Source: Tune-up").click(); await page.getByText("Tune-up: £48").waitFor(); });
  await check(`${w}: a ticket, confirmed, hangs under the bookings`, async () => {
    await say(page, "Tune-up on Wednesday 15:30, Sam Reed");
    const ticket = page.getByRole("region", { name: "Book this?" });
    await ticket.waitFor(); await accessible(page); await shot(page, `ticket-${w}`);
    is("booked before the yes", (await page.locator(".tickets li").count()) === 0);
    await ticket.getByRole("button", { name: "Confirm booking" }).click();
    await page.getByText("Your booking number is").waitFor();
    is("no ticket below", (await page.locator(".tickets li").count()) === 1);
    is("the booking was not confirmed once", (await page.getByText("This ticket is closed.").count()) === 1);
  });
  await check(`${w}: a yes that comes late shows the same ticket again, the next yes books it`, async () => {
    const own = await open({ width: w, height: h });
    const p = watch(await own.newPage(), `late yes ${w}`);
    await p.goto(SITE);
    await p.getByRole("button", { name: "Book with a form instead" }).click();
    await p.getByLabel("Day").fill(WEDNESDAY);
    await p.locator(".times label", { hasText: "16:00" }).click();
    await p.getByLabel("Name, a made-up one").fill("Robin");
    await p.getByRole("button", { name: "Write the ticket" }).click();
    const tickets = p.getByRole("region", { name: "Book this?" }), button = p.getByRole("button", { name: "Confirm booking" });
    const booked = () => p.locator(".tickets li").count();
    await button.waitFor();
    await say(p, "ok let me think about it");
    await p.getByText("take your time").waitFor();
    is("thinking about it booked or closed the ticket", (await booked()) === 0 && (await button.count()) === 1);
    await say(p, "yes");
    await p.getByText("Your ticket is still open and nothing was changed yet.").waitFor();
    is("a late yes booked", (await booked()) === 0);
    is("not one ticket with one button, shown twice", (await tickets.count()) === 2 && (await button.count()) === 1 && (await p.getByText("Shown again further down.").count()) === 1);
    const [a, b] = (await tickets.locator("dl").allInnerTexts());
    is("another ticket", a === b && /Robin/.test(b));
    await accessible(p); await fits(p); await shot(p, `late-yes-${w}`);
    await say(p, "yes");
    await p.getByText("Your booking number is").waitFor();
    is("not booked once", (await booked()) === 1 && (await p.getByText("This ticket is closed.").count()) === 2 && (await button.count()) === 0);
    await own.close();
  });
  await check(`${w}: moving and cancelling without the assistant`, async () => {
    await page.locator(".tickets").getByRole("button", { name: "Move" }).click();
    await page.getByLabel("Day").fill(WEDNESDAY);
    await page.locator(".times label", { hasText: "16:00" }).click(); // overlaps its own old time
    await accessible(page); await shot(page, `form-${w}`);
    await page.getByRole("button", { name: "Write the ticket" }).click();
    await page.getByRole("button", { name: "Confirm move" }).click();
    await page.getByText("it replaces #").waitFor();
    await page.locator(".tickets").getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("button", { name: "Yes, cancel it" }).click();
    await page.getByText("None yet.").waitFor();
  });
  const staff = watch(await ctx.newPage(), `staff ${w}`);
  await check(`${w}: staff sees it, nothing sticks out`, async () => { await staff.goto(`${SITE}/staff`); await staff.getByRole("heading", { name: "Front desk" }).waitFor(); is("no cancelled booking", (await staff.locator(".cancelled").count()) === 2); await fits(staff); await accessible(staff); await shot(staff, `staff-${w}`, true); });
  await check(`${w}: a changed price is in the next answer, a new closing time in the table`, async () => {
    await staff.getByRole("button", { name: "Shop information" }).click();
    await staff.locator(".service", { hasText: "Tune-up" }).getByLabel("Price").fill("£52");
    await staff.getByLabel("Friday closes").selectOption("16:00");
    await fits(staff); await accessible(staff); await shot(staff, `facts-${w}`, true);
    await staff.getByRole("button", { name: "Save" }).click();
    await staff.getByText("Everything is saved.").waitFor();
    await say(page, "And the price now?");
    await page.getByText("A tune-up is £52").waitFor();
    await page.getByText("09:00 to 16:00").waitFor();
  });
  await check(`${w}: taken over while the model still writes: its answer never shows`, async () => {
    const before = await page.locator(".bubble.bot").count();
    await say(page, "wait for me");
    await staff.getByRole("button", { name: "Chats and bookings" }).click();
    await staff.getByRole("button", { name: "Take over" }).click();
    await staff.getByLabel("Reply to Visitor 1").fill("Hi, Ben here. I will answer this myself.");
    await staff.getByRole("button", { name: "Reply" }).click();
    await page.getByText("Ben here").waitFor({ timeout: 12_000 });
    await page.getByText("A person has this chat now").waitFor();
    await page.waitForTimeout(1_000);
    is("a late answer got through", (await page.locator(".bubble.bot").count()) === before);
    for (const p of [page, staff]) { await accessible(p); is("a message fills the screen", (await p.locator(".bubble.staff").boundingBox()).height < 160); }
    await shot(page, `person-${w}`); await shot(staff, `takeover-${w}`);
    await staff.getByRole("button", { name: "Give it back" }).click();
    await staff.getByRole("button", { name: "Take over" }).waitFor();
  });
  await ctx.close();
};

const fault = async ([word, text]) => {
  const ctx = await open({ width: 390, height: 844 });
  const page = watch(await ctx.newPage(), word);
  await check(`the model is ${word}: said plainly, the form still books`, async () => {
    await page.goto(SITE);
    await say(page, `${word}, please`);
    if (word === "slow") await page.getByText("Still on it").waitFor({ timeout: 4_900 });
    if (word === "slow") await shot(page, "slow-390");
    await page.getByText(text).waitFor({ timeout: 15_000 });
    if (word === "allowance") await shot(page, "no-ai-390");
    await page.getByRole("button", { name: "Open the booking form" }).click();
    await page.getByLabel("Day").fill(MONDAY);
    await page.locator(".times label").last().click();
    await page.getByLabel("Name, a made-up one").fill("Sam Reed");
    await page.getByRole("button", { name: "Write the ticket" }).click();
    await page.getByRole("button", { name: "Confirm booking" }).click();
    await page.getByText("Your booking number is").waitFor();
  });
  await ctx.close();
};

const offline = () => check("the connection drops: one plain line, the text is kept, the next try works", async () => {
  const ctx = await open({ width: 390, height: 844 });
  const page = watch(await ctx.newPage(), "offline", /ERR_INTERNET_DISCONNECTED/);
  await page.goto(SITE);
  await page.getByLabel("Your message").waitFor();
  await ctx.setOffline(true);
  await say(page, "How much is a tune-up?");
  await page.getByRole("alert").getByText("No connection").waitFor();
  is("the text is gone", (await page.getByLabel("Your message").inputValue()) === "How much is a tune-up?");
  await ctx.setOffline(false);
  await page.getByRole("button", { name: "Send" }).click();
  await page.getByText("takes about an hour").waitFor();
  await ctx.close();
});

const elsewhere = ([w, h]) => check(`${w}: on another website, by keyboard, with a strict policy there`, async () => {
  const ctx = await open({ width: w, height: h });
  const page = watch(await ctx.newPage(), `other ${w}`, /favicon/);
  await page.goto(OTHER);
  const button = page.getByRole("button", { name: "Ask the shop" });
  await button.focus(); await page.keyboard.press("Enter");
  const frame = page.frameLocator("iframe");
  await frame.getByLabel("Your message").waitFor();
  await frame.getByLabel("Your message").fill("How much is a tune-up?"); await page.keyboard.press("Enter");
  await frame.getByText("takes about an hour").waitFor();
  await frame.getByRole("button", { name: "Send" }).waitFor();
  is("the frame has no lasting session", (await frame.getByText("keeps no session").count()) === 0);
  await accessible(page.frames()[1]); await accessible(page); await shot(page, `other-site-${w}`);
  await page.reload(); await page.getByRole("button", { name: "Ask the shop" }).click();
  await frame.getByText("takes about an hour").waitFor(); // still there after a reload: the partitioned cookie works
  await frame.getByLabel("Your message").fill("Can I talk to a person?"); await page.keyboard.press("Enter");
  const [staff] = await Promise.all([ctx.waitForEvent("page"), frame.getByRole("button", { name: "Answer as staff" }).click()]);
  watch(staff, "staff from the frame");
  await staff.getByRole("button", { name: "Open it" }).waitFor(); await fits(staff); await accessible(staff); await shot(staff, `ask-${w}`);
  is("opened without asking", (await staff.getByText("Wants a person").count()) === 0);
  await staff.getByRole("button", { name: "Open it" }).click();
  await staff.getByText("Wants a person").waitFor();
  is("the pass stayed in the address", !staff.url().includes("pass"));
  await frame.getByRole("button", { name: "Close" }).click();
  await button.waitFor();
  is("focus is lost", await page.evaluate(() => document.activeElement?.tagName === "FRONT-DESK-CHAT"));
  await ctx.close();
});

const noCookie = () => check("a browser that keeps no cookie in frames is told so", async () => {
  const ctx = await open({ width: 390, height: 844 });
  const page = await ctx.newPage();
  // Asked for from here, so that the browser never sees a cookie. route.fetch would put it into the browser's jar.
  await page.route("**/api/**", async (route) => {
    const q = route.request(), headers = { ...q.headers() };
    delete headers.cookie; delete headers.host; delete headers["content-length"];
    const r = await fetch(q.url(), { method: q.method(), headers, body: q.postData() ?? undefined });
    await route.fulfill({ status: r.status, contentType: "application/json", body: await r.text() });
  });
  await page.goto(OTHER);
  await page.getByRole("button", { name: "Ask the shop" }).click();
  const frame = page.frameLocator("iframe");
  await frame.getByLabel("Your message").fill("How much is a tune-up?"); await page.keyboard.press("Enter");
  await frame.getByText("Open it on its own page").waitFor();
  await ctx.close();
});

const policies = () => check("only the chat can be framed, and unknown addresses are 404", async () => {
  const policy = async (p) => (await fetch(SITE + p)).headers.get("content-security-policy");
  is("/", /frame-ancestors 'none'/.test(await policy("/"))); is("/staff", /frame-ancestors 'none'/.test(await policy("/staff")));
  is("/embed", (await policy("/embed")).match(/frame-ancestors/g).length === 1 && /frame-ancestors \*/.test(await policy("/embed")));
  const lost = await fetch(`${SITE}/nothing`);
  is("404", lost.status === 404 && /frame-ancestors 'none'/.test(lost.headers.get("content-security-policy")));
});

// Every part has its own visitors. Only the used-up allowance counts for the whole site, so it comes last.
await Promise.all([...sizes.map(desk), ...sizes.map(elsewhere), fault(["slow", "took too long"]), fault(["broken", "isn't answering"]), offline(), noCookie(), policies()]);
await fault(["allowance", "used up today's free AI allowance"]);

await browser.close(); await site.stop(); model.close(); model.closeAllConnections(); other.close(); other.closeAllConnections();
console.log(problems.length ? `\n${problems.join("\n")}` : `\n${done} steps, no console errors`);
process.exit(problems.length ? 1 : 0);
