// D&D Beyond -> Homebrewery converter tests. Run: node --test test/dndbeyond.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import '../vendor/hbfm.js'; // sets globalThis.hbfm, used to check the output really renders
import { convertDndBeyond, looksLikeDndBeyond } from '../dndbeyond.js';
import { renderPage, findRollables } from '../sheet.js';

const GOBLIN = `Goblin Spinecleaver
Small Humanoid (Brute, Goblin), Any Alignment

Armor Class 14 (hide armor)
Hit Points 33 (6d6 + 12)
Speed 30 ft., Climb 20 ft.

STR
16 (+3)
DEX
14 (+2)
CON
14 (+2)
INT
10 (+0)
WIS
10 (+0)
CHA
8 (-1)

Saving Throws CON +4
Skills Athletics +5
Senses Darkvision 60 ft., Passive Perception 10
Languages Common, Goblin
Challenge 1 (200 XP)
Proficiency Bonus +2

Traits
Crafty. The spinecleaver doesn’t provoke opportunity attacks when they move out of an enemy’s reach.

Strong Grip. Wielding a heavy weapon doesn’t impose disadvantage on the spinecleaver’s attack rolls.

Actions
Greataxe. Melee Weapon Attack: +5 to hit, reach 5 ft., one target. Hit: 9 (1d12 + 3) slashing damage.

Handaxe. Melee or Ranged Weapon Attack: +5 to hit, range 20/60 ft., one target. Hit: 6 (1d6 + 3) slashing damage.

Reactions
Tricksy Warrior. When a creature within 5 feet of the spinecleaver misses them with an attack, the spinecleaver can make a melee attack against the creature with disadvantage.`;

test('goblin converts to a monster block', () => {
  const md = convertDndBeyond(GOBLIN);
  assert.equal(md, [
    '<!-- stat block: 2024 (5.5e) style -->',
    '{{monster,frame',
    '## Goblin Spinecleaver',
    '*Small humanoid (brute, goblin), any alignment*',
    '___',
    '**Armor Class** :: 14 (hide armor)',
    '**Hit Points** :: 33 (6d6 + 12)',
    '**Speed** :: 30 ft., climb 20 ft.',
    '___',
    '| | |MOD|SAVE| | |MOD|SAVE| | |MOD|SAVE|',
    '|:--|:-:|:---:|:----:|:--|:-:|:---:|:----:|:--|:-:|:---:|:----:|',
    '|STR|16 (+3)|+3|+3|DEX|14 (+2)|+2|+2|CON|14 (+2)|+2|+4|',
    '|INT|10 (+0)|+0|+0|WIS|10 (+0)|+0|+0|CHA|8 (-1)|-1|-1|',
    '___',
    '**Saving Throws** :: CON +4',
    '**Skills** :: Athletics +5',
    '**Senses** :: darkvision 60 ft., passive Perception 10',
    '**Languages** :: Common, Goblin',
    '**Challenge** :: 1 (200 XP)',
    '**Proficiency Bonus** :: +2',
    '___',
    '***Crafty.*** The spinecleaver doesn’t provoke opportunity attacks when they move out of an enemy’s reach.',
    ':',
    '***Strong Grip.*** Wielding a heavy weapon doesn’t impose disadvantage on the spinecleaver’s attack rolls.',
    '### Actions',
    '***Greataxe.*** *Melee Weapon Attack:* +5 to hit, reach 5 ft., one target. *Hit:* 9 (1d12 + 3) slashing damage.',
    ':',
    '***Handaxe.*** *Melee or Ranged Weapon Attack:* +5 to hit, range 20/60 ft., one target. *Hit:* 6 (1d6 + 3) slashing damage.',
    '### Reactions',
    '***Tricksy Warrior.*** When a creature within 5 feet of the spinecleaver misses them with an attack, the spinecleaver can make a melee attack against the creature with disadvantage.',
    '}}',
  ].join('\n'));
});

test('converted goblin renders through Homebrewery as a framed monster block', () => {
  const html = renderPage(convertDndBeyond(GOBLIN));
  assert.ok(html.includes('class="block monster frame"'), html);
  assert.ok(html.includes('<h2 id="goblin-spinecleaver">'), html);
  assert.ok(html.includes('<table'), html);
  assert.ok(html.includes('<dt><strong>Hit Points</strong></dt><dd>33 (6d6 + 12)</dd>'), html);
  assert.ok(html.includes('<h3'), html); // Actions / Reactions
  assert.ok(!html.includes('{{') && !html.includes('::'), html);
});

test('converted goblin keeps its dice rollable', () => {
  const notations = findRollables(convertDndBeyond(GOBLIN)).map((r) => r.notation);
  assert.ok(notations.includes('6d6+12'), notations);
  assert.ok(notations.includes('1d12+3'), notations);
  assert.ok(notations.includes('1d20+5'), notations);
});

test('ability scores on one line each and the unicode minus work', () => {
  const md = convertDndBeyond([
    'Rat', 'Tiny Beast, Unaligned', 'Armor Class 10', 'Hit Points 1 (1d4 - 1)',
    'STR 2 (−4)', 'DEX 11 (+0)', 'CON 9 (−1)', 'INT 2 (−4)', 'WIS 10 (+0)', 'CHA 4 (−3)',
  ].join('\n'));
  assert.ok(md.includes('|STR|2 (-4)|-4|-4|DEX|11 (+0)|+0|+0|CON|9 (-1)|-1|-1|'), md);
  assert.ok(md.includes('|INT|2 (-4)|-4|-4|WIS|10 (+0)|+0|+0|CHA|4 (-3)|-3|-3|'), md);
});

test('missing ability scores skip the table instead of emitting a broken one', () => {
  const md = convertDndBeyond('Thing\nTiny Construct\nArmor Class 10\nHit Points 5 (1d6)');
  assert.ok(!md.includes('|'), md);
});

test('legendary actions, bonus actions and recharge names', () => {
  const md = convertDndBeyond([
    'Wyrm', 'Huge Dragon, Chaotic Evil', 'Armor Class 19 (natural armor)', 'Hit Points 256 (19d12 + 133)',
    'Actions', 'Fire Breath (Recharge 5–6). The wyrm exhales fire. Each creature makes a DC 21 saving throw.',
    'Bonus Actions', 'Wing Beat. The wyrm flaps.',
    'Legendary Actions', 'Legendary Action Uses: 3. Immediately after another creature’s turn, the wyrm can take an action.',
  ].join('\n'));
  assert.ok(md.includes('### Actions'), md);
  assert.ok(md.includes('### Bonus Actions'), md);
  assert.ok(md.includes('### Legendary Actions'), md);
  assert.ok(md.includes('***Fire Breath (Recharge 5–6).*** The wyrm exhales fire.'), md);
});

test('CR line and damage resistances are recognised', () => {
  const md = convertDndBeyond('Ghost\nMedium Undead\nArmor Class 11\nHit Points 45 (10d8)\nDamage Resistances Acid, Fire\nCR 4 (XP 1,100; PB +2)');
  assert.ok(md.includes('**Damage Resistances** :: Acid, Fire'), md);
  assert.ok(md.includes('**Challenge** :: 4 (XP 1,100; PB +2)'), md);
});

test('non stat block text returns null', () => {
  assert.equal(convertDndBeyond('## Already a brew\n\nSome text.'), null);
  assert.equal(looksLikeDndBeyond(''), false);
  assert.equal(looksLikeDndBeyond(GOBLIN), true);
});
