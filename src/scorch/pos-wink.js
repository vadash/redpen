// @ts-strict

// WINK_PATH stays a variable specifier because a literal would pull
// the vendored build into the type checker program.

import { NEGATION_PART, isNoun } from './pos-tags.js'

/** @typedef {import('../core/types.js').Term} Term */
/** @typedef {import('../core/types.js').RawToken} RawToken */
/** @typedef {import('../core/types.js').CodedError} CodedError */

/** @type {Promise<any> | null} */
let loading = null
/** @type {string} */
const WINK_PATH = '../../3rdparty/wink-nlp-2.4.0.mjs'

/**
 * Sole importer of the vendored wink build. A rejected load stays cached.
 * Load failures carry the `REDPEN_ASSET` code so callers abort instead
 * of failing open on a missing parse.
 * @returns {Promise<any>}
 */
async function nlpFactory() {
  loading ??= import(WINK_PATH)
  try {
    const loaded = await loading
    return loaded.default
  } catch (error) {
    if (error !== null && typeof error === 'object') {
      const marked = /** @type {CodedError} */ (error)
      if (marked.code === undefined) marked.code = 'REDPEN_ASSET'
    }
    throw error
  }
}

/**
 * @param {RawToken[]} raw
 * @param {number} at
 * @param {number} window
 * @param {boolean} skipAux
 * @returns {RawToken | null}
 */
function prevSkipping(raw, at, window, skipAux) {
  for (let k = at - 1; k >= 0 && at - k <= window; k--) {
    const token = /** @type {RawToken} */ (raw[k])
    if (token.pos === 'ADV') continue
    if (token.pos === 'PART' && NEGATION_PART.test(token.text.toLowerCase())) continue
    if (skipAux && token.pos === 'AUX') continue
    return token
  }
  return null
}

/**
 * @param {RawToken[]} raw
 * @param {number} at
 * @returns {boolean}
 */
function isVerbHead(raw, at) {
  return prevSkipping(raw, at, 4, true)?.pos !== 'VERB'
}

/**
 * Re-parses the lowercase surface so a sentence-initial proper token
 * (`Knuckles`) lemmatizes as the common noun (`knuckle`) when wink
 * reads it as a noun.
 * @param {any} nlp
 * @param {string} value
 * @param {string} fallback
 * @returns {string | null}
 */
function lowercaseLemma(nlp, value, fallback) {
  const lower = value.toLowerCase()
  if (lower === value) return null
  const doc = nlp.readDoc(lower)
  const { its } = nlp
  const poses = /** @type {string[]} */ (doc.tokens().out(its.pos))
  if ((poses[0] ?? '') !== 'NOUN') return null
  const lemmas = /** @type {string[]} */ (doc.tokens().out(its.lemma))
  return lemmas[0] ?? fallback
}

/**
 * Terms of one wink parse with character spans. Wink carries no
 * offsets, so spans accumulate preceding spaces plus each token value.
 * Punctuation stays out of the term list because validators read the
 * gaps between terms for commas.
 * @param {any} nlp
 * @param {string} text
 * @returns {Term[]}
 */
function termsOf(nlp, text) {
  const doc = nlp.readDoc(text)
  const { its } = nlp
  const values = /** @type {string[]} */ (doc.tokens().out(its.value))
  const poses = /** @type {string[]} */ (doc.tokens().out(its.pos))
  const lemmas = /** @type {string[]} */ (doc.tokens().out(its.lemma))
  const spaces = /** @type {string[]} */ (doc.tokens().out(its.precedingSpaces))
  /** @type {RawToken[]} */
  const raw = []
  let offset = 0
  for (let at = 0; at < values.length; at++) {
    const value = values[at] ?? ''
    const start = offset + (spaces[at] ?? '').length
    const end = start + value.length
    offset = end
    const pos = poses[at] ?? 'X'
    if (pos === 'SPACE' || pos === 'PUNCT') continue
    const aligned = text.slice(start, end) === value
    raw.push({
      text: text.slice(start, end),
      start,
      end,
      pos,
      winkLemma:
        raw.length === 0 && pos === 'PROPN'
          ? (lowercaseLemma(nlp, value, lemmas[at] ?? '') ?? lemmas[at] ?? '')
          : (lemmas[at] ?? ''),
      aligned,
    })
  }
  return raw.map((token, at) => ({
    text: token.text,
    start: token.start,
    end: token.end,
    word: true,
    pos: token.pos,
    winkLemma: token.winkLemma,
    lemma: token.winkLemma.toLowerCase(),
    aligned: token.aligned,
    head: token.pos === 'VERB' && isVerbHead(raw, at),
    tags: token.aligned ? [token.pos] : [],
  }))
}

/**
 * Typed lemma of one wink term: `V:` for a verb phrase head, `N:` for
 * a noun. The prefix keeps readings apart, so `V:log` never matches
 * noun `log`. Null otherwise.
 * @param {Term} term
 * @returns {string | null}
 */
function typedLemmaOf(term) {
  if (!term.aligned) return null
  const lemma = term.winkLemma.toLowerCase()
  if (!lemma) return null
  if (term.pos === 'VERB') return term.head ? `V:${lemma}` : null
  if (isNoun(term)) return `N:${lemma}`
  return null
}

/** @type {ReadonlySet<string>} */
const TRAP_ENTRIES = new Set([
  'fined',
  'logged',
  'noted',
  'hearing',
  'ruling',
  'binding',
  'filing',
  'filed',
  'sustained',
  'sentenced',
  'sentencing',
  'sworn',
])

/** @type {ReadonlySet<string>} */
const NOUN_ONLY_ENTRIES = new Set([
  'permit',
  'judge',
  'judges',
  'bill',
  'bills',
  'court',
  'courts',
  'receipt',
  'receipts',
])

/**
 * Typed lemma of the first term matching `target` in one frame, or null
 * when no term matches or the matching term carries no typed lemma.
 * @param {any} nlp
 * @param {string} frame
 * @param {string} target
 * @returns {string | null}
 */
function lemmaInFrame(nlp, frame, target) {
  for (const term of termsOf(nlp, frame)) {
    if (term.text.toLowerCase() !== target) continue
    return typedLemmaOf(term)
  }
  return null
}

/**
 * Typed lemmas of whole words in three frames: alone, after `to`, and
 * after `the`. Trap entries emit no lemma because lemmatizing would
 * reach the other part of speech, so they keep exact match only.
 * Noun-only entries emit just their noun lemma, because their verb
 * frames reach ordinary forms such as `permits` or `judging`.
 * @param {string[]} words
 * @returns {Promise<Set<string>>}
 */
async function computeEntryLemmas(words) {
  const nlp = await nlpFactory()
  /** @type {Set<string>} */
  const lemmas = new Set()
  for (const word of words) {
    if (TRAP_ENTRIES.has(word.toLowerCase())) continue
    const target = word.toLowerCase()
    const nounOnly = NOUN_ONLY_ENTRIES.has(target)
    for (const frame of [word, `to ${word}`, `the ${word}`]) {
      const found = lemmaInFrame(nlp, frame, target)
      if (found && (!nounOnly || found.startsWith('N:'))) lemmas.add(found)
    }
  }
  return lemmas
}

const ENTRY_LEMMA_CACHE_LIMIT = 1024
/** @type {Map<string, Promise<Set<string>>>} */
const entryLemmaCache = new Map()

/**
 * Cached {@link computeEntryLemmas}. Callers get a copy, so mutating the
 * result cannot poison the cache. A rejected parse stays cached, so a
 * failed entry parse stays failed.
 * @param {string[]} words
 * @returns {Promise<Set<string>>}
 */
async function entryLemmas(words) {
  const key = words.join('\0')
  let cached = entryLemmaCache.get(key)
  if (!cached) {
    cached = computeEntryLemmas(words)
    entryLemmaCache.set(key, cached)
    if (entryLemmaCache.size > ENTRY_LEMMA_CACHE_LIMIT) {
      const oldest = entryLemmaCache.keys().next().value
      if (oldest !== undefined) entryLemmaCache.delete(oldest)
    }
  } else {
    entryLemmaCache.delete(key)
    entryLemmaCache.set(key, cached)
  }
  return new Set(await cached)
}

export { entryLemmas, nlpFactory, termsOf, typedLemmaOf }
