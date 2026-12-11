// @ts-strict

/** @typedef {import('../core/types.js').ReadonlyRange} ReadonlyRange */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').Piece} Piece */
/** @typedef {import('../core/types.js').MatchSource} MatchSource */
/** @typedef {import('../core/types.js').Matcher} Matcher */
/** @typedef {import('../core/types.js').ScorchContext} ScorchContext */
/** @typedef {import('../core/types.js').UdToken} UdToken */
/** @typedef {import('../core/types.js').UdParse} UdParse */

import {
  hitCandidateKeys,
  lemmaKey,
  normalizeWordKey,
  patternKey,
  patternIgnoresSurface,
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
import { pieces as textPieces, sentences } from '../core/text.js'

const QUOTE_END_PUNCTUATION = /[.!?,…]/u

// Scorch matching: listed-word, lemma, and structural matches assembled
// into the per-reply context the guard verdicts decide on.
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
 * @typedef {{ regexByEntry: Map<string, TierInfo>, plainByNormalized: Map<string, TierInfo>, authoredPatterns: Set<string>, customLemmas: Set<string>, firstLemmaPack: Map<string, string>, repeatLemmaPack: Map<string, string> }} TierLookup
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
 * Bare word behind a typed lemma (`V:file` → `file`).
 * @param {string} typed
 * @returns {string}
 */
function bareLemmaOf(typed) {
  return typed.replace(TYPED_LEMMA_PREFIX, '')
}

/** Empty gate for annotation passes that resolve repeatFrom later. */
const NO_GATE = new Map()

/**
 * Resolves tier, pack, and gate identity on one match in place. Identity is
 * pack plus the authored entry key the match already carries: the exact
 * regex string for regex hits, the normalized surface for plain word hits,
 * the bare lemma word for lemma hits (so a word hit and a lemma hit on
 * one single-word entry share an identity), and the trope name for
 * structural hits, so variants inside one authored entry share an
 * identity and distinct entries never do. An unclassified match keeps
 * first-hit behaviour rather than being silently swallowed by the gate.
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
    match.gateKey =
      match.source === 'lemma' && match.lemma
        ? `${info.pack}|word:${bareLemmaOf(match.lemma)}`
        : `${info.pack}|${match.entry ?? normalizeWordKey(surface)}`
    const from = gate.get(match.gateKey)
    if (from !== undefined) match.repeatFrom = from
  }
}

/**
 * Records the first priors index carrying a repeat-gated identity.
 * Lemma hits also register their surface form, so a prior inflection
 * opens the gate for a current word hit on the authored surface (and
 * the reverse through the caller's alias set). When `needed` is given,
 * only identities the current reply actually hit are recorded.
 * @param {Map<string, number>} gate
 * @param {Match} match
 * @param {number} at
 * @param {string} [surface]
 * @param {ReadonlySet<string>} [needed]
 */
function noteGateKey(gate, match, at, surface, needed) {
  if (match.tier !== 'repeat' || !match.gateKey) return
  if ((!needed || needed.has(match.gateKey)) && !gate.has(match.gateKey))
    gate.set(match.gateKey, at)
  if (match.source !== 'lemma' || !surface) return
  const alias = `${match.pack}|word:${normalizeWordKey(surface)}`
  if ((!needed || needed.has(alias)) && !gate.has(alias)) gate.set(alias, at)
}

/**
 * Gate identities from one prior reply, at priors index `at`, restricted
 * to `needed`: the repeat identities the current reply hit. Detection
 * mirrors current matching minus the ignore list, minus structural spans:
 * every trope in `TROPE_TIERS` is first-hit, so a structural hit could
 * never open the repeat gate. Regex matchers outside `needed` and lemma
 * parses with no needed lemma never run. Returns a fresh map so callers
 * can parse priors concurrently and merge in priors order.
 * @param {string} priorText
 * @param {Settings} settings
 * @param {Matcher[]} repeatMatchers
 * @param {TierLookup} lookup
 * @param {number} at
 * @param {ReadonlySet<string>} needed
 * @returns {Promise<Map<string, number>>}
 */
async function gateKeysOfPrior(priorText, settings, repeatMatchers, lookup, at, needed) {
  /** @type {Map<string, number>} */
  const gate = new Map()
  if (typeof priorText !== 'string' || !priorText.trim()) return gate
  const lane = parseMarkup(priorText, {
    opaqueTags: settings.opaqueTags,
    scorchOpaque: settings.scorchOpaque,
  }).lane(LANES.scorch)
  const { masked, labels } = lane
  const active = repeatMatchers.filter((matcher) => {
    if (matcher.source !== 'regex' || !matcher.entry) return true
    const info = lookup.regexByEntry.get(matcher.entry)
    return info !== undefined && needed.has(`${info.pack}|${patternKey(matcher.entry)}`)
  })
  for (const matcher of active) {
    for (const matched of masked.matchAll(matcher.pattern)) {
      const start = matched.index
      const end = start + matched[0].length
      if (end <= start || insideLabel(labels, start, end)) continue
      const match = matcherHit(start, end, matcher.source, matcher.entry, masked.slice(start, end))
      annotateTier(match, masked.slice(start, end), lookup, gate)
      noteGateKey(gate, match, at, masked.slice(start, end), needed)
    }
  }
  if (lookup.repeatLemmaPack.size === 0) return gate
  /** @type {Set<string>} */
  const neededLemmas = new Set(
    [...lookup.repeatLemmaPack]
      .filter(([lemma, pack]) => needed.has(`${pack}|word:${bareLemmaOf(lemma)}`))
      .map(([lemma]) => lemma),
  )
  if (neededLemmas.size === 0) return gate
  const found = textPieces(masked).filter((piece) => piece.word)
  if (found.length === 0) return gate
  const ranges = sentences(masked).filter((range) =>
    found.some((piece) => piece.start >= range.start && piece.start < range.end),
  )
  const { pieces: tagged } = await analyzeSentences(masked, ranges, {
    structural: false,
    pieces: found,
  })
  /** @type {Match[]} */
  const priorHits = []
  addMatches(
    labels,
    priorHits,
    tagged.filter((piece) => neededLemmas.has(piece.lemma)),
    'lemma',
  )
  for (const match of priorHits) {
    annotateTier(match, masked.slice(match.start, match.end), lookup, gate)
    noteGateKey(gate, match, at, masked.slice(match.start, match.end), needed)
  }
  return gate
}

/**
 * Entry lemmas by tier: one cached parse per entry subset, unioned for the
 * current reply's lemma candidates. Skipped only when the current
 * reply holds no word pieces.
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
  /**
   * Lemma → owning pack for one tier. Pack order decides identity
   * winners, so per-pack results apply in pack order.
   * @param {ReturnType<typeof tieredBuiltinWords>['first']} tiered
   * @returns {Promise<Map<string, string>>}
   */
  const packLemmaMap = async (tiered) => {
    /** @type {Map<string, string>} */
    const byLemma = new Map()
    const packs = [...new Set(tiered.map(({ pack: owner }) => owner))]
    const perPack = await Promise.all(
      packs.map((pack) =>
        lemmaSetOf(tiered.filter(({ pack: owner }) => owner === pack).map(({ entry }) => entry)),
      ),
    )
    for (const [at, pack] of packs.entries()) {
      for (const typed of perPack[at] ?? []) if (!byLemma.has(typed)) byLemma.set(typed, pack)
    }
    return byLemma
  }
  const firstLemmaPack = await packLemmaMap(tiers.first)
  const repeatLemmaPack = await packLemmaMap(tiers.repeat)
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
 * ignored matches drop here so they cannot swallow an unignored lemma on
 * their span. Repeat-gated matches keep their gate identity but stay
 * unfiltered: the gate is resolved later, once the current reply's own
 * repeat identities are known.
 * @param {string} masked
 * @param {ReadonlyArray<ReadonlyRange>} labels
 * @param {Matcher[]} customMatchers
 * @param {Matcher[]} firstMatchers
 * @param {Matcher[]} repeatMatchers
 * @param {TierLookup} lookup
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
    return !matchIgnored(
      match,
      masked.slice(match.start, match.end),
      ignored,
      lookup.authoredPatterns,
    )
  })
  for (const match of matches)
    annotateTier(match, masked.slice(match.start, match.end), lookup, NO_GATE)
  return matches
}
/**
 * Repeat-gate identities found in prior replies, restricted to `needed`
 * (the repeat identities the current reply hit), mapped to the first
 * priors index carrying each identity. Detection mirrors current hit
 * detection for word, regex, and lemma entries, minus the ignore list:
 * an ignored entry still counts textually in priors. Structural tropes
 * never gate (all are first-hit in `TROPE_TIERS`). One prior carrying
 * the identity opens the gate for every pack.
 * @param {string[]} priors
 * @param {Settings} settings
 * @param {Matcher[]} repeatMatchers
 * @param {TierLookup} lookup
 * @param {ReadonlySet<string>} needed
 * @returns {Promise<Map<string, number>>}
 */
async function repeatGateKeys(priors, settings, repeatMatchers, lookup, needed) {
  /** @type {Map<string, number>} */
  const gate = new Map()
  if (needed.size === 0) return gate
  if (repeatMatchers.length === 0 && lookup.repeatLemmaPack.size === 0) return gate
  // Priors parse concurrently; identities merge in priors order so each
  // key keeps its first index, exactly as sequential reading did.
  const perPrior = await Promise.all(
    priors.map((priorText, at) =>
      gateKeysOfPrior(priorText, settings, repeatMatchers, lookup, at, needed),
    ),
  )
  for (const [at, local] of perPrior.entries())
    for (const key of local.keys()) if (!gate.has(key)) gate.set(key, at)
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
 * One batched UD parse for deciding sentences holding a kept match.
 * Sentences without a match never parse, and with no match anywhere the
 * parser stays optional. A match in a deciding sentence with no parser
 * is fatal: silently skipping the arc guard would leave broken remnants.
 * Token offsets rebase from slice text to full-text offsets.
 * @param {Sentence[]} allSentences
 * @param {Sentence[]} ranges Deciding sentences.
 * @param {Match[]} kept Kept matches.
 * @param {string} masked
 * @param {UdParse} [udParse]
 * @returns {Promise<UdToken[][]>}
 */
async function udForSentences(allSentences, ranges, kept, masked, udParse) {
  /** @type {UdToken[][]} */
  const ud = allSentences.map(() => [])
  const deciding = new Set(ranges)
  const parseSentences = allSentences.filter(
    (sentence) =>
      deciding.has(sentence) &&
      kept.some((match) => match.start < sentence.end && sentence.start < match.end),
  )
  if (parseSentences.length > 0) {
    if (!udParse)
      throw new Error('redpen: score.udParse is required for a deciding sentence with a match')
    const parsed = await udParse(
      parseSentences.map((sentence) => masked.slice(sentence.start, sentence.end)),
    )
    parseSentences.forEach((sentence, at) => {
      const base = allSentences.indexOf(sentence)
      ud[base] = (parsed[at] ?? []).map((token) => ({
        ...token,
        start: token.start + sentence.start,
        end: token.end + sentence.start,
      }))
    })
  }
  return ud
}

/**
 * Repeat-gate resolution once the current reply's hits are known:
 * appended lemma/structural candidates annotate and take the ignore
 * check (`initialMatches` hits already did), needed gate identities
 * collect from this reply (word hits also alias their tagged lemma),
 * priors scan only for those, and `repeatFrom` lands on survivors.
 * @param {Match[]} matches
 * @param {number} candidatesAt
 * @param {ReadonlyArray<{ start: number, end: number, lemma?: string }>} tagged
 * @param {string} masked
 * @param {ReadonlySet<string>} ignored
 * @param {TierLookup} lookup
 * @param {string[]} priorTexts
 * @param {Settings} settings
 * @param {Matcher[]} repeatMatchers
 * @returns {Promise<Match[]>}
 */
async function resolveGate(
  matches,
  candidatesAt,
  tagged,
  masked,
  ignored,
  lookup,
  priorTexts,
  settings,
  repeatMatchers,
) {
  for (const match of matches.slice(candidatesAt))
    annotateTier(match, masked.slice(match.start, match.end), lookup, NO_GATE)
  /** @type {Set<string>} */
  const neededGateKeys = new Set()
  /** @type {Map<Match, string>} */
  const gateAliases = new Map()
  for (const match of matches) {
    if (match.tier !== 'repeat' || !match.gateKey) continue
    neededGateKeys.add(match.gateKey)
    if (match.source !== 'word') continue
    const piece = tagged.find(
      (candidate) => candidate.lemma && candidate.start < match.end && match.start < candidate.end,
    )
    if (!piece?.lemma) continue
    const alias = `${match.pack}|word:${bareLemmaOf(piece.lemma)}`
    gateAliases.set(match, alias)
    neededGateKeys.add(alias)
  }
  const gate =
    priorTexts.length > 0 && neededGateKeys.size > 0
      ? await repeatGateKeys(priorTexts, settings, repeatMatchers, lookup, neededGateKeys)
      : new Map()
  return matches.filter((match, at) => {
    if (
      at >= candidatesAt &&
      matchIgnored(match, masked.slice(match.start, match.end), ignored, lookup.authoredPatterns)
    )
      return false
    if (match.tier !== 'repeat') return true
    const alias = gateAliases.get(match)
    const from =
      (match.gateKey ? gate.get(match.gateKey) : undefined) ?? (alias ? gate.get(alias) : undefined)
    if (from === undefined) return false
    match.repeatFrom = from
    return true
  })
}

/**
 * @param {string} text
 * @param {Settings} settings
 * @param {string[]} [priors] Previous replies' texts, source-selected and windowed by the caller; absent means repeat-gated entries never fire.
 * @param {UdParse} [udParse] UD parser for deciding sentences holding a match; required then, never called otherwise.
 * @returns {Promise<ScorchContext | null>}
 */
async function scorchContext(text, settings, priors, udParse) {
  const priorTexts = priors ?? []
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
  const wantLemmas = found.length > 0
  const { customLemmas, firstLemmaPack, repeatLemmaPack, unionLemmas } = await tierLemmaSets(
    custom,
    tiers,
    wantLemmas,
  )
  /** @type {TierLookup} */
  const lookup = { ...maps, customLemmas, firstLemmaPack, repeatLemmaPack }
  const ignored = new Set(settings.ignoredKeys ?? [])
  const matches = initialMatches(
    masked,
    labels,
    customMatchers,
    firstMatchers,
    repeatMatchers,
    lookup,
    ignored,
  )
  // Structural trope patterns are built-ins like WORD_PATTERNS, so they
  // follow the structural pack settings; the piece tags guard every partial cut below.
  // Lemmas, structural spans, and tags share one wink parse per
  // sentence through the sentence cache.
  if (unionLemmas.size === 0 && !needStructural && matches.length === 0) return null
  const allSentences = sentences(masked)
  const ranges = decidingRanges(allSentences, found, unionLemmas, needStructural, matches)
  const { pieces: tagged, structural } = await analyzeSentences(masked, ranges, {
    packs,
    pieces: found,
  })
  const candidatesAt = matches.length
  addCandidateMatches(labels, matches, tagged, structural, masked, unionLemmas, needStructural)
  const kept = await resolveGate(
    matches,
    candidatesAt,
    tagged,
    masked,
    ignored,
    lookup,
    priorTexts,
    settings,
    repeatMatchers,
  )
  if (kept.length === 0) return null
  const ud = await udForSentences(allSentences, ranges, kept, masked, udParse)

  return {
    masked,
    sentences: allSentences,
    labels,
    ud,
    opaqueRanges: lane.opaqueRanges,
    cappedRanges: lane.cappedRanges,
    quotes: lane.quotes,
    statuses: lane.statuses,
    matches: kept,
    found: tagged,
    fallback: settings.scorchFallback,
    guarded: lane.guarded,
    tokenRanges: lane.tokenRanges,
  }
}

export { QUOTE_END_PUNCTUATION, scorchContext }
