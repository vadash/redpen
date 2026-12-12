// @ts-strict

import { pieces as textPieces, sentences } from '../core/text.js'
import { hasStructuralHint, structuralInSentence } from './pos-tropes.js'
import { nlpFactory, termsOf, typedLemmaOf } from './pos-wink.js'

/** @typedef {import('../core/types.js').Piece} Piece */
/** @typedef {import('../core/types.js').AnnotatedPiece} AnnotatedPiece */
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
/**
 * @typedef {Object} Annotation
 * @property {number} start
 * @property {number} end
 * @property {string[]} tags
 * @property {string} lemma
 */
/** @typedef {{ start: number, end: number, kind?: 'legal' | 'body', trope?: string }} MatchRange */

const SENTENCE_CACHE_LIMIT = 256
/**
 * @typedef {Object} CachedSentence
 * @property {Annotation[]} annotations slice-relative annotations
 * @property {MatchRange[]} structural relative spans
 */
/** @type {Map<string, CachedSentence>} */
const sentenceCache = new Map()

/**
 * Tag and lemma annotations of one parsed sentence slice, relative to the
 * slice, one entry per wink term at the term's exact span. Pieces at a
 * different granularity (contraction fragments inside a term, or a
 * segment-word span covering several terms) bind in `annotateInRange`.
 * @param {Term[]} terms slice-relative wink terms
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
 * One wink parse of a single sentence slice, fanned out to annotations
 * and structural spans. Results are keyed by the slice string in a
 * bounded LRU so repeated sentences across pieces, lanes, and replies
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
 * on exact span rebased by the range start. A piece at another
 * granularity (a `textPieces` fragment inside a term, or a `segmentWords`
 * span covering several terms) takes the tags of its largest-overlap
 * entry and no lemma, so fragments claim no whole term's lemma while
 * contraction spans (`didn't`, `knight's`) still get a reading.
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
 * text. Blank text (or no ranges) returns unannotated pieces without
 * loading wink. Only the given ranges are parsed, so callers pass just
 * the sentences holding a piece when they need only piece annotations.
 * `options.pieces` supplies the pieces to annotate at the caller's
 * granularity; it defaults to `pieces(text)`. Pieces outside the parsed
 * ranges keep empty tags and lemma.
 * @param {string} text
 * @param {{ start: number, end: number }[]} [ranges]
 * @param {{ structural?: boolean, packs?: { legal?: boolean, body?: boolean }, pieces?: Piece[] }} [options] `structural: false` skips trope spans for callers that discard them; `packs` filters spans by kind.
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
  for (const range of ranges) {
    const slice = text.slice(range.start, range.end)
    if (!slice.trim()) continue
    const cached = analyzeSlice(nlp, slice, wantStructural)
    annotateInRange(annotated, cached, range)
    if (options.structural !== false) pushStructural(cached, structural, packs, range.start)
  }
  return { pieces: annotated, structural }
}

export { analyzeSentences }
// biome-ignore lint/performance/noBarrelFile: this module is the public seam importers use; wink adapter and tropes live in their own modules so each export has one home
export { entryLemmas } from './pos-wink.js'
export { STRUCTURAL_DESCRIPTIONS } from './pos-tropes.js'
