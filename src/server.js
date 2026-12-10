// Entry point. Order of events:
//   1. check settings, fail fast with a readable message if one is wrong
//   2. open the port at once (hosts like Render wait for this), answering
//      "starting up" until the app is ready
//   3. connect to the database, run migrations, then switch to the real app
// If step 3 fails, log why in plain words and exit so the host restarts us.

const crypto = require("crypto");
const http = require("http");
const path = require("path");
const { openDb } = require("./db");
const { migrate } = require("./migrate");
const { createApp } = require("./app");

const prod = process.env.NODE_ENV === "production";

function fail(msg) {
  console.error(`STARTUP FAILED: ${msg}`);
  process.exit(1);
}

function setting(name, devDefault) {
  const v = (process.env[name] || "").trim();
  if (v) return v;
  if (prod) fail(`missing required setting ${name}. Add it in your host's environment variables.`);
  return devDefault;
}

function checkDatabaseUrl(url) {
  if (/^psql\s/.test(url) || /^['"]/.test(url)) {
    fail("DATABASE_URL looks like a psql command or has quotes around it. Paste only the part starting with postgresql://");
  }
  let u;
  try { u = new URL(url); } catch { fail("DATABASE_URL is not a valid URL. It should start with postgresql://"); }
  if (!/^postgres(ql)?:$/.test(u.protocol)) fail(`DATABASE_URL should start with postgresql:// (it starts with ${u.protocol}//)`);
  return u.hostname;
}

// Turns low-level database errors into a sentence that says what to fix.
function explain(e) {
  const m = String(e && e.message || e);
  if (e && e.code === "ENOTFOUND") return `can't find the database host (${e.hostname}). Check the host part of DATABASE_URL.`;
  if (e && e.code === "ECONNREFUSED") return `the database host refused the connection (${e.address}:${e.port}). Check the host and port in DATABASE_URL.`;
  if (e && e.code === "28P01") return "the database rejected the password in DATABASE_URL. Copy the connection string from Neon again.";
  if (e && e.code === "3D000") return "the database name in DATABASE_URL doesn't exist on that server.";
  if (/timeout/i.test(m) || (e && e.code === "ETIMEDOUT")) return "the database didn't answer within 15 seconds. Check DATABASE_URL and that the Neon project is running.";
  if (/certificate/i.test(m)) return `TLS certificate problem talking to the database: ${m}`;
  return m;
}

async function main() {
  const password = setting("APP_PASSWORD", "practice");
  const secret = setting("SESSION_SECRET", crypto.randomBytes(32).toString("hex"));
  // In production the disk is wiped on every restart, so a local database would lose everything.
  const dbUrl = prod ? setting("DATABASE_URL") : (process.env.DATABASE_URL || "").trim();
  if (prod && password.length < 10) fail("APP_PASSWORD must be at least 10 characters.");
  if (!prod && !process.env.APP_PASSWORD) console.log('Dev mode: log in with password "practice"');
  const dbHost = dbUrl ? checkDatabaseUrl(dbUrl) : null;

  // Step 2: open the port now, with a placeholder handler.
  let handler = (req, res) => {
    const api = req.url.startsWith("/api") || req.url === "/healthz";
    res.writeHead(503, { "Content-Type": api ? "application/json" : "text/plain; charset=utf-8", "Retry-After": "5" });
    res.end(api ? JSON.stringify({ error: "Starting up, try again in a few seconds" }) : "LLD tracker is starting up. Refresh in a few seconds.");
  };
  const server = http.createServer((req, res) => handler(req, res));
  const port = Number(process.env.PORT) || 3000;
  await new Promise((resolve) => server.listen(port, resolve));
  console.log(`Listening on port ${port}`);

  // Step 3: database, migrations, real app.
  console.log(dbHost ? `Connecting to Postgres at ${dbHost}...` : "Using local PGlite database");
  let db;
  try {
    db = await openDb({
      url: dbUrl || undefined,
      dataDir: dbUrl ? undefined : process.env.PGLITE_DIR || path.join(__dirname, "..", "data"),
    });
    await db.query("SELECT 1");
    console.log("Database connected. Running migrations...");
    await migrate(db, (m) => console.log("  " + m));
    console.log("Migrations up to date.");
  } catch (e) {
    fail(explain(e));
  }

  handler = createApp({ db, password, secret, tz: process.env.APP_TZ || "Asia/Kolkata", secureCookies: prod });
  console.log(`LLD tracker ready on port ${port} (${db.kind})`);

  const stop = () => server.close(() => db.close().finally(() => process.exit(0)));
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

main().catch((e) => fail(explain(e)));
