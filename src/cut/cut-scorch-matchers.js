// @ts-strict

/** @typedef {import('../core/types.js').ReadonlyRange} ReadonlyRange */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').MatchSource} MatchSource */
/** @typedef {import('../core/types.js').Matcher} Matcher */

import {
  hitCandidateKeys,
  lemmaKey,
  normalizeWordKey,
  patternKey,
  patternIgnoresSurface,
  tropeKey,
  wordKey,
} from '../core/ignore-store.js'
import { escapeLiteral, regexOf } from '../lists/lists.js'

const SINGLE_WORD = /^[\p{L}\p{N}]+$/u
const TYPED_LEMMA_PREFIX = /^[NV]:/iu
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

// Matchers repeat verbatim across replies under one settings shape, so the
// compiled lists are memoized by their joined entries and bounded like the
// entry-lemma cache. Prior-reply detection reuses the same compiled lists.
const MATCHER_CACHE_LIMIT = 64
/** @type {Map<string, Matcher[]>} */
const matcherCache = new Map()
/**
 * @param {string[]} words
 * @returns {Matcher[]}
 */
function matchersFor(words) {
  const key = words.join('\n')
  const cached = matcherCache.get(key)
  if (cached) return cached
  const built = matchers(words)
  if (matcherCache.size >= MATCHER_CACHE_LIMIT) {
    const oldest = matcherCache.keys().next().value
    if (oldest !== undefined) matcherCache.delete(oldest)
  }
  matcherCache.set(key, built)
  return built
}

/** @type {Map<string, boolean>} */
const entryRegexCache = new Map()
/**
 * Whether an entry is a `/.../flags` regex, memoized because tier lookup
 * classifies every entry on every reply.
 * @param {string} entry
 * @returns {boolean}
 */
function entryIsRegex(entry) {
  const cached = entryRegexCache.get(entry)
  if (cached !== undefined) return cached
  const found = regexOf(entry) !== null
  if (entryRegexCache.size >= 4096) entryRegexCache.clear()
  entryRegexCache.set(entry, found)
  return found
}

// Structural tropes by name: both structural tropes are first-hit.
/** @type {Record<string, TierInfo>} */
const TROPE_TIERS = {
  indictment: { tier: 'first', pack: 'legal' },
  goldfish: { tier: 'first', pack: 'body' },
}

/**
 * Plain single-word entries that normalize by lemma; phrases and regex
 * entries keep their exact match.
 * @param {string[]} entries
 * @returns {string[]}
 */
function singleWordEntries(entries) {
  return entries.filter((entry) => !entryIsRegex(entry) && SINGLE_WORD.test(entry))
}

/**
 * Tier lookup by authored entry, registered custom first, then first-hit,
 * then repeat-gated, so a duplicated entry string resolves to the higher
 * tier and pack identity follows that winner. Regex entries key by the
 * exact authored string; plain entries by normalized text.
 * @param {string[]} custom
 * @param {Array<{ entry: string, pack: string }>} first
 * @param {Array<{ entry: string, pack: string }>} repeat
 * @returns {{ regexByEntry: Map<string, TierInfo>, plainByNormalized: Map<string, TierInfo>, authoredPatterns: Set<string> }}
 */
function tierMaps(custom, first, repeat) {
  /** @type {Map<string, TierInfo>} */
  const regexByEntry = new Map()
  /** @type {Map<string, TierInfo>} */
  const plainByNormalized = new Map()
  /** @type {Set<string>} */
  const authoredPatterns = new Set()
  /**
   * @param {'custom' | 'first' | 'repeat'} tier
   * @param {string} pack
   * @param {string} entry
   */
  const register = (tier, pack, entry) => {
    if (entryIsRegex(entry)) {
      authoredPatterns.add(patternKey(entry))
      if (!regexByEntry.has(entry)) regexByEntry.set(entry, { tier, pack })
    } else {
      const key = normalizeWordKey(entry)
      if (!plainByNormalized.has(key)) plainByNormalized.set(key, { tier, pack })
    }
  }
  for (const entry of custom) register('custom', 'custom', entry)
  for (const { entry, pack } of first) register('first', pack, entry)
  for (const { entry, pack } of repeat) register('repeat', pack, entry)
  return { regexByEntry, plainByNormalized, authoredPatterns }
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
 * One word or regex hit: regex entries keep their authored pattern key,
 * plain hits key by surface. Shared by current matching and prior gate
 * detection so the two cannot drift.
 * @param {number} start
 * @param {number} end
 * @param {MatchSource} source
 * @param {string | undefined} authoredEntry Exact regex entry as written; present on regex matchers.
 * @param {string} surface
 * @returns {Match}
 */
function matcherHit(start, end, source, authoredEntry, surface) {
  return {
    start,
    end,
    source,
    entry: source === 'regex' && authoredEntry ? patternKey(authoredEntry) : wordKey(surface),
  }
}

/**
 * Entry key for one structural span: the trope key when the span names a
 * trope, the surface word key otherwise. Shared by current matching and
 * prior gate detection.
 * @param {{ start: number, end: number, trope?: string }} span
 * @param {string} surface
 * @returns {string}
 */
function structuralEntry(span, surface) {
  return span.trope ? tropeKey(span.trope) : wordKey(surface)
}

/**
 * Whether `ignored` holds any candidate key for `match`, so a match drops
 * before decisions and guards ever see it. Candidate keys come from
 * `hitCandidateKeys` — the same set recut selection uses — so a
 * settings-typed word or phrase (`word:<surface>`) stops a hit whatever
 * its source: word, lemma, regex surface, or structural surface. A
 * pattern or trope key still stops every hit of that entry. A
 * user-typed `pattern:` key that names no authored entry stops any hit
 * whose surface its regex matches; authored pattern keys stay
 * entry-scoped, so they do not drop same-span hits of other sources.
 * @param {Match} match
 * @param {string} surface
 * @param {ReadonlySet<string>} ignored
 * @param {ReadonlySet<string>} authoredPatterns Authored `pattern:` keys, excluded from surface matching.
 * @returns {boolean}
 */
function matchIgnored(match, surface, ignored, authoredPatterns) {
  if (ignored.size === 0) return false
  return (
    hitCandidateKeys({
      text: surface,
      source: match.source ?? '',
      entry: match.entry,
      lemma: match.lemma,
    }).some((key) => ignored.has(key)) || patternIgnoresSurface(ignored, surface, authoredPatterns)
  )
}

/**
 * @typedef {{ tier: 'custom' | 'first' | 'repeat', pack: string }} TierInfo
 */

export {
  TYPED_LEMMA_PREFIX,
  TROPE_TIERS,
  addMatches,
  insideLabel,
  matchIgnored,
  matcherHit,
  matchersFor,
  singleWordEntries,
  structuralEntry,
  tierMaps,
}
