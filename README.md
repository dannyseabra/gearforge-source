# Gearforge

Gearforge is an independent, fan-made item database, build planner and trade
board for the game Soulbound. It pulls its data from the game's official public
API and the community wiki, and presents an item browser, a relic reference, a
calibrated character sheet with a roll simulator, and a player-run trade board.

## Features

- **Item database** - browse the full item set with icons, slots, rarities and
  rolled stats.
- **Relic reference** - relic effects and rarity tiers.
- **Character sheet + roll simulator** - a calibrated stat model for planning
  and comparing builds.
- **Trade board** - post and browse player trade listings, with a screenshot
  attachment and a community reporting flow (PIN-based accounts, no email).
- **Shareable builds** - builds encode into the URL for read-only sharing.

## Local development

You need Python 3 (standard library only - no packages to install).

```
python pipeline/serve.py
```

This serves the `web/` directory on http://localhost:8123 and runs local twins
of the trade-board API so the trade page works fully offline. Open
http://localhost:8123 in your browser.

The site itself is static (`web/`); the trade board's production backend is a
set of Vercel serverless functions in `web/api/` backed by Upstash Redis.

## Data sources

- **Official API** - `api.soulbound.tools`, the studio's free read-only API
  (items, relics, abilities, stats vocabulary, artwork). This is the primary
  source; drop rates are deliberately not published by the API.
- **Community wiki** - crawled for fields the API does not expose (for example
  per-rarity roll pools), plus a small community correction layer.

The Python pipeline in `pipeline/` regenerates the runtime data (`web/items.js`,
`web/relics.js`) from these sources; `data/` holds the public-sourced inputs and
QA artefacts.

## Structure

- `web/` - the deployable static site and its `api/` serverless functions. This
  is the Vercel build root.
- `pipeline/` - local-only Python tooling that crawls the sources and builds the
  runtime data files. Never deployed.
- `data/` - pipeline inputs and QA artefacts (the official API snapshot, the
  community correction layer, the wiki crawl, crosswalk reports). Public-sourced.
- `arcadia/` - a vendored MIT-licensed importer (see `arcadia/LICENSE`).

## Licence

The Gearforge code in this repository is released under the MIT Licence (see
`LICENSE`). The vendored importer in `arcadia/` keeps its own MIT licence.

Game art and content (item and ability icons, sprites) belong to the game's
studio and are used under Spiderware's fan-content and third-party-extension
policies, not relicensed here.

This project is an independent creation and is not affiliated with, endorsed, or
sponsored by Soulbound.
