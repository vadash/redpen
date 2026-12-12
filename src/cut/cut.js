// @ts-strict

/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').Score} Score */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('../core/types.js').ModelDecision} ModelDecision */
/** @typedef {import('../core/types.js').Cut} Cut */
/** @typedef {import('../core/types.js').ReadonlyRange} ReadonlyRange */
/**
 * @typedef {Object} KeptSegment
 * @property {number} origStart
 * @property {number} interStart
 * @property {number} interEnd
 */

import {
  capitaliseAttributions,
  capitaliseHeads,
  capitaliseScorchHeads,
  shiftedIndex,
} from './cut-capitalise.js'
import { cleanup } from './cut-cleanup.js'
import { modelCuts } from './cut-model.js'
import { plan } from './cut-scorch.js'
import { effectiveOpaqueTags, splitList } from '../lists/lists.js'
import { LANES, parseMarkup, removeRanges } from '../core/markup.js'
import { HAS_WORD, blankRanges, mergeRanges, subtractRanges } from '../core/text.js'

/**
 * Ranges indexing the text with `dropped` removed, back in original
 * coordinates. Removal holds markup bytes in place even inside a
 * dropped range, so kept segments follow the ranges actually dropped.
 * Range ends map inclusively, so an end on a segment joint stays with
 * the segment it closes.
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
 * Slicer for ranges indexing the text with `dropped` removed: slices the
 * original text, so casing a removal in the intermediate text cannot
 * change the hit text.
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
 * One report entry for `span`: `removed` is the trimmed original slice, so slice(span) reconciles with `removed` up to surrounding whitespace.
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
 * @returns {Settings}
 */
function configOf(settings) {
  return { ...DEFAULTS, ...settings, opaqueTags: effectiveOpaqueTags(settings ?? {}) }
}

/**
 * Report entries in original coordinates: model entries (a `both` cut reports head and tail separately) minus any a scorch span overlaps, then scorch entries mapped back through the model removal with `removed` recomputed from the original so casing the head pass changed cannot break slice(span) === removed. Scorch spans split at model-removal seams: a partial match in the intermediate text can join kept text on either side of a dropped model range, and `mapSpans` alone would wrap it across the gap, overlapping the model entry for the gap. A `whole` span promoted over the remainder splits the same way, so the enclosed model cut keeps its own entry instead of being subsumed into the scorch hit.
 * @param {string} text
 * @param {ModelDecision[]} model
 * @param {Cut[]} scorchCuts
 * @param {Range[]} dropped
 * @returns {Cut[]}
 */
function reportCuts(text, model, scorchCuts, dropped) {
  const modelReport = model.flatMap((cut) =>
    cut.kind === 'both'
      ? cut.ranges.map(([start, end], at) =>
          cutOf(text, at === 0 ? 'head' : 'tail', [start, end], cut.score),
        )
      : [cutOf(text, cut.kind, cut.ranges[0], cut.score)],
  )
  // A seam piece holding only tag bytes (`<em class="x">`) has no word
  // outside markup, even though the tag letters pass a raw HAS_WORD test.
  const masked = blankRanges(text, parseMarkup(text).lane(LANES.scorch).tokenRanges)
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
 * Post-cut sequence: remove model ranges, capitalise what a head cut orphaned, plan scorch on the remainder, remove those, capitalise what a fallen quote orphaned, run cleanup, and map scorch spans back through the model removal. A remnant that empties the reply, loses every word, or changes nothing reverts to `text`. Scorch spans split at model-removal seams in the report, so a model cut enclosed by a scorch `whole` promotion keeps its own entry.
 * @param {string} text
 * @param {ModelDecision[]} model
 * @param {Settings} settings
 * @param {string[]} [priors] Previous replies' texts for the repeat gate, applied after the model lane.
 * @param {import('../core/types.js').UdParse} [udParse] UD parser for scorch arc verdicts.
 * @returns {Promise<{ text: string, cuts: Cut[], spans: Range[], failed: boolean }>}
 */
async function applyCuts(text, model, settings, priors, udParse) {
  const modelRanges = model.flatMap((cut) => cut.ranges)
  const heads = model.flatMap((cut) =>
    cut.kind === 'head' || cut.kind === 'both' ? [cut.ranges[0]] : [],
  )
  const removal = modelRanges.length > 0 ? removeRanges(text, modelRanges) : null
  const intermediate = removal ? capitaliseHeads(text, heads, modelRanges, removal) : text
  const dropped = removal?.dropped ?? []
  const planned = await plan(
    intermediate,
    settings,
    originalSurface(text, dropped),
    priors,
    udParse,
  )
  const scorchCuts = planned.ranges
    .map((range, at) => ({ ...cutOf(intermediate, 'scorch', range), why: planned.whys[at] }))
    .filter((cut) => cut.removed)
  const scorchRanges = scorchCuts.length > 0 ? planned.ranges : []
  let cutText = intermediate
  /** @type {Range[]} */
  let scorchDropped = []
  if (scorchRanges.length > 0) {
    const scorchRemoval = removeRanges(intermediate, scorchRanges)
    scorchDropped = scorchRemoval.dropped
    const attributed = capitaliseAttributions(intermediate, scorchRanges, scorchRemoval)
    cutText = capitaliseScorchHeads(intermediate, scorchRanges, {
      text: attributed,
      dropped: scorchRemoval.dropped,
    })
  }
  const cuts = reportCuts(text, model, scorchCuts, dropped)
  if (cuts.length === 0) return { text, cuts: [], spans: [], failed: false }

  // Collapse points in cutText coordinates: where each dropped segment
  // landed after both removals. Cleanup prunes only tags holding a point.
  const cutPoints = [
    ...dropped.map(([from]) => shiftedIndex(scorchDropped, shiftedIndex(dropped, from))),
    ...scorchDropped.map(([from]) => shiftedIndex(scorchDropped, from)),
  ]
  const result = cleanup(
    cutText,
    settings.opaqueTags ?? [],
    settings.scorchOpaque ?? false,
    cutPoints,
  )
  if (!result) return { text, cuts: [], spans: [], failed: false }
  if (!HAS_WORD.test(result) && HAS_WORD.test(text))
    return { text, cuts: [], spans: [], failed: false }
  if (result === text) return { text, cuts: [], spans: [], failed: false }
  const spans = mergeRanges([...modelRanges, ...mapSpans(text, dropped, scorchRanges)])
  return { text: result, cuts, spans, failed: false }
}

/**
 * @param {string} text
 * @param {Score} score
 * @param {Partial<Settings>} [settings]
 * @param {string[]} [priors] Previous eligible replies' texts, already source-selected and windowed by the caller; absent or empty means repeat-gated entries never fire.
 * @returns {Promise<{ text: string, cuts: Cut[], spans: Range[], failed: boolean }>}
 */
export async function redpen(text, score, settings = DEFAULTS, priors = []) {
  const config = configOf(settings)
  /** @type {ModelDecision[]} */
  let model
  try {
    model = await modelCuts(text, score, config)
  } catch (error) {
    // A UD asset failure aborts the operation: no fail-open parse exists.
    if (
      error !== null &&
      typeof error === 'object' &&
      /** @type {{ code?: string }} */ (error).code === 'REDPEN_ASSET'
    )
      throw error
    // biome-ignore lint/suspicious/noConsole: a scorer failure must stay visible to the host user because the host gives no other error channel here
    console.error('redpen: scorer failed', error)
    return { text, cuts: [], spans: [], failed: true }
  }
  return applyCuts(text, model, config, priors, score.udParse)
}

/** @type {Readonly<Settings>} */
export const DEFAULTS = Object.freeze({
  threshold: 0.95,
  maxCutFraction: 0.25,
  cutSentences: true,
  cutTails: true,
  scorchFallback: 0.25,
  useDefaultWords: true,
  customWords: '',
  ignoredKeys: Object.freeze([]),
  useDefaultOpaqueTags: true,
  customOpaqueTags: '',
  scorchOpaque: false,
  packClerical: true,
  packLegal: true,
  packCounting: true,
  packQuips: true,
  packMelodrama: true,
  packBody: true,
  packErotica: true,
})

/**
 * Fingerprint over every DEFAULTS field plus the derived effective
 * opaque list, so a new setting joins clean-record rescans without a
 * second list to update. String and array settings are lists; they
 * normalize through `splitList` and sort, so spellings of one list and
 * `ignoredKeys` insertion orders fingerprint alike (a clean record under
 * the same ignore set in another order must not rescan).
 * @param {Partial<Settings>} [settings]
 * @returns {string}
 */
export function fingerprintOf(settings) {
  const config = configOf(settings)
  return JSON.stringify(
    [...Object.keys(DEFAULTS), 'opaqueTags'].map((name) => {
      const value = config[/** @type {keyof Settings} */ (name)]
      return typeof value === 'string' || Array.isArray(value) ? splitList(value).sort() : value
    }),
  )
}
