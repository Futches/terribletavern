// Shared ingredient matcher.
//
// This logic decides whether a bar can pour a drink, and it used to live only
// in js/finder.js. tavern-admin needs the same answers to build a shopping
// list, and CLAUDE.md records that admin.js copying finder.js has already
// drifted once, so there is one copy and both pages load it.
//
// createMatcher() is given the data it needs and returns the matching API.
// Pass functions for bar and customBar, not snapshots: the Finder swaps bars
// when a guest visits the tavern, and the matcher must follow.
(function (root) {
  'use strict';

  // One spelling for things people type several ways: accents, curly quotes,
  // "St." against "St", "infused-gin" against "infused gin". "Passoã" on a
  // recipe and "passoa" on the bottle list are the same bottle.
  const deaccentAll = t => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const unpunctuate = t => t.replace(/[\u2018\u2019]/g, "'").replace(/([a-z])\./gi, '$1')
                            .replace(/-/g, ' ').replace(/\s+/g, ' ');
  const fold = t => deaccentAll(unpunctuate(String(t).toLowerCase()));

  function createMatcher(opts) {
    const barIngredients = opts.barIngredients || {};
    const easySubs       = opts.easySubs || [];
    const brandFamilies  = opts.brandFamilies || {};
    const getBar         = typeof opts.bar === 'function' ? opts.bar : () => opts.bar || new Set();
    const getCustom      = typeof opts.customBar === 'function' ? opts.customBar : () => opts.customBar || [];
    // The lifted code reads these names directly.
    const myBar = { get size() { return getBar().size; },
                    has: n => getBar().has(n) || impliedByCustom.has(n) };
    const customBar = { [Symbol.iterator]: function* () { yield* getCustom(); },
                        get length() { return getCustom().length; } };

    // Needed by the brand lookup below; the Finder has its own copies for the
    // substitution notes, which are a separate concern.
    const deaccent = str => str.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const byLengthDesc = o => Object.keys(o).filter(k => k[0] !== '_').sort((a, b) => b.length - a.length);

    // Every lookup used to walk barIngredients -> categories -> items afresh.
    // That nested walk, not the matching itself, was the cost: flattened once
    // here it becomes a single array pass. Same items, same order.
    // These guards are here for malformed bar data. They must not also swallow
    // our own mistakes: a ReferenceError in here reads exactly like an empty
    // bar, and every drink silently becomes unmakeable. Say so, loudly.
    let warned = false;
    function barDataProblem(e) {
      if (warned) return;
      warned = true;
      console.error('TavernMatch: matching aborted, treating the bar as empty.', e);
    }

    let flatItems = null;
    function allItems() {
      if (flatItems) return flatItems;
      flatItems = [];
      for (const tier of Object.values(barIngredients)) {
        if (!tier || !tier.categories) continue;
        for (const items of Object.values(tier.categories))
          for (const item of items) flatItems.push(item);
      }
      return flatItems;
    }

    // Whole-word keyword matcher (allows a trailing plural s/es), compiled once per keyword.
    // Plain substring matching wrongly satisfies "ginger beer" from "gin", "lemonade" from
    // "lemon", "pineapple juice" from "apple juice", etc.
    //
    // A second pass ignores spelling differences. A keyword that carries an
    // accent keeps it: "rosé" folded to "rose" would claim rose petals.
    const kwRegexCache = new Map();
    const foldCache = new Map();
    const wholeWord = kw =>
      new RegExp('(?<![a-z])' + kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?:s|es)?(?![a-z])', 'i');
    function keywordMatches(kw, lower) {
      let re = kwRegexCache.get(kw);
      if (!re) {
        const plain = unpunctuate(kw);
        re = { exact: wholeWord(kw), loose: deaccentAll(plain) === plain ? wholeWord(plain) : null };
        kwRegexCache.set(kw, re);
      }
      if (re.exact.test(lower)) return true;
      if (!re.loose) return false;
      let folded = foldCache.get(lower);
      if (folded === undefined) { folded = fold(lower); foldCache.set(lower, folded); }
      return re.loose.test(folded);
    }

    // A hand-added bottle is often one the list already knows under a shorter
    // name: "St. George Spiced Pear Liquor" is the list's pear liqueur, and
    // recipes just say "St. George Spiced Pear". So a custom bottle whose name
    // contains a listed bottle's keyword counts as that bottle too.
    //
    // Two-word keywords only, longest wins: one word would make "Maple Bitters"
    // maple syrup and "Quince Brandy" a cognac. Infusions are left out - basil
    // gin is neither basil nor plain gin.
    let impliedByCustom = new Set();
    let impliedKey = '';
    const customNames = () => [...customBar].filter(c => c && c.name && c.checked !== false)
                                            .map(c => String(c.name).toLowerCase());
    function refreshCustom() {
      const names = customNames();
      const key = names.join('|');
      if (key === impliedKey) return;
      impliedKey = key;
      impliedByCustom = new Set();
      names.forEach(name => {
        if (/infus|washed|flavou?red/.test(name)) return;
        let best = null;
        try {
          for (const item of allItems())
            for (const kw of item.match || [])
              if (kw.trim().includes(' ') && keywordMatches(kw, name) &&
                  (!best || kw.length > best.kw.length)) best = { kw, item };
        } catch(e) { barDataProblem(e); }
        if (best) impliedByCustom.add(best.item.name);
      });
    }

    // "organic blueberry syrup" on the shelf is the recipe's blueberry syrup.
    const customAnswers = (custom, lower) => keywordMatches(
      custom.name.toLowerCase().replace(/^(organic|homemade|house[- ]made|local|fresh)\s+(?=\S+\s)/, ''), lower);

    // An ingredient down to its bare name: no quantity, no bracketed advice,
    // no accents, singular. "2 dashes Bitters" and "bitter" are one term.
    const singular = t => t.replace(/ies$/, 'y').replace(/(?:es|s)$/, '');
    function bareName(ing) {
      return singular(fold(stripQuantity(String(ing).toLowerCase().trim()))
        .replace(/\(.*?\)/g, ' ').replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim());
    }

    // Liquor families a recipe can name. A recipe asking for a specific bottle is
    // satisfied by owning that family, flagged so the UI can offer guidance.
    const BASE_SPIRITS = ['gin','rum','tequila','vodka','whiskey','whisky','bourbon','rye','scotch','mezcal','brandy','cognac'];
    // Liqueurs whose names contain a family word but which no bottle of that
    // family substitutes for.
    const NOT_A_BASE_SPIRIT = ['sloe gin'];

    // Recipes often name a category where the bar lists a product: "2 dashes
    // bitters" when the shelf holds Angostura, "soda" when it holds Club Soda.
    // Deliberately narrow — only a recipe naming the bare category counts, so
    // owning sweet vermouth never passes for the dry vermouth a recipe asked for.
    // A tag may be a phrase ("herbal liqueur"), but the whole ingredient has to
    // be that phrase: equality, never containment.
    function familyCovers(lower) {
      if (/\(/.test(lower)) return false;   // the recipe went on to name a bottle
      const bare = bareName(lower);
      if (!bare) return false;
      refreshCustom();
      try {
        for (const item of allItems()) {
          if (!item.family || !myBar.has(item.name)) continue;
          if (item.family.some(tag => bareName(tag) === bare)) return true;
        }
      } catch(e) { barDataProblem(e); }
      return false;
    }

    // How the drink is iced is a serving recommendation, not stock. Nobody is
    // short of ice, and not owning a big cube mould should never make a drink
    // unpourable - the note on it says a normal cube will do. Matched on the
    // whole ingredient, so flavoured cubes (mango, coffee, watermelon, hot
    // sauce) stay real ingredients, as do sugar cubes.
    const ICE_FORMATS = new Set([
      'ice', 'ice cube', 'ice cubes', 'big rock', 'rock', 'large ice cube',
      'large cube', 'king cube', 'collins ice', 'block ice', 'ice ball',
      'ice sphere', 'crushed ice', 'cracked ice', 'pebble ice', 'shaved ice',
      'guitar ice cube', 'specialty ice'
    ]);
    function isIceFormat(lower) {
      const bare = stripQuantity(lower)
        .replace(/\(.*?\)/g, ' ')
        .replace(/[^a-z\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      return ICE_FORMATS.has(bare);
    }

    // Nobody is short of water either.
    const WATER = new Set(['water', 'cold water', 'hot water', 'warm water', 'boiling water', 'ice water']);

    // Which families the bar currently covers, e.g. Set{'gin','rum'}.
    function ownedBaseSpirits() {
      refreshCustom();
      const owned = new Set();
      try {
        for (const item of allItems()) {
          if (!item.base || !myBar.has(item.name)) continue;
          item.base.forEach(b => owned.add(b === 'whisky' ? 'whiskey' : b));
        }
      } catch(e) { barDataProblem(e); }
      return owned;
    }

    // Words that do not make a pour a different bottle.
    const GENERIC_SPIRIT_WORDS = /\b(dry|london|good|quality|your|any|favou?rite|preferred|plain|standard|regular|decent|nice|oz|ml|fresh|chilled)\b/g;

    // "gin" is the bare family. "Hendrick's Neptunia gin" names a bottle.
    function namesSpecificBottle(lower, family) {
      const rest = stripQuantity(lower)
        .replace(new RegExp('(?<![a-z])' + family + '(?:s|es)?(?![a-z])', 'ig'), ' ')
        .replace(GENERIC_SPIRIT_WORDS, ' ')
        .replace(/[^a-z]+/g, ' ')
        .trim();
      return rest.length > 2;
    }

    // How an ingredient is covered: 'exact' (you have this), 'base' (you have the
    // family but not this bottle), or null (you don't have it).
    // A bottle also answers to its own name - the match list was the only thing
    // consulted, so "Cloves" on the shelf did not satisfy a recipe asking for
    // cloves, because only "whole clove" and "ground clove" were listed.
    //
    // Only an UNQUALIFIED mention counts, the same rule familyCovers uses. Ground
    // allspice is not Allspice Dram and a cherry is not cherry liqueur, so the
    // name may not reach a phrase that names some other product.
    function itemNameAnswers(item, lower) {
      // "Peaches" on the shelf and "peach" in the recipe are the same thing, so
      // both sides are singularised before comparing.
      const sing = w => w.replace(/ies$/, 'y').replace(/(?:es|s)$/, '');
      const own = sing(String(item.name || '').toLowerCase().trim());
      if (!own) return false;
      const bare = sing(stripQuantity(lower)
        .replace(/\(.*?\)/g, ' ').replace(/[^a-z\s]/g, ' ')
        .replace(/\s+/g, ' ').trim());
      return bare === own;
    }

    // "prickly pear liqueur" contains "pear liqueur" word for word and is a
    // cactus fruit. not[] on a bottle names the phrases it must stay out of.
    const notThisItem = (item, lower) => !!item.not && item.not.some(kw => keywordMatches(kw, lower));

    function ingredientMatch(ingStr) {
      if (myBar.size === 0 && customBar.length === 0) return { via: 'exact' };
      const lower = ingStr.toLowerCase();
      // Ice never counts against you; the Note button still offers guidance.
      if (isIceFormat(lower) || WATER.has(bareName(lower))) return { via: 'exact' };
      refreshCustom();

      // Owning generic "Gin" matches the word gin inside "Hendrick's Neptunia gin",
      // so a bare family word alone is not proof you have the bottle being asked for.
      let matchedSpecific = false;
      let familyWord = null;
      try {
        for (const item of allItems()) {
          if (!myBar.has(item.name)) continue;
          if (itemNameAnswers(item, lower)) matchedSpecific = true;
          if (notThisItem(item, lower)) continue;
          for (const kw of item.match) {
            if (!keywordMatches(kw, lower)) continue;
            if (BASE_SPIRITS.includes(kw)) familyWord = kw === 'whisky' ? 'whiskey' : kw;
            else matchedSpecific = true;
          }
        }
      } catch(e) { barDataProblem(e); return { via: null }; }
      for (const custom of customBar) {
        if (custom.checked === false) continue;
        if (customAnswers(custom, lower)) matchedSpecific = true;
      }
      if (matchedSpecific) return { via: 'exact' };
      // "bitters" when you own Angostura: you can pour it, no guidance needed.
      if (familyCovers(lower)) return { via: 'exact' };
      // Sloe gin only looks like gin. Owning London Dry is not owning it, and
      // pouring one for the other ruins the drink — so no family claim either.
      if (NOT_A_BASE_SPIRIT.some(x => keywordMatches(x, lower))) return { via: null };
      if (familyWord) {
        return namesSpecificBottle(lower, familyWord)
          ? { via: 'base', base: familyWord }
          : { via: 'exact' };
      }

      // Nothing matched by name — the bar may still cover the family under another
      // bottle, e.g. "coconut rum" when all you own is White Rum.
      const owned = ownedBaseSpirits();
      for (const word of BASE_SPIRITS) {
        if (!keywordMatches(word, lower)) continue;
        const family = word === 'whisky' ? 'whiskey' : word;
        if (!owned.has(family)) continue;
        // A recipe that just says "tequila" is satisfied outright by the blanco on
        // the shelf; only a named bottle or variant warrants guidance.
        return namesSpecificBottle(lower, family)
          ? { via: 'base', base: family }
          : { via: 'exact' };
      }

      // A brand name carries no family word of its own. brands.json already knows
      // Laphroaig is a scotch, so owning scotch covers it the same way owning rum
      // covers "aged Jamaican rum" - as a base match, which asks the UI to say
      // "use what you have" rather than claiming you hold that bottle.
      for (const brand of byLengthDesc(brandFamilies)) {
        if (!keywordMatches(deaccent(brand), deaccent(lower))) continue;
        const family = brandFamilies[brand];
        if (!BASE_SPIRITS.includes(family) || !owned.has(family)) continue;
        return { via: 'base', base: family };
      }
      return { via: null };
    }

    // True when the bar covers this ingredient at all, exactly or by family.
    function ingredientAvailable(ingStr) {
      return ingredientMatch(ingStr).via !== null;
    }

    // Check if a drink ingredient string matches a bar item's keywords
    function ingredientInBar(ingStr) {
      if (myBar.size === 0 && customBar.length === 0) return true;
      const lower = ingStr.toLowerCase();
      refreshCustom();
      try {
        for (const item of allItems()) {
          if (!myBar.has(item.name)) continue;
          if (itemNameAnswers(item, lower)) return true;
          if (!notThisItem(item, lower) && item.match.some(kw => keywordMatches(kw, lower))) return true;
        }
      } catch(e) { barDataProblem(e); return false; }
      for (const custom of customBar) {
        if (custom.checked === false) continue;
        if (customAnswers(custom, lower)) return true;
      }
      return false;
    }

    function drinkMakeability(drink) {
      if (myBar.size === 0 && customBar.length === 0) return { makeable: false, missing: [] };
      const ings = parseIngredients(drink.ingredients);
      const missing = ings.filter(i => !ingredientAvailable(i));
      return { makeable: missing.length === 0, missing };
    }

    // Is a missing ingredient covered by an easy 1-for-1 swap the user already has?
    function isEasilySubstitutable(ingredientStr) {
      const lower = ingredientStr.toLowerCase();
      for (const group of easySubs) {
        const matched = group.find(kw => lower.includes(kw));
        if (!matched) continue;
        if (group.some(kw => kw !== matched && ingredientInBar(kw))) return true;
      }
      return false;
    }

    // Menu eligibility: makeable outright, or every missing ingredient has an easy swap in stock
    function menuEligibility(drink) {
      const barIsSetUp = myBar.size > 0 || customBar.length > 0;
      if (!barIsSetUp) return { eligible: true, makeable: true, substituted: false, missing: [] };
      const ings = parseIngredients(drink.ingredients);
      const missing = ings.filter(i => !ingredientAvailable(i));
      if (missing.length === 0) return { eligible: true, makeable: true, substituted: false, missing: [] };
      const allSubbable = missing.every(m => isEasilySubstitutable(m));
      return { eligible: allSubbable, makeable: false, substituted: allSubbable, missing };
    }
    function parseIngredients(raw) {
      if (!raw) return [];
      return raw.split(/,(?![^(]*\))/).map(s => s.trim()).filter(Boolean);
    }

    function stripQuantity(ing) {
      return ing
        .replace(/^\d[\d./\-\s]*(oz|ml|dashes?|tsp|tbsp|cups?|rinse|splash|drops?|parts?|bar\s?spoons?|pinch|scoop|whole|large|small|medium|leaves?|slices?|wedges?|sprigs?)?\.?\s*/i, '')
        .replace(/^(pinch|splash|dash(es)?|rinse|float|spritz|drops?|sprigs?|wedges?|slices?|leaves|leaf|handful|scoop)\s+(of\s+)?/i, '')
        .replace(/^(top with|fresh|frozen|muddled|dried|ground|crushed|cracked|grated|sliced|cubed|chilled|warm|hot)\s+/i, '')
        .trim();
    }
    return { keywordMatches, familyCovers, isIceFormat, ownedBaseSpirits,
             namesSpecificBottle, itemNameAnswers, ingredientMatch,
             ingredientAvailable, ingredientInBar, drinkMakeability,
             isEasilySubstitutable, menuEligibility,
             parseIngredients, stripQuantity, bareName,
             BASE_SPIRITS, NOT_A_BASE_SPIRIT };
  }

  root.TavernMatch = { createMatcher, fold };
})(typeof window !== 'undefined' ? window : globalThis);
