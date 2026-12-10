// Database access. In production DATABASE_URL points at a real Postgres (e.g. Neon).
// Locally and in tests we use PGlite, which is Postgres compiled to WebAssembly,
// so the same SQL runs in both places.
//
// Both kinds expose:
//   query(sql, params)  -> { rows }
//   transaction(fn)     -> runs fn({ query }) on ONE connection inside BEGIN/COMMIT
//   close()

const pg = require("pg");

async function openDb({ url = process.env.DATABASE_URL, dataDir = process.env.PGLITE_DIR } = {}) {
  if (url) {
    // Neon's connection string carries sslmode=require. We remove it from the
    // URL and set TLS ourselves: verify the server's certificate (Neon uses a
    // public CA), and skip TLS only for a local database that asks for that.
    const u = new URL(url);
    const noTls = u.searchParams.get("sslmode") === "disable";
    u.searchParams.delete("sslmode");
    u.searchParams.delete("channel_binding");
    const pool = new pg.Pool({
      connectionString: u.toString(),
      ssl: noTls ? false : { rejectUnauthorized: true },
      max: 5,
      // Without this, a wrong or unreachable host makes pg wait forever.
      connectionTimeoutMillis: 15000,
      idleTimeoutMillis: 30000,
    });
    // An idle connection that the server drops (Neon suspends idle computes)
    // emits an error on the pool; log it instead of crashing the process.
    pool.on("error", (e) => console.error("Database connection dropped:", e.message));
    return {
      kind: "postgres",
      query: (sql, params) => pool.query(sql, params),
      async transaction(fn) {
        // A pool hands out different connections per query, so a transaction
        // must hold one client for all its statements.
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          const out = await fn({ query: (s, p) => client.query(s, p) });
          await client.query("COMMIT");
          return out;
        } catch (e) {
          await client.query("ROLLBACK");
          throw e;
        } finally {
          client.release();
        }
      },
      close: () => pool.end(),
    };
  }
  const { PGlite } = await import("@electric-sql/pglite");
  const lite = dataDir ? new PGlite(dataDir) : new PGlite(); // no dir = in memory
  await lite.waitReady;
  return {
    kind: "pglite",
    query: (sql, params) => lite.query(sql, params),
    transaction: (fn) => lite.transaction((tx) => fn({ query: (s, p) => tx.query(s, p) })),
    close: () => lite.close(),
  };
}

module.exports = { openDb };
