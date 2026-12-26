// Bundles the Worker into one file next to the static pages. Cloudflare Pages takes the folder by drag and drop.
import { writeFileSync } from "node:fs";
import { build } from "esbuild";
const out = await build({ entryPoints: ["src/index.ts"], outfile: "dist/_worker.js", bundle: true, format: "esm", target: "es2023", minify: true, conditions: ["workerd", "worker", "browser"], legalComments: "none", metafile: true });
// Only /api/* runs the Worker; everything else is a static file and costs no request.
writeFileSync("dist/_routes.json", JSON.stringify({ version: 1, include: ["/api/*"], exclude: [] }) + "\n");
const inputs = Object.keys(out.metafile.inputs);
if (inputs.some((f) => f.startsWith("test/") || f.startsWith("sim/"))) throw new Error("test code in the build");
console.log(`dist/_worker.js ${Math.round(Object.values(out.metafile.outputs)[0].bytes / 1024)} KB`);
