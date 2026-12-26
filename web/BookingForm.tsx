import { useEffect, useState, type FormEvent } from "react";
import { MAX_DAYS_AHEAD, type Shop } from "../src/shop/shop.ts";
import { addDays } from "../src/shop/time.ts";
import { api, type PublicBooking } from "./api.ts";
import { lengthText, todayIn, whenText } from "./words.ts";

export type FormBody = { kind: "book"; service: string; start: string; name: string } | { kind: "move"; number: number; start: string };

/** Books or moves without the assistant: same rules, same ticket to confirm. */
export function BookingForm({ shop, move, first, submit, close }: { shop: Shop; move?: PublicBooking; first?: string; submit: (b: FormBody) => Promise<unknown>; close: () => void }) {
  const today = todayIn(shop.timeZone);
  const [service, setService] = useState(move?.serviceId ?? first ?? shop.services[0]!.id);
  const [date, setDate] = useState("");
  const [start, setStart] = useState("");
  const [name, setName] = useState("");
  const [free, setFree] = useState<{ times: string[]; problem: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setStart(""); setFree(null);
    if (!date) return;
    let current = true;
    api<{ times: string[]; problem: string | null }>(`times?service=${service}&date=${date}${move ? `&move=${move.number}` : ""}`)
      .then((r) => { if (current) setFree(r); }, (e: Error) => { if (current) setFree({ times: [], problem: e.message }); });
    return () => { current = false; };
  }, [service, date, move]);
  const send = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    await submit(move ? { kind: "move", number: move.number, start: `${date}T${start}` } : { kind: "book", service, start: `${date}T${start}`, name });
    setBusy(false);
  };
  return (
    <form onSubmit={send} className="booking" aria-label={move ? `Move booking ${move.number}` : "Book without the assistant"}>
      <h3>{move ? `Move booking #${move.number}` : "Book without the assistant"}</h3>
      {move ? <p>{move.serviceName}, now {whenText(move.start)}.</p> : (
        <label>Work
          <select value={service} onChange={(e) => setService(e.target.value)}>{shop.services.map((s) => <option key={s.id} value={s.id}>{s.name}, {s.price}, {lengthText(s.minutes)}</option>)}</select>
        </label>
      )}
      <label>Day<input type="date" required min={today} max={addDays(today, MAX_DAYS_AHEAD)} value={date} onChange={(e) => setDate(e.target.value)} /></label>
      <fieldset className="times" disabled={busy}>
        <legend>Time</legend>
        <div role="status">
          {!date ? "Pick a day to see what is free." : !free ? "Looking…" : free.times.length === 0 ? free.problem ?? "Nothing is free that day. Try another one." : ""}
        </div>
        {free?.times.map((t) => <label key={t}><input type="radio" name="time" value={t} checked={start === t} onChange={() => setStart(t)} required /><span>{t}</span></label>)}
      </fieldset>
      {!move && <label>Name, a made-up one<input required minLength={2} maxLength={60} autoComplete="off" value={name} onChange={(e) => setName(e.target.value)} /></label>}
      <div className="row">
        <button disabled={busy || !start || (!move && name.trim().length < 2)}>{busy ? "Checking…" : "Write the ticket"}</button>
        <button type="button" className="plain" onClick={close}>Back to the chat</button>
      </div>
    </form>
  );
}
