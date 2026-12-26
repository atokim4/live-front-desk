/**
 * The schema is applied by the Worker itself on first use, so putting the site online needs no database step.
 * `cell` is what makes double bookings impossible: one row per half hour, unique inside a sandbox. D1 has no
 * row locks, so whichever batch inserts the row first owns the time and the other batch rolls back whole.
 */
export const SCHEMA_VERSION = "1";

export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) WITHOUT ROWID`,
  `CREATE TABLE IF NOT EXISTS sandbox (
     id TEXT PRIMARY KEY, shop TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
     created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS sandbox_expiry ON sandbox (expires_at)`,
  `CREATE TABLE IF NOT EXISTS visitor (
     id TEXT PRIMARY KEY, sandbox_id TEXT NOT NULL REFERENCES sandbox (id) ON DELETE CASCADE,
     role TEXT NOT NULL CHECK (role IN ('owner', 'guest')), label TEXT NOT NULL,
     mode TEXT NOT NULL DEFAULT 'bot' CHECK (mode IN ('bot', 'human')),
     epoch INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS visitor_sandbox ON visitor (sandbox_id)`,
  `CREATE TABLE IF NOT EXISTS message (
     id INTEGER PRIMARY KEY, visitor_id TEXT NOT NULL REFERENCES visitor (id) ON DELETE CASCADE,
     role TEXT NOT NULL CHECK (role IN ('visitor', 'bot', 'staff', 'notice')),
     body TEXT NOT NULL, extra TEXT, client_key TEXT NOT NULL, created_at INTEGER NOT NULL,
     UNIQUE (visitor_id, client_key))`,
  `CREATE TABLE IF NOT EXISTS proposal (
     id TEXT PRIMARY KEY, visitor_id TEXT NOT NULL REFERENCES visitor (id) ON DELETE CASCADE,
     kind TEXT NOT NULL CHECK (kind IN ('book', 'move', 'cancel')),
     payload TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'dropped')),
     created_at INTEGER NOT NULL) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS proposal_visitor ON proposal (visitor_id, status)`,
  `CREATE TABLE IF NOT EXISTS booking (
     id INTEGER PRIMARY KEY, sandbox_id TEXT NOT NULL REFERENCES sandbox (id) ON DELETE CASCADE,
     number INTEGER NOT NULL, visitor_id TEXT, proposal_id TEXT UNIQUE,
     service_id TEXT NOT NULL, service_name TEXT NOT NULL, price TEXT NOT NULL,
     start TEXT NOT NULL, "end" TEXT NOT NULL, name TEXT NOT NULL,
     status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
     ended_by TEXT, created_at INTEGER NOT NULL,
     UNIQUE (sandbox_id, number))`,
  `CREATE INDEX IF NOT EXISTS booking_visitor ON booking (visitor_id, status)`,
  `CREATE TABLE IF NOT EXISTS cell (
     sandbox_id TEXT NOT NULL, cell TEXT NOT NULL,
     booking_id INTEGER NOT NULL REFERENCES booking (id) ON DELETE CASCADE,
     PRIMARY KEY (sandbox_id, cell)) WITHOUT ROWID`,
  `CREATE INDEX IF NOT EXISTS cell_booking ON cell (booking_id)`,
  `CREATE TABLE IF NOT EXISTS request (
     id INTEGER PRIMARY KEY, visitor_id TEXT NOT NULL REFERENCES visitor (id) ON DELETE CASCADE,
     kind TEXT NOT NULL CHECK (kind IN ('question', 'person')),
     text TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
     created_at INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS request_visitor ON request (visitor_id, status)`,
  `CREATE TABLE IF NOT EXISTS usage (
     day TEXT NOT NULL, scope TEXT NOT NULL, n REAL NOT NULL, PRIMARY KEY (day, scope)) WITHOUT ROWID`,
];

/** Creates the tables and the signing secret once. Safe when two first visitors arrive together. */
export async function setUp(db: D1Database): Promise<string> {
  const read = () => db.prepare("SELECT key, value FROM meta WHERE key IN ('schema', 'secret')").all<{ key: string; value: string }>();
  let rows = await read().then((r) => r.results, () => []);
  const get = (key: string) => rows.find((r) => r.key === key)?.value;
  if (get("schema") !== SCHEMA_VERSION || !get("secret")) {
    const secret = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");
    await db.batch([
      ...SCHEMA.map((sql) => db.prepare(sql)),
      db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('secret', ?)").bind(secret),
      db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('schema', ?)").bind(SCHEMA_VERSION),
    ]);
    rows = (await read()).results;
  }
  return get("secret")!;
}
