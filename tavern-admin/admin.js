const GITHUB_API = 'https://api.github.com';
const REPO = 'Futches/terribletavern';
const BRANCH = 'claude/create-tavern-website-Q10zE';
const FILE_PATH = 'data/tavern-tonight.json';
const MENUS_PATH = 'data/saved-menus.json';
const TAVERN_URL = 'https://terribletavern.com/finder?tavern=1';
const STORAGE = 'tavernAdmin';
const TIER_ORDER = ['Essentials', 'Advanced', 'Deep Cuts'];

let config = {};
let barIngredients = {};
let easySubs = [];
let brandFamilies = {};
let cocktails = [];
let tonight = new Set();
// What the published file held when we last read it. null = never read it,
// so we have no idea what is live and must not overwrite it.
let lastRead = null;
// Why the last inventory read failed, surfaced on the page. An empty bar and
// a bar we could not read look identical otherwise, which misled us once.
let readError = null;
// Bumped whenever admin.js changes, shown at the foot of the page so it is
// possible to tell at a glance whether a phone is running the current file.
const BUILD = '2026-12-20a';
let activeTier = 2;
let adminCustomItems = []; // [{name, category}]
let recipeIngIndex = [];
// Saved menus, merged from this browser and the published file. The Finder
// writes them to the same storage - same origin, so no copying needed.
let savedMenus = [];
// How many the published file held when we read it; null = we never read it,
// so publishing would be writing blind.
let menusRead = null;

const adminApp = (() => {

  function loadConfig() {
    try { config = JSON.parse(localStorage.getItem(STORAGE) || '{}'); } catch(e) { config = {}; }
  }

  function saveConfig() {
    localStorage.setItem(STORAGE, JSON.stringify(config));
  }

  function showScreen(id) {
    document.querySelectorAll('.admin-screen').forEach(s => s.classList.add('hidden'));
    document.getElementById(id).classList.remove('hidden');
    window.scrollTo(0, 0);
  }

  function ghHeaders() {
    return {
      'Authorization': `token ${config.token}`,
      'Accept': 'application/vnd.github.v3+json',
      'Content-Type': 'application/json'
    };
  }

  // GitHub's contents API and Safari both cache this GET. A stale file id makes
  // the next write a conflict, so publishing twice in a row used to fail until
  // the cache expired. Bust it every time.
  async function getFileSha(path) {
    const r = await fetch(
      `${GITHUB_API}/repos/${REPO}/contents/${path || FILE_PATH}?ref=${BRANCH}&t=${Date.now()}`,
      { headers: ghHeaders(), cache: 'no-store' }
    );
    if (!r.ok) return null;
    const d = await r.json();
    return d.sha;
  }

  async function readCurrentInventory() {
    let decoded = null;
    readError = null;
    try {
      const r = await fetch(
        `${GITHUB_API}/repos/${REPO}/contents/${FILE_PATH}?ref=${BRANCH}&t=${Date.now()}`,
        { headers: ghHeaders() }
      );
      if (!r.ok) {
        // Quote GitHub verbatim. 401 and 403 are not the same thing, and 403
        // covers rate limits as well as bad scopes - guessing sent us in
        // circles once already.
        let detail = '';
        try { detail = (await r.json()).message || ''; } catch(e) {}
        const rate = r.headers.get('x-ratelimit-remaining');
        readError =
          r.status === 401
            ? `GitHub says: "${detail || 'Bad credentials'}". The saved token is no longer valid - tap Reset Setup and paste a new one.`
          : r.status === 403 && rate === '0'
            ? 'GitHub is rate-limiting this token. Wait a few minutes and reload - nothing is wrong with your bar.'
          : r.status === 403
            ? `GitHub refused the token: "${detail}". It most likely needs the public_repo box ticked - tap Reset Setup and make a new one with it checked.`
            : `Could not load tonight's bar - GitHub said ${r.status}${detail ? ': ' + detail : ''}.`;
      } else {
        const d = await r.json();
        decoded = JSON.parse(decodeURIComponent(escape(atob(d.content.replace(/\s/g, '')))));
      }
    } catch(e) {
      readError = 'Could not reach GitHub to load tonight\'s bar.';
    }

    // The inventory is a public file on the site itself, so showing the bar
    // never really needed the token - only publishing does. If the API read
    // failed for any reason, fall back to the published copy so the page
    // still shows the real bar instead of an empty one.
    if (!decoded) {
      try {
        const r2 = await fetch('../data/tavern-tonight.json?t=' + Date.now(), { cache: 'no-store' });
        if (r2.ok) {
          decoded = await r2.json();
          readError = (readError || 'Could not read through GitHub.') +
            ' Showing the published bar instead. You can look, but publishing will not work until the token is fixed.';
        }
      } catch(e2) { /* genuinely offline; fall through */ }
    }
    if (!decoded) { tonight = new Set(); return; }

    tonight = new Set(decoded.items || []);
    lastRead = { items: tonight.size, custom: (decoded.custom || []).length };

    // Custom bottles used to live only in this browser. Clear the browser
    // (Safari does it after about a week) and Publish would write an empty
    // list over the real one. Adopt what is published and keep anything
    // added here that is not in it yet.
    // Isolated on purpose: nothing in here may empty the inventory above.
    try {
      const named = i => i && i.name && i.category && i.category !== 'undefined';
      const published = (decoded.custom || []).filter(named);
      const seen = new Set(published.map(i => String(i.name).toLowerCase()));
      adminCustomItems = published.concat(
        (adminCustomItems || []).filter(i => named(i) && !seen.has(String(i.name).toLowerCase()))
      );
      saveCustomItems();
    } catch(e) { /* keep whatever custom list we already had */ }
  }

  function loadCustomItems() {
    try { adminCustomItems = JSON.parse(localStorage.getItem('tavernAdminCustom') || '[]').filter(i => i && i.name && i.category && i.category !== 'undefined'); } catch(e) { adminCustomItems = []; }
  }

  function saveCustomItems() {
    try {
      localStorage.setItem('tavernAdminCustom', JSON.stringify(adminCustomItems));
    } catch(e) { /* storage full or blocked; the list still works this session */ }
  }

  function allCategories() {
    const seen = new Set();
    const cats = [];
    TIER_ORDER.forEach(tierName => {
      const tier = barIngredients[tierName];
      if (!tier) return;
      Object.keys(tier.categories).forEach(cat => {
        if (!seen.has(cat)) { seen.add(cat); cats.push(cat); }
      });
    });
    return cats;
  }

  function parseIngredients(raw) {
    if (!raw) return [];
    return raw.split(/,(?![^(]*\))/).map(s => s.trim()).filter(Boolean);
  }

  // Keep in step with stripQuantity in js/finder.js — the two autocompletes must
  // offer the same names, or custom items added here match recipes differently
  // than the same item added on the guest side.
  function stripQuantity(ing) {
    return ing
      .replace(/^\d[\d./\-\s]*(oz|ml|dashes?|tsp|tbsp|cups?|rinse|splash|drops?|parts?|bar\s?spoons?|pinch|scoop|whole|large|small|medium|leaves?|slices?|wedges?|sprigs?)?\.?\s*/i, '')
      .replace(/^(top with|fresh|frozen|muddled|dried|ground|crushed|cracked|grated|sliced|cubed|chilled|warm|hot)\s+/i, '')
      .trim();
  }

  function buildRecipeIngredientIndex() {
    const seen = new Set();
    cocktails.forEach(drink => {
      parseIngredients(drink.ingredients).forEach(ing => {
        const name = stripQuantity(ing);
        if (name && name.length > 2) seen.add(name);
      });
    });
    return Array.from(seen).sort();
  }

  async function init() {
    loadConfig();
    // Revalidate rather than trust the cache: a new tickable ingredient or a
    // drink just added to the book must show up here immediately, and the
    // ETag makes this free when nothing has changed.
    const [biRes, cRes, esRes, brRes] = await Promise.all([
      fetch('../data/bar-ingredients.json', { cache: 'no-cache' }),
      fetch('../data/cocktails.json', { cache: 'no-cache' }),
      fetch('../data/easy-substitutions.json', { cache: 'no-cache' }),
      fetch('../data/brands.json', { cache: 'no-cache' })
    ]);
    barIngredients = await biRes.json();
    cocktails = await cRes.json();
    easySubs = await esRes.json();
    brandFamilies = await brRes.json();
    recipeIngIndex = buildRecipeIngredientIndex();
    loadCustomItems();
    await loadSavedMenus();

    if (config.token) {
      await readCurrentInventory();
      showAdmin();
    } else {
      showScreen('screen-setup');
    }
  }

  async function connect() {
    const token = document.getElementById('api-key-input').value.trim();
    const btn = document.getElementById('connect-btn');
    const errEl = document.getElementById('setup-error');
    if (!token) { errEl.textContent = 'Please paste your GitHub token.'; return; }
    btn.textContent = 'Connecting…';
    btn.disabled = true;
    errEl.textContent = '';
    try {
      // Verify token works by checking the repo
      const r = await fetch(`${GITHUB_API}/repos/${REPO}`, {
        headers: {
          'Authorization': `token ${token}`,
          'Accept': 'application/vnd.github.v3+json'
        }
      });
      if (!r.ok) throw new Error('Token not accepted — make sure you checked public_repo scope.');
      config = { token };
      saveConfig();
      await readCurrentInventory();
      showAdmin();
    } catch(e) {
      errEl.textContent = e.message || 'Connection failed. Check your token and try again.';
      btn.textContent = 'Connect';
      btn.disabled = false;
    }
  }

  function showQR() {
    showScreen('screen-qr');
    const qrEl = document.getElementById('qr-code');
    qrEl.innerHTML = '';
    new QRCode(qrEl, {
      text: TAVERN_URL,
      width: 240,
      height: 240,
      colorDark: '#1A1A1A',
      colorLight: '#F5E6D3',
      correctLevel: QRCode.CorrectLevel.M
    });
  }

  function showAdmin() {
    showScreen('screen-admin');
    renderTierSelector();
    renderChipArea();
    updateCount();
    setupSearch();
    const build = document.getElementById('admin-build');
    if (build) build.textContent = 'build ' + BUILD;
    const msg = document.getElementById('publish-msg');
    if (msg && readError) msg.textContent = readError;
  }

  function setupSearch() {
    const input = document.getElementById('admin-search');
    const resultsEl = document.getElementById('admin-search-results');
    if (!input) return;
    input.value = '';

    // Build flat item index across all tiers
    const searchIndex = [];
    TIER_ORDER.forEach((tierName, t) => {
      const tier = barIngredients[tierName];
      if (!tier) return;
      Object.values(tier.categories).forEach(items => {
        items.forEach(item => searchIndex.push({ name: item.name, tier: t }));
      });
    });

    function scrollToChip(name, tierIndex) {
      if (tierIndex >= 0 && activeTier < tierIndex) {
        activeTier = tierIndex;
        document.querySelectorAll('.admin-tier-btn').forEach((b, j) => b.classList.toggle('active', j === tierIndex));
        renderChipArea();
      }
      const chip = Array.from(document.querySelectorAll('#admin-chip-area .mybar-chip'))
        .find(c => {
          const label = c.querySelector('.custom-chip-label');
          return label ? label.textContent.trim() === name : c.textContent.trim() === name;
        });
      if (chip) {
        chip.scrollIntoView({ behavior: 'smooth', block: 'center' });
        chip.classList.add('admin-chip-highlight');
        setTimeout(() => chip.classList.remove('admin-chip-highlight'), 1400);
      }
    }

    function scrollToCustomAdd() {
      const addInput = document.querySelector('#admin-custom-section .custom-add-input');
      if (addInput) {
        addInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setTimeout(() => addInput.focus(), 350);
      }
    }

    input.addEventListener('input', () => {
      const q = input.value.trim().toLowerCase();
      resultsEl.innerHTML = '';
      if (!q) return;
      const customMatches = adminCustomItems
        .filter(i => i.name.toLowerCase().includes(q))
        .map(i => ({ name: i.name, tier: -1, isCustom: true }));
      const matches = [...customMatches, ...searchIndex.filter(i => i.name.toLowerCase().includes(q))].slice(0, 8);
      if (matches.length === 0) {
        const li = document.createElement('li');
        li.className = 'admin-search-result no-match';
        li.textContent = 'No match — tap to add as custom item';
        li.addEventListener('mousedown', () => {
          const addInput = document.querySelector('#admin-custom-section .custom-add-input');
          if (addInput) addInput.value = input.value.trim();
          resultsEl.innerHTML = '';
          input.value = '';
          scrollToCustomAdd();
        });
        resultsEl.appendChild(li);
      } else {
        matches.forEach(item => {
          const li = document.createElement('li');
          li.className = 'admin-search-result';
          li.textContent = item.name;
          li.addEventListener('mousedown', () => {
            resultsEl.innerHTML = '';
            input.value = '';
            scrollToChip(item.name, item.tier);
          });
          resultsEl.appendChild(li);
        });
      }
    });

    input.addEventListener('blur', () => {
      setTimeout(() => { resultsEl.innerHTML = ''; }, 150);
    });
  }

  function renderTierSelector() {
    const selector = document.getElementById('admin-tier-selector');
    selector.innerHTML = '';
    TIER_ORDER.forEach((name, i) => {
      const btn = document.createElement('button');
      btn.className = 'admin-tier-btn' + (i === activeTier ? ' active' : '');
      btn.textContent = name;
      btn.addEventListener('click', () => {
        activeTier = i;
        selector.querySelectorAll('.admin-tier-btn').forEach((b, j) => b.classList.toggle('active', j === i));
        renderChipArea();
      });
      selector.appendChild(btn);
    });
  }

  function showCustomChipMenu(e, itemName) {
    document.querySelectorAll('.custom-chip-menu').forEach(m => m.remove());
    const menu = document.createElement('div');
    menu.className = 'custom-chip-menu';
    const oosBtn = document.createElement('button');
    oosBtn.className = 'custom-chip-menu-btn';
    oosBtn.textContent = 'Out of Stock';
    oosBtn.addEventListener('mousedown', () => {
      tonight.delete(itemName);
      updateCount(); menu.remove(); renderChipArea();
    });
    const delBtn = document.createElement('button');
    delBtn.className = 'custom-chip-menu-btn delete';
    delBtn.textContent = 'Delete';
    delBtn.addEventListener('mousedown', () => {
      adminCustomItems = adminCustomItems.filter(i => i.name !== itemName);
      tonight.delete(itemName);
      saveCustomItems(); updateCount(); menu.remove(); renderChipArea();
    });
    menu.appendChild(oosBtn);
    menu.appendChild(delBtn);
    document.body.appendChild(menu);
    const rect = e.target.getBoundingClientRect();
    menu.style.top = (rect.bottom + window.scrollY + 6) + 'px';
    menu.style.left = Math.max(8, rect.left) + 'px';
    setTimeout(() => document.addEventListener('click', () => menu.remove(), { once: true }), 0);
  }

  function renderChipArea() {
    const area = document.getElementById('admin-chip-area');
    area.innerHTML = '';

    const merged = {};
    const order = [];
    for (let t = 0; t <= activeTier; t++) {
      const tier = barIngredients[TIER_ORDER[t]];
      if (!tier) continue;
      for (const [catName, items] of Object.entries(tier.categories)) {
        if (!merged[catName]) { merged[catName] = []; order.push(catName); }
        merged[catName].push(...items.map(i => ({ ...i, isCustom: false })));
      }
    }
    // Inject custom items into their categories
    adminCustomItems.forEach(item => {
      const cat = item.category;
      if (!merged[cat]) { merged[cat] = []; order.push(cat); }
      merged[cat].push({ name: item.name, isCustom: true });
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
          chip.className = 'mybar-chip custom-bar-chip' + (tonight.has(item.name) ? ' checked' : '');
          chip.innerHTML = `<span class="custom-chip-label">${item.name}</span><span class="custom-chip-x">×</span>`;
          chip.querySelector('.custom-chip-label').addEventListener('click', () => {
            if (tonight.has(item.name)) tonight.delete(item.name);
            else tonight.add(item.name);
            updateCount(); renderChipArea();
          });
          chip.querySelector('.custom-chip-x').addEventListener('click', e => { e.stopPropagation(); showCustomChipMenu(e, item.name); });
        } else {
          chip.className = 'mybar-chip' + (tonight.has(item.name) ? ' checked' : '');
          chip.textContent = item.name;
          chip.addEventListener('click', () => {
            if (tonight.has(item.name)) { tonight.delete(item.name); chip.classList.remove('checked'); }
            else { tonight.add(item.name); chip.classList.add('checked'); }
            updateCount();
          });
        }
        chips.appendChild(chip);
      });
      section.appendChild(chips);
      area.appendChild(section);
    }
    renderCustomSection(area);
  }

  function renderCustomSection(area) {
    const existing = document.getElementById('admin-custom-section');
    if (existing) existing.remove();

    const section = document.createElement('div');
    section.className = 'mybar-category';
    section.id = 'admin-custom-section';

    const title = document.createElement('div');
    title.className = 'mybar-category-title';
    title.textContent = 'Add Custom Item';
    section.appendChild(title);

    const addRow = document.createElement('div');
    addRow.className = 'custom-add-row';
    const cats = allCategories();
    const selectOpts = cats.map(c => `<option value="${c}">${c}</option>`).join('');
    addRow.innerHTML = `
      <select class="custom-add-select"><option value="">Category…</option>${selectOpts}</select>
      <input type="text" class="custom-add-input" placeholder="Item name" autocomplete="off" autocorrect="off" spellcheck="false">
      <button class="custom-add-btn">Add</button>`;
    const select = addRow.querySelector('.custom-add-select');
    const input = addRow.querySelector('.custom-add-input');
    const btn = addRow.querySelector('.custom-add-btn');

    const suggBox = document.createElement('ul');
    suggBox.className = 'mybar-search-results custom-sugg-list';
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
      adminCustomItems.push({ name: val, category: cat });
      tonight.add(val);
      saveCustomItems();
      input.value = '';
      suggBox.innerHTML = '';
      updateCount();
      renderChipArea();
    });
    section.appendChild(addRow);
    area.appendChild(section);
  }

  function updateCount() {
    const el = document.getElementById('admin-count');
    if (el) el.textContent = tonight.size > 0 ? `${tonight.size} items` : '';
  }

  // Publishing overwrites the live file outright. Two ways that goes wrong:
  // the inventory never loaded (we would write an empty bar), or a cleared
  // browser quietly dropped a pile of bottles. Neither should pass silently.
  // ── Saved menus ───────────────────────────────────────────────────────
  // The Finder writes these to localStorage under the same origin, so a menu
  // saved there is already here. Publishing is what makes it outlast the
  // browser: Safari clears a site's storage after about a week unvisited.
  const MENUS_KEY = 'terribleTavernMenus';

  async function loadSavedMenus() {
    try {
      const raw = JSON.parse(localStorage.getItem(MENUS_KEY) || '[]');
      savedMenus = raw.filter(m => m && m.name && (Array.isArray(m.drinks) || m.deleted));
    } catch(e) { savedMenus = []; }

    // Merge in what is already published, newest save winning, so publishing
    // from this device cannot quietly drop a menu saved on another one.
    try {
      const r = await fetch('../data/saved-menus.json', { cache: 'no-cache' });
      if (!r.ok) { menusRead = 0; return; }
      const d = await r.json();
      const published = Array.isArray(d) ? d : (d.menus || []);
      menusRead = published.filter(m => m && m.name && Array.isArray(m.drinks)).length;
      published.forEach(pm => {
        if (!pm || !pm.name || !Array.isArray(pm.drinks)) return;
        const mine = savedMenus.find(m => m.name === pm.name);
        if (!mine) { savedMenus.push(pm); return; }
        if (String(pm.saved || '') > String(mine.saved || '')) savedMenus[savedMenus.indexOf(mine)] = pm;
      });
      writeSavedMenus();
    } catch(e) {
      // Could not read the published file, so we have no idea what is live.
      menusRead = null;
    }
  }

  function writeSavedMenus() {
    try { localStorage.setItem(MENUS_KEY, JSON.stringify(savedMenus)); }
    catch(e) { console.warn('Could not save menus to this device:', e); }
  }

  function liveMenus() { return savedMenus.filter(m => !m.deleted); }

  function showMenus() {
    showScreen('screen-menus');
    renderMenus();
  }

  function renderMenus() {
    const box = document.getElementById('menus-list');
    const msg = document.getElementById('menus-msg');
    if (msg) msg.textContent = '';
    const menus = liveMenus().slice()
      .sort((a, b) => String(b.saved || '').localeCompare(String(a.saved || '')));

    document.getElementById('menus-summary').textContent = menusRead === null
      ? 'Could not read what is published, so publishing is blocked until you reload.'
      : `${menus.length} saved here · ${menusRead} published on the site.`;

    if (!menus.length) {
      box.innerHTML = '<p class="admin-subtitle">No saved menus. Build one in the Finder and tap '
                    + 'Save This Menu, then come back here to publish it.</p>';
      return;
    }
    box.innerHTML = menus.map(m => {
      const when = m.saved
        ? new Date(m.saved).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
        : '';
      const vibe = (m.mood || []).join(', ');
      const n = m.drinks.length;
      return `<div class="sl-row">
        <span class="sl-name">${slEsc(m.name)}<br>
          <span class="sl-note">${n} drink${n === 1 ? '' : 's'}${vibe ? ' · ' + slEsc(vibe) : ''}${when ? ' · ' + when : ''}</span>
        </span>
        <button class="rf-chip menus-remove" data-name="${slEsc(m.name)}">Remove</button>
      </div>`;
    }).join('');
    box.querySelectorAll('.menus-remove').forEach(b => {
      b.addEventListener('click', () => removeMenu(b.dataset.name));
    });
  }

  function removeMenu(name) {
    const rec = savedMenus.find(m => m.name === name && !m.deleted);
    if (!rec) return;
    if (!window.confirm(`Remove the saved menu "${name}"? It goes when you publish.`)) return;
    savedMenus[savedMenus.indexOf(rec)] =
      { name: name, saved: new Date().toISOString(), deleted: true };
    writeSavedMenus();
    renderMenus();
    document.getElementById('menus-msg').textContent =
      'Removed here. Tap Publish Saved Menus to take it off the site.';
  }

  async function publishMenus() {
    const btn = document.getElementById('menus-publish-btn');
    const msg = document.getElementById('menus-msg');
    msg.textContent = '';

    if (menusRead === null) {
      msg.textContent = "Couldn't read what's published, so publishing now could wipe it. Reload the page first.";
      return;
    }
    const going = menusRead - liveMenus().length;
    if (going > 0 && !window.confirm(
          `This will remove ${going} saved menu${going === 1 ? '' : 's'} from the site. Publish anyway?`)) {
      msg.textContent = 'Nothing published.';
      return;
    }

    btn.textContent = 'Publishing…';
    btn.disabled = true;
    try {
      // Tombstones are this browser's bookkeeping; the site gets the menus.
      const content = { menus: liveMenus() };
      const encoded = btoa(unescape(encodeURIComponent(JSON.stringify(content, null, 2))));
      const send = async () => {
        const sha = await getFileSha(MENUS_PATH);
        const body = { message: 'Update saved menus', content: encoded, branch: BRANCH };
        if (sha) body.sha = sha;
        return fetch(`${GITHUB_API}/repos/${REPO}/contents/${MENUS_PATH}`,
                     { method: 'PUT', headers: ghHeaders(), body: JSON.stringify(body) });
      };

      let r = await send();
      if (r.status === 409 || r.status === 422) r = await send();

      if (!r.ok) {
        let detail = '';
        try { detail = (await r.json()).message || ''; } catch(e) {}
        throw new Error(
          r.status === 401 || r.status === 403
            ? 'Your GitHub token was rejected. Tap Reset Setup and paste a new one.'
            : r.status === 409 || r.status === 422
              ? 'The saved menus changed elsewhere. Reload the page and publish again.'
              : `GitHub said ${r.status}${detail ? ': ' + detail : ''}`);
      }

      // What we just wrote is live now, and the tombstones have done their job.
      savedMenus = liveMenus();
      writeSavedMenus();
      menusRead = savedMenus.length;
      renderMenus();
      btn.textContent = '✓ Published! Live in ~1 min';
      setTimeout(() => { btn.textContent = 'Publish Saved Menus'; btn.disabled = false; }, 6000);
    } catch(e) {
      btn.textContent = 'Publish Saved Menus';
      btn.disabled = false;
      msg.textContent = e.message && !/^\s*$/.test(e.message)
        ? e.message
        : 'Could not reach GitHub — check your connection and try again.';
    }
  }

  function publishWouldDestroy() {
    if (!lastRead) {
      return "Tonight's bar hasn't loaded yet, so publishing now would wipe it. Reload the page first.";
    }
    const lostItems = lastRead.items - tonight.size;
    const lostCustom = lastRead.custom - adminCustomItems.length;
    if (lostItems < 10 && lostCustom < 1) return null;
    const bits = [];
    if (lostItems > 0) bits.push(`${lostItems} ingredient${lostItems === 1 ? '' : 's'}`);
    if (lostCustom > 0) bits.push(`${lostCustom} custom bottle${lostCustom === 1 ? '' : 's'}`);
    return `This will remove ${bits.join(' and ')} from the published bar. Publish anyway?`;
  }

  async function publish() {
    const btn = document.getElementById('publish-btn');
    const msg = document.getElementById('publish-msg');
    msg.textContent = '';

    const warning = publishWouldDestroy();
    if (warning) {
      if (!lastRead) { msg.textContent = warning; return; }
      if (!window.confirm(warning)) { msg.textContent = 'Nothing published.'; return; }
    }

    btn.textContent = 'Publishing…';
    btn.disabled = true;
    try {
      // Custom bottles ride along, or guests see a smaller bar than is really
      // stocked: they have no other way to learn about anything hand-added here.
      const content = { items: [...tonight], custom: adminCustomItems };
      const encoded = btoa(unescape(encodeURIComponent(JSON.stringify(content, null, 2))));
      const send = async () => {
        const sha = await getFileSha(FILE_PATH);
        const body = { message: 'Update tavern inventory', content: encoded, branch: BRANCH };
        if (sha) body.sha = sha;
        return fetch(`${GITHUB_API}/repos/${REPO}/contents/${FILE_PATH}`,
                     { method: 'PUT', headers: ghHeaders(), body: JSON.stringify(body) });
      };

      let r = await send();
      // A conflict means the file moved under us; one fresh read usually settles it.
      if (r.status === 409 || r.status === 422) r = await send();

      if (!r.ok) {
        let detail = '';
        try { detail = (await r.json()).message || ''; } catch(e) {}
        throw new Error(
          r.status === 401 || r.status === 403
            ? 'Your GitHub token was rejected. Tap Reset Setup and paste a new one.'
            : r.status === 409 || r.status === 422
              ? 'The inventory changed elsewhere. Reload the page and publish again.'
              : `GitHub said ${r.status}${detail ? ': ' + detail : ''}`);
      }

      localStorage.setItem('terribleTavernBar', JSON.stringify([...tonight]));
      localStorage.setItem('terribleTavernCustomBar', JSON.stringify(adminCustomItems));
      // This is the live state now, so a second publish this session compares
      // against what we just wrote rather than re-warning about the same edit.
      lastRead = { items: tonight.size, custom: adminCustomItems.length };
      msg.textContent = '';
      btn.textContent = '✓ Published! Live in ~1 min';
      setTimeout(() => { btn.textContent = 'Publish Tonight\'s Bar'; btn.disabled = false; }, 6000);
    } catch(e) {
      // Say what actually went wrong; "try again" alone sent us guessing.
      btn.textContent = 'Publish Tonight\'s Bar';
      btn.disabled = false;
      msg.textContent = e.message && !/^\s*$/.test(e.message)
        ? e.message
        : 'Could not reach GitHub — check your connection and try again.';
    }
  }

  function clearAll() {
    tonight.clear();
    adminCustomItems = [];
    saveCustomItems();
    document.querySelectorAll('#admin-chip-area .mybar-chip').forEach(c => c.classList.remove('checked'));
    renderCustomSection(document.getElementById('admin-chip-area'));
    updateCount();
  }

  function copyToken() {
    const token = config.token;
    if (!token) return;
    navigator.clipboard.writeText(token).then(() => {
      const btn = document.getElementById('copy-token-btn');
      const orig = btn.textContent;
      btn.textContent = '✓ Copied!';
      setTimeout(() => { btn.textContent = orig; }, 2000);
    });
  }

  function resetSetup() {
    if (!confirm('This will disconnect this device from admin. Continue?')) return;
    localStorage.removeItem(STORAGE);
    config = {};
    tonight = new Set();
    document.getElementById('api-key-input').value = '';
    document.getElementById('setup-error').textContent = '';
    document.getElementById('connect-btn').textContent = 'Connect';
    document.getElementById('connect-btn').disabled = false;
    showScreen('screen-setup');
  }

  init().catch(console.error);

  // ── Adding a drink to the master database ─────────────────────────────
  const RECIPE_FILE = 'data/cocktails.json';
  const SPIRIT_CATEGORIES = ['Whiskey / Bourbon / Rye','Tequila / Mezcal','Gin','Rum','Vodka',
                             'Spritz / Sparkling','Amaro / Bitter-Forward','Brandy / Cognac'];
  const RECIPE_MOODS = ['Refreshing','Celebratory','Porch Sipper','Date Night','Cozy','Adventurous',
                        'Contemplative','Nightcap','Crowd Pleaser','Campfire','Dessert',
                        'Day Drinking','Tailgating','Venting','Holiday Specials'];
  const RECIPE_SEASONS = ['All-Season','Winter','Spring','Summer','Fall'];
  let recipePickedMoods = new Set();

  function showRecipes() {
    document.getElementById('ar-category').innerHTML =
      SPIRIT_CATEGORIES.map(c => `<option value="${c}">${c}</option>`).join('');
    document.getElementById('ar-season').innerHTML =
      RECIPE_SEASONS.map(s => `<option value="${s}">${s}</option>`).join('');
    recipePickedMoods = new Set();
    const chips = document.getElementById('ar-moods');
    chips.innerHTML = '';
    RECIPE_MOODS.forEach(m => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'rf-chip'; b.textContent = m;
      b.addEventListener('click', () => {
        if (recipePickedMoods.has(m)) { recipePickedMoods.delete(m); b.classList.remove('selected'); }
        else if (recipePickedMoods.size < 3) { recipePickedMoods.add(m); b.classList.add('selected'); }
      });
      chips.appendChild(b);
    });
    ['ar-name','ar-ingredients','ar-method','ar-glass','ar-notes','ar-attribution','ar-paste']
      .forEach(id => { document.getElementById(id).value = ''; });
    document.getElementById('ar-error').textContent = '';
    document.getElementById('ar-paste-msg').textContent = '';
    showScreen('screen-recipe');
  }

  // A guest's share text carries a TTDRINK1: payload; pull it out and fill the form.
  function decodeSubmission() {
    const msg = document.getElementById('ar-paste-msg');
    const raw = document.getElementById('ar-paste').value;
    const m = raw.match(/TTDRINK1:([A-Za-z0-9+/=]+)/);
    if (!m) { msg.textContent = 'No submission found in that text.'; return; }
    let r;
    try { r = JSON.parse(decodeURIComponent(escape(atob(m[1])))); }
    catch(e) { msg.textContent = 'That submission is damaged — ask them to resend.'; return; }
    if (!r || !r.name || !r.ingredients) { msg.textContent = 'That submission is missing a name or ingredients.'; return; }

    document.getElementById('ar-name').value = r.name || '';
    if (SPIRIT_CATEGORIES.includes(r.category)) document.getElementById('ar-category').value = r.category;
    document.getElementById('ar-ingredients').value =
      String(r.ingredients).split(/,(?![^(]*\))/).map(s => s.trim()).filter(Boolean).join('\n');
    document.getElementById('ar-method').value = r.method || '';
    document.getElementById('ar-glass').value = r.glass || '';
    document.getElementById('ar-notes').value = r.notes || '';
    if (RECIPE_SEASONS.includes(r.season)) document.getElementById('ar-season').value = r.season;
    recipePickedMoods = new Set((r.moods || []).filter(x => RECIPE_MOODS.includes(x)).slice(0, 3));
    document.querySelectorAll('#ar-moods .rf-chip').forEach(b =>
      b.classList.toggle('selected', recipePickedMoods.has(b.textContent)));
    msg.textContent = `Loaded "${r.name}" — review it, add a credit, then add it to the book.`;
  }

  async function saveToBook() {
    const err = document.getElementById('ar-error');
    const btn = document.getElementById('ar-save-btn');
    const name = document.getElementById('ar-name').value.trim();
    const lines = document.getElementById('ar-ingredients').value
      .split('\n').map(s => s.trim()).filter(Boolean);

    if (!name) { err.textContent = 'Give it a name.'; return; }
    if (!lines.length) { err.textContent = 'Add at least one ingredient.'; return; }
    if (cocktails.some(d => d.name.toLowerCase() === name.toLowerCase())) {
      err.textContent = `"${name}" is already in the book.`; return;
    }

    const moods = recipePickedMoods.size ? [...recipePickedMoods] : ['Crowd Pleaser'];
    const category = document.getElementById('ar-category').value;
    const drink = {
      name, category, spirits: category,
      ingredients: lines.join(', '),
      method: document.getElementById('ar-method').value.trim(),
      glass: document.getElementById('ar-glass').value.trim(),
      notes: document.getElementById('ar-notes').value.trim(),
      season: document.getElementById('ar-season').value,
      sequence: 'Any Time',
      moods, primary_mood: moods[0], mood_score: 4,
      attribution: document.getElementById('ar-attribution').value.trim()
    };

    err.textContent = '';
    btn.textContent = 'Adding…'; btn.disabled = true;
    try {
      // Re-read before writing so a drink added elsewhere is not overwritten.
      const cur = await fetch(`${GITHUB_API}/repos/${REPO}/contents/${RECIPE_FILE}?ref=${BRANCH}&t=${Date.now()}`,
                              { headers: ghHeaders(), cache: 'no-store' });
      if (!cur.ok) throw new Error('read');
      const meta = await cur.json();
      const book = JSON.parse(decodeURIComponent(escape(atob(meta.content.replace(/\n/g, '')))));
      if (book.some(d => d.name.toLowerCase() === name.toLowerCase())) throw new Error('duplicate');
      book.push(drink);

      const put = await fetch(`${GITHUB_API}/repos/${REPO}/contents/${RECIPE_FILE}`, {
        method: 'PUT', headers: ghHeaders(),
        body: JSON.stringify({
          message: `Add ${name} to the book`,
          content: btoa(unescape(encodeURIComponent(JSON.stringify(book, null, 2)))),
          branch: BRANCH, sha: meta.sha
        })
      });
      if (!put.ok) throw new Error('write');

      cocktails = book;
      btn.textContent = `✓ Added — live in ~1 min`;
      setTimeout(() => { btn.textContent = 'Add to the Book'; btn.disabled = false; showRecipes(); }, 2500);
    } catch(e) {
      err.textContent = e.message === 'duplicate'
        ? 'Someone just added a drink by that name. Pick another.'
        : 'Could not reach GitHub — check your connection and try again.';
      btn.textContent = 'Add to the Book'; btn.disabled = false;
    }
  }


  // ---- Shopping list -------------------------------------------------------
  // What to buy next, ranked by how many drinks each addition makes pourable.
  //
  // Ranking by how often an ingredient is named gets this wrong: a drink short
  // of two bottles only becomes pourable when both arrive. So this is a set
  // cover, picked greedily, re-scored after every pick.
  //
  // Scoring a candidate by re-running makeability over the whole book would be
  // a million matcher calls. Instead each candidate is asked ONCE which of the
  // missing ingredients it answers; after that the rounds are set lookups.

  const SL_MOODS = ['Refreshing','Celebratory','Porch Sipper','Date Night','Cozy','Adventurous',
                    'Contemplative','Nightcap','Crowd Pleaser','Campfire','Dessert',
                    'Day Drinking','Tailgating','Venting','Holiday Specials'];
  const TO_BUY_MAX = 12, TO_MAKE_MAX = 8;
  let shoppingList = null;        // last built, for the PDF and the share text

  function matcherFor(extra) {
    const bar = new Set(tonight);
    (extra || []).forEach(n => bar.add(n));
    return TavernMatch.createMatcher({
      barIngredients, easySubs, brandFamilies,
      bar: () => bar, customBar: () => adminCustomItems
    });
  }

  function tickableItems() {
    const out = [];
    for (const tier of Object.values(barIngredients))
      for (const items of Object.values(tier.categories || {}))
        for (const it of items) out.push(it);
    return out;
  }

  function showShopping() {
    const sel = document.getElementById('sl-vibe');
    if (!sel.options.length)
      sel.innerHTML = '<option value="">Every drink in the book</option>' +
        SL_MOODS.map(m => `<option value="${m}">${m}</option>`).join('');
    showScreen('screen-shopping');
    buildShopping();
  }

  function buildShopping() {
    const vibe = document.getElementById('sl-vibe').value;
    document.getElementById('sl-msg').textContent = '';
    document.getElementById('sl-summary').textContent = '';
    document.getElementById('sl-results').innerHTML =
      '<p class="admin-subtitle">Working it out…</p>';
    setTimeout(() => computeShopping(vibe), 20);   // let that paint first
  }

  function computeShopping(vibe) {
    const M0 = matcherFor([]);
    const scope = cocktails.filter(d => !vibe || (d.moods || []).includes(vibe));
    const blocked = [];
    let pourableNow = 0;
    scope.forEach(d => {
      const miss = M0.drinkMakeability(d).missing;
      if (miss.length) blocked.push({ name: d.name, missing: miss });
      else pourableNow++;
    });

    const wanted = [...new Set(blocked.flatMap(b => b.missing))];
    // Every one of these is already known NOT to be covered by tonight's bar,
    // and matching only ever adds - no bottle cancels another. So "would
    // tonight + X cover it" is just "does X cover it", and X can be asked on
    // its own. That matters: a one-bottle bar skips 260 of 261 items on a Set
    // lookup instead of running every keyword in the list.
    // Asking all 128 candidates about all ~2,500 missing ingredients is most of
    // a second's work wasted: a bottle can only answer an ingredient they share
    // a word with. Every way the matcher can say yes - the item's own name, its
    // aliases, its family tag, its base spirit - needs a shared word, so an
    // index over those words is complete, not a heuristic.
    const sing = w => w.replace(/ies$/, 'y').replace(/(?:es|s)$/, '');
    const words = t => String(t).toLowerCase().replace(/[^a-z0-9\s]/g, ' ')
                        .split(/\s+/).filter(Boolean).map(sing);
    const byWord = new Map();
    const pool = [];
    tickableItems().forEach(item => {
      if (tonight.has(item.name)) return;
      // A catalogue of exactly one bottle, not the whole list with one ticked.
      const solo = new Set([item.name]);
      const entry = { name: item.name, answers: new Set(), M: TavernMatch.createMatcher({
        barIngredients: { only: { categories: { all: [item] } } },
        easySubs, brandFamilies, bar: () => solo, customBar: () => []
      }) };
      pool.push(entry);
      const keys = new Set([].concat(
        words(item.name),
        (item.match || []).flatMap(words),
        (item.family || []).flatMap(words),
        (item.base || []).flatMap(words)));
      keys.forEach(k => {
        if (!byWord.has(k)) byWord.set(k, []);
        byWord.get(k).push(entry);
      });
    });

    wanted.forEach(ing => {
      const seen = new Set();
      words(ing).forEach(w => (byWord.get(w) || []).forEach(e => {
        if (seen.has(e)) return;
        seen.add(e);
        if (e.M.ingredientAvailable(ing)) e.answers.add(ing);
      }));
    });
    const candidates = pool.filter(e => e.answers.size).map(e => ({ name: e.name, answers: e.answers }));

    const covered = new Set();
    const done = new Set();
    const picked = [], steps = [];
    let running = pourableNow;
    for (let round = 0; round < TO_BUY_MAX; round++) {
      let best = null;
      for (const c of candidates) {
        if (picked.includes(c.name)) continue;
        const now = blocked.filter(b => !done.has(b.name) &&
          b.missing.every(m => covered.has(m) || c.answers.has(m)));
        if (!best || now.length > best.now.length) best = { c, now };
      }
      if (!best || !best.now.length) break;
      best.c.answers.forEach(m => covered.add(m));
      best.now.forEach(b => done.add(b.name));
      picked.push(best.c.name);
      running += best.now.length;
      steps.push({ item: best.c.name, unlocked: best.now.map(b => b.name), runningTotal: running });
    }

    // Anything still blocking a drink that no bottle on the list can answer is
    // a house prep. You make these; you cannot buy them.
    const buyable = new Set();
    candidates.forEach(c => c.answers.forEach(m => buyable.add(m)));
    const makes = new Map();
    blocked.forEach(b => {
      if (done.has(b.name)) return;
      b.missing.forEach(ing => {
        if (buyable.has(ing)) return;
        const label = M0.stripQuantity(ing) || ing;
        const key = label.toLowerCase();
        if (!makes.has(key)) makes.set(key, { label, drinks: [] });
        makes.get(key).drinks.push(b.name);
      });
    });
    const toMake = [...makes.values()]
      .sort((a, b) => b.drinks.length - a.drinks.length || a.label.localeCompare(b.label))
      .slice(0, TO_MAKE_MAX);

    shoppingList = { vibe: vibe || 'Every drink in the book', scope: scope.length,
                     startedAt: pourableNow, steps, toMake };
    renderShopping();
  }

  function slEsc(t) {
    return String(t).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
  }

  function renderShopping() {
    const s = shoppingList;
    const end = s.steps.length ? s.steps[s.steps.length - 1].runningTotal : s.startedAt;
    document.getElementById('sl-summary').textContent = s.steps.length
      ? `${s.startedAt} of ${s.scope} pourable now. These ${s.steps.length} take you to ${end}.`
      : `${s.startedAt} of ${s.scope} pourable now.`;

    const row = (n, label, note) =>
      `<div class="sl-row"><span class="sl-num">${n}</span>` +
      `<span class="sl-name">${slEsc(label)}</span>` +
      `<span class="sl-note">${slEsc(note)}</span></div>`;
    const count = l => l.length === 1 ? l[0] : l.length + ' drinks';

    let html = '';
    if (s.steps.length) {
      html += '<h3 class="sl-head">To buy</h3>';
      s.steps.forEach((st, i) => { html += row(i + 1, st.item, count(st.unlocked)); });
    } else {
      html += '<p class="admin-subtitle">Nothing you could buy adds another drink here.</p>';
    }
    if (s.toMake.length) {
      html += '<h3 class="sl-head">To make</h3>' +
        '<p class="admin-subtitle">No bottle covers these — they are house preps.</p>';
      s.toMake.forEach((m, i) => { html += row(i + 1, m.label, count(m.drinks)); });
    }
    document.getElementById('sl-results').innerHTML = html;
  }

  function shoppingText() {
    const s = shoppingList;
    if (!s) return '';
    const L = ['Terrible Tavern — shopping list', `For: ${s.vibe}`,
               `${s.startedAt} of ${s.scope} pourable now.`, ''];
    if (s.steps.length) {
      L.push('TO BUY');
      s.steps.forEach((st, i) =>
        L.push(`  ${i + 1}. ${st.item} — ${st.unlocked.length}: ${st.unlocked.join(', ')}`));
      L.push('');
    }
    if (s.toMake.length) {
      L.push('TO MAKE (no bottle covers these)');
      s.toMake.forEach(m => L.push(`  • ${m.label} — ${m.drinks.length}: ${m.drinks.join(', ')}`));
    }
    return L.join('\n');
  }

  async function shoppingShare() {
    const msg = document.getElementById('sl-msg');
    const text = shoppingText();
    if (!text) { msg.textContent = 'Build the list first.'; return; }
    try {
      if (navigator.share) { await navigator.share({ title: 'Shopping list', text }); return; }
      await navigator.clipboard.writeText(text);
      msg.textContent = 'Copied.';
    } catch (e) {
      if (e && e.name === 'AbortError') return;        // share sheet dismissed
      msg.textContent = 'Could not copy — select the list and copy it by hand.';
    }
  }

  function shoppingPDF() {
    const s = shoppingList;
    const msg = document.getElementById('sl-msg');
    if (!s) { msg.textContent = 'Build the list first.'; return; }
    const w = window.open('', '_blank');
    if (!w) { msg.textContent = 'Your browser blocked the print window. Allow pop-ups for this site.'; return; }
    const rows = l => l.map(x => `<tr><td>${slEsc(x[0])}</td><td>${slEsc(x[1])}</td></tr>`).join('');
    const count = l => l.length === 1 ? l[0] : l.length + ' drinks';
    w.document.write(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Shopping List</title>
      <style>body{font-family:Georgia,serif;margin:40px;color:#1A1A1A}
      h1{font-size:22px;margin:0 0 4px}
      h2{font-size:14px;margin:24px 0 6px;text-transform:uppercase;letter-spacing:.08em;color:#5D4037}
      p.sub{color:#666;margin:0 0 18px;font-size:13px}
      table{border-collapse:collapse;width:100%}
      td{padding:6px 0;border-bottom:1px solid #eee;font-size:14px;vertical-align:top}
      td:last-child{color:#666;text-align:right;padding-left:20px}</style></head><body>
      <h1>Shopping List</h1>
      <p class="sub">${slEsc(s.vibe)} &middot; ${s.startedAt} of ${s.scope} pourable now</p>
      ${s.steps.length ? '<h2>To buy</h2><table>' + rows(s.steps.map((x, i) =>
        [`${i + 1}. ${x.item}`, count(x.unlocked)])) + '</table>' : ''}
      ${s.toMake.length ? '<h2>To make</h2><table>' + rows(s.toMake.map(m =>
        [m.label, count(m.drinks)])) + '</table>' : ''}
      </body></html>`);
    w.document.close();
    setTimeout(() => w.print(), 300);
  }

  function backToAdmin() { showScreen('screen-admin'); }

  return { connect, showQR, showAdmin, publish, clearAll, resetSetup, copyToken,
           showRecipes, decodeSubmission, saveToBook,
           showShopping, buildShopping, shoppingPDF, shoppingShare, backToAdmin,
           showMenus, publishMenus };
})();
