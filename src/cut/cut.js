// @ts-strict

/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').Score} Score */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {Settings & { opaqueTags: string[] }} EffectiveSettings */
/** @typedef {import('../core/types.js').ModelDecision} ModelDecision */
/** @typedef {import('../core/types.js').Cut} Cut */
/** @typedef {import('../core/types.js').ReadonlyRange} ReadonlyRange */
/** @typedef {import('../core/types.js').KeptSegment} KeptSegment */
/** @typedef {import('../core/types.js').CodedError} CodedError */

import {
  capitaliseAttributions,
  capitaliseHeads,
  capitaliseScorchHeads,
  shiftedIndex,
} from './cut-capitalise.js'
import { cleanup } from './cut-cleanup.js'
import { dialogueScoreBodies } from './cut-dialogue-fusion.js'
import { modelCuts, modelRecheck } from './cut-model.js'
import { countChars } from './cut-model-budget.js'
import { plan } from './cut-scorch.js'
import { effectiveOpaqueTags, splitList } from '../lists/lists.js'
import { LANES, parseMarkup, removeRanges } from '../core/markup.js'
import { trackerRanges } from '../core/markup-trackers.js'
import { HAS_WORD, blankRanges, mergeRanges, subtractRanges } from '../core/text.js'

/**
 * Whether text holds a word outside markup. Tag names and attributes must not satisfy the anti-empty guard.
 * @param {string} value
 * @param {string | string[]} [opaqueTags]
 * @returns {boolean}
 */
function hasWordOutsideMarkup(value, opaqueTags) {
  return HAS_WORD.test(
    blankRanges(value, parseMarkup(value, { opaqueTags }).lane(LANES.scorch).tokenRanges),
  )
}

/**
 * Removal holds markup bytes in place even inside a dropped range, so kept segments follow the ranges actually dropped. Range ends map inclusively, so an end on a segment joint stays with the segment it closes.
 * @param {string} text
 * @param {Range[]} dropped
 * @param {Range[]} intermediateRanges
 * @returns {Range[]}
 */
function mapSpans(text, dropped, intermediateRanges) {
  if (intermediateRanges.length === 0) return []
  if (dropped.length === 0) return mergeRanges(intermediateRanges)
  /** @type {KeptSegment[]} */
  const segments = []
  let origAt = 0
  let interAt = 0
  for (const [start, end] of dropped) {
    if (start > origAt)
      segments.push({
        origStart: origAt,
        interStart: interAt,
        interEnd: interAt + (start - origAt),
      })
    interAt += start - origAt
    origAt = end
  }
  if (origAt < text.length)
    segments.push({
      origStart: origAt,
      interStart: interAt,
      interEnd: interAt + (text.length - origAt),
    })
  /**
   * @param {number} at
   * @param {boolean} inclusive
   * @returns {number}
   */
  const mapAt = (at, inclusive) => {
    for (const segment of segments) {
      if (inclusive ? at <= segment.interEnd : at < segment.interEnd)
        return segment.origStart + (at - segment.interStart)
    }
    return text.length
  }
  return mergeRanges(
    intermediateRanges.map(
      ([start, end]) => /** @type {Range} */ ([mapAt(start, false), mapAt(end, true)]),
    ),
  )
}

/**
 * Slice original text, so casing a removal in intermediate text cannot change the hit text.
 * @param {string} text
 * @param {Range[]} dropped
 * @returns {(start: number, end: number) => string}
 */
function originalSurface(text, dropped) {
  return (start, end) => {
    const [mapped] = mapSpans(text, dropped, /** @type {Range[]} */ ([[start, end]]))
    return mapped ? text.slice(mapped[0], mapped[1]) : ''
  }
}

/**
 * `removed` is the trimmed original slice, so it reconciles with the slice at `span` up to surrounding whitespace.
 * @param {string} text
 * @param {string} kind
 * @param {Range} span
 * @param {number} [score]
 * @returns {Cut}
 */
function cutOf(text, kind, span, score) {
  const raw = text.slice(span[0], span[1])
  const lead = raw.length - raw.trimStart().length
  const removed = raw.trim()
  return {
    kind,
    ...(score !== undefined ? { score } : {}),
    removed,
    span: /** @type {Range} */ ([span[0] + lead, span[0] + lead + removed.length]),
  }
}

/**
 * @param {Partial<Settings>} [settings]
 * @returns {EffectiveSettings}
 */
function configOf(settings) {
  return { ...DEFAULTS, ...settings, opaqueTags: effectiveOpaqueTags(settings ?? {}) }
}

/**
 * Model entries come first. Scorch spans split at model-removal seams so a partial match cannot wrap across a dropped range and overlap its model entry, and a promoted `whole` span splits the same way so the enclosed model cut keeps its entry. A seam piece with no word outside markup drops, though its tag bytes pass `HAS_WORD`.
 * @param {string} text
 * @param {ModelDecision[]} model
 * @param {Cut[]} scorchCuts
 * @param {Range[]} dropped
 * @returns {Cut[]}
 */
function reportCuts(text, model, scorchCuts, dropped, opaqueTags) {
  const modelReport = model.flatMap((cut) =>
    cut.kind === 'both'
      ? cut.ranges.map(([start, end], at) =>
          cutOf(text, at === 0 ? 'head' : 'tail', [start, end], cut.score),
        )
      : [cutOf(text, cut.kind, cut.ranges[0], cut.score)],
  )
  const masked = blankRanges(text, parseMarkup(text, { opaqueTags }).lane(LANES.scorch).tokenRanges)
  const scorchReport = scorchCuts.flatMap((cut) => {
    const span = /** @type {Range} */ (mapSpans(text, dropped, [cut.span])[0])
    const pieces = subtractRanges([span], dropped)
    return pieces
      .map((piece) => {
        const trimmed = cutOf(text, 'scorch', piece)
        return { ...cut, span: trimmed.span, removed: trimmed.removed }
      })
      .filter((entry) => entry.removed && HAS_WORD.test(masked.slice(entry.span[0], entry.span[1])))
  })
  /**
   * @param {Range} a
   * @param {Range} b
   * @returns {boolean}
   */
  const overlaps = (a, b) => a[0] < b[1] && b[0] < a[1]
  return [
    ...modelReport.filter((cut) => !scorchReport.some((entry) => overlaps(cut.span, entry.span))),
    ...scorchReport,
  ]
}

/**
 * Map recheck decision ranges back through scorch and pass-1 drops into original
 * text coordinates, splitting around any enclosed scorch removal so reported cuts
 * stay disjoint and preserve every scorch entry.
 * @param {string} text
 * @param {string} intermediate
 * @param {ModelDecision[]} recheck
 * @param {Range[]} scorchDropped
 * @param {Range[]} dropped
 * @returns {ModelDecision[]}
 */
function mapRecheckDecisions(text, intermediate, recheck, scorchDropped, dropped) {
  return recheck.flatMap((cut) => {
    const inIntermediate = subtractRanges(
      mapSpans(intermediate, scorchDropped, cut.ranges),
      scorchDropped,
    )
    const inOriginal = subtractRanges(mapSpans(text, dropped, inIntermediate), dropped)
    return inOriginal.map((range) => ({
      kind: cut.kind === 'both' ? 'sentence' : cut.kind,
      score: cut.score,
      ranges: [range],
    }))
  })
}

/**
 * Find character offsets in `cutText` where Scorch partially trimmed prose
 * narration, so a targeted one-sentence model recheck can catch newly exposed slop.
 * @param {string} intermediate
 * @param {Cut[]} scorchCuts
 * @param {Range[]} scorchDropped
 * @param {Range[]} trackers
 * @param {EffectiveSettings} settings
 * @returns {number[]}
 */
function touchedNarrationPoints(intermediate, scorchCuts, scorchDropped, trackers, settings) {
  const partialCuts = scorchCuts.filter((cut) => cut.why?.verdict === 'partial')

  if (partialCuts.length === 0) return []
  const lane = parseMarkup(intermediate, { opaqueTags: settings.opaqueTags }).lane(LANES.model)
  const blocked = [...lane.guarded, ...trackers]
  /** @type {number[]} */
  const points = []
  for (const {
    span: [start, end],
  } of partialCuts) {
    if (blocked.some(([a, b]) => a < end && start < b)) continue
    points.push(shiftedIndex(scorchDropped, start))
  }
  return points
}

/**
 * Remove model ranges, capitalise head orphans, plan scorch on the remainder, remove those, capitalise quote orphans, run cleanup, and map scorch spans back. Collapse points mark where dropped segments landed after removals, and cleanup prunes only tags holding a point.
 * @param {string} text
 * @param {ModelDecision[]} model
 * @param {EffectiveSettings} settings
 * @param {string[] | undefined} priors
 * @param {Score['udParse']} udParse
 * @param {import('../core/types.js').CutAudit | undefined} audit
 * @param {Score} [score]
 */
async function applyCuts(text, model, settings, priors, udParse, audit, score) {
  const modelRanges = model.flatMap((cut) => cut.ranges)
  const { text: intermediate, dropped } = applyModelRemovals(text, model, modelRanges, settings)
  const planned = await plan(
    intermediate,
    settings,
    originalSurface(text, dropped),
    priors,
    udParse,
    audit,
    score,
  )
  const scorchCuts = planned.ranges
    .map((range, at) => ({ ...cutOf(intermediate, 'scorch', range), why: planned.whys[at] }))
    .filter((cut) => cut.removed)
  const scorchRanges = scorchCuts.length > 0 ? planned.ranges : []
  const trackers = settings.cleanTrackers ? trackerRanges(intermediate) : []
  const proseRanges = trackers.length > 0 ? subtractRanges(scorchRanges, trackers) : scorchRanges
  const guarded = trackers.length > 0 ? [...proseRanges, ...trackers] : proseRanges
  const { text: cutText, dropped: scorchDropped } = await applyScorchRemovals(
    intermediate,
    scorchRanges,
    proseRanges,
    guarded,
    settings,
  )
  const post = await applyRecheck(
    text,
    intermediate,
    cutText,
    model,
    scorchCuts,
    scorchDropped,
    dropped,
    trackers,
    settings,
    priors,
    score,
  )
  const cuts = reportCuts(
    text,
    [...model, ...post.mapped],
    scorchCuts,
    dropped,
    settings.opaqueTags,
  )
  if (cuts.length === 0) return { text, cuts: [], spans: [], failed: false }
  const cutPoints = collapsePoints(dropped, scorchDropped, post.dropped, trackers)
  const result =
    cutPoints.length > 0
      ? cleanup(
          post.text,
          settings.opaqueTags ?? [],
          settings.scorchOpaque ?? false,
          cutPoints,
          settings.cleanTrackers,
        )
      : post.text
  if (!result || result === text) return { text, cuts: [], spans: [], failed: false }
  if (
    !hasWordOutsideMarkup(result, settings.opaqueTags) &&
    hasWordOutsideMarkup(text, settings.opaqueTags)
  )
    return { text, cuts: [], spans: [], failed: false }
  const spans = mergeRanges([
    ...modelRanges,
    ...post.mapped.flatMap((cut) => cut.ranges),
    ...mapSpans(text, dropped, scorchRanges),
  ])
  return { text: result, cuts, spans, failed: false }
}

/**
 * Remove pass-1 model ranges and capitalise surviving sentence heads.
 * @param {string} text
 * @param {ModelDecision[]} model
 * @param {Range[]} modelRanges
 * @param {EffectiveSettings} settings
 * @returns {{ text: string, dropped: Range[] }}
 */
function applyModelRemovals(text, model, modelRanges, settings) {
  if (modelRanges.length === 0) return { text, dropped: [] }
  const heads = model.flatMap((cut) =>
    cut.kind === 'head' || cut.kind === 'both' ? [cut.ranges[0]] : [],
  )
  const removal = removeRanges(text, modelRanges)
  const next = capitaliseHeads(
    text,
    heads,
    settings.cleanTrackers ? [...modelRanges, ...trackerRanges(text)] : modelRanges,
    removal,
    settings.opaqueTags,
  )
  return { text: next, dropped: removal.dropped }
}

/**
 * Remove scorch ranges and restore capitalisation on surviving sentence/quote starts.
 * @param {string} intermediate
 * @param {Range[]} scorchRanges
 * @param {Range[]} proseRanges
 * @param {Range[]} guarded
 * @param {EffectiveSettings} settings
 * @returns {Promise<{ text: string, dropped: Range[] }>}
 */
async function applyScorchRemovals(intermediate, scorchRanges, proseRanges, guarded, settings) {
  if (scorchRanges.length === 0) return { text: intermediate, dropped: [] }
  const removal = removeRanges(intermediate, scorchRanges)
  const attributed = await capitaliseAttributions(intermediate, proseRanges, removal, guarded)
  const text = capitaliseScorchHeads(
    intermediate,
    proseRanges,
    { text: attributed, dropped: removal.dropped },
    settings.opaqueTags,
    guarded,
  )
  return { text, dropped: removal.dropped }
}

/**
 * Run targeted one-sentence model recheck after Scorch partial narration trims.
 * @param {string} text
 * @param {string} intermediate
 * @param {string} cutText
 * @param {ModelDecision[]} model
 * @param {Cut[]} scorchCuts
 * @param {Range[]} scorchDropped
 * @param {Range[]} dropped
 * @param {Range[]} trackers
 * @param {EffectiveSettings} settings
 * @param {string[] | undefined} priors
 * @param {Score | undefined} score
 * @returns {Promise<{ text: string, dropped: Range[], mapped: ModelDecision[] }>}
 */
async function applyRecheck(
  text,
  intermediate,
  cutText,
  model,
  scorchCuts,
  scorchDropped,
  dropped,
  trackers,
  settings,
  priors,
  score,
) {
  const empty = { text: cutText, dropped: /** @type {Range[]} */ ([]), mapped: [] }
  if (!score || scorchDropped.length === 0) return empty
  const touched = touchedNarrationPoints(
    intermediate,
    scorchCuts,
    scorchDropped,
    trackers,
    settings,
  )
  if (touched.length === 0) return empty
  const priorSpent = model.reduce(
    (total, cut) =>
      total + cut.ranges.reduce((sum, [a, b]) => sum + countChars(text.slice(a, b)), 0),
    0,
  )
  const recheck = await modelRecheck(cutText, touched, score, settings, priors ?? [], priorSpent)
  const ranges = recheck.flatMap((cut) => cut.ranges)
  if (ranges.length === 0) return empty
  const heads = recheck.flatMap((cut) =>
    cut.kind === 'head' || cut.kind === 'both' ? [cut.ranges[0]] : [],
  )
  const removal = removeRanges(cutText, ranges)
  const nextText = capitaliseHeads(
    cutText,
    heads,
    settings.cleanTrackers ? [...ranges, ...trackerRanges(cutText)] : ranges,
    removal,
    settings.opaqueTags,
  )
  return {
    text: nextText,
    dropped: removal.dropped,
    mapped: mapRecheckDecisions(text, intermediate, recheck, scorchDropped, dropped),
  }
}

/**
 * Shift all prose drop offsets into final cut-text coordinates for tag cleanup.
 * @param {Range[]} dropped
 * @param {Range[]} scorchDropped
 * @param {Range[]} recheckDropped
 * @param {Range[]} trackers
 * @returns {number[]}
 */
function collapsePoints(dropped, scorchDropped, recheckDropped, trackers) {
  return [
    ...dropped.map(([from]) =>
      shiftedIndex(recheckDropped, shiftedIndex(scorchDropped, shiftedIndex(dropped, from))),
    ),
    ...scorchDropped
      .filter(([from]) => !trackers.some(([a, b]) => a <= from && from < b))
      .map(([from]) => shiftedIndex(recheckDropped, shiftedIndex(scorchDropped, from))),
    ...recheckDropped.map(([from]) => shiftedIndex(recheckDropped, from)),
  ]
}

/**
 * A different swipe or user edit can change the cut without a settings change.
 * Keep the source text out of saved records.
 * @param {Settings} settings
 */
function contextKey(settings) {
  let hash = 0
  for (const group of [settings.alternateSwipes, settings.ticExclusions]) {
    hash = Math.imul(hash, 31) + (group?.length ?? 0)
    if (!group) continue
    for (const text of group) {
      hash = Math.imul(hash, 31) + text.length
      for (let at = 0; at < text.length; at++) hash = Math.imul(hash, 31) + text.charCodeAt(at)
    }
  }
  return hash
}

const RULES_REVISION = 12

/**
 * Build a reply-scoped shared scorer that caches both `score` and `udParse` results across
 * narration, Two-Key Dialogue Scoring, and post-scorch recheck, piggybacking quoted dialogue
 * sentences onto the first `score.batch` call so narration and dialogue run in one ONNX batch.
 * @param {string} text
 * @param {Score} score
 * @param {EffectiveSettings} config
 * @returns {Score}
 */
function createSharedScore(text, score, config) {
  /** @type {Map<string, import('../core/types.js').ScoredPiece[]>} */
  const scoreCache = new Map()
  const batchFn = typeof score.batch === 'function' ? score.batch : null
  let pendingDialogue = batchFn ? dialogueScoreBodies(text, config) : []
  /** @param {string[]} texts */
  const fill = async (texts) => {
    if (!batchFn) return
    const extra = pendingDialogue.length > 0 ? pendingDialogue : []
    pendingDialogue = []
    const combined = [...new Set([...texts, ...extra].filter((value) => !scoreCache.has(value)))]
    if (combined.length === 0) return
    const out = await batchFn(combined)
    combined.forEach((value, at) => {
      scoreCache.set(value, out[at] ?? [])
    })
  }
  // Cached scorer serving reply-wide hits before calling through to the base scorer.
  const sharedScore = /** @type {Score} */ (
    async (value) => {
      const hit = scoreCache.get(value)
      if (hit) return hit
      const out = await score(value)
      scoreCache.set(value, out)
      return out
    }
  )
  if (batchFn) {
    sharedScore.batch = async (texts) => {
      await fill(texts)
      return texts.map((value) => scoreCache.get(value) ?? [])
    }
    sharedScore.prefetch = fill
  } else if (score.prefetch) {
    sharedScore.prefetch = score.prefetch
  }
  if (score.udParse) {
    const parse = score.udParse
    /** @type {Map<string, import('../core/types.js').UdToken[]>} */
    const parsed = new Map()
    sharedScore.udParse = async (texts) => {
      const missing = [...new Set(texts.filter((value) => !parsed.has(value)))]
      if (missing.length > 0) {
        const results = await parse(missing)
        missing.forEach((value, at) => {
          parsed.set(value, results[at] ?? [])
        })
      }
      return texts.map((value) => parsed.get(value) ?? [])
    }
    if (parse.embed) sharedScore.udParse.embed = parse.embed
  }
  return sharedScore
}

/**
 * A UD asset failure aborts the operation because no fail-open parse exists. The caller supplies windowed prior replies. Repeats within the reply are eligible even without priors.
 * @param {string} text
 * @param {Score} score
 * @param {Partial<Settings>} [settings]
 * @param {string[]} [priors]
 * @param {import('../core/types.js').CutAudit} [audit] Only the debug export collects rejected candidates.
 * @returns {Promise<{ text: string, cuts: Cut[], spans: Range[], failed: boolean }>}
 */
export async function redpen(text, score, settings, priors, audit) {
  const config = configOf(settings)
  const sharedScore = createSharedScore(text, score, config)
  /** @type {ModelDecision[]} */
  let model
  try {
    model = await modelCuts(text, sharedScore, config, priors ?? [], audit)
  } catch (error) {
    if (
      error !== null &&
      typeof error === 'object' &&
      /** @type {CodedError} */ (error).code === 'REDPEN_ASSET'
    )
      throw error
    // biome-ignore lint/suspicious/noConsole: a scorer failure must stay visible to the host user because the host gives no other error channel here
    console.error('redpen: scorer failed', error)
    return { text, cuts: [], spans: [], failed: true }
  }
  return applyCuts(text, model, config, priors, sharedScore.udParse, audit, sharedScore)
}

/** @type {Readonly<Settings>} */
export const DEFAULTS = Object.freeze({
  threshold: 0.95,
  maxCutFraction: 0.25,
  scorchFallback: 0.35,
  useDefaultWords: true,
  customWords: '',
  customPrototypes: Object.freeze([]),
  ignoredKeys: Object.freeze([]),
  useDefaultOpaqueTags: true,
  customOpaqueTags: '',
  scorchOpaque: false,
  cleanTrackers: false,
  protectSceneProps: false,
  packClerical: true,
  packLegal: true,
  packCounting: true,
  packQuips: true,
  packMelodrama: true,
  packBody: true,
  packErotica: true,
})

/**
 * Fingerprint covers every DEFAULTS field plus derived effective opaque list, so a new setting joins rescans without a second list to update. String and array settings normalize through `splitList` and sort, so spellings of one list and ignore-set orders fingerprint alike.
 * @param {Partial<Settings>} [settings]
 * @returns {string}
 */
export function fingerprintOf(settings) {
  const config = configOf(settings)
  const values = [...Object.keys(DEFAULTS), 'opaqueTags'].map((name) => {
    if (name === 'customPrototypes') {
      return (config.customPrototypes ?? []).map((item) => `${item.id}:${item.vector}`).sort()
    }
    const value = config[/** @type {keyof Settings} */ (name)]
    return typeof value === 'string' || Array.isArray(value) ? splitList(value).sort() : value
  })
  return `${RULES_REVISION}:${contextKey(config)}:${JSON.stringify(values)}`
}
