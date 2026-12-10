// @ts-strict

/** @typedef {import('./types.js').Range} Range */
/** @typedef {import('./types.js').ReadonlyRange} ReadonlyRange */
/** @typedef {import('./types.js').Score} Score */
/** @typedef {import('./types.js').ScoredPiece} ScoredPiece */
/** @typedef {import('./types.js').ScorchPiece} ScorchPiece */
/** @typedef {import('./types.js').Sentence} Sentence */
/** @typedef {import('./types.js').Settings} Settings */
/** @typedef {import('./types.js').ModelDecision} ModelDecision */
/** @typedef {import('./types.js').ScorchDecision} ScorchDecision */
/** @typedef {import('./types.js').WhyHit} WhyHit */
/** @typedef {import('./types.js').ScorchWhy} ScorchWhy */
/** @typedef {import('./types.js').Cut} Cut */
/** @typedef {import('./types.js').Match} Match */
/** @typedef {import('./types.js').ModelContext} ModelContext */
/** @typedef {import('./types.js').ScorchContext} ScorchContext */

import {
  capitaliseAttributions,
  capitaliseHeads,
  capitaliseScorchHeads,
  cleanup,
  mapSpans,
} from './cut-finish.js'
import { modelCuts } from './cut-model.js'
import { scorchDecide } from './cut-scorch.js'
import { overlapsGuarded } from './cut-text.js'
import { guardsOf } from './scorch-guards.js'
import { scorchContext } from './scorch-match.js'
import { effectiveOpaqueTags, splitList } from './lists.js'
import { removeRanges } from './markup.js'
import { HAS_WORD, mergeRanges } from './text.js'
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
 * @param {Range} span
 * @param {Range} outer
 * @returns {boolean}
 */
function insideSpan(span, outer) {
  return span[0] >= outer[0] && span[1] <= outer[1]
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
 * @param {Partial<Settings>} [settings]
 * @returns {Settings}
 */
function configOf(settings) {
  return { ...DEFAULTS, ...settings, opaqueTags: effectiveOpaqueTags(settings ?? {}) }
}

/**
 * Why payload for one merged scorch range: matches overlapping it dedupe by span (first registration wins), read in span order, and guards union in report order.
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
      const key = `${match.start}:${match.end}`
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
      ...(match.lemma ? { lemma: match.lemma } : {}),
    })),
    verdict: contributors.some((entry) => entry.whole) ? 'whole' : 'partial',
    guards: guardsOf(picked),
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
 * Scorch ranges and cuts for `text`, kept apart from removal so both lanes apply in one owned sequence.
 * @param {string} text
 * @param {Settings} settings
 * @param {((start: number, end: number) => string)} [surface] Slices lane-text ranges in original coordinates; defaults to the lane text itself.
 * @returns {Promise<{ cuts: Cut[], ranges: Range[] }>}
 */
async function scorchPlan(text, settings, surface) {
  const context = await scorchContext(text, settings)
  if (!context) return { cuts: [], ranges: [] }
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
  if (ranges.length === 0) return { cuts: [], ranges: [] }

  const cuts = ranges
    .map(([start, end]) => ({
      ...cutOf(text, 'scorch', [start, end]),
      why: whyFor(planned, text, start, end, surface),
    }))
    .filter((cut) => cut.removed)
  if (cuts.length === 0) return { cuts: [], ranges: [] }
  return { cuts, ranges }
}

/**
 * Report entries in original coordinates: model entries (a `both` cut reports head and tail separately) minus any a scorch `whole` span encloses, then scorch entries mapped back through the model removal with `removed` recomputed from the original so casing the head pass changed cannot break slice(span) === removed.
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
  const scorchReport = scorchCuts.map((cut) => {
    const span = /** @type {Range} */ (mapSpans(text, dropped, [cut.span])[0])
    const trimmed = cutOf(text, 'scorch', span)
    return { ...cut, span: trimmed.span, removed: trimmed.removed }
  })
  const wholeSpans = scorchReport
    .filter((cut) => cut.why?.verdict === 'whole')
    .map((cut) => cut.span)
  return [
    ...modelReport.filter((cut) => !wholeSpans.some((outer) => insideSpan(cut.span, outer))),
    ...scorchReport,
  ]
}
/**
 * Post-cut sequence: remove model ranges, capitalise what a head cut orphaned, plan scorch on the remainder, remove those, capitalise what a fallen quote orphaned, run cleanup, and map scorch spans back through the model removal. A remnant that empties the reply, loses every word, or changes nothing reverts to `text`. Scorch `whole` spans that enclose a model span drop that model entry from the report.
 * @param {string} text
 * @param {ModelDecision[]} model
 * @param {Settings} settings
 * @returns {Promise<{ text: string, cuts: Cut[], spans: Range[], failed: boolean }>}
 */
async function applyCuts(text, model, settings) {
  const modelRanges = model.flatMap((cut) => cut.ranges)
  const heads = model.flatMap((cut) =>
    cut.kind === 'head' || cut.kind === 'both' ? [cut.ranges[0]] : [],
  )
  const removal = modelRanges.length > 0 ? removeRanges(text, modelRanges) : null
  const intermediate = removal ? capitaliseHeads(text, heads, modelRanges, removal) : text
  const dropped = removal?.dropped ?? []
  const scorched = await scorchPlan(intermediate, settings, (start, end) => {
    const [mapped] = mapSpans(text, dropped, /** @type {Range[]} */ ([[start, end]]))
    return mapped ? text.slice(mapped[0], mapped[1]) : ''
  })
  let cutText = intermediate
  if (scorched.ranges.length > 0) {
    const scorchRemoval = removeRanges(intermediate, scorched.ranges)
    const attributed = capitaliseAttributions(intermediate, scorched.ranges, scorchRemoval)
    cutText = capitaliseScorchHeads(intermediate, scorched.ranges, {
      text: attributed,
      dropped: scorchRemoval.dropped,
    })
  }
  const cuts = reportCuts(text, model, scorched.cuts, dropped)
  if (cuts.length === 0) return { text, cuts: [], spans: [], failed: false }

  const result = cleanup(cutText, settings.opaqueTags ?? [])
  if (!result) return { text, cuts: [], spans: [], failed: false }
  if (!HAS_WORD.test(result) && HAS_WORD.test(text))
    return { text, cuts: [], spans: [], failed: false }
  if (result === text) return { text, cuts: [], spans: [], failed: false }
  const spans = mergeRanges([...modelRanges, ...mapSpans(text, dropped, scorched.ranges)])
  return { text: result, cuts, spans, failed: false }
}

/**
 * @param {string} text
 * @param {Score} score
 * @param {Partial<Settings>} [settings]
 * @returns {Promise<{ text: string, cuts: Cut[], spans: Range[], failed: boolean }>}
 */
export async function redpen(text, score, settings = DEFAULTS) {
  const config = configOf(settings)
  /** @type {ModelDecision[]} */
  let model
  try {
    model = await modelCuts(text, score, config)
  } catch (error) {
    // biome-ignore lint/suspicious/noConsole: a scorer failure must stay visible to the host user because the host gives no other error channel here
    console.error('redpen: scorer failed', error)
    return { text, cuts: [], spans: [], failed: true }
  }
  return applyCuts(text, model, config)
}

/** @type {Readonly<Settings>} */
export const DEFAULTS = Object.freeze({
  threshold: 0.95,
  maxCutFraction: 0.3,
  cutSentences: true,
  cutTails: true,
  scorchFallback: 0.35,
  useDefaultWords: true,
  customWords: '',
  useDefaultOpaqueTags: true,
  customOpaqueTags: '',
  scorchOpaque: false,
  packQuotes: true,
  packBody: true,
  packErotica: false,
  packAggressive: false,
})

/**
 * Fingerprint over every DEFAULTS field plus the derived effective
 * opaque list, so a new setting joins clean-record rescans without a
 * second list to update. String and array settings are lists; they
 * normalize through `splitList`, so spellings of one list fingerprint
 * alike.
 * @param {Partial<Settings>} [settings]
 * @returns {string}
 */
export function fingerprintOf(settings) {
  const config = configOf(settings)
  return JSON.stringify(
    [...Object.keys(DEFAULTS), 'opaqueTags'].map((name) => {
      const value = config[/** @type {keyof Settings} */ (name)]
      return typeof value === 'string' || Array.isArray(value) ? splitList(value) : value
    }),
  )
}
