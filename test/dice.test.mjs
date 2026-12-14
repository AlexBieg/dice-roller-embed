// Quick smoke test for the dice parser/roller. Run with: node --test test/dice.test.mjs
// (plain node with ES modules; no dependencies).

import test from 'node:test';
import assert from 'node:assert/strict';
import { parse, roll, rollNotation, rollDie, keptFlags, withD20Advantage, withCritical, MAX_DICE, MAX_SIDES } from '../dice.js';

function expectThrow(notation, substring) {
  assert.throws(
    () => parse(notation),
    (err) => err instanceof Error && err.message.includes(substring),
    `expected "${notation}" to be rejected`
  );
}

test('single die group', () => {
  const expr = parse('1d4+2');
  assert.deepEqual(expr.terms, [
    { type: 'dice', sign: 1, count: 1, sides: 4 },
    { type: 'const', sign: 1, value: 2 },
  ]);
});

test('implicit count and uppercase D', () => {
  const d = parse('d20');
  assert.equal(d.terms[0].count, 1);
  assert.equal(d.terms[0].sides, 20);
  const D = parse('2D6');
  assert.equal(D.terms[0].count, 2);
  assert.equal(D.terms[0].sides, 6);
});

test('whitespace and signs', () => {
  const expr = parse(' 3d6 - 1 ');
  assert.deepEqual(expr.terms, [
    { type: 'dice', sign: 1, count: 3, sides: 6 },
    { type: 'const', sign: -1, value: 1 },
  ]);
  assert.deepEqual(parse('2d4-1d6').terms, [
    { type: 'dice', sign: 1, count: 2, sides: 4 },
    { type: 'dice', sign: -1, count: 1, sides: 6 },
  ]);
});

test('roll ranges and totals', () => {
  const r = rollNotation('2d6+3');
  assert.equal(r.rolls.length, 1);
  assert.equal(r.rolls[0].values.length, 2);
  for (const v of r.rolls[0].values) assert.ok(v >= 1 && v <= 6);
  assert.equal(r.total, r.rolls[0].values[0] + r.rolls[0].values[1] + 3);

  const many = rollNotation('4d4-2d6+1');
  const d4sum = many.rolls[0].values.reduce((a, b) => a + b, 0);
  const d6sum = many.rolls[1].values.reduce((a, b) => a + b, 0);
  assert.equal(many.total, d4sum - d6sum + 1);
});

test('subtraction applied to dice', () => {
  const r = rollNotation('1d6-1d4');
  const d6 = r.rolls[0].values[0];
  const d4 = r.rolls[1].values[0];
  assert.equal(r.total, d6 - d4);
});

test('advantage: 2d20kh1 keeps the highest', () => {
  const expr = parse('2d20kh1');
  assert.deepEqual(expr.terms, [
    { type: 'dice', sign: 1, count: 2, sides: 20, keepHighest: 1 },
  ]);
  const r = roll(expr);
  assert.equal(r.rolls[0].values.length, 2);
  const keptVals = r.rolls[0].values.filter((_, k) => r.rolls[0].kept[k]);
  assert.equal(keptVals.length, 1);
  assert.equal(r.total, Math.max(...r.rolls[0].values));
});

test('disadvantage: 2d20kl1 keeps the lowest', () => {
  const r = rollNotation('2d20kl1');
  assert.equal(r.total, Math.min(...r.rolls[0].values));
});

test('keep-highest with n minus one, mixed case', () => {
  const expr = parse('4d6KH3');
  assert.equal(expr.terms[0].keepHighest, 3);
  const r = roll(expr);
  const keptVals = r.rolls[0].values.filter((_, k) => r.rolls[0].kept[k]);
  assert.equal(keptVals.length, 3);
  // total = sum of the three highest
  const sorted = [...r.rolls[0].values].sort((a, b) => b - a);
  assert.equal(r.total, sorted[0] + sorted[1] + sorted[2]);
});

test('keep modifier combines with constants and other groups', () => {
  const r = rollNotation('2d20kh1+1d4+5');
  const adv = Math.max(...r.rolls[0].values);
  assert.equal(r.total, adv + r.rolls[1].values[0] + 5);
});

test('keeping all dice is a no-op', () => {
  const expr = parse('2d6kh2');
  assert.equal(expr.terms[0].keepHighest, undefined);
  const r = rollNotation('2d6kh2');
  assert.equal(r.total, r.rolls[0].values[0] + r.rolls[0].values[1]);
});

test('keptFlags tie handling', () => {
  const flags = keptFlags([5, 5, 3], { keepHighest: 2 });
  assert.equal(flags.filter(Boolean).length, 2);
  assert.equal(flags[2], false); // the 3 is dropped
  const flagsLow = keptFlags([2, 2, 6], { keepLowest: 2 });
  assert.equal(flagsLow.filter(Boolean).length, 2);
  assert.equal(flagsLow[2], false); // the 6 is dropped
});


test('rollDie bounds', () => {
  for (let i = 0; i < 500; i++) {
    const v = rollDie(6);
    assert.ok(v >= 1 && v <= 6);
  }
});

test('rejections', () => {
  expectThrow('', 'Enter');
  expectThrow('   ', 'Enter');
  expectThrow('banana', 'understand');
  expectThrow('1d', 'sides');
  expectThrow('d', 'sides');
  expectThrow('1d4+', 'understand');  // trailing operator with no term after it
  expectThrow('-1d4', 'start');
  expectThrow('0d6', 'at least one die');
  expectThrow('1d1', 'at least 2 sides');
  expectThrow(`${MAX_DICE + 1}d6`, 'at most');
  expectThrow(`1d${MAX_SIDES + 1}`, 'at most');
  expectThrow('1d4*2', 'understand');
  expectThrow('1d4 2', 'space');
  expectThrow('2d20kh', 'count');
  expectThrow('2d20kh0', 'Keep at least one');
  expectThrow('2d20kl0', 'Keep at least one');
  // keeping every die is tolerated as a no-op, so these parse fine:
  parse('1d20kh1');
  parse('2d20kl2');
});

test('withD20Advantage doubles plain d20s into 2d20kh1', () => {
  const expr = withD20Advantage(parse('1d20+5'), 'kh');
  const d20 = expr.terms.find((t) => t.type === 'dice');
  assert.equal(d20.count, 2);
  assert.equal(d20.sides, 20);
  assert.equal(d20.keepHighest, 1);
  assert.equal(d20.keepLowest, undefined);
  // the original expression is untouched
  const orig = parse('1d20+5');
  assert.equal(orig.terms.find((t) => t.type === 'dice').count, 1);
});

test('withD20Advantage leaves non-d20 dice and keep modifiers alone', () => {
  const expr = withD20Advantage(parse('1d8+2d20kh1+3'), 'kl');
  const d8 = expr.terms.find((t) => t.sides === 8);
  assert.equal(d8.count, 1);
  assert.equal(d8.keepHighest, undefined);
  const kept = expr.terms.find((t) => t.sides === 20);
  assert.equal(kept.count, 2);
  assert.equal(kept.keepHighest, 1); // pre-existing modifier wins
  assert.equal(kept.keepLowest, undefined);
});

test('withD20Advantage disadvantage keeps the lowest', () => {
  const expr = withD20Advantage(parse('d20'), 'kl');
  const d20 = expr.terms.find((t) => t.type === 'dice');
  assert.equal(d20.count, 2);
  assert.equal(d20.keepLowest, 1);
});

test('withCritical doubles dice counts, never modifiers', () => {
  const expr = withCritical(parse('2d6+3'));
  const dice = expr.terms.find((t) => t.type === 'dice');
  const konst = expr.terms.find((t) => t.type === 'const');
  assert.equal(dice.count, 4);
  assert.equal(dice.sides, 6);
  assert.equal(konst.value, 3);
  // original not mutated
  assert.equal(parse('2d6+3').terms.find((t) => t.type === 'dice').count, 2);
});

test('withCritical doubles every dice term and keeps modifiers once', () => {
  const expr = withCritical(parse('1d8+2d6+3'));
  const counts = expr.terms.filter((t) => t.type === 'dice').map((t) => t.count);
  assert.deepEqual(counts, [2, 4]);
  const consts = expr.terms.filter((t) => t.type === 'const').map((t) => t.value);
  assert.deepEqual(consts, [3]);
});

test('withCritical caps at MAX_DICE', () => {
  const expr = withCritical(parse(`${MAX_DICE}d6`));
  const dice = expr.terms.find((t) => t.type === 'dice');
  assert.equal(dice.count, MAX_DICE);
});
