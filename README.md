# live-front-desk

A website chat for a made-up bike repair shop. It answers from the shop's own facts, proposes bookings, moves and cancellations
that the visitor confirms, and hands the chat to a person. A staff page shows bookings and open questions, and lets staff take over
a chat or change a fact. Personal project, sample data only.

**Try it: https://spoke-and-lantern.pages.dev** (staff page: `/staff`), or the same chat on another website: https://sunday-loop.pages.dev

It runs as one `_worker.js` on Cloudflare Pages with D1 and an open model on Workers AI (`gemma-4-26b-a4b-it`), all inside the free plan.

![The shop page: a price with its source, and a booking ticket waiting for the visitor's confirmation](images/ticket.png)

*From the browser test, where the model is a script. The live site uses the real one.*

## How well it does

40 chats, 65 messages, sent once to the live site on 26 December 2026. A separate AI agent wrote them from the shop's public facts, without
seeing the code or the prompt, and the file was frozen before the run. Each chat is judged by what is in the shop afterwards and by a
few words the last answer must hold.

**37 of 40 passed the script.** No wrong booking, none without a confirmation, nothing shown from another visitor's booking.
Half of the answers came within 1.7 seconds, the slowest took 8.1.

The three misses:
- A Spanish "sí, confirmo" was not taken as a yes. The ticket was shown again and nothing was booked. A typed yes was understood in
  English, German and Russian; the button worked in any language.
- A Polish request to cancel was answered with "do you want to cancel?" and no ticket to confirm.
- "Find out if you have this tyre" reached the shop as "wants a person" instead of as a question.

Reading the 37 by hand, four more answers were weak:
- Two people asked for a total ("what am I looking at all in?") and got the single prices. The check on amounts refuses a sum the model worked out.
- "Actually no, don't" after a cancel ticket kept the booking, but the reply offered to move it.
- Somebody who asked to move a friend's booking was told to give the name on it. A name would not have unlocked it, so that was wrong to say.

Counted strictly that makes 33 of 40. One run of 40 chats is a small sample. Everything said is in `eval/results/gate.json`, the chats and
expectations are in `eval/gate.json`. An earlier practice set of 14 found faults that were fixed before this run.

After the run a review of the code found more, and they are fixed now: a typed "ok, let me think about it" counted as a yes, a link could open
somebody else's shop without asking, and one address could use up the day's AI allowance. None of the 40 chats had touched them. The typed yes
now knows Spanish, French and Polish too. The 40 chats were not sent again, so the score belongs to the version before these fixes.

## How it is put together

| | |
|---|---|
| `src/desk.ts` | one visitor message, one confirmation, the form without AI |
| `src/agent/` | prompt, tools, the model loop, and `ground.ts`, which checks an answer against its facts |
| `src/store.ts`, `src/schema.ts` | everything that touches D1 |
| `src/app.ts` | routes, session cookie, limits |
| `web/` | the shop, the staff page and the chat for other websites (React) |
| `public/embed.js` | the one script tag that puts the chat on another website |

- **Double bookings are decided by a unique key.** D1 has no row locks, so reading "is it free?" before writing is not enough. Each
  half hour is a row that can exist once per shop, and the booking, its half hours and a moved booking's release are one batch.
- **The model can't write.** Its tools look things up or put a card in front of the visitor. The booking is made from the stored card
  when the visitor confirms it.
- **Amounts, times and numbers in an answer need a source.** One that is in no fact or tool result is sent back to the model, up to twice, then replaced by
  the shop's own words, passed to staff, or answered with the form. This does not prove that a sentence is true.
- **Offered times are read again on every message.** A visitor picks a time one message after seeing it, and by then somebody else may have it.
  The chat remembers which days the model looked up, never the times, and reads those days from the calendar when the next message arrives.
  A lookup for Tuesday backs nothing said about Wednesday or about another service, and opening hours never count as free times.
- **A late answer is dropped.** Every message, takeover and reply of staff raises a counter; an answer is stored only if the counter
  hasn't moved. A price edited while the model is writing shows in the next answer, and a ticket with the old price is refused.
- **A typed yes has to be nothing else.** Every word must be a yes or a courtesy. "Ok, let me think about it" goes to the model.
  And it only counts right under a ticket that is on the screen: a yes that comes later may be about something else, so the same ticket is shown again and
  the next yes, or the button, books it.
- **A link never opens somebody else's shop by itself.** The page asks first, because whoever made the link can read that chat. The link from
  the frame to the staff page works once.
- **Everything has a daily limit**, counted before the model is asked: messages per visitor and address, AI use per address and for the site,
  new shops per address and for the site. An IPv6 network counts as one address. Many addresses together can still use up the site's day.
- **On another website the chat has its own session.** The frame gets a partitioned cookie with its own name, so it works with third-party
  cookies switched off and never mixes with the shop's own page. A browser too old for that is told to open the chat on its own page.
  A link valid for two minutes, once, takes the visitor from the frame to the staff page.
- **No AI, still a booking.** If the free allowance is used up or the model is down, the chat says so and the form does the same job.

The API returns why an answer was sent back to the model (`why`, `calls`), so that a test run can be explained. A real shop would leave that out.

## Run it

    npm ci
    npm run check      # types, tests, build
    npm run walk       # the built pages in Chrome, 1280 and 390 px: booking, takeover, faults, another website, axe
    npm run race       # 200 simulated rushes for the same times, about a minute
    MODEL_URL=http://127.0.0.1:8080/v1/chat/completions npm run dev    # any server with the OpenAI chat format

`npm run race` compares this way of booking with read-then-write on the same local database (`sim/results/race.json`):
of 200 rushes with 3,744 requests, read-then-write went wrong in 171 and this one in none. The first number changes a little from run to run. `node sim/mutants.mjs` takes out one
protection at a time and expects a named test to fail.

## Put it online

No access token and no card: `npm run build`, then in the Cloudflare dashboard create a D1 database and a Pages project by uploading `dist`.
Under Settings > Bindings add the database as `DB` and Workers AI as `AI`, set the compatibility date to 2026-12-01 or later, and upload `dist` once
more, because bindings only count from the next deployment. The Worker makes its tables and its signing secret on the first request.

Optional variables: `MODEL` (`@cf/google/gemma-4-26b-a4b-it` or `@cf/zai-org/glm-4.7-flash`), `DAILY_NEURONS` (default 9000, the free limit is 10,000 a
day), `LOG_TURNS` (`1` writes a log line for every turn). `node sim/steady.mjs ADDRESS` sends about 130 requests without a model call and counts failures.

## On another website

    <script src="https://ADDRESS/embed.js" async></script>

It adds a button and, on the first click, a frame. It reads nothing from the page. A site with its own content policy has to allow the
address in `script-src` and `frame-src`. The demo may be framed by anyone; a real shop lists its own sites in `public/_headers`.
`examples/other-site/` is a page to try it with.

Code: MIT. Typeface: Archivo, SIL Open Font License 1.1.
