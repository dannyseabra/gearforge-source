"""Download item icons from the wiki's S3 bucket into icons/ for offline use.

Reads wiki_items.json, and for every item with an icon_url, downloads it to
icons/<basename of the S3 URL>. Idempotent: skips files that already exist.
Sequential, polite (small delay between requests), stdlib only (urllib).
"""
import json
import os
import time
import urllib.error
import urllib.request
from urllib.parse import urlparse

WIKI_ITEMS_PATH = "wiki_items.json"
ICONS_DIR = "icons"
DELAY_SECONDS = 0.15
TIMEOUT_SECONDS = 30
USER_AGENT = "SoulboundItemDB/1.0 (personal theorycrafting tool)"


def basename_from_url(url):
    return os.path.basename(urlparse(url).path)


def download(url, dest_path):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=TIMEOUT_SECONDS) as resp:
        data = resp.read()
    with open(dest_path, "wb") as f:
        f.write(data)


def main():
    os.makedirs(ICONS_DIR, exist_ok=True)

    with open(WIKI_ITEMS_PATH, encoding="utf-8") as f:
        wiki = json.load(f)

    urls = {}
    for item in wiki["items"]:
        url = item.get("icon_url")
        if url:
            urls[basename_from_url(url)] = url

    downloaded = 0
    skipped = 0
    failed = []

    total = len(urls)
    for i, (name, url) in enumerate(sorted(urls.items()), start=1):
        dest_path = os.path.join(ICONS_DIR, name)

        if os.path.exists(dest_path):
            skipped += 1
            continue

        ok = False
        last_err = None
        for attempt in range(2):
            try:
                download(url, dest_path)
                ok = True
                break
            except (urllib.error.URLError, urllib.error.HTTPError, OSError) as e:
                last_err = e
                time.sleep(DELAY_SECONDS)

        if ok:
            downloaded += 1
            print(f"[{i}/{total}] downloaded {name}")
        else:
            failed.append(name)
            print(f"[{i}/{total}] FAILED {name}: {last_err}")

        time.sleep(DELAY_SECONDS)

    print("--- summary ---")
    print(f"downloaded {downloaded}, skipped {skipped}, failed {len(failed)}")
    if failed:
        print("failed files:")
        for name in failed:
            print(f"  {name}")


if __name__ == "__main__":
    main()
