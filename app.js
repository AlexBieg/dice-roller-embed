import { parse, keptFlags, withD20Advantage, withCritical } from './dice.js';
import { splitPages, renderPage, injectDiceChips, findRollables, encodeSheet, decodeSheet } from './sheet.js';
import { convertDndBeyond } from './dndbeyond.js';
import DiceBox from './vendor/dice-box.es.min.js';

const form = document.getElementById('roll-form');
const input = document.getElementById('notation');
const errorEl = document.getElementById('error');
const resultEl = document.getElementById('result');
const equationEl = document.getElementById('equation');
const historySection = document.getElementById('history-section');
const historyList = document.getElementById('history');
const saveButton = document.getElementById('save-button');
const savedSection = document.getElementById('quick-rolls');
const savedList = document.getElementById('saved-list');
const sheetToggle = document.getElementById('sheet-toggle');
const sheetPanel = document.getElementById('sheet-panel');
const sheetText = document.getElementById('sheet-text');
const sheetCount = document.getElementById('sheet-count');
const sheetRenderBtn = document.getElementById('sheet-render');
const sheetConvertBtn = document.getElementById('sheet-convert');
const sheetClearBtn = document.getElementById('sheet-clear');
const sheetShareBtn = document.getElementById('sheet-share');
const sheetDisplay = document.getElementById('sheet-display');

const HISTORY_LIMIT = 8;

// --- 3D dice box -----------------------------------------------------------

// Dice Box renders on a fixed full-screen canvas behind the UI. It only
// understands single dice-group notations ("2d20"), no expressions, so we
// feed it one group at a time and combine the results ourselves.
//
// `origin` must be an absolute URL to the page's directory: dice-box builds
// every asset URL (themes, meshes, ammo wasm) as `${origin}${assetPath}...`,
// including inside its physics web worker, where relative paths would not
// resolve. On a GitHub Pages project site this also injects the repo subpath
// that location.origin alone would miss.
const PAGE_DIR = new URL('.', location.href).href;

// Dice physics. Dice Box's defaults (gravity 1, mass 1, linearDamping 0.5,
// restitution 0.1, throwForce 5, spinForce 6) feel floaty: weak gravity plus
// heavy linear damping (which acts like air drag) makes dice drift down in
// slow motion. These make them drop and land with weight: stronger gravity
// and mass (the library derives effective gravity as gravity + mass/3),
// almost no air drag, and less bounce. throwForce is raised to compensate for
// the library dividing it by mass. Experiment without editing code via
// ?phys=gravity:4,mass:4,linearDamping:0.05 (any key below).
const PHYSICS_DEFAULTS = {
  gravity: 3,
  mass: 3,
  friction: 0.9,
  restitution: 0.05,
  linearDamping: 0.1,
  angularDamping: 0.3,
  throwForce: 8,
  spinForce: 7,
};

function physicsFromUrl() {
  const out = { ...PHYSICS_DEFAULTS };
  const raw = new URLSearchParams(location.search).get('phys');
  for (const pair of (raw || '').split(',')) {
    const [key, val] = pair.split(':');
    const n = Number(val);
    if (key in PHYSICS_DEFAULTS && val !== undefined && Number.isFinite(n)) out[key] = n;
  }
  return out;
}

const PHYSICS = physicsFromUrl();
const box = new DiceBox('#dice-box', {
  origin: PAGE_DIR,
  assetPath: 'vendor/assets/dice-box/',
  themeColor: '#e05d43',
  scale: diceScaleForViewport(),
  ...PHYSICS,
});
let boxReady = null; // Promise resolved once Dice Box finished init
function ensureBoxReady() {
  if (!boxReady) {
    // Preflight the theme config before handing off to Dice Box. Dice Box
    // swallows a failed theme-config fetch (console.error only, and a Notion
    // embed has no console to read it from), then blows up on the first roll
    // with an opaque "Cannot read properties of undefined (reading
    // 'diceAvailable')". Fetching the config ourselves first turns that into
    // an actionable message naming the URL and the real cause.
    const themeConfigUrl = `${PAGE_DIR}vendor/assets/dice-box/themes/default/theme.config.json`;
    boxReady = fetch(themeConfigUrl)
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
      })
      .catch((err) => {
        throw new Error(`the dice theme could not be loaded from ${themeConfigUrl} (${err.message || err})`);
      })
      .then(() => box.init())
      .then(() => {
        // Keep dice readable when the viewport (e.g. a Notion embed iframe)
        // resizes after init.
        applyDiceScale();
        return box;
      });
  }
  return boxReady;
}

/**
 * Pick a dice scale for the current viewport. Dice Box's own default (5)
 * looks right on a full desktop window; in a small embed iframe the dice
 * become too small to read the numbers, so scale them up as the viewport
 * shrinks. Returns the raw scale value for Dice Box's `scale` config.
 */
function diceScaleForViewport() {
  const h = window.innerHeight;
  if (h >= 800) return 5;      // desktop window: library default
  if (h >= 400) return 8;      // tablet / half-screen embed
  return 12;                    // small Notion-style embed: big, readable dice
}

/**
 * Shrink dice as the roll gets bigger so a pile of them still fits the
 * viewport. Counts only the dice actually rolled (constants contribute
 * none). Caps how far it can shrink so numbers stay readable.
 * @param {number} diceCount total dice in the roll
 * @returns {number} scale value for Dice Box's `scale` config
 */
function diceScaleForRoll(diceCount) {
  const base = diceScaleForViewport();
  if (diceCount <= 4) return base;
  // Smooth falloff: 5 dice ~0.87x, 10 dice ~0.71x, 20 dice ~0.5x, floored at
  // 40% of the viewport-appropriate size. 2/sqrt(n) is a halving per 4x dice.
  return Math.max(base * 0.4, base * (2 / Math.sqrt(diceCount)));
}

function applyDiceScale(diceCount = 0) {
  // throwForce is re-sent raw on purpose: when `scale` changes, Dice Box
  // recomputes throwForce from its *already adjusted* value (f / 2 / mass *
  // (1 + scale / 6)), so without this every roll was thrown ~30% weaker than
  // the one before it.
  box.updateConfig({
    scale: diceScaleForRoll(diceCount),
    throwForce: PHYSICS.throwForce,
  });
}

window.addEventListener('resize', debounce(() => {
  if (boxReady) applyDiceScale();
}, 250));

function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

// --- dice visibility ----------------------------------------------------------

// Dice clear from the table as soon as the total is computed (and on any
// interaction while settled), with a short dissolve animation. A roll in
// flight is never cleared: removing mid-air dice would leave the results
// promise unresolved.
//
// Crit outcomes pick a themed clear: nat 20 on any d20 flares gold and
// burns out bright; nat 1 flashes red, shakes the app and gutters the
// dice out in grayscale.
const DICE_FADE_MS = 350;
let rollInFlight = false;
let diceVisible = false;
let fadeGeneration = 0; // cancels stale fade timeouts when a new roll starts
let lastOutcome = null; // 'nat20' | 'nat1' | null — set when the roll settles

function diceCanvas() {
  return document.querySelector('#dice-box .dice-box-canvas');
}

/** Restore the canvas instantly (no transition) for the next roll. */
function resetCanvasStyle(canvas) {
  canvas.style.transition = 'none';
  canvas.style.opacity = '1';
  canvas.style.filter = 'none';
}

/** Look at a settled roll and return 'nat20', 'nat1' or null. Only real
 * d20s count — other die sizes don't crit. */
function detectOutcome(expr, rolls) {
  let i = 0;
  for (const term of expr.terms) {
    if (term.type !== 'dice') continue;
    const { values, kept } = rolls[i++];
    if (term.sides !== 20) continue;
    for (let k = 0; k < values.length; k++) {
      // With kh/kl, only kept dice decide crits: a dropped 20 is not a crit.
      if (kept && !kept[k]) continue;
      if (values[k] === 20) return 'nat20';
      if (values[k] === 1) return 'nat1';
    }
  }
  return null;
}

/**
 * Kick off the crit presentation: overlay flash and (for nat 1) a shake.
 * The themed dice clear is chosen in hideDice via lastOutcome.
 */
function playCritEffects(outcome) {
  const fx = document.getElementById('fx');
  if (outcome && fx) {
    fx.className = 'fx';
    void fx.offsetWidth; // restart the flash animation
    fx.classList.add(outcome === 'nat20' ? 'flash-gold' : 'flash-red');
  }
  if (outcome === 'nat1') {
    const app = document.querySelector('.app');
    if (app) {
      app.classList.remove('shake');
      void app.offsetWidth;
      app.classList.add('shake');
    }
  }
}

/** Clear the table now with a themed dissolve, unless a roll is settling. */
function hideDice() {
  if (!diceVisible || rollInFlight) return;
  diceVisible = false;

  const canvas = diceCanvas();
  if (!canvas) {
    box.clear();
    return;
  }

  const gen = ++fadeGeneration;
  // Themed dissolve filters per outcome.
  let filter = 'brightness(1.8) blur(6px) saturate(1.5)'; // default burn-up
  if (lastOutcome === 'nat20') filter = 'brightness(2.6) blur(8px) sepia(1) saturate(3) hue-rotate(-15deg)';
  if (lastOutcome === 'nat1') filter = 'brightness(0.4) blur(5px) saturate(0)';

  canvas.style.transition = `opacity ${DICE_FADE_MS}ms ease-in, filter ${DICE_FADE_MS}ms ease-in`;
  canvas.style.opacity = '0';
  canvas.style.filter = filter;

  setTimeout(() => {
    // A new roll may have started during the fade; it clears the table
    // itself, so only finish this fade's clear if it is still current.
    resetCanvasStyle(canvas);
    if (gen === fadeGeneration && !rollInFlight) box.clear();
  }, DICE_FADE_MS + 20);
  lastOutcome = null;
}

// Any interaction with the page sweeps the table. A pending roll is exempt.
for (const evt of ['pointerdown', 'keydown']) {
  document.addEventListener(evt, () => {
    hideDice();
  });
}

/**
 * Roll all dice groups of a parsed expression in the 3D box and wait for them
 * to come to rest. Constants contribute no dice. Each group result contains
 * per-die results: [{value, sides, ...}, ...].
 * @param {{ terms: Array }} expr
 * @returns {Promise<Array<{ sides:number, values:number[] }>>}
 */
function rollInBox(expr) {
  const groups = expr.terms.filter((t) => t.type === 'dice');
  if (groups.length === 0) return Promise.resolve([]);

  return ensureBoxReady()
    .then(() => {
      // One add() call per dice term; add() keeps any dice already on the
      // table, so all dice from one Roll click tumble together. Shrink the
      // dice as the roll gets bigger so they all fit the viewport.
      const diceCount = groups.reduce((n, t) => n + t.count, 0);
      applyDiceScale(diceCount);
      // Cancel any in-flight fade animation and restore the canvas before
      // throwing new dice.
      fadeGeneration++;
      const canvas = diceCanvas();
      if (canvas) resetCanvasStyle(canvas);
      box.clear();
      diceVisible = false;
      rollInFlight = true;
      return Promise.all(groups.map((term) =>
        box.add(`${term.count}d${term.sides}`, { themeColor: DIE_COLOR[term.sides] })));
    })
    .then((groupResults) => {
      rollInFlight = false;
      // groupResults: one array of per-die results per add() call
      return groupResults.map((diceInGroup, idx) => {
        const term = groups[idx];
        const values = diceInGroup.map((d) => d.value);
        return {
          sides: term.sides,
          values,
          kept: keptFlags(values, term),
        };
      });
    })
    .catch((err) => {
      // Never leave the flag stuck if something fails mid-roll.
      rollInFlight = false;
      throw err;
    });
}

// --- saved rolls (quick access) ----------------------------------------------

// Saved rolls live in the URL (?s=Fireball:8d6,2d20kh1) so they survive
// reloads and can be shared/embedded. Entries are comma-separated; an entry
// is either a bare notation (label = notation) or "Name:notation" — names
// are sanitized to exclude ':' and ',' so the format stays unambiguous.
// `d` still preloads the input; `s` holds the saved list. Both persist via
// history.replaceState so Back isn't polluted.

const SAVED_LIMIT = 12;

/** Names may not contain the URL format's delimiters. */
function sanitizeName(name) {
  return String(name).replace(/[:,]/g, ' ').replace(/\s+/g, ' ').trim();
}

function readSavedFromUrl() {
  const params = new URLSearchParams(location.search);
  const s = params.get('s');
  if (!s) return [];
  const seen = new Set();
  const out = [];
  for (const raw of s.split(',')) {
    const entry = raw.trim();
    if (!entry) continue;
    const colon = entry.indexOf(':');
    const notation = (colon === -1 ? entry : entry.slice(colon + 1)).trim();
    if (!notation || seen.has(notation)) continue;
    seen.add(notation);
    const name = colon === -1 ? notation : sanitizeName(entry.slice(0, colon)) || notation;
    out.push({ name, notation });
    if (out.length >= SAVED_LIMIT) break;
  }
  return out;
}

function writeSavedToUrl(saved) {
  const params = new URLSearchParams(location.search);
  if (saved.length === 0) params.delete('s');
  else {
    const s = saved
      .map((e) => (e.name === e.notation ? e.notation : `${e.name}:${e.notation}`))
      .join(',');
    params.set('s', s);
  }
  const qs = params.toString();
  const url = `${location.pathname}${qs ? '?' + qs : ''}${location.hash}`;
  history.replaceState(null, '', url);
}

let savedRolls = readSavedFromUrl();

/**
 * Turn a chip's label into an inline editor to rename the entry.
 * Enter or blur commits, Escape cancels.
 */
function openRename(entry, rollBtn) {
  const chip = rollBtn.closest('.saved-chip');
  if (chip.querySelector('.rename')) return; // already editing
  const editor = document.createElement('input');
  editor.className = 'rename';
  editor.value = entry.name;
  editor.maxLength = 24;
  editor.setAttribute('aria-label', 'Quick roll name');
  rollBtn.hidden = true;
  chip.insertBefore(editor, rollBtn);
  editor.focus();
  editor.select();

  let done = false;
  const close = (commit) => {
    if (done) return;
    done = true;
    if (commit) {
      const name = sanitizeName(editor.value) || entry.notation;
      entry.name = name;
      writeSavedToUrl(savedRolls);
      rollBtn.textContent = name;
      rollBtn.title = `Roll ${entry.notation}`;
    }
    editor.remove();
    rollBtn.hidden = false;
  };
  editor.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') close(true);
    else if (e.key === 'Escape') close(false);
    e.stopPropagation();
  });
  editor.addEventListener('blur', () => close(true));
}

function renderSaved(openEditorFor = null) {
  savedSection.hidden = savedRolls.length === 0;
  savedList.textContent = '';
  for (const entry of savedRolls) {
    // Chip wrapper: roll, rename and remove buttons are siblings, since
    // nesting interactive elements is invalid HTML.
    const chip = document.createElement('div');
    chip.className = 'saved-chip';

    const roll = document.createElement('button');
    roll.type = 'button';
    roll.className = 'roll-label';
    roll.textContent = entry.name;
    roll.title = `Roll ${entry.notation}`;
    roll.addEventListener('click', () => {
      input.value = entry.notation;
      doRoll(entry.notation);
    });

    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'edit';
    edit.title = 'Rename';
    edit.setAttribute('aria-label', `Rename ${entry.name}`);
    edit.textContent = '✎';
    edit.addEventListener('click', () => openRename(entry, roll));

    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'remove';
    remove.title = `Remove ${entry.name}`;
    remove.setAttribute('aria-label', `Remove ${entry.name}`);
    remove.textContent = '×';
    remove.addEventListener('click', () => {
      savedRolls = savedRolls.filter((e) => e !== entry);
      writeSavedToUrl(savedRolls);
      renderSaved();
    });

    chip.appendChild(roll);
    chip.appendChild(edit);
    chip.appendChild(remove);
    savedList.appendChild(chip);

    if (openEditorFor === entry.notation) openRename(entry, roll);
  }
  // Reserve space for the floating panel so it never covers the page:
  // match the body's top padding to the panel's real rendered height.
  document.body.style.paddingTop = savedRolls.length
    ? `${savedSection.offsetHeight + 24}px`
    : '';
}

saveButton.addEventListener('click', () => {
  const notation = input.value.trim().replace(/\s+/g, '');
  if (!notation) {
    showError('Enter some dice notation to save, e.g. 1d4+2.');
    input.focus();
    return;
  }
  try {
    parse(notation); // validate before saving
  } catch (err) {
    showError(err.message);
    return;
  }
  hideError();
  if (savedRolls.some((e) => e.notation === notation)) return; // already saved
  if (savedRolls.length >= SAVED_LIMIT) {
    showError(`You can save at most ${SAVED_LIMIT} quick rolls. Remove one first.`);
    return;
  }
  const entry = { name: notation, notation };
  savedRolls.push(entry);
  writeSavedToUrl(savedRolls);
  // Open the renamer on the fresh chip: Enter keeps the notation as the
  // label, or type a name first.
  renderSaved(notation);
});

// --- sheet (rendered markdown with dice chips) --------------------------------

sheetToggle.addEventListener('click', () => {
  // The toggle only governs the editor panel. If a rendered sheet is on
  // screen, keep it visible and put the Back button back (that's the state
  // the user expects to return to); otherwise just open/close the editor.
  sheetPanel.hidden = !sheetPanel.hidden;
  if (!sheetDisplay.childElementCount) {
    sheetDisplay.hidden = true;
  } else {
    sheetDisplay.hidden = sheetPanel.hidden;
    sheetShareBtn.hidden = sheetPanel.hidden;
    sheetClearBtn.hidden = sheetPanel.hidden;
  }
  if (!sheetPanel.hidden) sheetText.focus();
});

sheetText.addEventListener('input', () => {
  const chips = countRollables(sheetText.value);
  sheetCount.textContent = chips
    ? `${chips} rollable dice expression${chips === 1 ? '' : 's'}`
    : 'No dice found yet';
});

let lastRenderedMarkdown = null; // set when a sheet renders; powers the share link

sheetRenderBtn.addEventListener('click', () => {
  const markdown = sheetText.value;
  if (!markdown.trim()) {
    sheetCount.textContent = 'Paste some markdown first.';
    return;
  }
  renderSheet(markdown);
});

// Paste a D&D Beyond stat block, convert it in place to Homebrewery markdown,
// review/tweak it in the editor, then Render. Replaces the textarea contents.
sheetConvertBtn.addEventListener('click', () => {
  const converted = convertDndBeyond(sheetText.value);
  if (converted === null) {
    sheetCount.textContent = sheetText.value.trim()
      ? 'That doesn’t look like a D&D Beyond stat block (no Armor Class / Hit Points lines).'
      : 'Paste a D&D Beyond stat block first.';
    return;
  }
  sheetText.value = converted;
  sheetText.dispatchEvent(new Event('input')); // refresh the dice count
  sheetText.focus();
  sheetCount.textContent = `Converted — check it over, then Render sheet. (${sheetCount.textContent})`;
});

sheetShareBtn.addEventListener('click', async () => {
  if (!lastRenderedMarkdown) return;
  try {
    const b = await encodeSheet(lastRenderedMarkdown);
    const params = new URLSearchParams(location.search);
    params.delete('d');
    params.delete('dice');
    params.delete('notation');
    params.set('b', b);
    const url = `${location.origin}${location.pathname}?${params}${location.hash}`;
    await navigator.clipboard.writeText(url);
    const prev = sheetShareBtn.textContent;
    sheetShareBtn.textContent = 'Copied!';
    sheetShareBtn.classList.add('copied');
    setTimeout(() => {
      sheetShareBtn.textContent = prev;
      sheetShareBtn.classList.remove('copied');
    }, 1600);
  } catch (err) {
    sheetCount.textContent = 'Could not copy the link — sorry.';
  }
});

sheetClearBtn.addEventListener('click', () => {
  sheetDisplay.hidden = true;
  sheetDisplay.textContent = '';
  sheetPanel.hidden = false;
  sheetShareBtn.hidden = true;
  sheetClearBtn.hidden = true;
  sheetText.focus();
});

/**
 * Render the pasted markdown into parchment pages with rollable dice chips.
 * Each \page-separated chunk becomes its own page, wrapped exactly as the
 * Homebrewery site wraps it (.page > .columnWrapper) so their theme applies.
 */
function renderSheet(markdown) {
  sheetDisplay.textContent = '';
  lastRenderedMarkdown = markdown;

  const { pages } = splitPages(markdown);
  pages.forEach((pageText, idx) => {
    const page = document.createElement('div');
    page.className = 'page';
    page.id = `p${idx + 1}`;
    const wrapper = document.createElement('div');
    wrapper.className = 'columnWrapper';
    wrapper.innerHTML = renderPage(pageText, idx);
    page.appendChild(wrapper);
    injectDiceChips(page, rollFromSheet);
    sheetDisplay.appendChild(page);
  });

  const chips = sheetDisplay.querySelectorAll('.sheet-die').length;
  sheetDisplay.hidden = false;
  sheetPanel.hidden = true;
  sheetShareBtn.hidden = false;
  sheetClearBtn.hidden = false;
  sheetCount.textContent = chips
    ? `${chips} rollable dice — click one to roll it`
    : 'No dice expressions found in that sheet';
  sheetDisplay.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

/**
 * Roll from a sheet chip: same flow as the main input, highlight the chip.
 * `mode` ('kh'/'kl'/'crit', from the chip's Shift-hover buttons) rolls with
 * d20 advantage/disadvantage or as a critical hit; the input keeps the
 * plain notation so a manual re-roll repeats the plain roll.
 */
function rollFromSheet(notation, chip, mode) {
  input.value = notation;
  doRoll(notation, mode);
  for (const other of sheetDisplay.querySelectorAll('.sheet-die.last-rolled')) {
    other.classList.remove('last-rolled');
  }
  chip.classList.add('last-rolled');
}

/** Count rollable expressions in raw markdown (preview hint). */
function countRollables(markdown) {
  return findRollables(markdown).length;
}

// The dis/adv buttons on sheet chips appear only while Shift is held and the
// chip is hovered (CSS gates them on body.shift-hover + .sheet-die:hover), so
// sheets read as plain text at a glance.
document.addEventListener('keydown', (e) => {
  if (e.key === 'Shift') document.body.classList.add('shift-hover');
});
document.addEventListener('keyup', (e) => {
  if (e.key === 'Shift') document.body.classList.remove('shift-hover');
});
window.addEventListener('blur', () => document.body.classList.remove('shift-hover'));

// --- rolling ----------------------------------------------------------------

form.addEventListener('submit', (e) => {
  e.preventDefault();
  doRoll(input.value);
});

input.addEventListener('input', () => {
  if (!errorEl.hidden) hideError();
});

// One tint per die type, passed as themeColor on each box.add() call. Dice
// Box tints the theme's light/dark diffuse texture per die (it picks the
// variant from the color's luminance), so each type reads at a glance on
// the table. The d20 keeps the app accent; the rest of the rainbow is
// arbitrary but distinct at a distance.
const DIE_COLOR = {
  4: '#e05d43',   // d4  — accent red-orange
  6: '#4f8a5b',   // d6  — green
  8: '#3b7ea1',   // d8  — blue
  10: '#8a5fb0',  // d10 — purple
  12: '#c9a227',  // d12 — gold
  20: '#e05d43',  // d20 — accent red-orange (same as the app's dice)
  100: '#6d8a4e', // d100 — olive
};

/**
 * Roll the given notation and update the UI. An empty input rolls a d20.
 * `mode` ('kh'/'kl' from sheet adv/dis buttons, 'crit' from the crit
 * button) rolls with d20 advantage/disadvantage or a critical-hit doubling
 * of the dice.
 * @param {string} notation
 * @param {'kh'|'kl'|'crit'=} mode
 */
function doRoll(notation, mode) {
  const trimmed = String(notation ?? '').trim();
  if (trimmed === '') {
    notation = '1d20';
  }
  notation = notation.trim();
  let expr;
  try {
    expr = parse(notation);
    if (mode === 'kh' || mode === 'kl') expr = withD20Advantage(expr, mode);
    else if (mode === 'crit') expr = withCritical(expr);
  } catch (err) {
    showError(err.message);
    return;
  }
  hideError();

  rollInBox(expr)
    .then((rolls) => {
      const total = computeTotal(expr, rolls);
      const outcome = detectOutcome(expr, rolls);
      lastOutcome = outcome;
      renderEquation(expr, rolls, total, outcome);
      addHistory(notation.trim().replace(/\s+/g, ''), total);
      playCritEffects(outcome);
      // Dice are on the table; the equation is rendered — dissolve them.
      diceVisible = true;
      hideDice();
    })
    .catch((err) => showError(`Something went wrong: ${err.message || err}`));
}

/**
 * Sum dice values and constants from the parsed expression. Dice groups in
 * `rolls` appear in the same order as the dice terms in `expr`. Dice dropped
 * by a keep modifier (kept flag false) do not count.
 * @param {{ terms: Array }} expr
 * @param {Array<{ values: number[], kept?: boolean[] }>} rolls
 */
function computeTotal(expr, rolls) {
  let total = 0;
  let i = 0;
  for (const term of expr.terms) {
    if (term.type === 'const') {
      total += term.sign * term.value;
    } else {
      const group = rolls[i++];
      group.values.forEach((v, k) => {
        if (!group.kept || group.kept[k]) total += term.sign * v;
      });
    }
  }
  return total;
}

// The floating result panel: click to dismiss, auto-hide after a few seconds.
// The timer id is on the element so every renderEquation re-arms it cleanly.
const RESULT_AUTOHIDE_MS = 4000;
resultEl.addEventListener('click', () => hideResult());
resultEl.title = 'Dismiss';

/**
 * Hide the result panel immediately (click or new roll prep). Cancels any
 * pending auto-hide timer so it cannot fire on a fresh equation.
 */
function hideResult() {
  clearTimeout(resultEl._autohide);
  resultEl._autohide = 0;
  resultEl.classList.remove('hiding');
  resultEl.hidden = true;
}

/**
 * Show a fresh equation and arm the auto-hide: fade out a few seconds after
 * the roll settles, so the panel never lingers over the sheet.
 */
function armResultAutohide() {
  clearTimeout(resultEl._autohide);
  resultEl.classList.remove('hiding');
  resultEl._autohide = setTimeout(() => {
    // Fade first, then hide once the transition ends so it eases away.
    resultEl.classList.add('hiding');
    resultEl.addEventListener('transitionend', function onEnd(e) {
      if (e.propertyName !== 'opacity') return;
      resultEl.removeEventListener('transitionend', onEnd);
      // A new roll may have re-armed while fading; only hide if still fading.
      if (resultEl.classList.contains('hiding')) hideResult();
    });
  }, RESULT_AUTOHIDE_MS);
}

/**
 * Render the roll as a flowing equation: dice chips with their signs, struck
 * drops, and "= total" at the end. Wraps naturally at any width. A nat 20/1
 * d20 gets a lingering pulse so the crit stands out after the dice are gone.
 * @param {{ terms: Array }} expr parsed expression
 * @param {Array<{ sides: number, values: number[], kept?: boolean[] }>} rolls
 * @param {number} total
 * @param {'nat20'|'nat1'|null} outcome
 */
function renderEquation(expr, rolls, total, outcome = null) {
  resultEl.hidden = false;
  armResultAutohide();
  equationEl.textContent = '';

  const append = (node) => equationEl.appendChild(node);
  const text = (s, cls) => {
    if (cls) {
      const span = document.createElement('span');
      span.className = cls;
      span.textContent = s;
      append(span);
    } else {
      append(document.createTextNode(s));
    }
  };

  let diceIndex = 0;
  let firstValue = true; // no operator before the very first value

  expr.terms.forEach((term) => {
    const termFirst = firstValue;
    firstValue = false;

    if (term.sign < 0 || !termFirst) {
      text(term.sign < 0 ? '−' : '+', 'op');
    }

    if (term.type === 'const') {
      text(String(term.value), 'const');
      return;
    }

    const { sides, values, kept } = rolls[diceIndex++];
    if (values.length > 1) text('(', 'op');
    values.forEach((v, idx) => {
      if (idx > 0) text(' ', 'op');
      const die = document.createElement('span');
      die.className = 'die';
      if (kept && !kept[idx]) {
        die.classList.add('dropped');
      } else if (v === sides) {
        die.classList.add('nat-max');
      } else if (v === 1) {
        die.classList.add('nat-min');
      }
      // The crit die keeps pulsing after the 3D dice are gone.
      if (outcome && sides === 20 && v === (outcome === 'nat20' ? 20 : 1)) {
        if (!kept || kept[idx]) die.classList.add('crit');
      }
      die.textContent = v;
      append(die);
    });
    if (values.length > 1) text(`)d${sides}`, 'die-note');
    else if (sides >= 2) text(`d${sides}`, 'die-note');
  });

  text('=', 'op');
  const totalSpan = document.createElement('span');
  totalSpan.className = 'total-value';
  totalSpan.textContent = total;
  append(totalSpan);

  // Re-trigger the pop animation on the total.
  void totalSpan.offsetWidth;
  totalSpan.classList.add('pop');
}

/**
 * Append a roll to the recent history list (newest first).
 * @param {string} notation
 * @param {number} total
 */
function addHistory(notation, total) {
  historySection.hidden = false;
  const li = document.createElement('li');
  const nota = document.createElement('span');
  nota.className = 'notation';
  nota.textContent = notation;
  const tot = document.createElement('span');
  tot.className = 'total';
  tot.textContent = total;
  li.appendChild(nota);
  li.appendChild(tot);
  historyList.prepend(li);

  while (historyList.children.length > HISTORY_LIMIT) {
    historyList.removeChild(historyList.lastChild);
  }
}

function showError(message) {
  hideResult();
  errorEl.textContent = message;
  errorEl.hidden = false;
}

function hideError() {
  errorEl.hidden = true;
  errorEl.textContent = '';
}

// Support ?d=1d4+2 (Notion embeds pre-fill and roll) and ?notation= aliases.
// With ?roll=1 (or ?auto=1) the roll happens immediately on load.
const params = new URLSearchParams(location.search);
const preset = params.get('d') || params.get('dice') || params.get('notation');
if (preset) {
  input.value = preset;
  if (params.get('roll') !== '0') doRoll(preset);
}

// Quick-roll chips from ?s=1d4+2,2d20kh1 (also rendered as chips are saved).
renderSaved();

// A shared sheet: ?b=<base64url deflate> decompresses and renders at once.
const sharedSheet = params.get('b');
if (sharedSheet) {
  decodeSheet(sharedSheet)
    .then((markdown) => {
      sheetText.value = markdown;
      renderSheet(markdown);
    })
    .catch(() => {
      sheetCount.textContent = 'That shared sheet link seems broken.';
      sheetPanel.hidden = false;
    });
}

// Focus the input unless an embed pre-rolled (keeps the result the star).
if (!preset && !sharedSheet) input.focus();

// Warm the dice box in the background after the page settles. box.init() is
// expensive — it imports the ~700KB Babylon engine module, compiles shaders,
// instantiates the physics wasm and loads the theme's meshes/textures — and
// all of it otherwise happens on the first Roll click, making that first
// roll take seconds. Kicking it off here pays the cost while the user is
// still looking at the page. requestIdleCallback keeps it from competing
// with the sheet render or the ?d= auto-roll for the main thread.
if ('requestIdleCallback' in window) {
  requestIdleCallback(() => ensureBoxReady(), { timeout: 2000 });
} else {
  setTimeout(() => ensureBoxReady(), 500);
}
