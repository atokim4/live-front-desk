import { createRoot } from "react-dom/client";
import { api, type State } from "./api.ts";
import { Chat } from "./Chat.tsx";
import { useDesk } from "./useDesk.ts";
import { Wheel } from "./Wheel.tsx";
import "./style.css";

/** The frame has its own session. A short-lived pass takes it to the shop's own staff page. */
async function openStaff() {
  // Opened before the request: a window opened after it counts as a pop-up and is blocked.
  const tab = window.open("", "_blank");
  try {
    const { pass } = await api<{ pass: string }>("pass", {});
    const url = `/staff#pass=${pass}`;
    if (tab) { tab.opener = null; tab.location.href = new URL(url, location.href).href; }
  } catch { tab?.close(); }
}
const close = () => window.parent.postMessage({ frontDesk: "close" }, "*");
addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });

function Embed() {
  const { state, error, act, chat, blocked } = useDesk(() => api<State>("state"), () => void openStaff());
  return (
    <div className="embed">
      <header className="bar">
        <span className="name"><Wheel spokes={12} />{state?.shop.name ?? "Front desk"}</span>
        {window.parent !== window && <button className="plain" onClick={close}>Close</button>}
      </header>
      <p className="strip">Demo of a made-up shop. No real personal data please, AI answers can be wrong.</p>
      {blocked && <p className="error" role="alert">This browser keeps no session inside other websites, so the chat can't continue here. <a href="/" target="_blank" rel="noopener">Open it on its own page</a>.</p>}
      {chat ? <Chat {...chat} /> : (
        <main className="wait">
          <Wheel turning={!error} />
          <p role="status">{error?.message ?? "Opening the chat…"}</p>
          {error && <button onClick={() => void act(() => api<State>("state"))}>Try again</button>}
        </main>
      )}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<Embed />);
