// @ts-strict

// Semantic scoring over frozen ELECTRA embeddings:
// 1. Extra Key-2 prior for Two-Key Dialogue Scoring (4th ELECTRA head + prototype bank + custom vibes).
// 2. Two-Key narration semantic detection (warm BERT-mini + high-confidence 4th head / prototype margin).
// 3. Direct custom "Ban Vibe" prototype matching across narration and dialogue.

/** @typedef {import('../core/types.js').AnnotatedPiece} AnnotatedPiece */
/** @typedef {import('../core/types.js').CustomPrototype} CustomPrototype */
/** @typedef {import('../core/types.js').FramePacks} FramePacks */
/** @typedef {import('../core/types.js').Lane} Lane */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').Score} Score */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('../core/types.js').UdParse} UdParse */
/** @typedef {import('../core/types.js').UdToken} UdToken */
/** @typedef {import('../scorch/dialogue-priors.js').ExtraDialoguePrior} ExtraDialoguePrior */
/** @typedef {import('../scorch/prototypes.js').DecodedPrototypeBank} DecodedPrototypeBank */
/** @typedef {import('../scorch/ud-slop-head.js').DecodedSlopHead} DecodedSlopHead */

import { hitMatchesIgnore } from '../core/ignore-store.js'
import { HAS_WORD, overlaps } from '../core/text.js'
import { verbForm } from '../scorch/pos.js'
import { loadPrototypeBank, matchCustomPrototypes, prototypePrior } from '../scorch/prototypes.js'
import { copyUdEmbeddings, getUdEmbeddings, poolTokenVector } from '../scorch/ud-embeddings.js'
import { buildPieceMap, lemmaOf, numValue } from '../scorch/ud-frames-core.js'
import {
  COUNTING_VERBS,
  SCORE_NOUNS,
  TOTAL_NOUNS,
  isClockTime,
  isRelativeTime,
} from '../scorch/ud-frames-counting.js'
import { decodeSlopHead, loadSlopHead, slopHeadPrior } from '../scorch/ud-slop-head.js'
import { matchIgnored, tropeHit } from './cut-scorch-matchers.js'
import { core } from './cut-span.js'

const NARRATION_KEY1_FLOOR = 0.78
const MIN_NARRATION_WORDS = 3
const MAX_SEMANTIC_BEAT_WORDS = 5
const ACTION_BEAT_PACKS = new Set(['body', 'melodrama'])
const PREDICATE_DEPREL = /^(root|conj|parataxis)$/u
const NEGATION_WORDS = new Set(['not', 'never', "n't"])
const PUNCT_UPOS = 'PUNCT'
const PUNCT_DEPREL = 'punct'

/**
 * Enabled semantic pack flags derived from settings.
 * @param {Settings} settings
 * @returns {FramePacks}
 */
function semanticPacks(settings) {
  return {
    counting: Boolean(settings.useDefaultWords && settings.packCounting),
    legal: Boolean(settings.useDefaultWords && settings.packLegal),
    clerical: Boolean(settings.useDefaultWords && settings.packClerical),
    quips: Boolean(settings.useDefaultWords && settings.packQuips),
    melodrama: Boolean(settings.useDefaultWords && settings.packMelodrama),
    body: Boolean(settings.useDefaultWords && settings.packBody),
  }
}

/**
 * Whether at least one semantic pack is enabled.
 * @param {FramePacks} packs
 * @returns {boolean}
 */
function hasAnySemanticPack(packs) {
  return Boolean(
    packs.legal || packs.clerical || packs.counting || packs.quips || packs.melodrama || packs.body,
  )
}

/**
 * Build the Key-2 `extraPrior` callback for Two-Key Dialogue Scoring using the 4th ELECTRA head,
 * built-in prototype bank, and user-saved custom vibes.
 * @param {{
 *   head: DecodedSlopHead | null,
 *   bank: DecodedPrototypeBank | null,
 *   packs: FramePacks,
 *   customPrototypes: readonly CustomPrototype[],
 * }} assets
 * @returns {ExtraDialoguePrior}
 */
function createDialogueExtraPrior({ head, bank, packs, customPrototypes }) {
  return (tokens, span) => {
    if (!getUdEmbeddings(tokens)) return null
    const idxs = tokens.flatMap((tok, idx) =>
      tok.end > span.start &&
      tok.start < span.end &&
      tok.upos !== PUNCT_UPOS &&
      tok.deprel !== PUNCT_DEPREL
        ? [idx]
        : [],
    )
    if (idxs.length === 0) return null
    const vec = poolTokenVector(tokens, idxs)
    if (!vec) return null
    if (customPrototypes.length > 0) {
      const custom = matchCustomPrototypes(vec, customPrototypes, bank)
      if (custom) return { pack: 'custom', reason: `vibe:${custom.id}` }
    }
    if (head) {
      const probs = decodeSlopHead(vec, head)
      const headHit = slopHeadPrior(probs, packs, head.thresholds)
      if (headHit) return { pack: headHit.pack, reason: headHit.reason }
    }
    const protoHit = prototypePrior(vec, bank, packs, { inDialogue: true })
    if (protoHit) return { pack: protoHit.pack, reason: protoHit.reason }
    return null
  }
}

/**
 * Whether `[start, end]` is already fully covered by an existing resolved match.
 * @param {readonly Match[]} resolved
 * @param {number} start
 * @param {number} end
 * @returns {boolean}
 */
function isCovered(resolved, start, end) {
  return resolved.some((match) => match.start <= start && match.end >= end)
}

/**
 * Whether `[start, end]` touches protected non-prose regions (`statuses`, `labels`, `chatBodies`, or opaque when disabled).
 * @param {Lane} lane
 * @param {Settings} settings
 * @param {number} start
 * @param {number} end
 * @returns {boolean}
 */
function touchesProtectedRegion(lane, settings, start, end) {
  if (lane.statuses.some(([a, b]) => overlaps(start, end, a, b))) return true
  if (lane.labels.some(([a, b]) => overlaps(start, end, a, b))) return true
  if (lane.chatBodies.some(([a, b]) => overlaps(start, end, a, b))) return true
  if (!settings.scorchOpaque && lane.opaqueRanges.some(([a, b]) => overlaps(start, end, a, b)))
    return true
  return false
}

/**
 * Check whether a proposed semantic/vibe cut is suppressed by ignore rules.
 * @param {Match} hit
 * @param {string} surface
 * @param {Lane} lane
 * @param {ReadonlySet<string>} ignored
 * @param {readonly AnnotatedPiece[]} tagged
 * @param {ReadonlySet<string>} authoredPatterns
 * @returns {boolean}
 */
function isSemanticHitIgnored(hit, surface, lane, ignored, tagged, authoredPatterns) {
  if (ignored.size === 0) return false
  if (matchIgnored(hit, surface, ignored, authoredPatterns, { text: lane.masked })) return true
  return tagged.some(
    (piece) =>
      piece.start >= hit.start &&
      piece.end <= hit.end &&
      piece.lemma &&
      hitMatchesIgnore({ source: 'lemma', lemma: piece.lemma, text: piece.text }, ignored),
  )
}

/**
 * Parse missing sentences and forward their attached ELECTRA embeddings onto shifted document tokens.
 * @param {readonly number[]} indices
 * @param {readonly Sentence[]} allSentences
 * @param {(UdToken[] | undefined)[]} udBySentence
 * @param {Lane} lane
 * @param {UdParse} udParse
 */
async function parseAndAttach(indices, allSentences, udBySentence, lane, udParse) {
  const missing = indices.filter((idx) => !udBySentence[idx]?.length)
  if (missing.length === 0) return
  const slices = missing.map((idx) =>
    lane.masked.slice(allSentences[idx].start, allSentences[idx].end),
  )
  const parsed = await udParse(slices)
  missing.forEach((sentIdx, at) => {
    const { start } = allSentences[sentIdx]
    const local = parsed[at] ?? []
    if (local.length === 0) return
    const shifted = local.map((tok) => ({
      ...tok,
      start: tok.start + start,
      end: tok.end + start,
    }))
    copyUdEmbeddings(local, shifted)
    udBySentence[sentIdx] = shifted
  })
}

/**
 * Match user-saved custom "Ban Vibe" prototypes across eligible narration and dialogue sentences.
 * @param {{
 *   resolved: Match[],
 *   lane: Lane,
 *   settings: Settings,
 *   ignored: ReadonlySet<string>,
 *   authoredPatterns: ReadonlySet<string>,
 *   tagged: readonly AnnotatedPiece[],
 *   allSentences: readonly Sentence[],
 *   udParse: UdParse,
 *   udBySentence: (UdToken[] | undefined)[],
 *   bank: DecodedPrototypeBank | null,
 * }} input
 */
async function addCustomPrototypeMatches({
  resolved,
  lane,
  settings,
  ignored,
  authoredPatterns,
  tagged,
  allSentences,
  udParse,
  udBySentence,
  bank,
}) {
  const customPrototypes = settings.customPrototypes ?? []
  if (customPrototypes.length === 0) return
  /** @type {number[]} */
  const candidateIdxs = []
  allSentences.forEach((sent, idx) => {
    if (isCovered(resolved, sent.start, sent.end)) return
    if (touchesProtectedRegion(lane, settings, sent.start, sent.end)) return
    if (!HAS_WORD.test(lane.masked.slice(sent.start, sent.end))) return
    candidateIdxs.push(idx)
  })
  if (candidateIdxs.length === 0) return
  await parseAndAttach(candidateIdxs, allSentences, udBySentence, lane, udParse)
  for (const idx of candidateIdxs) {
    const tokens = udBySentence[idx]
    if (!tokens || tokens.length === 0) continue
    const vec = poolTokenVector(tokens)
    if (!vec) continue
    const hit = matchCustomPrototypes(vec, customPrototypes, bank)
    if (!hit) continue
    const sent = allSentences[idx]
    const surface = lane.masked.slice(sent.start, sent.end)
    /** @type {Match} */
    const match = {
      start: sent.start,
      end: sent.end,
      source: 'structural',
      entry: `vibe:${hit.id}`,
      pack: 'custom',
      tier: 'custom',
    }
    if (isSemanticHitIgnored(match, surface, lane, ignored, tagged, authoredPatterns)) continue
    resolved.push(match)
  }
}

/**
 * Whether a scored narration slice meets the minimum word count and Key-1 warmth threshold.
 * @param {readonly import('../core/types.js').ScoredPiece[]} pieces
 * @param {number} key1Floor
 * @returns {boolean}
 */
function isWarmNarration(pieces, key1Floor) {
  let peak = 0
  let wordCount = 0
  for (const piece of pieces) {
    if (!piece.word) continue
    wordCount++
    if (piece.prob > peak) peak = piece.prob
  }
  return wordCount >= MIN_NARRATION_WORDS && peak >= key1Floor
}

/**
 * Collect indices of uncovered pure-narration sentences whose cached pass-1 BERT-mini peak is warm.
 * @param {readonly Sentence[]} allSentences
 * @param {readonly Match[]} resolved
 * @param {Lane} lane
 * @param {Settings} settings
 * @param {Score} score
 * @param {number} key1Floor
 * @returns {Promise<number[]>}
 */
async function warmNarrationIndices(allSentences, resolved, lane, settings, score, key1Floor) {
  /** @type {{ idx: number, slice: string }[]} */
  const candidates = []
  for (let idx = 0; idx < allSentences.length; idx++) {
    const sent = allSentences[idx]
    if (isCovered(resolved, sent.start, sent.end)) continue
    if (lane.quotes.some(([a, b]) => overlaps(sent.start, sent.end, a, b))) continue
    if (touchesProtectedRegion(lane, settings, sent.start, sent.end)) continue
    const inner = core(lane.masked, sent)
    const slice = lane.masked.slice(inner.start, inner.end)
    if (!HAS_WORD.test(slice)) continue
    candidates.push({ idx, slice })
  }
  if (candidates.length === 0) return []
  if (score.prefetch) await score.prefetch(candidates.map(({ slice }) => slice))
  /** @type {number[]} */
  const warmIdxs = []
  for (const { idx, slice } of candidates) {
    // biome-ignore lint/performance/noAwaitInLoops: sharedScore serves prefetched narration scores in O(1)
    if (isWarmNarration(await score(slice), key1Floor)) warmIdxs.push(idx)
  }
  return warmIdxs
}

/**
 * Two-Key narration semantic check: only evaluates uncovered pure-narration sentences whose
 * cached pass-1 BERT-mini peak score is warm, then requires high-confidence 4th ELECTRA head
 * or built-in prototype margin agreement.
 * @param {{
 *   resolved: Match[],
 *   lane: Lane,
 *   settings: Settings,
 *   ignored: ReadonlySet<string>,
 *   authoredPatterns: ReadonlySet<string>,
 *   tagged: readonly AnnotatedPiece[],
 *   allSentences: readonly Sentence[],
 *   udParse: UdParse,
 *   udBySentence: (UdToken[] | undefined)[],
 *   score: Score,
 *   head: DecodedSlopHead | null,
 *   bank: DecodedPrototypeBank | null,
 * }} input
 */
async function addNarrationSemanticMatches({
  resolved,
  lane,
  settings,
  ignored,
  authoredPatterns,
  tagged,
  allSentences,
  udParse,
  udBySentence,
  score,
  head,
  bank,
}) {
  const packs = semanticPacks(settings)
  if (!hasAnySemanticPack(packs) || (!head && !bank)) return
  const key1Floor = Math.min(
    settings.threshold,
    Math.max(0.74, NARRATION_KEY1_FLOOR + (settings.threshold - 0.95)),
  )
  const warmIdxs = await warmNarrationIndices(
    allSentences,
    resolved,
    lane,
    settings,
    score,
    key1Floor,
  )
  if (warmIdxs.length === 0) return
  await parseAndAttach(warmIdxs, allSentences, udBySentence, lane, udParse)
  const pieceMap = buildPieceMap(tagged)
  for (const idx of warmIdxs) {
    const tokens = udBySentence[idx]
    const hit = narrationSemanticHit(tokens, pieceMap, head, bank, packs)
    if (!hit) continue
    const sent = allSentences[idx]
    const match = tropeHit(sent.start, sent.end, `semantic-${hit.pack}`)
    match.pack = hit.pack
    match.tier = 'first'
    if (
      isSemanticHitIgnored(
        match,
        lane.masked.slice(sent.start, sent.end),
        lane,
        ignored,
        tagged,
        authoredPatterns,
      )
    )
      continue
    resolved.push(match)
  }
}

/**
 * Load the optional 4th ELECTRA head and prototype bank concurrently.
 * @returns {Promise<{ head: DecodedSlopHead | null, bank: DecodedPrototypeBank | null }>}
 */
async function loadSemanticAssets() {
  const [head, bank] = await Promise.all([loadSlopHead(), loadPrototypeBank()])
  return { head, bank }
}

/**
 * Run custom "Ban Vibe" prototype matching and Two-Key narration semantic scoring into `resolved`.
 * @param {{
 *   resolved: Match[],
 *   lane: Lane,
 *   settings: Settings,
 *   ignored: ReadonlySet<string>,
 *   authoredPatterns: ReadonlySet<string>,
 *   tagged: readonly AnnotatedPiece[],
 *   allSentences: readonly Sentence[],
 *   udParse?: UdParse,
 *   udBySentence?: (UdToken[] | undefined)[],
 *   score?: Score,
 * }} input
 */
async function addSemanticMatches({
  resolved,
  lane,
  settings,
  ignored,
  authoredPatterns,
  tagged,
  allSentences,
  udParse,
  udBySentence = [],
  score,
}) {
  if (!udParse) return
  const hasCustom = (settings.customPrototypes?.length ?? 0) > 0
  const packs = semanticPacks(settings)
  const wantNarration = Boolean(score && hasAnySemanticPack(packs))
  if (!hasCustom && !wantNarration) return
  const { head, bank } = await loadSemanticAssets()
  if (hasCustom) {
    await addCustomPrototypeMatches({
      resolved,
      lane,
      settings,
      ignored,
      authoredPatterns,
      tagged,
      allSentences,
      udParse,
      udBySentence,
      bank,
    })
  }
  if (wantNarration && score) {
    await addNarrationSemanticMatches({
      resolved,
      lane,
      settings,
      ignored,
      authoredPatterns,
      tagged,
      allSentences,
      udParse,
      udBySentence,
      score,
      head,
      bank,
    })
  }
}

/**
 * Evaluate the 4th ELECTRA head and prototype bank on one narration sentence, sparing clock-only counting hits and concrete action beats.
 * @param {readonly UdToken[] | undefined} tokens
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {DecodedSlopHead | null} head
 * @param {DecodedPrototypeBank | null} bank
 * @param {FramePacks} packs
 */
function narrationSemanticHit(tokens, pieceMap, head, bank, packs) {
  if (!tokens?.length) return null
  const vec = poolTokenVector(tokens)
  if (!vec) return null
  const hit =
    (head ? slopHeadPrior(decodeSlopHead(vec, head), packs, head.narrationThresholds) : null) ??
    prototypePrior(vec, bank, packs, { inDialogue: false })
  if (!hit) return null
  if (hit.pack === 'counting' && isClockOnlyCounting(tokens, pieceMap)) return null
  return isConcreteActionBeat(tokens, hit.pack) ? null : hit
}

/**
 * Whether a semantic candidate is a multi-predicate action sequence or (for body/melodrama hits)
 * a short staging beat or negated-action restraint, which pooled semantic evidence alone should not whole-cut.
 * @param {readonly UdToken[]} tokens
 * @param {string} pack
 * @returns {boolean}
 */
function isConcreteActionBeat(tokens, pack) {
  const guardShortAndNegation = ACTION_BEAT_PACKS.has(pack)
  if (guardShortAndNegation) {
    const words = tokens.filter((token) => token.upos !== PUNCT_UPOS)
    if (words.length <= MAX_SEMANTIC_BEAT_WORDS) return true
  }
  let predicates = 0
  for (let idx = 0; idx < tokens.length; idx++) {
    const token = tokens[idx]
    if (token.upos !== 'VERB') continue
    if (
      guardShortAndNegation &&
      tokens.some(
        (child) =>
          child.head === idx + 1 &&
          child.deprel === 'advmod' &&
          NEGATION_WORDS.has(child.text.toLowerCase()),
      )
    )
      return true
    if (PREDICATE_DEPREL.test(token.deprel) && verbForm(token.text) !== 'participle') predicates++
  }
  return predicates >= 2
}

/**
 * Whether a semantic-counting candidate sentence only mentions clock/relative times without scorekeeping terms.
 * @param {readonly UdToken[]} tokens
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @returns {boolean}
 */
function isClockOnlyCounting(tokens, pieceMap) {
  let sawTimeNum = false
  for (let i = 0; i < tokens.length; i++) {
    const lemma = lemmaOf(tokens[i], pieceMap)
    if (SCORE_NOUNS.has(lemma) || COUNTING_VERBS.has(lemma) || TOTAL_NOUNS.has(lemma)) return false
    if (numValue(tokens, i) === null) continue
    if (!isClockTime(tokens, i) && !isRelativeTime(tokens, i)) return false
    sawTimeNum = true
  }
  return sawTimeNum
}

export { addSemanticMatches, createDialogueExtraPrior, loadSemanticAssets }
