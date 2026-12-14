// @ts-strict

import {
  isAdjective,
  isAdverb,
  isDeterminer,
  isNegative,
  isNoun,
  isPossessive,
  isPreposition,
  isPronoun,
  isVerb,
} from './pos-tags.js'

/** @typedef {import('../core/types.js').Term} Term */
/** @typedef {import('../core/types.js').MatchRange} MatchRange */

const FIRST_LOCATIVE = new Set(['in', 'on', 'at'])
const SECOND_LOCATIVE = new Set(['in', 'at', 'on', 'before', 'after'])
const PRAISE_AFTER_DID = new Set(['well', 'right', 'great', 'good', 'fine', 'best'])
const TROPE_LOCATIONS = new Set(['on', 'in', 'at', 'around', 'against', 'into', 'onto'])
const CLAUSE_BOUNDARY = /[,.;:!?…]/u
const DISCARD_AFTER_IN = new Set([
  'fact',
  'truth',
  'reality',
  'short',
  'silence',
  'surprise',
  'relief',
  'pain',
  'vain',
])
const DISCARD_AFTER_AT = new Set(['least', 'once', 'all', 'first'])
const POSSESSIVE_WORDS = new Set(['her', 'his', 'their', 'my', 'your', 'its', 'our'])
const INDICTMENT_LEAD = new Set(['and', 'no', 'so', 'well'])

const LEADING_YOU = /^\s*["“«*_]*\s*(?:(?:and|no|so|well)[,\s]+)?you\b/iu

const LOCATIVE_COMMA = /,\s*(?:in|on|at)\b/iu

const SENTENCE_TERMINATOR = /[.!?…]/u
const ACCUSATION = /\b(?:this|that|my|our)\b/iu
const EMPHATIC_END = /^\s*[!?]/u
const NON_SPACE = /\S/u

/**
 * Whether the term at `at` is a locative for the indictment: an allowed
 * preposition led by a comma. Discourse phrases (`in fact`, `at least`)
 * and indefinite phrases never count. Emphatic accusations can
 * include personal locations such as `in my kitchen`.
 * @param {string} text
 * @param {Term[]} terms
 * @param {number} at
 * @param {ReadonlySet<string>} allowed
 * @param {boolean} personal
 * @returns {boolean}
 */
function isLocative(text, terms, at, allowed, personal) {
  const term = /** @type {Term} */ (terms[at])
  const word = term.text.toLowerCase()
  if (!allowed.has(word) || !isPreposition(terms, at)) return false
  const previous = /** @type {Term} */ (terms[at - 1])
  if (!text.slice(previous.end, term.start).includes(',')) return false
  const next = terms[at + 1]
  if (!next) return false
  const nextWord = next.text.toLowerCase()
  if (word === 'in' && DISCARD_AFTER_IN.has(nextWord)) return false
  if (word === 'at' && DISCARD_AFTER_AT.has(nextWord)) return false
  if (nextWord === 'a' || nextWord === 'an' || (!personal && POSSESSIVE_WORDS.has(nextWord)))
    return false
  return true
}

/**
 * Indexes of the first three comma-led prepositional locatives after
 * `verbAt`.
 * @param {string} text
 * @param {Term[]} terms
 * @param {number} verbAt
 * @param {boolean} [personal]
 * @returns {number[]}
 */
function locativeIndexes(text, terms, verbAt, personal = false) {
  /** @type {number[]} */
  const locatives = []
  for (let at = verbAt + 1; at < terms.length && locatives.length < 3; at++) {
    const allowed = locatives.length === 0 ? FIRST_LOCATIVE : SECOND_LOCATIVE
    if (isLocative(text, terms, at, allowed, personal)) locatives.push(at)
  }
  return locatives
}

/**
 * Index of the last term of the indictment span: the last term before a
 * sentence terminator, so quoted dialogue keeps its trailing
 * attribution. Falls back to the sentence's last term.
 * @param {string} text
 * @param {Term[]} terms
 * @param {number} fromAt
 * @returns {number}
 */
function indictmentEndAt(text, terms, fromAt) {
  for (let at = fromAt; at < terms.length; at++) {
    const term = /** @type {Term} */ (terms[at])
    const to = terms[at + 1]?.start ?? text.length
    if (SENTENCE_TERMINATOR.test(text.slice(term.end, to))) return at
  }
  return terms.length - 1
}

/**
 * Two locations alone also describe ordinary actions. Require both
 * an emphatic ending and a personal or pointing word in that case.
 * @param {string} text
 * @param {Term[]} terms
 * @param {Term[]} matched
 * @returns {MatchRange | null}
 */
function indictmentRange(text, terms, matched) {
  const youAt = terms.indexOf(/** @type {Term} */ (matched[0]))
  if (
    youAt < 0 ||
    !terms.slice(0, youAt).every((term) => INDICTMENT_LEAD.has(term.text.toLowerCase()))
  )
    return null
  const verbAt = terms.indexOf(/** @type {Term} */ (matched[matched.length - 1]))
  const did = matched.find((term) => term.text.toLowerCase() === 'did')
  if (did) {
    const afterDid = terms[terms.indexOf(did) + 1]?.text.toLowerCase()
    if (afterDid !== undefined && PRAISE_AFTER_DID.has(afterDid)) return null
  }
  const [, , third] = locativeIndexes(text, terms, verbAt)
  const endAt = indictmentEndAt(text, terms, third ?? verbAt)
  if (third === undefined) {
    const { end } = /** @type {Term} */ (terms[endAt])
    if (!EMPHATIC_END.test(text.slice(end)) || !ACCUSATION.test(text.slice(0, end))) return null
    const [, second] = locativeIndexes(text, terms, verbAt, true)
    if (second === undefined || second >= endAt) return null
    if (CLAUSE_BOUNDARY.test(text.slice(/** @type {Term} */ (terms[second]).end, end))) return null
  }
  return {
    start: /** @type {Term} */ (matched[0]).start,
    end: /** @type {Term} */ (terms[endAt]).end,
  }
}

/**
 * Span end extended over a directly following prepositional phrase
 * (`go white on the sofa fabric`), or the span end when none follows.
 * @param {string} text
 * @param {Term[]} terms
 * @param {MatchRange} span
 * @returns {number}
 */
function locativeEnd(text, terms, span) {
  const lastAt = terms.findIndex((term) => term.end === span.end)
  const next = terms[lastAt + 1]
  if (
    lastAt < 0 ||
    !next ||
    !TROPE_LOCATIONS.has(next.text.toLowerCase()) ||
    NON_SPACE.test(text.slice(span.end, next.start))
  )
    return span.end
  let { end } = next
  for (let index = lastAt + 2; index < terms.length; index++) {
    const piece = /** @type {Term} */ (terms[index])
    const prev = /** @type {Term} */ (terms[index - 1])
    if (CLAUSE_BOUNDARY.test(text.slice(prev.end, piece.start))) break
    if (
      !(
        isDeterminer(piece) ||
        isPossessive(terms, index) ||
        isAdjective(piece) ||
        isNoun(piece) ||
        isPronoun(piece)
      )
    )
      break
    ;({ end } = piece)
  }
  return end
}

/**
 * Comma-joined start of a possessive-led trope span. A comma before
 * the possessive, or before a coordinating `and` there, joins the
 * span. A comma inside a closing quote stays behind.
 * @param {string} text
 * @param {Term[]} terms
 * @param {number} at
 * @param {Term} possessive
 * @returns {{ start: number, commaLed: boolean }}
 */
function commaJoin(text, terms, at, possessive) {
  let { start } = possessive
  let commaLed = false
  const before = terms[at - 2]
  if (!before) return { start, commaLed }
  /**
   * Offset of a trailing comma in `text[from..to]`, or -1 when the gap after the comma holds a non-space.
   * @param {number} from
   * @param {number} to
   * @returns {number}
   */
  const commaAt = (from, to) => {
    const gap = text.slice(from, to)
    const comma = gap.lastIndexOf(',')
    return comma >= 0 && !NON_SPACE.test(gap.slice(comma + 1)) ? from + comma : -1
  }
  const comma = commaAt(before.end, possessive.start)
  if (comma >= 0) {
    start = comma
    commaLed = true
  } else if (before.text.toLowerCase() === 'and') {
    const grand = terms[at - 3]
    if (grand) {
      const atComma = commaAt(grand.end, before.start)
      if (atComma >= 0) {
        start = atComma
        commaLed = true
      }
    }
  }
  return { start, commaLed }
}

/**
 * Extend a goldfish span left over a preceding possessive and its
 * comma. A comma-led clause also takes a following prepositional
 * phrase. Without the extension, the kept possessive heads a deleted
 * phrase and the dangling check promotes the cut to the whole sentence.
 * @param {string} text
 * @param {Term[]} terms
 * @param {MatchRange} span
 * @returns {MatchRange}
 */
function extendOverPossessive(text, terms, span) {
  const at = terms.findIndex((term) => term.start === span.start)
  if (at < 1) return span
  const possessive = /** @type {Term} */ (terms[at - 1])
  if (!POSSESSIVE_WORDS.has(possessive.text.toLowerCase())) return span
  const { start, commaLed } = commaJoin(text, terms, at, possessive)
  let { end } = span
  if (commaLed) end = locativeEnd(text, terms, span)
  return { start, end }
}

/** @type {string[]} */
const STRUCTURAL_DESCRIPTIONS = [
  'goldfish mouth: mouth, lips or jaw followed by verbs that open then close, optionally opening again, within 10 terms with no new subject (he, she, they, i, we, you, it, or a determiner/noun phrase) between, except a noun phrase governed by a preposition after the open verb (opened in shock, closed); open/close must be verbs or predicative adjectives (after a verb or the mouth term); a trailing again is included and a preceding possessive is included',
  'courtroom indictment: you plus a verb and three comma-led locations or times, or two with a personal or pointing word and a question or exclamation. Also catches a clipped accusation followed by two fragments giving the place, time or evidence and an optional “you expect me to…” question. Praise after did and discourse phrases such as in fact or at least are spared.',
]

/**
 * Terms of the run starting at `at`, extending while `follows` holds for
 * each next term. The starting term always heads the run.
 * @param {Term[]} terms
 * @param {number} at
 * @param {(term: Term) => boolean} follows
 * @returns {Term[]}
 */
function followingRun(terms, at, follows) {
  /** @type {Term[]} */
  const matched = [/** @type {Term} */ (terms[at])]
  for (let next = at + 1; next < terms.length; next++) {
    const term = /** @type {Term} */ (terms[next])
    if (!follows(term)) break
    matched.push(term)
  }
  return matched
}

/**
 * Courtroom-indictment spans of one sentence slice: a sentence-opening
 * `you` with a following adverb/negative/verb run, validated by
 * `indictmentRange`.
 * @param {string} text
 * @param {Term[]} terms
 * @param {(at: number) => string} wordOf
 * @returns {MatchRange[]}
 */
function indictmentSpans(text, terms, wordOf) {
  if (!LEADING_YOU.test(text) || !LOCATIVE_COMMA.test(text)) return []
  /** @type {MatchRange[]} */
  const spans = []
  for (let at = 0; at < terms.length; at++) {
    if (wordOf(at) !== 'you') continue
    const matched = followingRun(
      terms,
      at,
      (term) => isAdverb(term) || isNegative(term) || isVerb(term),
    )
    if (matched.length < 2) continue
    const span = indictmentRange(text, terms, matched)
    if (span) spans.push(span)
  }
  return spans
}

export {
  LEADING_YOU,
  LOCATIVE_COMMA,
  STRUCTURAL_DESCRIPTIONS,
  extendOverPossessive,
  followingRun,
  indictmentSpans,
}
