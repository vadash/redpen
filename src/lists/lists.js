// @ts-strict
// PACKS order is listing order. The tier split, structural gates, settings
// toggles and export counts all derive from this one registry.

import {
  BODY_FIRST_PATTERNS,
  BODY_FIRST_PLAIN_WORDS,
  BODY_PATTERNS,
  BODY_PLAIN_WORDS,
} from './list-body.js'
import {
  CLERICAL_PATTERNS,
  CLERICAL_PLAIN_WORDS,
  CLERICAL_REPEAT_PATTERNS,
  CLERICAL_REPEAT_PLAIN_WORDS,
} from './list-clerical.js'
import { COUNTING_PATTERNS, COUNTING_PLAIN_WORDS } from './list-counting.js'
import {
  EROTICA_FIRST_PATTERNS,
  EROTICA_FIRST_PLAIN_WORDS,
  EROTICA_PATTERNS,
  EROTICA_PLAIN_WORDS,
} from './list-erotica.js'
import { LEGAL_PATTERNS, LEGAL_PLAIN_WORDS, LEGAL_REPEAT_PLAIN_WORDS } from './list-legal.js'
import {
  MELODRAMA_FIRST_PATTERNS,
  MELODRAMA_FIRST_PLAIN_WORDS,
  MELODRAMA_PATTERNS,
  MELODRAMA_PLAIN_WORDS,
} from './list-melodrama.js'
import {
  QUIPS_FIRST_PATTERNS,
  QUIPS_FIRST_PLAIN_WORDS,
  QUIPS_PATTERNS,
  QUIPS_PLAIN_WORDS,
} from './list-quips.js'
import { STRUCTURAL_DESCRIPTIONS } from '../scorch/ud-frames.js'

/** @typedef {import('../core/types.js').Pack} Pack */
/** @typedef {import('../core/types.js').TieredEntry} TieredEntry */
/** @typedef {import('../core/types.js').StructuralPacks} StructuralPacks */

const FLAG_CHAR = /[a-z]/iu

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
const DEFAULT_OPAQUE =
  'style|script|svg|pre|code|details|summary|div|nav|aside|table|thead|tbody|tfoot|tr|td|th|form|input|select|option|textarea|button|label|scene_header|sola_hud|sola_board|sola_easel|sola_text|chatterbox|bond|fengine|thought_engine|heart|char_matrix|monitor|internal_states'

/**
 * Splits on newlines and `|`, except inside a `/.../flags` entry: regex
 * bodies may contain both. A `/` opens a regex only at the start of an
 * entry, so plain entries such as `and/or` stay intact.
 * @param {string | readonly string[] | null | undefined} value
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
  const text = /** @type {string} */ (value)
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
 * Slash is escaped too, so fragments survive inside slash-wrapped entries.
 * @param {string} text
 * @returns {string}
 */
function escapeLiteral(text) {
  return text.replace(LITERAL_ESCAPE, '\\$&').replace(/['‘’]/gu, "['‘’]")
}

/** @type {Pack[]} */
const PACKS = [
  {
    key: 'clerical',
    settingKey: 'packClerical',
    title: 'Clerical pack',
    first: [...CLERICAL_PLAIN_WORDS, ...CLERICAL_PATTERNS],
    repeat: [...CLERICAL_REPEAT_PLAIN_WORDS, ...CLERICAL_REPEAT_PATTERNS],
    structural: false,
    note: 'Note: single plain words match by lemma, except trap forms which match exactly. Field labels are ignored.',
  },
  {
    key: 'legal',
    settingKey: 'packLegal',
    title: 'Legal pack',
    first: [...LEGAL_PLAIN_WORDS, ...LEGAL_PATTERNS],
    repeat: [...LEGAL_REPEAT_PLAIN_WORDS],
    structural: true,
  },
  {
    key: 'counting',
    settingKey: 'packCounting',
    title: 'Counting pack',
    first: [...COUNTING_PLAIN_WORDS, ...COUNTING_PATTERNS],
    repeat: [],
    structural: false,
  },
  {
    key: 'quips',
    settingKey: 'packQuips',
    title: 'Quips pack',
    first: [...QUIPS_FIRST_PLAIN_WORDS, ...QUIPS_FIRST_PATTERNS],
    repeat: [...QUIPS_PLAIN_WORDS, ...QUIPS_PATTERNS],
    structural: false,
  },
  {
    key: 'melodrama',
    settingKey: 'packMelodrama',
    title: 'Melodrama pack',
    first: [...MELODRAMA_FIRST_PLAIN_WORDS, ...MELODRAMA_FIRST_PATTERNS],
    repeat: [...MELODRAMA_PLAIN_WORDS, ...MELODRAMA_PATTERNS],
    structural: false,
  },
  {
    key: 'body',
    settingKey: 'packBody',
    title: 'Body pack',
    first: [...BODY_FIRST_PLAIN_WORDS, ...BODY_FIRST_PATTERNS],
    repeat: [...BODY_PLAIN_WORDS, ...BODY_PATTERNS],
    structural: true,
  },
  {
    key: 'erotica',
    settingKey: 'packErotica',
    title: 'Erotica pack',
    first: [...EROTICA_FIRST_PLAIN_WORDS, ...EROTICA_FIRST_PATTERNS],
    repeat: [...EROTICA_PLAIN_WORDS, ...EROTICA_PATTERNS],
    structural: false,
  },
]

/**
 * Built-in entries split by tier, each tagged with its pack. Master switch
 * `useDefaultWords: false` empties every pack; a pack leaves only on
 * explicit `false`, so stored settings keep carried values.
 * Repeat-tier entries cut only on a prior-reply hit.
 * @param {{ useDefaultWords?: boolean, packClerical?: boolean, packLegal?: boolean, packCounting?: boolean, packQuips?: boolean, packMelodrama?: boolean, packBody?: boolean, packErotica?: boolean }} [settings]
 * @returns {{ first: TieredEntry[], repeat: TieredEntry[] }}
 */
function tieredBuiltinWords(settings = {}) {
  if (settings.useDefaultWords === false) return { first: [], repeat: [] }
  const gate = /** @type {Record<string, boolean | undefined>} */ (settings)
  /**
   * @param {string} pack
   * @param {string[]} entries
   * @returns {TieredEntry[]}
   */
  const tagged = (pack, entries) => entries.map((entry) => ({ entry, pack }))
  return {
    first: PACKS.flatMap((pack) =>
      gate[pack.settingKey] === false ? [] : tagged(pack.key, pack.first),
    ),
    repeat: PACKS.flatMap((pack) =>
      gate[pack.settingKey] === false ? [] : tagged(pack.key, pack.repeat),
    ),
  }
}

/**
 * Every built-in entry, both tiers flattened.
 * @param {{ useDefaultWords?: boolean, packClerical?: boolean, packLegal?: boolean, packCounting?: boolean, packQuips?: boolean, packMelodrama?: boolean, packBody?: boolean, packErotica?: boolean }} [settings]
 * @returns {string[]}
 */
function builtinWords(settings = {}) {
  const { first, repeat } = tieredBuiltinWords(settings)
  return [...first.map(({ entry }) => entry), ...repeat.map(({ entry }) => entry)]
}

/**
 * Structural trope packs enabled for the settings. An unset switch counts
 * as on, to match `builtinWords` before the DEFAULTS merge.
 * @param {{ useDefaultWords?: boolean, packLegal?: boolean, packBody?: boolean }} [settings]
 * @returns {StructuralPacks}
 */
function structuralPacks(settings = {}) {
  const master = settings.useDefaultWords !== false
  const gate = /** @type {Record<string, boolean | undefined>} */ (settings)
  /** @type {Record<string, boolean>} */
  const packs = {}
  for (const pack of PACKS) {
    if (pack.structural) packs[pack.key] = master && gate[pack.settingKey] !== false
  }
  return /** @type {StructuralPacks} */ (packs)
}

/**
 * Built-in words grouped by pack.
 * `builtinListText` joins these sections flat, so both views cannot drift.
 * @returns {{ title: string, lines: string[] }[]}
 */
function builtinListSections() {
  return [
    ...PACKS.map((pack) => ({
      title: pack.title,
      lines: [
        ...(pack.repeat.length > 0
          ? ['first-hit:', ...pack.first, 'repeat-gated:', ...pack.repeat]
          : [...pack.first]),
        ...(pack.note ? [pack.note] : []),
      ],
    })),
    { title: 'Structural tropes', lines: [...STRUCTURAL_DESCRIPTIONS] },
  ]
}

/**
 * Built-in word list as one read-only string for the list inspector.
 * @returns {string}
 */
function builtinListText() {
  return [
    'Built-in words and patterns (read-only):',
    ...builtinListSections().flatMap(({ title, lines }) => [`=== ${title} ===`, ...lines]),
  ].join('\n')
}

/**
 * The tracker pass needs exclusive access even when built-in opaque tags are disabled.
 * @param {{ opaqueTags?: string | string[], useDefaultOpaqueTags?: boolean, customOpaqueTags?: string | string[], cleanTrackers?: boolean }} [settings]
 * @returns {string[]}
 */
function effectiveOpaqueTags(settings = {}) {
  const tags =
    settings.opaqueTags !== undefined
      ? splitList(settings.opaqueTags)
      : [
          ...(settings.useDefaultOpaqueTags === false ? [] : splitList(DEFAULT_OPAQUE)),
          ...splitList(settings.customOpaqueTags),
        ]
  if (settings.cleanTrackers && !tags.includes('internal_states')) tags.push('internal_states')
  return tags
}

// biome-ignore lint/performance/noBarrelFile: this module is the public seam importers use; pack data lives in per-family modules so each entry has one home
export {
  BODY_FIRST_PATTERNS,
  BODY_FIRST_PLAIN_WORDS,
  BODY_PATTERNS,
  BODY_PLAIN_WORDS,
} from './list-body.js'
export {
  CLERICAL_PATTERNS,
  CLERICAL_PLAIN_WORDS,
  CLERICAL_REPEAT_PATTERNS,
  CLERICAL_REPEAT_PLAIN_WORDS,
} from './list-clerical.js'
export { COUNTING_PATTERNS, COUNTING_PLAIN_WORDS } from './list-counting.js'
export {
  EROTICA_FIRST_PATTERNS,
  EROTICA_FIRST_PLAIN_WORDS,
  EROTICA_PATTERNS,
  EROTICA_PLAIN_WORDS,
} from './list-erotica.js'
export { LEGAL_PATTERNS, LEGAL_PLAIN_WORDS, LEGAL_REPEAT_PLAIN_WORDS } from './list-legal.js'
export {
  MELODRAMA_FIRST_PATTERNS,
  MELODRAMA_FIRST_PLAIN_WORDS,
  MELODRAMA_PATTERNS,
  MELODRAMA_PLAIN_WORDS,
} from './list-melodrama.js'
export {
  QUIPS_FIRST_PATTERNS,
  QUIPS_FIRST_PLAIN_WORDS,
  QUIPS_PATTERNS,
  QUIPS_PLAIN_WORDS,
} from './list-quips.js'
export {
  DEFAULT_OPAQUE,
  PACKS,
  builtinListSections,
  builtinListText,
  builtinWords,
  escapeLiteral,
  effectiveOpaqueTags,
  structuralPacks,
  regexOf,
  splitList,
  tieredBuiltinWords,
}
