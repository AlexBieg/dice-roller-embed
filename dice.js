// Dice notation parsing and rolling.
//
// Grammar (simple dice notation with keep modifiers):
//   expr   := term (('+' | '-') term)*
//   term   := dice | number
//   dice   := [count] 'd' sides ['kh' | 'kl'] count
//   number := digits
//
// Examples: "1d4+2", "2d6", "d20", "3d6-1", "1d8+1d4+3",
//           "2d20kh1" (advantage), "2d20kl1" (disadvantage), "4d6kh3"

export const MAX_DICE = 100;
export const MAX_SIDES = 1000;

/**
 * Parse a dice notation string into a structured expression.
 * @param {string} input
 * @returns {{ terms: Array<{ type: 'dice'|'const', sign: 1|-1, count?: number, sides?: number, value?: number }> }}
 * @throws {Error} with a human-readable message on invalid input
 */
export function parse(input) {
  const raw = String(input ?? '');
  // Whitespace is allowed around operators, but not inside a term: "3d6 - 1"
  // is fine, but "1d4 2" is ambiguous (it must not silently become "1d42").
  for (let k = 0; k < raw.length; k++) {
    if (/\s/.test(raw[k])) {
      const prev = raw[k - 1];
      const next = raw[k + 1];
      if (prev && next && /[0-9a-zA-Z]/.test(prev) && /[0-9a-zA-Z]/.test(next)) {
        throw new Error('Remove the space in the middle of a term, e.g. write 1d4+2.');
      }
    }
  }
  const text = raw.trim().replace(/\s+/g, '');
  if (text === '') throw new Error('Enter some dice notation, e.g. 1d4+2.');

  // Tokenize: numbers, 'd' (case-insensitive), kh/kl (case-insensitive), +, -
  const tokens = [];
  const re = /(\d+|[dD]|[kK][hHlL]|[+-])/g;
  let lastEnd = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m.index !== lastEnd) {
      throw new Error(`Didn't understand "${text.slice(lastEnd, m.index)}" in the notation.`);
    }
    tokens.push(m[0]);
    lastEnd = re.lastIndex;
  }
  if (lastEnd !== text.length) {
    throw new Error(`Didn't understand "${text.slice(lastEnd)}" in the notation.`);
  }
  if (tokens.length === 0) throw new Error('Enter some dice notation, e.g. 1d4+2.');

  const terms = [];
  let i = 0;
  let sign = 1; // sign for the upcoming term; expression may not start with an operator

  while (i < tokens.length) {
    // Read an optional sign between terms (allowed after the first term).
    if (tokens[i] === '+' || tokens[i] === '-') {
      if (terms.length === 0) {
        throw new Error('Notation should start with a number of dice, e.g. 1d4.');
      }
      sign = tokens[i] === '-' ? -1 : 1;
      i++;
    }

    const start = i;
    if (tokens[i] === 'd' || tokens[i] === 'D') {
      // "dN" with implicit count of 1, optional kh/kl modifier
      i++;
      if (i >= tokens.length || !isNumber(tokens[i])) {
        throw new Error('"d" needs a number of sides, e.g. d20.');
      }
      const sides = toInt(tokens[i]);
      if (sides < 2) throw new Error('Dice need at least 2 sides.');
      if (sides > MAX_SIDES) throw new Error(`Dice can have at most ${MAX_SIDES} sides.`);
      i++;
      const [keep, next] = parseKeep(tokens, i, 1, sides);
      terms.push({ type: 'dice', sign, count: 1, sides, ...keep });
      i = next;
    } else if (isNumber(tokens[i])) {
      const n = toInt(tokens[i]);
      i++;
      if (i < tokens.length && (tokens[i] === 'd' || tokens[i] === 'D')) {
        // "NdM"
        i++;
        if (i >= tokens.length || !isNumber(tokens[i])) {
          throw new Error('"d" needs a number of sides, e.g. 1d4.');
        }
        const sides = toInt(tokens[i]);
        if (n < 1) throw new Error('Roll at least one die.');
        if (n > MAX_DICE) throw new Error(`Roll at most ${MAX_DICE} dice of each kind.`);
        if (sides < 2) throw new Error('Dice need at least 2 sides.');
        if (sides > MAX_SIDES) throw new Error(`Dice can have at most ${MAX_SIDES} sides.`);
        i++;
        const [keep, next] = parseKeep(tokens, i, n, sides);
        terms.push({ type: 'dice', sign, count: n, sides, ...keep });
        i = next;
      } else {
        // A plain constant term; check it wasn't followed by junk.
        terms.push({ type: 'const', sign, value: n });
      }
    } else {
      throw new Error(`Didn't understand the notation near "${tokens.slice(start).join('')}".`);
    }

    // After a term, the next token (if any) must be + or -; the loop's next
    // iteration handles it, but catch a missing operator explicitly.
    if (i < tokens.length && tokens[i] !== '+' && tokens[i] !== '-') {
      throw new Error(`Expected + or - before "${tokens[i]}".`);
    }
    sign = 1;
  }

  if (terms.length === 0) throw new Error('Enter some dice notation, e.g. 1d4+2.');
  return { terms };
}

function isNumber(tok) { return /^\d+$/.test(tok); }

/**
 * Rewrite an expression so its d20 rolls are made with advantage (or
 * disadvantage): every d20 term becomes 2d20kh1 (2d20kl1). Other dice are
 * untouched — advantage applies only to d20s, per the 5e rule. Terms already
 * carrying a keep modifier are left alone: if the sheet says 2d20kh1, it
 * already says what it wants.
 * @param {{ terms: Array }} expr parsed expression
 * @param {'kh'|'kl'} keep 'kh' for advantage, 'kl' for disadvantage
 * @returns {{ terms: Array }} new parsed expression (original not mutated)
 */
export function withD20Advantage(expr, keep) {
  const clone = { terms: expr.terms.map((t) => ({ ...t })) };
  for (const term of clone.terms) {
    if (term.type === 'dice' && term.sides === 20 && !term.keepHighest && !term.keepLowest) {
      term.count = 2;
      if (keep === 'kh') term.keepHighest = 1;
      else term.keepLowest = 1;
    }
  }
  return clone;
}

/**
 * Rewrite an expression for a critical hit: double the dice count of every
 * dice term, leave constants (modifiers) as they are — the 5e crit rule.
 * Keep modifiers ride along on the doubled count (4d6kh3 crits as 8d6kh3 —
 * 5e says keep the keep, but that is exactly what the sheet wanted there).
 * @param {{ terms: Array }} expr parsed expression
 * @returns {{ terms: Array }} new parsed expression (original not mutated)
 */
export function withCritical(expr) {
  const clone = { terms: expr.terms.map((t) => ({ ...t })) };
  for (const term of clone.terms) {
    if (term.type === 'dice') term.count = Math.min(term.count * 2, MAX_DICE);
  }
  return clone;
}

function toInt(tok) { return parseInt(tok, 10); }

/**
 * Parse an optional "kh N" / "kl N" modifier starting at token index i
 * (right after the sides number). Returns the keep spec (empty object when
 * absent) and the index of the first unconsumed token.
 * @param {string[]} tokens
 * @param {number} i
 * @param {number} count dice in the group
 * @param {number} sides
 * @returns [{ keepHighest?: number, keepLowest?: number }, number]
 */
function parseKeep(tokens, i, count, sides) {
  if (i >= tokens.length || !/^[kK][hHlL]$/.test(tokens[i])) return [{}, i];
  const isHighest = /[hH]/.test(tokens[i]);
  i++;
  if (i >= tokens.length || !isNumber(tokens[i])) {
    throw new Error(isHighest ? '"kh" needs a count, e.g. 2d20kh1.' : '"kl" needs a count, e.g. 2d20kl1.');
  }
  const keep = toInt(tokens[i]);
  i++;
  if (keep < 1) throw new Error('Keep at least one die, e.g. 2d20kh1.');
  if (keep >= count) {
    // Keeping everything is a no-op; tolerate it but don't store it.
    return [{}, i];
  }
  return [isHighest ? { keepHighest: keep } : { keepLowest: keep }, i];
}

/**
 * Roll one die with the given number of sides.
 * @param {number} sides
 * @returns {number}
 */
export function rollDie(sides) {
  return 1 + Math.floor(Math.random() * sides);
}

/**
 * Decide which dice in a group are kept given a keep modifier. Returns a
 * boolean array parallel to values: true = kept, false = dropped.
 * @param {number[]} values rolled dice
 * @param {{ keepHighest?: number, keepLowest?: number }} term
 * @returns {boolean[]}
 */
export function keptFlags(values, term) {
  const keep = term.keepHighest ?? term.keepLowest;
  if (keep === undefined) return values.map(() => true);
  const byHighest = term.keepHighest !== undefined;
  // Indices ordered kept-first: highest-first for kh, lowest-first for kl.
  const order = values
    .map((v, idx) => [v, idx])
    .sort((a, b) => (byHighest ? b[0] - a[0] : a[0] - b[0]));
  const flags = values.map(() => false);
  for (let k = 0; k < keep; k++) flags[order[k][1]] = true;
  return flags;
}

/**
 * Roll a parsed expression: each dice term rolls its own dice. Dice dropped
 * by a keep modifier are still rolled and reported (flagged kept: false)
 * but do not count toward the total.
 * @param {{ terms: Array }} expr
 * @returns {{ total: number, rolls: Array<{ sign: 1|-1, sides: number, values: number[], kept: boolean[] }> }}
 */
export function roll(expr) {
  let total = 0;
  const rolls = [];
  for (const term of expr.terms) {
    if (term.type === 'const') {
      total += term.sign * term.value;
    } else {
      const values = [];
      for (let k = 0; k < term.count; k++) values.push(rollDie(term.sides));
      const kept = keptFlags(values, term);
      for (let k = 0; k < values.length; k++) {
        if (kept[k]) total += term.sign * values[k];
      }
      rolls.push({ sign: term.sign, sides: term.sides, values, kept });
    }
  }
  return { total, rolls };
}

/**
 * Convenience: parse and roll in one step.
 * @param {string} notation
 */
export function rollNotation(notation) {
  return roll(parse(notation));
}
