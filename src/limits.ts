/** Counters that decide before the model is called. One statement counts and checks, so parallel requests can't slip past. */
export const LIMITS = {
  visitorMessages: 40,
  addressMessages: 160,
  addressSandboxes: 45,
  siteSandboxes: 1_500,
  /** Cloudflare gives 10,000 neurons a day; the rest is a margin for calls whose real cost never came back. */
  siteNeurons: 9_000,
  /** One address can't use up the day for everybody else. */
  addressNeurons: 3_000,
} as const;

export const dayOf = (now: number) => new Date(now).toISOString().slice(0, 10);

export class Limits {
  constructor(private readonly db: D1Database) {}

  /** Adds `n` to a counter unless that would go over `max`: then it gives no row back. To be run alone or as part of a batch. */
  taking(day: string, scope: string, n: number, max: number): D1PreparedStatement {
    return this.db
      .prepare(
        `INSERT INTO usage (day, scope, n) VALUES (?, ?, ?)
         ON CONFLICT (day, scope) DO UPDATE SET n = n + excluded.n WHERE n + excluded.n <= ? RETURNING n`,
      )
      .bind(day, scope, n, max);
  }

  async take(day: string, scope: string, n: number, max: number): Promise<boolean> {
    return n <= max && (await this.taking(day, scope, n, max).first()) !== null;
  }

  /** Takes the same amount from several counters, or from none. One trip to the database when all have room. */
  async takeAll(day: string, n: number, from: { scope: string; max: number }[]): Promise<boolean> {
    if (from.some((f) => n > f.max)) return false;
    const got = (await this.db.batch(from.map((f) => this.taking(day, f.scope, n, f.max)))).map((r) => r.results.length > 0);
    if (got.every(Boolean)) return true;
    const undo = from.filter((_, i) => got[i]).map((f) => this.givingBack(day, f.scope, n));
    if (undo.length > 0) await this.db.batch(undo);
    return false;
  }

  /** A negative amount adds: a call that cost more than was held for it. */
  givingBack(day: string, scope: string, n: number): D1PreparedStatement {
    return this.db.prepare("UPDATE usage SET n = MAX(0, n - ?) WHERE day = ? AND scope = ?").bind(n, day, scope);
  }

  async used(day: string, scope: string): Promise<number> {
    return (await this.db.prepare("SELECT n FROM usage WHERE day = ? AND scope = ?").bind(day, scope).first<number>("n")) ?? 0;
  }

  /** Cloudflare said the allowance is gone: stop asking until the day changes. */
  async exhaust(day: string, scope: string, max: number): Promise<void> {
    await this.db.prepare("INSERT INTO usage (day, scope, n) VALUES (?, ?, ?) ON CONFLICT (day, scope) DO UPDATE SET n = MAX(n, excluded.n)").bind(day, scope, max).run();
  }
}
