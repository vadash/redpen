// @ts-strict

/** @typedef {import('../core/types.js').ReadonlyRange} ReadonlyRange */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').Matcher} Matcher */
/** @typedef {import('../core/types.js').TierInfo} TierInfo */
/** @typedef {import('../core/types.js').TierLookup} TierLookup */

import { normalizeWordKey, patternKey } from '../core/ignore-store.js'
import { tieredBuiltinWords } from '../lists/lists.js'
import { LANES, parseMarkup } from '../core/markup.js'
import { analyzeSentences, entryLemmas } from '../scorch/pos.js'
import { pieces as textPieces, sentences } from '../core/text.js'
import {
  TYPED_LEMMA_PREFIX,
  TROPE_TIERS,
  addMatches,
  insideLabel,
  matchIgnored,
  matcherHit,
  singleWordEntries,
} from './cut-scorch-matchers.js'

/**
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

const NO_GATE = new Map()

/**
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
  const perPrior = await Promise.all(
    priors.map((priorText, at) =>
      gateKeysOfPrior(priorText, settings, repeatMatchers, lookup, at, needed),
    ),
  )
  for (const [at, local] of perPrior.entries())
    for (const key of local.keys()) if (!gate.has(key)) gate.set(key, at)
  return gate
}

export { NO_GATE, annotateTier, bareLemmaOf, initialMatches, repeatGateKeys, tierLemmaSets }
