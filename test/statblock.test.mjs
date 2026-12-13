// Stat block extraction tests. Run: node --test test/statblock.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { extractQuickRolls } from '../statblock.js';

test('classic monster stat block', () => {
  const text = `
Adult Red Dragon
Large dragon, chaotic evil

Multiattack. The dragon can use its Frightful Presence. It then makes
three attacks: one with its bite and two with its claws.

Bite. Melee Weapon Attack: +14 to hit, reach 15 ft., one target.
Hit: 19 (2d10 + 8) piercing damage, plus 7 (2d6) fire damage.

Claw. Melee Weapon Attack: +14 to hit, reach 10 ft., one target.
Hit: 15 (2d8 + 6) slashing damage.

Fire Breath (Recharge 5-6). The dragon exhales fire in a 60-foot cone.
Each creature in that area must make a DC 21 Dexterity saving throw,
taking 63 (18d6) fire damage on a failed save, or half as much damage
on a successful one.
`;
  const rolls = extractQuickRolls(text);
  const names = rolls.map((r) => r.name);
  const notations = rolls.map((r) => r.notation);

  assert.ok(notations.includes('1d20+14'), 'bite to-hit: ' + notations);
  assert.ok(notations.includes('2d10+8'), 'bite damage: ' + notations);
  assert.ok(notations.includes('2d6'), 'bite fire rider: ' + notations);
  assert.ok(notations.includes('2d8+6'), 'claw damage: ' + notations);
  assert.ok(notations.includes('18d6'), 'fire breath: ' + notations);

  assert.ok(names.some((n) => n.includes('Bite')), 'bite named: ' + names);
  assert.ok(names.some((n) => n.toLowerCase().includes('fire')), 'fire rider named: ' + names);
  assert.ok(names.some((n) => n.includes('Fire Breath')), 'breath named: ' + names);
  // to-hit label says so
  assert.ok(names.some((n) => n.includes('to hit')), 'to-hit labeled: ' + names);
});

test('damage type from parenthetical average', () => {
  const rolls = extractQuickRolls('Hit: 22 (4d8) poison damage.');
  assert.equal(rolls[0].notation, '4d8');
  assert.equal(rolls[0].name, 'Poison damage');
});

test('compact character sheet line', () => {
  const rolls = extractQuickRolls(
    'Longsword +8 to hit, 1d8+4 slashing damage.'
  );
  assert.equal(rolls[0].notation, '1d20+8');
  assert.equal(rolls[0].name, 'Longsword to hit');
  assert.equal(rolls[1].notation, '1d8+4');
  assert.equal(rolls[1].name, 'Longsword');
});

test('multiple dice in one sentence get numbered labels', () => {
  const rolls = extractQuickRolls('Hit: 19 (2d10 + 8) piercing damage, plus 7 (2d6) fire damage.');
  assert.equal(rolls.length, 2);
  assert.equal(rolls[0].notation, '2d10+8');
  assert.equal(rolls[1].notation, '2d6');
  const names = rolls.map((r) => r.name);
  assert.ok(names[0] !== names[1], 'labels unique: ' + names);
});

test('kh/kl in damage notation passes through', () => {
  const rolls = extractQuickRolls('Sneak Attack: 1d20+7, plus 2d6+2d4+7 damage.');
  const notations = rolls.map((r) => r.notation);
  assert.ok(notations.includes('1d20+7'));
  assert.ok(notations.includes('2d6'));
  assert.ok(notations.includes('2d4+7'));
});

test('dice without modifier stay bare', () => {
  const rolls = extractQuickRolls('Hit: 13 (2d6) damage.');
  assert.equal(rolls[0].notation, '2d6');
});

test('no false to-hit from "DC 15" or "15 ft."', () => {
  const rolls = extractQuickRolls('Melee Weapon Attack: +8 to hit, reach 5 ft., one target. Hit: 11 (2d6 + 4) piercing damage.');
  const toHits = rolls.filter((r) => r.notation.startsWith('1d20'));
  assert.equal(toHits.length, 1);
});

test('gibberish yields nothing', () => {
  assert.deepEqual(extractQuickRolls('The quick brown fox jumps over the lazy dog.'), []);
  assert.deepEqual(extractQuickRolls(''), []);
  assert.deepEqual(extractQuickRolls(null), []);
});

test('generic leading words are not names', () => {
  // "Hit:" starts the sentence; the damage still gets extracted, unnamed.
  const rolls = extractQuickRolls('Hit: 13 (2d6 + 3) slashing damage.');
  assert.equal(rolls[0].notation, '2d6+3');
  assert.ok(!rolls[0].name.startsWith('Hit'), 'name: ' + rolls[0].name);
});
