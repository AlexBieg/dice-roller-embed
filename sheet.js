// Sheet rendering: Homebrewery v3 brews → HTML with clickable dice chips.
//
// Rendering is delegated to Homebrewery's own renderer when available:
// index.html loads vendor/hbfm.js (marked-hbfm bundled to an IIFE that sets
// globalThis.hbfm). That gets every v3 feature right — mustache blocks and
// spans, stat lines (:: definition lists), lone-colon spacers, variables,
// GFM tables, smartypants, sub/superscript, emoji tags — because it is the
// same code the Homebrewery site runs. When that script fails to load (e.g.
// offline file:// use), we fall back to the local marked-based renderer,
// which covers the common subset.
//
// Dice chips are injected into the rendered DOM afterwards: every valid dice
// expression and bare modifier becomes a clickable chip.

import { marked } from './vendor/marked.esm.js';
import { parse } from './dice.js';

marked.setOptions({ gfm: true, breaks: true });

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
 * Homebrewery's renderer, when vendor/hbfm.js loaded. Their render() takes
 * (brewText, pageNumber) and handles \page and \column internally.
 */
function nativeRenderer() {
  return typeof globalThis !== 'undefined' ? globalThis.hbfm : undefined;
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
 * Render one page of brew text to HTML, preferring Homebrewery's own
 * renderer and falling back to the local marked pipeline.
 */
export function renderPage(pageText, pageNumber = 0) {
  const hbfm = nativeRenderer();
  if (hbfm?.render) {
    return sanitizeSheetHtml(hbfm.render(pageText, pageNumber));
  }
  return renderPageFallback(pageText);
}

/**
 * Fallback renderer for when vendor/hbfm.js is unavailable: the local
 * marked-based pipeline covering the common Homebrewery subset.
 */
function renderPageFallback(pageText) {
  const withStats = expandStatLines(pageText);
  const withMustaches = expandMustaches(withStats);
  const withColumns = withMustaches
    .replace(/^\\column(?:break)?\s*$/gm, "\n<div class='columnSplit'></div>\n");

  const html = renderInnerMarkdown(marked.parse(withColumns));
  return sanitizeSheetHtml(html);
}

/**
 * Preprocess Homebrewery markup into plain markdown + page/column hints.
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
 * Parse a Homebrewery mustache tag list ("monster,frame,#myid,color: red,
 * data-x=1") into id/classes/styles/attributes, following marked-hbfm's
 * processStyleTags: tags starting with # are ids, tags with : are styles,
 * tags with = are attributes, everything else is a class.
 */
export function processStyleTags(tagStr) {
  // Tags are comma-separated. A tag may be a bare word (class), start with #
  // (id), or contain : or = (style / attribute). Values may be quoted.
  const tags = [];
  for (const chunk of tagStr.split(',')) {
    const t = chunk.trim();
    if (t) tags.push(t);
  }
  let id = null;
  const classes = [];
  const styles = {};
  const attributes = {};
  for (const raw of tags) {
    if (raw.startsWith('#')) {
      if (!id) id = raw.slice(1);
    } else if (raw.includes('=')) {
      const idx = raw.indexOf('=');
      const key = raw.slice(0, idx).trim();
      const value = raw.slice(idx + 1).replace(/"/g, '').trim();
      if (key && !['class', 'style', 'id'].includes(key)) attributes[key] = value;
    } else if (raw.includes(':')) {
      const idx = raw.indexOf(':');
      const key = raw.slice(0, idx).trim();
      const value = raw.slice(idx + 1).replace(/"?([^"]*)"?/g, '$1').trim();
      if (key) styles[key] = value;
    } else if (raw) {
      classes.push(raw.trim());
    }
  }
  return { id, classes, styles, attributes };
}

function styleTagHtml(tagStr, tag) {
  const { id, classes, styles, attributes } = processStyleTags(tagStr);
  const parts = [`<${tag}`];
  const cls = ['block', ...classes].filter(Boolean).join(' ').trim();
  if (cls) parts.push(` class="${cls}"`);
  if (id) parts.push(` id="${id}"`);
  if (Object.keys(styles).length) {
    const s = Object.entries(styles).map(([k, v]) => `${k}:${v};`).join(' ');
    parts.push(` style="${s}"`);
  }
  if (Object.keys(attributes).length) {
    const a = Object.entries(attributes).map(([k, v]) => `${k}="${v}"`).join(' ');
    parts.push(` ${a}`);
  }
  parts.push('>');
  return parts.join('');
}

// A mustache block: {{tag line, content on following lines, }} on its own line.
const MUSTACHE_BLOCK_RE = /^ *{{([^\n}]+)\n([\s\S]*?)\n *}}[ \t]*$/;

/**
 * Convert Homebrewery v3 mustache blocks and spans to plain HTML before
 * markdown rendering, mirroring marked-hbfm's mustacheDivs/mustacheSpans:
 *   {{monster,frame ... content ... }}  → <div class="block monster frame">…
 *   {{color:red text}}                  → <span style="color:red">text</span>
 * Variable definitions ({{name=value}} where the value is on the tag line
 * itself) are dropped, as before.
 */
export function expandMustaches(text) {
  // Block form: opening tag alone on a line, content lines, closing }} alone
  // on its own line. Any single word here is a block class (monster,
  // descriptive, classTable), never a variable — variables are inline.
  const blockRe = /^[ \t]*{{([^\n}]+)[ \t]*\n([\s\S]*?)\n[ \t]*}}[ \t]*$/gm;
  let out = text.replace(blockRe, (m, tagStr, content) => {
    if (tagStr.includes('=')) return m; // inline variable definition, not a block
    return `${styleTagHtml(tagStr, 'div')}\n${content}\n</div>`;
  });

  // Inline span form: {{tag text}} on one line. The tag list runs to the
  // first space (quoted values may contain spaces), the rest is the content.
  out = out.replace(/{{([^{}\n]+?)}}/g, (m, inner) => {
    if (isVariableTag(inner)) return ''; // variable definition/reference, drop
    const mm = inner.match(/^((?:"[^"]*"|[^,\s])+(?:,(?:"[^"]*"|[^,\s])+)*)(?:\s+([\s\S]*))?$/);
    if (!mm) return '';
    const tagStr = mm[1];
    const content = mm[2] ?? '';
    const { classes, styles } = processStyleTags(tagStr);
    const cls = ['inline-block', ...classes].filter(Boolean).join(' ').trim();
    let html = '<span';
    if (cls) html += ` class="${cls}"`;
    if (Object.keys(styles).length) {
      html += ` style="${Object.entries(styles).map(([k, v]) => `${k}:${v};`).join(' ')}"`;
    }
    return `${html}>${content}</span>`;
  });

  // Bare variable references like {{name}} with no separator at all.
  out = out.replace(/{{\s*[\w.-]+\s*}}/g, '');

  return out;
}

/** An inline variable definition or reference: "name", "name=value". */
function isVariableTag(inner) {
  return /^[\w.-]+(\s*=\s*\S[\s\S]*)?$/.test(inner.trim());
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
 * Homebrewery stat lines: "Label :: value" renders as a definition list
 * (their hardBreaks/dl extension), not as visible colons. Consecutive
 * stat lines merge into one <dl>. A lone ":" on its own line is a blank
 * spacer (their forcedParagraphBreaks). Applied before markdown parsing.
 */
export function expandStatLines(text) {
  const lines = String(text).split('\n');
  const out = [];
  let inDl = false;

  const flush = () => {
    if (inDl) {
      out.push('</dl>', '');
      inDl = false;
    }
  };

  for (const line of lines) {
    // Lone colon: vertical spacer, like their .blank div.
    if (/^\s*:\s*$/.test(line)) {
      flush();
      out.push("<div class='blank'></div>", '');
      continue;
    }

    // Stat line: content, double colon, value. Colons glued to the label
    // ("Label:: value") or value ("Label ::value") do not count — must be
    // " :: " with space on both sides, matching their renderer.
    const m = line.match(/^(\s*)(\S(?:[^:]|\:(?!:))*?)\s+::\s+(.*)$/);
    if (m && !line.startsWith('|') && !line.startsWith('#')) {
      if (!inDl) {
        out.push('<dl>');
        inDl = true;
      }
      // Label and value carry inline markdown (**bold**, *em*); parse it now
      // since marked won't parse inside raw HTML lines.
      out.push(`<dt>${marked.parseInline(m[2])}</dt><dd>${marked.parseInline(m[3])}</dd>`);
      continue;
    }

    flush();
    out.push(line);
  }
  flush();
  return out.join('\n');
}

/**
 * marked emits our mustache divs as literal HTML blocks; the markdown inside
 * them was not parsed. Find each <div ...>...</div> we generated (they carry
 * the class "block") and re-render its inner content as markdown.
 */
const BLOCK_DIV_RE = /(<div[^>]*class="[^"]*\bblock\b[^"]*"[^>]*>)([\s\S]*?)(<\/div>)/g;

function renderInnerMarkdown(html) {
  return html.replace(BLOCK_DIV_RE, (m, open, inner, close) => {
    const innerHtml = marked.parse(inner);
    return `${open}${innerHtml}${close}`;
  });
}

/**
 * Walk a rendered DOM subtree and wrap every rollable expression (dice or
 * bare modifier) in a clickable chip. Returns the number of chips created.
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
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'sheet-die';
      chip.textContent = r.label;
      chip.title = `Roll ${r.notation}`;
      chip.addEventListener('click', () => onRoll(r.notation, chip));
      frag.appendChild(chip);
      last = r.index + r.length;
      count++;
    }
    frag.appendChild(document.createTextNode(text.slice(last)));
    node.parentNode.replaceChild(frag, node);
  }
  return count;
}
