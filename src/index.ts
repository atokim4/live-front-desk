import { createApp, type Env } from "./app.ts";
import { warmUp } from "./warm.ts";

interface CloudEnv extends Env { AI: { run: (model: string, body: Record<string, unknown>) => Promise<unknown> } }

const app = createApp<CloudEnv>({
  run: (env) => (model, body) => env.AI.run(model, body),
  now: () => Date.now(),
});
await warmUp();
app.router.match("POST", "/api/chat"); // the router builds its tables on the first question
export default app;
