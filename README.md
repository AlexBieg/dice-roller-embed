# Dice Roller

A tiny, dependency-free dice roller that understands simple dice notation like
`1d4+2`, `2d6-1`, `d20`, and `1d8+1d4+3`.

Deployed as a GitHub Pages site, so it's a plain static bundle: `index.html`,
`style.css`, `app.js` (UI) and `dice.js` (parser, with unit tests in
`test/dice.test.mjs`, runnable with `node --test test/dice.test.mjs`).

3D tumbling dice are powered by [@3d-dice/dice-box](https://github.com/3d-dice/dice-box)
(vendored in `vendor/` so the site has no CDN dependencies): dice tumble across
the screen with physics and land on their rolled values, like D&D Beyond.

## Notation

- `NdM` — roll N M-sided dice, e.g. `3d6`
- `dM` — one M-sided die, e.g. `d20`
- `±K` — add or subtract a constant, e.g. `1d4+2`
- `NdMkhX` — keep the highest X dice (advantage is `2d20kh1`)
- `NdMklX` — keep the lowest X dice (disadvantage is `2d20kl1`)
- Chain dice groups and constants: `2d20kh1+1d4+3`
- Whitespace around operators is fine: `3 d6 - 1`; inside a term is not.

Kept dice count toward the total; dropped ones are shown struck through in
the breakdown.

Limits: at most 100 dice of each kind, at most 1000 sides per die.

## Embedding in Notion

Use Notion's "Embed" block with the site URL, optionally with query params:

```
https://<user>.github.io/dice-roller/?d=1d4+2
```

- `?d=<notation>` (aliases: `dice`, `notation`) — pre-fills the notation and
  rolls it immediately.
- `?d=1d4+2&roll=0` — pre-fills the notation but does not roll on load, so the
  first roll is a deliberate click.
- `?s=Longsword:2d20kh1+5,Fireball:8d6,1d4+2` — restores the saved "quick roll"
  chips, optionally with names. The Save button adds the current notation (and
  opens a renamer so you can label it); names and list both live in the URL,
  so a configured embed keeps its quick rolls across reloads. Copy the URL out
  of the embed to share it.
- `?b=<base64>` — a fully self-contained shared sheet: the whole markdown brew,
  deflate-compressed and URL-safe-encoded (a full page fits in ~1000 chars).
  The app decompresses and renders it on load, no pasting needed. Generate
  these with the **Copy share link** button after rendering a sheet; the link
  preserves any `?s=` quick rolls too, so one URL can carry a stat block and
  its quick rolls.
- `?phys=gravity:4,mass:4,linearDamping:0.05` — overrides the dice physics for
  experimenting with how heavy the dice feel. Keys: `gravity`, `mass`,
  `friction`, `restitution`, `linearDamping`, `angularDamping`, `throwForce`,
  `spinForce` (defaults live in `PHYSICS_DEFAULTS` in `app.js`).
- Without params the app starts empty with the input focused.

## Importing a sheet (Homebrewery v3)

"📜 Sheet" under the input opens a markdown editor: paste a Homebrewery v3
brew (or any markdown stat block) and hit **Render sheet**. The markdown is
rendered by Homebrewery's own renderer — `vendor/hbfm.js` is
[marked-hbfm](https://github.com/naturalcrit/homebrewery) (the library the
Homebrewery site runs) bundled with its marked extensions, so mustache
blocks/spans, `Label :: value` stat lines, lone-`:` spacers, `\column`
breaks, tables and the rest behave exactly as they do there; this app has no
renderer of its own. The only thing done here is splitting the brew on `\page`
(their site renders one page at a time). Pages are styled by Homebrewery's own
V3 5e PHB theme (`vendor/homebrewery/`, MIT; Blank + 5ePHB compiled from their
Less sources by `scripts/vendor-homebrewery-theme.mjs`, which you can re-run
against a fresh checkout to update it) and wrapped in the same
`.page > .columnWrapper` markup their site uses (their selectors need it).
Only the content is shown, not the printed page: our CSS strips `.page` down
to a transparent, full-width wrapper (no parchment, fixed Letter size or
footer), so a `{{monster,frame}}` block renders as just its framed card.
Watercolor stain masks are not vendored, so that optional effect is absent.
Every valid dice expression in the text (`2d10 + 8`, `18d6`,
`1d20+5`, `4d6kh3`) becomes a highlighted chip you can click to roll. The
last chip you rolled stays marked. The sheet is rendered from untrusted
paste, so scripts, styles, event handlers and `javascript:` URLs are stripped
from the output (so a brew's own `<style>` blocks do not apply).

**Convert from D&D Beyond:** paste a stat block copied from D&D Beyond into the
editor and click **Convert from D&D Beyond** (logic in `dndbeyond.js`, tests in
`test/dndbeyond.test.mjs`). It rewrites it in place as a `{{monster,frame}}`
Homebrewery block: `___` dividers, `Label :: value` stat lines, the ability
table, `### Actions` / `### Reactions` headings, `***Name.***` abilities and
italic `*Melee Weapon Attack:*` / `*Hit:*` labels. Review it, then **Render
sheet**. It handles one stat block at a time; unusual layouts (long spell
lists, multi-block pastes) may need hand fixing.

Note: Notion renders embeds in a frame; because each Notion page load creates a
fresh embed, `?d=...` rolls fresh dice each time the page is opened — that's
the intended behavior (an embedded `?d=1d4+2` block is itself a random roll).
