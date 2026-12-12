// @ts-strict

import { NEGATION_PART, isNoun } from './pos-tags.js'

/**
 * @typedef {Object} Term
 * @property {string} text
 * @property {number} start
 * @property {number} end
 * @property {boolean} word always true, so a Term satisfies AnnotatedPiece for the pos-tags predicates
 * @property {string[]} tags UPOS label only, when the span aligns with the source text
 * @property {string} lemma lowercased winkLemma
 * @property {string} pos wink Universal POS tag
 * @property {string} winkLemma
 * @property {boolean} aligned span slices back to the wink token value
 * @property {boolean} head verb-phrase head reading
 */

/** @type {Promise<any> | null} */
let loading = null
// Variable specifier on purpose — a literal pulls the vendored build into tsc's program.
/** @type {string} */
const WINK_PATH = '../../3rdparty/wink-nlp-2.4.0.mjs'

/**
 * Sole importer of the vendored wink build. The import runs on first
 * use only. A rejected load stays cached, so a failed load stays failed.
 * The bundle default-exports an instantiated wink instance, so callers
 * parse with `nlp.readDoc(text)`.
 * @returns {Promise<any>}
 */
async function nlpFactory() {
  loading ??= import(WINK_PATH)
  try {
    const loaded = await loading
    return loaded.default
  } catch (error) {
    // Asset failures carry one marker so callers abort instead of
    // failing open on a missing parse, matching the UD loader.
    if (error !== null && typeof error === 'object') {
      const marked = /** @type {{ code?: string }} */ (error)
      if (marked.code === undefined) marked.code = 'REDPEN_ASSET'
    }
    throw error
  }
}

/**
 * @typedef {Object} RawToken
 * @property {string} text source slice at the token span
 * @property {number} start
 * @property {number} end
 * @property {string} pos wink Universal POS tag
 * @property {string} winkLemma
 * @property {boolean} aligned the source slice equals the wink token value
 */
// Pieces carry the wink UPOS label only. The older consumer readings
// (verb, possessive, and the rest) come from the pos-tags
// predicates, which derive them from the label, surface, and lemma.
// Word pieces with no overlapping wink term stay untagged.

/**
 * First token scanning back from `at` within `window`, skipping adverbs,
 * negated particles, and optionally auxiliaries. Null when none qualifies
 * inside the window.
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
 * Whether the token at `at` is the head of its verb phrase: no other verb
 * governs it. Auxiliaries above it do not claim the head reading.
 * @param {RawToken[]} raw
 * @param {number} at
 * @returns {boolean}
 */
function isVerbHead(raw, at) {
  return prevSkipping(raw, at, 4, true)?.pos !== 'VERB'
}

/**
 * Lemma of a sentence-initial proper token from its lowercase alone:
 * the lowercase surface lemmatizes as the common noun it is, when wink
 * reads it as a noun at all. Null when it does not, or when the
 * lowercase form is already the value.
 * @param {any} nlp
 * @param {string} value
 * @param {string} fallback wink lemma of the capitalized token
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
 * Terms of one wink parse with character spans. Wink carries no offsets,
 * so spans accumulate `precedingSpaces` plus each token value; a token
 * whose span does not slice back to its value stays untagged.
 * @param {any} nlp instantiated wink instance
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
    // Punctuation stays out of the term list: the validators read gaps
    // between terms for commas, and commas were never terms before.
    const pos = poses[at] ?? 'X'
    if (pos === 'SPACE' || pos === 'PUNCT') continue
    const aligned = text.slice(start, end) === value
    raw.push({
      text: text.slice(start, end),
      start,
      end,
      pos,
      // A sentence-initial PROPN lemma is only the lowercased surface
      // (`Knuckles` -> `knuckles`); a lowercase re-parse lemmatizes the
      // common noun (`knuckles` -> `knuckle`) when wink reads it as one.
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
 * Typed lemma of one wink term: `V:` plus the wink lemma for a verb
 * phrase head, `N:` plus the wink lemma for a noun reading. The prefix
 * keeps readings apart, so a verb entry (`logged` -> `V:log`) never
 * matches the noun `log`. Wink lemmas are already base forms (verbs)
 * and singulars (nouns), so no transform pass runs. Auxiliaries carry
 * no lemma, mirroring the old sentence parses where only a verb phrase
 * head claimed one. Returns null for other parts of speech, for terms
 * whose span does not align with the source text, and for verbs that
 * follow another verb in their phrase (complements, not heads).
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

/**
 * Entry forms whose base is a common word of another meaning, or whose inflections are ordinary verbs in another reading: lemmatizing them would reach the base in the other part of speech, so they keep their exact match only. Listing the base form lemmatizes the base itself.
 * @type {ReadonlySet<string>}
 */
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
 * Typed lemmas of whole words parsed in three frames: alone, after
 * `to`, and after `the`. A bare zero-derived word (`smell`, `claim`)
 * carries one reading alone, so the verb frame and the noun frame
 * together give both readings; an inflected form keeps the reading
 * every frame agrees on (`clauses` stays a noun). Trap entries emit
 * no lemma in any frame. Words with no verb or noun reading in a
 * frame contribute nothing from that frame.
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
    for (const frame of [word, `to ${word}`, `the ${word}`]) {
      const found = lemmaInFrame(nlp, frame, target)
      if (found) lemmas.add(found)
    }
  }
  return lemmas
}

// The word list is settings, so it barely changes between replies; keying
// on the joined entries turns every later reply into a Map hit instead of
// a re-parse of every entry. The promise is cached so concurrent callers
// share one parse. A rejection stays cached, so a failed parse stays failed.
// Bounded like `sentenceCache`: iterative editing of the word list would
// otherwise retain every intermediate list for the session.
const ENTRY_LEMMA_CACHE_LIMIT = 256
/** @type {Map<string, Promise<Set<string>>>} */
const entryLemmaCache = new Map()

/**
 * Cached {@link computeEntryLemmas}. Callers get a copy, so mutating the
 * result cannot poison the cache.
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
    // Touch to most-recently-used, mirroring `cachedSlice`.
    entryLemmaCache.delete(key)
    entryLemmaCache.set(key, cached)
  }
  return new Set(await cached)
}

export { entryLemmas, nlpFactory, termsOf, typedLemmaOf }
