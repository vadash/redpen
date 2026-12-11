// @ts-strict
// Ignore-list replica model: one stamp per entry key, merged last-write-wins
// so two storage replicas converge without coordination.

/** @typedef {import('./types.js').IgnoreEntry} IgnoreEntry */
/** @typedef {import('./types.js').IgnoreMap} IgnoreMap */
/** @typedef {import('./types.js').WhyHit} WhyHit */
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

const ES_ENDING = /(?:s|x|z|ch|sh|o)es$/u
const SIBILANT_ENDING = /(?:s|x|z|ch|sh)$/u
const VOWEL = /[aeiou]/u

/** Trope phrases keyed by a distinctive token/variant appearing in hit text or a trope id. */
const TROPE_PHRASES = {
  knuckle: 'white knuckles',
  knuckles: 'white knuckles',
}

/**
 * Singular forms of a plural word: ies→y, es-strip, and s-strip
 * (guarded against ss/us endings).
 * @param {string} normalized
 * @returns {string[]}
 */
function singularsOf(normalized) {
  /** @type {string[]} */
  const singulars = []
  if (normalized.length > 3 && normalized.endsWith('ies')) {
    singulars.push(`${normalized.slice(0, -3)}y`)
  } else {
    if (normalized.length > 2 && ES_ENDING.test(normalized)) {
      singulars.push(normalized.slice(0, -2))
    }
    if (
      normalized.length > 1 &&
      normalized.endsWith('s') &&
      !normalized.endsWith('ss') &&
      !normalized.endsWith('us')
    ) {
      const stripped = normalized.slice(0, -1)
      if (!singulars.includes(stripped)) singulars.push(stripped)
    }
  }
  return singulars
}

/**
 * Plural form of a singular word: consonant-y→ies, +es after s/x/z/ch/sh,
 * else +s. An empty word yields `''`.
 * @param {string} singular
 * @returns {string}
 */
function pluralOf(singular) {
  if (!singular) return ''
  if (
    singular.length > 1 &&
    singular.endsWith('y') &&
    !VOWEL.test(singular.charAt(singular.length - 2))
  ) {
    return `${singular.slice(0, -1)}ies`
  }
  if (SIBILANT_ENDING.test(singular)) {
    return `${singular}es`
  }
  return `${singular}s`
}

/**
 * Singular and plural forms of a single word: ies→y, es-strip, and s-strip
 * (guarded against ss/us endings) for plurals; +s, +es after s/x/z/ch/sh,
 * and consonant-y→ies for singulars.
 * @param {string} word
 * @returns {string[]}
 */
function wordVariants(word) {
  const normalized = normalizeWordKey(word)
  if (!normalized) return []
  /** @type {Set<string>} */
  const variants = new Set([normalized])
  const singulars = singularsOf(normalized)
  for (const singular of singulars) variants.add(singular)
  for (const singular of [normalized, ...singulars]) {
    const plural = pluralOf(singular)
    if (plural) variants.add(plural)
  }
  return [...variants]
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
  /** @param {string[]} add */
  const push = (...add) => {
    for (const key of add) if (key && !keys.includes(key)) keys.push(key)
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
        if (phrase) pushCrossKind(phrase)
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
   * Candidates for a surface: cross-kind per variant for a single token,
   * grams for multiword text, and any trope phrases it triggers.
   * @param {string} surface
   */
  const pushSurface = (surface) => {
    const tokens = tokenizeWords(surface)
    if (tokens.length === 1) {
      for (const variant of wordVariants(tokens[0])) pushCrossKind(variant)
    } else if (tokens.length > 1) {
      pushGrams(tokens)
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
  return hits.some((hit) => hitCandidateKeys(hit).some((key) => changed.has(key)))
}

export {
  effectiveKeys,
  hitCandidateKeys,
  hitsIntersect,
  lemmaKey,
  mergeIgnore,
  normalizeWordKey,
  patternKey,
  stampEntry,
  tropeKey,
  wordKey,
}
