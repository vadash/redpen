// @ts-strict

import { pieces, sentences } from '../core/text.js'

/** @typedef {import('../core/types.js').Piece} Piece */
/** @typedef {import('../core/types.js').AnnotatedPiece} AnnotatedPiece */

/**
 * @typedef {Object} Term
 * @property {string} text
 * @property {number} start
 * @property {number} end
 * @property {string[]} tags
 * @property {string} key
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
const COMPROMISE_PATH = '../../3rdparty/compromise-14.21.0.mjs'
/** @typedef {{ start: number, end: number, kind?: 'legal' | 'body', trope?: string }} MatchRange */
// Structural slop tropes over compromise terms: white knuckles and
// goldfish mouths (body pack, kind 'body') and the courtroom
// indictment (legal pack, kind 'legal', sole owner since the
// `you did …` regex left lists.js). Match views locate candidates;
// term scans validate spans (goldfish open/close stages abort at a
// new subject pronoun, indictment needs three comma-led locatives).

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

/**
 * Structural spans of one parsed Intl sentence slice: white knuckles by
 * match, goldfish mouths and indictments validated on terms. `text` is
 * the slice and `terms` its slice-relative terms, so every span indexes
 * `text` directly.
 * @param {string} text
 * @param {Term[]} terms
 * @param {any} doc
 * @returns {MatchRange[]}
 */
function structuralInSentence(text, terms, doc) {
  if (terms.length === 0) return []
  const byKey = new Map(terms.map((term) => [term.key, term]))
  /** @type {MatchRange[]} */
  const found = []
  const collect = (pattern, kind, trope, mapper) => {
    for (const matched of matchTermLists(doc.match(pattern), byKey)) {
      const span = mapper(matched)
      if (span) found.push({ ...span, kind, trope })
    }
  }
  if (KNUCKLES_HINT.test(text)) {
    collect(
      'knuckles that? (had|has|have|is|are|was|were|be|been)? (turn|turned|turning|turns|go|went|going|goes|grows|grow|grew|growing|bleach|bleaches|bleached|bleaching|blanch|blanches|blanched|blanching)',
      'body',
      'knuckles',
      (matched) => {
        const span = knucklesRange(text, terms, matched)
        return span ? extendOverPossessive(text, terms, span) : null
      },
    )
    collect('knuckles (were|was|are|is) (white|pale)', 'body', 'knuckles', (matched) => {
      const [first] = matched
      const last = matched[matched.length - 1]
      if (!first || !last) return null
      return extendOverPossessive(text, terms, { start: first.start, end: last.end })
    })
  }
  if (MOUTH_HINT.test(text)) {
    collect(
      '(mouth|lips|jaw) (that|#Adverb|#Adjective)* (#Verb|#Adjective)+',
      'body',
      'goldfish',
      (matched) => {
        const span = goldfishRange(terms, matched)
        return span ? extendOverPossessive(text, terms, span) : null
      },
    )
  }
  if (LEADING_YOU.test(text) && LOCATIVE_COMMA.test(text)) {
    collect('you (#Adverb|#Negative|#Verb)+', 'legal', 'indictment', (matched) =>
      indictmentRange(text, terms, matched),
    )
  }
  return found
}

/**
 * Sole importer of the vendored compromise build. The import runs on first
 * use only; a rejected load clears the cache so the next attempt retries
 * instead of serving a permanently rejected promise.
 * @returns {Promise<any>}
 */
async function nlpFactory() {
  loading ??= import(COMPROMISE_PATH)
  try {
    const loaded = await loading
    return loaded.default
  } catch (error) {
    loading = null
    throw error
  }
}

/**
 * Terms of a parsed document with character spans, walked from the
 * pre+text+post partition so offsets index the original text.
 * @param {any} doc
 * @returns {Term[]}
 */
function termsOf(doc) {
  /** @type {Term[]} */
  const terms = []
  let offset = 0
  for (const sentence of doc.json()) {
    for (const term of sentence.terms) {
      const start = offset + term.pre.length
      terms.push({
        text: term.text,
        start,
        end: start + term.text.length,
        tags: [...term.tags],
        key: term.index.join(':'),
      })
      offset += term.pre.length + term.text.length + term.post.length
    }
  }
  return terms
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
 * Transformed term text by term index. The transform runs on a clone
 * because selections mutate the terms they touch, which would corrupt
 * the spans and tags captured from the original parse.
 * @param {any} doc
 * @param {(doc: any) => any} apply
 * @returns {Map<string, string>}
 */
function transformedByIndex(doc, apply) {
  /** @type {Map<string, string>} */
  const byIndex = new Map()
  for (const sentence of apply(doc.clone()).json()) {
    for (const term of sentence.terms) {
      byIndex.set(term.index.join(':'), term.text)
    }
  }
  return byIndex
}

/**
 * First Verb term that is neither Auxiliary nor Particle: the head
 * of a verb phrase. A later Verb term is a complement, not the head,
 * so the head claims the phrase infinitive and the complement gets
 * no lemma.
 * The infinitive marker `to` is excluded too: after the transform it
 * can carry a Verb tag and would otherwise claim the infinitive.
 * @param {any[]} terms
 * @returns {any}
 */
function mainVerbOf(terms) {
  return terms.find(
    (term) =>
      term.text.toLowerCase() !== 'to' &&
      term.tags.includes('Verb') &&
      !term.tags.includes('Auxiliary') &&
      !term.tags.includes('Particle'),
  )
}

/**
 * Infinitive by main verb term index. A document-wide toInfinitive
 * collapses an auxiliary phrase onto the auxiliary term, so run the
 * transform per verb phrase and map the result onto the main term:
 * the first Verb term that is neither Auxiliary nor Particle. The
 * transformed phrase sometimes retags the infinitive with a noun
 * reading, so fall back to the first term that is neither Auxiliary,
 * Particle, Adverb, nor Negative.
 * Each phrase transforms on its own clone: `toInfinitive` collapses
 * terms on the shared document, shifting later phrases onto earlier
 * term indexes, so a later phrase's key collides with and overwrites
 * the earlier main verb's entry (`gone` -> `V:muffle`).
 * @param {any} doc
 * @returns {Map<string, string>}
 */
function infinitivesOf(doc) {
  /** @type {Map<string, string>} */
  const byIndex = new Map()
  // Snapshot every main verb from one read of the verb phrases: `json`
  // does not mutate terms, and the transforms below run on clones, so
  // the snapshot itself needs no per-phrase clone.
  /** @type {{ at: number, key: string }[]} */
  const mains = []
  doc
    .verbs()
    .json()
    .forEach((phrase, at) => {
      const main = mainVerbOf(phrase.terms)
      if (main) mains.push({ at, key: main.index.join(':') })
    })
  for (const { at, key } of mains) {
    const transformed = doc
      .clone()
      .verbs()
      .eq(at)
      .toInfinitive()
      .json()
      .flatMap((sentence) => sentence.terms)
    const infinitive =
      mainVerbOf(transformed) ??
      transformed.find(
        (term) =>
          !term.tags.includes('Auxiliary') &&
          !term.tags.includes('Particle') &&
          !term.tags.includes('Adverb') &&
          !term.tags.includes('Negative'),
      )
    if (infinitive) byIndex.set(key, infinitive.text)
  }
  return byIndex
}

/**
 * Every typed lemma of one term: a `V:` reading, a `N:` reading, or both
 * for zero-derived homographs (`audit`, `smirk`). Entry parses emit both;
 * sentence parses keep only the first via {@link lemmaOf}.
 * @param {Term} term
 * @param {Map<string, string>} infinitives
 * @param {Map<string, string>} singulars
 * @returns {string[]}
 */
function lemmasOf(term, infinitives, singulars) {
  /** @type {string[]} */
  const found = []
  if (term.tags.includes('Verb')) {
    const infinitive = infinitives.get(term.key)
    if (infinitive) found.push(`V:${infinitive.toLowerCase()}`)
  }
  if (term.tags.includes('Noun')) {
    if (term.tags.includes('Plural')) {
      const singular = singulars.get(term.key)
      if (singular) found.push(`N:${singular.toLowerCase()}`)
    } else found.push(`N:${term.text.toLowerCase()}`)
  }
  return found
}

/**
 * Typed lemma of one term: `V:` plus the verb infinitive for verbs,
 * `N:` plus the singular for nouns. The prefix keeps readings apart,
 * so a verb entry (`logged` -> `V:log`) never matches the noun `log`.
 * Returns null for other parts of speech and for terms whose
 * transform produced no entry. Sentence parses keep this strict
 * first reading; entry parses use {@link lemmasOf} for both readings.
 * @param {Term} term
 * @param {Map<string, string>} infinitives
 * @param {Map<string, string>} singulars
 * @returns {string | null}
 */
function lemmaOf(term, infinitives, singulars) {
  return lemmasOf(term, infinitives, singulars)[0] ?? null
}

/**
 * Infinitive and singular transforms for a parsed document, each run only when a term needs it. `agree:false` stops an inserted article from reusing the plural term index.
 * @param {any} doc
 * @param {Term[]} terms
 * @returns {{ infinitives: Map<string, string>, singulars: Map<string, string> }}
 */
function transformsOf(doc, terms) {
  const infinitives = terms.some((term) => term.tags.includes('Verb'))
    ? infinitivesOf(doc)
    : new Map()
  const singulars = terms.some((term) => term.tags.includes('Noun') && term.tags.includes('Plural'))
    ? transformedByIndex(doc, (subject) => subject.nouns().toSingular({ agree: false }))
    : new Map()
  return { infinitives, singulars }
}

/**
 * @param {any} nlp
 * @param {string} text
 * @returns {{ terms: Term[], infinitives: Map<string, string>, singulars: Map<string, string> }}
 */
function parseLemmas(nlp, text) {
  const doc = nlp(text)
  const terms = termsOf(doc)
  const { infinitives, singulars } = transformsOf(doc, terms)
  return { terms, infinitives, singulars }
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
 * Typed lemmas of whole words parsed on their own: each word is tagged
 * without sentence context, so a plural entry and its singular reply
 * form (and the reverse) converge on the same lemma, within the part
 * of speech the bare word carries. Words with no verb or noun reading
 * contribute nothing.
 * @param {string[]} words
 * @returns {Promise<Set<string>>}
 */
async function computeEntryLemmas(words) {
  const nlp = await nlpFactory()
  /** @type {Set<string>} */
  const lemmas = new Set()
  for (const word of words) {
    if (TRAP_ENTRIES.has(word.toLowerCase())) continue
    const { terms, infinitives, singulars } = parseLemmas(nlp, word)
    for (const term of terms) {
      if (!term.text) continue
      const foundLemmas = lemmasOf(term, infinitives, singulars)
      if (foundLemmas.length === 0) continue
      for (const lemma of foundLemmas) lemmas.add(lemma)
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
 * slice. Each word fragment of a term (`pieces()` splits contractions and
 * hyphenated words inside one term, `I'm` -> `I` + `m`) carries the term's
 * tags so pieces binding by span still see them. Lemmas stay on the whole
 * term span only.
 * @param {any} doc
 * @param {Term[]} terms
 * @returns {Annotation[]}
 */
function annotationsOf(doc, terms) {
  /** @type {Annotation[]} */
  const annotations = []
  if (terms.length === 0) return annotations
  const { infinitives, singulars } = transformsOf(doc, terms)
  for (const term of terms) {
    annotations.push({
      start: term.start,
      end: term.end,
      tags: term.tags,
      lemma: lemmaOf(term, infinitives, singulars) ?? '',
    })
    for (const piece of pieces(term.text)) {
      if (!piece.word || (piece.start === 0 && piece.end === term.text.length)) continue
      annotations.push({
        start: term.start + piece.start,
        end: term.start + piece.end,
        tags: term.tags,
        lemma: '',
      })
    }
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
 * One compromise parse of a single sentence slice, fanned out to
 * annotations and structural spans. Results are keyed by the slice string in
 * a bounded LRU so repeated sentences across pieces, lanes, and replies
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
    const doc = nlp(slice)
    const terms = termsOf(doc)
    found.annotations = annotationsOf(doc, terms)
    if (structural && hasStructuralHint(slice)) {
      found.structural = structuralInSentence(slice, terms, doc)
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
 * one compromise parse per sentence. Defaults to every Intl sentence in
 * the text. Blank text (or no ranges) returns unannotated pieces without
 * loading compromise. Only the given ranges are parsed, so callers pass
 * just the sentences holding a piece when they need only piece
 * annotations. `options.pieces` supplies the pieces to annotate at the
 * caller's granularity; it defaults to `pieces(text)`. Pieces outside
 * the parsed ranges keep empty tags and lemma.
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
