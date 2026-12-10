{
const STEPS = ["Listed nouns and verbs", "Sketched classes on paper", "First version runs end to end", "Twist done", "Reviewed and compared, note written"];
const PN = { "strategy": "Strategy", "factory-method": "Factory method", "state": "State", "observer": "Observer", "decorator": "Decorator", "command": "Command", "chain-of-responsibility": "Chain of responsibility", "singleton": "Singleton", "builder": "Builder" };
const DIAG0 = "classDiagram\n  class Game {\n    +play()\n  }\n  class Board\n  Game --> Board";
const NEW = "__new";

let problems = [];
let cur = null;
const $ = (id) => document.getElementById(id);
const pad = (n) => String(n).padStart(2, "0");
const fmt = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d).toLocaleDateString(undefined, { day: "numeric", month: "short" }); };
const find = (id) => problems.find((p) => p.id === id);
const nSteps = (p) => p.progress.steps.filter(Boolean).length;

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

// Changes are queued per problem and sent as one PATCH. Text waits for a pause
// in typing; checkboxes go at once. Only one request per problem is in flight.
const queue = {}, timers = {}, inflight = {}, again = {};
function change(id, fields, delay) {
  const p = find(id);
  Object.assign(p.progress, fields);
  queue[id] = Object.assign(queue[id] || {}, fields);
  clearTimeout(timers[id]);
  timers[id] = setTimeout(() => flush(id), delay);
  setSync("Saving…");
  renderTop(); renderList();
}
async function flush(id) {
  if (inflight[id]) { again[id] = true; return; }
  const body = queue[id];
  if (!body) return;
  delete queue[id];
  inflight[id] = true;
  try {
    const view = await api("PATCH", `/api/problems/${encodeURIComponent(id)}/progress`, body);
    if (queue[id]) Object.assign(view.progress, queue[id]); // keep newer local edits
    const i = problems.findIndex((p) => p.id === id);
    if (i >= 0) problems[i] = view;
    renderTop(); renderList();
    if (cur === id && !editing()) renderSheet();
    setSync(Object.keys(queue).length ? "Saving…" : "All changes saved");
  } catch (e) {
    if (e.status >= 400 && e.status < 500) {
      setSync(e.message);
      await reload();
    } else {
      queue[id] = Object.assign(body, queue[id] || {}); // put it back, newer edits win
      setSync("Couldn't save. Retrying in a few seconds…");
      timers[id] = setTimeout(() => flush(id), 5000);
    }
  }
  inflight[id] = false;
  if (again[id]) { again[id] = false; flush(id); }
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
    if (p.progress.isDue) b.appendChild(el("span", { class: "due" }, "redo due"));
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
  const s = p.progress;

  sh.appendChild(el("h2", null, p.title));
  sh.appendChild(el("div", { class: "meta" }, `${p.stageName} · step ${nSteps(p)} of 5`));

  let sec = el("div", { class: "sec" });
  sec.appendChild(el("h3", null, "Requirements"));
  const ul = el("ul");
  p.requirements.forEach((r) => ul.appendChild(el("li", null, r)));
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
      change(p.id, { steps }, 0);
    });
    lab.appendChild(cb);
    lab.appendChild(el("span", null, t));
    box.appendChild(lab);
  });
  sec.appendChild(box);
  sh.appendChild(sec);

  sec = el("div", { class: "sec" });
  const env = el("div", { class: "env" + (p.twistLocked ? "" : " open") });
  if (!p.twistLocked) {
    env.appendChild(el("b", null, "Change request"));
    env.appendChild(el("span", null, p.twist || "No twist written for this problem. Invent one: what's the most likely next requirement?"));
  } else {
    env.appendChild(el("b", null, "Change request sealed"));
    env.appendChild(el("span", { class: "hint" }, "Tick 'First version runs end to end' to open it. Design for the requirements above, not for a twist you guess."));
  }
  sec.appendChild(env);
  sh.appendChild(sec);

  if (p.hint || p.patterns.length) {
    sec = el("div", { class: "sec" });
    const det = el("details");
    det.appendChild(el("summary", null, "Stuck? A nudge, not an answer"));
    if (p.hint) det.appendChild(el("p", null, p.hint));
    if (p.patterns.length) {
      det.appendChild(el("p", { class: "hint" }, "Read these only after a first attempt:"));
      const lk = el("div", { class: "links" });
      p.patterns.forEach((k) => lk.appendChild(el("a", { href: "https://refactoring.guru/design-patterns/" + encodeURIComponent(k), target: "_blank", rel: "noopener" }, (PN[k] || k) + " (refactoring.guru)")));
      det.appendChild(lk);
    }
    sec.appendChild(det);
    sh.appendChild(sec);
  }

  sec = el("div", { class: "sec grid2" });
  sec.appendChild(numField("Files touched by the twist", "files", s.files, p.id));
  const tf = numField("Minutes spent", "mins", s.mins, p.id);
  const tm = el("div", { class: "tm" });
  const tb = el("button", { type: "button", id: "tbtn" }, timer.on && timer.pid === p.id ? "Stop timer" : "Start timer");
  if (timer.on && timer.pid !== p.id) tb.disabled = true;
  tb.addEventListener("click", () => toggleTimer(p.id));
  tm.appendChild(tb);
  tm.appendChild(el("span", { class: "clock", id: "clock" }, "0:00"));
  tf.appendChild(tm);
  sec.appendChild(tf);
  sh.appendChild(sec);

  sec = el("div", { class: "sec" });
  sec.appendChild(textField("Note: what broke when the twist landed, which principle", "notes", s.notes, p.id, false,
    "3 lines is enough. E.g. pricing lived in ParkingLot, twist touched 4 classes, moved it behind PricingStrategy."));
  sh.appendChild(sec);

  sec = el("div", { class: "sec" });
  const df = textField("Class diagram (Mermaid text)", "diagram", s.diagram ?? DIAG0, p.id, true);
  df.appendChild(el("div", { class: "hint" }, "Uses 'classDiagram' syntax; the picture updates as you type."));
  df.appendChild(el("a", { href: "https://mermaid.js.org/syntax/classDiagram.html", target: "_blank", rel: "noopener" }, "Mermaid class diagram syntax"));
  df.appendChild(el("div", { class: "diag", id: "diag" }));
  sec.appendChild(df);
  sh.appendChild(sec);

  if (s.doneOn) {
    sec = el("div", { class: "sec" });
    sec.appendChild(el("h3", null, "Redo from scratch"));
    const r = el("div", { class: "redo" });
    r.appendChild(el("span", null, (s.isDue ? "Due since " : s.redoneOn ? "Was due " : "Due ") + fmt(s.redoDue) + ". Blank file, no looking at your first version."));
    const lab = el("label", { class: "steps" });
    lab.style.display = "flex";
    const cb = el("input", { type: "checkbox", id: "redo-cb" });
    cb.checked = !!s.redoneOn;
    cb.addEventListener("change", () => change(p.id, { redone: cb.checked }, 0));
    lab.appendChild(cb);
    lab.appendChild(el("span", null, "Redone"));
    r.appendChild(lab);
    sec.appendChild(r);
    sh.appendChild(sec);
  }

  if (p.custom) {
    sec = el("div", { class: "sec" });
    const del = el("button", { type: "button", class: "danger", id: "del" }, "Delete this problem");
    let armed = false, t;
    del.addEventListener("click", async () => {
      if (!armed) { armed = true; del.textContent = "Click again to delete for good"; t = setTimeout(() => { armed = false; del.textContent = "Delete this problem"; }, 4000); return; }
      clearTimeout(t);
      del.disabled = true;
      try { await api("DELETE", `/api/problems/${encodeURIComponent(p.id)}`); cur = null; await reload(); setSync("Problem deleted"); }
      catch (e) { setSync(e.message); del.disabled = false; }
    });
    sec.appendChild(del);
    sh.appendChild(sec);
  }

  drawDiag();
  tick();
}

function numField(label, key, val, pid) {
  const f = el("div", { class: "fld" }), id = "f-" + key;
  f.appendChild(el("label", { for: id }, label));
  const inp = el("input", { id, type: "number", min: "0", step: "1", inputmode: "numeric" });
  inp.value = val ?? "";
  const err = el("div", { class: "err" });
  inp.addEventListener("input", () => {
    err.textContent = "";
    if (inp.value === "") return change(pid, { [key]: null }, 700);
    const n = Number(inp.value);
    if (!Number.isInteger(n) || n < 0) { err.textContent = "Enter a whole number, 0 or more"; return; }
    change(pid, { [key]: n }, 700);
  });
  f.appendChild(inp);
  f.appendChild(err);
  return f;
}

function textField(label, key, val, pid, code, ph) {
  const f = el("div", { class: "fld" }), id = "f-" + key;
  f.appendChild(el("label", { for: id }, label));
  const inp = el("textarea", { id, spellcheck: code ? "false" : "true" });
  if (code) inp.className = "code";
  if (ph) inp.placeholder = ph;
  inp.value = val ?? "";
  inp.addEventListener("input", () => {
    change(pid, { [key]: inp.value }, 800);
    if (key === "diagram") drawDiagSoon();
  });
  f.appendChild(inp);
  return f;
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
  actions.appendChild(save);
  actions.appendChild(cancel);
  form.appendChild(err);
  form.appendChild(actions);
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
      await reload();
      open(p.id);
      setSync("Problem added");
    } catch (ex) { err.textContent = ex.message; save.disabled = false; }
  });
  sh.appendChild(form);
  $("n-title").focus();
}

// ---------- diagram ----------
let mt, dn = 0;
function drawDiagSoon() { clearTimeout(mt); mt = setTimeout(drawDiag, 600); }
async function drawDiag() {
  const box = $("diag"), ta = $("f-diagram");
  if (!box || !ta) return;
  if (!window.mermaid) { box.textContent = "Diagram preview unavailable."; return; }
  const src = ta.value.trim();
  if (!src) { box.textContent = ""; return; }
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
const timer = { on: false, start: 0, pid: null };
function toggleTimer(pid) {
  if (!timer.on) {
    Object.assign(timer, { on: true, start: Date.now(), pid });
  } else {
    const m = Math.round((Date.now() - timer.start) / 60000);
    const id = timer.pid;
    timer.on = false;
    const p = find(id);
    if (p && m > 0) {
      p.progress.mins = (p.progress.mins || 0) + m;
      queue[id] = Object.assign(queue[id] || {}, { addMins: m });
      clearTimeout(timers[id]);
      flush(id);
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
