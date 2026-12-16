// @ts-strict

/** @typedef {import('../core/types.js').ReadonlyRange} ReadonlyRange */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').MatchSource} MatchSource */
/** @typedef {import('../core/types.js').Matcher} Matcher */
/** @typedef {import('../core/types.js').TierInfo} TierInfo */
/** @typedef {import('../core/types.js').TierMaps} TierMaps */
/** @typedef {import('../core/types.js').PackEntry} PackEntry */

import {
  hitMatchesIgnore,
  lemmaKey,
  normalizeWordKey,
  patternKey,
  patternIgnoresSurface,
  patternIgnoreOverlaps,
  tropeKey,
  wordIgnoreOverlaps,
  wordKey,
} from '../core/ignore-store.js'
import { escapeLiteral, regexOf } from '../lists/lists.js'

const SINGLE_WORD = /^[\p{L}\p{N}]+$/u
const TYPED_LEMMA_PREFIX = /^[NV]:/iu
/**
 * End must stay before label end, so a match reaching the colon is
 * not excluded.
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
 * Regex entries keep own pattern first; plain entries share one
 * combined pattern last, so registration order decides span winner.
 * Use Unicode lookarounds, not \b: lists use straight apostrophes,
 * output uses typographic ones, punctuation-edged entries must match.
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
    const parts = plain.map((word) => escapeLiteral(word))
    found.push({
      pattern: new RegExp(`(?<![\\p{L}\\p{N}_])(?:${parts.join('|')})(?![\\p{L}\\p{N}_])`, 'giu'),
      source: 'word',
    })
  }
  return found
}

const MATCHER_CACHE_LIMIT = 64
/** @type {Map<string, Matcher[]>} */
const matcherCache = new Map()
/**
 * Matchers repeat verbatim across replies under one settings shape,
 * so compiled lists are memoized by joined entries and bounded.
 * Prior-reply detection reuses the same compiled lists.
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
 * Memoized because tier lookup classifies every entry on every reply.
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

/** @type {Record<string, TierInfo>} */
const TROPE_TIERS = {
  indictment: { tier: 'first', pack: 'legal' },
  goldfish: { tier: 'first', pack: 'body' },
  'body-state': { tier: 'first', pack: 'body' },
  snowball: { tier: 'repeat', pack: 'body' },
  'dialogue-slop': { tier: 'first', pack: 'melodrama' },
}

/**
 * Only plain single-word entries normalize by lemma; phrases and
 * regex entries keep their exact match.
 * @param {string[]} entries
 * @returns {string[]}
 */
function singleWordEntries(entries) {
  return entries.filter((entry) => !entryIsRegex(entry) && SINGLE_WORD.test(entry))
}

/**
 * Tier lookup by authored entry, registered custom first, then
 * first-hit, then repeat-gated, so a duplicated entry resolves to
 * the higher tier and pack identity follows that winner. Regex
 * entries key by exact authored string; plain entries by normalized
 * text.
 * @param {string[]} custom
 * @param {PackEntry[]} first
 * @param {PackEntry[]} repeat
 * @returns {TierMaps}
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
 * Add candidates in place, skipping spans inside a label. Lemma
 * candidates keep span precedence, because a lemma is one list entry
 * reached by inflection and a surface hit on the same span already
 * carries that entry. Other sources dedupe by span and entry, so
 * distinct entries on one span both survive.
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
 * One word or regex hit: regex entries keep their authored pattern
 * key, plain hits key by surface. Shared by current matching and
 * prior gate detection so the two cannot drift.
 * @param {number} start
 * @param {number} end
 * @param {MatchSource} source
 * @param {string | undefined} authoredEntry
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
 * Structural detector hit identified by its trope id, so ignoring it
 * does not write a global word key for a shared surface form.
 * @param {number} start
 * @param {number} end
 * @param {string} trope
 * @returns {Match}
 */
function tropeHit(start, end, trope) {
  return { start, end, source: 'structural', entry: tropeKey(trope) }
}

/**
 * @param {{ start: number, end: number, trope?: string }} span
 * @param {string} surface
 * @returns {string}
 */
function structuralEntry(span, surface) {
  return span.trope ? tropeKey(span.trope) : wordKey(surface)
}

/**
 * Match typed ignores against the hit's entry, source lemma, or normalized
 * token spans. A phrase or pattern may also overlap the hit in surrounding
 * text; authored patterns stay entry-scoped.
 * @param {Match} match
 * @param {string} surface
 * @param {ReadonlySet<string>} ignored
 * @param {ReadonlySet<string>} authoredPatterns
 * @param {{ text: string }} [context]
 * @returns {boolean}
 */
function matchIgnored(match, surface, ignored, authoredPatterns, context) {
  if (ignored.size === 0) return false
  if (
    hitMatchesIgnore(
      {
        text: surface,
        source: match.source,
        entry: match.entry,
        lemma: match.lemma,
      },
      ignored,
    )
  )
    return true
  if (
    context &&
    (wordIgnoreOverlaps(ignored, context.text, match.start, match.end) ||
      patternIgnoreOverlaps(ignored, context.text, match.start, match.end, authoredPatterns))
  )
    return true
  return patternIgnoresSurface(ignored, surface, authoredPatterns)
}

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
  tropeHit,
}
