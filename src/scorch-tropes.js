// @ts-strict
// Structural slop tropes over compromise terms: white knuckles and
// goldfish mouths (body pack, kind 'body') and the courtroom
// indictment (legal pack, kind 'legal', sole owner since the
// `you did …` regex left lists.js). Match views locate candidates;
// term scans validate spans (goldfish open/close stages abort at a
// new subject pronoun, indictment needs two comma-led locatives).

/**
 * @typedef {Object} Term
 * @property {string} text
 * @property {number} start
 * @property {number} end
 * @property {string[]} tags
 * @property {string} key
 */
/** @typedef {{ start: number, end: number, kind?: 'legal' | 'body' }} MatchRange */

const OPEN_FORM = /^(?:re)?open(?:s|ed|ing)?$/u
const CLOSE_FORM = /^clos(?:e|es|ed|ing)$/u
const PARTICIPLE_FORM = /ed$/u
const FIRST_LOCATIVE = new Set(['in', 'on', 'at'])
const SECOND_LOCATIVE = new Set(['at', 'on', 'before', 'after'])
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
// A later locative led by a determiner, pronoun, possessive or indefinite
// (`at the table`, `at him`, `in my arms`, `on a dare`) is ordinary prose
// placement, not the indictment cadence.
const DISCARD_SECOND = new Set([
  'the',
  'this',
  'that',
  'him',
  'her',
  'them',
  'a',
  'an',
  'my',
  'your',
  'his',
  'their',
  'its',
  'our',
])
const POSSESSIVE_WORDS = new Set(['her', 'his', 'their', 'my', 'your', 'its', 'our'])
const INDICTMENT_LEAD = new Set(['and', 'no', 'so', 'well'])
const GOLDFISH_MAX_DISTANCE = 10
const GOLDFISH_SUBJECTS = new Set(['he', 'she', 'they', 'i', 'we', 'you', 'it'])
// Per-trope prefilter before the structural matchers: most sentences hold
// none of the trope nouns, and in 2nd-person RP nearly every sentence holds
// `you`, so the indictment gate also needs a sentence-leading `you` plus a
// comma-led locative. `hasStructuralHint` decides whether the match views
// run at all; `structuralInSentence` re-checks each gate per trope.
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
 * Term lists of a match view, mapped back to parsed terms by index.
 * @param {any} view
 * @param {Map<string, Term>} byKey
 * @returns {Term[][]}
 */
function matchTermLists(view, byKey) {
  /** @type {Term[][]} */
  const lists = []
  const count = view.length
  for (let at = 0; at < count; at++) {
    const terms = view
      .eq(at)
      .json()
      .flatMap((/** @type {any} */ sentence) => sentence.terms)
      .map((/** @type {any} */ term) => byKey.get(term.index.join(':')))
      .filter((/** @type {Term | undefined} */ term) => term !== undefined)
    if (terms.length > 0) lists.push(/** @type {Term[]} */ (terms))
  }
  return lists
}

/**
 * Whether a term can advance a goldfish stage: a `Verb` term, or an
 * `-ed` participle compromise tags Adjective (`mouth slowly opened,
 * closed`). A bare adjective `close` never counts.
 * @param {Term} term
 * @param {RegExp} form
 * @returns {boolean}
 */
function isVerbalForm(term, form) {
  if (!form.test(term.text.toLowerCase())) return false
  return (
    term.tags.includes('Verb') ||
    (term.tags.includes('Adjective') && PARTICIPLE_FORM.test(term.text.toLowerCase()))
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
 * @returns {number}
 */
function nextGoldfishStage(stage, term) {
  if (stage === 0) return isVerbalForm(term, OPEN_FORM) ? 1 : 0
  if (stage === 1) return isVerbalForm(term, CLOSE_FORM) ? 2 : 1
  return isVerbalForm(term, OPEN_FORM) ? 3 : 2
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
 * Stage scan after the mouth term: advances open/close stages within
 * `GOLDFISH_MAX_DISTANCE` terms. Null when a new subject before stage 2
 * aborts the run: a subject pronoun (`he`, `you`, `it`, ...), or a
 * determiner/noun/pronoun phrase starting a new subject (`the door
 * closes` after `opens as`). The relative `that` directly after the
 * mouth term is exempt.
 * @param {Term[]} terms
 * @param {number} at index of the mouth term
 * @returns {{ stage: number, lastAt: number, closeAt: number } | null}
 */
function goldfishRun(terms, at) {
  let stage = 0
  let lastAt = -1
  let closeAt = -1
  for (let index = at + 1; index < terms.length && index - at <= GOLDFISH_MAX_DISTANCE; index++) {
    const term = /** @type {Term} */ (terms[index])
    const word = term.text.toLowerCase()
    if (GOLDFISH_SUBJECTS.has(word)) {
      if (stage === 2) break
      return null
    }
    if (stage < 2 && startsNewSubject(term, word, index === at + 1)) return null
    stage = nextGoldfishStage(stage, term)
    if (stage === 2 && isVerbalForm(term, CLOSE_FORM)) closeAt = index
    if (stage === 3) {
      lastAt = index
      break
    }
  }
  return { stage, lastAt, closeAt }
}
/**
 * Goldfish-mouth span for one `(mouth|lips|jaw) #Verb+` match: compromise
 * match syntax cannot skip the `then`/`and` between verbs, so the run is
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
 * Whether the term at `at` is a locative for the indictment: an allowed
 * preposition led by a comma, with a following term that is not a
 * discourse phrase (`in fact`, `at least`) and not an indefinite or
 * possessive-led phrase (`in my arms`, `on a dare`).
 * @param {string} text
 * @param {Term[]} terms
 * @param {number} at
 * @param {ReadonlySet<string>} allowed
 * @param {boolean} [second] whether this is a later locative, which
 * also rejects determiner/pronoun-led phrases (`at the table`)
 * @returns {boolean}
 */
function isLocative(text, terms, at, allowed, second = false) {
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
  if (second && DISCARD_SECOND.has(nextWord)) return false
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
    if (isLocative(text, terms, at, allowed, locatives.length > 0)) locatives.push(at)
  }
  return locatives
}

/**
 * Index of the last term of the indictment span: the last term before a
 * sentence terminator, so quoted dialogue keeps its trailing
 * attribution. Falls back to the sentence's last term.
 * @param {string} text
 * @param {{ start: number, end: number }} range
 * @param {Term[]} terms
 * @param {number} fromAt
 * @returns {number}
 */
function indictmentEndAt(text, range, terms, fromAt) {
  for (let at = fromAt; at < terms.length; at++) {
    const term = /** @type {Term} */ (terms[at])
    const to = terms[at + 1]?.start ?? range.end
    if (SENTENCE_TERMINATOR.test(text.slice(term.end, to))) return at
  }
  return terms.length - 1
}

/**
 * Courtroom-indictment span for one `you #Verb+` match: the `you` term must
 * open the sentence, three comma-led prepositional locatives must follow
 * the verb phrase (`You did X, in Y, on Z, at W`), and praise after `did`
 * (`did well`) spares the sentence. Two locatives are ordinary 2nd-person
 * placement (`in my arms, before midnight`) and never fire.
 * @param {string} text
 * @param {{ start: number, end: number }} range
 * @param {Term[]} terms
 * @param {Term[]} matched
 * @returns {MatchRange | null}
 */
function indictmentRange(text, range, terms, matched) {
  const youAt = terms.indexOf(/** @type {Term} */ (matched[0]))
  if (
    youAt < 0 ||
    !terms.slice(0, youAt).every((term) => INDICTMENT_LEAD.has(term.text.toLowerCase()))
  )
    return null
  const verbAt = terms.indexOf(/** @type {Term} */ (matched[matched.length - 1]))
  if (verbAt < 1) return null
  const afterVerb = terms[verbAt + 1]?.text.toLowerCase()
  if (
    matched.length === 2 &&
    matched[1]?.text.toLowerCase() === 'did' &&
    afterVerb !== undefined &&
    PRAISE_AFTER_DID.has(afterVerb)
  )
    return null
  const locatives = locativeIndexes(text, terms, verbAt)
  if (locatives.length < 3) return null
  const endAt = indictmentEndAt(text, range, terms, /** @type {number} */ (locatives[2]))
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
  'white knuckles: knuckles, optional that, then turn, turned, turning, go, went, bleach or blanched, then white; a preceding possessive is included',
  'goldfish mouth: mouth, lips or jaw followed by verbs that open then close, optionally opening again, within 10 terms with no new subject (he, she, they, i, we, you, it, or a determiner/noun phrase) between; open/close must be verbs; a trailing again is included and a preceding possessive is included',
  'courtroom indictment: you plus a verb phrase opening the sentence (an and/no/so/well lead-in is allowed), followed by three comma-led prepositional locatives (first in, on or at; later ones at, on, before or after and not led by a determiner, pronoun, possessive or indefinite); discourse phrases such as in fact or at least do not count, and you did well, right, great, good, fine or best is spared',
]

/**
 * Structural spans of one parsed Intl sentence: white knuckles by match,
 * goldfish mouths and indictments validated on terms. `termsOf` is the
 * pos.js document walker, passed in so this module stays cycle-free.
 * @param {string} text
 * @param {{ start: number, end: number }} range
 * @param {any} doc
 * @param {(doc: any) => Term[]} termsOf
 * @returns {MatchRange[]}
 */
function structuralInSentence(text, range, doc, termsOf) {
  const terms = termsOf(doc).map((term) => ({
    ...term,
    start: term.start + range.start,
    end: term.end + range.start,
  }))
  if (terms.length === 0) return []
  const byKey = new Map(terms.map((term) => [term.key, term]))
  /** @type {MatchRange[]} */
  const found = []
  const collect = (pattern, kind, mapper) => {
    for (const matched of matchTermLists(doc.match(pattern), byKey)) {
      const span = mapper(matched)
      if (span) found.push({ ...span, kind })
    }
  }
  const slice = text.slice(range.start, range.end)
  if (KNUCKLES_HINT.test(slice)) {
    collect(
      'knuckles that? (turn|turned|turning|go|went|bleach|blanched) white',
      'body',
      (matched) =>
        extendOverPossessive(text, terms, {
          start: /** @type {Term} */ (matched[0]).start,
          end: /** @type {Term} */ (matched[matched.length - 1]).end,
        }),
    )
  }
  if (MOUTH_HINT.test(slice)) {
    collect('(mouth|lips|jaw) (that|#Adverb)* #Verb+', 'body', (matched) => {
      const span = goldfishRange(terms, matched)
      return span ? extendOverPossessive(text, terms, span) : null
    })
  }
  if (LEADING_YOU.test(slice) && LOCATIVE_COMMA.test(slice)) {
    collect('you #Verb+', 'legal', (matched) => indictmentRange(text, range, terms, matched))
  }
  return found
}

export { STRUCTURAL_DESCRIPTIONS, hasStructuralHint, structuralInSentence }
