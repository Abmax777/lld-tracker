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
    const pool = new pg.Pool({
      connectionString: url,
      ssl: /sslmode=disable/.test(url) ? false : { rejectUnauthorized: false },
      max: 5,
    });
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
