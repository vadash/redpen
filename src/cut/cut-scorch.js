// @ts-strict

// The scorch decision: per-sentence partial-versus-whole verdicts over
// the match context and guard checks below, both private in this module.
/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').ReadonlyRange} ReadonlyRange */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('../core/types.js').ScorchDecision} ScorchDecision */
/** @typedef {import('../core/types.js').ScorchWhy} ScorchWhy */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').Piece} Piece */
/** @typedef {import('../core/types.js').ScorchPiece} ScorchPiece */
/** @typedef {import('../core/types.js').Remnant} Remnant */
/** @typedef {import('../core/types.js').MatchSource} MatchSource */
/** @typedef {import('../core/types.js').Matcher} Matcher */
/**
 * @typedef {Object} PartialVerdict
 * @property {Remnant} counts Kept pieces, kept content, and removed share.
 * @property {boolean} commaTrim Whether the cut trims a comma-led clause that stays partial.
 * @property {boolean} below Whether the remnant drops below the kept-word or content-word floors.
 * @property {boolean} dangling Whether the cut strands a dangling function word.
 * @property {boolean} verbStranded Whether the cut deletes a verb between its subject and object.
 * @property {boolean} falls Quote verdict: the removed fraction, floor, or dangling check fails on the quote alone.
 * @property {boolean} remainderFails Remainder verdict: the sentence remnant after fallen quotes is no sentence at all.
 * @property {boolean} whole Sentence verdict: the removed share passes the fallback fraction (a comma-clause trim exempted), or the remnant fails a floor, dangles, or strands a verb.
 */
/**
 * @typedef {Object} ScorchContext
 * @property {string} masked
 * @property {Sentence[]} sentences
 * @property {ReadonlyArray<readonly [number, number]>} labels
 * @property {ReadonlyArray<readonly [number, number]>} opaqueRanges
 * @property {ReadonlyArray<readonly [number, number]>} cappedRanges
 * @property {ReadonlyArray<readonly [number, number]>} quotes
 * @property {Match[]} matches
 * @property {ScorchPiece[]} found
 * @property {number} fallback
 * @property {ReadonlyArray<readonly [number, number]>} guarded
 * @property {ReadonlyArray<readonly [number, number]>} tokenRanges
 */

import { core, coreSpan } from './cut-model.js'
import { lowercaseAfter, overlapsGuarded, trailingQuote } from './cut-text.js'
import {
  hitCandidateKeys,
  lemmaKey,
  normalizeWordKey,
  patternKey,
  tropeKey,
  wordKey,
} from '../core/ignore-store.js'
import {
  escapeLiteral,
  regexOf,
  splitList,
  structuralPacks,
  tieredBuiltinWords,
} from '../lists/lists.js'
import { LANES, parseMarkup } from '../core/markup.js'
import { analyzeSentences, entryLemmas } from '../scorch/pos.js'
import {
  contains,
  isStopWord,
  mergeRanges,
  pieces as textPieces,
  segmentWords,
  sentences,
  subtractRanges,
} from '../core/text.js'
const QUOTE_END_PUNCTUATION = /[.!?,…]/u

// Scorch matching: listed-word, lemma, and structural matches assembled
// into the per-reply context the guard verdicts decide on.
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

// Structural tropes by name: indictment is first-hit under legal, while
// knuckles and goldfish are repeat-gated body habits.
/** @type {Record<string, TierInfo>} */
const TROPE_TIERS = {
  indictment: { tier: 'first', pack: 'legal' },
  knuckles: { tier: 'repeat', pack: 'body' },
  goldfish: { tier: 'repeat', pack: 'body' },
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
 * @returns {{ regexByEntry: Map<string, TierInfo>, plainByNormalized: Map<string, TierInfo> }}
 */
function tierMaps(custom, first, repeat) {
  /** @type {Map<string, TierInfo>} */
  const regexByEntry = new Map()
  /** @type {Map<string, TierInfo>} */
  const plainByNormalized = new Map()
  /**
   * @param {'custom' | 'first' | 'repeat'} tier
   * @param {string} pack
   * @param {string} entry
   */
  const register = (tier, pack, entry) => {
    if (entryIsRegex(entry)) {
      if (!regexByEntry.has(entry)) regexByEntry.set(entry, { tier, pack })
    } else {
      const key = normalizeWordKey(entry)
      if (!plainByNormalized.has(key)) plainByNormalized.set(key, { tier, pack })
    }
  }
  for (const entry of custom) register('custom', 'custom', entry)
  for (const { entry, pack } of first) register('first', pack, entry)
  for (const { entry, pack } of repeat) register('repeat', pack, entry)
  return { regexByEntry, plainByNormalized }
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
 * pattern or trope key still stops every hit of that entry.
 * @param {Match} match
 * @param {string} surface
 * @param {ReadonlySet<string>} ignored
 * @returns {boolean}
 */
function matchIgnored(match, surface, ignored) {
  if (ignored.size === 0) return false
  return hitCandidateKeys({
    text: surface,
    source: match.source ?? '',
    entry: match.entry,
    lemma: match.lemma,
  }).some((key) => ignored.has(key))
}

/**
 * @typedef {{ tier: 'custom' | 'first' | 'repeat', pack: string }} TierInfo
 * @typedef {{ regexByEntry: Map<string, TierInfo>, plainByNormalized: Map<string, TierInfo>, customLemmas: Set<string>, firstLemmaPack: Map<string, string>, repeatLemmaPack: Map<string, string> }} TierLookup
 */

/**
 * Tier info for a lemma hit: custom lemmas win, then first-hit pack,
 * then repeat-gated pack.
 * @param {Match} match
 * @param {TierLookup} lookup
 * @returns {TierInfo | undefined}
 */
function lemmaTierInfo(match, lookup) {
  if (!match.lemma) return undefined
  if (lookup.customLemmas.has(match.lemma)) return { tier: 'custom', pack: 'custom' }
  const firstPack = lookup.firstLemmaPack.get(match.lemma)
  if (firstPack !== undefined) return { tier: 'first', pack: firstPack }
  const repeatPack = lookup.repeatLemmaPack.get(match.lemma)
  if (repeatPack !== undefined) return { tier: 'repeat', pack: repeatPack }
  return undefined
}

/**
 * Resolves tier, pack, and gate identity on one match in place. Identity is
 * pack plus the authored entry key the match already carries: the exact
 * regex string for regex hits, the normalized surface for plain hits, the
 * typed lemma for lemma hits, and the trope name for structural hits, so
 * variants inside one authored entry share an identity and distinct
 * entries never do. An unclassified match keeps first-hit behaviour rather
 * than being silently swallowed by the gate.
 * @param {Match} match
 * @param {string} surface
 * @param {TierLookup} lookup
 * @param {Map<string, number>} gate
 */
function annotateTier(match, surface, lookup, gate) {
  /** @type {TierInfo | undefined} */
  let info
  if (match.source === 'regex' && match.entry?.startsWith('pattern:')) {
    info = lookup.regexByEntry.get(match.entry.slice('pattern:'.length))
  } else if (match.source === 'lemma' && match.lemma) {
    info = lemmaTierInfo(match, lookup)
  } else if (match.source === 'structural' && match.entry?.startsWith('trope:')) {
    info = TROPE_TIERS[match.entry.slice('trope:'.length)]
  } else {
    info = lookup.plainByNormalized.get(normalizeWordKey(surface))
  }
  info ??= { tier: 'first', pack: '' }
  match.tier = info.tier
  match.pack = info.pack
  if (info.tier === 'repeat') {
    match.gateKey = `${info.pack}|${match.entry ?? normalizeWordKey(surface)}`
    const from = gate.get(match.gateKey)
    if (from !== undefined) match.repeatFrom = from
  }
}

/**
 * Records the first priors index carrying a repeat-gated identity.
 * @param {Map<string, number>} gate
 * @param {Match} match
 * @param {number} at
 */
function noteGateKey(gate, match, at) {
  if (match.tier !== 'repeat' || !match.gateKey || gate.has(match.gateKey)) return
  gate.set(match.gateKey, at)
}

/**
 * Gate identities from one prior reply, at priors index `at`. Detection
 * mirrors current matching minus the ignore list. Returns a fresh map so
 * callers can parse priors concurrently and merge in priors order.
 * @param {string} priorText
 * @param {Settings} settings
 * @param {Matcher[]} repeatMatchers
 * @param {TierLookup} lookup
 * @param {boolean} bodyPackOn
 * @param {number} at
 * @returns {Promise<Map<string, number>>}
 */
async function gateKeysOfPrior(priorText, settings, repeatMatchers, lookup, bodyPackOn, at) {
  /** @type {Map<string, number>} */
  const gate = new Map()
  if (typeof priorText !== 'string' || !priorText.trim()) return gate
  const lane = parseMarkup(priorText, {
    opaqueTags: settings.opaqueTags,
    scorchOpaque: settings.scorchOpaque,
  }).lane(LANES.scorch)
  const { masked, labels } = lane
  for (const matcher of repeatMatchers) {
    for (const matched of masked.matchAll(matcher.pattern)) {
      const start = matched.index
      const end = start + matched[0].length
      if (end <= start || insideLabel(labels, start, end)) continue
      const match = matcherHit(start, end, matcher.source, matcher.entry, masked.slice(start, end))
      annotateTier(match, masked.slice(start, end), lookup, gate)
      noteGateKey(gate, match, at)
    }
  }
  if (lookup.repeatLemmaPack.size === 0 && !bodyPackOn) return gate
  const found = textPieces(masked).filter((piece) => piece.word)
  if (found.length === 0) return gate
  const ranges = sentences(masked).filter((range) =>
    found.some((piece) => piece.start >= range.start && piece.start < range.end),
  )
  const { pieces: tagged, structural } = await analyzeSentences(masked, ranges, {
    packs: { legal: false, body: bodyPackOn },
    pieces: found,
  })
  /** @type {Match[]} */
  const priorHits = []
  addMatches(
    labels,
    priorHits,
    tagged.filter((piece) => lookup.repeatLemmaPack.has(piece.lemma)),
    'lemma',
  )
  addMatches(
    labels,
    priorHits,
    structural
      .filter((span) => span.trope)
      .map((span) => ({
        start: span.start,
        end: span.end,
        entry: structuralEntry(span, masked.slice(span.start, span.end)),
      })),
    'structural',
  )
  for (const match of priorHits) {
    annotateTier(match, masked.slice(match.start, match.end), lookup, gate)
    noteGateKey(gate, match, at)
  }
  return gate
}

/**
 * Entry lemmas by tier: one cached parse per entry subset, unioned for the
 * current reply's lemma candidates. Skipped only when neither the current
 * pieces nor the priors can produce a lemma hit.
 * @param {string[]} custom
 * @param {ReturnType<typeof tieredBuiltinWords>} tiers
 * @param {boolean} wantLemmas
 * @returns {Promise<{ customLemmas: Set<string>, firstLemmaPack: Map<string, string>, repeatLemmaPack: Map<string, string>, unionLemmas: Set<string> }>}
 */
async function tierLemmaSets(custom, tiers, wantLemmas) {
  /**
   * @param {string[]} entries
   * @returns {Promise<Set<string>>}
   */
  const lemmaSetOf = (entries) => {
    const singles = singleWordEntries(entries)
    return wantLemmas && singles.length > 0 ? entryLemmas(singles) : Promise.resolve(new Set())
  }
  const customLemmas = await lemmaSetOf(custom)
  /** @type {Map<string, string>} */
  const firstLemmaPack = new Map()
  const firstPacks = [...new Set(tiers.first.map(({ pack: owner }) => owner))]
  const firstPackLemmasList = await Promise.all(
    firstPacks.map((pack) =>
      lemmaSetOf(tiers.first.filter(({ pack: owner }) => owner === pack).map(({ entry }) => entry)),
    ),
  )
  // Pack order decides identity winners, so apply results in pack order.
  for (const [at, pack] of firstPacks.entries()) {
    for (const typed of firstPackLemmasList[at] ?? [])
      if (!firstLemmaPack.has(typed)) firstLemmaPack.set(typed, pack)
  }
  /** @type {Map<string, string>} */
  const repeatLemmaPack = new Map()
  const packs = [...new Set(tiers.repeat.map(({ pack: owner }) => owner))]
  const packLemmasList = await Promise.all(
    packs.map((pack) =>
      lemmaSetOf(
        tiers.repeat.filter(({ pack: owner }) => owner === pack).map(({ entry }) => entry),
      ),
    ),
  )
  // Pack order decides identity winners, so apply results in pack order.
  for (const [at, pack] of packs.entries()) {
    for (const typed of packLemmasList[at] ?? [])
      if (!repeatLemmaPack.has(typed)) repeatLemmaPack.set(typed, pack)
  }
  const unionLemmas = new Set([
    ...customLemmas,
    ...firstLemmaPack.keys(),
    ...repeatLemmaPack.keys(),
  ])
  return { customLemmas, firstLemmaPack, repeatLemmaPack, unionLemmas }
}

/**
 * Word and regex matches for the current reply, before lemma and
 * structural candidates join. Tier groups register custom, then first-hit,
 * then repeat-gated, so the higher tier wins a shared span and entry;
 * ignored and gate-closed repeat matches drop here so neither can swallow
 * an unignored lemma on its span.
 * @param {string} masked
 * @param {ReadonlyArray<ReadonlyRange>} labels
 * @param {Matcher[]} customMatchers
 * @param {Matcher[]} firstMatchers
 * @param {Matcher[]} repeatMatchers
 * @param {TierLookup} lookup
 * @param {Map<string, number>} gate
 * @param {ReadonlySet<string>} ignored
 * @returns {Match[]}
 */
function initialMatches(
  masked,
  labels,
  customMatchers,
  firstMatchers,
  repeatMatchers,
  lookup,
  gate,
  ignored,
) {
  const foundMatches = [...customMatchers, ...firstMatchers, ...repeatMatchers]
    .flatMap((matcher) =>
      [...masked.matchAll(matcher.pattern)].map((match) => {
        const start = match.index
        const end = start + match[0].length
        return matcherHit(start, end, matcher.source, matcher.entry, masked.slice(start, end))
      }),
    )
    .filter((match) => match.end > match.start && !insideLabel(labels, match.start, match.end))
  /** @type {Set<string>} */
  const seenEntries = new Set()
  const matches = foundMatches.filter((match) => {
    const key = `${match.start}:${match.end}:${match.entry}`
    if (seenEntries.has(key)) return false
    seenEntries.add(key)
    return !matchIgnored(match, masked.slice(match.start, match.end), ignored)
  })
  for (const match of matches)
    annotateTier(match, masked.slice(match.start, match.end), lookup, gate)
  return matches.filter(
    (match) => match.tier !== 'repeat' || (match.gateKey !== undefined && gate.has(match.gateKey)),
  )
}
/**
 * Repeat-gate identities found in prior replies, mapped to the first priors
 * index carrying each identity. Detection mirrors current hit detection for
 * word, regex, lemma, and structural entries, minus the ignore list: an
 * ignored entry still counts textually in priors. Ordinary-language packs
 * (`body`, `melodrama`) need two distinct priors carrying the identity: one
 * prior in a five-reply window is normal blocking or stock phrasing, not
 * yet the habit; quips formulas and erotica vocabulary keep the one-prior
 * gate.
 * @param {string[]} priors
 * @param {Settings} settings
 * @param {Matcher[]} repeatMatchers
 * @param {TierLookup} lookup
 * @param {boolean} bodyPackOn
 * @returns {Promise<Map<string, number>>}
 */
async function repeatGateKeys(priors, settings, repeatMatchers, lookup, bodyPackOn) {
  /** @type {Map<string, number>} */
  const gate = new Map()
  if (repeatMatchers.length === 0 && lookup.repeatLemmaPack.size === 0 && !bodyPackOn) return gate
  // Priors parse concurrently; identities merge in priors order so each
  // key keeps its first index, exactly as sequential reading did.
  const perPrior = await Promise.all(
    priors.map((priorText, at) =>
      gateKeysOfPrior(priorText, settings, repeatMatchers, lookup, bodyPackOn, at),
    ),
  )
  /** @type {Map<string, number>} */
  const counts = new Map()
  for (const local of perPrior)
    for (const key of local.keys()) counts.set(key, (counts.get(key) ?? 0) + 1)
  for (const [at, local] of perPrior.entries())
    for (const key of local.keys()) {
      const need = key.startsWith('body|') || key.startsWith('melodrama|') ? 2 : 1
      if ((counts.get(key) ?? 0) >= need && !gate.has(key)) gate.set(key, at)
    }
  return gate
}

/**
 * Parse only sentences that can decide: wordless sentences carry no tags,
 * lemmas, or structural spans, and with no lemma/structural matches in
 * play only sentences holding a regex match decide at all.
 * @param {Sentence[]} allSentences
 * @param {Piece[]} found
 * @param {ReadonlySet<string>} unionLemmas
 * @param {boolean} needStructural
 * @param {Match[]} matches
 * @returns {Sentence[]}
 */
function decidingRanges(allSentences, found, unionLemmas, needStructural, matches) {
  return allSentences.filter((range) => {
    if (!found.some((piece) => piece.start >= range.start && piece.start < range.end)) return false
    if (unionLemmas.size === 0 && !needStructural)
      return matches.some((match) => match.start < range.end && range.start < match.end)
    return true
  })
}

/**
 * Lemma and structural candidates join the word/regex matches in place.
 * @param {ReadonlyArray<ReadonlyRange>} labels
 * @param {Match[]} matches
 * @param {ReadonlyArray<{ start: number, end: number, lemma: string }>} tagged
 * @param {ReadonlyArray<{ start: number, end: number, trope?: string }>} structural
 * @param {string} masked
 * @param {ReadonlySet<string>} unionLemmas
 * @param {boolean} needStructural
 * @returns {void}
 */
function addCandidateMatches(
  labels,
  matches,
  tagged,
  structural,
  masked,
  unionLemmas,
  needStructural,
) {
  if (unionLemmas.size > 0)
    addMatches(
      labels,
      matches,
      tagged.filter((piece) => unionLemmas.has(piece.lemma)),
      'lemma',
    )
  if (needStructural)
    addMatches(
      labels,
      matches,
      structural.map((span) => ({
        ...span,
        entry: structuralEntry(span, masked.slice(span.start, span.end)),
      })),
      'structural',
    )
}

/**
 * @param {string} text
 * @param {Settings} settings
 * @param {string[]} [priors] Previous replies' texts, source-selected and windowed by the caller; absent means repeat-gated entries never fire.
 * @returns {Promise<ScorchContext | null>}
 */
async function scorchContext(text, settings, priors = []) {
  const custom = splitList(settings.customWords)
  const tiers = tieredBuiltinWords(settings)
  const firstWords = tiers.first.map(({ entry }) => entry)
  const repeatWords = tiers.repeat.map(({ entry }) => entry)
  const packs = structuralPacks(settings)
  const needStructural = packs.legal || packs.body
  if (custom.length === 0 && firstWords.length === 0 && repeatWords.length === 0 && !needStructural)
    return null
  const customMatchers = matchersFor(custom)
  const firstMatchers = matchersFor(firstWords)
  const repeatMatchers = matchersFor(repeatWords)
  const maps = tierMaps(custom, tiers.first, tiers.repeat)

  const lane = parseMarkup(text, {
    opaqueTags: settings.opaqueTags,
    scorchOpaque: settings.scorchOpaque,
  }).lane(LANES.scorch)
  const { masked, labels } = lane
  const found = textPieces(masked).filter((piece) => piece.word)
  const wantLemmas = found.length > 0 || priors.length > 0
  const { customLemmas, firstLemmaPack, repeatLemmaPack, unionLemmas } = await tierLemmaSets(
    custom,
    tiers,
    wantLemmas,
  )
  /** @type {TierLookup} */
  const lookup = { ...maps, customLemmas, firstLemmaPack, repeatLemmaPack }
  // Gate computation runs before hit matching on the current reply and
  // reuses the compiled repeat matchers.
  const gate =
    priors.length > 0
      ? await repeatGateKeys(priors, settings, repeatMatchers, lookup, packs.body)
      : new Map()
  /**
   * @param {Match} match
   * @returns {boolean}
   */
  const gateOpen = (match) =>
    match.tier !== 'repeat' || (match.gateKey !== undefined && gate.has(match.gateKey))

  const ignored = new Set(settings.ignoredKeys ?? [])
  const matches = initialMatches(
    masked,
    labels,
    customMatchers,
    firstMatchers,
    repeatMatchers,
    lookup,
    gate,
    ignored,
  )
  // Structural trope patterns are built-ins like WORD_PATTERNS, so they
  // follow the structural pack settings; the piece tags guard every partial cut below.
  // Lemmas, structural spans, and tags share one compromise parse per
  // sentence through the sentence cache.
  if (unionLemmas.size === 0 && !needStructural && matches.length === 0) return null
  const allSentences = sentences(masked)
  const ranges = decidingRanges(allSentences, found, unionLemmas, needStructural, matches)
  const { pieces: tagged, structural } = await analyzeSentences(masked, ranges, {
    packs,
    pieces: found,
  })
  addCandidateMatches(labels, matches, tagged, structural, masked, unionLemmas, needStructural)
  for (const match of matches)
    annotateTier(match, masked.slice(match.start, match.end), lookup, gate)
  const kept = matches.filter(
    (match) =>
      gateOpen(match) && !matchIgnored(match, masked.slice(match.start, match.end), ignored),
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

// Partial-cut viability guards: whether deleting the matched words
// leaves a readable remnant (floors, dangling function words, stranded
// copula/subject/verb, comma-clause trim) or promotes to a whole cut.
const MIN_WORDS_KEPT = 3
const MIN_CONTENT_WORDS_KEPT = 2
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
  const fraction = segments.length > 0 ? removedSet.size / segments.length : 0
  return {
    removedPieces,
    keptPieces: inside.length - removedPieces,
    keptContent: segments.filter((segment) => !removedSet.has(segment) && !isStopWord(segment.text))
      .length,
    fraction,
    fractionHit: segments.length > 0 && fraction >= context.fallback,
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
/**
 * Guard values stored on a decision: the removed share and kept counts
 * from its verdict, filled whenever counts exist even when no guard
 * fired, because rendering decides from guard names.
 * @param {Remnant} counts
 * @returns {{ fraction: number, keptPieces: number, keptContent: number }}
 */
function guardValues(counts) {
  return {
    fraction: counts.fraction,
    keptPieces: counts.keptPieces,
    keptContent: counts.keptContent,
  }
}
/**
 * Stored guard values for one merged range: the first contributing
 * decision carrying counts, so the triple stays in one verdict scope
 * instead of mixing scopes that cannot combine.
 * @param {ScorchDecision[]} contributors
 * @returns {{ fraction?: number, keptPieces?: number, keptContent?: number }}
 */
function guardValuesFrom(contributors) {
  const counted = contributors.find((entry) => entry.fraction !== undefined)
  if (
    !counted ||
    counted.fraction === undefined ||
    counted.keptPieces === undefined ||
    counted.keptContent === undefined
  )
    return {}
  return {
    fraction: counted.fraction,
    keptPieces: counted.keptPieces,
    keptContent: counted.keptContent,
  }
}

/**
 * Whether [start, end) lies wholly inside one of `ranges`.
 * @param {ReadonlyArray<ReadonlyRange>} ranges
 * @param {number} start
 * @param {number} end
 * @returns {boolean}
 */
function insideRanges(ranges, start, end) {
  return ranges.some(([rangeStart, rangeEnd]) => contains(start, end, rangeStart, rangeEnd))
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
 * Whether `ranges` would remove every word piece inside some opaque
 * element (an emptied SMS `<div>` bubble, a gutted tracker block). Such
 * a decision is skipped whole: cleanup prunes only empty `div`s, and a
 * styled div bubble may be intentional, so deleting the last words
 * would leave a husk. Decisions from different sentences are guarded
 * again in `plan`, where all planned ranges are known.
 * @param {ScorchContext} context
 * @param {ReadonlyArray<ReadonlyRange>} ranges
 * @returns {boolean}
 */
function emptiesOpaque(context, ranges) {
  return context.opaqueRanges.some(([start, end]) => {
    const pieces = piecesIn(context, start, end)
    return (
      pieces.length > 0 &&
      pieces.every((piece) =>
        ranges.some(([rangeStart, rangeEnd]) => piece.start >= rangeStart && piece.end <= rangeEnd),
      )
    )
  })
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
 * Quotes inside `sentence` that fall on their own words, and the matches
 * outside them. The segmenter does not split a period inside a quote
 * before a lowercase attribution (`"That is illegal." she said`), so the
 * mixed sentence would score the quote's matches against the
 * attribution's words and leave a partial quote behind. A falling quote
 * is removed whole; the attribution stays for capitalisation. A quote
 * covering the sentence keeps the sentence-wide decision. A second
 * quote (`"that's illegal."` after the attribution) or a trailing quote
 * is judged on its own words too; a word-final quote mid-sentence with
 * no fallen quote yet keeps the sentence-wide decision.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @returns {{ fallen: Range[], outside: Match[] }}
 */
function fallenQuotes(sentence, context, inSentence) {
  /** @type {Range[]} */
  const fallen = []
  /** @type {Match[]} */
  let outside = inSentence
  for (const [quoteStart, quoteEnd] of context.quotes) {
    if (quoteStart < sentence.start || quoteEnd > sentence.end) continue
    if (fallen.some(([start, end]) => quoteStart >= start && quoteEnd <= end)) continue
    const attribution = lowercaseAfter(context.masked, quoteEnd, { spaced: true })
    const firstPass =
      quoteEnd < sentence.end &&
      quoteEndsPunctuation(context.masked, quoteStart, quoteEnd) &&
      attribution >= 0 &&
      attribution < sentence.end
    if (!firstPass && fallen.length === 0 && quoteEnd < sentence.end) continue
    const expanded = fallenQuoteRange(context, quoteStart, quoteEnd, outside)
    if (!expanded) continue
    fallen.push(...expanded)
    outside = outside.filter((match) => !(match.start >= quoteStart && match.end <= quoteEnd))
  }
  return { fallen, outside }
}

/**
 * Guards that made one fallen quote fall: only the removed share,
 * floors, and dangling checks apply to a quote on its own words. The
 * verb and comma-trim checks do not apply to this scope.
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @param {Range} range
 * @returns {{ guards: string[], counts: Remnant }}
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
  return { guards: guardsOf(picked), counts: verdict.counts }
}

/**
 * Decisions for a sentence whose quote falls on its own words: each
 * fallen quote goes whole under its own guards, matches outside it
 * stay one partial decision with no guards, and a label overlapped by
 * a quote goes with it. A quote covering the sentence end, or the
 * sentence's only fallen quote when it trails the sentence, is judged
 * on its own words too, and what remains must still pass the
 * kept-word, content-word, and dangling floors, or the whole sentence
 * goes instead of a fragment. Splitting keeps a quote's guards and
 * whole verdict off the surviving partial cuts.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} inSentence
 * @returns {ScorchDecision[] | null}
 */
function fallenQuoteDecision(sentence, context, inSentence) {
  const { fallen, outside } = fallenQuotes(sentence, context, inSentence)
  if (fallen.length === 0) return null
  /** @type {Match[]} */
  const removedMatches = [...fallen.map(([start, end]) => ({ start, end })), ...outside]
  const remainder = partialVerdict(sentence, context, removedMatches)
  // The remainder carries only its floors; see `fallenQuoteGuards` for
  // the quote-scope checks. Stored guard values use the remainder counts
  // because the whole-sentence cut spans that scope.
  const quoteResults = fallen.map((range) => fallenQuoteGuards(context, inSentence, range))
  const quoteGuards = quoteResults.map((result) => result.guards)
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
      return [{ whole: true, ranges, matches, guards, ...guardValues(remainder.counts) }]
    }
  }
  const keptLabels = context.labels.filter(
    ([labelStart, labelEnd]) =>
      fallen.every(([start, end]) => labelEnd <= start || labelStart >= end) ||
      insideRanges(context.opaqueRanges, labelStart, labelEnd),
  )
  const cutLabels = mergeRanges([...keptLabels, ...context.guarded, ...context.tokenRanges])
  const decisions = fallen.map(([start, end], index) => ({
    whole: true,
    ranges: subtractRanges([/** @type {Range} */ ([start, end])], cutLabels),
    matches: inSentence.filter((match) => match.start >= start && match.end <= end),
    guards: /** @type {string[]} */ (quoteGuards[index]),
    ...guardValues(/** @type {{ counts: Remnant }} */ (quoteResults[index]).counts),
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
      ...guardValues(partialVerdict(sentence, context, outside).counts),
    })
  }
  return decisions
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
  if (fallenDecision) {
    const decisions = Array.isArray(fallenDecision) ? fallenDecision : [fallenDecision]
    const ranges = decisions.flatMap((decision) => decision.ranges)
    return emptiesOpaque(context, ranges) ? null : fallenDecision
  }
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
  // A partial match can run across blanked tag bytes (`[^.!?\n]*` over a
  // masked tag); subtract token ranges so spans and `why` never record
  // tag text the output keeps.
  const ranges = effectiveWhole
    ? wholeCutRanges(context, wholeRanges, wholeStart, wholeEnd)
    : subtractRanges(
        mergeRanges(inSentence.map((match) => /** @type {Range} */ ([match.start, match.end]))),
        context.tokenRanges,
      )
  if (emptiesOpaque(context, ranges)) return null
  return {
    whole: effectiveWhole,
    ranges,
    matches: inSentence,
    guards: guardNames(verdict, cappedWhole),
    ...guardValues(verdict.counts),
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

/**
 * Whether every piece lies wholly inside some range.
 * @param {ReadonlyArray<ReadonlyRange>} ranges
 * @param {ReadonlyArray<{ start: number, end: number }>} pieces
 * @returns {boolean}
 */
function coversAll(ranges, pieces) {
  return pieces.every((piece) =>
    ranges.some(([start, end]) => piece.start >= start && piece.end <= end),
  )
}

/**
 * Why payload for one merged scorch range: matches overlapping it dedupe by span and entry (first registration wins), read in span order, and guards union in report order.
 * @param {ScorchDecision[]} planned
 * @param {string} text
 * @param {number} start
 * @param {number} end
 * @param {((start: number, end: number) => string)} [surface] Hit-text slicer in original coordinates; the lane text can differ in casing after a head cut.
 * @returns {ScorchWhy}
 */
function whyFor(planned, text, start, end, surface = (from, to) => text.slice(from, to)) {
  const contributors = planned.filter((entry) =>
    entry.ranges.some(([rangeStart, rangeEnd]) => rangeStart < end && start < rangeEnd),
  )
  /** @type {Match[]} */
  const inside = []
  /** @type {Set<string>} */
  const seen = new Set()
  for (const entry of contributors) {
    for (const match of entry.matches) {
      if (match.end <= start || match.start >= end) continue
      const key = `${match.start}:${match.end}:${match.entry ?? ''}`
      if (seen.has(key)) continue
      seen.add(key)
      inside.push(match)
    }
  }
  inside.sort((a, b) => a.start - b.start || a.end - b.end)
  const picked = new Set(contributors.flatMap((entry) => entry.guards))
  return {
    hits: inside.map((match) => ({
      text: surface(match.start, match.end),
      source: match.source ?? 'word',
      ...(match.entry ? { entry: match.entry } : {}),
      ...(match.lemma ? { lemma: match.lemma } : {}),
      ...(match.pack ? { pack: match.pack } : {}),
      ...(match.repeatFrom !== undefined ? { repeatFrom: match.repeatFrom } : {}),
    })),
    verdict: contributors.some((entry) => entry.whole) ? 'whole' : 'partial',
    guards: guardsOf(picked),
    ...guardValuesFrom(contributors),
  }
}

/**
 * Scorch decisions for a context in sentence order, minus empty and
 * guarded-crossing entries.
 * @param {ScorchContext} context
 * @returns {ScorchDecision[]}
 */
function scorchPlanned(context) {
  /** @type {ScorchDecision[]} */
  const planned = []
  for (const sentence of context.sentences) {
    const decided = scorchDecide(sentence, context)
    if (!decided) continue
    for (const entry of Array.isArray(decided) ? decided : [decided]) {
      if (entry.ranges.length === 0 || overlapsGuarded(entry.ranges, context.guarded)) continue
      planned.push(entry)
    }
  }
  return planned
}

/**
 * Scorch ranges and why payloads for `text`, aligned by index and kept
 * apart from removal so both lanes apply in one owned sequence.
 * @param {string} text
 * @param {Settings} settings
 * @param {((start: number, end: number) => string)} [surface] Slices lane-text ranges in original coordinates; defaults to the lane text itself.
 * @param {string[]} [priors] Previous replies' texts for the repeat gate; absent means repeat-gated entries never fire.
 * @returns {Promise<{ ranges: Range[], whys: ScorchWhy[] }>}
 */
async function plan(text, settings, surface, priors) {
  const context = await scorchContext(text, settings, priors)
  if (!context) return { ranges: [], whys: [] }
  const planned = scorchPlanned(context)

  // Keep the last sentence when removal would take every word, so redpen never reverts the whole reply.
  let ranges = mergeRanges(planned.flatMap((entry) => entry.ranges))
  // `emptiesOpaque` sees one decision at a time, so two condemned sentences
  // inside one opaque element can jointly empty it. Mirror the whole-reply
  // guard per opaque element: clear the last overlapping decision until a
  // word survives inside each element.
  for (const [opaqueStart, opaqueEnd] of context.opaqueRanges) {
    const inside = context.found.filter(
      (piece) => piece.start >= opaqueStart && piece.end <= opaqueEnd,
    )
    while (inside.length > 0 && coversAll(ranges, inside)) {
      const last = [...planned]
        .reverse()
        .find((entry) =>
          entry.ranges.some(([start, end]) => start < opaqueEnd && opaqueStart < end),
        )
      if (!last) break
      last.ranges = []
      ranges = mergeRanges(planned.flatMap((entry) => entry.ranges))
    }
  }
  const covered = coversAll(ranges, context.found)
  if (covered) {
    const last = [...planned].reverse().find((entry) => entry.whole && entry.ranges.length > 0)
    if (last) last.ranges = []
    ranges = mergeRanges(planned.flatMap((entry) => entry.ranges))
  }
  if (ranges.length === 0) return { ranges: [], whys: [] }
  return { ranges, whys: ranges.map(([start, end]) => whyFor(planned, text, start, end, surface)) }
}

export { MIN_WORDS_KEPT, plan }
