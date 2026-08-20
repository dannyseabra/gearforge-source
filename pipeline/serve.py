"""Static server for the item DB plus the trade-board API twins.

Run:  python serve.py   (replaces `python -m http.server 8123`)

This script lives in pipeline/, but the deployable site lives in the sibling
web/ directory (the Vercel "Root Directory"). It therefore serves ../web as the
document root on http://localhost:8123, matching what Vercel deploys, and twins
the trade-board endpoints (api/trade-auth.js, api/trade-listings.js,
api/trade-report.js, api/trade-image.js) so the trade UI can be tested honestly
offline - see the "trade board" section below.

The community submission inbox this file used to host was retired in the
2026-08 security pass; its backend endpoint and the Vercel function that
mirrored it are gone, and community/ is untouched by this server now.
"""
import base64
import functools
import hashlib
import hmac
import json
import math
import os
import re
import secrets
import threading
import time
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).parent
# Document root = the sibling web/ dir (Vercel's Root Directory), so localhost
# serves exactly what deploys. trade-dev.json stays next to this script (local,
# gitignored); it is created/read here and is intentionally not part of web/.
WEB_DIR = (HERE.parent / "web").resolve()
PORT = 8123


# ---------------------------------------------------------------- trade board
# Local twins of api/trade-auth.js, api/trade-listings.js, api/trade-report.js
# and api/trade-image.js: same request/response shapes, same scrypt PIN
# hashing, same validation, caps, lazy 14-day expiry and bump rules, so the
# trade UI can be tested honestly against localhost. Deliberate simplifications,
# all because everything here is a single 127.0.0.1 client: the only rate limit
# is the per-username login counter (no per-IP login, report or admin limits),
# and there is no write log - so production's admin brute-force throttle and its
# failed-admin logging have nothing meaningful to mirror here. Reporting DOES
# mirror production: it needs a session token, keys on the reporter's ACCOUNT,
# and three distinct accounts only MARK a listing for review - it stays in the
# feed and only admin-delete removes it. Redis key TTLs have no JSON-file
# equivalent, so production's hard 30-day TTL is production-only; here the lazy
# expiry plus the explicit shot cleanup below stand in for it. State lives in a
# module dict persisted to trade-dev.json (gitignored), written WITHOUT a BOM.

TRADE_DB = HERE / "trade-dev.json"
TRADE_SECRET = os.environ.get("SESSION_SECRET", "dev-secret")
# locally any key works by exporting ADMIN_KEY; the default is simply "dev"
TRADE_ADMIN_KEY = os.environ.get("ADMIN_KEY", "dev")
# The single source of truth for game servers (real list from Danny,
# 2026-08-07). Listings store the id, the UI renders the label, and the GET
# response carries this list so the frontend never hardcodes it. Operations:
#   rename a server = change its label here (ids never change)
#   merge / retire  = alias the old id to the survivor in TRADE_SERVER_ALIASES
#   add a server    = append an entry
# Keep in sync with SERVERS in api/trade-listings.js.
# Labels are the names the game shows, corrected by Danny 2026-08-07. They
# follow Google Cloud region naming, which fits: the gateway resolves to GCP.
# The ids mirror the matching GCP region so they stay stable and guessable.
TRADE_SERVERS = [
    {"id": "sa-east-1", "label": "South America East 1"},
    {"id": "us-west-1", "label": "US West 1"},
    {"id": "us-central-1", "label": "USA Centra 1"},
    {"id": "eu-west-1", "label": "Europe West 1"},
    {"id": "eu-west-3", "label": "Europe West 3"},
    {"id": "asia-east-1", "label": "Asia East 1"},
]
# old id -> current id. Applied on create (an aliased old id is accepted and
# the current id is stored) and on the feed (stored ids are normalised on
# read), so a merge needs no data migration. The first entries are the
# placeholder ids used before Danny supplied the real list; they exist so dev
# listings created against the placeholders still resolve.
TRADE_SERVER_ALIASES = {
    "us-1": "us-west-1", "us-2": "us-central-1", "us-3": "us-west-1",
    "eu-1": "eu-west-1", "eu-2": "eu-west-1", "eu-3": "eu-west-3",
    "eu-4": "eu-west-3", "asia": "asia-east-1", "sa": "sa-east-1",
}
TRADE_SERVER_IDS = {s["id"] for s in TRADE_SERVERS}
TRADE_USER_RE = re.compile(r"^[a-z0-9_]{3,20}$")
TRADE_PIN_RE = re.compile(r"^\d{4,8}$")
# mixed-case ids (feet_AA0001) became first-class with the official API
# overlay (2026-08-07); keep in lockstep with ID_RE in api/trade-listings.js
TRADE_ITEM_ID_RE = re.compile(r"^[A-Za-z0-9_]{2,64}$")
TRADE_MAX_TEXT = 200
TRADE_MAX_ITEMS = 8
TRADE_MAX_QTY = 9999
TRADE_MAX_ACTIVE = 10
TRADE_EXPIRY_MS = 14 * 86400 * 1000
TRADE_BUMP_MS = 24 * 3600 * 1000
TRADE_LOCK = threading.Lock()
_trade = None


class TradeError(Exception):
    def __init__(self, msg, status=400):
        super().__init__(msg)
        self.status = status


def _now_ms():
    return int(time.time() * 1000)


def _trade_store():
    global _trade
    if _trade is None:
        if TRADE_DB.exists():
            _trade = json.loads(TRADE_DB.read_text(encoding="utf-8-sig"))
        else:
            _trade = {"users": {}, "listings": {}, "active": [], "flagged": [],
                      "reports": {}, "logins": {}}
    return _trade


def _trade_save():
    # utf-8 without a BOM: a BOM once broke the submission endpoint
    TRADE_DB.write_text(json.dumps(_trade, indent=1, ensure_ascii=False),
                        encoding="utf-8")


def _scrypt_pin(pin, salt):
    # must match api/trade-auth.js: Node scryptSync defaults (N=16384, r=8,
    # p=1), 64-byte key, the hex salt string fed to scrypt as-is
    return hashlib.scrypt(pin.encode(), salt=salt.encode(), n=16384, r=8, p=1,
                          maxmem=64 * 1024 * 1024, dklen=64).hex()


def _sign_token(user, exp):
    return hmac.new(TRADE_SECRET.encode(), f"{user}.{exp}".encode(),
                    hashlib.sha256).hexdigest()


def _session(user):
    exp = int(time.time()) + 30 * 86400
    return {"ok": True, "token": f"{user}.{exp}.{_sign_token(user, exp)}",
            "user": user, "expires": exp}


def _token_user(token):
    parts = str(token or "").split(".")
    if len(parts) != 3 or not parts[1].isdigit():
        return None
    user, exp, sig = parts
    if int(exp) < time.time():
        return None
    if not hmac.compare_digest(sig, _sign_token(user, exp)):
        return None
    return user


def _clean_text(s, field):
    t = str(s or "").strip()
    if len(t) > TRADE_MAX_TEXT:
        raise TradeError(f"{field} longer than {TRADE_MAX_TEXT} characters")
    if "<" in t:
        raise TradeError(f'{field} must not contain "<"')
    if re.search(r"https?://", t, re.I):
        raise TradeError(f"{field} must not contain links")
    return t


def _clean_items(arr, field, minimum):
    if not isinstance(arr, list):
        raise TradeError(f"{field} must be a list of items")
    if len(arr) < minimum:
        raise TradeError("offer at least one item")
    if len(arr) > TRADE_MAX_ITEMS:
        raise TradeError(f"{field}: too many items (max {TRADE_MAX_ITEMS})")
    out = []
    for raw in arr:
        o = raw if isinstance(raw, dict) else {}
        item_id = str(o.get("itemId") or "")
        if not TRADE_ITEM_ID_RE.fullmatch(item_id):
            raise TradeError(f"{field}: bad item id")
        qty = o.get("qty", 1)
        if isinstance(qty, str) and qty.isdigit():
            qty = int(qty)
        if isinstance(qty, bool) or not isinstance(qty, int) \
                or not 1 <= qty <= TRADE_MAX_QTY:
            raise TradeError(f"{field}: bad quantity")
        out.append({"itemId": item_id, "qty": qty})
    return out


TRADE_RARITIES = {"common", "uncommon", "rare", "epic", "legendary"}
TRADE_STAT_RE = re.compile(r"^[a-z][a-z0-9_]{1,39}$")
TRADE_MAX_ROLLS = 8


def _clean_copy(c):
    """Mirror of cleanCopy in api/trade-listings.js - keep in lockstep."""
    if c is None:
        return None
    if not isinstance(c, dict):
        raise TradeError("copy: bad shape")
    out = {}
    rarity = c.get("rarity")
    if rarity is not None:
        if rarity not in TRADE_RARITIES:
            raise TradeError("copy: bad rarity")
        out["rarity"] = rarity
    rolls = c.get("rolls")
    if rolls is not None:
        if not isinstance(rolls, list):
            raise TradeError("copy: rolls must be a list")
        if len(rolls) > TRADE_MAX_ROLLS:
            raise TradeError(f"copy: too many rolls (max {TRADE_MAX_ROLLS})")
        seen = set()
        cleaned = []
        for raw in rolls:
            o = raw if isinstance(raw, dict) else {}
            stat = str(o.get("stat") or "")
            if not TRADE_STAT_RE.fullmatch(stat):
                raise TradeError("copy: bad roll stat")
            if stat in seen:
                raise TradeError("copy: duplicate roll stat")
            seen.add(stat)
            value = o.get("value")
            if isinstance(value, bool) or not isinstance(value, (int, float)) \
                    or not math.isfinite(value) or abs(value) > 100000:
                raise TradeError("copy: bad roll value")
            cleaned.append({"stat": stat, "value": round(value * 100) / 100})
        if cleaned:
            out["rolls"] = cleaned
    if c.get("hasFx") is True:
        out["hasFx"] = True
    return out if out else None


def _drop_listing(store, lid):
    for key in ("active", "flagged"):
        if lid in store[key]:
            store[key].remove(lid)


def trade_auth(body):
    store = _trade_store()
    username = str(body.get("username") or "").strip().lower()
    pin = str(body.get("pin") or "")
    if not TRADE_USER_RE.fullmatch(username):
        raise TradeError("username must be 3-20 characters of a-z, 0-9 or _")
    if not TRADE_PIN_RE.fullmatch(pin):
        raise TradeError("PIN must be 4-8 digits")

    if body.get("action") == "register":
        if username in store["users"]:
            raise TradeError("username taken")
        salt = secrets.token_hex(16)
        store["users"][username] = {"salt": salt,
                                    "hash": _scrypt_pin(pin, salt),
                                    "created": _now_ms()}
        _trade_save()
        return _session(username)

    if body.get("action") == "login":
        # counted before the PIN check so failed attempts burn the quota
        rl = store["logins"].get(username) or {"n": 0, "reset": 0}
        if time.time() > rl["reset"]:
            rl = {"n": 0, "reset": time.time() + 900}
        rl["n"] += 1
        store["logins"][username] = rl
        _trade_save()
        if rl["n"] > 10:
            raise TradeError("too many attempts, try again in 15 minutes", 429)
        rec = store["users"].get(username)
        if not rec or not hmac.compare_digest(rec["hash"],
                                              _scrypt_pin(pin, rec["salt"])):
            raise TradeError("wrong username or PIN")
        # a correct PIN clears the per-username lockout (mirrors trade-auth.js),
        # so spamming a victim's username cannot lock the real owner out
        store["logins"].pop(username, None)
        _trade_save()
        return _session(username)

    raise TradeError("unknown action")


def trade_listings_get(body=None):
    store = _trade_store()
    cutoff = _now_ms() - TRADE_EXPIRY_MS
    live, dirty = [], False
    for lid in list(store["active"]):
        l = store["listings"].get(lid)
        if l and l["bumped"] >= cutoff:
            # normalise merged/retired server ids on read: a merge is just an
            # alias entry, never a data migration
            l["server"] = TRADE_SERVER_ALIASES.get(l["server"], l["server"])
            live.append(l)
        else:  # lazy expiry, same sweep the production GET does
            store["active"].remove(lid)
            store.setdefault("shots", {}).pop(lid, None)  # free the image too
            if l:
                l["status"] = "expired"
            dirty = True
    if dirty:
        _trade_save()
    live.sort(key=lambda l: -l["bumped"])
    return {"ok": True, "servers": TRADE_SERVERS, "listings": live}


def trade_listings_post(body):
    store = _trade_store()
    user = _token_user(body.get("token"))
    if not user:
        raise TradeError("invalid or expired session, log in again", 401)
    action = body.get("action")

    if action == "create":
        # accept an aliased old id but store the current one
        server = str(body.get("server") or "")
        server = TRADE_SERVER_ALIASES.get(server, server)
        if server not in TRADE_SERVER_IDS:
            raise TradeError("server must be one of: "
                             + ", ".join(s["id"] for s in TRADE_SERVERS))
        want = body.get("want") or {}
        now = _now_ms()
        listing = {
            "id": secrets.token_hex(6),
            "user": user,
            "server": server,
            # a screenshot can BE the offer, so `have` may be empty when the
            # listing declares one (mirrors api/trade-listings.js)
            "shot": body.get("shot") is True,
            "have": _clean_items(body.get("have"), "have",
                                 0 if body.get("shot") is True else 1),
            "want": {"items": _clean_items(want.get("items") or [], "want", 0),
                     "text": _clean_text(want.get("text"), "want text")},
            "note": _clean_text(body.get("note"), "note"),
            "status": "active",
            "created": now,
            "bumped": now,   # sort + expiry clock
            "lastBump": 0,   # cooldown clock; creation is not a bump
        }
        # the described copy only means something with a have item to hang on
        copy = _clean_copy(body.get("copy"))
        if copy and listing["have"]:
            listing["copy"] = copy
        owned = [i for i in store["active"] + store["flagged"]
                 if store["listings"].get(i, {}).get("user") == user]
        if len(owned) >= TRADE_MAX_ACTIVE:
            raise TradeError(f"you already have {TRADE_MAX_ACTIVE} active listings")
        store["listings"][listing["id"]] = listing
        store["active"].append(listing["id"])
        _trade_save()
        return {"ok": True, "listing": listing}

    # remaining actions all target one of the caller's own listings
    lid = str(body.get("id") or "")
    l = store["listings"].get(lid)
    if not l:
        raise TradeError("listing not found", 404)
    if l["user"] != user:
        raise TradeError("not your listing", 403)

    if action == "bump":
        if l["status"] != "active":
            raise TradeError("only active listings can be bumped")
        if l.get("lastBump") and _now_ms() - l["lastBump"] < TRADE_BUMP_MS:
            raise TradeError("already bumped in the last 24 h")
        l["bumped"] = l["lastBump"] = _now_ms()
        _trade_save()
        return {"ok": True, "listing": l}

    if action in ("cancel", "complete"):
        l["status"] = "cancelled" if action == "cancel" else "completed"
        _drop_listing(store, lid)
        store.setdefault("shots", {}).pop(lid, None)  # a closed listing frees its image
        _trade_save()
        return {"ok": True}

    if action == "delete":
        _drop_listing(store, lid)
        store["listings"].pop(lid, None)
        store["reports"].pop(lid, None)
        store.setdefault("shots", {}).pop(lid, None)   # never orphan an image
        _trade_save()
        return {"ok": True}

    raise TradeError("unknown action")


def trade_report(body):
    store = _trade_store()
    action = body.get("action")
    lid = str(body.get("id") or "")

    if action == "report":
        # Mirrors the post-review contract (2026-08-07): a session token is
        # required, reports are keyed on the ACCOUNT, and reaching the
        # threshold only marks the listing for review. It stays in the feed;
        # removing anything is an admin decision, never a crowd one.
        reporter = _token_user(body.get("token"))
        if not reporter:
            raise TradeError("log in to report a listing", 401)
        l = store["listings"].get(lid)
        if not l:
            raise TradeError("listing not found", 404)
        if l["user"] == reporter:
            raise TradeError("that is your own listing")
        reports = store["reports"].setdefault(lid, [])
        if reporter not in reports:
            reports.append(reporter)
        flagged = l["status"] == "flagged"
        if len(reports) >= 3 and l["status"] == "active":
            l["status"] = "flagged"
            flagged = True
        _trade_save()
        return {"ok": True, "reports": len(reports), "flagged": flagged}

    if action in ("admin-delete", "admin-restore"):
        if not hmac.compare_digest(str(body.get("key") or ""), TRADE_ADMIN_KEY):
            raise TradeError("bad admin key", 403)
        l = store["listings"].get(lid)
        if action == "admin-restore":
            if not l:
                raise TradeError("listing not found", 404)
            l["status"] = "active"
            _drop_listing(store, lid)
            store["active"].append(lid)
            store["reports"].pop(lid, None)  # restored = vindicated
            _trade_save()
            return {"ok": True, "listing": l}
        _drop_listing(store, lid)
        store["listings"].pop(lid, None)
        store["reports"].pop(lid, None)
        store.setdefault("shots", {}).pop(lid, None)  # remove the image at source too
        _trade_save()
        return {"ok": True}

    raise TradeError("unknown action")


def trade_image_post(body):
    """Twin of api/trade-image.js POST. Same ownership and one-per-listing
    rules; the image lives in trade-dev.json instead of Redis."""
    store = _trade_store()
    user = _token_user(body.get("token"))
    if not user:
        raise TradeError("invalid or expired session, log in again", 401)
    lid = str(body.get("id") or "")
    l = store["listings"].get(lid)
    if not l:
        raise TradeError("listing not found", 404)
    if l.get("user") != user:
        raise TradeError("not your listing", 403)
    shots = store.setdefault("shots", {})
    if lid in shots:
        raise TradeError("that listing already has a screenshot", 409)
    m = re.match(r"^data:image/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$",
                 str(body.get("data") or ""))
    if not m:
        raise TradeError("expected a base64 PNG, JPEG or WEBP data URL")
    if len(m.group(2)) > 400_000:
        raise TradeError("image too large - crop to the tooltip", 413)
    # The declared type is checked against the actual magic bytes, so a
    # mislabelled payload cannot be stored and later served as an image type it
    # is not. This MUST mirror api/trade-image.js - the twin briefly did not,
    # and a text payload wearing an image/png label sailed through locally
    # while production would have refused it (caught 2026-08-07).
    raw = base64.b64decode(m.group(2))
    PNG_SIG = bytes([137, 80, 78, 71, 13, 10, 26, 10])
    JPEG_SIG = bytes([255, 216, 255])
    actual = ("png" if raw[:8] == PNG_SIG
              else "jpeg" if raw[:3] == JPEG_SIG
              else "webp" if raw[:4] == b"RIFF" and raw[8:12] == b"WEBP"
              else None)
    if actual is None:
        raise TradeError("that does not look like an image file")
    if actual != m.group(1):
        raise TradeError("image type does not match its contents")
    shots[lid] = m.group(0)
    _trade_save()
    return {"ok": True}


TRADE_ROUTES = {"/api/trade-auth": trade_auth,
                "/api/trade-image": trade_image_post,
                "/api/trade-listings": trade_listings_post,
                "/api/trade-report": trade_report}


# ------------------------------------------------ agentation (dev feedback)
# Injected ONLY by this dev server, never written into the HTML files, so the
# deployed site can never ship it. Danny activates the toolbar (bottom right),
# clicks elements, writes notes, and pastes the copied structured markdown
# into the Claude session. React and the component are pinned off esm.sh; if
# the machine is offline the import fails silently and the page is unchanged.
# Licence: PolyForm Shield 1.0.0, free for internal use, which this is.
AGENTATION_SNIPPET = b"""
<script type="module">
try {
  const React = await import("https://esm.sh/react@18.3.1");
  const {createRoot} = await import("https://esm.sh/react-dom@18.3.1/client");
  const {Agentation} = await import(
    "https://esm.sh/agentation@3.0.2?deps=react@18.3.1,react-dom@18.3.1");
  const host = document.createElement("div");
  host.id = "agentation-root";
  document.body.appendChild(host);
  createRoot(host).render(React.createElement(Agentation, {}));
} catch (e) { /* offline or CDN hiccup: dev page works without feedback UI */ }
</script>
"""


class Handler(SimpleHTTPRequestHandler):
    def _serve_html_injected(self, fs_path):
        raw = fs_path.read_bytes()
        i = raw.lower().rfind(b"</body>")
        if i != -1:
            raw = raw[:i] + AGENTATION_SNIPPET + raw[i:]
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _json(self, status, obj):
        out = json.dumps(obj).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    def _trade(self, fn):
        try:
            body = {}
            n = int(self.headers.get("Content-Length", 0))
            if n:
                body = json.loads(self.rfile.read(n).decode("utf-8"))
            with TRADE_LOCK:
                self._json(200, fn(body))
        except TradeError as exc:
            self._json(exc.status, {"ok": False, "error": str(exc)})
        except Exception as exc:
            self._json(400, {"ok": False, "error": str(exc)})

    def do_GET(self):
        if self.path.split("?", 1)[0] == "/api/trade-listings":
            self._trade(trade_listings_get)
            return
        if self.path.split("?", 1)[0] == "/api/trade-image":
            self._trade_image_get()
            return
        # translate_path already neutralises traversal; a dir means index.html
        fs = Path(self.translate_path(self.path))
        if fs.is_dir():
            fs = fs / "index.html"
        if fs.suffix == ".html" and fs.is_file():
            self._serve_html_injected(fs)
            return
        super().do_GET()
    def _trade_image_get(self):
        """Twin of api/trade-image.js GET: the listing screenshot, as bytes."""
        from urllib.parse import urlparse, parse_qs
        lid = (parse_qs(urlparse(self.path).query).get("id") or [""])[0]
        shot = _trade_store().get("shots", {}).get(lid)
        if not shot:
            # no long cache on a miss, so a later upload is picked up at once
            self.send_response(404)
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        head, b64 = shot.split(",", 1)
        raw = base64.b64decode(b64)
        self.send_response(200)
        self.send_header("Content-Type", head[5:].split(";", 1)[0])
        self.send_header("Content-Length", str(len(raw)))
        # prod uses "public, max-age=300, s-maxage=0" so an admin takedown
        # clears fast; dev goes further with no-store so an edit or a delete
        # shows on the very next request
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(raw)

    def do_POST(self):
        if self.path in TRADE_ROUTES:
            self._trade(TRADE_ROUTES[self.path])
            return
        self.send_error(404)

    # Local dev tool, so always revalidate code and data: without this the
    # browser serves index.html/items.js from memory cache and an edit appears
    # to have done nothing. Icons and sprites are immutable once downloaded and
    # there are ~1000 of them, so let those cache normally.
    IMMUTABLE = ("/icons/", "/Sprites/")

    def end_headers(self):
        if self.command == "GET" and not self.path.startswith(self.IMMUTABLE):
            self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, fmt, *args):  # quieter than the default
        if args and "/api/" in str(args[0]):
            super().log_message(fmt, *args)


if __name__ == "__main__":
    print(f"serving ../web on http://localhost:{PORT} "
          f"(trade-board API twins enabled)")
    # Bind the static document root to ../web without touching CWD, so the
    # /api/* twin routes (handled before any file lookup) keep working.
    handler = functools.partial(Handler, directory=str(WEB_DIR))
    ThreadingHTTPServer(("127.0.0.1", PORT), handler).serve_forever()
