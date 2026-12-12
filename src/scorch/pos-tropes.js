// @ts-strict

import {
  isAdjective,
  isAdverb,
  isConjunction,
  isDeterminer,
  isNoun,
  isPreposition,
  isPronoun,
  isVerb,
} from './pos-tags.js'
import {
  LEADING_YOU,
  LOCATIVE_COMMA,
  extendOverPossessive,
  followingRun,
  indictmentSpans,
} from './pos-tropes-locative.js'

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
/** @typedef {{ start: number, end: number, kind?: 'legal' | 'body', trope?: string }} MatchRange */
// Structural slop tropes over wink terms: goldfish mouths (body pack,
// kind 'body') and the courtroom indictment (legal pack, kind 'legal',
// sole owner since the `you did …` regex left lists.js). Token scans
// locate candidates; term scans validate spans (goldfish open/close
// stages abort at a new subject pronoun, indictment needs three
// comma-led locatives). White knuckles is a body regex pack entry.

const OPEN_FORM = /^(?:re)?open(?:s|ed|ing)?$/u
const CLOSE_FORM = /^clos(?:e|es|ed|ing)$/u
const PARTICIPLE_FORM = /ed$/u

const GOLDFISH_MAX_DISTANCE = 10
const GOLDFISH_SUBJECTS = new Set(['he', 'she', 'they', 'i', 'we', 'you', 'it'])
const MOUTH_WORDS = new Set(['mouth', 'lips', 'jaw'])

// Per-trope prefilter before the structural scans: most sentences hold
// none of the trope nouns, and in 2nd-person RP nearly every sentence holds
// `you`, so the indictment gate also needs a sentence-leading `you` plus a
// comma-led locative. `hasStructuralHint` decides whether the scans run
// at all; `structuralInSentence` re-checks each gate per trope.
const MOUTH_HINT = /\b(?:mouth|lips|jaw)\b/iu

/**
 * Whether a sentence slice can hold any structural trope.
 * @param {string} slice
 * @returns {boolean}
 */
function hasStructuralHint(slice) {
  return MOUTH_HINT.test(slice) || (LEADING_YOU.test(slice) && LOCATIVE_COMMA.test(slice))
}

/**
 * Whether a piece can advance a goldfish stage: a verb piece, or an
 * `-ed` participle adjective (`mouth slowly opened, closed`); a bare
 * adjective counts only predicatively (after a verb or the mouth term:
 * `fell open`, `mouth open, closed`); a bare adjective elsewhere
 * (`a sound close to a sob`) never counts.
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
 * Next goldfish open/close stage for one piece: only a verb piece
 * advances (open from 0 to 1 and from 2 to 3, close from 1 to 2), so an
 * adjective `close` (`a sound close to a sob`) never completes a span.
 * Stage 2 (open, close) already completes a span; a further open
 * advances to stage 3 and extends it.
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
 * Whether a term starts a new subject phrase: a determiner, noun or
 * pronoun term, except the relative `that` directly after the mouth term.
 * @param {AnnotatedPiece} piece
 * @param {string} word lowercased term text
 * @param {boolean} first whether the term directly follows the mouth term
 * @returns {boolean}
 */
function startsNewSubject(piece, word, first) {
  return !(first && word === 'that') && (isDeterminer(piece) || isNoun(piece) || isPronoun(piece))
}

/**
 * Prepositional-object state for one goldfish-scan piece: a preposition
 * piece opens a three-term object window; object pieces (not verbs or
 * conjunctions) count down; a verb or conjunction closes the window.
 * @param {Term[]} terms
 * @param {number} at index in `terms`
 * @param {number} ppLeft terms left in the current window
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
 * Stage scan after the mouth term: advances open/close stages within
 * `GOLDFISH_MAX_DISTANCE` terms. Null when a new subject before stage 2
 * aborts the run: a subject pronoun (`he`, `you`, `it`, ...), or a
 * determiner/noun/pronoun phrase starting a new subject (`the door
 * closes` after `opens as`). The relative `that` directly after the
 * mouth term is exempt, as is a noun phrase governed by a preposition
 * (`opened in shock, closed`): terms after a preposition term are
 * its object phrase until a verb or conjunction, so they never abort.
 * `as` reads as a conjunction, not a preposition, so `opens as the door
 * closes` still aborts at `the`.
 * @param {Term[]} terms
 * @param {number} at index of the mouth term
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
 * Goldfish-mouth span for one mouth-term candidate: the run is
 * validated on terms — the sentence must go open then close in order
 * after the mouth term, and a third open extends the span. A trailing
 * `again` goes with the span. The completing verb must land within a few
 * terms of the mouth, and a new subject pronoun in between aborts the
 * run, so a mouth that opens and a distant drawer that opens do not join
 * into one span.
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
 * Goldfish-mouth spans of one sentence slice: a mouth term with a
 * following that/adverb/adjective/verb run beyond the mouth term,
 * validated by `goldfishRange`. Each span extends over a preceding
 * possessive.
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
 * scans and validated on terms exactly as the old match views were:
 * goldfish mouths by a mouth term with a following
 * adverb/adjective/verb run, indictments by `you` with a following
 * adverb/negative/verb run. `text` is the slice and `terms` its
 * slice-relative terms, so every span indexes `text` directly.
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
  for (const span of indictmentSpans(text, terms, wordOf)) push(span, 'legal', 'indictment')
  return found
}

// biome-ignore lint/performance/noBarrelFile: this module is the public tropes seam importers use; locative helpers live in their own module so each export has one home
export { STRUCTURAL_DESCRIPTIONS } from './pos-tropes-locative.js'
export { hasStructuralHint, structuralInSentence }
