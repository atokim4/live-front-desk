import { FRAME_HEADER } from "../src/session.ts";
import type { Shop } from "../src/shop/shop.ts";
import type { Booking, Message } from "../src/store.ts";

export type PublicBooking = Omit<Booking, "id" | "visitorId">;
export interface State {
  visitor: { label: string; role: "owner" | "guest"; mode: "bot" | "human"; endsAt: number } | null;
  shop: Shop; messages: Message[]; bookings: PublicBooking[]; openCards: string[]; model: string;
}
export interface StaffState {
  shop: Shop; version: number; neuronsUsed: number; endsAt: number; invite: string;
  bookings: (PublicBooking & { visitor: string | null })[];
  chats: { id: string; label: string; mode: "bot" | "human"; messages: Message[]; requests: { id: number; kind: "question" | "person"; text: string }[] }[];
}
export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly form = false) { super(message); }
}

/** True on the page that other websites show in a frame. It has its own session. */
export const framed = /^\/embed\b/.test(location.pathname);

export async function api<T>(path: string, body?: unknown): Promise<T> {
  let r: Response;
  const headers: Record<string, string> = framed ? { [FRAME_HEADER]: "1" } : {};
  try {
    r = await fetch(`/api/${path}`, body === undefined
      ? { headers, signal: AbortSignal.timeout(15_000) }
      : { method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
  } catch {
    throw new ApiError("No connection to the shop. Check your internet and try again.", 0);
  }
  const data = (await r.json().catch(() => ({}))) as T & { error?: string; form?: boolean };
  if (!r.ok) throw new ApiError(data.error ?? "Something went wrong on our side. Please try again.", r.status, data.form);
  return data;
}

/**
 * Sends a message and repeats it once if the connection broke. The key makes the repeat harmless.
 * `seen` is the last message on the screen: a yes counts for a ticket only if the visitor had it in front of them.
 */
export async function sendMessage(text: string, seen: number): Promise<State> {
  const body = { text, seen, key: crypto.randomUUID() };
  try {
    return await api<State>("chat", body);
  } catch (err) {
    if (err instanceof ApiError && err.status === 0) return api<State>("chat", body);
    throw err;
  }
}
