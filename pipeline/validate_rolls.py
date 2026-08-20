"""Batch-validate roll variants end to end (task #8).

Chain under test:
  wiki page wikitext --crawl_wiki.extract_rolls--> wiki_items.json rolls
  --merge_items expansion--> items_merged.json base `roll` + rarity variants

Checks:
  A. Fresh fetch: re-download the wikitext of every rollable page (batched,
     polite) and re-parse RollRow with an independent parser; diff vs
     wiki_items.json.
  B. Merge expansion: re-derive the expected base roll + variant set from
     wiki_items.json and diff vs items_merged.json (matched by wiki url).
  C. Sanity: rarity in {uncommon..legendary}, picks >= 1, picks <= affix
     count, min <= max, affix stat keys drawn from the known stat vocabulary.
  D. Completeness: insource search for RollRow pages we never captured
     (skipped gracefully if the wiki has no search extension).

Read-only against the wiki. Writes validate_rolls_report.txt.
"""
import json
import re
import time
import urllib.parse
import urllib.request
from pathlib import Path

HERE = Path(__file__).parent
API = "https://wiki.soulbound.game/w/api.php"
UA = {"User-Agent": "SoulboundItemDB/1.0 (personal theorycrafting tool)"}

RANK = {"common": 1, "uncommon": 2, "rare": 3, "epic": 4, "legendary": 5}
NUM_RARITY = {1: "common", 2: "uncommon", 3: "rare", 4: "epic", 5: "legendary"}

report = []


def note(line):
    report.append(line)
    print(line)


# ---- A. independent wikitext parse -----------------------------------------

ROLLSTAT = re.compile(
    r"\{\{\s*RollStat\s*\|\s*([^|}]+?)\s*\|\s*([\d.]+)\s*(?:\|\s*([\d.]+)\s*)?\}\}",
    re.I)


def parse_rollrows(text):
    """Independent RollRow parser: brace-matched template scan."""
    rolls = []
    for m in re.finditer(r"\{\{\s*RollRow\b", text, re.I):
        depth, i = 0, m.start()
        while i < len(text):
            if text.startswith("{{", i):
                depth += 1
                i += 2
            elif text.startswith("}}", i):
                depth -= 1
                i += 2
                if depth == 0:
                    break
            else:
                i += 1
        body = text[m.start():i]
        rm = re.search(r"\|\s*rarity\s*=\s*(\d+)", body)
        pm = re.search(r"\+\s*(\d+)\s+(?:more\s+)?of", body)
        affixes = [{"stat": s.strip().lower().replace(" ", "_"),
                    "min": float(lo), "max": float(hi if hi else lo)}
                   for s, lo, hi in ROLLSTAT.findall(body)]
        if rm and affixes:
            rolls.append({"rarity": NUM_RARITY.get(int(rm.group(1))),
                          "picks": int(pm.group(1)) if pm else 1,
                          "affixes": affixes})
    return rolls


def api_get(params):
    url = API + "?" + urllib.parse.urlencode(params)
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read().decode("utf-8"))


def fetch_wikitext(pages):
    """page title -> wikitext, batched 50 titles per request."""
    out = {}
    for i in range(0, len(pages), 50):
        batch = pages[i:i + 50]
        data = api_get({"action": "query", "prop": "revisions",
                        "rvprop": "content", "rvslots": "main",
                        "format": "json", "redirects": 1,
                        "titles": "|".join(batch)})
        # map redirected/normalised titles back to what we asked for
        alias = {}
        q = data.get("query", {})
        for kind in ("normalized", "redirects"):
            for entry in q.get(kind, []):
                alias[entry["to"]] = alias.get(entry["from"], entry["from"])
        for page in q.get("pages", {}).values():
            title = page.get("title", "")
            asked = alias.get(title, title)
            revs = page.get("revisions")
            if revs:
                out[asked] = revs[0]["slots"]["main"]["*"]
        time.sleep(1)
    return out


# ---- B helpers: reproduce the merge-side selection --------------------------

def valid_id(s):
    # mirror of merge_items.py's copy: mixed-case client-style ids are valid
    return bool(s) and re.fullmatch(r"[A-Za-z0-9_]+", s)


def dedupe_key(w):
    if w.get("id") and valid_id(w["id"]):
        return ("id", w["id"])
    return ("name", re.sub(r"[^a-z0-9]+", "", (w["name"] or "").lower()),
            w.get("tier"))


def canonical_score(w):
    return w["wiki_page"].replace("_", " ").lower() == (w["name"] or "").lower()


def is_test_entry(name):
    name = name or ""
    return bool(re.search(r"\btest\b", name, re.I)) or name.startswith("---")


# merge_items.py normalises roll affix keys through its STAT_ALIASES table;
# mirror the aliases that actually occur in roll rows (independent re-statement,
# kept deliberately small - new aliases will surface as check-B diffs)
ROLL_STAT_ALIASES = {"health": "max_health", "csc": "critical_strike_chance",
                     "csd": "critical_strike_damage", "maxhp": "max_health",
                     "heavy_hit": "heavy_hit_chance", "dodge": "dodge_chance",
                     "damage_reduction": "defense_rate"}


def normalise_roll(r):
    if not r:
        return r
    return {**r, "affixes": [{**a, "stat": ROLL_STAT_ALIASES.get(a["stat"], a["stat"])}
                             for a in r["affixes"]]}


# known stat vocabulary for check C: canonical keys plus wiki aliases
KNOWN_STATS = {
    "power", "precision", "will", "ferocity", "vitality", "focus",
    "critical_strike_chance", "critical_strike_damage", "cooldown_reduction",
    "heavy_hit_chance", "attack_speed", "dodge_chance", "max_health",
    "health_regen", "dot_potency", "aoe_radius", "knockback", "movement_speed",
    "duration", "defense_rate", "damage", "power_physical", "power_fire",
    "power_cold", "power_lightning", "power_void", "power_ethereal",
    "power_healing", "power_shielding", "resistance_physical",
    "resistance_fire", "resistance_cold", "resistance_lightning",
    "resistance_void", "resistance_ethereal", "resistance_stun",
    "projectile_count", "base_power", "buff_power", "link_count", "threat",
    "trigger_ability_chance", "csc", "csd", "maxhp", "health", "defense",
    "dodge", "heavy_hit",
    # status/elemental affixes observed in legendary roll rows and confirmed
    # against fresh wikitext (check A): burn/freeze proc chances, explosive power
    "burn_chance", "freeze_chance", "power_explosive",
}


def main():
    wiki = json.loads((HERE / "wiki_items.json").read_text(encoding="utf-8"))
    merged = json.loads((HERE / "items_merged.json").read_text(encoding="utf-8"))["items"]

    rollable = [w for w in wiki["items"] if w.get("rolls")]
    note(f"wiki_items.json: {len(rollable)} items carry rolls")

    # --- A: fresh wikitext vs wiki_items.json -------------------------------
    note("\n=== A. fresh wikitext re-parse vs wiki_items.json ===")
    texts = fetch_wikitext([w["wiki_page"] for w in rollable])
    a_bad = 0
    for w in rollable:
        text = texts.get(w["wiki_page"])
        if text is None:
            a_bad += 1
            note(f"  FETCH MISS {w['wiki_page']}")
            continue
        fresh = parse_rollrows(text)
        if fresh != w["rolls"]:
            a_bad += 1
            note(f"  DIFF {w['wiki_page']}:")
            note(f"    fresh : {json.dumps(fresh)}")
            note(f"    stored: {json.dumps(w['rolls'])}")
    note(f"A result: {len(rollable) - a_bad}/{len(rollable)} pages match")

    # --- B: merge expansion vs items_merged.json ----------------------------
    note("\n=== B. merge expansion vs items_merged.json ===")
    # reproduce dedupe: which wiki entry actually feeds each merged page
    best = {}
    for w in wiki["items"]:
        k = dedupe_key(w)
        if k not in best or (canonical_score(w) and not canonical_score(best[k])):
            best[k] = w
    survivors = [w for w in best.values()
                 if w.get("rolls") and not is_test_entry(w["name"])]
    note(f"after dedupe/test-drop: {len(survivors)} rollable items survive to merge")

    by_url = {}
    for e in merged:
        if e.get("url"):
            by_url.setdefault(e["url"], []).append(e)

    # Since the API-first rewire (2026-08-07) the base entry's rarity may be
    # re-anchored by the official API and no longer equal the wiki page's own
    # rarity; variants exist for every OTHER wiki roll row, below the base as
    # well as above. Validate that model: each wiki row lands on exactly one
    # entry of its rarity, the suffix-less base is unique, and a base whose
    # rarity has no wiki row carries either nothing or an official envelope
    # roll (picks None).
    RARITY_SUFFIX_RE = re.compile(r"\((Common|Uncommon|Rare|Epic|Legendary)\)$")
    b_bad = 0
    expected_rows = 0
    for w in survivors:
        url = w["url"]
        group = by_url.get(url, [])
        if not group:
            b_bad += 1
            note(f"  NO MERGED ENTRY for {w['wiki_page']}")
            continue
        rows = [normalise_roll(r) for r in w["rolls"]]
        expected_rows += len(rows)
        bases = [e for e in group if not RARITY_SUFFIX_RE.search(e["name"] or "")]
        if len(bases) != 1:
            b_bad += 1
            note(f"  BASE AMBIGUOUS {w['wiki_page']}: {[e['name'] for e in group]}")
            continue
        base = bases[0]
        ok = True
        for r in rows:
            hits = [e for e in group if e["rarity"] == r["rarity"]
                    and e.get("roll") == r]
            overridden = [e for e in group if e["rarity"] == r["rarity"] and
                          "roll" in ((e.get("community") or {}).get("fields") or [])]
            if len(hits) != 1:
                if overridden:
                    continue  # community override replaced this row's package
                ok = False
                note(f"  ROW UNPLACED {w['wiki_page']} -> {r['rarity']} "
                     f"({len(hits)} hits)")
            elif hits[0] is not base:
                want = f"({r['rarity'].capitalize()})"
                if not (hits[0]["name"] or "").endswith(want):
                    ok = False
                    note(f"  VARIANT NAME ODD {w['wiki_page']}: have "
                         f"'{hits[0]['name']}', want suffix '{want}'")
        if not any(r["rarity"] == base["rarity"] for r in rows):
            broll = base.get("roll")
            com_roll = "roll" in ((base.get("community") or {}).get("fields") or [])
            if broll is not None and broll.get("picks") is not None and not com_roll:
                ok = False
                note(f"  BASE ROLL SUSPECT {w['wiki_page']}: rarity "
                     f"{base['rarity']} has no wiki row but picks is "
                     f"{broll.get('picks')}")
        if not ok:
            b_bad += 1
    total_variants = sum(1 for e in merged if e.get("roll") and e["name"] and
                         re.search(r"\((Common|Uncommon|Rare|Epic|Legendary)\)",
                                   e["name"]))
    note(f"B result: {len(survivors) - b_bad}/{len(survivors)} items expand correctly"
         f" (wiki rows {expected_rows}, merged rarity-suffixed rollers {total_variants})")

    # --- C: sanity ----------------------------------------------------------
    note("\n=== C. sanity rules over every merged roll ===")
    # the official API's stat vocabulary is known-good by definition; extend
    # the hand-maintained set with it when a snapshot is present
    known = set(KNOWN_STATS)
    stats_path = HERE / "api_snapshot" / "stats.json"
    if stats_path.exists():
        api_stats = json.loads(stats_path.read_text(encoding="utf-8"))["data"]
        known |= {ROLL_STAT_ALIASES.get(s["key"], s["key"]) for s in api_stats}
    c_bad = 0
    seen_stats = set()
    for e in merged:
        r = e.get("roll")
        if not r:
            continue
        probs = []
        if r["rarity"] not in RANK:
            probs.append(f"unknown rarity {r['rarity']}")
        if r["picks"] is None:
            # official envelope roll (API has no picks data) - allowed since
            # the 2026-08-07 API-first rewire
            pass
        elif r["picks"] < 1:
            probs.append(f"picks {r['picks']} < 1")
        elif r["picks"] > len(r["affixes"]):
            probs.append(f"picks {r['picks']} > {len(r['affixes'])} affixes")
        for a in r["affixes"]:
            seen_stats.add(a["stat"])
            if a["min"] > a["max"]:
                probs.append(f"{a['stat']} min {a['min']} > max {a['max']}")
            if a["stat"] not in known:
                probs.append(f"unknown stat key '{a['stat']}'")
        if probs:
            c_bad += 1
            note(f"  {e['name']}: " + "; ".join(sorted(set(probs))))
    note(f"C result: {c_bad} entries with sanity problems"
         f" ({len(seen_stats)} distinct affix stat keys)")

    # --- D: completeness ----------------------------------------------------
    note("\n=== D. wiki-wide RollRow completeness (Template:RollRow transclusions) ===")
    try:
        captured = {w["wiki_page"] for w in rollable}
        found, cont = set(), None
        while True:
            params = {"action": "query", "list": "embeddedin",
                      "eititle": "Template:RollRow", "eilimit": 500,
                      "einamespace": 0, "format": "json"}
            if cont:
                params["eicontinue"] = cont
            data = api_get(params)
            found.update(p["title"] for p in
                         data.get("query", {}).get("embeddedin", []))
            if "continue" not in data:
                break
            cont = data["continue"]["eicontinue"]
            time.sleep(1)
        missing = sorted(t for t in found if t not in captured
                         and not is_test_entry(t))
        note(f"{len(found)} mainspace pages transclude RollRow; "
             f"{len(missing)} not in our rollable set")
        for t in missing:
            note(f"  UNCAPTURED {t}")
    except Exception as exc:
        note(f"  transclusion list unavailable, skipped ({exc})")

    (HERE / "validate_rolls_report.txt").write_text(
        "\n".join(report) + "\n", encoding="utf-8")
    print("\nreport written to validate_rolls_report.txt")


if __name__ == "__main__":
    main()
