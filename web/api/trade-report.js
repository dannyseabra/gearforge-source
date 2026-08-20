// Trade board moderation: community reports plus the admin lever.
//
// Contract:
//   POST /api/trade-report
//     {action:"report", id, token}   session token required; 10/day per IP
//       -> {ok:true, reports:n, flagged:bool}
//       Reports land in a per-listing SET of reporter USERNAMES, so 3 reports
//       from distinct accounts mark the listing "flagged". Flagged means
//       "needs review", NOT hidden: it stays in the feed with a marker, so no
//       group of players can remove another player's listing by themselves.
//       Only admin-delete removes anything.
//       (Security review 2026-08-07: reporting was unauthenticated and
//       auto-hid listings, which let three parties - or one party laundering
//       requests through three visitors via a cross-site form post - suppress
//       any listing. Requiring a token, keying on accounts, and making
//       flagging non-destructive closes all of that.)
//     {action:"admin-delete", id, key}   removes the listing entirely
//     {action:"admin-restore", id, key}  clears a listing's review marker and
//       resets its reports -> {ok:true, listing}. The listings:flagged SREM in
//       it is legacy cleanup: nothing writes that set now that flagging leaves
//       listings in the feed.
//   The admin key is compared in constant time against the ADMIN_KEY env var.
//   Errors: 400 validation, 403 bad admin key, 404 unknown listing or wrong
//   method, 429 rate limited - all {ok:false, error}.
//
// Admin recipe (shell with ADMIN_KEY exported; id from the feed JSON):
//   curl -sX POST https://<deployment>/api/trade-report \
//     -H "Content-Type: application/json" \
//     -d "{\"action\":\"admin-delete\",\"id\":\"<listing id>\",\"key\":\"$ADMIN_KEY\"}"
//   swap "admin-delete" for "admin-restore" to bring a flagged listing back.
//
// Needs in Vercel: KV_REST_API_URL, KV_REST_API_TOKEN; ADMIN_KEY for the
// admin actions only. serve.py carries a local twin; keep the rules in sync.

const crypto = require("node:crypto");

const LISTING_ID_RE = /^[a-f0-9]{12}$/;
const REPORTS_TO_FLAG = 3; // marks for review; it does NOT hide the listing
// Keep in lockstep with LISTING_TTL_S in api/trade-listings.js: every SET of a
// listing record refreshes the same hard TTL so re-writing one here (flag /
// restore) does not accidentally clear it and let the key live forever.
const LISTING_TTL_S = 30 * 86400;
const LIMITS = {
  report: { max: 10, window: 86400 }, // per IP
  admin: { max: 10, window: 3600 }, // per IP: throttle ADMIN_KEY guessing
};

const fail = (status, msg) => Object.assign(new Error(msg), { status });

// Vercel overwrites x-forwarded-for with the true client IP at the edge, so
// element [0] is trustworthy on a standard deployment. x-vercel-forwarded-for
// is preferred because it survives even if a proxy is ever put in front.
const ip = (req) =>
  String(req.headers["x-vercel-forwarded-for"] ||
         req.headers["x-forwarded-for"] || "").split(",")[0].trim() ||
  (req.socket && req.socket.remoteAddress) || "unknown";

// Every state-changing endpoint is same-site only. The browser sets these
// headers itself and they cannot be forged by a cross-site form post, which
// is what makes this a CSRF gate rather than a suggestion. "none" covers a
// direct navigation or a curl call with no Origin (the admin recipe above).
const sameSite = (req) => {
  const site = req.headers["sec-fetch-site"];
  if (site) return site === "same-origin" || site === "same-site" || site === "none";
  const origin = req.headers.origin;
  if (!origin) return true; // no Origin at all: not a browser cross-site post
  const host = req.headers["x-forwarded-host"] || req.headers.host;
  try { return new URL(origin).host === host; } catch { return false; }
};

const tokenUser = (token) => {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) return null;
  const [user, exp, sig] = parts;
  if (!/^[a-z0-9_]{3,20}$/.test(user)) return null;
  if (!Number(exp) || Number(exp) * 1000 < Date.now()) return null;
  const want = crypto.createHmac("sha256", process.env.SESSION_SECRET)
    .update(`${user}.${exp}`).digest();
  let got;
  try { got = Buffer.from(sig, "hex"); } catch { return null; }
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
  return user;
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

const pipe = async (cmds) => {
  const r = await fetch(`${process.env.KV_REST_API_URL}/pipeline`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.KV_REST_API_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(cmds),
  });
  if (!r.ok) throw new Error(`redis pipeline failed (${r.status})`);
  return (await r.json()).map((x) => x.result);
};

const limited = async (kind, key, { max, window }) => {
  const n = await redis("INCR", `rl:${kind}:${key}`);
  if (n === 1) await redis("EXPIRE", `rl:${kind}:${key}`, window);
  return n > max;
};

const logWrite = (addr, user, action) =>
  pipe([
    ["LPUSH", "log:writes", JSON.stringify({ ip: addr, user, action, ts: Date.now() })],
    ["LTRIM", "log:writes", 0, 999],
  ]);

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(404).json({ ok: false, error: "not found" });
  try {
    if (!sameSite(req)) throw fail(403, "cross-site requests are not accepted");
    for (const k of ["KV_REST_API_URL", "KV_REST_API_TOKEN"])
      if (!process.env[k]) throw new Error(`${k} not configured`);
    const body = req.body || {};
    const addr = ip(req);
    const id = String(body.id || "");
    if (!LISTING_ID_RE.test(id)) throw fail(400, "bad listing id");

    if (body.action === "report") {
      if (!process.env.SESSION_SECRET) throw new Error("SESSION_SECRET not configured");
      const reporter = tokenUser(body.token);
      if (!reporter) throw fail(401, "log in to report a listing");
      if (await limited("report", addr, LIMITS.report))
        throw fail(429, "too many reports today");
      const raw = await redis("GET", `listing:${id}`);
      if (!raw) throw fail(404, "listing not found");
      const listing = JSON.parse(raw);
      if (listing.user === reporter) throw fail(400, "that is your own listing");
      // a set of usernames, so one account counts once however it reports
      await redis("SADD", `reports:${id}`, reporter);
      const n = await redis("SCARD", `reports:${id}`);
      let flagged = listing.status === "flagged";
      if (n >= REPORTS_TO_FLAG && listing.status === "active") {
        // Marked for review only. The listing stays in listings:active and in
        // the public feed; removal is an admin decision, never a crowd one.
        listing.status = "flagged";
        await redis("SET", `listing:${id}`, JSON.stringify(listing), "EX", LISTING_TTL_S);
        flagged = true;
      }
      await logWrite(addr, reporter, `report:${id}`);
      return res.status(200).json({ ok: true, reports: n, flagged });
    }

    if (body.action === "admin-delete" || body.action === "admin-restore") {
      if (!process.env.ADMIN_KEY) throw new Error("ADMIN_KEY not configured");
      // Throttle brute-force of ADMIN_KEY. This branch is unauthenticated until
      // the key check below, so without a limit the key can be guessed at the
      // full request rate. Counted before the check, so every guess burns quota.
      if (await limited("admin", addr, LIMITS.admin))
        throw fail(429, "too many admin attempts, try again later");
      // constant-time comparison; hashing both sides equalises the lengths
      const a = crypto.createHash("sha256").update(String(body.key || "")).digest();
      const b = crypto.createHash("sha256").update(process.env.ADMIN_KEY).digest();
      if (!crypto.timingSafeEqual(a, b)) {
        // log the miss too, so a guessing campaign is visible in log:writes
        await logWrite(addr, "admin", `admin-fail:${body.action}:${id}`);
        throw fail(403, "bad admin key");
      }
      const raw = await redis("GET", `listing:${id}`);

      if (body.action === "admin-restore") {
        if (!raw) throw fail(404, "listing not found");
        const listing = JSON.parse(raw);
        listing.status = "active";
        await pipe([
          ["SET", `listing:${id}`, JSON.stringify(listing), "EX", LISTING_TTL_S],
          ["SREM", "listings:flagged", id],
          ["SADD", "listings:active", id],
          ["SADD", `user:${listing.user}:listings`, id],
          ["DEL", `reports:${id}`], // restored = vindicated, count resets
        ]);
        await logWrite(addr, "admin", `admin-restore:${id}`);
        return res.status(200).json({ ok: true, listing });
      }

      const cmds = [
        ["DEL", `listing:${id}`],
        ["DEL", `shot:${id}`], // remove the image at source, not just its cache
        ["DEL", `reports:${id}`],
        ["SREM", "listings:active", id],
        ["SREM", "listings:flagged", id],
      ];
      if (raw) cmds.push(["SREM", `user:${JSON.parse(raw).user}:listings`, id]);
      await pipe(cmds);
      await logWrite(addr, "admin", `admin-delete:${id}`);
      return res.status(200).json({ ok: true });
    }

    throw fail(400, "unknown action");
  } catch (exc) {
    res.status(exc.status || 400).json({ ok: false, error: String(exc.message || exc) });
  }
};
