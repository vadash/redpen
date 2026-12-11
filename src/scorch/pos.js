// @ts-strict

import { pieces, sentences } from '../core/text.js'
import { hasStructuralHint, structuralInSentence } from './scorch-tropes.js'

/** @typedef {import('../core/types.js').Piece} Piece */
/** @typedef {import('../core/types.js').AnnotatedPiece} AnnotatedPiece */

/**
 * @typedef {Object} Term
 * @property {string} text
 * @property {number} start
 * @property {number} end
 * @property {string[]} tags
 * @property {string} key
 */
/**
 * @typedef {Object} Annotation
 * @property {number} start
 * @property {number} end
 * @property {string[]} tags
 * @property {string} lemma
 */

/** @type {Promise<any> | null} */
let loading = null
// Variable specifier on purpose — a literal pulls the vendored build into tsc's program.
/** @type {string} */
const COMPROMISE_PATH = '../../3rdparty/compromise-14.21.0.mjs'
/** @typedef {{ start: number, end: number, kind?: 'legal' | 'body', trope?: string }} MatchRange */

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

const SENTENCE_CACHE_LIMIT = 256
/**
 * @typedef {Object} CachedSentence
 * @property {Annotation[]} annotations slice-relative annotations
 * @property {MatchRange[]} structural relative spans
 */
/** @type {Map<string, CachedSentence>} */
const sentenceCache = new Map()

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
 * Each phrase transforms on its own clone: `toInfinitive` collapses
 * terms on the shared document, shifting later phrases onto earlier
 * term indexes, so a later phrase's key collides with and overwrites
 * the earlier main verb's entry (`gone` -> `V:muffle`).
 * @param {any} doc
 * @returns {Map<string, string>}
 */
function infinitivesOf(doc) {
  /** @type {Map<string, string>} */
  const byIndex = new Map()
  const count = doc.clone().verbs().length
  // Snapshot every main verb before any transform mutates a clone.
  /** @type {{ at: number, key: string }[]} */
  const mains = []
  for (let at = 0; at < count; at++) {
    const original = doc
      .clone()
      .verbs()
      .eq(at)
      .json()
      .flatMap((sentence) => sentence.terms)
    const main = mainVerbOf(original)
    if (main) mains.push({ at, key: main.index.join(':') })
  }
  for (const { at, key } of mains) {
    const transformed = doc
      .clone()
      .verbs()
      .eq(at)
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
 * Every typed lemma of one term: a `V:` reading, a `N:` reading, or both
 * for zero-derived homographs (`audit`, `smirk`). Entry parses emit both;
 * sentence parses keep only the first via {@link lemmaOf}.
 * @param {Term} term
 * @param {Map<string, string>} infinitives
 * @param {Map<string, string>} singulars
 * @returns {string[]}
 */
function lemmasOf(term, infinitives, singulars) {
  /** @type {string[]} */
  const found = []
  if (term.tags.includes('Verb')) {
    const infinitive = infinitives.get(term.key)
    if (infinitive) found.push(`V:${infinitive.toLowerCase()}`)
  }
  if (term.tags.includes('Noun')) {
    if (term.tags.includes('Plural')) {
      const singular = singulars.get(term.key)
      if (singular) found.push(`N:${singular.toLowerCase()}`)
    } else found.push(`N:${term.text.toLowerCase()}`)
  }
  return found
}

/**
 * Typed lemma of one term: `V:` plus the verb infinitive for verbs,
 * `N:` plus the singular for nouns. The prefix keeps readings apart,
 * so a verb entry (`logged` -> `V:log`) never matches the noun `log`.
 * Returns null for other parts of speech and for terms whose
 * transform produced no entry. Sentence parses keep this strict
 * first reading; entry parses use {@link lemmasOf} for both readings.
 * @param {Term} term
 * @param {Map<string, string>} infinitives
 * @param {Map<string, string>} singulars
 * @returns {string | null}
 */
function lemmaOf(term, infinitives, singulars) {
  return lemmasOf(term, infinitives, singulars)[0] ?? null
}

/**
 * Infinitive and singular transforms for a parsed document, each run only when a term needs it. `agree:false` stops an inserted article from reusing the plural term index.
 * @param {any} doc
 * @param {Term[]} terms
 * @returns {{ infinitives: Map<string, string>, singulars: Map<string, string> }}
 */
function transformsOf(doc, terms) {
  const infinitives = terms.some((term) => term.tags.includes('Verb'))
    ? infinitivesOf(doc)
    : new Map()
  const singulars = terms.some((term) => term.tags.includes('Noun') && term.tags.includes('Plural'))
    ? transformedByIndex(doc, (subject) => subject.nouns().toSingular({ agree: false }))
    : new Map()
  return { infinitives, singulars }
}

/**
 * @param {any} nlp
 * @param {string} text
 * @returns {{ terms: Term[], infinitives: Map<string, string>, singulars: Map<string, string> }}
 */
function parseLemmas(nlp, text) {
  const doc = nlp(text)
  const terms = termsOf(doc)
  const { infinitives, singulars } = transformsOf(doc, terms)
  return { terms, infinitives, singulars }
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
  'billing',
  'banking',
  'banked',
  'bank',
  'sustained',
  'accounting',
  'financing',
  'balance',
  'claim',
  'claims',
  'permit',
  'judge',
  'judges',
  'appeal',
  'appeals',
  'witness',
  'account',
  'accounts',
  'charged',
  'pardoned',
  'pardoning',
  'pardons',
  'rulings',
  'sentenced',
  'sentencing',
  'summons',
  'summonses',
  'suspect',
  'suspected',
  'suspects',
  'sworn',
  'void',
  'voided',
  'warrant',
  'warranted',
  'warrants',
  'witnessed',
  'witnesses',
  'witnessing',
  'arch',
  'arched',
  'arching',
  'brand',
  'branded',
  'branding',
  'buck',
  'bucked',
  'bucking',
  'cascade',
  'cascaded',
  'cascading',
  'drench',
  'drenched',
  'drenching',
  'charge',
  'climax',
  'climaxed',
  'climaxing',
  'crave',
  'craved',
  'craving',
  'crest',
  'crested',
  'cresting',
  'grind',
  'grinding',
  'narcotic',
  'passion',
  'peaking',
  'pliant',
  'possessed',
  'predatory',
  'profane',
  'punishing',
  'purring',
  'ragged',
  'ravenous',
  'ravished',
  'red-hot',
  'restraint',
  'savage',
  'sinful',
  'sizzling',
  'smoldering',
  'spark',
  'steamy',
  'submission',
  'surrendered',
  'torrid',
  'undone',
  'voracious',
  'white-hot',
  'worshiped',
  'slick',
])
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
      const foundLemmas = lemmasOf(term, infinitives, singulars)
      if (foundLemmas.length === 0) continue
      for (const lemma of foundLemmas) lemmas.add(lemma)
      break
    }
  }
  return lemmas
}

// The word list is settings, so it barely changes between replies; keying
// on the joined entries turns every later reply into a Map hit instead of
// a re-parse of every entry. The promise is cached so concurrent callers
// share one parse; a rejection evicts itself so the next call retries.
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
    cached.catch(() => {
      if (entryLemmaCache.get(key) === cached) entryLemmaCache.delete(key)
    })
  } else {
    // Touch to most-recently-used, mirroring `cachedSlice`.
    entryLemmaCache.delete(key)
    entryLemmaCache.set(key, cached)
  }
  return new Set(await cached)
}

/**
 * Tag and lemma annotations of one parsed sentence slice, relative to the
 * slice. Each word fragment of a term (`pieces()` splits contractions and
 * hyphenated words inside one term, `I'm` -> `I` + `m`) carries the term's
 * tags so pieces binding by span still see them. Lemmas stay on the whole
 * term span only.
 * @param {any} doc
 * @param {Term[]} terms
 * @returns {Annotation[]}
 */
function annotationsOf(doc, terms) {
  /** @type {Annotation[]} */
  const annotations = []
  if (terms.length === 0) return annotations
  const { infinitives, singulars } = transformsOf(doc, terms)
  for (const term of terms) {
    annotations.push({
      start: term.start,
      end: term.end,
      tags: term.tags,
      lemma: lemmaOf(term, infinitives, singulars) ?? '',
    })
    for (const piece of pieces(term.text)) {
      if (!piece.word || (piece.start === 0 && piece.end === term.text.length)) continue
      annotations.push({
        start: term.start + piece.start,
        end: term.start + piece.end,
        tags: term.tags,
        lemma: '',
      })
    }
  }
  return annotations
}

/**
 * Cache hit for `key`, touched to most-recently-used, or undefined.
 * @param {string} key
 * @returns {CachedSentence | undefined}
 */
function cachedSlice(key) {
  const hit = sentenceCache.get(key)
  if (!hit) return undefined
  sentenceCache.delete(key)
  sentenceCache.set(key, hit)
  return hit
}

/**
 * Stores `found` under `key`, evicting the least-recently-used entry past the bound.
 * @param {string} key
 * @param {CachedSentence} found
 * @returns {void}
 */
function storeSlice(key, found) {
  sentenceCache.set(key, found)
  if (sentenceCache.size > SENTENCE_CACHE_LIMIT) {
    const oldest = sentenceCache.keys().next().value
    if (oldest !== undefined) sentenceCache.delete(oldest)
  }
}

/**
 * One compromise parse of a single sentence slice, fanned out to
 * annotations and structural spans. Results are keyed by the slice string in
 * a bounded LRU so repeated sentences across pieces, lanes, and replies
 * parse once. Relative spans keep the entry offset-independent; binding a
 * piece adds the sentence start back.
 * @param {any} nlp
 * @param {string} slice
 * @param {boolean} [structural] Compute structural trope spans; false caches a plain entry under a separate key, so a later structural caller still computes them.
 * @returns {CachedSentence}
 */
function analyzeSlice(nlp, slice, structural = true) {
  if (!structural) {
    const warm = cachedSlice(`s:${slice}`)
    if (warm) return warm
  }
  const key = structural ? `s:${slice}` : `p:${slice}`
  const hit = cachedSlice(key)
  if (hit) return hit
  /** @type {CachedSentence} */
  const found = { annotations: [], structural: [] }
  if (slice.trim()) {
    const doc = nlp(slice)
    const terms = termsOf(doc)
    found.annotations = annotationsOf(doc, terms)
    if (structural && hasStructuralHint(slice)) {
      found.structural = structuralInSentence(slice, terms, doc)
    }
    storeSlice(key, found)
  }
  return found
}

/**
 * Append cached structural spans rebased by `offset`, filtered by pack.
 * @param {CachedSentence} cached
 * @param {MatchRange[]} structural
 * @param {{ legal?: boolean, body?: boolean }} packs
 * @param {number} offset
 * @returns {void}
 */
function pushStructural(cached, structural, packs, offset) {
  for (const span of cached.structural) {
    if (span.kind && packs[span.kind] === false) continue
    structural.push({
      start: span.start + offset,
      end: span.end + offset,
      kind: span.kind,
      ...(span.trope ? { trope: span.trope } : {}),
    })
  }
}
/**
 * Annotates the pieces inside `range` from a cached slice entry, matching
 * on exact span rebased by the range start.
 * @param {AnnotatedPiece[]} annotated
 * @param {CachedSentence} cached
 * @param {{ start: number, end: number }} range
 * @returns {void}
 */
function annotateInRange(annotated, cached, range) {
  for (const piece of annotated) {
    if (piece.start < range.start || piece.start >= range.end) continue
    const hit = cached.annotations.find(
      (entry) => entry.start + range.start === piece.start && entry.end + range.start === piece.end,
    )
    if (!hit) continue
    piece.tags = hit.tags
    piece.lemma = hit.lemma
  }
}
/**
 * Annotated pieces and structural spans for the given sentence ranges from
 * one compromise parse per sentence. Defaults to every Intl sentence in
 * the text. Blank text (or no ranges) returns unannotated pieces without
 * loading compromise. Only the given ranges are parsed, so callers pass
 * just the sentences holding a piece when they need only piece
 * annotations. `options.pieces` supplies the pieces to annotate at the
 * caller's granularity; it defaults to `pieces(text)`. Pieces outside
 * the parsed ranges keep empty tags and lemma.
 * @param {string} text
 * @param {{ start: number, end: number }[]} [ranges]
 * @param {{ structural?: boolean, packs?: { legal?: boolean, body?: boolean }, pieces?: Piece[] }} [options] `structural: false` skips trope spans for callers that discard them; `packs` filters spans by kind.
 * @returns {Promise<{ pieces: AnnotatedPiece[], structural: MatchRange[] }>}
 */
async function analyzeSentences(text, ranges = sentences(text), options = {}) {
  /** @type {AnnotatedPiece[]} */
  const annotated = (options.pieces ?? pieces(text)).map((piece) => ({
    ...piece,
    tags: /** @type {string[]} */ ([]),
    lemma: '',
  }))
  /** @type {MatchRange[]} */
  const structural = []
  if (ranges.length === 0 || !text.trim()) return { pieces: annotated, structural }
  const packs = options.packs ?? {}
  const wantStructural =
    options.structural !== false && (packs.legal !== false || packs.body !== false)
  const nlp = await nlpFactory()
  for (const range of ranges) {
    const slice = text.slice(range.start, range.end)
    if (!slice.trim()) continue
    const cached = analyzeSlice(nlp, slice, wantStructural)
    annotateInRange(annotated, cached, range)
    if (options.structural !== false) pushStructural(cached, structural, packs, range.start)
  }
  return { pieces: annotated, structural }
}

export { entryLemmas, analyzeSentences }
