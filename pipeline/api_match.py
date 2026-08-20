"""Shared matching logic between our item entries and official API records
(api_snapshot/, see pull_api_snapshot.py). Used by merge_items.py for the live
join and by build_api_crosswalk.py for the QA report - keep them agreeing by
keeping the logic here.

Match tiers, strongest first:
  id                exact id match
  name+rarity+tier  base name + rarity + tier parsed from the API id (_tN_)
  name+rarity       unique on both sides
  name              unique on both sides
  name+stats        several same-name candidates, but the entry's base stats
                    pick exactly one (equality first, then containment)
"""
import re

RARITY_SUFFIX = re.compile(r"\s*\((Common|Uncommon|Rare|Epic|Legendary)\)$", re.I)


def norm(name):
    if not name:
        return None
    n = name.replace("’", "'").casefold().strip()
    return re.sub(r"\s+", " ", n)


def base_name(name):
    return norm(RARITY_SUFFIX.sub("", name or "").strip())


def api_tier(api_id):
    m = re.search(r"_t(\d+)_", api_id or "")
    return int(m.group(1)) if m else None


def stats_pick(mstats, cands):
    """Among same-name candidates, decide by base stats. Callers pass a plain
    {stat: value} dict with wiki *_req keys already stripped. Exact stat-set
    equality wins; failing that, a single candidate containing every merged
    (stat, value) pair wins."""
    if not mstats:
        return None
    exact, superset = [], []
    for c in cands:
        cstats = {s["stat"]: s["value"] for s in c.get("stats") or []}
        if cstats == mstats:
            exact.append(c)
        elif all(cstats.get(k) == v for k, v in mstats.items()):
            superset.append(c)
    if len(exact) == 1:
        return exact[0]
    if not exact and len(superset) == 1:
        return superset[0]
    return None


def build_key_index(records):
    """Index one API collection by the name-based match keys."""
    keys = {}
    for r in records:
        n = norm(r["name"])
        for k in (("nrt", n, r["rarityName"], api_tier(r["id"])),
                  ("nr", n, r["rarityName"]),
                  ("n", n)):
            keys.setdefault(k, []).append(r)
    return keys


def match_entry(entry_id, name, rarity, tier, stats, by_id, keys):
    """Match one of our entries against an indexed API collection.

    Returns (record, method, None) on a match,
            (None, "ambiguous", candidates) when several records share the name
            and stats cannot split them, and (None, None, None) on no match.
    `stats` is our {stat: value} dict or None; *_req keys are ignored here.
    """
    if entry_id and entry_id in by_id:
        return by_id[entry_id], "id", None
    bn = base_name(name)
    if not bn:
        return None, None, None
    mstats = {k: v for k, v in (stats or {}).items() if not k.endswith("_req")}
    for key, meth in ((("nrt", bn, rarity, tier), "name+rarity+tier"),
                      (("nr", bn, rarity), "name+rarity"),
                      (("n", bn), "name")):
        if key[0] == "nrt" and tier is None:
            continue
        cands = keys.get(key, [])
        if len(cands) == 1:
            return cands[0], meth, None
        if len(cands) > 1:
            picked = stats_pick(mstats, cands)
            if picked is not None:
                return picked, "name+stats", None
            if meth == "name":
                return None, "ambiguous", cands
    return None, None, None
