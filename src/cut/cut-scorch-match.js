// @ts-strict

// Scorch matching: listed-word, lemma, and structural matches assembled
// into the per-reply context the guard verdicts decide on.
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').Piece} Piece */
/** @typedef {import('../core/types.js').ScorchContext} ScorchContext */
/** @typedef {import('../core/types.js').UdToken} UdToken */
/** @typedef {import('../core/types.js').UdParse} UdParse */
/** @typedef {import('../core/types.js').ReadonlyRange} ReadonlyRange */
/** @typedef {import('../core/types.js').Matcher} Matcher */

import { splitList, structuralPacks, tieredBuiltinWords } from '../lists/lists.js'
import { LANES, parseMarkup } from '../core/markup.js'
import { analyzeSentences } from '../scorch/pos.js'
import { pieces as textPieces, sentences } from '../core/text.js'
import {
  addMatches,
  matchIgnored,
  matchersFor,
  structuralEntry,
  tierMaps,
} from './cut-scorch-matchers.js'
import {
  NO_GATE,
  annotateTier,
  bareLemmaOf,
  initialMatches,
  repeatGateKeys,
  tierLemmaSets,
} from './cut-scorch-gates.js'

/** @typedef {import('../core/types.js').TierInfo} TierInfo */
/** @typedef {import('../core/types.js').TierLookup} TierLookup */

/**
 * Parse only sentences that can decide: wordless sentences carry no
 * tags, lemmas, or structural spans, and with no lemma or structural
 * matches in play only sentences holding a regex match decide.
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
 * Sentences without a match never parse, and with no match anywhere
 * the parser stays optional. A match in a deciding sentence with no
 * parser is fatal: skipping the arc guard would leave broken remnants.
 * @param {Sentence[]} allSentences
 * @param {Sentence[]} ranges
 * @param {Match[]} kept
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
 * Repeat-gate resolution once current hits are known: appended
 * candidates annotate and take the ignore check (initial hits already
 * did), needed gate identities collect from this reply (word hits
 * also alias their tagged lemma), priors scan only for those, and
 * repeatFrom lands on survivors.
 */
async function resolveGate(
  matches,
  candidatesAt,
  tagged,
  masked,
  sentenceRanges,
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
      matchIgnored(match, masked.slice(match.start, match.end), ignored, lookup.authoredPatterns, {
        text: masked,
        sentences: sentenceRanges,
      })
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
 * Structural patterns follow structural pack settings; piece tags
 * guard every partial cut below.
 * @param {string} text
 * @param {Settings} settings
 * @param {string[]} [priors] Windowed by caller; absent means repeat entries never fire.
 * @param {UdParse} [udParse] Required when a deciding sentence holds a match.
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
  const sentenceRanges = ignored.size > 0 ? sentences(masked) : []
  const matches = initialMatches(
    masked,
    labels,
    customMatchers,
    firstMatchers,
    repeatMatchers,
    lookup,
    ignored,
    sentenceRanges,
  )
  if (unionLemmas.size === 0 && !needStructural && matches.length === 0) return null
  const allSentences = sentenceRanges.length > 0 ? sentenceRanges : sentences(masked)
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
    allSentences,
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

export { scorchContext }
