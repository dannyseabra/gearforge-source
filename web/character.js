/* Character sheet prototype ("Build my character").
   Delete this file + character.css to kill the feature; index.html's hooks are
   optional-chained and inert without it.

   Stat model: derived = base + sum(curve(primary_total - 1)) + flat gear lines,
   where curve is a saturation function a*x/(x+b) fitted through live-game
   tooltip samples from a naked lvl-34 character (all primaries = 1) wearing
   known gear. See CURVES below for the samples and derivations.
   NOTE: primaries also scale abilities in-game - out of scope here, future calculator. */

(function () {
  'use strict';

  // ---- model tables -------------------------------------------------------
  const PRIMARIES = ['power', 'precision', 'will', 'ferocity', 'vitality', 'focus'];

  // derived stat registry: label + naked lvl-34 baseline (advanced view screenshot)
  // order and baselines mirror the in-game advanced view 1:1
  // (character-sheet-advanced.png + character-sheet-advanced-2.png);
  // the tail after Explosive DMG holds stats we track that the in-game
  // list doesn't display (ethereal dmg / projectile speed / status
  // duration exist per gear stats and stat tooltips), then resistances
  // (the in-game tile row).
  const DERIVED = [
    ['max_hp', 'Max Health', 100, ''],
    ['dodge', 'Dodge', 0, '%'],
    ['cdr', 'Cooldown Reduction', 0, '%'],
    ['def', 'Defense', 0, '%'],
    ['csc', 'Critical Strike Chance', 2, '%'],
    ['csd', 'Critical Strike Damage', 150, '%'],
    ['speed', 'Movement Speed', 100, '%'],
    ['hhc', 'Heavy Hit Chance', 1, '%'],
    ['aoe_radius', 'AoE Radius', 0, ''],
    ['hhd', 'Heavy Hit Damage', 200, '%'],
    ['phys_pen', 'Physical Penetration', 0, '%'],
    ['knockback', 'Knockback', 0, ''],
    ['attack_speed', 'Attack Speed', 0, '%'],
    ['stun_res', 'Stun Resistance', 0, '%'],
    ['dot_potency', 'DoT Potency', 0, ''],
    ['hp_regen', 'Health Regeneration', 0, ''],
    ['fire_dmg', 'Fire DMG', 2, '%'],
    ['lightning_dmg', 'Lightning DMG', 1, '%'],
    ['dot_interval', 'DoT Interval', 0, ''],
    ['void_dmg', 'Void DMG', 2, '%'],
    ['cold_dmg', 'Cold DMG', 2, '%'],
    ['physical_dmg', 'Physical DMG', 2, '%'],
    ['healing_power', 'Healing Power', 2, '%'],
    ['shield_power', 'Shield Power', 2, '%'],
    ['explosive_dmg', 'Explosive DMG', 0, '%'],
    ['ethereal_dmg', 'Ethereal DMG', 0, '%'],
    ['projectile_speed', 'Projectile Speed', 0, ''],
    ['status_duration', 'Status Duration', 0, ''],
    ['knockback_mod', 'Knockback Modifier', 0, ''],
    ['res_physical', 'Resistance Physical', 0, '%'],
    ['res_fire', 'Resistance Fire', 0, '%'],
    ['res_cold', 'Resistance Cold', 0, '%'],
    ['res_lightning', 'Resistance Lightning', 0, '%'],
    ['res_void', 'Resistance Void', 0, '%'],
    ['res_ethereal', 'Resistance Ethereal', 0, '%'],
  ];

  // Contributions scale on x = (total - 1): the base point contributes nothing
  // (vitality 15 -> +14.00 Max HP, 30 -> +29.00, exactly +1/pt above base).
  //
  // Family (established 2026-08-02 from high-total tooltip captures at
  // 78/40/34/10):  f(x) = a*x/(x+b) + s*x  - saturation plus a linear tail.
  // Every stat with 3+ samples fits it exactly; pure saturation (s = 0) was
  // the low-total special case. The game appears to FLOOR displayed values to
  // 2 dp rather than round (will/cdr total 10: model 4.9854, game 4.98).
  // Entries: {a, b[, s]}; plain number = linear per-point slope.
  // Two-sample stats keep s = 0 until a third sample pins the tail.
  const CURVES = {
    power: {
      res_physical: { a: 115.28, b: 255.0 },
      phys_pen: { a: 29.675, b: 39.47 },
      // power's tooltip "knockback" is a separate modifier stat, NOT the
      // panel's flat Knockback (naked baseline: KB 0 at power 8; live check
      // 2026-08-03: panel KB = gear flats exactly, danny's 77 vs our 124)
      knockback_mod: { a: 921.3, b: 700.9 },
    },
    precision: {
      csc: { a: 28.42, b: 194.0 },
      projectile_speed: { a: 0.56, b: 54.0 },
      attack_speed: { a: 10.23, b: 0.02737, s: 0.1961 },
    },
    will: {
      cdr: { a: 19.91, b: 27.12, s: 0.002748 },
      stun_res: { a: 29.87, b: 24.89, s: 0.001267 },
    },
    // ferocity -> HHD CONFIRMED 2026-08-02 (task #3): tooltip and wiki both say
    // heavy hit CHANCE, but live HHD moved by exactly ferocity's predicted
    // +0.07 while HHC was fully explained by focus + gear with no room left
    ferocity: {
      csd: { a: 17.612, b: 205.2 },
      hhd: { a: 9.80, b: 138.0 },
      dot_potency: 0.01,
    },
    vitality: {
      max_hp: 1.0,
      hp_regen: 0.01,
      res_physical: { a: 7.719, b: 4.314, s: 0.03208 },
      res_fire: { a: 7.719, b: 4.314, s: 0.03208 },
      res_cold: { a: 7.719, b: 4.314, s: 0.03208 },
      res_lightning: { a: 7.719, b: 4.314, s: 0.03208 },
      res_void: { a: 7.719, b: 4.314, s: 0.03208 },
      res_ethereal: { a: 7.719, b: 4.314, s: 0.03208 },
    },
    focus: {
      hhc: { a: 7.88, b: 0.6238, s: 0.1856 },
      status_duration: { a: 0.1926, b: 11.0, s: 0.002593 },
      aoe_radius: { a: 0.1574, b: 4.091, s: 0.002424 },
    },
  };

  function curveValue(c, x) {
    if (x <= 0) return 0;
    return typeof c === 'number' ? c * x
      : (c.a * x) / (x + c.b) + (c.s || 0) * x;
  }

  // gear stat key -> derived key (flat adds)
  const GEAR_TO_DERIVED = {
    critical_strike_chance: 'csc', critical_strike_damage: 'csd',
    cooldown_reduction: 'cdr', heavy_hit_chance: 'hhc',
    attack_speed: 'attack_speed', dodge_chance: 'dodge',
    max_health: 'max_hp', health_regen: 'hp_regen',
    dot_potency: 'dot_potency', aoe_radius: 'aoe_radius',
    knockback: 'knockback', movement_speed: 'speed',
    duration: 'status_duration', defense_rate: 'def',
    dot_interval: 'dot_interval',
    power_physical: 'physical_dmg', power_fire: 'fire_dmg',
    power_cold: 'cold_dmg', power_lightning: 'lightning_dmg',
    power_void: 'void_dmg', power_ethereal: 'ethereal_dmg',
    power_healing: 'healing_power', power_shielding: 'shield_power',
    power_explosive: 'explosive_dmg',
    resistance_physical: 'res_physical', resistance_fire: 'res_fire',
    resistance_cold: 'res_cold', resistance_lightning: 'res_lightning',
    resistance_void: 'res_void', resistance_ethereal: 'res_ethereal',
    resistance_stun: 'stun_res',
  };

  // 9 slots, mirroring the in-game gear grid; the modern game has no legs
  // gear slot (wiki slot list: Weapon/Head/Chest/Feet/Belt/Ring/Necklace/Back;
  // the only stat item with slot=legs is the legacy Starmesh Jeans)
  const SLOTS = [
    { key: 'weapon', label: 'Weapon', match: it => it.type === 'weapon' },
    { key: 'head', label: 'Head', match: it => it.type === 'gear' && it.slot === 'head' },
    { key: 'chest', label: 'Chest', match: it => it.type === 'gear' && it.slot === 'chest' },
    { key: 'feet', label: 'Feet', match: it => it.type === 'gear' && it.slot === 'feet' },
    { key: 'back', label: 'Back', match: it => it.type === 'gear' && it.slot === 'back' },
    { key: 'neck', label: 'Neck', match: it => it.type === 'gear' && it.slot === 'neck' },
    { key: 'ring1', label: 'Ring 1', match: it => it.type === 'gear' && it.slot === 'ring' },
    { key: 'ring2', label: 'Ring 2', match: it => it.type === 'gear' && it.slot === 'ring' },
    { key: 'belt', label: 'Belt', match: it => it.type === 'gear' && it.slot === 'belt' },
  ];

  // ---- state --------------------------------------------------------------
  // build[slotKey] = {name, rolls:[{stat, value}]} (rolls = simulated affix
  // picks for rollable items; old saves stored a bare name string - migrated)
  const byName = new Map(items.map(i => [i.name, i]).filter(([n]) => n));
  // Legacy-name aliases (2026-08-07 API rewire): base rarities were re-anchored
  // to the official API's, so names saved before then ("Abyssal Girdle (Epic)"
  // when epic is now the base, or the old "(Legendary) (T5)" suffix order) no
  // longer exist in the DB. Alias each old spelling onto today's entry so saved
  // builds and share links keep resolving. Never overwrites a live name.
  // Tierless aliases ("Emberline Belt (Epic)") can be claimed by several tiers
  // today; every such pre-rewire name belonged to the LOWEST-tier page
  // (verified against the pre-api-rewire DB, all 18 were the t5 item), so a
  // lower-tier tie-break reproduces the old mapping exactly. Aliases only fire
  // for names absent from today's DB, so this is a closed, historical set.
  const aliasCand = new Map();
  for (const it of items) {
    if (!it.name || !it.rarity) continue;
    const m = it.name.match(/^(.*?)( \(T\d+\))?( \((?:Common|Uncommon|Rare|Epic|Legendary)\))?$/);
    if (!m) continue;
    const stem = m[1], tier = m[2] || '', rar = m[3] || '';
    const rtag = rar || (' (' + it.rarity[0].toUpperCase() + it.rarity.slice(1) + ')');
    const cands = [stem + rtag + tier];
    if (tier) cands.push(stem + rtag);
    for (const a of cands) {
      if (a === it.name) continue;
      const held = aliasCand.get(a);
      if (!held || (it.tier != null && (held.tier == null || it.tier < held.tier))) {
        aliasCand.set(a, it);
      }
    }
  }
  for (const [a, it] of aliasCand) if (!byName.has(a)) byName.set(a, it);
  let build = {};
  try { build = JSON.parse(localStorage.getItem('sb_build') || '{}'); } catch (e) {}
  for (const k of Object.keys(build)) {
    if (typeof build[k] === 'string') build[k] = { name: build[k], rolls: [] };
    if (!build[k] || !byName.has(build[k].name) || !SLOTS.some(s => s.key === k)) {
      delete build[k];
      continue;
    }
    // drop saved rolls that no longer fit the item's roll table (data refresh)
    const roll = (byName.get(build[k].name) || {}).roll;
    build[k].rolls = (build[k].rolls || []).filter(r =>
      r && roll && roll.affixes.some(a => a.stat === r.stat)).slice(0, roll ? roll.picks : 0);
  }

  // Affixes ticked on an item that is not equipped yet. Kept out of `build` so
  // an abandoned experiment never reaches the stat totals, and kept out of the
  // DOM so it survives the grid re-rendering under you as you type.
  const pending = new Map();
  // Same idea for the legendary-effect tick: item names whose not-yet-equipped
  // copy is marked as having its effect. A Set because the value is a boolean.
  const pendingFx = new Set();

  let open = false;
  let tab = 'build';
  try { tab = localStorage.getItem('sb_tab') || 'build'; } catch (e) {}

  // ---- abilities (task #4) ------------------------------------------------
  // Scaling attributions come from Arcadia's hand-authored table: each ability
  // scales with exactly 3 of the 5 offensive attributes, Vitality with none.
  // Not yet verified against the in-game ability panel - the UI says so.
  //
  // Loadout model: THREE chosen ability slots plus the attack your equipped
  // weapon grants. The attack is not a pick - it cannot be swapped out for an
  // ability - so a loadout is four damage sources but only three choices.
  const ABIL_SLOTS = 3;
  const isAtkId = id => typeof id === 'string' && id.endsWith('_weapon');
  // Every ability list from outside this module (storage, share link, backup)
  // comes through here: older saves kept the weapon attack as an ordinary pick
  // and allowed four of them, so attacks drop out and the rest clamps.
  function canonAbils(list) {
    const arr = Array.isArray(list) ? list : [];
    return [...new Set(arr.filter(id => typeof id === 'string' && !isAtkId(id)))]
      .slice(0, ABIL_SLOTS);
  }
  let ABIL = null;
  let chosenAbils = new Set();
  let abDrop = null; // which ability slot has its dropdown open ('a0'|'a1'|'a2')
  try {
    const saved = JSON.parse(localStorage.getItem('sb_abils') || '[]');
    const canon = canonAbils(saved);
    chosenAbils = new Set(canon);
    if (!Array.isArray(saved) || canon.length !== saved.length) saveAbils();
  } catch (e) {}
  fetch('arcadia.json')
    .then(r => (r.ok ? r.json() : null))
    .then(j => {
      if (!j || !j.abilities) return;
      ABIL = {
        list: j.abilities,
        stats: j.ability_stats || {},
        alias: j.scope_alias || {},
        byId: Object.fromEntries(j.abilities.map(a => [a.id, a])),
      };
      // prune ids that no longer exist after a data refresh
      for (const id of [...chosenAbils]) if (!ABIL.byId[id]) chosenAbils.delete(id);
      if (open) renderSheet();
      if (shared) renderShare(); // fill in the loadout row now names exist
    })
    .catch(() => {}); // no arcadia.json = no abilities section, planner still works

  function saveAbils() {
    localStorage.setItem('sb_abils', JSON.stringify([...chosenAbils]));
  }

  // Ability icons: wiki images where they exist (icons/abilities/, fetched by
  // download_ability_icons.py); weapon attacks have no wiki pages, so a
  // representative weapon item icon stands in. Missing files just render no
  // icon (onerror removes the img).
  const ABIL_ICON_FALLBACK = {
    melee_weapon: 'icons/Copper_Katana_icon.png',
    greatsword_weapon: 'icons/Basic_Claymore_icon.png',
    hammer_weapon: 'icons/Basic_Hammer_icon.png',
    staff_weapon: 'icons/Celestial_Staff_icon.png',
    // the wiki's Fortify page only has an mp4; the client's shield icon fits
    fortify: 'Sprites/sPlayerShieldIcon/sPlayerShieldIcon_0.png',
  };
  function abilIcon(id) {
    const src = ABIL_ICON_FALLBACK[id] || ('icons/abilities/' + id + '.png');
    return '<img class="abico" src="' + src + '" alt="" onerror="this.remove()">';
  }

  // equipped weapon subtype -> the attack type it swings with
  const WEAPON_ABIL = {
    Sword: 'melee_weapon', Greatsword: 'greatsword_weapon',
    Hammer: 'hammer_weapon', Staff: 'staff_weapon',
  };

  // the attack a weapon grants, or null (42 weapons have no recorded subtype)
  function attackOf(it) {
    const id = it && WEAPON_ABIL[it.subtype];
    return (id && ABIL && ABIL.byId[id]) || null;
  }

  // ---- shareable builds ---------------------------------------------------
  // #build=<base64url json>. Not written on every render like the filter
  // params: it is long, and it would swamp a link you meant to be about a
  // search. "Copy build link" mints it on demand instead.
  function encodeBuild() {
    const o = {};
    for (const [k, v] of Object.entries(build)) {
      o[k] = { n: v.name, r: (v.rolls || []).map(x => [x.stat, x.value]) };
      // f: this copy has its legendary effect. Written only when true, so
      // links for builds without one stay the length they always were.
      if (v.fx) o[k].f = 1;
    }
    if (chosenAbils.size) o._a = [...chosenAbils];
    return btoa(unescape(encodeURIComponent(JSON.stringify(o))))
      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  // Roll lists from any untrusted source (share links, build suggestions)
  // pass through here: unknown affixes drop, values clamp to the pool range,
  // length clamps to the item's picks.
  function clampRolls(it, list) {
    return (list || []).map(({ stat, value }) => {
      const a = it.roll && it.roll.affixes.find(x => x.stat === stat);
      return a ? { stat, value: Math.min(a.max, Math.max(a.min, +value || a.min)) } : null;
    }).filter(Boolean).slice(0, it.roll ? it.roll.picks : 0);
  }

  // Everything in the link is re-validated against the current data: an item
  // that has since been renamed drops out, and a value outside its range is
  // clamped rather than trusted. Pure: touches no state, so a link can be
  // previewed (share view) without committing it to the local build.
  function decodeBuild(s) {
    try {
      const o = JSON.parse(decodeURIComponent(escape(
        atob(s.replace(/-/g, '+').replace(/_/g, '/')))));
      const slots = {};
      let abils = [];
      for (const [k, v] of Object.entries(o)) {
        if (k === '_a') {
          // shared ability picks; validated against ABIL at render time, since
          // arcadia.json may still be in flight when a link is opened. Links
          // minted before the loadout model was corrected carry the weapon
          // attack in here; canonAbils drops it, the weapon slot supplies it.
          if (Array.isArray(v)) abils = canonAbils(v);
          continue;
        }
        const it = v && byName.get(v.n);
        if (!it || !SLOTS.some(s2 => s2.key === k)) continue;
        const rolls = clampRolls(it,
          (v.r || []).map(([stat, value]) => ({ stat, value })));
        // re-validated like everything else: a link cannot claim an effect on
        // an item that has none to have
        slots[k] = { name: it.name, rolls, fx: !!v.f && hasLegendaryFx(it) };
      }
      return { slots, abils };
    } catch (e) { return null; }
  }

  // INITIAL_HASH, not location.hash: index.html has already rendered once and
  // rewritten the address bar to just its filter params by the time we run
  // One-slot backup so neither Clear build nor opening someone's link can
  // destroy a build irreversibly (UX audit #2). Restore swaps current and
  // backup, so it also un-restores.
  function stashBackup() {
    if (!Object.keys(build).length && !chosenAbils.size) return;
    try {
      localStorage.setItem('sb_backup',
        JSON.stringify({ b: build, a: [...chosenAbils] }));
    } catch (e) {}
  }
  function readBackup() {
    try { return JSON.parse(localStorage.getItem('sb_backup') || 'null'); }
    catch (e) { return null; }
  }

  // A #build= link no longer imports on sight: it lands on the read-only
  // share view (renderShare, end of file) and only touches the local build
  // if the viewer clicks "Open in planner".
  const sharedRaw = new URLSearchParams(INITIAL_HASH).get('build');
  let shared = sharedRaw ? decodeBuild(sharedRaw) : null;
  if (shared && !Object.keys(shared.slots).length) shared = null;

  function itemAt(slotKey) {
    const e = build[slotKey];
    return e ? byName.get(e.name) : undefined;
  }

  const panel = document.getElementById('charsheet');
  const btn = document.getElementById('buildBtn');

  function save() { localStorage.setItem('sb_build', JSON.stringify(build)); }

  function equippedItems() {
    return Object.values(build).map(e => byName.get(e.name)).filter(Boolean);
  }

  // ---- maths --------------------------------------------------------------
  function compute(b = build) {
    const prim = Object.fromEntries(PRIMARIES.map(p => [p, 1]));
    const flat = {};
    const unmapped = {}; // gear stat keys the model has no home for (skips *_req gates)
    const addStat = (k, v) => {
      if (PRIMARIES.includes(k)) prim[k] += v;
      else if (GEAR_TO_DERIVED[k]) flat[GEAR_TO_DERIVED[k]] = (flat[GEAR_TO_DERIVED[k]] || 0) + v;
      else if (!k.endsWith('_req')) unmapped[k] = (unmapped[k] || 0) + v;
    };
    for (const e of Object.values(b)) {
      const it = byName.get(e.name);
      if (!it) continue;
      for (const [k, v] of Object.entries(it.stats || {})) addStat(k, v);
      for (const r of e.rolls || []) {
        if (r.stat && typeof r.value === 'number') addStat(r.stat, r.value);
      }
    }
    const derived = {};
    for (const [key, , base] of DERIVED) {
      let v = base + (flat[key] || 0);
      for (const p of PRIMARIES) {
        if (CURVES[p][key] !== undefined) v += curveValue(CURVES[p][key], prim[p] - 1);
      }
      if (key === 'cdr') v = Math.min(v, 40); // wiki: CDR capped at 40%
      // HHC cap 25%: danny's cleaver build (raw model ~38.6) read exactly
      // 25.00 in game while a ~21-raw build matched 1:1 (2026-08-03/04).
      // Additive stacking holds below the cap. Confirm via: unequip any HHC
      // piece while over cap - the panel should not move.
      if (key === 'hhc') v = Math.min(v, 25);
      derived[key] = v;
    }
    return { prim, derived, unmapped };
  }

  // ---- builder intelligence (approach ported from Arcadia, run on OUR curves)
  function hasPrim(prim) { return PRIMARIES.some(p => prim[p] > 1); }

  // What you actually run: the three picks plus the attack your weapon grants.
  // Everything downstream (coverage, priority, gear budget, verdicts) counts
  // four damage sources, not three.
  function loadout() {
    if (!ABIL) return [];
    const atk = attackOf(itemAt('weapon'));
    return (atk ? [atk] : [])
      .concat([...chosenAbils].map(id => ABIL.byId[id]).filter(Boolean));
  }

  function coverageOf() {
    const c = {};
    for (const a of loadout()) {
      for (const p of a.by) c[p] = (c[p] || 0) + 1;
    }
    return c;
  }

  function synergy(a, prim) { return a.by.reduce((n, k) => n + prim[k], 0); }

  // How far along the diminishing-returns curves an attribute is: 0 = every
  // point still cheap, 1 = capped. Mean of x/(x+b) over its saturating curves;
  // linear contributions never saturate and are excluded.
  function saturationOf(p, x) {
    const cs = Object.values(CURVES[p]).filter(c => typeof c === 'object');
    if (!cs.length || x <= 0) return null;
    return cs.reduce((n, c) => n + x / (x + c.b), 0) / cs.length;
  }

  const DLABEL = Object.fromEntries(DERIVED.map(d => [d[0], { label: d[1], unit: d[3] }]));

  // What ONE MORE point gives, per derived stat. Discrete f(x+1)-f(x), not the
  // derivative: attack speed's fitted b is ~0.03, so the derivative at x=0 is
  // a/b = 374%/pt - mathematically true of the curve for an infinitesimal
  // step, nonsense for the whole point a player actually adds (~10%).
  function marginalLines(p, x) {
    const out = [];
    for (const [k, c] of Object.entries(CURVES[p])) {
      const d = DLABEL[k] || { label: k, unit: '' };
      const m = curveValue(c, x + 1) - curveValue(c, x);
      const r = m >= 0.1 ? Math.round(m * 100) / 100 : +m.toPrecision(2);
      out.push('+' + r + (d.unit || '') + '/pt ' + d.label);
    }
    return out;
  }

  // does a legendary effect's scope apply to an ability? id, tag or element
  function scopeMatch(scope, a) {
    const t = ((ABIL && ABIL.alias[scope]) || scope).toLowerCase();
    return a.id === t || (a.tags || []).includes(t) ||
      (a.type || '').toLowerCase() === t;
  }

  // primary-attribute totals of an item: base stats plus any (pending or
  // committed) primary rolls
  function primOf(stats, rolls) {
    const t = {};
    for (const p of PRIMARIES) t[p] = 0;
    if (stats) for (const [k, v] of Object.entries(stats)) {
      if (PRIMARIES.includes(k) && typeof v === 'number') t[k] += v;
    }
    for (const r of rolls || []) {
      if (r && PRIMARIES.includes(r.stat) && typeof r.value === 'number') t[r.stat] += r.value;
    }
    return t;
  }

  // Compare-with-verdict (the last Arcadia port): candidate card vs whatever
  // sits in the slot it would take. Verdict first, working underneath - people
  // want to be told yes or no, the numbers are the receipt.
  function compareHtml(cand, curIt, target) {
    const candP = primOf(cand.stats, pending.get(cand.name));
    const curP = primOf(curIt.stats, (build[target.key] || {}).rolls);
    // Each side is scored with the loadout it would actually run: on the weapon
    // slot the candidate brings its own attack, so the row compares one attack
    // against the other rather than pretending the swap changes nothing.
    const picks = ABIL ? [...chosenAbils].map(id => ABIL.byId[id]).filter(Boolean) : [];
    const wSlot = target.key === 'weapon';
    const curAtk = wSlot ? attackOf(curIt) : attackOf(itemAt('weapon'));
    const candAtk = wSlot ? attackOf(cand) : curAtk;
    const rows = picks.map(a => ({ cur: a, cand: a }));
    if (curAtk || candAtk) rows.push({ cur: curAtk, cand: candAtk });
    let inner;
    if (!rows.length) {
      // no loadout at all = no notion of "usable", fall back to raw points
      const d = PRIMARIES.reduce((n, p) => n + candP[p] - curP[p], 0);
      const dv = candP.vitality - curP.vitality;
      const doff = d - dv;
      inner = '<span class="' + (d > 0 ? 'up' : d < 0 ? 'dn' : 'ev') + '">' +
        (d > 0 ? '+' : '') + d + ' attribute pts</span> <span class="sub">(' +
        (doff > 0 ? '+' : '') + doff + ' offensive, ' + (dv > 0 ? '+' : '') + dv +
        ' Vitality &middot; pick abilities for a proper verdict)</span>';
    } else {
      const usable = (a, p) => (a ? a.by.reduce((n, k) => n + p[k], 0) : 0);
      const deltas = rows.map(r => usable(r.cand, candP) - usable(r.cur, curP));
      const net = deltas.reduce((n, x) => n + x, 0);
      const worse = deltas.filter(x => x < 0).length;
      const better = deltas.filter(x => x > 0).length;
      let cls, msg;
      if (net > 0 && !worse) { cls = 'up'; msg = 'Upgrade: +' + net + ' usable pts, every ability gains or holds'; }
      else if (net > 0) { cls = 'mix'; msg = 'Net +' + net + ' usable pts, but ' + worse + ' abilit' + (worse === 1 ? 'y loses' : 'ies lose'); }
      else if (net < 0 && !better) { cls = 'dn'; msg = 'Downgrade: ' + net + ' usable pts, nothing gains'; }
      else if (net < 0) { cls = 'mix'; msg = 'Net ' + net + ' usable pts: ' + better + ' gain, ' + worse + ' lose'; }
      else { cls = 'ev'; msg = 'Even on usable pts - judge it on secondaries and effects'; }
      inner = '<span class="' + cls + '">' + msg + '</span>';
    }
    return '<div class="tt-vs" data-tip="Usable pts = attribute points your loadout scales with, ' +
      'your three abilities plus the attack your weapon grants. Compares this item’s base ' +
      '(plus any rolls ticked above) against what is equipped, rolls included. ' +
      'Secondaries and legendary effects are not counted.">' +
      'vs ' + target.label + ' (' + curIt.name + '): ' + inner + '</div>';
  }

  // ---- Builds tab (suggestion engine) --------------------------------------
  // The reverse of Advice: enumerate ability combos, score them on what the
  // data can actually say (attribute concentration realised as gear points,
  // damage-type focus, proc-legendary support, per-hit weight - never DPS),
  // then pick gear for all nine slots at three ambition tiers. A shortlist,
  // not a verdict; every component traces to a data field we hold.

  // attack id -> the weapon subtype that swings it (inverse of WEAPON_ABIL)
  const ATK_SUBTYPE = { melee_weapon: 'Sword', greatsword_weapon: 'Greatsword',
                        hammer_weapon: 'Hammer', staff_weapon: 'Staff' };

  // session caches only: the DB is static per page load and neither the
  // equipped build nor chosenAbils enter this maths, so nothing invalidates
  const BLD = {
    mode: 'auto', arch: null, locks: [], lockDrop: null,
    tierBy: new Map(), gp: new Map(), sugg: new Map(), gear: new Map(),
    slotItems: null, procs: null, weak: null,
  };

  const ARCHES = {
    crit: { label: 'Crit',
      pass: c => (c.precision || 0) >= 2 && (c.ferocity || 0) >= 2,
      extra: ['critical_strike_chance', 'critical_strike_damage'],
      note: 'Combos where at least 2 abilities scale with Precision (feeds CSC) and 2 with Ferocity (feeds CSD)' },
    heavy: { label: 'Heavy hit',
      pass: c => (c.focus || 0) >= 2 && (c.ferocity || 0) >= 2,
      extra: ['heavy_hit_chance'],
      note: 'Focus feeds HHC (the game caps it at 25%), Ferocity feeds Heavy Hit Damage' },
    elem: { label: 'Elemental',
      pass: (c, members) => {
        const n = {};
        for (const m of members) if (['FIRE', 'COLD', 'LIGHTNING', 'VOID'].includes(m.type)) n[m.type] = (n[m.type] || 0) + 1;
        return Object.values(n).some(x => x >= 2);
      },
      extra: [], weights: { gp: .35, tf: .35, pr: .20, dh: .10 },
      note: 'At least 2 abilities sharing one element, so one elemental damage line on gear feeds both' },
    dot: { label: 'DoT gear',
      pass: c => (c.ferocity || 0) >= 3,
      extra: ['dot_potency', 'duration'],
      note: 'Ferocity is the only attribute feeding DoT Potency in our curves',
      caveat: 'No ability in our data carries a DoT tag - this archetype chases the gear stats only.' },
    surv: { label: 'Survivor', support: true, vitW: 1,
      extra: ['max_health', 'health_regen', 'defense_rate', 'resistance_physical',
        'resistance_fire', 'resistance_cold', 'resistance_lightning',
        'resistance_void', 'resistance_ethereal'],
      note: 'Reserves one slot for Fortify or Healing Pulse; Vitality counts toward gear potential' },
  };

  const BTIERS = {
    starter: { label: 'Starter',
      bands: [['common', 'uncommon', 'rare'], ['epic'], ['legendary']],
      obtainable: true, rollAt: a => a.min },
    endgame: { label: 'Endgame',
      bands: [['rare', 'epic'], ['legendary'], ['common', 'uncommon']],
      rollAt: a => +((a.min + a.max) / 2).toFixed(2) },
    aspirational: { label: 'Aspirational',
      bands: [['legendary'], ['epic'], ['rare', 'uncommon', 'common']],
      rollAt: a => a.max, procs: true },
  };

  function covVec(ids) {
    const c = {};
    for (const id of ids) {
      const a = ABIL.byId[id];
      if (a) for (const p of a.by) c[p] = (c[p] || 0) + 1;
    }
    return c;
  }

  // same weak-ability rule the match ranking uses (d far below the median)
  function weakSet() {
    if (BLD.weak) return BLD.weak;
    const ds = ABIL.list.map(a => (ABIL.stats[a.id] || {}).d)
      .filter(d => d != null).sort((a, b) => a - b);
    const median = ds[Math.floor(ds.length / 2)] || 0;
    BLD.weak = new Set(ABIL.list.filter(a => {
      const d = (ABIL.stats[a.id] || {}).d;
      return d != null && median && d < median * 0.25;
    }).map(a => a.id));
    return BLD.weak;
  }

  // per-slot candidate pools: named, rarity-tagged, modern-stat items only
  function slotCands(key) {
    if (!BLD.slotItems) {
      BLD.slotItems = {};
      for (const s of SLOTS) {
        BLD.slotItems[s.key] = items.filter(it =>
          it.name && it.rarity && !it.legacy_stats && s.match(it));
      }
    }
    return BLD.slotItems[key];
  }

  function procList() {
    if (!BLD.procs) {
      BLD.procs = items.filter(it => it.rarity === 'legendary' && it.arcadia &&
        it.arcadia.effect && it.arcadia.effect.buffs);
    }
    return BLD.procs;
  }

  // attribute concentration scored by its consequence: the best usable
  // attribute points the four primary-bearing slots can supply this coverage
  function gearPotential(cov, subtype, vitW) {
    const key = subtype + '|' + vitW + '|' + PRIMARIES.map(p => cov[p] || 0).join('');
    if (BLD.gp.has(key)) return BLD.gp.get(key);
    let total = 0;
    for (const sk of ['weapon', 'head', 'chest', 'feet']) {
      let best = 0;
      for (const it of slotCands(sk)) {
        if (sk === 'weapon' && it.subtype !== subtype) continue;
        if (!it.stats) continue;
        let u = 0;
        for (const p of PRIMARIES) {
          const w = p === 'vitality' ? vitW : (cov[p] || 0);
          if (w && typeof it.stats[p] === 'number') u += it.stats[p] * w;
        }
        if (u > best) best = u;
      }
      total += best;
    }
    BLD.gp.set(key, total);
    return total;
  }

  function eachChoose(arr, k, fn, start, acc) {
    start = start || 0; acc = acc || [];
    if (acc.length === k) { fn(acc.slice()); return; }
    for (let i = start; i <= arr.length - (k - acc.length); i++) {
      acc.push(arr[i]);
      eachChoose(arr, k, fn, i + 1, acc);
      acc.pop();
    }
  }

  function enumSuggestions() {
    const arch = BLD.arch ? ARCHES[BLD.arch] : null;
    const locks = BLD.mode === 'lock' ? BLD.locks.filter(id => ABIL.byId[id]) : [];
    const memoKey = BLD.mode + '|' + (BLD.arch || '') + '|' + locks.slice().sort().join(',');
    if (BLD.sugg.has(memoKey)) return BLD.sugg.get(memoKey);

    const weak = weakSet();
    // auto pool: damaging, not weak; locks may bring anything in on purpose
    const pool = ABIL.list.filter(a => !isAtkId(a.id) &&
      !(a.tags || []).includes('non_damaging') && !weak.has(a.id));
    const lockedAtk = locks.find(isAtkId) || null;
    const lockedOther = locks.filter(id => !isAtkId(id)).slice(0, ABIL_SLOTS);
    const lockedSupport = lockedOther.some(id =>
      (ABIL.byId[id].tags || []).includes('non_damaging'));
    const supports = arch && arch.support && !lockedSupport
      ? ['fortify', 'healing_pulse'].filter(id => ABIL.byId[id]) : null;

    const combos = [];
    const atkList = lockedAtk ? [lockedAtk]
      : ABIL.list.filter(a => isAtkId(a.id)).map(a => a.id);
    for (const atk of atkList) {
      const bases = supports ? supports.map(s => lockedOther.concat(s))
        : [lockedOther];
      for (const fixed of bases) {
        const fill = pool.filter(a => !fixed.includes(a.id));
        eachChoose(fill, Math.max(0, ABIL_SLOTS - fixed.length), chosen => {
          combos.push([atk].concat(fixed, chosen.map(a => a.id)));
        });
      }
    }

    const rows = [];
    for (const ids of combos) {
      const members = ids.map(id => ABIL.byId[id]).filter(Boolean);
      if (members.length !== ids.length) continue;
      const cov = covVec(ids);
      if (arch && arch.pass && !arch.pass(cov, members)) continue;
      const typeCounts = {};
      for (const m of members) typeCounts[m.type] = (typeCounts[m.type] || 0) + 1;
      const procs = procList().filter(it => it.arcadia.effect.scope &&
        members.some(a => scopeMatch(it.arcadia.effect.scope, a)));
      rows.push({
        ids, members, cov, procs,
        gp: gearPotential(cov, ATK_SUBTYPE[ids[0]], arch && arch.vitW ? 1 : 0),
        tf: Math.max.apply(null, Object.values(typeCounts)) / members.length,
        pr: procs.length,
        dh: members.reduce((n, a) => n + ((a.tags || []).includes('non_damaging')
          ? 0 : ((ABIL.stats[a.id] || {}).d || 0)), 0),
      });
    }
    const mx = k => Math.max.apply(null, rows.map(r => r[k]).concat(0)) || 1;
    const mg = mx('gp'), mp = mx('pr'), md = mx('dh');
    const W = (arch && arch.weights) || { gp: .45, tf: .20, pr: .20, dh: .15 };
    for (const r of rows) {
      r.comps = { gp: r.gp / mg, tf: r.tf, pr: r.pr / mp, dh: r.dh / md };
      r.score = Math.round(100 * (W.gp * r.comps.gp + W.tf * r.comps.tf +
        W.pr * r.comps.pr + W.dh * r.comps.dh));
      r.w = W;
    }
    rows.sort((a, b) => b.score - a.score ||
      a.ids.join().localeCompare(b.ids.join()));
    // diversity: near-duplicates (3 of 4 shared members) add nothing
    const out = [];
    for (const r of rows) {
      if (out.length >= 5) break;
      if (!out.some(t => r.ids.filter(id => t.ids.includes(id)).length >= 3)) {
        r.key = r.ids.join('+');
        out.push(r);
      }
    }
    BLD.sugg.set(memoKey, out);
    return out;
  }

  // gear stat keys worth chasing for this combo: every rule cites data
  function matchStats(members, cov, arch) {
    const M = new Set(['cooldown_reduction', 'attack_speed']);
    for (const a of members) {
      const k = 'power_' + (a.type || '').toLowerCase();
      if (GEAR_TO_DERIVED[k]) M.add(k);
    }
    if (cov.precision) M.add('critical_strike_chance');
    if (cov.ferocity) { M.add('critical_strike_damage'); M.add('dot_potency'); }
    if (cov.focus) { M.add('heavy_hit_chance'); M.add('duration'); M.add('aoe_radius'); }
    for (const k of (arch && arch.extra) || []) M.add(k);
    return M;
  }

  // suggested picks from an item's pool: covered primaries first, then
  // matched secondaries; junk is never suggested - short lists stay short
  function suggestRolls(it, cov, M, tier) {
    if (!it.roll) return [];
    const t = BTIERS[tier];
    return it.roll.affixes
      .map(a => ({ a, pri: PRIMARIES.includes(a.stat) ? (cov[a.stat] || 0) : 0,
                   sec: M.has(a.stat) }))
      .filter(x => x.pri > 0 || x.sec)
      .sort((x, y) => (y.pri - x.pri) || ((y.sec ? 1 : 0) - (x.sec ? 1 : 0)))
      .slice(0, it.roll.picks)
      .map(x => ({ stat: x.a.stat, value: t.rollAt(x.a) }));
  }

  const BASE_NAME_RE = /\s*\((?:Uncommon|Rare|Epic|Legendary)\)$/;

  function pickGear(r, tier) {
    const archKey = BLD.arch || '';
    const memoKey = r.key + '|' + tier + '|' + archKey;
    if (BLD.gear.has(memoKey)) return BLD.gear.get(memoKey);
    const arch = archKey ? ARCHES[archKey] : null;
    const t = BTIERS[tier];
    const M = matchStats(r.members, r.cov, arch);
    const vitW = arch && arch.vitW ? 1 : 0;
    const notes = [];

    function candsFor(slotKey, label) {
      let base = slotCands(slotKey);
      if (slotKey === 'weapon') {
        base = base.filter(it => it.subtype === ATK_SUBTYPE[r.ids[0]]);
      }
      for (let i = 0; i < t.bands.length; i++) {
        let c = base.filter(it => t.bands[i].includes(it.rarity));
        if (t.obtainable) {
          // starter means you can actually go and get it
          const ob = c.filter(it => (it.sources || []).length || (it.recipes || []).length);
          if (ob.length) c = ob;
        }
        if (c.length) {
          if (i > 0) notes.push('no ' + t.bands[0].join('/') + ' exists for ' +
            label + ' - best ' + t.bands[i].join('/') + ' shown');
          return c;
        }
      }
      return [];
    }

    // two regimes, one formula: weapon/head/chest/feet are decided by usable
    // attribute points (B); jewellery has no primaries, so matched secondary
    // lines (normalised per stat across the slot) and procs decide
    function scoreSlot(slotKey, label) {
      const maxOf = {};
      const rows = candsFor(slotKey, label).map(it => {
        const rolls = suggestRolls(it, r.cov, M, tier);
        const line = {};
        if (it.stats) for (const [k, v] of Object.entries(it.stats)) {
          if (M.has(k) && typeof v === 'number') line[k] = (line[k] || 0) + v;
        }
        for (const x of rolls) if (M.has(x.stat)) line[x.stat] = (line[x.stat] || 0) + x.value;
        for (const [k, v] of Object.entries(line)) maxOf[k] = Math.max(maxOf[k] || 0, v);
        let B = 0, lvl = 0;
        if (it.stats) for (const p of PRIMARIES) {
          const v = it.stats[p];
          if (typeof v === 'number') {
            lvl += v;
            B += v * (p === 'vitality' ? vitW : (r.cov[p] || 0));
          }
        }
        for (const x of rolls) {
          if (PRIMARIES.includes(x.stat)) {
            B += x.value * (x.stat === 'vitality' ? vitW : (r.cov[x.stat] || 0));
          }
        }
        let P = 0, procNote = null;
        const fx = t.procs && it.rarity === 'legendary' && it.arcadia && it.arcadia.effect;
        if (fx && fx.buffs) {
          if (fx.scope && r.members.some(a => scopeMatch(fx.scope, a))) {
            P = 3; procNote = 'proc buffs [' + fx.scope + ']';
          } else if (!fx.scope) {
            P = 1.5; procNote = 'universal proc';
          }
        }
        return { it, rolls, line, B, lvl, P, procNote };
      });
      for (const row of rows) {
        row.T = row.B + row.P + Object.entries(row.line)
          .reduce((n, kv) => n + kv[1] / (maxOf[kv[0]] || 1), 0);
      }
      rows.sort((x, y) => y.T - x.T || y.lvl - x.lvl ||
        x.it.name.localeCompare(y.it.name));
      return rows;
    }

    const out = {};
    for (const s of SLOTS) {
      if (s.key === 'ring2') continue; // picked together with ring1
      const rows = scoreSlot(s.key, s.label);
      if (s.key === 'ring1') {
        if (rows[0]) {
          out.ring1 = rows[0];
          const first = rows[0].it.name.replace(BASE_NAME_RE, '');
          const second = rows.find(x =>
            x.it.name.replace(BASE_NAME_RE, '') !== first);
          if (second) out.ring2 = second;
        }
      } else if (rows[0]) {
        out[s.key] = rows[0];
      }
    }
    const res = { slots: out, notes: [...new Set(notes)] };
    BLD.gear.set(memoKey, res);
    return res;
  }

  function applySuggestion(key, tier) {
    const r = enumSuggestions().find(x => x.key === key);
    if (!r) return;
    const g = pickGear(r, tier);
    stashBackup(); // same invariant as Clear build and link imports
    build = {};
    for (const [sk, row] of Object.entries(g.slots)) {
      // no fx: a suggestion is gear you do not own yet, so its legendaries
      // start unticked even though the Aspirational tier scored them with a
      // proc. Tick it on the card once a real copy turns out to have one.
      build[sk] = { name: row.it.name, rolls: clampRolls(row.it, row.rolls) };
    }
    // the combo's attack is not stored: the suggested weapon is of that
    // subtype, so equipping it is what grants the attack
    chosenAbils = new Set(canonAbils(r.ids));
    save(); saveAbils();
    tab = 'build';
    try { localStorage.setItem('sb_tab', tab); } catch (e) {}
    renderSheet();
    render();
    showToast('Suggested build loaded · your previous build is under Restore previous', 4000);
  }

  function buildsHtml() {
    if (!ABIL) return '<div class="cs-empty">ability data (arcadia.json) failed to load</div>';
    const chip = (lbl, attrs, on, title) =>
      '<button type="button" class="pchip' + (on ? ' hot' : '') + '" ' + attrs +
      (title ? ' data-tip="' + title.replace(/"/g, '&quot;') + '"' : '') + '>' + lbl + '</button>';

    let h = '<div class="cs-abils first"><div class="hdr">Suggested builds' +
      '<span class="src" data-tip="Attribute scaling per Arcadia’s table, not yet verified against the in-game ability panel">per Arcadia, unverified</span></div>' +
      '<div class="adv-chips">' +
      chip('Auto', 'data-bmode="auto"', BLD.mode === 'auto', 'Enumerate every damaging combo') +
      chip('Lock abilities', 'data-bmode="lock"', BLD.mode === 'lock', 'Pick 1-2 abilities you want; the rest is completed around them') +
      '</div><div class="adv-chips">' +
      chip('Any', 'data-barch=""', !BLD.arch) +
      Object.entries(ARCHES).map(([k, a]) =>
        chip(a.label, 'data-barch="' + k + '"', BLD.arch === k, a.note)).join('') +
      '</div>';
    if (BLD.mode === 'lock') {
      const lockBtn = i => {
        const a = BLD.locks[i] && ABIL.byId[BLD.locks[i]];
        return '<button type="button" class="abslot' + (BLD.lockDrop === i ? ' open' : '') +
          '" data-block="' + i + '" aria-expanded="' + (BLD.lockDrop === i) + '"' +
          ' data-tip="Lock an ability into every suggestion">' +
          (a ? abilIcon(a.id) + '<span class="lbl">' + a.name + '</span>'
             : '<span class="glyph">lock<br>ability</span>') + '</button>';
      };
      h += '<div class="abslots">' + lockBtn(0) + lockBtn(1);
      if (BLD.lockDrop != null) {
        const cur = BLD.locks[BLD.lockDrop] || null;
        const weak = weakSet();
        h += '<div class="abdrop">' +
          (cur ? '<button type="button" class="opt clear" data-blockpick="">Unlock this slot</button>' : '') +
          ABIL.list.map(a => {
            const taken = BLD.locks.includes(a.id) && a.id !== cur;
            return '<button type="button" class="opt' + (taken ? ' taken' : '') +
              (a.id === cur ? ' cur' : '') + '" data-blockpick="' + a.id + '"' +
              (taken ? ' disabled' : '') + '>' + abilIcon(a.id) +
              '<span class="nm">' + a.name + (weak.has(a.id) ? ' (weak)' : '') + '</span>' +
              '<span class="el">' + a.type + '</span></button>';
          }).join('') + '</div>';
      }
      h += '</div>';
    }
    const arch = BLD.arch ? ARCHES[BLD.arch] : null;
    if (arch && arch.caveat) h += '<div class="bld-note">' + arch.caveat + '</div>';
    h += '</div>';

    const suggs = enumSuggestions();
    if (!suggs.length) {
      return h + '<div class="cs-empty">no ability combo passes this filter - ' +
        'loosen the archetype or the locks</div>';
    }
    suggs.forEach((r, i) => {
      const tier = BLD.tierBy.get(r.key) || 'starter';
      const g = pickGear(r, tier);
      const pct = x => Math.round(x * 100) + '%';
      const compTitle = 'score components · gear potential ' + pct(r.comps.gp) +
        ' (weight ' + r.w.gp + ') · type focus ' + pct(r.comps.tf) + ' (' + r.w.tf +
        ') · proc support ' + pct(r.comps.pr) + ' (' + r.w.pr +
        ') · per-hit weight ' + pct(r.comps.dh) + ' (' + r.w.dh +
        ') - per-hit figures, not DPS';
      h += '<div class="bld-card">' +
        '<div class="rrow" style="--w:' + r.score + '%;--c:var(--tt-green)"' +
        ' data-tip="' + compTitle + '">' +
        '<span class="i">' + (i + 1) + '</span>' +
        r.members.map(a => abilIcon(a.id)).join('') +
        '<span class="nm">' + r.members.map(a => a.name).join(' · ') + '</span>' +
        '<span class="sc" style="color:var(--tt-green)">' + r.score + '</span></div>';
      const covTxt = PRIMARIES.filter(p => r.cov[p])
        .sort((a, b) => r.cov[b] - r.cov[a])
        .map(p => cap(p) + ' ×' + r.cov[p]).join(' · ');
      h += '<div class="bld-cov">feeds ' + covTxt +
        (r.pr ? ' · ' + r.pr + ' matching proc legendar' + (r.pr === 1 ? 'y' : 'ies') : '') +
        '</div>';
      h += '<div class="adv-chips">' + Object.entries(BTIERS).map(([k, bt]) =>
        chip(bt.label, 'data-btier="' + k + '" data-key="' + r.key + '"', tier === k)).join('') +
        '</div>';
      for (const s of SLOTS) {
        const row = g.slots[s.key];
        if (!row) {
          h += '<div class="brow"><span class="sl">' + s.label +
            '</span><span class="nm" style="color:#575c72">no candidate</span></div>';
          continue;
        }
        const rollTxt = row.rolls.map(x => statLabel(x.stat) + ' +' + fmtNum(x.value) +
          (isPercent(x.stat) ? '%' : '')).join(', ');
        h += '<div class="brow"><span class="sl">' + s.label + '</span>' +
          '<span class="nm" style="color:' + (RARITY_COLORS[row.it.rarity] || '#fff') +
          '" data-tip="' + row.it.name.replace(/"/g, '&quot;') + '">' + row.it.name + '</span>' +
          (row.procNote ? '<span class="pct" data-tip="legendary proc effect">' + row.procNote + '</span>' : '') +
          (rollTxt ? '<span class="v" data-tip="suggested rolls (' + BTIERS[tier].label.toLowerCase() +
            ' values from the item’s own pool)">' + rollTxt + '</span>' : '') +
          '</div>';
      }
      for (const n of g.notes) h += '<div class="bld-note">' + n + '</div>';
      h += '<button type="button" class="bld-apply" data-bapply="' + r.key +
        '" data-tier="' + tier + '">Load this build</button></div>';
    });
    h += '<div class="cs-explain">Scores are built only from Arcadia’s unverified ' +
      'scaling table, per-hit figures and the gear lines in our database - no DPS ' +
      'simulation, no invented mechanics. A shortlist, not a verdict. ' +
      'Proc support assumes the legendary arrives with its effect, and the effect is ' +
      'its own roll, so a real copy may drop without one: treat the Aspirational tier ' +
      'as the best case it is named for.</div>';
    return h;
  }

  // ---- rendering ----------------------------------------------------------
  function slotIcon(it) {
    const src = it.icon_local || it.icon_url;
    return src ? '<img src="' + src + '" alt="">' : '<span class="glyph">' + it.name + '</span>';
  }

  function renderSheet() {
    // planner mode is a body class: it slides the drawer in (character.css),
    // pads the content out of its way, and reveals the equip buttons and roll
    // tick-lists on the cards. Closed, the content is left in place so the
    // slide-out animation has something to show.
    document.body.classList.toggle('planner', open);
    btn.classList.toggle('open', open);
    btn.setAttribute('aria-pressed', String(open));
    if (!open) return;
    const { prim, derived, unmapped } = compute();

    // which slot the grid is currently filtered to (browse highlight)
    const browseKey = fSlot.value === 'weapon' ? 'weapon' : fSlot.value;
    let slots = '<div class="cs-slots">';
    for (const s of SLOTS) {
      const it = itemAt(s.key);
      const myFilter = s.key === 'weapon' ? 'weapon'
        : s.key.startsWith('ring') ? 'ring' : s.key;
      // div with button semantics, NOT a <button>: the unequip control nests
      // inside and nested buttons are invalid
      slots += '<div class="cs-slot' + (browseKey && myFilter === browseKey ? ' browse' : '') +
        '" data-slot="' + s.key + '" tabindex="0" role="button" aria-label="' +
        (it ? s.label + ': ' + it.name : 'Browse ' + s.label.toLowerCase() + ' items') +
        '" data-tip="' + (it ? it.name : 'Browse ' + s.label.toLowerCase() + ' items') + '">' +
        (it ? slotIcon(it) + '<button type="button" class="unequip" data-unequip="' + s.key +
              '" aria-label="Unequip ' + it.name + '">&times;</button>'
            : '<span class="glyph">' + s.label + '</span>') +
        '</div>';
    }
    slots += '</div>';

    // shared state for every tab: coverage (xN markers), the loadout you run
    // (picks + weapon attack), and whether any real gear is on (guards below
    // refuse to rank without it)
    const cov = coverageOf();
    const chosen = loadout();
    const chosenIds = new Set(chosen.map(a => a.id));
    const gotPrim = hasPrim(prim);

    let prims = '<div class="cs-primaries">';
    for (const p of PRIMARIES) {
      const delta = prim[p] - 1;
      prims += '<div class="row"><span>' + p.charAt(0).toUpperCase() + p.slice(1) +
        (cov[p] ? '<span class="cov" data-tip="feeds ' + cov[p] + ' of your ' + chosen.length +
          ' loadout slots">&times;' + cov[p] + '</span>' : '') +
        '</span><span><span class="val">' + prim[p] + '</span>' +
        (delta ? ' <span class="delta">(+' + delta + ')</span>' : '') + '</span></div>';
    }
    prims += '</div>';

    let der = '<div class="cs-derived">';
    for (const [key, label, , unit] of DERIVED) {
      const v = Math.round(derived[key] * 100) / 100;
      der += '<div class="row"><span>' + label + '</span><span class="val">' + v + unit + '</span></div>';
    }
    der += '</div>';

    let unm = '';
    const unmKeys = Object.keys(unmapped);
    if (unmKeys.length) {
      unm = '<div class="cs-unmapped"><div class="hdr">Not modelled</div>';
      for (const k of unmKeys.sort()) {
        const label = k.replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
        unm += '<div class="row"><span>' + label + '</span><span class="val">+' +
          (Math.round(unmapped[k] * 100) / 100) + '</span></div>';
      }
      unm += '</div>';
    }

    // ---- Abilities tab: loadout picker + match ranking -----------------------
    let abHtml = '';
    if (!ABIL) {
      abHtml = '<div class="cs-empty">ability data (arcadia.json) failed to load</div>';
    } else {
      // Slot semantics (game model): the first slot is the attack your equipped
      // weapon grants and is read-only - swapping weapons is the only way to
      // change it. The other three are yours to pick.
      const wIt = itemAt('weapon');
      const wAtk = attackOf(wIt);
      const wName = wIt ? wIt.name.replace(/"/g, '&quot;') : '';
      const otherIds = [...chosenAbils];
      const atkSlot = '<div class="abslot fixed" title="' +
        (wAtk ? 'Granted by ' + wName + ' - swap your weapon to change it'
              : wIt ? wName + ' has no recorded weapon type, so the attack it grants is unknown'
                    : 'Equip a weapon and the attack it grants lands here - it costs you no ability slot') +
        '">' +
        (wAtk ? abilIcon(wAtk.id) + '<span class="lbl">' + wAtk.name + '</span>'
              : '<span class="glyph">' + (wIt ? 'attack<br>unknown' : 'equip a<br>weapon') +
                '</span>') + '</div>';
      const slotBtn = i => {
        const a = ABIL.byId[otherIds[i]];
        const key = 'a' + i;
        return '<button type="button" class="abslot' + (abDrop === key ? ' open' : '') +
          '" data-abslot="' + key + '" aria-expanded="' + (abDrop === key) +
          '" title="Ability slot ' + (i + 1) + ' of ' + ABIL_SLOTS + '">' +
          (a ? abilIcon(a.id) + '<span class="lbl">' + a.name + '</span>'
             : '<span class="glyph">ability</span>') + '</button>';
      };
      abHtml = '<div class="cs-abils first"><div class="hdr">Loadout ' +
        '<span class="cnt">' + chosenAbils.size + '/' + ABIL_SLOTS + '</span>' +
        '<span class="src" data-tip="Three ability slots plus the attack your equipped weapon grants, which never costs you a slot. Attribute scaling per Arcadia’s table, not yet verified against the in-game ability panel">3 + weapon attack &middot; scaling per Arcadia</span></div>' +
        '<div class="abslots">' + atkSlot +
        [0, 1, 2].map(slotBtn).join('');
      if (abDrop) {
        const curId = otherIds[+abDrop.slice(1)] || null;
        // rendered inside .abslots so the absolute overlay anchors to the row
        abHtml += '<div class="abdrop">' +
          (curId ? '<button type="button" class="opt clear" data-abpick="">Empty this slot</button>' : '') +
          ABIL.list.filter(a => !isAtkId(a.id)).map(a => {
            const taken = chosenAbils.has(a.id) && a.id !== curId;
            return '<button type="button" class="opt' + (taken ? ' taken' : '') +
              (a.id === curId ? ' cur' : '') + '" data-abpick="' + a.id + '"' +
              (taken ? ' disabled' : '') + '>' + abilIcon(a.id) +
              '<span class="nm">' + a.name + '</span>' +
              '<span class="el">' + a.type + '</span></button>';
          }).join('') + '</div>';
      }
      abHtml += '</div>'; // close .abslots
      // Fortify's figure is shield points and Healing Pulse's is healing -
      // calling either one dmg would be wrong
      const dWord = a => /heal/i.test(a.id + a.type) ? 'heal'
        : /shield|fortify/i.test(a.id + a.type) ? 'shield' : 'dmg';
      const dTitle = a => 'base ' + (dWord(a) === 'dmg' ? 'damage per hit' : dWord(a) + ' per cast') +
        ' / cooldown (Arcadia)';
      for (const a of chosen) {
        const st = ABIL.stats[a.id] || {};
        abHtml += '<div class="abrow">' + abilIcon(a.id) + '<span class="nm">' + a.name + '</span>' +
          '<span class="el">' + a.type + '</span>' +
          (st.d != null
            ? '<span class="bd" data-tip="' + dTitle(a) + '">' +
              st.d + ' ' + dWord(a) + '<span class="sl">/</span>' + st.cd + 's</span>' : '') +
          '<span class="by">scales with ' +
          a.by.map(p => cap(p) + ' <b>' + prim[p] + '</b>').join(' &middot; ') +
          '</span></div>';
      }
      abHtml += '</div>';

      // match ranking: all 17 scored by how many of YOUR attribute points each
      // could use. With no gear on, every score ties, so ranking would just be
      // sort order dressed up as advice - fall back to base damage and say so.
      const ds = ABIL.list.map(x => (ABIL.stats[x.id] || {}).d)
        .filter(n => n != null).sort((x, y) => x - y);
      const median = ds.length ? ds[Math.floor(ds.length / 2)] : 0;
      const rows = ABIL.list.map(a => ({ a, s: synergy(a, prim) }));
      if (gotPrim) rows.sort((x, y) => y.s - x.s);
      else rows.sort((x, y) => ((ABIL.stats[y.a.id] || {}).d || 0) - ((ABIL.stats[x.a.id] || {}).d || 0));
      const mx = rows.length ? Math.max(...rows.map(r => r.s)) : 1;
      const allTied = rows.length && rows.every(r => r.s === rows[0].s);
      // only pickable rows can be suggested: a weapon attack is not yours to
      // choose, it comes with the weapon
      const sug = (!gotPrim || allTied) ? []
        : rows.filter(r => !chosenIds.has(r.a.id) && !isAtkId(r.a.id))
          .slice(0, 2).map(r => r.a.id);
      abHtml += '<div class="cs-rank"><div class="hdr">Match ranking' +
        '<span class="src" data-tip="the grey figures on each row are base damage per hit and cooldown">' +
        (gotPrim ? 'score = points your abilities can use' : 'grey figures: dmg / cooldown') +
        '</span></div>';
      if (!gotPrim) {
        abHtml += '<div class="cs-explain">No gear with attributes equipped yet, so ' +
          'every ability ties on your stats and ranking them would be meaningless. ' +
          'Listed by base damage instead.</div>';
      }
      const mxd = Math.max(...rows.map(x => (ABIL.stats[x.a.id] || {}).d || 0));
      abHtml += rows.map((r, i) => {
        const st = ABIL.stats[r.a.id] || {};
        const weak = st.d != null && median && st.d < median * 0.25;
        const col = !gotPrim ? '' : r.s >= mx * 0.85 ? 'var(--tt-green)'
          : r.s >= mx * 0.6 ? 'var(--gold)' : 'var(--dim)';
        // design 5 (Danny, 2026-08-03): the row is the bar - a tinted fill
        // proportional to score with a bright end-cap. Without scores the
        // list ranks by base damage, so the bar shows that instead (neutral
        // grey - the tier colours only ever mean score).
        const fill = gotPrim && mx
          ? ' style="--w:' + Math.round(r.s / mx * 100) + '%;--c:' + col + '"'
          : (st.d != null && mxd
            ? ' style="--w:' + Math.round(st.d / mxd * 100) + '%;--c:var(--dim)"' : '');
        return '<div class="rrow' + (chosenIds.has(r.a.id) ? ' eq' : '') + '"' + fill + '>' +
          '<span class="i">' + (i + 1) + '</span>' + abilIcon(r.a.id) +
          '<span class="nm">' + r.a.name + '</span>' +
          (chosenIds.has(r.a.id)
            ? '<span class="bdg">' + (isAtkId(r.a.id) ? 'from weapon' : 'equipped') + '</span>' : '') +
          (sug.includes(r.a.id) ? '<span class="bdg sug">best on stats</span>' : '') +
          (st.d != null ? '<span class="dmg' + (weak ? ' weak' : '') + '" data-tip="' +
            (weak ? 'Far below every other ability - likely patch-broken, check before building around it'
                  : dTitle(r.a)) + '">' +
            st.d + ' ' + dWord(r.a) + '<span class="sl">/</span>' + st.cd + 's</span>' : '') +
          (gotPrim ? '<span class="sc" style="color:' + col + '">' + r.s + '</span>' : '') +
          '</div>';
      }).join('');
      abHtml += '<div class="cs-explain">Score = attribute points you own that the ' +
        'ability can actually use (its 3 scaling stats, summed). That is all it ' +
        'measures - it cannot see legendary procs (those are matched in Advice) or ' +
        'ability-scoped gear rolls (our data has none), and those are often worth ' +
        'more than the attributes. A tiebreaker, not a verdict. No damage-per-second ' +
        'on purpose: sustained abilities land many hits per cast, so dmg&divide;cooldown ' +
        'would rank them unfairly low.</div></div>';
    }

    // ---- Advice tab (design 9, 2026-08-03): ruled sections of severity cards.
    // PRIORITY chips / BUY hero / FIX / LEGENDARIES / UPGRADES / BUDGET; the
    // old explainer paragraphs live in hover titles and one expander.
    const advCard = (cls, kicker, head, body, title, attrs) =>
      '<div class="advcard ' + cls + '"' + (title ? ' data-tip="' + title + '"' : '') +
      (attrs || '') + '>' +
      '<div class="k">' + kicker + '</div><div class="h">' + head + '</div>' +
      (body ? '<div class="b">' + body + '</div>' : '') + '</div>';
    // an ability named in advice always carries its icon
    const abRef = a => abilIcon(a.id) + a.name;
    const advSec = label => '<div class="adv-sec">' + label + '</div>';
    let advHtml = '<div class="cs-adv first">';
    if (!chosen.length) {
      advHtml += '<div class="cs-explain">Pick the abilities you run (Abilities tab), ' +
        'or equip a weapon for the attack it grants, and this ranks the six attributes ' +
        'by how much they matter to your build.</div>';
    } else if (!gotPrim) {
      advHtml += '<div class="cs-explain">Loadout set - now equip gear with ' +
        'attribute rolls. The ranking needs your real numbers to say which stat ' +
        'pays the most per point.</div>';
    } else {
      const ranked = PRIMARIES.map(p => ({ p, cov: cov[p] || 0, v: prim[p] }))
        .sort((a, b) => b.cov - a.cov || a.v - b.v);
      const top = ranked.find(r => r.cov > 0);
      // PRIORITY: the six attributes as chips; hover carries what the next
      // point buys (the old grey line), green chip = the pick
      advHtml += advSec('Priority') + '<div class="adv-chips">' +
        ranked.map(r => {
          const x = r.v - 1, sat = saturationOf(r.p, x);
          const t = (r.cov ? r.cov + '/' + chosen.length + ' loadout slots' : 'survivability - scales no ability') +
            (sat != null ? ' · ' + Math.round(sat * 100) + '% saturated' : '') +
            ' · next point: ' + marginalLines(r.p, x).join(' · ');
          return '<span class="pchip' + (top && r.p === top.p ? ' hot' : '') +
            '" data-tip="' + t.replace(/"/g, '&quot;') + '"><b>' + cap(r.p) + '</b> ' + r.v +
            (sat != null ? ' <span class="d">· ' + Math.round(sat * 100) + '%</span>' : '') +
            '</span>';
        }).join('') + '</div>';
      // FIND/CRAFT: the one recommendation, as the hero card (nothing is
      // "bought" in Soulbound - gear is found or crafted)
      if (top) {
        advHtml += advSec('Find / Craft') + advCard('do', 'chase on your next piece',
          cap(top.p) + ' on new gear',
          'feeds ' + top.cov + '/' + chosen.length + ' loadout slots · total only ' + top.v +
          ' · gives ' + Object.keys(CURVES[top.p]).map(k => (DLABEL[k] || { label: k }).label).join(', '),
          'ranked by ability coverage, then lowest total first - light stats pay several times more per point');
      }
      // FIX: starved attributes + the heavy-hit compound
      const fixCards = [];
      for (const p of PRIMARIES.filter(p => (cov[p] || 0) > 0 && prim[p] <= 3)) {
        const users = chosen.filter(a => a.by.includes(p));
        fixCards.push(advCard('warn', 'running on empty', cap(p) + ' (' + prim[p] + ')',
          users.map(abRef).join(', ') + ' scale' + (users.length === 1 ? 's' : '') +
          ' with it - your gear supplies almost none'));
      }
      if ((cov.ferocity || 0) > 0 && (cov.focus || 0) > 0) {
        fixCards.push(advCard('info', 'synergy', 'Ferocity &times; Focus',
          'Focus raises heavy-hit CHANCE, Ferocity its DAMAGE - they multiply out'));
      }
      if (fixCards.length) {
        advHtml += advSec('Fix') + '<div class="adv-grid">' + fixCards.join('') + '</div>';
      }
    }
    // LEGENDARIES: per-item proc verdicts (shown whenever legendaries are worn)
    const procCards = [];
    for (const s of SLOTS) {
      const it = itemAt(s.key);
      const fx = it && it.rarity === 'legendary' && it.arcadia && it.arcadia.effect;
      if (!fx) continue;
      let cls = 'info', verdict;
      // The effect is its own roll, so a copy may not have it. Until the tick
      // on the card says otherwise, claiming a proc match would be inventing
      // one: an untiicked copy is a stat stick regardless of scope.
      if (!build[s.key].fx) {
        procCards.push(advCard('info', 'legendary', it.name,
          (fx.desc || fx.ability_id) + '<br>' +
          '<span class="dead">your copy is not marked as having this effect</span>',
          'Legendary effects are their own roll, so a legendary can drop without one. ' +
          'Tick "my copy has the legendary effect" on the item card if yours has it, ' +
          'and this verdict starts counting it'));
        continue;
      }
      if (!fx.scope) {
        cls = 'do';
        verdict = '<span class="good">not tied to one ability - works for any build</span>';
      } else if (!fx.buffs) {
        // non-buff effects (debuffs, on-hit procs): the scope names the
        // effect's own damage type, NOT which abilities it needs. Claiming a
        // match requirement here would invent a rule the data doesn't state.
        verdict = 'on-hit effect · [' + fx.scope + '] is its own type, not a requirement';
      } else if (!chosen.length) {
        verdict = 'buffs [' + fx.scope + '] abilities - pick abilities to check the match';
      } else {
        const users = chosen.filter(a => scopeMatch(fx.scope, a));
        cls = users.length ? 'do' : 'dead';
        verdict = users.length
          ? '<span class="good">works with ' + users.map(abRef).join(', ') + '</span>'
          : '<span class="dead">matches nothing you run - a stat stick here</span>';
      }
      procCards.push(advCard(cls, 'legendary', it.name,
        (fx.desc || fx.ability_id) + '<br>' + verdict,
        'effect data from Arcadia; trigger and target are structural, the chance is stale. ' +
        'Only Legendary copies carry an effect, and not even all of them - it is its own ' +
        'roll; a scoped proc your loadout cannot use is a stat stick'));
    }
    if (procCards.length) {
      advHtml += advSec('Legendaries') + '<div class="adv-grid">' + procCards.join('') + '</div>';
    }
    // UPGRADES: scan the database for items whose base attributes feed your
    // abilities better than what is equipped in that slot (rolls not counted)
    if (chosen.length && gotPrim) {
      const usableOf = it => {
        let u = 0;
        if (it && it.stats) for (const [k, v] of Object.entries(it.stats)) {
          if (PRIMARIES.includes(k) && typeof v === 'number' &&
              k !== 'vitality' && (cov[k] || 0) > 0) u += v;
        }
        return u;
      };
      const ups = [], seenUp = new Set();
      for (const s of SLOTS) {
        const cur = itemAt(s.key);
        const curU = usableOf(cur);
        let best = null;
        for (const it of items) {
          if (!it.name || !it.stats || !s.match(it) || seenUp.has(it.name)) continue;
          if (cur && it.name === cur.name) continue;
          const u = usableOf(it);
          if (u > curU && (!best || u > best.u)) best = { it, u };
        }
        if (best && best.u - curU > 0) {
          seenUp.add(best.it.name);
          ups.push({ s, cur, delta: best.u - curU, ...best });
        }
      }
      ups.sort((a, b) => b.delta - a.delta);
      if (ups.length) {
        advHtml += advSec('Upgrades') + '<div class="adv-grid">' +
          ups.slice(0, 4).map(u => advCard('do goto', u.s.label,
            u.it.name,
            '<span class="good">+' + u.delta + ' usable pts</span> vs ' +
            (u.cur ? u.cur.name : 'empty slot'),
            'click to open this item in the grid. Base attributes only - rolls ' +
            'are not counted on either side; usable = points in attributes your ' +
            'chosen abilities scale with',
            ' data-goto="' + u.it.name.replace(/"/g, '&quot;') + '" role="button" tabindex="0"')).join('') +
          '</div>';
      }
    }
    // BUDGET: one line of chips; the item name and points live in the hover
    if (chosen.length && gotPrim) {
      const bchips = [];
      for (const s of SLOTS) {
        const it = itemAt(s.key);
        if (!it || !it.stats) continue;
        let total = 0, used = 0;
        for (const [k, v] of Object.entries(it.stats)) {
          if (!PRIMARIES.includes(k) || typeof v !== 'number') continue;
          total += v;
          if (k !== 'vitality' && (cov[k] || 0) > 0) used += v;
        }
        if (!total) continue;
        bchips.push('<span class="pchip" data-tip="' + it.name + ' · ' + total +
          ' attribute pts, ' + Math.round(100 * used / total) + '% feeding your abilities ' +
          '(Vitality counts as unused: it scales no ability. Level = attribute budget, per Arcadia)">' +
          '<b>' + s.label + '</b> ' + Math.round(100 * used / total) + '%</span>');
      }
      if (bchips.length) {
        advHtml += advSec('Gear efficiency') + '<div class="adv-chips">' + bchips.join('') + '</div>';
      }
      advHtml += '<details class="adv-more"><summary>how this is computed</summary>' +
        '<p>Priority: ranked by how many of your abilities use each stat, then ' +
        'lowest total first - percentage stats flatten as they grow, so a light ' +
        'stat pays several times more per point. Hover a chip for what the next ' +
        'point buys, from our fitted curves. Gear efficiency: an item\'s level ' +
        'equals the sum of its attribute points (per Arcadia), so the % is how ' +
        'much of that item feeds abilities you actually run. Upgrades compare ' +
        'base attributes only, so rolled items can beat the listed numbers.</p></details>';
    }
    advHtml += '</div>';

    const nEquipped = Object.keys(build).length;
    const TABS = [['build', 'Build'], ['abilities', 'Abilities'],
                  ['advice', 'Advice'], ['builds', 'Builds']];
    const strip = '<div class="cs-tabs">' + TABS.map(([k, l]) =>
      '<button type="button" class="cs-tab' + (tab === k ? ' active' : '') +
      '" data-tab="' + k + '" aria-pressed="' + (tab === k) + '">' + l + '</button>').join('') +
      '</div>';
    const bodyHtml = tab === 'abilities' ? abHtml
      : tab === 'advice' ? advHtml
      : tab === 'builds' ? buildsHtml()
      : slots + prims + der + unm;
    // roll values are tuned on the item cards; the drawer holds slots + totals
    panel.innerHTML =
      '<h3>BUILD PLANNER<span class="sub">' +
      (nEquipped ? nEquipped + ' of 9 slots filled' : 'click a slot to browse what fits it') +
      '</span><button type="button" class="cs-close" data-act="close"' +
      ' aria-label="Close the planner">&times;</button></h3>' +
      strip +
      '<div class="cs-body">' + bodyHtml + '</div>' +
      '<div class="cs-foot">' +
      '<span class="cs-note">estimates inferred from live-game samples &middot; abilities scaling not included</span>' +
      '<div class="btns">' +
      '<button type="button" class="primary" data-act="share">Copy build link</button>' +
      '<button type="button" class="tertiary" data-act="clear">Clear build</button>' +
      (readBackup()
        ? '<button type="button" class="tertiary" data-act="restore"' +
          ' data-tip="Swap back to the build saved before the last clear or shared link">Restore previous</button>'
        : '') +
      '</div></div>';
  }

  // ---- interactions -------------------------------------------------------
  panel.addEventListener('click', e => {
    const tb = e.target.closest('[data-tab]');
    if (tb) {
      tab = tb.dataset.tab;
      try { localStorage.setItem('sb_tab', tab); } catch (e2) {}
      renderSheet();
      return;
    }
    const go = e.target.closest('[data-goto]');
    if (go) {
      // upgrade card -> show that item in the grid behind the drawer
      search.value = go.dataset.goto;
      render();
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    const asl = e.target.closest('[data-abslot]');
    if (asl) {
      abDrop = abDrop === asl.dataset.abslot ? null : asl.dataset.abslot;
      renderSheet();
      return;
    }
    const pick = e.target.closest('[data-abpick]');
    if (pick) {
      const id = pick.dataset.abpick;
      const others = [...chosenAbils];
      const i = +abDrop.slice(1);
      if (id) others[i] = id; else others.splice(i, 1);
      if (others.filter(Boolean).length > ABIL_SLOTS) {
        showToast('The game gives you ' + ABIL_SLOTS +
          ' ability slots plus your weapon attack - empty one first');
        return;
      }
      chosenAbils = new Set(canonAbils(others));
      abDrop = null;
      saveAbils(); renderSheet(); render();
      return;
    }
    // ---- Builds tab controls ----
    const bmode = e.target.closest('[data-bmode]');
    if (bmode) {
      BLD.mode = bmode.dataset.bmode;
      BLD.lockDrop = null;
      renderSheet();
      return;
    }
    const barch = e.target.closest('[data-barch]');
    if (barch) {
      BLD.arch = barch.dataset.barch || null;
      renderSheet();
      return;
    }
    const blk = e.target.closest('[data-block]');
    if (blk) {
      const i = +blk.dataset.block;
      BLD.lockDrop = BLD.lockDrop === i ? null : i;
      renderSheet();
      return;
    }
    const blkPick = e.target.closest('[data-blockpick]');
    if (blkPick) {
      const id = blkPick.dataset.blockpick;
      if (id) BLD.locks[BLD.lockDrop] = id;
      else BLD.locks.splice(BLD.lockDrop, 1);
      BLD.locks = BLD.locks.filter(Boolean).slice(0, 2);
      BLD.lockDrop = null;
      renderSheet();
      return;
    }
    const btier = e.target.closest('[data-btier]');
    if (btier) {
      BLD.tierBy.set(btier.dataset.key, btier.dataset.btier);
      renderSheet();
      return;
    }
    const bapply = e.target.closest('[data-bapply]');
    if (bapply) {
      applySuggestion(bapply.dataset.bapply, bapply.dataset.tier);
      return;
    }
    const un = e.target.closest('[data-unequip]');
    if (un) {
      const key = un.dataset.unequip;
      // keep the ticked affixes as pending, so unequipping to compare and then
      // re-equipping does not silently throw the roll away
      const it = itemAt(key);
      if (it) {
        pending.set(it.name, (build[key].rolls || []).slice());
        if (build[key].fx) pendingFx.add(it.name);
      }
      delete build[key];
      save(); renderSheet(); render();
      return;
    }
    const slot = e.target.closest('.cs-slot');
    if (slot) { filterForSlot(slot.dataset.slot); return; }
    const act = e.target.closest('[data-act]');
    if (!act) return;
    if (act.dataset.act === 'close') { open = false; renderSheet(); render(); }
    if (act.dataset.act === 'clear') {
      stashBackup(); // clearing is undoable via Restore previous
      build = {}; chosenAbils.clear();
      save(); saveAbils(); renderSheet(); render();
      showToast('Build and abilities cleared · Restore previous is in the footer', 3500);
    }
    if (act.dataset.act === 'restore') {
      const bk = readBackup();
      if (!bk) return;
      stashBackup(); // swap, so restoring twice gets you back where you were
      build = bk.b || {};
      chosenAbils = new Set(canonAbils(bk.a));
      // prune names/ids the current data no longer has
      for (const k of Object.keys(build)) {
        if (!build[k] || !byName.has(build[k].name)) delete build[k];
      }
      save(); saveAbils(); renderSheet(); render();
      showToast('Previous build restored');
    }
    if (act.dataset.act === 'share') {
      if (!Object.keys(build).length) { showToast('Nothing equipped to share yet'); return; }
      copyText(location.origin + location.pathname + '#build=' + encodeBuild());
      showToast('Build link copied to clipboard');
    }
  });

  // keyboard: Enter/Space on a slot browses it, same as click
  panel.addEventListener('keydown', e => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const slot = e.target.closest('.cs-slot');
    if (slot && e.target === slot) { e.preventDefault(); filterForSlot(slot.dataset.slot); }
  });

  // hover preview: show the full item card next to a filled slot
  const preview = document.createElement('div');
  preview.id = 'cs-preview';
  document.body.appendChild(preview);
  panel.addEventListener('mouseover', e => {
    const slot = e.target.closest('.cs-slot');
    const it = slot && itemAt(slot.dataset.slot);
    if (!it) { preview.style.display = 'none'; return; }
    const rkey = (it.rarity && RARITY_COLORS[it.rarity]) ? it.rarity : 'common';
    preview.innerHTML = '';
    // chosen rolls render on the card itself as Secondary lines, like the
    // real equipped copy would (replaces the old "Your rolls:" footer)
    const entry = build[slot.dataset.slot];
    // copyFx only when the item can have an effect at all, so ordinary gear
    // is unaffected by the tri-state
    const pcard = ttCard(it, RARITY_COLORS[rkey], BORDER_COLORS[rkey],
      entry && entry.rolls,
      hasLegendaryFx(it) ? !!(entry && entry.fx) : undefined);
    preview.appendChild(pcard);
    const r = slot.getBoundingClientRect();
    preview.style.display = 'block';
    // just outside the drawer's left edge (slots sit ~100px inside it, so
    // anchoring to the slot would leave the preview half under the drawer)
    preview.style.left = Math.max(8, panel.getBoundingClientRect().left - 330) + 'px';
    preview.style.top = Math.max(8, Math.min(r.top, window.innerHeight - preview.offsetHeight - 8)) + 'px';
  });
  panel.addEventListener('mouseleave', () => { preview.style.display = 'none'; });

  function clearTypeTiles() {
    typegrid.querySelectorAll('.typetile.active').forEach(t => t.click());
  }

  function filterForSlot(slotKey) {
    const s = SLOTS.find(x => x.key === slotKey);
    if (!s) return;
    clearTypeTiles();
    // stale rarity filters made slot-browsing look empty ("no belts exist"
    // with Legendary still on - audit #10); browsing a slot starts clean
    for (const r of [...activeRarities]) { activeRarities.delete(r); syncDot(r); }
    const wantType = slotKey === 'weapon' ? 'weapon' : 'gear';
    const tile = [...typegrid.children].find(t => t.querySelector('.lbl').textContent === wantType);
    if (tile) tile.click();
    fSlot.value = slotKey === 'weapon' ? 'weapon'
      : slotKey.startsWith('ring') ? 'ring' : slotKey;
    search.value = '';
    render();
    renderSheet(); // repaint the slots so the browsed one highlights
    // no scroll: the drawer and the grid share the screen now
  }

  function equip(it) {
    const candidates = SLOTS.filter(s => s.match(it));
    if (!candidates.length) return;
    // rings: fill ring1 first, then ring2, then replace ring1
    const target = candidates.find(s => !build[s.key]) || candidates[0];
    const rolls = (pending.get(it.name) || []).filter(r =>
      it.roll && it.roll.affixes.some(a => a.stat === r.stat))
      .slice(0, it.roll ? it.roll.picks : 0);
    // replacing? say so, and stash the outgoing item's rolls the same way
    // unequip does, so nothing is silently discarded (UX audit #3)
    const replaced = build[target.key];
    let replacedNote = '';
    if (replaced && replaced.name !== it.name) {
      pending.set(replaced.name, (replaced.rolls || []).slice());
      if (replaced.fx) pendingFx.add(replaced.name);
      replacedNote = ' · replaced ' + replaced.name;
    }
    // the tick travels with the item exactly as its rolls do
    build[target.key] = { name: it.name, rolls, fx: pendingFx.has(it.name) };
    pending.delete(it.name);
    pendingFx.delete(it.name);
    save();
    open = true;
    // A weapon grants its attack outright - it fills the loadout's fourth slot
    // and costs you none of the three picks, so there is nothing to store.
    const wAtk = target.key === 'weapon' ? attackOf(it) : null;
    const autoNote = wAtk ? ' · grants ' + wAtk.name : '';
    renderSheet();
    // Clearing the query is the point: having equipped a Lunar something you are
    // looking for the next slot, not for more Lunar things. The type and slot
    // filters stay, because those are still the context you were browsing in.
    // No scrolling: the drawer is fixed and already in view.
    search.value = '';
    render();
    showToast('Equipped ' + it.name + ' → ' + target.label + replacedNote + autoNote,
      replacedNote ? 3200 : undefined);
  }

  // ---- the planner block on each item card --------------------------------
  // Live picks for an item: the equipped entry if it is equipped, otherwise its
  // pending list. One accessor so ticking works identically either side of Equip.
  function picksOf(it) {
    const s = SLOTS.find(x => build[x.key] && build[x.key].name === it.name);
    if (s) return (build[s.key].rolls = build[s.key].rolls || []);
    if (!pending.has(it.name)) pending.set(it.name, []);
    return pending.get(it.name);
  }

  // The legendary-effect tick, read and written the same way either side of
  // Equip. Deliberately NOT part of picksOf: it is not a roll pick and must
  // never touch the pick count or the affix locking (Danny's call 2026-08-07).
  function fxOf(it) {
    const s = SLOTS.find(x => build[x.key] && build[x.key].name === it.name);
    return s ? !!build[s.key].fx : pendingFx.has(it.name);
  }
  function setFx(it, on) {
    const s = SLOTS.find(x => build[x.key] && build[x.key].name === it.name);
    if (s) build[s.key].fx = on;
    else if (on) pendingFx.add(it.name);
    else pendingFx.delete(it.name);
  }

  function planHtml(it) {
    const eqSlots = SLOTS.filter(s => build[s.key] && build[s.key].name === it.name);
    const free = SLOTS.find(s => s.match(it) && !build[s.key]);
    let h = '';
    if (it.roll && it.roll.picks == null) {
      // official envelope roll: the API publishes the affix pool and ranges
      // but not how many lines a copy gets, so there is nothing to choose yet
      h += '<div class="hdr"><span>Possible rolls</span></div>';
      for (const a of it.roll.affixes) {
        const unit = isPercent(a.stat) ? '%' : '';
        const range = a.min === a.max
          ? '+' + fmtNum(a.min) + unit
          : '+(' + fmtNum(a.min) + '–' + fmtNum(a.max) + ')' + unit;
        h += '<div class="prow"><span class="nm">' + statLabel(a.stat) +
          '</span><span class="rg">' + range + '</span></div>';
      }
      h += '<div class="fxnote">Roll count unknown - the official API lists ' +
        'the pool but not how many lines a copy gets.</div>';
    } else if (it.roll) {
      const picks = picksOf(it);
      const full = picks.length >= it.roll.picks;
      h += '<div class="hdr"><span>Choose rolls</span><span class="cnt' +
        (full ? ' full' : '') + '">' + picks.length + ' / ' + it.roll.picks + '</span></div>';
      for (const a of it.roll.affixes) {
        const cur = picks.find(r => r.stat === a.stat);
        const unit = isPercent(a.stat) ? '%' : '';
        const range = a.min === a.max
          ? '+' + fmtNum(a.min) + unit
          : '+(' + fmtNum(a.min) + '–' + fmtNum(a.max) + ')' + unit;
        // at the pick limit the untaken affixes lock rather than silently
        // ignoring the click, so the item's own rule is visible
        const locked = !cur && full;
        // the value box is a SIBLING of the label, never inside it: nested, a
        // click on the number would toggle the label's checkbox and untick it
        h += '<div class="prow' + (locked ? ' off' : '') + '">' +
          '<label><input type="checkbox" data-affix="' + a.stat + '"' +
          (cur ? ' checked' : '') + (locked ? ' disabled' : '') + '>' +
          '<span class="nm">' + statLabel(a.stat) + '</span></label>' +
          (cur
            // range stays visible beside the input - editing a value while
            // its bounds vanish was audit finding #9
            ? '<input type="number" data-affix-val="' + a.stat + '" min="' + a.min +
              '" max="' + a.max + '" step="any" value="' + fmtNum(cur.value) + '"' +
              ' title="Defaults to the best possible roll">' +
              '<span class="rg">' + range + '</span>'
            : '<span class="rg">' + range + '</span>') +
          '</div>';
      }
    }
    // The legendary effect is its OWN roll, so it sits outside the list above
    // and outside its counting: ticking it consumes no pick and locks nothing.
    if (hasLegendaryFx(it)) {
      h += '<div class="hdr"><span>Legendary effect</span></div>' +
        '<div class="prow"><label><input type="checkbox" data-fx' +
        (fxOf(it) ? ' checked' : '') + '>' +
        '<span class="nm">My copy has the legendary effect</span></label></div>' +
        '<div class="fxnote">Its own roll, so some copies drop without it. ' +
        'Does not use one of your picks.</div>';
    }
    // verdict vs the slot this would actually take (same slot choice as equip)
    const cands = SLOTS.filter(s => s.match(it));
    if (cands.length && !eqSlots.length) {
      const target = cands.find(s => !build[s.key]) || cands[0];
      const curEntry = build[target.key];
      const curIt = curEntry && byName.get(curEntry.name);
      if (curIt && curIt.name !== it.name) h += compareHtml(it, curIt, target);
    }
    h += '<div class="acts">';
    if (free || !eqSlots.length) h += '<button type="button" data-equip>Equip</button>';
    for (const s of eqSlots) {
      h += '<button type="button" class="uneq" data-unequip-slot="' + s.key + '">Unequip ' +
        s.label + '</button>';
    }
    h += '</div>';
    return h;
  }

  function wirePlan(box, it) {
    // the card underneath copies its id on click; the planner is not that
    box.addEventListener('click', e => {
      e.stopPropagation();
      const eq = e.target.closest('[data-equip]');
      if (eq) { equip(it); return; }
      const un = e.target.closest('[data-unequip-slot]');
      if (un) {
        const key = un.dataset.unequipSlot;
        pending.set(it.name, ((build[key] || {}).rolls || []).slice());
        if ((build[key] || {}).fx) pendingFx.add(it.name);
        delete build[key];
        save();
        renderSheet();
        box.innerHTML = planHtml(it);
      }
    });
    box.addEventListener('change', e => {
      const t = e.target;
      const picks = picksOf(it);
      let clampedStat = null;
      if (t.dataset.fx !== undefined) {
        // no pick accounting here on purpose: the effect is not a roll pick
        setFx(it, t.checked);
      } else if (t.dataset.affix !== undefined) {
        const a = it.roll.affixes.find(x => x.stat === t.dataset.affix);
        const i = picks.findIndex(r => r.stat === a.stat);
        if (t.checked) {
          if (i < 0 && picks.length < it.roll.picks) picks.push({ stat: a.stat, value: a.max });
        } else if (i >= 0) {
          picks.splice(i, 1);
        }
      } else if (t.dataset.affixVal !== undefined) {
        const a = it.roll.affixes.find(x => x.stat === t.dataset.affixVal);
        const cur = picks.find(r => r.stat === a.stat);
        if (cur) {
          const typed = parseFloat(t.value);
          cur.value = Math.min(a.max, Math.max(a.min, typed || a.min));
          // out-of-range input snaps back; make the snap visible (#9)
          if (typed && typed !== cur.value) clampedStat = a.stat;
        }
      } else {
        return;
      }
      save();
      box.innerHTML = planHtml(it); // re-lock or unlock the rest of the list
      if (clampedStat) {
        const inp = box.querySelector('input[data-affix-val="' + clampedStat + '"]');
        if (inp) inp.classList.add('clamped');
      }
      renderSheet();
    });
  }

  btn.addEventListener('click', () => {
    open = !open;
    renderSheet();
    render(); // cards gain or lose their planner block
  });

  // ---- shared-build view (#build= links land here) ------------------------
  // Full-page read-only presentation: the equipped items as cards, computed
  // stats underneath. The viewer's own build is untouched until they opt in.
  function closeShare() {
    shared = null;
    window.SHARE_HASH = null;
    const el = document.getElementById('shareview');
    if (el) el.remove();
    render(); // rewrites the hash back to plain filter params
  }

  function renderShare() {
    if (!shared) return;
    const old = document.getElementById('shareview');
    if (old) old.remove();
    window.SHARE_HASH = sharedRaw;
    history.replaceState(null, '', '#build=' + sharedRaw);

    const wrap = document.createElement('div');
    wrap.id = 'shareview';
    const { prim, derived } = compute(shared.slots);
    const n = Object.keys(shared.slots).length;

    let h = '<div class="sv-inner"><div class="sv-title">Shared build</div>' +
      '<div class="sv-sub">' + n + ' item' + (n === 1 ? '' : 's') +
      ' &middot; stats computed from the gear and rolls in the link</div>' +
      '<div class="sv-actions">' +
      '<button type="button" class="btn" data-sv="planner">Open in planner</button>' +
      '<button type="button" class="btn" data-sv="browse">Just browse the database</button></div>' +
      '<div class="sv-cards"></div>';

    // loadout row; ability names live in arcadia.json, whose fetch re-renders
    // this view when it lands, so early paints just omit the row. The shared
    // weapon supplies the attack, exactly as it does in the planner.
    const sAtk = shared.slots.weapon
      ? attackOf(byName.get(shared.slots.weapon.name)) : null;
    const abils = ABIL
      ? (sAtk ? [sAtk] : []).concat(shared.abils.map(id => ABIL.byId[id]).filter(Boolean))
      : [];
    if (abils.length) {
      h += '<div class="sv-abils">' + abils.map(a =>
        '<span class="ab">' + abilIcon(a.id) + a.name + '</span>').join('') + '</div>';
    }

    h += '<div class="sv-stats"><div><div class="hdr">Attributes</div><div class="cs-primaries">' +
      PRIMARIES.map(p => {
        const delta = prim[p] - 1;
        return '<div class="row"><span>' + p.charAt(0).toUpperCase() + p.slice(1) +
          '</span><span><span class="val">' + prim[p] + '</span>' +
          (delta ? ' <span class="delta">(+' + delta + ')</span>' : '') + '</span></div>';
      }).join('') + '</div></div>' +
      '<div><div class="hdr">Derived</div><div class="cs-derived">' +
      DERIVED.map(([key, label, , unit]) =>
        '<div class="row"><span>' + label + '</span><span class="val">' +
        (Math.round(derived[key] * 100) / 100) + unit + '</span></div>').join('') +
      '</div></div></div>';

    h += '<div class="sv-foot">Created using Soulbound content under the terms of the ' +
      'Soulbound Fan Content Policy. This content is not officially affiliated with or ' +
      'endorsed by Soulbound.<br>This project is an independent creation and is not ' +
      'affiliated with, endorsed, or sponsored by Soulbound.</div></div>';

    wrap.innerHTML = h;

    // cards in slot order, the link's rolls rendered as Secondary lines
    const cardsEl = wrap.querySelector('.sv-cards');
    for (const s of SLOTS) {
      const e = shared.slots[s.key];
      const it = e && byName.get(e.name);
      if (!it) continue;
      const rkey = (it.rarity && RARITY_COLORS[it.rarity]) ? it.rarity : 'common';
      const cell = document.createElement('div');
      cell.className = 'sv-cell';
      cell.innerHTML = '<div class="sv-slotlbl">' + s.label + '</div>';
      // a shared build shows the sharer's actual copy, effect included or not
      cell.appendChild(ttCard(it, RARITY_COLORS[rkey], BORDER_COLORS[rkey], e.rolls,
        hasLegendaryFx(it) ? !!e.fx : undefined));
      cardsEl.appendChild(cell);
    }

    wrap.addEventListener('click', ev => {
      const b = ev.target.closest('[data-sv]');
      if (!b) return;
      if (b.dataset.sv === 'planner') {
        stashBackup(); // the viewer's own build survives under Restore previous
        build = shared.slots;
        chosenAbils = new Set(canonAbils(shared.abils));
        save(); saveAbils();
        closeShare();
        open = true;
        renderSheet(); render();
        showToast('Build loaded · your own build is under Restore previous.', 5000);
      } else closeShare();
    });

    document.body.appendChild(wrap);
  }

  // hooks called by index.html
  window.CharSheet = {
    // Esc chain: index.html asks the planner to close before it starts
    // clearing filters. Returns whether it consumed the keypress.
    close() {
      if (shared) { closeShare(); return true; }
      if (!open) return false;
      open = false;
      renderSheet();
      render();
      return true;
    },
    decorateCard(card, it) {
      // datamined-only entries have no name: equip() and the build store key
      // on names, so equipping one wrote {name:null}, toasted "Equipped null"
      // and filled an invisible slot that vanished on reload (UX audit #1)
      if (!it.name || !SLOTS.some(s => s.match(it))) return;
      card.classList.add('plan');
      const box = document.createElement('div');
      box.className = 'tt-plan';
      box.innerHTML = planHtml(it);
      wirePlan(box, it);
      card.appendChild(box);
    },
  };

  renderSheet();
  render(); // redecorate the initial grid now that decorateCard exists
  if (shared) renderShare();
})();
