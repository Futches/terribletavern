# Terrible Tavern

A cocktail finder for a home bar. Static site, no build step, no framework.

## Deploying

- The live branch is **`claude/create-tavern-website-Q10zE`**. There is no `main`.
- Pushing to it publishes to terribletavern.com in about a minute, via GitHub
  Pages' own build. There is no workflow file in the repo.
- Preview locally with `preview_start` using `.claude/launch.json` (`npx serve`
  on port 8765). Don't start a server with Bash.

## Architecture

- Pure static HTML/CSS/JS. **No backend and no database.** The only thing that
  can write to the repo is `tavern-admin/`, using a GitHub token the owner
  pastes in once and which lives in his browser only.
- Never ship a write-capable token to visitors. Anything needing guest writes
  needs real infrastructure (Supabase + a serverless function) first.
- `data/cocktails.json` is the book: ~745 drinks. `data/tavern-tonight.json` is
  the published inventory guests see via the QR code.

## Two bars, kept separate

- Default: the visitor's own bar, in their `localStorage`.
- `?tavern=1` (the QR): the owner's published bar. In this mode the visitor's
  own custom bottles and own recipes are deliberately excluded, and the bar
  chips are read-only — browsing the tavern must never edit their saved data.

## Things that have broken before

- **Match ingredients on whole words, never substrings.** "gin" matched
  "ginger", "lemon" matched "lemonade", "apple juice" matched "pineapple
  juice". This was fixed three separate times in three different functions
  (`lookupSub`, `ingredientInBar`, `drinkHasIngredient`). Allow a trailing
  plural; reuse `keywordMatches`.
- **But a category word must still find the bottle.** The inverse also bit:
  a recipe saying "2 dashes bitters" never found the Angostura on the shelf.
  `family[]` in `bar-ingredients.json` tags the bottles that answer a bare
  category, and `familyCovers` matches **only an unqualified word** — so sweet
  vermouth never passes for "dry vermouth", nor Club Soda for "grapefruit
  soda". Keep `family[]` to bottles a bartender would actually reach for:
  "bitters" is Angostura and Peychaud's, not Hellfire or Lavender.
- **Guards must sit above the branch they block.** `NOT_A_BASE_SPIRIT` was
  checked after the family branch, so it never fired and "sloe gin" was
  offered as pourable to anyone owning gin.
- **A bottle answers to its own name, not only to its aliases.** `ingredientInBar`
  and `ingredientMatch` read `item.match` and nothing else, so "Cloves" on the
  shelf did not satisfy a recipe asking for cloves. `itemNameAnswers` adds the
  name, but only for an UNQUALIFIED mention: ground allspice is not Allspice
  Dram and a cherry is not cherry liqueur.
- **Accumulate the rungs that keep what was asked for.** `filter()` returned the
  first non-empty rung, so Holiday Specials + Whiskey answered "Result 1 of 1"
  while three other Christmas whiskey drinks went unseen. It now gathers the
  whole pourable tier, then the near-misses, and only stops at a tier boundary -
  stopping mid-tier loses an out-of-season drink to an in-season sibling, which
  is how Figgin' Festive kept falling out of the Christmas list. `poolForCategory`
  was fixed for this once already; the same fault lived on in `filter()`.
- **Honor what the user picked.** The fallback chain gives up season and
  occasion first, then makeability, and only then the chosen vibe or spirit.
  Asking for rum and getting tequila, or asking for Holiday Specials and
  getting a margarita, are both bugs. Say what is missing instead.
- **The matcher lives in `js/matching.js`, once.** Both the Finder and Bar
  Admin load it and call `createMatcher()`. Do not copy it into a page.
  `admin.js` still has its own `parseIngredients`, `stripQuantity` and
  `buildRecipeIngredientIndex` for the recipe form; those are next.
- **A `try/catch` around matching must not stay silent.** The guards exist for
  malformed bar data, but a ReferenceError inside one reads as an empty bar and
  every drink silently becomes unmakeable - which is exactly what happened when
  the matcher was extracted. They call `barDataProblem()` now, which logs.
- **Verify in the browser, not by reading.** Most bugs here were invisible in
  the source and obvious after driving the real UI with a realistic bar.
- **Caching bites.** HTML and CSS are separate cache entries and land out of
  sync, so a new CSS rule may be missing while the markup that needs it is
  live. Prefer reusing an existing class. Hard-reload when testing, and expect
  the owner to need the same.

## Conventions

- Cinzel throughout. Colors come from the CSS variables in `css/styles.css`.
- Button text centers both ways, except menu cards and the help icon.
- A drink record needs: name, category, spirits, ingredients, method, glass,
  notes, season, sequence, moods, primary_mood, mood_score, attribution.
- The owner is not a programmer. Explain in plain terms and say which site an
  action happens on — the guest Finder or the Bar Admin page.
