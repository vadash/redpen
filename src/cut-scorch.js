// @ts-strict

// The scorch lane: listed-word matching (exact, lemma, structural) and
// the per-sentence guard verdicts that decide partial versus whole cuts.
/** @typedef {import('./types.js').Range} Range */
/** @typedef {import('./types.js').ReadonlyRange} ReadonlyRange */
/** @typedef {import('./types.js').Piece} Piece */
/** @typedef {import('./types.js').ScorchPiece} ScorchPiece */
/** @typedef {import('./types.js').Sentence} Sentence */
/** @typedef {import('./types.js').Settings} Settings */
/** @typedef {import('./types.js').ScorchDecision} ScorchDecision */
/** @typedef {import('./types.js').MatchSource} MatchSource */
/** @typedef {import('./types.js').Remnant} Remnant */
/** @typedef {import('./types.js').PartialVerdict} PartialVerdict */
/** @typedef {import('./types.js').Match} Match */
/** @typedef {import('./types.js').ScorchContext} ScorchContext */
/** @typedef {import('./types.js').Matcher} Matcher */

import {
  MIN_CONTENT_WORDS_KEPT,
  MIN_WORDS_KEPT,
  core,
  coreSpan,
  lowercaseAfter,
  trailingQuote,
} from './cut-text.js'
import { builtinWords, escapeLiteral, regexOf, splitList, structuralPacks } from './lists.js'
import { parseMarkup } from './markup.js'
import { analyzeSentences, entryLemmas } from './pos.js'
import { isStopWord, mergeRanges, pieces, segmentWords, sentences, subtractRanges } from './text.js'
const SINGLE_WORD = /^[\p{L}\p{N}]+$/u

// A kept function word left heading a deleted noun phrase (`lost her`,
// `broke the`) is not a sentence. Tags decide, with the plain words as a
// fallback for mis-tagged phrasal particles (`waited on …`). `her` rests on
// its Possessive tag alone: as an object pronoun it is tagged Pronoun only.
const DANGLING_TAGS = new Set(['Determiner', 'Possessive', 'Preposition'])
const DANGLING_WORDS = new Set(['the', 'a', 'an', 'my', 'his', 'their', 'of', 'on', 'no', 'like'])
const GAP_PUNCTUATION = /[^\s\p{L}\p{N}]/u
const QUOTE_END_PUNCTUATION = /[.!?,…]/u
const CLAUSE_BOUNDARY = /[,.;:!?…]/u
const CLOSING_QUOTE_COMMA = /[,;:]\s*["”’»]\s*$/u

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
 * Whether [start, end) lies inside a label range. The end must stay
 * before the label end, so a match reaching the colon is not excluded.
 * @param {ReadonlyArray<ReadonlyRange>} labels
 * @param {number} start
 * @param {number} end
 * @returns {boolean}
 */
function insideLabel(labels, start, end) {
  return labels.some(
    ([labelStart, labelEnd]) =>
      start >= labelStart && end < labelEnd && start < labelEnd && labelStart < end,
  )
}

/**
 * Whether [start, end) lies wholly inside one of `ranges`.
 * @param {ReadonlyArray<ReadonlyRange>} ranges
 * @param {number} start
 * @param {number} end
 * @returns {boolean}
 */
function insideRanges(ranges, start, end) {
  return ranges.some(([rangeStart, rangeEnd]) => start >= rangeStart && end <= rangeEnd)
}

/**
 * Whether a whole cut over [start, end) hits a HUD row inside an opaque
 * block: a field label overlapped by the cut, or a pipe-delimited /
 * list-marked line (a `sola_board` row has no colon label). HUD rows keep
 * their other values, so the cut caps to the matched words instead.
 * @param {ScorchContext} context
 * @param {number} start
 * @param {number} end
 * @returns {boolean}
 */
function hudCapped(context, start, end) {
  return context.cappedRanges.some(([rangeStart, rangeEnd]) => rangeStart < end && start < rangeEnd)
}

/**
 * Ranges a whole cut over [wholeStart, wholeEnd) removes: the whole
 * ranges minus the labels they overlap and the guarded ranges. A label
 * inside an opaque block is a HUD field key and stays protected even
 * when overlapped: its row and other values survive.
 * @param {ScorchContext} context
 * @param {Range[]} wholeRanges
 * @param {number} wholeStart
 * @param {number} wholeEnd
 * @returns {Range[]}
 */
function wholeCutRanges(context, wholeRanges, wholeStart, wholeEnd) {
  const keptLabels = context.labels.filter(
    ([labelStart, labelEnd]) =>
      labelEnd <= wholeStart ||
      labelStart >= wholeEnd ||
      insideRanges(context.opaqueRanges, labelStart, labelEnd),
  )
  return subtractRanges(wholeRanges, mergeRanges([...keptLabels, ...context.guarded]))
}

/**
 * Regex entries keep their own pattern first; every plain entry shares
 * one combined pattern last, so registration order decides which source
 * wins a span collision.
 * @param {string[]} words
 * @returns {Matcher[]}
 */
function matchers(words) {
  const unique = [...new Set(words)].sort((a, b) => b.length - a.length)
  /** @type {Matcher[]} */
  const found = []
  /** @type {string[]} */
  const plain = []
  for (const word of unique) {
    const pattern = regexOf(word)
    if (pattern) found.push({ pattern, source: 'regex' })
    else plain.push(word)
  }
  if (plain.length > 0) {
    // Model output uses typographic apostrophes where the word lists use
    // straight ones, and \b only sees ASCII word characters; Unicode
    // lookarounds keep custom entries starting or ending with punctuation
    // matchable too.
    const parts = plain.map((word) => escapeLiteral(word))
    found.push({
      pattern: new RegExp(`(?<![\\p{L}\\p{N}_])(?:${parts.join('|')})(?![\\p{L}\\p{N}_])`, 'giu'),
      source: 'word',
    })
  }
  return found
}

/**
 * Entry lemmas for the plain single-word entries that normalize by lemma;
 * phrases and regex entries keep their exact match. Empty when nothing is
 * eligible, so the caller can skip the reply parse entirely.
 * @param {string} masked
 * @param {string[]} words
 * @param {Piece[]} found
 * @returns {Promise<Set<string>>}
 */
function lemmaEntrySet(masked, words, found) {
  const eligible = words.filter((word) => regexOf(word) === null && SINGLE_WORD.test(word))
  if (eligible.length === 0 || found.length === 0 || !masked.trim())
    return Promise.resolve(new Set())
  return entryLemmas(eligible)
}
/**
 * Adds `candidates` to `matches` in place, skipping spans already present and spans inside a label. A candidate `lemma` rides along on lemma matches; structural spans carry none.
 * @param {ReadonlyArray<ReadonlyRange>} labels
 * @param {Match[]} matches
 * @param {ReadonlyArray<{ start: number, end: number, lemma?: string }>} candidates
 * @param {MatchSource} source
 * @returns {void}
 */
function addMatches(labels, matches, candidates, source) {
  const seen = new Set(matches.map((match) => `${match.start}:${match.end}`))
  for (const candidate of candidates) {
    const key = `${candidate.start}:${candidate.end}`
    if (seen.has(key) || insideLabel(labels, candidate.start, candidate.end)) continue
    seen.add(key)
    matches.push({
      start: candidate.start,
      end: candidate.end,
      source,
      ...(candidate.lemma ? { lemma: candidate.lemma } : {}),
    })
  }
}

/**
 * @param {string} text
 * @param {Settings} settings
 * @returns {Promise<ScorchContext | null>}
 */
// biome-ignore lint/complexity/noExcessiveLinesPerFunction: one context build over shared match/lemma/structural state
async function scorchContext(text, settings) {
  const custom = splitList(settings.customWords)
  const words = [...new Set([...builtinWords(settings), ...custom])]
  const packs = structuralPacks(settings)
  const needStructural = packs.legal || packs.body
  if (words.length === 0 && !needStructural) return null
  const patterns = matchers(words)

  const lane = parseMarkup(text, {
    opaqueTags: settings.opaqueTags,
    scorchOpaque: settings.scorchOpaque,
  }).scorch
  const { masked, labels } = lane
  // A label alone (up to its colon) is protected; a match that reaches the
  // colon or runs past it, e.g. `Count: three`, is an intentional pattern.
  const foundMatches = patterns
    .flatMap((matcher) =>
      [...masked.matchAll(matcher.pattern)].map((match) => ({
        start: match.index,
        end: match.index + match[0].length,
        source: matcher.source,
      })),
    )
    .filter((match) => match.end > match.start && !insideLabel(labels, match.start, match.end))
  /** @type {Set<string>} */
  const seenSpans = new Set()
  const matches = foundMatches.filter((match) => {
    const key = `${match.start}:${match.end}`
    if (seenSpans.has(key)) return false
    seenSpans.add(key)
    return true
  })
  const found = pieces(masked).filter((piece) => piece.word)
  const entry = await lemmaEntrySet(masked, words, found)
  // Structural trope patterns are built-ins like WORD_PATTERNS, so they
  // follow the structural pack settings; the piece tags guard every partial cut below.
  // Lemmas, structural spans, and tags share one compromise parse per
  // sentence through the sentence cache.
  if (entry.size === 0 && !needStructural && matches.length === 0) return null
  // Parse only sentences that can decide: wordless sentences carry no tags,
  // lemmas, or structural spans, and with no lemma/structural matches in
  // play only sentences holding a regex match decide at all.
  const allSentences = sentences(masked)
  const ranges = allSentences.filter((range) => {
    if (!found.some((piece) => piece.start >= range.start && piece.start < range.end)) return false
    if (entry.size === 0 && !needStructural)
      return matches.some((match) => match.start < range.end && range.start < match.end)
    return true
  })
  const analysis = await analyzeSentences(masked, ranges, { packs })
  // Tags and lemmas bind to their piece here, so no consumer reconstructs
  // them from a span or a parallel array.
  const tagged = found.map((piece) => ({
    ...piece,
    tags: analysis.tagsBySpan.get(`${piece.start}:${piece.end}`) ?? [],
    lemma: analysis.lemmasBySpan.get(`${piece.start}:${piece.end}`) ?? '',
  }))
  if (entry.size > 0)
    addMatches(
      labels,
      matches,
      tagged.filter((piece) => entry.has(piece.lemma)),
      'lemma',
    )
  if (needStructural) addMatches(labels, matches, analysis.structural, 'structural')
  if (matches.length === 0) return null

  return {
    masked,
    sentences: allSentences,
    labels,
    opaqueRanges: lane.opaqueRanges,
    cappedRanges: lane.cappedRanges,
    quotes: lane.quotes,
    matches,
    found: tagged,
    fallback: settings.scorchFallback,
    guarded: lane.guarded,
    tokenRanges: lane.tokenRanges,
  }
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
 * Every guard asks this so the exemption is stated once.
 * @param {ScorchContext} context
 * @param {Match} match
 * @returns {boolean}
 */
function isCommaLed(context, match) {
  return context.masked[match.start] === ','
}

const COPULA_WORDS = new Set(['is', 'are', 'was', 'were', 'be', 'been', 'being', 'am'])
const COPULA_PREFIX = /^(?:seem|feel|look|sound)/u
const CONTRACTION_FRAGMENTS = new Set(['s', 're', 'm'])
const NP_CONTINUATION_TAGS = new Set(['Noun', 'Adjective', 'Adverb', 'Ordinal', 'Value', 'Date'])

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
  if (!after?.tags.some((tag) => tag === 'Verb' || tag === 'Auxiliary')) return false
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
  const before = found.filter(
    (candidate) =>
      candidate.start >= sentence.start &&
      candidate.end <= match.start &&
      !removedBy(candidate, inSentence),
  )
  if (before.some((candidate) => candidate.tags.includes('Verb'))) return false
  return !before.some(
    (candidate) => candidate.tags.includes('Pronoun') && !candidate.tags.includes('Possessive'),
  )
}

/**
 * Kept head word before a match, walking left over kept adjectives and
 * adverbs: `a sterile [procedure],` strands the `a`, not the adjacent
 * `sterile`.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @param {Match} match
 * @param {ScorchPiece} piece
 * @returns {ScorchPiece}
 */
function danglingHead(sentence, context, inSentence, match, piece) {
  let head = piece
  while (
    head.tags.some((tag) => tag === 'Adjective' || tag === 'Adverb') &&
    !CLAUSE_BOUNDARY.test(context.masked.slice(head.end, match.start))
  ) {
    const prev = keptBefore(
      context.found,
      sentence,
      { start: head.start, end: head.start },
      inSentence,
    )
    if (!prev) break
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
  const { found } = context
  for (const match of inSentence) {
    // A comma-led clause trim (`..., her knuckles white`) leaves its own
    // junction comma behind, so the word before that comma never counts as
    // stranded by this match; other matches in the sentence still count.
    if (isCommaLed(context, match)) continue
    if (strandsCopula(sentence, context, inSentence, match)) return true
    if (strandsSubject(sentence, context, inSentence, match)) return true
    const piece = keptBefore(found, sentence, match, inSentence)
    if (!piece) continue
    const head = danglingHead(sentence, context, inSentence, match, piece)
    if (strandsFollowing(sentence, context, inSentence, match, piece, head)) return true
  }
  return false
}

/**
 * Whether a quote range ends in punctuation before its closing mark,
 * skipping spaces and emphasis markers. Only such a quote was merged
 * with lowercase text after it; a word-final quote (`"legal" loudly`)
 * is mid-sentence dialogue.
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @returns {boolean}
 */
function quoteEndsPunctuation(text, start, end) {
  let punctAt = trailingQuote(text, start, end) - 1
  while (
    punctAt > start &&
    (text[punctAt] === ' ' ||
      text[punctAt] === '\t' ||
      text[punctAt] === '*' ||
      text[punctAt] === '_')
  )
    punctAt--
  return QUOTE_END_PUNCTUATION.test(text[punctAt] ?? '')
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
 * Ranges `expandToQuote` gives a quote whose own matches make its partial verdict fall, or null when no match inside falls.
 * @param {ScorchContext} context
 * @param {number} quoteStart
 * @param {number} quoteEnd
 * @param {Match[]} matches
 * @returns {Range[] | null}
 */
function fallenQuoteRange(context, quoteStart, quoteEnd, matches) {
  const quoteMatches = matches.filter((match) => match.start >= quoteStart && match.end <= quoteEnd)
  if (quoteMatches.length === 0) return null
  if (!partialVerdict({ start: quoteStart, end: quoteEnd }, context, quoteMatches).falls)
    return null
  return expandToQuote(
    context.masked,
    { start: quoteStart, end: quoteEnd },
    context.quotes,
    [quoteStart, quoteEnd],
    matches,
  )
}

/**
 * Quotes inside `sentence` that fall on their own words. The segmenter
 * does not split a period inside a quote before a lowercase attribution
 * (`"That is illegal." she said`), so the mixed sentence would score the
 * quote's matches against the attribution's words and leave a partial
 * quote behind. A falling quote is removed whole; the attribution stays
 * for capitalisation. A quote covering the sentence keeps the
 * sentence-wide decision.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @returns {Range[]}
 */
function fallingQuotes(sentence, context, inSentence) {
  /** @type {Range[]} */
  const fallen = []
  for (const [quoteStart, quoteEnd] of context.quotes) {
    if (quoteStart < sentence.start || quoteEnd >= sentence.end) continue
    if (!quoteEndsPunctuation(context.masked, quoteStart, quoteEnd)) continue
    const attribution = lowercaseAfter(context.masked, quoteEnd, { spaced: true })
    if (attribution < 0 || attribution >= sentence.end) continue
    const expanded = fallenQuoteRange(context, quoteStart, quoteEnd, inSentence)
    if (expanded) fallen.push(...expanded)
  }
  return fallen
}

/**
 * Fallen quotes beyond the first: `fallingQuotes` skips a quote
 * covering the sentence end, so a second quote holding outside
 * matches (`"that's illegal."` after the attribution) is judged on
 * its own words here and falls whole when its partial verdict falls.
 * With no first fallen quote, only a quote at the sentence end is
 * judged here; a word-final quote mid-sentence keeps the
 * sentence-wide decision.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Range[]} fallen
 * @param {Match[]} outside
 * @returns {Match[]} outside matches not inside a newly fallen quote
 */
function moreFallenQuotes(sentence, context, fallen, outside) {
  const trailingOnly = fallen.length === 0
  /** @type {Match[]} */
  let rest = outside
  for (const [quoteStart, quoteEnd] of context.quotes) {
    if (quoteStart < sentence.start || quoteEnd > sentence.end) continue
    if (trailingOnly && quoteEnd < sentence.end) continue
    if (fallen.some(([start, end]) => quoteStart >= start && quoteEnd <= end)) continue
    const expanded = fallenQuoteRange(context, quoteStart, quoteEnd, rest)
    if (!expanded) continue
    fallen.push(...expanded)
    rest = rest.filter((match) => !(match.start >= quoteStart && match.end <= quoteEnd))
  }
  return rest
}

/**
 * Guards that made one fallen quote fall: only the removed share,
 * floors, and dangling checks apply to a quote on its own words. The
 * verb and comma-trim checks do not apply to this scope.
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @param {Range} range
 * @returns {string[]}
 */
function fallenQuoteGuards(context, inSentence, range) {
  const [start, end] = range
  const inside = inSentence.filter((match) => match.start >= start && match.end <= end)
  const verdict = partialVerdict({ start, end }, context, inside)
  /** @type {Set<string>} */
  const picked = new Set()
  if (verdict.counts.fractionHit) picked.add('fraction')
  if (verdict.below) picked.add('below')
  if (verdict.dangling) picked.add('dangling')
  return guardsOf(picked)
}

/**
 * Decisions for a sentence whose quote falls on its own words: each
 * fallen quote goes whole under its own guards, matches outside it
 * stay one partial decision with no guards, and a label overlapped by
 * a quote goes with it. Quotes `fallingQuotes` skipped (one covering
 * the sentence end, or the sentence's only fallen quote when it trails
 * the sentence) are judged on their own words too, and what remains
 * must still pass the kept-word, content-word, and dangling floors, or
 * the whole sentence goes instead of a fragment. Splitting keeps a
 * quote's guards and whole verdict off the surviving partial cuts.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @returns {ScorchDecision[] | null}
 */
// biome-ignore lint/complexity/noExcessiveLinesPerFunction: fallen-quote, remainder-fallback, and outside-partial decisions share the kept-label state; splitting scatters it
function fallenQuoteDecision(sentence, context, inSentence) {
  const fallen = fallingQuotes(sentence, context, inSentence)
  /** @type {Match[]} */
  let outside = inSentence.filter(
    (match) => !fallen.some(([start, end]) => match.start >= start && match.end <= end),
  )
  outside = moreFallenQuotes(sentence, context, fallen, outside)
  if (fallen.length === 0) return null
  /** @type {Match[]} */
  const removedMatches = [...fallen.map(([start, end]) => ({ start, end })), ...outside]
  const remainder = partialVerdict(sentence, context, removedMatches)
  // The remainder carries only its floors; see `fallenQuoteGuards` for
  // the quote-scope checks.
  const quoteGuards = fallen.map((range) => fallenQuoteGuards(context, inSentence, range))
  const matches = inSentence
  if (remainder.remainderFails) {
    const wholeRanges = wholeSpan(sentence, context, true, inSentence)
    const wholeStart = wholeRanges[0]?.[0] ?? sentence.start
    const wholeEnd = wholeRanges.at(-1)?.[1] ?? sentence.end
    // Mirror `scorchDecide`: a label inside an opaque block is a HUD field
    // key, so the row and its other values survive instead of the whole
    // fallback. Falling through keeps the fallen-quote decisions below
    // (quote gone, attribution kept) rather than a partial word cut that
    // would leave empty quotes inside the block.
    const cappedWhole = hudCapped(context, wholeStart, wholeEnd)
    if (!cappedWhole) {
      /** @type {Set<string>} */
      const picked = new Set(quoteGuards.flat())
      if (remainder.below) picked.add('below')
      if (remainder.dangling) picked.add('dangling')
      const guards = guardsOf(picked)
      const ranges = wholeCutRanges(context, wholeRanges, wholeStart, wholeEnd)
      return [{ whole: true, ranges, matches, guards }]
    }
  }
  const keptLabels = context.labels.filter(
    ([labelStart, labelEnd]) =>
      fallen.every(([start, end]) => labelEnd <= start || labelStart >= end) ||
      insideRanges(context.opaqueRanges, labelStart, labelEnd),
  )
  const cutLabels = mergeRanges([...keptLabels, ...context.guarded])
  const decisions = fallen.map(([start, end], index) => ({
    whole: true,
    ranges: subtractRanges([/** @type {Range} */ ([start, end])], cutLabels),
    matches: inSentence.filter((match) => match.start >= start && match.end <= end),
    guards: /** @type {string[]} */ (quoteGuards[index]),
  }))
  if (outside.length > 0) {
    decisions.push({
      whole: false,
      ranges: subtractRanges(
        mergeRanges(outside.map((match) => /** @type {Range} */ ([match.start, match.end]))),
        cutLabels,
      ),
      matches: outside,
      guards: [],
    })
  }
  return decisions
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
    if (
      !isCommaLed(context, match) &&
      !CLOSING_QUOTE_COMMA.test(context.masked.slice(sentence.start, match.start))
    )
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
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one nested scan over matches and pieces; splitting it scatters the sentence bounds
function removedVerbs(sentence, context, inSentence) {
  /** @type {ScorchPiece[]} */
  const verbs = []
  for (const match of inSentence) {
    if (isCommaLed(context, match)) continue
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
    if (candidate.tags.some((tag) => tag === 'Noun' || tag === 'Pronoun')) {
      before = candidate
      break
    }
    // Contraction fragments (`didn` + `t`) inherit the whole term's
    // Auxiliary tag; the apostrophe gap or a one-letter auxiliary
    // fragment marks them without naming the letter.
    const contraction =
      gap === "'" ||
      gap === '’' ||
      (candidate.text.length === 1 && candidate.tags.includes('Auxiliary'))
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

/**
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @returns {ScorchDecision | ScorchDecision[] | null}
 */
function scorchDecide(sentence, context) {
  const { matches } = context
  const inSentence = matches.filter(
    (match) => match.start < sentence.end && sentence.start < match.end,
  )
  if (inSentence.length === 0) return null
  const wordPieces = piecesIn(context, sentence.start, sentence.end)
  if (wordPieces.length === 0) return null
  const removed = wordPieces.filter((piece) => removedBy(piece, inSentence)).length
  if (!removed) return null
  // A falling quote goes whole before the mixed-sentence checks.
  const fallenDecision = fallenQuoteDecision(sentence, context, inSentence)
  if (fallenDecision) return fallenDecision
  const verdict = partialVerdict(sentence, context, inSentence)
  const { whole } = verdict
  const wholeRanges = whole ? wholeSpan(sentence, context, true, inSentence) : []
  const wholeStart = wholeRanges[0]?.[0] ?? sentence.start
  const wholeEnd = wholeRanges.at(-1)?.[1] ?? sentence.end
  // A label overlapped by the fallback range goes with it; keeping it
  // would leave an empty `Evidence:` header behind. Inside an opaque
  // block the label is a HUD field key instead: cap the cut to the
  // matched words so the row and its other values survive.
  const cappedWhole = whole && hudCapped(context, wholeStart, wholeEnd)
  const effectiveWhole = whole && !cappedWhole
  const ranges = effectiveWhole
    ? wholeCutRanges(context, wholeRanges, wholeStart, wholeEnd)
    : inSentence.map((match) => /** @type {Range} */ ([match.start, match.end]))
  return {
    whole: effectiveWhole,
    ranges,
    matches: inSentence,
    guards: guardNames(verdict, cappedWhole),
  }
}

/**
 * @param {string} text
 * @param {number} from
 * @param {string} marker
 * @param {number} step
 * @returns {number}
 */
function markerRun(text, from, marker, step) {
  let run = 0
  while (text[from + step * run] === marker) run++
  return run
}

/**
 * Quote range widened over balanced emphasis hugging it (`*"..."*`), or
 * the kept text inherits a dangling star on each side.
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @returns {Range}
 */
function emphasisedQuote(text, start, end) {
  const marker = text[start - 1]
  if (marker !== '*' && marker !== '_') return [start, end]
  const openRun = markerRun(text, start - 1, marker, -1)
  const closeRun = markerRun(text, end, marker, 1)
  return openRun > 0 && openRun === closeRun ? [start - openRun, end + closeRun] : [start, end]
}

/**
 * Ranges for one sentence inside a multi-sentence quote: a sentence
 * stopping at a mark shifts inside it, and a sentence crossing a mark
 * out of the quote keeps that mark as a 1-char island between ranges.
 * @param {Range[]} ranges
 * @param {Sentence} sentence
 * @param {number} quoteStart
 * @param {number} quoteEnd
 * @returns {Range[]}
 */
function multiQuoteRanges(ranges, sentence, quoteStart, quoteEnd) {
  let out = ranges
  /**
   * Split every range straddling `[markStart, markStart + 1)`.
   * @param {number} markStart
   */
  const keepMark = (markStart) => {
    out = out.flatMap(([rangeStart, rangeEnd]) =>
      rangeStart < markStart && rangeEnd > markStart + 1
        ? [
            /** @type {Range} */ ([rangeStart, markStart]),
            /** @type {Range} */ ([markStart + 1, rangeEnd]),
          ]
        : [/** @type {Range} */ ([rangeStart, rangeEnd])],
    )
  }
  if (sentence.start === quoteStart)
    out = out.map(
      ([rangeStart, rangeEnd]) =>
        /** @type {Range} */ ([rangeStart <= quoteStart ? quoteStart + 1 : rangeStart, rangeEnd]),
    )
  if (sentence.end === quoteEnd)
    out = out.map(
      ([rangeStart, rangeEnd]) =>
        /** @type {Range} */ ([rangeStart, rangeEnd >= quoteEnd ? quoteEnd - 1 : rangeEnd]),
    )
  if (sentence.start < quoteStart && sentence.end > quoteStart) keepMark(quoteStart)
  if (sentence.start < quoteEnd && sentence.end > quoteEnd) keepMark(quoteEnd - 1)
  return out
}
/**
 * `span` widened over its quotes, as the ranges a whole cut removes.
 * A multi-sentence quote keeps its marks for the surviving sentences:
 * a sentence stopping at a mark shifts inside it, and a sentence
 * crossing a mark out of the quote keeps that mark as a 1-char island
 * between two ranges instead of truncating the cut at the quote.
 * Expanding here would delete clean neighbouring dialogue over one
 * condemned sentence.
 * When the widening splits across a quote boundary, a sub-range holding
 * no match is clean neighbouring text the segmenter fused into this
 * sentence; only sub-ranges overlapping a match are removed.
 * @param {string} text
 * @param {Sentence} sentence
 * @param {ReadonlyArray<ReadonlyRange>} quotes
 * @param {Range} span
 * @param {Match[]} [matches]
 * @returns {Range[]}
 */
function expandToQuote(text, sentence, quotes, span, matches) {
  /** @type {Range[]} */
  let ranges = [[span[0], span[1]]]
  for (const [quoteStart, quoteEnd] of quotes) {
    if (!(sentence.start < quoteEnd && quoteStart < sentence.end)) continue
    const wholeQuote = sentence.start === quoteStart && sentence.end === quoteEnd
    if (!wholeQuote && sentences(text.slice(quoteStart, quoteEnd)).length > 1) {
      ranges = multiQuoteRanges(ranges, sentence, quoteStart, quoteEnd)
      continue
    }
    const [start, end] = emphasisedQuote(text, quoteStart, quoteEnd)
    const [first] = ranges
    const last = ranges.at(-1)
    if (first) first[0] = Math.min(first[0], start)
    if (last) last[1] = Math.max(last[1], end)
  }
  const kept = ranges.filter(([start, end]) => start < end)
  if (!matches || kept.length < 2) return kept
  const overlapping = kept.filter(([start, end]) =>
    matches.some((match) => match.start < end && start < match.end),
  )
  return overlapping.length > 0 ? overlapping : kept
}

/**
 * Ranges a fallback (`whole`) cut removes: the shared core range, then
 * the quote when the cut falls inside one (otherwise the kept
 * sentences of that quote inherit a dangling quote mark), then a
 * trailing newline when the cut starts a line.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {boolean} whole
 * @param {Match[]} [matches]
 * @returns {Range[]}
 */
function wholeSpan(sentence, context, whole, matches) {
  const inner = core(context.masked, sentence)
  const { start: wholeStart, end: wholeEnd } = coreSpan(
    context.masked,
    sentence,
    inner,
    context.tokenRanges,
  )
  const ranges = whole
    ? expandToQuote(context.masked, sentence, context.quotes, [wholeStart, wholeEnd], matches)
    : [/** @type {Range} */ ([wholeStart, wholeEnd])]
  const [first] = ranges
  const last = ranges.at(-1)
  if (
    whole &&
    first &&
    last &&
    (first[0] === 0 || context.masked[first[0] - 1] === '\n') &&
    context.masked[last[1]] === '\n'
  )
    last[1]++
  return ranges
}

const scorchLane = {
  context: scorchContext,
  decide: scorchDecide,
}

export { GUARD_ORDER, guardsOf, scorchLane }
