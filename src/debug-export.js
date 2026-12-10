// @ts-strict

import {
  AGGRESSIVE_PLAIN_WORDS,
  BODY_PATTERNS,
  DEFAULT_PATTERNS,
  DEFAULT_PLAIN_WORDS,
  EROTICA_PLAIN_WORDS,
  QUOTE_PATTERNS,
} from './lists.js'
import { STRUCTURAL_DESCRIPTIONS } from './pos.js'
import { sentences } from './text.js'

/**
 * @typedef {[number, number]} Range
 * @typedef {Object} WhyHit
 * @property {string} text
 * @property {string} source
 * @property {string} [lemma]
 * @typedef {Object} ScorchWhy
 * @property {WhyHit[]} hits
 * @property {'partial' | 'whole'} verdict
 * @property {string[]} guards
 * @typedef {Object} ExportSourceCut
 * @property {string} kind
 * @property {number} [score]
 * @property {string} removed
 * @property {Range} [span]
 * @property {ScorchWhy} [why]
 * @typedef {Object} ExportSourceRecord
 * @property {string} original
 * @property {string} [result] Post-cut text of the recorded swipe.
 * @property {ExportSourceCut[]} cuts
 * @typedef {Object} ExportItem
 * @property {number} messageIndex
 * @property {number} swipeIndex
 * @property {ExportSourceRecord} record
 * @typedef {Object} DebugExportInput
 * @property {ExportItem[]} items
 * @property {unknown} settings
 * @property {number} messages
 * @property {string} exportedAt
 * @typedef {Object} ExportContext
 * @property {string} before
 * @property {string} target
 * @property {string} after
 * @typedef {Object} ExportedCut
 * @property {string} kind
 * @property {number} [score]
 * @property {ScorchWhy} [why]
 * @property {string} removed
 * @property {Range} span
 * @property {ExportContext} context
 * @typedef {Object} DebugEntry
 * @property {number} messageIndex
 * @property {number} swipeIndex
 * @property {string} [result] Post-cut text of the recorded swipe.
 * @property {ExportedCut[]} cuts
 * @typedef {Object} DebugSummary
 * @property {number} messages
 * @property {number} cutMessages
 * @property {number} cuts
 * @typedef {Object} DebugExport
 * @property {string} version
 * @property {string} exportedAt
 * @property {unknown} settings
 * @property {DebugSummary} summary
 * @property {DebugEntry[]} entries
 */

// Keep in sync with manifest.json.
const DEBUG_EXPORT_VERSION = '3.5.0'

/**
 * Raw neighbour text around `span`: the sentences overlapping the span form
 * the target, with up to two sentences on either side. Two each side is
 * deliberate: a debug reader judges a cut against its surrounding prose,
 * and the export is a user-initiated local download. A span overlapping
 * no sentence gets empty fields, because no sentence owns its neighbours.
 * @param {string} original
 * @param {ReadonlyArray<{ start: number, end: number }>} found
 * @param {Range} span
 * @returns {ExportContext}
 */
function contextOf(original, found, span) {
  let first = -1
  let last = -1
  for (let index = 0; index < found.length; index++) {
    const sentence = /** @type {{ start: number, end: number }} */ (found[index])
    if (sentence.start < span[1] && span[0] < sentence.end) {
      if (first < 0) first = index
      last = index
    }
  }
  if (first < 0) return { before: '', target: '', after: '' }
  const slice = (/** @type {number} */ from, /** @type {number} */ to) =>
    original.slice(
      /** @type {{ start: number, end: number }} */ (found[from]).start,
      /** @type {{ start: number, end: number }} */ (found[to]).end,
    )
  return {
    before: first > 0 ? slice(Math.max(0, first - 2), first - 1) : '',
    target: slice(first, last),
    after: last + 1 < found.length ? slice(last + 1, Math.min(found.length - 1, last + 2)) : '',
  }
}

/**
 * Debug report object from caller-prepared active-swipe records. Only cuts
 * carrying a span are exportable, so legacy records contribute nothing.
 * @param {DebugExportInput} input
 * @returns {DebugExport}
 */
export function buildDebugExport(input) {
  /** @type {DebugEntry[]} */
  const entries = []
  let cutCount = 0
  for (const item of input.items) {
    const eligible = item.record.cuts.filter((cut) => Array.isArray(cut.span))
    if (eligible.length === 0) continue
    const found = sentences(item.record.original)
    /** @type {ExportedCut[]} */
    const cuts = eligible.map((cut) => {
      const span = /** @type {Range} */ (cut.span)
      /** @type {ExportedCut} */
      const exported = {
        kind: cut.kind,
        ...(cut.score !== undefined ? { score: cut.score } : {}),
        ...(cut.why !== undefined ? { why: cut.why } : {}),
        removed: cut.removed,
        span: [span[0], span[1]],
        context: contextOf(item.record.original, found, span),
      }
      return exported
    })
    cutCount += cuts.length
    entries.push({
      messageIndex: item.messageIndex,
      swipeIndex: item.swipeIndex,
      ...(item.record.result !== undefined ? { result: item.record.result } : {}),
      cuts,
    })
  }
  return {
    version: DEBUG_EXPORT_VERSION,
    exportedAt: input.exportedAt,
    settings: input.settings,
    summary: { messages: input.messages, cutMessages: entries.length, cuts: cutCount },
    entries,
  }
}

/**
 * Built-in word list as one read-only string for the list inspector.
 * @returns {string}
 */
export function builtinListText() {
  return [
    'Built-in words and patterns (read-only):',
    '=== Words & phrases ===',
    ...DEFAULT_PLAIN_WORDS,
    'Note: single plain words match by lemma, except trap forms which match exactly. Field labels are ignored.',
    '=== Regex patterns ===',
    ...DEFAULT_PATTERNS,
    '=== Quote formulas pack ===',
    ...QUOTE_PATTERNS,
    '=== Body tics pack ===',
    ...BODY_PATTERNS,
    '=== Aggressive pack (opt-in) ===',
    ...AGGRESSIVE_PLAIN_WORDS,
    '=== Erotica pack (opt-in) ===',
    ...EROTICA_PLAIN_WORDS,
    '=== Structural tropes ===',
    ...STRUCTURAL_DESCRIPTIONS,
  ].join('\n')
}

export { DEBUG_EXPORT_VERSION }
