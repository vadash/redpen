// @ts-strict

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
  const count = doc.clone().verbs().length
  for (let at = 0; at < count; at++) {
    const phrase = doc.clone().verbs().eq(at)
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
 * Lemma of one term: the verb infinitive for verbs, the singular for
 * nouns. Returns null for other parts of speech and for terms whose
 * transform produced no entry.
 * @param {Term} term
 * @param {Map<string, string>} infinitives
 * @param {Map<string, string>} singulars
 * @returns {string | null}
 */
function lemmaOf(term, infinitives, singulars) {
  if (term.tags.includes('Verb')) {
    const infinitive = infinitives.get(term.key)
    return infinitive ? infinitive.toLowerCase() : null
  }
  if (term.tags.includes('Noun')) {
    if (term.tags.includes('Plural')) {
      const singular = singulars.get(term.key)
      return singular ? singular.toLowerCase() : null
    }
    return term.text.toLowerCase()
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
 * Lemmas of whole words parsed on their own: each word is tagged without
 * sentence context, so a plural entry and its singular reply form (and
 * the reverse) converge on the same lemma. Words with no verb or noun
 * reading contribute nothing.
 * @param {string[]} words
 * @returns {Promise<Set<string>>}
 */
export async function entryLemmas(words) {
  const nlp = await nlpFactory()
  /** @type {Set<string>} */
  const lemmas = new Set()
  for (const word of words) {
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

/**
 * Lemma per word piece, aligned with the input pieces. A piece gets a
 * lemma only when a term span equals the piece span exactly, so the
 * caller's tokenization stays authoritative and POS only annotates it.
 * Pieces with no matching verb or noun term get null.
 * @param {string} text
 * @param {WordPiece[]} wordPieces
 * @returns {Promise<(string | null)[]>}
 */
export async function pieceLemmas(text, wordPieces) {
  const nlp = await nlpFactory()
  const { terms, infinitives, singulars } = parseLemmas(nlp, text)
  /** @type {Map<string, string>} */
  const bySpan = new Map()
  for (const term of terms) {
    const lemma = lemmaOf(term, infinitives, singulars)
    if (lemma) bySpan.set(`${term.start}:${term.end}`, lemma)
  }
  return wordPieces.map((piece) => bySpan.get(`${piece.start}:${piece.end}`) ?? null)
}
