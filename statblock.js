// Stat block / character sheet text → quick roll suggestions.
//
// Pure text analysis, no DOM: extractQuickRolls(text) scans for the patterns
// that carry dice in D&D-style stat blocks:
//   - Action headers: a short capitalized sentence fragment ("Longsword.",
//     "Fire Breath (Recharge 5-6).") names the rolls that follow it.
//   - To-hit lines: "+8 to hit" becomes a d20 roll: 1d20+8.
//   - Damage dice with an attached modifier: "13 (2d8 + 4)" → 2d8+4.
//   - Damage types near a die name follow-up rolls: "Longsword (fire)".
//   - Compact sheet lines: "Longsword +8 to hit, 1d8+4 slashing damage".
//
// The heuristics are deliberately conservative: a sentence starting with a
// generic word (melee, hit, each...) never becomes a name; the last action
// header does.

const DAMAGE_TYPES = [
  'slashing', 'piercing', 'bludgeoning', 'fire', 'cold', 'acid',
  'lightning', 'poison', 'necrotic', 'radiant', 'thunder', 'force', 'psychic',
];

const SKIP_WORDS = new Set([
  'melee', 'ranged', 'weapon', 'attack', 'attacks', 'hit', 'hits',
  'each', 'every', 'any', 'all', 'the', 'a', 'an', 'and', 'or', 'plus',
  'on', 'in', 'that', 'must', 'make', 'makes', 'takes', 'taking',
  'damage', 'save', 'saving', 'throw', 'failed', 'success', 'spell',
  'spellcasting', 'dc', 'recharge', 'reach', 'ft', 'feet',
  'target', 'targets', 'creature', 'creatures', 'area', 'cone', 'line',
  'cube', 'sphere', 'radius', 'one', 'two', 'three',
]);

const MAX_NAME = 24;

/**
 * Extract suggested quick rolls from stat block text.
 * @param {string} text
 * @returns {Array<{ name: string, notation: string }>} in text order
 */
export function extractQuickRolls(text) {
  const out = [];
  const seenPairs = new Set(); // "name::notation"
  const usedLabels = new Set(); // label alone, to keep labels unique
  let header = null;

  const paragraphs = String(text ?? '').split(/\n+/);
  for (const para of paragraphs) {
    const sentences = para
      .split(/(?<=[.!?;])\s+/)
      .map((s) => s.trim())
      .filter(Boolean);

    for (const sentence of sentences) {
      const rolls = collectRolls(sentence);
      if (rolls.length === 0) {
        const h = headerCandidate(sentence);
        if (h) header = h;
        continue;
      }

      const base = leadingName(sentence) || header;
      let diceIdx = 0;

      for (const r of rolls) {
        let label;
        if (r.kind === 'tohit') {
          label = base ? `${base} to hit` : 'Attack roll';
        } else if (diceIdx === 0) {
          label = base || (r.type ? `${capitalize(r.type)} damage` : r.notation);
          diceIdx++;
        } else {
          label = base
            ? (r.type ? `${base} (${r.type})` : `${base} ${diceIdx + 1}`)
            : (r.type ? `${capitalize(r.type)} damage ${diceIdx + 1}` : `${r.notation} ${diceIdx + 1}`);
          diceIdx++;
        }

        const pairKey = `${label}::${r.notation}`;
        if (seenPairs.has(pairKey)) continue;
        seenPairs.add(pairKey);

        // Keep labels unique even when the heuristic repeats one.
        let unique = label;
        let n = 2;
        while (usedLabels.has(unique)) unique = `${label} ${n++}`;
        usedLabels.add(unique);

        out.push({ name: truncate(unique), notation: r.notation });
      }
    }
  }
  return out;
}

/** All rolls mentioned in one sentence, ordered by position. */
function collectRolls(sentence) {
  const rolls = [];

  for (const m of sentence.matchAll(/([+-])\s*(\d+)\s+to\s+hit/gi)) {
    rolls.push({ kind: 'tohit', notation: `1d20${m[1]}${m[2]}`, pos: m.index });
  }

  const diceRe = /(\d*)\s*d\s*(\d+)(?:(?:\s*)(kh|kl)(?:\s*)(\d+))?/gi;
  let m;
  while ((m = diceRe.exec(sentence)) !== null) {
    const count = m[1] ? parseInt(m[1], 10) : 1;
    const sides = parseInt(m[2], 10);
    if (sides < 2) continue;
    const keep = m[3] ? `${m[3]}${m[4]}` : '';

    const after = sentence.slice(m.index + m[0].length);
    let notation = `${count}d${sides}${keep}`;
    // Attach a modifier only when it directly follows the dice and is not
    // itself another die ("1d10+1d6" is two dice, not 1d10+1 plus 1d6).
    const mod = after.match(/^\s*([+-])\s*(\d+)/);
    if (mod && !/^\s*d\s*\d/i.test(after.slice(mod[0].length))) {
      notation += `${mod[1]}${mod[2]}`;
    }

    const typeM = after
      .slice(0, 60)
      .match(new RegExp(`\\b(${DAMAGE_TYPES.join('|')})\\b`, 'i'));
    rolls.push({
      kind: 'dice',
      notation,
      pos: m.index,
      type: typeM ? typeM[1].toLowerCase() : null,
    });
  }

  rolls.sort((a, b) => a.pos - b.pos);
  return rolls;
}

/**
 * A short, capitalized, digit-free sentence names the action that follows:
 * "Longsword." or "Fire Breath (Recharge 5-6)."
 */
function headerCandidate(sentence) {
  const stripped = sentence.replace(/\(.*?\)/g, ' ').trim();
  if (/\d/.test(stripped)) return null;
  const words = cleanWords(stripped);
  if (words.length === 0 || words.length > 5) return null;
  if (!/^[A-Z]/.test(words[0])) return null;
  if (SKIP_WORDS.has(words[0].toLowerCase())) return null;
  return words.join(' ');
}

/**
 * Leading capitalized words of a sentence, before any roll-ish token:
 * "Longsword +8 to hit..." → "Longsword".
 */
function leadingName(sentence) {
  const nameWords = [];
  for (const raw of sentence.split(/\s+/)) {
    const w = raw.replace(/^[^A-Za-z']+|[^A-Za-z']+$/g, '');
    if (!w) break;
    if (/\d/.test(raw)) break;
    const lower = w.toLowerCase();
    if (SKIP_WORDS.has(lower) || DAMAGE_TYPES.includes(lower)) break;
    nameWords.push(w);
    if (nameWords.length >= 3) break;
  }
  if (nameWords.length === 0) return null;
  if (!/^[A-Z]/.test(nameWords[0])) return null;
  return nameWords.join(' ');
}

function cleanWords(text) {
  return text
    .split(/\s+/)
    .map((w) => w.replace(/^[^A-Za-z']+|[^A-Za-z']+$/g, ''))
    .filter(Boolean);
}

function capitalize(word) {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

function truncate(name) {
  const clean = String(name).replace(/[:,]/g, ' ').replace(/\s+/g, ' ').trim();
  return clean.length > MAX_NAME ? clean.slice(0, MAX_NAME).trim() : clean;
}
