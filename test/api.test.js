// End-to-end tests of the HTTP API against an in-memory Postgres (PGlite).
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");
const { openDb } = require("../src/db");
const { migrate } = require("../src/migrate");
const { createApp } = require("../src/app");
const { makeToken } = require("../src/auth");
const P = require("../src/problems");

const SECRET = "test-secret";
let db, app, cookie;

before(async () => {
  db = await openDb({ url: "" });
  await migrate(db);
  app = createApp({ db, password: "correct horse", secret: SECRET, tz: "Asia/Kolkata" });
  cookie = `lld_session=${makeToken(SECRET)}`;
});
after(() => db.close());

const auth = (r) => r.set("Cookie", cookie);

test("migrations are safe to run twice", async () => {
  await migrate(db);
  const { rows } = await db.query("SELECT count(*)::int AS n FROM problems");
  assert.equal(rows[0].n, 20);
});

test("API refuses requests without a login, page redirects", async () => {
  await request(app).get("/api/problems").expect(401);
  const r = await request(app).get("/").expect(302);
  assert.equal(r.headers.location, "/login");
});

test("login: wrong password refused, right one sets a cookie", async () => {
  await request(app).post("/api/login").send({ password: "nope" }).expect(401);
  const r = await request(app).post("/api/login").send({ password: "correct horse" }).expect(200);
  const set = r.headers["set-cookie"][0];
  assert.match(set, /lld_session=\d+\./);
  assert.match(set, /HttpOnly/);
  await request(app).get("/api/problems").set("Cookie", set.split(";")[0]).expect(200);
});

test("tampered or expired cookie is refused", async () => {
  const [exp] = makeToken(SECRET).split(".");
  await request(app).get("/api/problems").set("Cookie", `lld_session=${exp}.forged`).expect(401);
  const old = makeToken(SECRET, Date.now() - 31 * 24 * 3600 * 1000);
  await request(app).get("/api/problems").set("Cookie", `lld_session=${old}`).expect(401);
});

test("problems come back in order with the twist sealed", async () => {
  const r = await auth(request(app).get("/api/problems")).expect(200);
  assert.equal(r.body[0].id, "tic-tac-toe");
  assert.equal(r.body[0].twist, null);
  assert.equal(r.body[0].twistLocked, true);
  assert.deepEqual(r.body[0].progress.steps, [0, 0, 0, 0, 0]);
});

test("every built-in problem has a detailed statement that doesn't give away its twist", async () => {
  const list = (await auth(request(app).get("/api/problems"))).body;
  const all = (await db.query("SELECT id, twist, statement FROM problems WHERE NOT custom")).rows;
  assert.equal(all.length, 20);
  for (const p of all) {
    const st = p.statement;
    assert.ok(st && st.brief && st.context, `${p.id} has a statement`);
    assert.ok(st.clarifications.length >= 5 && st.clarifications.every((c) => c.length === 2 && c[0] && c[1]), `${p.id} clarifications`);
    assert.ok(st.outOfScope.length >= 2, `${p.id} out of scope`);
    assert.ok(!JSON.stringify(st).includes(p.twist), `${p.id} statement doesn't contain the twist`);
  }
  assert.equal(list[0].statement.brief, "Design a tic-tac-toe game.");
});

test("worksheet requirements boxes save and stay separate", async () => {
  const r = await A("trello").send({ functional: "Create boards", nonfunctional: "Single process" }).expect(200);
  assert.equal(r.body.attempts.first.functional, "Create boards");
  assert.equal(r.body.attempts.first.nonfunctional, "Single process");
  await A("trello").send({ functional: 3 }).expect(400);
});

test("ticking the first-version step opens the twist", async () => {
  const r = await auth(request(app).patch("/api/problems/tic-tac-toe/progress")).send({ steps: [1, 1, 1, 0, 0] }).expect(200);
  assert.equal(r.body.twistLocked, false);
  assert.match(r.body.twist, /N×N/);
});

test("twist step can't be ticked without a first version", async () => {
  const r = await auth(request(app).patch("/api/problems/parking-lot/progress")).send({ steps: [1, 1, 0, 1, 0] }).expect(200);
  assert.deepEqual(r.body.progress.steps, [1, 1, 0, 0, 0]);
});

const A = (id, n = 1) => auth(request(app).patch(`/api/problems/${id}/attempts/${n}`));
const PR = (id) => auth(request(app).patch(`/api/problems/${id}/progress`));

test("worksheet: partial saves leave other fields alone; minutes add up", async () => {
  await A("snake-ladder").send({ nouns: "Board, Player, Die", verbs: "roll, move" }).expect(200);
  await A("snake-ladder").send({ code: [{ name: "Game.java", code: "class Game {}" }, { name: "Board.java", code: "" }] }).expect(200);
  await A("snake-ladder").send({ addMins: 25 }).expect(200);
  const r = await A("snake-ladder").send({ addMins: 5, review: "jumps were a Strategy" }).expect(200);
  const a = r.body.attempts.first;
  assert.equal(a.nouns, "Board, Player, Die");
  assert.equal(a.verbs, "roll, move");
  assert.deepEqual(a.code.map((f) => f.name), ["Game.java", "Board.java"]);
  assert.equal(a.mins, 30);
  assert.equal(a.review, "jumps were a Strategy");
  assert.equal(r.body.attempts.redo, null);
});

test("a fresh problem has an empty first worksheet; the list carries no worksheets", async () => {
  const r = await auth(request(app).get("/api/problems/elevator")).expect(200);
  assert.equal(r.body.attempts.first.nouns, "");
  assert.deepEqual(r.body.attempts.first.code, []);
  const list = (await auth(request(app).get("/api/problems"))).body;
  assert.equal(list[0].attempts, undefined);
});

test("bad code files are rejected", async () => {
  let r = await A("chess").send({ code: [{ name: "A.java", code: "" }, { name: "a.java", code: "" }] }).expect(400);
  assert.match(r.body.error, /two files/);
  r = await A("chess").send({ code: [{ name: "../evil", code: "" }] }).expect(400);
  assert.match(r.body.error, /valid file name/);
  await A("chess").send({ code: "nope" }).expect(400);
  await A("chess", 3).send({ nouns: "x" }).expect(404);
  await A("chess").send({}).expect(400);
  await A("chess").send({ mins: 3, addMins: 2 }).expect(400);
});

test("review step sets the done date and a redo 7 days later; unticking clears it", async () => {
  const r = await PR("vending-machine").send({ steps: [1, 1, 1, 1, 1] }).expect(200);
  const today = P.today("Asia/Kolkata");
  assert.equal(r.body.progress.doneOn, today);
  assert.equal(r.body.progress.redoDue, P.addDays(today, 7));
  assert.equal(r.body.progress.isDue, false);
  const r3 = await PR("vending-machine").send({ steps: [1, 1, 1, 1, 0] }).expect(200);
  assert.equal(r3.body.progress.doneOn, null);
});

test("a redo becomes due after 7 days", async () => {
  await PR("library").send({ steps: [1, 1, 1, 1, 1] }).expect(200);
  await db.query("UPDATE progress SET done_on = $1 WHERE problem_id = 'library'", [P.addDays(P.today("Asia/Kolkata"), -7)]);
  const r = await auth(request(app).get("/api/problems/library")).expect(200);
  assert.equal(r.body.progress.isDue, true);
});

test("redo: blank sheet, first attempt hidden and locked until finished, then both visible", async () => {
  const id = "splitwise";
  await A(id).send({ nouns: "User, Expense, Split", code: [{ name: "Split.java", code: "interface Split {}" }] }).expect(200);
  await auth(request(app).post(`/api/problems/${id}/redo`)).expect(409);           // not reviewed yet
  await PR(id).send({ redone: true }).expect(409);                                   // not reviewed yet
  await PR(id).send({ steps: [1, 1, 1, 1, 1] }).expect(200);
  await A(id, 2).send({ nouns: "x" }).expect(409);                                   // redo not started
  await PR(id).send({ redone: true }).expect(409);                                   // redo not started

  let r = await auth(request(app).post(`/api/problems/${id}/redo`)).expect(200);
  assert.deepEqual(r.body.attempts.first, { hidden: true });
  assert.equal(r.body.attempts.redo.nouns, "");
  assert.equal(r.body.progress.redoInProgress, true);
  assert.equal(r.body.progress.redoStartedOn, P.today("Asia/Kolkata"));
  assert.ok(!JSON.stringify(r.body).includes("interface Split"));                    // nothing leaks

  r = await A(id).send({ review: "peek" }).expect(409);
  assert.match(r.body.error, /locked/);
  r = await A(id, 2).send({ nouns: "User, Expense, Strategy" }).expect(200);
  assert.deepEqual(r.body.attempts.first, { hidden: true });

  r = await PR(id).send({ redone: true }).expect(200);
  assert.equal(r.body.progress.redoInProgress, false);
  assert.equal(r.body.attempts.first.nouns, "User, Expense, Split");
  assert.equal(r.body.attempts.redo.nouns, "User, Expense, Strategy");
  assert.equal(r.body.progress.redoneOn, P.today("Asia/Kolkata"));

  r = await auth(request(app).post(`/api/problems/${id}/redo`)).expect(200);        // starting again is harmless
  assert.equal(r.body.attempts.redo.nouns, "User, Expense, Strategy");
});

test("rough sheet: notes and strokes save, clamp to the sheet, and stay hidden during a redo", async () => {
  const id = "rate-limiter";
  let r = await A(id).send({
    roughNotes: [{ id: "a1", x: 40.4, y: 30, w: 360, text: "token bucket? ROUGH-FIRST" }, { id: "a2", x: 5000, y: -9, w: 10, text: "" }],
    roughSketch: [{ c: "ink", w: 3, p: [10.4, 20.6, 2000, -5] }],
  }).expect(200);
  const first = r.body.attempts.first;
  assert.deepEqual(first.roughNotes[0], { id: "a1", x: 40, y: 30, w: 360, text: "token bucket? ROUGH-FIRST" });
  assert.deepEqual(first.roughNotes[1], { id: "a2", x: 1140, y: 0, w: 80, text: "" });
  assert.deepEqual(first.roughSketch, [{ c: "ink", w: 3, p: [10, 21, 1200, 0] }]);
  await A(id).send({ roughNotes: [{ id: "x", x: 1, y: 1, w: 100, text: "" }, { id: "x", x: 1, y: 1, w: 100, text: "" }] }).expect(400);
  await A(id).send({ roughNotes: [{ id: "bad id!", x: 1, y: 1, w: 100, text: "" }] }).expect(400);
  await A(id).send({ roughNotes: [{ id: "y", x: "a", y: 1, w: 100, text: "" }] }).expect(400);
  await A(id).send({ roughSketch: [{ c: "purple", w: 3, p: [1, 2] }] }).expect(400);
  await A(id).send({ roughSketch: [{ c: "ink", w: 3, p: [1] }] }).expect(400);
  await A(id).send({ roughSketch: "x" }).expect(400);
  await PR(id).send({ steps: [1, 1, 1, 1, 1] }).expect(200);
  r = await auth(request(app).post(`/api/problems/${id}/redo`)).expect(200);
  assert.ok(!JSON.stringify(r.body).includes("ROUGH-FIRST"));
  assert.deepEqual(r.body.attempts.redo.roughNotes, []);
  assert.deepEqual(r.body.attempts.redo.roughSketch, []);
  await A(id).send({ roughNotes: [] }).expect(409);
  r = await A(id, 2).send({ roughNotes: [{ id: "r", x: 0, y: 0, w: 300, text: "redo scratch" }] }).expect(200);
  assert.equal(r.body.attempts.redo.roughNotes[0].text, "redo scratch");
  assert.deepEqual(r.body.attempts.redo.roughCode, []);
});

test("rough sheet code boxes save, clamp, validate, and stay hidden during a redo", async () => {
  const id = "kv-store";
  let r = await A(id).send({ roughCode: [{ id: "c1", x: 40, y: 300.6, w: 9999, h: 10, text: "put(k, v) {\n  CODE-FIRST\n}" }] }).expect(200);
  assert.deepEqual(r.body.attempts.first.roughCode, [{ id: "c1", x: 40, y: 301, w: 1200, h: 80, text: "put(k, v) {\n  CODE-FIRST\n}" }]);
  await A(id).send({ roughCode: [{ id: "c1", x: 0, y: 0, w: 200, h: 100 }, { id: "c1", x: 0, y: 0, w: 200, h: 100 }] }).expect(400);
  await A(id).send({ roughCode: [{ id: "c2", x: 0, y: 0, w: "wide", h: 100 }] }).expect(400);
  await A(id).send({ roughCode: "nope" }).expect(400);
  await PR(id).send({ steps: [1, 1, 1, 1, 1] }).expect(200);
  r = await auth(request(app).post(`/api/problems/${id}/redo`)).expect(200);
  assert.ok(!JSON.stringify(r.body).includes("CODE-FIRST"));
  assert.deepEqual(r.body.attempts.redo.roughCode, []);
});

test("migration 5 turns old rough text into a note and rescales old strokes", async () => {
  const fresh = await openDb({ url: "" });
  await migrate(fresh);
  await fresh.query("DELETE FROM schema_migrations WHERE id = 5");
  await fresh.query("ALTER TABLE attempts DROP COLUMN rough_notes");
  await fresh.query(`INSERT INTO attempts (problem_id, n, rough_text, rough_sketch) VALUES ('chess', 1, 'line one\nline two', '[{"c":"red","w":3,"p":[100,200,500,600]}]')`);
  await migrate(fresh);
  const { rows } = await fresh.query("SELECT rough_notes, rough_sketch FROM attempts WHERE problem_id = 'chess'");
  assert.deepEqual(rows[0].rough_notes, [{ id: "old", x: 40, y: 40, w: 560, text: "line one\nline two" }]);
  assert.deepEqual(rows[0].rough_sketch, [{ c: "red", w: 3, p: [120, 372, 600, 852] }]);
  await fresh.close();
});

test("bad input is rejected with a clear message", async () => {
  const r = await PR("logger").send({ steps: [1, 2, 0] }).expect(400);
  assert.match(r.body.error, /steps/);
  await A("logger").send({ filesTouched: -1 }).expect(400);
  await A("logger").send({ review: 5 }).expect(400);
  await A("nope").send({ review: "x" }).expect(404);
  await PR("nope").send({ steps: [0, 0, 0, 0, 0] }).expect(404);
  await PR("logger").set("Content-Type", "application/json").send("{bad").expect(400);
});

test("custom problems: create, twist sealed, delete; built-ins can't be deleted", async () => {
  await auth(request(app).post("/api/problems")).send({ title: "", requirements: ["a"] }).expect(400);
  await auth(request(app).post("/api/problems")).send({ title: "X", requirements: [] }).expect(400);
  const s = await auth(request(app).post("/api/problems")).send({ title: "Rooms", statement: "Book meeting rooms by the hour." }).expect(201);
  assert.equal(s.body.statement.context, "Book meeting rooms by the hour.");
  assert.deepEqual(s.body.requirements, []);
  await auth(request(app).delete(`/api/problems/${s.body.id}`)).expect(204);
  const r = await auth(request(app).post("/api/problems"))
    .send({ title: "Meeting rooms", requirements: ["Book a room", " ", "No overlaps"], twist: "Recurring bookings" }).expect(201);
  assert.match(r.body.id, /^custom-/);
  assert.deepEqual(r.body.requirements, ["Book a room", "No overlaps"]);
  assert.equal(r.body.twist, null);
  const list = (await auth(request(app).get("/api/problems"))).body;
  assert.equal(list.at(-1).id, r.body.id);
  await auth(request(app).delete("/api/problems/tic-tac-toe")).expect(409);
  await auth(request(app).delete(`/api/problems/${r.body.id}`)).expect(204);
  await auth(request(app).get(`/api/problems/${r.body.id}`)).expect(404);
});

test("export includes everything", async () => {
  const r = await auth(request(app).get("/api/export")).expect(200);
  assert.equal(r.body.problems.length, 20);
  assert.ok(r.body.progress.length > 0);
  assert.ok(r.body.attempts.some((a) => a.problem_id === "snake-ladder"));
  assert.match(r.headers["content-disposition"], /attachment/);
});

test("login is rate limited after 10 wrong tries", async () => {
  const fresh = createApp({ db, password: "pw-1234567890", secret: SECRET });
  for (let i = 0; i < 10; i++) await request(fresh).post("/api/login").send({ password: "x" }).expect(401);
  await request(fresh).post("/api/login").send({ password: "pw-1234567890" }).expect(429);
});

test("today() uses the app time zone, not the server's", () => {
  // 20:00 UTC on Jan 1 is already Jan 2 in India.
  assert.equal(P.today("Asia/Kolkata", new Date("2027-01-01T20:00:00Z")), "2027-01-02");
  assert.equal(P.addDays("2027-02-26", 7), "2027-03-05");
});
