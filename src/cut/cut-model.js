// @ts-strict

// The model lane: scored-piece spans (tail, head, whole sentence), the
// per-sentence decision, and the batched pre-score behind `modelCuts`.
/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').Score} Score */
/** @typedef {import('../core/types.js').ScoredPiece} ScoredPiece */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').Span} Span */
/** @typedef {import('../core/types.js').Core} Core */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('../core/types.js').ModelContext} ModelContext */
/** @typedef {import('../core/types.js').ScorchPiece} ScorchPiece */
/** @typedef {import('../core/types.js').ScorchDecision} ScorchDecision */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').ModelDecision} ModelDecision */
/** @typedef {{ kind: 'sentence', score: number } | { kind: 'tail' | 'head', score: number, start: number, end: number } | { kind: 'both', score: number, head: { start: number, end: number }, tail: { start: number, end: number } }} SentenceDecision */
/** @typedef {import('../core/types.js').ReadonlyRange} ReadonlyRange */
/** @typedef {import('../core/types.js').UdParse} UdParse */
/** @typedef {import('../core/types.js').UdToken} UdToken */

import { CLOSING_QUOTES, LANES, OPENING_QUOTES, parseMarkup } from '../core/markup.js'
import { HAS_WORD, mergeRanges, sentences } from '../core/text.js'
import { overlapsGuarded } from './cut-text.js'
import { MIN_WORDS_KEPT } from './cut-scorch-strands.js'
import { arcRule } from '../scorch/ud-decode.js'

/**
 * `span` rebased by `offset`: a body-relative span in the coordinates of
 * the text the body was sliced from.
 * @param {Span} span
 * @param {number} offset
 * @returns {Span}
 */
function offsetSpan(span, offset) {
  return { start: span.start + offset, end: span.end + offset }
}

/**
 * Span in remainder coordinates (a body with `[gapStart, gapEnd)` removed)
 * back in body coordinates, or null when the span straddles the gap joint
 * or starts before the gap ends, because either shape would swallow the
 * gap itself.
 * @param {Span} span
 * @param {number} gapStart
 * @param {number} gapEnd
 * @returns {Span | null}
 */
function restoreSpan(span, gapStart, gapEnd) {
  const gap = gapEnd - gapStart
  /** @param {number} at */
  const toBody = (at) => (at < gapStart ? at : at + gap)
  const straddles = span.start < gapStart && span.end > gapStart
  const restored = { start: toBody(span.start), end: toBody(span.end) }
  if (straddles || restored.start < gapEnd || restored.end <= restored.start) return null
  return restored
}

const IS_SPACE = /\s/u
const MARKUP = new Set(['*', '_', '"', ...OPENING_QUOTES, ...CLOSING_QUOTES])

/**
 * @param {string} text
 * @param {Sentence} sentence
 * @returns {Core}
 */
function core(text, sentence) {
  const edge = (char) => MARKUP.has(char) || IS_SPACE.test(char)
  let { start, end } = sentence
  while (start < end && edge(text[start])) start++
  while (end > start && edge(text[end - 1])) end--
  return { start, end, lead: start - sentence.start, trail: sentence.end - end }
}

/**
 * Whether index `at` lies inside a sorted stop range (guarded or markup
 * tokens). Masked text blanks those ranges to spaces, so a whitespace
 * walk that ignores them steps into another lane's territory: one byte
 * into a blanked closing tag, or across a whole blanked quote.
 * @param {ReadonlyArray<readonly [number, number]>} stops
 * @param {number} at
 * @returns {boolean}
 */
function blockedAt(stops, at) {
  for (const [start, end] of stops) {
    if (at < start) return false
    if (at < end) return true
  }
  return false
}

/**
 * @param {string} text
 * @param {number} at
 * @param {ReadonlyArray<readonly [number, number]>} stops
 * @returns {number}
 */
function extendRight(text, at, stops) {
  let to = at
  while (text[to] === ' ' && !blockedAt(stops, to)) to++
  return to
}

/**
 * @param {string} text
 * @param {number} at
 * @param {ReadonlyArray<readonly [number, number]>} stops
 * @returns {number}
 */
function extendLeft(text, at, stops) {
  let from = at
  while (from > 0 && text[from - 1] === ' ' && !blockedAt(stops, from - 1)) from--
  return from
}

/**
 * Base range a whole-sentence cut removes: the full sentence when the
 * emphasis trimmed from both edges is balanced, otherwise the core
 * plus the one adjacent space on the unbalanced side. Lane-specific
 * additions build on this range: the model lane eats its space runs
 * around it, and the scorch lane takes the quote and trailing newline.
 * @param {string} text
 * @param {Sentence} sentence
 * @param {Core} inner
 * @param {ReadonlyArray<readonly [number, number]>} [stops]
 * @returns {Span}
 */
function coreSpan(text, sentence, inner, stops = []) {
  const balanced = inner.lead === inner.trail
  // An edge marker balancing an unmatched marker inside the core
  // belongs to this cut (`She *let out a breath.*`): eating the core
  // alone would strand it. An edge marker with no interior partner
  // closes an emphasis span over neighbouring sentences and stays.
  const interior = text.slice(inner.start, inner.end)
  /** @param {string} edge */
  const balancesInterior = (edge) =>
    ['*', '_'].some((marker) => edge.includes(marker) && interior.split(marker).length % 2 === 0)
  const eatsLead =
    balanced || (inner.lead > 0 && balancesInterior(text.slice(sentence.start, inner.start)))
  const eatsTrail =
    balanced || (inner.trail > 0 && balancesInterior(text.slice(inner.end, sentence.end)))
  let start = eatsLead ? sentence.start : inner.start
  let end = eatsTrail ? sentence.end : inner.end
  if (!balanced && inner.lead && !inner.trail && text[end] === ' ' && !blockedAt(stops, end)) end++
  if (
    !balanced &&
    inner.trail &&
    !inner.lead &&
    text[start - 1] === ' ' &&
    !blockedAt(stops, start - 1)
  )
    start--
  return { start, end }
}

/**
 * @param {string} text
 * @param {Sentence} sentence
 * @param {Core} inner
 * @param {ReadonlyArray<readonly [number, number]>} [stops]
 * @returns {Span}
 */
function sentenceRange(text, sentence, inner, stops = []) {
  let { start, end } = coreSpan(text, sentence, inner, stops)
  const balanced = inner.lead === inner.trail
  if (!balanced && inner.lead && !inner.trail) {
    end = extendRight(text, end, stops)
    return { start, end }
  }
  const space = extendRight(text, end, stops)
  if (
    space > end &&
    text[space] !== undefined &&
    text[space] !== '\n' &&
    !(inner.trail && !balanced)
  )
    return { start, end: space }
  start = extendLeft(text, start, stops)
  return { start, end }
}

/**
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @param {ReadonlyArray<readonly [number, number]>} [stops]
 * @returns {Span}
 */
function tailRange(text, start, end, stops = []) {
  return { start: extendLeft(text, start, stops), end }
}

/**
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @param {ReadonlyArray<readonly [number, number]>} [stops]
 * @returns {Span}
 */
function headRange(text, start, end, stops = []) {
  return { start, end: extendRight(text, end, stops) }
}
const SPAN_FLOOR = 0.5
const STILL_SLOP = 0.7
// On a short reply the proportional budget is smaller than one typical
// slop sentence and would block every cut; the floor keeps the allowance
// at 75 counted characters (letters and digits only, as below), about
// one typical slop sentence. It only binds while the percentage is below it.
const BUDGET_FLOOR = 75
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

/**
 * Base verbs whose surface ends in `ing` without being a gerund
 * (`Bring the cup.`): a bare `-ing` root rejects as a fragment, these accept.
 */
const ING_BASE_VERBS = new Set([
  'bring',
  'cling',
  'fling',
  'ring',
  'sing',
  'sling',
  'spring',
  'sting',
  'string',
  'swing',
  'wring',
])

/**
 * Irregular past-only surfaces: a subjectless, aux-less root in one of
 * these forms is a fragment (`finally sat down`), never an imperative.
 */
const PAST_ONLY_VERBS = new Set([
  'sat',
  'stood',
  'fell',
  'went',
  'came',
  'kept',
  'held',
  'took',
  'felt',
  'saw',
  'knew',
  'left',
  'made',
  'said',
  'told',
  'gave',
])

/**
 * Whether the root token at `rootAt` opens a clause with a finite verb.
 * A copular predicate root (`legal` in `It is legal`) accepts through its cop
 * child. A verb or auxiliary root accepts when it carries an aux/cop
 * child, its surface is a base `-ing` verb (`Bring …`), or its surface is
 * not otherwise a bare `-ing` form (`dropping …` with no aux rejects).
 * A subjectless past-tense root rejects as a fragment. A noun-phrase
 * root (`her lips right under …`) rejects.
 * @param {UdToken[]} tokens
 * @param {number} rootAt
 * @returns {boolean}
 */
function rootHasVerb(tokens, rootAt) {
  const root = tokens[rootAt]
  if (!root || root.deprel === 'punct' || root.upos === 'PUNCT') return false
  const children = tokens.filter((token) => token.head === rootAt + 1)
  if (children.some((token) => token.deprel === 'cop')) return true
  if (root.upos !== 'VERB' && root.upos !== 'AUX') return false
  const auxLike = children.some((token) => token.deprel.startsWith('aux'))
  const hasSubject = children.some((token) => {
    const [base] = token.deprel.split(':')
    return base === 'nsubj' || base === 'csubj' || base === 'expl'
  })
  const surface = root.text.toLowerCase()
  if (!auxLike && !hasSubject && (surface.endsWith('ed') || PAST_ONLY_VERBS.has(surface)))
    return false
  return auxLike || ING_BASE_VERBS.has(surface) || !surface.endsWith('ing')
}

/**
 * Whether any root of a remainder parse opens a clause with a finite verb.
 * The MST may root several tokens; punctuation roots never count.
 * @param {UdToken[]} tokens
 * @returns {boolean}
 */
function tokensHaveVerb(tokens) {
  return tokens.some((token, at) => token.head === 0 && rootHasVerb(tokens, at))
}

/**
 * Indices of tokens overlapped by `span`.
 * @param {UdToken[]} tokens
 * @param {Span} span
 * @returns {Set<number>}
 */
function tokensInSpan(tokens, span) {
  return new Set(
    tokens.flatMap((token, at) => (token.start < span.end && span.start < token.end ? [at] : [])),
  )
}

/**
 * Whether scored pieces read clean: no word piece reaches the slop floor.
 * A cached score answers without another scorer call.
 * @param {ScoredPiece[]} scored
 * @returns {boolean}
 */
function isClean(scored) {
  return scored.every((piece) => !piece.word || piece.prob < STILL_SLOP)
}

/**
 * @param {string} text
 * @param {Score} score
 * @returns {Promise<boolean>}
 */
async function readsClean(text, score) {
  return isClean(await score(text))
}

/**
 * Both-cut tail behind a hot head remainder: the tail the rescored remainder carries, remapped to body coordinates, plus the core text validating it.
 * @param {string} body
 * @param {{ start: number, end: number }} head
 * @param {ScoredPiece[]} rescored
 * @param {number} keptCredit
 * @returns {{ coreText: string, tail: Span, inner: Span } | null}
 */
function headCore(body, head, rescored, keptCredit) {
  const remainder = body.slice(0, head.start) + body.slice(head.end)
  const tailAfterHead = tailOf(rescored, keptCredit)
  if (!tailAfterHead) return null
  const coreText = remainder.slice(0, tailAfterHead.start) + remainder.slice(tailAfterHead.end)
  const tail = restoreSpan(tailAfterHead, head.start, head.end)
  if (!tail) return null
  return { coreText, tail, inner: tailAfterHead }
}

/**
 * Head cut plus its fallback: when the head remainder still reads hot, strip
 * a tail off the remainder and keep the core only when both cuts validate
 * together. Slop at both ends defeats either cut alone.
 * @param {string} body
 * @param {{ start: number, end: number }} head
 * @param {Score} score
 * @param {number} keptCredit
 * @param {number} top
 * @returns {Promise<SentenceDecision | null>}
 */
async function modelHead(body, head, score, keptCredit, top) {
  const remainder = body.slice(0, head.start) + body.slice(head.end)
  const rescored = await score(remainder)
  if (isClean(rescored)) return { kind: 'head', score: top, ...head }
  const cut = headCore(body, head, rescored, keptCredit)
  if (!cut) return null
  if (!score.udParse)
    throw new Error('redpen: score.udParse is required for a tail remainder check')
  const tokens = (await score.udParse([remainder]))[0] ?? []
  if (arcRule(tokens, tokensInSpan(tokens, cut.inner)).promote) return null
  if (!(await readsClean(cut.coreText, score))) return null
  return { kind: 'both', score: top, head, tail: cut.tail }
}

/**
 * Hot stats of a scored body plus its partial-cut candidates. Spans stay
 * empty unless the body is partially hot at or over threshold with tail
 * cuts on. Each candidate validates against its own isolated remainder.
 * @param {string} body
 * @param {ScoredPiece[]} scored
 * @param {Settings} settings
 * @param {number} keptCredit
 * @param {UdParse} [udParse] UD parser for head-remainder root checks and
 * tail-strand checks; required whenever either candidate kind exists.
 * @returns {Promise<{ top: number, wordCount: number, hotCount: number, tails: Span[], heads: Span[] }>}
 */
async function partialCuts(body, scored, settings, keptCredit, udParse) {
  const words = wordPieces(scored)
  const hotWords = words.filter(hot)
  const top = hotWords.length > 0 ? Math.max(...hotWords.map((piece) => piece.prob)) : 0
  const partiallyHot =
    hotWords.length > 0 &&
    hotWords.length < words.length &&
    top >= settings.threshold &&
    settings.cutTails
  const tails = partiallyHot ? tailCandidates(scored, keptCredit) : []
  if (tails.length > 0 && !udParse)
    throw new Error('redpen: score.udParse is required for a tail strand check')
  const headSpans = partiallyHot ? headCandidates(scored) : []
  const remainders = headSpans.map((span) => words.filter((w) => w.start >= span.end))
  const texts = remainders.map((remainder) => {
    const [first] = remainder
    return first ? body.slice(first.start) : null
  })
  /** @type {Map<number, UdToken[]>} */
  const parses = new Map()
  const live = texts.flatMap((text, at) => (text === null ? [] : [{ text, at }]))
  if (tails.length > 0) live.push({ text: body, at: -1 })
  /** @type {UdToken[]} */
  let bodyTokens = []
  if (live.length > 0) {
    if (!udParse) throw new Error('redpen: score.udParse is required for a head remainder check')
    const parsed = await udParse(live.map((entry) => entry.text))
    live.forEach((entry, at) => {
      if (entry.at < 0) bodyTokens = parsed[at] ?? []
      else parses.set(entry.at, parsed[at] ?? [])
    })
  }
  const heads = headSpans.filter((_, at) => {
    const tokens = parses.get(at)
    return tokens ? tokensHaveVerb(tokens) : false
  })
  const strandFreeTails = tails.filter(
    (span) => !arcRule(bodyTokens, tokensInSpan(bodyTokens, span)).promote,
  )
  return { top, wordCount: words.length, hotCount: hotWords.length, tails: strandFreeTails, heads }
}

/**
 * @param {string} body
 * @param {Score} score
 * @param {Settings} settings
 * @param {number} [keptCredit]
 * @returns {Promise<SentenceDecision | null>}
 */
async function modelSentence(body, score, settings, keptCredit = 0) {
  const scored = await score(body)
  const partial = await partialCuts(body, scored, settings, keptCredit, score.udParse)
  if (partial.hotCount === 0 || partial.top < settings.threshold) return null
  const whole = /** @type {SentenceDecision | null} */ (
    settings.cutSentences ? { kind: 'sentence', score: partial.top } : null
  )
  if (partial.hotCount === partial.wordCount) return whole
  for (const tail of partial.tails) {
    const tailText = body.slice(0, tail.start) + body.slice(tail.end)
    // biome-ignore lint/performance/noAwaitInLoops: candidates validate in order; first clean prefix wins
    if (await readsClean(tailText, score)) return { kind: 'tail', score: partial.top, ...tail }
  }
  for (const head of partial.heads) {
    // biome-ignore lint/performance/noAwaitInLoops: candidates validate in order; first clean remainder wins
    const headed = await modelHead(body, head, score, keptCredit, partial.top)
    if (headed) return headed
  }
  return partial.hotCount * 2 >= partial.wordCount ||
    (partial.hotCount >= 3 && partial.hotCount * 3 >= partial.wordCount)
    ? whole
    : null
}

/**
 * @param {string} text
 * @param {Settings} settings
 * @returns {ModelContext}
 */
function modelContext(text, settings) {
  const lane = parseMarkup(text, { opaqueTags: settings.opaqueTags }).lane(LANES.model)
  return { ...lane, sentences: sentences(lane.masked) }
}

/**
 * Narration slice a sentence decides on, with its kept-word credit. Null
 * when the slice holds no word: shared by the decision and by the batch
 * pre-score so both enumerate byte-identical bodies.
 * @param {Sentence} sentence
 * @param {ModelContext} context
 * @returns {{ inner: Core, body: string, keptCredit: number } | null}
 */
function modelBody(sentence, context) {
  const inner = core(context.narration, sentence)
  const body = context.narration.slice(inner.start, inner.end)
  if (!HAS_WORD.test(body)) return null
  // A quote blanked at the sentence lead still counts as one kept word, so
  // a short dialogue tag (`"..." she said,`) can carry a tail cut.
  const leadQuote = context.quotes.some(
    ([from, to]) => from < inner.start && to > sentence.start && to <= inner.start,
  )
  return { inner, body, keptCredit: leadQuote ? 1 : 0 }
}
/**
 * Candidate narration bodies of a context in sentence order. The batch
 * pre-score enumerates through this instead of re-walking sentences, so body
 * selection lives in `modelBody` alone and cannot drift from the decision.
 * @param {ModelContext} context
 * @returns {{ body: string, keptCredit: number }[]}
 */
function modelBodies(context) {
  /** @type {{ body: string, keptCredit: number }[]} */
  const bodies = []
  for (const sentence of context.sentences) {
    const held = modelBody(sentence, context)
    if (held) bodies.push(held)
  }
  return bodies
}

/**
 * Whether `sentence` follows interrupted speech: the previous sentence
 * ends in a dash (optionally closing-quoted), a quote opening in it is
 * still open past its end, or this sentence's own masked prefix (a quote
 * the segmenter fused with the narration body) ends in a dash.
 * @param {Sentence} sentence
 * @param {ModelContext} context
 * @param {Core} inner
 * @returns {boolean}
 */
function afterInterruptedSpeech(sentence, context, inner) {
  const at = context.sentences.indexOf(sentence)
  const prev = at > 0 ? context.sentences[at - 1] : undefined
  const prevText = prev ? context.masked.slice(prev.start, prev.end) : ''
  const prefix = context.masked.slice(sentence.start, inner.start)
  const interrupted =
    INTERRUPTED_END.test(prevText) ||
    INTERRUPTED_END.test(prefix) ||
    (prev !== undefined &&
      context.quotes.some(([from, to]) => from >= prev.start && from < prev.end && to > prev.end))
  return interrupted && (prev !== undefined || prefix.trim() !== '')
}

/**
 * @param {Sentence} sentence
 * @param {ModelContext} context
 * @param {Settings} settings
 * @param {Score} score
 * @returns {Promise<ModelDecision | null>}
 */
async function modelDecide(sentence, context, settings, score) {
  const held = modelBody(sentence, context)
  if (!held) return null
  const { inner, body } = held
  // A meta sentence right after interrupted speech (`"I'm, I think —"`) is
  // the speech's own tail, not a fresh slop sentence: cutting it orphans
  // the dangling open quote before it.
  if (META_SENTENCE.test(body.trim()) && afterInterruptedSpeech(sentence, context, inner))
    return null
  const decision = await modelSentence(body, score, settings, held.keptCredit)
  if (!decision) return null
  const stops = mergeRanges([...context.guarded, ...context.tokenRanges])
  if (decision.kind === 'both') {
    const headAt = offsetSpan(decision.head, inner.start)
    const head = headRange(context.narration, headAt.start, headAt.end, stops)
    const tailAt = offsetSpan(decision.tail, inner.start)
    const tail = tailRange(context.narration, tailAt.start, tailAt.end, stops)
    if (head.end <= head.start || tail.end <= tail.start) return null
    return {
      kind: decision.kind,
      score: decision.score,
      ranges: /** @type {Range[]} */ ([
        [head.start, head.end],
        [tail.start, tail.end],
      ]),
    }
  }
  if (decision.kind === 'sentence') {
    const range = sentenceRange(context.narration, sentence, inner, stops)
    if (range.end <= range.start) return null
    return {
      kind: decision.kind,
      score: decision.score,
      ranges: /** @type {Range[]} */ ([[range.start, range.end]]),
    }
  }
  const at = offsetSpan(decision, inner.start)
  const range =
    decision.kind === 'tail'
      ? tailRange(context.narration, at.start, at.end, stops)
      : headRange(context.narration, at.start, at.end, stops)
  if (range.end <= range.start) return null
  return {
    kind: decision.kind,
    score: decision.score,
    ranges: /** @type {Range[]} */ ([[range.start, range.end]]),
  }
}

/**
 * Pre-score every candidate narration body in one batch call. Bodies enumerate through `modelBody`, the same helper the decision path calls, so the pre-score cannot drift from what the decision scores. Follow-up texts (tail cores, head remainders) go through the lone scorer and the cache. Scorers without `batch` pass through untouched.
 * @param {string} text
 * @param {Score} score
 * @param {Settings} settings
 * @param {ModelContext} [context] Prebuilt context shared with the decision pass, so bodies and decisions segment and mask once.
 * @returns {Promise<Score>}
 */
async function batchedScore(text, score, settings, context) {
  const batch = typeof score.batch === 'function' ? score.batch : null
  if (!batch) return score
  const bodies = modelBodies(context ?? modelContext(text, settings))
  /** @type {Map<string, ScoredPiece[]>} */
  const cache = new Map()
  const fresh = [...new Set(bodies.map(({ body }) => body))]
  if (fresh.length > 0) {
    const out = await batch(fresh)
    fresh.forEach((body, at) => {
      cache.set(body, out[at])
    })
  }
  const wrapped = /** @type {Score} */ (
    async (candidate) => {
      const hit = cache.get(candidate)
      if (hit) return hit
      const out = await score(candidate)
      cache.set(candidate, out)
      return out
    }
  )
  wrapped.udParse = score.udParse
  return wrapped
}

/**
 * Extend a whole-sentence cut over the next sentence when that sentence is
 * a stranded one-word fragment (`Her mouth opens. Closes.`): the fragment
 * is the condemned sentence's other half, and leaving it strands a verb.
 * Tightly constrained: same line, a word-free gap, no guarded or token
 * range between the cut end and the fragment end (never crosses quotes,
 * statuses, or tags), the fragment is a single word ending in `.`, and no
 * other planned cut already covers it (a fragment with its own planned
 * cut is cut separately, so the extension can never charge or report the
 * same characters twice). Mutates the cut range in place, so the caller's
 * budget cost includes the extension.
 * @param {ModelDecision} cut
 * @param {ModelContext} context
 * @param {Sentence[]} allSentences
 * @param {ModelDecision[]} planned
 * @returns {void}
 */
function extendSentenceOverFragment(cut, context, allSentences, planned) {
  if (cut.kind !== 'sentence') return
  const [range] = cut.ranges
  if (!range) return
  const at = allSentences.findIndex(
    (sentence) => range[0] < sentence.end && sentence.start < range[1],
  )
  if (at < 0) return
  const next = allSentences[at + 1]
  if (!next || range[1] > next.start) return
  const gap = context.narration.slice(range[1], next.start)
  if (gap.includes('\n') || HAS_WORD.test(gap)) return
  const stops = [...context.guarded, ...context.tokenRanges]
  if (stops.some(([from, to]) => from < next.end && range[1] < to)) return
  if (!FRAGMENT_SENTENCE.test(context.narration.slice(next.start, next.end))) return
  const covered = planned.some(
    (other) =>
      other !== cut && other.ranges.some(([from, to]) => from < next.end && next.start < to),
  )
  if (covered) return
  range[1] = next.end
}

/**
 * @param {string} text
 * @param {Score} score
 * @param {Settings} settings
 * @returns {Promise<ModelDecision[]>}
 */
async function modelCuts(text, score, settings) {
  if (!(settings.cutSentences || settings.cutTails)) return []

  const context = modelContext(text, settings)
  const scoreFn = await batchedScore(text, score, settings, context)
  /** @type {ModelDecision[]} */
  const planned = []
  for (const sentence of context.sentences) {
    // biome-ignore lint/performance/noAwaitInLoops: sentences decide in order against one shared scorer; planned order is the output order
    const decision = await modelDecide(sentence, context, settings, scoreFn)
    if (!decision || decision.ranges.length === 0) continue
    if (overlapsGuarded(decision.ranges, context.guarded)) continue
    planned.push(decision)
  }
  const allSentences = context.sentences

  const countChars = (/** @type {string} */ value) => (value.match(/[\p{L}\p{N}]/gu) ?? []).length
  const size = countChars(context.narration)
  const budget = Math.max(size * settings.maxCutFraction, BUDGET_FLOOR)
  /** @type {ModelDecision[]} */
  const accepted = []
  let spent = 0
  for (const cut of planned.sort((a, b) => b.score - a.score || a.ranges[0][0] - b.ranges[0][0])) {
    const extendedFrom = cut.ranges[0]?.[1]
    extendSentenceOverFragment(cut, context, allSentences, planned)
    const cost = cut.ranges.reduce(
      (total, [start, end]) => total + countChars(context.narration.slice(start, end)),
      0,
    )
    if (spent + cost > budget) {
      // A rejected cut must not keep its extension: later cuts judge
      // fragment coverage against every planned range.
      if (extendedFrom !== undefined && cut.ranges[0]) cut.ranges[0][1] = extendedFrom
      continue
    }
    spent += cost
    accepted.push(cut)
  }
  return accepted
}
export { core, coreSpan, modelCuts }
