/** The one place that knows what a chat model's request and answer look like. */
import { unquoted, writtenCalls } from "./written.ts";

export interface ToolCall { id: string; name: string; /** undefined = the model sent something that is not JSON */ args: Record<string, unknown> | undefined }
export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
}
export interface ToolSpec { type: "function"; function: { name: string; description: string; parameters: Record<string, unknown> } }
export interface ModelRequest { messages: ChatMessage[]; tools: ToolSpec[] }
export interface ModelReply { text: string; calls: ToolCall[]; tokensIn: number; tokensOut: number; /** The start of the answer as it came, to explain one that could not be used. */ seen: string }
export type AskModel = (request: ModelRequest) => Promise<ModelReply>;
/** `env.AI.run` on Cloudflare, an HTTP call to a local model in development. */
export type RunModel = (model: string, body: Record<string, unknown>) => Promise<unknown>;

export class ModelError extends Error {
  constructor(readonly reason: "quota" | "down" | "slow", message: string) { super(message); }
}

export const MAX_OUTPUT_TOKENS = 400;

/** Neurons per million tokens in and out, from Cloudflare's price list (read 2026-12-25). */
const RATES: Record<string, [number, number]> = {
  "@cf/google/gemma-4-26b-a4b-it": [9_091, 27_273],
  "@cf/zai-org/glm-4.7-flash": [5_500, 36_400],
};
export const MODELS = Object.keys(RATES);

export function neurons(model: string, tokensIn: number, tokensOut: number): number {
  const [i, o] = RATES[model] ?? [10_000, 40_000];
  return (tokensIn * i + tokensOut * o) / 1_000_000;
}

/** About the most a request can cost (bytes, because other scripts need more tokens per letter), taken from the day's allowance before it is sent. */
export function ceiling(model: string, request: ModelRequest): number {
  const bytes = new TextEncoder().encode(JSON.stringify(request.messages) + JSON.stringify(request.tools)).length;
  return neurons(model, bytes / 3, MAX_OUTPUT_TOKENS);
}

export function requestBody(request: ModelRequest): Record<string, unknown> {
  return {
    messages: request.messages,
    tools: request.tools,
    tool_choice: "auto",
    temperature: 0,
    max_completion_tokens: MAX_OUTPUT_TOKENS,
    // Both models think out loud by default, which is slow and is paid for as output.
    chat_template_kwargs: { enable_thinking: false },
  };
}

type Raw = Record<string, any>; // eslint-disable-line

/** Reads the OpenAI shape and the older Workers AI one ({ response, tool_calls: [{ name, arguments }] }). `tools` are the names a call in the text may have. */
export function readReply(raw: unknown, tools: readonly string[]): ModelReply {
  const r = (raw ?? {}) as Raw;
  const message: Raw = r.choices?.[0]?.message ?? r.result ?? r;
  const content = message.content ?? message.response ?? "";
  const calls: ToolCall[] = (Array.isArray(message.tool_calls) ? (message.tool_calls as Raw[]) : []).map((c, i) => {
    const fn: Raw = c.function ?? c;
    let args: unknown = fn.arguments ?? {};
    if (typeof args === "string") {
      try { args = JSON.parse(args || "{}"); } catch { args = undefined; }
    }
    const ok = typeof args === "object" && args !== null && !Array.isArray(args);
    // Without an id the model does not connect the result with its call, and asks again.
    return { id: String(c.id || `call_${i}`), name: String(fn.name ?? ""), args: ok ? unquoted(args as Record<string, unknown>) : undefined };
  });
  const said = typeof content === "string" ? content : "";
  const text = said
    .replace(/<think>[\s\S]*?(<\/think>|$)/g, "")
    // A thought can run straight into a call without its closing mark.
    .replace(/<\|?channel\|?>thought[\s\S]*?(<\|?channel\|?>|(?=<\|tool_call>)|$)/g, "")
    .replace(/<pad>|<eos>|<\|?turn\|?>/g, "")
    .trim();
  const written = calls.length === 0 ? writtenCalls(text, tools) : [];
  return {
    text: written.length > 0 ? "" : text,
    calls: written.length > 0 ? written.map((c, i) => ({ id: `call_written_${i}`, ...c })) : calls,
    tokensIn: Number(r.usage?.prompt_tokens) || 0, tokensOut: Number(r.usage?.completion_tokens) || 0,
    seen: (said || JSON.stringify(message) || "").slice(0, 200),
  };
}

/** 3036 is "today's free allowance is used up", 3040 is "busy, try again". Both come as HTTP 429. */
export function classify(err: unknown): "quota" | "busy" | "slow" | "down" {
  const e = err as { message?: unknown; code?: unknown; internalCode?: unknown } | null;
  const text = `${String(e?.message ?? err)} ${String(e?.code ?? "")} ${String(e?.internalCode ?? "")}`;
  if (/\b3036\b|daily free allocation|\bneurons\b/i.test(text)) return "quota";
  if (/\b3040\b|capacity/i.test(text)) return "busy";
  if (/\b(3007|3008)\b|timed? ?out|aborted/i.test(text)) return "slow";
  return "down";
}

const wait = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));

/** One more try when the model is only busy. */
async function ask(run: RunModel, model: string, request: ModelRequest): Promise<ModelReply> {
  try {
    return readReply(await run(model, requestBody(request)), request.tools.map((t) => t.function.name));
  } catch (err) {
    if (classify(err) !== "busy") throw err;
    await wait(400);
    return readReply(await run(model, requestBody(request)), request.tools.map((t) => t.function.name));
  }
}

/**
 * One answer within a time limit. Now and then a call hangs for ten seconds or more while the usual one takes one. So after
 * `spare.afterMs` the same question is asked once more, if `spare.allowed` could pay for it, and the first answer counts.
 */
export async function callModel(run: RunModel, model: string, request: ModelRequest, timeoutMs: number, spare: { afterMs: number; allowed: () => Promise<boolean> }): Promise<ModelReply> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let over = false;
  let second: Promise<ModelReply> | null = null;
  const never = new Promise<never>(() => {});
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("timed out")), timeoutMs); });
  const main = ask(run, model, request).catch((err: unknown) => {
    if (!second) throw err;
    return second.catch(() => { throw err; });
  });
  const backup = (async () => {
    await wait(spare.afterMs);
    if (over || !(await spare.allowed()) || over) return never;
    return (second = ask(run, model, request));
  })().catch(() => never); // a failed second try is no reason to give up on the first
  try {
    return await Promise.race([main, backup, late]);
  } catch (err) {
    const kind = classify(err);
    throw new ModelError(kind === "busy" ? "down" : kind, err instanceof Error ? err.message : String(err));
  } finally {
    over = true;
    clearTimeout(timer);
  }
}
