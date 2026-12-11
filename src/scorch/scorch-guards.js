// @ts-strict
// Partial-cut viability guards: whether deleting the matched words
// leaves a readable remnant (floors, dangling function words, stranded
// copula/subject/verb, comma-clause trim) or promotes to a whole cut.

/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').Piece} Piece */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').ScorchPiece} ScorchPiece */
/** @typedef {import('../core/types.js').Remnant} Remnant */
/** @typedef {import('../core/types.js').PartialVerdict} PartialVerdict */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').ScorchContext} ScorchContext */

import { MIN_CONTENT_WORDS_KEPT, MIN_WORDS_KEPT } from '../cut/cut-text.js'
import { isStopWord, segmentWords } from '../core/text.js'
// A kept function word left heading a deleted noun phrase (`lost her`,
// `broke the`) is not a sentence. Tags decide, with the plain words as a
// fallback for mis-tagged phrasal particles (`waited on …`). `her` rests on
// its Possessive tag alone: as an object pronoun it is tagged Pronoun only.
const DANGLING_TAGS = new Set(['Determiner', 'Possessive', 'Preposition'])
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
    (piece) =>
      piece.tags.some((tag) => tag === 'Verb' || tag === 'Auxiliary' || tag === 'Copula') &&
      !piece.tags.includes('Gerund') &&
      !piece.tags.includes('Infinitive'),
  )
}

/**
 * Whether a non-comma-led match leaves its own sub-clause as a verbless
 * one-word fragment (`He came in, drop [noted], and left.`): sentence-wide
 * floors hide the damage when sibling clauses stay long, so the clause
 * itself must survive with a finite verb. Label pieces do not count.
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
  return kept.length === 1 && !hasFiniteVerb(kept)
}

const COPULA_WORDS = new Set(['is', 'are', 'was', 'were', 'be', 'been', 'being', 'am'])
const COPULA_PREFIX = /^(?:seem|feel|look|sound)/u
const CONTRACTION_FRAGMENTS = new Set(['s', 're', 'm'])
const NP_CONTINUATION_TAGS = new Set(['Noun', 'Adjective', 'Adverb', 'Ordinal', 'Value', 'Date'])
const NP_OBJECT_TAGS = new Set(['Noun', 'Pronoun', 'Ordinal', 'Value', 'Date', 'Gerund'])

/**
 * Whether a kept piece can be a copula heading a predicate: a `Copula`
 * tag, a plain copula word, a contraction fragment (`'s` in `It's`,
 * which inherits the pronoun tags), or a seem/feel/look/sound verb.
 * @param {ScorchPiece} piece
 * @returns {boolean}
 */
function isCopulaPiece(piece) {
  const word = piece.text.toLowerCase()
  if (piece.tags.includes('Copula') || COPULA_WORDS.has(word)) return true
  if (CONTRACTION_FRAGMENTS.has(word)) return true
  return COPULA_PREFIX.test(word) && piece.tags.includes('Verb')
}

/**
 * Whether a match directly follows a kept copula (over kept adverbs or
 * negations) with no kept complement after it in the same clause:
 * cutting `canon` from `It's canon.` or `The shirt is canon,` leaves a
 * stranded copula. A kept noun/adjective/verb complement after the span
 * (`It's not canon law …`) keeps the cut partial.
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
  while (head.tags.some((tag) => tag === 'Adverb' || tag === 'Negative')) {
    const prev = keptBefore(
      context.found,
      sentence,
      { start: head.start, end: head.start },
      inSentence,
    )
    if (!prev) break
    head = prev
  }
  if (!isCopulaPiece(head)) return false
  const after = keptAfter(context.found, sentence, match, inSentence, piece)
  if (!after) return true
  if (CLAUSE_BOUNDARY.test(context.masked.slice(match.end, after.start))) return true
  if (after.tags.includes('Conjunction')) return true
  return !after.tags.some(
    (tag) => tag === 'Noun' || tag === 'Pronoun' || tag === 'Adjective' || tag === 'Verb',
  )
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
  if (!after.tags.includes('Preposition')) return false
  const [clauseStart, clauseEnd] = clauseBounds(context, sentence, match.start, match.end)
  const clausePieces = context.found.filter(
    (candidate) =>
      candidate.start >= clauseStart &&
      candidate.end <= clauseEnd &&
      candidate.start >= sentence.start &&
      candidate.end <= sentence.end,
  )
  if (hasFiniteVerb(clausePieces)) return false
  const undetermined = before.some(
    (candidate) => candidate.tags.includes('Adjective') || candidate.tags.includes('Noun'),
  )
  const determined = before.some(
    (candidate) => candidate.tags.includes('Determiner') || candidate.tags.includes('Possessive'),
  )
  return undetermined && !determined
}

/**
 * Zero-derivation adjunct: a lone `Verb`-tagged word with no noun or
 * subject pronoun before it, facing another finite verb across the
 * deleted noun, is a mis-tagged noun modifier (`read [receipt]
 * deployed …`), not a clause verb.
 * @param {ScorchPiece[]} before
 * @param {ScorchPiece} after
 * @returns {boolean}
 */
function isHomographAdjunct(before, after) {
  if (after.tags.includes('Gerund') || after.tags.includes('Infinitive')) return false
  const verbsBefore = before.filter((candidate) => candidate.tags.includes('Verb'))
  return (
    verbsBefore.length === 1 &&
    !before.some(
      (candidate) =>
        candidate !== verbsBefore[0] &&
        (candidate.tags.includes('Noun') ||
          (candidate.tags.includes('Pronoun') && !candidate.tags.includes('Possessive'))),
    )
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
      candidate.tags.some((tag) => tag === 'Noun' || tag === 'Pronoun'),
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
  // The match deleted the clause-initial subject (a kept coordinator
  // before it is no subject) and the remainder opens with a
  // preposition phrase: `Her chest heaves [in the bra …]`,
  // `… and she tips her head [to give you …]`. No kept finite verb in
  if (after.tags.includes('Preposition') || after.text.toLowerCase() === 'to') {
    const keptSubject = before.some(
      (candidate) =>
        candidate.tags.includes('Verb') ||
        (candidate.tags.includes('Pronoun') && !candidate.tags.includes('Possessive')),
    )
    if (!keptSubject) {
      const keptInClause = found.filter(
        (candidate) =>
          candidate.start >= clauseStart &&
          candidate.end <= clauseEnd &&
          candidate.start >= sentence.start &&
          candidate.end <= sentence.end &&
          !removedBy(candidate, inSentence),
      )
      if (!hasFiniteVerb(keptInClause)) return true
    }
  }
  if (!after.tags.some((tag) => tag === 'Verb' || tag === 'Auxiliary')) return false
  if (isHomographAdjunct(before, after)) return true
  if (before.some((candidate) => candidate.tags.includes('Verb'))) return false
  return !before.some(
    (candidate) => candidate.tags.includes('Pronoun') && !candidate.tags.includes('Possessive'),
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
  const npTags = ['Determiner', 'Possessive', 'Adjective', 'Adverb', 'Ordinal', 'Value']
  while (!CLAUSE_BOUNDARY.test(context.masked.slice(head.end, match.start))) {
    const prev = keptBefore(
      context.found,
      sentence,
      { start: head.start, end: head.start },
      inSentence,
    )
    if (!prev) break
    const isModifier =
      head.tags.some((tag) => tag === 'Adjective' || tag === 'Adverb') ||
      (head.tags.includes('Noun') &&
        prev.tags.some((tag) => npTags.includes(tag)) &&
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
  const detLike =
    head.tags.some((tag) => tag === 'Determiner' || tag === 'Possessive') ||
    head.text.toLowerCase() === 'no'
  if (
    !head.tags.some((tag) => DANGLING_TAGS.has(tag)) &&
    !DANGLING_WORDS.has(head.text.toLowerCase())
  )
    return false
  const after = keptAfter(context.found, sentence, match, inSentence, piece)
  if (!after) return true
  const gap = context.masked.slice(match.end, after.start)
  if (GAP_PUNCTUATION.test(gap)) return true
  // A determiner/possessive head needs a kept word that can continue
  // its noun phrase; a verb, pronoun, preposition, or conjunction
  // (`that's a  I just invented`, `The bill snaps shut`) strands it.
  // Time adverbials tag as Date in compromise and continue it.
  if (detLike && !after.tags.some((tag) => NP_CONTINUATION_TAGS.has(tag))) return true
  // A preposition head needs a noun-shaped object: `one of [loosely]`
  // strands `of` before the adverb.
  if (
    !detLike &&
    head.tags.includes('Preposition') &&
    !after.tags.some((tag) => NP_OBJECT_TAGS.has(tag))
  )
    return true
  // A plural noun/verb ambiguous word tagged as a noun (`the receipt
  // finishes printing` tags `finishes` as a noun compound) hides the
  // verb: the remainder has no finite verb before a kept gerund.
  const word = after.text.toLowerCase()
  if (!detLike || !after.tags.includes('Noun') || !word.endsWith('s') || word.endsWith('ss'))
    return false
  const next = keptAfter(
    context.found,
    sentence,
    { start: after.end, end: after.end },
    inSentence,
    after,
  )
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
  const noComplement =
    !after ||
    GAP_PUNCTUATION.test(gap) ||
    after.tags.some((tag) => tag === 'Preposition' || tag === 'Conjunction')
  if (!noComplement) return false
  const removedTags = found.filter(
    (candidate) => candidate.start >= match.start && candidate.end <= match.end,
  )
  if (
    PRONOUN_OBJECTS.has(piece.text.toLowerCase()) &&
    piece.tags.includes('Pronoun') &&
    removedTags.some((candidate) =>
      candidate.tags.some((tag) => tag === 'Adjective' || tag === 'Noun'),
    )
  ) {
    const verb = keptBefore(found, sentence, { start: piece.start, end: piece.start }, inSentence)
    if (verb && COMPLEMENT_VERBS.has(verb.text.toLowerCase())) return true
  }
  if (
    !piece.tags.includes('Verb') ||
    isCopulaPiece(piece) ||
    piece.tags.includes('Auxiliary') ||
    !removedTags.some((candidate) => candidate.tags.includes('Noun'))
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
      candidate.tags.some((tag) => tag === 'Noun' || tag === 'Pronoun'),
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

/**
 * What cutting `removed` from `range` leaves behind, counted once for
 * every viability rule: kept pieces, kept content segments, and whether
 * the removed share passes the fallback fraction. Density counts merged
 * word segments, not pieces, because contractions are one word.
 * @param {Sentence} range
 * @param {ScorchContext} context
 * @param {Match[]} removed
 * @returns {Remnant}
 */
function remnant(range, context, removed) {
  const inside = piecesIn(context, range.start, range.end)
  const removedPieces = inside.filter((piece) => removedBy(piece, removed)).length
  const segments = segmentsIn(context, range.start, range.end)
  const removedSet = new Set(segments.filter((segment) => removedBy(segment, removed)))
  return {
    removedPieces,
    keptPieces: inside.length - removedPieces,
    keptContent: segments.filter((segment) => !removedSet.has(segment) && !isStopWord(segment.text))
      .length,
    fractionHit: segments.length > 0 && removedSet.size / segments.length >= context.fallback,
  }
}

/**
 * Whether a remnant drops below the kept-word or content-word floors.
 * @param {Remnant} counts
 * @returns {boolean}
 */
function belowFloors(counts) {
  return counts.keptPieces < MIN_WORDS_KEPT || counts.keptContent < MIN_CONTENT_WORDS_KEPT
}
/**
 * Whether the text before `match` ends in `,"`: a comma then a *closing*
 * quote. Smart closing quotes qualify outright; a straight quote only
 * when it ends a known quote range at `match.start` — never a `, "`
 * opening dialogue (`she narrates, "canon shade"`).
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match} match
 * @returns {boolean}
 */
function closingQuoteComma(sentence, context, match) {
  const before = context.masked.slice(sentence.start, match.start)
  if (SMART_CLOSING_QUOTE_COMMA.test(before)) return true
  if (!STRAIGHT_CLOSING_QUOTE_COMMA.test(before)) return false
  return context.quotes.some(
    ([quoteStart, quoteEnd]) =>
      quoteEnd <= match.start &&
      quoteStart < quoteEnd &&
      ALL_BLANK.test(context.masked.slice(quoteEnd, match.start)),
  )
}
/**
 * Whether a match trims a comma-led clause (`She set the mug down,
 * her knuckles turning white.`): the match starts at the comma
 * (structural spans extended over their possessive), or right after a
 * closing quote that follows a comma (`"Put that down," her knuckles
 * turning white.`), and the words kept before the comma form a viable
 * sentence on their own. Only words that survive the other matches in
 * the sentence count: a first clause gutted by earlier cuts is not
 * viable. Such a trim stays partial when only its share of the
 * sentence passes the whole-sentence fallback fraction; the
 * kept-word, content-word, and dangling floors still apply.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @returns {boolean}
 */
function trimsCommaClause(sentence, context, inSentence) {
  for (const match of inSentence) {
    if (!isCommaLed(context, match, inSentence) && !closingQuoteComma(sentence, context, match))
      continue
    const before = segmentsIn(context, sentence.start, match.start).filter(
      (segment) => !removedBy(segment, inSentence),
    )
    if (before.length < MIN_WORDS_KEPT) continue
    if (before.filter((segment) => !isStopWord(segment.text)).length < MIN_CONTENT_WORDS_KEPT)
      continue
    return true
  }
  return false
}
/**
 * Removed `#Verb` pieces in the sentence whose match is not a comma-led clause trim.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @returns {ScorchPiece[]}
 */
function removedVerbs(sentence, context, inSentence) {
  /** @type {ScorchPiece[]} */
  const verbs = []
  for (const match of inSentence) {
    if (isCommaLed(context, match, inSentence)) continue
    for (const piece of context.found) {
      if (piece.start < match.start || piece.end > match.end) continue
      if (piece.start < sentence.start || piece.end > sentence.end) continue
      if (!piece.tags.includes('Verb')) continue
      verbs.push(piece)
    }
  }
  return verbs
}

/**
 * Whether a removed verb sits directly between its kept subject and its
 * kept object (`She noted down the exact time` leaves `She the exact
 * time`): a kept `#Noun`/`#Pronoun` before it and a kept
 * `#Determiner`/`#Noun`/`#Pronoun`/`#Adjective` immediately after it,
 * with no comma between them (a clause boundary). Adverbs, negations,
 * and contraction fragments between subject and verb (`She calmly
 * noted …`, `She didn't bill …`) do not hide the subject: the scan
 * skips kept `#Adverb`/`#Negative` pieces, contraction fragments
 * joined by an apostrophe, and an `#Auxiliary` heading such a negation.
 * A plain auxiliary stops the scan: kept, it reads as a main verb
 * (`He has the ozone`).
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @param {ScorchPiece} piece
 * @returns {boolean}
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one leftward subject scan; splitting it scatters the negation state
function strandsAt(sentence, context, inSentence, piece) {
  const { found } = context
  /** @type {ScorchPiece | undefined} */
  let before
  let right = piece
  let negated = false
  for (let index = found.indexOf(piece) - 1; index >= 0; index--) {
    const candidate = /** @type {ScorchPiece} */ (found[index])
    if (candidate.start < sentence.start) break
    if (removedBy(candidate, inSentence)) continue
    const gap = context.masked.slice(candidate.end, right.start)
    if (CLAUSE_BOUNDARY.test(gap)) return false
    // Contraction fragments are skipped, never taken as the subject:
    // `didn` + `t` carry Auxiliary, `ve`/`ll`/`re` inherit the pronoun's
    // tags, and `m` may carry only Copula (`I'm invoicing`). A fragment
    // is apostrophe-adjacent to its stem: an apostrophe gap to the next
    // piece for auxiliary stems, or an apostrophe directly before the
    // candidate joined to the previous piece for suffix fragments. The
    // subject stem itself (`I` in `I'm`, `we` in `we've`) is neither:
    // its gap to the fragment is an apostrophe but it carries no
    // Auxiliary/Copula tag and no apostrophe before it, so the scan
    // stops there with the subject found.
    const beforeChar = context.masked[candidate.start - 1]
    const joinedApostrophe =
      index > 0 &&
      /** @type {ScorchPiece} */ (found[index - 1]).end === candidate.start - 1 &&
      (beforeChar === "'" || beforeChar === '’')
    const auxLike = candidate.tags.some((tag) => tag === 'Auxiliary' || tag === 'Copula')
    const contraction =
      (auxLike && (gap === "'" || gap === '’' || joinedApostrophe)) ||
      (joinedApostrophe && candidate.tags.includes('Pronoun'))
    if (candidate.tags.includes('Negative') || contraction) negated = true
    if (
      contraction ||
      (negated && candidate.tags.includes('Auxiliary')) ||
      candidate.tags.includes('Adverb') ||
      candidate.tags.includes('Negative')
    ) {
      right = candidate
      continue
    }
    if (candidate.tags.some((tag) => tag === 'Noun' || tag === 'Pronoun')) {
      before = candidate
      break
    }
    return false
  }
  if (!before) return false
  const after = keptAfter(found, sentence, { start: piece.end, end: piece.end }, inSentence, before)
  if (!after) return false
  const headed = after.tags.some(
    (tag) => tag === 'Determiner' || tag === 'Noun' || tag === 'Pronoun' || tag === 'Adjective',
  )
  return headed && !context.masked.slice(before.end, after.start).includes(',')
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
 * What a partial cut removing `removed` from `range` leaves behind,
 * counted once for the sentence, quote, and remainder verdicts. Every
 * viability check reads this result instead of rescoring the remnant.
 * Scopes ignore the fields outside their verdict: quotes skip the verb
 * guard and the comma-trim exemption, the remainder skips the removed
 * share and both of those.
 * @param {Sentence} range
 * @param {ScorchContext} context
 * @param {Match[]} removed
 * @returns {PartialVerdict}
 */
function partialVerdict(range, context, removed) {
  const counts = remnant(range, context, removed)
  const commaTrim = trimsCommaClause(range, context, removed)
  const below = belowFloors(counts)
  const dangling = leavesDangling(range, context, removed)
  const verbStranded = strandsVerb(range, context, removed)
  return {
    counts,
    commaTrim,
    below,
    dangling,
    verbStranded,
    falls: counts.removedPieces > 0 && (counts.fractionHit || below || dangling),
    remainderFails: below || dangling,
    whole: (counts.fractionHit && !commaTrim) || below || dangling || verbStranded,
  }
}

/**
 * Guard names a sentence verdict raised, in why-report order. The
 * derived verdicts (`falls`, `remainderFails`, `whole`) are not guards.
 * @param {PartialVerdict} verdict
 * @param {boolean} [capped] HUD-capped: promotion guards are replaced by `hud-capped`.
 * @returns {string[]}
 */
function guardNames(verdict, capped = false) {
  /** @type {Record<string, boolean>} */
  const flags = {
    fraction: verdict.counts.fractionHit,
    below: !capped && verdict.below,
    dangling: !capped && verdict.dangling,
    'verb-stranded': !capped && verdict.verbStranded,
    'hud-capped': capped,
    'comma-trim': verdict.commaTrim,
  }
  return GUARD_ORDER.filter((guard) => flags[guard])
}

export { GUARD_ORDER, guardNames, guardsOf, partialVerdict, piecesIn, removedBy }
