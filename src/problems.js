// Business rules for problems and progress. Routes stay thin; everything that
// decides what is allowed or what a date means lives here.

const crypto = require("crypto");

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const REDO_AFTER_DAYS = 7;
const STEP_COUNT = 5;
const V1 = 2;      // index of "First version runs end to end"
const TWIST = 3;   // index of "Twist done"
const REVIEW = 4;  // index of "Reviewed and compared"

// "Today" as YYYY-MM-DD in the app's time zone, not the server's (servers run in UTC).
function today(tz, now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

function addDays(ymd, n) {
  const [y, m, d] = ymd.split("-").map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

function toView(row, tz) {
  const steps = row.steps ? row.steps.map((x) => (x ? 1 : 0)) : [0, 0, 0, 0, 0];
  const unlocked = steps[V1] === 1;
  const doneOn = row.done_on || null;
  const redoDue = doneOn ? addDays(doneOn, REDO_AFTER_DAYS) : null;
  return {
    id: row.id,
    stage: row.stage,
    stageName: row.stage_name,
    title: row.title,
    requirements: row.requirements || [],
    // The twist stays sealed on the server until a first version exists,
    // so it can't be peeked at in the network tab either.
    twist: unlocked ? row.twist : null,
    twistLocked: !unlocked,
    hint: row.hint,
    patterns: row.patterns || [],
    custom: row.custom,
    progress: {
      steps,
      files: row.files ?? null,
      mins: row.mins ?? null,
      notes: row.notes ?? "",
      diagram: row.diagram ?? null,
      doneOn,
      redoneOn: row.redone_on || null,
      redoDue,
      isDue: Boolean(redoDue && !row.redone_on && redoDue <= today(tz)),
    },
  };
}

const SELECT = `
  SELECT p.*, g.steps, g.files, g.mins, g.notes, g.diagram, g.done_on, g.redone_on
  FROM problems p LEFT JOIN progress g ON g.problem_id = p.id`;

async function list(db, tz) {
  const { rows } = await db.query(`${SELECT} ORDER BY p.sort_order, p.created_at`);
  return rows.map((r) => toView(r, tz));
}

async function get(db, id, tz) {
  const { rows } = await db.query(`${SELECT} WHERE p.id = $1`, [id]);
  if (!rows.length) throw new HttpError(404, "No such problem");
  return toView(rows[0], tz);
}

// --- validation helpers ---
function optInt(v, name, max) {
  if (v === null || v === "") return null;
  if (!Number.isInteger(v) || v < 0 || v > max) throw new HttpError(400, `${name} must be a whole number from 0 to ${max}`);
  return v;
}
function optText(v, name, max, { nullable = false } = {}) {
  if (v === null && nullable) return null;
  if (typeof v !== "string") throw new HttpError(400, `${name} must be text`);
  if (v.length > max) throw new HttpError(400, `${name} is too long (max ${max} characters)`);
  return v;
}

// PATCH semantics: only the fields present in `body` change, so a notes autosave
// and a timer stop can't overwrite each other.
async function updateProgress(db, id, body, tz) {
  if (!body || typeof body !== "object") throw new HttpError(400, "Expected a JSON object");
  return db.transaction(async (tx) => {
    const found = await tx.query("SELECT id FROM problems WHERE id = $1", [id]);
    if (!found.rows.length) throw new HttpError(404, "No such problem");
    const cur = (await tx.query("SELECT * FROM progress WHERE problem_id = $1 FOR UPDATE", [id])).rows[0] || {};

    let steps = cur.steps ? cur.steps.map((x) => (x ? 1 : 0)) : [0, 0, 0, 0, 0];
    let doneOn = cur.done_on || null;
    let redoneOn = cur.redone_on || null;
    const next = {
      files: cur.files ?? null,
      mins: cur.mins ?? null,
      notes: cur.notes ?? "",
      diagram: cur.diagram ?? null,
    };

    if ("steps" in body) {
      const s = body.steps;
      if (!Array.isArray(s) || s.length !== STEP_COUNT || !s.every((x) => x === 0 || x === 1 || typeof x === "boolean")) {
        throw new HttpError(400, "steps must be a list of 5 values, each 0 or 1");
      }
      steps = s.map((x) => (x ? 1 : 0));
      if (!steps[V1]) steps[TWIST] = 0; // no twist without a first version
    }
    if ("files" in body) next.files = optInt(body.files, "files", 1000);
    if ("mins" in body) next.mins = optInt(body.mins, "mins", 100000);
    if ("addMins" in body) {
      const add = optInt(body.addMins, "addMins", 24 * 60);
      next.mins = (next.mins || 0) + (add || 0);
    }
    if ("notes" in body) next.notes = optText(body.notes, "notes", 20000);
    if ("diagram" in body) next.diagram = optText(body.diagram, "diagram", 50000, { nullable: true });

    // Review ticked: the problem counts as done today, redo clock starts.
    if (steps[REVIEW] && !doneOn) doneOn = today(tz);
    if (!steps[REVIEW]) { doneOn = null; redoneOn = null; }

    if ("redone" in body) {
      if (typeof body.redone !== "boolean") throw new HttpError(400, "redone must be true or false");
      if (body.redone && !doneOn) throw new HttpError(409, "Finish the review step before marking a redo");
      redoneOn = body.redone ? redoneOn || today(tz) : null;
    }

    await tx.query(
      `INSERT INTO progress (problem_id, steps, files, mins, notes, diagram, done_on, redone_on, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now())
       ON CONFLICT (problem_id) DO UPDATE SET
         steps=EXCLUDED.steps, files=EXCLUDED.files, mins=EXCLUDED.mins, notes=EXCLUDED.notes,
         diagram=EXCLUDED.diagram, done_on=EXCLUDED.done_on, redone_on=EXCLUDED.redone_on, updated_at=now()`,
      [id, JSON.stringify(steps), next.files, next.mins, next.notes, next.diagram, doneOn, redoneOn]
    );
    const { rows } = await tx.query(`${SELECT} WHERE p.id = $1`, [id]);
    return toView(rows[0], tz);
  });
}

async function createCustom(db, body, tz) {
  if (!body || typeof body !== "object") throw new HttpError(400, "Expected a JSON object");
  const title = optText(body.title ?? "", "title", 120).trim();
  if (!title) throw new HttpError(400, "title is required");
  const reqs = body.requirements ?? [];
  if (!Array.isArray(reqs) || reqs.length > 15 || !reqs.every((r) => typeof r === "string" && r.length <= 300)) {
    throw new HttpError(400, "requirements must be up to 15 lines of at most 300 characters");
  }
  const requirements = reqs.map((r) => r.trim()).filter(Boolean);
  if (!requirements.length) throw new HttpError(400, "add at least one requirement");
  const twist = optText(body.twist ?? "", "twist", 1000).trim();
  const hint = optText(body.hint ?? "", "hint", 1000).trim();
  const id = "custom-" + crypto.randomBytes(5).toString("hex");
  const { rows } = await db.query("SELECT COALESCE(MAX(sort_order), 0) AS m FROM problems");
  await db.query(
    `INSERT INTO problems (id, stage, stage_name, sort_order, title, requirements, twist, hint, patterns, custom)
     VALUES ($1,'C','Your problems',$2,$3,$4,$5,$6,'[]',TRUE)`,
    [id, Math.max(10000, Number(rows[0].m) + 10), title, JSON.stringify(requirements), twist, hint]
  );
  return get(db, id, tz);
}

async function deleteCustom(db, id) {
  const { rows } = await db.query("SELECT custom FROM problems WHERE id = $1", [id]);
  if (!rows.length) throw new HttpError(404, "No such problem");
  if (!rows[0].custom) throw new HttpError(409, "Built-in problems can't be deleted");
  await db.query("DELETE FROM problems WHERE id = $1", [id]);
}

// Full backup, twists included, for the export button.
async function exportAll(db) {
  const problems = (await db.query("SELECT * FROM problems ORDER BY sort_order")).rows;
  const progress = (await db.query("SELECT * FROM progress")).rows;
  return { exportedAt: new Date().toISOString(), problems, progress };
}

module.exports = { HttpError, list, get, updateProgress, createCustom, deleteCustom, exportAll, today, addDays };
