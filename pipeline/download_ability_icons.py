"""Fetch ability icons from the community wiki -> icons/abilities/{id}.png.

Same read-only wiki API route as crawl_wiki.py, idempotent like
download_icons.py: existing files are skipped, missing wiki images are
reported rather than fatal (Fortify has a page but no image today).
Weapon-attack types have no wiki pages; the UI falls back to weapon item
icons for those (see ABIL_ICONS in character.js).
"""
import json
import time
import urllib.parse
import urllib.request
from pathlib import Path

API = "https://wiki.soulbound.game/w/api.php"
OUT = Path(__file__).parent / "icons" / "abilities"
UA = {"User-Agent": "SoulboundFanDB/1.0 (personal project; contact via wiki)"}

# ability id (arcadia.json / character.js) -> wiki page title
TITLES = {
    "bomb_blackhole": "Blackhole Bomb",
    "bomb": "Bomb",
    "chain_lightning": "Chain Lightning",
    "chakram": "Chakram",
    "drone": "Drone",
    "fortify": "Fortify",
    "smg_gleamtwins": "Gleam Twins",
    "healing_pulse": "Healing Pulse",
    "icecube": "Ice Cube",
    "kusarigama": "Kusarigama",
    "machinegun": "Machinegun",
    "minigun": "Minigun",
    "pyrosphere": "Pyrosphere",
}


def api(params):
    q = urllib.parse.urlencode({**params, "format": "json"})
    req = urllib.request.Request(f"{API}?{q}", headers=UA)
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    d = api({
        "action": "query",
        "titles": "|".join(TITLES.values()),
        "prop": "pageimages",
        "piprop": "original",
    })
    by_title = {p["title"]: p for p in d["query"]["pages"].values()}
    got = skipped = missing = 0
    for aid, title in TITLES.items():
        dest = OUT / f"{aid}.png"
        if dest.exists():
            skipped += 1
            continue
        page = by_title.get(title)
        src = page.get("original", {}).get("source") if page else None
        if not src:
            print(f"no image on wiki for {title} ({aid}) - UI falls back to no icon")
            missing += 1
            continue
        req = urllib.request.Request(src, headers=UA)
        with urllib.request.urlopen(req, timeout=30) as r:
            dest.write_bytes(r.read())
        print(f"{title} -> {dest.name}")
        got += 1
        time.sleep(0.3)  # gentle on the wiki
    print(f"done: {got} downloaded, {skipped} already present, {missing} missing on wiki")


if __name__ == "__main__":
    main()
