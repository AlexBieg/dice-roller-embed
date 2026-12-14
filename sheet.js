// Sheet rendering: Homebrewery v3 brews → HTML with clickable dice chips.
//
// Rendering is Homebrewery's own renderer (vendor/hbfm.js: marked-hbfm, the
// exact npm library the Homebrewery site runs, bundled to an IIFE that sets
// globalThis.hbfm), and none of ours. Every v3 feature comes out right by
// construction (mustache blocks and spans, stat lines as definition lists,
// lone-colon spacers, variables, \column splits, GFM tables, smartypants,
// sub/superscript) because it is the same code the site runs. The one thing
// it does not do is split \page — their site feeds it one page at a time — so
// splitPages() cuts the brew into pages first and renderPage() renders each.
// Rendered HTML is still sanitized before display (paste is untrusted
// input), which also strips the custom <style> blocks brews may carry.
//
// Dice chips are injected into the rendered DOM afterwards: every valid dice
// expression and bare modifier becomes a clickable chip.

import { parse } from './dice.js';

/**
 * Homebrewery's renderer. vendor/hbfm.js is a classic-script IIFE that sets
 * globalThis.hbfm, so index.html loads it with a plain <script> tag before the
 * app module (tests import it for the same side effect). There is deliberately
 * no fallback: a missing renderer is a load error, not something to paper
 * over with a second implementation.
 */
function homebrewery() {
  const hbfm = globalThis.hbfm;
  if (!hbfm?.render) {
    throw new Error('Homebrewery renderer (vendor/hbfm.js) did not load');
  }
  return hbfm;
}

// --- share links: deflate-raw + base64url ------------------------------------
//
// Sheets are shareable as ?b=<base64url deflate> — markdown is repetitive, so
// a full page compresses to well under 1000 URL chars. Uses the built-in
// CompressionStream (browser + Node 18+), no libraries.

/**
 * Compress sheet markdown into a URL-safe string.
 * @param {string} text
 * @returns {Promise<string>} base64url(deflate-raw(utf8(text)))
 */
export async function encodeSheet(text) {
  const bytes = new TextEncoder().encode(String(text ?? ''));
  const cs = new CompressionStream('deflate-raw');
  const stream = new Blob([bytes]).stream().pipeThrough(cs);
  const buf = await new Response(stream).arrayBuffer();
  return bytesToB64Url(new Uint8Array(buf));
}

/**
 * Decompress a share string back into markdown. Rejects on bad input.
 * @param {string} b64
 * @returns {Promise<string>}
 */
export async function decodeSheet(b64) {
  const bytes = b64UrlToBytes(String(b64 ?? ''));
  const ds = new DecompressionStream('deflate-raw');
  const stream = new Blob([bytes]).stream().pipeThrough(ds);
  return new Response(stream).text();
}

function bytesToB64Url(bytes) {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function b64UrlToBytes(b64) {
  const norm = String(b64).replace(/-/g, '+').replace(/_/g, '/');
  const padded = norm + '='.repeat((4 - (norm.length % 4)) % 4);
  const bin = atob(padded);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/**
 * Render one page of brew text to HTML with Homebrewery's own renderer.
 * @param {string} pageText one \page-split chunk
 * @param {number} pageNumber 0-based page index (their renderer numbers
 *   headings by it)
 * @returns {string} sanitized HTML
 */
export function renderPage(pageText, pageNumber = 0) {
  return sanitizeSheetHtml(homebrewery().render(pageText, pageNumber));
}

/**
 * Strip anything dangerous from rendered HTML: script/style blocks, event
 * handler attributes, javascript: URLs. Pure string processing so it works
 * in Node tests and the browser alike. Markdown pasted into a textarea is
 * untrusted input; rendered HTML must stay inert.
 */
export function sanitizeSheetHtml(html) {
  return String(html)
    .replace(/<\s*(script|style|iframe|object|embed|form|input|button)\b[\s\S]*?<\/\s*\1\s*>/gi, '')
    .replace(/<\s*(script|style|iframe|object|embed|form|input|button)\b[^>]*>/gi, '')
    .replace(/\son[a-z]+\s*=\s*"[^"]*"/gi, '')
    .replace(/\son[a-z]+\s*=\s*'[^']*'/gi, '')
    .replace(/(href|src)\s*=\s*(["'])\s*javascript:[^"']*\2/gi, '$1=$2#$2');
}

/**
 * Cut a brew into pages (their renderer handles one page at a time).
 * Returns { pages: string[] } — one entry per \page-separated chunk.
 */
export function splitPages(text) {
  const normalized = String(text ?? '')
    .replace(/^={6,}\s*$/gm, '\\page');            // v2 page break compat

  const pages = normalized
    .split(/^(?=\\page(?:break)?(?: *{[^\n{}]*})?$)/m)
    .map((p) => p.replace(/^\\page(?:break)?[^>\n]*\n?/, '').trim())
    .filter((p) => p.length > 0);
  return { pages: pages.length ? pages : [String(text ?? '').trim()] };
}

/**
 * Everything rollable in a piece of text, in order:
 *   - dice expressions: 2d10+8, d20, 4d6kh3 (validated by dice.js parse())
 *   - standalone signed modifiers: "+6" in "+6 to hit", "(+4)" in "18 (+4)"
 *     — these roll 1d20 + the modifier.
 * Guarded against ranges ("5-6"), decimals ("v4.5") and dice tails
 * ("+4d6" is a 4d6, not a modifier).
 */
const DICE_RE_SRC = '\\d*\\s*d\\s*\\d+(?:\\s*(?:kh|kl)\\s*\\d+)?(?:\\s*[+-]\\s*\\d+)?';
const MOD_RE_SRC = '[+-]\\s*\\d+(?!\\s*d\\s*\\d)';
const ROLLABLE_RE = new RegExp(`(?<dice>${DICE_RE_SRC})|(?<mod>${MOD_RE_SRC})`, 'gi');

/**
 * Find rollable expressions in text. Returns matches in order:
 * { index, length, notation, label } — label is what the chip displays
 * (the original text), notation is what it rolls.
 */
export function findRollables(text) {
  const out = [];
  ROLLABLE_RE.lastIndex = 0;
  let m;
  while ((m = ROLLABLE_RE.exec(text)) !== null) {
    if (m.groups.dice !== undefined) {
      const notation = m.groups.dice.replace(/\s+/g, '');
      try {
        parse(notation);
      } catch {
        continue;
      }
      // "d20" glued to a word (Ad20) is not a die.
      const before = text.slice(Math.max(0, m.index - 1), m.index);
      if (/[a-z0-9]/i.test(before)) continue;
      out.push({ index: m.index, length: m[0].length, notation, label: notation });
    } else {
      // Standalone modifier → a d20 roll. The sign must not trail a digit,
      // letter or dot (range "5-6", version "4.5", table "d20+5" tails).
      const before = text.slice(Math.max(0, m.index - 1), m.index);
      if (/[a-z0-9.]/i.test(before)) continue;
      const signed = m.groups.mod.replace(/\s+/g, '');
      out.push({
        index: m.index,
        length: m[0].length,
        notation: `1d20${signed}`,
        label: signed,
      });
    }
  }
  return out;
}

/**
 * Walk a rendered DOM subtree and wrap every rollable expression (dice or
 * bare modifier) in a clickable chip. Returns the number of chips created.
 *
 * Each chip is a wrapper around the plain roll button, plus — only while
 * Shift is held over the chip — one modifier button matched to what the
 * expression rolls:
 *   - expressions with a plain d20 get "adv ▲" / "dis ▼" (2d20kh1 / 2d20kl1
 *     on the d20s);
 *   - other dice expressions (damage) get "crit ✦" (double the dice,
 *     modifiers added once — 2d6+3 crits as 4d6+3);
 *   - an expression with both gets both pairs;
 *   - a bare modifier with no dice at all gets nothing (it is already flat).
 * onRoll receives the notation, the chip, and the keep/crit flag, so the app
 * can highlight what was rolled and transform the expression.
 */
export function injectDiceChips(root, onRoll) {
  let count = 0;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parentName = node.parentElement?.tagName;
      if (parentName === 'SCRIPT' || parentName === 'STYLE' ||
          parentName === 'CODE' || parentName === 'PRE') {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  const targets = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) targets.push(n);

  for (const node of targets) {
    const text = node.nodeValue;
    const rollables = findRollables(text);
    if (rollables.length === 0) continue;

    const frag = document.createDocumentFragment();
    let last = 0;
    for (const r of rollables) {
      frag.appendChild(document.createTextNode(text.slice(last, r.index)));
      const chip = document.createElement('span');
      chip.className = 'sheet-die';

      const roll = document.createElement('button');
      roll.type = 'button';
      roll.className = 'sheet-die-roll';
      roll.textContent = r.label;
      roll.title = `Roll ${r.notation}`;
      roll.addEventListener('click', () => onRoll(r.notation, chip));
      chip.appendChild(roll);

      // Which modifier buttons this expression earns, from its own terms:
      // a plain d20 → adv/dis, any other dice → crit. Flag strings travel
      // through onRoll's third argument, never in the notation.
      let terms = null;
      try { terms = parse(r.notation).terms; } catch { /* findRollables validated it; defensive */ }
      if (terms) {
        const hasPlainD20 = terms.some(
          (t) => t.type === 'dice' && t.sides === 20 && !t.keepHighest && !t.keepLowest);
        const hasOtherDice = terms.some((t) => t.type === 'dice' && t.sides !== 20);
        if (hasPlainD20) {
          const dis = document.createElement('button');
          dis.type = 'button';
          dis.className = 'sheet-die-dis';
          dis.textContent = 'dis ▼';
          dis.title = 'Roll with disadvantage — every d20 becomes 2d20kl1';
          dis.addEventListener('click', () => onRoll(r.notation, chip, 'kl'));
          chip.appendChild(dis);
          const adv = document.createElement('button');
          adv.type = 'button';
          adv.className = 'sheet-die-adv';
          adv.textContent = 'adv ▲';
          adv.title = 'Roll with advantage — every d20 becomes 2d20kh1';
          adv.addEventListener('click', () => onRoll(r.notation, chip, 'kh'));
          chip.appendChild(adv);
        }
        if (hasOtherDice) {
          const crit = document.createElement('button');
          crit.type = 'button';
          crit.className = 'sheet-die-crit';
          crit.textContent = 'crit ✦';
          crit.title = 'Critical hit — double the dice, add modifiers once';
          crit.addEventListener('click', () => onRoll(r.notation, chip, 'crit'));
          chip.appendChild(crit);
        }
      }

      frag.appendChild(chip);
      last = r.index + r.length;
      count++;
    }
    frag.appendChild(document.createTextNode(text.slice(last)));
    node.parentNode.replaceChild(frag, node);
  }
  return count;
}
