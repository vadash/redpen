// @ts-strict

import {
  BODY_FIRST_PATTERNS,
  BODY_FIRST_PLAIN_WORDS,
  BODY_PATTERNS,
  BODY_PLAIN_WORDS,
  CLERICAL_PATTERNS,
  CLERICAL_PLAIN_WORDS,
  COUNTING_PATTERNS,
  COUNTING_PLAIN_WORDS,
  EROTICA_FIRST_PATTERNS,
  EROTICA_FIRST_PLAIN_WORDS,
  EROTICA_PLAIN_WORDS,
  EROTICA_PATTERNS,
  LEGAL_PATTERNS,
  LEGAL_PLAIN_WORDS,
  MELODRAMA_FIRST_PATTERNS,
  MELODRAMA_FIRST_PLAIN_WORDS,
  MELODRAMA_PATTERNS,
  MELODRAMA_PLAIN_WORDS,
  QUIPS_FIRST_PATTERNS,
  QUIPS_FIRST_PLAIN_WORDS,
  QUIPS_PLAIN_WORDS,
  QUIPS_PATTERNS,
  effectiveOpaqueTags,
} from '../lists/lists.js'
import { LANES, parseMarkup } from '../core/markup.js'
import { STRUCTURAL_DESCRIPTIONS } from '../scorch/pos.js'
import { sentences } from '../core/text.js'

/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').WhyHit} WhyHit */
/** @typedef {import('../core/types.js').ScorchWhy} ScorchWhy */
/**
 * @typedef {Object} ExportSourceCut
 * @property {string} kind
 * @property {number} [score]
 * @property {string} removed
 * @property {Range} span
 * @property {ScorchWhy} [why]
 * @typedef {Object} ExportSourceRecord
 * @property {string} original
 * @property {string} [result] Post-cut text of the recorded swipe; not exported.
 * @property {ExportSourceCut[]} cuts
 * @typedef {Object} ExportItem
 * @property {number} messageIndex
 * @property {number} swipeIndex
 * @property {ExportSourceRecord | null} record Null on unrecorded messages; contributes no entry.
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
 * @property {ExportedCut[]} cuts
 * @typedef {Object} DebugSummary
 * @property {number} messages
 * @property {number} cutMessages
 * @property {number} cuts
 * @property {{ byKind: Record<string, number>, verdicts: { whole: number, partial: number }, guards: Record<string, number> }} breakdown Counts by cut kind, scorch verdict (model cuts carry no verdict), and guard name.
 * @typedef {Object} DebugExport
 * @property {string} version
 * @property {string} exportedAt
 * @property {unknown} settings
 * @property {DebugSummary} summary
 * @property {DebugEntry[]} entries
 */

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
    const sentence = found[index]
    if (!sentence) continue
    if (sentence.start < span[1] && span[0] < sentence.end) {
      if (first < 0) first = index
      last = index
    }
  }
  if (first < 0) return { before: '', target: '', after: '' }
  const slice = (from, to) => original.slice(found[from]?.start ?? 0, found[to]?.end ?? 0)
  return {
    before: first > 0 ? slice(Math.max(0, first - 2), first - 1) : '',
    target: slice(first, last),
    after: last + 1 < found.length ? slice(last + 1, Math.min(found.length - 1, last + 2)) : '',
  }
}
/**
 * Summary breakdown over exported entries: counts by cut kind, scorch
 * verdict (model cuts carry no verdict), and guard name.
 * @param {DebugEntry[]} entries
 * @returns {{ byKind: Record<string, number>, verdicts: { whole: number, partial: number }, guards: Record<string, number> }}
 */
function breakdownOf(entries) {
  /** @type {Record<string, number>} */
  const byKind = {}
  const verdicts = { whole: 0, partial: 0 }
  /** @type {Record<string, number>} */
  const guards = {}
  for (const entry of entries) {
    for (const cut of entry.cuts) {
      byKind[cut.kind] = (byKind[cut.kind] ?? 0) + 1
      if (!cut.why) continue
      verdicts[cut.why.verdict]++
      for (const guard of cut.why.guards) guards[guard] = (guards[guard] ?? 0) + 1
    }
  }
  return { byKind, verdicts, guards }
}

/**
 * Debug report object from caller-prepared active-swipe records. Records
 * without cuts and items without a record (unrecorded messages) contribute
 * nothing.
 * @param {DebugExportInput} input
 * @returns {DebugExport}
 */
export function buildDebugExport(input) {
  /** @type {DebugEntry[]} */
  const entries = []
  let cutCount = 0
  for (const item of input.items) {
    const { record } = item
    if (!record) continue
    if (record.cuts.length === 0) continue
    const settings =
      input.settings !== null && typeof input.settings === 'object'
        ? /** @type {{ opaqueTags?: string | string[], useDefaultOpaqueTags?: boolean, customOpaqueTags?: string | string[], scorchOpaque?: boolean }} */ (
            input.settings
          )
        : {}
    const { masked } = parseMarkup(record.original, {
      opaqueTags: effectiveOpaqueTags(settings),
      scorchOpaque: settings.scorchOpaque,
    }).lane(LANES.scorch)
    const found = sentences(masked)
    /** @type {ExportedCut[]} */
    const cuts = record.cuts.map((cut) => {
      const { span } = cut
      /** @type {ExportedCut} */
      const exported = {
        kind: cut.kind,
        ...(cut.score !== undefined ? { score: cut.score } : {}),
        ...(cut.why !== undefined ? { why: cut.why } : {}),
        removed: cut.removed,
        span: [span[0], span[1]],
        context: contextOf(record.original, found, span),
      }
      return exported
    })
    cutCount += cuts.length
    entries.push({ messageIndex: item.messageIndex, swipeIndex: item.swipeIndex, cuts })
  }
  return {
    version: '9.0.0', // Keep in sync with manifest.json.
    exportedAt: input.exportedAt,
    settings: input.settings,
    summary: {
      messages: input.messages,
      cutMessages: entries.length,
      cuts: cutCount,
      breakdown: breakdownOf(entries),
    },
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
    '=== Clerical pack ===',
    ...CLERICAL_PLAIN_WORDS,
    ...CLERICAL_PATTERNS,
    'Note: single plain words match by lemma, except trap forms which match exactly. Field labels are ignored.',
    '=== Legal pack ===',
    ...LEGAL_PLAIN_WORDS,
    ...LEGAL_PATTERNS,
    '=== Counting pack ===',
    ...COUNTING_PLAIN_WORDS,
    ...COUNTING_PATTERNS,
    '=== Quips pack ===',
    'first-hit:',
    ...QUIPS_FIRST_PLAIN_WORDS,
    ...QUIPS_FIRST_PATTERNS,
    'repeat-gated:',
    ...QUIPS_PLAIN_WORDS,
    ...QUIPS_PATTERNS,
    '=== Melodrama pack ===',
    'first-hit:',
    ...MELODRAMA_FIRST_PLAIN_WORDS,
    ...MELODRAMA_FIRST_PATTERNS,
    'repeat-gated:',
    ...MELODRAMA_PLAIN_WORDS,
    ...MELODRAMA_PATTERNS,
    '=== Body pack ===',
    'first-hit:',
    ...BODY_FIRST_PLAIN_WORDS,
    ...BODY_FIRST_PATTERNS,
    'repeat-gated:',
    ...BODY_PLAIN_WORDS,
    ...BODY_PATTERNS,
    '=== Erotica pack ===',
    'first-hit:',
    ...EROTICA_FIRST_PLAIN_WORDS,
    ...EROTICA_FIRST_PATTERNS,
    'repeat-gated:',
    ...EROTICA_PLAIN_WORDS,
    ...EROTICA_PATTERNS,
    '=== Structural tropes ===',
    ...STRUCTURAL_DESCRIPTIONS,
  ].join('\n')
}
