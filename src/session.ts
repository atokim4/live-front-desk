/**
 * The session is a signed cookie holding a visitor id and nothing else. Who a request belongs to is read from it and from
 * the database, never from a field the page or the model sends.
 */
export const COOKIE = "__Host-desk";
/**
 * Inside a frame on another website the browser only keeps a cookie that is marked for it, and keeps a separate one per website
 * (Partitioned). It has its own name, so the shop's own page never picks it up.
 */
export const FRAME_COOKIE = "__Host-desk-frame";
export const FRAME_HEADER = "x-desk-frame";
const encoder = new TextEncoder();

const b64 = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

const keyOf = (secret: string) => crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);

/** `purpose` keeps the kinds of token apart: an invite can never be used as a session. */
export async function sign(secret: string, purpose: string, value: string): Promise<string> {
  return `${value}.${b64(await crypto.subtle.sign("HMAC", await keyOf(secret), encoder.encode(`${purpose}:${value}`)))}`;
}

export async function verify(secret: string, purpose: string, token: string | undefined): Promise<string | null> {
  const m = /^([\w-]{1,64})\.([\w-]{43})$/.exec(token ?? "");
  if (!m) return null;
  try {
    const good = await crypto.subtle.verify("HMAC", await keyOf(secret), unb64(m[2]!), encoder.encode(`${purpose}:${m[1]}`));
    return good ? m[1]! : null;
  } catch {
    return null;
  }
}

const PASS_MS = 2 * 60_000;
/** Carries the session of a frame to the shop's own staff page. It is part of a link, so it is short-lived and no session itself. */
export const signPass = (secret: string, visitorId: string, now: number) => sign(secret, "pass", `${visitorId}_${(now + PASS_MS).toString(36)}`);
export async function verifyPass(secret: string, token: string, now: number): Promise<{ visitorId: string; until: number } | null> {
  const [id, end] = (await verify(secret, "pass", token))?.split("_") ?? [];
  const until = parseInt(end ?? "", 36);
  return id && until > now ? { visitorId: id, until } : null;
}

/** One household usually gets a whole IPv6 network, so its first half counts as one address. */
export function network(address: string): string {
  if (!address.includes(":")) return address;
  const [head = "", tail] = address.toLowerCase().split("::");
  const left = head.split(":").filter(Boolean), right = (tail ?? "").split(":").filter(Boolean);
  const groups = tail === undefined ? left : [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right];
  return groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":");
}

/** The address is only needed for counting: keep a daily hash, never the address. */
export async function addressTag(secret: string, day: string, address: string): Promise<string> {
  return b64(await crypto.subtle.sign("HMAC", await keyOf(secret), encoder.encode(`ip:${day}:${network(address)}`))).slice(0, 22);
}
