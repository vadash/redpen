// @ts-strict
// Ignore-list replica model: one stamp per entry key, merged last-write-wins
// so two storage replicas converge without coordination.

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
 * @param {string} typed Typed lemma (`V:file`, `N:cats`) or a bare lemma word.
 * @returns {string}
 */
function lemmaKey(typed) {
  const match = TYPED_LEMMA.exec(typed.trim())
  if (!match) return `lemma:${normalizeWordKey(typed)}`
  return `lemma:${match[1].toUpperCase()}:${normalizeWordKey(match[2])}`
}

/**
 * @param {string} entry Exact list entry as written, slashes and flags included.
 * @returns {string}
 */
function patternKey(entry) {
  return `pattern:${entry.trim()}`
}

/**
 * @param {string} trope Structural trope id.
 * @returns {string}
 */
function tropeKey(trope) {
  return `trope:${trope.trim()}`
}

/** Compiled `/.../flags` ignores by entry text, bounded like the matcher cache. */
const PATTERN_IGNORE_CACHE_LIMIT = 64
/** @type {Map<string, RegExp | null>} */
const patternIgnoreCache = new Map()

/**
 * Compiled regex behind one `pattern:` ignore key, or null when the key is
 * not a pattern or its entry does not compile. `global` is off so `.test()`
 * stays stateless.
 * @param {string} key
 * @returns {RegExp | null}
 */
function patternIgnoreOf(key) {
  if (!key.startsWith('pattern:')) return null
  const entry = key.slice('pattern:'.length)
  const cached = patternIgnoreCache.get(entry)
  if (cached !== undefined) return cached
  const compiled = regexOf(entry, false)
  if (patternIgnoreCache.size >= PATTERN_IGNORE_CACHE_LIMIT) {
    const oldest = patternIgnoreCache.keys().next().value
    if (oldest !== undefined) patternIgnoreCache.delete(oldest)
  }
  patternIgnoreCache.set(entry, compiled)
  return compiled
}

/**
 * Whether any `pattern:` key in `keys` compiles to a regex matching
 * `surface`: a user-typed `/…/flags` ignore names no authored entry, so
 * exact candidate keys alone leave it inert. Keys in `skip` (authored
 * pattern keys) are excluded: those stay entry-scoped, so ignoring an
 * authored pattern does not drop a same-span lemma hit on its surface.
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
 * Per-key last-write-wins union: the higher stamp wins and `gone` wins a tie,
 * so concurrent edits converge whatever order replicas merge in. Entries are
 * copied, so neither input is mutated or aliased by the result.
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

/** Token regex: letter/marks sequences (apostrophes kept inside a token); all other punctuation is dropped. */
const WORD_TOKENS = /[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}\p{N}]+)*/gu

/** Trope phrases keyed by a distinctive token/variant appearing in hit text or a trope id. */
const TROPE_PHRASES = {
  knuckle: 'white knuckles',
  knuckles: 'white knuckles',
}

/**
 * Singular form of a plural word from the pluralizer, which owns
 * irregular pairs (`knives`/`knife`, `teeth`/`tooth`). Singular inputs
 * such as `glass` and `bus` come back unchanged, so they yield no
 * singular candidate instead of a stripped stem.
 * @param {string} normalized
 * @returns {string[]}
 */
function singularsOf(normalized) {
  if (!normalized) return []
  const singular = pluralize.singular(normalized)
  return singular && singular !== normalized ? [singular] : []
}

/**
 * Plural form of a singular word from the pluralizer. An empty word
 * yields `''`.
 * @param {string} singular
 * @returns {string}
 */
function pluralOf(singular) {
  return singular ? pluralize.plural(singular) : ''
}

/**
 * Verb-family forms of one stem: base, third-person, past, and gerund
 * spellings, with e-ending and doubled-final-consonant variants. The
 * doubled spellings of an undoubled stem (and vice versa) are harmless
 * extra candidates. Irregular pasts are not derived.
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
 * Stems a suffixed verb form may have come from: `-ing`/`-ed` stripped,
 * with the e-ending and undoubled-consonant stems restored.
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
 * Singular and plural forms of a single word, plus its verb family:
 * pluralizer singular/plural pairs (including irregulars), and the
 * regular verb inflections of every stem derived from them.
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
 * Tokenize text into normalized words, dropping punctuation.
 * @param {string} text
 * @returns {string[]}
 */
function tokenizeWords(text) {
  if (!text) return []
  WORD_TOKENS.lastIndex = 0
  return [...text.matchAll(WORD_TOKENS)].map((match) => normalizeWordKey(match[0]))
}

/**
 * Hyphen-preserved chunk keys for a surface: tokenizing splits
 * `non-negotiable terms` into `non`/`negotiable`, so a saved
 * `word:non-negotiable` key would never name the regex hit. Chunks are
 * whitespace spans normalized with edge punctuation stripped, plus
 * their contiguous 2–8 grams.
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
 * Candidate ignore keys for one recorded hit: its entry, the bare word and
 * raw typed-lemma forms behind a lemma hit, and the raw pattern or trope
 * behind a prefixed entry, expanded across word/lemma kinds, singular and
 * plural variants, trope phrases, and contiguous 2–8-word grams of
 * multiword hit text. A hit without an entry yields no keys.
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
   * Cross-kind candidates for one word/phrase variant. -- the word, its bare
   * normalized form, and bare/N/V lemma forms.
   * @param {string} variant
   */
  const pushCrossKind = (variant) => {
    if (!variant) return
    push(`word:${variant}`, variant, `lemma:${variant}`, `lemma:N:${variant}`, `lemma:V:${variant}`)
  }
  /**
   * Add trope-phrase candidates triggered by any token or its variants.
   * @param {string[]} tokens
   */
  const pushTropePhrases = (tokens) => {
    for (const token of tokens) {
      for (const form of [token, ...wordVariants(token)]) {
        const phrase = TROPE_PHRASES[form]
        if (!phrase) continue
        pushCrossKind(phrase)
        // White knuckles moved from a structural trope to a regex entry;
        // a stored `trope:knuckles` ignore still spares its hits.
        if (phrase === 'white knuckles') push('trope:knuckles')
      }
    }
  }
  /**
   * Add contiguous 2–8-word grams (bare and `word:` forms) of tokenized text.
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
   * Cross-kind candidates for every variant of every token.
   * @param {string[]} tokens
   */
  const pushTokenVariants = (tokens) => {
    for (const token of tokens) for (const variant of wordVariants(token)) pushCrossKind(variant)
  }
  /**
   * Candidates for a surface: cross-kind per variant for a single token,
   * grams for multiword text, and any trope phrases it triggers. A
   * multiword surface also contributes each of its tokens, so ignoring
   * one word (`word:ledger`) spares a phrase hit containing it
   * (`the ledger`).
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
  // Tokenized full surface (punctuation dropped), when it has multiple words.
  const textTokens = tokenizeWords(hit.text)
  if (textTokens.length > 1) push(textTokens.join(' '), `word:${textTokens.join(' ')}`)
  return keys
}

/**
 * Whether any recorded hit used an entry behind `changedKeys`.
 * @param {WhyHit[]} hits
 * @param {Iterable<string>} changedKeys
 * @returns {boolean}
 */
function hitsIntersect(hits, changedKeys) {
  const changed = new Set(changedKeys)
  if (changed.size === 0) return false
  return hits.some(
    (hit) =>
      hitCandidateKeys(hit).some((key) => changed.has(key)) ||
      patternIgnoresSurface(changed, hit.text),
  )
}

/**
 * Whether two ignore keys name the same word/lemma family, judged by the
 * candidate keys of synthetic hits built from each key: `word:asset`
 * and `lemma:N:asset` are equivalent, as are `word:accused` and
 * `lemma:V:accuse`. Pattern and trope keys match only themselves.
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
  patternKey,
  stampEntry,
  tropeKey,
  wordKey,
}
