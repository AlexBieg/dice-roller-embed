// Sheet rendering tests. Run: node --test test/sheet.test.mjs
// Node has no DOM, so these cover the pure parts: page splitting, column
// breaks, mustache stripping and markdown rendering. injectDiceChips needs a
// DOM and is exercised in the browser.

import test from 'node:test';
import assert from 'node:assert/strict';
import { splitPages, renderPage } from '../sheet.js';

test('plain markdown renders headings and emphasis', () => {
  const html = renderPage('## Red Dragon\n_Large dragon, chaotic evil_\n\n**Bite.** +14 to hit.');
  assert.ok(html.includes('<h2'), html);
  assert.ok(html.includes('<em>'), html);
  assert.ok(html.includes('<strong>'), html);
});

test('column break becomes columnSplit div', () => {
  const html = renderPage('first half\n\\column\nsecond half');
  assert.ok(html.includes('columnSplit'), html);
});

test('page splitting on \\page', () => {
  const { pages } = splitPages('Page one content.\n\\page\nPage two content.');
  assert.equal(pages.length, 2);
  assert.ok(pages[0].includes('Page one'));
  assert.ok(pages[1].includes('Page two'));
});

test('v2 ===== style page breaks split too', () => {
  const { pages } = splitPages('intro\n======\nstats');
  assert.equal(pages.length, 2);
  assert.ok(pages[1].includes('stats'));
});

test('mustache variables are stripped', () => {
  const { pages } = splitPages('{{name=Adult Red Dragon}}\n# {{name}}\nSome text.');
  assert.equal(pages.length, 1);
  assert.ok(!pages[0].includes('{{'), pages[0]);
  const html = renderPage(pages[0]);
  assert.ok(!html.includes('{{'), html);
});

test('tables render (GFM)', () => {
  const html = renderPage('| STR | DEX |\n|-----|-----|\n| 19 | 10 |');
  assert.ok(html.includes('<table'), html);
  assert.ok(html.includes('<th'), html);
});

test('script tags are sanitized out', () => {
  const html = renderPage('<script>alert(1)</script>\n\nhello');
  assert.ok(!html.includes('<script'), html);
});

test('page with only \\page header yields the text', () => {
  const { pages } = splitPages('\\page\njust one page here');
  assert.equal(pages.length, 1);
  assert.ok(pages[0].includes('just one page'));
});
