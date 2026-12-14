// @ts-strict

import { pieces as textPieces, sentences } from '../core/text.js'
import { hasStructuralHint, structuralInSentence } from './pos-tropes.js'
import { fragmentedIndictment, intactIndictment } from './pos-tropes-indictment.js'
import { nlpFactory, termsOf, typedLemmaOf } from './pos-wink.js'

/** @typedef {import('../core/types.js').Piece} Piece */
/** @typedef {import('../core/types.js').AnnotatedPiece} AnnotatedPiece */
/** @typedef {import('../core/types.js').Term} Term */
/** @typedef {import('../core/types.js').Annotation} Annotation */
/** @typedef {import('../core/types.js').MatchRange} MatchRange */
/** @typedef {import('../core/types.js').CachedSentence} CachedSentence */

const SENTENCE_CACHE_LIMIT = 256
/** @type {Map<string, CachedSentence>} */
const sentenceCache = new Map()

/**
 * Tag and lemma annotations of one parsed sentence slice, one entry per
 * wink term at the term's exact span.
 * @param {Term[]} terms
 * @returns {Annotation[]}
 */
function annotationsOf(terms) {
  return terms.map((term) => ({
    start: term.start,
    end: term.end,
    tags: term.tags,
    lemma: typedLemmaOf(term) ?? '',
  }))
}

/**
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
 * One wink parse of a single sentence slice, fanned out to annotations
 * and structural spans. Results are keyed by the slice string in a
 * bounded LRU so repeated sentences parse once. `structural: false`
 * caches under a separate key, so a later structural caller still
 * computes the structural spans.
 * @param {any} nlp
 * @param {string} slice
 * @param {boolean} [structural]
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
    const terms = termsOf(nlp, slice)
    found.annotations = annotationsOf(terms)
    if (structural && hasStructuralHint(slice)) {
      found.structural = structuralInSentence(slice, terms)
    }
    storeSlice(key, found)
  }
  return found
}

/**
 * @param {CachedSentence} cached
 * @param {MatchRange[]} structural
 * @param {{ legal?: boolean, body?: boolean }} packs
 * @param {number} offset
 * @param {import('../core/types.js').Lane} [lane]
 * @returns {void}
 */
function pushStructural(cached, structural, packs, offset, lane) {
  for (const span of cached.structural) {
    if (span.kind && packs[span.kind] === false) continue
    const match = { ...span, start: span.start + offset, end: span.end + offset }
    if (span.trope === 'indictment' && !intactIndictment(match, lane)) continue
    structural.push(match)
  }
}

/**
 * Annotates pieces inside `range` from a cached slice entry. Exact-span
 * matches take tags and lemma; other-granularity pieces take the largest
 * overlap entry's tags and no lemma.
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
    if (hit) {
      piece.tags = hit.tags
      piece.lemma = hit.lemma
      continue
    }
    /** @type {Annotation | undefined} */
    let best
    let bestOverlap = 0
    for (const entry of cached.annotations) {
      const overlap =
        Math.min(entry.end + range.start, piece.end) -
        Math.max(entry.start + range.start, piece.start)
      if (overlap > bestOverlap) {
        best = entry
        bestOverlap = overlap
      }
    }
    if (best) piece.tags = best.tags
  }
}

/**
 * Annotated pieces and structural spans for the given sentence ranges from
 * one wink parse per sentence. Defaults to every Intl sentence in the
 * text. Blank text returns unannotated pieces without loading wink.
 * Pieces outside the parsed ranges keep empty tags and lemma.
 * @param {string} text
 * @param {{ start: number, end: number }[]} [ranges]
 * @param {{ structural?: boolean, packs?: { legal?: boolean, body?: boolean }, pieces?: Piece[], lane?: import('../core/types.js').Lane }} [options]
 * @returns {Promise<{ pieces: AnnotatedPiece[], structural: MatchRange[] }>}
 */
async function analyzeSentences(text, ranges = sentences(text), options = {}) {
  /** @type {AnnotatedPiece[]} */
  const annotated = (options.pieces ?? textPieces(text)).map((piece) => ({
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
  for (const [at, range] of ranges.entries()) {
    const slice = text.slice(range.start, range.end)
    if (!slice.trim()) continue
    const cached = analyzeSlice(nlp, slice, wantStructural)
    annotateInRange(annotated, cached, range)
    if (!wantStructural) continue
    pushStructural(cached, structural, packs, range.start, options.lane)
    if (packs.legal !== false) {
      const span = fragmentedIndictment(text, ranges, at, options.lane)
      if (span) structural.push(span)
    }
  }
  return { pieces: annotated, structural }
}

export { analyzeSentences }
// biome-ignore lint/performance/noBarrelFile: this module is the public seam importers use; wink adapter and tropes live in their own modules so each export has one home
export { entryLemmas } from './pos-wink.js'
export { STRUCTURAL_DESCRIPTIONS } from './pos-tropes.js'
