# AGENTS.md

Orientation for an AI agent (or a new contributor) working on Gearforge. Drop this
file into Claude, ChatGPT, or any coding agent to get the shape of the project in
one read. It captures the conventions and gotchas the code cannot tell you by
itself; for anything mechanical, trust the code and config over this file.

## What Gearforge is

An independent, fan-made **item database, build planner, and trade board** for the
game Soulbound. Static front-end + Vercel serverless functions + a Python data
pipeline. It is not affiliated with, endorsed, or sponsored by Soulbound.

## Layout

- **`web/`** — the deployed app (Vercel serves this directory as its root).
  Pages (`index.html` items+planner, `relics.html`, `trade.html`, `styleguide.html`),
  `character.js`/`.css`, `items.js` (the built item data the app loads), `relics.js`,
  `gf.css` (the design system), `arcadia.json`, `icons/`, `Sprites/`, and `api/`
  (serverless functions, served at `/api/*`).
- **`pipeline/`** — Python scripts that build the data. Never deployed. `serve.py`
  is the local dev server: it serves `web/` and mirrors the `/api/*` functions.
- **`data/`** — pipeline inputs and QA: `api_snapshot/` (the official API dump),
  `community/` (correction overlay), `wiki_items.json`, crosswalk reports.
- **`arcadia/`** — a vendored MIT importer for third-party build data.

## The data pipeline

The item data is **API-first**. Precedence when sources disagree:
**official API > community/datamined corrections > wiki.**

Build order:
1. `crawl_wiki.py` scrapes the community wiki into `wiki_items.json`.
2. `pull_api_snapshot.py` pins the official `api.soulbound.tools` dataset into
   `data/api_snapshot/`. Re-pull when its `/v1/meta` version bumps.
3. `merge_items.py` combines them: the community overlay applies first, then the
   **API overlay runs last and wins** (name, rarity, stats, requirements). Output is
   `web/items.js`, the single runtime file the app loads.
4. `validate_rolls.py` audits the roll data end to end. Keep it green.
5. `build_relics_public.py` builds the relics/abilities page data.

Key domain concepts:
- An item has **base stats** plus a **roll pool**: per-rarity affixes and a `picks`
  count (how many roll lines a copy gets). Rarities: common, uncommon, rare, epic,
  legendary, plus a `unique` display tier for pool-independent relics.
- **One server id can cover several rarity variants**, so rarity is never inferable
  from an id alone.
- The API's `roll` is a min/max **envelope** across rarities with no per-rarity pools
  and no picks count. Where the wiki has explicit roll rows, those stay authoritative
  for picks and pool membership; the envelope validates and fills gaps.
- Drop rates and server-side economy values (gold/sell/weights) are deliberately
  **absent** — the app shows honest gaps rather than guessing.

## Conventions (the ones that bite)

- **Fix data through the pipeline, never by hand.** Corrections go in a
  `community/overrides.json` entry (with provenance) or a rule in `merge_items.py`.
  The generated files (`items.js`, `items_merged.json`, `wiki_items.json`) are build
  output — editing them directly is lost on the next build.
- **`gf.css` is the design-system source of truth**, and `styleguide.html` renders
  every token and component live. Style new UI with existing tokens; adding a raw
  colour or size means adding a token, not a literal.
- **Write files other tools read as UTF-8 without a BOM.** A stray BOM has silently
  broken parsers here before.
- **The fan-policy notices in the page footers are mandatory and verbatim.** Keep
  them exactly as written, and keep the project's name and icon free of Soulbound
  branding.

## Trade board (serverless)

`web/api/*.js` are bare CommonJS functions on Vercel using **Upstash Redis over its
REST API**, with zero npm dependencies. Accounts are `username + scrypt(PIN)` — no
email or personal data — and sessions are stateless HMAC-signed tokens the client
holds in `localStorage`. All secrets come from environment variables
(`KV_REST_API_*`, `SESSION_SECRET`, `ADMIN_KEY`); nothing is hardcoded.

`serve.py` carries a local **twin** of every trade function, backed by a local
`trade-dev.json`. The twins must stay **lockstep** with the real handlers: any guard
added to an `api/*.js` file must be mirrored in `serve.py` in the same change, or
local testing quietly diverges from production.

## Running it locally

- `python pipeline/serve.py`, then open `http://localhost:8123`. Python 3, no build
  step, no npm install for the app.
- The trade board's env vars are optional locally — `serve.py` falls back to harmless
  dev values, so the item database and planner work with nothing configured.
- Rebuilding the dataset needs network access (the wiki and the official API).
