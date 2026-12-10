// Entry point: reads settings from the environment, prepares the database, starts listening.

const crypto = require("crypto");
const path = require("path");
const { openDb } = require("./db");
const { migrate } = require("./migrate");
const { createApp } = require("./app");

const prod = process.env.NODE_ENV === "production";

function setting(name, devDefault) {
  const v = process.env[name];
  if (v) return v;
  if (prod) {
    console.error(`Missing required setting ${name}. Set it in your host's environment variables.`);
    process.exit(1);
  }
  return devDefault;
}

async function main() {
  const password = setting("APP_PASSWORD", "practice");
  const secret = setting("SESSION_SECRET", crypto.randomBytes(32).toString("hex"));
  if (!prod && !process.env.APP_PASSWORD) console.log('Dev mode: log in with password "practice"');
  if (prod && password.length < 10) {
    console.error("APP_PASSWORD must be at least 10 characters.");
    process.exit(1);
  }

  const db = await openDb({
    url: process.env.DATABASE_URL,
    dataDir: process.env.DATABASE_URL ? undefined : process.env.PGLITE_DIR || path.join(__dirname, "..", "data"),
  });
  await migrate(db, console.log);

  const app = createApp({
    db,
    password,
    secret,
    tz: process.env.APP_TZ || "Asia/Kolkata",
    secureCookies: prod,
  });
  const port = Number(process.env.PORT) || 3000;
  const server = app.listen(port, () => console.log(`LLD tracker on http://localhost:${port} (${db.kind})`));

  const stop = () => server.close(() => db.close().finally(() => process.exit(0)));
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
