// @ts-strict

import {
  isAdjective,
  isAdverb,
  isConjunction,
  isDeterminer,
  isNoun,
  isPossessive,
  isPreposition,
  isPronoun,
  isVerb,
} from './pos-tags.js'

/** @typedef {import('../core/types.js').AnnotatedPiece} AnnotatedPiece */
/** @typedef {import('../core/types.js').Term} Term */
/** @typedef {import('../core/types.js').MatchRange} MatchRange */

const OPEN_FORM = /^(?:re)?open(?:s|ed|ing)?$/u
const CLOSE_FORM = /^clos(?:e|es|ed|ing)$/u
const PARTICIPLE_FORM = /ed$/u

const GOLDFISH_MAX_DISTANCE = 10
const GOLDFISH_SUBJECTS = new Set(['he', 'she', 'they', 'i', 'we', 'you', 'it'])
const MOUTH_WORDS = new Set(['mouth', 'lips', 'jaw'])

const MOUTH_HINT = /\b(?:mouth|lips|jaw)\b/iu
const TROPE_LOCATIONS = new Set(['on', 'in', 'at', 'around', 'against', 'into', 'onto'])
const CLAUSE_BOUNDARY = /[,.;:!?…]/u
const POSSESSIVE_WORDS = new Set(['her', 'his', 'their', 'my', 'your', 'its', 'our'])
const NON_SPACE = /\S/u

/** @type {string[]} */
const STRUCTURAL_DESCRIPTIONS = [
  'goldfish mouth: mouth, lips or jaw followed by verbs that open then close, optionally opening again, within 10 terms with no new subject between; trailing again and preceding possessive are included',
  'UD dependency frames: counting/tallying & numeral echoes, mock-authority rule-making & verdicts, prohibitions, clerical bookkeeping & fragments, courtroom indictments (you + verb + >=2 spatial/temporal/evidential PPs or fragments), and meta-commentary / antithesis contrast pairs.',
]

/**
 * Whether a sentence slice can hold a POS-only structural trope (goldfish mouth).
 * @param {string} slice
 * @returns {boolean}
 */
function hasStructuralHint(slice) {
  return MOUTH_HINT.test(slice)
}

/**
 * Terms of the run starting at `at`, extending while `follows` holds for each next term.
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
 * Span end extended over a directly following prepositional phrase (`go white on the sofa fabric`).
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
 * Comma-joined start of a possessive-led trope span.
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
  /** @param {number} from @param {number} to */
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
 * Extend a goldfish span left over a preceding possessive and its comma.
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

/**
 * Whether a piece can advance a goldfish stage: a verb, an `-ed`
 * participle adjective, or a predicative adjective. A bare adjective
 * counts only predicatively, so `a sound close to a sob` never
 * advances a stage.
 * @param {AnnotatedPiece} piece
 * @param {RegExp} form
 * @param {AnnotatedPiece | undefined} prev
 * @returns {boolean}
 */
function isVerbalForm(piece, form, prev) {
  if (!form.test(piece.text.toLowerCase())) return false
  return (
    isVerb(piece) ||
    (isAdjective(piece) &&
      (PARTICIPLE_FORM.test(piece.text.toLowerCase()) ||
        (prev !== undefined && isVerb(prev)) ||
        MOUTH_WORDS.has(prev?.text.toLowerCase() ?? '')))
  )
}

/**
 * Next goldfish open/close stage for one piece.
 * @param {number} stage
 * @param {AnnotatedPiece} piece
 * @param {AnnotatedPiece | undefined} prev
 * @returns {number}
 */
function nextGoldfishStage(stage, piece, prev) {
  if (stage === 0) return isVerbalForm(piece, OPEN_FORM, prev) ? 1 : 0
  if (stage === 1) return isVerbalForm(piece, CLOSE_FORM, prev) ? 2 : 1
  return isVerbalForm(piece, OPEN_FORM, prev) ? 3 : 2
}

/**
 * Whether a term starts a new subject phrase. The relative `that`
 * directly after the mouth term does not start a subject.
 * @param {AnnotatedPiece} piece
 * @param {string} word
 * @param {boolean} first
 * @returns {boolean}
 */
function startsNewSubject(piece, word, first) {
  return !(first && word === 'that') && (isDeterminer(piece) || isNoun(piece) || isPronoun(piece))
}

/**
 * Prepositional-object state for one goldfish-scan piece.
 * @param {Term[]} terms
 * @param {number} at
 * @param {number} ppLeft
 * @returns {{ object: boolean, left: number }}
 */
function ppAdvance(terms, at, ppLeft) {
  const piece = /** @type {Term} */ (terms[at])
  if (isPreposition(terms, at)) return { object: false, left: 3 }
  const object = ppLeft > 0 && !isVerb(piece) && !isConjunction(terms, at)
  if (object) return { object, left: ppLeft - 1 }
  if (isVerb(piece) || isConjunction(terms, at)) return { object, left: 0 }
  return { object, left: ppLeft }
}

/**
 * Stage scan after the mouth term within `GOLDFISH_MAX_DISTANCE` terms.
 * Null when a new subject before stage 2 aborts the run. A noun
 * phrase governed by a preposition never aborts the run. `as` counts
 * as a conjunction, so `opens as the door closes` still aborts at `the`.
 * @param {Term[]} terms
 * @param {number} at
 * @returns {{ stage: number, lastAt: number, closeAt: number } | null}
 */
function goldfishRun(terms, at) {
  let stage = 0
  let lastAt = -1
  let closeAt = -1
  let ppLeft = 0
  for (let index = at + 1; index < terms.length && index - at <= GOLDFISH_MAX_DISTANCE; index++) {
    const piece = /** @type {Term} */ (terms[index])
    const word = piece.text.toLowerCase()
    const pp = ppAdvance(terms, index, ppLeft)
    if (GOLDFISH_SUBJECTS.has(word)) {
      if (stage === 2) break
      return null
    }
    if (stage < 2 && !pp.object && startsNewSubject(piece, word, index === at + 1)) return null
    ppLeft = pp.left
    stage = nextGoldfishStage(stage, piece, terms[index - 1])
    if (stage === 2 && isVerbalForm(piece, CLOSE_FORM, terms[index - 1])) closeAt = index
    if (stage === 3) {
      lastAt = index
      break
    }
  }
  return { stage, lastAt, closeAt }
}

/**
 * Goldfish-mouth span for one mouth-term candidate. A trailing
 * `again` goes with the span.
 * @param {Term[]} terms
 * @param {Term[]} matched
 * @returns {MatchRange | null}
 */
function goldfishRange(terms, matched) {
  const [mouth] = matched
  const at = terms.indexOf(/** @type {Term} */ (mouth))
  if (at < 0) return null
  const run = goldfishRun(terms, at)
  if (!run) return null
  let { lastAt } = run
  if (lastAt < 0) {
    if (run.stage !== 2) return null
    lastAt = run.closeAt
  }
  const last = /** @type {Term} */ (terms[lastAt])
  const next = terms[lastAt + 1]
  return {
    start: /** @type {Term} */ (mouth).start,
    end: next?.text.toLowerCase() === 'again' ? next.end : last.end,
  }
}

/**
 * Goldfish-mouth spans of one sentence slice, each extended over a
 * preceding possessive.
 * @param {string} text
 * @param {Term[]} terms
 * @param {(at: number) => string} wordOf
 * @returns {MatchRange[]}
 */
function mouthSpans(text, terms, wordOf) {
  if (!MOUTH_HINT.test(text)) return []
  /** @type {MatchRange[]} */
  const spans = []
  for (let at = 0; at < terms.length; at++) {
    if (!MOUTH_WORDS.has(wordOf(at))) continue
    const matched = followingRun(
      terms,
      at,
      (term) =>
        term.text.toLowerCase() === 'that' || isAdverb(term) || isAdjective(term) || isVerb(term),
    )
    if (matched.length < 2) continue
    const span = goldfishRange(terms, matched)
    if (span) spans.push(extendOverPossessive(text, terms, span))
  }
  return spans
}

/**
 * Structural spans of one parsed Intl sentence slice, located by term
 * scans and validated on terms. `text` and `terms` are slice-relative,
 * so every span indexes `text` directly.
 * @param {string} text
 * @param {Term[]} terms
 * @returns {MatchRange[]}
 */
function structuralInSentence(text, terms) {
  if (terms.length === 0) return []
  /**
   * @param {number} at
   * @returns {string}
   */
  const wordOf = (at) => terms[at]?.text.toLowerCase() ?? ''
  /** @type {MatchRange[]} */
  const found = []
  /**
   * @param {MatchRange | null} span
   * @param {'legal' | 'body'} kind
   * @param {string} trope
   */
  const push = (span, kind, trope) => {
    if (span) found.push({ ...span, kind, trope })
  }
  for (const span of mouthSpans(text, terms, wordOf)) push(span, 'body', 'goldfish')
  return found
}

export { STRUCTURAL_DESCRIPTIONS, hasStructuralHint, structuralInSentence }
