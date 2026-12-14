{
const STEPS = ["Wrote requirements, nouns and verbs", "Sketched classes on paper", "First version runs end to end", "Twist done", "Reviewed and compared, note written"];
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
  renderSheetInner();
  renderRough();
  if (isRoughOpen() && R.id && details[R.id]) fillStatement(details[R.id]); // e.g. the twist just opened
}
function renderSheetInner() {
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
  if (d.statement) {
    sec.appendChild(el("h3", null, "Problem statement"));
    sec.appendChild(statementBlock(d));
    if (d.requirements.length) {
      const ref = el("details", { class: "ref" });
      ref.appendChild(el("summary", null, "Compare with our requirements (open after writing yours)"));
      const ul = el("ul");
      d.requirements.forEach((r) => ul.appendChild(el("li", null, r)));
      ref.appendChild(ul);
      sec.appendChild(ref);
    }
  } else {
    sec.appendChild(el("h3", null, "Requirements"));
    const ul = el("ul");
    d.requirements.forEach((r) => ul.appendChild(el("li", null, r)));
    sec.appendChild(ul);
  }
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

  const view = currentView(d);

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

// The interviewer's side of the conversation: opening line, scenario, answers, limits.
function statementBlock(d) {
  const st = d.statement;
  const box = el("div", { class: "stmt" });
  box.appendChild(el("p", { class: "brief" }, `"${st.brief}"`));
  if (st.context) box.appendChild(el("p", null, st.context));
  if (st.clarifications?.length) {
    box.appendChild(el("div", { class: "stlab" }, "What the interviewer said when asked"));
    const dl = el("dl", { class: "qa" });
    st.clarifications.forEach(([q, a]) => { dl.appendChild(el("dt", null, q)); dl.appendChild(el("dd", null, a)); });
    box.appendChild(dl);
  }
  if (st.outOfScope?.length) {
    box.appendChild(el("div", { class: "stlab" }, "Out of scope"));
    const ul = el("ul");
    st.outOfScope.forEach((x) => ul.appendChild(el("li", null, x)));
    box.appendChild(ul);
  }
  return box;
}

// Which worksheet the page shows: the redo while it's in progress, your choice after.
function currentView(d) {
  const s = d.progress;
  if (s.redoInProgress) return "redo";
  if (s.redoneOn && d.attempts.redo) return viewOf[d.id] || "redo";
  return "first";
}

// ---------- the worksheet: one section per step of the loop ----------
function worksheet(d, a, n) {
  const id = d.id;
  const wrap = el("div", { class: "ws" });
  wrap.appendChild(el("h3", { class: "wshead" }, n === 1 ? "Worksheet: first attempt" : "Worksheet: redo"));

  let sec = step("1", "Requirements", "Turn the statement into a list: what the system must do, and the limits it works within. One per line.");
  const gr = el("div", { class: "grid2" });
  gr.appendChild(textField(`functional-${n}`, "Functional (what it does)", a.functional, (v) => changeAttempt(id, n, { functional: v }, 800),
    "Players take turns placing X or O\nReject a move on a taken cell\nDetect win and draw"));
  gr.appendChild(textField(`nonfunctional-${n}`, "Non-functional and constraints", a.nonfunctional, (v) => changeAttempt(id, n, { nonfunctional: v }, 800),
    "Runs in the terminal\nOne machine, no network\nEasy to add new rules"));
  sec.appendChild(gr);
  wrap.appendChild(sec);

  sec = step("2", "Entities and actions", "Pick the nouns and verbs out of your requirements. Nouns tend to become classes or fields, verbs become methods.");
  const g = el("div", { class: "grid2" });
  g.appendChild(textField(`nouns-${n}`, "Nouns (things)", a.nouns, (v) => changeAttempt(id, n, { nouns: v }, 800), "Board\nCell\nPlayer\nMove"));
  g.appendChild(textField(`verbs-${n}`, "Verbs (actions)", a.verbs, (v) => changeAttempt(id, n, { verbs: v }, 800), "place a mark\ncheck for a win\nswitch turn"));
  sec.appendChild(g);
  wrap.appendChild(sec);

  sec = step("3", "Class design", "Who owns what, who talks to whom, and which part is most likely to change.");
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

  sec = step("4", "Implementation", "Type it yourself. Tab indents, brackets close on their own. It doesn't run here; paste into your IDE to compile.");
  sec.appendChild(codeEditor(id, a, n));
  wrap.appendChild(sec);

  const twistOpen = n === 2 || !d.twistLocked;
  sec = step("5", "The twist", twistOpen ? "How did your design absorb the change request? What did you have to edit?" : "Opens with the change request once your first version runs.");
  if (twistOpen) {
    sec.appendChild(textField(`twist-${n}`, "What changed", a.twistNotes, (v) => changeAttempt(id, n, { twistNotes: v }, 800),
      "Added BotPlayer behind the Player interface. Game loop untouched. Board size moved into the constructor."));
    const g2 = el("div", { class: "grid2" });
    g2.appendChild(numField(`files-${n}`, "Files touched by the twist", a.filesTouched, (v) => changeAttempt(id, n, { filesTouched: v }, 700)));
    sec.appendChild(g2);
  }
  wrap.appendChild(sec);

  sec = step("6", "Review", "Compare with a reference solution. Note what broke and which principle would have saved you.");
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
    block("Functional requirements", a.functional); block("Non-functional and constraints", a.nonfunctional);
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
    ["statement", "Problem statement, as the interviewer gave it", "textarea", "Design a meeting room booking system for an office. Rooms have a capacity..."],
    ["requirements", "Reference requirements, one per line (optional)", "textarea", "Book a room for a time slot\nNo overlapping bookings\nList free rooms for a slot"],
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
    const statement = $("n-statement").value.trim();
    if (!requirements.length && !statement) { err.textContent = "Add the problem statement or at least one requirement"; $("n-statement").focus(); return; }
    save.disabled = true;
    try {
      const p = await api("POST", "/api/problems", { title, statement, requirements, twist: $("n-twist").value, hint: $("n-hint").value });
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


// ---------- rough sheet: text, code, drawing on one full-screen page, one per attempt ----------
// It follows whichever worksheet is on screen (side by side counts as the redo).
// Everything is stored in sheet units: the page is 1200 wide and grows downward.
// On screen it's drawn at zoom z, so 1 unit = z CSS pixels. Nothing uses CSS
// transforms (the code editor measures text and needs real sizes), so zooming
// re-lays out boxes, fonts and the canvas at the new size.
const PAGE_W = 1200;
const ZOOMS = [0.5, 0.67, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
const R = {
  key: null, id: null, n: 1, tool: "pointer", color: "ink", width: 3,
  strokes: [], notes: [], codes: [], undo: [], live: null, erased: null,
  h: 1200, z: 1, sel: null, lastSrc: null, cms: new Map(),
};
const roughEl = $("rough"), page = $("roughPage"), layer = $("roughNotes"), canvas = $("roughCanvas"), ctx = canvas.getContext("2d");
const scroller = $("roughScroll");
const TARGETS = [["functional", "To: Functional"], ["nonfunctional", "To: Non-functional"], ["nouns", "To: Nouns"], ["verbs", "To: Verbs"], ["design", "To: Design notes"], ["twistNotes", "To: Twist notes"], ["review", "To: Review"]];
const DOM_ID = { functional: "functional", nonfunctional: "nonfunctional", nouns: "nouns", verbs: "verbs", design: "design", twistNotes: "twist", review: "review" };
try { const z = Number(localStorage.getItem("lld-zoom")); if (ZOOMS.includes(z)) R.z = z; } catch {}

const roughAttempt = () => details[R.id]?.attempts?.[slot(R.n)];
const usable = () => { const a = roughAttempt(); return Boolean(a && !a.hidden); };
const isRoughOpen = () => !roughEl.hidden;
const typingIn = (e) => e && (/^(TEXTAREA|INPUT|SELECT)$/.test(e.tagName) || e.isContentEditable);

function setRoughOpen(open) {
  roughEl.hidden = !open;
  $("roughToggle").hidden = open;
  $("roughToggle").setAttribute("aria-expanded", String(open));
  document.body.style.overflow = open ? "hidden" : "";
  try { localStorage.setItem("lld-rough", open ? "1" : "0"); } catch {}
  if (open) { R.key = null; renderRough(); scroller.focus({ preventScroll: true }); }
  else { $("pageMenu").open = false; $("roughToggle").focus(); }
}

function renderRough() {
  if (!isRoughOpen()) return;
  const d = cur && cur !== NEW ? details[cur] : null;
  const n = d ? (currentView(d) === "first" ? 1 : 2) : 1;
  const key = d ? `${d.id}:${n}` : null;
  if (key === R.key) return; // same sheet: never reset what's being typed or drawn
  R.key = key; R.id = d?.id ?? null; R.n = n; R.undo = []; R.live = null; R.lastSrc = null; R.sel = null;
  const a = d && d.attempts[slot(n)];
  const ok = Boolean(a && !a.hidden);
  $("roughTitle").textContent = d ? `${d.title}${n === 2 ? " (redo)" : ""}` : "Open a problem first";
  $("roughTitle").title = d ? `Rough page: ${d.title}` : "";
  R.strokes = ok ? (a.roughSketch || []).map((st) => ({ ...st, p: [...st.p] })) : [];
  R.notes = ok ? (a.roughNotes || []).map((t) => ({ ...t })) : [];
  R.codes = ok ? (a.roughCode || []).map((c) => ({ ...c })) : [];
  const sel = $("roughTarget");
  sel.textContent = "";
  const twistOpen = d && (n === 2 || !d.twistLocked);
  for (const [k, label] of TARGETS) if (k !== "twistNotes" || twistOpen) sel.appendChild(el("option", { value: k }, label));
  $("roughMsg").textContent = "";
  rebuildBoxes();
  fillStatement(d);
  R.h = 0;
  applyZoom();
}

function rebuildBoxes() {
  R.cms.clear();
  layer.textContent = "";
  R.notes.forEach((t) => layer.appendChild(noteEl(t)));
  R.codes.forEach((c) => layer.appendChild(codeEl(c)));
}

// --- zoom ---
function place(box, t) {
  const z = R.z;
  box.style.left = t.x * z + "px";
  box.style.top = t.y * z + "px";
  box.style.width = t.w * z + "px";
  if (t.h != null) box.style.height = t.h * z + "px";
}
function applyZoom() {
  page.style.setProperty("--z", R.z);
  page.style.width = PAGE_W * R.z + "px";
  $("zoomReset").textContent = Math.round(R.z * 100) + "%";
  for (const box of layer.children) {
    const t = R.notes.find((x) => x.id === box.dataset.id) || R.codes.find((x) => x.id === box.dataset.id);
    if (!t) continue;
    place(box, t);
    const ta = box.querySelector("textarea");
    if (ta) autosize(ta);
  }
  R.cms.forEach((cm) => cm.refresh());
  R.h = 0; // recompute the height in units, then size page and canvas for this zoom
  fitHeight();
}
function setZoom(z, anchor) {
  z = Math.min(2, Math.max(0.5, z));
  if (z === R.z) return;
  // Keep the point under the cursor (or the screen centre) where it is.
  const sr = scroller.getBoundingClientRect();
  const ax = anchor ? anchor.x : sr.left + sr.width / 2, ay = anchor ? anchor.y : sr.top + sr.height / 2;
  const before = page.getBoundingClientRect();
  const ux = (ax - before.left) / R.z, uy = (ay - before.top) / R.z;
  R.z = z;
  try { localStorage.setItem("lld-zoom", String(z)); } catch {}
  applyZoom();
  const after = page.getBoundingClientRect();
  scroller.scrollLeft += after.left + ux * z - ax;
  scroller.scrollTop += after.top + uy * z - ay;
}
const stepZoom = (dir, anchor) => {
  const i = ZOOMS.findIndex((v) => v >= R.z - 1e-9);
  setZoom(ZOOMS[Math.min(ZOOMS.length - 1, Math.max(0, (i < 0 ? 4 : i) + dir))], anchor);
};
$("zoomIn").addEventListener("click", () => stepZoom(1));
$("zoomOut").addEventListener("click", () => stepZoom(-1));
$("zoomReset").addEventListener("click", () => setZoom(1));
scroller.addEventListener("wheel", (e) => {
  if (!(e.ctrlKey || e.metaKey)) return; // pinch on a trackpad also arrives as ctrl+wheel
  e.preventDefault();
  setZoom(Math.round(R.z * Math.exp(-e.deltaY * 0.01) * 100) / 100, { x: e.clientX, y: e.clientY });
}, { passive: false });

// --- page height: always at least a screen, and 800 units of room below the lowest thing ---
function contentBottom() {
  let y = 0;
  for (const st of R.strokes) for (let i = 1; i < st.p.length; i += 2) if (st.p[i] > y) y = st.p[i];
  for (const t of R.notes) { const e = layer.querySelector(`[data-id="${t.id}"]`); y = Math.max(y, t.y + (e ? e.offsetHeight / R.z : 40)); }
  for (const c of R.codes) y = Math.max(y, c.y + c.h);
  return y;
}
function fitHeight(atLeast = 0) {
  const want = Math.max(1200, (scroller.clientHeight - 34) / R.z, contentBottom() + 800, atLeast + 800);
  if (want <= R.h) return;
  R.h = Math.ceil(want / 400) * 400; // grow in steps so the canvas isn't rebuilt on every stroke
  page.style.height = R.h * R.z + "px";
  sizeCanvas();
}
function sizeCanvas() {
  if (!R.h) return;
  const cssW = PAGE_W * R.z, cssH = R.h * R.z;
  // Sharp on high-density screens, but capped so a long page at high zoom stays light on memory.
  const k = Math.min(window.devicePixelRatio || 1, Math.sqrt(24e6 / (cssW * cssH)));
  canvas.width = Math.round(cssW * k);
  canvas.height = Math.round(cssH * k);
  canvas.style.width = cssW + "px";
  canvas.style.height = cssH + "px";
  ctx.setTransform(R.z * k, 0, 0, R.z * k, 0, 0); // draw in sheet units
  redraw();
}

// --- saving ---
const clone = (arr) => arr.map((x) => ({ ...x }));
function saveNotes() { if (R.id) changeAttempt(R.id, R.n, { roughNotes: clone(R.notes) }, 800); }
function saveCodes() { if (R.id) changeAttempt(R.id, R.n, { roughCode: clone(R.codes) }, 800); }
function saveSketch() {
  if (R.id) changeAttempt(R.id, R.n, { roughSketch: R.strokes.map((st) => ({ c: st.c, w: st.w, p: st.p.map(Math.round) })) }, 1000);
}
const newId = () => Math.random().toString(36).slice(2, 10);

// --- selection (pointer tool) ---
function select(sel) {
  R.sel = sel;
  for (const b of layer.children) b.classList.toggle("sel", Boolean(sel && sel.kind !== "stroke" && sel.item.id === b.dataset.id));
  redraw();
}
function deleteSelected() {
  const s = R.sel;
  if (!s) return;
  if (s.kind === "stroke") {
    const i = R.strokes.indexOf(s.item);
    if (i >= 0) { R.strokes.splice(i, 1); R.undo.push({ t: "erase", items: [{ i, st: s.item }] }); saveSketch(); }
  } else {
    const list = s.kind === "note" ? R.notes : R.codes;
    const i = list.indexOf(s.item);
    if (i >= 0) {
      list.splice(i, 1);
      layer.querySelector(`[data-id="${s.item.id}"]`)?.remove();
      R.cms.delete(s.item.id);
      R.undo.push({ t: "del", kind: s.kind, i, item: s.item });
      s.kind === "note" ? saveNotes() : saveCodes();
    }
  }
  select(null);
}
// Double-click with the pointer: edit, with the cursor where you clicked.
function startEditing(box, e) {
  box.classList.add("editing");
  const cm = R.cms.get(box.dataset.id);
  if (cm) {
    cm.focus();
    if (e) cm.setCursor(cm.coordsChar({ left: e.clientX, top: e.clientY }, "window"));
    return;
  }
  const ta = box.querySelector("textarea");
  if (!ta) return;
  ta.focus();
  // Textareas can't map a point to a character directly, so ask the browser where the click landed.
  const pos = e && document.caretPositionFromPoint?.(e.clientX, e.clientY);
  const at = pos && pos.offsetNode && ta.contains(pos.offsetNode) ? pos.offset : ta.value.length;
  ta.setSelectionRange(at, at);
}
// Drag helper: calls onMove with the pointer's movement in sheet units.
function drag(handle, e, onMove, onEnd) {
  e.preventDefault(); e.stopPropagation();
  handle.setPointerCapture(e.pointerId);
  const x0 = e.clientX, y0 = e.clientY;
  let moved = false;
  const move = (ev) => {
    const dx = (ev.clientX - x0) / R.z, dy = (ev.clientY - y0) / R.z;
    if (!moved && Math.hypot(dx, dy) * R.z < 3) return; // a click, not a drag
    moved = true;
    onMove(dx, dy);
  };
  const up = () => {
    handle.removeEventListener("pointermove", move);
    handle.removeEventListener("pointerup", up);
    handle.removeEventListener("pointercancel", up);
    onEnd(moved);
  };
  handle.addEventListener("pointermove", move);
  handle.addEventListener("pointerup", up);
  handle.addEventListener("pointercancel", up);
}
// Moving a note or code box by any handle (or its whole body with the pointer tool).
function moveBox(box, t, e, save) {
  const sx = t.x, sy = t.y;
  drag(box, e, (dx, dy) => {
    t.x = Math.round(Math.min(Math.max(sx + dx, 0), PAGE_W - 60));
    t.y = Math.round(Math.max(sy + dy, 0));
    place(box, t);
  }, (moved) => { if (moved) { fitHeight(t.y + box.offsetHeight / R.z); save(); } });
}

// --- text notes ---
function autosize(ta) { ta.style.height = "auto"; ta.style.height = ta.scrollHeight + 2 + "px"; }
function noteEl(t) {
  const box = el("div", { class: "note", "data-id": t.id });
  const ta = el("textarea", { spellcheck: "true", rows: "1", "aria-label": "Note" });
  ta.value = t.text;
  const grip = el("div", { class: "grip", title: "Drag to move" });
  const wgrip = el("div", { class: "wgrip", title: "Drag to change width" });
  box.append(grip, ta, wgrip);
  place(box, t);
  requestAnimationFrame(() => autosize(ta));
  ["focus", "select", "keyup", "mouseup"].forEach((ev) => ta.addEventListener(ev, () => (R.lastSrc = { ta })));
  ta.addEventListener("input", () => { t.text = ta.value; autosize(ta); fitHeight(t.y + box.offsetHeight / R.z); saveNotes(); });
  ta.addEventListener("blur", () => {
    box.classList.remove("editing");
    if (ta.value.trim()) return;
    // An empty note disappears when you click away.
    R.notes = R.notes.filter((x) => x !== t); box.remove();
    if (R.lastSrc?.ta === ta) R.lastSrc = null;
    if (R.sel?.item === t) select(null);
    saveNotes();
  });
  ta.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); ta.blur(); } });
  grip.addEventListener("pointerdown", (e) => moveBox(box, t, e, saveNotes));
  wgrip.addEventListener("pointerdown", (e) => {
    const sw = t.w;
    drag(wgrip, e, (dx) => { t.w = Math.round(Math.min(Math.max(sw + dx, 80), PAGE_W - t.x)); place(box, t); autosize(ta); }, (m) => m && saveNotes());
  });
  box.addEventListener("pointerdown", (e) => {
    if (R.tool !== "pointer" || box.classList.contains("editing") || e.target === grip || e.target === wgrip) return;
    select({ kind: "note", item: t });
    moveBox(box, t, e, saveNotes);
  });
  box.addEventListener("dblclick", (e) => { if (R.tool === "pointer") startEditing(box, e); });
  return box;
}

// --- code boxes: a small editor with brackets, indenting and highlighting ---
// Indenting for pseudocode, close to what LeetCode's editor does:
//   Enter keeps the current indent, adds a level after { ( [ or :,
//   and opens a block when pressed between a pair like {|};
//   typing } ) ] on an empty line steps back a level;
//   Backspace inside leading spaces removes a whole level.
const IND = "    ";
const PAIRS = { "{": "}", "(": ")", "[": "]" };
const PSEUDO_KEYS = {
  Tab: (ed) => (ed.somethingSelected() ? ed.indentSelection("add") : ed.replaceSelection(IND, "end")),
  "Shift-Tab": (ed) => ed.indentSelection("subtract"),
  Enter: (ed) => {
    if (ed.somethingSelected()) ed.replaceSelection("");
    const pos = ed.getCursor(), line = ed.getLine(pos.line);
    const before = line.slice(0, pos.ch), after = line.slice(pos.ch);
    const base = before.match(/^\s*/)[0];
    const last = before.trimEnd().slice(-1);
    if (PAIRS[last] && after.trimStart().startsWith(PAIRS[last])) {
      // {|}  ->  {\n    |\n}
      ed.replaceRange("\n" + base + IND + "\n" + base, pos, { line: pos.line, ch: pos.ch + after.length - after.trimStart().length });
      ed.setCursor({ line: pos.line + 1, ch: base.length + IND.length });
      return;
    }
    const extra = PAIRS[last] || last === ":" ? IND : "";
    ed.replaceRange("\n" + base + extra, pos, { line: pos.line, ch: pos.ch + after.length - after.trimStart().length });
  },
  Backspace: (ed) => {
    if (ed.somethingSelected()) return CodeMirror.Pass;
    const pos = ed.getCursor(), before = ed.getLine(pos.line).slice(0, pos.ch);
    if (!before || /\S/.test(before)) return CodeMirror.Pass;
    const cut = before.length % IND.length || IND.length;
    ed.replaceRange("", { line: pos.line, ch: pos.ch - cut }, pos);
  },
};
for (const close of ["}", ")", "]"]) {
  PSEUDO_KEYS[`'${close}'`] = (ed) => {
    const pos = ed.getCursor(), line = ed.getLine(pos.line);
    if (ed.somethingSelected() || line.charAt(pos.ch) === close) return CodeMirror.Pass; // let auto-close step over it
    const before = line.slice(0, pos.ch);
    if (before.length && !/\S/.test(before)) {
      ed.replaceRange(close, { line: pos.line, ch: Math.max(0, pos.ch - IND.length) }, pos);
      return;
    }
    return CodeMirror.Pass;
  };
}
function codeEl(c) {
  const box = el("div", { class: "codebox", "data-id": c.id });
  const head = el("div", { class: "cbhead", title: "Drag to move" }, "Code");
  const wrap = el("div", { class: "cmwrap" });
  const rz = el("div", { class: "cbresize", title: "Drag to resize" });
  box.append(head, wrap, rz);
  place(box, c);
  let cm = null;
  if (window.CodeMirror) {
    cm = CodeMirror(wrap, {
      value: c.text, mode: "text/x-java", lineNumbers: true, indentUnit: 4, tabSize: 4, indentWithTabs: false,
      matchBrackets: true,
      // Auto-close pairs, but leave Enter to PSEUDO_KEYS so there's one set of indent rules.
      autoCloseBrackets: { pairs: "()[]{}''\"\"", explode: "" }, lineWrapping: false,
      // Java colouring, but not Java's indent rules: those treat a line without ";" as an
      // unfinished statement and push the next line right, which is every line of pseudocode.
      smartIndent: false, electricChars: false,
      extraKeys: { ...PSEUDO_KEYS, Esc: (ed) => ed.getInputField().blur() },
    });
    cm.setSize("100%", "100%");
    R.cms.set(c.id, cm);
    cm.on("change", () => { c.text = cm.getValue(); saveCodes(); });
    cm.on("cursorActivity", () => { if (cm.somethingSelected()) R.lastSrc = { cm }; });
    cm.on("focus", () => (R.lastSrc = { cm }));
    cm.on("blur", () => {
      box.classList.remove("editing");
      if (c.text.trim()) return;
      setTimeout(() => { // let a click on the box's own handles finish first
        if (cm.hasFocus() || c.text.trim()) return;
        R.codes = R.codes.filter((x) => x !== c); box.remove(); R.cms.delete(c.id);
        if (R.sel?.item === c) select(null);
        saveCodes();
      }, 150);
    });
    requestAnimationFrame(() => cm.refresh());
  } else {
    const ta = el("textarea", { class: "code", spellcheck: "false", "aria-label": "Code" });
    ta.value = c.text;
    ta.style.cssText = "width:100%;height:100%;border:0;background:transparent;font:inherit";
    ta.addEventListener("input", () => { c.text = ta.value; saveCodes(); });
    wrap.appendChild(ta);
  }
  head.addEventListener("pointerdown", (e) => { if (R.tool === "pointer") select({ kind: "code", item: c }); moveBox(box, c, e, saveCodes); });
  rz.addEventListener("pointerdown", (e) => {
    const sw = c.w, sh = c.h;
    drag(rz, e, (dx, dy) => {
      c.w = Math.round(Math.min(Math.max(sw + dx, 160), PAGE_W - c.x));
      c.h = Math.round(Math.max(sh + dy, 80));
      place(box, c); cm?.refresh();
    }, (m) => { if (m) { fitHeight(c.y + c.h); saveCodes(); } });
  });
  box.addEventListener("pointerdown", (e) => {
    if (R.tool !== "pointer" || box.classList.contains("editing") || head.contains(e.target) || e.target === rz) return;
    select({ kind: "code", item: c });
    moveBox(box, c, e, saveCodes);
  });
  box.addEventListener("dblclick", (e) => { if (R.tool === "pointer") startEditing(box, e); });
  return box;
}

// --- clicks on empty paper: depends on the tool ---
const toPage = (e) => { const r = page.getBoundingClientRect(); return [(e.clientX - r.left) / R.z, (e.clientY - r.top) / R.z]; };
layer.addEventListener("pointerdown", (e) => {
  if (e.target !== layer || !usable()) return;
  const [x, y] = toPage(e);
  if (R.tool === "text") {
    e.preventDefault();
    const t = { id: newId(), x: Math.round(Math.min(x - 8, PAGE_W - 200)), y: Math.round(Math.max(y - 16, 0)), w: 360, text: "" };
    R.notes.push(t);
    const box = noteEl(t);
    layer.appendChild(box);
    box.querySelector("textarea").focus();
  } else if (R.tool === "code") {
    // Drag out the box's size; a plain click gives a default size.
    e.preventDefault();
    const draft = $("draftBox");
    const x0 = Math.round(x), y0 = Math.round(y);
    let x1 = x0, y1 = y0;
    const show = () => {
      const l = Math.min(x0, x1), t = Math.min(y0, y1);
      Object.assign(draft.style, { left: l * R.z + "px", top: t * R.z + "px", width: Math.abs(x1 - x0) * R.z + "px", height: Math.abs(y1 - y0) * R.z + "px" });
    };
    draft.hidden = false; show();
    drag(layer, e, (dx, dy) => { x1 = x0 + dx; y1 = y0 + dy; show(); }, (moved) => {
      draft.hidden = true;
      let l = Math.min(x0, x1), t = Math.min(y0, y1), w = Math.abs(x1 - x0), h = Math.abs(y1 - y0);
      if (!moved || w < 60 || h < 40) { l = x0; t = y0; w = 480; h = 220; }
      const c = { id: newId(), x: Math.round(Math.min(Math.max(l, 0), PAGE_W - 160)), y: Math.round(Math.max(t, 0)), w: Math.round(Math.max(w, 160)), h: Math.round(Math.max(h, 80)), text: "" };
      c.w = Math.min(c.w, PAGE_W - c.x);
      R.codes.push(c);
      const box = codeEl(c);
      layer.appendChild(box);
      fitHeight(c.y + c.h);
      requestAnimationFrame(() => R.cms.get(c.id)?.focus());
    });
  } else if (R.tool === "pointer") {
    const hit = strokeAt(x, y);
    if (!hit) { select(null); return; }
    select({ kind: "stroke", item: hit });
    const start = [...hit.p];
    drag(layer, e, (dx, dy) => {
      for (let i = 0; i < start.length; i += 2) { hit.p[i] = start[i] + dx; hit.p[i + 1] = start[i + 1] + dy; }
      redraw();
    }, (moved) => {
      if (!moved) return;
      const dx = hit.p[0] - start[0], dy = hit.p[1] - start[1];
      R.undo.push({ t: "move", st: hit, dx, dy });
      fitHeight(Math.max(...hit.p.filter((_, i) => i % 2)));
      saveSketch();
    });
  }
});

// --- send selected text to the worksheet ---
$("roughSend").addEventListener("click", () => {
  const msg = $("roughMsg");
  if (!usable()) return;
  const src = R.lastSrc;
  let picked = "";
  if (src?.ta && src.ta.isConnected) picked = src.ta.value.slice(src.ta.selectionStart, src.ta.selectionEnd).trim();
  else if (src?.cm) picked = src.cm.getSelection().trim();
  if (!picked) { msg.textContent = "Select some text on the page first"; return; }
  const field = $("roughTarget").value;
  const a = roughAttempt();
  const before = (a[field] || "").replace(/\s+$/, "");
  const next = before ? `${before}\n${picked}` : picked;
  changeAttempt(R.id, R.n, { [field]: next }, 300);
  const box = $(`f-${DOM_ID[field]}-${R.n}`);
  if (box) box.value = next; // keep the worksheet box behind the sheet in step
  if (src.ta) src.ta.setSelectionRange(src.ta.selectionEnd, src.ta.selectionEnd); // one click, one add
  else src.cm.setCursor(src.cm.getCursor("to"));
  msg.textContent = "Added";
  setTimeout(() => { if (msg.textContent === "Added") msg.textContent = ""; }, 2500);
});

// --- drawing ---
const inkCache = {};
function ink(c) {
  // Read the colour from its swatch so it follows light and dark mode.
  if (!inkCache[c]) inkCache[c] = getComputedStyle(document.querySelector(`.swatch[data-c="${c}"]`)).backgroundColor;
  return inkCache[c];
}
matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { for (const k in inkCache) delete inkCache[k]; redraw(); });

function strokePath(g, st) {
  const p = st.p;
  g.beginPath();
  g.moveTo(p[0], p[1]);
  // Smooth the line by curving through the midpoints between samples.
  for (let i = 2; i < p.length - 2; i += 2) g.quadraticCurveTo(p[i], p[i + 1], (p[i] + p[i + 2]) / 2, (p[i + 1] + p[i + 3]) / 2);
  g.lineTo(p[p.length - 2], p[p.length - 1]);
}
function drawStroke(st, g = ctx, colour = ink(st.c)) {
  const p = st.p;
  g.strokeStyle = g.fillStyle = colour;
  g.lineWidth = st.w;
  g.lineCap = g.lineJoin = "round";
  if (p.length === 2) { g.beginPath(); g.arc(p[0], p[1], st.w / 2, 0, Math.PI * 2); g.fill(); return; }
  strokePath(g, st);
  g.stroke();
}
function bbox(st) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < st.p.length; i += 2) { x0 = Math.min(x0, st.p[i]); x1 = Math.max(x1, st.p[i]); y0 = Math.min(y0, st.p[i + 1]); y1 = Math.max(y1, st.p[i + 1]); }
  return [x0 - st.w, y0 - st.w, x1 + st.w, y1 + st.w];
}
function redraw() {
  ctx.clearRect(0, 0, PAGE_W, R.h);
  R.strokes.forEach((st) => drawStroke(st));
  if (R.sel?.kind === "stroke") {
    const [x0, y0, x1, y1] = bbox(R.sel.item);
    ctx.save();
    ctx.setLineDash([6 / R.z, 4 / R.z]);
    ctx.strokeStyle = ink("blue");
    ctx.lineWidth = 1.5 / R.z;
    ctx.strokeRect(x0 - 4, y0 - 4, x1 - x0 + 8, y1 - y0 + 8);
    ctx.restore();
  }
}

function distToSegment(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}
function nearStroke(st, x, y, reach) {
  const p = st.p;
  if (p.length === 2) return Math.hypot(x - p[0], y - p[1]) <= reach;
  for (let j = 0; j < p.length - 2; j += 2) if (distToSegment(x, y, p[j], p[j + 1], p[j + 2], p[j + 3]) <= reach) return true;
  return false;
}
function strokeAt(x, y) {
  for (let i = R.strokes.length - 1; i >= 0; i--) if (nearStroke(R.strokes[i], x, y, 8 / R.z + R.strokes[i].w / 2)) return R.strokes[i];
  return null;
}
function eraseAt(x, y) {
  let hit = false;
  for (let i = R.strokes.length - 1; i >= 0; i--) {
    const st = R.strokes[i];
    if (nearStroke(st, x, y, 10 / R.z + st.w / 2)) { R.erased.push({ i, st }); R.strokes.splice(i, 1); hit = true; }
  }
  if (hit) redraw();
}

canvas.addEventListener("pointerdown", (e) => {
  if (!usable() || e.button > 0 || !(R.tool === "pen" || R.tool === "eraser")) return;
  canvas.setPointerCapture(e.pointerId);
  const [x, y] = toPage(e);
  if (R.tool === "eraser") { R.erased = []; eraseAt(x, y); return; }
  R.live = { c: R.color, w: R.width, p: [x, y] };
  R.strokes.push(R.live);
  drawStroke(R.live);
});
canvas.addEventListener("pointermove", (e) => {
  if (!canvas.hasPointerCapture(e.pointerId)) return;
  const [x, y] = toPage(e);
  if (R.tool === "eraser") { if (R.erased) eraseAt(x, y); return; }
  const st = R.live;
  if (!st) return;
  const p = st.p, lx = p[p.length - 2], ly = p[p.length - 1];
  if (Math.hypot(x - lx, y - ly) * R.z < 1.5 || p.length >= 10000) return;
  p.push(x, y);
  // Draw just the new piece while the pen is down; the smoothed line comes on release.
  ctx.strokeStyle = ink(st.c); ctx.lineWidth = st.w; ctx.lineCap = "round";
  ctx.beginPath(); ctx.moveTo(lx, ly); ctx.lineTo(x, y); ctx.stroke();
});
function endStroke() {
  if (R.tool === "eraser") {
    if (R.erased && R.erased.length) { R.undo.push({ t: "erase", items: R.erased }); saveSketch(); }
    R.erased = null;
    return;
  }
  if (!R.live) return;
  R.undo.push({ t: "add", st: R.live });
  const bottom = Math.max(...R.live.p.filter((_, i) => i % 2));
  R.live = null;
  redraw();
  fitHeight(bottom);
  saveSketch();
}
canvas.addEventListener("pointerup", endStroke);
canvas.addEventListener("pointercancel", endStroke);

// --- tools ---
const TOOLS = { pointer: "toolPointer", text: "toolText", code: "toolCode", pen: "toolPen", eraser: "toolEraser" };
function setTool(t) {
  R.tool = t;
  roughEl.classList.remove(...Object.keys(TOOLS).map((k) => "tool-" + k));
  roughEl.classList.add("tool-" + t);
  for (const [name, id] of Object.entries(TOOLS)) $(id).setAttribute("aria-pressed", String(t === name));
  if (t !== "pointer") select(null);
  if ((t === "pen" || t === "eraser") && document.activeElement && layer.contains(document.activeElement)) document.activeElement.blur();
}
for (const [name, id] of Object.entries(TOOLS)) $(id).addEventListener("click", () => setTool(name));
document.querySelectorAll(".swatch").forEach((b) => b.addEventListener("click", () => {
  R.color = b.dataset.c;
  document.querySelectorAll(".swatch").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
  setTool("pen");
}));
$("toolWidth").addEventListener("click", () => {
  R.width = R.width === 3 ? 8 : 3;
  $("toolWidth").setAttribute("aria-pressed", String(R.width === 8));
});

// --- undo: drawing, moving strokes, deleting boxes, clearing the page ---
function undoSketch() {
  const op = R.undo.pop();
  if (!op) return;
  if (op.t === "add") { const i = R.strokes.lastIndexOf(op.st); if (i >= 0) R.strokes.splice(i, 1); saveSketch(); }
  if (op.t === "erase") { op.items.slice().sort((a, b) => a.i - b.i).forEach(({ i, st }) => R.strokes.splice(i, 0, st)); saveSketch(); }
  if (op.t === "move") { for (let i = 0; i < op.st.p.length; i += 2) { op.st.p[i] -= op.dx; op.st.p[i + 1] -= op.dy; } saveSketch(); }
  if (op.t === "del") {
    const list = op.kind === "note" ? R.notes : R.codes;
    list.splice(op.i, 0, op.item);
    layer.appendChild(op.kind === "note" ? noteEl(op.item) : codeEl(op.item));
    op.kind === "note" ? saveNotes() : saveCodes();
  }
  if (op.t === "clear") {
    R.strokes = op.strokes; R.notes = op.notes; R.codes = op.codes;
    rebuildBoxes();
    saveSketch(); saveNotes(); saveCodes();
  }
  select(null);
}
$("sketchUndo").addEventListener("click", undoSketch);
let clearArmed = false, clearT;
$("sketchClear").addEventListener("click", () => {
  const b = $("sketchClear");
  if (!R.strokes.length && !R.notes.length && !R.codes.length) { $("pageMenu").open = false; return; }
  if (!clearArmed) { clearArmed = true; b.textContent = "Click again to clear"; clearT = setTimeout(() => { clearArmed = false; b.textContent = "Clear page"; }, 3000); return; }
  clearTimeout(clearT); clearArmed = false; b.textContent = "Clear page";
  R.undo.push({ t: "clear", strokes: R.strokes, notes: R.notes, codes: R.codes });
  R.strokes = []; R.notes = []; R.codes = []; R.lastSrc = null;
  rebuildBoxes(); select(null);
  saveSketch(); saveNotes(); saveCodes();
  $("pageMenu").open = false;
});

// --- the sheet as an image (save or copy) ---
function wrapLines(g, text, maxW) {
  const out = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(/(\s+)/)) {
      const tryLine = line + word;
      if (line && g.measureText(tryLine.trimEnd()).width > maxW) { out.push(line.trimEnd()); line = word.trimStart(); }
      else line = tryLine;
    }
    out.push(line);
  }
  return out;
}
async function sheetImage() {
  // Bounds of everything on the page, plus a margin.
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const grow = (a, b, c, d) => { x0 = Math.min(x0, a); y0 = Math.min(y0, b); x1 = Math.max(x1, c); y1 = Math.max(y1, d); };
  R.strokes.forEach((st) => grow(...bbox(st)));
  R.notes.forEach((t) => { const e = layer.querySelector(`[data-id="${t.id}"]`); grow(t.x, t.y, t.x + t.w, t.y + (e ? e.offsetHeight / R.z : 40)); });
  R.codes.forEach((c) => grow(c.x, c.y, c.x + c.w, c.y + c.h));
  if (x0 === Infinity) return null;
  const pad = 32;
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(PAGE_W, x1 + pad); y1 += pad;
  const w = x1 - x0, h = y1 - y0;
  const scale = Math.min(2, Math.sqrt(30e6 / (w * h)));
  const out = document.createElement("canvas");
  out.width = Math.round(w * scale); out.height = Math.round(h * scale);
  const g = out.getContext("2d");
  const css = getComputedStyle(page);
  g.fillStyle = css.backgroundColor; g.fillRect(0, 0, out.width, out.height);
  g.setTransform(scale, 0, 0, scale, -x0 * scale, -y0 * scale);
  R.strokes.forEach((st) => drawStroke(st, g));
  const inkColour = getComputedStyle(document.body).color;
  await document.fonts.ready;
  g.textBaseline = "top";
  for (const t of R.notes) {
    g.font = "18px Manrope, system-ui, sans-serif"; g.fillStyle = inkColour;
    wrapLines(g, t.text, t.w - 14).forEach((line, i) => g.fillText(line, t.x + 7, t.y + 4 + i * 27));
  }
  const line = getComputedStyle(document.querySelector(".rpage")).borderColor;
  const soft = getComputedStyle(scroller).backgroundColor;
  for (const c of R.codes) {
    g.save();
    g.beginPath(); g.roundRect(c.x, c.y, c.w, c.h, 8); g.fillStyle = soft; g.fill(); g.strokeStyle = line; g.lineWidth = 1; g.stroke(); g.clip();
    g.fillStyle = line; g.fillRect(c.x, c.y, c.w, 24);
    g.font = "600 12px Manrope, system-ui, sans-serif"; g.fillStyle = inkColour; g.globalAlpha = 0.6; g.fillText("Code", c.x + 8, c.y + 6); g.globalAlpha = 1;
    g.font = "14px ui-monospace, Menlo, Consolas, monospace";
    c.text.split("\n").forEach((ln, i) => {
      g.globalAlpha = 0.45; g.fillText(String(i + 1).padStart(2, " "), c.x + 6, c.y + 32 + i * 21);
      g.globalAlpha = 1; g.fillText(ln, c.x + 38, c.y + 32 + i * 21);
    });
    g.restore();
  }
  return new Promise((res) => out.toBlob(res, "image/png"));
}
function imageName() {
  const d = details[R.id];
  const base = (d?.title || "rough page").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `rough-${base}${R.n === 2 ? "-redo" : ""}-${new Date().toISOString().slice(0, 10)}.png`;
}
function flash(text) { const m = $("roughMsg"); m.textContent = text; setTimeout(() => { if (m.textContent === text) m.textContent = ""; }, 3000); }
$("imgSave").addEventListener("click", async () => {
  $("pageMenu").open = false;
  const blob = await sheetImage();
  if (!blob) return flash("Nothing on the page yet");
  const a = el("a", { href: URL.createObjectURL(blob), download: imageName() });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  flash("Image saved");
});
$("imgCopy").addEventListener("click", async () => {
  $("pageMenu").open = false;
  try {
    // Hand the clipboard a promise, so Safari still counts this as part of the click.
    await navigator.clipboard.write([new ClipboardItem({ "image/png": sheetImage().then((b) => b || Promise.reject(new Error("empty"))) })]);
    flash("Image copied");
  } catch (e) {
    flash(String(e.message) === "empty" ? "Nothing on the page yet" : "This browser blocked copying; use Save as image");
  }
});
document.addEventListener("pointerdown", (e) => { if ($("pageMenu").open && !$("pageMenu").contains(e.target)) $("pageMenu").open = false; });

$("roughToggle").addEventListener("click", () => setRoughOpen(true));
$("roughClose").addEventListener("click", () => setRoughOpen(false));

// --- keys while the sheet is open ---
document.addEventListener("keydown", (e) => {
  if (!isRoughOpen()) return;
  const mod = e.ctrlKey || e.metaKey;
  // Zoom keys work everywhere on the sheet and replace the browser's own zoom.
  if (mod && (e.key === "=" || e.key === "+")) { e.preventDefault(); stepZoom(1); return; }
  if (mod && e.key === "-") { e.preventDefault(); stepZoom(-1); return; }
  if (mod && e.key === "0") { e.preventDefault(); setZoom(1); return; }
  // Esc inside a note or code box only leaves that box (it has already let go of focus by now).
  if (e.key === "Escape" && e.target.closest?.(".note, .codebox")) return;
  const typing = typingIn(document.activeElement) || typingIn(e.target);
  if (e.key === "Escape" && !typing) {
    if ($("pageMenu").open) { $("pageMenu").open = false; return; }
    if (R.sel) { select(null); return; }
    setRoughOpen(false); return;
  }
  if (typing || e.altKey) return;
  if (mod && e.key.toLowerCase() === "z") { e.preventDefault(); undoSketch(); return; }
  if (mod) return;
  if ((e.key === "Delete" || e.key === "Backspace") && R.sel) { e.preventDefault(); deleteSelected(); return; }
  const k = e.key.toLowerCase();
  const keyTool = { v: "pointer", t: "text", c: "code", p: "pen", e: "eraser" }[k];
  if (keyTool) setTool(keyTool);
  else if (k === "s") showStatement($("stPanel").hidden);
});
window.addEventListener("resize", () => { if (isRoughOpen()) fitHeight(); });

// --- problem statement panel: peek at it while you think, hide it when it's in the way ---
function fillStatement(d) {
  const body = $("stBody");
  const keep = body.dataset.for === d?.id ? body.scrollTop : 0; // refilling the same problem keeps your place
  body.dataset.for = d?.id || "";
  body.textContent = "";
  requestAnimationFrame(() => (body.scrollTop = keep));
  if (!d) { body.appendChild(el("p", { class: "hint" }, "Open a problem first.")); return; }
  if (d.statement) body.appendChild(statementBlock(d));
  else {
    const ul = el("ul");
    d.requirements.forEach((r) => ul.appendChild(el("li", null, r)));
    body.appendChild(ul);
  }
  if (!d.twistLocked && d.twist) {
    const tw = el("div", { class: "tw" });
    tw.appendChild(el("b", null, "Change request"));
    tw.appendChild(el("p", null, d.twist));
    body.appendChild(tw);
  }
}
function showStatement(on) {
  $("stPanel").hidden = !on;
  $("stToggle").setAttribute("aria-pressed", String(on));
  try { localStorage.setItem("lld-st", on ? "1" : "0"); } catch {}
}
$("stToggle").addEventListener("click", () => showStatement($("stPanel").hidden));
$("stHide").addEventListener("click", () => showStatement(false));
try { showStatement(localStorage.getItem("lld-st") !== "0"); } catch { showStatement(true); }
// The panel sits just under the toolbar, whose height depends on the window width.
new ResizeObserver(() => roughEl.style.setProperty("--barh", document.querySelector(".rbar").offsetHeight + "px")).observe(document.querySelector(".rbar"));

// ---------- start ----------
$("addBtn").addEventListener("click", () => open(NEW));
$("logout").addEventListener("click", async () => { await api("POST", "/api/logout").catch(() => {}); location.href = "/login"; });
if (window.mermaid) mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "neutral" });
try { cur = localStorage.getItem("lld-cur"); } catch {}
try { if (localStorage.getItem("lld-rough") === "1") setRoughOpen(true); } catch {}
reload()
  .then(() => setSync("All changes saved"))
  .catch(() => setSync("Can't reach the server. If it was asleep, refresh in a few seconds."));
}
