"""Download official item artwork from the public API into icons/api/.

The API serves licensed public art at /v1/img/{spriteId}.png; item records
carry the sprite id in their `icon` field. We fetch every distinct item icon
(~1 MB total) so merge_items.py can point icon-less entries at icons/api/
(wiki icons stay preferred where they exist). Idempotent: existing files are
skipped. Run BEFORE merge_items.py - like download_icons.py, the merge only
sets icon_local for files that exist on disk.

Image rate limit is 1200/60s; the throttle keeps us under half of that.
"""
import json
import os
import sys
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "icons", "api")
IMG = "https://api.soulbound.tools/v1/img/"


def main():
    icons = set()
    for coll in ("items", "relics", "abilities", "followers"):
        snap = json.load(open(os.path.join(HERE, "api_snapshot", f"{coll}.json"),
                              encoding="utf-8"))
        icons.update(r["icon"] for r in snap["data"] if r.get("icon"))
    icons = sorted(icons)
    os.makedirs(OUT, exist_ok=True)
    have = skipped = failed = 0
    for name in icons:
        path = os.path.join(OUT, f"{name}.png")
        if os.path.exists(path):
            skipped += 1
            continue
        url = f"{IMG}{name}.png"
        try:
            req = urllib.request.Request(
                url, headers={"User-Agent": "gearforge-icons/1.0"})
            with urllib.request.urlopen(req, timeout=30) as resp:
                data = resp.read()
            with open(path, "wb") as f:
                f.write(data)
            have += 1
        except Exception as exc:
            failed += 1
            print(f"  MISS {name}: {exc}")
        time.sleep(0.1)
    print(f"icons/api: {have} downloaded, {skipped} already present, "
          f"{failed} failed, {len(icons)} referenced")


if __name__ == "__main__":
    sys.exit(main())
