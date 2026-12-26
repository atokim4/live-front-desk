import { useEffect, useRef, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import type { Fact, Service, Shop, Weekday } from "../src/shop/shop.ts";
import { DAY_NAMES } from "../src/shop/time.ts";
import { api, type StaffState } from "./api.ts";
import { askFirst, fromLink } from "./ask.tsx";
import { useLive } from "./useLive.ts";
import { Wheel } from "./Wheel.tsx";
import { dayText, lengthText } from "./words.ts";
import "./style.css";

const WHO = { visitor: "Visitor", bot: "Assistant", staff: "You", notice: "Assistant" } as const;
type Act = (path: string, body: unknown) => Promise<boolean>;

const enter = async (pass: string | null): Promise<StaffState> => {
  if (pass) await api("enter", { pass });
  return api<StaffState>("staff/open", {});
};

function Staff({ pass }: { pass: string | null }) {
  const { state: s, error, act: run } = useLive<StaffState>("staff", 5_000, () => true);
  const [tab, setTab] = useState<"desk" | "facts">("desk");
  useEffect(() => { void run(() => enter(pass)); }, [run, pass]);
  const act: Act = (path, body) => run(() => api<StaffState>(`staff/${path}`, body));
  const problem = error && <p className="error" role="alert">{error.message}</p>;
  if (!s) return <main className="wait"><Wheel turning={!error} /><p role="status">{error ? "" : "Opening the staff page…"}</p>{problem}{error && <a href="/">Back to the shop</a>}</main>;
  const waiting = s.chats.reduce((n, c) => n + c.requests.length, 0);
  return (
    <div className="backroom">
      <p className="strip">Demo view of a made-up shop. You only see your own copy, which ends {new Date(s.endsAt).toLocaleString("en-GB", { weekday: "long", hour: "2-digit", minute: "2-digit" })}, your time.</p>
      <header className="bar">
        <a href="/" className="name"><Wheel spokes={12} />{s.shop.name}</a>
        <nav aria-label="Staff">
          <button aria-current={tab === "desk" ? "page" : undefined} onClick={() => setTab("desk")}>Chats and bookings{waiting > 0 && ` (${waiting} waiting)`}</button>
          <button aria-current={tab === "facts" ? "page" : undefined} onClick={() => setTab("facts")}>Shop information</button>
          <a href="/">Back to the shop</a>
        </nav>
      </header>
      <main>
        <h1>{tab === "desk" ? "Front desk" : "What the assistant knows"}</h1>
        {problem}
        {tab === "desk" ? <div className="deskgrid"><Chats s={s} act={act} /><Bookings s={s} /></div> : <Facts key={s.version} shop={s.shop} save={(edit) => act("shop", { version: s.version, ...edit })} />}
      </main>
      <footer><p>AI used today by everybody on this site: {s.neuronsUsed.toLocaleString("en-GB")} of 10,000 free neurons. The assistant stops shortly before that and the form takes over.</p></footer>
    </div>
  );
}

function Chats({ s, act }: { s: StaffState; act: Act }) {
  const [chosen, setChosen] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const log = useRef<HTMLDivElement>(null);
  const chat = s.chats.find((c) => c.id === chosen) ?? s.chats.find((c) => c.requests.length > 0) ?? s.chats[0]!;
  useEffect(() => { if (log.current) log.current.scrollTop = log.current.scrollHeight; }, [chat.id, chat.messages.length]);
  const reply = async (e: FormEvent) => {
    e.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    setChosen(chat.id);
    if (await act("reply", { visitor: chat.id, text, key: crypto.randomUUID() })) setText("");
    setBusy(false);
  };
  const human = chat.mode === "human";
  return (
    <section aria-label="Chats" className="chats">
      <ul className="people">
        {s.chats.map((c) => (
          <li key={c.id}><button aria-pressed={c.id === chat.id} onClick={() => setChosen(c.id)}>
            <b>{c.label}</b>
            <span>{c.requests.length > 0 ? `${c.requests.length} waiting` : c.mode === "human" ? "with you" : c.messages.length === 0 ? "nothing yet" : "with the assistant"}</span>
          </button></li>
        ))}
        <li><a href={`/#invite=${s.invite}`}>Invite a second visitor</a><small>Open this link in a private window and go for the same free time.</small></li>
      </ul>
      <div className="chat">
        <div className="modebar">
          <p>{human ? "You have this chat. The assistant stays quiet." : "The assistant answers this chat."}</p>
          <button className={human ? "plain" : ""} onClick={() => { setChosen(chat.id); void act("mode", { visitor: chat.id, mode: human ? "bot" : "human" }); }}>{human ? "Give it back to the assistant" : "Take over"}</button>
        </div>
        {chat.requests.length > 0 && <ul className="requests">{chat.requests.map((r) => <li key={r.id}><b>{r.kind === "person" ? "Wants a person" : "Question the assistant could not answer"}</b> {r.text}</li>)}</ul>}
        <div className="log" ref={log} role="log" aria-label={`Conversation with ${chat.label}`} tabIndex={0}>
          {chat.messages.length === 0 && <p className="empty">Nothing here yet. <a href="/">Ask something in the shop</a> and it shows up here.</p>}
          {chat.messages.map((m) => <div key={m.id} className={`bubble ${m.role}`}><b className="who">{WHO[m.role]}</b><p>{m.body}</p></div>)}
        </div>
        <form onSubmit={reply} className="send">
          <input aria-label={`Reply to ${chat.label}`} placeholder={`Reply to ${chat.label}`} value={text} maxLength={1000} autoComplete="off" onChange={(e) => setText(e.target.value)} />
          <button disabled={busy || !text.trim()}>Reply</button>
        </form>
      </div>
    </section>
  );
}

function Bookings({ s }: { s: StaffState }) {
  const days = [...new Set(s.bookings.map((b) => b.start.slice(0, 10)))];
  return (
    <section aria-label="Bookings" className="days">
      <h2>Bookings</h2>
      {days.length === 0 && <p className="empty">The calendar is empty.</p>}
      {days.map((d) => (
        <div key={d}>
          <h3>{dayText(d)}</h3>
          <ul>
            {s.bookings.filter((b) => b.start.startsWith(d)).map((b) => (
              <li key={b.number} className={b.status}>
                <span className="time">{b.start.slice(11, 16)}<br /><small>{b.end.slice(11, 16)}</small></span>
                <span><b>{b.serviceName}</b><br />{b.name}, #{b.number}{b.status === "cancelled" && ", cancelled"}</span>
                {b.visitor && <small className="from">{b.visitor}</small>}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </section>
  );
}

const HALF_HOURS = Array.from({ length: 48 }, (_, i) => `${String(i >> 1).padStart(2, "0")}:${i % 2 ? "30" : "00"}`);

function Facts({ shop, save }: { shop: Shop; save: (edit: Pick<Shop, "services" | "facts" | "hours">) => Promise<boolean> }) {
  const [services, setServices] = useState(shop.services);
  const [facts, setFacts] = useState(shop.facts);
  const [hours, setHours] = useState(shop.hours);
  const [busy, setBusy] = useState(false);
  const changed = JSON.stringify([services, facts, hours]) !== JSON.stringify([shop.services, shop.facts, shop.hours]);
  const service = (i: number, edit: Partial<Service>) => setServices(services.with(i, { ...services[i]!, ...edit }));
  const fact = (i: number, edit: Partial<Fact>) => setFacts(facts.with(i, { ...facts[i]!, ...edit }));
  const day = (d: Weekday, h: { open: string; close: string } | undefined) => {
    const next = { ...hours };
    if (h) next[d] = h; else delete next[d];
    // The same order as the shop has, so that undoing a change counts as no change.
    setHours(Object.fromEntries(Object.entries(next).sort()));
  };
  const add = () => { let n = 1; while (facts.some((f) => f.id === `own${n}`)) n++; setFacts([...facts, { id: `own${n}`, title: "", text: "" }]); };
  return (
    <form className="facts" onSubmit={(e) => { e.preventDefault(); setBusy(true); void save({ services, facts, hours }).then(() => setBusy(false)); }}>
      <p className="lead">Change something, save, and ask about it in the chat. The next answer uses the new text. Anything that isn't here goes to a person.</p>
      <div className="factgrid">
        <fieldset>
          <legend>Prices</legend>
          {services.map((x, i) => (
            <div key={x.id} className="service">
              <b>{x.name}</b><small>{lengthText(x.minutes)}</small>
              <label>Price<input value={x.price} maxLength={40} required onChange={(e) => service(i, { price: e.target.value })} /></label>
              <label>Note<input value={x.note} maxLength={200} onChange={(e) => service(i, { note: e.target.value })} /></label>
            </div>
          ))}
        </fieldset>
        <fieldset>
          <legend>Opening hours</legend>
          {DAY_NAMES.map((name, i) => {
            const d = (i + 1) as Weekday, h = hours[d];
            return (
              <div key={name} className="day">
                <label className="check"><input type="checkbox" checked={!!h} onChange={(e) => day(d, e.target.checked ? { open: "09:00", close: "17:00" } : undefined)} />{name}</label>
                {h ? (["open", "close"] as const).map((k) => <select key={k} aria-label={`${name} ${k === "open" ? "opens" : "closes"}`} value={h[k]} onChange={(e) => day(d, { ...h, [k]: e.target.value })}>{HALF_HOURS.map((t) => <option key={t}>{t}</option>)}</select>) : <span>Closed</span>}
              </div>
            );
          })}
        </fieldset>
        <fieldset className="wide">
          <legend>Everything else</legend>
          {facts.map((x, i) => (
            <div key={x.id} className="fact">
              <label>About<input value={x.title} maxLength={60} required onChange={(e) => fact(i, { title: e.target.value })} /></label>
              <label>What the assistant may say<textarea value={x.text} maxLength={300} required rows={2} onChange={(e) => fact(i, { text: e.target.value })} /></label>
              <button type="button" className="link" aria-label={`Remove ${x.title || "this entry"}`} onClick={() => setFacts(facts.filter((_, j) => j !== i))}>Remove</button>
            </div>
          ))}
          {facts.length < 20 && <button type="button" className="plain" onClick={add}>Add an entry</button>}
        </fieldset>
      </div>
      <div className="savebar"><button disabled={!changed || busy}>{busy ? "Saving…" : "Save"}</button><p role="status">{changed ? "Not saved yet." : "Everything is saved."}</p></div>
    </form>
  );
}

askFirst(createRoot(document.getElementById("root")!), fromLink("pass"), "If you have just pressed \u201cAnswer as staff\u201d in the chat, it is your own chat: open it.", (pass) => <Staff pass={pass} />);
