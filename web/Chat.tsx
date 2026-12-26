import { useEffect, useRef, useState, type FormEvent } from "react";
import type { Message, Offer } from "../src/store.ts";
import { api, sendMessage, type ApiError, type PublicBooking, type State } from "./api.ts";
import { BookingForm } from "./BookingForm.tsx";
import { Wheel } from "./Wheel.tsx";
import { whenText } from "./words.ts";

const TRY = ["How much is a tune-up?", "Do you repair e-bike motors?", "I need a puncture fixed on Monday morning", "Can I talk to a person?"];

export type FormWish = { move?: PublicBooking; service?: string } | null;
export interface ChatProps {
  state: State;
  error: ApiError | null;
  act: (work: () => Promise<State>) => Promise<boolean>;
  waiting: string | null;
  setWaiting: (text: string | null) => void;
  form: FormWish;
  setForm: (wish: FormWish) => void;
  openStaff: () => void;
}

export function Chat({ state, error, act, waiting, setWaiting, form, setForm, openStaff }: ChatProps) {
  const [draft, setDraft] = useState("");
  const log = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLInputElement>(null);
  const human = state.visitor?.mode === "human";

  // A ticket can be shown again further down. The buttons are on the last copy only.
  const newest = new Map(state.messages.flatMap((m) => (m.extra.proposal ? [[m.extra.proposal.id, m.id] as const] : [])));

  // Only the list scrolls. scrollIntoView would move the whole page, or the page around a frame.
  useEffect(() => { if (log.current) log.current.scrollTop = log.current.scrollHeight; }, [state.messages.length, waiting, form]);

  const send = async (text: string) => {
    setDraft("");
    setWaiting(text);
    const ok = await act(() => sendMessage(text, state.messages.at(-1)?.id ?? 0));
    setWaiting(null);
    if (!ok) setDraft(text);
    box.current?.focus({ preventScroll: true });
  };
  const submit = (e: FormEvent) => { e.preventDefault(); if (draft.trim() && waiting === null) void send(draft.trim()); };
  const problem = error && <p className="error" role="alert">{error.message}</p>;

  if (form) {
    return (
      <div className="chat">
        <div className="log">
          {problem}
          <BookingForm key={form.move?.number ?? form.service ?? "new"} shop={state.shop} move={form.move} first={form.service} close={() => setForm(null)}
            submit={async (b) => { if (await act(() => api<State>("form", b))) setForm(null); }} />
        </div>
      </div>
    );
  }
  return (
    <div className="chat">
      <div className="log" ref={log} role="log" aria-live="polite" aria-label="Conversation" tabIndex={0}>
        <div className="bubble bot"><p>Hello, I'm the AI assistant at {state.shop.name}. Ask me about work, prices or times. I can write you a booking ticket too.</p></div>
        {state.messages.length === 0 && waiting === null && <div className="try">{TRY.map((t) => <button key={t} className="plain" onClick={() => void send(t)}>{t}</button>)}</div>}
        {state.messages.map((m) => <Bubble key={m.id} m={m} open={state.openCards} newest={newest} act={act} showForm={() => setForm({})} />)}
        {waiting !== null && (
          <>
            <div className="bubble visitor"><p>{waiting}</p></div>
            {!human && <Thinking />}
          </>
        )}
      </div>
      {human && <p className="handover">A person has this chat now, the assistant stays quiet. <button className="link" onClick={openStaff}>Answer as staff</button></p>}
      {problem}
      <form onSubmit={submit} className="send">
        <input ref={box} aria-label="Your message" value={draft} maxLength={600} autoComplete="off" onChange={(e) => setDraft(e.target.value)} placeholder={human ? "Write to the shop" : "Ask a question or book"} />
        <button disabled={waiting !== null || !draft.trim()}>Send</button>
      </form>
      <button className="link formlink" onClick={() => setForm({})}>Book with a form instead, no AI</button>
    </div>
  );
}

/** Most answers take a second or two. Now and then the free model takes far longer: then say so, and that nobody has to wait for it. */
function Thinking() {
  const [long, setLong] = useState(false);
  useEffect(() => { const t = setTimeout(() => setLong(true), 4_000); return () => clearTimeout(t); }, []);
  return <div className="thinking" role="status"><Wheel spokes={12} turning /> {long ? "Still on it. The AI model is slow at the moment, the booking form below works without it." : "Looking it up"}</div>;
}

function Bubble({ m, open, newest, act, showForm }: { m: Message; open: string[]; newest: Map<string, number>; act: ChatProps["act"]; showForm: () => void }) {
  const card = m.extra.proposal;
  // The ticket shows the same details, so the sentence about them is left out here. Staff still see it.
  const text = card ? m.body.replace(/(^|\n\n)Please check: [^\n]*$/, "") : m.body;
  return (
    <>
      {(text || !card) && (
        <div className={`bubble ${m.role}`}>
          {m.role === "staff" && <b className="who">A person at the shop</b>}
          <p>{text}</p>
          {m.extra.facts && (
            <details>
              <summary>Source: {m.extra.facts.map((f) => f.title).join(", ")}</summary>
              {m.extra.facts.map((f) => <p key={f.id}>{f.text}</p>)}
            </details>
          )}
          {m.extra.form && <button className="plain" onClick={showForm}>Open the booking form</button>}
        </div>
      )}
      {card && <Ticket id={card.id} offer={card.offer} open={open.includes(card.id)} below={newest.get(card.id) !== m.id} act={act} />}
    </>
  );
}

const ASK = { book: ["Book this?", "Confirm booking"], move: ["Move it?", "Confirm move"], cancel: ["Cancel this booking?", "Yes, cancel it"] } as const;

function Ticket({ id, offer: o, open, below, act }: { id: string; offer: Offer; open: boolean; below: boolean; act: ChatProps["act"] }) {
  const [busy, setBusy] = useState(false);
  const go = (path: "confirm" | "drop") => async () => { setBusy(true); await act(() => api<State>(path, { card: id })); setBusy(false); };
  const [title, yes] = ASK[o.kind];
  return (
    <section className={`ticket ${open && !below ? "" : "closed"}`} aria-label={title}>
      <h3>{title}</h3>
      <dl>
        <div><dt>Work</dt><dd>{o.serviceName}</dd></div>
        {o.kind === "move" && <div><dt>From</dt><dd><s>{whenText(o.old!.start)}</s></dd></div>}
        <div><dt>{o.kind === "move" ? "To" : "When"}</dt><dd>{whenText(o.start)}</dd></div>
        <div><dt>Name</dt><dd>{o.name}</dd></div>
        {o.kind !== "cancel" && <div><dt>Price</dt><dd>{o.price}</dd></div>}
      </dl>
      {open && !below
        ? <div className="row"><button disabled={busy} onClick={go("confirm")}>{yes}</button><button disabled={busy} className="plain" onClick={go("drop")}>Leave it</button></div>
        : <p className="done">{open ? "Shown again further down." : "This ticket is closed."}</p>}
    </section>
  );
}
