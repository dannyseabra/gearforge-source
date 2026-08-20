# Community data layer

Crowdsourced corrections and additions for the Soulbound item database.
This layer exists because the wiki lags the live game and we have no wiki
edit permissions: in-game screenshots are our ground truth, and this folder
is how they become database entries without hand-editing generated files.

## Dependencies

- **Python 3, standard library only.** No pip installs. serve.py uses
  http.server/base64/json; merge_items.py uses json/os/re.
- **serve.py must be the running server** (`python serve.py`, port 8123).
  It replaces `python -m http.server 8123`; the static site works under
  either, but the "Update data" submission button needs serve.py's
  POST /api/submit-evidence endpoint. Under a plain server, submissions
  fail with a toast pointing at serve.py; nothing is lost or half-saved.
- **A browser for the UI** (localhost only; nothing is exposed off-machine).
- Reviewing evidence needs something that can read PNGs (a human or Claude).

## Files

| File | Role |
|---|---|
| `overrides.json` | The approved corrections/additions. The only file the pipeline reads. |
| `pending.json` | Unreviewed claims submitted from the UI. Never read by the pipeline. |
| `evidence/` | Screenshot proof. Named `<item-slug>-<date>.png` by the server; hand-added files can use any clear name. |
| `README.md` | This document. |

## Lifecycle: wrong stats -> checked, approved, live

1. **Spot it.** An item's card disagrees with the game.
2. **Submit it.** Hover the card -> "Update data" -> note what's wrong,
   attach an in-game tooltip screenshot -> Submit. The screenshot lands in
   `evidence/`, the claim is appended to `pending.json` with
   `status: "pending"`. (No screenshot = note-only claim; allowed, but it
   stays unverifiable until one arrives.)
3. **Review.** A reviewer (Claude in session, or any human) goes through
   `pending.json` and, for each claim:
   - opens the evidence screenshot and checks it really shows the claimed
     item (name in the tooltip matches, values legible);
   - transcribes the values from the screenshot - the screenshot, not the
     submitter's note, is the source of truth;
   - rejects mismatched or illegible claims (set `status: "rejected"` with
     a reason, keep the file for the record).
4. **Approve.** Verified claims are written into `overrides.json` by hand:
   - corrections go in `overrides`: `match` (id preferred, else exact name),
     a `was` snapshot of the current wiki values (this powers staleness
     detection), the corrected fields in `set`, plus `evidence`, `by`,
     `date`, `note`;
   - items missing from the DB go in `new_items` with a full item body.
   Then mark the pending claim `status: "approved"` (or delete it).
5. **Go live.** Run `python merge_items.py`. It applies the overlay last
   (community beats wiki and datamined), regenerates items_merged.json and
   items.js, and prints one line per entry. Hard-reload the browser; the
   card now shows the corrected data with a green
   `community-verified <date>` badge (`community-added` for new items).
6. **Stay honest over time.** Every future merge re-checks each entry:
   - **STALE**: the wiki caught up and now agrees with `set` - the entry is
     redundant; delete it from overrides.json.
   - **CONFLICT**: the wiki moved to a *third* value (item likely rebalanced
     again) - the override still wins, but re-verify in game and update or
     retire the entry.
   - A `new_items` entry whose name now exists on the wiki is skipped with a
     warning - reconcile it into an override (or delete it) so the wiki
     entry takes over.

## Rules

- Never hand-edit items_merged.json / items.js - they are generated.
- Every approved entry needs provenance: who, when, why, and ideally a
  screenshot in `evidence/`. Chat-reported values are acceptable as
  note-only provenance, but screenshots are preferred and can be added
  retroactively.
- overrides.json is append-friendly JSON: future contributors submit via
  the UI, or (if this ever lives on git) via pull request. The file also
  doubles as a machine-readable errata list for the wiki, should anyone
  ever get edit access.
