// Template/phrasing-stem validation groups; never merge broad domain keywords.

const FOCUSED_FAMILIES = [
  { name: 'law-load-bearing', pattern: /load[ -]bearing/iu },
  {
    name: 'body-heart-race',
    pattern:
      /\bheart\s+(?:hammer(?:ed|ing|s)?|rac(?:ed|es|ing)|pound(?:ed|ing|s)?|thud(?:ded|ing|s)?|skip(?:ped|ping|s)?|slam(?:med|ming|s)?|stutter(?:ed|ing|s)?)\b|\bheart\s+(?:is|was)\s+(?:hammering|pounding|racing|thudding|skipping|slamming|stuttering)\b/iu,
  },
  {
    name: 'body-breath-hitch',
    pattern: /\bbreath\s+(?:hitched|hitches|hitching|caught|catches|catching|catch)\b/iu,
  },
  { name: 'meta-worst-part', pattern: /worst part/iu },
  { name: 'meta-testament', pattern: /testament to/iu },
]

const SLOT_TOKEN = /\{([^}]+)\}/gu
const TRAILING_TENSE = /_(?:PAST|PRES)$/u
const WORD_SPLIT = /[^a-z'{}]+/u
const IES_OR_IED = /ies$|ied$/u
const SIBILANT_ES = /(?:[sxz]|ch|sh)es$/u
const ED_ENDING = /ed$/u
const TRAILING_S = /s$/u
const DOUBLE_S = /ss$/u
const DOUBLE_CONSONANT = /([bdgmnprt])\1$/u

const IRREGULAR_STEMS = {
  am: 'be',
  are: 'be',
  be: 'be',
  been: 'be',
  being: 'be',
  is: 'be',
  was: 'be',
  were: 'be',
  had: 'have',
  has: 'have',
  have: 'have',
  having: 'have',
  did: 'do',
  do: 'do',
  does: 'do',
  done: 'do',
  came: 'come',
  come: 'come',
  comes: 'come',
  gone: 'go',
  goes: 'go',
  went: 'go',
  stand: 'stand',
  stands: 'stand',
  stood: 'stand',
  made: 'make',
  make: 'make',
  makes: 'make',
  taken: 'take',
  takes: 'take',
  took: 'take',
  keep: 'keep',
  keeps: 'keep',
  kept: 'keep',
  bring: 'bring',
  brings: 'bring',
  brought: 'bring',
  sat: 'sit',
  sits: 'sit',
  hung: 'hang',
  hangs: 'hang',
  froze: 'freeze',
  freezes: 'freeze',
  frozen: 'freeze',
  fell: 'fall',
  falls: 'fall',
  ran: 'run',
  runs: 'run',
  said: 'say',
  says: 'say',
  held: 'hold',
  holds: 'hold',
  told: 'tell',
  tells: 'tell',
  felt: 'feel',
  feels: 'feel',
  thought: 'think',
  thinks: 'think',
  caught: 'catch',
  catches: 'catch',
  woke: 'wake',
  wakes: 'wake',
  shook: 'shake',
  shakes: 'shake',
  spoke: 'speak',
  speaks: 'speak',
  drove: 'drive',
  drives: 'drive',
  wore: 'wear',
  wears: 'wear',
  tore: 'tear',
  tears: 'tear',
  rose: 'rise',
  rises: 'rise',
  lay: 'lie',
  lies: 'lie',
  found: 'find',
  finds: 'find',
  lost: 'lose',
  loses: 'lose',
  left: 'leave',
  leaves: 'leave',
  met: 'meet',
  meets: 'meet',
  paid: 'pay',
  pays: 'pay',
  saw: 'see',
  sees: 'see',
  knew: 'know',
  knows: 'know',
  grew: 'grow',
  grows: 'grow',
  drew: 'draw',
  draws: 'draw',
  threw: 'throw',
  throws: 'throw',
  flew: 'fly',
  flies: 'fly',
  blew: 'blow',
  blows: 'blow',
  hid: 'hide',
  hides: 'hide',
  bit: 'bite',
  bites: 'bite',
  led: 'lead',
  leads: 'lead',
  sent: 'send',
  sends: 'send',
  spent: 'spend',
  spends: 'spend',
  built: 'build',
  builds: 'build',
  bent: 'bend',
  bends: 'bend',
  can: 'can',
  could: 'can',
}

/**
 * Canonicalize one word's tense/person inflection for phrasing-stem comparison.
 * @param {string} word
 * @returns {string}
 */
function stemWord(word) {
  const raw = word.replaceAll('’', "'")
  if (Object.hasOwn(IRREGULAR_STEMS, raw)) return IRREGULAR_STEMS[raw]
  let stem = raw
  if (IES_OR_IED.test(stem)) stem = `${stem.slice(0, -3)}y`
  else if (SIBILANT_ES.test(stem)) stem = stem.slice(0, -2)
  else if (ED_ENDING.test(stem)) stem = stem.slice(0, -2)
  else if (TRAILING_S.test(stem) && !DOUBLE_S.test(stem) && stem.length > 3)
    stem = stem.slice(0, -1)
  return stem.replace(DOUBLE_CONSONANT, '$1')
}

/**
 * Lowercase template wording with slot names and inflections normalized.
 * @param {string} text
 * @returns {string}
 */
function templateStem(text) {
  const marked = text
    .toLowerCase()
    .replaceAll('’', "'")
    .replace(SLOT_TOKEN, (_, name) => {
      const slot = name.replace(TRAILING_TENSE, '')
      return ` {${slot}} `
    })
  return marked
    .split(WORD_SPLIT)
    .filter(Boolean)
    .map((part) => (part.startsWith('{') ? part : stemWord(part)))
    .join(' ')
}

/**
 * Distinct non-slot words of a canonical template stem.
 * @param {string} stem
 * @returns {Set<string>}
 */
function stemTokens(stem) {
  return new Set(stem.split(' ').filter((token) => token.length > 2 && !token.startsWith('{')))
}

/**
 * Dice similarity of two template token sets.
 * @param {ReadonlySet<string>} a
 * @param {ReadonlySet<string>} b
 * @returns {number}
 */
function diceSimilarity(a, b) {
  if (a.size === 0 || b.size === 0) return 0
  let shared = 0
  for (const token of a) if (b.has(token)) shared++
  return (2 * shared) / (a.size + b.size)
}

/**
 * Group templates and hand-authored lines by phrasing stem, pairing tense and near-duplicate variants
 * without collapsing unrelated sentences that share a domain keyword.
 * @param {readonly string[]} lines
 * @param {string} prefix
 * @param {boolean} useTropeFamilies
 * @returns {string[]}
 */
function groupTemplateLines(lines, prefix, useTropeFamilies) {
  const stems = lines.map(templateStem)
  const tokens = stems.map(stemTokens)
  const parent = lines.map((_, idx) => idx)
  /**
   * @param {number} idx
   * @returns {number}
   */
  function findRoot(idx) {
    const root = parent[idx] === idx ? idx : findRoot(parent[idx])
    parent[idx] = root
    return root
  }
  /**
   * @param {number} left
   * @param {number} right
   */
  function union(left, right) {
    const a = findRoot(left)
    const b = findRoot(right)
    if (a !== b) parent[b] = a
  }
  for (let i = 0; i < lines.length; i++) {
    for (let j = i + 1; j < lines.length; j++) {
      if (stems[i] === stems[j] || diceSimilarity(tokens[i], tokens[j]) >= 0.72) union(i, j)
    }
  }
  return lines.map((text, idx) => {
    const base = `tpl-${prefix}-${findRoot(idx)}`
    return useTropeFamilies ? tropeGroup(text, base) : base
  })
}

/**
 * Focused phrase families shared across generators and corpora; fallback stays local.
 * @param {string} text
 * @param {string} fallback
 * @returns {string}
 */
function tropeGroup(text, fallback) {
  for (const { name, pattern } of FOCUSED_FAMILIES) {
    if (pattern.test(text)) return `trope-${name}`
  }
  return fallback
}

export { groupTemplateLines, tropeGroup }
