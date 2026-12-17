// @ts-strict

/** @typedef {import('../core/types.js').ReadonlyRange} ReadonlyRange */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').Matcher} Matcher */
/** @typedef {import('../core/types.js').TierInfo} TierInfo */
/** @typedef {import('../core/types.js').TierLookup} TierLookup */

import { normalizeWordKey, patternKey } from '../core/ignore-store.js'
import { tieredBuiltinWords } from '../lists/lists.js'
import { needsWordMatcher, repeatFamily } from '../lists/repeat-families.js'
import { LANES, parseMarkup } from '../core/markup.js'
import { analyzeSentences, entryLemmas } from '../scorch/pos.js'
import { contains, overlaps, pieces as textPieces, sentences } from '../core/text.js'
import {
  TYPED_LEMMA_PREFIX,
  TROPE_TIERS,
  addMatches,
  insideLabel,
  matchIgnored,
  matcherHit,
  singleWordEntries,
  structuralEntry,
} from './cut-scorch-matchers.js'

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
 * @param {string} typed
 * @returns {string}
 */
function bareLemmaOf(typed) {
  return typed.replace(TYPED_LEMMA_PREFIX, '')
}

/**
 * @param {string} pack
 * @param {string} entry
 */
function gateIdentity(pack, entry) {
  return `${pack}|${repeatFamily(entry) ?? entry}`
}

/**
 * Resolves tier, pack, and identity in place from the key the match
 * carries: exact regex, normalized surface, bare lemma, or trope
 * name. Word and lemma hits share identity on one single-word
 * entry. Unclassified keeps first-hit, not swallowed by the gate.
 * @param {Match} match
 * @param {string} surface
 * @param {TierLookup} lookup
 */
function annotateTier(match, surface, lookup) {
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
  if (info.tier === 'custom') return
  const entry =
    match.source === 'lemma' && match.lemma
      ? `word:${bareLemmaOf(match.lemma)}`
      : (match.entry ?? normalizeWordKey(surface))
  if (info.tier === 'repeat' || repeatFamily(entry)) match.gateKey = gateIdentity(info.pack, entry)
}

/**
 * Records the first priors index for a repeat-gated identity. Lemma
 * hits also register surface form, so a prior inflection opens the
 * gate for a current word hit (reverse via caller alias set). When
 * needed is given, record only identities the reply actually hit.
 * @param {Map<string, number>} gate
 * @param {Match} match
 * @param {number} at
 * @param {string} [surface]
 * @param {ReadonlySet<string>} [needed]
 */
function noteGateKey(gate, match, at, surface, needed) {
  if (!match.gateKey) return
  if ((!needed || needed.has(match.gateKey)) && !gate.has(match.gateKey))
    gate.set(match.gateKey, at)
  if (match.source !== 'lemma' || !surface) return
  const alias = `${match.pack}|word:${normalizeWordKey(surface)}`
  if ((!needed || needed.has(alias)) && !gate.has(alias)) gate.set(alias, at)
}

/**
 * Gate identities from one prior at index at, restricted to needed.
 * Detection mirrors current matching minus ignore list and structural
 * spans: every trope is first-hit, so a structural hit cannot open
 * the gate. Regex matchers outside needed and lemma parses with no
 * needed lemma never run.
 * @param {string} priorText
 * @param {Settings} settings
 * @param {Matcher[]} active
 * @param {TierLookup} lookup
 * @param {number} at
 * @param {ReadonlySet<string>} needed
 * @returns {Promise<Map<string, number>>}
 */
async function gateKeysOfPrior(priorText, settings, active, lookup, at, needed) {
  /** @type {Map<string, number>} */
  const gate = new Map()
  if (typeof priorText !== 'string' || !priorText.trim()) return gate
  const lane = parseMarkup(priorText, {
    opaqueTags: settings.opaqueTags,
    scorchOpaque: settings.scorchOpaque,
    cleanTrackers: settings.cleanTrackers,
  }).lane(LANES.scorch)
  const neededLemmas = new Set(
    [...lookup.repeatLemmaPack]
      .filter(([lemma, pack]) => needed.has(`${pack}|word:${bareLemmaOf(lemma)}`))
      .map(([lemma]) => lemma),
  )
  const found = neededLemmas.size > 0 ? textPieces(lane.masked).filter((piece) => piece.word) : []
  const scanned = await scanScorchCandidates(lane, found, {
    matchers: active,
    lookup,
    unionLemmas: neededLemmas,
    prior: true,
  })
  for (const match of scanned?.matches ?? [])
    noteGateKey(gate, match, at, lane.masked.slice(match.start, match.end), needed)
  return gate
}

/**
 * Entry lemmas by tier: one cached parse per entry subset, unioned
 * for the current reply lemma candidates. Skipped only when the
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
   * Lemma to owning pack for one tier. Pack order decides identity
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
 * Word and regex matches before lemma/structural join. Register
 * custom, first, repeat so higher tier wins shared span/entry.
 * Ignored drop here so they cannot swallow unignored lemma. Repeat
 * matches stay unfiltered until current identities are known.
 */
function initialMatches(masked, labels, matchers, lookup, ignored) {
  const foundMatches = matchers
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
      {
        text: masked,
      },
    )
  })
  for (const match of matches) annotateTier(match, masked.slice(match.start, match.end), lookup)
  return matches
}
/**
 * Filter matchers down to the subset that can produce any key in `keys`.
 * @param {Matcher[]} matchers
 * @param {TierLookup} lookup
 * @param {ReadonlySet<string>} keys
 * @returns {Matcher[]}
 */
function activeMatchersFor(matchers, lookup, keys) {
  const needsWord = [...keys].some(needsWordMatcher)
  return matchers.filter((matcher) => {
    if (!matcher.entry) return needsWord
    const info = lookup.regexByEntry.get(matcher.entry)
    return info !== undefined && keys.has(gateIdentity(info.pack, patternKey(matcher.entry)))
  })
}

/**
 * Collect repeat gate keys (and their lemma aliases) still unsatisfied by prior replies.
 * @param {ReadonlyMap<string, number>} gate
 * @param {ReadonlySet<string>} needed
 * @param {ReadonlyArray<[string, string | undefined]>} keyPairs
 * @returns {Set<string>}
 */
function unmetGateKeys(gate, needed, keyPairs) {
  /** @type {Set<string>} */
  const unmet = new Set()
  if (keyPairs.length === 0) {
    for (const key of needed) if (!gate.has(key)) unmet.add(key)
    return unmet
  }
  for (const [key, alias] of keyPairs) {
    if (gate.has(key) || (alias !== undefined && gate.has(alias))) continue
    unmet.add(key)
    if (alias !== undefined) unmet.add(alias)
  }
  return unmet
}

/**
 * Repeat identities in priors restricted to needed, mapped to first
 * priors index (word, regex, and lemma hits minus ignore list).
 * Unmet identities also scan alternate swipes so prior hits on one
 * key never skip swipe voting on remaining keys.
 * @param {string[]} priors
 * @param {Settings} settings
 * @param {Matcher[]} matchers
 * @param {TierLookup} lookup
 * @param {ReadonlySet<string>} needed
 * @param {ReadonlyArray<[string, string | undefined]>} [keyPairs]
 */
async function repeatGateKeys(priors, settings, matchers, lookup, needed, keyPairs = []) {
  /** @type {Map<string, number>} */
  const gate = new Map()
  /** @type {ReadonlySet<string>[]} */
  const swipeHits = []
  const alternatives = settings.alternateSwipes
  if (priors.length === 0 && !alternatives?.length) return { gate, swipeHits }
  const active = activeMatchersFor(matchers, lookup, needed)
  let unmet = unmetGateKeys(gate, needed, keyPairs)
  for (let at = 0; at < priors.length && unmet.size > 0; at++) {
    // biome-ignore lint/performance/noAwaitInLoops: priors stop as soon as every needed key is found
    const local = await gateKeysOfPrior(priors[at], settings, active, lookup, at, unmet)
    for (const key of local.keys()) if (!gate.has(key)) gate.set(key, at)
    unmet = unmetGateKeys(gate, needed, keyPairs)
  }
  if (!alternatives || alternatives.length < 2 || unmet.size === 0) return { gate, swipeHits }
  const swipeActive = activeMatchersFor(matchers, lookup, unmet)
  const votes = await Promise.all(
    alternatives.map((text, at) => gateKeysOfPrior(text, settings, swipeActive, lookup, at, unmet)),
  )
  for (const vote of votes) swipeHits.push(new Set(vote.keys()))
  return { gate, swipeHits }
}

/**
 * Current replies and priors share detection; priors omit ignores and structural spans.
 * Priors keep lemma candidates separate so word-span deduplication cannot hide cross-inflection repeat keys.
 * Reject matches across speakers because regexes see masked handles as whitespace.
 * @param {import('../core/types.js').Lane} lane
 * @param {import('../core/types.js').Piece[]} found
 * @param {{ matchers: Matcher[], lookup: TierLookup, unionLemmas: ReadonlySet<string>, packs?: import('../core/types.js').StructuralPacks, ignored?: ReadonlySet<string>, prior?: boolean, dialogue?: boolean, narration?: boolean }} options
 */
async function scanScorchCandidates(
  lane,
  found,
  {
    matchers,
    lookup,
    unionLemmas,
    packs,
    ignored = new Set(),
    prior = false,
    dialogue = false,
    narration = false,
  },
) {
  const { masked, labels } = lane
  const matches = initialMatches(masked, labels, matchers, lookup, ignored)
  const needStructural = Boolean(packs?.legal || packs?.body)
  const listedOnly = unionLemmas.size === 0 && !needStructural && !narration && !dialogue
  if (listedOnly && matches.length === 0) return null
  const allSentences = sentences(masked)
  const ranges = allSentences.filter((range) => {
    if (!found.some((piece) => piece.start >= range.start && piece.start < range.end)) return false
    if (!listedOnly) return true
    return matches.some((match) => match.start < range.end && range.start < match.end)
  })
  const { pieces: tagged, structural } = await analyzeSentences(masked, ranges, {
    packs,
    structural: needStructural,
    pieces: found,
    lane,
  })
  const candidatesAt = matches.length
  /** @type {Match[]} */
  const candidates = prior ? [] : matches
  if (unionLemmas.size > 0)
    addMatches(
      labels,
      candidates,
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
  if (prior) matches.push(...candidates)
  const kept = matches.filter((match, index) => {
    if (
      lane.chatBodies.some(
        ([start, end]) =>
          overlaps(match.start, match.end, start, end) &&
          !contains(match.start, match.end, start, end),
      )
    )
      return false
    if (index < candidatesAt) return true
    annotateTier(match, masked.slice(match.start, match.end), lookup)
    return !matchIgnored(
      match,
      masked.slice(match.start, match.end),
      ignored,
      lookup.authoredPatterns,
      { text: masked },
    )
  })
  return { matches: kept, tagged, allSentences, ranges }
}

export { bareLemmaOf, repeatGateKeys, scanScorchCandidates, tierLemmaSets }
