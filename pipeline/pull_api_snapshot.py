"""Pull a full snapshot of the official Soulbound public API (api.soulbound.tools)
into api_snapshot/. Re-run after the dataset version bumps (check /v1/meta).

Rate budget: ~16 GET requests, well under the anonymous 60/min limit.
Optional: set SBT_API_KEY to send a community key as a Bearer token.
"""
import json
import os
import sys
import time
import urllib.request

BASE = "https://api.soulbound.tools/v1"
OUT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "api_snapshot")
PAGINATED = ["items", "relics", "abilities", "followers"]
SINGLE = ["stats", "meta"]


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": "gearforge-snapshot/1.0"})
    key = os.environ.get("SBT_API_KEY")
    if key:
        req.add_header("Authorization", f"Bearer {key}")
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.load(resp)


def fetch_collection(name):
    records, cursor = [], None
    while True:
        url = f"{BASE}/{name}?limit=200" + (f"&cursor={cursor}" if cursor else "")
        page = get(url)
        records.extend(page["data"])
        cursor = page.get("meta", {}).get("cursor")
        total = page.get("meta", {}).get("total")
        print(f"  {name}: {len(records)}/{total}")
        if not cursor:
            return records
        time.sleep(0.3)


def write_json(path, obj):
    # no BOM: plain utf-8 via open(), never PowerShell redirection
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)
        f.write("\n")


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    meta = get(f"{BASE}/meta")["data"]
    print(f"dataset {meta['version']} published {meta['published']}")

    for name in PAGINATED:
        records = fetch_collection(name)
        expect = meta["counts"].get(name)
        if expect is not None and len(records) != expect:
            print(f"  WARNING: {name} pulled {len(records)}, meta says {expect}")
        write_json(os.path.join(OUT_DIR, f"{name}.json"),
                   {"_dataset": meta["version"], "count": len(records), "data": records})
        time.sleep(0.3)

    stats = get(f"{BASE}/stats")["data"]
    write_json(os.path.join(OUT_DIR, "stats.json"),
               {"_dataset": meta["version"], "count": len(stats), "data": stats})
    write_json(os.path.join(OUT_DIR, "meta.json"), meta)
    print(f"snapshot written to {OUT_DIR}")


if __name__ == "__main__":
    sys.exit(main())
