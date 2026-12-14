// Business rules for problems, progress and worksheets. Routes stay thin;
// everything that decides what is allowed or what a date means lives here.
//
// Shape of the data:
//   problems  - the 20 built-ins plus your own
//   progress  - one row per problem: the 5 loop checkboxes, done date, redo date
//   attempts  - one worksheet per try: n = 1 is the first attempt, n = 2 the redo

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

// The redo is "in progress" from Start redo until Finish redo. While it is,
// the first attempt is withheld so it can't be peeked at.
const redoInProgress = (row) => Boolean(row.done_on && row.redo_started_on && !row.redone_on);

// What the problem list needs: no worksheet content.
function toSummary(row, tz) {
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
    statement: row.statement || null,
    hint: row.hint,
    patterns: row.patterns || [],
    custom: row.custom,
    progress: {
      steps,
      doneOn,
      redoDue,
      isDue: Boolean(redoDue && !row.redone_on && redoDue <= today(tz)),
      redoStartedOn: (doneOn && row.redo_started_on) || null,
      redoInProgress: redoInProgress(row),
      redoneOn: row.redone_on || null,
    },
  };
}

function toAttempt(a) {
  if (!a) return null;
  return {
    n: a.n,
    functional: a.functional ?? "",
    nonfunctional: a.nonfunctional ?? "",
    nouns: a.nouns,
    verbs: a.verbs,
    design: a.design,
    diagram: a.diagram,
    code: a.code || [],
    twistNotes: a.twist_notes,
    review: a.review,
    filesTouched: a.files_touched ?? null,
    mins: a.mins ?? null,
    roughNotes: a.rough_notes || [],
    roughCode: a.rough_code || [],
    roughSketch: a.rough_sketch || [],
    startedOn: a.started_on || null,
  };
}

const SELECT = `
  SELECT p.*, g.steps, g.done_on, g.redone_on, r.started_on AS redo_started_on
  FROM problems p
  LEFT JOIN progress g ON g.problem_id = p.id
  LEFT JOIN attempts r ON r.problem_id = p.id AND r.n = 2`;

async function list(db, tz) {
  const { rows } = await db.query(`${SELECT} ORDER BY p.sort_order, p.created_at`);
  return rows.map((r) => toSummary(r, tz));
}

// One problem with its worksheets.
async function get(db, id, tz) {
  const { rows } = await db.query(`${SELECT} WHERE p.id = $1`, [id]);
  if (!rows.length) throw new HttpError(404, "No such problem");
  const row = rows[0];
  const view = toSummary(row, tz);
  const att = (await db.query("SELECT * FROM attempts WHERE problem_id = $1", [id])).rows;
  const first = att.find((a) => a.n === 1);
  const redo = att.find((a) => a.n === 2);
  view.attempts = {
    first: redoInProgress(row) ? { hidden: true } : toAttempt(first) || toAttempt({ n: 1, nouns: "", verbs: "", design: "", diagram: null, code: [], twist_notes: "", review: "" }),
    redo: row.done_on ? toAttempt(redo) : null,
  };
  return view;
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
const FILE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,79}$/;
function codeFiles(v) {
  if (!Array.isArray(v) || v.length > 40) throw new HttpError(400, "code must be a list of at most 40 files");
  const seen = new Set();
  return v.map((f) => {
    if (!f || typeof f !== "object") throw new HttpError(400, "each file needs a name and code");
    const name = typeof f.name === "string" ? f.name.trim() : "";
    if (!FILE_NAME.test(name)) throw new HttpError(400, `"${String(f.name).slice(0, 40)}" isn't a valid file name (letters, digits, _ . - only)`);
    if (seen.has(name.toLowerCase())) throw new HttpError(400, `two files are named ${name}`);
    seen.add(name.toLowerCase());
    return { name, code: optText(f.code ?? "", `code in ${name}`, 200000) };
  });
}

// PATCH semantics: only the fields present in `body` change.
async function updateProgress(db, id, body, tz) {
  if (!body || typeof body !== "object") throw new HttpError(400, "Expected a JSON object");
  await db.transaction(async (tx) => {
    const found = await tx.query("SELECT id FROM problems WHERE id = $1", [id]);
    if (!found.rows.length) throw new HttpError(404, "No such problem");
    const cur = (await tx.query("SELECT * FROM progress WHERE problem_id = $1 FOR UPDATE", [id])).rows[0] || {};

    let steps = cur.steps ? cur.steps.map((x) => (x ? 1 : 0)) : [0, 0, 0, 0, 0];
    let doneOn = cur.done_on || null;
    let redoneOn = cur.redone_on || null;

    if ("steps" in body) {
      const s = body.steps;
      if (!Array.isArray(s) || s.length !== STEP_COUNT || !s.every((x) => x === 0 || x === 1 || typeof x === "boolean")) {
        throw new HttpError(400, "steps must be a list of 5 values, each 0 or 1");
      }
      steps = s.map((x) => (x ? 1 : 0));
      if (!steps[V1]) steps[TWIST] = 0; // no twist without a first version
    }

    // Review ticked: the problem counts as done today, redo clock starts.
    if (steps[REVIEW] && !doneOn) doneOn = today(tz);
    if (!steps[REVIEW]) { doneOn = null; redoneOn = null; }

    if ("redone" in body) {
      if (typeof body.redone !== "boolean") throw new HttpError(400, "redone must be true or false");
      if (body.redone) {
        if (!doneOn) throw new HttpError(409, "Finish the review step before the redo");
        const started = await tx.query("SELECT 1 FROM attempts WHERE problem_id = $1 AND n = 2", [id]);
        if (!started.rows.length) throw new HttpError(409, "Start the redo before finishing it");
      }
      redoneOn = body.redone ? redoneOn || today(tz) : null;
    }

    await tx.query(
      `INSERT INTO progress (problem_id, steps, done_on, redone_on, updated_at)
       VALUES ($1,$2,$3,$4, now())
       ON CONFLICT (problem_id) DO UPDATE SET
         steps=EXCLUDED.steps, done_on=EXCLUDED.done_on, redone_on=EXCLUDED.redone_on, updated_at=now()`,
      [id, JSON.stringify(steps), doneOn, redoneOn]
    );
  });
  return get(db, id, tz);
}

const ATTEMPT_FIELDS = {
  functional: ["functional", (v) => optText(v, "functional", 20000)],
  nonfunctional: ["nonfunctional", (v) => optText(v, "nonfunctional", 20000)],
  nouns: ["nouns", (v) => optText(v, "nouns", 20000)],
  verbs: ["verbs", (v) => optText(v, "verbs", 20000)],
  design: ["design", (v) => optText(v, "design", 20000)],
  diagram: ["diagram", (v) => optText(v, "diagram", 50000, { nullable: true })],
  code: ["code", (v) => JSON.stringify(codeFiles(v))],
  twistNotes: ["twist_notes", (v) => optText(v, "twistNotes", 20000)],
  review: ["review", (v) => optText(v, "review", 20000)],
  filesTouched: ["files_touched", (v) => optInt(v, "filesTouched", 1000)],
  mins: ["mins", (v) => optInt(v, "mins", 100000)],
  roughNotes: ["rough_notes", (v) => JSON.stringify(notes(v))],
  roughCode: ["rough_code", (v) => JSON.stringify(codeBoxes(v))],
  roughSketch: ["rough_sketch", (v) => JSON.stringify(sketch(v))],
};

// The rough sheet is 1200 px wide and grows downward. Coordinates are sheet pixels.
const INK = new Set(["ink", "blue", "red", "green"]);
const PAGE_W = 1200, PAGE_H = 20000;
const clampNum = (n, lo, hi) => Math.round(Math.min(Math.max(n, lo), hi));

// Code boxes on the sheet: id, position, size, text.
function codeBoxes(v) {
  if (!Array.isArray(v) || v.length > 100) throw new HttpError(400, "roughCode must be a list of at most 100 boxes");
  let total = 0;
  const ids = new Set();
  return v.map((b) => {
    if (!b || typeof b !== "object" || typeof b.id !== "string" || !/^[A-Za-z0-9_-]{1,24}$/.test(b.id) || ids.has(b.id)) {
      throw new HttpError(400, "each code box needs a unique id");
    }
    ids.add(b.id);
    if (![b.x, b.y, b.w, b.h].every(Number.isFinite)) throw new HttpError(400, "code box position and size must be numbers");
    const text = optText(b.text ?? "", "code box text", 50000);
    total += text.length;
    if (total > 300000) throw new HttpError(400, "the rough sheet has too much code");
    return { id: b.id, x: clampNum(b.x, 0, PAGE_W - 60), y: clampNum(b.y, 0, PAGE_H), w: clampNum(b.w, 160, PAGE_W), h: clampNum(b.h, 80, PAGE_H), text };
  });
}

// Text placed on the sheet: id, position, width, text.
function notes(v) {
  if (!Array.isArray(v) || v.length > 500) throw new HttpError(400, "roughNotes must be a list of at most 500 notes");
  let total = 0;
  const ids = new Set();
  return v.map((t) => {
    if (!t || typeof t !== "object" || typeof t.id !== "string" || !/^[A-Za-z0-9_-]{1,24}$/.test(t.id) || ids.has(t.id)) {
      throw new HttpError(400, "each note needs a unique id");
    }
    ids.add(t.id);
    if (![t.x, t.y, t.w].every(Number.isFinite)) throw new HttpError(400, "note position and width must be numbers");
    const text = optText(t.text ?? "", "note text", 20000);
    total += text.length;
    if (total > 200000) throw new HttpError(400, "the rough sheet has too much text");
    return { id: t.id, x: clampNum(t.x, 0, PAGE_W - 60), y: clampNum(t.y, 0, PAGE_H), w: clampNum(t.w, 80, PAGE_W), text };
  });
}
function sketch(v) {
  if (!Array.isArray(v) || v.length > 3000) throw new HttpError(400, "roughSketch must be a list of at most 3000 strokes");
  let points = 0;
  return v.map((s) => {
    if (!s || typeof s !== "object" || !INK.has(s.c) || !Number.isFinite(s.w) || s.w < 1 || s.w > 30 || !Array.isArray(s.p) || s.p.length % 2) {
      throw new HttpError(400, "each stroke needs a colour (ink, blue, red, green), a width 1-30 and x,y points");
    }
    points += s.p.length / 2;
    if (points > 150000) throw new HttpError(400, "the sketch has too many points; clear some of it");
    const p = s.p.map((n, i) => {
      if (!Number.isFinite(n)) throw new HttpError(400, "sketch points must be numbers");
      return clampNum(n, 0, i % 2 ? PAGE_H : PAGE_W);
    });
    return { c: s.c, w: Math.round(s.w), p };
  });
}

// Saves part of a worksheet. Attempt 1 exists implicitly; attempt 2 only after Start redo.
async function updateAttempt(db, id, nRaw, body, tz) {
  const n = Number(nRaw);
  if (n !== 1 && n !== 2) throw new HttpError(404, "Attempt must be 1 (first) or 2 (redo)");
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new HttpError(400, "Expected a JSON object");

  const sets = [];
  const params = [id, n];
  for (const [key, [col, check]] of Object.entries(ATTEMPT_FIELDS)) {
    if (key in body) {
      params.push(check(body[key]));
      sets.push(`${col} = $${params.length}`);
    }
  }
  let addMins = 0;
  if ("addMins" in body && "mins" in body) throw new HttpError(400, "send mins or addMins, not both");
  if ("addMins" in body) addMins = optInt(body.addMins, "addMins", 24 * 60) || 0;
  if (addMins) sets.push(`mins = COALESCE(mins, 0) + ${addMins}`);
  if (!sets.length) throw new HttpError(400, "Nothing to save");

  await db.transaction(async (tx) => {
    const { rows } = await tx.query(`${SELECT} WHERE p.id = $1`, [id]);
    if (!rows.length) throw new HttpError(404, "No such problem");
    if (n === 1 && redoInProgress(rows[0])) {
      throw new HttpError(409, "Your first attempt is locked while the redo is in progress");
    }
    if (n === 1) await tx.query("INSERT INTO attempts (problem_id, n) VALUES ($1, 1) ON CONFLICT DO NOTHING", [id]);
    const res = await tx.query(
      `UPDATE attempts SET ${sets.join(", ")}, updated_at = now() WHERE problem_id = $1 AND n = $2`,
      params
    );
    if (!res.affectedRows && !res.rowCount) throw new HttpError(409, "Start the redo before writing in it");
  });
  return get(db, id, tz);
}

async function startRedo(db, id, tz) {
  await db.transaction(async (tx) => {
    const { rows } = await tx.query("SELECT p.id, g.done_on FROM problems p LEFT JOIN progress g ON g.problem_id = p.id WHERE p.id = $1", [id]);
    if (!rows.length) throw new HttpError(404, "No such problem");
    if (!rows[0].done_on) throw new HttpError(409, "Finish the review step before starting the redo");
    await tx.query(
      `INSERT INTO attempts (problem_id, n, started_on) VALUES ($1, 2, $2)
       ON CONFLICT (problem_id, n) DO UPDATE SET started_on = COALESCE(attempts.started_on, EXCLUDED.started_on)`,
      [id, today(tz)]
    );
  });
  return get(db, id, tz);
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
  const context = optText(body.statement ?? "", "statement", 10000).trim();
  if (!requirements.length && !context) throw new HttpError(400, "add a problem statement or at least one requirement");
  const statement = context ? { brief: title, context, clarifications: [], outOfScope: [] } : null;
  const twist = optText(body.twist ?? "", "twist", 1000).trim();
  const hint = optText(body.hint ?? "", "hint", 1000).trim();
  const id = "custom-" + crypto.randomBytes(5).toString("hex");
  const { rows } = await db.query("SELECT COALESCE(MAX(sort_order), 0) AS m FROM problems");
  await db.query(
    `INSERT INTO problems (id, stage, stage_name, sort_order, title, requirements, twist, hint, patterns, custom, statement)
     VALUES ($1,'C','Your problems',$2,$3,$4,$5,$6,'[]',TRUE,$7)`,
    [id, Math.max(10000, Number(rows[0].m) + 10), title, JSON.stringify(requirements), twist, hint, statement && JSON.stringify(statement)]
  );
  return get(db, id, tz);
}

async function deleteCustom(db, id) {
  const { rows } = await db.query("SELECT custom FROM problems WHERE id = $1", [id]);
  if (!rows.length) throw new HttpError(404, "No such problem");
  if (!rows[0].custom) throw new HttpError(409, "Built-in problems can't be deleted");
  await db.query("DELETE FROM problems WHERE id = $1", [id]);
}

// Full backup, twists and worksheets included, for the export button.
async function exportAll(db) {
  const problems = (await db.query("SELECT * FROM problems ORDER BY sort_order")).rows;
  const progress = (await db.query("SELECT problem_id, steps, done_on, redone_on, updated_at FROM progress")).rows;
  const attempts = (await db.query("SELECT * FROM attempts ORDER BY problem_id, n")).rows;
  return { exportedAt: new Date().toISOString(), problems, progress, attempts };
}

module.exports = {
  HttpError, list, get, updateProgress, updateAttempt, startRedo,
  createCustom, deleteCustom, exportAll, today, addDays,
};
