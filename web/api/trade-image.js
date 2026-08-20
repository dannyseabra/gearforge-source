// Screenshot storage for the trade board: the picture IS the listing.
//
// Why this exists as its own endpoint rather than a field on the listing:
// api/trade-listings.js returns EVERY active listing in one GET, so an image in
// the listing record would be multiplied by the whole board on every page load.
// Here each image is a separate key fetched lazily by the card that needs it.
// The Gearforge inbox cannot serve them either - that repo is private.
//
// Routes:
//   GET  ?id=<listing id>  -> the image bytes, short browser cache, no edge
//                             cache, so an admin takedown clears quickly
//   POST {token, id, data} -> store, owner only, one image per listing
//
// Deleting a listing DELs shot:{id} in trade-listings.js, so images are never
// orphaned. Nothing here writes to the listing record.
//
// MODERATION, and it is deliberate (Danny, 2026-08-07): an uploaded image is
// public immediately with no report path. This is the FIRST user-supplied
// content the public site displays, so the abuse surface is real and the only
// removal route is admin-delete with ADMIN_KEY. It is acceptable only while the
// board is unannounced. Revisit before the URL is shared widely - the note is
// in HANDOVER.md under the trade board.
//
// Needs in Vercel: KV_REST_API_URL, KV_REST_API_TOKEN, SESSION_SECRET.

const crypto = require("node:crypto");

const LISTING_ID_RE = /^[a-f0-9]{12}$/;
// base64 payload cap. The client downscales first, so a tooltip crop lands far
// under this; the ceiling is here to stop Redis being used as a file host.
const MAX_B64 = 400_000;
const TYPES = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp" };
const LIMITS = { shot: { max: 30, window: 86400 } }; // uploads per user per day

const fail = (status, msg) => Object.assign(new Error(msg), { status });

const ip = (req) =>
  String(req.headers["x-vercel-forwarded-for"] ||
         req.headers["x-forwarded-for"] || "").split(",")[0].trim() ||
  (req.socket && req.socket.remoteAddress) || "unknown";

// Same-site only on writes: the browser sets these headers itself, so a
// cross-site form post cannot forge them. "none" covers navigation and curl.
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

const limited = async (kind, key, { max, window }) => {
  const n = await redis("INCR", `rl:${kind}:${key}`);
  if (n === 1) await redis("EXPIRE", `rl:${kind}:${key}`, window);
  return n > max;
};

const sign = (user, exp) =>
  crypto.createHmac("sha256", process.env.SESSION_SECRET)
    .update(`${user}.${exp}`).digest("hex");

// "user.expiry.sig" -> username, or null when missing/expired/forged
const tokenUser = (token) => {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) return null;
  const [user, exp, sig] = parts;
  if (!/^\d+$/.test(exp) || Number(exp) * 1000 < Date.now()) return null;
  const a = Buffer.from(sig), b = Buffer.from(sign(user, exp));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  return user;
};

// "data:image/png;base64,AAAA" -> {kind, b64}; rejects anything else.
// The declared type is checked against the actual magic bytes below, so a
// mislabelled payload cannot be served as an image type it is not.
const parseDataUrl = (raw) => {
  const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(raw || ""));
  if (!m) throw fail(400, "expected a base64 PNG, JPEG or WEBP data URL");
  const [, kind, b64] = m;
  if (b64.length > MAX_B64) throw fail(413, "image too large - crop to the tooltip");
  const buf = Buffer.from(b64, "base64");
  const png = buf.length > 8 && buf.subarray(0, 8)
    .equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const jpeg = buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const webp = buf.length > 12 && buf.subarray(0, 4).toString("latin1") === "RIFF" &&
               buf.subarray(8, 12).toString("latin1") === "WEBP";
  const actual = png ? "png" : jpeg ? "jpeg" : webp ? "webp" : null;
  if (!actual) throw fail(400, "that does not look like an image file");
  if (actual !== kind) throw fail(400, "image type does not match its contents");
  return { kind, b64 };
};

module.exports = async (req, res) => {
  try {
    for (const k of ["KV_REST_API_URL", "KV_REST_API_TOKEN"])
      if (!process.env[k]) throw new Error(`${k} not configured`);

    if (req.method === "GET") {
      const id = String((req.query && req.query.id) || "");
      if (!LISTING_ID_RE.test(id)) throw fail(400, "bad listing id");
      const raw = await redis("GET", `shot:${id}`);
      if (!raw) {
        // No long cache on a miss. A headers rule would apply by path and cache
        // the 404 too, which cost two deploys on 2026-08-07; here the status
        // decides, so a later upload is picked up immediately.
        res.setHeader("Cache-Control", "no-store");
        throw fail(404, "no screenshot for that listing");
      }
      const { kind, b64 } = parseDataUrl(raw);
      const buf = Buffer.from(b64, "base64");
      // one image per listing id and a listing never swaps its image, so a
      // short browser cache is safe - but NOT immutable and NOT shared/edge
      // cached (s-maxage=0), so an admin takedown (DEL shot:{id}) becomes
      // visible within minutes instead of being pinned for a week
      res.setHeader("Content-Type", TYPES[kind]);
      res.setHeader("Content-Length", String(buf.length));
      res.setHeader("Cache-Control", "public, max-age=300, s-maxage=0");
      // it is a bitmap from an untrusted uploader: never let it be sniffed into
      // something executable, and never let it render as a top-level document
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Disposition", "inline");
      return res.status(200).end(buf);
    }

    if (req.method !== "POST") throw fail(405, "GET or POST only");
    if (!sameSite(req)) throw fail(403, "cross-site request refused");
    if (!process.env.SESSION_SECRET) throw new Error("SESSION_SECRET not configured");

    const body = req.body || {};
    const user = tokenUser(body.token);
    if (!user) throw fail(401, "log in again");
    const id = String(body.id || "");
    if (!LISTING_ID_RE.test(id)) throw fail(400, "bad listing id");

    const rawListing = await redis("GET", `listing:${id}`);
    if (!rawListing) throw fail(404, "listing not found");
    if (JSON.parse(rawListing).user !== user) throw fail(403, "not your listing");
    if (await limited("shot", user, LIMITS.shot))
      throw fail(429, "too many screenshots today");
    // one per listing: re-posting would let a listing swap its picture after
    // people have seen it, which is also why the GET may cache it by id at all
    if (await redis("EXISTS", `shot:${id}`))
      throw fail(409, "that listing already has a screenshot");

    const { b64, kind } = parseDataUrl(body.data);
    await redis("SET", `shot:${id}`, `data:image/${kind};base64,${b64}`);
    await redis("LPUSH", "log:writes",
      JSON.stringify({ ip: ip(req), user, action: `shot:${id}`, ts: Date.now() }));
    await redis("LTRIM", "log:writes", 0, 999);
    return res.status(200).json({ ok: true });
  } catch (exc) {
    res.status(exc.status || 400).json({ ok: false, error: String(exc.message || exc) });
  }
};
