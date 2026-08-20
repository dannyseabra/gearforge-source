"""Build the crosswalk between items_merged.json (wiki/datamined/community) and the
official API snapshot in api_snapshot/ (see pull_api_snapshot.py).

Emits:
  api_crosswalk.json        merged entry -> api record mapping, with match method
  api_crosswalk_report.txt  rarity conflicts, ambiguities, both-direction unmatched

Match tiers live in api_match.py (shared with merge_items.py so the report and
the live join always agree). Weak matches (name tier) additionally get
type_coherent=false when the merged type and the API cosmetic flag disagree,
so consumers can treat them as suspect.
"""
import json
import os
from collections import Counter

from api_match import build_key_index, match_entry

ROOT = os.path.dirname(os.path.abspath(__file__))
SNAP = os.path.join(ROOT, "api_snapshot")

# merged types the API items/relics/followers endpoints can actually cover
IN_SCOPE = {"gear", "weapon", "cosmetic", "relic", "follower"}


def load(name):
    with open(os.path.join(SNAP, f"{name}.json"), encoding="utf-8") as f:
        return json.load(f)


def main():
    merged = json.load(open(os.path.join(ROOT, "items_merged.json"), encoding="utf-8"))
    items, relics, followers = load("items"), load("relics"), load("followers")
    dataset = items["_dataset"]

    api_all = {}          # id -> (collection, record)
    by_key = {}           # collection -> key index
    for coll, blob in (("items", items), ("relics", relics), ("followers", followers)):
        for r in blob["data"]:
            api_all[r["id"]] = (coll, r)
        by_key[coll] = build_key_index(blob["data"])

    matches, ambiguous, unmatched = [], [], []
    claimed = set()

    for m in merged["items"]:
        mtype = m.get("type")
        coll = {"relic": "relics", "follower": "followers"}.get(mtype, "items")
        found, method = None, None

        mid = m.get("id")
        if mid and mid in api_all:
            coll, found = api_all[mid]
            method = "id"
        else:
            found, method, cands = match_entry(
                None, m.get("name"), m.get("rarity"), m.get("tier"),
                m.get("stats"), {}, by_key[coll])
            if method == "ambiguous":
                ambiguous.append((m, [c["id"] for c in cands]))
                method = None

        if found:
            claimed.add(found["id"])
            coherent = True
            if method == "name" and coll == "items":
                coherent = (mtype == "cosmetic") == bool(found.get("cosmetic"))
            matches.append({
                "type_coherent": coherent,
                "merged_name": m.get("name"),
                "merged_id": mid,
                "merged_rarity": m.get("rarity"),
                "merged_type": mtype,
                "api_collection": coll,
                "api_id": found["id"],
                "api_name": found["name"],
                "api_rarity": found["rarityName"],
                "method": method,
                "rarity_match": m.get("rarity") == found["rarityName"],
            })
        elif not any(m is a[0] for a in ambiguous):
            unmatched.append(m)

    unclaimed = [(coll, r) for rid, (coll, r) in api_all.items() if rid not in claimed]

    out = {
        "_meta": {
            "dataset": dataset,
            "merged_generated": merged["_meta"].get("generated"),
            "counts": {
                "merged": len(merged["items"]),
                "matched": len(matches),
                "by_method": dict(Counter(x["method"] for x in matches)),
                "rarity_conflicts": sum(1 for x in matches if not x["rarity_match"]),
                "type_incoherent": sum(1 for x in matches if not x["type_coherent"]),
                "ambiguous": len(ambiguous),
                "unmatched_in_scope": sum(1 for m in unmatched if m.get("type") in IN_SCOPE),
                "api_unclaimed": len(unclaimed),
            },
        },
        "matches": matches,
    }
    with open(os.path.join(ROOT, "api_crosswalk.json"), "w", encoding="utf-8", newline="\n") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
        f.write("\n")

    lines = [f"crosswalk vs dataset {dataset}", json.dumps(out["_meta"]["counts"]), ""]

    lines.append("== id matched, rarity differs (wiki base page vs API record) ==")
    for x in matches:
        if not x["rarity_match"] and x["method"] == "id":
            lines.append(f"  {x['api_id']}: merged '{x['merged_name']}' {x['merged_rarity']} vs api {x['api_rarity']}")

    lines.append("\n== name-only matches where merged type and API cosmetic flag disagree (suspect) ==")
    for x in matches:
        if not x["type_coherent"]:
            lines.append(f"  '{x['merged_name']}' ({x['merged_type']}) -> {x['api_id']} cosmetic mismatch")

    lines.append("\n== ambiguous (several API candidates, stats could not split them) ==")
    for m, cands in ambiguous:
        lines.append(f"  '{m.get('name')}' ({m.get('rarity')}, tier {m.get('tier')}): {', '.join(cands)}")

    lines.append("\n== unmatched merged entries, in-scope types ==")
    for t, n in Counter(m.get("type") for m in unmatched if m.get("type") in IN_SCOPE).most_common():
        lines.append(f"  {t}: {n}")
    for m in unmatched:
        if m.get("type") in IN_SCOPE:
            lines.append(f"    {m.get('type')}: '{m.get('name')}' id={m.get('id')} rarity={m.get('rarity')} source={m.get('source')}")

    lines.append("\n== unmatched merged entries, out of API scope (expected) ==")
    for t, n in Counter(m.get("type") for m in unmatched if m.get("type") not in IN_SCOPE).most_common():
        lines.append(f"  {t}: {n}")

    lines.append("\n== API records no merged entry claimed (new to us) ==")
    for coll, n in Counter(c for c, _ in unclaimed).most_common():
        lines.append(f"  {coll}: {n}")
    for coll, r in sorted(unclaimed, key=lambda x: (x[0], x[1]["id"])):
        lines.append(f"    {coll}: {r['id']} '{r['name']}' {r['rarityName']}" +
                     (" cosmetic" if r.get("cosmetic") else ""))

    with open(os.path.join(ROOT, "api_crosswalk_report.txt"), "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(lines) + "\n")

    print(json.dumps(out["_meta"]["counts"], indent=1))
    print("wrote api_crosswalk.json and api_crosswalk_report.txt")


if __name__ == "__main__":
    main()
