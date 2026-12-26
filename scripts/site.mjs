// The whole site on this machine, the way Cloudflare Pages serves it: static pages from dist/ with the rules in _headers, the Worker in
// workerd, a local D1. The model is any HTTP server with the OpenAI chat format.
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { build } from "esbuild";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".txt": "text/plain" };

/** Only what our file uses: a star at the end, exact paths, "! Name" to take a header off again. */
export function headersFor(rules, path) {
  const out = {};
  let on = false;
  for (const line of rules.split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    if (!/^\s/.test(line)) { on = line.endsWith("*") ? path.startsWith(line.slice(0, -1)) : path === line.trim(); continue; }
    if (!on) continue;
    const text = line.trim();
    if (text.startsWith("! ")) { delete out[text.slice(2).toLowerCase()]; continue; }
    const at = text.indexOf(":"), name = text.slice(0, at).toLowerCase(), value = text.slice(at + 1).trim();
    out[name] = out[name] ? `${out[name]}, ${value}` : value;
  }
  return out;
}

export async function serveSite({ port, modelUrl, callTimeoutMs, quiet = false }) {
  const out = await build({ entryPoints: ["test/worker.ts"], bundle: true, format: "esm", target: "es2023", write: false, conditions: ["workerd", "worker", "browser"] });
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script: out.outputFiles[0].text, compatibilityDate: "2026-12-01", d1Databases: { DB: "desk" },
    bindings: { MODEL_URL: modelUrl, CALL_TIMEOUT_MS: String(callTimeoutMs) }, ...(quiet ? { handleStructuredLogs: () => {} } : {}),
  }));
  await mf.ready;
  const rules = readFileSync("dist/_headers", "utf8");
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, `http://localhost:${port}`);
    if (url.pathname.startsWith("/api/")) {
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const r = await mf.dispatchFetch(url, { method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined });
      res.writeHead(r.status, Object.fromEntries(r.headers)).end(Buffer.from(await r.arrayBuffer()));
      return;
    }
    const path = normalize(url.pathname).replace(/\/$/, "/index.html");
    const found = [path, `${path}.html`].map((p) => join("dist", p)).find((p) => existsSync(p) && extname(p) && !/_worker\.js|_headers|_routes/.test(p));
    const file = found ?? "dist/404.html";
    res.writeHead(found ? 200 : 404, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", ...headersFor(rules, url.pathname) }).end(readFileSync(file));
  });
  await new Promise((ok) => server.listen(port, "127.0.0.1", ok));
  return { mf, stop: async () => { server.closeAllConnections(); server.close(); await mf.dispose(); } };
}
