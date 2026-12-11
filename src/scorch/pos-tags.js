// @ts-strict

/**
 * @typedef {import('../core/types.js').AnnotatedPiece} AnnotatedPiece
 */

// Pieces carry the UPOS label only, so the predicates below are the sole
// translators to the older consumer vocabulary. Each predicate derives
// its reading from the UPOS label plus the surface form and lemma.
// Context predicates take word pieces (the consumers' `found` lists),
// not the full piece stream with spaces and punctuation.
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
const NEGATION_PART = /^(?:n['’]?t|not)$/u
const POSSESSIVE_PART = /^['’]s$/u
const ORDINAL_NUMERIC = /\d+(?:st|nd|rd|th)$/iu
const YEAR_FORM = /^\d{4}$/u
const UNSPLIT_PRONOUN_CONTRACTION = /^(?:i|we|you|he|she|it|they)['’](?:m|ve|ll|re|d|s)$/iu

/**
 * Universal POS label of a piece, or '' when the piece carries none.
 * @param {AnnotatedPiece} piece
 * @returns {string}
 */
function uposOf(piece) {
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
function isVerb(piece) {
  const pos = uposOf(piece)
  return pos === 'VERB' || pos === 'AUX' || (pos === 'NOUN' && ingForm(piece))
}

/**
 * @param {AnnotatedPiece} piece
 * @returns {boolean}
 */
function isAuxiliary(piece) {
  return uposOf(piece) === 'AUX'
}

/**
 * @param {AnnotatedPiece} piece
 * @returns {boolean}
 */
function isCopula(piece) {
  return uposOf(piece) === 'AUX' && (COPULA_FORMS.has(wordOf(piece)) || baseOf(piece) === 'be')
}

/**
 * @param {AnnotatedPiece} piece
 * @returns {boolean}
 */
function isGerund(piece) {
  const pos = uposOf(piece)
  if (pos === 'NOUN') return ingForm(piece)
  if (pos !== 'VERB' && pos !== 'AUX') return false
  return ingForm(piece) && baseOf(piece) !== wordOf(piece)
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
    if (pos === 'PART' && isNegative(piece)) continue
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
function isInfinitive(pieces, at) {
  const piece = pieces[at]
  if (!piece) return false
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
function isNoun(piece) {
  const pos = uposOf(piece)
  if (pos === 'PROPN' || pos === 'PRON') return true
  // A noun wink tags `today` reads as a date only, and an ordinal noun
  // reads as a value, so neither counts as a noun.
  if (pos !== 'NOUN') return false
  const word = wordOf(piece)
  return !DATE_ADVERBS.has(word) && !isOrdinalForm(piece)
}

/**
 * @param {AnnotatedPiece} piece
 * @returns {boolean}
 */
function isPronoun(piece) {
  return (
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
function isPossessive(pieces, at) {
  const piece = pieces[at]
  if (!piece) return false
  const pos = uposOf(piece)
  if (pos === 'PART') return POSSESSIVE_PART.test(piece.text)
  return pos === 'PRON' && POSSESSIVE_PRONOUNS.has(wordOf(piece)) && nextIsNominal(pieces, at)
}

/**
 * Whether the piece at `at` is a proper noun. A sentence-initial proper
 * reading counts as a plain noun, so `at` must be past the first piece
 * of its sentence pieces.
 * @param {AnnotatedPiece[]} pieces
 * @param {number} at
 * @returns {boolean}
 */
function isProperNoun(pieces, at) {
  const piece = pieces[at]
  if (!piece) return false
  return at > 0 && uposOf(piece) === 'PROPN' && !UNSPLIT_PRONOUN_CONTRACTION.test(piece.text)
}

/**
 * @param {AnnotatedPiece} piece
 * @returns {boolean}
 */
function isPlural(piece) {
  const pos = uposOf(piece)
  if (pos !== 'NOUN' && pos !== 'PROPN') return false
  const base = baseOf(piece)
  return !!base && base !== wordOf(piece)
}

/**
 * @param {AnnotatedPiece} piece
 * @returns {boolean}
 */
function isNegative(piece) {
  const pos = uposOf(piece)
  const word = wordOf(piece)
  // A bare `t` fragment (the `n't` in `didn't`, split at the apostrophe)
  // is a negation particle: the apostrophe sits in the gap between pieces.
  return (
    (pos === 'PART' && (NEGATION_PART.test(word) || word === 't')) ||
    (pos === 'ADV' && word === 'never')
  )
}

/**
 * @param {AnnotatedPiece} piece
 * @returns {boolean}
 */
function isDate(piece) {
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
function isOrdinal(piece) {
  const pos = uposOf(piece)
  return (pos === 'NOUN' || pos === 'ADJ' || pos === 'NUM') && isOrdinalForm(piece)
}
/**
 * @param {AnnotatedPiece} piece
 * @returns {boolean}
 */
function isValue(piece) {
  const pos = uposOf(piece)
  if (pos === 'NUM') return true
  return (pos === 'NOUN' || pos === 'ADJ') && isOrdinalForm(piece)
}

/**
 * @param {AnnotatedPiece} piece
 * @returns {boolean}
 */
function isParticle(piece) {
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
function isConjunction(pieces, at) {
  const piece = pieces[at]
  if (!piece) return false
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
function isPreposition(pieces, at) {
  const piece = pieces[at]
  if (!piece) return false
  if (uposOf(piece) !== 'ADP') return false
  return !(wordOf(piece) === 'as' && isClauseAs(pieces, at))
}

/**
 * @param {AnnotatedPiece} piece
 * @returns {boolean}
 */
function isDeterminer(piece) {
  return uposOf(piece) === 'DET'
}

/**
 * @param {AnnotatedPiece} piece
 * @returns {boolean}
 */
function isAdjective(piece) {
  return uposOf(piece) === 'ADJ'
}

/**
 * @param {AnnotatedPiece} piece
 * @returns {boolean}
 */
function isAdverb(piece) {
  return uposOf(piece) === 'ADV'
}

export {
  COPULA_FORMS,
  POSSESSIVE_PRONOUNS,
  ORDINAL_WORDS,
  DATE_WORDS,
  DATE_ADVERBS,
  NEGATION_PART,
  POSSESSIVE_PART,
  ORDINAL_NUMERIC,
  YEAR_FORM,
  UNSPLIT_PRONOUN_CONTRACTION,
  uposOf,
  isVerb,
  isAuxiliary,
  isCopula,
  isGerund,
  isInfinitive,
  isNoun,
  isPronoun,
  isPossessive,
  isProperNoun,
  isPlural,
  isNegative,
  isDate,
  isOrdinal,
  isValue,
  isParticle,
  isConjunction,
  isPreposition,
  isDeterminer,
  isAdjective,
  isAdverb,
}
