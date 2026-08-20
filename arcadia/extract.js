/* Extract the useful tables from Arcadia's vendored data.js -> arcadia.json.
   Run:  node arcadia/extract.js   (from the project root or anywhere)

   data.js declares top-level consts, which are lexical in a vm context rather
   than properties of the sandbox, so we append an export call to the source
   and let the file hand its own tables out.

   Output is UTF-8 without BOM (Node's default), which the pipeline requires. */
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const HERE = __dirname;
const src = fs.readFileSync(path.join(HERE, 'data.js'), 'utf8');

let grabbed = null;
const ctx = vm.createContext({ __grab: (o) => { grabbed = o; } });
vm.runInContext(src + `
;__grab({ ATTRS, SCALE, SCOPE_ALIAS, ABILITIES, ABIL_STATS, PROCS, NO_PROC,
  ITEM_DB, ITEM_NAMES, RELICS, HIDDEN_STATS, HIDDEN_WHY, WIKI_FX,
  STAT_ALIASES, ROLL_BOUNDS, OCR_WHITELIST, OCR_DIGIT_WHITELIST });
`, ctx, { filename: 'data.js' });

const A = grabbed;

// PROCS carries the human-readable description for each measured proc; the
// ITEM_DB fx only has the server ability id. Join on that id, disambiguating
// by item display name where two items share an ability (62 clean + 3 shared).
const procsByAbility = {};
for (const p of A.PROCS) (procsByAbility[p.id] = procsByAbility[p.id] || []).push(p);
function procFor(fx, displayName) {
  const ps = procsByAbility[fx.a] || [];
  return ps.find((p) => p.name === displayName) || ps[0] || null;
}

// Their stat vocabulary is nearly ours; map the few that differ so merged data
// speaks one language. (Ours is canonical: merge_items.py STAT_ALIASES.)
const STAT_MAP = { health: 'max_health', duration: 'status_duration' };
const stat = (k) => STAT_MAP[k] || k;
const mapKeys = (o) => o && Object.fromEntries(
  Object.entries(o).map(([k, v]) => [stat(k), v]));

// per-item annotations, keyed by the shared id namespace
const items = {};
for (const [id, v] of Object.entries(A.ITEM_DB)) {
  items[id] = {
    name: A.ITEM_NAMES[id] || null,
    level: v.lvl ?? null,                  // = sum of primaries (their invariant)
    primaries: v.p && Object.keys(v.p).length ? v.p : null,
    secondaries: (v.sec || []).map(stat), // rollable pool
    base_sec: mapKeys(v.bs) || null,      // fixed base secondaries with values
    picks: v.pk || null,                  // rolled-secondary count per rarity 1-4
    rarities: v.r || null,                // rarity indexes observed (1..4)
    effect: v.fx ? (() => {               // legendary proc (rarity-4 copies only)
      const p = procFor(v.fx, A.ITEM_NAMES[id]);
      return {
        trigger: v.fx.t || null, ability_id: v.fx.a || null,
        scope: v.fx.s || null, chance: v.fx.c ?? null,
        desc: p ? p.effect : null,        // human description from PROCS
        buffs: p ? !!p.buffs : false,     // buff on you vs debuff on the enemy
      };
    })() : null,
    // prose, not a stat map ("+10% Trigger Ability Chance", "can roll ...")
    hidden: A.HIDDEN_STATS[id] || null,
    wiki_fx: A.WIKI_FX[id] || null,       // named effect, wiki-only, unmeasured
    drop: v.d ? { table: v.d[0], chance: v.d[1] } : null,
    src: v.src || 'measured',
  };
}

const out = {
  _meta: {
    source: 'Arcadia (github.com/rages4calm/arcadia), MIT, Carl Prewitt',
    snapshot: '2026-08-02',
    // their own warning, kept verbatim in spirit: proc chances and accessory
    // secondaries self-declared stale since the 2026-07-28 game patch
    stale_since: '2026-07-28',
    caveat: 'server-derived values (drop chances, proc chances) are not '
      + 'verifiable from normal play; cite as "Arcadia says", never as measured',
    counts: {
      items: Object.keys(items).length,
      abilities: A.ABILITIES.length,
      relic_pools: Object.keys(A.RELICS).length,
      procs: A.PROCS.length,
    },
  },
  abilities: A.ABILITIES,           // {id, name, type, by[3], tags}
  ability_stats: A.ABIL_STATS,      // {d: base damage per hit, cd: cooldown}
  scope_alias: A.SCOPE_ALIAS,
  attr_curves: A.ATTRS,             // their fits, for cross-checking ours only
  scale: A.SCALE,                   // armour itemisation {vit, off} per iLvl
  relics: A.RELICS,                 // per-ability pools {b: branches, s: standalones}
  hidden_why: A.HIDDEN_WHY,
  no_proc: A.NO_PROC,               // confirmed-blank patterns ("a blank can be trusted")
  // OCR support tables (added 2026-08-07 for the screenshot-import feature).
  // stat_aliases is their hand-tuned misread dictionary (tooltip text as OCR
  // garbles it -> stat key); irreplaceable, grown from real screenshots.
  // roll_bounds is per-stat min/max across their gear library - a sanity
  // cross-check only, our own roll pools are canonical where they exist.
  ocr: {
    stat_aliases: Object.fromEntries(
      Object.entries(A.STAT_ALIASES).map(([k, v]) => [k, stat(v)])),
    roll_bounds: mapKeys(A.ROLL_BOUNDS),
    whitelist: A.OCR_WHITELIST,
    digit_whitelist: A.OCR_DIGIT_WHITELIST,
  },
  items,
};

const dest = path.join(HERE, '..', 'arcadia.json');
fs.writeFileSync(dest, JSON.stringify(out, null, 1), 'utf8');
const c = out._meta.counts;
console.log(`arcadia.json: ${c.items} items, ${c.abilities} abilities, `
  + `${c.relic_pools} relic pools, ${c.procs} procs`);
