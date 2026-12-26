/* The front desk on any website: <script src="https://ADDRESS/embed.js" async></script>
   It adds one button and, on the first click, one frame. It reads nothing from the page it is on. */
(() => {
  const home = document.currentScript && new URL(document.currentScript.src).origin;
  if (!home || document.querySelector("front-desk-chat")) return;
  const start = () => {
    const host = document.createElement("front-desk-chat");
    const root = host.attachShadow({ mode: "open" });
    // A constructed sheet also works on sites that forbid inline styles.
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`
      button, iframe { position: fixed; z-index: 2147483000; right: 20px; box-shadow: 0 10px 30px -10px rgb(16 35 63 / .55); }
      button { bottom: 20px; font: 700 17px/1.2 system-ui, sans-serif; color: #10233f; background: #ff7a2e; border: 0; border-radius: 8px; padding: 15px 22px; cursor: pointer; }
      button:hover { background: #ff9354; } button:focus-visible { outline: 3px solid #10233f; outline-offset: 3px; }
      iframe { bottom: 84px; width: 400px; max-width: calc(100vw - 40px); height: min(640px, calc(100dvh - 104px)); border: 0; border-radius: 10px; background: #fff; color-scheme: light; }
      [hidden] { display: none; }
      @media (max-width: 520px), (max-height: 480px) { iframe { inset: 0; width: 100%; max-width: none; height: 100dvh; border-radius: 0; } }`);
    root.adoptedStyleSheets = [sheet];
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = "Ask the shop";
    let frame = null;
    const show = (open) => {
      if (open && !frame) {
        frame = document.createElement("iframe");
        frame.src = `${home}/embed`;
        frame.title = "Chat with the shop";
        frame.addEventListener("load", () => { if (!frame.hidden) frame.focus(); });
        root.append(frame);
      }
      if (!frame) return;
      frame.hidden = !open;
      button.textContent = open ? "Close the chat" : "Ask the shop";
      button.setAttribute("aria-expanded", String(open));
      if (open) frame.focus(); else button.focus();
    };
    button.setAttribute("aria-expanded", "false");
    button.addEventListener("click", () => show(!frame || frame.hidden));
    addEventListener("keydown", (e) => { if (e.key === "Escape" && frame && !frame.hidden) show(false); });
    addEventListener("message", (e) => { if (frame && e.source === frame.contentWindow && e.origin === home && e.data?.frontDesk === "close") show(false); });
    root.append(button);
    document.body.append(host);
  };
  if (document.body) start(); else addEventListener("DOMContentLoaded", start);
})();
