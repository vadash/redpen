// @ts-strict

/**
 * @typedef {[number, number]} Range
 * @typedef {readonly [number, number]} ReadonlyRange
 * @typedef {Object} Piece
 * @property {string} text
 * @property {number} start
 * @property {number} end
 * @property {boolean} word
 * @typedef {Object} ScoredPiece
 * @property {string} text
 * @property {number} start
 * @property {number} end
 * @property {boolean} word
 * @property {number} prob
 * @typedef {((text: string) => Promise<ScoredPiece[]> | ScoredPiece[]) & { batch?: (texts: string[]) => Promise<ScoredPiece[][]> }} Score
 * @typedef {Object} Sentence
 * @property {number} start
 * @property {number} end
 * @typedef {Object} Span
 * @property {number} start
 * @property {number} end
 * @typedef {Object} KeptSegment
 * @property {number} origStart
 * @property {number} interStart
 * @property {number} interEnd
 * @typedef {Object} Core
 * @property {number} start
 * @property {number} end
 * @property {number} lead
 * @property {number} trail
 * @typedef {Object} Settings
 * @property {number} threshold
 * @property {number} maxCutFraction
 * @property {boolean} cutSentences
 * @property {boolean} cutTails
 * @property {number} scorchFallback
 * @property {boolean} useDefaultWords
 * @property {string | string[]} customWords
 * @property {string | string[]} opaqueTags
 * @typedef {{ kind: 'sentence', score: number } | { kind: 'tail' | 'head', score: number, start: number, end: number } | { kind: 'both', score: number, head: { start: number, end: number }, tail: { start: number, end: number } }} SentenceDecision
 * @typedef {Object} ModelDecision
 * @property {'sentence' | 'tail' | 'head' | 'both'} kind
 * @property {number} score
 * @property {Range[]} ranges
 * @typedef {Object} ScorchDecision
 * @property {boolean} whole
 * @property {Range[]} ranges
 * @typedef {ModelDecision | ScorchDecision} Decision
 * @typedef {Object} Cut
 * @property {string} kind
 * @property {number} [score]
 * @property {string} removed
 * @typedef {Object} Match
 * @property {number} start
 * @property {number} end
 * @typedef {Object} ModelContext
 * @property {string} masked
 * @property {Range[]} statuses
 * @property {Range[]} quotes
 * @property {string} narration
 * @property {Range[]} guarded
 * @typedef {Object} ScorchContext
 * @property {string} masked
 * @property {Range[]} labels
 * @property {Range[]} quotes
 * @property {Match[]} matches
 * @property {string[][]} pieceTags
 * @property {Piece[]} found
 * @property {number} fallback
 * @property {ReadonlyArray<readonly [number, number]>} guarded
 * @typedef {ModelContext | ScorchContext} LaneContext
 * @typedef {Object} Lane
 * @property {(text: string, settings: Settings) => LaneContext | null | Promise<LaneContext | null>} context
 * @property {(sentence: Sentence, context: LaneContext, settings: Settings) => Promise<Decision | null> | Decision | null} decide
 */

import { eng } from '../3rdparty/stopwords-eng-3.1.5.js'
import { DEFAULT_OPAQUE, DEFAULT_WORDS, splitList } from './lists.js'
import { parseMarkup, pruneEmptyTags, removeText } from './markup.js'
import { analyzeSentences, entryLemmas } from './pos.js'
import { blankRanges, mergeRanges, pieces, sentences, subtractRanges } from './text.js'

const MIN_WORDS_KEPT = 3
const MIN_CONTENT_WORDS_KEPT = 2
// Content density counts only non-stopwords, so a remnant of pure function
// words (`That's a.`) is not a sentence. The vendored list carries
// he/him/his/her but no she/herself/its; complete those paradigms.
const STOPWORDS = new Set(eng)
for (const pronoun of ['she', 'hers', 'herself', 'its']) STOPWORDS.add(pronoun)
const SPAN_FLOOR = 0.5
const STILL_SLOP = 0.7
// On a short reply the proportional budget is smaller than one typical
// slop sentence and would block every cut; the floor keeps the allowance
// at least a few words. It only binds while the percentage is below it.
const BUDGET_FLOOR = 35
const HAS_WORD = /[\p{L}\p{N}]/u
const DIGIT_CHAR = /\d/u
const STATUS_LINE = /^\s*\[[^\]]*\]\s*$/u
const FIELD_LABEL = /^\s*[A-Za-z][A-Za-z0-9 _-]{0,40}:/u
const ESCAPE = /[.*+?^${}()|[\]\\]/gu
const IS_SPACE = /\s/u
const SINGLE_WORD = /^[\p{L}\p{N}]+$/u
const LEADING_BLANK = /^[ \t\n]+/u
const TRAILING_BLANK = /[ \t\n]+$/u
const ENTRY_WRAPPER = /^\/(.*)\/([a-z]*)$/isu
const LEADING_PUNCTUATION = /^[,;:]\s*/u
const TAG_START = /^<\/?[A-Za-z]/u
const LOWERCASE_LETTER = /^\p{Ll}/u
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
  'with',
])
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
const OPENING_QUOTES = new Set(['“', '«'])
const CLOSING_QUOTES = new Set(['”', '»'])
const MARKUP = new Set(['*', '_', '"', ...OPENING_QUOTES, ...CLOSING_QUOTES])
// A kept function word left heading a deleted noun phrase (`lost her`,
// `broke the`) is not a sentence. Tags decide, with the plain words as a
// fallback for mis-tagged phrasal particles (`waited on …`). `her` rests on
// its Possessive tag alone: as an object pronoun it is tagged Pronoun only.
const DANGLING_TAGS = new Set(['Determiner', 'Possessive', 'Preposition'])
const DANGLING_WORDS = new Set(['the', 'a', 'an', 'my', 'his', 'their', 'of', 'on'])
const GAP_PUNCTUATION = /[^\s\p{L}\p{N}]/u
const QUOTE_END_PUNCTUATION = /[.!?,…]/u

/**
 * @param {string} text
 * @returns {Range[]}
 */
export function statusRanges(text) {
  /** @type {Range[]} */
  const found = []
  let lineStart = 0
  for (const line of text.split('\n')) {
    if (STATUS_LINE.test(line)) found.push([lineStart, lineStart + line.length])
    lineStart += line.length + 1
  }
  return found
}

/**
 * @param {string} text
 * @returns {Range[]}
 */
function labelRanges(text) {
  /** @type {Range[]} */
  const found = []
  let lineStart = 0
  for (const line of text.split('\n')) {
    const match = line.match(FIELD_LABEL)
    if (match) found.push([lineStart, lineStart + match[0].length])
    lineStart += line.length + 1
  }
  return found
}

/**
 * Whether [start, end) lies inside a label range. The end must stay
 * before the label end, so a match reaching the colon is not excluded.
 * @param {Range[]} labels
 * @param {number} start
 * @param {number} end
 * @returns {boolean}
 */
function insideLabel(labels, start, end) {
  return labels.some(
    ([labelStart, labelEnd]) =>
      start >= labelStart && end < labelEnd && start < labelEnd && labelStart < end,
  )
}

/**
 * @param {string} text
 * @param {number} at
 * @returns {boolean}
 */
function atLineStart(text, at) {
  let before = at - 1
  while (text[before] === ' ' || text[before] === '\t') before--
  return before < 0 || text[before] === '\n'
}

/**
 * A reopening quote is followed directly by dialogue (skipping emphasis
 * markers); a closing quote at a line start is followed by prose instead.
 * @param {string} text
 * @param {number} at
 * @returns {boolean}
 */
function quoteReopens(text, at) {
  let next = at + 1
  while (text[next] === '*' || text[next] === '_') next++
  return HAS_WORD.test(text[next] ?? '')
}

/**
 * @param {string} text
 * @param {number} at
 * @param {number} open
 * @param {Range[]} found
 * @returns {number} the open-quote offset after this character, or -1
 */
function quoteStep(text, at, open, found) {
  const char = text[at]
  if (char === '"') {
    // An inch mark after a digit (`6'2" tall`) is not an opening quote;
    // only skip it while no quote is open, so a closing quote after a
    // digit inside dialogue still closes.
    if (open < 0 && DIGIT_CHAR.test(text[at - 1] ?? '')) return open
    if (open >= 0 && atLineStart(text, at) && quoteReopens(text, at)) {
      found.push([open, at])
      return at
    }
    if (open < 0) return at
    found.push([open, at + 1])
    return -1
  }
  if (OPENING_QUOTES.has(char)) return open < 0 ? at : open
  if (CLOSING_QUOTES.has(char) && open >= 0) {
    found.push([open, at + 1])
    return -1
  }
  return open
}

/**
 * Quotes are scanned over the whole text because dialogue routinely spans
 * paragraphs. A paragraph that reopens its quote (`"Para one\n\n"Para two"`)
 * closes the previous span at the reopening quote instead of carrying it.
 * A quote left open at EOF names no range: a stray `"` (an inch mark, a
 * missed close) would otherwise turn the whole narration tail into dialogue.
 * @param {string} text
 * @returns {Range[]}
 */
export function quoteRanges(text) {
  /** @type {Range[]} */
  const found = []
  let open = -1
  for (let at = 0; at < text.length; at++) open = quoteStep(text, at, open, found)
  return found
}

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

/** @type {(piece: ScoredPiece) => boolean} */
const hot = (piece) => piece.prob >= SPAN_FLOOR

/**
 * @param {ScoredPiece[]} scored
 * @returns {{ start: number, end: number } | null}
 */
function tailOf(scored, keptCredit = 0) {
  const words = scored.filter((piece) => piece.word)
  const w = words.findIndex(hot)
  if (w + keptCredit < MIN_WORDS_KEPT) return null
  const tail = words.slice(w)
  const last = /** @type {ScoredPiece} */ (tail.at(-1))
  const hotCount = tail.filter(hot).length
  if (
    !hot(last) ||
    hotCount * 2 < tail.length ||
    !tail.every((piece) => hot(piece) || TAIL_FILLER.has(piece.text.toLowerCase()))
  )
    return null
  const first = words[w]
  const before = scored[scored.indexOf(first) - 1]
  const { end } = last
  if (before && TAIL_PUNCTUATION.has(before.text)) return { start: before.start, end }
  if (CLAUSE_OPENERS.has(first.text.toLowerCase())) return { start: first.start, end }
  const opener = words[w - 1]
  if (CLAUSE_OPENERS.has(opener.text.toLowerCase())) {
    const beforeOpener = scored[scored.indexOf(opener) - 1]
    const start =
      beforeOpener && TAIL_PUNCTUATION.has(beforeOpener.text) ? beforeOpener.start : opener.start
    return { start, end }
  }
  return null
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
 * Mirror of tailOf for a leading clause: hot-or-filler words from the
 * sentence start, cut at the clause punctuation that follows them. The
 * kept remainder still has to pass readsClean in modelSentence.
 * @param {ScoredPiece[]} scored
 * @returns {{ start: number, end: number } | null}
 */
function headOf(scored) {
  const words = scored.filter((piece) => piece.word)
  const [first] = words
  if (!first || !hot(first)) return null
  const atWord = new Map(scored.map((piece, index) => [piece, index]))
  let last = -1
  for (let at = 0; at < words.length; at++) {
    if (at > 0 && crossesClause(scored, atWord, words[at - 1], words[at])) break
    const piece = words[at]
    if (!hot(piece) && !TAIL_FILLER.has(piece.text.toLowerCase())) break
    last = at
  }
  if (last < 0 || !hot(words[last])) return null
  if (words.length - last - 1 < MIN_WORDS_KEPT) return null
  const head = words.slice(0, last + 1)
  if (head.filter(hot).length * 2 < head.length) return null
  const after = scored[/** @type {number} */ (atWord.get(words[last])) + 1]
  if (!after || !TAIL_PUNCTUATION.has(after.text)) return null
  return { start: first.start, end: after.end }
}

/**
 * @param {string} text
 * @param {Score} score
 * @returns {Promise<boolean>}
 */
async function readsClean(text, score) {
  return (await score(text)).every((piece) => !piece.word || piece.prob < STILL_SLOP)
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
  if (await readsClean(remainder, score)) return { kind: 'head', score: top, ...head }
  const rescored = await score(remainder)
  const tailAfterHead = tailOf(rescored, keptCredit)
  if (!tailAfterHead) return null
  const coreText = remainder.slice(0, tailAfterHead.start) + remainder.slice(tailAfterHead.end)
  if (!(await readsClean(coreText, score))) return null
  const split = head.start
  const gap = head.end - head.start
  const toBody = (at) => (at < split ? at : at + gap)
  // A tail straddling the head joint would swallow the head itself.
  const straddles = tailAfterHead.start < split && tailAfterHead.end > split
  const tail = { start: toBody(tailAfterHead.start), end: toBody(tailAfterHead.end) }
  if (straddles || tail.start < head.end || tail.end <= tail.start) return null
  return { kind: 'both', score: top, head, tail }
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
  const words = scored.filter((piece) => piece.word)
  const hotWords = words.filter(hot)
  if (hotWords.length === 0) return null
  const top = Math.max(...hotWords.map((piece) => piece.prob))
  if (top < settings.threshold) return null
  const whole = /** @type {SentenceDecision | null} */ (
    settings.cutSentences ? { kind: 'sentence', score: top } : null
  )
  if (hotWords.length === words.length) return whole

  const tail = settings.cutTails ? tailOf(scored, keptCredit) : null
  if (tail && (await readsClean(body.slice(0, tail.start) + body.slice(tail.end), score)))
    return { kind: 'tail', score: top, ...tail }
  const head = settings.cutTails ? headOf(scored) : null
  if (head) {
    const headed = await modelHead(body, head, score, keptCredit, top)
    if (headed) return headed
  }
  return hotWords.length * 2 > words.length ? whole : null
}

/**
 * @param {string} text
 * @param {Sentence} sentence
 * @param {Core} inner
 * @returns {Span}
 */
function sentenceRange(text, sentence, inner) {
  const balanced = inner.lead === inner.trail
  let start = balanced ? sentence.start : inner.start
  let end = balanced ? sentence.end : inner.end
  if (!balanced && inner.lead && !inner.trail) {
    while (text[end] === ' ') end++
    return { start, end }
  }
  let space = end
  while (text[space] === ' ') space++
  if (
    space > end &&
    text[space] !== undefined &&
    text[space] !== '\n' &&
    !(inner.trail && !balanced)
  )
    return { start, end: space }
  while (start > 0 && text[start - 1] === ' ') start--
  return { start, end }
}

/**
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @returns {Span}
 */
function tailRange(text, start, end) {
  let from = start
  while (from > 0 && text[from - 1] === ' ') from--
  return { start: from, end }
}

/**
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @returns {Span}
 */
function headRange(text, start, end) {
  let to = end
  while (text[to] === ' ') to++
  return { start, end: to }
}

/**
 * @param {string} text
 * @returns {string}
 */
function tidy(text) {
  return text
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/gu, '\n\n')
    .trim()
}

/**
 * An entry wrapped in `/.../flags` is a regex as written; anything else is
 * a literal phrase. An entry that does not compile stays a literal phrase.
 * @param {string} entry
 * @returns {RegExp | null}
 */
function regexOf(entry) {
  const match = entry.match(ENTRY_WRAPPER)
  if (!match?.[1]) return null
  const flags = new Set(match[2].replace(/[gy]/gu, ''))
  flags.add('g')
  if (!flags.has('v')) flags.add('u')
  try {
    return new RegExp(match[1], [...flags].join(''))
  } catch {
    return null
  }
}

/**
 * @param {string[]} words
 * @returns {RegExp[]}
 */
function matchers(words) {
  const unique = [...new Set(words)].sort((a, b) => b.length - a.length)
  /** @type {RegExp[]} */
  const found = []
  /** @type {string[]} */
  const plain = []
  for (const word of unique) {
    const pattern = regexOf(word)
    if (pattern) found.push(pattern)
    else plain.push(word)
  }
  if (plain.length > 0) {
    // Model output uses typographic apostrophes where the word lists use
    // straight ones, and \b only sees ASCII word characters; Unicode
    // lookarounds keep custom entries starting or ending with punctuation
    // matchable too.
    const parts = plain.map((word) => word.replace(ESCAPE, '\\$&').replace(/['‘’]/gu, "['‘’]"))
    found.push(new RegExp(`(?<![\\p{L}\\p{N}_])(?:${parts.join('|')})(?![\\p{L}\\p{N}_])`, 'giu'))
  }
  return found
}

/**
 * @param {string} text
 * @param {string | string[]} [opaqueTags]
 * @returns {string}
 */
function clean(text, opaqueTags = []) {
  const parsed = parseMarkup(text, { opaqueTags })
  const skip = mergeRanges([...parsed.tokenRanges, ...parsed.modelGuarded])
  /** @type {(fragment: string, start: number, end: number) => string} */
  const scrub = (fragment, start, end) => {
    let out = fragment
      .replace(/"[ \t]*"/gu, '')
      .replace(/“[ \t]*”/gu, '')
      .replace(/«[ \t]*»/gu, '')
      // A deletion at a quote's start can leave `", ` behind.
      .replace(/(^|\s)(["“«])\s*(?:[,;:]+|\.(?!\.))\s*/gu, '$1$2')
      // Scrubbing a quote down to its punctuation can empty it (`"."` → `""`).
      .replace(/"[ \t]*"/gu, '')
      .replace(/“[ \t]*”/gu, '')
      .replace(/«[ \t]*»/gu, '')
      .replace(/[ \t]{2,}/gu, ' ')
      .replace(/[ \t]+([,.;:!?…])/gu, '$1')
      .replace(/([,;:])\s*([.!?])/gu, '$2')
      .replace(/[ \t]+\n/gu, '\n')
    if (start === 0) out = out.replace(LEADING_BLANK, '').replace(LEADING_PUNCTUATION, '')
    if (end === text.length) out = out.replace(TRAILING_BLANK, '')
    return out
  }
  /** @type {string[]} */
  const parts = []
  let at = 0
  for (const [start, end] of skip) {
    parts.push(scrub(text.slice(at, start), at, start), text.slice(start, end))
    at = end
  }
  parts.push(scrub(text.slice(at), at, text.length))
  return parts.join('')
}

/**
 * @param {string} text
 * @param {Settings} settings
 * @returns {ModelContext}
 */
function modelContext(text, settings) {
  const parsed = parseMarkup(text, { opaqueTags: settings.opaqueTags })
  const masked = parsed.modelMasked
  const statuses = statusRanges(masked)
  const quotes = quoteRanges(masked)
  const narration = blankRanges(masked, [...statuses, ...quotes])
  const guarded = mergeRanges([...parsed.modelGuarded, ...quotes, ...statuses])
  return { masked, statuses, quotes, narration, guarded }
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
  const decision = await modelSentence(body, score, settings, held.keptCredit)
  if (!decision) return null
  if (decision.kind === 'both') {
    const head = headRange(
      context.narration,
      inner.start + decision.head.start,
      inner.start + decision.head.end,
    )
    const tail = tailRange(
      context.narration,
      inner.start + decision.tail.start,
      inner.start + decision.tail.end,
    )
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
  const range =
    decision.kind === 'sentence'
      ? sentenceRange(context.narration, sentence, inner)
      : decision.kind === 'tail'
        ? tailRange(context.narration, inner.start + decision.start, inner.start + decision.end)
        : headRange(context.narration, inner.start + decision.start, inner.start + decision.end)
  if (range.end <= range.start) return null
  return {
    kind: decision.kind,
    score: decision.score,
    ranges: /** @type {Range[]} */ ([[range.start, range.end]]),
  }
}

/**
 * Entry lemmas for the plain single-word entries that normalize by lemma;
 * phrases and regex entries keep their exact match. Empty when nothing is
 * eligible, so the caller can skip the reply parse entirely.
 * @param {string} masked
 * @param {string[]} words
 * @param {Piece[]} found
 * @returns {Promise<Set<string>>}
 */
function lemmaEntrySet(masked, words, found) {
  const eligible = words.filter((word) => regexOf(word) === null && SINGLE_WORD.test(word))
  if (eligible.length === 0 || found.length === 0 || !masked.trim())
    return Promise.resolve(new Set())
  return entryLemmas(eligible)
}

/**
 * Adds lemma matches to `matches` in place from one shared sentence
 * analysis. Only plain single-word entries normalize by lemma; lemma
 * matches pass the same label exclusion as the exact matches.
 * @param {Range[]} labels
 * @param {Match[]} matches
 * @param {Piece[]} found
 * @param {Set<string>} entry
 * @param {Map<string, string>} lemmasBySpan
 */
function applyLemmaMatches(labels, matches, found, entry, lemmasBySpan) {
  const seen = new Set(matches.map((match) => `${match.start}:${match.end}`))
  for (const piece of found) {
    if (!entry.has(lemmasBySpan.get(`${piece.start}:${piece.end}`) ?? '')) continue
    const key = `${piece.start}:${piece.end}`
    if (seen.has(key)) continue
    if (insideLabel(labels, piece.start, piece.end)) continue
    seen.add(key)
    matches.push({ start: piece.start, end: piece.end })
  }
}

/**
 * Adds structural trope spans to `matches` in place from one shared
 * sentence analysis, with the same label exclusion as the exact matches.
 * @param {Range[]} labels
 * @param {Match[]} matches
 * @param {Match[]} structural
 */
function applyStructuralMatches(labels, matches, structural) {
  const seen = new Set(matches.map((match) => `${match.start}:${match.end}`))
  for (const match of structural) {
    const key = `${match.start}:${match.end}`
    if (seen.has(key) || insideLabel(labels, match.start, match.end)) continue
    seen.add(key)
    matches.push(match)
  }
}

/**
 * @param {string} text
 * @param {Settings} settings
 * @returns {Promise<ScorchContext | null>}
 */
async function scorchContext(text, settings) {
  const custom = splitList(settings.customWords)
  const words =
    settings.useDefaultWords === false
      ? custom
      : [...new Set([...splitList(DEFAULT_WORDS), ...custom])]
  if (words.length === 0) return null
  const patterns = matchers(words)
  if (patterns.length === 0) return null

  const opaqueTags = settings.opaqueTags ?? []
  const parsed = parseMarkup(text, { opaqueTags })
  const statuses = statusRanges(parsed.scorchMasked)
  const masked = blankRanges(parsed.scorchMasked, statuses)
  const labels = labelRanges(masked)
  // A label alone (up to its colon) is protected; a match that reaches the
  // colon or runs past it, e.g. `Count: three`, is an intentional pattern.
  const matches = patterns
    .flatMap((pattern) => [...masked.matchAll(pattern)])
    .map((match) => ({
      start: match.index,
      end: match.index + match[0].length,
    }))
    .filter((match) => match.end > match.start && !insideLabel(labels, match.start, match.end))
  const found = pieces(masked).filter((piece) => piece.word)
  const entry = await lemmaEntrySet(masked, words, found)
  // Structural trope patterns are built-ins like WORD_PATTERNS, so they
  // follow useDefaultWords; the piece tags guard every partial cut below.
  // Lemmas, structural spans, and tags share one compromise parse per
  // sentence through the sentence cache.
  const needStructural = settings.useDefaultWords !== false
  if (entry.size === 0 && !needStructural && matches.length === 0) return null
  const analysis = await analyzeSentences(masked)
  if (entry.size > 0) applyLemmaMatches(labels, matches, found, entry, analysis.lemmasBySpan)
  if (needStructural) applyStructuralMatches(labels, matches, analysis.structural)
  if (matches.length === 0) return null

  return {
    masked,
    labels,
    quotes: quoteRanges(masked),
    matches,
    pieceTags: found.map((piece) => analysis.tagsBySpan.get(`${piece.start}:${piece.end}`) ?? []),
    found,
    fallback: settings.scorchFallback ?? 0.35,
    guarded: mergeRanges([...parsed.scorchGuarded, ...statuses]),
  }
}

/**
 * Whether a word segment is a function word: in the stopword set as-is, or
 * via its contraction base (`that's` → `that`, `didn't` → `did`).
 * @param {string} word
 * @returns {boolean}
 */
export function isStopWord(word) {
  const lower = word.toLowerCase().replaceAll('’', "'")
  if (STOPWORDS.has(lower)) return true
  // Irregular negative contractions whose n't-stripped stem is not a word
  // (`wo`, `ca`, `sha`, `ai`); their bases are stopwords.
  if (lower === "won't" || lower === "can't" || lower === "shan't" || lower === "ain't") return true
  if (lower.endsWith("n't")) return STOPWORDS.has(lower.slice(0, -3))
  const [base] = lower.split("'")
  return base !== lower && STOPWORDS.has(base)
}

/** @type {Intl.Segmenter | undefined} */
let WORD_SEGMENTER

/**
 * Word-like `Intl.Segmenter` tokens of `text`, offsets relative to it.
 * Contractions stay one token (`That's`, `didn’t`), unlike `pieces()`.
 * @param {string} text
 * @returns {Piece[]}
 */
export function segmentWords(text) {
  WORD_SEGMENTER ??= new Intl.Segmenter('en', { granularity: 'word' })
  /** @type {Piece[]} */
  const found = []
  for (const part of WORD_SEGMENTER.segment(text)) {
    if (!part.isWordLike) continue
    found.push({
      text: part.segment,
      start: part.index,
      end: part.index + part.segment.length,
      word: true,
    })
  }
  return found
}

/**
 * @param {Piece} piece
 * @param {Match[]} matches
 * @returns {boolean}
 */
function removedBy(piece, matches) {
  return matches.some((match) => piece.start >= match.start && piece.end <= match.end)
}

/**
 * Index in `found` of the last kept piece before a match, within the
 * sentence, or -1 when the match opens the sentence.
 * @param {Piece[]} found
 * @param {Sentence} sentence
 * @param {Match} match
 * @param {Match[]} matches
 * @returns {number}
 */
function keptBefore(found, sentence, match, matches) {
  for (let at = found.length - 1; at >= 0; at--) {
    const piece = /** @type {Piece} */ (found[at])
    if (piece.end > match.start) continue
    if (piece.start < sentence.start) break
    if (!removedBy(piece, matches)) return at
  }
  return -1
}

/**
 * First kept piece at or after a match's end, within the sentence.
 * @param {Piece[]} found
 * @param {Sentence} sentence
 * @param {Match} match
 * @param {Match[]} matches
 * @param {number} from
 * @returns {Piece | undefined}
 */
function keptAfter(found, sentence, match, matches, from) {
  for (let at = from; at < found.length; at++) {
    const candidate = /** @type {Piece} */ (found[at])
    if (candidate.end > sentence.end) break
    if (candidate.start < match.end || removedBy(candidate, matches)) continue
    return candidate
  }
  return undefined
}

/**
 * Whether a partial cut strands a determiner, possessive, or preposition:
 * the kept word before the span is such a function word and what follows
 * the span is punctuation or the end of the sentence (`She lost her.`).
 * A kept word right after the span (`He read a clause today`) is fine and
 * the cut stays partial.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @returns {boolean}
 */
function leavesDangling(sentence, context, inSentence) {
  const { found } = context
  for (const match of inSentence) {
    // A comma-led clause trim (`..., her knuckles white`) leaves its own
    // junction comma behind, so the word before that comma never counts as
    // stranded by this match; other matches in the sentence still count.
    if (context.masked[match.start] === ',') continue
    const before = keptBefore(found, sentence, match, inSentence)
    if (before < 0) continue
    const piece = /** @type {Piece} */ (found[before])
    const tags = context.pieceTags[before] ?? []
    if (
      !tags.some((tag) => DANGLING_TAGS.has(tag)) &&
      !DANGLING_WORDS.has(piece.text.toLowerCase())
    )
      continue
    const after = keptAfter(found, sentence, match, inSentence, before + 1)
    if (!after) return true
    if (GAP_PUNCTUATION.test(context.masked.slice(match.end, after.start))) return true
  }
  return false
}

/**
 * Whether a quote range ends in punctuation before its closing mark,
 * skipping spaces and emphasis markers. Only such a quote was merged
 * with lowercase text after it; a word-final quote (`"legal" loudly`)
 * is mid-sentence dialogue.
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @returns {boolean}
 */
function quoteEndsPunctuation(text, start, end) {
  let punctAt = trailingQuote(text, start, end) - 1
  while (
    punctAt > start &&
    (text[punctAt] === ' ' ||
      text[punctAt] === '\t' ||
      text[punctAt] === '*' ||
      text[punctAt] === '_')
  )
    punctAt--
  return QUOTE_END_PUNCTUATION.test(text[punctAt] ?? '')
}

/**
 * Whether the matches inside one quote make it fall on its own words:
 * the same removed fraction, kept-word, content-word, and dangling
 * checks as a whole sentence, scored on the quote alone.
 * @param {ScorchContext} context
 * @param {number} quoteStart
 * @param {number} quoteEnd
 * @param {Match[]} quoteMatches
 * @returns {boolean}
 */
function quoteFalls(context, quoteStart, quoteEnd, quoteMatches) {
  const quotePieces = context.found.filter(
    (piece) => piece.start >= quoteStart && piece.end <= quoteEnd,
  )
  const removedPieces = quotePieces.filter((piece) => removedBy(piece, quoteMatches)).length
  if (!removedPieces) return false
  const segments = segmentWords(context.masked.slice(quoteStart, quoteEnd)).map((segment) => ({
    ...segment,
    start: segment.start + quoteStart,
    end: segment.end + quoteStart,
  }))
  const removedSegments = segments.filter((segment) => removedBy(segment, quoteMatches))
  const contentRemaining = segments.filter(
    (segment) => !removedSegments.includes(segment) && !isStopWord(segment.text),
  ).length
  return (
    (segments.length > 0 && removedSegments.length / segments.length >= context.fallback) ||
    quotePieces.length - removedPieces < MIN_WORDS_KEPT ||
    contentRemaining < MIN_CONTENT_WORDS_KEPT ||
    leavesDangling({ start: quoteStart, end: quoteEnd }, context, quoteMatches)
  )
}

/**
 * Quotes inside `sentence` that fall on their own words. The segmenter
 * does not split a period inside a quote before a lowercase attribution
 * (`"That is illegal." she said`), so the mixed sentence would score the
 * quote's matches against the attribution's words and leave a partial
 * quote behind. A falling quote is removed whole; the attribution stays
 * for capitalisation. A quote covering the sentence keeps the
 * sentence-wide decision.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @returns {Range[]}
 */
function fallingQuotes(sentence, context, inSentence) {
  /** @type {Range[]} */
  const fallen = []
  for (const [quoteStart, quoteEnd] of context.quotes) {
    if (quoteStart < sentence.start || quoteEnd >= sentence.end) continue
    if (!quoteEndsPunctuation(context.masked, quoteStart, quoteEnd)) continue
    const attribution = spacedLowercase(context.masked, quoteEnd)
    if (attribution < 0 || attribution >= sentence.end) continue
    const quoteMatches = inSentence.filter(
      (match) => match.start >= quoteStart && match.end <= quoteEnd,
    )
    if (quoteMatches.length === 0) continue
    if (quoteFalls(context, quoteStart, quoteEnd, quoteMatches))
      fallen.push(
        expandToQuote(context.masked, { start: quoteStart, end: quoteEnd }, context.quotes, [
          quoteStart,
          quoteEnd,
        ]),
      )
  }
  return fallen
}

/**
 * Fallen quotes beyond the first: `fallingQuotes` skips a quote
 * covering the sentence end, so a second quote holding outside
 * matches (`"that's illegal."` after the attribution) is judged on
 * its own words here and falls whole when {@link quoteFalls} passes.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Range[]} fallen
 * @param {Match[]} outside
 * @returns {Match[]} outside matches not inside a newly fallen quote
 */
function moreFallenQuotes(sentence, context, fallen, outside) {
  /** @type {Match[]} */
  let rest = outside
  for (const [quoteStart, quoteEnd] of context.quotes) {
    if (quoteStart < sentence.start || quoteEnd > sentence.end) continue
    if (fallen.some(([start, end]) => quoteStart >= start && quoteEnd <= end)) continue
    const quoteMatches = rest.filter((match) => match.start >= quoteStart && match.end <= quoteEnd)
    if (quoteMatches.length === 0) continue
    if (!quoteFalls(context, quoteStart, quoteEnd, quoteMatches)) continue
    fallen.push(
      expandToQuote(context.masked, { start: quoteStart, end: quoteEnd }, context.quotes, [
        quoteStart,
        quoteEnd,
      ]),
    )
    rest = rest.filter((match) => !(match.start >= quoteStart && match.end <= quoteEnd))
  }
  return rest
}

/**
 * Whether what remains of a sentence after its fallen quotes and
 * outside matches are removed is no sentence at all: fewer than the
 * kept-word or content-word floors, or a dangling function word.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} removedMatches
 * @returns {boolean}
 */
function quoteRemainderFails(sentence, context, removedMatches) {
  const wordPieces = context.found.filter(
    (piece) => piece.start >= sentence.start && piece.end <= sentence.end,
  )
  const remaining = wordPieces.filter((piece) => !removedBy(piece, removedMatches)).length
  const segments = segmentWords(context.masked.slice(sentence.start, sentence.end)).map(
    (segment) => ({
      ...segment,
      start: segment.start + sentence.start,
      end: segment.end + sentence.start,
    }),
  )
  const removedSegments = segments.filter((segment) =>
    removedMatches.some((match) => segment.start >= match.start && segment.end <= match.end),
  )
  const contentRemaining = segments.filter(
    (segment) => !removedSegments.includes(segment) && !isStopWord(segment.text),
  ).length
  return (
    remaining < MIN_WORDS_KEPT ||
    contentRemaining < MIN_CONTENT_WORDS_KEPT ||
    leavesDangling(sentence, context, removedMatches)
  )
}

/**
 * Decision for a sentence whose quote falls on its own words: the quote
 * goes whole, matches outside it stay partial cuts, and a label
 * overlapped by the quote goes with it. Quotes `fallingQuotes` skipped
 * (one covering the sentence end) holding outside matches are judged
 * on their own words too, and what remains must still pass the
 * kept-word, content-word, and dangling floors, or the whole sentence
 * goes instead of a fragment.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @returns {ScorchDecision | null}
 */
function fallenQuoteDecision(sentence, context, inSentence) {
  const fallen = fallingQuotes(sentence, context, inSentence)
  if (fallen.length === 0) return null
  /** @type {Match[]} */
  let outside = inSentence.filter(
    (match) => !fallen.some(([start, end]) => match.start >= start && match.end <= end),
  )
  outside = moreFallenQuotes(sentence, context, fallen, outside)
  /** @type {Match[]} */
  const removedMatches = [...fallen.map(([start, end]) => ({ start, end })), ...outside]
  if (quoteRemainderFails(sentence, context, removedMatches)) {
    const [wholeStart, wholeEnd] = wholeSpan(sentence, context, true)
    /** @type {Range[]} */
    const wholeLabels = context.labels.filter(
      ([labelStart, labelEnd]) => labelEnd <= wholeStart || labelStart >= wholeEnd,
    )
    const ranges = subtractRanges(
      [[wholeStart, wholeEnd]],
      mergeRanges([...wholeLabels, ...context.guarded]),
    )
    return { whole: true, ranges }
  }
  /** @type {Range[]} */
  const keptLabels = context.labels.filter(([labelStart, labelEnd]) =>
    fallen.every(([start, end]) => labelEnd <= start || labelStart >= end),
  )
  const ranges = subtractRanges(
    mergeRanges([
      ...fallen,
      ...outside.map((match) => /** @type {Range} */ ([match.start, match.end])),
    ]),
    mergeRanges([...keptLabels, ...context.guarded]),
  )
  return { whole: true, ranges }
}

/**
 * Whether a match trims a comma-led clause (`She set the mug down,
 * her knuckles turning white.`): the match starts at the comma
 * (structural spans extended over their possessive) and the words kept
 * before the comma form a viable sentence on their own. Only words that
 * survive the other matches in the sentence count: a first clause gutted
 * by earlier cuts is not viable. Such a trim stays partial when only its
 * share of the sentence passes the whole-sentence fallback fraction; the
 * kept-word, content-word, and dangling floors still apply.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @returns {boolean}
 */
function trimsCommaClause(sentence, context, inSentence) {
  for (const match of inSentence) {
    if (context.masked[match.start] !== ',') continue
    const before = segmentWords(context.masked.slice(sentence.start, match.start))
      .map((segment) => ({
        ...segment,
        start: segment.start + sentence.start,
        end: segment.end + sentence.start,
      }))
      .filter(
        (segment) =>
          !inSentence.some((other) => segment.start >= other.start && segment.end <= other.end),
      )
    if (before.length < MIN_WORDS_KEPT) continue
    if (before.filter((segment) => !isStopWord(segment.text)).length < MIN_CONTENT_WORDS_KEPT)
      continue
    return true
  }
  return false
}
/**
 * Pushes the sentence's removed `#Verb` pieces of one match.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match} match
 * @param {Piece[]} verbs
 * @returns {void}
 */
function verbsInMatch(sentence, context, match, verbs) {
  for (const [index, piece] of context.found.entries()) {
    if (piece.start < match.start || piece.end > match.end) continue
    if (piece.start < sentence.start || piece.end > sentence.end) continue
    if (!(context.pieceTags[index] ?? []).includes('Verb')) continue
    verbs.push(piece)
  }
}

/**
 * Removed `#Verb` pieces in the sentence whose match is not a comma-led
 * clause trim.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @returns {Piece[]}
 */
function removedVerbs(sentence, context, inSentence) {
  /** @type {Piece[]} */
  const verbs = []
  for (const match of inSentence) {
    if (context.masked[match.start] === ',') continue
    verbsInMatch(sentence, context, match, verbs)
  }
  return verbs
}

/**
 * Whether a removed verb sits directly between its kept subject and its
 * kept object (`She noted down the exact time` leaves `She the exact
 * time`): a kept `#Noun`/`#Pronoun` immediately before it and a kept
 * `#Determiner`/`#Noun`/`#Pronoun`/`#Adjective` immediately after it,
 * with no comma between them (a clause boundary).
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @param {Piece} piece
 * @returns {boolean}
 */
function strandsAt(sentence, context, inSentence, piece) {
  const { found } = context
  const point = { start: piece.start, end: piece.start }
  const before = keptBefore(found, sentence, point, inSentence)
  if (before < 0) return false
  if (!(context.pieceTags[before] ?? []).some((tag) => tag === 'Noun' || tag === 'Pronoun'))
    return false
  const kept = /** @type {Piece} */ (found[before])
  const after = keptAfter(
    found,
    sentence,
    { start: piece.end, end: piece.end },
    inSentence,
    before + 1,
  )
  if (!after) return false
  const afterIndex = found.indexOf(after)
  const afterTags = context.pieceTags[afterIndex] ?? []
  const headed = afterTags.some(
    (tag) => tag === 'Determiner' || tag === 'Noun' || tag === 'Pronoun' || tag === 'Adjective',
  )
  return headed && !context.masked.slice(kept.end, after.start).includes(',')
}

/**
 * Whether a partial cut deletes a verb directly between its kept subject
 * and its kept object (`She noted down the exact time`): the removed verb
 * leaves `She the exact time`, which no floor catches when the subject is
 * a pronoun and the object a plain noun phrase. Promotes to whole.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @returns {boolean}
 */
function strandsVerb(sentence, context, inSentence) {
  return removedVerbs(sentence, context, inSentence).some((piece) =>
    strandsAt(sentence, context, inSentence, piece),
  )
}

/**
 * Whether the sentence falls on its in-sentence matches: the removed share
 * passes the fallback fraction (a comma-clause trim exempted), the remnant
 * drops below the kept-word or content-word floors, a dangling function
 * word is stranded, or a verb is cut between its subject and its object.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @param {{ start: number, end: number }[]} segments
 * @param {{ start: number, end: number }[]} removedSegments
 * @param {number} contentRemaining
 * @param {number} remaining
 * @returns {boolean}
 */
function scorchWhole(
  sentence,
  context,
  inSentence,
  segments,
  removedSegments,
  contentRemaining,
  remaining,
) {
  const commaTrim = trimsCommaClause(sentence, context, inSentence)
  const fallbackHit =
    segments.length > 0 && removedSegments.length / segments.length >= context.fallback
  return (
    (fallbackHit && !commaTrim) ||
    remaining < MIN_WORDS_KEPT ||
    contentRemaining < MIN_CONTENT_WORDS_KEPT ||
    leavesDangling(sentence, context, inSentence) ||
    strandsVerb(sentence, context, inSentence)
  )
}

/**
 * Merged word segments of the sentence with the removed ones flagged and
 * the kept content words counted.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @returns {{ segments: Piece[], removedSegments: Piece[], contentRemaining: number }}
 */
function scorchSegments(sentence, context, inSentence) {
  const segments = segmentWords(context.masked.slice(sentence.start, sentence.end)).map(
    (segment) => ({
      ...segment,
      start: segment.start + sentence.start,
      end: segment.end + sentence.start,
    }),
  )
  const removedSegments = segments.filter((segment) =>
    inSentence.some((match) => segment.start >= match.start && segment.end <= match.end),
  )
  const contentRemaining = segments.filter(
    (segment) => !removedSegments.includes(segment) && !isStopWord(segment.text),
  ).length
  return { segments, removedSegments, contentRemaining }
}

/**
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @returns {ScorchDecision | null}
 */
function scorchDecide(sentence, context) {
  const { matches, found, labels } = context
  const inSentence = matches.filter(
    (match) => match.start < sentence.end && sentence.start < match.end,
  )
  if (inSentence.length === 0) return null
  const wordPieces = found.filter(
    (piece) => piece.start >= sentence.start && piece.end <= sentence.end,
  )
  if (wordPieces.length === 0) return null
  const removed = wordPieces.filter((piece) =>
    inSentence.some((match) => piece.start >= match.start && piece.end <= match.end),
  ).length
  if (!removed) return null
  const remaining = wordPieces.length - removed
  // A falling quote goes whole before the mixed-sentence checks.
  const fallenDecision = fallenQuoteDecision(sentence, context, inSentence)
  if (fallenDecision) return fallenDecision
  // Density counts merged word segments, not pieces: contractions are one
  // word, and a remnant with fewer than two content words is not a sentence.
  const { segments, removedSegments, contentRemaining } = scorchSegments(
    sentence,
    context,
    inSentence,
  )
  const whole = scorchWhole(
    sentence,
    context,
    inSentence,
    segments,
    removedSegments,
    contentRemaining,
    remaining,
  )
  const [wholeStart, wholeEnd] = wholeSpan(sentence, context, whole)
  // A label overlapped by the fallback range goes with it; keeping it
  // would leave an empty `Evidence:` header behind.
  /** @type {Range[]} */
  const keptLabels = labels.filter(
    ([labelStart, labelEnd]) => !whole || labelEnd <= wholeStart || labelStart >= wholeEnd,
  )
  const ranges = whole
    ? subtractRanges([[wholeStart, wholeEnd]], mergeRanges([...keptLabels, ...context.guarded]))
    : inSentence.map((match) => /** @type {Range} */ ([match.start, match.end]))
  return { whole, ranges }
}

/**
 * @param {string} text
 * @param {number} from
 * @param {string} marker
 * @param {number} step
 * @returns {number}
 */
function markerRun(text, from, marker, step) {
  let run = 0
  while (text[from + step * run] === marker) run++
  return run
}

/**
 * @param {string} text
 * @param {Sentence} sentence
 * @param {Range[]} quotes
 * @param {Range} span
 * @returns {Range}
 */
function expandToQuote(text, sentence, quotes, span) {
  let [wholeStart, wholeEnd] = span
  for (const [quoteStart, quoteEnd] of quotes) {
    if (sentence.start < quoteEnd && quoteStart < sentence.end) {
      let start = quoteStart
      let end = quoteEnd
      // Balanced emphasis hugging the quote (`*"..."*`) goes with it, or
      // the kept text inherits a dangling star on each side.
      const marker = text[start - 1]
      if (marker === '*' || marker === '_') {
        const openRun = markerRun(text, start - 1, marker, -1)
        const closeRun = markerRun(text, end, marker, 1)
        if (openRun > 0 && openRun === closeRun) {
          start -= openRun
          end += closeRun
        }
      }
      wholeStart = Math.min(wholeStart, start)
      wholeEnd = Math.max(wholeEnd, end)
    }
  }
  return [wholeStart, wholeEnd]
}

/**
 * Span a fallback (`whole`) cut removes: the plain sentence range when
 * emphasis is balanced, else the core range (plus/minus the one adjacent
 * space the model lane eats, since masked markup reads as spaces).
 * A fallback cut inside a quote takes the quote, or the kept sentences
 * of that quote are left with a dangling quote mark.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {boolean} whole
 * @returns {Range}
 */
function wholeSpan(sentence, context, whole) {
  const inner = core(context.masked, sentence)
  const balanced = inner.lead === inner.trail
  let wholeStart = balanced ? sentence.start : inner.start
  let wholeEnd = balanced ? sentence.end : inner.end
  if (!balanced && inner.lead && !inner.trail && context.masked[wholeEnd] === ' ') wholeEnd++
  if (!balanced && inner.trail && !inner.lead && context.masked[wholeStart - 1] === ' ')
    wholeStart--
  if (whole)
    [wholeStart, wholeEnd] = expandToQuote(context.masked, sentence, context.quotes, [
      wholeStart,
      wholeEnd,
    ])
  if (
    whole &&
    (wholeStart === 0 || context.masked[wholeStart - 1] === '\n') &&
    context.masked[wholeEnd] === '\n'
  )
    wholeEnd++
  return [wholeStart, wholeEnd]
}

/**
 * @param {string} text
 * @param {Settings} settings
 * @param {Lane} lane
 * @returns {Promise<{ context: LaneContext, planned: Decision[] } | null>}
 */
async function sentenceDecisions(text, settings, lane) {
  const context = await lane.context(text, settings)
  if (!context) return null
  /** @type {Decision[]} */
  const planned = []
  for (const sentence of sentences(context.masked)) {
    // biome-ignore lint/performance/noAwaitInLoops: sentences decide in order against one shared scorer; planned order is the output order
    const decision = await lane.decide(sentence, context, settings)
    if (!decision) continue
    const { ranges } = decision
    if (ranges.length === 0) continue
    if (
      ranges.some(([start, end]) => context.guarded.some(([from, to]) => start < to && from < end))
    )
      continue
    planned.push(decision)
  }
  return { context, planned }
}

/** @type {(score: Score) => Lane} */
const modelLane = (score) => ({
  context: modelContext,
  decide: (sentence, context, settings) =>
    modelDecide(sentence, /** @type {ModelContext} */ (context), settings, score),
})

const scorchLane = {
  context: scorchContext,
  decide: scorchDecide,
}

/**
 * First-level `readsClean` follow-ups for pre-scored bodies: the tail core
 * and head remainder each partially-hot sentence validates against. Mirrors
 * `modelSentence` gating so only sentences that reach validation prefetch.
 * @param {{ body: string, keptCredit: number }[]} bodies
 * @param {Map<string, ScoredPiece[]>} cache
 * @param {Settings} settings
 * @returns {string[]}
 */
function followUpTexts(bodies, cache, settings) {
  /** @type {string[]} */
  const follow = []
  for (const { body, keptCredit } of bodies) {
    const scored = cache.get(body)
    if (!scored) continue
    const words = scored.filter((piece) => piece.word)
    const hotWords = words.filter(hot)
    if (hotWords.length === 0 || hotWords.length === words.length) continue
    if (Math.max(...hotWords.map((piece) => piece.prob)) < settings.threshold) continue
    const tail = tailOf(scored, keptCredit)
    if (tail) follow.push(body.slice(0, tail.start) + body.slice(tail.end))
    const head = headOf(scored)
    if (head) follow.push(body.slice(0, head.start) + body.slice(head.end))
  }
  return follow
}

/**
 * Pre-score every candidate narration sentence in one batch call, then every
 * first-level `readsClean` follow-up in a second one. The returned wrapper
 * serves both from its cache, so the per-sentence path below makes no scorer
 * call of its own; anything the pre-score could not foresee (a head core
 * behind a hot remainder) falls through to the lone scorer. Scorers without
 * `batch` pass through untouched.
 * @param {string} text
 * @param {Score} score
 * @param {Settings} settings
 * @returns {Promise<Score>}
 */
async function batchedScore(text, score, settings) {
  const batch = typeof score.batch === 'function' ? score.batch : null
  if (!batch) return score
  const context = modelContext(text, settings)
  /** @type {{ body: string, keptCredit: number }[]} */
  const bodies = []
  for (const sentence of sentences(context.masked)) {
    const held = modelBody(sentence, context)
    if (held) bodies.push(held)
  }
  /** @type {Map<string, ScoredPiece[]>} */
  const cache = new Map()
  const fill = async (texts) => {
    const fresh = [...new Set(texts.filter((candidate) => !cache.has(candidate)))]
    if (fresh.length === 0) return
    const out = await batch(fresh)
    fresh.forEach((candidate, at) => {
      cache.set(candidate, out[at])
    })
  }
  await fill(bodies.map(({ body }) => body))
  if (settings.cutTails) await fill(followUpTexts(bodies, cache, settings))
  return async (candidate) => {
    const hit = cache.get(candidate)
    if (hit) return hit
    const out = await score(candidate)
    cache.set(candidate, out)
    return out
  }
}

/**
 * @param {string} text
 * @param {Score} score
 * @param {Settings} settings
 * @returns {Promise<ModelDecision[]>}
 */
async function modelCuts(text, score, settings) {
  if (!(settings.cutSentences || settings.cutTails)) return []

  const found = await sentenceDecisions(
    text,
    settings,
    modelLane(await batchedScore(text, score, settings)),
  )
  if (!found) return []
  const { context, planned } = /** @type {{ context: ModelContext, planned: ModelDecision[] }} */ (
    found
  )

  const size = (context.narration.match(/[\p{L}\p{N}]/gu) ?? []).length
  const budget = Math.max(size * settings.maxCutFraction, BUDGET_FLOOR)
  /** @type {ModelDecision[]} */
  const accepted = []
  let spent = 0
  for (const cut of planned.sort((a, b) => b.score - a.score || a.ranges[0][0] - b.ranges[0][0])) {
    const cost = cut.ranges.reduce(
      (total, [start, end]) =>
        total + (context.narration.slice(start, end).match(/[\p{L}\p{N}]/gu) ?? []).length,
      0,
    )
    if (spent + cost > budget) continue
    spent += cost
    accepted.push(cut)
  }
  return accepted
}

/**
 * @param {string} text
 * @param {number} from
 * @returns {number}
 */
function tagTokenEnd(text, from) {
  if (text[from] !== '<') return -1
  const gt = text.indexOf('>', from)
  if (gt < 0 || !TAG_START.test(text.slice(from, gt + 1))) return -1
  return gt + 1
}

/**
 * Index of the closing quote at the end of `[start, end)`, skipping trailing
 * spaces, emphasis markers and HTML tags, or -1 when there is none.
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @returns {number}
 */
function trailingQuote(text, start, end) {
  let last = end - 1
  while (last > start) {
    const char = text[last]
    if (char === ' ' || char === '\t' || char === '*' || char === '_') last--
    else if (char === '>') {
      const lt = text.lastIndexOf('<', last)
      if (lt < start || tagTokenEnd(text, lt) !== last + 1) break
      last = lt - 1
    } else break
  }
  return text[last] === '"' || CLOSING_QUOTES.has(text[last]) ? last : -1
}

/**
 * Index of the first lowercase letter at or after `from`, skipping spaces,
 * emphasis markers and HTML tags, or -1 when no space precedes it.
 * @param {string} text
 * @param {number} from
 * @returns {number}
 */
function spacedLowercase(text, from) {
  let at = from
  let spaced = false
  while (at < text.length) {
    const char = text[at]
    if (char === ' ' || char === '\t') {
      spaced = true
      at++
      continue
    }
    if (char === '*' || char === '_') {
      at++
      continue
    }
    if (char !== '<') break
    const after = tagTokenEnd(text, at)
    if (after < 0) break
    at = after
  }
  if (!spaced) return -1
  return LOWERCASE_LETTER.test(text[at] ?? '') ? at : -1
}

/**
 * Index of the lowercase letter orphaned by removing a range that ends
 * in a closing quote, or -1 when the range leaves no such attribution.
 * Emphasis markers and HTML tags may sit between the quote and the
 * attribution (`*"..."* she`, `<em>"..."</em> she`); skip them, but a
 * space or tab somewhere in the gap is still required.
 * @param {string} text
 * @param {Range[]} ranges
 * @param {number} start
 * @param {number} end
 * @returns {number}
 */
function attributionLetter(text, ranges, start, end) {
  const quote = trailingQuote(text, start, end)
  if (quote < 0) return -1
  const at = spacedLowercase(text, quote + 1)
  if (at < 0) return -1
  return ranges.some(([from, to]) => at >= from && at < to) ? -1 : at
}

/**
 * A removed quote can orphan its lowercase attribution: capitalise that
 * letter so the kept sentence still reads as a sentence.
 * removeText keeps markup bytes inside a range, so only the ranges it
 * actually dropped shift later indices in `out`.
 * @param {string} text
 * @param {Range[]} ranges
 * @param {string} removed
 * @returns {string}
 */
function capitaliseAttributions(text, ranges, removed) {
  const dropped = subtractRanges(mergeRanges(ranges), parseMarkup(text).markupRanges)
  let out = removed
  for (const [start, end] of [...ranges].reverse()) {
    const letterAt = attributionLetter(text, ranges, start, end)
    if (letterAt < 0) continue
    let shift = 0
    for (const [from, to] of dropped) if (to <= letterAt) shift += to - from
    const at = letterAt - shift
    out = out.slice(0, at) + out[at].toUpperCase() + out.slice(at + 1)
  }
  return out
}

/**
 * Index of the lowercase letter that starts the kept text after a head
 * cut, skipping spaces, emphasis markers and tags, or -1 when the kept
 * text starts with anything else.
 * @param {string} text
 * @param {Range[]} ranges
 * @param {number} end
 * @returns {number}
 */
function headStartLetter(text, ranges, end) {
  let at = end
  while (at < text.length) {
    const char = text[at]
    if (char === ' ' || char === '\t' || char === '\n' || char === '*' || char === '_') {
      at++
      continue
    }
    if (char !== '<') break
    const after = tagTokenEnd(text, at)
    if (after < 0) break
    at = after
  }
  if (!LOWERCASE_LETTER.test(text[at] ?? '')) return -1
  return ranges.some(([from, to]) => at >= from && at < to) ? -1 : at
}

/**
 * A head cut removes the capitalised opener of its clause, so capitalise
 * the lowercase letter that now starts the kept sentence. As in
 * capitaliseAttributions, only the ranges removeText actually dropped
 * shift later indices in `out`.
 * @param {string} text
 * @param {Range[]} heads
 * @param {Range[]} ranges
 * @param {string} removed
 * @returns {string}
 */
function capitaliseHeads(text, heads, ranges, removed) {
  if (heads.length === 0) return removed
  const dropped = subtractRanges(mergeRanges(ranges), parseMarkup(text).markupRanges)
  let out = removed
  for (const [, end] of [...heads].reverse()) {
    const letterAt = headStartLetter(text, ranges, end)
    if (letterAt < 0) continue
    let shift = 0
    for (const [from, to] of dropped) if (to <= letterAt) shift += to - from
    const at = letterAt - shift
    out = out.slice(0, at) + out[at].toUpperCase() + out.slice(at + 1)
  }
  return out
}

/**
 * @param {string} text
 * @param {Settings} settings
 * @returns {Promise<{ text: string, cuts: Cut[], ranges: Range[] }>}
 */
async function scorchCuts(text, settings) {
  const found = await sentenceDecisions(text, settings, /** @type {Lane} */ (scorchLane))
  if (!found) return { text, cuts: [], ranges: [] }
  const { context, planned } =
    /** @type {{ context: ScorchContext, planned: ScorchDecision[] }} */ (found)

  // Keep the last sentence when removal would take every word, so redpen never reverts the whole reply.
  const collected = mergeRanges(planned.flatMap((entry) => entry.ranges))
  const covered = context.found.every((piece) =>
    collected.some(([start, end]) => piece.start >= start && piece.end <= end),
  )
  if (covered) {
    const last =
      /** @type {{ findLast: (predicate: (entry: ScorchDecision) => boolean | number) => ScorchDecision | undefined }} */ (
        /** @type {unknown} */ (planned)
      ).findLast((entry) => entry.whole && entry.ranges.length > 0)
    if (last) last.ranges = []
  }

  const removals = planned.flatMap((entry) => entry.ranges)
  if (removals.length === 0) return { text, cuts: [], ranges: [] }

  const ranges = mergeRanges(removals)
  const cuts = ranges
    .map(([start, end]) => ({ kind: 'scorch', removed: text.slice(start, end).trim() }))
    .filter((cut) => cut.removed)
  if (cuts.length === 0) return { text, cuts: [], ranges: [] }
  const removed = capitaliseAttributions(text, ranges, removeText(text, ranges))
  return {
    text: clean(pruneEmptyTags(removed, { opaqueTags: settings.opaqueTags }), settings.opaqueTags),
    cuts,
    ranges,
  }
}

/**
 * Scorch ranges index the post-model text, so map each one back through the
 * characters the model lane kept. removeText holds markup bytes in place even
 * inside a model range, so kept segments follow the ranges it actually dropped.
 * @param {string} text
 * @param {Range[]} modelRanges
 * @param {Range[]} intermediateRanges
 * @returns {Range[]}
 */
function mapSpans(text, modelRanges, intermediateRanges) {
  if (intermediateRanges.length === 0) return []
  if (modelRanges.length === 0) return mergeRanges(intermediateRanges)
  const dropped = mergeRanges(
    subtractRanges(mergeRanges(modelRanges), parseMarkup(text).markupRanges),
  )
  /** @type {KeptSegment[]} */
  const segments = []
  let origAt = 0
  let interAt = 0
  for (const [start, end] of dropped) {
    if (start > origAt)
      segments.push({
        origStart: origAt,
        interStart: interAt,
        interEnd: interAt + (start - origAt),
      })
    interAt += start - origAt
    origAt = end
  }
  if (origAt < text.length)
    segments.push({
      origStart: origAt,
      interStart: interAt,
      interEnd: interAt + (text.length - origAt),
    })
  /**
   * @param {number} at
   * @returns {number}
   */
  const startOf = (at) => {
    for (const segment of segments) {
      if (at < segment.interEnd) return segment.origStart + (at - segment.interStart)
    }
    return text.length
  }
  /**
   * @param {number} at
   * @returns {number}
   */
  const endOf = (at) => {
    for (const segment of segments) {
      if (at <= segment.interEnd) return segment.origStart + (at - segment.interStart)
    }
    return text.length
  }
  return mergeRanges(
    intermediateRanges.map(([start, end]) => /** @type {Range} */ ([startOf(start), endOf(end)])),
  )
}

/**
 * @param {string} text
 * @param {Score} score
 * @param {Partial<Settings>} [settings]
 * @returns {Promise<{ text: string, cuts: Cut[], spans: Range[], failed: boolean }>}
 */
export async function redpen(text, score, settings = DEFAULTS) {
  const config = { ...DEFAULTS, ...settings }
  /** @type {ModelDecision[]} */
  let model
  try {
    model = await modelCuts(text, score, config)
  } catch (error) {
    // biome-ignore lint/suspicious/noConsole: a scorer failure must stay visible to the host user because the host gives no other error channel here
    console.error('redpen: scorer failed', error)
    return { text, cuts: [], spans: [], failed: true }
  }

  const modelRanges = model.flatMap((cut) => cut.ranges)
  const heads = model.flatMap((cut) =>
    cut.kind === 'head' || cut.kind === 'both' ? [cut.ranges[0]] : [],
  )
  const intermediate =
    modelRanges.length > 0
      ? capitaliseHeads(text, heads, modelRanges, removeText(text, modelRanges))
      : text
  const scorched = await scorchCuts(intermediate, config)
  const cuts = [
    ...model.flatMap((cut) =>
      cut.kind === 'both'
        ? cut.ranges.map(([start, end], at) => ({
            kind: at === 0 ? 'head' : 'tail',
            score: cut.score,
            removed: text.slice(start, end).trim(),
          }))
        : [
            {
              kind: cut.kind,
              score: cut.score,
              removed: text.slice(cut.ranges[0][0], cut.ranges[0][1]).trim(),
            },
          ],
    ),
    ...scorched.cuts,
  ]
  if (cuts.length === 0) return { text, cuts: [], spans: [], failed: false }

  const result = tidy(
    pruneEmptyTags(clean(scorched.text, config.opaqueTags), { opaqueTags: config.opaqueTags }),
  )
  if (!result) return { text, cuts: [], spans: [], failed: false }
  if (!HAS_WORD.test(result) && HAS_WORD.test(text))
    return { text, cuts: [], spans: [], failed: false }
  if (result === text) return { text, cuts: [], spans: [], failed: false }
  const spans = mergeRanges([...modelRanges, ...mapSpans(text, modelRanges, scorched.ranges)])
  return { text: result, cuts, spans, failed: false }
}

/** @type {Readonly<Settings>} */
export const DEFAULTS = Object.freeze({
  threshold: 0.95,
  maxCutFraction: 0.3,
  cutSentences: true,
  cutTails: true,
  scorchFallback: 0.35,
  useDefaultWords: true,
  customWords: '',
  opaqueTags: DEFAULT_OPAQUE,
})
