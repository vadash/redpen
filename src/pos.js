// @ts-strict

import { sentences } from './text.js'

/**
 * @typedef {Object} WordPiece
 * @property {number} start
 * @property {number} end
 * @typedef {Object} Term
 * @property {string} text
 * @property {number} start
 * @property {number} end
 * @property {string[]} tags
 * @property {string} key
 */

/** @type {Promise<any> | null} */
let loading = null
// Variable specifier on purpose — a literal pulls the vendored build into tsc's program.
/** @type {string} */
const COMPROMISE_PATH = '../3rdparty/compromise-14.21.0.mjs'

/**
 * Sole importer of the vendored compromise build. The import runs on first
 * use only; a rejected load clears the cache so the next attempt retries
 * instead of serving a permanently rejected promise.
 * @returns {Promise<any>}
 */
async function nlpFactory() {
  loading ??= import(COMPROMISE_PATH)
  try {
    const loaded = await loading
    return loaded.default
  } catch (error) {
    loading = null
    throw error
  }
}

/**
 * Terms of a parsed document with character spans, walked from the
 * pre+text+post partition so offsets index the original text.
 * @param {any} doc
 * @returns {Term[]}
 */
function termsOf(doc) {
  /** @type {Term[]} */
  const terms = []
  let offset = 0
  for (const sentence of doc.json()) {
    for (const term of sentence.terms) {
      const start = offset + term.pre.length
      terms.push({
        text: term.text,
        start,
        end: start + term.text.length,
        tags: [...term.tags],
        key: term.index.join(':'),
      })
      offset += term.pre.length + term.text.length + term.post.length
    }
  }
  return terms
}

/**
 * Transformed term text by term index. The transform runs on a clone
 * because selections mutate the terms they touch, which would corrupt
 * the spans and tags captured from the original parse.
 * @param {any} doc
 * @param {(doc: any) => any} apply
 * @returns {Map<string, string>}
 */
function transformedByIndex(doc, apply) {
  /** @type {Map<string, string>} */
  const byIndex = new Map()
  for (const sentence of apply(doc.clone()).json()) {
    for (const term of sentence.terms) {
      byIndex.set(term.index.join(':'), term.text)
    }
  }
  return byIndex
}

/**
 * First Verb term that is neither Auxiliary nor Particle: the head
 * of a verb phrase. A later Verb term is a complement, not the head,
 * so the head claims the phrase infinitive and the complement gets
 * no lemma.
 * The infinitive marker `to` is excluded too: after the transform it
 * can carry a Verb tag and would otherwise claim the infinitive.
 * @param {any[]} terms
 * @returns {any}
 */
function mainVerbOf(terms) {
  return terms.find(
    (term) =>
      term.text.toLowerCase() !== 'to' &&
      term.tags.includes('Verb') &&
      !term.tags.includes('Auxiliary') &&
      !term.tags.includes('Particle'),
  )
}

/**
 * Infinitive by main verb term index. A document-wide toInfinitive
 * collapses an auxiliary phrase onto the auxiliary term, so run the
 * transform per verb phrase and map the result onto the main term:
 * the first Verb term that is neither Auxiliary nor Particle. The
 * transformed phrase sometimes retags the infinitive with a noun
 * reading, so fall back to the first term that is neither Auxiliary,
 * Particle, Adverb, nor Negative.
 * @param {any} doc
 * @returns {Map<string, string>}
 */
function infinitivesOf(doc) {
  /** @type {Map<string, string>} */
  const byIndex = new Map()
  // One clone for the whole document, not one per verb phrase: phrases are
  // disjoint term ranges, so transforms accumulate safely on the clone and
  // the caller's document stays pristine for the singular transform.
  const verbs = doc.clone().verbs()
  const count = verbs.length
  for (let at = 0; at < count; at++) {
    const phrase = verbs.eq(at)
    const original = phrase.json().flatMap((sentence) => sentence.terms)
    const main = mainVerbOf(original)
    if (!main) continue
    const key = main.index.join(':')
    const transformed = phrase
      .toInfinitive()
      .json()
      .flatMap((sentence) => sentence.terms)
    const infinitive =
      mainVerbOf(transformed) ??
      transformed.find(
        (term) =>
          !term.tags.includes('Auxiliary') &&
          !term.tags.includes('Particle') &&
          !term.tags.includes('Adverb') &&
          !term.tags.includes('Negative'),
      )
    if (infinitive) byIndex.set(key, infinitive.text)
  }
  return byIndex
}

/**
 * Typed lemma of one term: `V:` plus the verb infinitive for verbs,
 * `N:` plus the singular for nouns. The prefix keeps readings apart,
 * so a verb entry (`logged` -> `V:log`) never matches the noun `log`.
 * Returns null for other parts of speech and for terms whose
 * transform produced no entry.
 * @param {Term} term
 * @param {Map<string, string>} infinitives
 * @param {Map<string, string>} singulars
 * @returns {string | null}
 */
function lemmaOf(term, infinitives, singulars) {
  if (term.tags.includes('Verb')) {
    const infinitive = infinitives.get(term.key)
    return infinitive ? `V:${infinitive.toLowerCase()}` : null
  }
  if (term.tags.includes('Noun')) {
    if (term.tags.includes('Plural')) {
      const singular = singulars.get(term.key)
      return singular ? `N:${singular.toLowerCase()}` : null
    }
    return `N:${term.text.toLowerCase()}`
  }
  return null
}

/**
 * @param {any} nlp
 * @param {string} text
 * @returns {{ terms: Term[], infinitives: Map<string, string>, singulars: Map<string, string> }}
 */
function parseLemmas(nlp, text) {
  const doc = nlp(text)
  const terms = termsOf(doc)
  const infinitives = terms.some((term) => term.tags.includes('Verb'))
    ? infinitivesOf(doc)
    : new Map()
  // agree:false stops an inserted article from reusing the plural term index.
  const singulars = terms.some((term) => term.tags.includes('Noun') && term.tags.includes('Plural'))
    ? transformedByIndex(doc, (subject) => subject.nouns().toSingular({ agree: false }))
    : new Map()
  return { terms, infinitives, singulars }
}

/**
 * Entry forms whose base is a common word of another meaning (`log` the
 * wood, `note` the message, `fine` the penalty): lemmatizing them would
 * reach the base in another part of speech. They keep their exact match
 * only; listing the base form lemmatizes the base itself.
 * @type {ReadonlySet<string>}
 */
const TRAP_ENTRIES = new Set(['fined', 'logged', 'noted'])

/**
 * Typed lemmas of whole words parsed on their own: each word is tagged
 * without sentence context, so a plural entry and its singular reply
 * form (and the reverse) converge on the same lemma, within the part
 * of speech the bare word carries. Words with no verb or noun reading
 * contribute nothing.
 * @param {string[]} words
 * @returns {Promise<Set<string>>}
 */
async function computeEntryLemmas(words) {
  const nlp = await nlpFactory()
  /** @type {Set<string>} */
  const lemmas = new Set()
  for (const word of words) {
    if (TRAP_ENTRIES.has(word.toLowerCase())) continue
    const { terms, infinitives, singulars } = parseLemmas(nlp, word)
    for (const term of terms) {
      if (!term.text) continue
      const lemma = lemmaOf(term, infinitives, singulars)
      if (lemma) {
        lemmas.add(lemma)
        break
      }
    }
  }
  return lemmas
}

// The word list is settings, so it barely changes between replies; keying
// on the joined entries turns every later reply into a Map hit instead of
// a re-parse of every entry. The promise is cached so concurrent callers
// share one parse; a rejection evicts itself so the next call retries.
/** @type {Map<string, Promise<Set<string>>>} */
const entryLemmaCache = new Map()

/**
 * Cached {@link computeEntryLemmas}. Callers get a copy, so mutating the
 * result cannot poison the cache.
 * @param {string[]} words
 * @returns {Promise<Set<string>>}
 */
export async function entryLemmas(words) {
  const key = words.join('\0')
  let cached = entryLemmaCache.get(key)
  if (!cached) {
    cached = computeEntryLemmas(words)
    entryLemmaCache.set(key, cached)
    cached.catch(() => {
      if (entryLemmaCache.get(key) === cached) entryLemmaCache.delete(key)
    })
  }
  return new Set(await cached)
}

/**
 * Typed lemma per word piece, aligned with the input pieces. A piece
 * gets a lemma only when a term span equals the piece span exactly, so
 * the caller's tokenization stays authoritative and POS only annotates
 * it. Pieces with no matching verb or noun term get null. Blank text
 * (or no pieces) returns nulls without loading or parsing anything.
 * Only sentences holding a piece are parsed, one at a time, so every
 * clone and transform inside the parse stays within a single sentence
 * instead of scaling with the whole reply per verb phrase.
 * @param {string} text
 * @param {WordPiece[]} wordPieces
 * @returns {Promise<(string | null)[]>}
 */
export async function pieceLemmas(text, wordPieces) {
  if (wordPieces.length === 0 || !text.trim()) return wordPieces.map(() => null)
  const nlp = await nlpFactory()
  const ranges = sentences(text)
  /** @type {Set<number>} */
  const needed = new Set()
  for (const piece of wordPieces) {
    const at = ranges.findIndex((range) => piece.start >= range.start && piece.start < range.end)
    if (at >= 0) needed.add(at)
  }
  /** @type {Map<string, string>} */
  const bySpan = new Map()
  for (const at of needed) {
    const range = ranges[at]
    if (!range) continue
    const { terms, infinitives, singulars } = parseLemmas(nlp, text.slice(range.start, range.end))
    for (const term of terms) {
      const lemma = lemmaOf(term, infinitives, singulars)
      if (lemma) bySpan.set(`${term.start + range.start}:${term.end + range.start}`, lemma)
    }
  }
  return wordPieces.map((piece) => bySpan.get(`${piece.start}:${piece.end}`) ?? null)
}
