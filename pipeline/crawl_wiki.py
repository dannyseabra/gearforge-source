"""Crawl wiki.soulbound.game item data into wiki_items.json.

Sources:
  - Pages embedding item-family infobox templates (gear, cosmetics, tools,
    materials, consumables, fish, stations). Quests/NPCs/locations excluded
    by never touching their templates.
  - Template:Value/<name> subpages for gold values.
  - The Food page wikitable for buff-food entries that have no infobox.

Read-only, ~40 polite API requests. Rerun any time to refresh.
"""
import json
import re
import time
import urllib.parse
import urllib.request

API = "https://wiki.soulbound.game/w/api.php"
UA = {"User-Agent": "SoulboundItemDB/1.0 (personal theorycrafting tool)"}

# template -> our type bucket; order = priority when a page has several
TEMPLATES = [
    ("Infobox Gear", "gear"),
    ("Infobox Tool", "tool"),
    ("Infobox Consumable", "consumable"),
    ("Infobox Item", "item"),
    ("Infobox Weapon", "gear"),
    ("Infobox Armour", "gear"),
    ("Infobox Station", "station"),
    ("Item Infobox", "item"),
    ("Cosmetic/Infobox", "cosmetic"),
    ("StandardInfobox", "material"),
    ("Armour/Infobox", "gear"),
    ("Weapon/Infobox", "gear"),
    ("WeaponInfobox", "gear"),
    ("Fish/Infobox", "fish"),
    # the "Seq" template generation (wiki migration, found 2026-08-03)
    ("SimpleItemInfoboxSeq", "material"),
    ("ConsumableInfoboxSeq", "consumable"),
    ("ItemInfoboxSeq", "item"),
    ("RelicInfoboxSeq", "relic"),
    ("FollowerInfoboxSeq", "follower"),
    ("FurnitureInfoboxSeq", "furniture"),
    ("MountInfoboxSeq", "mount"),
    ("EmoteInfoboxSeq", "emote"),
    ("ItemCard", "gear"),
    ("Station Infobox", "station"),
    # the plain "Item" generation (wiki migration, found 2026-08-20; the
    # template was created 2026-08-09). Consumables, materials, stations and
    # tools were moved onto {{Item}} + {{CraftingInfobox}}, off the templates
    # above. Listed LAST on purpose: today no page carries both, so this can
    # only add pages no earlier template claims. Its bucket is per page, from
    # the template's own `type` param (see ITEM_TYPE_PARAM).
    ("Item", "item"),
]

# {{Item|type=...}} -> our type bucket. Unknown values fall back to "item".
ITEM_TYPE_PARAM = {
    "consumable": "consumable",
    "item": "item",
    "station": "station",
    "quest_tool_finnley": "tool",
}

# pages carrying the {{Old game data}} banner are pre-rework archives; the
# database is about the current game, so they are skipped wholesale
OLD_DATA_RE = re.compile(r"\{\{\s*Old[ _]game[ _]data", re.I)

RARITY_NUM = {0: None, 1: "common", 2: "uncommon", 3: "rare", 4: "epic", 5: "legendary"}
RARITY_WORDS = {"common", "uncommon", "rare", "epic", "legendary"}

# structural params that are never stats
NON_STAT = {
    "name", "id", "image", "slot", "subtype", "set", "tier", "rarity", "level",
    "value", "tradeable", "tradable", "rolls", "legendary", "craftable",
    "examine", "type", "currency_value", "currency_icon", "untiered",
    "description", "caption", "title", "icon", "quality", "source", "cost",
    "stackable", "skill", "skill_level", "tool_type", "activity",
    # Seq-template structural params
    "is_tradable", "is_unlosable", "unlosable", "unlocks_emote",
    "station_type", "table_height", "slot_count", "first_release_date",
    "animation",
    # {{Item}} structural params (2026-08-09 generation). `stack_limit` and
    # `consume_time` are deliberately NOT here: the earlier generations let
    # `stacklimit`/`consumetime` through as stats, so excluding the new
    # spellings would silently split the same field two ways.
    "bound", "sellable", "buff", "buff_duration", "sickness",
    "sickness_duration",
    # RelicInfoboxSeq carries its data in a custom shape (handled separately)
    "statname", "ability", "uncommon", "rare", "epic",
    # ItemCard recipe params (one page uses them; the Crafting section is
    # authoritative)
    "material1", "material2", "material3", "value1", "value2", "value3",
    "recipe", "gearforging_level", "station_level", "station_power",
    "gearforging_exp", "time", "technology",
}

# section headings that describe where an item comes from
SOURCE_SECTIONS = [
    "Item sources", "How to Obtain", "Creation", "Recipe",
    "Obtainment Method", "Sources", "Drops",
    # {{Item}}-generation pages head this section "Source" (singular); the
    # headings are matched whole, so this never double-counts "Sources"
    "Source",
]
SOURCE_PLACEHOLDERS = re.compile(
    r"this item can be obtained from\s*(\.\.\.|…)?\s*$|^\.{3}$|^…$", re.I)

DASH_ONLY = re.compile(r"^[\s\-–—.,;:!?]*$")

# pages that are wiki plumbing, not items ("bo[li]erplate" covers the wiki's
# own typo'd "Bolierplate:" pseudo-namespace)
BAD_TITLE = re.compile(r"bo[li]+erplate|template|sandbox|/doc\b|draft", re.I)
# placeholder text that marks a template page's example content
PLACEHOLDER_MARKS = re.compile(r"monster name|vendor name|item name|<!--", re.I)


def is_valid_item(item):
    """Reject malformed/template entries; returns (ok, reason)."""
    name = item.get("name") or ""
    if not re.search(r"[A-Za-z]{2}", name):
        return False, f"junk name {name!r}"
    haystack = " ".join(
        [name, item.get("tradeable") or ""] + (item.get("sources") or []))
    if PLACEHOLDER_MARKS.search(haystack):
        return False, f"placeholder content in {name!r}"
    return True, None


def clean_source_line(line):
    """Post-process a candidate source line; return None to drop it entirely."""
    if not line:
        return None
    if re.search(r"events,\s*store bundles", line, re.I):
        return "Events / store"
    line = re.sub(
        r";?\s*recorded on the previous version of this article(?:\s+as[^.]*)?\.?",
        "", line, flags=re.I).strip(" ;.")
    m = re.search(r"\s*See more:\s*(\w+)\.?\s*$", line, re.I)
    if m:
        line = "Fishing" if m.group(1).lower() == "fishing" else line[:m.start()].rstrip()
    line = line.strip()
    if not line or DASH_ONLY.match(line):
        return None
    if re.match(r"^unknown[\s\-–—.,;:!?]*$", line, re.I):
        return None
    if re.search(r"no crafting recipe", line, re.I):
        return None
    return line


def api_get(params):
    params = dict(params, format="json", maxlag=5)
    url = API + "?" + urllib.parse.urlencode(params)
    req = urllib.request.Request(url, headers=UA)
    for attempt in range(3):
        try:
            with urllib.request.urlopen(req, timeout=30) as r:
                return json.load(r)
        except Exception:
            if attempt == 2:
                raise
            time.sleep(2)


def embedded_pages(template):
    titles, cont = [], {}
    while True:
        d = api_get({
            "action": "query", "list": "embeddedin",
            "eititle": "Template:" + template,
            "einamespace": 0, "eilimit": 500, **cont,
        })
        titles += [e["title"] for e in d["query"]["embeddedin"]]
        if "continue" not in d:
            return titles
        cont = d["continue"]


def fetch_wikitext(titles):
    # redirects=1 makes the API resolve renamed/redirect pages to their target,
    # so a redirect pair collapses to one page instead of producing duplicates
    out = {}
    for i in range(0, len(titles), 50):
        batch = titles[i:i + 50]
        d = api_get({
            "action": "query", "titles": "|".join(batch),
            "prop": "revisions", "rvprop": "content", "rvslots": "main",
            "redirects": 1,
        })
        for p in d["query"]["pages"].values():
            if "revisions" in p:
                out[p["title"]] = p["revisions"][0]["slots"]["main"]["*"]
        time.sleep(0.4)
    return out


def _template_body(text, start):
    """Brace-aware walk from a '{{' at `start`; returns (body, end_index)."""
    depth, i = 0, start
    while i < len(text) - 1:
        pair = text[i:i + 2]
        if pair == "{{":
            depth += 1
            i += 2
        elif pair == "}}":
            depth -= 1
            i += 2
            if depth == 0:
                break
        else:
            i += 1
    body = text[start + 2:i - 2]
    return (body[body.find("|") + 1:] if "|" in body else ""), i


def find_template_call(text, tname):
    """Return the param body of the first {{tname ...}} call, brace-aware."""
    pat = re.compile(r"\{\{\s*" + re.escape(tname).replace(r"\ ", r"[ _]") + r"\s*[|}]", re.I)
    m = pat.search(text)
    if not m:
        return None
    body, _ = _template_body(text, m.start())
    return body


def find_all_template_calls(text, tname):
    """Yield the param body of every {{tname ...}} call in the page."""
    pat = re.compile(r"\{\{\s*" + re.escape(tname).replace(r"\ ", r"[ _]") + r"\s*[|}]", re.I)
    pos = 0
    while True:
        m = pat.search(text, pos)
        if not m:
            return
        body, end = _template_body(text, m.start())
        yield body
        pos = end


ROLLSTAT_RE = re.compile(
    r"\{\{\s*RollStat\s*\|\s*([a-z0-9_ ]+?)\s*\|\s*([\d.]+)\s*(?:\|\s*([\d.]+)\s*)?\}\}", re.I)


def extract_rolls(text):
    """Parse {{RollRow|rarity=N|stats='+N of:' {{RollStat|key|min|max?}}...}}
    tables into [{rarity, picks, affixes:[{stat,min,max}]}]."""
    rolls = []
    for body in find_all_template_calls(text, "RollRow"):
        params = split_params(body)
        rarity = to_num(params.get("rarity", ""))
        stats_raw = params.get("stats", "")
        if rarity is None or not stats_raw:
            continue
        # both wordings exist: "'''+2 of:'''" and "'''+2 more of:'''"
        picks_m = re.search(r"\+\s*(\d+)\s+(?:more\s+)?of", stats_raw)
        affixes = [
            {"stat": s.strip().lower().replace(" ", "_"),
             "min": float(lo), "max": float(hi if hi else lo)}
            for s, lo, hi in ROLLSTAT_RE.findall(stats_raw)
        ]
        if affixes:
            rolls.append({
                "rarity": RARITY_NUM.get(int(rarity)),
                "picks": int(picks_m.group(1)) if picks_m else 1,
                "affixes": affixes,
            })
    return rolls or None


RECIPE_SECTION_RE = re.compile(
    r"^=+\s*(Creation|Recipe|Crafting)\s*=+\s*$(.*?)(?=^=+[^=]|\Z)",
    re.M | re.S | re.I)
ITEMLINK_RE = re.compile(r"\{\{\s*ItemLink\s*\|\s*([^|}]+)[^}]*\}\}", re.I)
STATION_LEVEL_RE = re.compile(
    r"\s*[\(]?\s*(?:Level|Lv\.?|L)\s*\.?\s*(\d+)\s*[\)]?\s*$", re.I)
KNOWN_SKILLS = {"crafting", "gearforging", "chemistry", "cooking", "mining",
                "foraging", "fishing", "hacking"}


STATION_LEVEL_PREFIX_RE = re.compile(r"^(?:Level|Lv\.?|L)\s*\.?\s*(\d+)\s+(.+)$", re.I)


def parse_station(cell):
    """'[[Chemistry Table]] (Level 2)' / 'Level 2 Chemistry Table' -> ('Chemistry Table', 2)."""
    s = clean(cell).strip()
    lvl = None
    m = STATION_LEVEL_RE.search(s)
    if m:
        lvl = int(m.group(1))
        s = s[:m.start()].strip()
    else:
        m = STATION_LEVEL_PREFIX_RE.match(s)
        if m:
            lvl = int(m.group(1))
            s = m.group(2).strip()
    if s == "?":
        s = None
    return (s or None), lvl


def parse_skill(cell):
    """'[[Gearforging]] 50' / 'Crafting 1+' / '[[Gearforging]] Lv. 12' -> (skill, 50)."""
    s = clean(cell).strip()
    m = re.match(r"([A-Za-z ]+?)\s*(?:Lv\.?\s*)?(\d+|\?)?\s*\+?\s*$", s)
    if not m:
        return (s or None), None
    skill = m.group(1).strip().rstrip(":") or None
    lvl = m.group(2)
    return skill, (int(lvl) if lvl and lvl.isdigit() else None)


def parse_materials(cell):
    """Extract [{name, qty}] from every quantity syntax the wiki uses:
    '3× [[Ginseng]]', '{{ItemLink|X|rarity=3}} ×4', 'x3 Amber, x2 Copper Bar',
    '[[Hemlock]] ×3', 'Cheese x5', '|| 2' table cells are handled by caller."""
    s = ITEMLINK_RE.sub(r"[[\1]]", cell)
    s = re.sub(r"\[\[File:[^\]]*\]\]", " ", s, flags=re.I)
    s = re.sub(r"<br\s*/?>", "\n", s, flags=re.I)
    s = clean(s)
    mats = []
    def add(name, qty):
        name = name.strip(" ,;.*'–—-")
        if name and not DASH_ONLY.match(name):
            mats.append({"name": name, "qty": qty})
    for frag in re.split(r"[\n,]+", s):
        frag = frag.strip()
        if not frag:
            continue
        m = re.match(r"^[x×]\s*(\d+)\s+(.+)$", frag, re.I)      # x3 Amber
        if m:
            add(m.group(2), int(m.group(1)))
            continue
        m = re.match(r"^(\d+)\s*[x×]\s*(.+)$", frag, re.I)      # 3× Ginseng / 5 × Cloth
        if m:
            add(m.group(2), int(m.group(1)))
            continue
        m = re.match(r"^(.+?)\s*[x×]\s*(\d+)$", frag, re.I)     # Cheese x5 / Hemlock ×3
        if m:
            add(m.group(1), int(m.group(2)))
            continue
        # several 'Name xN' pairs jammed on one line (inline food icons)
        for name, qty in re.findall(r"([A-Za-z][A-Za-z'\- ]*?)\s*[x×]\s*(\d+)", frag):
            add(name, int(qty))
    return mats


def parse_wikitable(block):
    """Generic {| ... |} -> (headers, rows) where rows are lists of raw cells.
    Handles both '||'-joined cells and one-cell-per-line style."""
    headers, rows, row = [], [], []
    for raw in block.splitlines():
        line = raw.strip()
        if line.startswith("{|") or line.startswith("|}"):
            continue
        if line.startswith("|-"):
            if row:
                rows.append(row)
            row = []
        elif line.startswith("!"):
            headers.extend(h.strip() for h in re.split(r"\s*!!\s*", line.lstrip("!")))
        elif line.startswith("|"):
            row.extend(c.strip() for c in re.split(r"\s*\|\|\s*", line[1:]))
    if row:
        rows.append(row)
    return headers, rows


def _recipe_from_cells(headers, cells, title):
    """Map one table row onto a recipe using the header vocabulary."""
    roles = []
    for h in headers:
        hl = clean(h).lower()
        if "station" in hl:
            roles.append("station")
        elif "requirement" in hl or "skill" in hl:
            roles.append("skill")
        elif "material" in hl:
            roles.append("materials")
        elif "time" in hl:
            roles.append("time")
        elif "exp" in hl:
            roles.append("exp")
        else:
            roles.append(None)  # Item / Rarity / Recipe columns: not recipe data
    rec = {"station": None, "station_level": None, "skill": None,
           "skill_level": None, "time": None, "materials": []}
    exp_parts = []
    for role, cell in zip(roles, cells):
        if role == "station":
            rec["station"], rec["station_level"] = parse_station(cell)
        elif role == "skill":
            rec["skill"], rec["skill_level"] = parse_skill(cell)
        elif role == "materials":
            rec["materials"] = parse_materials(cell)
        elif role == "time":
            t = clean(cell).strip()
            rec["time"] = t if t and t != "?" else None
        elif role == "exp":
            v = clean(cell).strip()
            if v:
                exp_parts.append(v)
    if exp_parts:
        rec["exp"] = " / ".join(exp_parts)
    return rec


def _recipe_ok(rec):
    return rec and (rec["materials"] or rec["station"] or rec["skill"])


def _recipes_from_section(body, title):
    """All recipe shapes inside one Creation/Recipe/Crafting section body."""
    recipes = []
    # 1. wikitables
    for tm in re.finditer(r"\{\|.*?\|\}", body, re.S):
        headers, rows = parse_wikitable(tm.group(0))
        if not headers:
            # headerless Material/Qty tables put the header in a |- row; retry
            continue
        if len(headers) == 2 and "qty" in clean(headers[1]).lower():
            mats = []
            for cells in rows:
                if len(cells) >= 2:
                    name = clean(re.sub(r"\[\[File:[^\]]*\]\]", "", cells[0])).strip()
                    qty = to_num(cells[1])
                    if name:
                        mats.append({"name": name, "qty": int(qty) if qty else None})
            if mats:
                recipes.append({"station": None, "station_level": None,
                                "skill": None, "skill_level": None,
                                "time": None, "materials": mats})
            continue
        for cells in rows:
            if not cells or all(not clean(c).strip() for c in cells):
                continue
            rec = _recipe_from_cells(headers, cells, title)
            if _recipe_ok(rec):
                recipes.append(rec)
    # 2. bullet-list format (* Station: ... / * Materials: / ** 5 × [[Cloth]])
    if not recipes and re.search(r"^\*\s*'*Station'*\s*:", body, re.M):
        rec = {"station": None, "station_level": None, "skill": None,
               "skill_level": None, "time": None, "materials": []}
        for line in body.splitlines():
            l = line.strip().replace("'''", "")
            m = re.match(r"^\*\s*Station\s*:\s*(.+)$", l)
            if m:
                rec["station"], rec["station_level"] = parse_station(m.group(1))
                continue
            m = re.match(r"^\*\s*(?:Skill\s*:\s*)?\[\[([A-Za-z ]+)\]\]\s*Lv\.?\s*(\d+)", l)
            if m and m.group(1).lower() in KNOWN_SKILLS:
                rec["skill"], rec["skill_level"] = m.group(1), int(m.group(2))
                continue
            m = re.match(r"^\*\s*Craft\s*Time\s*:\s*(.+)$", l, re.I)
            if m:
                rec["time"] = clean(m.group(1)).strip() or None
                continue
            m = re.match(r"^\*\*\s*(.+)$", l)
            if m:
                rec["materials"] += parse_materials(m.group(1))
        if _recipe_ok(rec):
            recipes.append(rec)
    # 3. '; Materials' definition list (only if nothing else yielded materials)
    if not any(r["materials"] for r in recipes):
        m = re.search(r"^;\s*Materials[^\n]*\n((?:\s*[*:].*\n?)+)", body, re.M)
        if m:
            mats = []
            for line in m.group(1).splitlines():
                mats += parse_materials(line.lstrip("*: "))
            if mats:
                recipes.append({"station": None, "station_level": None,
                                "skill": None, "skill_level": None,
                                "time": None, "materials": mats})
    # a page often states station/skill in one shape and materials in another;
    # fold a materials-only recipe into a station-bearing one missing materials
    hollow = [r for r in recipes if not r["materials"] and (r["station"] or r["skill"])]
    mats_only = [r for r in recipes if r["materials"] and not r["station"] and not r["skill"]]
    if len(hollow) == 1 and len(mats_only) == 1:
        hollow[0]["materials"] = mats_only[0]["materials"]
        recipes.remove(mats_only[0])
    return recipes


def extract_recipes(text, title=""):
    """Structured crafting recipes from every format the wiki uses. Returns
    [{station, station_level, skill, skill_level, time, materials:[{name,qty}]}]
    or None."""
    recipes = []
    for m in RECIPE_SECTION_RE.finditer(text):
        recipes += _recipes_from_section(m.group(2), title)
    # CraftingTable templates live inside Crafting sections but parse cleaner
    # from the whole page (brace-aware)
    for tname in ("Weapon/CraftingTable", "Armour/CraftingTable"):
        for body in find_all_template_calls(text, tname):
            p = split_params(body)
            station, station_level = parse_station(p.get("station", ""))
            skill = clean(p.get("skill", "")).strip() or None
            skill_level = to_num(p.get("skill_level", ""))
            if not skill:  # the '|Gearforging=1' oddity: skill name as key
                for k, v in p.items():
                    if k in KNOWN_SKILLS:
                        skill, skill_level = k.capitalize(), to_num(v)
                        break
            mats = []
            for n in range(1, 10):
                name = clean(p.get(f"mat{n}", "")).strip()
                if not name:
                    break
                qty = to_num(p.get(f"qty{n}", ""))
                mats.append({"name": name, "qty": int(qty) if qty else None})
            t = clean(p.get("time", "")).strip()
            rec = {"station": station, "station_level": station_level,
                   "skill": skill if skill != "?" else None,
                   "skill_level": int(skill_level) if skill_level else None,
                   "time": t if t and t != "?" else None,
                   "materials": mats}
            if _recipe_ok(rec):
                recipes.append(rec)
    # {{CraftingInfobox}} - the 2026-08-09 generation that pairs with {{Item}}.
    # Same idea as the CraftingTable templates above, different spellings:
    # skilllevel/crafttime, mat{n}qty rather than qty{n}, and XP under a
    # per-skill key ("cookingxp", "chemistryxp", "craftingxp") or plain "xp".
    for body in find_all_template_calls(text, "CraftingInfobox"):
        p = split_params(body)
        station, station_level = parse_station(p.get("station", ""))
        skill = clean(p.get("skill", "")).strip() or None
        skill_level = to_num(p.get("skilllevel", ""))
        mats = []
        for n in range(1, 10):
            name = clean(p.get(f"mat{n}", "")).strip()
            if not name:
                break
            qty = to_num(p.get(f"mat{n}qty", ""))
            mats.append({"name": name, "qty": int(qty) if qty else None})
        t = clean(p.get("crafttime", "")).strip()
        rec = {"station": station, "station_level": station_level,
               "skill": skill if skill != "?" else None,
               "skill_level": int(skill_level) if skill_level else None,
               "time": t if t and t != "?" else None,
               "materials": mats}
        xp = next((clean(v).strip() for k, v in p.items()
                   if k == "xp" or k.endswith("xp")), "")
        if xp:
            rec["exp"] = xp
        if _recipe_ok(rec):
            recipes.append(rec)
    # food 'Ingredients' blocks (section heading or inline bold label)
    if not recipes:
        m = re.search(r"(?:^=+[^=\n]*Ingredients[^=\n]*=+\s*$|'''Ingredients:?''')"
                      r"\s*(?:----)?(.*?)(?=^=|\n----|<div style=\"clear|\Z)",
                      text, re.M | re.S)
        if m:
            mats = parse_materials(m.group(1))
            if mats:
                recipes.append({"station": None, "station_level": None,
                                "skill": "Cooking", "skill_level": None,
                                "time": None, "materials": mats})
    # dedupe identical recipes (a page can restate the same table twice)
    seen, out = set(), []
    for r in recipes:
        key = json.dumps(r, sort_keys=True)
        if key not in seen:
            seen.add(key)
            out.append(r)
    return out or None


def split_params(body):
    """Split on top-level | (ignoring | inside nested {{ }} and [[ ]])."""
    parts, depth, cur = [], 0, []
    i = 0
    while i < len(body):
        two = body[i:i + 2]
        if two in ("{{", "[["):
            depth += 1
            cur.append(two)
            i += 2
        elif two in ("}}", "]]"):
            depth -= 1
            cur.append(two)
            i += 2
        elif body[i] == "|" and depth == 0:
            parts.append("".join(cur))
            cur = []
            i += 1
        else:
            cur.append(body[i])
            i += 1
    parts.append("".join(cur))
    params = {}
    for part in parts:
        if "=" in part:
            k, _, v = part.partition("=")
            params[k.strip().lower()] = v.strip()
    return params


def clean(v):
    """Strip wiki markup from a param value."""
    v = re.sub(r"\[\[(?:[^|\]]*\|)?([^\]]*)\]\]", r"\1", v)
    v = re.sub(r"\{\{[^}]*\}\}", "", v)
    v = re.sub(r"<[^>]+>", "", v)
    v = v.replace("'''", "").replace("''", "")
    return v.strip()


def to_num(v):
    v = clean(v).replace(",", "").replace("%", "").strip()
    if re.fullmatch(r"[+-]?\d+", v):
        return int(v)
    if re.fullmatch(r"[+-]?\d*\.\d+", v):
        return float(v)
    return None


def extract_sources(text, title="", skip=()):
    """Pull obtain-info lines from the source-ish sections of a page.
    `skip` names sections to leave alone (Creation/Recipe once a structured
    recipe was parsed from them - repeating it as a source line is noise)."""
    found = []
    for sec in SOURCE_SECTIONS:
        if sec in skip:
            continue
        m = re.search(
            r"^=+\s*" + re.escape(sec) + r"\s*=+\s*$(.*?)(?=^=+[^=]|\Z)",
            text, re.M | re.S | re.I)
        if not m:
            continue
        body = m.group(1)
        in_table = False
        row = []

        def flush():
            cells = [c for c in row if c and c != title
                     and not re.match(r"[x×]\s*\d", c, re.I)
                     and not re.fullmatch(r"[-–—]+", c)]
            if cells and not cells[0].lower().startswith(("item", "source")):
                line = clean_source_line(" - ".join(cells[:3]))
                if line:
                    found.append(line)
            row.clear()

        for raw in body.splitlines():
            line = raw.strip()
            if line.startswith("{|"):
                in_table = True
                continue
            if line.startswith("|}"):
                if in_table:
                    flush()
                in_table = False
                continue
            if in_table:
                if line.startswith("|-"):
                    flush()
                elif line.startswith("|"):
                    row.extend(clean(c).strip() for c in line[1:].split("||"))
                continue
            line = clean(line).lstrip("*-– ").strip()
            if (line and not SOURCE_PLACEHOLDERS.search(line)
                    and not line.startswith(("=", "{", "}", "|", "----", "Category:"))
                    and "__" not in line and len(line) > 3):
                line = clean_source_line(line)
                if line:
                    found.append(line)
    out, seen = [], set()
    for s in found:
        k = s.lower()
        if k not in seen:
            seen.add(k)
            out.append(s[:160])
        if len(out) == 4:
            break
    return out or None


def norm_item(title, params, type_, template):
    name = clean(params.get("name", "")) or title
    rarity = None
    rv = clean(params.get("rarity", ""))
    if rv.isdigit():
        rarity = RARITY_NUM.get(int(rv))
    elif rv.lower() in RARITY_WORDS:
        rarity = rv.lower()
    value = to_num(params.get("value", params.get("currency_value", "")))
    trade = clean(params.get("tradeable", params.get("tradable",
                  params.get("is_tradable", "")))).lower() or None
    trade = {"true": "yes", "false": "no"}.get(trade, trade)
    # older templates put the gear slot in `type`; {{Item}} uses `type` for its
    # bucket instead ("consumable"), so never read a slot out of it there
    slot_raw = params.get("slot")
    if slot_raw is None and template != "Item":
        slot_raw = params.get("type", "")
    slot = clean(slot_raw or "") or None
    image = clean(params.get("image", params.get("icon", ""))) or None
    # placeholder junk like image=W.png (a real file!) points half the
    # furniture at one letter; a 1-2 char stem is never a real item icon
    if image and len(re.sub(r"\.(png|gif)$", "", image, flags=re.I)) <= 2:
        image = None
    stats = {}
    for k, v in params.items():
        if k in NON_STAT:
            continue
        # Seq templates suffix some numbers with a unit ("10s", "1.625x")
        if k in ("consumetime", "consume_time", "speed_multiplier"):
            v = re.sub(r"\s*[sx]\s*$", "", v)
        n = to_num(v)
        if n is not None:
            stats[k] = n
    # tool skill requirement: skill=Mining + skill_level=30 -> mining_req 30
    skill = clean(params.get("skill", ""))
    skill_lvl = to_num(params.get("skill_level", ""))
    if skill and skill_lvl is not None:
        stats[skill.lower().replace(" ", "_") + "_req"] = skill_lvl
    elif skill_lvl is not None:
        stats["skill_level"] = skill_lvl
    # some legacy templates put the item level in an 'itemlevel' stat param
    level = to_num(params.get("level", ""))
    if level is None and "itemlevel" in stats:
        level = stats.pop("itemlevel")
    return {
        "name": name,
        "wiki_page": title,
        "id": clean(params.get("id", "")) or None,
        "type": type_,
        "slot": slot,
        "subtype": clean(params.get("subtype", params.get("station_type", ""))) or None,
        "set": clean(params.get("set", "")) or None,
        "tier": to_num(params.get("tier", "")),
        "rarity": rarity,
        "level": level,
        "value": value,
        "tradeable": trade,
        "stats": stats or None,
        "examine": clean(params.get("examine", "")) or None,
        "image": image,
        "template": template,
    }


def crawl_infobox_pages():
    page_tpl = {}  # title -> (template, type) first-priority wins
    for tname, type_ in TEMPLATES:
        pages = embedded_pages(tname)
        print(f"  {tname}: {len(pages)} pages")
        for t in pages:
            page_tpl.setdefault(t, (tname, type_))
        time.sleep(0.3)
    texts = fetch_wikitext(list(page_tpl))
    items, rejected, seen_titles = [], [], set()
    for title, (tname, type_) in page_tpl.items():
        if BAD_TITLE.search(title):
            rejected.append((title, "template/boilerplate title"))
            continue
        text = texts.get(title)
        if not text or title in seen_titles:
            continue
        seen_titles.add(title)
        if OLD_DATA_RE.search(text):
            rejected.append((title, "old game data (pre-rework archive)"))
            continue
        body = find_template_call(text, tname)
        if body is None:
            continue
        params = split_params(body)
        # {{Item}} carries its own bucket per page rather than one per template
        if tname == "Item":
            type_ = ITEM_TYPE_PARAM.get(
                clean(params.get("type", "")).strip().lower(), "item")
        item = norm_item(title, params, type_, tname)
        # relics carry per-rarity values in a custom shape: statname (what it
        # buffs), +N per rarity tier, and an optional ability scope
        if tname == "RelicInfoboxSeq":
            item["relic"] = {
                "stat": clean(params.get("statname", "")) or None,
                "ability": clean(params.get("ability", "")) or None,
                "values": {r: to_num(params.get(r, ""))
                           for r in ("uncommon", "rare", "epic", "legendary")
                           if to_num(params.get(r, "")) is not None},
            }
        item["rolls"] = extract_rolls(text)
        item["recipes"] = extract_recipes(text, title)
        item["sources"] = extract_sources(
            text, title, skip=("Creation", "Recipe") if item["recipes"] else ())
        ok, reason = is_valid_item(item)
        if not ok:
            rejected.append((title, reason))
            continue
        items.append(item)
    if rejected:
        print(f"  REJECTED {len(rejected)} non-item pages (review if unexpected):")
        for title, reason in rejected:
            print(f"    - {title}: {reason}")
    return items


def crawl_values():
    d = api_get({
        "action": "query", "list": "allpages", "apnamespace": 10,
        "apprefix": "Value/", "aplimit": 500,
    })
    titles = [p["title"] for p in d["query"]["allpages"] if not p["title"].endswith("data")]
    texts = fetch_wikitext(titles)
    values = {}
    for title, text in texts.items():
        m = re.match(r"\s*(\d+)", text)
        if m:
            values[title.split("/", 1)[1]] = int(m.group(1))
    return values


def crawl_food():
    texts = fetch_wikitext(["Food"])
    text = texts.get("Food", "")
    items = []
    for row in text.split("|-"):
        m = re.search(r"\[\[File:([^|\]]+\.png)[^\]]*\]\]\s*\|?\s*(?:<span>)?\[\[([^\]|]+)\]\]", row)
        if not m:
            continue
        image, name = m.group(1).strip(), m.group(2).strip()
        buffs = [clean(l).lstrip("* ").strip() for l in row.splitlines()
                 if l.strip().startswith("*")]
        fam = re.search(r"\|\s*(Satisfied|Refreshed|Energised|\w+)\s*$", row.strip())
        items.append({
            "name": name, "wiki_page": name, "id": None, "type": "food",
            "slot": None, "subtype": None, "set": None, "tier": None,
            "rarity": None, "level": None, "value": None, "tradeable": None,
            "stats": None, "buffs": [b for b in buffs if b] or None,
            "examine": None, "sources": ["Cooking"],
            "image": image, "template": "Food page table",
        })
    # foods have their own pages carrying an Ingredients block
    own_pages = fetch_wikitext([i["name"] for i in items])
    for i in items:
        page = own_pages.get(i["name"])
        i["recipes"] = extract_recipes(page, i["name"]) if page else None
    return items


FIRST_FILE_RE = re.compile(r"\[\[File:([^|\]]+\.(?:png|gif))", re.I)


def crawl_material_stubs(items):
    """Recipe ingredients that have a wiki page but no crawled infobox
    (Bag of Flour: prose-only page). Minimal material entries, recipes and
    sources included, bounded by what recipes actually reference."""
    have = {(i["name"] or "").lower() for i in items}
    have |= {i["wiki_page"].lower() for i in items if i.get("wiki_page")}
    wanted = set()
    for i in items:
        for r in (i.get("recipes") or []):
            for m in r["materials"]:
                n = m["name"]
                if n.lower() not in have and re.fullmatch(r"[A-Za-z][A-Za-z'\- ]+", n):
                    wanted.add(n)
    if not wanted:
        return []
    texts = fetch_wikitext(sorted(wanted))  # redirects resolve; keys = targets
    stubs, seen = [], set()
    for title, text in texts.items():
        if title.lower() in have or title in seen or BAD_TITLE.search(title):
            continue
        seen.add(title)
        if OLD_DATA_RE.search(text):
            continue
        m = FIRST_FILE_RE.search(text)
        recipes = extract_recipes(text, title)
        stubs.append({
            "name": title, "wiki_page": title, "id": None, "type": "material",
            "slot": None, "subtype": None, "set": None, "tier": None,
            "rarity": None, "level": None, "value": None, "tradeable": None,
            "stats": None, "examine": None,
            "image": m.group(1).strip() if m else None,
            "recipes": recipes,
            "sources": extract_sources(
                text, title, skip=("Creation", "Recipe") if recipes else ()),
            "template": "material stub (recipe ingredient)",
        })
    return stubs


def resolve_image_urls(filenames):
    """File name -> direct S3 URL via prop=imageinfo (Special:FilePath is WAF-blocked)."""
    urls = {}
    names = sorted(set(filenames))
    for i in range(0, len(names), 50):
        batch = names[i:i + 50]
        d = api_get({
            "action": "query",
            "titles": "|".join("File:" + n for n in batch),
            "prop": "imageinfo", "iiprop": "url",
        })
        for p in d["query"].get("pages", {}).values():
            if "imageinfo" in p:
                urls[p["title"][5:]] = p["imageinfo"][0]["url"]
        time.sleep(0.4)
    return urls


def main():
    print("Crawling infobox pages...")
    items = crawl_infobox_pages()
    print(f"  parsed {len(items)} infobox items")

    print("Crawling Template:Value/* ...")
    values = crawl_values()
    print(f"  {len(values)} gold values")

    print("Parsing Food page...")
    food = crawl_food()
    print(f"  {len(food)} food entries")

    seen = {i["name"].lower() for i in items}
    for f in food:
        if f["name"].lower() not in seen:
            items.append(f)

    print("Crawling material stub pages (recipe ingredients)...")
    stubs = crawl_material_stubs(items)
    print(f"  {len(stubs)} ingredient pages without a crawled infobox")
    items += stubs

    print("Resolving image URLs...")
    # many Seq pages omit image=; fall back to the wiki's filename
    # conventions ("Name.png", "Name Icon.png") and keep whichever exists
    cands = {}
    for i in items:
        c = []
        if i.get("image"):
            c.append(i["image"].replace("_", " "))
        elif i.get("name"):
            c += [i["name"] + ".png", i["name"] + " Icon.png"]
        cands[id(i)] = c
    img_urls = resolve_image_urls(n for c in cands.values() for n in c)
    print(f"  {len(img_urls)} files resolved")

    for i in items:
        if i["value"] is None and i["name"] in values:
            i["value"] = values[i["name"]]
        hit = next((n for n in cands[id(i)] if n in img_urls), None)
        i["icon_url"] = img_urls.get(hit) if hit else None
        if hit and not i.get("image"):
            i["image"] = hit
        i["url"] = "https://wiki.soulbound.game/" + urllib.parse.quote(
            i["wiki_page"].replace(" ", "_"))

    items.sort(key=lambda i: (i["type"], i["name"].lower()))
    out = {
        "_meta": {
            "source": "https://wiki.soulbound.game (MediaWiki API, read-only crawl)",
            "counts": {"total": len(items),
                       "with_id": sum(1 for i in items if i["id"]),
                       "with_value": sum(1 for i in items if i["value"] is not None),
                       "with_sources": sum(1 for i in items if i.get("sources")),
                       "with_rolls": sum(1 for i in items if i.get("rolls")),
                       "with_recipes": sum(1 for i in items if i.get("recipes"))},
            # legendary is the in-game orange (sampled from a live tooltip),
            # not the wiki module's gold #f9c22b
            "rarity_colors": {"common": "#808080", "uncommon": "#6cd820",
                              "rare": "#009ef3", "epic": "#a020f0",
                              "legendary": "#EC4D03"},
        },
        "items": items,
    }
    with open("wiki_items.json", "w", encoding="utf-8") as f:
        json.dump(out, f, indent=1, ensure_ascii=False)
    print(f"Wrote wiki_items.json: {len(items)} items, "
          f"{out['_meta']['counts']['with_id']} with internal id, "
          f"{out['_meta']['counts']['with_value']} with value")


if __name__ == "__main__":
    main()
