"""Merge wiki_items.json (spine) + items.json (datamined annotations) -> items.js.

Wiki is the source of truth for names, stats, values, icons. Datamined
client IDs attach by exact id match or normalised-name match; the rest are
appended as datamined-only orphan entries so nothing is dropped.
"""
import datetime
import json
import os
import re
from collections import defaultdict

from api_match import api_tier, build_key_index, match_entry

wiki = json.load(open("wiki_items.json", encoding="utf-8"))
mined = json.load(open("items.json", encoding="utf-8"))


def norm_name(s):
    return re.sub(r"[^a-z0-9]+", "", s.lower())


# wiki stat keys are freeform ("csc", "maxhp", "r_strength", ...); normalise onto
# the canonical stat keys used across the client-side gear stat system
STAT_ALIASES = {
    "csc": "critical_strike_chance",
    "crit_chance": "critical_strike_chance",
    "cdr": "cooldown_reduction",
    "buffpower": "buff_power",
    "csd": "critical_strike_damage",
    "maxhp": "max_health",
    "health": "max_health",
    "defense": "defense_rate",
    "defense_rating": "defense_rate",
    "dodge": "dodge_chance",
    "heavy_hit": "heavy_hit_chance",
    "heavyhitchance": "heavy_hit_chance",
    "fillet yield": "fillet_yield",
    "consumetime": "consume_time",
    "stacklimit": "stack_limit",
    "str_req": "strength_req",
    "dex_req": "dexterity_req",
    "mrk_req": "marksmanship_req",
    "r_strength": "strength_req",
    "r_dexterity": "dexterity_req",
    "r_knowledge": "knowledge_req",
    "r_marksmanship": "marksmanship_req",
    "r_mining": "mining_req",
    "r_foraging": "foraging_req",
    "r_gearforging": "gearforging_req",
    "r_gearfoging": "gearforging_req",  # wiki typo
    # official API vocabulary (api_snapshot/stats.json): the API's canonical
    # keys differ from ours on two stats; everything else passes through
    "damage_reduction": "defense_rate",
}


def normalise_roll(r):
    """Roll affix stat keys come from RollStat calls and use the same freeform
    vocabulary as infobox stats (e.g. 'health'); normalise them identically."""
    if not r:
        return r
    return {**r, "affixes": [{**a, "stat": STAT_ALIASES.get(a["stat"], a["stat"])}
                             for a in r["affixes"]]}


def normalise_stats(stats):
    if not stats:
        return stats
    out = {}
    for k, v in stats.items():
        canon = STAT_ALIASES.get(k, k)
        if canon in out:
            # collision: keep the existing (already-inserted) key/value
            continue
        out[canon] = v
    return out


# wiki slot values are freeform ("Armour — Head", "main hand", "weapon — greatsword");
# collapse them onto the game's canonical slots, junk becomes None
SLOT_RULES = [
    ("head", "head"), ("chest", "chest"), ("torso", "chest"), ("legs", "legs"),
    ("feet", "feet"), ("back", "back"), ("neck", "neck"), ("ring", "ring"),
    ("belt", "belt"), ("tool", "tool"), ("weapon", "weapon"),
    ("main hand", "weapon"), ("sword", "weapon"), ("hammer", "weapon"),
    ("arms", "weapon"),
]


def norm_slot(s):
    if not s:
        return None
    s = s.lower().replace("&mdash;", " ").replace("—", " ")
    for needle, canon in SLOT_RULES:
        if needle in s:
            return canon
    return None


# gear first: richest data leads the page, sparse cosmetics and orphans last
TYPE_ORDER = ["gear", "weapon", "tool", "consumable", "food", "fish", "material",
              "item", "station", "relic", "container", "currency", "mount",
              "follower", "furniture", "emote", "cosmetic"]


def sort_key(e):
    return (
        e["source"] == "datamined",
        TYPE_ORDER.index(e["type"]) if e["type"] in TYPE_ORDER else 99,
        (e["name"] or e["id"] or "").lower(),
    )


def valid_id(s):
    # mixed case is real: client-style ids like feet_AA0001 are first-class in
    # the official API (keep in lockstep with validate_rolls.py's copy)
    return bool(s) and re.fullmatch(r"[A-Za-z0-9_]+", s)


# slots that belong on a body/accessory item, not a generic "gear" catch-all
GEAR_SLOTS = {"ring", "neck", "belt", "head", "chest", "feet", "back"}

# old wiki pages use a pre-rework stat block; flag them so the UI can say so
# instead of letting players compare incomparable numbers
LEGACY_STAT_KEYS = {"max_health", "damage", "defense_rate"}
MODERN_STAT_KEYS = {"power", "precision", "focus", "ferocity", "vitality", "will"}


def uses_legacy_stats(e):
    if e["type"] not in ("gear", "weapon") or not e["stats"]:
        return False
    keys = set(e["stats"])
    return bool(keys & LEGACY_STAT_KEYS) and not (keys & MODERN_STAT_KEYS)
TEST_NAME_RE = re.compile(r"\btest\b", re.IGNORECASE)


def is_test_entry(name):
    name = name or ""
    return bool(TEST_NAME_RE.search(name)) or name.startswith("---")


def canonical_score(e):
    """Prefer the page whose URL matches its display name (the live page,
    not a renamed/copied leftover)."""
    return e["wiki_page"].replace("_", " ").lower() == (e["name"] or "").lower()


# duplicate wiki pages (renames, copies) collapse onto stable keys:
# the game's internal id when present, else name+tier
def dedupe_key(w):
    if w.get("id") and valid_id(w["id"]):
        return ("id", w["id"])
    return ("name", norm_name(w["name"] or ""), w.get("tier"))


best_by_key = {}
for w in wiki["items"]:
    k = dedupe_key(w)
    held = best_by_key.get(k)
    if held is None or (canonical_score(w) and not canonical_score(held)):
        best_by_key[k] = w
dropped_dupes = [w["wiki_page"] for w in wiki["items"]
                 if best_by_key[dedupe_key(w)] is not w]
if dropped_dupes:
    print(f"deduped {len(dropped_dupes)} duplicate pages: {', '.join(dropped_dupes)}")

merged = []
by_id = {}
by_name = {}
dropped_test = 0
stripped_items = 0
stripped_lines = 0
for w in best_by_key.values():
    if is_test_entry(w["name"]):
        dropped_test += 1
        continue
    icon_local = None
    if w.get("image"):
        candidate = f"icons/{w['image'].replace(' ', '_')}"
        if os.path.exists(candidate):
            icon_local = candidate
    slot = norm_slot(w["slot"])
    # the wiki files weapons under gear (shared infobox); split them out as a type
    wtype = "weapon" if (w["type"] == "gear" and slot == "weapon") else w["type"]
    if wtype == "material" and (w["name"] or "").endswith(" Mount"):
        wtype = "mount"
    elif wtype == "item":
        # the wiki's "item" bucket is meaningless to players; refine by slot
        if slot in GEAR_SLOTS:
            wtype = "gear"
        elif slot == "weapon":
            wtype = "weapon"
        else:
            wtype = "material"
    e = {
        "name": w["name"],
        "id": w["id"] if valid_id(w["id"]) else None,
        "type": wtype,
        "slot": slot,
        "subtype": w["subtype"],
        "set": w["set"],
        "tier": w["tier"],
        "rarity": w["rarity"],
        "level": w["level"],
        "value": w["value"],
        "tradeable": w["tradeable"],
        "stats": normalise_stats(w.get("stats")),
        "buffs": w.get("buffs"),
        "examine": w.get("examine"),
        "sources": w.get("sources"),
        "recipes": w.get("recipes"),
        "relic": w.get("relic"),
        "icon_url": w["icon_url"],
        "icon_local": icon_local,
        "url": w["url"],
        "source": "wiki",
    }
    e["legacy_stats"] = uses_legacy_stats(e)
    # In-game base = the tooltip's Primary block (the six attributes) plus
    # requirements. Wiki infoboxes transcribe a specific copy's tooltip, so
    # that copy's rolled Secondary lines get baked into the base block.
    # Confirmed on rings (2026-08-02 overrides) and on armour/weapons
    # (foundation-bulwark-chestguard evidence 2026-08-03: primaries match the
    # wiki, secondaries are that copy's rolls). Strip them; rolls live in
    # e["roll"], never in base stats. Rings/accessories have no Primary block
    # so the modern-primary gate leaves their special bases alone.
    if e["type"] in ("gear", "weapon") and not e["legacy_stats"] and e["stats"]:
        if set(e["stats"]) & MODERN_STAT_KEYS:
            rolled = [k for k in e["stats"]
                      if k not in MODERN_STAT_KEYS and not k.endswith("_req")]
            if rolled:
                e["stats"] = {k: v for k, v in e["stats"].items()
                              if k not in rolled}
                stripped_items += 1
                stripped_lines += len(rolled)
    # rollable items: stash the full per-rarity roll set; variant entries are
    # created in the expansion stage AFTER the API overlay, because the API may
    # re-anchor the base rarity (the wiki's own base-rarity claim is not
    # trusted over the API's - decision 2026-08-07)
    e["_rolls"] = [normalise_roll(r) for r in (w.get("rolls") or [])]
    e["roll"] = None
    merged.append(e)
    if e["id"]:
        by_id[e["id"]] = e
    by_name.setdefault(norm_name(e["name"]), e)

if stripped_items:
    print(f"gear base fix: stripped {stripped_lines} rolled secondary stat "
          f"lines from {stripped_items} wiki base blocks")

matched = 0
for m in mined["items"]:
    target = by_id.get(m["id"]) or by_name.get(norm_name(m["id"].replace("_", " ")))
    if target:
        target["id"] = target["id"] or m["id"]
        target["source"] = "both"
        if m["icon"]:
            folder = re.sub(r"_\d+\.png$", "", m["icon"])
            target["icon_local"] = f"Sprites/{folder}/{m['icon']}"
        matched += 1
    else:
        icon_local = None
        if m["icon"]:
            folder = re.sub(r"_\d+\.png$", "", m["icon"])
            icon_local = f"Sprites/{folder}/{m['icon']}"
        mslot = norm_slot(m["slot"])
        merged.append({
            "name": None, "id": m["id"],
            "type": "weapon" if (m["type"] == "gear" and mslot == "weapon") else m["type"],
            "slot": mslot, "subtype": None, "set": None, "tier": None,
            "rarity": m["rarity"], "level": None, "value": None,
            "tradeable": None, "stats": None, "buffs": None,
            "examine": None, "sources": None,
            "icon_url": None, "icon_local": icon_local, "url": None,
            "source": "datamined",
        })

# community overlay: crowdsourced corrections win over wiki + datamined.
# Prints STALE when the wiki caught up (retire the entry) and CONFLICT when
# the wiki moved to a third value (re-verify in game). See community/overrides.json.
if os.path.exists("community/overrides.json"):
    community = json.load(open("community/overrides.json", encoding="utf-8"))
    applied = 0
    for o in community.get("overrides", []):
        m = o["match"]
        target = (by_id.get(m["id"]) if "id" in m else None) or next(
            (e for e in merged if e["name"] == m.get("name")), None)
        if target is None:
            print(f"community: no entry matches {m} - override skipped")
            continue
        fixes = {k: v for k, v in o["set"].items()}
        if "stats" in fixes:
            fixes["stats"] = normalise_stats(fixes["stats"])
        if all(target.get(k) == v for k, v in fixes.items()):
            print(f"community STALE: wiki caught up on {target['name']} - retire the entry")
        for k, was_v in (o.get("was") or {}).items():
            cur = target.get(k)
            if cur != was_v and cur != fixes.get(k):
                print(f"community CONFLICT on {target['name']}.{k}: wiki moved "
                      f"{was_v!r} -> {cur!r} (override says {fixes.get(k)!r}) - re-verify")
        target.update(fixes)
        target["community"] = {"fields": sorted(o["set"]), "date": o["date"],
                               "by": o["by"], "note": o.get("note"),
                               "evidence": o.get("evidence")}
        # rarity variants are separate entries sharing the base entry's url;
        # they inherit every correction except rarity (variant-defining)
        for sib in merged:
            if sib is not target and sib.get("url") and sib["url"] == target["url"]:
                sib.update({k: v for k, v in fixes.items() if k != "rarity"})
                sib["community"] = target["community"]
        applied += 1
    for o in community.get("new_items", []):
        it = o["item"]
        clash = next((e for e in merged if e["name"] and
                      norm_name(e["name"]) == norm_name(it["name"])), None)
        if clash is not None:
            print(f"community: wiki now has '{it['name']}' - reconcile the "
                  "new_items entry into an override; skipped")
            continue
        e = {"name": None, "id": None, "type": None, "slot": None,
             "subtype": None, "set": None, "tier": None, "rarity": None,
             "level": None, "value": None, "tradeable": None, "stats": None,
             "buffs": None, "examine": None, "sources": None, "icon_url": None,
             "icon_local": None, "url": None, "roll": None,
             "legacy_stats": False, "source": "community"}
        e.update(it)
        e["stats"] = normalise_stats(e["stats"])
        e["community"] = {"fields": ["new"], "date": o["date"], "by": o["by"],
                          "note": o.get("note"), "evidence": o.get("evidence")}
        merged.append(e)
        applied += 1
    print(f"community: {applied} entr{'y' if applied == 1 else 'ies'} applied")

# Official API overlay (api_snapshot/, pinned by pull_api_snapshot.py).
# Precedence decision 2026-08-07 (Danny): API > community/datamined > wiki -
# the studio's data is always fresher than crowdsourced corrections, so this
# stage runs last and wins. Collisions with community overrides are printed so
# stale overrides can be retired. Matching lives in api_match.py (shared with
# build_api_crosswalk.py); ambiguous matches are skipped - Danny reviews those
# by hand from api_crosswalk_report.txt.
api_dataset = None
if os.path.exists("api_snapshot/items.json"):
    snap = json.load(open("api_snapshot/items.json", encoding="utf-8"))
    api_dataset = snap["_dataset"]
    api_records = snap["data"]
    api_by_id = {r["id"]: r for r in api_records}
    api_keys = build_key_index(api_records)

    def api_stats(rec):
        """API stats list + separate requirements -> our stats dict shape
        (requirements fold in as *_req keys, all through STAT_ALIASES)."""
        out = {}
        for s in rec.get("stats") or []:
            out.setdefault(STAT_ALIASES.get(s["stat"], s["stat"]), s["value"])
        for r in rec.get("requirements") or []:
            out.setdefault(f"{r['skill']}_req", r["level"])
        return out or None

    def api_envelope(rec):
        """API roll {stat: [min, max]} on canonical keys. This is the envelope
        across all rarities (verified min-of-mins/max-of-maxes), with no picks
        count - it validates wiki per-rarity rolls, it does not replace them."""
        return {STAT_ALIASES.get(k, k): v for k, v in (rec.get("roll") or {}).items()}

    def envelope_roll(rarity, env):
        return {"rarity": rarity, "picks": None,
                "affixes": [{"stat": k, "min": v[0], "max": v[1]}
                            for k, v in sorted(env.items())]}

    def api_icon_local(rec):
        if rec.get("icon"):
            candidate = f"icons/api/{rec['icon']}.png"
            if os.path.exists(candidate):
                return candidate
        return None

    def overlay(e, rec):
        superseded = set()
        com_fields = set((e.get("community") or {}).get("fields") or [])

        def setf(field, value):
            if value is None or e.get(field) == value:
                return
            if field in com_fields:
                superseded.add(field)
            e[field] = value

        setf("name", rec["name"])
        setf("rarity", rec["rarityName"])
        st = api_stats(rec)
        if st:
            setf("stats", st)
            e["legacy_stats"] = False
        if rec.get("subtype"):
            setf("subtype", rec["subtype"])
        slot = norm_slot(rec.get("slot"))
        if slot:
            setf("slot", slot)
        tier = api_tier(rec["id"])
        if tier is not None:
            setf("tier", tier)
        if not e.get("examine") and rec.get("description"):
            e["examine"] = rec["description"]
        if rec.get("dungeons"):
            cur = e.get("sources") or []
            e["sources"] = cur + [d for d in rec["dungeons"] if d not in cur]
        if not e.get("id"):
            e["id"] = rec["id"]
        if not e.get("icon_local") and not e.get("icon_url"):
            e["icon_local"] = api_icon_local(rec)
        ns = {"id": rec["id"]}
        if rec.get("icon"):
            ns["icon"] = rec["icon"]
        if rec.get("effects"):
            ns["effects"] = rec["effects"]
        env = api_envelope(rec)
        if env:
            ns["roll"] = env
        e["api"] = ns
        if e["source"] == "datamined":
            e["source"] = "api"
        if superseded:
            print(f"api supersedes community fields on {e['name']}: "
                  f"{', '.join(sorted(superseded))} - consider retiring the override")

    claimed = {}    # api id -> our entry
    reserved = set()  # candidate ids from ambiguous matches: not new items
    ambiguous_count = 0
    dropped_orphans = []
    # pass 0: exact id matches; pass 1: name-based. Id first so a wiki page and
    # a datamined orphan that are the same game item collapse into one entry
    # instead of both matching different ways.
    id_pass = [e for e in merged if e.get("id") and e["id"] in api_by_id]
    name_pass = [e for e in merged if not (e.get("id") and e["id"] in api_by_id)]
    for e in id_pass:
        rec = api_by_id[e["id"]]
        claimed[rec["id"]] = e
    for e in name_pass:
        rec, method, cands = match_entry(
            None, e.get("name"), e.get("rarity"), e.get("tier"),
            e.get("stats"), {}, api_keys)
        if method == "ambiguous":
            ambiguous_count += 1
            reserved.update(c["id"] for c in cands)
            continue
        if rec is None:
            continue
        # weak name-only tier: require the cosmetic flag to agree with our type
        if method == "name" and (e.get("type") == "cosmetic") != bool(rec.get("cosmetic")):
            continue
        prev = claimed.get(rec["id"])
        if prev is None:
            claimed[rec["id"]] = e
        elif prev["source"] == "datamined":
            # same game item twice: the named wiki entry absorbs the orphan
            e["id"] = e["id"] or prev["id"]
            if not e.get("icon_local"):
                e["icon_local"] = prev.get("icon_local")
            dropped_orphans.append(prev)
            claimed[rec["id"]] = e
        else:
            print(f"api: {rec['id']} also matches '{e.get('name')}' - kept "
                  f"'{prev.get('name')}', left this one wiki-sourced")
    for rec_id, e in claimed.items():
        overlay(e, api_by_id[rec_id])
    for orphan in dropped_orphans:
        merged.remove(orphan)

    new_api_items = 0
    for rec in api_records:
        if rec["id"] in claimed or rec["id"] in reserved:
            continue
        e = {
            "name": rec["name"], "id": rec["id"],
            "type": ("cosmetic" if rec.get("cosmetic")
                     else "weapon" if rec["type"] == "arms" else "gear"),
            "slot": norm_slot(rec.get("slot")), "subtype": rec.get("subtype"),
            "set": None, "tier": api_tier(rec["id"]), "rarity": rec["rarityName"],
            "level": None, "value": None, "tradeable": None,
            "stats": api_stats(rec), "buffs": None,
            "examine": rec.get("description"), "sources": rec.get("dungeons"),
            "recipes": None, "relic": None,
            "icon_url": None, "icon_local": api_icon_local(rec), "url": None,
            "source": "api", "legacy_stats": False, "roll": None,
        }
        ns = {"id": rec["id"]}
        if rec.get("icon"):
            ns["icon"] = rec["icon"]
        if rec.get("effects"):
            ns["effects"] = rec["effects"]
        env = api_envelope(rec)
        if env:
            ns["roll"] = env
            e["roll"] = envelope_roll(e["rarity"], env)
        e["api"] = ns
        merged.append(e)
        new_api_items += 1
    print(f"api ({api_dataset}): matched {len(claimed)} entries, absorbed "
          f"{len(dropped_orphans)} datamined orphans, appended {new_api_items} "
          f"new items, left {ambiguous_count} ambiguous names wiki-sourced")

# disambiguate duplicate display names BEFORE variant naming, so the rarity
# suffix always comes last ("Emberline Belt (T5) (Epic)", never
# "... (Epic) (T5)" - character.js groups variants by stripping a trailing
# rarity suffix). Same name + differing non-null tiers means distinct tiered
# variants of one item, not true duplicates.
name_groups = defaultdict(list)
for e in merged:
    if e["name"]:
        name_groups[e["name"]].append(e)
for name, group in name_groups.items():
    if len(group) < 2:
        continue
    tiers = {e["tier"] for e in group if e["tier"] is not None}
    if len(tiers) > 1:
        for e in group:
            if e["tier"] is not None:
                e["name"] = f"{name} (T{e['tier']})"

# variant expansion: every wiki roll row whose rarity differs from the entry's
# (possibly API-re-anchored) rarity becomes a separate variant entry. Unlike
# the pre-API rule this keeps rows BELOW the base rarity too.
variants = []
for e in merged:
    if "_rolls" not in e:
        continue  # datamined/community/api entries manage their own roll
    rolls = e.pop("_rolls")
    if not (e.get("community") and "roll" in (e["community"].get("fields") or [])):
        e["roll"] = next((r for r in rolls if r["rarity"] == e["rarity"]), None)
        if e["roll"] is None and (e.get("api") or {}).get("roll"):
            # rollable per the API but no wiki row at the base rarity: carry
            # the official envelope, picks unknown (front end renders without
            # the "+N of" count)
            e["roll"] = envelope_roll(e["rarity"], e["api"]["roll"])
    for r in rolls:
        if r["rarity"] == e["rarity"]:
            continue
        v = dict(e)
        v["name"] = f"{e['name']} ({r['rarity'].capitalize()})"
        v["rarity"] = r["rarity"]
        v["roll"] = r
        variants.append(v)
merged.extend(variants)

# roll sanity against the official envelope: a wiki affix outside the API's
# min/max, or absent from the API pool, is provably wrong (fix = pipeline rule
# or community override, never a hand-edit)
roll_conflicts = 0
for e in merged:
    env = (e.get("api") or {}).get("roll")
    r = e.get("roll")
    if not env or not r or r.get("picks") is None:
        continue
    for a in r["affixes"]:
        bounds = env.get(a["stat"])
        if bounds is None:
            print(f"ROLL CONFLICT {e['name']}: affix {a['stat']} not in API pool")
            roll_conflicts += 1
        elif a["min"] < bounds[0] - 1e-9 or a["max"] > bounds[1] + 1e-9:
            print(f"ROLL CONFLICT {e['name']}: {a['stat']} {a['min']}-{a['max']} "
                  f"outside API {bounds[0]}-{bounds[1]}")
            roll_conflicts += 1
if roll_conflicts:
    print(f"roll validation: {roll_conflicts} affix lines outside the official envelope")

# Arcadia overlay (arcadia.json, generated by `node arcadia/extract.js` from the
# vendored MIT-licensed data.js). Everything lands under item["arcadia"], never
# in our own fields: their data is displayed as theirs, not merged into ours.
# Their measured layer derives from captured API traffic (see arcadia/README.md
# for the provenance decision) and proc/drop chances are stale + unverifiable,
# so keeping the namespace separate IS the provenance model. Runs after the API
# stage + variant expansion so entries that only exist via the official API
# (and every rarity variant) get annotated too.
if os.path.exists("arcadia.json"):
    arc = json.load(open("arcadia.json", encoding="utf-8"))
    arc_items = arc["items"]
    arc_by_name = {norm_name(v["name"]): (k, v)
                   for k, v in arc_items.items() if v.get("name")}
    arc_matched = set()
    arc_hits = 0
    for e in merged:
        found = None
        if e.get("id") and e["id"] in arc_items:
            found = (e["id"], arc_items[e["id"]])
        elif e.get("name"):
            # variants carry "(Epic)" etc; strip for the name join
            base = re.sub(r"\s*\((?:Uncommon|Rare|Epic|Legendary)\)$", "", e["name"])
            found = arc_by_name.get(norm_name(base))
        if not found:
            continue
        aid, a = found
        keep = {k: a[k] for k in
                ("effect", "hidden", "wiki_fx", "drop", "picks", "base_sec", "level")
                if a.get(k) is not None}
        if not keep:
            continue
        e["arcadia"] = keep
        arc_matched.add(aid)
        arc_hits += 1
    unmatched = [k for k in arc_items if k not in arc_matched]
    print(f"arcadia: annotated {arc_hits} entries from {len(arc_matched)} of "
          f"{len(arc_items)} arcadia items"
          + (f"; {len(unmatched)} unmatched (first: {unmatched[:3]})"
             if unmatched else ""))

# recipe cross-links: resolve material names against the final item list and
# build the used_in reverse index ("what does this craft into")
VARIANT_NAME_RE = re.compile(r"\s*\((?:Uncommon|Rare|Epic|Legendary)\)$")
final_by_name = {}
final_by_id = {}
for e in merged:
    if e.get("name") and not VARIANT_NAME_RE.search(e["name"]):
        final_by_name.setdefault(norm_name(e["name"]), e)
        # a page can be titled one thing and display another (Obsidian
        # Helmet's infobox says Obsidian Hood); recipes cite the title
        if e.get("url"):
            page = e["url"].rsplit("/", 1)[-1].replace("_", " ")
            final_by_name.setdefault(norm_name(page), e)
    if e.get("id"):
        final_by_id.setdefault(e["id"].lower(), e)

used_in = defaultdict(set)
unresolved_mats = set()
for e in merged:
    if not e.get("recipes") or VARIANT_NAME_RE.search(e.get("name") or ""):
        continue
    for r in e["recipes"]:
        for mat in r["materials"]:
            target = final_by_name.get(norm_name(mat["name"]))
            if target is None:
                # recipes write plurals ("Tomatoes"), item pages are singular
                n = mat["name"]
                for cand in ([n[:-3] + "y"] if n.endswith("ies") else []) + \
                            ([n[:-2]] if n.endswith("es") else []) + \
                            ([n[:-1]] if n.endswith("s") else []):
                    target = final_by_name.get(norm_name(cand))
                    if target:
                        break
            if target is None:
                # wiki sometimes lists internal ids as materials
                # (component_accessory_001); resolve to the named item if known
                target = final_by_id.get(mat["name"].lower())
            if target is not None and target.get("name") and target["name"] != mat["name"]:
                mat["name"] = target["name"]
            if target is not None and target.get("name"):
                used_in[norm_name(target["name"])].add(e["name"])
            else:
                unresolved_mats.add(mat["name"])
for e in merged:
    if e.get("name"):
        hits = used_in.get(norm_name(VARIANT_NAME_RE.sub("", e["name"])))
        if hits:
            e["used_in"] = sorted(hits)
if unresolved_mats:
    print(f"recipes: {len(unresolved_mats)} material names with no item entry "
          f"(no cross-link): {sorted(unresolved_mats)[:8]}...")

merged.sort(key=sort_key)

db = {
    "_meta": {
        "generated": datetime.date.today().isoformat(),
        "api_dataset": api_dataset,
        "counts": {
            "total": len(merged),
            "wiki": sum(1 for e in merged if e["source"] == "wiki"),
            "both": sum(1 for e in merged if e["source"] == "both"),
            "datamined_only": sum(1 for e in merged if e["source"] == "datamined"),
            "api_only": sum(1 for e in merged if e["source"] == "api"),
            "api_backed": sum(1 for e in merged if e.get("api")),
            "community": sum(1 for e in merged if e.get("community")),
            "arcadia": sum(1 for e in merged if e.get("arcadia")),
            "recipes": sum(1 for e in merged if e.get("recipes")),
        },
        "rarity_colors": wiki["_meta"]["rarity_colors"],
    },
    "items": merged,
}
if os.path.exists("arcadia.json"):
    db["_meta"]["arcadia"] = {
        "credit": arc["_meta"]["source"],
        "snapshot": arc["_meta"]["snapshot"],
        "stale_since": arc["_meta"]["stale_since"],
    }

with open("items_merged.json", "w", encoding="utf-8") as f:
    json.dump(db, f, indent=1, ensure_ascii=False)
with open("items.js", "w", encoding="utf-8") as f:
    f.write("const DB = " + json.dumps(db, ensure_ascii=False) + ";")

c = db["_meta"]["counts"]
print(f"total {c['total']}: wiki {c['wiki']}, both {c['both']}, "
      f"datamined-only {c['datamined_only']} (matched {matched}, "
      f"dropped test/dev {dropped_test})")
