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
 * @typedef {Object} ModelDecision
 * @property {'sentence' | 'tail' | 'head' | 'both'} kind
 * @property {number} score
 * @property {Range[]} ranges
 * @typedef {Object} ScorchDecision
 * @property {boolean} whole
 * @property {Range[]} ranges
 * @typedef {ModelDecision | ScorchDecision} Decision
 * @typedef {Object} Cut
 * @property {string} kind
 * @property {number} [score]
 * @property {string} removed
 * @typedef {Object} Match
 * @property {number} start
 * @property {number} end
 * @typedef {Object} ModelContext
 * @property {string} masked
 * @property {ReadonlyArray<readonly [number, number]>} statuses
 * @property {ReadonlyArray<readonly [number, number]>} quotes
 * @property {string} narration
 * @property {ReadonlyArray<readonly [number, number]>} guarded
 * @typedef {Object} ScorchContext
 * @property {string} masked
 * @property {ReadonlyArray<readonly [number, number]>} labels
 * @property {ReadonlyArray<readonly [number, number]>} quotes
 * @property {Match[]} matches
 * @property {ScorchPiece[]} found
 * @property {number} fallback
 * @property {ReadonlyArray<readonly [number, number]>} guarded
 * @typedef {ModelContext | ScorchContext} LaneContext
 * @typedef {Object} Lane
 * @property {(text: string, settings: Settings) => LaneContext | null | Promise<LaneContext | null>} context
 * @property {(sentence: Sentence, context: LaneContext, settings: Settings) => Promise<Decision | null> | Decision | null} decide
 */

import { capitaliseAttributions, capitaliseHeads, cleanup, mapSpans } from './cut-finish.js'
import { modelCuts } from './cut-model.js'
import { scorchLane } from './cut-scorch.js'
import { HAS_WORD, sentenceDecisions } from './cut-text.js'
import { DEFAULT_OPAQUE, splitList } from './lists.js'
import { removeRanges } from './markup.js'
import { mergeRanges } from './text.js'

/**
 * Scorch ranges and cuts for `text`. Planning stays apart from the
 * removal step so both lanes apply in one owned sequence and scorch
 * spans map back through the model removal in that same place.
 * @param {string} text
 * @param {Settings} settings
 * @returns {Promise<{ cuts: Cut[], ranges: Range[] }>}
 */
async function scorchPlan(text, settings) {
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
    .map(([start, end]) => ({ kind: 'scorch', removed: text.slice(start, end).trim() }))
    .filter((cut) => cut.removed)
  if (cuts.length === 0) return { cuts: [], ranges: [] }
  return { cuts, ranges }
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
  const scorched = await scorchPlan(intermediate, settings)
  const cutText =
    scorched.ranges.length > 0
      ? capitaliseAttributions(
          intermediate,
          scorched.ranges,
          removeRanges(intermediate, scorched.ranges),
        )
      : intermediate
  const cuts = [
    ...model.flatMap((cut) =>
      cut.kind === 'both'
        ? cut.ranges.map(([start, end], at) => ({
            kind: at === 0 ? 'head' : 'tail',
            score: cut.score,
            removed: text.slice(start, end).trim(),
          }))
        : [
            {
              kind: cut.kind,
              score: cut.score,
              removed: text.slice(cut.ranges[0][0], cut.ranges[0][1]).trim(),
            },
          ],
    ),
    ...scorched.cuts,
  ]
  if (cuts.length === 0) return { text, cuts: [], spans: [], failed: false }

  const result = cleanup(cutText, settings.opaqueTags)
  if (!result) return { text, cuts: [], spans: [], failed: false }
  if (!HAS_WORD.test(result) && HAS_WORD.test(text))
    return { text, cuts: [], spans: [], failed: false }
  if (result === text) return { text, cuts: [], spans: [], failed: false }
  const spans = mergeRanges([
    ...modelRanges,
    ...mapSpans(text, removal?.dropped ?? [], scorched.ranges),
  ])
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
