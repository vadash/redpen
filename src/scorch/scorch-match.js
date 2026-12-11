// @ts-strict
// Scorch matching: listed-word, lemma, and structural matches assembled
// into the per-reply context the guard verdicts decide on.

/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').ReadonlyRange} ReadonlyRange */
/** @typedef {import('../core/types.js').Piece} Piece */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('../core/types.js').MatchSource} MatchSource */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').ScorchContext} ScorchContext */
/** @typedef {import('../core/types.js').Matcher} Matcher */

import { lemmaKey, normalizeWordKey, patternKey, tropeKey, wordKey } from '../core/ignore-store.js'
import { builtinWords, escapeLiteral, regexOf, splitList, structuralPacks } from '../lists/lists.js'
import { LANES, parseMarkup } from '../core/markup.js'
import { analyzeSentences, entryLemmas } from './pos.js'
import { pieces, sentences } from '../core/text.js'
const SINGLE_WORD = /^[\p{L}\p{N}]+$/u
const LEMMA_PREFIX = /^[NV]:/u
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
    if (pattern) found.push({ pattern, source: 'regex', entry: word })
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
 * Adds `candidates` to `matches` in place, skipping spans inside a label.
 * Lemma candidates keep span precedence, because a lemma is one list entry
 * reached by inflection and a surface hit on the same span already carries
 * that entry. Other sources dedupe by span and entry, so distinct entries
 * on one span both survive. A candidate `lemma` rides along on lemma
 * matches; structural candidates carry their trope entry.
 * @param {ReadonlyArray<ReadonlyRange>} labels
 * @param {Match[]} matches
 * @param {ReadonlyArray<{ start: number, end: number, lemma?: string, entry?: string }>} candidates
 * @param {MatchSource} source
 * @returns {void}
 */
function addMatches(labels, matches, candidates, source) {
  const seenSpans = new Set(matches.map((match) => `${match.start}:${match.end}`))
  const seenEntries = new Set(
    matches
      .filter((match) => match.entry)
      .map((match) => `${match.start}:${match.end}:${match.entry}`),
  )
  for (const candidate of candidates) {
    const entry =
      candidate.entry ??
      (source === 'lemma' && candidate.lemma ? lemmaKey(candidate.lemma) : undefined)
    const spanKey = `${candidate.start}:${candidate.end}`
    const entryKey = entry ? `${spanKey}:${entry}` : spanKey
    if (insideLabel(labels, candidate.start, candidate.end)) continue
    if (source === 'lemma' ? seenSpans.has(spanKey) : seenEntries.has(entryKey)) continue
    seenSpans.add(spanKey)
    seenEntries.add(entryKey)
    matches.push({
      start: candidate.start,
      end: candidate.end,
      source,
      ...(entry ? { entry } : {}),
      ...(candidate.lemma ? { lemma: candidate.lemma } : {}),
    })
  }
}

/**
 * Whether `ignored` holds any candidate key for `match`, so a match drops
 * before decisions and guards ever see it. A bare word key also counts for
 * lemma hits on that lemma, since a settings-typed word need not know
 * which source produced the hit.
 * @param {Match} match
 * @param {string} surface
 * @param {ReadonlySet<string>} ignored
 * @returns {boolean}
 */
function matchIgnored(match, surface, ignored) {
  if (ignored.size === 0) return false
  /** @type {string[]} */
  const keys = [match.entry ?? '']
  if (match.source === 'lemma' && match.lemma) {
    const bare = match.lemma.replace(LEMMA_PREFIX, '')
    keys.push(
      match.lemma,
      wordKey(bare),
      normalizeWordKey(bare),
      wordKey(surface),
      normalizeWordKey(surface),
    )
  } else if (match.source === 'regex' && match.entry?.startsWith('pattern:')) {
    keys.push(match.entry.slice('pattern:'.length))
  } else if (match.source === 'structural' && match.entry?.startsWith('trope:')) {
    keys.push(match.entry.slice('trope:'.length))
  } else {
    keys.push(normalizeWordKey(surface))
  }
  return keys.some((key) => key !== '' && ignored.has(key))
}

/**
 * @param {string} text
 * @param {Settings} settings
 * @returns {Promise<ScorchContext | null>}
 */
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
      [...masked.matchAll(matcher.pattern)].map((match) => {
        const start = match.index
        const end = start + match[0].length
        return {
          start,
          end,
          source: matcher.source,
          entry:
            matcher.source === 'regex' && matcher.entry
              ? patternKey(matcher.entry)
              : wordKey(masked.slice(start, end)),
        }
      }),
    )
    .filter((match) => match.end > match.start && !insideLabel(labels, match.start, match.end))
  const ignored = new Set(settings.ignoredKeys ?? [])
  /** @type {Set<string>} */
  const seenEntries = new Set()
  // Ignored word/regex matches drop here, before lemma candidates dedupe by
  // span, so an ignored pattern cannot swallow an unignored lemma on its span.
  const matches = foundMatches.filter((match) => {
    const key = `${match.start}:${match.end}:${match.entry}`
    if (seenEntries.has(key)) return false
    seenEntries.add(key)
    return !matchIgnored(match, masked.slice(match.start, match.end), ignored)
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
  const { pieces: tagged, structural } = await analyzeSentences(masked, ranges, {
    packs,
    pieces: found,
  })
  if (entry.size > 0)
    addMatches(
      labels,
      matches,
      tagged.filter((piece) => entry.has(piece.lemma)),
      'lemma',
    )
  if (needStructural)
    addMatches(
      labels,
      matches,
      structural.map((span) => ({
        ...span,
        entry: span.trope ? tropeKey(span.trope) : wordKey(masked.slice(span.start, span.end)),
      })),
      'structural',
    )
  const kept = matches.filter(
    (match) => !matchIgnored(match, masked.slice(match.start, match.end), ignored),
  )
  if (kept.length === 0) return null

  return {
    masked,
    sentences: allSentences,
    labels,
    opaqueRanges: lane.opaqueRanges,
    cappedRanges: lane.cappedRanges,
    quotes: lane.quotes,
    matches: kept,
    found: tagged,
    fallback: settings.scorchFallback,
    guarded: lane.guarded,
    tokenRanges: lane.tokenRanges,
  }
}

export { scorchContext }
