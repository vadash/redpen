// @ts-strict

// The scorch lane: listed-word matching (exact, lemma, structural) and
// the per-sentence guard verdicts that decide partial versus whole cuts.
/**
 * @typedef {[number, number]} Range
 * @typedef {readonly [number, number]} ReadonlyRange
 * @typedef {Object} Piece
 * @property {string} text
 * @property {number} start
 * @property {number} end
 * @property {boolean} word
 * @typedef {Object} ScorchPiece
 * @property {string} text
 * @property {number} start
 * @property {number} end
 * @property {boolean} word
 * @property {string[]} tags
 * @property {string} lemma
 * @typedef {Object} Sentence
 * @property {number} start
 * @property {number} end
 * @typedef {Object} Settings
 * @property {number} threshold
 * @property {number} maxCutFraction
 * @property {boolean} cutSentences
 * @property {boolean} cutTails
 * @property {number} scorchFallback
 * @property {boolean} useDefaultWords
 * @property {string | string[]} customWords
 * @property {string | string[]} opaqueTags
 * @property {boolean} [scorchOpaque]
 * @property {boolean} [packQuotes]
 * @property {boolean} [packBody]
 * @property {boolean} [packErotica]
 * @property {boolean} [packAggressive]
 * @typedef {Object} ScorchDecision
 * @property {boolean} whole
 * @property {Range[]} ranges
 * @property {Match[]} matches Contributing matches in registration order.
 * @property {string[]} guards Guard names the decision verdicts raised.
 * @typedef {'word' | 'lemma' | 'regex' | 'structural'} MatchSource
 * @typedef {Object} Remnant
 * @property {number} removedPieces
 * @property {number} keptPieces
 * @property {number} keptContent
 * @property {boolean} fractionHit
 * @typedef {Object} PartialVerdict
 * @property {Remnant} counts Kept pieces, kept content, and removed share.
 * @property {boolean} commaTrim Whether the cut trims a comma-led clause that stays partial.
 * @property {boolean} below Whether the remnant drops below the kept-word or content-word floors.
 * @property {boolean} dangling Whether the cut strands a dangling function word.
 * @property {boolean} verbStranded Whether the cut deletes a verb between its subject and object.
 * @property {boolean} falls Quote verdict: the removed fraction, floor, or dangling check fails on the quote alone.
 * @property {boolean} remainderFails Remainder verdict: the sentence remnant after fallen quotes is no sentence at all.
 * @property {boolean} whole Sentence verdict: the removed share passes the fallback fraction (a comma-clause trim exempted), or the remnant fails a floor, dangles, or strands a verb.
 * @typedef {Object} Match
 * @property {number} start
 * @property {number} end
 * @property {MatchSource} [source] How the match was found; unset on range-only stand-ins built inside verdicts.
 * @property {string} [lemma] Typed piece lemma, present only on lemma matches.
 * @typedef {Object} ScorchContext
 * @property {string} masked
 * @property {ReadonlyArray<readonly [number, number]>} labels
 * @property {ReadonlyArray<readonly [number, number]>} opaqueRanges
 * @property {ReadonlyArray<readonly [number, number]>} quotes
 * @property {Match[]} matches
 * @property {ScorchPiece[]} found
 * @property {number} fallback
 * @property {ReadonlyArray<readonly [number, number]>} guarded
 * @property {ReadonlyArray<readonly [number, number]>} tokenRanges
 */

import { eng } from '../3rdparty/stopwords-eng-3.1.5.js'
import {
  MIN_CONTENT_WORDS_KEPT,
  MIN_WORDS_KEPT,
  core,
  coreSpan,
  lowercaseAfter,
  trailingQuote,
} from './cut-text.js'
import { builtinWords, splitList } from './lists.js'
import { parseMarkup } from './markup.js'
import { analyzeSentences, entryLemmas } from './pos.js'
import { mergeRanges, pieces, sentences, subtractRanges } from './text.js'

// Content density counts only non-stopwords, so a remnant of pure function
// words (`That's a.`) is not a sentence. The vendored list carries
// he/him/his/her but no she/herself/its; complete those paradigms.
const STOPWORDS = new Set(eng)
for (const pronoun of ['she', 'hers', 'herself', 'its']) STOPWORDS.add(pronoun)
const ESCAPE = /[.*+?^${}()|[\]\\]/gu
const SINGLE_WORD = /^[\p{L}\p{N}]+$/u
const ENTRY_WRAPPER = /^\/(.*)\/([a-z]*)$/isu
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
const GUARD_ORDER = Object.freeze(['fraction', 'below', 'dangling', 'verb-stranded', 'comma-trim'])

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
 * An entry wrapped in `/.../flags` is a regex as written; anything else is
 * a literal phrase. An entry that does not compile stays a literal phrase.
 * @param {string} entry
 * @returns {RegExp | null}
 */
function regexOf(entry) {
  const match = entry.match(ENTRY_WRAPPER)
  if (!match?.[1]) return null
  const flags = new Set(match[2].replace(/[gy]/gu, ''))
  flags.add('g')
  if (!flags.has('v')) flags.add('u')
  try {
    return new RegExp(match[1], [...flags].join(''))
  } catch {
    return null
  }
}

/**
 * @typedef {Object} Matcher
 * @property {RegExp} pattern
 * @property {MatchSource} source
 */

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
    const parts = plain.map((word) => word.replace(ESCAPE, '\\$&').replace(/['‘’]/gu, "['‘’]"))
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
 * Adds lemma matches to `matches` in place from one shared sentence
 * analysis. Only plain single-word entries normalize by lemma; lemma
 * matches pass the same label exclusion as the exact matches.
 * @param {ReadonlyArray<ReadonlyRange>} labels
 * @param {Match[]} matches
 * @param {ScorchPiece[]} found
 * @param {Set<string>} entry
 */
function applyLemmaMatches(labels, matches, found, entry) {
  const seen = new Set(matches.map((match) => `${match.start}:${match.end}`))
  for (const piece of found) {
    if (!entry.has(piece.lemma)) continue
    const key = `${piece.start}:${piece.end}`
    if (seen.has(key)) continue
    if (insideLabel(labels, piece.start, piece.end)) continue
    seen.add(key)
    matches.push({ start: piece.start, end: piece.end, source: 'lemma', lemma: piece.lemma })
  }
}

/**
 * Adds structural trope spans to `matches` in place from one shared
 * sentence analysis, with the same label exclusion as the exact matches.
 * @param {ReadonlyArray<ReadonlyRange>} labels
 * @param {Match[]} matches
 * @param {Match[]} structural
 */
function applyStructuralMatches(labels, matches, structural) {
  const seen = new Set(matches.map((match) => `${match.start}:${match.end}`))
  for (const match of structural) {
    const key = `${match.start}:${match.end}`
    if (seen.has(key) || insideLabel(labels, match.start, match.end)) continue
    seen.add(key)
    matches.push({ start: match.start, end: match.end, source: 'structural' })
  }
}

/**
 * @param {string} text
 * @param {Settings} settings
 * @returns {Promise<ScorchContext | null>}
 */
async function scorchContext(text, settings) {
  const custom = splitList(settings.customWords)
  const words = [...new Set([...builtinWords(settings), ...custom])]
  if (words.length === 0) return null
  const patterns = matchers(words)
  if (patterns.length === 0) return null

  const opaqueTags = settings.opaqueTags ?? []
  const lane = parseMarkup(text, {
    opaqueTags,
    scorchOpaque: settings.scorchOpaque !== false,
  }).scorch
  const { masked, labels } = lane
  // A label alone (up to its colon) is protected; a match that reaches the
  // colon or runs past it, e.g. `Count: three`, is an intentional pattern.
  const matches = patterns
    .flatMap((matcher) =>
      [...masked.matchAll(matcher.pattern)].map((match) => ({
        start: match.index,
        end: match.index + match[0].length,
        source: matcher.source,
      })),
    )
    .filter((match) => match.end > match.start && !insideLabel(labels, match.start, match.end))
  const found = pieces(masked).filter((piece) => piece.word)
  const entry = await lemmaEntrySet(masked, words, found)
  // Structural trope patterns are built-ins like WORD_PATTERNS, so they
  // follow useDefaultWords; the piece tags guard every partial cut below.
  // Lemmas, structural spans, and tags share one compromise parse per
  // sentence through the sentence cache.
  const needStructural = settings.useDefaultWords !== false && settings.packBody !== false
  if (entry.size === 0 && !needStructural && matches.length === 0) return null
  const analysis = await analyzeSentences(masked)
  // Tags and lemmas bind to their piece here, so no consumer reconstructs
  // them from a span or a parallel array.
  const tagged = found.map((piece) => ({
    ...piece,
    tags: analysis.tagsBySpan.get(`${piece.start}:${piece.end}`) ?? [],
    lemma: analysis.lemmasBySpan.get(`${piece.start}:${piece.end}`) ?? '',
  }))
  if (entry.size > 0) applyLemmaMatches(labels, matches, tagged, entry)
  if (needStructural) applyStructuralMatches(labels, matches, analysis.structural)
  if (matches.length === 0) return null

  return {
    masked,
    labels,
    opaqueRanges: lane.opaqueRanges,
    quotes: lane.quotes,
    matches,
    found: tagged,
    fallback: settings.scorchFallback ?? 0.35,
    guarded: lane.guarded,
    tokenRanges: lane.tokenRanges,
  }
}

/**
 * Whether a word segment is a function word: in the stopword set as-is, or
 * via its contraction base (`that's` → `that`, `didn't` → `did`).
 * @param {string} word
 * @returns {boolean}
 */
function isStopWord(word) {
  const lower = word.toLowerCase().replaceAll('’', "'")
  if (STOPWORDS.has(lower)) return true
  // Irregular negative contractions whose n't-stripped stem is not a word
  // (`wo`, `ca`, `sha`, `ai`); their bases are stopwords.
  if (lower === "won't" || lower === "can't" || lower === "shan't" || lower === "ain't") return true
  if (lower.endsWith("n't")) return STOPWORDS.has(lower.slice(0, -3))
  const [base] = lower.split("'")
  return base !== lower && STOPWORDS.has(base)
}

/** @type {Intl.Segmenter | undefined} */
let WORD_SEGMENTER

/**
 * Word-like `Intl.Segmenter` tokens of `text`, offsets relative to it.
 * Contractions stay one token (`That's`, `didn’t`), unlike `pieces()`.
 * @param {string} text
 * @returns {Piece[]}
 */
function segmentWords(text) {
  WORD_SEGMENTER ??= new Intl.Segmenter('en', { granularity: 'word' })
  /** @type {Piece[]} */
  const found = []
  for (const part of WORD_SEGMENTER.segment(text)) {
    if (!part.isWordLike) continue
    found.push({
      text: part.segment,
      start: part.index,
      end: part.index + part.segment.length,
      word: true,
    })
  }
  return found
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

/**
 * Whether a match opening the sentence deletes its subject noun phrase
 * directly before a finite verb (`The ledger applies …` would leave a
 * subjectless predicate).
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
  const subjectNoun = found.some(
    (candidate) =>
      candidate.start >= match.start &&
      candidate.end <= match.end &&
      candidate.start >= sentence.start &&
      candidate.end <= sentence.end &&
      candidate.tags.some((tag) => tag === 'Noun' || tag === 'Pronoun'),
  )
  return Boolean(
    after &&
      subjectNoun &&
      after.tags.some((tag) => tag === 'Verb' || tag === 'Auxiliary') &&
      !CLAUSE_BOUNDARY.test(context.masked.slice(match.end, after.start)),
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
  if (
    detLike &&
    after.tags.some((tag) => tag === 'Verb' || tag === 'Auxiliary' || tag === 'Preposition')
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
    next.tags.includes('Verb') &&
    next.text.toLowerCase().endsWith('ing') &&
    !GAP_PUNCTUATION.test(context.masked.slice(after.end, next.start))
  )
}

/**
 * Whether a partial cut strands a determiner, possessive, or preposition:
 * the kept word before the span is such a function word and what follows
 * the span is punctuation or the end of the sentence (`She lost her.`).
 * A kept word right after the span (`He read a clause today`) is fine and
 * the cut stays partial. The same verdict covers a determiner heading a
 * deleted noun directly before a verb, auxiliary, or preposition
 * (`The bill snaps shut` would leave `The snaps shut`), adjectives between
 * the determiner and the span (`a sterile procedure` - `sterile` hides the
 * `a`), and a deleted subject noun phrase opening the sentence directly
 * before a finite verb (`The ledger applies …` would leave a subjectless
 * predicate).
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
    const piece = keptBefore(found, sentence, match, inSentence)
    if (!piece) {
      if (strandsSubject(sentence, context, inSentence, match)) return true
      continue
    }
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
  const removedSegments = segments.filter((segment) => removedBy(segment, removed))
  return {
    removedPieces,
    keptPieces: inside.length - removedPieces,
    keptContent: segments.filter(
      (segment) => !removedSegments.includes(segment) && !isStopWord(segment.text),
    ).length,
    fractionHit:
      segments.length > 0 && removedSegments.length / segments.length >= context.fallback,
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
    const quoteMatches = inSentence.filter(
      (match) => match.start >= quoteStart && match.end <= quoteEnd,
    )
    if (quoteMatches.length === 0) continue
    if (partialVerdict({ start: quoteStart, end: quoteEnd }, context, quoteMatches).falls)
      fallen.push(
        ...expandToQuote(context.masked, { start: quoteStart, end: quoteEnd }, context.quotes, [
          quoteStart,
          quoteEnd,
        ]),
      )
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
    const quoteMatches = rest.filter((match) => match.start >= quoteStart && match.end <= quoteEnd)
    if (quoteMatches.length === 0) continue
    if (!partialVerdict({ start: quoteStart, end: quoteEnd }, context, quoteMatches).falls) continue
    fallen.push(
      ...expandToQuote(context.masked, { start: quoteStart, end: quoteEnd }, context.quotes, [
        quoteStart,
        quoteEnd,
      ]),
    )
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
  return GUARD_ORDER.filter((guard) => picked.has(guard))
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
    /** @type {Set<string>} */
    const picked = new Set(quoteGuards.flat())
    if (remainder.below) picked.add('below')
    if (remainder.dangling) picked.add('dangling')
    const guards = GUARD_ORDER.filter((guard) => picked.has(guard))
    const wholeRanges = wholeSpan(sentence, context, true)
    const wholeStart = wholeRanges[0]?.[0] ?? sentence.start
    const wholeEnd = wholeRanges.at(-1)?.[1] ?? sentence.end
    const wholeLabels = context.labels.filter(
      ([labelStart, labelEnd]) =>
        labelEnd <= wholeStart ||
        labelStart >= wholeEnd ||
        insideRanges(context.opaqueRanges, labelStart, labelEnd),
    )
    const ranges = subtractRanges(wholeRanges, mergeRanges([...wholeLabels, ...context.guarded]))
    return [{ whole: true, ranges, matches, guards }]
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
 * Pushes the sentence's removed `#Verb` pieces of one match.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match} match
 * @param {ScorchPiece[]} verbs
 * @returns {void}
 */
function verbsInMatch(sentence, context, match, verbs) {
  for (const piece of context.found) {
    if (piece.start < match.start || piece.end > match.end) continue
    if (piece.start < sentence.start || piece.end > sentence.end) continue
    if (!piece.tags.includes('Verb')) continue
    verbs.push(piece)
  }
}

/**
 * Removed `#Verb` pieces in the sentence whose match is not a comma-led
 * clause trim.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @returns {ScorchPiece[]}
 */
function removedVerbs(sentence, context, inSentence) {
  /** @type {ScorchPiece[]} */
  const verbs = []
  for (const match of inSentence) {
    if (isCommaLed(context, match)) continue
    verbsInMatch(sentence, context, match, verbs)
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
    const contraction = gap === "'" || gap === '’'
    if (candidate.tags.includes('Negative') || candidate.text.toLowerCase() === 't' || contraction)
      negated = true
    if (
      contraction ||
      (negated && candidate.tags.includes('Auxiliary')) ||
      candidate.tags.includes('Adverb') ||
      candidate.tags.includes('Negative') ||
      candidate.text.toLowerCase() === 't'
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
function guardNames(verdict) {
  /** @type {Record<string, boolean>} */
  const flags = {
    fraction: verdict.counts.fractionHit,
    below: verdict.below,
    dangling: verdict.dangling,
    'verb-stranded': verdict.verbStranded,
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
  const { matches, labels } = context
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
  const wholeRanges = wholeSpan(sentence, context, whole)
  const wholeStart = wholeRanges[0]?.[0] ?? sentence.start
  const wholeEnd = wholeRanges.at(-1)?.[1] ?? sentence.end
  // A label overlapped by the fallback range goes with it; keeping it
  // would leave an empty `Evidence:` header behind. Inside an opaque
  // block the label is a HUD field key instead: cap the cut to the
  // matched words so the row and its other values survive.
  const cappedWhole =
    whole &&
    labels.some(
      ([labelStart, labelEnd]) =>
        insideRanges(context.opaqueRanges, labelStart, labelEnd) &&
        labelEnd > wholeStart &&
        labelStart < wholeEnd,
    )
  const effectiveWhole = whole && !cappedWhole
  const keptLabels = labels.filter(
    ([labelStart, labelEnd]) => !effectiveWhole || labelEnd <= wholeStart || labelStart >= wholeEnd,
  )
  const ranges = effectiveWhole
    ? subtractRanges(wholeRanges, mergeRanges([...keptLabels, ...context.guarded]))
    : inSentence.map((match) => /** @type {Range} */ ([match.start, match.end]))
  return { whole: effectiveWhole, ranges, matches: inSentence, guards: guardNames(verdict) }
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
 * @param {string} text
 * @param {Sentence} sentence
 * @param {ReadonlyArray<ReadonlyRange>} quotes
 * @param {Range} span
 * @returns {Range[]}
 */
function expandToQuote(text, sentence, quotes, span) {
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
  return ranges.filter(([start, end]) => start < end)
}

/**
 * Ranges a fallback (`whole`) cut removes: the shared core range, then
 * the quote when the cut falls inside one (otherwise the kept
 * sentences of that quote inherit a dangling quote mark), then a
 * trailing newline when the cut starts a line.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {boolean} whole
 * @returns {Range[]}
 */
function wholeSpan(sentence, context, whole) {
  const inner = core(context.masked, sentence)
  const { start: wholeStart, end: wholeEnd } = coreSpan(
    context.masked,
    sentence,
    inner,
    context.tokenRanges,
  )
  const ranges = whole
    ? expandToQuote(context.masked, sentence, context.quotes, [wholeStart, wholeEnd])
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

export { GUARD_ORDER, isStopWord, scorchContext, scorchDecide, scorchLane, segmentWords }
