{
const STEPS = ["Listed nouns and verbs", "Sketched classes on paper", "First version runs end to end", "Twist done", "Reviewed and compared, note written"];
const PN = { "strategy": "Strategy", "factory-method": "Factory method", "state": "State", "observer": "Observer", "decorator": "Decorator", "command": "Command", "chain-of-responsibility": "Chain of responsibility", "singleton": "Singleton", "builder": "Builder" };
const DIAG0 = "classDiagram\n  class Game {\n    +play()\n  }\n  class Board\n  Game --> Board";
const NEW = "__new";
const FILE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,79}$/;

let problems = [];          // summaries for the list (no worksheets)
const details = {};         // id -> full problem with attempts, fetched on open
const viewOf = {};          // id -> "first" | "redo" | "side" once a redo is finished
const activeFile = {};      // "id:n" -> index of the open code file
let pendingRefresh = [];    // editors built off-screen; they must re-measure once attached
let cur = null;

const $ = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, "0");
const fmt = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: "numeric", month: "short" }); };
const find = (id) => problems.find((p) => p.id === id);
const nSteps = (p) => p.progress.steps.filter(Boolean).length;
const slot = (n) => (n === 1 ? "first" : "redo");

function el(tag, attrs, text) {
  const e = document.createElement(tag);
  if (attrs) for (const k in attrs) e.setAttribute(k, attrs[k]);
  if (text != null) e.textContent = text;
  return e;
}
function setSync(t) { $("sync").textContent = t; }

// ---------- talking to the server ----------
async function api(method, url, body) {
  const r = await fetch(url, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 401) { location.href = "/login"; throw new Error("logged out"); }
  if (r.status === 204) return null;
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error || "Request failed"), { status: r.status });
  return data;
}

// Every save is queued under a key ("p:<id>" for the checkboxes, "a:<id>:<n>" for a
// worksheet) and sent as one PATCH of only the changed fields. Text waits for a
// pause in typing; checkboxes go at once. One request per key is in flight.
const queue = {}, timers = {}, inflight = {}, again = {}, target = {};
function enqueue(key, url, fields, delay) {
  target[key] = url;
  queue[key] = Object.assign(queue[key] || {}, fields);
  clearTimeout(timers[key]);
  timers[key] = setTimeout(() => flush(key), delay);
  setSync("Saving…");
}
function changeProgress(id, fields) {
  Object.assign(find(id).progress, fields);
  enqueue("p:" + id, `/api/problems/${encodeURIComponent(id)}/progress`, fields, 0);
  renderTop(); renderList();
}
function changeAttempt(id, n, fields, delay) {
  const a = details[id]?.attempts?.[slot(n)];
  if (a) Object.assign(a, fields);
  enqueue(`a:${id}:${n}`, `/api/problems/${encodeURIComponent(id)}/attempts/${n}`, fields, delay);
}
// The server answers with the whole problem. Keep any edits typed since the request left.
function absorb(view) {
  const id = view.id;
  for (const n of [1, 2]) {
    const pending = queue[`a:${id}:${n}`];
    const a = view.attempts?.[slot(n)];
    if (pending && a && !a.hidden) {
      const { addMins, ...rest } = pending;
      Object.assign(a, rest);
      if (addMins) a.mins = details[id]?.attempts?.[slot(n)]?.mins ?? a.mins; // keep the local running total
    }
  }
  if (queue["p:" + id]) Object.assign(view.progress, queue["p:" + id]);
  details[id] = view;
  const { attempts, ...summary } = view;
  const i = problems.findIndex((p) => p.id === id);
  if (i >= 0) problems[i] = summary;
}
async function flush(key) {
  if (inflight[key]) { again[key] = true; return; }
  const body = queue[key];
  if (!body) return;
  delete queue[key];
  inflight[key] = true;
  const id = key.split(":")[1];
  try {
    const view = await api("PATCH", target[key], body);
    absorb(view);
    renderTop(); renderList();
    // Checkbox saves can change what the page shows (twist opens, redo appears).
    if (key.startsWith("p:") && cur === id && !editing()) renderSheet();
    setSync(Object.keys(queue).length ? "Saving…" : "All changes saved");
  } catch (e) {
    if (e.status >= 400 && e.status < 500) {
      setSync(e.message);
      await refresh(id);
    } else {
      queue[key] = Object.assign(body, queue[key] || {}); // put it back, newer edits win
      setSync("Couldn't save. Retrying in a few seconds…");
      timers[key] = setTimeout(() => flush(key), 5000);
    }
  }
  inflight[key] = false;
  if (again[key]) { again[key] = false; flush(key); }
}
async function refresh(id) {
  if (!id || id === NEW) return;
  absorb(await api("GET", `/api/problems/${encodeURIComponent(id)}`));
  renderTop(); renderList();
  if (cur === id) renderSheet();
}
async function reload() {
  problems = await api("GET", "/api/problems");
  if (cur !== NEW && !find(cur)) cur = problems[0]?.id ?? null;
  renderTop(); renderList(); renderSheet();
}

// ---------- header and list ----------
function renderTop() {
  const done = problems.filter((p) => p.progress.steps[4]).length;
  const due = problems.filter((p) => p.progress.isDue).length;
  $("doneN").textContent = `${done}/${problems.length}`;
  $("redoN").textContent = due;
  $("barI").style.width = problems.length ? (done / problems.length) * 100 + "%" : "0";
}

function renderList() {
  const L = $("list");
  L.textContent = "";
  let last = "";
  for (const p of problems) {
    if (p.stageName !== last) { last = p.stageName; L.appendChild(el("h3", null, p.stageName)); }
    const b = el("button", { type: "button", class: "row" + (p.id === cur ? " on" : ""), id: "row-" + p.id });
    b.appendChild(el("span", { class: "t" }, p.title));
    if (p.progress.redoInProgress) b.appendChild(el("span", { class: "due" }, "redoing"));
    else if (p.progress.isDue) b.appendChild(el("span", { class: "due" }, "redo due"));
    else if (p.progress.redoneOn) b.appendChild(el("span", { class: "redone" }, "redone"));
    const dots = el("span", { class: "dots", "aria-label": `${nSteps(p)} of 5 steps` });
    for (let i = 0; i < 5; i++) dots.appendChild(el("i", p.progress.steps[i] ? { class: "f" } : null));
    b.appendChild(dots);
    b.addEventListener("click", () => open(p.id));
    L.appendChild(b);
  }
}

function open(id) {
  cur = id;
  try { localStorage.setItem("lld-cur", id); } catch {}
  renderList(); renderSheet();
  if (innerWidth < 820) $("sheet").scrollIntoView({ behavior: "smooth" });
}

// ---------- one problem ----------
function renderSheet() {
  const sh = $("sheet");
  sh.textContent = "";
  if (cur === NEW) return renderNewForm(sh);
  const p = find(cur);
  if (!p) { sh.appendChild(el("p", { class: "empty" }, "No problems yet.")); return; }
  const d = details[cur];
  if (!d) {
    sh.appendChild(el("h2", null, p.title));
    sh.appendChild(el("p", { class: "empty" }, "Loading worksheet…"));
    refresh(cur).catch((e) => setSync(e.message));
    return;
  }
  const s = d.progress;

  sh.appendChild(el("h2", null, d.title));
  sh.appendChild(el("div", { class: "meta" }, `${d.stageName} · step ${nSteps(d)} of 5`));

  let sec = el("div", { class: "sec" });
  sec.appendChild(el("h3", null, "Requirements"));
  const ul = el("ul");
  d.requirements.forEach((r) => ul.appendChild(el("li", null, r)));
  sec.appendChild(ul);
  sh.appendChild(sec);

  sec = el("div", { class: "sec" });
  sec.appendChild(el("h3", null, "The loop"));
  const box = el("div", { class: "steps" });
  STEPS.forEach((t, i) => {
    const lab = el("label");
    const cb = el("input", { type: "checkbox", id: "st-" + i });
    cb.checked = !!s.steps[i];
    if (i === 3 && !s.steps[2]) cb.disabled = true;
    cb.addEventListener("change", () => {
      const steps = [...s.steps];
      steps[i] = cb.checked ? 1 : 0;
      if (i === 2 && !cb.checked) steps[3] = 0;
      changeProgress(d.id, { steps });
    });
    lab.appendChild(cb);
    lab.appendChild(el("span", null, t));
    box.appendChild(lab);
  });
  sec.appendChild(box);
  sh.appendChild(sec);

  sec = el("div", { class: "sec" });
  const env = el("div", { class: "env" + (d.twistLocked ? "" : " open") });
  if (!d.twistLocked) {
    env.appendChild(el("b", null, "Change request"));
    env.appendChild(el("span", null, d.twist || "No twist written for this problem. Invent one: what's the most likely next requirement?"));
  } else {
    env.appendChild(el("b", null, "Change request sealed"));
    env.appendChild(el("span", { class: "hint" }, "Tick 'First version runs end to end' to open it. Design for the requirements above, not for a twist you guess."));
  }
  sec.appendChild(env);
  sh.appendChild(sec);

  if (d.hint || d.patterns.length) {
    sec = el("div", { class: "sec" });
    const det = el("details");
    det.appendChild(el("summary", null, "Stuck? A nudge, not an answer"));
    if (d.hint) det.appendChild(el("p", null, d.hint));
    if (d.patterns.length) {
      det.appendChild(el("p", { class: "hint" }, "Read these only after a first attempt:"));
      const lk = el("div", { class: "links" });
      d.patterns.forEach((k) => lk.appendChild(el("a", { href: "https://refactoring.guru/design-patterns/" + encodeURIComponent(k), target: "_blank", rel: "noopener" }, (PN[k] || k) + " (refactoring.guru)")));
      det.appendChild(lk);
    }
    sec.appendChild(det);
    sh.appendChild(sec);
  }

  // Which worksheet to show.
  let view = "first";
  if (s.redoInProgress) view = "redo";
  else if (s.redoneOn && d.attempts.redo) view = viewOf[d.id] || "redo";

  if (s.doneOn) sh.appendChild(redoCard(d, view));

  if (view === "side") sh.appendChild(compare(d));
  else {
    const n = view === "redo" ? 2 : 1;
    sh.appendChild(worksheet(d, d.attempts[slot(n)], n));
  }

  if (d.custom) sh.appendChild(deleteButton(d));
  const toRefresh = pendingRefresh; pendingRefresh = [];
  requestAnimationFrame(() => toRefresh.forEach((c) => c.refresh()));
  drawAllDiagrams();
  tick();
}

function redoCard(d, view) {
  const s = d.progress;
  const sec = el("div", { class: "sec redocard" + (s.redoInProgress ? " live" : "") });
  sec.appendChild(el("h3", null, "Redo from scratch"));
  const row = el("div", { class: "redo" });
  if (!s.redoStartedOn) {
    const due = s.isDue ? `Due since ${fmt(s.redoDue)}.` : `Due ${fmt(s.redoDue)}.`;
    row.appendChild(el("span", null, `${due} You get a blank worksheet, and your first attempt stays hidden until you finish.`));
    const b = el("button", { type: "button", class: s.isDue ? "primary" : "", id: "redo-start" }, s.isDue ? "Start redo" : "Start redo early");
    b.addEventListener("click", async () => {
      b.disabled = true;
      try { absorb(await api("POST", `/api/problems/${encodeURIComponent(d.id)}/redo`)); renderTop(); renderList(); renderSheet(); setSync("Redo started"); }
      catch (e) { setSync(e.message); b.disabled = false; }
    });
    row.appendChild(b);
  } else if (s.redoInProgress) {
    row.appendChild(el("span", null, `In progress since ${fmt(s.redoStartedOn)}. Your first attempt is hidden until you finish.`));
    const b = el("button", { type: "button", class: "primary", id: "redo-finish" }, "Finish redo");
    b.addEventListener("click", () => { viewOf[d.id] = "side"; changeProgress(d.id, { redone: true }); });
    row.appendChild(b);
  } else {
    row.appendChild(el("span", null, `Redone on ${fmt(s.redoneOn)}. Compare:`));
    const seg = el("div", { class: "seg", role: "group", "aria-label": "Which worksheet" });
    [["redo", "Redo"], ["first", "First attempt"], ["side", "Side by side"]].forEach(([v, label]) => {
      const b = el("button", { type: "button", "aria-pressed": String(view === v), id: "view-" + v }, label);
      b.addEventListener("click", () => { viewOf[d.id] = v; renderSheet(); });
      seg.appendChild(b);
    });
    row.appendChild(seg);
    const reopen = el("button", { type: "button", class: "small" }, "Reopen redo");
    reopen.addEventListener("click", () => changeProgress(d.id, { redone: false }));
    row.appendChild(reopen);
  }
  sec.appendChild(row);
  return sec;
}

// ---------- the worksheet: one section per step of the loop ----------
function worksheet(d, a, n) {
  const id = d.id;
  const wrap = el("div", { class: "ws" });
  wrap.appendChild(el("h3", { class: "wshead" }, n === 1 ? "Worksheet: first attempt" : "Worksheet: redo"));

  let sec = step("1", "Entities and actions", "Nouns tend to become classes or fields, verbs become methods. Write them before any class.");
  const g = el("div", { class: "grid2" });
  g.appendChild(textField(`nouns-${n}`, "Nouns (things)", a.nouns, (v) => changeAttempt(id, n, { nouns: v }, 800), "Board\nCell\nPlayer\nMove"));
  g.appendChild(textField(`verbs-${n}`, "Verbs (actions)", a.verbs, (v) => changeAttempt(id, n, { verbs: v }, 800), "place a mark\ncheck for a win\nswitch turn"));
  sec.appendChild(g);
  wrap.appendChild(sec);

  sec = step("2", "Class design", "Who owns what, who talks to whom, and which part is most likely to change.");
  sec.appendChild(textField(`design-${n}`, "Responsibilities and relationships", a.design, (v) => changeAttempt(id, n, { design: v }, 800),
    "Game owns Board and two Players.\nPlayer decides the next move; Board only knows cells.\nWinRule checks rows, columns, diagonals."));
  const df = textField(`diagram-${n}`, "Class diagram (Mermaid text)", a.diagram ?? "", (v) => { changeAttempt(id, n, { diagram: v }, 800); drawDiagSoon(`diag-${n}`, v); }, DIAG0, true);
  const help = el("div", { class: "hint" });
  help.appendChild(el("span", null, "The picture updates as you type. "));
  help.appendChild(el("a", { href: "https://mermaid.js.org/syntax/classDiagram.html", target: "_blank", rel: "noopener" }, "Class diagram syntax"));
  df.appendChild(help);
  df.appendChild(el("div", { class: "diag", id: `diag-${n}`, "data-src": a.diagram ?? "" }));
  sec.appendChild(df);
  wrap.appendChild(sec);

  sec = step("3", "Implementation", "Type it yourself. Tab indents, brackets close on their own. It doesn't run here; paste into your IDE to compile.");
  sec.appendChild(codeEditor(id, a, n));
  wrap.appendChild(sec);

  const twistOpen = n === 2 || !d.twistLocked;
  sec = step("4", "The twist", twistOpen ? "How did your design absorb the change request? What did you have to edit?" : "Opens with the change request once your first version runs.");
  if (twistOpen) {
    sec.appendChild(textField(`twist-${n}`, "What changed", a.twistNotes, (v) => changeAttempt(id, n, { twistNotes: v }, 800),
      "Added BotPlayer behind the Player interface. Game loop untouched. Board size moved into the constructor."));
    const g2 = el("div", { class: "grid2" });
    g2.appendChild(numField(`files-${n}`, "Files touched by the twist", a.filesTouched, (v) => changeAttempt(id, n, { filesTouched: v }, 700)));
    sec.appendChild(g2);
  }
  wrap.appendChild(sec);

  sec = step("5", "Review", "Compare with a reference solution. Note what broke and which principle would have saved you.");
  sec.appendChild(textField(`review-${n}`, "Review note", a.review, (v) => changeAttempt(id, n, { review: v }, 800),
    "3 lines is enough. E.g. win check lived in Game; N×N made me rewrite it; WinRule should have been its own class."));
  const g3 = el("div", { class: "grid2" });
  const mf = numField(`mins-${n}`, "Minutes spent", a.mins, (v) => changeAttempt(id, n, { mins: v }, 700));
  const tm = el("div", { class: "tm" });
  const mine = timer.on && timer.pid === id && timer.n === n;
  const tb = el("button", { type: "button", id: "tbtn" }, mine ? "Stop timer" : "Start timer");
  if (timer.on && !mine) tb.disabled = true;
  tb.addEventListener("click", () => toggleTimer(id, n));
  tm.appendChild(tb);
  tm.appendChild(el("span", { class: "clock", id: "clock" }, "0:00"));
  mf.appendChild(tm);
  g3.appendChild(mf);
  sec.appendChild(g3);
  wrap.appendChild(sec);
  return wrap;
}

function step(num, title, hint) {
  const sec = el("div", { class: "sec step" });
  const h = el("h3");
  h.appendChild(el("span", { class: "num" }, num));
  h.appendChild(document.createTextNode(title));
  sec.appendChild(h);
  if (hint) sec.appendChild(el("p", { class: "hint" }, hint));
  return sec;
}

function textField(id, label, val, onInput, ph, code) {
  const f = el("div", { class: "fld" });
  f.appendChild(el("label", { for: "f-" + id }, label));
  const inp = el("textarea", { id: "f-" + id, spellcheck: code ? "false" : "true" });
  if (code) inp.className = "code";
  if (ph) inp.placeholder = ph;
  inp.value = val ?? "";
  inp.addEventListener("input", () => onInput(inp.value));
  f.appendChild(inp);
  return f;
}

function numField(id, label, val, onValue) {
  const f = el("div", { class: "fld" });
  f.appendChild(el("label", { for: "f-" + id }, label));
  const inp = el("input", { id: "f-" + id, type: "number", min: "0", step: "1", inputmode: "numeric" });
  inp.value = val ?? "";
  const err = el("div", { class: "err" });
  inp.addEventListener("input", () => {
    err.textContent = "";
    if (inp.value === "") return onValue(null);
    const v = Number(inp.value);
    if (!Number.isInteger(v) || v < 0) { err.textContent = "Enter a whole number, 0 or more"; return; }
    onValue(v);
  });
  f.appendChild(inp);
  f.appendChild(err);
  return f;
}

// ---------- code editor with several files ----------
function codeEditor(id, a, n) {
  const key = `${id}:${n}`;
  const files = (a.code && a.code.length ? a.code : [{ name: "Main.java", code: "" }]).map((f) => ({ ...f }));
  let active = Math.min(activeFile[key] || 0, files.length - 1);
  const wrap = el("div", { class: "code-wrap" });
  const bar = el("div", { class: "tabs", role: "tablist", "aria-label": "Files" });
  const host = el("div", { class: "editor", id: `editor-${n}` });
  const msg = el("div", { class: "err", role: "alert" });
  wrap.append(bar, host, msg);

  const save = () => { a.code = files.map((f) => ({ name: f.name, code: f.code })); changeAttempt(id, n, { code: a.code }, 900); };

  // CodeMirror keeps one document per file so undo history stays per file.
  let cm = null, docs = [];
  if (window.CodeMirror) {
    docs = files.map((f) => CodeMirror.Doc(f.code, "text/x-java"));
    cm = CodeMirror(host, {
      value: "", mode: "text/x-java", lineNumbers: true, indentUnit: 4, tabSize: 4, indentWithTabs: false,
      matchBrackets: true, autoCloseBrackets: true, viewportMargin: Infinity, lineWrapping: false,
      extraKeys: {
        Tab: (c) => (c.somethingSelected() ? c.indentSelection("add") : c.replaceSelection("    ", "end")),
        "Shift-Tab": (c) => c.indentSelection("subtract"),
      },
    });
    cm.swapDoc(docs[active]);
    pendingRefresh.push(cm);
    cm.on("change", () => { files[active].code = cm.getValue(); save(); });
  } else {
    const ta = el("textarea", { class: "code", spellcheck: "false", "aria-label": "Code" });
    ta.value = files[active].code;
    ta.addEventListener("input", () => { files[active].code = ta.value; save(); });
    host.appendChild(ta);
  }
  const show = (i) => {
    active = i; activeFile[key] = i;
    if (cm) { cm.swapDoc(docs[i]); cm.focus(); }
    else host.querySelector("textarea").value = files[i].code;
    drawTabs();
  };
  const valid = (name, except) => {
    if (!FILE_NAME.test(name)) return "Use letters, digits, _ . - only, like Board.java";
    const clash = files.find((f, i) => i !== except && f.name.toLowerCase() === name.toLowerCase());
    if (clash) return `There's already a file called ${clash.name}`;
    return "";
  };
  // Inline name box used by both "New file" and "Rename".
  const askName = (initial, onOk, except) => {
    bar.textContent = "";
    const inp = el("input", { type: "text", class: "fname", "aria-label": "File name", value: initial, spellcheck: "false" });
    const ok = el("button", { type: "button", class: "small primary" }, "OK");
    const cancel = el("button", { type: "button", class: "small" }, "Cancel");
    const go = () => { const v = inp.value.trim(); const e = valid(v, except); if (e) { msg.textContent = e; inp.focus(); return; } msg.textContent = ""; onOk(v); };
    ok.addEventListener("click", go);
    cancel.addEventListener("click", () => { msg.textContent = ""; drawTabs(); });
    inp.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); go(); } if (e.key === "Escape") { msg.textContent = ""; drawTabs(); } });
    inp.addEventListener("input", () => (msg.textContent = ""));
    bar.append(inp, ok, cancel);
    inp.focus();
    inp.setSelectionRange(0, Math.max(0, initial.lastIndexOf(".")));
  };
  let armed = false, armT;
  function drawTabs() {
    bar.textContent = "";
    files.forEach((f, i) => {
      const t = el("button", { type: "button", role: "tab", class: "tab", "aria-selected": String(i === active) }, f.name);
      t.addEventListener("click", () => show(i));
      bar.appendChild(t);
    });
    const add = el("button", { type: "button", class: "small", id: `addfile-${n}` }, "+ File");
    add.addEventListener("click", () => {
      let k = 1, name = "NewClass.java";
      while (valid(name, -1)) name = `NewClass${++k}.java`;
      askName(name, (v) => { files.push({ name: v, code: "" }); if (cm) docs.push(CodeMirror.Doc("", "text/x-java")); save(); show(files.length - 1); }, -1);
    });
    const ren = el("button", { type: "button", class: "small" }, "Rename");
    ren.addEventListener("click", () => askName(files[active].name, (v) => { files[active].name = v; save(); drawTabs(); }, active));
    const del = el("button", { type: "button", class: "small danger" }, "Delete file");
    del.disabled = files.length < 2;
    del.title = files.length < 2 ? "A worksheet keeps at least one file" : "";
    del.addEventListener("click", () => {
      if (!armed) { armed = true; del.textContent = `Delete ${files[active].name}?`; armT = setTimeout(() => { armed = false; drawTabs(); }, 4000); return; }
      clearTimeout(armT); armed = false;
      files.splice(active, 1); if (cm) docs.splice(active, 1);
      save(); show(Math.max(0, active - 1));
    });
    const sp = el("span", { class: "sp" });
    bar.append(add, sp, ren, del);
  }
  drawTabs();
  return wrap;
}

// ---------- side-by-side comparison after a redo ----------
function compare(d) {
  const wrap = el("div", { class: "sec cmp" });
  for (const [label, a] of [["First attempt", d.attempts.first], ["Redo", d.attempts.redo]]) {
    const col = el("div", { class: "cmpcol" });
    col.appendChild(el("h3", null, label));
    const block = (title, text) => {
      col.appendChild(el("div", { class: "cmplab" }, title));
      col.appendChild(el("pre", { class: "cmptext" + (text ? "" : " empty") }, text || "(empty)"));
    };
    block("Nouns", a.nouns); block("Verbs", a.verbs); block("Responsibilities", a.design);
    col.appendChild(el("div", { class: "cmplab" }, "Class diagram"));
    col.appendChild(el("div", { class: "diag", "data-src": a.diagram || "" }));
    col.appendChild(el("div", { class: "cmplab" }, `Code (${a.code.length} file${a.code.length === 1 ? "" : "s"})`));
    if (!a.code.length) col.appendChild(el("pre", { class: "cmptext empty" }, "(empty)"));
    a.code.forEach((f) => { col.appendChild(el("div", { class: "fnm" }, f.name)); col.appendChild(el("pre", { class: "cmpcode" }, f.code || " ")); });
    block("Twist: what changed", a.twistNotes);
    block("Review", a.review);
    col.appendChild(el("p", { class: "hint" }, `Files touched: ${a.filesTouched ?? "not noted"} · Minutes: ${a.mins ?? "not noted"}`));
    wrap.appendChild(col);
  }
  return wrap;
}

function deleteButton(d) {
  const sec = el("div", { class: "sec" });
  const del = el("button", { type: "button", class: "danger", id: "del" }, "Delete this problem");
  let armed = false, t;
  del.addEventListener("click", async () => {
    if (!armed) { armed = true; del.textContent = "Click again to delete for good"; t = setTimeout(() => { armed = false; del.textContent = "Delete this problem"; }, 4000); return; }
    clearTimeout(t);
    del.disabled = true;
    try { await api("DELETE", `/api/problems/${encodeURIComponent(d.id)}`); delete details[d.id]; cur = null; await reload(); setSync("Problem deleted"); }
    catch (e) { setSync(e.message); del.disabled = false; }
  });
  sec.appendChild(del);
  return sec;
}

// ---------- add your own problem ----------
function renderNewForm(sh) {
  sh.appendChild(el("h2", null, "Add your own problem"));
  sh.appendChild(el("p", { class: "meta" }, "For problems you meet in interviews or on other sites. The twist stays sealed until your first version runs, same as the built-in ones."));
  const form = el("form", { class: "form sec", novalidate: "" });
  const fields = [
    ["title", "Title", "input", "e.g. Meeting room scheduler"],
    ["requirements", "Requirements, one per line", "textarea", "Book a room for a time slot\nNo overlapping bookings\nList free rooms for a slot"],
    ["twist", "Twist (optional; write it now, it's hidden until step 3)", "textarea", "e.g. Recurring weekly bookings"],
    ["hint", "Nudge for when you're stuck (optional)", "textarea", ""],
  ];
  for (const [k, label, tag, ph] of fields) {
    const f = el("div", { class: "fld" });
    f.appendChild(el("label", { for: "n-" + k }, label));
    const inp = el(tag, { id: "n-" + k });
    if (ph) inp.placeholder = ph;
    f.appendChild(inp);
    form.appendChild(f);
  }
  const err = el("div", { class: "err", role: "alert" });
  const actions = el("div", { class: "actions" });
  const save = el("button", { type: "submit", class: "primary" }, "Add problem");
  const cancel = el("button", { type: "button" }, "Cancel");
  cancel.addEventListener("click", () => open(problems[0]?.id));
  actions.append(save, cancel);
  form.append(err, actions);
  form.addEventListener("input", () => (err.textContent = ""));
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const title = $("n-title").value.trim();
    const requirements = $("n-requirements").value.split("\n").map((x) => x.trim()).filter(Boolean);
    if (!title) { err.textContent = "Give it a title"; $("n-title").focus(); return; }
    if (!requirements.length) { err.textContent = "Add at least one requirement"; $("n-requirements").focus(); return; }
    save.disabled = true;
    try {
      const p = await api("POST", "/api/problems", { title, requirements, twist: $("n-twist").value, hint: $("n-hint").value });
      absorb(p);
      await reload();
      open(p.id);
      setSync("Problem added");
    } catch (ex) { err.textContent = ex.message; save.disabled = false; }
  });
  sh.appendChild(form);
  $("n-title").focus();
}

// ---------- diagrams ----------
let dn = 0;
const diagTimers = {};
function drawDiagSoon(boxId, src) {
  clearTimeout(diagTimers[boxId]);
  diagTimers[boxId] = setTimeout(() => { const b = $(boxId); if (b) drawInto(b, src); }, 600);
}
function drawAllDiagrams() { document.querySelectorAll("#sheet .diag").forEach((b) => drawInto(b, b.dataset.src || "")); }
async function drawInto(box, raw) {
  if (!window.mermaid) { box.textContent = "Diagram preview unavailable."; return; }
  const src = raw.trim();
  if (!src) { box.textContent = ""; box.appendChild(el("span", { class: "hint" }, "(no diagram)")); return; }
  try {
    await mermaid.parse(src);
    const { svg } = await mermaid.render("mm" + ++dn, src);
    box.innerHTML = svg; // mermaid runs with securityLevel "strict" and sanitizes its output
  } catch (e) {
    box.textContent = "";
    box.appendChild(el("div", { class: "err" }, "Can't draw this yet: " + String(e.message || e).split("\n")[0]));
  }
}

// ---------- timer ----------
const timer = { on: false, start: 0, pid: null, n: 1 };
function toggleTimer(pid, n) {
  if (!timer.on) {
    Object.assign(timer, { on: true, start: Date.now(), pid, n });
  } else {
    const m = Math.round((Date.now() - timer.start) / 60000);
    const { pid: id, n: tn } = timer;
    timer.on = false;
    const a = details[id]?.attempts?.[slot(tn)];
    if (a && !a.hidden && m > 0) {
      a.mins = (a.mins || 0) + m;
      enqueue(`a:${id}:${tn}`, `/api/problems/${encodeURIComponent(id)}/attempts/${tn}`, { addMins: m }, 0);
    }
  }
  if (!editing()) renderSheet();
}
function tick() {
  const c = $("clock");
  if (!c) return;
  if (timer.on && timer.pid === cur) {
    const s = Math.floor((Date.now() - timer.start) / 1000);
    c.textContent = `${Math.floor(s / 60)}:${pad(s % 60)}` + (s >= 5400 ? " (90 min up)" : "");
  } else c.textContent = timer.on ? `running on ${find(timer.pid)?.title ?? "another problem"}` : "0:00";
}
setInterval(tick, 1000);
addEventListener("beforeunload", (e) => {
  if (timer.on || Object.keys(queue).length) { e.preventDefault(); e.returnValue = ""; }
});

function editing() {
  const a = document.activeElement;
  return a && $("sheet").contains(a) && (a.tagName === "TEXTAREA" || (a.tagName === "INPUT" && a.type !== "checkbox"));
}

// ---------- start ----------
$("addBtn").addEventListener("click", () => open(NEW));
$("logout").addEventListener("click", async () => { await api("POST", "/api/logout").catch(() => {}); location.href = "/login"; });
if (window.mermaid) mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "neutral" });
try { cur = localStorage.getItem("lld-cur"); } catch {}
reload()
  .then(() => setSync("All changes saved"))
  .catch(() => setSync("Can't reach the server. If it was asleep, refresh in a few seconds."));
}
