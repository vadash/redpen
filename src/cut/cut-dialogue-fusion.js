// @ts-strict

// Two-Key Dialogue Scoring: unlocks `redpen-slop-11m` inside quoted dialogue by
// requiring BOTH high neural slop probability (Key 1) AND an independent UD/semantic
// or snowball prior (Key 2), cutting at UD-verified subtree/clause boundaries to
// preserve surrounding clean speech.

/** @typedef {import('../core/types.js').AnnotatedPiece} AnnotatedPiece */
/** @typedef {import('../core/types.js').FramePacks} FramePacks */
/** @typedef {import('../core/types.js').Lane} Lane */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').Score} Score */
/** @typedef {import('../core/types.js').ScoredPiece} ScoredPiece */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('../core/types.js').Span} Span */
/** @typedef {import('../core/types.js').UdParse} UdParse */
/** @typedef {import('../core/types.js').UdToken} UdToken */
/** @typedef {import('../scorch/dialogue-priors.js').DialoguePriorHit} DialoguePriorHit */
/** @typedef {import('../scorch/dialogue-priors.js').DialogueSnowballHit} DialogueSnowballHit */
/** @typedef {import('../scorch/snowball.js').SnowballTriple} SnowballTriple */
/** @typedef {import('../scorch/snowball.js').SnowballVerdict} SnowballVerdict */

/**
 * @typedef {{
 *   start: number,
 *   end: number,
 *   body: string,
 *   scoreText: string,
 *   quoteStart: number,
 *   quoteEnd: number,
 * }} DialogueSentenceEntry
 */

/**
 * @typedef {{
 *   entry: DialogueSentenceEntry,
 *   pieces: ScoredPiece[],
 *   summary: ReturnType<typeof scoreSummary>,
 * }} ScoredDialogueEntry
 */

import { hitMatchesIgnore } from '../core/ignore-store.js'
import { copyUdEmbeddings, selectUdEmbeddings } from '../scorch/ud-embeddings.js'
import { createDialogueExtraPrior, loadSemanticAssets } from './cut-prototypes.js'
import { LANES, parseMarkup } from '../core/markup.js'
import { HAS_WORD, MIN_WORDS_KEPT, overlaps, sentences } from '../core/text.js'
import {
  dialogueClausePrior,
  dialogueThreshold,
  hasDialoguePriorHint,
} from '../scorch/dialogue-priors.js'
import { collectSnowballEvidence, extractSentenceTriples } from '../scorch/snowball.js'
import { buildPieceMap } from '../scorch/ud-frames-core.js'
import {
  punctTailCandidates,
  scoreSummary,
  spanFloor,
  spanStats,
  wordPieces,
} from './cut-model-candidates.js'
import { subtreeHeadCandidates, subtreeTailCandidates } from './cut-model-subtrees.js'
import { keptTokensHaveVerb, tailStrands, tokensInSpan } from './cut-model-validate.js'
import { matchIgnored, tropeHit } from './cut-scorch-matchers.js'

const HAS_QUOTE_CHAR = /["“«]/u
const OPEN_QUOTE = /^["“«]+/u
const CLOSE_QUOTE = /["”»]+$/u
const LEAD_WS = /^\s+/u
const TRAIL_WS = /\s+$/u
const EMPHASIS_CHARS = /[*_]/gu
const DIALOGUE_SNOWBALL_BURST = 1.2
const DIALOGUE_BOUNDARY_GUARD =
  /\b(?:consent|permission|privacy|i refuse|drop noted|private|confidential|safe ?word|off limits|i (?:said|say) (?:no|stop)|i (?:don['‘’]t|do not) (?:want|agree|allow)|(?:don['‘’]t|do not) (?:touch|film|record|share|post|show|send)|stop (?:when|if)|ask (?:me )?(?:first|before)|(?:nobody|no one) (?:else|sees|gets|watches)|no (?:photos?|videos?|cameras?|recording)|(?:film|record)(?:ing|s|ed)? (?:me|us|it|this)|it (?:films|records)|footage|gets? cut out)\b/iu

/**
 * Enabled pack flags relevant to Two-Key Dialogue Scoring.
 * @param {Settings} settings
 * @returns {FramePacks}
 */
function fusionPacks(settings) {
  return {
    counting: Boolean(settings.packCounting),
    legal: Boolean(settings.packLegal),
    clerical: Boolean(settings.packClerical),
    quips: Boolean(settings.packQuips),
    melodrama: Boolean(settings.packMelodrama),
    body: Boolean(settings.packBody),
  }
}

/**
 * Whether at least one Key-2 pack is active.
 * @param {FramePacks} packs
 * @returns {boolean}
 */
function hasAnyFusionPack(packs) {
  return Boolean(
    packs.counting || packs.legal || packs.clerical || packs.quips || packs.melodrama || packs.body,
  )
}

/**
 * Enumerate quoted dialogue sentence bodies inside `lane`, skipping simulated chat,
 * status lines, opaque blocks, labels, and skipped markup regions.
 * @param {Lane} lane
 * @returns {DialogueSentenceEntry[]}
 */
function dialogueSentencesOf(lane) {
  /** @type {DialogueSentenceEntry[]} */
  const entries = []
  for (const [quoteStart, quoteEnd] of lane.quotes) {
    if (
      lane.chatBodies.some(([a, b]) => overlaps(quoteStart, quoteEnd, a, b)) ||
      lane.statuses.some(([a, b]) => overlaps(quoteStart, quoteEnd, a, b)) ||
      lane.opaqueRanges.some(([a, b]) => overlaps(quoteStart, quoteEnd, a, b)) ||
      lane.skipRanges.some(([a, b]) => overlaps(quoteStart, quoteEnd, a, b)) ||
      lane.labels.some(([a, b]) => overlaps(quoteStart, quoteEnd, a, b))
    ) {
      continue
    }
    const rawQuote = lane.masked.slice(quoteStart, quoteEnd)
    const openLen = OPEN_QUOTE.exec(rawQuote)?.[0].length ?? 0
    const closeLen = CLOSE_QUOTE.exec(rawQuote)?.[0].length ?? 0
    const innerStart = quoteStart + openLen
    const innerEnd = quoteEnd - closeLen
    if (innerEnd <= innerStart) continue
    const innerText = lane.masked.slice(innerStart, innerEnd)
    for (const sent of sentences(innerText)) {
      const rawSent = innerText.slice(sent.start, sent.end)
      const lead = LEAD_WS.exec(rawSent)?.[0].length ?? 0
      const trail = TRAIL_WS.exec(rawSent)?.[0].length ?? 0
      const start = innerStart + sent.start + lead
      const end = innerStart + sent.end - trail
      if (end <= start) continue
      const body = lane.masked.slice(start, end)
      if (!HAS_WORD.test(body)) continue
      entries.push({
        start,
        end,
        body,
        scoreText: body.replace(EMPHASIS_CHARS, ' '),
        quoteStart,
        quoteEnd,
      })
    }
  }
  return entries
}

/**
 * Deduplicated quoted dialogue texts ready to piggyback onto the pass-1 model batch.
 * @param {string} text
 * @param {Settings} settings
 * @returns {string[]}
 */
function dialogueScoreBodies(text, settings) {
  if (
    !settings.useDefaultWords ||
    !HAS_QUOTE_CHAR.test(text) ||
    !hasAnyFusionPack(fusionPacks(settings))
  )
    return []
  const lane = parseMarkup(text, {
    opaqueTags: settings.opaqueTags,
    scorchOpaque: settings.scorchOpaque,
    cleanTrackers: settings.cleanTrackers,
  }).lane(LANES.scorch)
  if (lane.quotes.length === 0) return []
  return [...new Set(dialogueSentencesOf(lane).map((entry) => entry.scoreText))]
}

/**
 * Whether existing matches already cover the entire word span `[start, end]`.
 * @param {readonly Match[]} resolved
 * @param {number} start
 * @param {number} end
 * @returns {boolean}
 */
function fullyCoveredBy(resolved, start, end) {
  return resolved.some((match) => match.start <= start && match.end >= end)
}

/**
 * Whether `resolved` already has a match inside `[sentStart, sentEnd]` that extends outside
 * `[cutStart, cutEnd]` (or already supplies a `safeTrim` on the same span). Skipping a partial
 * `safeTrim` here avoids breaking whole-sentence Scorch verdicts on the surviving prefix.
 * @param {readonly Match[]} resolved
 * @param {number} sentStart
 * @param {number} sentEnd
 * @param {number} cutStart
 * @param {number} cutEnd
 * @returns {boolean}
 */
function conflictsWithExisting(resolved, sentStart, sentEnd, cutStart, cutEnd) {
  return resolved.some((match) => {
    if (!overlaps(match.start, match.end, sentStart, sentEnd)) return false
    if (match.safeTrim && overlaps(match.start, match.end, cutStart, cutEnd)) return true
    return match.start < cutStart || match.end > cutEnd
  })
}

/**
 * Extract sentence-local UD tokens from an already-parsed enclosing sentence in `udBySentence`
 * when every non-punctuation token in `[entry.start, entry.end]` keeps its head inside the slice.
 * @param {DialogueSentenceEntry} entry
 * @param {readonly Sentence[]} allSentences
 * @param {readonly (UdToken[] | undefined)[]} udBySentence
 * @returns {{ localTokens: UdToken[], docTokens: UdToken[] } | null}
 */
function reuseParsedDialogueTokens(entry, allSentences, udBySentence) {
  const sentIdx = allSentences.findIndex((s) => entry.start >= s.start && entry.end <= s.end)
  if (sentIdx < 0) return null
  const parent = udBySentence[sentIdx]
  if (!parent?.length) return null
  /** @type {number[]} */
  const keptIdxs = []
  /** @type {Map<number, number>} */
  const remap = new Map()
  for (let i = 0; i < parent.length; i++) {
    const tok = parent[i]
    if (tok.start >= entry.start && tok.end <= entry.end) {
      remap.set(i + 1, keptIdxs.length + 1)
      keptIdxs.push(i)
    }
  }
  if (keptIdxs.length === 0) return null
  for (const idx of keptIdxs) {
    const tok = parent[idx]
    if (tok.upos === 'PUNCT' || tok.head === 0) continue
    if (!remap.has(tok.head)) return null
  }
  /** @type {UdToken[]} */
  const docTokens = keptIdxs.map((idx) => {
    const tok = parent[idx]
    return {
      ...tok,
      head: tok.head === 0 ? 0 : (remap.get(tok.head) ?? 0),
    }
  })
  /** @type {UdToken[]} */
  const localTokens = docTokens.map((tok) => ({
    ...tok,
    start: tok.start - entry.start,
    end: tok.end - entry.start,
  }))
  selectUdEmbeddings(parent, keptIdxs, [docTokens, localTokens])
  return { localTokens, docTokens }
}

/**
 * Score candidate dialogue texts using batch prefetch when available, or sequentially for lone scorers.
 * @param {readonly string[]} texts
 * @param {Score} score
 * @returns {Promise<ScoredPiece[][]>}
 */
async function scoreDialogueTexts(texts, score) {
  if (texts.length === 0) return []
  try {
    if (score.prefetch) {
      await score.prefetch([...texts])
      return await Promise.all(texts.map((value) => score(value)))
    }
    /** @type {ScoredPiece[][]} */
    const out = []
    for (const value of texts) {
      // biome-ignore lint/performance/noAwaitInLoops: lone scorers without batch/prefetch run sequentially
      out.push(await score(value))
    }
    return out
  } catch (error) {
    if (
      error !== null &&
      typeof error === 'object' &&
      /** @type {import('../core/types.js').CodedError} */ (error).code === 'REDPEN_ASSET'
    )
      throw error
    return []
  }
}

/**
 * Whether a proposed dialogue cut is suppressed by trope, surface, or contained-lemma ignore rules.
 * @param {Match} hit
 * @param {string} surface
 * @param {Lane} lane
 * @param {ReadonlySet<string>} ignored
 * @param {readonly AnnotatedPiece[]} tagged
 * @param {ReadonlySet<string>} authoredPatterns
 * @returns {boolean}
 */
function isDialogueHitIgnored(hit, surface, lane, ignored, tagged, authoredPatterns) {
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
 * Strongest triggered dialogue snowball hit overlapping `[docStart, docEnd]`, if any.
 * @param {readonly SnowballTriple[]} triples
 * @param {ReadonlyMap<string, SnowballVerdict>} verdicts
 * @param {ReadonlySet<number>} excludedRoots
 * @param {number} docStart
 * @param {number} docEnd
 * @returns {DialogueSnowballHit | null}
 */
function snowballHitInSpan(triples, verdicts, excludedRoots, docStart, docEnd) {
  /** @type {{ hit: DialogueSnowballHit, score: number } | null} */
  let best = null
  for (const triple of triples) {
    if (excludedRoots.has(triple.clauseRootIdx)) continue
    if (!overlaps(triple.start, triple.end, docStart, docEnd)) continue
    const verdict = verdicts.get(triple.key)
    if (!verdict?.triggered) continue
    if (best && verdict.score <= best.score) continue
    best = {
      score: verdict.score,
      hit: {
        pack: triple.anatomy ? 'body' : 'melodrama',
        ...(verdict.repeatFrom !== undefined ? { repeatFrom: verdict.repeatFrom } : {}),
        ...(verdict.repeatSwipes !== undefined ? { repeatSwipes: verdict.repeatSwipes } : {}),
      },
    }
  }
  return best?.hit ?? null
}

/**
 * Build one Two-Key Dialogue match record.
 * @param {number} start
 * @param {number} end
 * @param {DialoguePriorHit} prior
 * @param {boolean} safeTrim
 * @returns {Match}
 */
function makeDialogueMatch(start, end, prior, safeTrim) {
  const hit = tropeHit(start, end, 'dialogue-slop')
  hit.pack = prior.pack
  hit.tier = prior.reason === 'snowball' ? 'repeat' : 'first'
  if (safeTrim) hit.safeTrim = true
  if (prior.repeatSwipes !== undefined) hit.repeatSwipes = prior.repeatSwipes
  else if (prior.repeatFrom !== undefined) hit.repeatFrom = prior.repeatFrom
  return hit
}

/**
 * Shared Two-Key + boundary + conflict + ignore verification for one detachable partial span.
 * @param {{
 *   candidate: ScoredDialogueEntry,
 *   localTokens: UdToken[],
 *   docTokens: UdToken[],
 *   pieceMap: ReadonlyMap<string, AnnotatedPiece>,
 *   triples: SnowballTriple[],
 *   verdicts: ReadonlyMap<string, SnowballVerdict>,
 *   excludedRoots: ReadonlySet<number>,
 *   resolved: readonly Match[],
 *   lane: Lane,
 *   packs: FramePacks,
 *   dThreshold: number,
 *   dTokenFloor: number,
 *   ignored: ReadonlySet<string>,
 *   tagged: readonly AnnotatedPiece[],
 *   authoredPatterns: ReadonlySet<string>,
 *   extraPrior?: import('../scorch/dialogue-priors.js').ExtraDialoguePrior,
 * }} ctx
 * @param {Span} span
 * @returns {Match | null}
 */
function verifyPartialSpan(ctx, span) {
  const {
    candidate: { entry },
    docTokens,
    pieceMap,
    triples,
    verdicts,
    excludedRoots,
    resolved,
    lane,
    packs,
    ignored,
    tagged,
    authoredPatterns,
    extraPrior,
  } = ctx
  const slice = entry.body.slice(span.start, span.end)
  if (DIALOGUE_BOUNDARY_GUARD.test(slice)) return null
  const docStart = entry.start + span.start
  const docEnd = entry.start + span.end
  if (conflictsWithExisting(resolved, entry.start, entry.end, docStart, docEnd)) return null
  const snowball = snowballHitInSpan(triples, verdicts, excludedRoots, docStart, docEnd)
  const prior = dialogueClausePrior({
    tokens: docTokens,
    span: { start: docStart, end: docEnd },
    pieceMap,
    body: lane.masked,
    packs,
    snowball,
    extraPrior,
  })
  if (!prior) return null
  const hit = makeDialogueMatch(docStart, docEnd, prior, true)
  return isDialogueHitIgnored(hit, slice, lane, ignored, tagged, authoredPatterns) ? null : hit
}

/**
 * Try detachable trailing UD subtrees (outermost first) for a clean partial dialogue trim.
 * @param {Parameters<typeof verifyPartialSpan>[0]} ctx
 * @returns {Match | null}
 */
function tryTailCut(ctx) {
  const {
    candidate: { entry, pieces },
    localTokens,
    dThreshold,
    dTokenFloor,
  } = ctx
  const tails = subtreeTailCandidates(
    entry.scoreText,
    localTokens,
    pieces,
    0,
    dTokenFloor,
    dThreshold,
  )
  for (const fallback of punctTailCandidates(pieces, localTokens, 0, dTokenFloor)) {
    if (
      spanStats(pieces, fallback).peak >= dThreshold &&
      !tails.some((other) => other.start === fallback.start && other.end === fallback.end)
    ) {
      tails.push(fallback)
    }
  }
  tails.sort((a, b) => a.start - b.start)
  const words = wordPieces(pieces)
  for (const span of tails) {
    if (spanStats(pieces, span).peak < dThreshold) continue
    if (words.filter((w) => w.end <= span.start).length < MIN_WORDS_KEPT) continue
    if (tailStrands(localTokens, span)) continue
    const hit = verifyPartialSpan(ctx, span)
    if (hit) return hit
  }
  return null
}

/**
 * Try detachable leading UD subtrees for a clean partial dialogue trim.
 * @param {Parameters<typeof verifyPartialSpan>[0]} ctx
 * @returns {Match | null}
 */
function tryHeadCut(ctx) {
  const {
    candidate: { entry, pieces },
    localTokens,
    dThreshold,
    dTokenFloor,
  } = ctx
  const heads = subtreeHeadCandidates(entry.scoreText, localTokens, pieces, dTokenFloor, dThreshold)
  for (const span of heads) {
    if (spanStats(pieces, span).peak < dThreshold) continue
    const deleted = tokensInSpan(localTokens, span)
    if (!keptTokensHaveVerb(localTokens, deleted) || tailStrands(localTokens, span)) continue
    const hit = verifyPartialSpan(ctx, span)
    if (hit) return hit
  }
  return null
}

/**
 * Evaluate a whole dialogue sentence cut when no narrower subtree cut applies.
 * @param {Parameters<typeof tryTailCut>[0]} ctx
 * @returns {Match | null}
 */
function tryWholeCut(ctx) {
  const {
    candidate: { entry, pieces, summary },
    docTokens,
    pieceMap,
    triples,
    verdicts,
    excludedRoots,
    lane,
    packs,
    dThreshold,
    ignored,
    tagged,
    authoredPatterns,
    extraPrior,
  } = ctx
  if (DIALOGUE_BOUNDARY_GUARD.test(entry.body)) return null
  const fullSpan = { start: 0, end: entry.body.length }
  const stats = spanStats(pieces, fullSpan)
  const strongWhole =
    summary.hotCount * 2 >= summary.wordCount || stats.mean >= Math.max(0.55, dThreshold - 0.25)
  if (!strongWhole) return null
  const snowball = snowballHitInSpan(triples, verdicts, excludedRoots, entry.start, entry.end)
  const prior = dialogueClausePrior({
    tokens: docTokens,
    span: { start: entry.start, end: entry.end },
    pieceMap,
    body: lane.masked,
    packs,
    snowball,
    extraPrior,
  })
  if (!prior) return null
  const hit = makeDialogueMatch(entry.start, entry.end, prior, false)
  if (isDialogueHitIgnored(hit, entry.body, lane, ignored, tagged, authoredPatterns)) return null
  return hit
}

/**
 * Collect optional dialogue snowball verdicts across hot candidates in one batched UD pass.
 * @param {readonly { entry: DialogueSentenceEntry, docTokens: UdToken[] }[]} hotParsed
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {Lane} lane
 * @param {Settings} settings
 * @param {string[]} priors
 * @param {UdParse} udParse
 * @param {boolean} hasSnowball
 */
async function dialogueSnowballFor(
  hotParsed,
  pieceMap,
  lane,
  settings,
  priors,
  udParse,
  hasSnowball,
) {
  /** @type {SnowballTriple[][]} */
  const triplesByEntry = hotParsed.map(() => [])
  /** @type {Map<string, SnowballVerdict>} */
  let verdicts = new Map()
  /** @type {Set<string>} */
  let userKeys = new Set()
  if (!hasSnowball) return { triplesByEntry, verdicts, userKeys }
  /** @type {SnowballTriple[]} */
  const allTriples = []
  hotParsed.forEach(({ entry, docTokens }, idx) => {
    const extracted = extractSentenceTriples(docTokens, pieceMap, lane.masked, {
      start: entry.start,
      end: entry.end,
    })
    triplesByEntry[idx] = extracted
    allTriples.push(...extracted)
  })
  if (allTriples.length === 0) return { triplesByEntry, verdicts, userKeys }
  const evidence = await collectSnowballEvidence({
    currentTriples: allTriples,
    priors,
    alternateSwipes: settings.alternateSwipes ?? [],
    userExclusions: settings.ticExclusions ?? [],
    opaqueTags: settings.opaqueTags,
    udParse,
    sliceOf: (source, stemRe) => {
      if (typeof source !== 'string' || !HAS_QUOTE_CHAR.test(source)) return []
      const sourceLane = parseMarkup(source, { opaqueTags: settings.opaqueTags }).lane(LANES.scorch)
      return dialogueSentencesOf(sourceLane)
        .map((entry) => entry.body)
        .filter((slice) => stemRe.test(slice))
    },
    minPriors: 2,
    burstThreshold: DIALOGUE_SNOWBALL_BURST,
  })

  ;({ verdicts, userKeys } = evidence)
  return { triplesByEntry, verdicts, userKeys }
}

/**
 * Parse hot dialogue candidates in one batched UD call, reusing `udBySentence` whenever available
 * and backfilling standalone quote parses so downstream Scorch guards avoid re-parsing them.
 * @param {readonly ScoredDialogueEntry[]} hotCandidates
 * @param {readonly Sentence[]} allSentences
 * @param {(UdToken[] | undefined)[]} udBySentence
 * @param {Lane} lane
 * @param {UdParse} udParse
 */
async function parseHotCandidates(hotCandidates, allSentences, udBySentence, lane, udParse) {
  const reused = hotCandidates.map((item) =>
    reuseParsedDialogueTokens(item.entry, allSentences, udBySentence),
  )
  /** @type {number[]} */
  const missingIdxs = []
  reused.forEach((hit, idx) => {
    if (!hit) missingIdxs.push(idx)
  })
  const freshlyParsed =
    missingIdxs.length > 0
      ? await udParse(missingIdxs.map((idx) => hotCandidates[idx].entry.scoreText))
      : []
  /** @type {Map<number, UdToken[]>} */
  const freshMap = new Map()
  missingIdxs.forEach((idx, at) => {
    freshMap.set(idx, freshlyParsed[at] ?? [])
  })
  return hotCandidates.map((item, idx) => {
    const cached = reused[idx]
    if (cached) return { candidate: item, entry: item.entry, ...cached }
    const localTokens = freshMap.get(idx) ?? []
    const docTokens = localTokens.map((tok) => ({
      ...tok,
      start: tok.start + item.entry.start,
      end: tok.end + item.entry.start,
    }))
    copyUdEmbeddings(localTokens, docTokens)
    const sentIdx = allSentences.findIndex(
      (s) =>
        item.entry.start >= s.start &&
        item.entry.end <= s.end &&
        !HAS_WORD.test(lane.masked.slice(s.start, item.entry.start)) &&
        !HAS_WORD.test(lane.masked.slice(item.entry.end, s.end)),
    )
    if (sentIdx >= 0 && !udBySentence[sentIdx]?.length && docTokens.length > 0) {
      udBySentence[sentIdx] = docTokens
    }
    return { candidate: item, entry: item.entry, localTokens, docTokens }
  })
}

/**
 * Run Two-Key Dialogue Scoring on quoted sentences in `lane` and append validated cuts to `resolved`.
 * @param {{
 *   resolved: Match[],
 *   lane: Lane,
 *   settings: Settings,
 *   priors: string[],
 *   ignored: ReadonlySet<string>,
 *   authoredPatterns: ReadonlySet<string>,
 *   tagged: readonly AnnotatedPiece[],
 *   allSentences?: readonly Sentence[],
 *   udParse?: UdParse,
 *   udBySentence?: (UdToken[] | undefined)[],
 *   score?: Score,
 * }} input
 */
async function addDialogueFusion({
  resolved,
  lane,
  settings,
  priors,
  ignored,
  authoredPatterns,
  tagged,
  allSentences = [],
  udParse,
  udBySentence = [],
  score,
}) {
  if (!score || !udParse || lane.quotes.length === 0) return
  const packs = fusionPacks(settings)
  if (!hasAnyFusionPack(packs)) return
  const rawEntries = dialogueSentencesOf(lane).filter(
    (entry) => !fullyCoveredBy(resolved, entry.start, entry.end),
  )
  if (rawEntries.length === 0) return
  const hasSnowball =
    Boolean(packs.body || packs.melodrama) &&
    (priors.length >= 2 || (settings.alternateSwipes?.length ?? 0) >= 2)
  const hasNeuralHead = typeof udParse.embed === 'function'
  const toScore =
    score.prefetch || hasNeuralHead
      ? rawEntries
      : rawEntries.filter((entry) => hasSnowball || hasDialoguePriorHint(entry.body, packs))
  if (toScore.length === 0) return
  const scoredList = await scoreDialogueTexts(
    toScore.map((entry) => entry.scoreText),
    score,
  )
  const dThreshold = dialogueThreshold(settings.threshold)
  const dTokenFloor = spanFloor(dThreshold)
  const hotCandidates = toScore.flatMap((entry, idx) => {
    const pieces = scoredList[idx] ?? []
    const summary = scoreSummary(pieces, dTokenFloor)
    if (summary.top < dThreshold) return []
    if (!hasSnowball && !hasNeuralHead && !hasDialoguePriorHint(entry.body, packs)) return []
    return [{ entry, pieces, summary }]
  })
  if (hotCandidates.length === 0) return
  const hotParsed = await parseHotCandidates(
    hotCandidates,
    allSentences,
    udBySentence,
    lane,
    udParse,
  )
  const { head, bank } = hasNeuralHead ? await loadSemanticAssets() : { head: null, bank: null }
  const customPrototypes = settings.customPrototypes ?? []
  const extraPrior =
    head || bank || customPrototypes.length > 0
      ? createDialogueExtraPrior({ head, bank, packs, customPrototypes })
      : undefined
  const pieceMap = buildPieceMap(tagged)
  const { triplesByEntry, verdicts, userKeys } = await dialogueSnowballFor(
    hotParsed,
    pieceMap,
    lane,
    settings,
    priors,
    udParse,
    hasSnowball,
  )
  hotParsed.forEach(({ candidate, localTokens, docTokens }, idx) => {
    if (localTokens.length === 0) return
    const triples = triplesByEntry[idx]
    /** @type {Set<number>} */
    const excludedRoots = new Set()
    for (const triple of triples) {
      if (userKeys.has(triple.key)) excludedRoots.add(triple.clauseRootIdx)
    }
    const ctx = {
      candidate,
      localTokens,
      docTokens,
      pieceMap,
      triples,
      verdicts,
      excludedRoots,
      resolved,
      lane,
      packs,
      dThreshold,
      dTokenFloor,
      ignored,
      tagged,
      authoredPatterns,
      extraPrior,
    }
    const hit = tryTailCut(ctx) ?? tryHeadCut(ctx) ?? tryWholeCut(ctx)
    if (hit) resolved.push(hit)
  })
}

export { addDialogueFusion, dialogueScoreBodies, dialogueSentencesOf }
