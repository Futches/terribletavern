const finder = (() => {
  const MOODS = [
    'Refreshing', 'Celebratory', 'Porch Sipper', 'Date Night',
    'Cozy', 'Adventurous', 'Contemplative', 'Nightcap',
    'Crowd Pleaser', 'Campfire', 'Dessert',
    'Day Drinking', 'Tailgating', 'Venting', 'Holiday Specials'
  ];

  const SPIRITS = [
    { label: 'Whiskey / Bourbon / Rye', value: 'Whiskey / Bourbon / Rye' },
    { label: 'Tequila / Mezcal',        value: 'Tequila / Mezcal' },
    { label: 'Gin',                     value: 'Gin' },
    { label: 'Rum',                     value: 'Rum' },
    { label: 'Vodka',                   value: 'Vodka' },
    { label: 'Spritz / Sparkling',      value: 'Spritz / Sparkling' },
    { label: 'Amaro / Bitter-Forward',  value: 'Amaro / Bitter-Forward' },
    { label: 'Brandy / Cognac',         value: 'Brandy / Cognac' },
    { label: 'Surprise me',             value: null },
  ];

  const SEQUENCES = [
    { label: 'Opening round',  value: 'First Round' },
    { label: 'Mid-evening',    value: 'Any Time' },
    { label: 'Aperitif',       value: 'Aperitif' },
    { label: 'Nightcap',       value: 'Nightcap' },
    { label: 'Any point',      value: null },
  ];

  function getSeason() {
    const m = new Date().getMonth();
    if (m <= 1 || m === 11) return 'Winter';
    if (m <= 4)             return 'Spring';
    if (m <= 7)             return 'Summer';
    return 'Fall';
  }

  let cocktails = [];
  let substitutions = {};
  let spiritSubs = {};
  let barIngredients = {};
  let easySubs = [];
  let categoryNotes = {};   // guidance for 'amaro', 'bitters', 'rum' with no bottle named
  let brandFamilies = {};   // brand name -> the substitutions.json key that covers it
  let myBar = new Set();
  let customBar = []; // [{name, category}]
  let tavernMode = false;
  let state = { mode: null, mood: [], spirit: [], sequence: [], pendingStart: false };
  const MAX_SELECT = 3;
  let results = [];
  let lastMenu = [];
  let myRecipes = [];            // drinks this device has written
  const MY_RECIPES_KEY = 'terribleTavernMyRecipes';
  let savedMenus = [];           // menus kept by name, newest save wins
  const SAVED_MENUS_KEY = 'terribleTavernMenus';
  // The name of the saved menu on screen, if the menu on screen is a saved one.
  // The printed menu heads itself with this instead of today's date.
  let currentMenuName = '';
  let searchMode = 'name';       // 'name' | 'ingredient'
  let recipeIngIndex = [];       // lazily built, powers ingredient autocomplete
  let resultIndex = 0;
  let history = [];

  async function loadData() {
    const params = new URLSearchParams(window.location.search);
    tavernMode = params.has('tavern');

    // GitHub Pages serves these with max-age=600 and no revalidation, so a phone
    // happily keeps a stale book for as long as it likes - a drink retagged or
    // added through Bar Admin simply did not arrive. These change whenever the
    // owner publishes, which no asset version can predict, so revalidate every
    // time: the ETag makes it a 304 and costs nothing when nothing has changed.
    const fresh = url => fetch(url, { cache: 'no-cache' });
    const [cRes, sRes, bRes, ssRes, esRes, brRes, cnRes] = await Promise.all([
      fresh('../data/cocktails.json'),
      fresh('../data/substitutions.json'),
      fresh('../data/bar-ingredients.json'),
      fresh('../data/spirit-subs.json'),
      fresh('../data/easy-substitutions.json'),
      fresh('../data/brands.json'),
      fresh('../data/category-notes.json').catch(() => null),
    ]);
    cocktails = await cRes.json();
    substitutions = await sRes.json();
    barIngredients = await bRes.json();
    spiritSubs = await ssRes.json();
    easySubs = await esRes.json();
    brandFamilies = await brRes.json();
    // Wording only. Missing notes must never stop the drinks from loading.
    try { categoryNotes = cnRes && cnRes.ok ? await cnRes.json() : {}; }
    catch(e) { console.error('category-notes.json did not load', e); categoryNotes = {}; }

    // myBar and customBar are reassigned below (and again when a guest enters
    // the tavern), so the matcher is handed getters rather than the values.
    M = TavernMatch.createMatcher({
      barIngredients, easySubs, brandFamilies,
      bar: () => myBar, customBar: () => customBar
    });

    // Your own recipes join the collection, so search, the guided flow and
    // makeability treat them exactly like the published ones. Not at the
    // tavern though: visiting shows the tavern's drinks, not your drafts.
    myRecipes = loadMyRecipes();
    if (!tavernMode && myRecipes.length) {
      cocktails = cocktails.concat(myRecipes.map(r => Object.assign({}, r, { _mine: true })));
    }

    const cleanCustom = list => (list || []).filter(i => i && i.name && i.category && i.category !== 'undefined');
    const ownCustom = () => cleanCustom(JSON.parse(localStorage.getItem('terribleTavernCustomBar') || '[]'));

    if (tavernMode) {
      try {
        const r = await fetch('../data/tavern-tonight.json?t=' + Date.now());
        const d = await r.json();
        myBar = new Set(d.items || []);
        // The tavern's own custom bottles, never the visitor's. A guest's saved
        // bar must not make the tavern look like it stocks something it doesn't.
        customBar = cleanCustom(d.custom);
        const banner = document.getElementById('tavern-banner');
        if (banner) banner.style.display = 'block';
      } catch(e) {
        tavernMode = false;
        myBar = new Set(JSON.parse(localStorage.getItem('terribleTavernBar') || '[]'));
        customBar = ownCustom();
      }
    } else {
      myBar = new Set(JSON.parse(localStorage.getItem('terribleTavernBar') || '[]'));
      customBar = ownCustom();
    }
    // Saved menus are the owner's planning tool, not part of the guest view.
    if (!tavernMode) {
      savedMenus = loadSavedMenus();
      await adoptPublishedMenus();
    }
    updateMyBarLabel();
    updateMyRecipesLabel();
    updateSavedMenusLabel();
  }

  // ── Your own recipes ──────────────────────────────────────────────────
  // Stored in the same shape as a published drink, so nothing downstream has
  // to know the difference.
  function loadMyRecipes() {
    try {
      const raw = JSON.parse(localStorage.getItem(MY_RECIPES_KEY) || '[]');
      return raw.filter(r => r && r.name && r.category && r.ingredients);
    } catch(e) { return []; }
  }

  function saveMyRecipes() {
    localStorage.setItem(MY_RECIPES_KEY, JSON.stringify(myRecipes));
  }

  function makeRecipe(f) {
    const moods = f.moods && f.moods.length ? f.moods : ['Crowd Pleaser'];
    return {
      name: f.name.trim(),
      category: f.category,
      spirits: f.category,
      ingredients: f.ingredients,
      method: f.method || '',
      glass: f.glass || '',
      notes: f.notes || '',
      season: f.season || 'All-Season',
      sequence: f.sequence || 'Any Time',
      moods,
      primary_mood: moods[0],
      mood_score: 4,   // unrated, but should not sink below the whole book
      attribution: f.attribution || ''
    };
  }

  // Menu names are typed by hand, so "Mike & Sue's" must not break the list.
  function escapeHtml(t) {
    return String(t).replace(/[&<>"]/g, c =>
      ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c]));
  }

  // ── Saved menus ───────────────────────────────────────────────────────
  // A saved menu is the drink NAMES, not a copy of the recipes: reopening
  // "Christmas 2026" next December should pick up every correction made to
  // those drinks since, not preserve the mistakes they had on the day.
  // The vibe and spirits that built it ride along so Replace keeps drawing
  // from the same pool it drew from originally.
  function loadSavedMenus() {
    try {
      const raw = JSON.parse(localStorage.getItem(SAVED_MENUS_KEY) || '[]');
      return raw.filter(m => m && m.name && (Array.isArray(m.drinks) || m.deleted));
    } catch(e) { return []; }
  }

  function writeSavedMenus() {
    try {
      localStorage.setItem(SAVED_MENUS_KEY, JSON.stringify(savedMenus));
    } catch(e) {
      // Storage full or blocked. The list still works for this session and is
      // re-read from the published file next time; never let this empty it.
      console.warn('Could not save menus to this device:', e);
    }
  }

  // The published file is how a menu reaches another device, and how a browser
  // that cleared its storage gets its menus back. Newest save wins, so a menu
  // just saved here is not overwritten by an older published copy - and a
  // deletion made here (kept as a tombstone) is not undone by one either.
  async function adoptPublishedMenus() {
    let published = [];
    try {
      const r = await fetch('../data/saved-menus.json', { cache: 'no-cache' });
      if (!r.ok) return;                 // 404 until the first publish: nothing to merge
      const d = await r.json();
      published = Array.isArray(d) ? d : (d.menus || []);
    } catch(e) { return; }               // offline, or the file is not there yet

    let changed = false;
    published.forEach(pm => {
      if (!pm || !pm.name || !Array.isArray(pm.drinks)) return;
      const mine = savedMenus.find(m => m.name === pm.name);
      if (!mine) { savedMenus.push(pm); changed = true; return; }
      if (String(pm.saved || '') > String(mine.saved || '')) {
        savedMenus[savedMenus.indexOf(mine)] = pm;
        changed = true;
      }
    });
    if (changed) writeSavedMenus();
  }

  // What the list and the Finder act on; tombstones are bookkeeping only.
  function liveMenus() { return savedMenus.filter(m => !m.deleted); }

  function updateSavedMenusLabel() {
    const el = document.getElementById('saved-menus-label');
    const n = liveMenus().length;
    if (el) el.textContent = n ? `Saved Menus (${n})` : 'Saved Menus';
    const btn = document.getElementById('saved-menus-btn');
    // Nothing of the owner's planning belongs in the guest view.
    if (btn) btn.style.display = tavernMode ? 'none' : '';
  }

  function defaultMenuName() {
    const when = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    const vibe = state.mood.length ? state.mood[0] : '';
    const base = vibe ? `${vibe} - ${when}` : `Menu - ${when}`;
    // Saving twice in a day should not silently overwrite the morning's work.
    if (!liveMenus().some(m => m.name === base)) return base;
    for (let i = 2; i < 50; i++) {
      const tryName = `${base} (${i})`;
      if (!liveMenus().some(m => m.name === tryName)) return tryName;
    }
    return base;
  }

  // Reached from the menu screen as often as from the welcome screen, so Back
  // goes to whichever he came from rather than always dumping him at the start.
  function backFromSavedMenus() {
    if (lastMenu.length) showStep('step-menu');
    else restart();
  }

  function openSavedMenus() {
    // A name left over from a previous visit would be offered for a different
    // menu, so start from the default each time.
    const input = document.getElementById('saved-menu-name');
    if (input) input.value = '';
    renderSavedMenus();
    showStep('step-savedmenus');
  }

  function saveThisMenu() {
    const input = document.getElementById('saved-menu-name');
    const msg = document.getElementById('saved-menu-msg');
    const name = (input.value || '').trim();
    if (!lastMenu.length) { msg.textContent = 'There is no menu on screen to save.'; return; }
    if (!name) { msg.textContent = 'Give it a name first.'; input.focus(); return; }

    const record = {
      name,
      saved: new Date().toISOString(),
      mood: state.mood.slice(),
      spirit: state.spirit.slice(),
      sequence: state.sequence.slice(),
      drinks: lastMenu.reduce((all, g) => all.concat(g.drinks.map(d => d.name)), [])
    };
    const at = savedMenus.findIndex(m => m.name === name);
    if (at === -1) savedMenus.push(record);
    else savedMenus[at] = record;        // same name, newer save: replace it, tombstone included

    currentMenuName = name;            // what is on screen is now this menu
    writeSavedMenus();
    updateSavedMenusLabel();
    renderSavedMenus();
    document.getElementById('saved-menu-msg').textContent =
      `Saved "${name}" to this device. Publish it from Bar Admin to keep it for good.`;
  }

  // Drinks whose names were misspelled when a menu may have been saved.
  const RENAMED = { 'Dangerous Liason': 'Dangerous Liaison', 'Madamoiselle': 'Mademoiselle',
                    'Unlikey Duo': 'Unlikely Duo' };

  function openSavedMenu(name) {
    const rec = liveMenus().find(m => m.name === name);
    if (!rec) return;
    // Restore what built it, so Replace draws from the same pool as before.
    state.mood = (rec.mood || []).slice();
    state.spirit = (rec.spirit || []).slice();
    state.sequence = (rec.sequence || []).slice();
    state.mode = 'menu';

    const menu = [];
    const missing = [];
    rec.drinks.forEach(dn => {
      const drink = cocktails.find(d => d.name === (RENAMED[dn] || dn));
      if (!drink) { missing.push(dn); return; }
      const dressed = Object.assign({}, drink, {
        _menuEligibility: Object.assign({}, menuEligibility(drink), { eligible: true })
      });
      const group = menu.find(g => g.category === drink.category);
      if (group) group.drinks.push(dressed);
      else menu.push({ category: drink.category, drinks: [dressed], bench: [], retired: [] });
    });

    // Sections in the usual order, whatever order the names were saved in.
    const order = SPIRITS.filter(x => x.value !== null).map(x => x.value);
    menu.sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category));

    // Replace needs something to deal. Draw each section's bench from its own
    // pool, minus whatever the saved menu already put on the card.
    menu.forEach(g => {
      const onMenu = new Set(g.drinks.map(d => d.name));
      g.bench = poolForCategory(g.category, g.drinks.length + 1)
        .filter(d => !onMenu.has(d.name))
        .map(d => Object.assign({}, d, { _menuEligibility: menuEligibility(d) }));
    });

    currentMenuName = rec.name;
    renderMenu(menu);
    showStep('step-menu');
    const note = document.getElementById('menu-saved-note');
    if (note) {
      note.textContent = missing.length
        ? `"${rec.name}" - ${missing.length} drink${missing.length === 1 ? '' : 's'} `
          + `no longer in the book: ${missing.join(', ')}`
        : `"${rec.name}", saved ${new Date(rec.saved).toLocaleDateString('en-US',
            { month: 'long', day: 'numeric', year: 'numeric' })}`;
      note.style.display = 'block';
    }
  }

  function deleteSavedMenu(name) {
    const rec = savedMenus.find(m => m.name === name && !m.deleted);
    if (!rec) return;
    if (!window.confirm(`Delete the saved menu "${name}"?`)) return;
    // Kept as a tombstone, newer than the published copy, so loading the page
    // again does not quietly bring it back from the site.
    savedMenus[savedMenus.indexOf(rec)] =
      { name: name, saved: new Date().toISOString(), deleted: true };
    writeSavedMenus();
    updateSavedMenusLabel();
    renderSavedMenus();
  }

  function renderSavedMenus() {
    const box = document.getElementById('saved-menu-save-box');
    const input = document.getElementById('saved-menu-name');
    const msg = document.getElementById('saved-menu-msg');
    if (msg) msg.textContent = '';
    // Only offer to save when there is a menu on screen to save.
    if (box) box.style.display = lastMenu.length ? '' : 'none';
    if (input && lastMenu.length && !input.value) input.value = defaultMenuName();

    const list = document.getElementById('savedmenus-list');
    list.innerHTML = '';
    const menus = liveMenus().slice().sort((a, b) => String(b.saved || '').localeCompare(String(a.saved || '')));
    if (!menus.length) {
      list.innerHTML = '<p class="search-empty">No saved menus yet. Build a menu, then save it from here.</p>';
      return;
    }
    menus.forEach(m => {
      const card = document.createElement('div');
      card.className = 'myrecipe-card';
      const when = m.saved
        ? new Date(m.saved).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
        : '';
      const n = m.drinks.length;
      const vibe = (m.mood || []).join(', ');
      card.innerHTML = `
        <div class="myrecipe-name">${escapeHtml(m.name)}</div>
        <div class="myrecipe-meta">${n} drink${n === 1 ? '' : 's'}${vibe ? ' · ' + escapeHtml(vibe) : ''}${when ? ' · ' + when : ''}</div>
        <div class="myrecipe-actions">
          <button class="myrecipe-btn" data-act="open">Open</button>
          <button class="myrecipe-btn delete" data-act="delete">Delete</button>
        </div>`;
      card.querySelector('[data-act="open"]').addEventListener('click', () => openSavedMenu(m.name));
      card.querySelector('[data-act="delete"]').addEventListener('click', () => deleteSavedMenu(m.name));
      list.appendChild(card);
    });
  }

  function updateMyBarLabel() {
    const label = document.getElementById('my-bar-label');
    if (!label) return;
    const total = myBar.size + customBar.length;
    if (tavernMode) {
      label.textContent = `🍸 Tonight's Bar (${myBar.size} items)`;
    } else {
      label.textContent = total > 0 ? `My Bar (${total} items)` : 'Set Up My Bar';
    }
  }

  // The matcher lives in js/matching.js so tavern-admin can use the same one.
  // It is built after the data loads; these names forward to it.
  let M = null;
  const keywordMatches       = (a,b)   => M.keywordMatches(a,b);
  const familyCovers         = s       => M.familyCovers(s);
  const isIceFormat          = s       => M.isIceFormat(s);
  const ownedBaseSpirits     = ()      => M.ownedBaseSpirits();
  const namesSpecificBottle  = (s,f)   => M.namesSpecificBottle(s,f);
  const ingredientMatch      = s       => M.ingredientMatch(s);
  const ingredientAvailable  = s       => M.ingredientAvailable(s);
  const ingredientInBar      = s       => M.ingredientInBar(s);
  const drinkMakeability     = d       => M.drinkMakeability(d);
  const isEasilySubstitutable= s       => M.isEasilySubstitutable(s);
  const menuEligibility      = d       => M.menuEligibility(d);
  const parseIngredients     = r       => M.parseIngredients(r);
  const stripQuantity        = s       => M.stripQuantity(s);

  // Builds a section's candidates in order of preference. It accumulates rather
  // than stopping at the first non-empty attempt: a single in-season match used
  // to end the search, which is how a holiday Gin section showed one drink while
  // Figgin' Festive sat excluded for being tagged Fall.
  // ---- How one eligible drink beats another --------------------------------
  // mood_score carries three values across the whole book and over half the
  // drinks share one of them, so on its own it leaves most of a section tied
  // and the tie falls to the order the drinks happen to sit in the file: the
  // same unremarkable menu every time you build one. Score the fit from what
  // the record actually knows, then pick for variety so a section is not the
  // same drink twice.

  const MENU_JITTER = 1.5;   // enough to reshuffle near-equals, not to promote a bad fit

  // method is free text - 186 spellings of seven or so techniques. Order
  // matters: a muddled drink is usually shaken too, and the muddling is the
  // part that makes it unlike its neighbour.
  const TECHNIQUES = [
    [/\bmuddl/i,                     'muddled'],
    [/\bblend/i,                     'blended'],
    [/\bthrow/i,                     'thrown'],
    [/\b(hot|warm|heated|steam)\b/i, 'hot'],
    [/\b(build|pour)/i,              'built'],
    [/\bshak/i,                      'shaken'],
    [/\bstir/i,                      'stirred'],
  ];
  function techniqueOf(drink) {
    const m = String(drink.method || '');
    for (const t of TECHNIQUES) if (t[0].test(m)) return t[1];
    return 'other';
  }

  // "Coupe or Rocks glass" is a coupe for this purpose.
  function glassOf(drink) {
    return String(drink.glass || '').split(/\s+or\s+/i)[0].trim().toLowerCase();
  }

  const ingKeyCache = new Map();
  function ingredientKeys(drink) {
    if (ingKeyCache.has(drink.name)) return ingKeyCache.get(drink.name);
    const set = new Set(parseIngredients(drink.ingredients)
      .map(i => stripQuantity(i).toLowerCase()).filter(Boolean));
    ingKeyCache.set(drink.name, set);
    return set;
  }

  function fitScore(drink, elig) {
    let fit = drink.mood_score || 3;
    // A drink whose PRIMARY mood is the one asked for IS that vibe, rather than
    // merely admitting to it. Every drink carries the field and nothing read it.
    if (state.mood.length && state.mood.includes(drink.primary_mood)) fit += 3;
    // No drink names Holiday Specials, Day Drinking, Tailgating or Venting as
    // its primary mood, so the bonus above is dead for four of the fifteen
    // vibes. How FEW moods a drink claims says the same thing and always
    // works: one tagged only Holiday Specials is more a Christmas drink than
    // one that also answers to five other things.
    if (state.mood.length) fit += 3 / Math.max(1, (drink.moods || []).length);
    // An exact season or serving beats an All-Season, Any Time catch-all.
    if (drink.season === getSeason()) fit += 2;
    if (state.sequence.length && state.sequence.includes(drink.sequence)) fit += 1;
    // Pourable leads, and an easy swap beats a real gap. Far above anything the
    // variety penalty below can claw back, so neither is ever overturned.
    if (elig.makeable) fit += 100;
    else if (elig.substituted) fit += 50;
    return fit;
  }

  // What a drink loses for being too much like one already in the section.
  // At most 5.5 per neighbour, so it reorders equals and nothing more.
  function samenessPenalty(drink, chosen) {
    if (!chosen.length) return 0;
    const tech = techniqueOf(drink), glass = glassOf(drink), keys = ingredientKeys(drink);
    let p = 0;
    chosen.forEach(c => {
      if (techniqueOf(c) === tech) p += 1.5;
      if (glassOf(c) === glass) p += 1.0;
      const ck = ingredientKeys(c);
      let shared = 0;
      keys.forEach(k => { if (ck.has(k)) shared++; });
      const union = keys.size + ck.size - shared;
      if (union) p += 3 * (shared / union);
    });
    return p;
  }

  // Best first, then the best of what is left that is not another of the same.
  function pickForSection(ranked, want) {
    const rest = ranked.slice();
    const chosen = [];
    while (chosen.length < want && rest.length) {
      let bi = 0, bv = -Infinity;
      rest.forEach((d, i) => {
        const v = d._fit - samenessPenalty(d, chosen);
        if (v > bv) { bv = v; bi = i; }
      });
      chosen.push(rest.splice(bi, 1)[0]);
    }
    return { chosen: chosen, rest: rest };   // rest keeps its ranking for Replace
  }

  function poolForCategory(category, minWanted) {
    const season = getSeason();
    const want = minWanted || 1;
    // Season and occasion loosen to fill a thin section. The vibe does not:
    // padding Holiday Specials with ordinary drinks put a Martini in the
    // Christmas menu, which is the fault we fixed in the guided flow.
    const keepingVibe = [
      { mood: state.mood, sequence: state.sequence, season: true },
      { mood: state.mood, sequence: [],             season: true },
      { mood: state.mood, sequence: state.sequence, season: false },
      { mood: state.mood, sequence: [],             season: false },
    ];
    const out = [];
    const seen = new Set();
    const gather = a => {
      cocktails.forEach(d => {
        if (d.category !== category || seen.has(d.name)) return;
        const seasonOk = !a.season || d.season === season || d.season === 'All-Season';
        const moodOk   = !a.mood.length     || a.mood.some(m => d.moods.includes(m));
        const seqOk    = !a.sequence.length || a.sequence.some(s => d.sequence === s || d.sequence === 'Any Time');
        if (seasonOk && moodOk && seqOk) { seen.add(d.name); out.push(d); }
      });
    };
    for (const a of keepingVibe) {
      gather(a);
      if (out.length >= want) return out;
    }
    // Only when the chosen vibe has nothing at all in this spirit.
    if (out.length === 0) gather({ mood: [], sequence: [], season: false });
    return out;
  }

  function buildMenu() {
    // A freshly built menu is nobody's saved menu until it is saved.
    currentMenuName = '';
    const spiritOrder = SPIRITS.filter(s => s.value !== null).map(s => s.value);
    const spiritsToUse = state.spirit.length > 0
      ? spiritOrder.filter(v => state.spirit.includes(v))
      : spiritOrder;
    const perCap = state.spirit.length > 0 ? 3 : 2;

    const menu = [];
    spiritsToUse.forEach(category => {
      const pool = poolForCategory(category, perCap);
      let ranked = pool
        .map(d => ({ d, elig: menuEligibility(d) }))
        .filter(x => x.elig.eligible)
        .map(x => Object.assign({}, x.d, {
          _menuEligibility: x.elig,
          _fit: fitScore(x.d, x.elig) + Math.random() * MENU_JITTER
        }))
        .sort((a, b) => b._fit - a._fit);

      // Pourable drinks fill the slots first. If there are not enough — a
      // curated list like Holiday Specials leans on eggnog and mulled wine, so
      // almost nothing clears outright — top up with the nearest misses rather
      // than hand back a bare section. Same ladder Replace uses, and the badge
      // still says what is short.
      if (ranked.length < perCap) {
        const already = new Set(ranked.map(d => d.name));
        const nearMisses = pool
          .filter(d => !already.has(d.name))
          .map(d => ({ d, miss: parseIngredients(d.ingredients).filter(i => !ingredientAvailable(i)) }))
          .filter(x => x.miss.length)
          .sort((a, b) => (a.miss.length - b.miss.length) || (b.d.mood_score - a.d.mood_score))
          .map(x => Object.assign({}, x.d, {
            _menuEligibility: { eligible: true, makeable: false, substituted: false, missing: x.miss },
            // No pourable bonus, so these stay below everything above however
            // well they fit; among themselves the nearest miss still leads.
            _fit: fitScore(x.d, { makeable: false, substituted: false })
                  - 2 * x.miss.length + Math.random() * MENU_JITTER
          }));
        ranked = ranked.concat(nearMisses).sort((a, b) => b._fit - a._fit);
      }

      if (ranked.length === 0) return;  // nothing in this spirit fits at all
      // Keep the whole ranked list, not just what fits: Replace draws from the rest.
      const picked = pickForSection(ranked, perCap);
      menu.push({ category, drinks: picked.chosen,
                  bench: picked.rest, retired: [] });
    });
    return menu;
  }

  // Swap one drink for the next best in the same section. Prefers the ranked
  // bench; when that runs dry, reaches for drinks whose only gaps are ones the
  // bar can stand in for, nearest-miss first.
  function replaceMenuDrink(categoryName, slot) {
    const group = lastMenu.find(g => g.category === categoryName);
    if (!group) return;
    const outgoing = group.drinks[slot];
    if (!outgoing) return;

    let incoming = null;

    // Anything already on the menu is not a replacement, however it got there.
    const onMenu = new Set(lastMenu.flatMap(g => g.drinks.map(d => d.name)));
    while (group.bench.length && onMenu.has(group.bench[0].name)) group.bench.shift();

    if (group.bench.length) {
      incoming = group.bench.shift();                    // next best still unseen
    } else {
      // Bench spent. Reach for the nearest misses — drinks short the fewest
      // things — but only ones not already offered, so this keeps finding new
      // suggestions instead of flip-flopping between two.
      const seen = new Set([
        ...lastMenu.flatMap(g => g.drinks.map(d => d.name)),
        ...group.retired.map(d => d.name)
      ]);
      const nextBest = poolForCategory(categoryName, 99)
        .filter(d => !seen.has(d.name))
        .map(d => ({ d, miss: parseIngredients(d.ingredients).filter(i => !ingredientAvailable(i)) }))
        .filter(x => x.miss.length)
        .sort((a, b) => (a.miss.length - b.miss.length) || (b.d.mood_score - a.d.mood_score))[0];
      if (nextBest) {
        incoming = Object.assign({}, nextBest.d, {
          _menuEligibility: { eligible: true, makeable: false, substituted: false, missing: nextBest.miss }
        });
      } else if (group.retired.length) {
        incoming = group.retired.shift();                // everything seen: start again
      }
    }

    if (!incoming) { flashNoReplacement(categoryName, slot); return; }
    group.drinks[slot] = incoming;
    group.retired.push(outgoing);
    renderMenu(lastMenu);
  }

  // Delete is not Replace: nothing comes in behind it, and the drink is gone
  // for this menu. When a category empties its heading goes too - a "GIN" with
  // nothing under it is a leftover, not an option.
  function deleteMenuDrink(categoryName, slot) {
    const gi = lastMenu.findIndex(g => g.category === categoryName);
    if (gi === -1) return;
    const group = lastMenu[gi];
    const gone = group.drinks[slot];
    if (!gone) return;
    group.drinks.splice(slot, 1);
    // It can still come back via Replace, so retire it rather than drop it.
    group.retired.push(gone);
    if (!group.drinks.length) lastMenu.splice(gi, 1);
    renderMenu(lastMenu);
  }

  // Adding by name is a deliberate choice, so the drink goes on whether or not
  // the bar can pour it. The badge still says what is short, same as any other
  // card the menu padded in.
  function addDrinkToMenu(name) {
    const drink = cocktails.find(d => d.name === name);
    if (!drink) return;
    if (lastMenu.some(g => g.drinks.some(d => d.name === name))) return;

    // Work the badge out exactly as the flow does, or a hand-added card
    // disagrees with the ones beside it - with no bar set up the flow's cards
    // all read as pourable and this one would read as short. Force eligible:
    // asking for it by name is the decision, pourability is not the test.
    const dressed = Object.assign({}, drink, {
      _menuEligibility: Object.assign({}, menuEligibility(drink), { eligible: true })
    });

    placeDrinkInSection(dressed);
    renderMenu(lastMenu);
    // Redraw the list first so the one just added reads "On menu", then say so
    // - the redraw clears the message, so the order matters.
    onMenuAddSearch(document.getElementById('menu-add-input').value);
    const msg = document.getElementById('menu-add-msg');
    if (msg) msg.textContent = `${drink.name} added to ${drink.category}.`;
  }

  // Put a drink under its own spirit, making the section if the menu has none -
  // it may never have existed, or the owner may have deleted it.
  function placeDrinkInSection(dressed) {
    const group = lastMenu.find(g => g.category === dressed.category);
    if (group) {
      group.drinks.push(dressed);
      // It is on the menu now, so it must not also be waiting to be dealt by
      // Replace - that put the same drink on twice.
      group.bench = group.bench.filter(d => d.name !== dressed.name);
      group.retired = group.retired.filter(d => d.name !== dressed.name);
      return;
    }
    const order = SPIRITS.filter(x => x.value !== null).map(x => x.value);
    const fresh = { category: dressed.category, drinks: [dressed], bench: [], retired: [] };
    const at = lastMenu.findIndex(g => order.indexOf(g.category) > order.indexOf(dressed.category));
    if (at === -1) lastMenu.push(fresh); else lastMenu.splice(at, 0, fresh);
  }

  // ---- What the menu on screen is short of ---------------------------------
  // Not the Bar Admin list: that ranks the whole book by what unlocks the most.
  // Here the drinks are already chosen, so the question is simply what these
  // ones need. Grouped by ingredient, commonest first, and split into what can
  // be bought and what has to be made - a mulled wine reduction is not shopping.

  let menuShopping = null;

  function menuShoppingList() {
    const need = new Map();           // ingredient -> drinks on the menu wanting it
    lastMenu.forEach(g => g.drinks.forEach(d => {
      drinkMakeability(d).missing.forEach(ing => {
        const label = stripQuantity(ing) || ing;
        const key = label.toLowerCase();
        if (!need.has(key)) need.set(key, { label, raw: ing, drinks: [] });
        if (!need.get(key).drinks.includes(d.name)) need.get(key).drinks.push(d.name);
      });
    }));

    // Can any single bottle the bar list offers answer this? If not, it is a
    // house prep and belongs under "to make".
    const items = [];
    try {
      for (const tier of Object.values(barIngredients))
        for (const list of Object.values(tier.categories || {}))
          for (const it of list) if (!myBar.has(it.name)) items.push(it);
    } catch (e) { /* no catalogue: everything falls to "to make" */ }

    const buy = [], make = [];
    need.forEach(entry => {
      const bottle = items.find(it => {
        const solo = new Set([it.name]);
        const M = TavernMatch.createMatcher({
          barIngredients: { only: { categories: { all: [it] } } },
          easySubs, brandFamilies, bar: () => solo, customBar: () => []
        });
        return M.ingredientAvailable(entry.raw);
      });
      (bottle ? buy : make).push(Object.assign({ bottle: bottle && bottle.name }, entry));
    });
    const order = (a, b) => b.drinks.length - a.drinks.length || a.label.localeCompare(b.label);
    buy.sort(order); make.sort(order);
    const onMenu = lastMenu.reduce((n, g) => n + g.drinks.length, 0);
    const pourable = lastMenu.reduce((n, g) =>
      n + g.drinks.filter(d => drinkMakeability(d).makeable).length, 0);
    return { buy, make, onMenu, pourable };
  }

  function openMenuShopping() {
    menuShopping = menuShoppingList();
    const s = menuShopping;
    document.getElementById('menu-shop-msg').textContent = '';
    document.getElementById('menu-shop-sub').textContent =
      `${s.pourable} of ${s.onMenu} on your menu are pourable now.`;

    const esc = t => String(t).replace(/[&<>"]/g, c =>
      ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c]));
    const rows = list => list.map(x => {
      const who = x.drinks.length === 1 ? x.drinks[0] : x.drinks.length + ' drinks';
      const named = x.bottle && x.bottle.toLowerCase() !== x.label.toLowerCase()
        ? `<span class="ms-as">${esc(x.bottle)}</span>` : '';
      return `<div class="ms-row"><span class="ms-name">${esc(x.label)}${named}</span>` +
             `<span class="ms-note">${esc(who)}</span></div>`;
    }).join('');

    let html = '';
    if (!s.buy.length && !s.make.length) {
      html = '<p class="menu-shop-sub">Nothing missing - you can pour every drink on this menu.</p>';
    } else {
      if (s.buy.length) html += '<h4 class="ms-head">To buy</h4>' + rows(s.buy);
      if (s.make.length) html += '<h4 class="ms-head">To make</h4>' +
        '<p class="menu-shop-sub">No bottle covers these.</p>' + rows(s.make);
    }
    document.getElementById('menu-shop-results').innerHTML = html;
    document.getElementById('menu-shop-share').style.display =
      (s.buy.length || s.make.length) ? '' : 'none';
    document.getElementById('menu-shop-modal').style.display = 'flex';
  }

  function closeMenuShopping() {
    document.getElementById('menu-shop-modal').style.display = 'none';
  }

  function menuShoppingText() {
    const s = menuShopping;
    if (!s) return '';
    const L = ['Terrible Tavern - for tonight\'s menu',
               `${s.pourable} of ${s.onMenu} pourable now.`, ''];
    const block = (title, list) => {
      if (!list.length) return;
      L.push(title);
      list.forEach(x => L.push(`  - ${x.label}${x.bottle && x.bottle.toLowerCase() !== x.label.toLowerCase()
        ? ' (' + x.bottle + ')' : ''} - ${x.drinks.join(', ')}`));
      L.push('');
    };
    block('TO BUY', s.buy);
    block('TO MAKE (no bottle covers these)', s.make);
    return L.join('\n').trim();
  }

  async function shareMenuShopping() {
    const msg = document.getElementById('menu-shop-msg');
    const text = menuShoppingText();
    if (!text) { msg.textContent = 'Nothing to copy.'; return; }
    try {
      if (navigator.share) { await navigator.share({ title: 'What I need', text }); return; }
      await navigator.clipboard.writeText(text);
      msg.textContent = 'Copied.';
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      msg.textContent = 'Could not copy - select the list and copy it by hand.';
    }
  }

  // afterHold is the press-and-hold on a card's Replace, which reaches the same
  // picker without scrolling to the foot of a long menu.
  function openAddToMenu(afterHold) {
    const input = document.getElementById('menu-add-input');
    input.value = '';
    document.getElementById('menu-add-results').innerHTML = '';
    document.getElementById('menu-add-msg').textContent = '';
    document.getElementById('menu-add-modal').style.display = 'flex';
    if (!afterHold) { setTimeout(() => input.focus(), 50); return; }
    // The finger that held Replace is still down, and the click it sends on
    // lifting would land on whatever the modal just put under it.
    const box = document.getElementById('menu-add-box');
    box.style.pointerEvents = 'none';
    setTimeout(() => { box.style.pointerEvents = ''; }, 400);
    setTimeout(() => input.focus(), 450);
  }

  function closeAddToMenu() {
    document.getElementById('menu-add-modal').style.display = 'none';
  }

  function onMenuAddSearch(query) {
    const list = document.getElementById('menu-add-results');
    const msg = document.getElementById('menu-add-msg');
    list.innerHTML = '';
    msg.textContent = '';
    const q = query.trim().toLowerCase();
    if (q.length < 2) return;

    const onMenu = new Set(lastMenu.flatMap(g => g.drinks.map(d => d.name)));
    const matches = cocktails.filter(d => d.name.toLowerCase().includes(q)).slice(0, 15);
    if (!matches.length) { msg.textContent = 'No drink by that name.'; return; }

    matches.forEach(d => {
      const li = document.createElement('li');
      li.className = 'search-result-item menu-add-row';
      const label = document.createElement('span');
      label.className = 'menu-add-name';
      label.innerHTML = `<span class="menu-add-drink"></span><span class="menu-add-cat"></span>`;
      label.querySelector('.menu-add-drink').textContent = d.name;
      label.querySelector('.menu-add-cat').textContent = d.category;
      li.appendChild(label);

      const btn = document.createElement('button');
      btn.className = 'menu-card-btn';
      const already = onMenu.has(d.name);
      btn.textContent = already ? 'On menu' : 'Add';
      btn.disabled = already;
      if (!already) btn.addEventListener('click', () => addDrinkToMenu(d.name));
      li.appendChild(btn);
      list.appendChild(li);
    });
  }

  // Tap and press-and-hold on one button. The click a touch sends on lifting is
  // swallowed after a hold, so one gesture never does both things, and a finger
  // that slides off the button cancels rather than firing.
  const LONG_PRESS_MS = 500;
  const LONG_PRESS_SLOP = 14;   // a thumb wanders; a scroll travels much further
  function wireLongPress(btn, onTap, onHold) {
    let timer = null, held = false, pressAt = 0, x0 = 0, y0 = 0;
    const clear = () => { if (timer) clearTimeout(timer); timer = null; };
    const start = (x, y) => {
      clear();
      held = false;
      pressAt = Date.now();
      x0 = x; y0 = y;
      timer = setTimeout(() => { timer = null; held = true; onHold(); }, LONG_PRESS_MS);
    };
    const strayed = (x, y) =>
      Math.abs(x - x0) > LONG_PRESS_SLOP || Math.abs(y - y0) > LONG_PRESS_SLOP;

    btn.addEventListener('touchstart', e => {
      const t = e.touches[0];
      if (t) start(t.clientX, t.clientY);
    }, { passive: true });
    btn.addEventListener('touchmove', e => {
      const t = e.touches[0];
      if (t && strayed(t.clientX, t.clientY)) clear();
    }, { passive: true });
    btn.addEventListener('touchend', clear);
    btn.addEventListener('touchcancel', () => { clear(); held = false; });

    btn.addEventListener('mousedown', e => { if (e.button === 0) start(e.clientX, e.clientY); });
    btn.addEventListener('mouseup', clear);
    btn.addEventListener('mouseleave', clear);

    // iOS raises its own text-selection menu on a long press; the page's
    // gesture is the point here.
    btn.addEventListener('contextmenu', e => e.preventDefault());

    btn.addEventListener('click', e => {
      e.stopPropagation();
      clear();
      // Swallow the click after a hold, and after a press that ran long but
      // strayed too far to count: somebody holding for the picker and wobbling
      // should get nothing, never a swap of the menu they are trying to keep.
      const wasLong = held || (pressAt && Date.now() - pressAt >= LONG_PRESS_MS);
      held = false;
      pressAt = 0;
      if (wasLong) return;
      onTap();
    });
  }

  function flashNoReplacement(categoryName, slot) {
    const card = document.querySelector(
      `.menu-drink-card[data-cat="${CSS.escape(categoryName)}"][data-slot="${slot}"]`);
    if (!card) return;
    const btn = card.querySelector('.menu-replace-btn');
    if (!btn) return;
    const was = btn.textContent;
    btn.textContent = 'Nothing else here';
    btn.disabled = true;
    setTimeout(() => { btn.textContent = was; btn.disabled = false; }, 1800);
  }

  function showStep(id) {
    document.querySelectorAll('.finder-step').forEach(el => el.classList.remove('active'));
    document.getElementById(id).classList.add('active');
    window.scrollTo(0, 0);
  }

  function buildOptions(containerId, items, continueBtnId, onAdvance) {
    const container = document.getElementById(containerId);
    const continueBtn = document.getElementById(continueBtnId);
    container.innerHTML = '';
    continueBtn.style.display = 'none';
    const selected = new Set();

    items.forEach(item => {
      const value = typeof item === 'string' ? item : item.value;
      const label = typeof item === 'string' ? item : item.label;
      const btn = document.createElement('button');
      btn.className = 'option-btn';
      btn.textContent = label;

      if (value === null) {
        // Wildcard option (e.g. "Surprise me") — bypasses multi-select entirely
        btn.addEventListener('click', () => onAdvance([]));
      } else {
        btn.addEventListener('click', () => {
          if (selected.has(value)) {
            selected.delete(value);
            btn.classList.remove('selected');
          } else {
            if (selected.size >= MAX_SELECT) return;
            selected.add(value);
            btn.classList.add('selected');
          }
          continueBtn.style.display = selected.size > 0 ? 'block' : 'none';
        });
      }
      container.appendChild(btn);
    });

    continueBtn.onclick = () => onAdvance(Array.from(selected));
  }

  function filterWith(moods, spirits, sequences, useSeason, requireMakeable) {
    const season = getSeason();
    const filtered = cocktails.filter(d => {
      const seasonOk = !useSeason || d.season === season || d.season === 'All-Season';
      const moodOk   = !moods.length     || moods.some(m => d.moods.includes(m));
      const spiritOk = !spirits.length   || spirits.includes(d.category);
      const seqOk    = !sequences.length || sequences.some(s => d.sequence === s || d.sequence === 'Any Time');
      const makeOk   = !requireMakeable || drinkMakeability(d).makeable;
      return seasonOk && moodOk && spiritOk && seqOk && makeOk;
    });

    // Your own drinks sit among the good ones rather than behind the whole
    // database, and win ties, so you actually meet what you wrote.
    return filtered.sort((a, b) =>
      (b.mood_score - a.mood_score) || ((b._mine ? 1 : 0) - (a._mine ? 1 : 0)));
  }

  function filter() {
    const barIsSetUp = myBar.size > 0 || customBar.length > 0;
    const attempts = [
      // Season and occasion are inferred, so they give way first.
      () => filterWith(state.mood, state.spirit, state.sequence, true,  barIsSetUp),
      () => filterWith(state.mood, state.spirit, [],             true,  barIsSetUp),
      () => filterWith(state.mood, state.spirit, state.sequence, false, barIsSetUp),
      () => filterWith(state.mood, state.spirit, [],             false, barIsSetUp),
      // Vibe and spirit were both asked for outright, so they outrank being
      // pourable. A holiday drink you are one bottle short of beats a margarita
      // you can make, and the badge says plainly what is missing.
      () => filterWith(state.mood, state.spirit, state.sequence, true,  false),
      () => filterWith(state.mood, state.spirit, [],             true,  false),
      () => filterWith(state.mood, state.spirit, state.sequence, false, false),
      () => filterWith(state.mood, state.spirit, [],             false, false),
      // Last resorts: give up the vibe, then the spirit. Reached only when the
      // pairing has no drink at all, or nothing was chosen ("Surprise me").
      () => filterWith([],         state.spirit, [],             false, barIsSetUp),
      () => filterWith([],         state.spirit, [],             false, false),
      () => filterWith(state.mood, [],            [],             false, false),
      () => filterWith([],         [],            [],             false, false),
    ];
    // The first eight rungs all keep the vibe and spirit that were asked for;
    // they only loosen season, occasion and makeability. Those ACCUMULATE, the
    // same way poolForCategory does, because stopping at the first non-empty one
    // hid the rest of a curated list: Holiday Specials + Whiskey answered
    // "Result 1 of 1" with Cold Fashioned while three other Christmas whiskey
    // drinks, each a bottle or two short, were never offered. Ladder order is
    // kept, so pourable and in-season still come first.
    const KEEP_ASKING_FOR = 8;
    const out = [];
    const seen = new Set();
    const take = rungs => {
      for (const attempt of rungs)
        for (const d of attempt()) {
          if (seen.has(d.name)) continue;
          seen.add(d.name);
          out.push(d);
        }
    };
    // Season and occasion loosen freely inside a tier - never stop part-way
    // through one, or an out-of-season drink is lost to an in-season sibling.
    // That is how Figgin' Festive, tagged Fall, kept falling out of a Christmas
    // list. Only the pourable/not boundary is a place to stop.
    take(attempts.slice(0, 4));                       // what you can pour
    if (out.length < KEEP_ASKING_FOR) take(attempts.slice(4, 8));  // and what you are short of
    if (out.length > 0) return out;
    // Last resorts give up the vibe or the spirit, so they must not be blended
    // into the above - one of them alone is the answer.
    for (const attempt of attempts.slice(8)) {
      const r = attempt();
      if (r.length > 0) return r;
    }
    return [];
  }


  function buildRecipeIngredientIndex() {
    const seen = new Set();
    (cocktails || []).forEach(drink => {
      parseIngredients(drink.ingredients).forEach(ing => {
        const name = stripQuantity(ing);
        if (name && name.length > 2) seen.add(name);
      });
    });
    return Array.from(seen).sort();
  }

  // Longest key first, so "white rum" wins over "rum" and "rye whiskey" over "rye".
  const subWordRe = kw =>
    new RegExp(`(?<![a-z])${kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z])`, 'i');
  const byLengthDesc = o => Object.keys(o).filter(k => k[0] !== '_').sort((a, b) => b.length - a.length);
  const subWordReD = kw => subWordRe(deaccent(kw));

  // Every bottle the bar knows declares its family. If that family has advice,
  // a named bottle inherits it - Calvados is a brandy, so the brandy note
  // applies. No second list to maintain; this is data the bar already holds.
  function familySubFromBar(lower) {
    try {
      for (const tier of Object.values(barIngredients)) {
        if (!tier.categories) continue;
        for (const items of Object.values(tier.categories)) {
          for (const item of items) {
            if (!item.base || !item.match) continue;
            if (!item.match.some(kw => keywordMatches(kw, lower))) continue;
            for (const b of item.base) {
              const fam = b === 'whisky' ? 'whiskey' : b;
              if (substitutions[fam]) return substitutions[fam];
            }
          }
        }
      }
    } catch(e) { /* no family advice */ }
    return null;
  }

  // Last resort, shaped by what kind of ingredient it is. The rule is that a
  // drink we have already told you is short something must always offer a way
  // forward, so this never returns nothing. Ordered: the first match wins.
  const GENERIC_SUBS = [
    [/(?<![a-z])bitters(?![a-z])/i,
     'Any aromatic bitters will stand in, or leave them out - bitters season a drink rather than build it.'],
    [/(?<![a-z])(cider)(?![a-z])/i,
     'Apple juice with a pinch of cinnamon and allspice gets you close.'],
    [/(?<![a-z])(syrup|cordial|sherbet|oleo|grenadine|orgeat|falernum|honey|agave|demerara|maple|molasses)(?![a-z])/i,
     'Simple syrup carries the sweetness - equal parts sugar and hot water. For the flavour, muddle or steep the fresh ingredient into it, or accept a plainer drink.'],
    [/(?<![a-z])(juice|nectar|pur[ée]e|puree|pulp)(?![a-z])/i,
     'Another juice of similar sweetness and tartness, or the fresh fruit muddled with a little sugar.'],
    [/(?<![a-z])(egg|aquafaba)(?![a-z])/i,
     'Aquafaba - the water from a tin of chickpeas - foams the same way. About 0.75 oz per egg white.'],
    [/(?<![a-z])(cream|milk|half and half|foam|dairy)(?![a-z])/i,
     'Any dairy of similar richness: heavy cream, half and half, or oat milk for something lighter.'],
    [/(?<![a-z])(tea|coffee|espresso|cold brew)(?![a-z])/i,
     'Brew it strong and chill it. Any strong coffee or tea you already have will carry the drink.'],
    [/(?<![a-z])(tincture|mist|rinse|spritz|smoke|essence|dust)(?![a-z])/i,
     'This is a finishing technique more than an ingredient - skip it and the drink still works.'],
    [/(?<![a-z])(mint|basil|sage|rosemary|thyme|tarragon|shiso|cilantro|herb|leaf|leaves|sprig)(?![a-z])/i,
     'Another soft herb, or leave it out - this is aroma rather than structure.'],
    [/(?<![a-z])(salt|pepper|nutmeg|cinnamon|clove|cloves|anise|cardamom|allspice|spice|powder)(?![a-z])/i,
     'Any warm baking spice gets you close, or leave it off - it is a finishing touch.'],
    [/(?<![a-z])(champagne|prosecco|cava|sparkling|wine|sherry|port|sake|madeira|lambrusco|lillet|tio pepe|oloroso|fino|amontillado|manzanilla)(?![a-z])/i,
     'Any dry sparkling wine covers the fizz. For a fortified wine, another of similar sweetness.'],
    [/(?<![a-z])(cocoa|cacao|chocolate)(?![a-z])/i,
     'Unsweetened cocoa powder, or a dash of chocolate bitters for the aroma without the sweetness.'],
    [/(?<![a-z])(ginger)(?![a-z])/i,
     'Fresh ginger muddled in, or ginger beer or ale for the same heat and sweetness.'],
    [/(?<![a-z])(vanilla|vanille)(?![a-z])/i,
     'A few drops of vanilla extract, or vanilla syrup if you have it.'],
    [/(?<![a-z])(chile|chilli|chili|habanero|jalapen[oñ]o|serrano|cayenne)(?![a-z])/i,
     'Any fresh chile, sliced and muddled to taste - start with less than you think.'],
    [/(?<![a-z])(brine)(?![a-z])/i,
     'Olive or pickle brine, or a pinch of salt dissolved in a little water.'],
    [/(?<![a-z])(passion ?fruit|grapefruit|hibiscus|cranberry|pomegranate|yuzu|rhubarb|mango|banana|coconut|lychee|guava|papaya|apricot|plum|fig|peach|pear|apple|berr(?:y|ies)|strawberr(?:y|ies)|raspberr(?:y|ies)|blackberr(?:y|ies)|blueberr(?:y|ies)|cherr(?:y|ies)|melon|watermelon|pineapple|carrot|beet|cucumber|tomato|orange|lemon|lime)(?![a-z])/i,
     'Another fruit of similar sweetness and acidity - fresh, as juice, or muddled with a little sugar.'],
    [/(?<![a-z])(liqueur|liquor|cr[eè]me de|schnapps|aperitivo|apertivo|aperitif|amaro|vermouth|suze|passoa|cappelletti|italicus|cocchi|averna|montenegro|nonino|ciociaro|china china|gentian|becherovka|strega|galliano|ancho reyes|genepy|kummel|k[üu]mmel|elderflower|combier|curacao|triple sec|maraschino|sambuca|anisette)(?![a-z])/i,
     'No direct stand-in. Another liqueur of similar sweetness and character, or leave it out for a drier drink.'],
  ];
  const GENERIC_FALLBACK =
    'No stand-in on file for this one. Leaving it out gives a simpler drink - or tap Find Alternative for something you can pour tonight.';

  function genericSub(ingStr) {
    const lower = deaccent(ingStr.toLowerCase());
    for (const [re, advice] of GENERIC_SUBS) {
      if (re.test(lower)) return advice;
    }
    return GENERIC_FALLBACK;
  }

  const deaccent = str => str.normalize('NFD').replace(/[\u0300-\u036f]/g, '');

  function lookupSub(ingredient) {
    const lower = deaccent(ingredient.toLowerCase()).replace(/^\d[\d./ ]*oz\s*/i, '').replace(/fresh\s+/i, '').trim();
    for (const key of byLengthDesc(substitutions)) {
      if (subWordReD(key).test(lower)) return substitutions[key];
    }
    // A recipe names a bottle where the advice is filed under its category:
    // "Laphroaig 10yr" has no note of its own, but scotch does. Only reached
    // when nothing above matched, so a specific note always wins.
    for (const brand of byLengthDesc(brandFamilies)) {
      if (subWordReD(brand).test(lower)) return substitutions[brandFamilies[brand]] || null;
    }
    return familySubFromBar(lower);
  }

  // ---- "Amaro", and nothing more --------------------------------------------
  // Some recipes name a kind of bottle and leave the choice open. The note says
  // how to choose, and opens with one that is actually on this shelf.
  // named = the recipe asked for a particular bottle of that kind, we are short
  // of it, and no written note covers it.
  // missing = this ingredient is not covered by the bar, whatever else is known.
  function categoryNoteFor(ing, drink, named, missing) {
    const bare = M.bareName(ing);
    const entries = Object.entries(categoryNotes).filter(([k]) => k[0] !== '_').map(([, v]) => v);
    let note = entries.find(n => (!n.standin || missing) && (!n.measured || /^\s*[\d.]+\s*oz/i.test(ing)) &&
                                 n.terms.some(t => M.bareName(t) === bare));
    if (!note && named) {
      // "Braulio" never says the word amaro; the bottle's own family tag does.
      const lower = ing.toLowerCase();
      const kin = new Set(Object.values(barIngredients).flatMap(t => Object.values(t.categories || {})).flat()
        .filter(i => i.family && (i.match || []).some(kw => keywordMatches(kw, lower)))
        .flatMap(i => i.family));
      note = entries.find(n => n.family &&
        n.family.split('|').some(w => kin.has(w) || keywordMatches(w, lower)));
    }
    if (!note) return null;

    const onShelf = name => myBar.has(name) ||
      customBar.some(c => c.checked !== false && keywordMatches(name.toLowerCase(), c.name.toLowerCase()));
    // "amaro (Averna or Montenegro)": the recipe's own picks outrank ours, then
    // the one that suits this kind of drink, then the order in the file.
    const inBrackets = ((ing.match(/\((.*?)\)/) || [])[1] || '').toLowerCase();
    const lead = note.lead && drink && note.lead[drink.category];
    const rank = ([name, label]) => {
      const asked = inBrackets && label.toLowerCase().split(/[^a-zà-ÿ']+/)
        .some(w => w.length > 4 && w !== 'amaro' && inBrackets.includes(w));
      return asked ? 0 : name === lead ? 1 : 2;
    };
    const pours = (note.pour || []).slice().sort((a, b) => rank(a) - rank(b));
    const blend = (note.blends || []).find(b => b.of.every(onShelf));
    return { about: note.about, swap: note.swap, blend, ounces: parseFloat((ing.match(/^\s*([\d.]+)\s*oz/i) || [])[1]),
             named: !!note.standin || !!(named && !note.terms.some(t => M.bareName(t) === bare)),
             have: pours.filter(p => onShelf(p[0])), pours };
  }

  const escText = t => String(t).replace(/[&<>"]/g, c =>
    ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;' }[c]));

  function blendHtml({ blend, ounces, have }) {
    const [a, b] = (blend.say || blend.of).map(escText);
    let how = blend.text && escText(blend.text);
    if (!how) {
      const [p, q] = blend.parts;
      const pours = [ounces * p / (p + q), ounces * q / (p + q)];
      // Ounces only when they come out at something a jigger can pour.
      if (pours.every(x => x > 0 && Number.isInteger(x * 4))) how = `mix ${pours[0]} oz ${a} with ${pours[1]} oz ${b}`;
      else if (p === q) how = `mix equal parts ${a} and ${b}`;
      else how = `mix ${p} parts ${a} with ${q} part${q > 1 ? 's' : ''} ${b}`;
    }
    const lead = have.length ? 'Closer still' : tavernMode ? 'From the bar' : 'From your bar';
    return `<p style="margin-bottom:16px;"><strong>${lead}, ${how}.</strong> ${escText(blend.why)}</p>`;
  }

  function categoryNoteHtml(note) {
    const list = ps => ps.map(([, label, brings]) => `${escText(label)} (${escText(brings)})`).join('; ');
    let html = '';
    if (note.have.length) {
      const [[, label, brings], ...rest] = note.have;
      const whose = tavernMode ? 'the' : 'your';
      html += `<p class="sub-standin"><strong>${note.named ? 'The nearest thing to hand is' : 'Start with'} ${whose} ${escText(label)}</strong> - ${escText(brings)}.</p>`;
      if (note.blend) html += blendHtml(note);
      else if (rest.length) html += `<p style="margin-bottom:16px;">${tavernMode ? 'Also behind the bar' : 'You also have'}: ${list(rest.slice(0, 3))}.</p>`;
    } else if (note.blend) {
      html += blendHtml(note);
    } else if (note.pours.length) {
      html += `<p style="margin-bottom:16px;"><strong>Good choices:</strong> ${list(note.pours.slice(0, 3))}.</p>`;
    }
    return html + `<p style="margin-bottom:16px;">${escText(note.about)}</p>`;
  }

  function renderResult() {
    const drink = results[resultIndex];
    const season = getSeason();
    const { makeable, missing } = drinkMakeability(drink);

    document.getElementById('result-count').textContent =
      `Result ${resultIndex + 1} of ${results.length}`;
    document.getElementById('result-season').textContent = season;
    document.getElementById('drink-name').textContent = drink.name;

    const meta = [drink.category, drink.glass, drink.ice].filter(Boolean).join(' · ');
    document.getElementById('drink-meta').textContent = meta;

    // Makeable badge
    let badge = document.getElementById('makeable-badge');
    if (!badge) {
      badge = document.createElement('div');
      badge.id = 'makeable-badge';
      document.getElementById('drink-meta').after(badge);
    }
    const barIsSetUp = myBar.size > 0 || customBar.length > 0;
    if (barIsSetUp && makeable) {
      badge.className = 'makeable-badge';
      badge.innerHTML = '<span class="makeable-check">✓</span> Makeable';
    } else if (barIsSetUp) {
      badge.className = 'makeable-badge missing';
      const shortOf = missing.map(stripQuantity).join(', ');
      badge.innerHTML = `<span class="makeable-check unmakeable">✗</span> Missing: ${shortOf}`;
    } else {
      badge.className = '';
      badge.innerHTML = '';
    }

    const ingredients = parseIngredients(drink.ingredients);
    const list = document.getElementById('ingredient-list');
    list.innerHTML = '';

    ingredients.forEach(ing => {
      const match = ingredientMatch(ing);
      const have = match.via !== null;
      // If we have told someone a drink is short this ingredient, we owe them
      // a way forward. A written note if there is one, otherwise advice shaped
      // by what kind of ingredient it is. Anything already on the shelf only
      // gets a button when a real note exists - no filler on rows you can pour.
      const written = lookupSub(ing);
      const category = categoryNoteFor(ing, drink, barIsSetUp && !have && !written, !have || !barIsSetUp);
      const sub = (category && category.swap) || written ||
                  ((barIsSetUp && !have) ? genericSub(ing) : null);
      const li = document.createElement('li');
      li.className = 'ingredient-item';

      const row = document.createElement('div');
      row.className = 'ingredient-row';

      const name = document.createElement('span');
      name.className = 'ingredient-name' + (barIsSetUp && !have ? ' missing' : '');
      name.textContent = ing;
      row.appendChild(name);

      // You own the family but not this bottle: the drink is still on, but say so
      // and push them toward the guidance instead of leaving it to be noticed.
      // Not for "rum" or "rum blend" though: no bottle was named to be short of.
      const needsSub = barIsSetUp && match.via === 'base' && !(category && !category.named);
      if (sub || needsSub || category) {
        const btn = document.createElement('button');
        btn.className = 'sub-toggle' + (needsSub ? ' needs-sub' : '');
        btn.textContent = needsSub ? 'Use what you have' : 'Note';
        btn.addEventListener('click', () => openNoThisModal(ing, sub, needsSub ? match.base : null, category));
        row.appendChild(btn);
      }
      li.appendChild(row);

      list.appendChild(li);
    });

    const methodEl = document.getElementById('drink-method');
    const methodSection = document.getElementById('method-section');
    if (drink.method && drink.method !== 'nan') {
      methodEl.textContent = drink.method;
      methodSection.style.display = '';
    } else {
      methodSection.style.display = 'none';
    }

    const notesEl = document.getElementById('drink-notes');
    const notesSection = document.getElementById('notes-section');
    if (drink.notes && drink.notes !== 'nan') {
      notesEl.textContent = drink.notes;
      notesSection.style.display = '';
    } else {
      notesSection.style.display = 'none';
    }

    showStep('step-result');
  }

  // ── My Bar ──────────────────────────────────────────────────────────────

  function openMyBar() {
    if (!barIngredients || !barIngredients['Essentials']) {
      loadData().then(() => openMyBar()).catch(console.error);
      return;
    }
    // In tavern mode show read-only view — hide save/clear actions
    document.querySelector('.mybar-actions').style.display = tavernMode ? 'none' : '';
    document.getElementById('mybar-back-btn').style.display = tavernMode ? 'block' : '';
    const header = document.querySelector('#step-mybar .finder-question');
    if (header) header.textContent = tavernMode ? 'Tonight at Terrible Tavern' : 'My Bar';

    const container = document.getElementById('mybar-categories');
    container.innerHTML = '';

    const tierOrder = ['Essentials', 'Advanced', 'Deep Cuts'];

    // Tier selector buttons
    const selector = document.createElement('div');
    selector.className = 'mybar-tier-selector';

    const chipArea = document.createElement('div');

    let activeTier = 0;

    function showCustomChipMenu(e, itemName) {
      document.querySelectorAll('.custom-chip-menu').forEach(m => m.remove());
      const menu = document.createElement('div');
      menu.className = 'custom-chip-menu';
      const delBtn = document.createElement('button');
      delBtn.className = 'custom-chip-menu-btn delete';
      delBtn.textContent = 'Delete';
      delBtn.addEventListener('mousedown', () => {
        customBar = customBar.filter(c => c.name !== itemName);
        localStorage.setItem('terribleTavernCustomBar', JSON.stringify(customBar));
        updateCount(); updateMyBarLabel(); menu.remove(); renderChips();
      });
      const oosBtn = document.createElement('button');
      oosBtn.className = 'custom-chip-menu-btn';
      oosBtn.textContent = 'Out of Stock';
      oosBtn.addEventListener('mousedown', () => {
        const ci = customBar.find(c => c.name === itemName);
        if (ci) { ci.checked = false; localStorage.setItem('terribleTavernCustomBar', JSON.stringify(customBar)); }
        updateCount(); menu.remove(); renderChips();
      });
      menu.appendChild(oosBtn);
      menu.appendChild(delBtn);
      document.body.appendChild(menu);
      const rect = e.target.getBoundingClientRect();
      menu.style.top = (rect.bottom + window.scrollY + 6) + 'px';
      menu.style.left = Math.max(8, rect.left) + 'px';
      setTimeout(() => document.addEventListener('click', () => menu.remove(), { once: true }), 0);
    }

    function renderChips() {
      chipArea.innerHTML = '';
      const merged = {};
      const order = [];
      for (let t = 0; t <= activeTier; t++) {
        const tier = barIngredients[tierOrder[t]];
        for (const [catName, items] of Object.entries(tier.categories)) {
          if (!merged[catName]) { merged[catName] = []; order.push(catName); }
          merged[catName].push(...items.map(i => ({ ...i, isCustom: false })));
        }
      }
      // Inject custom items into their categories
      customBar.forEach(item => {
        const cat = item.category;
        if (!merged[cat]) { merged[cat] = []; order.push(cat); }
        merged[cat].push({ name: item.name, isCustom: true, checked: item.checked !== false });
      });

      for (const catName of order) {
        const items = merged[catName];
        const section = document.createElement('div');
        section.className = 'mybar-category';
        const title = document.createElement('div');
        title.className = 'mybar-category-title';
        title.textContent = catName;
        section.appendChild(title);
        const chips = document.createElement('div');
        chips.className = 'mybar-items';
        items.forEach(item => {
          const chip = document.createElement('div');
          if (item.isCustom) {
            chip.className = 'mybar-chip custom-bar-chip' + (item.checked ? ' checked' : '')
                           + (tavernMode ? ' readonly' : '');
            chip.innerHTML = tavernMode
              ? `<span class="custom-chip-label">${item.name}</span>`
              : `<span class="custom-chip-label">${item.name}</span><span class="custom-chip-x">×</span>`;
            // Browsing someone else's bar must never edit your own saved one.
            if (!tavernMode) {
              chip.querySelector('.custom-chip-label').addEventListener('click', () => {
                const ci = customBar.find(c => c.name === item.name);
                if (ci) { ci.checked = !(ci.checked !== false); localStorage.setItem('terribleTavernCustomBar', JSON.stringify(customBar)); }
                updateCount(); renderChips();
              });
              chip.querySelector('.custom-chip-x').addEventListener('click', e => { e.stopPropagation(); showCustomChipMenu(e, item.name); });
            }
          } else {
            chip.className = 'mybar-chip' + (myBar.has(item.name) ? ' checked' : '')
                           + (tavernMode ? ' readonly' : '');
            chip.textContent = item.name;
            if (!tavernMode) {
              chip.addEventListener('click', () => {
                if (myBar.has(item.name)) { myBar.delete(item.name); chip.classList.remove('checked'); }
                else { myBar.add(item.name); chip.classList.add('checked'); }
                updateCount();
              });
            }
          }
          chips.appendChild(chip);
        });
        section.appendChild(chips);
        chipArea.appendChild(section);
      }
    }

    tierOrder.forEach((tierName, i) => {
      const btn = document.createElement('button');
      btn.className = 'mybar-tier-btn' + (i === 0 ? ' active' : '');
      btn.textContent = tierName;
      btn.addEventListener('click', () => {
        activeTier = i;
        selector.querySelectorAll('.mybar-tier-btn').forEach((b, j) => b.classList.toggle('active', j === i));
        renderChips();
      });
      selector.appendChild(btn);
    });

    container.appendChild(selector);
    container.appendChild(chipArea);
    renderChips();

    // Custom items section
    const customSection = document.createElement('div');
    customSection.className = 'mybar-category custom-items-section';
    customSection.id = 'custom-items-section';

    // Build ordered category list from barIngredients
    const allCategories = [];
    const seenCats = new Set();
    ['Essentials', 'Advanced', 'Deep Cuts'].forEach(tier => {
      if (barIngredients[tier]) {
        Object.keys(barIngredients[tier].categories).forEach(cat => {
          if (!seenCats.has(cat)) { allCategories.push(cat); seenCats.add(cat); }
        });
      }
    });

    function renderCustomSection() {
      customSection.innerHTML = '';
      const title = document.createElement('div');
      title.className = 'mybar-category-title';
      title.textContent = 'Add Custom Item';
      customSection.appendChild(title);

      if (!tavernMode) {
        const addRow = document.createElement('div');
        addRow.className = 'custom-add-row';
        const selectOpts = allCategories.map(c => `<option value="${c}">${c}</option>`).join('');
        addRow.innerHTML = `
          <select class="custom-add-select"><option value="">Category…</option>${selectOpts}</select>
          <input type="text" class="custom-add-input" placeholder="Item name" autocomplete="off" autocorrect="off" spellcheck="false">
          <button class="custom-add-btn">Add</button>`;
        const select = addRow.querySelector('.custom-add-select');
        const input = addRow.querySelector('.custom-add-input');
        const btn = addRow.querySelector('.custom-add-btn');
        // Autocomplete from recipe ingredients
        const recipeIngIndex = buildRecipeIngredientIndex();
        const suggBox = document.createElement('ul');
        suggBox.className = 'mybar-search-results custom-sugg-list';
        addRow.style.position = 'relative';
        addRow.appendChild(suggBox);

        function showSugg(q) {
          suggBox.innerHTML = '';
          if (!q || q.length < 2) return;
          const matches = recipeIngIndex.filter(s => s.toLowerCase().includes(q.toLowerCase())).slice(0, 8);
          matches.forEach(m => {
            const li = document.createElement('li');
            li.className = 'mybar-search-result';
            li.textContent = m;
            li.addEventListener('mousedown', () => { input.value = m; suggBox.innerHTML = ''; });
            suggBox.appendChild(li);
          });
        }
        input.addEventListener('input', () => showSugg(input.value.trim()));
        input.addEventListener('blur', () => setTimeout(() => { suggBox.innerHTML = ''; }, 150));

        btn.addEventListener('click', () => {
          const val = input.value.trim();
          const cat = select.value;
          if (!val || !cat) return;
          customBar.push({ name: val, category: cat, checked: true });
          localStorage.setItem('terribleTavernCustomBar', JSON.stringify(customBar));
          input.value = '';
          suggBox.innerHTML = '';
          updateCount(); updateMyBarLabel(); renderChips();
        });
        input.addEventListener('keydown', e => { if (e.key === 'Enter') btn.click(); });
        customSection.appendChild(addRow);
      }
    }

    renderCustomSection();
    container.appendChild(customSection);

    // Build flat item index across all tiers for search
    const searchIndex = [];
    ['Essentials', 'Advanced', 'Deep Cuts'].forEach((tierName, t) => {
      const tier = barIngredients[tierName];
      if (!tier) return;
      Object.values(tier.categories).forEach(items => {
        items.forEach(item => searchIndex.push({ name: item.name, tier: t }));
      });
    });

    function scrollToChip(name, tierIndex) {
      if (activeTier < tierIndex) {
        activeTier = tierIndex;
        selector.querySelectorAll('.mybar-tier-btn').forEach((b, j) => b.classList.toggle('active', j === tierIndex));
        renderChips();
      }
      const chip = Array.from(chipArea.querySelectorAll('.mybar-chip')).find(c => c.textContent.trim() === name);
      if (chip) {
        chip.scrollIntoView({ behavior: 'smooth', block: 'center' });
        chip.classList.add('mybar-chip-highlight');
        setTimeout(() => chip.classList.remove('mybar-chip-highlight'), 1400);
      }
    }

    function scrollToCustomAdd() {
      const addInput = customSection.querySelector('.custom-add-input');
      if (addInput) {
        addInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setTimeout(() => addInput.focus(), 350);
      }
    }

    const searchInput = document.getElementById('mybar-search');
    const searchResults = document.getElementById('mybar-search-results');
    if (searchInput) {
      searchInput.value = '';
      searchInput.addEventListener('input', () => {
        const q = searchInput.value.trim().toLowerCase();
        searchResults.innerHTML = '';
        if (!q) return;
        const matches = searchIndex.filter(i => i.name.toLowerCase().includes(q)).slice(0, 8);
        if (matches.length === 0) {
          const li = document.createElement('li');
          li.className = 'mybar-search-result no-match';
          li.textContent = 'No match — tap to add as custom item';
          li.addEventListener('mousedown', () => {
            const addInput = customSection.querySelector('.custom-add-input');
            if (addInput) addInput.value = searchInput.value.trim();
            searchResults.innerHTML = '';
            searchInput.value = '';
            scrollToCustomAdd();
          });
          searchResults.appendChild(li);
        } else {
          matches.forEach(item => {
            const li = document.createElement('li');
            li.className = 'mybar-search-result';
            li.textContent = item.name;
            li.addEventListener('mousedown', () => {
              searchResults.innerHTML = '';
              searchInput.value = '';
              scrollToChip(item.name, item.tier);
            });
            searchResults.appendChild(li);
          });
        }
      });
      searchInput.addEventListener('blur', () => {
        setTimeout(() => { searchResults.innerHTML = ''; }, 150);
      });
    }

    updateCount();
    showStep('step-mybar');
  }

  function updateCount() {
    const el = document.getElementById('mybar-count');
    const total = myBar.size + customBar.length;
    if (el) el.textContent = total > 0 ? `${total} selected` : '';
  }

  function saveMyBar() {
    localStorage.setItem('terribleTavernBar', JSON.stringify([...myBar]));
    updateMyBarLabel();
    if (state.pendingStart) {
      state.pendingStart = false;
      showModeStep();
    } else {
      showStep('step-welcome');
    }
  }

  function clearMyBar() {
    myBar.clear();
    customBar = [];
    localStorage.removeItem('terribleTavernBar');
    localStorage.removeItem('terribleTavernCustomBar');
    updateMyBarLabel();
    document.querySelectorAll('.mybar-chip').forEach(c => c.classList.remove('checked'));
    const cs = document.getElementById('custom-items-section');
    if (cs) cs.remove();
    updateCount();
  }

  // ── Guided flow ─────────────────────────────────────────────────────────

  function startFlow() {
    buildOptions('mood-options', MOODS, 'mood-continue-btn', mood => {
      state.mood = mood;
      buildOptions('spirit-options', SPIRITS, 'spirit-continue-btn', spirit => {
        state.spirit = spirit;
        buildOptions('sequence-options', SEQUENCES, 'sequence-continue-btn', sequence => {
          state.sequence = sequence;
          if (state.mode === 'menu') {
            const menu = buildMenu();
            if (menu.length === 0) {
              showStep('step-noresults');
            } else {
              renderMenu(menu);
              showStep('step-menu');
            }
          } else {
            results = filter();
            resultIndex = 0;
            history = [];
            if (results.length === 0) {
              showStep('step-noresults');
            } else {
              renderResult();
            }
          }
        });
        showStep('step-sequence');
      });
      showStep('step-spirit');
    });
    showStep('step-mood');
  }

  function showModeStep() {
    showStep('step-mode');
  }

  function chooseMode(mode) {
    state.mode = mode;
    startFlow();
  }

  function renderMenu(menu) {
    lastMenu = menu;
    // openSavedMenu re-shows this straight after calling us; anything else
    // that redraws the menu has moved on from whatever was opened.
    const note = document.getElementById('menu-saved-note');
    if (note) { note.textContent = ''; note.style.display = 'none'; }
    const container = document.getElementById('menu-list');
    container.innerHTML = '';
    const pdfBtn = document.getElementById('menu-pdf-btn');
    if (!menu.length) {
      container.innerHTML = '<p class="menu-empty-note">You\'ve taken everything off the menu. '
                          + 'Start Over to build a new one.</p>';
      if (pdfBtn) pdfBtn.style.display = 'none';
      results = [];
      return;
    }
    if (pdfBtn) pdfBtn.style.display = '';
    const flat = [];
    menu.forEach(group => {
      const section = document.createElement('div');
      section.className = 'menu-category-section';
      const title = document.createElement('h3');
      title.className = 'menu-category-title';
      title.textContent = group.category;
      section.appendChild(title);
      const list = document.createElement('div');
      list.className = 'menu-category-drinks';
      group.drinks.forEach((drink, slot) => {
        const idx = flat.length;
        flat.push(drink);
        // A div, not a button: Replace is its own control and cannot nest inside one.
        const card = document.createElement('div');
        card.className = 'menu-drink-card';
        card.dataset.cat = group.category;
        card.dataset.slot = slot;
        let badge = '';
        if (drink._menuEligibility.makeable) {
          badge = '<span class="makeable-check menu-corner-icon" title="Makeable">✓</span>';
        } else if (drink._menuEligibility.substituted) {
          badge = '<span class="makeable-check substitute menu-corner-icon" title="Easy swap available">~</span>';
        }
        const ingredientsLine = parseIngredients(drink.ingredients).map(stripQuantity).join(', ');
        card.innerHTML = `
          ${badge}
          <button class="menu-drink-open">
            <span class="menu-drink-name">${drink.name}</span>
            <span class="menu-drink-ingredients">${ingredientsLine}</span>
          </button>
          <div class="menu-card-actions">
            <button class="menu-card-btn menu-delete-btn" title="Take this off the menu">Delete</button>
            <button class="menu-card-btn menu-replace-btn" title="Tap for a different one - press and hold to add one by name">Replace</button>
          </div>`;
        card.querySelector('.menu-drink-open').addEventListener('click', () => openMenuDrink(idx));
        card.querySelector('.menu-delete-btn').addEventListener('click', e => {
          e.stopPropagation();
          deleteMenuDrink(group.category, slot);
        });
        wireLongPress(card.querySelector('.menu-replace-btn'),
          () => replaceMenuDrink(group.category, slot),
          () => openAddToMenu(true));
        list.appendChild(card);
      });
      section.appendChild(list);
      container.appendChild(section);
    });
    results = flat;
  }

  function openMenuDrink(idx) {
    resultIndex = idx;
    history = [];
    renderResult();
    showStep('step-result');
  }

  // Hands over a finished PDF rather than printing the page: js/menu-pdf.js
  // says why, and decides which section goes where.
  async function printMenu() {
    if (!lastMenu.length) return;
    const now = new Date();
    // A phone or iPad gets the share sheet, which has Print and Save to Files.
    // A computer gets the PDF in a new tab, which has to be opened during the
    // tap itself or the browser blocks it as a pop-up. (An iPad says it is a
    // Mac, but no Mac has a touch screen.)
    const handheld = /iPhone|iPad|iPod|Android/.test(navigator.userAgent) ||
      (/Mac/.test(navigator.platform) && navigator.maxTouchPoints > 1);
    const tab = handheld ? null : window.open('', '_blank');
    try {
      const blob = await TavernPDF.build({
        // Under the title: the menu's own name if it has one, otherwise today.
        subtitle: currentMenuName
          || now.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }),
        // In the footer, always the date, as MM/DD/YYYY.
        date: now.toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: 'numeric' }),
        logo: '/images/tt-black-logo.png',
        groups: lastMenu.map(g => ({
          category: g.category,
          drinks: g.drinks.map(d => ({
            name: d.name,
            ingredients: parseIngredients(d.ingredients).map(stripQuantity).join(' / ')
          }))
        }))
      });
      const url = URL.createObjectURL(blob);
      setTimeout(() => URL.revokeObjectURL(url), 10 * 60 * 1000);
      if (tab) { tab.location.href = url; return; }

      const file = new File([blob], 'Terrible Tavern Menu.pdf', { type: 'application/pdf' });
      if (handheld && navigator.canShare && navigator.canShare({ files: [file] })) {
        try { await navigator.share({ files: [file] }); return; }
        catch(e) { if (e.name === 'AbortError') return; }   // he closed the sheet
      }
      const a = document.createElement('a');
      a.href = url;
      a.download = file.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch(e) {
      console.error('Could not make the menu PDF', e);
      if (tab) tab.close();
      alert('Sorry, the menu PDF could not be made. Reload the page and try again.');
    }
  }

  // ── My Recipes screens ────────────────────────────────────────────────
  const RECIPE_SEASONS = ['All-Season', 'Winter', 'Spring', 'Summer', 'Fall'];
  let editingIndex = -1;   // -1 while writing a new one

  function updateMyRecipesLabel() {
    const el = document.getElementById('my-recipes-label');
    if (el) el.textContent = myRecipes.length ? `My Recipes (${myRecipes.length})` : 'Add a Drink';
    const btn = document.getElementById('my-recipes-btn');
    // Nothing of yours is in play at the tavern, so don't offer it there.
    if (btn) btn.style.display = tavernMode ? 'none' : '';
  }

  function openMyRecipes() {
    renderMyRecipes();
    showStep('step-myrecipes');
  }

  function renderMyRecipes() {
    const list = document.getElementById('myrecipes-list');
    list.innerHTML = '';
    if (!myRecipes.length) {
      list.innerHTML = '<p class="search-empty">Nothing yet. Write your first one below.</p>';
      return;
    }
    myRecipes.forEach((r, i) => {
      const card = document.createElement('div');
      card.className = 'myrecipe-card';
      const ings = parseIngredients(r.ingredients).map(stripQuantity).join(', ');
      card.innerHTML = `
        <div class="myrecipe-name">${r.name}</div>
        <div class="myrecipe-meta">${r.category}${ings ? ' · ' + ings : ''}</div>
        <div class="myrecipe-actions">
          <button class="myrecipe-btn" data-act="view">View</button>
          <button class="myrecipe-btn" data-act="edit">Edit</button>
          <button class="myrecipe-btn" data-act="send">Send to the Tavern</button>
          <button class="myrecipe-btn delete" data-act="delete">Delete</button>
        </div>`;
      card.querySelector('[data-act="view"]').addEventListener('click', () => {
        results = [Object.assign({}, r, { _mine: true })];
        resultIndex = 0; history = [];
        renderResult(); showStep('step-result');
      });
      card.querySelector('[data-act="edit"]').addEventListener('click', () => openAddRecipe(i));
      card.querySelector('[data-act="send"]').addEventListener('click', () => sendRecipeToTavern(i));
      card.querySelector('[data-act="delete"]').addEventListener('click', () => {
        if (!confirm(`Delete "${r.name}"? This only affects this device.`)) return;
        myRecipes.splice(i, 1);
        saveMyRecipes(); updateMyRecipesLabel(); renderMyRecipes();
      });
      list.appendChild(card);
    });
  }

  function openAddRecipe(index) {
    editingIndex = typeof index === 'number' ? index : -1;
    const existing = editingIndex >= 0 ? myRecipes[editingIndex] : null;

    const cat = document.getElementById('rf-category');
    cat.innerHTML = SPIRITS.filter(s => s.value !== null)
      .map(s => `<option value="${s.value}">${s.label}</option>`).join('');
    const season = document.getElementById('rf-season');
    season.innerHTML = RECIPE_SEASONS.map(s => `<option value="${s}">${s}</option>`).join('');

    const chips = document.getElementById('rf-moods');
    chips.innerHTML = '';
    const picked = new Set(existing ? existing.moods : []);
    MOODS.forEach(m => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'rf-chip' + (picked.has(m) ? ' selected' : '');
      b.textContent = m;
      b.addEventListener('click', () => {
        if (picked.has(m)) { picked.delete(m); b.classList.remove('selected'); }
        else if (picked.size < MAX_SELECT) { picked.add(m); b.classList.add('selected'); }
      });
      chips.appendChild(b);
    });
    chips.dataset.picked = '';
    chips._picked = picked;

    document.getElementById('addrecipe-heading').textContent = existing ? 'Edit Drink' : 'Write a Drink';
    document.getElementById('rf-name').value = existing ? existing.name : '';
    cat.value = existing ? existing.category : SPIRITS[0].value;
    document.getElementById('rf-ingredients').value =
      existing ? parseIngredients(existing.ingredients).join('\n') : '';
    document.getElementById('rf-method').value = existing ? existing.method : '';
    document.getElementById('rf-glass').value = existing ? existing.glass : '';
    season.value = existing ? existing.season : 'All-Season';
    document.getElementById('rf-notes').value = existing ? existing.notes : '';
    document.getElementById('rf-error').textContent = '';
    showStep('step-addrecipe');
  }

  function saveRecipe() {
    const err = document.getElementById('rf-error');
    const name = document.getElementById('rf-name').value.trim();
    const ingredientLines = document.getElementById('rf-ingredients').value
      .split('\n').map(s => s.trim()).filter(Boolean);

    if (!name) { err.textContent = 'Give it a name.'; return; }
    if (!ingredientLines.length) { err.textContent = 'Add at least one ingredient.'; return; }
    const clash = myRecipes.some((r, i) => i !== editingIndex && r.name.toLowerCase() === name.toLowerCase());
    if (clash) { err.textContent = 'You already have a drink by that name.'; return; }

    const recipe = makeRecipe({
      name,
      category: document.getElementById('rf-category').value,
      // Commas separate ingredients everywhere else, so keep that shape.
      ingredients: ingredientLines.join(', '),
      method: document.getElementById('rf-method').value.trim(),
      glass: document.getElementById('rf-glass').value.trim(),
      notes: document.getElementById('rf-notes').value.trim(),
      season: document.getElementById('rf-season').value,
      moods: Array.from(document.getElementById('rf-moods')._picked || [])
    });

    if (editingIndex >= 0) myRecipes[editingIndex] = recipe;
    else myRecipes.push(recipe);
    saveMyRecipes();

    // Keep the in-memory collection in step so it is searchable immediately.
    cocktails = cocktails.filter(d => !d._mine)
      .concat(myRecipes.map(r => Object.assign({}, r, { _mine: true })));
    recipeIngIndex = [];
    ingredientWordSet = null;

    updateMyRecipesLabel();
    openMyRecipes();
  }

  // No backend, so the hand-off is a share: the payload carries the recipe and
  // the Admin page decodes it for review.
  function sendRecipeToTavern(index) {
    const r = myRecipes[index];
    if (!r) return;
    const payload = 'TTDRINK1:' + btoa(unescape(encodeURIComponent(JSON.stringify(r))));
    const readable = [
      `🍹 ${r.name}`,
      `${r.category}${r.glass ? ' · ' + r.glass : ''}`,
      '',
      'Ingredients:',
      ...parseIngredients(r.ingredients).map(i => '  • ' + i),
      r.method ? `\nHow to make it:\n  ${r.method}` : '',
      r.notes ? `\nNotes:\n  ${r.notes}` : '',
      '',
      '— For the Terrible Tavern book. Paste the line below into Bar Admin:',
      payload
    ].filter(Boolean).join('\n');

    if (navigator.share) {
      navigator.share({ title: r.name, text: readable }).catch(() => {});
    } else if (navigator.clipboard) {
      navigator.clipboard.writeText(readable)
        .then(() => alert('Recipe copied. Send it to the Tavern however you like.'))
        .catch(() => window.open(`sms:?body=${encodeURIComponent(readable)}`));
    } else {
      window.open(`sms:?body=${encodeURIComponent(readable)}`);
    }
  }

  function start() {
    // Match what the My Bar label counts, or a bar made of custom bottles reads
    // as "My Bar (140 items)" while this still demands you set one up.
    if (myBar.size === 0 && customBar.length === 0 && !tavernMode) {
      state.pendingStart = true;
      showStep('step-barcheck');
      return;
    }
    state.pendingStart = false;
    showModeStep();
  }

  function useDefaultBar(tierIndex) {
    const tierOrder = ['Essentials', 'Advanced', 'Deep Cuts'];
    myBar.clear();
    for (let t = 0; t <= tierIndex; t++) {
      const tier = barIngredients[tierOrder[t]];
      if (!tier) continue;
      for (const items of Object.values(tier.categories)) {
        items.forEach(item => myBar.add(item.name));
      }
    }
    localStorage.setItem('terribleTavernBar', JSON.stringify([...myBar]));
    updateMyBarLabel();
    state.pendingStart = false;
    showModeStep();
  }

  function stockMyBar() {
    // Go to My Bar; on save, continue into the flow instead of returning to welcome
    state.pendingStart = true;
    openMyBar();
  }

  function skipBarCheck() {
    state.pendingStart = false;
    showModeStep();
  }

  function next() {
    if (results.length === 0) return;
    history.push(resultIndex);
    resultIndex = (resultIndex + 1) % results.length;
    renderResult();
  }

  // baseSpirit is set when the bar covers the family but not this exact bottle.
  function openNoThisModal(ingredientName, quickSub, baseSpirit, category) {
    const titleEl = document.getElementById('spirit-sub-title');
    const contentEl = document.getElementById('spirit-sub-content');
    titleEl.textContent = ingredientName;

    // Longest key wins, so "Barr Hill Tom Cat Aged Gin" beats a bare "gin" entry.
    let detail = null;
    Object.entries(spiritSubs)
      .filter(([name]) => ingredientName.toLowerCase().includes(name.toLowerCase()))
      .sort((a, b) => b[0].length - a[0].length)
      .slice(0, 1)
      .forEach(([, data]) => { detail = data.note; });

    let html = '';
    if (baseSpirit) {
      html += `<p class="sub-standin"><strong>You have ${baseSpirit}, just not this bottle.</strong> `
            + `The drink still works — here's how to get closest.</p>`;
    }
    if (category) {
      html += categoryNoteHtml(category);
    } else if (detail) {
      html += `<p style="margin-bottom:16px;">${detail}</p>`;
    } else if (baseSpirit) {
      html += `<p style="margin-bottom:16px;">Any ${baseSpirit} you have will carry this drink. `
            + `The recipe was built around a particular bottle, so expect the character to shift toward `
            + `whatever you pour — taste it and adjust the sweet or citrus a touch if it lands off balance.</p>`;
    }
    if (quickSub || !category) html += `<p style="border-top:1px solid rgba(245,230,211,0.1);padding-top:12px;">`
          + `<span style="color:var(--color-rust);letter-spacing:0.1em;font-size:0.72rem;">ALTERNATIVE</span><br>`
          + `${quickSub || `Any ${baseSpirit || 'comparable bottle'}.`}</p>`;
    contentEl.innerHTML = html;
    document.getElementById('spirit-sub-modal').style.display = 'flex';
  }

  function closeSubModal() {
    document.getElementById('spirit-sub-modal').style.display = 'none';
  }

  function back() {
    if (history.length > 0) {
      resultIndex = history.pop();
      renderResult();
    } else if (state.mode === 'menu') {
      showStep('step-menu');
    } else {
      restart();
    }
  }

  function share() {
    const drink = results[resultIndex];
    if (!drink) return;
    const ingredients = parseIngredients(drink.ingredients).join('\n  • ');
    const text = [
      `🍹 ${drink.name}`,
      `\nIngredients:\n  • ${ingredients}`,
      drink.method && drink.method !== 'nan' ? `\nHow to make it:\n  ${drink.method}` : '',
      drink.notes && drink.notes !== 'nan'   ? `\nNotes:\n  ${drink.notes}` : '',
      `\n— Found at terribletavern.com/finder`,
    ].filter(Boolean).join('\n');

    if (navigator.share) {
      navigator.share({ title: drink.name, text }).catch(() => {});
    } else {
      window.open(`sms:?body=${encodeURIComponent(text)}`);
    }
  }

  function openSearch() {
    showStep('step-search');
    setSearchMode('name');
    const input = document.getElementById('search-input');
    if (!input.dataset.blurBound) {
      // Tapping away (or hitting Return) dismisses the dropdown. mousedown on a
      // suggestion calls preventDefault, so picking one never triggers this.
      input.addEventListener('blur', () => setTimeout(closeSuggestions, 120));
      input.addEventListener('keydown', e => { if (e.key === 'Enter') { closeSuggestions(); input.blur(); } });
      input.dataset.blurBound = '1';
    }
    setTimeout(() => input.focus(), 100);
  }

  // The "only show drinks I can make" checkbox re-runs the search without
  // reopening the suggestion dropdown.
  function onFilterChange() {
    closeSuggestions();
    runSearch(document.getElementById('search-input').value);
  }

  function setSearchMode(mode) {
    searchMode = mode;
    const isIng = mode === 'ingredient';
    document.getElementById('search-mode-name').classList.toggle('active', !isIng);
    document.getElementById('search-mode-ingredient').classList.toggle('active', isIng);
    document.getElementById('search-heading').textContent = isIng ? "What's in the bottle?" : "What's the drink?";
    const input = document.getElementById('search-input');
    input.placeholder = isIng ? 'Start typing an ingredient…' : 'Start typing a name…';
    input.value = '';
    document.getElementById('search-results').innerHTML = '';
    document.getElementById('search-suggestions').innerHTML = '';
    document.getElementById('search-makeable-row').style.display = isIng ? '' : 'none';
    document.getElementById('search-makeable-only').checked = false;
    input.focus();
  }

  // Every distinct word appearing in the recipe vocabulary, used to tell a
  // finished search term from someone mid-type.
  let ingredientWordSet = null;
  function ingredientWords() {
    if (!ingredientWordSet) {
      if (!recipeIngIndex.length) recipeIngIndex = buildRecipeIngredientIndex();
      ingredientWordSet = new Set();
      recipeIngIndex.forEach(term => {
        term.toLowerCase().split(/[^a-z0-9'’]+/).forEach(w => {
          if (w.length > 2) ingredientWordSet.add(w);
        });
      });
    }
    return ingredientWordSet;
  }

  // "gin" is a real word, so it should match gin and not ginger. "blueberr" is
  // someone still typing, so it has to stay a substring match or search-as-you-
  // type breaks. Multi-word queries are specific enough to leave as substrings.
  function isCompleteWordQuery(q) {
    return !/\s/.test(q) && ingredientWords().has(q);
  }

  // ---- One ingredient, however it is written --------------------------------
  // "St. Germain", "St Germaine" and "elderflower liqueur" are one bottle, so a
  // search for any of them finds the drinks that use any of them. Both sides
  // are put into one wording and compared. Only true synonyms belong here:
  // Punt e Mes is a sweet vermouth, but someone who types it wants that bottle.
  const SAME_THING = [
    [/\belder flower\b/, 'elderflower'],
    [/\bpassionfruit\b|\blilikoi\b/g, 'passion fruit'],
    [/\bcream of coconut\b|\bcoco lopez\b/, 'coconut cream'],
    [/\b(?:soda|sparkling|bubbly) water\b|^soda$/, 'club soda'],
    [/\bagave nectar\b|^agave$/, 'agave syrup'],
    [/\bsugar syrup\b|\bsugarcane simple\b/, 'simple syrup'],
    [/^demerara$/, 'demerara syrup'],
    [/^maple$/, 'maple syrup'],
    [/^angostura$/, 'angostura bitters'],
    [/\bapple jack\b/, 'applejack'],
    [/\btomcat\b/, 'tom cat'],
    [/\bcoldbrew\b/, 'cold brew'],
    [/\bcamomm?ill?e\b/, 'chamomile'],
    [/\bjalapena\b/, 'jalapeno'],
    [/\bwhisky\b/, 'whiskey'],
    [/\bchill?i\b/, 'chile'],
    [/\b(?:italian vermouth|vermouth rosso|rosso vermouth)\b/, 'sweet vermouth'],
    [/\b(?:bianco vermouth|blanco vermouth|white vermouth)\b/, 'blanc vermouth'],
    [/\bpampelmousse\b/, 'pamplemousse'],
    [/\bpamplemousse liqueur\b|^pamplemousse$/, 'grapefruit liqueur'],
    [/\bcreme de banane\b|\bbanane du bresil\b/, 'banana liqueur'],
    [/\bcreme de peche\b/, 'peach liqueur'],
    [/\bcreme de mure\b/, 'blackberry liqueur'],
    [/\bvanille de madagascar\b|\bmadagascar de vanille\b/, 'vanilla liqueur']
  ];
  const oneOfMany = w => /^bitters$|(?:ss|us|is)$/.test(w) ? w
    : w.replace(/ies$/, 'y').replace(/(sh|ch|x)es$/, '$1').replace(/s$/, '');

  // text, in the one wording. measured = a recipe line poured in ounces, where
  // "0.75 oz lemon" can only mean the juice.
  function oneWording(text, measured) {
    let t = TavernMatch.fold(text).replace(/['\u2019]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()
      .replace(/^(?:freshly |fresh )?(?:grated|squeezed|pressed) (?=\S)/, '')
      .replace(/^fresh(?:ly)? (?!ginger)(?=\S)/, '')
      .split(' ').map(oneOfMany).join(' ');
    SAME_THING.forEach(([re, name]) => { t = t.replace(re, name); });
    if (measured && /^(?:lemon|lime|orange|grapefruit|pineapple|cranberry)$/.test(t)) t += ' juice';
    // The liqueur, but not the leaves, the tonic or St. Germain's grapefruit one.
    if (/\bst germaine?\b|\bsaint germain\b|\belderflower\b/.test(t) &&
        !/\b(?:leave|leaf|tonic|cordial|syrup|pamplemousse)\b/.test(t)) t = 'st germain elderflower liqueur';
    return t;
  }

  const wordings = new Map();              // every ingredient line, worked out once
  function lineWording(line) {
    let w = wordings.get(line);
    if (w === undefined) {
      w = oneWording(stripQuantity(line), /^\s*[\d.\/ ]+oz\b/i.test(line));
      wordings.set(line, w);
    }
    return w;
  }

  // What to look for, worked out once per search rather than once per drink.
  let lookingFor = { q: null };
  function searchTerms(q) {
    if (lookingFor.q === q) return lookingFor;
    const whole = isCompleteWordQuery(q);
    const same = q.length > 2 ? oneWording(q) : '';
    const esc = t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    lookingFor = { q, whole,
      // Several words must start on a word: "apple juice" is not in "pineapple juice".
      typed: /\s/.test(q) ? new RegExp('(?<![\\p{L}\\p{N}])' + esc(q), 'iu') : null,
      same: same.length > 2 ? new RegExp('(?<![a-z0-9])' + esc(same) + (whole ? '(?![a-z0-9])' : '')) : null };
    return lookingFor;
  }

  // The ingredient line that caused this drink to match, or null.
  function matchingIngredient(drink, q) {
    const { whole, typed, same } = searchTerms(q);
    return parseIngredients(drink.ingredients).find(i => {
      const line = i.toLowerCase();
      if (whole ? keywordMatches(q, line) : typed ? typed.test(line) : line.includes(q)) return true;
      return !!same && same.test(lineWording(i));
    }) || null;
  }

  function drinkHasIngredient(drink, q) {
    return matchingIngredient(drink, q) !== null;
  }

  function renderSuggestions(q) {
    const box = document.getElementById('search-suggestions');
    box.innerHTML = '';
    if (searchMode !== 'ingredient' || q.length < 2) return;
    if (!recipeIngIndex.length) recipeIngIndex = buildRecipeIngredientIndex();
    // Suggest distinct ingredient names containing the query, shortest (most generic) first
    // and only one spelling of each: they all find the same drinks.
    const seen = new Set(), plainQ = TavernMatch.fold(q);
    recipeIngIndex
      .filter(s => TavernMatch.fold(s).includes(plainQ))
      .sort((a, b) => a.length - b.length)
      .filter(s => { const k = oneWording(s); if (seen.has(k)) return false; seen.add(k); return true; })
      .slice(0, 6)
      .forEach(s => {
        const li = document.createElement('li');
        li.className = 'search-suggestion';
        li.textContent = s;
        li.addEventListener('mousedown', e => {
          e.preventDefault();
          pickSuggestion(s);
        });
        box.appendChild(li);
      });
  }

  // Choosing a suggestion runs the search but must NOT reopen the dropdown,
  // so it calls runSearch directly rather than going back through onSearch.
  function pickSuggestion(s) {
    document.getElementById('search-input').value = s;
    closeSuggestions();
    runSearch(s);
  }

  function closeSuggestions() {
    const box = document.getElementById('search-suggestions');
    if (box) box.innerHTML = '';
  }

  // Typing: refresh both the dropdown and the results.
  function onSearch(query) {
    renderSuggestions(query.trim().toLowerCase());
    runSearch(query);
  }

  function runSearch(query) {
    const list = document.getElementById('search-results');
    list.innerHTML = '';
    const q = query.trim().toLowerCase();
    if (!q) return;

    const byIngredient = searchMode === 'ingredient';
    const makeableOnly = byIngredient && document.getElementById('search-makeable-only').checked;

    let matches = cocktails.filter(d =>
      byIngredient ? drinkHasIngredient(d, q) : d.name.toLowerCase().includes(q)
    );

    if (byIngredient) {
      // Makeable first, then by mood score — the ✓ ones are what you can pour tonight
      matches = matches
        .map(d => ({ d, makeable: drinkMakeability(d).makeable }))
        .filter(x => !makeableOnly || x.makeable)
        .sort((a, b) => (b.makeable - a.makeable) || (b.d.mood_score - a.d.mood_score))
        .map(x => x.d);
    }

    const total = matches.length;
    const shown = matches.slice(0, byIngredient ? 40 : 20);

    if (total === 0) {
      list.innerHTML = makeableOnly
        ? '<li class="search-empty">Nothing you can make with that right now. Uncheck the filter to see all of them.</li>'
        : '<li class="search-empty">No drinks found.</li>';
      return;
    }

    if (byIngredient) {
      const count = document.createElement('li');
      count.className = 'search-count';
      count.textContent = `${total} drink${total === 1 ? '' : 's'}${total > shown.length ? ` — showing first ${shown.length}` : ''}`;
      list.appendChild(count);
    }

    shown.forEach(drink => {
      const li = document.createElement('li');
      li.className = 'search-result-item';
      const { makeable } = drinkMakeability(drink);
      const badge = makeable ? ' <span class="makeable-check">✓</span>' : '';
      // In ingredient mode, show which ingredient matched rather than just the category
      let meta = drink.category;
      if (byIngredient) {
        const hit = matchingIngredient(drink, q);
        if (hit) meta = `${drink.category} · ${stripQuantity(hit)}`;
      }
      li.innerHTML = `
        <div class="search-result-name">${drink.name}${badge}</div>
        <div class="search-result-meta">${meta}</div>
      `;
      li.addEventListener('click', () => {
        results = [drink];
        resultIndex = 0;
        history = [];
        renderResult();
      });
      list.appendChild(li);
    });
  }

  function restart() {
    state = { mode: null, mood: [], spirit: [], sequence: [], pendingStart: false };
    lastMenu = [];
    currentMenuName = '';
    results = [];
    resultIndex = 0;
    history = [];
    showStep('step-welcome');
  }

  function tavernBannerTap() {
    document.getElementById('tavern-modal').style.display = 'flex';
  }

  function closeTavernModal() {
    document.getElementById('tavern-modal').style.display = 'none';
  }

  function returnToHomeBar() {
    window.location.href = window.location.pathname;
  }

  loadData().catch(console.error);

  // Bumped with every change to this file, shown at the foot of Help. The
  // site is served with cache-control: max-age=600 and no revalidation, so a
  // phone can run an old copy for a while - this says which one it has.
  const BUILD = '2026-12-22d';

  function openHelp() {
    const b = document.getElementById('finder-build');
    if (b) b.textContent = 'build ' + BUILD;
    document.getElementById('help-modal').style.display = 'flex';
  }

  function closeHelp() {
    document.getElementById('help-modal').style.display = 'none';
  }

  return { start, next, back, restart, share, openSearch, onSearch, openMyBar, saveMyBar, clearMyBar, useDefaultBar, stockMyBar, skipBarCheck, tavernBannerTap, closeTavernModal, returnToHomeBar, closeSubModal, openHelp, closeHelp, chooseMode, printMenu, setSearchMode, onFilterChange,
           openMyRecipes, openAddRecipe, saveRecipe,
           openAddToMenu, closeAddToMenu, onMenuAddSearch,
           openMenuShopping, closeMenuShopping, shareMenuShopping,
           openSavedMenus, saveThisMenu, backFromSavedMenus  };
})();
