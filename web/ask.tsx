import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import { Wheel } from "./Wheel.tsx";

/** A token from the address, taken out of it so that a reload or a copied address doesn't carry it. */
export function fromLink(name: string): string | null {
  const token = new URLSearchParams(location.hash.slice(1)).get(name);
  if (token) history.replaceState(null, "", location.pathname);
  return token;
}

/**
 * A link can lead into somebody else's shop, and that person reads the chats in it. Any website can send a visitor here, so
 * nothing is opened before a click. Shows `page` afterwards, with the token or without it.
 */
export function askFirst(root: Root, token: string | null, why: string, page: (token: string | null) => ReactNode): void {
  if (!token) return root.render(page(null));
  root.render(
    <main className="wait ask">
      <Wheel turning={false} />
      <h1>Open the shop from this link?</h1>
      <p>{why} Whoever made the link can read what is written there, and the chat you have open on this page is replaced.</p>
      <button onClick={() => root.render(page(token))}>Open it</button>
      <button className="plain" onClick={() => root.render(page(null))}>No, stay in my own</button>
    </main>,
  );
}
