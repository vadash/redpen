// @ts-strict

// Threshold-linked scoring floors, UD function-word hot-run checks,
// span-local probability scoring, and minimal punctuation-seam helpers.
/** @typedef {import('../core/types.js').ScoredPiece} ScoredPiece */
/** @typedef {import('../core/types.js').Span} Span */
/** @typedef {import('../core/types.js').UdToken} UdToken */

import { MIN_WORDS_KEPT } from '../core/text.js'
import { wordUpos } from '../scorch/pos.js'

const FRAGMENT_SENTENCE = /^[\p{L}\p{N}][\p{L}\p{N}'’_-]*\.$/u
const TAIL_PUNCTUATION = new Set([',', ';', '—', '–'])
const FUNCTION_UPOS = new Set(['DET', 'ADP', 'PRON', 'CCONJ', 'SCONJ', 'PART', 'AUX'])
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

/**
 * Per-token hot-run floor derived monotonically from `settings.threshold`.
 * @param {number} [threshold]
 * @returns {number}
 */
function spanFloor(threshold = 0.95) {
  return Math.min(threshold, Math.max(0.35, threshold - 0.45))
}

/**
 * Residual-slop ceiling for clean remainders and comma-bleed checks, linked to `settings.threshold`.
 * @param {number} [threshold]
 * @returns {number}
 */
function stillSlop(threshold = 0.95) {
  return Math.min(threshold, Math.max(spanFloor(threshold), threshold - 0.25))
}

/**
 * @param {ScoredPiece} piece
 * @param {number} [floor]
 * @returns {boolean}
 */
const hot = (piece, floor = spanFloor()) => piece.prob >= floor

/** @type {(scored: ScoredPiece[]) => ScoredPiece[]} */
const wordPieces = (scored) => scored.filter((piece) => piece.word)

/**
 * Whether `piece` is a closed-class function word according to UD UPOS (or wink UPOS when no UD parse exists).
 * @param {ScoredPiece} piece
 * @param {readonly UdToken[]} [tokens]
 * @returns {boolean}
 */
function isFunctionWord(piece, tokens) {
  if (!tokens || tokens.length === 0) return FUNCTION_UPOS.has(wordUpos(piece.text))
  const aligned = tokens.filter((token) => token.start < piece.end && piece.start < token.end)
  if (aligned.length === 0) return FUNCTION_UPOS.has(wordUpos(piece.text))
  return aligned.some((token) => FUNCTION_UPOS.has(token.upos))
}

/**
 * At least half the words must be hot, and every word must be hot or a UD function word,
 * because function words may score cold inside an otherwise hot span while content words may not.
 * @param {ScoredPiece[]} run
 * @param {readonly UdToken[]} [tokens]
 * @param {number} [floor]
 * @returns {boolean}
 */
function isHotRun(run, tokens, floor = spanFloor()) {
  if (run.length === 0) return false
  return (
    run.filter((piece) => hot(piece, floor)).length * 2 >= run.length &&
    run.every((piece) => hot(piece, floor) || isFunctionWord(piece, tokens))
  )
}

/**
 * Span-local probability statistics (peak, mean, and combined score) over word pieces in `spans`.
 * @param {ScoredPiece[]} scored
 * @param {readonly Span[]} spans
 * @returns {{ peak: number, mean: number, score: number }}
 */
function spansStats(scored, spans) {
  let peak = 0
  let total = 0
  let count = 0
  for (const piece of scored) {
    if (!piece.word) continue
    if (!spans.some((span) => piece.start >= span.start && piece.end <= span.end)) continue
    if (piece.prob > peak) peak = piece.prob
    total += piece.prob
    count++
  }
  if (count === 0) return { peak: 0, mean: 0, score: 0 }
  const mean = total / count
  return { peak, mean, score: (peak + mean) / 2 }
}

/**
 * Span-local probability statistics for a single span.
 * @param {ScoredPiece[]} scored
 * @param {Span} span
 * @returns {{ peak: number, mean: number, score: number }}
 */
function spanStats(scored, span) {
  return spansStats(scored, [span])
}

/**
 * Sentence-level probability summary computed before UD parsing.
 * @param {ScoredPiece[]} scored
 * @param {number} [floor]
 * @returns {{ top: number, wordCount: number, hotCount: number }}
 */
function scoreSummary(scored, floor = spanFloor()) {
  const words = wordPieces(scored)
  const hotWords = words.filter((piece) => hot(piece, floor))
  const top = hotWords.length > 0 ? Math.max(...hotWords.map((piece) => piece.prob)) : 0
  return { top, wordCount: words.length, hotCount: hotWords.length }
}

/**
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
 * @param {readonly UdToken[]} [tokens]
 * @param {number} [floor]
 * @returns {Span | null}
 */
function tailSpanAt(scored, words, w, tokens, floor = spanFloor()) {
  const tail = words.slice(w)
  const last = /** @type {ScoredPiece} */ (tail.at(-1))
  if (!hot(last, floor) || !isHotRun(tail, tokens, floor)) return null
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
 * First hot tail span on a rescored head remainder (used for `both` cuts).
 * @param {ScoredPiece[]} scored
 * @param {number} [keptCredit]
 * @param {readonly UdToken[]} [tokens]
 * @param {number} [floor]
 * @returns {Span | null}
 */
function tailOf(scored, keptCredit = 0, tokens = undefined, floor = spanFloor()) {
  const words = wordPieces(scored)
  const w = words.findIndex((piece) => hot(piece, floor))
  if (w < 0 || w + keptCredit < MIN_WORDS_KEPT) return null
  return tailSpanAt(scored, words, w, tokens, floor)
}

/**
 * Punctuation-delimited tail fallback for flat UD parses or unparsed mock inputs.
 * @param {ScoredPiece[]} scored
 * @param {readonly UdToken[]} [tokens]
 * @param {number} [keptCredit]
 * @param {number} [floor]
 * @returns {Span[]}
 */
function punctTailCandidates(scored, tokens, keptCredit = 0, floor = spanFloor()) {
  const words = wordPieces(scored)
  /** @type {Span[]} */
  const found = []
  /** @type {Set<number>} */
  const seen = new Set()
  const primary = tailOf(scored, keptCredit, tokens, floor)
  if (primary) {
    found.push(primary)
    seen.add(primary.start)
  }
  for (let w = Math.max(1, MIN_WORDS_KEPT - keptCredit); w < words.length; w++) {
    const span = tailSpanAt(scored, words, w, tokens, floor)
    if (!span || seen.has(span.start)) continue
    seen.add(span.start)
    found.push(span)
  }
  return found
}

/**
 * Punctuation-delimited head fallback used only when a sentence has no UD body parse.
 * @param {ScoredPiece[]} scored
 * @param {number} [floor]
 * @returns {Span[]}
 */
function punctHeadCandidates(scored, floor = spanFloor()) {
  const words = wordPieces(scored)
  const [first] = words
  if (!first || !hot(first, floor)) return []
  const atWord = new Map(scored.map((piece, index) => [piece, index]))
  /** @type {Span[]} */
  const found = []
  for (let last = 0; last + 1 + MIN_WORDS_KEPT <= words.length; last++) {
    if (!hot(words[last], floor) || !isHotRun(words.slice(0, last + 1), undefined, floor)) continue
    const after = scored[/** @type {number} */ (atWord.get(words[last])) + 1]
    if (!after || !TAIL_PUNCTUATION.has(after.text)) continue
    if (words.filter((word) => word.start >= after.end).length < MIN_WORDS_KEPT) continue
    found.push({ start: first.start, end: after.end })
  }
  return found
}

export {
  FRAGMENT_SENTENCE,
  FUNCTION_UPOS,
  TAIL_PUNCTUATION,
  hot,
  isFunctionWord,
  isHotRun,
  punctHeadCandidates,
  punctTailCandidates,
  scoreSummary,
  spanFloor,
  spanStats,
  spansStats,
  stillSlop,
  tailOf,
  wordPieces,
}
