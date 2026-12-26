import { useEffect, useState } from "react";
import { api, framed, type State } from "./api.ts";
import type { ChatProps, FormWish } from "./Chat.tsx";
import { useLive } from "./useLive.ts";

/** Everything the shop page and the framed chat have in common. */
export function useDesk(first: () => Promise<State>, openStaff: () => void) {
  const { state, error, act } = useLive<State>("state", 6_000, (s) => s.visitor !== null);
  const [waiting, setWaiting] = useState<string | null>(null);
  const [form, setForm] = useState<FormWish>(null);
  const [blocked, setBlocked] = useState(false);
  useEffect(() => { void act(first); }, []);
  useEffect(() => { if (error?.form) setForm({}); }, [error]);

  // Older browsers keep no cookie inside a frame. Then every message would start a new chat, so say it and offer the full page.
  const started = !!state?.visitor;
  useEffect(() => {
    if (framed && started) void api<State>("state").then((s) => setBlocked(s.visitor === null), () => {});
  }, [started]);

  const chat: ChatProps | null = state && { state, error, act, waiting, setWaiting, form, setForm, openStaff };
  return { state, error, act, chat, waiting, setForm, blocked };
}
