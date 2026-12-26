/**
 * Tool calls that arrive as text. The host is meant to turn them into `tool_calls`; now and then it hands the model's own notation
 * through instead. Gemma's is `<|tool_call>call:name{key:<|"|>value<|"|>}<tool_call|>` (gemma.ai, prompt formatting), and vLLM's
 * tracker shows it without `call:`, without the outer marks, right after the end of a thought, and with round brackets
 * (issues 39468, 53431, 54256, 53657). Others write JSON. All are read here, by one rule: a known tool and arguments that are
 * complete. What is cut off or unclear is not guessed at. A call read here has no more rights than any other.
 */
type Args = Record<string, unknown>;
const QUOTE = '<|"|>';
const isArgs = (v: unknown): v is Args => typeof v === "object" && v !== null && !Array.isArray(v);

/** The quote marks sometimes stay in the values of a call the host did read. */
export const unquoted = (args: Args): Args =>
  Object.fromEntries(Object.entries(args).map(([k, v]) => [k, typeof v === "string" ? v.replaceAll(QUOTE, "") : v]));

/** Reads `key:value, key:value` from after the opening bracket up to its closing one. Tools here take flat arguments only. */
function readArgs(text: string, from: number, close: string): { args: Args; end: number } | null {
  const args: Args = {};
  let i = from;
  const blank = () => { while (/\s/.test(text[i] ?? "")) i++; };
  /** The text up to the matching quote, or null when there is no quote here or it never ends. */
  const quoted = (): string | null => {
    const q = [QUOTE, '"', "'"].find((m) => text.startsWith(m, i));
    const end = q ? text.indexOf(q, i + q.length) : -1;
    if (!q || end < 0) return null;
    const value = text.slice(i + q.length, end);
    i = end + q.length;
    return value;
  };
  for (;;) {
    blank();
    if (text[i] === close) return { args, end: i + 1 };
    let key = quoted();
    if (key === null) {
      key = /^\w*/.exec(text.slice(i, i + 40))![0];
      i += key.length;
    }
    if (!key) return null;
    blank();
    if (text[i] !== ":" && text[i] !== "=") return null;
    i++;
    blank();
    let value: unknown = quoted();
    if (value === null) {
      const start = i;
      while (i < text.length && text[i] !== "," && text[i] !== close) i++;
      const bare = text.slice(start, i).replaceAll(QUOTE, "").trim();
      if (i >= text.length || !bare || /[{}[\]()<>"]/.test(bare)) return null;
      value = /^-?\d+$/.test(bare) ? Number(bare) : bare;
    }
    args[key] = value;
    blank();
    if (text[i] === ",") i++;
    else if (text[i] !== close) return null;
  }
}

function asJson(text: string, tools: readonly string[]): { name: string; args: Args } | null {
  const from = text.indexOf("{"), to = text.lastIndexOf("}");
  if (from < 0 || to < from) return null;
  try {
    const c = JSON.parse(text.slice(from, to + 1)) as Args;
    const args = c.arguments ?? c.parameters;
    return typeof c.name === "string" && tools.includes(c.name) && isArgs(args) ? { name: c.name, args } : null;
  } catch { return null; }
}

/** The calls in a text, in order. Empty when there are none, or when one of them can't be read to its end. */
export function writtenCalls(text: string, tools: readonly string[]): { name: string; args: Args }[] {
  const json = asJson(text, tools);
  if (json) return [json];
  const out: { name: string; args: Args }[] = [];
  const opener = /(?<![\w.-])([a-z]\w*)\s*(\(\s*\{|[{(])/gi;
  for (let m; (m = opener.exec(text)); ) {
    if (!tools.includes(m[1]!)) continue;
    const read = readArgs(text, opener.lastIndex, m[2] === "(" ? ")" : "}");
    if (!read) return [];
    out.push({ name: m[1]!, args: read.args });
    opener.lastIndex = read.end;
  }
  return out;
}
