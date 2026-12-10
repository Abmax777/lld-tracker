// Single-user login. There is one password (APP_PASSWORD). After logging in the
// browser gets a signed cookie: "<expiry>.<HMAC(expiry)>". The server keeps no
// session table; it just re-checks the signature on every request.

const crypto = require("crypto");

const COOKIE = "lld_session";
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // stay logged in for 30 days

function sign(secret, value) {
  return crypto.createHmac("sha256", secret).update(value).digest("base64url");
}

function makeToken(secret, now = Date.now()) {
  const exp = String(now + MAX_AGE_MS);
  return `${exp}.${sign(secret, exp)}`;
}

function sameText(a, b) {
  // Compare hashes so the comparison takes the same time whatever the input length.
  const ha = crypto.createHash("sha256").update(String(a)).digest();
  const hb = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function validToken(secret, token, now = Date.now()) {
  if (typeof token !== "string") return false;
  const [exp, sig] = token.split(".");
  if (!exp || !sig || !/^\d+$/.test(exp)) return false;
  if (!sameText(sig, sign(secret, exp))) return false;
  return Number(exp) > now;
}

function readCookie(req, name) {
  const header = req.headers.cookie || "";
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

// Slows down password guessing: 10 failed tries per IP per 15 minutes.
function makeLimiter(max = 10, windowMs = 15 * 60 * 1000) {
  const hits = new Map();
  return {
    blocked(ip, now = Date.now()) {
      const h = hits.get(ip);
      if (!h || now - h.start > windowMs) return false;
      return h.count >= max;
    },
    fail(ip, now = Date.now()) {
      const h = hits.get(ip);
      if (!h || now - h.start > windowMs) hits.set(ip, { start: now, count: 1 });
      else h.count++;
    },
    reset(ip) { hits.delete(ip); },
  };
}

function authRoutes(app, { password, secret, secureCookies }) {
  const limiter = makeLimiter();
  const cookieOpts = `Path=/; HttpOnly; SameSite=Strict${secureCookies ? "; Secure" : ""}`;

  app.post("/api/login", (req, res) => {
    const ip = req.ip;
    if (limiter.blocked(ip)) return res.status(429).json({ error: "Too many tries. Wait 15 minutes." });
    const given = req.body && typeof req.body.password === "string" ? req.body.password : "";
    if (!sameText(given, password)) {
      limiter.fail(ip);
      return res.status(401).json({ error: "Wrong password" });
    }
    limiter.reset(ip);
    res.setHeader("Set-Cookie", `${COOKIE}=${makeToken(secret)}; Max-Age=${MAX_AGE_MS / 1000}; ${cookieOpts}`);
    res.json({ ok: true });
  });

  app.post("/api/logout", (req, res) => {
    res.setHeader("Set-Cookie", `${COOKIE}=; Max-Age=0; ${cookieOpts}`);
    res.json({ ok: true });
  });
}

function requireAuth(secret, { page = false } = {}) {
  return (req, res, next) => {
    if (validToken(secret, readCookie(req, COOKIE))) return next();
    if (page) return res.redirect("/login");
    res.status(401).json({ error: "Log in first" });
  };
}

module.exports = { authRoutes, requireAuth, makeToken, validToken, COOKIE };
