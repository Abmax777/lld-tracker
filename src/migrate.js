// Tiny migration runner: each migration runs once, in order, and is recorded
// in schema_migrations. Never edit a migration that has shipped; add a new one.

const SEED = require("./seed-problems");

const MIGRATIONS = [
  {
    id: 1,
    name: "create tables",
    async up(db) {
      await db.query(`
        CREATE TABLE problems (
          id           TEXT PRIMARY KEY,
          stage        TEXT NOT NULL,
          stage_name   TEXT NOT NULL,
          sort_order   INTEGER NOT NULL,
          title        TEXT NOT NULL,
          requirements JSONB NOT NULL DEFAULT '[]',
          twist        TEXT NOT NULL DEFAULT '',
          hint         TEXT NOT NULL DEFAULT '',
          patterns     JSONB NOT NULL DEFAULT '[]',
          custom       BOOLEAN NOT NULL DEFAULT FALSE,
          created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
        )`);
      await db.query(`
        CREATE TABLE progress (
          problem_id TEXT PRIMARY KEY REFERENCES problems(id) ON DELETE CASCADE,
          steps      JSONB NOT NULL DEFAULT '[0,0,0,0,0]',
          files      INTEGER,
          mins       INTEGER,
          notes      TEXT NOT NULL DEFAULT '',
          diagram    TEXT,
          done_on    TEXT,   -- YYYY-MM-DD in the app's time zone
          redone_on  TEXT,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )`);
    },
  },
  {
    id: 2,
    name: "seed built-in problems",
    async up(db) {
      for (const p of SEED) {
        await db.query(
          `INSERT INTO problems (id, stage, stage_name, sort_order, title, requirements, twist, hint, patterns)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (id) DO NOTHING`,
          [p.id, p.stage, p.stageName, p.sortOrder, p.title, JSON.stringify(p.requirements), p.twist, p.hint, JSON.stringify(p.patterns)]
        );
      }
    },
  },
];

async function migrate(db, log = () => {}) {
  await db.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, ran_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  const { rows } = await db.query("SELECT id FROM schema_migrations");
  const done = new Set(rows.map((r) => Number(r.id)));
  for (const m of MIGRATIONS) {
    if (done.has(m.id)) continue;
    await db.transaction(async (tx) => {
      await m.up(tx);
      await tx.query("INSERT INTO schema_migrations (id, name) VALUES ($1, $2)", [m.id, m.name]);
    });
    log(`migration ${m.id} (${m.name}) applied`);
  }
}

module.exports = { migrate };
