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
- `data/cocktails.json` is the book: ~737 drinks. `data/tavern-tonight.json` is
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
- **One bottle, many spellings.** Put another name for the same bottle in
  `match[]` ("Martini Rosso" is sweet vermouth), a bare category word in
  `family[]` (whole ingredient only, phrases allowed), and a phrase the bottle
  must stay out of in `not[]` (pear liqueur is not *prickly* pear). Accents,
  hyphens and "St."/"St" are folded by `keywordMatches`; a keyword that carries
  an accent keeps it, or "rosé" would claim rose petals. A hand-added bottle
  also counts as the listed bottle its name contains, by two-word keywords
  only. After any change here, diff every bottle against every ingredient old
  versus new - "Carpano Dry" was passing for sweet vermouth and nobody knew.
- **A vague ingredient gets guidance from `data/category-notes.json`.** "Amaro"
  with no bottle named opens a Note that starts with one on the shelf. Wording
  only; it never affects makeability. If a note says "start with your X", then
  X should also satisfy the ingredient through `family[]`, unless X is only a
  stand-in.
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
- **The printed menu is a PDF we make, not a printed web page.** Safari plans
  page breaks for a page at 100% and then cuts the paper at whatever scale is in
  force, so at 98% drinks split; CSS could not fix it and two builds tried.
  `js/menu-pdf.js` lays out its own pages, in every browser. There is no
  `@media print` for the menu any more.
- **The owner's rules for that menu:** a drink is never divided; a spirit
  section stays whole on one page; Spritz / Sparkling, Amaro / Bitter-Forward
  and Brandy / Cognac come after all the others; otherwise the order is free.
  `arrange()` tries every allowed order for the fewest pages, and type shrinks
  to 80% before a section is divided. Only 13 or more drinks in one section
  should ever run on.
- **The logo on that menu is 90 units (`LOGO`) and the title 48; never shrink
  either to make the title fit.** The owner noticed when the logo went to 68. The
  letter spacing is what gives way.
- **Test the PDF by pressing the real button.** A small Swift program with a
  `WKWebView` can keep the PDF it makes, and PDFKit can check which page each
  drink is on.
- **A note about one bottle goes in `category-notes.json` with `standin`.** It
  shows only when that bottle is missing, and `blends` can offer two owned
  bottles mixed. "Averna" got filler because the advice was filed under "amaro
  averna" and the recipe said only "Averna".
- **Ingredient search treats spellings of one thing as one.** `SAME_THING` in
  `js/finder.js` puts the query and each recipe line into one wording: St.
  Germain, St Germaine and elderflower liqueur all find the same drinks. True
  synonyms only; a brand is not a synonym for its category. Correcting a
  spelling in the book can also change what a bottle matches ("Blood Orange
  Liquor" to "Liqueur" became Cointreau), so diff bottles against ingredients
  afterward. A renamed drink needs a line in `RENAMED`, or saved menus lose it.
- **Many recipe amounts look machine-made.** About 480 drinks had none in the
  owner's March 2026 spreadsheet and have them now, including "3-4 Cilantro
  infused gin leaves" and "0.5 oz Bong". Ask before changing or trusting them.
- **A real bottle with no checkbox lands under "To make".** Add it to
  `bar-ingredients.json`, unticked. Seven drinks whose bottle nobody could
  identify were deleted at the owner's request (2026-12-20); do not restore them.

## Shipping a change

- Bump the build on every change the owner will see: `?v=YYYYMMDDx` on each
  asset link in both `index.html` files, and `BUILD` in `js/finder.js` and
  `tavern-admin/admin.js`. He reads the stamp (Finder: bottom of the Help
  panel behind **?**; Admin: foot of the page) to tell whether his phone has
  the new code. Without it he is looking at cached code and neither of you
  knows.
- Prove a CSS rule with a control, not by reading it. Turning
  `break-inside: avoid` off split 2 drinks and on split none; without the
  control the test would have passed whether or not the rule did anything.

## Conventions

- Cinzel throughout. Colors come from the CSS variables in `css/styles.css`.
- Button text centers both ways, except menu cards and the help icon.
- A drink record needs: name, category, spirits, ingredients, method, glass,
  notes, season, sequence, moods, primary_mood, mood_score, attribution.
- The owner is not a programmer. Explain in plain terms and say which site an
  action happens on — the guest Finder or the Bar Admin page.
