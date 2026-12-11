// @ts-strict

/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').Piece} Piece */
/** @typedef {import('../core/types.js').ScorchPiece} ScorchPiece */
/** @typedef {import('../core/types.js').ScorchContext} ScorchContext */

import { segmentWords } from '../core/text.js'
import {
  isAdjective,
  isAdverb,
  isAuxiliary,
  isConjunction,
  isCopula,
  isDate,
  isDeterminer,
  isGerund,
  isInfinitive,
  isNegative,
  isNoun,
  isOrdinal,
  isPossessive,
  isPreposition,
  isPronoun,
  isValue,
  isVerb,
} from '../scorch/pos-tags.js'

// Partial-cut viability guards: whether deleting the matched words
// leaves a readable remnant (floors, dangling function words, stranded
// copula/subject/verb, comma-clause trim) or promotes to a whole cut.
const MIN_WORDS_KEPT = 3
const MIN_CONTENT_WORDS_KEPT = 2
// A kept function word left heading a deleted noun phrase (`lost her`,
// `broke the`) is not a sentence. Predicates decide, with the plain words as a
// fallback for mis-tagged phrasal particles (`waited on …`). `her` counts as a
// possessive only when it heads a nominal, so an object pronoun stays partial.
const DANGLING_WORDS = new Set(['the', 'a', 'an', 'my', 'his', 'their', 'of', 'on', 'no', 'like'])
const GAP_PUNCTUATION = /[^\s\p{L}\p{N}]/u
const CLAUSE_BOUNDARY = /[,.;:!?…]/u
const CLAUSE_BOUNDARY_OR_DASH = /[,.;:!?…—]/gu
const CLAUSE_BOUNDARY_OR_DASH_ONE = /[,.;:!?…—]/u
const ALL_BLANK = /^\s*$/u
const SMART_CLOSING_QUOTE_COMMA = /[,;:]\s*[”’»]\s*$/u
const STRAIGHT_CLOSING_QUOTE_COMMA = /[,;:]\s*"\s*$/u
// Guard names in why-report order; the one encoding every consumer filters.
const GUARD_ORDER = Object.freeze([
  'fraction',
  'below',
  'dangling',
  'verb-stranded',
  'hud-capped',
  'comma-trim',
])

/**
 * Guard names in `picked`, in why-report order.
 * @param {ReadonlySet<string>} picked
 * @returns {string[]}
 */
function guardsOf(picked) {
  return GUARD_ORDER.filter((guard) => picked.has(guard))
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
 * Last kept piece before a match, within the sentence, or undefined
 * when the match opens the sentence.
 * @param {ScorchPiece[]} found
 * @param {Sentence} sentence
 * @param {Match} match
 * @param {Match[]} matches
 * @returns {ScorchPiece | undefined}
 */
function keptBefore(found, sentence, match, matches) {
  for (let at = found.length - 1; at >= 0; at--) {
    const piece = /** @type {ScorchPiece} */ (found[at])
    if (piece.end > match.start) continue
    if (piece.start < sentence.start) break
    if (!removedBy(piece, matches)) return piece
  }
  return undefined
}

/**
 * First kept piece at or after a match's end, within the sentence and
 * after `from`.
 * @param {ScorchPiece[]} found
 * @param {Sentence} sentence
 * @param {Match} match
 * @param {Match[]} matches
 * @param {ScorchPiece} from
 * @returns {ScorchPiece | undefined}
 */
function keptAfter(found, sentence, match, matches, from) {
  for (const candidate of found) {
    if (candidate.start < from.end) continue
    if (candidate.end > sentence.end) break
    if (candidate.start < match.end || removedBy(candidate, matches)) continue
    return candidate
  }
  return undefined
}

/**
 * Whether a match opens with a comma, marking a comma-led clause trim.
 * A match nested inside a comma-led match counts too: the outer span
 * already exempts the whole clause, so its sub-matches must not
 * re-trigger the dangling/verb guards from inside deleted text.
 * Every guard asks this so the exemption is stated once.
 * @param {ScorchContext} context
 * @param {Match} match
 * @param {Match[]} [inSentence]
 * @returns {boolean}
 */
function isCommaLed(context, match, inSentence = []) {
  if (context.masked[match.start] === ',') return true
  return inSentence.some(
    (other) =>
      other !== match &&
      context.masked[other.start] === ',' &&
      match.start >= other.start &&
      match.end <= other.end,
  )
}

/**
 * Bounds of the sub-clause around `[from, to]` inside `sentence`, cut at
 * clause boundaries (commas, sentence punctuation, dashes).
 * @param {ScorchContext} context
 * @param {Sentence} sentence
 * @param {number} from
 * @param {number} to
 * @returns {[number, number]}
 */
function clauseBounds(context, sentence, from, to) {
  const prefix = context.masked.slice(sentence.start, from)
  const before = Math.max(
    -1,
    ...[...prefix.matchAll(CLAUSE_BOUNDARY_OR_DASH)].map((m) => /** @type {number} */ (m.index)),
  )
  const suffix = context.masked.slice(to, sentence.end)
  const afterMatch = CLAUSE_BOUNDARY_OR_DASH_ONE.exec(suffix)
  return [sentence.start + before + 1, afterMatch ? to + afterMatch.index : sentence.end]
}

/**
 * Whether any piece carries a finite verb reading: a verb, auxiliary, or
 * copula that is neither a gerund nor an `to`-infinitive.
 * @param {ScorchPiece[]} pieces
 * @returns {boolean}
 */
function hasFiniteVerb(pieces) {
  return pieces.some(
    (piece, at) =>
      (isVerb(piece) || isAuxiliary(piece) || isCopula(piece)) &&
      !isGerund(piece) &&
      !isInfinitive(pieces, at),
  )
}

/**
 * Whether a non-comma-led match leaves its own sub-clause as a verbless
 * fragment (`He came in, drop [noted], and left.`, `his own blatant
 * [treason]` in a comma clause): sentence-wide floors hide the damage
 * when sibling clauses stay long, so the clause itself must survive
 * with a finite verb. A longer kept remnant strands the same way when
 * the deleted span held the clause's noun head and no kept noun or
 * subject pronoun at or after the span can head the phrase (`blatant
 * [treason] plain to see` leaves only modifiers). Label pieces do not
 * count.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @param {Match} match
 * @returns {boolean}
 */
function strandsClauseFragment(sentence, context, inSentence, match) {
  const [clauseStart, clauseEnd] = clauseBounds(context, sentence, match.start, match.end)
  // Skip only when the clause spans the whole sentence (both edges):
  // initial/final gutted clauses still strand fragments
  // (`Drop [noted], whatever...`) that the floors alone would pass.
  if (clauseStart <= sentence.start && clauseEnd >= sentence.end) return false
  const inside = context.found.filter(
    (piece) =>
      piece.start >= clauseStart &&
      piece.end <= clauseEnd &&
      piece.start >= sentence.start &&
      piece.end <= sentence.end,
  )
  if (inside.length < 2) return false
  const kept = inside.filter(
    (piece) =>
      !removedBy(piece, inSentence) &&
      !context.labels.some(([s, e]) => piece.start >= s && piece.end <= e),
  )
  // Density counts merged word segments, not pieces, because a
  // contraction is one word (`I'd` survives as two pieces, one word):
  // a lone contraction in a verbless clause strands the same way a
  // lone word does (`I'd, then left …`).
  const keptSegments = segmentsIn(context, clauseStart, clauseEnd).filter(
    (segment) =>
      !removedBy(segment, inSentence) &&
      !context.labels.some(([s, e]) => segment.start >= s && segment.end <= e),
  )
  if (keptSegments.length === 1 && !hasFiniteVerb(kept)) return true
  if (hasFiniteVerb(kept) || keptSegments.length === 0) return false
  const removedNoun = inside.some(
    (piece) =>
      piece.start >= match.start &&
      piece.end <= match.end &&
      removedBy(piece, inSentence) &&
      isNoun(piece),
  )
  if (!removedNoun) return false
  return !kept.some(
    (piece) =>
      piece.start >= match.start &&
      (isNoun(piece) ||
        (isPronoun(piece) && !isPossessive(context.found, context.found.indexOf(piece)))),
  )
}

const COPULA_WORDS = new Set(['is', 'are', 'was', 'were', 'be', 'been', 'being', 'am'])
const COPULA_PREFIX =
  /^(?:seem|appear|remain|become|became|turn|stay|prove|felt|feel|look|sound|taste|smell|grew)/u
const CONTRACTION_FRAGMENTS = new Set(['s', 're', 'm'])

/**
 * Whether a kept piece can be a copula heading a predicate: a copula
 * reading, a plain copula word, a contraction fragment (`'s` in `It's`,
 * which inherits the pronoun reading), or a linking verb (seem, appear,
 * remain, become, turn, stay, prove, feel, look, sound, taste, smell).
 * @param {ScorchPiece} piece
 * @returns {boolean}
 */
function isCopulaPiece(piece) {
  const word = piece.text.toLowerCase()
  if (isCopula(piece) || COPULA_WORDS.has(word)) return true
  if (CONTRACTION_FRAGMENTS.has(word)) return true
  return COPULA_PREFIX.test(word) && isVerb(piece)
}
/**
 * Whether a piece can continue a noun phrase after a kept determiner:
 * a noun, adjective, adverb, ordinal, value, or date reading.
 * @param {ScorchPiece} piece
 * @returns {boolean}
 */
function isNpContinuation(piece) {
  return (
    isNoun(piece) ||
    isAdjective(piece) ||
    isAdverb(piece) ||
    isOrdinal(piece) ||
    isValue(piece) ||
    isDate(piece)
  )
}
/**
 * Whether a piece can be the object of a kept preposition: a noun,
 * pronoun, ordinal, value, date, or gerund reading.
 * @param {ScorchPiece} piece
 * @returns {boolean}
 */
function isNpObject(piece) {
  return (
    isNoun(piece) ||
    isPronoun(piece) ||
    isOrdinal(piece) ||
    isValue(piece) ||
    isDate(piece) ||
    isGerund(piece)
  )
}
/**
 * Whether a non-copula chain head strands the deleted noun phrase: a
 * finite transitive verb or a preposition heading an adjective-led
 * phrase whose noun head the match deleted. A complement-taking verb
 * (`kept warm [ledger]`) leaves a readable adjective complement, so a
 * single adjective strands only under a plain transitive verb; a
 * stacked pair strands anywhere.
 * @param {ScorchContext} context
 * @param {Match} match
 * @param {ScorchPiece} head
 * @param {number} adjectives Adjectives counted in the kept chain.
 * @returns {boolean}
 */
function strandsPredicateHead(context, match, head, adjectives) {
  const removedNoun = context.found.some(
    (candidate) =>
      candidate.start >= match.start && candidate.end <= match.end && isNoun(candidate),
  )
  if (!removedNoun || adjectives < 1) return false
  const headAt = context.found.indexOf(head)
  const finiteVerb =
    isVerb(head) && !isGerund(head) && !isInfinitive(context.found, headAt) && !isAuxiliary(head)
  const transitiveStrand =
    finiteVerb && (adjectives >= 2 || !COMPLEMENT_VERBS.has(head.text.toLowerCase()))
  return transitiveStrand || isPreposition(context.found, headAt)
}

/**
 * Whether a match directly follows a kept copula (over kept adverbs,
 * negations, or predicate adjectives) with no kept complement after it
 * in the same clause: cutting `canon` from `It's canon.` or `The shirt is canon,` leaves a
 * stranded copula. A kept noun/adjective/verb complement after the span
 * (`It's not canon law …`) keeps the cut partial. The same strand
 * applies when the chain heads a finite transitive verb or a
 * preposition and the deleted span held the noun head of an
 * adjective-led phrase (`showed pure blatant compliance in court`,
 * `in pure blatant treason`): the adjectives have no noun to modify.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @param {Match} match
 * @returns {boolean}
 */
function strandsCopula(sentence, context, inSentence, match) {
  const piece = keptBefore(context.found, sentence, match, inSentence)
  if (!piece) return false
  let head = piece
  let adjectives = isAdjective(head) ? 1 : 0
  // A noun joins the walk: a predicate adjective directly before the
  // deleted noun reads as a noun (`was blatant treason`), so the chain to
  // the copula runs through noun adjuncts too.
  while (isAdverb(head) || isNegative(head) || isAdjective(head) || isNoun(head)) {
    const prev = keptBefore(
      context.found,
      sentence,
      { start: head.start, end: head.start },
      inSentence,
    )
    if (!prev) break
    head = prev
    if (isAdjective(head)) adjectives++
  }
  if (!isCopulaPiece(head) && !strandsPredicateHead(context, match, head, adjectives)) return false
  const after = keptAfter(context.found, sentence, match, inSentence, piece)
  if (!after) return true
  if (CLAUSE_BOUNDARY.test(context.masked.slice(match.end, after.start))) return true
  if (isConjunction(context.found, context.found.indexOf(after))) return true
  return !(isNoun(after) || isPronoun(after) || isAdjective(after) || isVerb(after))
}

/**
 * Verbless clause strand: an undetermined modifier/noun before the
 * deleted head, a preposition after it, and no verb anywhere in the
 * clause (`..., velvet [touch] on her skin, ...`).
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match} match
 * @param {ScorchPiece[]} before
 * @param {ScorchPiece} after
 * @returns {boolean}
 */
function strandsVerblessClause(sentence, context, match, before, after) {
  if (!isPreposition(context.found, context.found.indexOf(after))) return false
  const [clauseStart, clauseEnd] = clauseBounds(context, sentence, match.start, match.end)
  const clausePieces = context.found.filter(
    (candidate) =>
      candidate.start >= clauseStart &&
      candidate.end <= clauseEnd &&
      candidate.start >= sentence.start &&
      candidate.end <= sentence.end,
  )
  if (hasFiniteVerb(clausePieces)) return false
  const undetermined = before.some((candidate) => isAdjective(candidate) || isNoun(candidate))
  const determined = before.some(
    (candidate) =>
      isDeterminer(candidate) || isPossessive(context.found, context.found.indexOf(candidate)),
  )
  return undetermined && !determined
}

/**
 * Zero-derivation adjunct: a lone verb-reading word with no noun or
 * subject pronoun before it, facing another finite verb across the
 * deleted noun, is a mis-tagged noun modifier (`read [receipt]
 * deployed …`), not a clause verb.
 * @param {ScorchPiece[]} found
 * @param {ScorchPiece[]} before
 * @param {ScorchPiece} after
 * @returns {boolean}
 */
function isHomographAdjunct(found, before, after) {
  if (isGerund(after) || isInfinitive(found, found.indexOf(after))) return false
  const verbsBefore = before.filter((candidate) => isVerb(candidate))
  return (
    verbsBefore.length === 1 &&
    !before.some(
      (candidate) =>
        candidate !== verbsBefore[0] &&
        (isNoun(candidate) ||
          (isPronoun(candidate) && !isPossessive(found, found.indexOf(candidate)))),
    )
  )
}
/**
 * Whether a noun-reading piece after a deleted subject strands the
 * clause as a mis-tagged base verb: it heads an object noun phrase
 * opened by a determiner or possessive (`bind the parties`), the kept
 * clause holds no finite verb, and no pronoun subject precedes it.
 * An adjective inside the deleted noun's phrase (`[asset] gray
 * area`) proves no verb follows, so the cut stays partial then.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @param {ScorchPiece} after
 * @param {ScorchPiece[]} before
 * @param {ScorchPiece[]} keptInClause
 * @returns {boolean}
 */
function strandsMisreadVerbHead(sentence, context, inSentence, after, before, keptInClause) {
  if (!isNoun(after) || hasFiniteVerb(keptInClause)) return false
  if (
    before.some(
      (candidate) =>
        isPronoun(candidate) && !isPossessive(context.found, context.found.indexOf(candidate)),
    )
  )
    return false
  const { found } = context
  const afterAt = found.indexOf(after)
  const nextAfter = found[afterAt + 1]
  return (
    !!nextAfter &&
    nextAfter.end <= sentence.end &&
    !removedBy(nextAfter, inSentence) &&
    (isDeterminer(nextAfter) || isPossessive(found, afterAt + 1))
  )
}
/**
 * Whether a match inside the sentence-initial noun phrase deletes its
 * head noun directly before a finite verb, leaving only modifiers
 * before that verb: `The ledger applies …` (nothing kept), `Fanum tax
 * applies …` (`tax` cut, `Fanum` is a compound modifier), `the read
 * receipt deployed …` (`receipt` cut). A kept finite verb or pronoun
 * subject before the match means the match is not that head.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @param {Match} match
 * @returns {boolean}
 */

function strandsSubject(sentence, context, inSentence, match) {
  const { found } = context
  const after = found.find(
    (candidate) =>
      candidate.start >= match.end &&
      candidate.end <= sentence.end &&
      !removedBy(candidate, inSentence),
  )
  if (!after) return false
  if (CLAUSE_BOUNDARY.test(context.masked.slice(match.end, after.start))) return false
  const removedNoun = found.some(
    (candidate) =>
      candidate.start >= match.start &&
      candidate.end <= match.end &&
      candidate.start >= sentence.start &&
      candidate.end <= sentence.end &&
      (isNoun(candidate) || isPronoun(candidate)),
  )
  if (!removedNoun) return false
  const [clauseStart, clauseEnd] = clauseBounds(context, sentence, match.start, match.end)
  const before = found.filter(
    (candidate) =>
      candidate.start >= clauseStart &&
      candidate.end <= match.start &&
      !removedBy(candidate, inSentence),
  )
  if (strandsVerblessClause(sentence, context, match, before, after)) return true
  const keptInClause = found.filter(
    (candidate) =>
      candidate.start >= clauseStart &&
      candidate.end <= clauseEnd &&
      candidate.start >= sentence.start &&
      candidate.end <= sentence.end &&
      !removedBy(candidate, inSentence),
  )
  // The match deleted the clause-initial subject (a kept coordinator
  // before it is no subject) and the remainder opens with a
  // preposition phrase: `Her chest heaves [in the bra …]`,
  // `… and she tips her head [to give you …]`. No kept finite verb in
  if (isPreposition(found, found.indexOf(after)) || after.text.toLowerCase() === 'to') {
    const keptSubject = before.some(
      (candidate) =>
        isVerb(candidate) ||
        (isPronoun(candidate) && !isPossessive(found, found.indexOf(candidate))),
    )
    if (!keptSubject) {
      if (!hasFiniteVerb(keptInClause)) return true
    }
  }
  if (!isVerb(after) && !isAuxiliary(after)) {
    // A base verb after a plural subject can read as a noun (`bind` in `The
    // clauses bind …`), so the piece after the span alone cannot prove a
    // finite verb follows. A kept finite verb later in the clause
    // (`ledger reports are …`) still leaves a compound subject, so the
    // cut stays partial then.
    return strandsMisreadVerbHead(sentence, context, inSentence, after, before, keptInClause)
  }
  if (isHomographAdjunct(found, before, after)) return true
  if (before.some((candidate) => isVerb(candidate))) return false
  return !before.some(
    (candidate) => isPronoun(candidate) && !isPossessive(found, found.indexOf(candidate)),
  )
}

/**
 * Kept head word before a match, walking left over kept adjectives,
 * adverbs, and noun adjuncts that sit inside a noun phrase (preceded
 * by a determiner, possessive, adjective, or adverb with no clause
 * boundary between): `the concessions [budget]`, `the read [receipt]`,
 * `her own nail [rule]` strand the determiner/possessive, not the
 * adjacent adjunct noun. `a sterile [procedure],` strands the `a`.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @param {Match} match
 * @param {ScorchPiece} piece
 * @returns {ScorchPiece}
 */
function danglingHead(sentence, context, inSentence, match, piece) {
  let head = piece
  const { found } = context
  while (!CLAUSE_BOUNDARY.test(context.masked.slice(head.end, match.start))) {
    const prev = keptBefore(found, sentence, { start: head.start, end: head.start }, inSentence)
    if (!prev) break
    const prevAt = found.indexOf(prev)
    const prevIsNpModifier =
      isDeterminer(prev) ||
      isPossessive(found, prevAt) ||
      isAdjective(prev) ||
      isAdverb(prev) ||
      isOrdinal(prev) ||
      isValue(prev)
    const isModifier =
      isAdjective(head) ||
      isAdverb(head) ||
      (isNoun(head) &&
        prevIsNpModifier &&
        !CLAUSE_BOUNDARY.test(context.masked.slice(prev.end, head.start)))
    if (!isModifier) break
    head = prev
  }
  return head
}
/**
 * Whether the kept head word before a match is stranded by what follows
 * the span: nothing, punctuation, or (for a determiner-like head) a verb,
 * auxiliary, or preposition heading the kept remainder.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @param {Match} match
 * @param {ScorchPiece} piece
 * @param {ScorchPiece} head
 * @returns {boolean}
 */
function strandsFollowing(sentence, context, inSentence, match, piece, head) {
  const { found } = context
  const headAt = found.indexOf(head)
  const detLike =
    isDeterminer(head) || isPossessive(found, headAt) || head.text.toLowerCase() === 'no'
  if (
    !(isDeterminer(head) || isPossessive(found, headAt) || isPreposition(found, headAt)) &&
    !DANGLING_WORDS.has(head.text.toLowerCase())
  )
    return false
  const after = keptAfter(found, sentence, match, inSentence, piece)
  if (!after) return true
  const gap = context.masked.slice(match.end, after.start)
  if (GAP_PUNCTUATION.test(gap)) return true
  // A determiner/possessive head needs a kept word that can continue
  // its noun phrase; a verb, pronoun, preposition, or conjunction
  // (`that's a  I just invented`, `The bill snaps shut`) strands it.
  // Time adverbials read as dates and continue it.
  if (detLike && !isNpContinuation(after)) return true
  // A preposition head needs a noun-shaped object: `one of [loosely]`
  // strands `of` before the adverb.
  if (!detLike && isPreposition(found, headAt) && !isNpObject(after)) return true
  // A plural noun/verb ambiguous word read as a noun (`the receipt
  // finishes printing` reads `finishes` as a noun compound) hides the
  // verb: the remainder has no finite verb before a kept gerund.
  const word = after.text.toLowerCase()
  if (!detLike || !isNoun(after) || !word.endsWith('s') || word.endsWith('ss')) return false
  const next = keptAfter(found, sentence, { start: after.end, end: after.end }, inSentence, after)
  if (!next) return false
  return (
    next.text.toLowerCase().endsWith('ing') &&
    !GAP_PUNCTUATION.test(context.masked.slice(after.end, next.start))
  )
}

const COORDINATOR_WORDS = new Set(['and', 'or', 'but', 'nor', 'so', 'yet'])
const COMPLEMENT_VERBS = new Set([
  'keep',
  'keeps',
  'kept',
  'make',
  'makes',
  'made',
  'find',
  'finds',
  'found',
  'call',
  'calls',
  'called',
  'leave',
  'leaves',
  'left',
  'consider',
  'considers',
  'considered',
])
const PRONOUN_OBJECTS = new Set(['it', 'that', 'them'])

/**
 * Whether a match deletes the second conjunct after a kept coordinator:
 * `Powerful and [wrecked], both` leaves `Powerful and , both`.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @param {Match} match
 * @param {ScorchPiece} piece
 * @returns {boolean}
 */
function strandsCoordinator(sentence, context, inSentence, match, piece) {
  if (!COORDINATOR_WORDS.has(piece.text.toLowerCase())) return false
  if (CLAUSE_BOUNDARY.test(context.masked.slice(piece.end, match.start))) return false
  const after = keptAfter(context.found, sentence, match, inSentence, piece)
  if (!after) return true
  return GAP_PUNCTUATION.test(context.masked.slice(match.end, after.start))
}

/**
 * Whether a match deletes a transitive verb's object or an object
 * complement, stranding the kept verb/pronoun: `She does [the math] out
 * loud`, `she counts [terms] on her fingers`, `keep it [professional].`
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @param {Match} match
 * @param {ScorchPiece} piece
 * @returns {boolean}
 */
function strandsComplement(sentence, context, inSentence, match, piece) {
  const { found } = context
  if (CLAUSE_BOUNDARY.test(context.masked.slice(piece.end, match.start))) return false
  const after = keptAfter(found, sentence, match, inSentence, piece)
  const gap = after ? context.masked.slice(match.end, after.start) : ''
  const afterAt = after ? found.indexOf(after) : -1
  const noComplement =
    !after ||
    GAP_PUNCTUATION.test(gap) ||
    isPreposition(found, afterAt) ||
    isConjunction(found, afterAt)
  if (!noComplement) return false
  const removed = found.filter(
    (candidate) => candidate.start >= match.start && candidate.end <= match.end,
  )
  if (
    PRONOUN_OBJECTS.has(piece.text.toLowerCase()) &&
    isPronoun(piece) &&
    removed.some((candidate) => isAdjective(candidate) || isNoun(candidate))
  ) {
    const verb = keptBefore(found, sentence, { start: piece.start, end: piece.start }, inSentence)
    if (verb && COMPLEMENT_VERBS.has(verb.text.toLowerCase())) return true
  }
  if (
    !isVerb(piece) ||
    isCopulaPiece(piece) ||
    isAuxiliary(piece) ||
    !removed.some((candidate) => isNoun(candidate))
  )
    return false
  const prefix = context.masked.slice(sentence.start, piece.start)
  const boundary = Math.max(
    -1,
    ...[...prefix.matchAll(CLAUSE_BOUNDARY_OR_DASH)].map((m) => /** @type {number} */ (m.index)),
  )
  const clauseStart = sentence.start + boundary + 1
  return found.some(
    (candidate) =>
      candidate.start >= clauseStart &&
      candidate.end <= piece.start &&
      !removedBy(candidate, inSentence) &&
      (isNoun(candidate) || isPronoun(candidate)),
  )
}

/**
 * Whether a partial cut strands a determiner, possessive, or preposition:
 * the kept word before the span is such a function word and what follows
 * the span is punctuation or the end of the sentence (`She lost her.`).
 * A kept noun-phrase continuation right after the span (`like a legal
 * gray area` cut at `legal` leaves `a gray area`) stays partial. The
 * same verdict covers a determiner heading a deleted noun directly
 * before a non-noun-phrase word (`The bill snaps shut`, `that's a rule
 * I just invented`), adjectives between the determiner and the span
 * (`a sterile procedure` - `sterile` hides the `a`), a deleted subject
 * head noun opening the sentence directly before a finite verb
 * (`Fanum tax applies …`), and a predicate cut straight after a kept
 * copula (`It's canon.`, `The shirt is canon,`).
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @returns {boolean}
 */
function leavesDangling(sentence, context, inSentence) {
  return inSentence.some(
    (match) =>
      !isCommaLed(context, match, inSentence) && danglingAt(sentence, context, inSentence, match),
  )
}

/**
 * Whether one non-comma-led match strands anything: copula, subject,
 * clause fragment, coordinator, complement, or a dangling head word.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @param {Match} match
 * @returns {boolean}
 */
function danglingAt(sentence, context, inSentence, match) {
  if (strandsCopula(sentence, context, inSentence, match)) return true
  if (strandsSubject(sentence, context, inSentence, match)) return true
  if (strandsClauseFragment(sentence, context, inSentence, match)) return true
  const piece = keptBefore(context.found, sentence, match, inSentence)
  if (!piece) return false
  if (strandsCoordinator(sentence, context, inSentence, match, piece)) return true
  if (strandsComplement(sentence, context, inSentence, match, piece)) return true
  const head = danglingHead(sentence, context, inSentence, match, piece)
  return strandsFollowing(sentence, context, inSentence, match, piece, head)
}
/**
 * Word pieces of the context inside `[start, end]`.
 * @param {ScorchContext} context
 * @param {number} start
 * @param {number} end
 * @returns {ScorchPiece[]}
 */
function piecesIn(context, start, end) {
  return context.found.filter((piece) => piece.start >= start && piece.end <= end)
}

/**
 * Merged word segments of the masked text inside `[start, end]`, offsets
 * rebased to the full text.
 * @param {ScorchContext} context
 * @param {number} start
 * @param {number} end
 * @returns {Piece[]}
 */
function segmentsIn(context, start, end) {
  return segmentWords(context.masked.slice(start, end)).map((segment) => ({
    ...segment,
    start: segment.start + start,
    end: segment.end + start,
  }))
}

export {
  ALL_BLANK,
  CLAUSE_BOUNDARY,
  GUARD_ORDER,
  MIN_CONTENT_WORDS_KEPT,
  MIN_WORDS_KEPT,
  SMART_CLOSING_QUOTE_COMMA,
  STRAIGHT_CLOSING_QUOTE_COMMA,
  guardsOf,
  isCommaLed,
  keptAfter,
  leavesDangling,
  piecesIn,
  removedBy,
  segmentsIn,
}
