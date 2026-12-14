// Builds the Express app. Kept separate from server.js so tests can create an
// app with an in-memory database and no open port.

const path = require("path");
const express = require("express");
const { authRoutes, requireAuth } = require("./auth");
const P = require("./problems");

const PUBLIC = path.join(__dirname, "..", "public");
const VIEWS = path.join(__dirname, "views");
const MERMAID = path.join(path.dirname(require.resolve("mermaid/package.json")), "dist", "mermaid.min.js");
const CODEMIRROR = path.dirname(require.resolve("codemirror/package.json"));

function createApp({ db, password, secret, tz = "Asia/Kolkata", secureCookies = false }) {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", 1); // behind Render's proxy, so req.ip is the real client

  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
        "font-src https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'"
    );
    next();
  });
  app.use(express.json({ limit: "2mb" })); // a worksheet's code can be a few hundred KB

  app.get("/healthz", async (req, res) => {
    try {
      await db.query("SELECT 1");
      res.json({ ok: true });
    } catch {
      res.status(503).json({ ok: false });
    }
  });

  // Public: login page, its assets, and the diagram library.
  app.get("/login", (req, res) => res.sendFile(path.join(PUBLIC, "login.html")));
  app.get("/vendor/mermaid.min.js", (req, res) => res.sendFile(MERMAID, { maxAge: "7d" }));
  // Code editor (CodeMirror 5): only the parts the page uses.
  for (const sub of ["lib", "mode/clike", "addon/edit"]) {
    app.use(`/vendor/cm/${sub}`, express.static(path.join(CODEMIRROR, sub), { index: false, maxAge: "7d" }));
  }
  app.use(express.static(PUBLIC, { index: false }));
  authRoutes(app, { password, secret, secureCookies });

  // Everything below needs a login.
  app.get("/", requireAuth(secret, { page: true }), (req, res) => res.sendFile(path.join(VIEWS, "index.html")));

  const api = express.Router();
  api.use(requireAuth(secret));
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

  api.get("/problems", wrap(async (req, res) => res.json(await P.list(db, tz))));
  api.get("/problems/:id", wrap(async (req, res) => res.json(await P.get(db, req.params.id, tz))));
  api.patch("/problems/:id/progress", wrap(async (req, res) => res.json(await P.updateProgress(db, req.params.id, req.body, tz))));
  api.patch("/problems/:id/attempts/:n", wrap(async (req, res) => res.json(await P.updateAttempt(db, req.params.id, req.params.n, req.body, tz))));
  api.post("/problems/:id/redo", wrap(async (req, res) => res.json(await P.startRedo(db, req.params.id, tz))));
  api.post("/problems", wrap(async (req, res) => res.status(201).json(await P.createCustom(db, req.body, tz))));
  api.delete("/problems/:id", wrap(async (req, res) => {
    await P.deleteCustom(db, req.params.id);
    res.status(204).end();
  }));
  api.get("/export", wrap(async (req, res) => {
    res.setHeader("Content-Disposition", `attachment; filename="lld-tracker-backup-${P.today(tz)}.json"`);
    res.json(await P.exportAll(db));
  }));
  api.get("/today", (req, res) => res.json({ today: P.today(tz) }));
  app.use("/api", api);

  app.use((req, res) => res.status(404).json({ error: "Not found" }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid JSON" });
    if (err instanceof P.HttpError) return res.status(err.status).json({ error: err.message });
    console.error(err);
    res.status(500).json({ error: "Something went wrong on the server" });
  });
  return app;
}

module.exports = { createApp };
