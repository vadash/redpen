// @ts-strict

/**
 * @typedef {[number, number]} Range
 * @typedef {readonly [number, number]} ReadonlyRange
 * @typedef {Object} Piece
 * @property {string} text
 * @property {number} start
 * @property {number} end
 * @property {boolean} word
 * @typedef {Object} ScoredPiece
 * @property {string} text
 * @property {number} start
 * @property {number} end
 * @property {boolean} word
 * @property {number} prob
 * @typedef {Object} ScorchPiece
 * @property {string} text
 * @property {number} start
 * @property {number} end
 * @property {boolean} word
 * @property {string[]} tags
 * @property {string} lemma
 * @typedef {((text: string) => Promise<ScoredPiece[]> | ScoredPiece[]) & { batch?: (texts: string[]) => Promise<ScoredPiece[][]> }} Score
 * @typedef {Object} Sentence
 * @property {number} start
 * @property {number} end
 * @typedef {Object} Settings
 * @property {number} threshold
 * @property {number} maxCutFraction
 * @property {boolean} cutSentences
 * @property {boolean} cutTails
 * @property {number} scorchFallback
 * @property {boolean} useDefaultWords
 * @property {string | string[]} customWords
 * @property {string | string[]} opaqueTags
 * @property {boolean} [scorchOpaque]
 * @property {boolean} [packQuotes]
 * @property {boolean} [packBody]
 * @property {boolean} [packErotica]
 * @property {boolean} [packAggressive]
 * @typedef {Object} ModelDecision
 * @property {'sentence' | 'tail' | 'head' | 'both'} kind
 * @property {number} score
 * @property {Range[]} ranges
 * @typedef {Object} ScorchDecision
 * @property {boolean} whole
 * @property {Range[]} ranges
 * @property {Match[]} matches
 * @property {string[]} guards
 * @typedef {ModelDecision | ScorchDecision} Decision
 * @typedef {Object} WhyHit
 * @property {string} text
 * @property {string} source
 * @property {string} [lemma]
 * @typedef {Object} ScorchWhy
 * @property {WhyHit[]} hits
 * @property {'partial' | 'whole'} verdict
 * @property {string[]} guards
 * @typedef {Object} Cut
 * @property {string} kind
 * @property {number} [score]
 * @property {string} removed
 * @property {Range} span
 * @property {ScorchWhy} [why]
 * @typedef {Object} Match
 * @property {number} start
 * @property {number} end
 * @property {string} [source]
 * @property {string} [lemma]
 * @typedef {Object} ModelContext
 * @property {string} masked
 * @property {ReadonlyArray<readonly [number, number]>} statuses
 * @property {ReadonlyArray<readonly [number, number]>} quotes
 * @property {string} narration
 * @property {ReadonlyArray<readonly [number, number]>} guarded
 * @property {ReadonlyArray<readonly [number, number]>} tokenRanges
 * @typedef {Object} ScorchContext
 * @property {string} masked
 * @property {ReadonlyArray<readonly [number, number]>} labels
 * @property {ReadonlyArray<readonly [number, number]>} quotes
 * @property {Match[]} matches
 * @property {ScorchPiece[]} found
 * @property {number} fallback
 * @property {ReadonlyArray<readonly [number, number]>} guarded
 * @property {ReadonlyArray<readonly [number, number]>} tokenRanges
 * @typedef {ModelContext | ScorchContext} LaneContext
 * @typedef {Object} Lane
 * @property {(text: string, settings: Settings) => LaneContext | null | Promise<LaneContext | null>} context
 * @property {(sentence: Sentence, context: LaneContext, settings: Settings) => Promise<Decision | Decision[] | null> | Decision | Decision[] | null} decide
 */

import { capitaliseAttributions, capitaliseHeads, cleanup, mapSpans } from './cut-finish.js'
import { modelCuts } from './cut-model.js'
import { GUARD_ORDER, scorchLane } from './cut-scorch.js'
import { HAS_WORD, sentenceDecisions } from './cut-text.js'
import { DEFAULT_OPAQUE, splitList } from './lists.js'
import { removeRanges } from './markup.js'
import { mergeRanges } from './text.js'

/**
 * Why payload for one merged scorch range: the contributing decisions
 * are those whose ranges overlap it, their matches inside it dedupe by
 * span (first registration wins) and read in span order, and the guards
 * union in report order.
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
      if (match.start < start || match.end > end) continue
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
    guards: GUARD_ORDER.filter((guard) => picked.has(guard)),
  }
}

/**
 * Scorch ranges and cuts for `text`. Planning stays apart from the
 * removal step so both lanes apply in one owned sequence and scorch
 * spans map back through the model removal in that same place.
 * @param {string} text
 * @param {Settings} settings
 * @param {((start: number, end: number) => string)} [surface] Slices lane-text ranges in original coordinates; defaults to the lane text itself.
 * @returns {Promise<{ cuts: Cut[], ranges: Range[] }>}
 */
async function scorchPlan(text, settings, surface) {
  const found = await sentenceDecisions(text, settings, /** @type {Lane} */ (scorchLane))
  if (!found) return { cuts: [], ranges: [] }
  const { context, planned } =
    /** @type {{ context: ScorchContext, planned: ScorchDecision[] }} */ (found)

  // Keep the last sentence when removal would take every word, so redpen never reverts the whole reply.
  const collected = mergeRanges(planned.flatMap((entry) => entry.ranges))
  const covered = context.found.every((piece) =>
    collected.some(([start, end]) => piece.start >= start && piece.end <= end),
  )
  if (covered) {
    const last =
      /** @type {{ findLast: (predicate: (entry: ScorchDecision) => boolean | number) => ScorchDecision | undefined }} */ (
        /** @type {unknown} */ (planned)
      ).findLast((entry) => entry.whole && entry.ranges.length > 0)
    if (last) last.ranges = []
  }

  const removals = planned.flatMap((entry) => entry.ranges)
  if (removals.length === 0) return { cuts: [], ranges: [] }

  const ranges = mergeRanges(removals)
  const cuts = ranges
    .map(([start, end]) => ({
      kind: 'scorch',
      removed: text.slice(start, end).trim(),
      span: /** @type {Range} */ ([start, end]),
      why: whyFor(planned, text, start, end, surface),
    }))
    .filter((cut) => cut.removed)
  if (cuts.length === 0) return { cuts: [], ranges: [] }
  return { cuts, ranges }
}

/**
 * Report entries in original coordinates: model entries (a `both` cut
 * reports head and tail separately) minus any a scorch `whole` span
 * encloses, then scorch entries mapped back through the model removal
 * with `removed` recomputed from the original so casing the head pass
 * changed cannot break slice(span) === removed.
 * @param {string} text
 * @param {ModelDecision[]} model
 * @param {Cut[]} scorchCuts
 * @param {Range[]} dropped
 * @returns {Cut[]}
 */
function reportCuts(text, model, scorchCuts, dropped) {
  const modelReport = model.flatMap((cut) =>
    cut.kind === 'both'
      ? cut.ranges.map(([start, end], at) => ({
          kind: at === 0 ? 'head' : 'tail',
          score: cut.score,
          removed: text.slice(start, end).trim(),
          span: /** @type {Range} */ ([start, end]),
        }))
      : [
          {
            kind: cut.kind,
            score: cut.score,
            removed: text.slice(cut.ranges[0][0], cut.ranges[0][1]).trim(),
            span: /** @type {Range} */ ([cut.ranges[0][0], cut.ranges[0][1]]),
          },
        ],
  )
  const scorchReport = scorchCuts.map((cut) => {
    const span = /** @type {Range} */ (mapSpans(text, dropped, [cut.span])[0])
    return { ...cut, span, removed: text.slice(span[0], span[1]).trim() }
  })
  const wholeSpans = scorchReport
    .filter((cut) => cut.why?.verdict === 'whole')
    .map((cut) => cut.span)
  return [
    ...modelReport.filter(
      (cut) => !wholeSpans.some(([start, end]) => cut.span[0] >= start && cut.span[1] <= end),
    ),
    ...scorchReport,
  ]
}
/**
 * The whole post-cut sequence in one place: remove the model ranges,
 * capitalise what a head cut orphaned, plan the scorch ranges on the
 * remaining text, remove those, capitalise what a fallen quote
 * orphaned, run the one cleanup order on the remnant, and map the
 * scorch spans back through the model removal. Callers receive final
 * text, cuts, and spans in original coordinates and keep no
 * coordinate bookkeeping of their own. A remnant that empties the
 * reply, loses every word, or changes nothing reverts to `text`.
 * Scorch `whole` spans mapped back can enclose a model head/tail span
 * they subsume; those model entries drop from the report.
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
  const cutText =
    scorched.ranges.length > 0
      ? capitaliseAttributions(
          intermediate,
          scorched.ranges,
          removeRanges(intermediate, scorched.ranges),
        )
      : intermediate
  const cuts = reportCuts(text, model, scorched.cuts, dropped)
  if (cuts.length === 0) return { text, cuts: [], spans: [], failed: false }

  const result = cleanup(cutText, settings.opaqueTags)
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
  const config = { ...DEFAULTS, ...settings }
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
  opaqueTags: DEFAULT_OPAQUE,
  scorchOpaque: true,
  packQuotes: true,
  packBody: true,
  packErotica: false,
  packAggressive: false,
})

/**
 * Fingerprint over every DEFAULTS field, so a new setting joins clean-record
 * rescans without a second list to update. String and array settings are
 * lists; they normalize through `splitList`, so spellings of one list
 * fingerprint alike.
 * @param {Partial<Settings>} [settings]
 * @returns {string}
 */
export function fingerprintOf(settings) {
  const config = { ...DEFAULTS, ...settings }
  return JSON.stringify(
    Object.keys(DEFAULTS).map((name) => {
      const value = config[/** @type {keyof Settings} */ (name)]
      return typeof value === 'string' || Array.isArray(value) ? splitList(value) : value
    }),
  )
}
