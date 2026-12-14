// Tiny migration runner: each migration runs once, in order, and is recorded
// in schema_migrations. Never edit a migration that has shipped; add a new one.

const SEED = require("./seed-problems");
const STATEMENTS = require("./statements");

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
  {
    id: 3,
    name: "worksheets: one attempt per try (1 = first, 2 = redo)",
    async up(db) {
      await db.query(`
        CREATE TABLE attempts (
          problem_id    TEXT NOT NULL REFERENCES problems(id) ON DELETE CASCADE,
          n             INTEGER NOT NULL CHECK (n IN (1, 2)),
          nouns         TEXT NOT NULL DEFAULT '',
          verbs         TEXT NOT NULL DEFAULT '',
          design        TEXT NOT NULL DEFAULT '',
          diagram       TEXT,
          code          JSONB NOT NULL DEFAULT '[]',  -- [{ "name": "Game.java", "code": "..." }]
          twist_notes   TEXT NOT NULL DEFAULT '',
          review        TEXT NOT NULL DEFAULT '',
          files_touched INTEGER,
          mins          INTEGER,
          started_on    TEXT,
          created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
          updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
          PRIMARY KEY (problem_id, n)
        )`);
      // Carry over anything written in the old single-note layout.
      // The old progress columns (notes, diagram, files, mins) stay in place but are no longer used.
      await db.query(`
        INSERT INTO attempts (problem_id, n, review, diagram, files_touched, mins)
        SELECT problem_id, 1, notes, diagram, files, mins FROM progress
        WHERE notes <> '' OR diagram IS NOT NULL OR files IS NOT NULL OR mins IS NOT NULL`);
    },
  },
  {
    id: 4,
    name: "rough page per attempt: free text and sketch strokes",
    async up(db) {
      await db.query(`ALTER TABLE attempts ADD COLUMN rough_text TEXT NOT NULL DEFAULT ''`);
      // [{ "c": "ink", "w": 3, "p": [x1, y1, x2, y2, ...] }] in page units (1000 wide)
      await db.query(`ALTER TABLE attempts ADD COLUMN rough_sketch JSONB NOT NULL DEFAULT '[]'`);
    },
  },
  {
    id: 5,
    name: "rough sheet: text notes placed on the page, page 1200 px wide",
    async up(db) {
      // [{ "id": "k3f9", "x": 40, "y": 40, "w": 360, "text": "..." }] in page pixels
      await db.query(`ALTER TABLE attempts ADD COLUMN rough_notes JSONB NOT NULL DEFAULT '[]'`);
      // The old free-text box becomes a note at the top left; old strokes were
      // drawn on a 1000-unit-wide page, so scale them to the 1200 px sheet.
      // rough_text stays in the table but is no longer used.
      const { rows } = await db.query(
        `SELECT problem_id, n, rough_text, rough_sketch FROM attempts WHERE rough_text <> '' OR rough_sketch <> '[]'::jsonb`
      );
      for (const r of rows) {
        const notes = r.rough_text ? [{ id: "old", x: 40, y: 40, w: 560, text: r.rough_text }] : [];
        const shift = r.rough_text ? r.rough_text.split("\n").length * 26 + 80 : 0; // keep old drawings below the old text
        const strokes = (r.rough_sketch || []).map((s) => ({
          ...s,
          p: s.p.map((v, i) => Math.round(v * 1.2 + (i % 2 ? shift : 0))),
        }));
        await db.query(
          `UPDATE attempts SET rough_notes = $3, rough_sketch = $4 WHERE problem_id = $1 AND n = $2`,
          [r.problem_id, r.n, JSON.stringify(notes), JSON.stringify(strokes)]
        );
      }
    },
  },
  {
    id: 6,
    name: "detailed problem statements; requirements boxes on worksheets",
    async up(db) {
      // { brief, context, clarifications: [[q, a]], outOfScope: [] }; null = none written
      await db.query(`ALTER TABLE problems ADD COLUMN statement JSONB`);
      await db.query(`ALTER TABLE attempts ADD COLUMN functional TEXT NOT NULL DEFAULT ''`);
      await db.query(`ALTER TABLE attempts ADD COLUMN nonfunctional TEXT NOT NULL DEFAULT ''`);
      for (const [id, st] of Object.entries(STATEMENTS)) {
        await db.query(`UPDATE problems SET statement = $2 WHERE id = $1 AND NOT custom`, [id, JSON.stringify(st)]);
      }
    },
  },
  {
    id: 7,
    name: "code boxes on the rough sheet",
    async up(db) {
      // [{ "id": "k3f9", "x": 40, "y": 300, "w": 480, "h": 220, "text": "..." }] in sheet pixels
      await db.query(`ALTER TABLE attempts ADD COLUMN rough_code JSONB NOT NULL DEFAULT '[]'`);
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
