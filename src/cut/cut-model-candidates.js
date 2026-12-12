// @ts-strict

// Hot-run vocabulary and the tail/head cut candidates the model
// lane scores: clause-boundary spans at either end of a sentence.
/** @typedef {import('../core/types.js').ScoredPiece} ScoredPiece */

import { MIN_WORDS_KEPT } from '../core/text.js'

const SPAN_FLOOR = 0.5
const STILL_SLOP = 0.7
const FRAGMENT_SENTENCE = /^[\p{L}\p{N}][\p{L}\p{N}'’_-]*\.$/u
const TAIL_PUNCTUATION = new Set([',', ';', '—', '–'])
const META_SENTENCE =
  /^the sentence\s+(?:dies|never lands|never arrives|trails off|fades|stops)\.$/iu
const INTERRUPTED_END = /(?:[—–-]|…|\.\.\.|[^.!?…\s]\s+)["”»]?\s*$/u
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
// `with` bare-opens a tight prepositional modifier (`a house with nobody
// home`), not an independent clause, so it sits with the coordinators:
// a tail starting at `with` needs clause punctuation before it.
const COORDINATORS = new Set(['and', 'but', 'or', 'nor', 'so', 'yet', 'with'])
// Temporal subordinators may open a head remainder only when the cut
// passes the subordinator itself: keeping `as`/`while`/`when` leaves a
// fragment, and dropping causal or conditional subordinators inverts
// causality and conditions, so those never split.
const TEMPORAL_SUBORDINATORS = new Set(['as', 'while', 'when', 'whenever'])
const AS_CONTINUATIONS = new Set(['if', 'though', 'soon', 'long', 'to'])
// First kept word of a head remainder must be able to open a sentence:
// pronoun, determiner, preposition, subordinator, or adverb. A bare verb
// continuation (`…, dropped to a low rasp.`) is a fragment, not a head cut.
// `don` stands for the `don't` piece split (`don`/`'`/`t`).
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
// Filler words may score cold inside an otherwise hot tail; content words may not.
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
 * Whether a run reads hot: at least half its words are hot and every
 * word is hot or filler. Shared by tailOf and headOf.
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
 * Start of a clause-opener tail. A coordinator right before the opener
 * belongs to the tail too: cutting at `when` would strand `…, and.`
 * behind it, so the start walks back over the coordinator (and the
 * punctuation before it, when there is one).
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
 * Tail span starting at word index `w`, or null when the suffix after `w`
 * is not a hot run behind a clause boundary (punctuation, a clause
 * opener, or an opener right after punctuation).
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
 * Every clause-boundary tail candidate, primary first. A hot word early
 * in a clean action clause can be context bleed from a slop tail; the
 * later clause splits here let `readsClean` judge the isolated prefix
 * instead of losing the whole sentence to the first hot index.
 * @param {ScoredPiece[]} scored
 * @returns {{ start: number, end: number }[]}
 */
function tailCandidates(scored, keptCredit = 0) {
  const words = wordPieces(scored)
  /** @type {{ start: number, end: number }[]} */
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
 * Whether a clause-boundary mark lies between two adjacent word pieces in
 * the scored stream: the head scan walks bare words and would otherwise
 * jump over a comma into cold filler (`Heart hammering, the cold ...`
 * reaching `the` past `,`). Intra-word marks like the `'` in `didn't`
 * are not boundaries.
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
 * Whether a kept first word can open the remainder sentence: a proper
 * noun, a pronoun/determiner/preposition/subordinator opener, or an
 * `-ly` adverb. A bare verb continuation is a fragment.
 * @param {ScoredPiece} piece
 * @returns {boolean}
 */
function opensSentence(piece) {
  const word = piece.text.toLowerCase()
  return UPPER_FIRST.test(piece.text) || HEAD_OPENERS.has(word) || word.endsWith('ly')
}

/**
 * Index of the last hot-or-filler word of the leading clause, stopping at
 * a clause boundary or the first cold content word.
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
 * Mirror of tailOf for a leading clause: hot-or-filler words from the
 * sentence start, cut at the clause punctuation that follows them. The
 * kept remainder still has to pass readsClean in modelSentence.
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
  const after = scored[/** @type {number} */ (atWord.get(words[last])) + 1]
  if (!after || !TAIL_PUNCTUATION.has(after.text)) return null
  const remainder = words[last + 1]
  if (!remainder || !opensSentence(remainder)) return null
  const end = headBoundaryEnd(scored, atWord, words, last)
  if (end < 0 || words.filter((word) => word.start >= end).length < MIN_WORDS_KEPT) return null
  return { start: first.start, end }
}

/**
 * End offset of the head boundary after word `last`: past a temporal
 * subordinator when the following word can open the remainder, past
 * clause punctuation otherwise. -1 when neither boundary holds, and
 * always -1 before a non-temporal subordinator or coordinator, whose
 * remainder would be a dependent fragment.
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
  if (TEMPORAL_SUBORDINATORS.has(nextWord)) {
    const following = words[last + 2]
    if (!following || !opensSentence(following)) return -1
    if (nextWord === 'as' && AS_CONTINUATIONS.has(following.text.toLowerCase())) return -1
    return next.end
  }
  if (CLAUSE_OPENERS.has(nextWord)) return -1
  const after = scored[/** @type {number} */ (atWord.get(words[last])) + 1]
  if (after && TAIL_PUNCTUATION.has(after.text)) return after.end
  return -1
}

/**
 * Every leading-clause head candidate, primary first: each clause
 * boundary whose leading words read hot and whose remainder can open a
 * sentence. Boundaries are clause punctuation or a bare temporal
 * subordinator cut past itself (`Her jaw clenched as she walked …`
 * keeps `She walked …`); non-temporal subordinators never split.
 * `modelHead` commits one only when the isolated remainder (or its
 * core after a tail strip) reads clean.
 * @param {ScoredPiece[]} scored
 * @returns {{ start: number, end: number }[]}
 */
function headCandidates(scored) {
  const words = wordPieces(scored)
  const [first] = words
  if (!first || !hot(first)) return []
  const atWord = new Map(scored.map((piece, index) => [piece, index]))
  const primary = headOf(scored)
  /** @type {{ start: number, end: number }[]} */
  const found = primary ? [primary] : []
  /** @type {Set<number>} */
  const seen = new Set(found.map((span) => span.end))
  for (let last = 0; last + 1 + MIN_WORDS_KEPT <= words.length; last++) {
    if (!hot(words[last]) || !isHotRun(words.slice(0, last + 1))) continue
    const next = words[last + 1]
    if (!next || !opensSentence(next)) continue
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
  INTERRUPTED_END,
  META_SENTENCE,
  STILL_SLOP,
  headCandidates,
  hot,
  tailCandidates,
  tailOf,
  wordPieces,
}
