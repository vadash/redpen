// @ts-strict

import { pieces, sentences } from '../core/text.js'

/** @typedef {import('../core/types.js').Piece} Piece */
/** @typedef {import('../core/types.js').AnnotatedPiece} AnnotatedPiece */

/**
 * @typedef {Object} Term
 * @property {string} text
 * @property {number} start
 * @property {number} end
 * @property {string[]} tags synthesized consumer tags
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

/** @type {Promise<any> | null} */
let loading = null
// Variable specifier on purpose — a literal pulls the vendored build into tsc's program.
/** @type {string} */
const WINK_PATH = '../../3rdparty/wink-nlp-2.4.0.mjs'
/** @typedef {{ start: number, end: number, kind?: 'legal' | 'body', trope?: string }} MatchRange */
// Structural slop tropes over wink terms: white knuckles and goldfish
// mouths (body pack, kind 'body') and the courtroom indictment (legal
// pack, kind 'legal', sole owner since the `you did …` regex left
// lists.js). Token scans locate candidates; term scans validate spans
// (goldfish open/close stages abort at a new subject pronoun,
// indictment needs three comma-led locatives).

const OPEN_FORM = /^(?:re)?open(?:s|ed|ing)?$/u
const CLOSE_FORM = /^clos(?:e|es|ed|ing)$/u
const PARTICIPLE_FORM = /ed$/u
const LEADING_DASH = /^-/u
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
const GOLDFISH_MAX_DISTANCE = 10
const GOLDFISH_SUBJECTS = new Set(['he', 'she', 'they', 'i', 'we', 'you', 'it'])
const MOUTH_WORDS = new Set(['mouth', 'lips', 'jaw'])
// Per-trope prefilter before the structural scans: most sentences hold
// none of the trope nouns, and in 2nd-person RP nearly every sentence holds
// `you`, so the indictment gate also needs a sentence-leading `you` plus a
// comma-led locative. `hasStructuralHint` decides whether the scans run
// at all; `structuralInSentence` re-checks each gate per trope.
const KNUCKLES_HINT = /\bknuckles\b/iu
const LEADING_YOU = /^\s*["“«*_]*\s*(?:(?:and|no|so|well)[,\s]+)?you\b/iu
const MOUTH_HINT = /\b(?:mouth|lips|jaw)\b/iu
const LOCATIVE_COMMA = /,\s*(?:in|on|at)\b/iu
/**
 * Whether a sentence slice can hold any structural trope.
 * @param {string} slice
 * @returns {boolean}
 */
function hasStructuralHint(slice) {
  return (
    KNUCKLES_HINT.test(slice) ||
    MOUTH_HINT.test(slice) ||
    (LEADING_YOU.test(slice) && LOCATIVE_COMMA.test(slice))
  )
}
const SENTENCE_TERMINATOR = /[.!?…]/u
const NON_SPACE = /\S/u

/**
 * Whether a term can advance a goldfish stage: a `Verb` term, or an
 * `-ed` participle tagged Adjective (`mouth slowly opened,
 * closed`); a bare adjective counts only predicatively (after a verb or the mouth term: `fell open`, `mouth open, closed`); a bare adjective elsewhere (`a sound close to a sob`) never counts.
 * @param {Term} term
 * @param {RegExp} form
 * @param {Term | undefined} prev
 * @returns {boolean}
 */
function isVerbalForm(term, form, prev) {
  if (!form.test(term.text.toLowerCase())) return false
  return (
    term.tags.includes('Verb') ||
    (term.tags.includes('Adjective') &&
      (PARTICIPLE_FORM.test(term.text.toLowerCase()) ||
        prev?.tags.includes('Verb') ||
        MOUTH_WORDS.has(prev?.text.toLowerCase() ?? '')))
  )
}
/**
 * Next goldfish open/close stage for one term: only a `Verb`-tagged term
 * advances (open from 0 to 1 and from 2 to 3, close from 1 to 2), so an
 * adjective `close` (`a sound close to a sob`) never completes a span.
 * Stage 2 (open, close) already completes a span; a further open
 * advances to stage 3 and extends it.
 * @param {number} stage
 * @param {Term} term
 * @param {Term | undefined} prev
 * @returns {number}
 */
function nextGoldfishStage(stage, term, prev) {
  if (stage === 0) return isVerbalForm(term, OPEN_FORM, prev) ? 1 : 0
  if (stage === 1) return isVerbalForm(term, CLOSE_FORM, prev) ? 2 : 1
  return isVerbalForm(term, OPEN_FORM, prev) ? 3 : 2
}
/**
 * Whether a term starts a new subject phrase: determiner, noun or pronoun
 * tagged, except the relative `that` directly after the mouth term.
 * @param {Term} term
 * @param {string} word lowercased term text
 * @param {boolean} first whether the term directly follows the mouth term
 * @returns {boolean}
 */
function startsNewSubject(term, word, first) {
  return (
    !(first && word === 'that') &&
    term.tags.some((tag) => tag === 'Determiner' || tag === 'Noun' || tag === 'Pronoun')
  )
}

/**
 * Prepositional-object state for one goldfish-scan term: a `Preposition`
 * term opens a three-term object window; object terms (not verbs or
 * conjunctions) count down; a verb or conjunction closes the window.
 * @param {Term} term
 * @param {number} ppLeft terms left in the current window
 * @returns {{ object: boolean, left: number }}
 */
function ppAdvance(term, ppLeft) {
  if (term.tags.includes('Preposition')) return { object: false, left: 3 }
  const object = ppLeft > 0 && !term.tags.includes('Verb') && !term.tags.includes('Conjunction')
  if (object) return { object, left: ppLeft - 1 }
  if (term.tags.includes('Verb') || term.tags.includes('Conjunction')) return { object, left: 0 }
  return { object, left: ppLeft }
}
/**
 * Stage scan after the mouth term: advances open/close stages within
 * `GOLDFISH_MAX_DISTANCE` terms. Null when a new subject before stage 2
 * aborts the run: a subject pronoun (`he`, `you`, `it`, ...), or a
 * determiner/noun/pronoun phrase starting a new subject (`the door
 * closes` after `opens as`). The relative `that` directly after the
 * mouth term is exempt, as is a noun phrase governed by a preposition
 * (`opened in shock, closed`): terms after a `Preposition` term are
 * its object phrase until a verb or conjunction, so they never abort.
 * `as` tags Conjunction, not Preposition, so `opens as the door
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
    const term = /** @type {Term} */ (terms[index])
    const word = term.text.toLowerCase()
    const pp = ppAdvance(term, ppLeft)
    if (GOLDFISH_SUBJECTS.has(word)) {
      if (stage === 2) break
      return null
    }
    if (stage < 2 && !pp.object && startsNewSubject(term, word, index === at + 1)) return null
    ppLeft = pp.left
    stage = nextGoldfishStage(stage, term, terms[index - 1])
    if (stage === 2 && isVerbalForm(term, CLOSE_FORM, terms[index - 1])) closeAt = index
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
 * White-knuckles span for one `knuckles that? <colour-verb>` match: the
 * last matched term is the colour verb, validated on terms — the next
 * term must be `white`/`pale`, a single `bone-white` term, or `bone`
 * followed by an optional `-` term then `white`/`pale`. The span runs
 * from the first matched term to the end of the colour term.
 * @param {string} text
 * @param {Term[]} terms
 * @param {Term[]} matched
 * @returns {MatchRange | null}
 */
function knucklesRange(text, terms, matched) {
  const [first] = matched
  const verb = matched[matched.length - 1]
  if (!first || !verb) return null
  const at = terms.indexOf(verb)
  if (at < 0) return null
  /**
   * @param {Term} term
   * @returns {string}
   */
  const wordOf = (term) => (text.slice(term.start, term.end) || term.text).toLowerCase()
  /**
   * @param {string} candidate
   * @returns {boolean}
   */
  const isColour = (candidate) => candidate === 'white' || candidate === 'pale'
  const next = terms[at + 1]
  if (!next) return null
  const word = wordOf(next)
  if (isColour(word) || word === 'bone-white') {
    return { start: first.start, end: next.end }
  }
  if (word !== 'bone' && word !== 'bone-') return null
  let colour = terms[at + 2]
  if (colour && wordOf(colour) === '-') colour = terms[at + 3]
  if (!colour) return null
  if (!isColour(wordOf(colour).replace(LEADING_DASH, ''))) return null
  return { start: first.start, end: colour.end }
}

/**
 * Whether the term at `at` is a locative for the indictment: an allowed
 * preposition led by a comma, with a following term that is not a
 * discourse phrase (`in fact`, `at least`) and not an indefinite or
 * possessive-led phrase (`in my arms`, `on a dare`).
 * @param {string} text
 * @param {Term[]} terms
 * @param {number} at
 * @param {ReadonlySet<string>} allowed
 * @returns {boolean}
 */
function isLocative(text, terms, at, allowed) {
  const term = /** @type {Term} */ (terms[at])
  const word = term.text.toLowerCase()
  if (!allowed.has(word) || !term.tags.includes('Preposition')) return false
  const previous = /** @type {Term} */ (terms[at - 1])
  if (!text.slice(previous.end, term.start).includes(',')) return false
  const next = terms[at + 1]
  if (!next) return false
  const nextWord = next.text.toLowerCase()
  if (word === 'in' && DISCARD_AFTER_IN.has(nextWord)) return false
  if (word === 'at' && DISCARD_AFTER_AT.has(nextWord)) return false
  if (nextWord === 'a' || nextWord === 'an' || POSSESSIVE_WORDS.has(nextWord)) return false
  return true
}

/**
 * Indexes of the first three comma-led prepositional locatives after
 * `verbAt`, or fewer when the sentence does not carry all three.
 * Discourse phrases (`in fact`, `at least`) never count.
 * @param {string} text
 * @param {Term[]} terms
 * @param {number} verbAt
 * @returns {number[]}
 */
function locativeIndexes(text, terms, verbAt) {
  /** @type {number[]} */
  const locatives = []
  for (let at = verbAt + 1; at < terms.length && locatives.length < 3; at++) {
    const allowed = locatives.length === 0 ? FIRST_LOCATIVE : SECOND_LOCATIVE
    if (isLocative(text, terms, at, allowed)) locatives.push(at)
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
 * Courtroom-indictment span for one `you (#Adverb|#Negative|#Verb)+` match:
 * the `you` term must open the sentence, adverbs and negations may sit
 * between `you` and the verb phrase (`You just stood there, ...`), three
 * comma-led prepositional locatives must follow the verb phrase
 * (`You did X, in Y, on Z, at W`), and praise after `did` (`did well`)
 * spares the sentence. Two locatives are ordinary 2nd-person placement
 * (`in my arms, before midnight`) and never fire.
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
  const locatives = locativeIndexes(text, terms, verbAt)
  if (locatives.length < 3) return null
  const endAt = indictmentEndAt(text, terms, /** @type {number} */ (locatives[2]))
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
    const term = /** @type {Term} */ (terms[index])
    const prev = /** @type {Term} */ (terms[index - 1])
    if (CLAUSE_BOUNDARY.test(text.slice(prev.end, term.start))) break
    if (
      !term.tags.some(
        (tag) =>
          tag === 'Determiner' ||
          tag === 'Possessive' ||
          tag === 'Adjective' ||
          tag === 'Noun' ||
          tag === 'Pronoun',
      )
    )
      break
    ;({ end } = term)
  }
  return end
}

/**
 * Comma-joined start of a possessive-led trope span: a comma alone
 * before the possessive (`down, her knuckles …`), or a comma before
 * a coordinating `and` there (`furious, and her knuckles …`), joins
 * the span; a comma inside a closing quote (`now," her knuckles …`)
 * stays behind. Otherwise the possessive start stands alone.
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
 * Extend a knuckles/goldfish span left over an immediately preceding
 * possessive (`her knuckles`, `his mouth`), including a comma before
 * the possessive when one is there (`down, her knuckles …`), and a
 * comma-led `and` before that (`furious, and her knuckles …`).
 * Without this the possessive is kept text heading a deleted phrase,
 * which the dangling check promotes to a whole-sentence cut. For a
 * comma-led clause the span also takes a directly following
 * prepositional phrase (`go white on the sofa fabric`): kept, it
 * would strand on the preceding clause (`…, and on the sofa …`).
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
  'white knuckles: knuckles, optional that and an optional auxiliary (had, has, have, is, are, was, were, be, been), then a colour verb (turn, turned, turning, turns, go, went, going, goes, grow, grew, growing, grows, bleach, bleaches, bleached, bleaching, blanch, blanches, blanched or blanching forms), then white (bone-white or pale allowed for white); or knuckles were, was, are or is white or pale; a preceding possessive is included',
  'goldfish mouth: mouth, lips or jaw followed by verbs that open then close, optionally opening again, within 10 terms with no new subject (he, she, they, i, we, you, it, or a determiner/noun phrase) between, except a noun phrase governed by a preposition after the open verb (opened in shock, closed); open/close must be verbs or predicative adjectives (after a verb or the mouth term); a trailing again is included and a preceding possessive is included',
  'courtroom indictment: you plus a verb phrase opening the sentence (an and/no/so/well lead-in is allowed, adverbs and negations may follow you before the verb), followed by three comma-led prepositional locatives (first in, on or at; later ones at, on, before or after may lead with a determiner and not led by a pronoun, possessive or indefinite); discourse phrases such as in fact or at least do not count, and you did well, right, great, good, fine or best is spared',
]

const KNUCKLES_AUX = new Set(['had', 'has', 'have', 'is', 'are', 'was', 'were', 'be', 'been'])
const KNUCKLES_BE = new Set(['were', 'was', 'are', 'is'])
const KNUCKLES_VERBS = new Set([
  'turn',
  'turned',
  'turning',
  'turns',
  'go',
  'went',
  'going',
  'goes',
  'grows',
  'grow',
  'grew',
  'growing',
  'bleach',
  'bleaches',
  'bleached',
  'bleaching',
  'blanch',
  'blanches',
  'blanched',
  'blanching',
])

/**
 * Structural spans of one parsed Intl sentence slice, located by term
 * scans and validated on terms exactly as the old match views were:
 * white knuckles by `knuckles that? aux? colour-verb` (or `knuckles be
 * white|pale`), goldfish mouths by a mouth term with a following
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
  if (KNUCKLES_HINT.test(text)) {
    for (let at = 0; at < terms.length; at++) {
      if (wordOf(at) !== 'knuckles') continue
      const first = /** @type {Term} */ (terms[at])
      let verbAt = at + 1
      if (wordOf(verbAt) === 'that') verbAt++
      if (KNUCKLES_AUX.has(wordOf(verbAt))) verbAt++
      if (KNUCKLES_VERBS.has(wordOf(verbAt))) {
        const span = knucklesRange(text, terms, [first, /** @type {Term} */ (terms[verbAt])])
        push(span ? extendOverPossessive(text, terms, span) : null, 'body', 'knuckles')
      }
      if (
        KNUCKLES_BE.has(wordOf(at + 1)) &&
        (wordOf(at + 2) === 'white' || wordOf(at + 2) === 'pale')
      ) {
        push(
          extendOverPossessive(text, terms, {
            start: first.start,
            end: /** @type {Term} */ (terms[at + 2]).end,
          }),
          'body',
          'knuckles',
        )
      }
    }
  }
  if (MOUTH_HINT.test(text)) {
    for (let at = 0; at < terms.length; at++) {
      if (!MOUTH_WORDS.has(wordOf(at))) continue
      /** @type {Term[]} */
      const matched = [/** @type {Term} */ (terms[at])]
      for (
        let next = at + 1;
        next < terms.length &&
        (wordOf(next) === 'that' ||
          /** @type {Term} */ (terms[next]).tags.some(
            (tag) => tag === 'Adverb' || tag === 'Adjective' || tag === 'Verb',
          ));
        next++
      ) {
        matched.push(/** @type {Term} */ (terms[next]))
      }
      if (matched.length < 2) continue
      const span = goldfishRange(terms, matched)
      push(span ? extendOverPossessive(text, terms, span) : null, 'body', 'goldfish')
    }
  }
  if (LEADING_YOU.test(text) && LOCATIVE_COMMA.test(text)) {
    for (let at = 0; at < terms.length; at++) {
      if (wordOf(at) !== 'you') continue
      /** @type {Term[]} */
      const matched = [/** @type {Term} */ (terms[at])]
      for (
        let next = at + 1;
        next < terms.length &&
        /** @type {Term} */ (terms[next]).tags.some(
          (tag) => tag === 'Adverb' || tag === 'Negative' || tag === 'Verb',
        );
        next++
      ) {
        matched.push(/** @type {Term} */ (terms[next]))
      }
      if (matched.length < 2) continue
      push(indictmentRange(text, terms, matched), 'legal', 'indictment')
    }
  }
  return found
}

/**
 * Sole importer of the vendored wink build. The import runs on first
 * use only; a rejected load clears the cache so the next attempt retries
 * instead of serving a permanently rejected promise. The bundle
 * default-exports an instantiated wink instance, so callers parse with
 * `nlp.readDoc(text)`.
 * @returns {Promise<any>}
 */
async function nlpFactory() {
  loading ??= import(WINK_PATH)
  try {
    const loaded = await loading
    return loaded.default
  } catch (error) {
    loading = null
    throw error
  }
}

/**
 * @typedef {Object} RawToken
 * @property {string} text source slice at the token span
 * @property {number} start
 * @property {number} end
 * @property {string} pos wink Universal POS tag
 * @property {string} winkLemma
 * @property {boolean} aligned the source slice equals the wink token value
 */
// UPOS to the tag vocabulary consumers read, synthesized from the wink
// label, the wink lemma, and the surface form:
//   VERB -> Verb (+Gerund for an -ing form, +Infinitive after to, a modal,
//     or a negated auxiliary when the form is already the base form)
//   AUX -> Verb, Auxiliary (+Copula for be forms, +Gerund for -ing forms)
//   NOUN -> Noun (+Plural when the lemma differs from the surface,
//     +Verb, Gerund for -ing nouns, +Date for date words); ordinal nouns
//     read as Value, Ordinal and today/tomorrow/yesterday/tonight as Date
//   PROPN -> Noun, ProperNoun (+Plural, +Date for date words), except
//     sentence-initially where ProperNoun drops; a pronoun contraction
//     wink left unsplit (`I'm`) reads as Noun, Pronoun
//   PRON -> Noun, Pronoun (+Possessive for my/your/his/her/its/our/their
//     heading a nominal)
//   DET -> Determiner; ADP -> Preposition (clausal `as` -> Conjunction);
//   CCONJ/SCONJ -> Conjunction
//   PART -> Negative for n't/not, Possessive for a trailing 's,
//     Conjunction for infinitive `to`, otherwise Particle
//   ADV -> Adverb (+Negative for never, +Date for today/tomorrow/yesterday/tonight)
//   ADJ -> Adjective (+Value, Ordinal for ordinal forms)
//   NUM -> Value (+Ordinal, +Date for a four-digit year)
//   INTJ/SYM/X/PUNCT -> no tags
const COPULA_FORMS = new Set(['is', 'are', 'was', 'were', 'be', 'been', 'being', 'am'])
const POSSESSIVE_PRONOUNS = new Set(['my', 'your', 'his', 'her', 'its', 'our', 'their'])
const ORDINAL_WORDS = new Set([
  'first',
  'second',
  'third',
  'fourth',
  'fifth',
  'sixth',
  'seventh',
  'eighth',
  'ninth',
  'tenth',
  'eleventh',
  'twelfth',
])
const DATE_WORDS = new Set([
  'today',
  'tomorrow',
  'yesterday',
  'tonight',
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'sunday',
  'midnight',
  'noon',
  'dawn',
  'dusk',
])
const DATE_ADVERBS = new Set(['today', 'tomorrow', 'yesterday', 'tonight'])
const NOMINAL_POS = new Set(['NOUN', 'PROPN', 'ADJ', 'NUM'])
const NEGATION_PART = /^(?:n['’]?t|not)$/u
const POSSESSIVE_PART = /^['’]s$/u
const ORDINAL_NUMERIC = /\d+(?:st|nd|rd|th)$/iu
const YEAR_FORM = /^\d{4}$/u
const UNSPLIT_PRONOUN_CONTRACTION = /^(?:i|we|you|he|she|it|they)['’](?:m|ve|ll|re|d|s)$/iu
// Word pieces with no overlapping wink term (and wink tokens whose span
// does not slice back to their value) stay untagged; counted here so a
// future pass can report the rate without changing any return shape.
// biome-ignore lint/correctness/noUnusedVariables: write-only tally; no reader may change the frozen return shapes, so the count is reported from probes instead
let untaggedPieces = 0

/**
 * Whether a form reads as a gerund: an `-ing` surface whose lemma is a
 * different (base) form, so base verbs ending in `ing` (`sing`) stay finite.
 * @param {string} word lowercased surface
 * @param {string} lemma lowercased wink lemma
 * @returns {boolean}
 */
function isGerundForm(word, lemma) {
  return word.length > 3 && word.endsWith('ing') && lemma !== word
}

/**
 * First token scanning back from `at` within `window`, skipping adverbs,
 * negated particles, and optionally auxiliaries. Null when none qualifies
 * inside the window.
 * @param {RawToken[]} raw
 * @param {number} at
 * @param {number} window
 * @param {boolean} skipAux
 * @returns {RawToken | null}
 */
function prevSkipping(raw, at, window, skipAux) {
  for (let k = at - 1; k >= 0 && at - k <= window; k--) {
    const token = /** @type {RawToken} */ (raw[k])
    if (token.pos === 'ADV') continue
    if (token.pos === 'PART' && NEGATION_PART.test(token.text.toLowerCase())) continue
    if (skipAux && token.pos === 'AUX') continue
    return token
  }
  return null
}

/**
 * Previous token that can govern an infinitive or verb-phrase reading:
 * scanning back over adverbs and negations only. Null at the start or
 * past the lookback window.
 * @param {RawToken[]} raw
 * @param {number} at
 * @returns {RawToken | null}
 */
function prevGoverning(raw, at) {
  return prevSkipping(raw, at, 3, false)
}

/**
 * Whether the token at `at` is the head of its verb phrase: no other verb
 * governs it. Auxiliaries above it do not claim the head reading.
 * @param {RawToken[]} raw
 * @param {number} at
 * @returns {boolean}
 */
function isVerbHead(raw, at) {
  return prevSkipping(raw, at, 4, true)?.pos !== 'VERB'
}

/**
 * Whether the token after `at` can be the nominal a possessive pronoun
 * heads (`her knuckles`, `her own knuckles`), as opposed to an object
 * pronoun (`saw her.`).
 * @param {RawToken[]} raw
 * @param {number} at
 * @returns {boolean}
 */
function nextIsNominal(raw, at) {
  const next = raw[at + 1]
  if (!next) return false
  if (NOMINAL_POS.has(next.pos)) return true
  if (next.pos !== 'ADV') return false
  const after = raw[at + 2]
  return !!after && NOMINAL_POS.has(after.pos)
}

/**
 * Whether an `as` token heads a clause (`as the door closes`,
 * `as she left`) rather than a noun phrase (`as ledger`).
 * @param {RawToken[]} raw
 * @param {number} at
 * @returns {boolean}
 */
function isClauseAs(raw, at) {
  const next = raw[at + 1]
  const after = raw[at + 2]
  const third = raw[at + 3]
  if (!next || !after) return false
  if (next.pos === 'PRON') return after.pos === 'VERB' || after.pos === 'AUX'
  if (next.pos !== 'DET') return false
  if (!NOMINAL_POS.has(after.pos)) return false
  return !!third && (third.pos === 'VERB' || third.pos === 'AUX')
}

/**
 * Synthesized consumer tags for one wink token; see the mapping above.
 * @param {RawToken} token
 * @param {number} at index in `raw`
 * @param {RawToken[]} raw
 * @returns {string[]}
 */
function tagsFor(token, at, raw) {
  const word = token.text.toLowerCase()
  const lemma = token.winkLemma.toLowerCase()
  /** @type {string[]} */
  const tags = []
  if (token.pos === 'PROPN' && UNSPLIT_PRONOUN_CONTRACTION.test(token.text)) {
    return ['Noun', 'Pronoun']
  }
  if (token.pos === 'VERB') {
    tags.push('Verb')
    if (isGerundForm(word, lemma)) tags.push('Gerund')
    const governing = prevGoverning(raw, at)
    if (
      governing &&
      lemma === word &&
      (governing.text.toLowerCase() === 'to' || governing.pos === 'AUX')
    )
      tags.push('Infinitive')
    return tags
  }
  if (token.pos === 'AUX') {
    tags.push('Verb', 'Auxiliary')
    if (COPULA_FORMS.has(word) || lemma === 'be') tags.push('Copula')
    if (isGerundForm(word, lemma)) tags.push('Gerund')
    return tags
  }
  if (token.pos === 'NOUN') {
    // Temporal adverbs wink tags as nouns (`today`) carried Date only.
    if (DATE_ADVERBS.has(word)) return ['Date']
    if (ORDINAL_WORDS.has(word) || ORDINAL_NUMERIC.test(word)) return ['Value', 'Ordinal']
    tags.push('Noun')
    if (lemma && lemma !== word) tags.push('Plural')
    if (word.length > 3 && word.endsWith('ing')) tags.push('Verb', 'Gerund')
    if (DATE_WORDS.has(word)) tags.push('Date')
    return tags
  }
  if (token.pos === 'PROPN') {
    // Sentence-initial capitals read as plain nouns, as they did before:
    // wink marks common nouns there (`Knuckles turning …`) proper.
    tags.push('Noun')
    if (at > 0) tags.push('ProperNoun')
    if (lemma && lemma !== word) tags.push('Plural')
    if (DATE_WORDS.has(word)) tags.push('Date')
    return tags
  }
  if (token.pos === 'PRON') {
    tags.push('Noun', 'Pronoun')
    if (POSSESSIVE_PRONOUNS.has(word) && nextIsNominal(raw, at)) tags.push('Possessive')
    return tags
  }
  if (token.pos === 'DET') return ['Determiner']
  // Clausal `as` (`opens as the door closes`, `as she left`) is a
  // conjunction; `as` before a noun phrase (`as ledger`) a preposition.
  if (token.pos === 'ADP') {
    return [word === 'as' && isClauseAs(raw, at) ? 'Conjunction' : 'Preposition']
  }
  if (token.pos === 'CCONJ' || token.pos === 'SCONJ') return ['Conjunction']
  if (token.pos === 'PART') {
    if (NEGATION_PART.test(word)) return ['Negative']
    if (POSSESSIVE_PART.test(word)) return ['Possessive']
    if (word === 'to') return ['Conjunction']
    return ['Particle']
  }
  if (token.pos === 'ADV') {
    tags.push('Adverb')
    if (word === 'never') tags.push('Negative')
    if (DATE_ADVERBS.has(word)) tags.push('Date')
    return tags
  }
  if (token.pos === 'ADJ') {
    tags.push('Adjective')
    if (ORDINAL_WORDS.has(word) || ORDINAL_NUMERIC.test(word)) tags.push('Value', 'Ordinal')
    return tags
  }
  if (token.pos === 'NUM') {
    tags.push('Value')
    if (ORDINAL_WORDS.has(word) || ORDINAL_NUMERIC.test(word)) tags.push('Ordinal')
    if (YEAR_FORM.test(word)) tags.push('Date')
    return tags
  }
  return tags
}

/**
 * Lemma of a sentence-initial proper token from its lowercase alone:
 * the lowercase surface lemmatizes as the common noun it is, when wink
 * reads it as a noun at all. Null when it does not, or when the
 * lowercase form is already the value.
 * @param {any} nlp
 * @param {string} value
 * @param {string} fallback wink lemma of the capitalized token
 * @returns {string | null}
 */
function lowercaseLemma(nlp, value, fallback) {
  const lower = value.toLowerCase()
  if (lower === value) return null
  const doc = nlp.readDoc(lower)
  const its = nlp.its
  const poses = /** @type {string[]} */ (doc.tokens().out(its.pos))
  if ((poses[0] ?? '') !== 'NOUN') return null
  const lemmas = /** @type {string[]} */ (doc.tokens().out(its.lemma))
  return lemmas[0] ?? fallback
}

/**
 * Terms of one wink parse with character spans. Wink carries no offsets,
 * so spans accumulate `precedingSpaces` plus each token value; a token
 * whose span does not slice back to its value stays untagged.
 * @param {any} nlp instantiated wink instance
 * @param {string} text
 * @returns {Term[]}
 */
function termsOf(nlp, text) {
  const doc = nlp.readDoc(text)
  const its = nlp.its
  const values = /** @type {string[]} */ (doc.tokens().out(its.value))
  const poses = /** @type {string[]} */ (doc.tokens().out(its.pos))
  const lemmas = /** @type {string[]} */ (doc.tokens().out(its.lemma))
  const spaces = /** @type {string[]} */ (doc.tokens().out(its.precedingSpaces))
  /** @type {RawToken[]} */
  const raw = []
  let offset = 0
  for (let at = 0; at < values.length; at++) {
    const value = values[at] ?? ''
    const start = offset + (spaces[at] ?? '').length
    const end = start + value.length
    offset = end
    // Punctuation stays out of the term list: the validators read gaps
    // between terms for commas, and commas were never terms before.
    const pos = poses[at] ?? 'X'
    if (pos === 'SPACE' || pos === 'PUNCT') continue
    const aligned = text.slice(start, end) === value
    if (!aligned) untaggedPieces++
    raw.push({
      text: text.slice(start, end),
      start,
      end,
      pos,
      // A sentence-initial PROPN lemma is only the lowercased surface
      // (`Knuckles` -> `knuckles`); a lowercase re-parse lemmatizes the
      // common noun (`knuckles` -> `knuckle`) when wink reads it as one.
      winkLemma:
        raw.length === 0 && pos === 'PROPN'
          ? (lowercaseLemma(nlp, value, lemmas[at] ?? '') ?? lemmas[at] ?? '')
          : (lemmas[at] ?? ''),
      aligned,
    })
  }
  return raw.map((token, at) => ({
    text: token.text,
    start: token.start,
    end: token.end,
    pos: token.pos,
    winkLemma: token.winkLemma,
    aligned: token.aligned,
    head: token.pos === 'VERB' && isVerbHead(raw, at),
    tags: token.aligned ? tagsFor(token, at, raw) : [],
  }))
}

const SENTENCE_CACHE_LIMIT = 256
/**
 * @typedef {Object} CachedSentence
 * @property {Annotation[]} annotations slice-relative annotations
 * @property {MatchRange[]} structural relative spans
 */
/** @type {Map<string, CachedSentence>} */
const sentenceCache = new Map()

/**
 * Typed lemma of one wink term: `V:` plus the wink lemma for a verb
 * phrase head, `N:` plus the wink lemma for a noun reading. The prefix
 * keeps readings apart, so a verb entry (`logged` -> `V:log`) never
 * matches the noun `log`. Wink lemmas are already base forms (verbs)
 * and singulars (nouns), so no transform pass runs. Auxiliaries carry
 * no lemma, mirroring the old sentence parses where only a verb phrase
 * head claimed one. Returns null for other parts of speech, for terms
 * whose span does not align with the source text, and for verbs that
 * follow another verb in their phrase (complements, not heads).
 * @param {Term} term
 * @returns {string | null}
 */
function typedLemmaOf(term) {
  if (!term.aligned) return null
  const lemma = term.winkLemma.toLowerCase()
  if (!lemma) return null
  if (term.pos === 'VERB') return term.head ? `V:${lemma}` : null
  if (term.tags.includes('Noun')) return `N:${lemma}`
  return null
}

/**
 * Entry forms whose base is a common word of another meaning, or whose inflections are ordinary verbs in another reading: lemmatizing them would reach the base in the other part of speech, so they keep their exact match only. Listing the base form lemmatizes the base itself.
 * @type {ReadonlySet<string>}
 */
const TRAP_ENTRIES = new Set([
  'fined',
  'logged',
  'noted',
  'hearing',
  'ruling',
  'binding',
  'filing',
  'filed',
  'sustained',
  'accounting',
  'financing',
  'permit',
  'judge',
  'judges',
  'appeal',
  'appeals',
  'account',
  'accounts',
  'pardoned',
  'pardoning',
  'pardons',
  'rulings',
  'sentenced',
  'sentencing',
  'summons',
  'summonses',
  'sworn',
  'warrant',
  'warranted',
  'warrants',
  'ravished',
  'torrid',
  // Everyday legal-reading forms: exact listed forms still cut, but lemma
  // expansion to unlisted inflections (redeemed, owing, sovereigns) does not.
  'owed',
  'owes',
  'assaulted',
  'assaulting',
  'oath',
  'oaths',
  'sovereign',
  'sovereignty',
  'treason',
  'treasonous',
  'covenant',
  'covenants',
  'redeem',
  'redemption',
  'justice',
  'trial',
  'trials',
  'outlaw',
  'outlawed',
  'outlaws',
])
/**
 * Typed lemma of whole words parsed on their own: each word is tagged
 * without sentence context, so a plural entry and its singular reply
 * form (and the reverse) converge on the same lemma, within the part
 * of speech the bare word carries. Wink emits one reading per word, so
 * a verb-only or noun-only bare form lemmatizes in that reading only.
 * Words with no verb or noun reading contribute nothing.
 * @param {string[]} words
 * @returns {Promise<Set<string>>}
 */
async function computeEntryLemmas(words) {
  const nlp = await nlpFactory()
  /** @type {Set<string>} */
  const lemmas = new Set()
  for (const word of words) {
    if (TRAP_ENTRIES.has(word.toLowerCase())) continue
    for (const term of termsOf(nlp, word)) {
      if (!term.text) continue
      const found = typedLemmaOf(term)
      if (!found) continue
      lemmas.add(found)
      break
    }
  }
  return lemmas
}

// The word list is settings, so it barely changes between replies; keying
// on the joined entries turns every later reply into a Map hit instead of
// a re-parse of every entry. The promise is cached so concurrent callers
// share one parse; a rejection evicts itself so the next call retries.
// Bounded like `sentenceCache`: iterative editing of the word list would
// otherwise retain every intermediate list for the session.
const ENTRY_LEMMA_CACHE_LIMIT = 256
/** @type {Map<string, Promise<Set<string>>>} */
const entryLemmaCache = new Map()

/**
 * Cached {@link computeEntryLemmas}. Callers get a copy, so mutating the
 * result cannot poison the cache.
 * @param {string[]} words
 * @returns {Promise<Set<string>>}
 */
async function entryLemmas(words) {
  const key = words.join('\0')
  let cached = entryLemmaCache.get(key)
  if (!cached) {
    cached = computeEntryLemmas(words)
    entryLemmaCache.set(key, cached)
    if (entryLemmaCache.size > ENTRY_LEMMA_CACHE_LIMIT) {
      const oldest = entryLemmaCache.keys().next().value
      if (oldest !== undefined) entryLemmaCache.delete(oldest)
    }
    cached.catch(() => {
      if (entryLemmaCache.get(key) === cached) entryLemmaCache.delete(key)
    })
  } else {
    // Touch to most-recently-used, mirroring `cachedSlice`.
    entryLemmaCache.delete(key)
    entryLemmaCache.set(key, cached)
  }
  return new Set(await cached)
}

/**
 * Tag and lemma annotations of one parsed sentence slice, relative to the
 * slice, at both granularities callers bind by exact span: term-whole
 * entries for segment-word pieces (`I'm` as one segment) and fragment
 * entries for the smaller `pieces()` spans inside a term (`I`, `m`),
 * which take the tags of the wink term they overlap most and carry no
 * lemma. A word piece overlapping no term stays untagged and bumps
 * `untaggedPieces`.
 * @param {string} text slice text
 * @param {Term[]} terms slice-relative wink terms
 * @returns {Annotation[]}
 */
function annotationsOf(text, terms) {
  /** @type {Annotation[]} */
  const annotations = []
  for (const term of terms) {
    annotations.push({
      start: term.start,
      end: term.end,
      tags: term.tags,
      lemma: typedLemmaOf(term) ?? '',
    })
  }
  for (const piece of pieces(text)) {
    if (!piece.word) continue
    /** @type {Term | null} */
    let best = null
    let bestOverlap = 0
    for (const term of terms) {
      const overlap = Math.min(term.end, piece.end) - Math.max(term.start, piece.start)
      if (overlap > bestOverlap) {
        best = term
        bestOverlap = overlap
      }
    }
    if (!best) {
      untaggedPieces++
      continue
    }
    if (best.start === piece.start && best.end === piece.end) continue
    annotations.push({
      start: piece.start,
      end: piece.end,
      tags: best.tags,
      lemma: '',
    })
  }
  return annotations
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
    found.annotations = annotationsOf(slice, terms)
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
 * on exact span rebased by the range start.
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
    if (!hit) continue
    piece.tags = hit.tags
    piece.lemma = hit.lemma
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
  const annotated = (options.pieces ?? pieces(text)).map((piece) => ({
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

export { entryLemmas, analyzeSentences, STRUCTURAL_DESCRIPTIONS }
