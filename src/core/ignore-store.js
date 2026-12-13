// @ts-strict
// Ignore-list replica model: one stamp per entry key, merged last-write-wins.

/** @typedef {import('./types.js').IgnoreEntry} IgnoreEntry */
/** @typedef {import('./types.js').IgnoreMap} IgnoreMap */
/** @typedef {import('./types.js').WhyHit} WhyHit */

import { regexOf, TROPE_IGNORE_ALIASES } from '../lists/lists.js'
import { LANES, parseMarkup } from './markup.js'
import { blankRanges } from './text.js'

const TYPED_LEMMA = /^([NV]):(.*)$/iu

/**
 * @param {string} text
 * @returns {string}
 */
function normalizeWordKey(text) {
  return text.trim().toLowerCase().replace(/[‘’]/gu, "'").replace(/\s+/gu, ' ')
}

/**
 * @param {string} text
 * @returns {string}
 */
function wordKey(text) {
  return `word:${normalizeWordKey(text)}`
}

/**
 * Accepts a typed lemma (`V:file`, `N:cats`) or a bare lemma word.
 * @param {string} typed
 * @returns {string}
 */
function lemmaKey(typed) {
  const match = TYPED_LEMMA.exec(typed.trim())
  if (!match) return `lemma:${normalizeWordKey(typed)}`
  return `lemma:${match[1].toUpperCase()}:${normalizeWordKey(match[2])}`
}

/**
 * @param {string} entry
 * @returns {string}
 */
function patternKey(entry) {
  return `pattern:${entry.trim()}`
}

/**
 * @param {string} trope
 * @returns {string}
 */
function tropeKey(trope) {
  return `trope:${trope.trim()}`
}

const PATTERN_IGNORE_CACHE_LIMIT = 64
/** @type {Map<string, { single: RegExp | null, global: RegExp | null }>} */
const patternIgnoreCache = new Map()

/**
 * Compiled regex behind one `pattern:` key, or null when the key is not a pattern or its entry does not compile.
 * The cache stays bounded. Surface checks use a stateless regex; overlap checks use its global companion.
 * @param {string} key
 * @param {boolean} [global]
 * @returns {RegExp | null}
 */
function patternIgnoreOf(key, global = false) {
  if (!key.startsWith('pattern:')) return null
  const entry = key.slice('pattern:'.length)
  const cached = patternIgnoreCache.get(entry)
  if (cached !== undefined) return global ? cached.global : cached.single
  const compiled = regexOf(entry, false)
  if (patternIgnoreCache.size >= PATTERN_IGNORE_CACHE_LIMIT) {
    const oldest = patternIgnoreCache.keys().next().value
    if (oldest !== undefined) patternIgnoreCache.delete(oldest)
  }
  const patterns = { single: compiled, global: regexOf(entry) }
  patternIgnoreCache.set(entry, patterns)
  return global ? patterns.global : patterns.single
}

/**
 * Whether any `pattern:` key in `keys` compiles to a regex matching `surface`.
 * A user-typed pattern names no authored entry, so exact candidate keys alone leave it inert. Keys in `skip` stay entry-scoped, so ignoring an authored pattern spares a same-span lemma hit on its surface.
 * @param {Iterable<string>} keys
 * @param {string} surface
 * @param {ReadonlySet<string>} [skip]
 * @returns {boolean}
 */
function patternIgnoresSurface(keys, surface, skip) {
  for (const key of keys) {
    if (skip?.has(key)) continue
    const pattern = patternIgnoreOf(key)
    if (pattern?.test(surface)) return true
  }
  return false
}

/**
 * Per-key last-write-wins union: higher stamp wins, `gone` wins a tie,
 * so concurrent edits converge. Entries are copied; inputs stay unaliased.
 * @param {IgnoreMap | null | undefined} a
 * @param {IgnoreMap | null | undefined} b
 * @returns {IgnoreMap}
 */
function mergeIgnore(a, b) {
  /** @type {IgnoreMap} */
  const merged = {}
  for (const source of [a, b]) {
    for (const [key, entry] of Object.entries(source ?? {})) {
      const held = merged[key]
      if (!held || entry.ts > held.ts || (entry.ts === held.ts && entry.gone))
        merged[key] = { gone: entry.gone, ts: entry.ts }
    }
  }
  return merged
}

/**
 * @param {IgnoreMap | null | undefined} map
 * @returns {string[]} Keys present and not gone.
 */
function effectiveKeys(map) {
  return Object.keys(map ?? {}).filter((key) => map?.[key]?.gone === false)
}

/**
 * @param {IgnoreMap | null | undefined} map
 * @param {string} key
 * @param {boolean} gone
 * @param {number} [ts]
 * @returns {IgnoreMap}
 */
function stampEntry(map, key, gone, ts = Date.now()) {
  return { ...(map ?? {}), [key]: { gone, ts } }
}

const WORD_TOKENS = /[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}\p{N}]+)*/gu

/**
 * Tokenize text into normalized words.
 * @param {string} text
 * @returns {string[]}
 */
function tokenizeWords(text) {
  WORD_TOKENS.lastIndex = 0
  return Array.from(text.matchAll(WORD_TOKENS), (match) => normalizeWordKey(match[0]))
}

/**
 * Character intervals of the normalized word tokens in text.
 * @param {string} text
 * @returns {{ text: string, start: number, end: number }[]}
 */
function tokenSpans(text) {
  WORD_TOKENS.lastIndex = 0
  return Array.from(text.matchAll(WORD_TOKENS), (match) => {
    const start = match.index
    return { text: normalizeWordKey(match[0]), start, end: start + match[0].length }
  })
}

/**
 * Whether one token phrase occurs in spans at an interval overlapping
 * `[start, end)`.
 * @param {{ text: string, start: number, end: number }[]} spans
 * @param {string[]} phrase
 * @param {number} start
 * @param {number} end
 * @returns {boolean}
 */
function phraseOverlaps(spans, phrase, start, end) {
  for (let at = 0; at + phrase.length <= spans.length; at++) {
    let matched = 0
    while (matched < phrase.length && spans[at + matched].text === phrase[matched]) matched++
    if (matched < phrase.length) continue
    const from = spans[at].start
    const to = spans[at + phrase.length - 1].end
    if (from < end && start < to) return true
  }
  return false
}

/**
 * Token phrase named by a typed word key or a legacy bare word. Other key kinds are not surface text.
 * @param {string} key
 * @returns {string[]}
 */
function phraseOfKey(key) {
  if (key.startsWith('word:')) return tokenizeWords(key.slice('word:'.length))
  if (key.includes(':') || key.startsWith('/')) return []
  return tokenizeWords(key)
}

/**
 * Whether a single- or multi-word ignore key occurs at a span overlapping `[start, end)`.
 * @param {Iterable<string>} keys
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @returns {boolean}
 */
function wordIgnoreOverlaps(keys, text, start, end) {
  if (end <= start) return false
  /** @type {{ text: string, start: number, end: number }[] | undefined} */
  let spans
  for (const key of keys) {
    const phrase = phraseOfKey(key)
    if (phrase.length === 0) continue
    spans ??= tokenSpans(text)
    if (phraseOverlaps(spans, phrase, start, end)) return true
  }
  return false
}

/**
 * Whether a `pattern:` key matches text at an interval overlapping
 * `[start, end)`, so a match crossing a sentence boundary still counts.
 * Authored patterns stay entry-scoped through `skip`.
 * @param {Iterable<string>} keys
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @param {ReadonlySet<string>} [skip]
 * @returns {boolean}
 */
function patternIgnoreOverlaps(keys, text, start, end, skip) {
  if (end <= start) return false
  for (const key of keys) {
    if (skip?.has(key)) continue
    const pattern = patternIgnoreOf(key, true)
    if (!pattern) continue
    for (const match of text.matchAll(pattern)) {
      const from = match.index
      const to = from + match[0].length
      if (from < end && start < to) return true
    }
  }
  return false
}

/**
 * Match ignore keys directly against a hit's entry, surface tokens, or source lemma.
 * @param {{ text: string, source?: string, entry?: string, lemma?: string }} hit
 * @param {ReadonlySet<string>} keys
 * @returns {boolean}
 */
function hitMatchesIgnore(hit, keys) {
  if (hit.entry && keys.has(hit.entry)) return true
  if (hit.entry?.startsWith('pattern:') && keys.has(hit.entry.slice('pattern:'.length))) return true
  if (hit.entry?.startsWith('trope:')) {
    const id = hit.entry.slice('trope:'.length)
    if (keys.has(id) || keys.has(wordKey(id))) return true
  }
  if (hit.source === 'lemma' && hit.lemma) {
    if (keys.has(hit.lemma) || keys.has(lemmaKey(hit.lemma))) return true
    const bare = TYPED_LEMMA.exec(hit.lemma)?.[2] ?? hit.lemma
    if (wordIgnoreOverlaps(keys, bare, 0, bare.length) || tropePhraseMatches(keys, bare))
      return true
  }
  return (
    wordIgnoreOverlaps(keys, hit.text, 0, hit.text.length) || tropePhraseMatches(keys, hit.text)
  )
}

/**
 * List metadata connects surface tokens to legacy trope and phrase ignore keys.
 * @param {ReadonlySet<string>} keys
 * @param {string} text
 * @returns {boolean}
 */
function tropePhraseMatches(keys, text) {
  for (const token of tokenizeWords(text)) {
    const aliases = Object.hasOwn(TROPE_IGNORE_ALIASES, token) ? TROPE_IGNORE_ALIASES[token] : []
    if (aliases.some((key) => keys.has(key))) return true
  }
  return false
}

/**
 * Whether any hit used an entry behind `changedKeys`, or a changed phrase
 * or pattern overlaps a recorded hit occurrence in `original`. The original
 * locates hits whose text only partly covers a surrounding phrase or regex.
 * @param {WhyHit[]} hits
 * @param {Iterable<string>} changedKeys
 * @param {string} [original]
 * @param {ReadonlySet<string>} [authoredPatterns]
 * @returns {boolean}
 */
function hitsIntersect(hits, changedKeys, original, authoredPatterns) {
  const changed = new Set(changedKeys)
  if (changed.size === 0) return false
  let masked
  return hits.some((hit) => {
    if (
      hitMatchesIgnore(hit, changed) ||
      patternIgnoresSurface(changed, hit.text, authoredPatterns)
    )
      return true
    if (!original || !hit.text) return false
    for (let at = original.indexOf(hit.text); at >= 0; at = original.indexOf(hit.text, at + 1)) {
      const end = at + hit.text.length
      masked ??= blankRanges(original, parseMarkup(original).lane(LANES.scorch).tokenRanges)
      if (
        wordIgnoreOverlaps(changed, masked, at, end) ||
        patternIgnoreOverlaps(changed, original, at, end, authoredPatterns)
      )
        return true
    }
    return false
  })
}

export {
  effectiveKeys,
  hitMatchesIgnore,
  hitsIntersect,
  lemmaKey,
  mergeIgnore,
  normalizeWordKey,
  patternIgnoresSurface,
  patternIgnoreOverlaps,
  patternKey,
  stampEntry,
  tokenizeWords,
  tropeKey,
  wordIgnoreOverlaps,
  wordKey,
}
