"""Build relics.js, the PUBLIC Abilities & Relics dataset for Gearforge.

Reads ONLY publishable sources:
  arcadia.json                    tree structure, branch names, tier text,
                                  element conversions, ability metadata
                                  (Arcadia, MIT, Carl Prewitt - stale since
                                  2026-07-28, cite as "Arcadia says")
  items_merged.json               the 80 wiki relic items (named flat picks
                                  with per-rarity values) + rarity colours
  community/relic_overrides.json  Danny's own in-game observations

It must NEVER read capture/. The captured pool rules (exclusivity groups,
rarity odds, slot counts, selection timer, impact numbers, server relic ids)
stay local-only until Danny clears republishing with the studio; the local
tree with all of that is build_relic_tree.py -> capture/relic_tree.json.

Output: relics.js as `const RELICS = {...};` - loaded synchronously by
relics.html like items.js is by index.html. No BOM, LF endings.

    python build_relics_public.py
"""
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).parent
ARCADIA = HERE / "arcadia.json"
ITEMS = HERE / "items_merged.json"
OVERRIDES = HERE / "community" / "relic_overrides.json"
OUT = HERE / "relics.js"

# Display labels for the four weapon pools. Arcadia's own ability names are
# long-form ("Melee weapon attack", "Axe / Hammer attack"); these are
# shortenings of those names, not new data. Non-weapon pools use Arcadia's
# name untouched.
WEAPON_LABELS = {
    "melee_weapon": "Sword",
    "staff_weapon": "Staff",
    "hammer_weapon": "Hammer & Axe",
    "greatsword_weapon": "Greatsword",
}

# Known-bad wiki entries, skipped with a printed note. "Some" is a truncated
# duplicate of "Some Like it Hot" on the wiki side; a pipeline rule here beats
# hand-editing generated files.
SKIP_WIKI_NAMES = {"Some"}

arcadia = json.loads(ARCADIA.read_text(encoding="utf-8"))
db = json.loads(ITEMS.read_text(encoding="utf-8"))
overrides = json.loads(OVERRIDES.read_text(encoding="utf-8"))

abilities = {a["id"]: a for a in arcadia["abilities"]}

# ------------------------------------------------------------------ tree layer

pools = {}
for pool_id, p in arcadia["relics"].items():
    ab = abilities.get(pool_id)
    if ab is None:
        sys.exit(f"pool {pool_id} has no ability record in arcadia.json")
    branches = []
    for name, b in p["b"].items():
        branches.append({
            "name": name,
            "tiers": list(b.get("t", [])),
            "converts_to": b.get("conv"),
            "applies_dot": bool(b.get("dot")),
        })
    pools[pool_id] = {
        "label": WEAPON_LABELS.get(pool_id, ab["name"]),
        "arcadia_name": ab["name"],
        "element": ab["type"],
        "scales_with": list(ab["by"]),
        "is_weapon": "weapon" in ab.get("tags", []),
        "branches": branches,
        "simple": [s["t"] for s in p.get("s", [])],
    }

# -------------------------------------------------------------- community layer

n_over = 0
for pool_id, o in overrides.get("pools", {}).items():
    if pool_id not in pools:
        sys.exit(f"override pool {pool_id} not in the Arcadia tree")
    pool = pools[pool_id]
    for old, new in o.get("rename", {}).items():
        for br in pool["branches"]:
            if br["name"] == old:
                br["name"] = new
                br["renamed_from"] = old
                n_over += 1
    drops = set(o.get("drop", []))
    if drops:
        pool["branches"] = [b for b in pool["branches"] if b["name"] not in drops]
        n_over += len(drops)
    for add in o.get("add_branches", []):
        pool["branches"].append({
            "name": add["name"],
            "tiers": list(add.get("tiers", [])),
            "converts_to": add.get("converts_to"),
            "applies_dot": bool(add.get("applies_dot")),
            "from_override": True,
            "seen": add.get("_seen", ""),
            "note": add.get("_note", ""),
        })
        n_over += 1

# ------------------------------------------------------------------ wiki layer

label_to_pool = {p["label"]: pid for pid, p in pools.items()}
general_picks = []
n_bucketed = n_skipped = 0
for it in db["items"]:
    if it.get("type") != "relic" or not it.get("relic"):
        continue
    if it.get("name") in SKIP_WIKI_NAMES:
        n_skipped += 1
        print(f"skipped wiki relic {it['name']!r} (known truncated duplicate)")
        continue
    r = it["relic"]
    pick = {"name": it.get("name"), "stat": r.get("stat"),
            "values": r.get("values") or {}}
    icon = (it.get("icon_local") or "").replace("\\", "/")
    if icon and (HERE / icon).exists():
        pick["icon"] = icon
    elif it.get("icon_url"):
        pick["icon"] = it["icon_url"]
    pool_id = label_to_pool.get(r.get("ability") or "")
    if pool_id:
        pools[pool_id].setdefault("picks", []).append(pick)
        n_bucketed += 1
    else:
        general_picks.append(pick)
for p in pools.values():
    p.setdefault("picks", [])
    p["picks"].sort(key=lambda x: x["name"] or "")
general_picks.sort(key=lambda x: x["name"] or "")

# ----------------------------------------------------------- official API layer
# api_snapshot/relics.json (public licensed data, see pull_api_snapshot.py).
# Two id grammars: relic_{stem}_{rarity} records are the flat picks (one per
# rarity; min = the pick's value, max = the stat cap and never varies by
# rarity), dc_relic_{stem}_level{n} records are the tree relics (level chains
# with per-level rarity and roll ranges; unique=true marks ONE OF A KIND).
# Precedence: official values WIN over wiki values (Danny, 2026-08-07);
# conflicts are printed. No API ids are emitted into relics.js, only derived
# names/values, so the capture-leak assertions below keep their full strength.

API_RELICS = HERE / "api_snapshot" / "relics.json"
api_dataset = None
general_uniques = []
if API_RELICS.exists():
    _snap = json.loads(API_RELICS.read_text(encoding="utf-8"))
    api_dataset = _snap.get("_dataset")
    _rar_re = re.compile(r"^(.+)_(common|uncommon|rare|epic|legendary|unique)$")
    _lvl_re = re.compile(r"^(.+?)_(?:level)?(\d+)$")

    def name_stem(n):
        n = (n or "").replace("–", " ").replace("—", " ")
        n = re.sub(r"\s+Phase\s+[IVXLC]+$", "", n)
        n = re.sub(r"\s+L\d+$", "", n)
        n = re.sub(r"\s+[IVXLC]+$", "", n)
        return re.sub(r"\s+", " ", n).strip().casefold()

    pick_fams = {}   # stem -> {rarity: record}
    tree_fams = {}   # stem -> [records by level]
    for r in _snap["data"]:
        m = _lvl_re.match(r["id"]) if r["id"].startswith("dc_relic_") else None
        if m:
            tree_fams.setdefault(m.group(1), []).append((int(m.group(2)), r))
            continue
        m = _rar_re.match(r["id"])
        if m:
            pick_fams.setdefault(m.group(1), {})[m.group(2)] = r
    for k in tree_fams:
        tree_fams[k] = [r for _, r in sorted(tree_fams[k])]

    # ---- flat picks: official values win, missing rarity columns fill in.
    # Several families can share a display name (two "Chain Reaction"s); the
    # wiki pick's own values fingerprint the right one. The API stores
    # magnitudes with the direction in prose ("Decreases Cooldown by ..."),
    # while the wiki writes reductions signed - preserve the wiki's sign and
    # compare magnitudes, so a sign convention is never reported as a conflict.
    fam_by_name = {}
    for stem, fam in pick_fams.items():
        fam_by_name.setdefault(
            name_stem(next(iter(fam.values()))["name"]), []).append(stem)

    def pick_family(pick):
        cands = fam_by_name.get(name_stem(pick["name"])) or []
        if len(cands) == 1:
            return cands[0]
        best, best_score = None, 0
        for stem in cands:
            fam = pick_fams[stem]
            score = sum(1 for rar, rec in fam.items()
                        if pick["values"].get(rar) is not None
                        and abs(pick["values"][rar]) == rec["min"])
            if score > best_score:
                best, best_score = stem, score
            elif score == best_score and score > 0:
                best = None  # tie: refuse to guess
        return best

    claimed_fams = set()
    n_official = n_conflict = 0
    all_picks = [p for pool in pools.values() for p in pool["picks"]] + general_picks
    for pick in all_picks:
        stem = pick_family(pick)
        if stem is None:
            continue
        fam = pick_fams[stem]
        claimed_fams.add(stem)
        sign = -1 if any(v is not None and v < 0
                         for v in pick["values"].values()) else 1
        for rar, rec in fam.items():
            old = pick["values"].get(rar)
            if old is not None and abs(old) != rec["min"]:
                print(f"pick CONFLICT {pick['name']}/{rar}: wiki {old} vs "
                      f"official {sign * rec['min']} - official wins")
                n_conflict += 1
            pick["values"][rar] = sign * rec["min"]
        any_rec = next(iter(fam.values()))
        pick["cap"] = any_rec["max"]
        if any_rec.get("unit"):
            pick["unit"] = any_rec["unit"]
        pick["official"] = True
        n_official += 1

    # ---- new picks: families no wiki page covers; pool from the id stem
    # (underscore-insensitive so relic_chainlightning_* finds chain_lightning)
    pool_norm = sorted(((pid.replace("_", ""), pid) for pid in pools),
                       key=lambda t: -len(t[0]))
    def pool_for(body):
        flat = body.replace("_", "")
        for norm, pid in pool_norm:
            if flat == norm or flat.startswith(norm):
                return pid
        return None
    n_new_picks = 0
    for stem, fam in pick_fams.items():
        if stem in claimed_fams:
            continue
        any_rec = next(iter(fam.values()))
        pick = {"name": any_rec["name"], "stat": any_rec["label"],
                "values": {rar: rec["min"] for rar, rec in fam.items()},
                "cap": any_rec["max"], "official": True, "from_api": True}
        if any_rec.get("unit"):
            pick["unit"] = any_rec["unit"]
        pid = pool_for(stem[len("relic_"):] if stem.startswith("relic_") else stem)
        if pid:
            pools[pid]["picks"].append(pick)
            pools[pid]["picks"].sort(key=lambda x: x["name"] or "")
        else:
            general_picks.append(pick)
            general_picks.sort(key=lambda x: x["name"] or "")
        print(f"pick NEW from API: {pick['name']} -> {pid or 'general'}")
        n_new_picks += 1

    # ---- tree relics: attach level chains to branches; add missing uniques
    DC_POOL_ALIASES = {"sword": "melee_weapon", "staff": "staff_weapon",
                       "hammer": "hammer_weapon", "greatsword": "greatsword_weapon",
                       "gleamtwins": "smg_gleamtwins"}
    def dc_pool(stem):
        body = stem[len("dc_relic_"):]
        for alias, pid in DC_POOL_ALIASES.items():
            if body == alias or body.startswith(alias + "_"):
                return pid
        return pool_for(body)

    def official_of(fam):
        levels = [{"r": r["rarityName"], "min": r["min"], "max": r["max"]}
                  for r in fam]
        out = {"levels": levels}
        if fam[0].get("unit"):
            out["unit"] = fam[0]["unit"]
        if fam[0].get("prefix"):
            out["prefix"] = fam[0]["prefix"]
        return out

    def tier_text(rec):
        t = rec["description"].replace("\n", " ")
        t = re.sub(r"^[^-]{1,40} - ", "", t)          # "Chain Lightning - " lead
        t = re.sub(r"\s*-\s*ONE OF A KIND\s*$", "", t)
        rng = (str(rec["min"]) if rec["min"] == rec["max"]
               else f"{rec['min']}–{rec['max']}")
        idx = t.find("{modifier}")
        if idx < 0:
            return t
        # descriptions often already carry the sign and unit around the
        # placeholder ("+{modifier}%"); only add what the text lacks
        prefix = rec.get("prefix") or ""
        unit = rec.get("unit") or ""
        if idx > 0 and t[idx - 1] in "+-":
            prefix = ""
        if unit and t[idx + len("{modifier}"):].startswith(unit):
            unit = ""
        return t.replace("{modifier}", prefix + rng + unit)

    def api_branch(fam):
        return {
            "name": re.sub(r"\s*[–—-]\s*Phase\s+[IVXLC]+$", "",
                           fam[0]["name"]).strip(),
            "tiers": [tier_text(r) for r in fam],
            "converts_to": None, "applies_dot": False,
            "unique": bool(fam[0].get("unique")), "from_api": True,
            "official": official_of(fam),
        }

    branch_stems = {}
    for pid, pool in pools.items():
        for b in pool["branches"]:
            branch_stems.setdefault((pid, name_stem(b["name"])), b)
    general_uniques = []
    n_branch_official = n_new_branch = n_text_filled = 0
    for stem, fam in tree_fams.items():
        pid = dc_pool(stem)
        ns = name_stem(fam[0]["name"])
        b = branch_stems.get((pid, ns)) if pid else None
        if b is None:
            hits = [bb for (p, s), bb in branch_stems.items() if s == ns]
            b = hits[0] if len(hits) == 1 else None
        if b is not None:
            b["official"] = official_of(fam)
            if fam[0].get("unique"):
                b["unique"] = True
            if not b["tiers"]:
                # Arcadia knew the branch existed but never recorded the text
                # (Sanctuary); the official descriptions fill the hole
                b["tiers"] = [tier_text(r) for r in fam]
                b["official_text"] = True
                n_text_filled += 1
            n_branch_official += 1
        elif fam[0].get("unique"):
            if pid:
                # a ONE OF A KIND tree relic Arcadia never recorded
                pools[pid]["branches"].append(api_branch(fam))
                n_new_branch += 1
            else:
                # pool-independent uniques (Nuke, Revive, Lava Rain...)
                general_uniques.append(api_branch(fam))
    general_uniques.sort(key=lambda b: b["name"])
    print(f"api ({api_dataset}): {n_official} picks official ({n_conflict} "
          f"conflicts), {n_new_picks} new picks, {n_branch_official} branches "
          f"with official level data ({n_text_filled} got official tier text), "
          f"{n_new_branch} unique branches added, "
          f"{len(general_uniques)} general uniques")

# ---------------------------------------------------------------------- output

# ------------------------------------------------- fold duplicate simple picks
# Arcadia's unnamed pick texts often describe the same relic as a named pick
# ("+15% crit chance." vs Razor's Edge / Crit Chance). Fold the text pill into
# the named pick when BOTH the stat words and at least one number agree -
# conservative on purpose, and every fold is printed for audit (Danny asked
# for the merge 2026-08-07).

def _words(s):
    return set(re.findall(r"[a-z]+", (s or "").lower()))

def _nums(s):
    return {float(x) for x in re.findall(r"\d+(?:\.\d+)?", s or "")}

n_folded = 0
for pool in pools.values():
    kept = []
    for s in pool["simple"]:
        # compound texts ("+1 drone in orbit. Drone -20% deploy time.") carry
        # more than the named pick's one stat - folding them would silently
        # drop the extra effect, so only single-clause pills are candidates
        clauses = [c for c in re.split(r"[.,;]", s) if c.strip()]
        target = None
        if len(clauses) == 1:
            for p in pool["picks"]:
                sw = _words(p.get("stat"))
                if sw and sw <= _words(s) and (_nums(s) &
                        {abs(v) for v in p["values"].values() if v is not None}):
                    target = p
                    break
        if target is None:
            kept.append(s)
        else:
            print(f"simple pick folded into '{target['name']}': {s!r}")
            n_folded += 1
    pool["simple"] = kept
if n_folded:
    print(f"{n_folded} Arcadia simple picks folded into named picks")

# the game's 6th relic tier; gold = gf.css --gold, Danny's call 2026-08-07
rarity_colors = dict(db["_meta"]["rarity_colors"], unique="#f9c22b")

payload = {
    "_meta": {
        "sources": {
            "tree_and_text": "Arcadia (github.com/rages4calm/arcadia), MIT, "
                             "Carl Prewitt - stale since 2026-07-28, cite as "
                             "'Arcadia says'",
            "named_picks": "Soulbound Wiki (RelicInfoboxSeq pages)",
            "seen_in_game": "community/relic_overrides.json - Danny's own "
                            "in-game observations",
            "official_values": "api.soulbound.tools public API - pick values, "
                               "caps, level chains, ONE OF A KIND relics",
        },
        "built_from": ["arcadia.json", "items_merged.json",
                       "community/relic_overrides.json",
                       "api_snapshot/relics.json"],
        "stale_since": arcadia["_meta"].get("stale_since"),
        "api_dataset": api_dataset,
        "rarity_colors": rarity_colors,
    },
    "pools": pools,
    "general_picks": general_picks,
    "general_uniques": general_uniques,
}

text = json.dumps(payload, separators=(",", ":"), ensure_ascii=False)

# Belt and braces: nothing capture-flavoured may reach the public file. The
# script cannot read capture/, so these can only fire on a future bad edit.
for pattern, why in [
    (r'"impact"', "captured per-hit impact values"),
    (r'"relic_id"', "captured server relic ids"),
    (r'"excludes"', "captured exclusivity groups"),
    (r'"pool_settings"|"rarity_odds|"slot_count"|"passive_max"|"fallback_pool"',
     "captured pool rules"),
    (r"\d\.\d{10,}", "capture-precision floats"),
    (r"_level1", "captured relic id suffixes"),
]:
    m = re.search(pattern, text)
    if m:
        sys.exit(f"ASSERTION FAILED: output contains {m.group(0)!r} ({why})")

OUT.write_text("const RELICS = " + text + ";\n", encoding="utf-8", newline="\n")

n_branches = sum(len(p["branches"]) for p in pools.values())
n_tiers = sum(len(b["tiers"]) for p in pools.values() for b in p["branches"])
n_simple = sum(len(p["simple"]) for p in pools.values())
print(f"{len(pools)} pools, {n_branches} branches, {n_tiers} tier texts, "
      f"{n_simple} simple picks")
print(f"wiki picks: {n_bucketed} bucketed into pools, {len(general_picks)} "
      f"general, {n_skipped} skipped")
print(f"community overrides applied: {n_over}")
thin = [f"{p['label']} ({len(p['branches'])})" for p in pools.values()
        if len(p["branches"]) <= 3]
print("thin pools (<=3 branches, worth eyeballing in game): " +
      (", ".join(thin) or "none"))
missing_tiers = [f"{p['label']}/{b['name']}" for p in pools.values()
                 for b in p["branches"] if not b["tiers"]]
print("branches with no tier text yet: " + (", ".join(missing_tiers) or "none"))
print(f"assertions passed; written: {OUT.name} ({OUT.stat().st_size:,} bytes)")
