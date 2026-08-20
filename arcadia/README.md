# Vendored Arcadia data

`data.js` is copied verbatim from https://github.com/rages4calm/arcadia
(Carl Prewitt, MIT - see LICENSE, which must stay next to it). Snapshot taken
2026-08-02. To refresh, re-clone their repo and copy `data.js` over this one,
then rerun the pipeline.

`extract.js` (ours) loads it in a Node vm and emits `../arcadia.json`, which
`merge_items.py` folds into the item database under each item's `arcadia` key.
Run it with:

    node arcadia/extract.js

## Provenance, read before trusting a number

Arcadia's measured layer (proc ids and chances, drop-table probabilities, the
`item_level_with_stats` pairings) derives from captured server API responses -
their capture, on their account, published under MIT. Danny decided on
2026-08-02 to import it, with eyes open, after the trade-offs were laid out.
The conditions of that decision:

- everything imported is tagged `arcadia`, displayed as theirs, never as ours;
- their own staleness warning travels with it: proc chances and accessory
  secondaries are self-declared stale since the game's 2026-07-28 patch;
- drop probabilities and proc chances are UNVERIFIABLE from normal play. They
  can never graduate to "measured" status in our terms. If a value matters,
  the honest citation is "Arcadia says", not "we know".

Their abilities table, structural rules (item level = sum of primaries, only
Legendary copies proc, legendary rolls fewer secondaries than epic) and relic
pools are observable in game and CAN be verified; spot-check before relying.

## OCR tables (added 2026-08-07)

extract.js now also emits an `ocr` section into arcadia.json, for the
screenshot-import feature:

- `stat_aliases`: their hand-tuned OCR misread dictionary (109 entries,
  "ljill" -> will, "qos radius" -> aoe_radius). Grown from real screenshots
  of the game's pixel font; this is the irreplaceable part.
- `roll_bounds`: per-stat min/max across their gear library (29 stats). A
  sanity cross-check only - our own roll pools are canonical where they exist.
- `whitelist` / `digit_whitelist`: the tesseract character whitelists they
  settled on for full-tooltip and digit-column passes.

Values pass through the same STAT_MAP normalisation as everything else, so
the aliases resolve to OUR stat keys. data.js remains a verbatim copy.
