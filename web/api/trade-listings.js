// Trade board listings: the public feed plus the owner actions.
//
// Contract:
//   GET  /api/trade-listings
//     -> 200 {ok:true, servers:[{id,label}], listings:[{id,user,server,have,
//             want,note,status,created,bumped,lastBump}]} sorted by bumped
//        desc; CDN cached (s-maxage=30). servers is the canonical list - the
//        frontend renders labels from it and never hardcodes its own.
//        Listings whose bumped is older than 14 days are lazily expired right
//        here (opportunistic SREM on read - data never carries a Redis TTL).
//   POST /api/trade-listings {action, token, ...}
//     create   {server, have:[{itemId,qty}], want:{items:[{itemId,qty}],
//               text}, note, copy?} -> {ok:true, listing}  (echoes what was
//               stored). copy = the owner's described copy of the single have
//               item, {rarity?, rolls?:[{stat,value}], hasFx?} - public on the
//               feed since 2026-08-08 (Danny: rolls ARE the trade), whitelist-
//               cleaned like everything else and dropped when have is empty.
//     bump     {id} -> {ok:true, listing}  max once per 24 h; resets expiry
//     cancel   {id} -> {ok:true}
//     complete {id} -> {ok:true}
//     delete   {id} -> {ok:true}
//   Errors: 400 validation, 401 bad or expired token, 403 not your listing,
//   404 unknown listing or wrong method, 429 rate limited - {ok:false,error}.
//
// Free text (note, want.text, 200 chars) is stored raw and escaped
// client-side at render time, but "<" and http(s):// substrings are rejected
// outright - that kills the markup and link/phishing/RMT vectors at the door.
//
// Item ids are validated by shape only (ID_RE), not against an allowlist:
// these are bare serverless functions with no build step, so baking the
// items_merged.json id list in would go stale silently. The create response
// echoes the stored listing and the client resolves names against its own DB
// copy, so an invented id just renders as an unknown item. A strict
// server-side allowlist is worth adding once the id list stabilises.
//
// Storage keys: listing:{id} JSON; listings:active SET; listings:flagged SET
// (trade-report.js moves ids there); user:{name}:listings SET (active +
// flagged, caps a user at 10); rl:* counters; log:writes capped log.
//
// Needs in Vercel: KV_REST_API_URL, KV_REST_API_TOKEN, SESSION_SECRET.
// serve.py carries a local twin of this endpoint; keep the rules in sync.

const crypto = require("node:crypto");

// The single source of truth for game servers (real list from Danny,
// 2026-08-07). Listings store the id, the UI renders the label, and the GET
// response carries this array so the frontend never hardcodes it. Operations:
//   rename a server = change its label here (ids never change)
//   merge / retire  = alias the old id to the survivor in SERVER_ALIASES
//   add a server    = append an entry
// Duplicated in serve.py's twin (TRADE_SERVERS); update both together.
// The labels are the names the game shows, corrected by Danny 2026-08-07. They
// follow Google Cloud region naming, which fits: the gateway resolves to GCP.
// The ids mirror the matching GCP region so they stay stable and guessable.
const SERVERS = [
  { id: "sa-east-1", label: "South America East 1" },
  { id: "us-west-1", label: "US West 1" },
  { id: "us-central-1", label: "USA Centra 1" },
  { id: "eu-west-1", label: "Europe West 1" },
  { id: "eu-west-3", label: "Europe West 3" },
  { id: "asia-east-1", label: "Asia East 1" },
];
// old id -> current id. Applied on create (an aliased old id is accepted and
// the current id is stored) and on the feed (stored ids are normalised on
// read), so a merge needs no data migration. The first entries are the
// placeholder ids used before Danny supplied the real list; they exist so dev
// listings created against the placeholders still resolve.
const SERVER_ALIASES = {
  "us-1": "us-west-1", "us-2": "us-central-1", "us-3": "us-west-1",
  "eu-1": "eu-west-1", "eu-2": "eu-west-1", "eu-3": "eu-west-3",
  "eu-4": "eu-west-3", asia: "asia-east-1", sa: "sa-east-1",
};
const SERVER_IDS = new Set(SERVERS.map((s) => s.id));
// mixed-case ids (feet_AA0001) became first-class with the official API
// overlay (2026-08-07); keep in lockstep with TRADE_ITEM_ID_RE in serve.py
const ID_RE = /^[A-Za-z0-9_]{2,64}$/; // item ids (see allowlist note above)
const LISTING_ID_RE = /^[a-f0-9]{12}$/;
const MAX_TEXT = 200;
const MAX_ITEMS = 8; // have/want line caps
const MAX_QTY = 9999;
const MAX_ACTIVE = 10; // active + flagged listings per user
const EXPIRY_MS = 14 * 86400 * 1000;
// Hard TTL on listing:{id} and shot:{id} so nothing is retained forever
// regardless of code path (Upstash free tier is 256 MB). Comfortably beyond
// the 14-day active-set expiry; every SET of the listing refreshes it, so a
// bumped listing stays alive while a closed/expired one lingers at most this
// long before Redis reaps it and its image. Keep in lockstep with
// LISTING_TTL_S in api/trade-report.js.
const LISTING_TTL_S = 30 * 86400;
const BUMP_COOLDOWN_MS = 24 * 3600 * 1000;
const LIMITS = { create: { max: 20, window: 86400 } }; // per user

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

const cleanText = (s, field) => {
  const t = String(s || "").trim();
  if (t.length > MAX_TEXT) throw fail(400, `${field} longer than ${MAX_TEXT} characters`);
  if (t.includes("<")) throw fail(400, `${field} must not contain "<"`);
  if (/https?:\/\//i.test(t)) throw fail(400, `${field} must not contain links`);
  return t;
};

// The owner's described copy: which rarity variant, which rolled lines, and
// whether the legendary effect is on it. Stat keys are shape-validated only,
// same reasoning as ID_RE (no baked-in stat list to go stale); values must be
// finite numbers, so nothing here can carry markup or links. The client
// renders it against its own DB, so an invented stat just shows as its raw
// key. Keep in lockstep with _clean_copy in serve.py.
const RARITY_NAMES = new Set(["common", "uncommon", "rare", "epic", "legendary"]);
const STAT_RE = /^[a-z][a-z0-9_]{1,39}$/;
const MAX_ROLLS = 8;
const cleanCopy = (c) => {
  if (c === undefined || c === null) return undefined;
  if (typeof c !== "object" || Array.isArray(c)) throw fail(400, "copy: bad shape");
  const out = {};
  if (c.rarity !== undefined && c.rarity !== null) {
    if (!RARITY_NAMES.has(c.rarity)) throw fail(400, "copy: bad rarity");
    out.rarity = c.rarity;
  }
  if (c.rolls !== undefined && c.rolls !== null) {
    if (!Array.isArray(c.rolls)) throw fail(400, "copy: rolls must be a list");
    if (c.rolls.length > MAX_ROLLS) throw fail(400, `copy: too many rolls (max ${MAX_ROLLS})`);
    const seen = new Set();
    out.rolls = c.rolls.map((r) => {
      const o = r || {};
      const stat = String(o.stat || "");
      if (!STAT_RE.test(stat)) throw fail(400, "copy: bad roll stat");
      if (seen.has(stat)) throw fail(400, "copy: duplicate roll stat");
      seen.add(stat);
      // Strict, matching _clean_copy in serve.py: value must ALREADY be a JSON
      // number. No "999"/true/[42]/null coercion - Number() would accept those
      // and silently store a coerced value the local twin would 400 on.
      const value = o.value;
      if (typeof value !== "number" || !Number.isFinite(value) || Math.abs(value) > 100000)
        throw fail(400, "copy: bad roll value");
      return { stat, value: Math.round(value * 100) / 100 };
    });
    if (!out.rolls.length) delete out.rolls;
  }
  if (c.hasFx === true) out.hasFx = true;
  return (out.rarity || out.rolls || out.hasFx) ? out : undefined;
};

const cleanItems = (arr, field, min) => {
  if (!Array.isArray(arr)) throw fail(400, `${field} must be a list of items`);
  if (arr.length < min) throw fail(400, "offer at least one item");
  if (arr.length > MAX_ITEMS) throw fail(400, `${field}: too many items (max ${MAX_ITEMS})`);
  return arr.map((it) => {
    const o = it || {};
    const itemId = String(o.itemId || "");
    if (!ID_RE.test(itemId)) throw fail(400, `${field}: bad item id`);
    const qty = Number(o.qty === undefined || o.qty === null ? 1 : o.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY)
      throw fail(400, `${field}: bad quantity`);
    return { itemId, qty };
  });
};

module.exports = async (req, res) => {
  try {
    const need = ["KV_REST_API_URL", "KV_REST_API_TOKEN"];
    if (req.method !== "GET") need.push("SESSION_SECRET");
    for (const k of need) if (!process.env[k]) throw new Error(`${k} not configured`);

    if (req.method === "GET") {
      const ids = (await redis("SMEMBERS", "listings:active")) || [];
      const listings = [];
      if (ids.length) {
        const raws = await redis("MGET", ...ids.map((i) => `listing:${i}`));
        const cutoff = Date.now() - EXPIRY_MS;
        const dead = [];
        ids.forEach((id, i) => {
          const l = raws[i] ? JSON.parse(raws[i]) : null;
          if (l && l.bumped >= cutoff) {
            // normalise merged/retired server ids on read: a merge is just a
            // SERVER_ALIASES entry, never a data migration
            l.server = SERVER_ALIASES[l.server] || l.server;
            listings.push(l);
          } else dead.push({ id, l });
        });
        if (dead.length) {
          // lazy expiry sweep; best-effort, the feed returns regardless
          const cmds = [];
          for (const { id, l } of dead) {
            cmds.push(["SREM", "listings:active", id]);
            cmds.push(["DEL", `shot:${id}`]); // free the image on expiry too
            if (l) {
              cmds.push(["SREM", `user:${l.user}:listings`, id]);
              cmds.push(["SET", `listing:${id}`,
                JSON.stringify({ ...l, status: "expired" }), "EX", LISTING_TTL_S]);
            }
          }
          try { await pipe(cmds); } catch {}
        }
      }
      listings.sort((a, b) => b.bumped - a.bumped);
      res.setHeader("Cache-Control", "s-maxage=30, stale-while-revalidate=30");
      return res.status(200).json({ ok: true, servers: SERVERS, listings });
    }

    if (req.method !== "POST") return res.status(404).json({ ok: false, error: "not found" });
    if (!sameSite(req)) throw fail(403, "cross-site requests are not accepted");
    const body = req.body || {};
    const user = tokenUser(body.token);
    if (!user) throw fail(401, "invalid or expired session, log in again");
    const addr = ip(req);

    if (body.action === "create") {
      if (await limited("create", user, LIMITS.create))
        throw fail(429, "too many listings created today");
      // accept an aliased old id but store the current one
      let server = String(body.server || "");
      server = SERVER_ALIASES[server] || server;
      if (!SERVER_IDS.has(server))
        throw fail(400, `server must be one of: ${SERVERS.map((s) => s.id).join(", ")}`);
      const want = body.want || {};
      const now = Date.now();
      // A screenshot can BE the offer (Danny, 2026-08-07): players trade by
      // posting pictures, and demanding an item id first blocks exactly the
      // player who cannot name their drop. So `have` may be empty when the
      // listing declares a screenshot, and the image is uploaded straight after
      // via api/trade-image.js keyed on this listing's id. `shot` is only a
      // declaration - the flag says "expect an image", and the card says so if
      // one never arrives, rather than the listing silently looking empty.
      const shot = body.shot === true;
      const listing = {
        id: crypto.randomBytes(6).toString("hex"),
        user,
        server,
        shot,
        have: cleanItems(body.have, "have", shot ? 0 : 1),
        want: {
          items: cleanItems(want.items || [], "want", 0),
          text: cleanText(want.text, "want text"),
        },
        note: cleanText(body.note, "note"),
        status: "active",
        created: now,
        bumped: now, // sort + expiry clock
        lastBump: 0, // cooldown clock; creation does not count as a bump
      };
      // the described copy only means something with a have item to hang on
      const copy = cleanCopy(body.copy);
      if (copy && listing.have.length) listing.copy = copy;
      if ((await redis("SCARD", `user:${user}:listings`)) >= MAX_ACTIVE)
        throw fail(400, `you already have ${MAX_ACTIVE} active listings`);
      await pipe([
        ["SET", `listing:${listing.id}`, JSON.stringify(listing), "EX", LISTING_TTL_S],
        ["SADD", "listings:active", listing.id],
        ["SADD", `user:${user}:listings`, listing.id],
      ]);
      await logWrite(addr, user, `create:${listing.id}`);
      return res.status(200).json({ ok: true, listing });
    }

    // remaining actions all target one of the caller's own listings
    const id = String(body.id || "");
    if (!LISTING_ID_RE.test(id)) throw fail(400, "bad listing id");
    const raw = await redis("GET", `listing:${id}`);
    if (!raw) throw fail(404, "listing not found");
    const listing = JSON.parse(raw);
    if (listing.user !== user) throw fail(403, "not your listing");

    if (body.action === "bump") {
      if (listing.status !== "active") throw fail(400, "only active listings can be bumped");
      if (listing.lastBump && Date.now() - listing.lastBump < BUMP_COOLDOWN_MS)
        throw fail(400, "already bumped in the last 24 h");
      listing.bumped = listing.lastBump = Date.now();
      await redis("SET", `listing:${id}`, JSON.stringify(listing), "EX", LISTING_TTL_S);
      await logWrite(addr, user, `bump:${id}`);
      return res.status(200).json({ ok: true, listing });
    }

    if (body.action === "cancel" || body.action === "complete") {
      listing.status = body.action === "cancel" ? "cancelled" : "completed";
      await pipe([
        ["SET", `listing:${id}`, JSON.stringify(listing), "EX", LISTING_TTL_S],
        ["DEL", `shot:${id}`], // a closed listing never shows its image again
        ["SREM", "listings:active", id],
        ["SREM", "listings:flagged", id],
        ["SREM", `user:${user}:listings`, id],
      ]);
      await logWrite(addr, user, `${body.action}:${id}`);
      return res.status(200).json({ ok: true });
    }

    if (body.action === "delete") {
      await pipe([
        ["DEL", `listing:${id}`],
        ["DEL", `shot:${id}`], // the image dies with its listing, never orphaned
        ["DEL", `reports:${id}`],
        ["SREM", "listings:active", id],
        ["SREM", "listings:flagged", id],
        ["SREM", `user:${user}:listings`, id],
      ]);
      await logWrite(addr, user, `delete:${id}`);
      return res.status(200).json({ ok: true });
    }

    throw fail(400, "unknown action");
  } catch (exc) {
    res.status(exc.status || 400).json({ ok: false, error: String(exc.message || exc) });
  }
};
