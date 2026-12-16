const GITHUB_API = 'https://api.github.com';
const REPO = 'Futches/terribletavern';
const BRANCH = 'claude/create-tavern-website-Q10zE';
const FILE_PATH = 'data/tavern-tonight.json';
const TAVERN_URL = 'https://terribletavern.com/finder?tavern=1';
const STORAGE = 'tavernAdmin';
const TIER_ORDER = ['Essentials', 'Advanced', 'Deep Cuts'];

let config = {};
let barIngredients = {};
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
const BUILD = '2026-12-15a';
let activeTier = 2;
let adminCustomItems = []; // [{name, category}]
let recipeIngIndex = [];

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
  async function getFileSha() {
    const r = await fetch(
      `${GITHUB_API}/repos/${REPO}/contents/${FILE_PATH}?ref=${BRANCH}&t=${Date.now()}`,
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
    const [biRes, cRes] = await Promise.all([
      fetch('../data/bar-ingredients.json', { cache: 'no-cache' }),
      fetch('../data/cocktails.json', { cache: 'no-cache' })
    ]);
    barIngredients = await biRes.json();
    cocktails = await cRes.json();
    recipeIngIndex = buildRecipeIngredientIndex();
    loadCustomItems();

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
        const sha = await getFileSha();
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

  return { connect, showQR, showAdmin, publish, clearAll, resetSetup, copyToken,
           showRecipes, decodeSubmission, saveToBook };
})();
