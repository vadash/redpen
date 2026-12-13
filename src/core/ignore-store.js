// @ts-strict
// Ignore-list replica model: one stamp per entry key, merged last-write-wins.

/** @typedef {import('./types.js').IgnoreEntry} IgnoreEntry */
/** @typedef {import('./types.js').IgnoreMap} IgnoreMap */
/** @typedef {import('./types.js').WhyHit} WhyHit */

import pluralize from '../../3rdparty/pluralize-esm-9.0.5.mjs'
import { regexOf } from '../lists/lists.js'
const TYPED_LEMMA = /^([NV]):(.*)$/iu
const CONSONANT_Y = /[^aeiou]y$/u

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

const TROPE_PHRASES = {
  knuckle: 'white knuckles',
  knuckles: 'white knuckles',
}

/**
 * Singular form of a plural word.
 * The pluralizer owns irregular pairs (`knives`/`knife`, `teeth`/`tooth`). Singular inputs such as `glass` and `bus` come back unchanged and yield no candidate, never a stripped stem.
 * @param {string} normalized
 * @returns {string[]}
 */
function singularsOf(normalized) {
  if (!normalized) return []
  const singular = pluralize.singular(normalized)
  return singular && singular !== normalized ? [singular] : []
}

/**
 * Plural form of a singular word.
 * @param {string} singular
 * @returns {string}
 */
function pluralOf(singular) {
  return singular ? pluralize.plural(singular) : ''
}

/**
 * Verb-family forms of one stem: base, third-person, past, and gerund spellings.
 * Doubled and undoubled variants are both emitted as harmless extra candidates. Irregular pasts are not derived.
 * @param {string} stem
 * @returns {string[]}
 */
function verbForms(stem) {
  /** @type {Set<string>} */
  const forms = new Set([stem])
  if (stem.length < 3) return [...forms]
  const endsE = stem.endsWith('e') && !stem.endsWith('ee')
  const last = stem.charAt(stem.length - 1)
  forms.add(pluralOf(stem))
  forms.add(endsE ? `${stem}d` : `${stem}ed`)
  forms.add(`${stem}${last}ed`)
  if (CONSONANT_Y.test(stem)) forms.add(`${stem.slice(0, -1)}ied`)
  forms.add(endsE ? `${stem.slice(0, -1)}ing` : `${stem}ing`)
  forms.add(`${stem}${last}ing`)
  return [...forms]
}

/**
 * Stems a suffixed verb form may have come from.
 * @param {string} word
 * @returns {Set<string>}
 */
function verbStems(word) {
  /** @type {Set<string>} */
  const stems = new Set([word])
  /** @param {string} stem */
  const addStem = (stem) => {
    stems.add(stem)
    if (stem.length > 2) stems.add(`${stem}e`)
    if (stem.length > 2 && stem.charAt(stem.length - 1) === stem.charAt(stem.length - 2))
      stems.add(stem.slice(0, -1))
  }
  if (word.length > 3 && word.endsWith('ied')) addStem(`${word.slice(0, -3)}y`)
  else if (word.length > 4 && word.endsWith('ing')) addStem(word.slice(0, -3))
  else if (word.length > 3 && word.endsWith('ed')) addStem(word.slice(0, -2))
  return stems
}

const WORD_VARIANT_CACHE_LIMIT = 1024
/** @type {Map<string, string[]>} */
const wordVariantCache = new Map()

/**
 * Singular and plural forms of a word, plus its verb family.
 * @param {string} word
 * @returns {string[]}
 */
function wordVariants(word) {
  const normalized = normalizeWordKey(word)
  if (!normalized) return []
  const cached = wordVariantCache.get(normalized)
  if (cached) return cached
  /** @type {Set<string>} */
  const variants = new Set([normalized])
  const singulars = singularsOf(normalized)
  for (const singular of singulars) variants.add(singular)
  for (const singular of [normalized, ...singulars]) {
    const plural = pluralOf(singular)
    if (plural) variants.add(plural)
    for (const stem of verbStems(singular)) for (const form of verbForms(stem)) variants.add(form)
  }
  const result = [...variants]
  while (wordVariantCache.size >= WORD_VARIANT_CACHE_LIMIT) {
    const oldest = wordVariantCache.keys().next().value
    if (oldest === undefined) break
    wordVariantCache.delete(oldest)
  }
  wordVariantCache.set(normalized, result)
  return result
}

/**
 * Tokenize text into normalized words.
 * @param {string} text
 * @returns {string[]}
 */
function tokenizeWords(text) {
  if (!text) return []
  WORD_TOKENS.lastIndex = 0
  return [...text.matchAll(WORD_TOKENS)].map((match) => normalizeWordKey(match[0]))
}

/**
 * Hyphen-preserved chunk keys for a surface.
 * Tokenizing splits `non-negotiable terms`, so a saved `word:non-negotiable` key would never name the regex hit. Chunks also contribute contiguous 2-8 grams.
 * @param {string} surface
 * @returns {string[]}
 */
function chunkKeys(surface) {
  const chunks = surface
    .split(/\s+/gu)
    .map((chunk) => normalizeWordKey(chunk).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .filter(Boolean)
  /** @type {string[]} */
  const keys = []
  for (const chunk of chunks) if (chunk.includes('-')) keys.push(chunk, `word:${chunk}`)
  for (let start = 0; start < chunks.length; start++) {
    for (let length = 2; length <= 8 && start + length <= chunks.length; length++) {
      const gram = chunks.slice(start, start + length).join(' ')
      keys.push(gram, `word:${gram}`)
    }
  }
  return keys
}

/**
 * Candidate ignore keys for one recorded hit.
 * Expands the entry, its bare word, and its typed-lemma forms across word and lemma kinds, singular and plural variants, trope phrases, and contiguous 2-8-word grams of multiword text. A hit without an entry yields no keys.
 * @param {WhyHit} hit
 * @returns {string[]}
 */
function hitCandidateKeys(hit) {
  if (!hit.entry) return []
  /** @type {string[]} */
  const keys = []
  /** @type {Set<string>} */
  const seen = new Set()
  /** @param {string[]} add */
  const push = (...add) => {
    for (const key of add) {
      if (!key || seen.has(key)) continue
      seen.add(key)
      keys.push(key)
    }
  }
  /**
   * Cross-kind candidates.
   * @param {string} variant
   */
  const pushCrossKind = (variant) => {
    if (!variant) return
    push(`word:${variant}`, variant, `lemma:${variant}`, `lemma:N:${variant}`, `lemma:V:${variant}`)
  }
  /**
   * Add trope-phrase candidates.
   * Also emit `trope:knuckles` so a stored trope ignore spares hits on the regex entry that now carries the phrase.
   * @param {string[]} tokens
   */
  const pushTropePhrases = (tokens) => {
    for (const token of tokens) {
      for (const form of [token, ...wordVariants(token)]) {
        const phrase = TROPE_PHRASES[form]
        if (!phrase) continue
        pushCrossKind(phrase)
        if (phrase === 'white knuckles') push('trope:knuckles')
      }
    }
  }
  /**
   * Add contiguous grams.
   * @param {string[]} tokens
   */
  const pushGrams = (tokens) => {
    for (let start = 0; start < tokens.length; start++) {
      for (let length = 2; length <= 8 && start + length <= tokens.length; length++) {
        const gram = tokens.slice(start, start + length).join(' ')
        push(gram, `word:${gram}`)
      }
    }
  }
  /**
   * Cross-kind candidates for every variant.
   * @param {string[]} tokens
   */
  const pushTokenVariants = (tokens) => {
    for (const token of tokens) for (const variant of wordVariants(token)) pushCrossKind(variant)
  }
  /**
   * Candidates for a surface.
   * A multiword surface also contributes each of its tokens, so ignoring one word (`word:ledger`) spares a phrase hit containing it (`the ledger`).
   * @param {string} surface
   */
  const pushSurface = (surface) => {
    const tokens = tokenizeWords(surface)
    if (tokens.length === 1) {
      for (const variant of wordVariants(tokens[0])) pushCrossKind(variant)
    } else if (tokens.length > 1) {
      pushGrams(tokens)
      push(...chunkKeys(surface))
      if (tokens.length <= 12) pushTokenVariants(tokens)
    }
    pushTropePhrases(tokens)
  }

  push(hit.entry)
  if (hit.source === 'lemma' && hit.lemma) {
    const bare = TYPED_LEMMA.exec(hit.lemma)?.[2] ?? hit.lemma
    push(hit.lemma)
    pushSurface(bare)
    push(wordKey(bare), normalizeWordKey(bare))
    pushSurface(hit.text)
    push(wordKey(hit.text), normalizeWordKey(hit.text))
  } else {
    if (hit.entry?.startsWith('pattern:')) {
      push(hit.entry.slice('pattern:'.length))
    } else if (hit.entry?.startsWith('trope:')) {
      const tropeId = hit.entry.slice('trope:'.length)
      push(tropeId)
      push(`word:${normalizeWordKey(tropeId)}`)
      const tropeTokens = tokenizeWords(tropeId)
      if (tropeTokens.length > 1) {
        push(tropeTokens.join(' '), `word:${tropeTokens.join(' ')}`)
        pushGrams(tropeTokens)
      } else if (tropeTokens.length === 1) {
        push(wordKey(tropeTokens[0]), tropeTokens[0])
      }
      pushTropePhrases(tropeTokens)
    }
    pushSurface(hit.text)
    push(wordKey(hit.text), normalizeWordKey(hit.text))
  }
  const textTokens = tokenizeWords(hit.text)
  if (textTokens.length > 1) push(textTokens.join(' '), `word:${textTokens.join(' ')}`)
  return keys
}

/**
 * Character intervals of the normalized word tokens in text.
 * @param {string} text
 * @returns {{ text: string, start: number, end: number }[]}
 */
function tokenSpans(text) {
  WORD_TOKENS.lastIndex = 0
  return [...text.matchAll(WORD_TOKENS)].map((match) => {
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
 * Whether a multi-word `word:` key names a contiguous token phrase whose
 * character interval overlaps `[start, end)`. A single-word key already
 * reaches its hit through hitCandidateKeys; a phrase key names words
 * around the hit, and only its own occurrence may spare that hit.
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
    if (!key.startsWith('word:')) continue
    const phrase = tokenizeWords(key.slice('word:'.length))
    if (phrase.length < 2) continue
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
 * Whether any hit used an entry behind `changedKeys`, or a changed phrase
 * or pattern overlaps a recorded hit occurrence in `original`. The original
 * locates hits whose text only partly covers a surrounding phrase or regex.
 * @param {WhyHit[]} hits
 * @param {Iterable<string>} changedKeys
 * @param {string} [original]
 * @returns {boolean}
 */
function hitsIntersect(hits, changedKeys, original) {
  const changed = new Set(changedKeys)
  if (changed.size === 0) return false
  return hits.some((hit) => {
    if (
      hitCandidateKeys(hit).some((key) => changed.has(key)) ||
      patternIgnoresSurface(changed, hit.text)
    )
      return true
    if (!original || !hit.text) return false
    for (let at = original.indexOf(hit.text); at >= 0; at = original.indexOf(hit.text, at + 1)) {
      const end = at + hit.text.length
      if (
        wordIgnoreOverlaps(changed, original, at, end) ||
        patternIgnoreOverlaps(changed, original, at, end)
      )
        return true
    }
    return false
  })
}

/**
 * Whether two ignore keys name the same word/lemma family, judged by the candidate keys of synthetic hits built from each key: `word:asset` equals `lemma:N:asset`, and `word:accused` equals `lemma:V:accuse`.
 * Pattern and trope keys match only themselves.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function ignoreKeysEquivalent(a, b) {
  if (a === b) return true
  /**
   * @param {string} key
   * @returns {string | null}
   */
  const bareOf = (key) => {
    if (key.startsWith('word:')) return key.slice('word:'.length)
    if (!key.startsWith('lemma:')) return null
    const rest = key.slice('lemma:'.length)
    return TYPED_LEMMA.exec(rest)?.[2] ?? rest
  }
  const bareA = bareOf(a)
  const bareB = bareOf(b)
  if (bareA === null || bareB === null) return false
  /** @type {WhyHit} */
  const hitA = a.startsWith('lemma:')
    ? { text: bareA, source: 'lemma', entry: a, lemma: a.slice('lemma:'.length) }
    : { text: bareA, source: 'word', entry: a }
  /** @type {WhyHit} */
  const hitB = b.startsWith('lemma:')
    ? { text: bareB, source: 'lemma', entry: b, lemma: b.slice('lemma:'.length) }
    : { text: bareB, source: 'word', entry: b }
  return hitCandidateKeys(hitA).includes(b) || hitCandidateKeys(hitB).includes(a)
}

export {
  effectiveKeys,
  hitCandidateKeys,
  ignoreKeysEquivalent,
  hitsIntersect,
  lemmaKey,
  mergeIgnore,
  normalizeWordKey,
  patternIgnoresSurface,
  patternIgnoreOverlaps,
  patternKey,
  stampEntry,
  tropeKey,
  wordIgnoreOverlaps,
  wordKey,
}
