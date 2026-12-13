// Sheet rendering: Homebrewery-v3-flavored markdown → HTML with clickable
// dice chips.
//
// Homebrewery v3 is standard GFM markdown plus a few conventions (from the
// naturalcrit/homebrewery and marked-hbfm sources):
//   - `\page` / `\pagebreak` on its own line starts a new page
//   - `\column` / `\columnbreak` on its own line is a column break
//   - `{{name=value}}` mustache variables exist; we drop them (rendering a
//     printable sheet doesn't need the templating)
//   - `======` (six or more) is also a page break (v2 compat)
//
// After rendering markdown to HTML, we walk the resulting DOM and wrap every
// valid dice expression (per dice.js parse()) in a clickable .sheet-die chip.
// Dice are only wrapped in text nodes, never inside code or pre blocks.

import { marked } from './vendor/marked.esm.js';
import { parse } from './dice.js';

marked.setOptions({ gfm: true, breaks: true });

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
 * Preprocess Homebrewery markup into plain markdown + page/column hints.
 * Returns { pages: string[] } — one entry per \page-separated chunk.
 */
export function splitPages(text) {
  const normalized = String(text ?? '')
    .replace(/^={6,}\s*$/gm, '\\page')            // v2 page break compat
    .replace(/^\{\{[^}]*\}\}\s*$/gm, '')           // mustache variables (block form)
    .replace(/\{\{[^}]*\}\}/g, '');                // mustache variables (inline)

  const pages = normalized
    .split(/^(?=\\page(?:break)?(?: *{[^\n{}]*})?$)/m)
    .map((p) => p.replace(/^\\page(?:break)?[^>\n]*\n?/, '').trim())
    .filter((p) => p.length > 0);
  return { pages: pages.length ? pages : [String(text ?? '').trim()] };
}

/**
 * Dice expressions we look for in rendered text. Matches a full term chain:
 * 2d10+8, 1d20+5, 4d6kh3, 2d20kl1, d8-1. Uses dice.js's own parse() for
 * validation, so chips and the manual input accept exactly the same syntax.
 */
const DICE_EXPR_RE = /(\d*\s*d\s*\d+(?:\s*(?:kh|kl)\s*\d+)?(?:\s*[+-]\s*\d+)?)/gi;

/**
 * Render one page of Homebrewery-flavored markdown, with dice chips injected.
 * Returns the sanitized HTML string. Column breaks become .columnSplit divs.
 */
export function renderPage(pageText) {
  const withColumns = pageText
    .replace(/^\\column(?:break)?\s*$/gm, "\n<div class='columnSplit'></div>\n");

  const html = marked.parse(withColumns);
  const clean = sanitizeSheetHtml(html);
  return clean;
}

/**
 * Walk a rendered DOM subtree and wrap dice expressions in clickable chips.
 * Returns the number of chips created.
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
    DICE_EXPR_RE.lastIndex = 0;
    if (!DICE_EXPR_RE.test(text)) continue;
    DICE_EXPR_RE.lastIndex = 0;

    const frag = document.createDocumentFragment();
    let last = 0;
    let m;
    while ((m = DICE_EXPR_RE.exec(text)) !== null) {
      const notation = m[0].replace(/\s+/g, '');
      try {
        parse(notation); // validate with the same parser as manual rolls
      } catch {
        continue;
      }
      // Skip things that are probably not dice ("d20" inside a word, etc.).
      const before = text.slice(Math.max(0, m.index - 1), m.index);
      if (/[a-z0-9]/i.test(before)) continue;

      frag.appendChild(document.createTextNode(text.slice(last, m.index)));
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'sheet-die';
      chip.textContent = notation;
      chip.title = `Roll ${notation}`;
      chip.addEventListener('click', () => onRoll(notation, chip));
      frag.appendChild(chip);
      last = m.index + m[0].length;
      count++;
    }
    if (count === 0 && !frag.childNodes.length) continue;
    frag.appendChild(document.createTextNode(text.slice(last)));
    node.parentNode.replaceChild(frag, node);
  }
  return count;
}
