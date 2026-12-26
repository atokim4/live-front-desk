//   MODEL_URL=http://127.0.0.1:8080/v1/chat/completions npm run dev
import { serveSite } from "./site.mjs";
const port = Number(process.env.PORT) || 8788;
await serveSite({ port, modelUrl: process.env.MODEL_URL ?? "http://127.0.0.1:8080/v1/chat/completions", callTimeoutMs: process.env.CALL_TIMEOUT_MS ?? 240_000 });
console.log(`http://localhost:${port}`);
