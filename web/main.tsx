import { createRoot } from "react-dom/client";
import { DAY_NAMES, isoWeekday } from "../src/shop/time.ts";
import type { Weekday } from "../src/shop/shop.ts";
import { api, type State } from "./api.ts";
import { askFirst, fromLink } from "./ask.tsx";
import { Chat } from "./Chat.tsx";
import { useDesk } from "./useDesk.ts";
import { Wheel } from "./Wheel.tsx";
import { lengthText, modelText, todayIn, whenText } from "./words.ts";
import "./style.css";

function App({ invite }: { invite: string | null }) {
  const { state, error, act, chat, waiting, setForm } = useDesk(() => (invite ? api<State>("join", { invite }) : api<State>("state")), () => window.open("/staff", "_blank", "noopener"));
  if (!state || !chat) {
    return (
      <main className="wait">
        <Wheel turning={!error} />
        <p role="status">{error?.message ?? "Opening the shop…"}</p>
        {error && <button onClick={() => void act(() => api<State>("state"))}>Open the shop without the link</button>}
      </main>
    );
  }
  const { shop, bookings } = state;
  const today = isoWeekday(todayIn(shop.timeZone));
  const toCounter = () => document.getElementById("counter")!.scrollIntoView({ block: "start" });
  const place = shop.facts.find((f) => f.id === "address");
  return (
    <>
      <p className="strip">Made-up shop, built as a personal project. Please type no real personal data. Answers come from an open AI model and can be wrong. Your copy of the shop ends after 24 hours.</p>
      <header className="bar">
        <a href="/" className="name"><Wheel spokes={12} />{shop.name}</a>
        <nav aria-label="Main"><a href="#prices">Prices</a><a href="#bookings">Your bookings{bookings.length > 0 && ` (${bookings.length})`}</a><a href="/staff">Staff page</a></nav>
      </header>
      <main>
        <div className="hero">
          <div className="pitch">
            <h1>Ask what it costs. Book it in the same chat.</h1>
            <p>The assistant at the counter answers from this shop's own prices and rules, finds a free time and writes the ticket. Nothing is booked until you confirm it.</p>
            <Wheel turning={waiting !== null} className="big" />
          </div>
          <section id="counter" className="counter" aria-label="Chat with the shop"><Chat {...chat} /></section>
        </div>

        <section id="bookings" className="band">
          <h2>Your bookings</h2>
          {bookings.length === 0 ? <p>None yet. A booking you confirm in the chat hangs here, and you can move or cancel it without the assistant.</p> : (
            <ul className="tickets">
              {bookings.map((b) => (
                <li key={b.number} className="ticket">
                  <h3>#{b.number} {b.serviceName}</h3>
                  <p>{whenText(b.start)}<br />{b.name}, {b.price}</p>
                  <div className="row">
                    <button className="plain" onClick={() => { setForm({ move: b }); toCounter(); }}>Move</button>
                    <button className="plain" onClick={() => { setForm(null); toCounter(); void act(() => api<State>("form", { kind: "cancel", number: b.number })); }}>Cancel</button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <div className="band split">
          <section id="prices">
            <h2>Work and prices</h2>
            <ul className="prices">
              {shop.services.map((s) => (
                <li key={s.id}>
                  <h3>{s.name}</h3><b>{s.price}</b>
                  <p>{lengthText(s.minutes)}. {s.note}</p>
                  <button className="plain" aria-label={`Book ${s.name}`} onClick={() => { setForm({ service: s.id }); toCounter(); }}>Book</button>
                </li>
              ))}
            </ul>
          </section>
          <section>
            <h2>Opening hours</h2>
            <table className="hours"><tbody>
              {DAY_NAMES.map((d, i) => { const h = shop.hours[(i + 1) as Weekday]; return <tr key={d} className={i + 1 === today ? "today" : ""}><th scope="row">{d}{i + 1 === today && ", today"}</th><td>{h ? `${h.open} to ${h.close}` : "Closed"}</td></tr>; })}
            </tbody></table>
            {place && <p>{place.text}</p>}
          </section>
        </div>
      </main>
      <footer>
        <h2>What runs behind the counter</h2>
        <div className="behind">
          <p><b>The model can't write to the calendar.</b> It looks things up and proposes. The server fills in the ticket, and only your click or your yes carries it out.</p>
          <p><b>Two people, one free time: one booking.</b> The database decides it with a unique key per half hour. Invite a second visitor from the staff page and try it.</p>
          <p><b>A price or a time in an answer needs a source.</b> Without one the answer goes back to the model or to a person. That does not prove every sentence, so the source is shown under it.</p>
          <p><b>No AI, still a booking.</b> When the model is slow, down or out of its free daily allowance, the chat says so and the form does the same job.</p>
          <p><b>37 of 40 test chats passed, sent once to this site.</b> A separate AI agent wrote them from the public facts. Nothing was booked wrongly or without a yes. It missed a yes in Spanish, a cancellation in Polish, and passed on one question as a call for a person. Read strictly, four more answers were weak. A few faults found later are fixed, so the score is from the version before. <a href="https://github.com/atokim4/live-front-desk#how-well-it-does">All of it, with the misses</a></p>
        </div>
        <p>Model: {modelText(state.model)}, an open model on Cloudflare Workers AI. You are the staff too: <a href="/staff">open the staff page</a>, change a price and ask again. Built by Sunnatulla E. as a personal project.</p>
      </footer>
    </>
  );
}

askFirst(createRoot(document.getElementById("root")!), fromLink("invite"), "It is an invitation to somebody's copy of this made-up shop.", (invite) => <App invite={invite} />);
