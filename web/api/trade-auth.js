// Trade board auth: username + PIN profiles. UI copy sets the expectation
// ("a nickname lock, not a bank account") - the real defence for a short PIN
// is the rate limiting below, not the PIN itself.
//
// Contract:
//   POST /api/trade-auth {action:"register"|"login", username, pin}
//     -> 200 {ok:true, token, user, expires}   expires = unix seconds
//     -> 400 {ok:false, error}   validation failure, name taken, wrong PIN
//     -> 429 {ok:false, error}   rate limited
//   Usernames are trimmed and lowercased, then must match 3-20 [a-z0-9_];
//   first come first served. PIN is 4-8 digits and is never stored: only
//   scrypt(pin, salt). token = "user.expiry.sig" (HMAC-SHA256 signed with
//   SESSION_SECRET), stateless, 30 days.
//
// Storage (Upstash Redis via its REST API, plain fetch, zero npm deps):
//   user:{name}      JSON {salt, hash, created}  (SET NX claims the name)
//   rl:{kind}:{key}  INCR+EXPIRE rate-limit counters
//   log:writes       capped write log {ip,user,action,ts}, LPUSH + LTRIM 999
//
// Needs in Vercel: KV_REST_API_URL, KV_REST_API_TOKEN (Upstash Marketplace
// integration), SESSION_SECRET (any long random string).
// serve.py carries a local twin of this endpoint; keep the rules in sync.

const crypto = require("node:crypto");

const USERNAME_RE = /^[a-z0-9_]{3,20}$/;
const PIN_RE = /^\d{4,8}$/;
const TOKEN_DAYS = 30;
// scrypt cost is the Node default (N=16384, r=8, p=1), 64-byte key, and the
// hex salt string is fed to scrypt as-is. serve.py's twin uses the exact same
// parameters so local hashes exercise the same logic.
const SCRYPT_LEN = 64;
const LIMITS = {
  login: { max: 10, window: 900 }, // per IP and per username
  register: { max: 3, window: 86400 }, // per IP
};

const fail = (status, msg) => Object.assign(new Error(msg), { status });

// Vercel overwrites x-forwarded-for with the true client IP at the edge, so
// element [0] is trustworthy on a standard deployment. x-vercel-forwarded-for
// is preferred because it survives even if a proxy is ever put in front.
const ip = (req) =>
  String(req.headers["x-vercel-forwarded-for"] ||
         req.headers["x-forwarded-for"] || "").split(",")[0].trim() ||
  (req.socket && req.socket.remoteAddress) || "unknown";

// Same-site only: the browser sets these headers itself, so a cross-site form
// post cannot forge them. "none" covers direct navigation and curl.
const sameSite = (req) => {
  const site = req.headers["sec-fetch-site"];
  if (site) return site === "same-origin" || site === "same-site" || site === "none";
  const origin = req.headers.origin;
  if (!origin) return true;
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  try { return new URL(origin).host === host; } catch { return false; }
};

const redis = async (...cmd) => {
  const r = await fetch(process.env.KV_REST_API_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.KV_REST_API_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(cmd),
  });
  if (!r.ok) throw new Error(`redis ${cmd[0]} failed (${r.status})`);
  return (await r.json()).result;
};

// INCR+EXPIRE counter; true when the caller is over the limit
const limited = async (kind, key, { max, window }) => {
  const n = await redis("INCR", `rl:${kind}:${key}`);
  if (n === 1) await redis("EXPIRE", `rl:${kind}:${key}`, window);
  return n > max;
};

const logWrite = async (addr, user, action) => {
  await redis("LPUSH", "log:writes",
    JSON.stringify({ ip: addr, user, action, ts: Date.now() }));
  await redis("LTRIM", "log:writes", 0, 999);
};

const sign = (user, exp) =>
  crypto.createHmac("sha256", process.env.SESSION_SECRET)
    .update(`${user}.${exp}`).digest("hex");

const session = (user) => {
  const expires = Math.floor(Date.now() / 1000) + TOKEN_DAYS * 86400;
  return { ok: true, token: `${user}.${expires}.${sign(user, expires)}`, user, expires };
};

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(404).json({ ok: false, error: "not found" });
  try {
    if (!sameSite(req)) throw fail(403, "cross-site requests are not accepted");
    for (const k of ["KV_REST_API_URL", "KV_REST_API_TOKEN", "SESSION_SECRET"])
      if (!process.env[k]) throw new Error(`${k} not configured`);
    const body = req.body || {};
    const username = String(body.username || "").trim().toLowerCase();
    const pin = String(body.pin || "");
    if (!USERNAME_RE.test(username))
      throw fail(400, "username must be 3-20 characters of a-z, 0-9 or _");
    if (!PIN_RE.test(pin)) throw fail(400, "PIN must be 4-8 digits");
    const addr = ip(req);

    if (body.action === "register") {
      if (await limited("register", addr, LIMITS.register))
        throw fail(429, "too many registrations today, try again tomorrow");
      const salt = crypto.randomBytes(16).toString("hex");
      const hash = crypto.scryptSync(pin, salt, SCRYPT_LEN).toString("hex");
      const rec = JSON.stringify({ salt, hash, created: Date.now() });
      // NX: only claims the name if it is free; null result means taken
      if ((await redis("SET", `user:${username}`, rec, "NX")) === null)
        throw fail(400, "username taken");
      await logWrite(addr, username, "register");
      return res.status(200).json(session(username));
    }

    if (body.action === "login") {
      // counted before the PIN check so failed attempts burn the quota
      const overIp = await limited("login-ip", addr, LIMITS.login);
      const overUser = await limited("login-user", username, LIMITS.login);
      if (overIp || overUser)
        throw fail(429, "too many attempts, try again in 15 minutes");
      const raw = await redis("GET", `user:${username}`);
      if (!raw) throw fail(400, "wrong username or PIN");
      const rec = JSON.parse(raw);
      const got = crypto.scryptSync(pin, rec.salt, SCRYPT_LEN);
      const want = Buffer.from(rec.hash, "hex");
      if (got.length !== want.length || !crypto.timingSafeEqual(got, want))
        throw fail(400, "wrong username or PIN");
      // A correct PIN clears the per-username attempt counter, so an attacker
      // who never learns the PIN cannot lock the real owner out by spamming
      // their username. The per-IP counter is left alone: it still throttles
      // the attacking source regardless of which username it targets.
      await redis("DEL", `rl:login-user:${username}`);
      await logWrite(addr, username, "login");
      return res.status(200).json(session(username));
    }

    throw fail(400, "unknown action");
  } catch (exc) {
    res.status(exc.status || 400).json({ ok: false, error: String(exc.message || exc) });
  }
};
