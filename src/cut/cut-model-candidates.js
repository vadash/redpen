// @ts-strict

// Hot-run vocabulary and the tail/head cut candidates the model
// lane scores: clause-boundary spans at either end of a sentence.
/** @typedef {import('../core/types.js').ScoredPiece} ScoredPiece */
/** @typedef {import('../core/types.js').Span} Span */

import { MIN_WORDS_KEPT } from '../core/text.js'

const SPAN_FLOOR = 0.5
const STILL_SLOP = 0.7
const FRAGMENT_SENTENCE = /^[\p{L}\p{N}][\p{L}\p{N}'’_-]*\.$/u
const TAIL_PUNCTUATION = new Set([',', ';', '—', '–'])
const CLAUSE_OPENERS = new Set([
  'and',
  'but',
  'or',
  'nor',
  'so',
  'yet',
  'as',
  'while',
  'when',
  'whenever',
  'because',
  'before',
  'after',
  'until',
  'till',
  'since',
  'though',
  'although',
  'if',
  'unless',
  'whereas',
  'once',
])
const COORDINATORS = new Set(['and', 'but', 'or', 'nor', 'so', 'yet', 'with'])
const TEMPORAL_SUBORDINATORS = new Set(['as', 'while', 'when', 'whenever'])
const AS_CONTINUATIONS = new Set(['if', 'though', 'soon', 'long', 'to'])
const HEAD_OPENERS = new Set([
  'he',
  'she',
  'it',
  'they',
  'we',
  'i',
  'you',
  'what',
  'who',
  'where',
  'why',
  'how',
  'don',
  'the',
  'a',
  'an',
  'this',
  'that',
  'these',
  'those',
  'his',
  'her',
  'their',
  'its',
  'my',
  'your',
  'our',
  'one',
  'two',
  'three',
  'many',
  'few',
  'several',
  'most',
  'more',
  'another',
  'in',
  'on',
  'at',
  'to',
  'from',
  'with',
  'by',
  'for',
  'after',
  'before',
  'while',
  'when',
  'as',
  'there',
  'here',
  'then',
  'now',
  'maybe',
  'perhaps',
  'instead',
  'however',
  'meanwhile',
  'still',
  'already',
  'just',
  'only',
  'even',
  'also',
  'soon',
  'once',
  'if',
  'because',
  'although',
  'though',
  'unless',
  'whereas',
  'until',
  'since',
  'no',
  'none',
  'some',
  'all',
  'both',
  'each',
  'every',
  'nothing',
  'nobody',
  'someone',
  'something',
  'everyone',
  'never',
  'always',
])
const UPPER_FIRST = /^\p{Lu}/u
const TAIL_FILLER = new Set([
  'a',
  'an',
  'the',
  'that',
  'of',
  'on',
  'in',
  'at',
  'to',
  'with',
  'and',
  'or',
  'as',
  'it',
  'its',
  'his',
  'her',
  'their',
])

/** @type {(piece: ScoredPiece) => boolean} */
const hot = (piece) => piece.prob >= SPAN_FLOOR

/** @type {(scored: ScoredPiece[]) => ScoredPiece[]} */
const wordPieces = (scored) => scored.filter((piece) => piece.word)

/**
 * At least half the words must be hot, and every word must be hot or filler, because filler may score cold inside an otherwise hot tail while content may not.
 * @param {ScoredPiece[]} run
 * @returns {boolean}
 */
function isHotRun(run) {
  return (
    run.filter(hot).length * 2 >= run.length &&
    run.every((piece) => hot(piece) || TAIL_FILLER.has(piece.text.toLowerCase()))
  )
}
/**
 * A coordinator before the opener belongs to the tail too, or cutting at the opener would strand it. `with` sits with coordinators because it bare-opens a tight prepositional modifier, not an independent clause, so a tail starting at `with` needs clause punctuation before it.
 * @param {ScoredPiece[]} scored
 * @param {ScoredPiece[]} words
 * @param {number} w
 * @param {ScoredPiece} first
 * @returns {number}
 */
function openerTailStart(scored, words, w, first) {
  const prevWord = words[w - 1]
  if (!prevWord || !COORDINATORS.has(prevWord.text.toLowerCase())) return first.start
  const beforePrev = scored[scored.indexOf(prevWord) - 1]
  if (beforePrev && TAIL_PUNCTUATION.has(beforePrev.text)) return beforePrev.start
  return prevWord.start
}

/**
 * @param {ScoredPiece[]} scored
 * @param {ScoredPiece[]} words
 * @param {number} w
 * @returns {{ start: number, end: number } | null}
 */
function tailSpanAt(scored, words, w) {
  const tail = words.slice(w)
  const last = /** @type {ScoredPiece} */ (tail.at(-1))
  if (!hot(last) || !isHotRun(tail)) return null
  const first = words[w]
  const before = scored[scored.indexOf(first) - 1]
  const { end } = last
  if (before && TAIL_PUNCTUATION.has(before.text)) return { start: before.start, end }
  const firstWord = first.text.toLowerCase()
  if (CLAUSE_OPENERS.has(firstWord) && !COORDINATORS.has(firstWord))
    return { start: openerTailStart(scored, words, w, first), end }
  const opener = words[w - 1]
  const openerWord = opener?.text.toLowerCase()
  if (opener && openerWord && (CLAUSE_OPENERS.has(openerWord) || openerWord === 'with')) {
    const beforeOpener = scored[scored.indexOf(opener) - 1]
    if (beforeOpener && TAIL_PUNCTUATION.has(beforeOpener.text))
      return { start: beforeOpener.start, end }
    if (!COORDINATORS.has(openerWord))
      return { start: openerTailStart(scored, words, w - 1, opener), end }
  }
  return null
}

/**
 * @param {ScoredPiece[]} scored
 * @returns {{ start: number, end: number } | null}
 */
function tailOf(scored, keptCredit = 0) {
  const words = wordPieces(scored)
  const w = words.findIndex(hot)
  if (w < 0 || w + keptCredit < MIN_WORDS_KEPT) return null
  return tailSpanAt(scored, words, w)
}

/**
 * Primary first. A hot word early in a clean action clause can be context bleed from a slop tail, so later clause splits let `readsClean` judge the isolated prefix instead of losing the whole sentence to the first hot index.
 * @param {ScoredPiece[]} scored
 * @returns {{ start: number, end: number }[]}
 */
function tailCandidates(scored, keptCredit = 0) {
  const words = wordPieces(scored)
  /** @type {Span[]} */
  const found = []
  /** @type {Set<number>} */
  const seen = new Set()
  const primary = tailOf(scored, keptCredit)
  if (primary) {
    found.push(primary)
    seen.add(primary.start)
  }
  for (let w = Math.max(1, MIN_WORDS_KEPT - keptCredit); w < words.length; w++) {
    const span = tailSpanAt(scored, words, w)
    if (!span || seen.has(span.start)) continue
    seen.add(span.start)
    found.push(span)
  }
  return found
}

/**
 * Head scan walks bare words, so it would jump over a comma into cold filler without this check. Intra-word marks like the apostrophe in `didn't` are not boundaries, because only marks between adjacent word pieces count.
 * @param {ScoredPiece[]} scored
 * @param {Map<ScoredPiece, number>} atWord
 * @param {ScoredPiece} prev
 * @param {ScoredPiece} next
 * @returns {boolean}
 */
function crossesClause(scored, atWord, prev, next) {
  const gap = scored.slice(/** @type {number} */ (atWord.get(prev)) + 1, atWord.get(next))
  return gap.some((mark) => TAIL_PUNCTUATION.has(mark.text))
}

/**
 * A bare verb continuation is a fragment, so the first kept word must be a proper noun, an opener category, or an `-ly` adverb. `don` stands for the `don't` piece split (`don`/`'`/`t`).
 * @param {ScoredPiece} piece
 * @returns {boolean}
 */
function opensSentence(piece) {
  const word = piece.text.toLowerCase()
  return UPPER_FIRST.test(piece.text) || HEAD_OPENERS.has(word) || word.endsWith('ly')
}

/**
 * @param {ScoredPiece[]} scored
 * @param {ScoredPiece[]} words
 * @param {Map<ScoredPiece, number>} atWord
 * @returns {number}
 */
function headEnd(scored, words, atWord) {
  let last = -1
  for (let at = 0; at < words.length; at++) {
    if (at > 0 && crossesClause(scored, atWord, words[at - 1], words[at])) break
    const piece = words[at]
    if (!hot(piece) && !TAIL_FILLER.has(piece.text.toLowerCase())) break
    last = at
  }
  return last
}

/**
 * Mirror of `tailOf` for a leading clause. The kept remainder must still pass `readsClean` after this cut.
 * @param {ScoredPiece[]} scored
 * @returns {{ start: number, end: number } | null}
 */
function headOf(scored) {
  const words = wordPieces(scored)
  const [first] = words
  if (!first || !hot(first)) return null
  const atWord = new Map(scored.map((piece, index) => [piece, index]))
  const last = headEnd(scored, words, atWord)
  if (last < 0 || !hot(words[last])) return null
  if (words.length - last - 1 < MIN_WORDS_KEPT) return null
  const head = words.slice(0, last + 1)
  if (!isHotRun(head)) return null
  const end = headBoundaryEnd(scored, atWord, words, last)
  if (end < 0 || words.filter((word) => word.start >= end).length < MIN_WORDS_KEPT) return null
  return { start: first.start, end }
}

/**
 * End past the boundary word and any separator punctuation right after it, so no orphan comma or dash opens the kept remainder.
 * @param {ScoredPiece[]} scored
 * @param {Map<ScoredPiece, number>} atWord
 * @param {ScoredPiece} next
 * @returns {number}
 */
function boundarySeamEnd(scored, atWord, next) {
  const afterNext = scored[/** @type {number} */ (atWord.get(next)) + 1]
  return afterNext !== undefined && TAIL_PUNCTUATION.has(afterNext.text) ? afterNext.end : next.end
}

/**
 * End past a temporal subordinator when the following word opens the remainder; keeping it would leave a fragment. End past a clause coordinator and its punctuation when a clause follows, so the clean clause survives. -1 before a non-temporal subordinator, a coordinator with no clause, or when no boundary holds.
 * @param {ScoredPiece[]} scored
 * @param {Map<ScoredPiece, number>} atWord
 * @param {ScoredPiece[]} words
 * @param {number} last
 * @returns {number}
 */
function headBoundaryEnd(scored, atWord, words, last) {
  const next = words[last + 1]
  if (!next) return -1
  const nextWord = next.text.toLowerCase()
  const after = scored[/** @type {number} */ (atWord.get(words[last])) + 1]
  const punctuated = after !== undefined && TAIL_PUNCTUATION.has(after.text)
  if (TEMPORAL_SUBORDINATORS.has(nextWord)) {
    const following = words[last + 2]
    if (!following || !opensSentence(following)) return -1
    if (nextWord === 'as' && AS_CONTINUATIONS.has(following.text.toLowerCase())) return -1
    return boundarySeamEnd(scored, atWord, next)
  }
  if (COORDINATORS.has(nextWord) && nextWord !== 'with') {
    const following = words[last + 2]
    if (!punctuated || !following || !opensSentence(following)) return -1
    if (CLAUSE_OPENERS.has(following.text.toLowerCase())) return -1
    return boundarySeamEnd(scored, atWord, next)
  }
  if (!after || !punctuated || CLAUSE_OPENERS.has(nextWord) || !opensSentence(next)) return -1
  return after.end
}

/**
 * Primary first: each clause boundary whose leading words read hot and whose remainder opens a sentence. `modelHead` commits one only when the isolated remainder, or its core after a tail strip, reads clean.
 * @param {ScoredPiece[]} scored
 * @returns {{ start: number, end: number }[]}
 */
function headCandidates(scored) {
  const words = wordPieces(scored)
  const [first] = words
  if (!first || !hot(first)) return []
  const atWord = new Map(scored.map((piece, index) => [piece, index]))
  const primary = headOf(scored)
  /** @type {Span[]} */
  const found = primary ? [primary] : []
  /** @type {Set<number>} */
  const seen = new Set(found.map((span) => span.end))
  for (let last = 0; last + 1 + MIN_WORDS_KEPT <= words.length; last++) {
    if (!hot(words[last]) || !isHotRun(words.slice(0, last + 1))) continue
    const end = headBoundaryEnd(scored, atWord, words, last)
    if (
      end < 0 ||
      words.filter((word) => word.start >= end).length < MIN_WORDS_KEPT ||
      seen.has(end)
    )
      continue
    seen.add(end)
    found.push({ start: first.start, end })
  }
  return found
}

export {
  FRAGMENT_SENTENCE,
  STILL_SLOP,
  headCandidates,
  hot,
  isHotRun,
  tailCandidates,
  tailOf,
  wordPieces,
}
