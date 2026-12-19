// D&D Beyond stat block -> Homebrewery v3 markdown.
//
// D&D Beyond's copied text is regular: name, type line, "Label value" property
// lines, the six ability scores as alternating lines (STR / 16 (+3) / DEX ...),
// then section headers (Traits, Actions, ...) over "Name. text" paragraphs.
// This reshapes that into a {{monster,frame}} block like Homebrewery's own
// monster snippet. Pure string processing: no DOM, tested under Node.

const ABILITIES = ['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA'];

// Property lines in the first group sit above the ability table.
const CORE_PROPS = ['Armor Class', 'Hit Points', 'Speed', 'Initiative'];
const OTHER_PROPS = [
  'Saving Throws', 'Skills',
  'Damage Vulnerabilities', 'Damage Resistances', 'Damage Immunities',
  'Condition Immunities', 'Vulnerabilities', 'Resistances', 'Immunities',
  'Gear', 'Senses', 'Languages', 'Challenge', 'Proficiency Bonus',
];
const SECTIONS = [
  'Traits', 'Actions', 'Bonus Actions', 'Reactions',
  'Legendary Actions', 'Mythic Actions', 'Lair Actions',
];

// Longest first so "Damage Resistances" never loses to "Resistances".
const PROP_RE = new RegExp(
  `^(${[...CORE_PROPS, ...OTHER_PROPS].sort((a, b) => b.length - a.length).join('|')})\\s+(\\S.*)$`,
  'i',
);
const CR_RE = /^CR\s+(\S.*)$/i; // 2024-style "CR 1 (XP 200; PB +2)"
const ABILITY_INLINE_RE = new RegExp(`^(${ABILITIES.join('|')})\\s+(\\d+.*)$`, 'i');
const ABILITY_VALUE_RE = /^\d+\s*(\(\s*[+-]?\d+\s*\))?/;
// "Bite (Recharge 5-6). The goblin ..." -> name, rest. Names are short and
// have no colon, which keeps ordinary sentences from being read as names.
const ENTRY_RE = /^([A-Z0-9][^.:]{0,70}?)\.\s+(\S.*)$/;

/** Lower-case the first letter of each comma item: "Climb 20 ft." -> "climb 20 ft." */
function lowerItems(value) {
  return value
    .split(',')
    .map((s) => s.trim())
    .map((s) => (s ? s[0].toLowerCase() + s.slice(1) : s))
    .join(', ');
}

function canonical(list, line) {
  return list.find((s) => s.toLowerCase() === line.toLowerCase());
}

/** Italicize the attack and hit labels the way the printed books do. */
function markAttacks(text) {
  return text
    .replace(/\b(?:Melee or Ranged|Melee|Ranged)(?: Weapon| Spell)? Attack(?: Roll)?:/g, '*$&*')
    .replace(/(?<![*\w])(Hit or Miss|Hit|Miss):/g, '*$1:*');
}

function sentenceCase(typeLine) {
  const s = typeLine.trim().toLowerCase();
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

/**
 * Is this plausibly a D&D Beyond stat block? (Has AC and HP lines.)
 */
export function looksLikeDndBeyond(text) {
  const lines = String(text ?? '').split('\n').map((l) => l.trim());
  const has = (label) => lines.some((l) => new RegExp(`^${label}\\s+\\S`, 'i').test(l));
  return has('Armor Class') && has('Hit Points');
}

/**
 * Convert pasted D&D Beyond stat block text to Homebrewery v3 markdown.
 * @param {string} text
 * @returns {string|null} markdown, or null when the text is not a stat block
 */
export function convertDndBeyond(text) {
  if (!looksLikeDndBeyond(text)) return null;

  const lines = String(text)
    .replace(/\r/g, '')
    .replace(/\u2212(?=\d)/g, '-') // typographic minus in "(−1)"
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const name = lines[0];
  let i = 1;
  let typeLine = '';
  if (i < lines.length && !PROP_RE.test(lines[i]) && !canonical(SECTIONS, lines[i])) {
    typeLine = sentenceCase(lines[i]);
    i++;
  }

  const scores = {};
  const saves = {}; // ability -> save bonus, from "Saving Throws"; MOD default
  const core = [];
  const other = [];
  const items = []; // { kind: 'header'|'entry'|'text', ... } in order
  let inBody = false; // true once the first section header or entry is seen

  for (; i < lines.length; i++) {
    const line = lines[i];

    const ability = ABILITIES.find((a) => a === line.toUpperCase());
    if (!inBody && ability && i + 1 < lines.length && ABILITY_VALUE_RE.test(lines[i + 1])) {
      scores[ability] = lines[++i].replace(/\s+/g, ' ');
      continue;
    }
    const inline = !inBody && line.match(ABILITY_INLINE_RE);
    if (inline) {
      scores[inline[1].toUpperCase()] = inline[2].replace(/\s+/g, ' ');
      continue;
    }

    const section = canonical(SECTIONS, line.replace(/:$/, ''));
    if (section) {
      inBody = true;
      if (section !== 'Traits') items.push({ kind: 'header', title: section });
      continue;
    }

    if (!inBody) {
      const prop = line.match(PROP_RE);
      const cr = !prop && line.match(CR_RE);
      if (prop || cr) {
        const label = cr ? 'Challenge' : canonical([...CORE_PROPS, ...OTHER_PROPS], prop[1]);
        let value = (cr ? cr[1] : prop[2]).trim();
        if (label === 'Speed' || label === 'Senses') value = lowerItems(value);
        if (label === 'Saving Throws') {
          // "Saving Throws DEX +10, INT +9" -> save overrides for the table.
          for (const m of value.matchAll(/\b(STR|DEX|CON|INT|WIS|CHA)\s+([+-]\d+)/gi)) {
            saves[m[1].toUpperCase()] = m[2];
          }
        }
        const out = `**${label}** :: ${value}`;
        (CORE_PROPS.includes(label) ? core : other).push(out);
        continue;
      }
    }

    inBody = true;
    const entry = line.match(ENTRY_RE);
    if (entry && entry[1].trim().split(/\s+/).length <= 8) {
      items.push({ kind: 'entry', text: `***${entry[1].trim()}.*** ${markAttacks(entry[2])}` });
    } else {
      items.push({ kind: 'text', text: markAttacks(line) });
    }
  }

  // The 2024 stat-block ability table: three abilities per row, each with its
  // bare score, ability MOD and SAVE. The MM2024 theme styles exactly this
  // shape (its nth-of-type rules key on the 12-column rows). MOD is derived
  // from the score — the old "14 (+2)" paren modifier is redundant now that
  // MOD has its own column. SAVE defaults to the MOD and is overridden by
  // the monster's listed "Saving Throws" (only proficient saves appear there).
  const modOf = (score) => {
    const n = parseInt(score, 10);
    return (n >= 10 ? '+' : '') + Math.floor((n - 10) / 2);
  };
  const saveOf = (ability) => saves[ability] ?? modOf(scores[ability]);
  const bare = (score) => parseInt(score, 10);

  const [S1, S2, S3] = ['STR', 'DEX', 'CON'];
  const [S4, S5, S6] = ['INT', 'WIS', 'CHA'];
  const short = (a) => a[0] + a[1] + a[2];
  const table = ABILITIES.every((a) => scores[a])
    ? [
        '| | |MOD|SAVE| | |MOD|SAVE| | |MOD|SAVE|',
        '|:--|:-:|:---:|:----:|:--|:-:|:---:|:----:|:--|:-:|:---:|:----:|',
        `|${short(S1)}|${bare(scores[S1])}|${modOf(scores[S1])}|${saveOf(S1)}` +
          `|${short(S2)}|${bare(scores[S2])}|${modOf(scores[S2])}|${saveOf(S2)}` +
          `|${short(S3)}|${bare(scores[S3])}|${modOf(scores[S3])}|${saveOf(S3)}|`,
        `|${short(S4)}|${bare(scores[S4])}|${modOf(scores[S4])}|${saveOf(S4)}` +
          `|${short(S5)}|${bare(scores[S5])}|${modOf(scores[S5])}|${saveOf(S5)}` +
          `|${short(S6)}|${bare(scores[S6])}|${modOf(scores[S6])}|${saveOf(S6)}|`,
      ]
    : [];

  const body = [];
  let prev = null;
  for (const item of items) {
    if (item.kind === 'header') body.push(`### ${item.title}`);
    else {
      // Homebrewery's lone ":" is the blank spacer between abilities.
      if (prev && prev.kind !== 'header' && item.kind === 'entry') body.push(':');
      body.push(item.text);
    }
    prev = item;
  }

  const out = ['{{monster,frame', `## ${name}`];
  if (typeLine) out.push(`*${typeLine}*`);
  // The stat block proper — name through the ability table — fills the left
  // column; everything else (stat lines like Skills/Senses/CR, then the
  // trait/action sections) moves to a column to the right via \column,
  // the 2024 spread layout: stat block left, the rest beside it.
  for (const group of [core, table]) {
    if (group.length) out.push('___', ...group);
  }
  if (other.length || body.length) {
    out.push('\\column');
    for (const group of [other, body]) {
      if (group.length) out.push('___', ...group);
    }
  }
  out.push('}}');
  // The renderer styles every stat block in the 2024 (5.5e) look; note it
  // in the markdown so anyone pasting this into Homebrewery proper knows
  // the intended presentation. Homebrewery comment syntax survives render.
  return `<!-- stat block: 2024 (5.5e) style -->\n` + out.join('\n');
}
