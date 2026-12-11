// @ts-strict

/**
 * @typedef {import('../core/types.js').AnnotatedPiece} AnnotatedPiece
 */

// Tag vocabulary shared by the synthesizer in pos.js and the predicates
// below, so the two readings cannot drift. Pieces carry dual tags while
// consumers migrate: the UPOS label first, then the synthesized tags.
// Each predicate accepts either reading (the synthesized tag, or the
// UPOS-plus-form condition that produced it), so a predicate keeps its
// answer when the synthesized tags drop in the UPOS-only slice.
// Context predicates take word pieces (the consumers' `found` lists),
// not the full piece stream with spaces and punctuation.
export const COPULA_FORMS = new Set(['is', 'are', 'was', 'were', 'be', 'been', 'being', 'am'])
export const POSSESSIVE_PRONOUNS = new Set(['my', 'your', 'his', 'her', 'its', 'our', 'their'])
export const ORDINAL_WORDS = new Set([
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
export const DATE_WORDS = new Set([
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
export const DATE_ADVERBS = new Set(['today', 'tomorrow', 'yesterday', 'tonight'])
export const NEGATION_PART = /^(?:n['’]?t|not)$/u
export const POSSESSIVE_PART = /^['’]s$/u
export const ORDINAL_NUMERIC = /\d+(?:st|nd|rd|th)$/iu
export const YEAR_FORM = /^\d{4}$/u
export const UNSPLIT_PRONOUN_CONTRACTION = /^(?:i|we|you|he|she|it|they)['’](?:m|ve|ll|re|d|s)$/iu

const UPOS_TAGS = new Set([
  'ADJ',
  'ADP',
  'ADV',
  'AUX',
  'CCONJ',
  'DET',
  'INTJ',
  'NOUN',
  'NUM',
  'PART',
  'PRON',
  'PROPN',
  'SCONJ',
  'SYM',
  'VERB',
  'X',
])
const NOMINAL_UPOS = new Set(['NOUN', 'PROPN', 'ADJ', 'NUM'])

/**
 * Universal POS label of a piece, or '' when the piece carries none.
 * @param {AnnotatedPiece} piece
 * @returns {string}
 */
export function uposOf(piece) {
  return piece.tags.find((tag) => UPOS_TAGS.has(tag)) ?? ''
}

/**
 * @param {AnnotatedPiece} piece
 * @returns {string}
 */
function wordOf(piece) {
  return piece.text.toLowerCase()
}

/**
 * Untyped base of a typed lemma (`V:go` -> `go`); '' when none.
 * @param {AnnotatedPiece} piece
 * @returns {string}
 */
function baseOf(piece) {
  const at = piece.lemma.indexOf(':')
  return at >= 0 ? piece.lemma.slice(at + 1) : piece.lemma
}

/**
 * @param {AnnotatedPiece} piece
 * @returns {boolean}
 */
function ingForm(piece) {
  const word = wordOf(piece)
  return word.length > 3 && word.endsWith('ing')
}

/**
 * @param {AnnotatedPiece} piece
 * @returns {boolean}
 */
function isOrdinalForm(piece) {
  const word = wordOf(piece)
  return ORDINAL_WORDS.has(word) || ORDINAL_NUMERIC.test(word)
}

/**
 * @param {AnnotatedPiece} piece
 * @returns {boolean}
 */
export function isVerb(piece) {
  const pos = uposOf(piece)
  return (
    piece.tags.includes('Verb') ||
    pos === 'VERB' ||
    pos === 'AUX' ||
    (pos === 'NOUN' && ingForm(piece))
  )
}

/**
 * @param {AnnotatedPiece} piece
 * @returns {boolean}
 */
export function isAuxiliary(piece) {
  return piece.tags.includes('Auxiliary') || uposOf(piece) === 'AUX'
}

/**
 * @param {AnnotatedPiece} piece
 * @returns {boolean}
 */
export function isCopula(piece) {
  return (
    piece.tags.includes('Copula') ||
    (uposOf(piece) === 'AUX' && (COPULA_FORMS.has(wordOf(piece)) || baseOf(piece) === 'be'))
  )
}

/**
 * @param {AnnotatedPiece} piece
 * @returns {boolean}
 */
export function isGerund(piece) {
  const pos = uposOf(piece)
  if (piece.tags.includes('Gerund')) return true
  if (pos === 'NOUN') return ingForm(piece)
  if (pos !== 'VERB' && pos !== 'AUX') return false
  const base = baseOf(piece)
  return ingForm(piece) && !!base && base !== wordOf(piece)
}

/**
 * Previous piece that can govern an infinitive reading, scanning back
 * over adverbs and negated particles within a three-piece window.
 * @param {AnnotatedPiece[]} pieces
 * @param {number} at
 * @returns {AnnotatedPiece | null}
 */
function governingAt(pieces, at) {
  for (let k = at - 1; k >= 0 && at - k <= 3; k--) {
    const piece = pieces[k]
    if (!piece) continue
    const pos = uposOf(piece)
    if (pos === 'ADV') continue
    if (pos === 'PART' && NEGATION_PART.test(wordOf(piece))) continue
    return piece
  }
  return null
}

/**
 * Whether the piece at `at` is an infinitive: a base-form verb governed
 * by `to`, a modal auxiliary, or a negated auxiliary.
 * @param {AnnotatedPiece[]} pieces
 * @param {number} at
 * @returns {boolean}
 */
export function isInfinitive(pieces, at) {
  const piece = pieces[at]
  if (!piece) return false
  if (piece.tags.includes('Infinitive')) return true
  if (uposOf(piece) !== 'VERB') return false
  const base = baseOf(piece)
  if (base && base !== wordOf(piece)) return false
  const governing = governingAt(pieces, at)
  if (!governing) return false
  return wordOf(governing) === 'to' || uposOf(governing) === 'AUX'
}

/**
 * @param {AnnotatedPiece} piece
 * @returns {boolean}
 */
export function isNoun(piece) {
  if (piece.tags.includes('Noun')) return true
  const pos = uposOf(piece)
  if (pos === 'PROPN' || pos === 'PRON') return true
  // A noun wink tags `today` carries Date only, and an ordinal noun
  // reads Value/Ordinal, so neither counts as a noun.
  if (pos !== 'NOUN') return false
  const word = wordOf(piece)
  return !DATE_ADVERBS.has(word) && !isOrdinalForm(piece)
}

/**
 * @param {AnnotatedPiece} piece
 * @returns {boolean}
 */
export function isPronoun(piece) {
  return (
    piece.tags.includes('Pronoun') ||
    uposOf(piece) === 'PRON' ||
    (uposOf(piece) === 'PROPN' && UNSPLIT_PRONOUN_CONTRACTION.test(piece.text))
  )
}

/**
 * Whether the piece after `at` can be the nominal a possessive pronoun
 * heads (`her knuckles`), as opposed to an object pronoun (`saw her.`).
 * @param {AnnotatedPiece[]} pieces
 * @param {number} at
 * @returns {boolean}
 */
function nextIsNominal(pieces, at) {
  const next = pieces[at + 1]
  if (!next) return false
  if (NOMINAL_UPOS.has(uposOf(next))) return true
  if (uposOf(next) !== 'ADV') return false
  const after = pieces[at + 2]
  return !!after && NOMINAL_UPOS.has(uposOf(after))
}

/**
 * Whether the piece at `at` is a possessive: a trailing `'s` particle,
 * or a possessive pronoun heading a nominal.
 * @param {AnnotatedPiece[]} pieces
 * @param {number} at
 * @returns {boolean}
 */
export function isPossessive(pieces, at) {
  const piece = pieces[at]
  if (!piece) return false
  if (piece.tags.includes('Possessive')) return true
  const pos = uposOf(piece)
  if (pos === 'PART') return POSSESSIVE_PART.test(piece.text)
  return pos === 'PRON' && POSSESSIVE_PRONOUNS.has(wordOf(piece)) && nextIsNominal(pieces, at)
}

/**
 * Whether the piece at `at` is a proper noun. A sentence-initial proper
 * reading drops the tag in the synthesized vocabulary, matching the
 * piece index within its sentence pieces.
 * @param {AnnotatedPiece[]} pieces
 * @param {number} at
 * @returns {boolean}
 */
export function isProperNoun(pieces, at) {
  const piece = pieces[at]
  if (!piece) return false
  if (piece.tags.includes('ProperNoun')) return true
  return at > 0 && uposOf(piece) === 'PROPN' && !UNSPLIT_PRONOUN_CONTRACTION.test(piece.text)
}

/**
 * @param {AnnotatedPiece} piece
 * @returns {boolean}
 */
export function isPlural(piece) {
  if (piece.tags.includes('Plural')) return true
  const pos = uposOf(piece)
  if (pos !== 'NOUN' && pos !== 'PROPN') return false
  const base = baseOf(piece)
  return !!base && base !== wordOf(piece)
}

/**
 * @param {AnnotatedPiece} piece
 * @returns {boolean}
 */
export function isNegative(piece) {
  if (piece.tags.includes('Negative')) return true
  const pos = uposOf(piece)
  const word = wordOf(piece)
  return (pos === 'PART' && NEGATION_PART.test(word)) || (pos === 'ADV' && word === 'never')
}

/**
 * @param {AnnotatedPiece} piece
 * @returns {boolean}
 */
export function isDate(piece) {
  if (piece.tags.includes('Date')) return true
  const pos = uposOf(piece)
  const word = wordOf(piece)
  if (pos === 'NOUN' || pos === 'PROPN') return DATE_WORDS.has(word)
  if (pos === 'ADV') return DATE_ADVERBS.has(word)
  if (pos === 'NUM') return YEAR_FORM.test(word)
  return false
}

/**
 * @param {AnnotatedPiece} piece
 * @returns {boolean}
 */
export function isOrdinal(piece) {
  if (piece.tags.includes('Ordinal')) return true
  const pos = uposOf(piece)
  return (pos === 'NOUN' || pos === 'ADJ' || pos === 'NUM') && isOrdinalForm(piece)
}

/**
 * @param {AnnotatedPiece} piece
 * @returns {boolean}
 */
export function isValue(piece) {
  if (piece.tags.includes('Value')) return true
  const pos = uposOf(piece)
  if (pos === 'NUM') return true
  return (pos === 'NOUN' || pos === 'ADJ') && isOrdinalForm(piece)
}

/**
 * @param {AnnotatedPiece} piece
 * @returns {boolean}
 */
export function isParticle(piece) {
  if (piece.tags.includes('Particle')) return true
  if (uposOf(piece) !== 'PART') return false
  const word = wordOf(piece)
  return !NEGATION_PART.test(word) && !POSSESSIVE_PART.test(word) && word !== 'to'
}

/**
 * Whether an `as` piece heads a clause (`as the door closes`) rather
 * than a noun phrase (`as ledger`).
 * @param {AnnotatedPiece[]} pieces
 * @param {number} at
 * @returns {boolean}
 */
function isClauseAs(pieces, at) {
  const next = pieces[at + 1]
  const after = pieces[at + 2]
  const third = pieces[at + 3]
  if (!next || !after) return false
  if (uposOf(next) === 'PRON') {
    const pos = uposOf(after)
    return pos === 'VERB' || pos === 'AUX'
  }
  if (uposOf(next) !== 'DET') return false
  if (!NOMINAL_UPOS.has(uposOf(after))) return false
  if (!third) return false
  const pos = uposOf(third)
  return pos === 'VERB' || pos === 'AUX'
}

/**
 * @param {AnnotatedPiece[]} pieces
 * @param {number} at
 * @returns {boolean}
 */
export function isConjunction(pieces, at) {
  const piece = pieces[at]
  if (!piece) return false
  if (piece.tags.includes('Conjunction')) return true
  const pos = uposOf(piece)
  if (pos === 'CCONJ' || pos === 'SCONJ') return true
  if (pos === 'PART') return wordOf(piece) === 'to'
  return pos === 'ADP' && wordOf(piece) === 'as' && isClauseAs(pieces, at)
}

/**
 * @param {AnnotatedPiece[]} pieces
 * @param {number} at
 * @returns {boolean}
 */
export function isPreposition(pieces, at) {
  const piece = pieces[at]
  if (!piece) return false
  if (piece.tags.includes('Preposition')) return true
  if (uposOf(piece) !== 'ADP') return false
  return !(wordOf(piece) === 'as' && isClauseAs(pieces, at))
}

/**
 * @param {AnnotatedPiece} piece
 * @returns {boolean}
 */
export function isDeterminer(piece) {
  return piece.tags.includes('Determiner') || uposOf(piece) === 'DET'
}

/**
 * @param {AnnotatedPiece} piece
 * @returns {boolean}
 */
export function isAdjective(piece) {
  return piece.tags.includes('Adjective') || uposOf(piece) === 'ADJ'
}

/**
 * @param {AnnotatedPiece} piece
 * @returns {boolean}
 */
export function isAdverb(piece) {
  return piece.tags.includes('Adverb') || uposOf(piece) === 'ADV'
}
