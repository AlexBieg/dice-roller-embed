// Sheet rendering tests. Run: node --test test/sheet.test.mjs
// Node has no DOM, so these cover the pure parts: page splitting, column
// breaks, mustache stripping and markdown rendering. injectDiceChips needs a
// DOM and is exercised in the browser.

import test from 'node:test';
import assert from 'node:assert/strict';
import { splitPages, renderPage, processStyleTags, findRollables, encodeSheet, decodeSheet } from '../sheet.js';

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
  // Stripping happens at render time now (expandMustaches), not in splitPages.
  const html = renderPage(pages[0]);
  assert.ok(!html.includes('{{'), html);
  assert.ok(html.includes('Some text.'), html);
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

test('monster mustache block becomes a styled div with parsed content', () => {
  const brew = [
    '{{monster,frame',
    '## Centaur',
    '*Large monstrosity, neutral good*',
    '___',
    '**Hit Points** :: 45 (6d10 + 12)',
    '}}',
  ].join('\n');
  const html = renderPage(brew);
  assert.ok(html.includes('class="block monster frame"'), html);
  assert.ok(html.includes('<h2'), html);           // inner markdown was parsed
  assert.ok(html.includes('6d10 + 12'), html);      // dice text survived
});

test('mustache inline span styles text', () => {
  const html = renderPage('{{color:red burning text}} and more');
  assert.ok(html.includes('<span'), html);
  assert.ok(html.includes('color:red'), html);
  assert.ok(html.includes('burning text'), html);
});

test('mustache variable definitions are dropped', () => {
  const html = renderPage('{{name=Red Dragon}}\n\nHello, {{name}}!');
  assert.ok(!html.includes('{{'), html);
  assert.ok(html.includes('Hello,'), html);
});

test('processStyleTags parsing', () => {
  const t = processStyleTags('monster,wide,#myblock,color: red,width:50%');
  assert.equal(t.id, 'myblock');
  assert.deepEqual(t.classes, ['monster', 'wide']);
  assert.equal(t.styles.color, 'red');
  assert.equal(t.styles.width, '50%');
});

test('bare modifiers become d20 rolls', () => {
  const hits = findRollables('+6 to hit, reach 5 ft.');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].notation, '1d20+6');
  assert.equal(hits[0].label, '+6');
});

test('parenthesized ability modifiers roll too', () => {
  const hits = findRollables('18 (+4)');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].notation, '1d20+4');
});

test('negative modifiers roll d20 minus', () => {
  const hits = findRollables('9 (-1)');
  assert.equal(hits[0].notation, '1d20-1');
});

test('ranges and versions are not modifiers', () => {
  assert.equal(findRollables('Recharge 5-6').length, 0);
  assert.equal(findRollables('version 4.5').length, 0);
  assert.equal(findRollables('DC 21').length, 0);
  assert.equal(findRollables('reach 15 ft.').length, 0);
});

test('a dice tail is a die, not a modifier', () => {
  // "2d6 + 4" is one dice expression, not a 2d6 plus a bare +4.
  const hits = findRollables('11 (2d6 + 4) bludgeoning');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].notation, '2d6+4');
});

test('mixed dice and modifiers found together in order', () => {
  const hits = findRollables('*Melee Weapon Attack:* +6 to hit. *Hit:* 11 (2d6 + 4) damage.');
  assert.equal(hits.length, 2);
  assert.equal(hits[0].notation, '1d20+6');
  assert.equal(hits[1].notation, '2d6+4');
});

test('single-word mustache blocks are blocks, not variables', () => {
  // "descriptive" alone would look like a variable reference if the block
  // form used the inline variable check.
  const html = renderPage('{{descriptive\n## A Note\nFlowery text.\n}}');
  assert.ok(html.includes('class="block descriptive"'), html);
  assert.ok(html.includes('Flowery text.'), html);
});

test('wide classTable block gets all its tags', () => {
  const html = renderPage('{{classTable,frame,wide\n## The Fighter\n| L | P |\n|:-:|:-:|\n| 1 | +2 |\n}}');
  assert.ok(html.includes('class="block classTable frame wide"'), html);
});

test('stat lines render as definition lists, not colons', () => {
  const html = renderPage([
    '**Armor Class** :: 12',
    '**Hit Points**  :: 45(6d10 + 12)',
    '**Speed**       :: 50ft.',
  ].join('\n'));
  assert.ok(html.includes('<dl>'), html);
  assert.ok(html.includes('<dt><strong>Armor Class</strong></dt><dd>12</dd>'), html);
  assert.ok(html.includes('6d10 + 12'), html);
  assert.ok(!html.includes(' :: '), html);
});

test('a lone colon is a vertical spacer', () => {
  const html = renderPage('First paragraph.\n:\nSecond paragraph.');
  assert.ok(html.includes("class='blank'"), html);
  assert.ok(!html.includes('<p>:</p>'), html);
});

test('glued and single colons are untouched', () => {
  const html = renderPage('Cost: 5 gold\nLabel:: value');
  assert.ok(!html.includes('<dl>'), html);
  assert.ok(html.includes('Cost: 5 gold'), html);
});

test('mid-sentence :: is a stat line, matching homebrewery', () => {
  // Their renderer also treats any " :: " as a dl — verified against hbfm.
  const html = renderPage('See https://x :: y');
  assert.ok(html.includes('<dl>'), html);
});

test('stat lines outside blocks also become dls', () => {
  const html = renderPage('**Skills** :: Athletics +6, Perception +3');
  assert.ok(html.includes('<dl>'), html);
  assert.ok(html.includes('Athletics'), html);
});

test('ability table row modifiers all found', () => {
  const hits = findRollables('|18 (+4)|14 (+2)|9 (-1)|');
  assert.equal(hits.length, 3);
  assert.deepEqual(hits.map((h) => h.notation), ['1d20+4', '1d20+2', '1d20-1']);
});

test('sheet share encoding round-trips', async () => {
  const brew = [
    '{{monster,frame',
    '## Centaur',
    '___',
    '**Hit Points**  :: 45 (6d10 + 12)',
    '***Hooves.*** *Melee Weapon Attack:* +6 to hit. *Hit:* 11 (2d6 + 4) damage.',
    '}}',
  ].join('\n');
  const encoded = await encodeSheet(brew);
  // URL-safe: no +, / or = padding
  assert.ok(!/[+/=]/.test(encoded), encoded);
  const decoded = await decodeSheet(encoded);
  assert.equal(decoded, brew);
});

test('sheet share encoding handles empty and unicode', async () => {
  const empty = await decodeSheet(await encodeSheet(''));
  assert.equal(empty, '');
  const unicode = '## Drachen 🔥 — ätzend';
  assert.equal(await decodeSheet(await encodeSheet(unicode)), unicode);
});
