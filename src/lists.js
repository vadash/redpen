// @ts-strict

const FLAG_CHAR = /[a-z]/iu
// Clerical pack: ledger, filing and bookkeeping entries.
// Existing entries redistributed 2026-12-11; new-entry sourcing in later slice.
/** @type {string[]} */
const CLERICAL_PLAIN_WORDS = [
  'invoice',
  'invoices',
  'banked',
  'banking',
  'account',
  'accounts',
  'accounting',
  'audit',
  'audits',
  'ledger',
  'ledgers',
  'filing',
  'filed',
  'economy',
  'economic',
  'currency',
  'financing',
  'finance',
  'financial',
  'transaction',
  'transactions',
  'protocol',
  'protocols',
  'procedure',
  'procedures',
  'compliance',
  'debt',
  'debts',
  'payment',
  'payments',
  'subscription',
  'unprofessional',
  'reportable',
  'inspection',
  'inspector',
  'appraisal',
  'assessment',
  'evaluation',
  'quarterly',
  'fiscal',
  'revenue',
  'asset',
  'liability',
  'equity',
  'collateral',
  'escrow',
  'logged',
  'noted',
  'noted down',
  'the ledger',
  'the math',
  'verbatim',
  'tally',
  'on the books',
  'off the books',
  'paper trail',
  'audit trail',
  'for the minutes',
  'itemized',
  'arithmetic',
  'rubric',
  'mental ledger',
  'bill',
  'bills',
  'billing',
  'billed',
  'fee',
  'fees',
  'receipt',
  'itinerary',
  'receipts',
  'tax',
  'taxed',
  'taxes',
  'bank',
  'deposit',
  'deposits',
  'owed',
  'owes',
  'balance',
  'budget',
  'retail',
  'professional',
]
/** @type {string[]} */
const CLERICAL_PATTERNS = [
  String.raw`/\bthat\s+goes\s+in\s+my\s+ledger\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bit['‘’]s\s+arithmetic\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bmental\s+note\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\badded\s+(?:it|that)\s+to\s+(?:my|the)\s+ledger\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\btak(?:e|es|ing)\s+notes\b[^.!?\n…\u0022”»]*/iu`,
]

// Legal pack: courtroom and statutory entries. Bare `conditions` stays
// out because the lemma pass reached `medical condition`; the compound
// `terms and conditions` stays.
// Existing entries redistributed 2026-12-11; new-entry sourcing in later slice.
/** @type {string[]} */
const LEGAL_PLAIN_WORDS = [
  'law',
  'legal',
  'legally',
  'ruling',
  'contract',
  'contracts',
  'binding',
  'clause',
  'clauses',
  'statute',
  'statutes',
  'judge',
  'judges',
  'lawyer',
  'lawyers',
  'attorney',
  'precedent',
  'appeal',
  'appeals',
  'policy',
  'jurisdiction',
  'constitutional',
  'lease',
  'fined',
  'penalty',
  'permit',
  'regulation',
  'regulations',
  'evidence',
  'witness',
  'testimony',
  'verdict',
  'verdicts',
  'dispute',
  'misconduct',
  'malpractice',
  'forensic',
  'notarized',
  'arbitration',
  'indemnity',
  'waiver',
  'disclaimer',
  'statutory',
  'municipal',
  'federal',
  'felony',
  'misdemeanor',
  'prosecution',
  'defendant',
  'plaintiff',
  'tribunal',
  'hearing',
  'docket',
  'subpoena',
  'bail',
  'parole',
  'probation',
  'for the record',
  'new rule',
  'new ruling',
  'infraction',
  'violation',
  'objection',
  'sustained',
  'overruled',
  'motion denied',
  'case closed',
  'rest my case',
  'fine print',
  'stipulation',
  'bylaw',
  'on the record',
  'off the record',
  'illegal',
  'illegally',
  'non-negotiable',
  'terms and conditions',
  'sued',
  'load-bearing',
  'load bearing',
  'court',
  'rule',
  'rules',
  'license',
  'proof',
  'terms',
  'claim',
  'claims',
  'canon',
]
/** @type {string[]} */
const LEGAL_PATTERNS = [
  String.raw`/\b[Ee]xhibit\s+[A-Z]\b(?![a-z])[^.!?\n…\u0022”»]*/u`,
  String.raw`/\bthere\s+are\s+(?:rules|laws)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bthat['‘’]s\s+the\s+law\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bthat['‘’]s\s+illegal\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bfor\s+future\s+reference\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bi\s+(?:just\s+made|(?:literally\s+)?(?:don['‘’]t|do\s+not)\s+make|do\s+make)\s+the\s+rules?\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:(?:new\s+)?rules?\s+(?:i|we)\s+just\s+(?:made|invented)|that['‘’]s\s+(?:a\s+)?new\s+rules?)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\b(?:i|we)\s+just\s+(?:made|invented)\s+(?:it|that)(?=\s*[.!?,;]["”»']?\s*(?:$|\n)|[.!?]["”»']?\s*$)/iu`,
  String.raw`/\b(?:in|into|going\s+in)\s+the\s+vault\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\brule\s+(?:number\s+)?(?:one|two|three|1|2|3)\b\s*[:.—][^.!?\n…\u0022”»]*/iu`,
]

// Counting pack: scorekeeping cadence entries. Bare `two times` and
// `four times` stay out because the `that's four times now` pattern
// covers the slop shape without deleting ordinary actions.
// Existing entries redistributed 2026-12-11; new-entry sourcing in later slice.
/** @type {string[]} */
const COUNTING_PLAIN_WORDS = ['keeping score', 'scoreboard']
/** @type {string[]} */
const COUNTING_PATTERNS = [
  String.raw`/\bthat['‘’]s\s+(?:one|two|three|four|five|\d+)\s+times?\s+now\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bstrike\s+(?:one|two|three)\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bpoint\s+(?:one|two|three)\s*[:.—-]/iu`,
  String.raw`/\bcount:\s*(?:one|two|three|four|five|six|seven|eight|nine|ten|\d+)\b[^.!?\n…\u0022”»]*/iu`,
  // `i counted` bundles the subject with its verb, so a plain entry would
  // delete the verb and strand the subject (`every penny ...` left behind).
  // Consuming the rest of the clause forces the whole-sentence decision.
  String.raw`/\bi\s+counted\b(?:\s*(?:—|:|,)?\s*(?:one|two|three|four|five|\d+)\b|\s+(?:every|all|them|down)\b|\s+the\s+(?:seconds|pennies)\b|\s*[,—:]|\s*(?=[.!?]))[^.!?\n…\u0022”»]*/iu`,
]

// Quips pack: contrastive one-liners.
// Existing entries redistributed 2026-12-11; new-entry sourcing in later slice.
/** @type {string[]} */
const QUIPS_PATTERNS = [
  String.raw`/\byou\s+can['‘’]t\s+just\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bmost\s+(?:people|men|women|guys|girls)\s+would\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\banyone\s+else\s+would\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\byou\s+don['‘’]t\s+get\s+to\b[^.!?\n…\u0022”»]*/iu`,
]

// Melodrama pack: triple-repeat exclamations.
// Existing entries redistributed 2026-12-11; new-entry sourcing in later slice.
/** @type {string[]} */
const MELODRAMA_PATTERNS = [
  String.raw`/\b(okay|wait|stop|no|please|fine)(?:,\s+|\s+-\s+|\s+)\1(?:,\s+|\s+-\s+|\s+)\1\b[.!?]?/iu`,
  String.raw`/\b(okay|wait|stop|no|please|fine)[.!]?\s+\1[.!]?\s+\1[.!]?(?=["”»]|\s|$)/iu`,
]

// Body pack: breath, jaw and knuckle tics.
// Existing entries redistributed 2026-12-11; new-entry sourcing in later slice.
/** @type {string[]} */
const BODY_PATTERNS = [
  String.raw`/\bbreath (?:hitches|hitched|hitching)\b/iu`,
  String.raw`/\bhitched breath\b/iu`,
  String.raw`/\bpupils (?:blown|blew|blow) wide\b/iu`,
  String.raw`/\b(?:muscle(?: in (?:his|her|their) jaw)?|jaw) (?:feathers|feathered|jumps|jumped|ticks|ticked|twitches|twitched|clenches|clenched|tightens|tightened|sets|set|locks|locked|worked|works|working)(?:\s+(?:once|twice))?\b/iu`,
  String.raw`/\bclenched jaw\b/iu`,
  String.raw`/\bwhite-knuckled\b/iu`,
  String.raw`/\bknuckles\s+(?:whiten|whitens|whitened|whitening)\b/iu`,
  String.raw`/\b(?:crescents|half-moons) into (?:his|her|their) palms\b/iu`,
  String.raw`/\bthroat (?:bobs|bobbed|bobbing|worked|works|working)(?:\s+(?:once|twice))?\b/iu`,
  String.raw`/\bAdam['‘’]s apple (?:bobs|bobbed|bobbing)\b/iu`,
  String.raw`/\b(?:let(?:s|ting)?|letting) out a breath (?:he|she|they|i|you) didn['‘’]t know (?:he|she|they|i|you) (?:was|were) holding\b[^.!?\n…\u0022”»]*/iu`,
  String.raw`/\bspine (?:straightens|straightened|stiffens|stiffened)\b/iu`,
]

// Erotica pack: romance vocabulary.
// Existing entries redistributed 2026-12-11; new-entry sourcing in later slice.
/** @type {string[]} */
const EROTICA_PLAIN_WORDS = [
  'ozone',
  'velvet',
  'furnace',
  'husky',
  'guttural',
  'molten',
  'ministrations',
  'wrecked',
  'sinewy',
  'feral',
  'unraveled',
  'shattered',
  'crescendo',
  'chord',
  'symphony',
  'ruined for anyone else',
  'bruising grip',
  'velvet-wrapped steel',
]

/**
 * End (exclusive) of the `/.../flags` entry starting at `at`: scan to the
 * closing `/` outside a character class, then past flag letters.
 * @param {string} text
 * @param {number} at
 * @returns {number}
 */
function regexEntryEnd(text, at) {
  let end = at + 1
  let inClass = false
  while (end < text.length) {
    const inner = text[end]
    if (inner === '\n' || inner === '\r') return end
    if (inner === '\\') end++
    else if (inner === '[') inClass = true
    else if (inner === ']') inClass = false
    else if (inner === '/' && !inClass) break
    end++
  }
  let flagsEnd = Math.min(end + 1, text.length)
  while (flagsEnd < text.length && FLAG_CHAR.test(text[flagsEnd])) flagsEnd++
  return flagsEnd
}

/** @type {string} */
const DEFAULT_WORDS = `${[...CLERICAL_PLAIN_WORDS, ...LEGAL_PLAIN_WORDS, ...COUNTING_PLAIN_WORDS, ...EROTICA_PLAIN_WORDS].join('|')}\n${[...CLERICAL_PATTERNS, ...LEGAL_PATTERNS, ...COUNTING_PATTERNS, ...QUIPS_PATTERNS, ...MELODRAMA_PATTERNS, ...BODY_PATTERNS].join('\n')}`

/** @type {string} */
const DEFAULT_OPAQUE =
  'style|script|svg|pre|code|details|summary|div|section|article|header|footer|nav|aside|main|table|thead|tbody|tfoot|tr|td|th|ul|ol|li|dl|dt|dd|form|input|select|option|textarea|button|label|scene_header|sola_hud|sola_board|sola_easel|sola_text|chatterbox|bond|fengine|thought_engine|heart|char_matrix|monitor|internal_states'

/**
 * Splits on newlines and `|`, except inside a `/.../flags` entry: regex
 * bodies may contain both. A `/` opens a regex only at the start of an
 * entry, so plain entries such as `and/or` stay intact.
 * @param {string | string[] | null | undefined} value
 * @returns {string[]}
 */
function splitList(value) {
  if (value === undefined || value === null) return []
  /** @type {Set<string>} */
  const seen = new Set()
  /** @type {string[]} */
  const found = []
  /** @param {string} entry */
  const push = (entry) => {
    if (!entry || seen.has(entry)) return
    seen.add(entry)
    found.push(entry)
  }
  if (Array.isArray(value)) {
    for (const item of value) push(item.trim())
    return found
  }
  const text = value
  let buffer = ''
  /** @param {string} [entry] */
  const flush = (entry) => {
    push((entry ?? buffer).trim())
    buffer = ''
  }
  for (let at = 0; at < text.length; ) {
    const char = text[at]
    if (char === '\n' || char === '|') {
      flush()
      at++
    } else if (char === '/' && !buffer.trim()) {
      const flagsEnd = regexEntryEnd(text, at)
      flush(text.slice(at, flagsEnd))
      at = flagsEnd
    } else {
      buffer += char
      at++
    }
  }
  flush()
  return found
}

const ENTRY_WRAPPER = /^\/(.*)\/([a-z]*)$/isu
// `/` is escaped too, so the fragment also survives inside a `/.../` entry.
const LITERAL_ESCAPE = /[.*+?^${}()|[\]\\/]/gu

/**
 * An entry wrapped in `/.../flags` is a regex as written; anything else is
 * a literal phrase. An entry that does not compile stays a literal phrase.
 * `global` is off for one-off `.test()` checks, where the `g` flag would
 * make `test` stateful through `lastIndex`.
 * @param {string} entry
 * @param {boolean} [global]
 * @returns {RegExp | null}
 */
function regexOf(entry, global = true) {
  const match = entry.match(ENTRY_WRAPPER)
  if (!match?.[1]) return null
  const flags = new Set(match[2].replace(/[gy]/gu, ''))
  if (global) flags.add('g')
  if (!flags.has('v')) flags.add('u')
  try {
    return new RegExp(match[1], [...flags].join(''))
  } catch {
    return null
  }
}

/**
 * Literal text as a regex fragment: metacharacters escaped, straight and
 * curly apostrophes folded into one class (model output uses typographic
 * apostrophes where the word lists use straight ones).
 * @param {string} text
 * @returns {string}
 */
function escapeLiteral(text) {
  return text.replace(LITERAL_ESCAPE, '\\$&').replace(/['‘’]/gu, "['‘’]")
}

/**
 * Built-in entries for the pack settings. The master switch
 * `useDefaultWords` disables every pack; each family pack defaults on
 * and leaves the pool only on an explicit `false`, so stored settings
 * keep the values they carry.
 * @param {{ useDefaultWords?: boolean, packClerical?: boolean, packLegal?: boolean, packCounting?: boolean, packQuips?: boolean, packMelodrama?: boolean, packBody?: boolean, packErotica?: boolean }} [settings]
 * @returns {string[]}
 */
function builtinWords(settings = {}) {
  if (settings.useDefaultWords === false) return []
  return [
    ...(settings.packClerical === false ? [] : [...CLERICAL_PLAIN_WORDS, ...CLERICAL_PATTERNS]),
    ...(settings.packLegal === false ? [] : [...LEGAL_PLAIN_WORDS, ...LEGAL_PATTERNS]),
    ...(settings.packCounting === false ? [] : [...COUNTING_PLAIN_WORDS, ...COUNTING_PATTERNS]),
    ...(settings.packQuips === false ? [] : QUIPS_PATTERNS),
    ...(settings.packMelodrama === false ? [] : MELODRAMA_PATTERNS),
    ...(settings.packBody === false ? [] : BODY_PATTERNS),
    ...(settings.packErotica === false ? [] : EROTICA_PLAIN_WORDS),
  ]
}

/**
 * Structural trope packs: `legal` (courtroom indictment) follows the
 * master switch and the legal pack; `body` (knuckles, goldfish) follows
 * the master switch and the body pack. An unset switch counts as on, to
 * match `builtinWords` before the DEFAULTS merge.
 * @param {{ useDefaultWords?: boolean, packLegal?: boolean, packBody?: boolean }} [settings]
 * @returns {{ legal: boolean, body: boolean }}
 */
function structuralPacks(settings = {}) {
  const master = settings.useDefaultWords !== false
  return {
    legal: master && settings.packLegal !== false,
    body: master && settings.packBody !== false,
  }
}

/**
 * Effective opaque tags for a settings object. An explicit `opaqueTags`
 * (direct API callers and tests) wins verbatim; otherwise the shipped
 * default pack (when `useDefaultOpaqueTags` is on; absent counts as on)
 * plus `customOpaqueTags`. Stored settings migrate their legacy
 * `opaqueTags` wall into the two fields (see ui-helpers), so newly
 * shipped defaults reach existing installs without a stale saved list.
 * @param {{ opaqueTags?: string | string[], useDefaultOpaqueTags?: boolean, customOpaqueTags?: string | string[] }} [settings]
 * @returns {string[]}
 */
function effectiveOpaqueTags(settings = {}) {
  if (settings.opaqueTags !== undefined) return splitList(settings.opaqueTags)
  return [
    ...(settings.useDefaultOpaqueTags === false ? [] : splitList(DEFAULT_OPAQUE)),
    ...splitList(settings.customOpaqueTags),
  ]
}

export {
  BODY_PATTERNS,
  CLERICAL_PATTERNS,
  CLERICAL_PLAIN_WORDS,
  COUNTING_PATTERNS,
  COUNTING_PLAIN_WORDS,
  DEFAULT_OPAQUE,
  DEFAULT_WORDS,
  EROTICA_PLAIN_WORDS,
  LEGAL_PATTERNS,
  LEGAL_PLAIN_WORDS,
  MELODRAMA_PATTERNS,
  QUIPS_PATTERNS,
  builtinWords,
  escapeLiteral,
  effectiveOpaqueTags,
  structuralPacks,
  regexOf,
  splitList,
}
