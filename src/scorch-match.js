// @ts-strict
// Scorch matching: listed-word, lemma, and structural matches assembled
// into the per-reply context the guard verdicts decide on.

/** @typedef {import('./types.js').Range} Range */
/** @typedef {import('./types.js').ReadonlyRange} ReadonlyRange */
/** @typedef {import('./types.js').Piece} Piece */
/** @typedef {import('./types.js').Settings} Settings */
/** @typedef {import('./types.js').MatchSource} MatchSource */
/** @typedef {import('./types.js').Match} Match */
/** @typedef {import('./types.js').ScorchContext} ScorchContext */
/** @typedef {import('./types.js').Matcher} Matcher */

import { builtinWords, escapeLiteral, regexOf, splitList, structuralPacks } from './lists.js'
import { LANES, parseMarkup } from './markup.js'
import { analyzeSentences, entryLemmas } from './pos.js'
import { pieces, sentences } from './text.js'
const SINGLE_WORD = /^[\p{L}\p{N}]+$/u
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
  }).lane(LANES.scorch)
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

export { scorchContext }
