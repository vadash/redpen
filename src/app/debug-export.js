// @ts-strict

// Markdown feedback document: caller-prepared active-swipe records in,
// a judge-ready document out. Stream rendering, remainder previews and
// why lines live in their sibling modules; this file keeps the public
// seam (`buildDebugExport`/`exportableCutCounts`) and document assembly.

import { PACKS, effectiveOpaqueTags, splitList } from '../lists/lists.js'
import { LANES, parseMarkup } from '../core/markup.js'
import { sentences } from '../core/text.js'
import { DEFAULTS } from '../cut/cut.js'
import { GUARD_ORDER } from '../cut/cut-scorch-remnant.js'
import { streamOf, tagPiecesOf } from './debug-stream.js'
import { countText, rankedCounts, tallyOf, whyLinesOf } from './debug-why.js'

/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').WhyHit} WhyHit */
/** @typedef {import('./debug-export-types.js').ExportSettings} ExportSettings */
/** @typedef {import('./debug-export-types.js').ExportItem} ExportItem */
/** @typedef {import('./debug-export-types.js').DebugExportInput} DebugExportInput */
/** @typedef {import('./debug-export-types.js').PreparedReply} PreparedReply */

const VERSION = '11.0.0' // Synced with manifest.json by scripts/bump.mjs.
const PROMPT = [
  'Judge Redpen cuts. ⟦C#⟧ marks text Redpen deleted; the why-line after each reply gives its reason.',
  'For every cut decide correct (slop, or fragment left by a word cut) or wrong (good prose cut, or broken remainder).',
  'Reply ONLY with the WRONG list first — `C#: <one-line reason>` — then `ok: <count>`. Cite C# exactly; invent no cuts.',
]
const KIND_ORDER = ['sentence', 'tail', 'head', 'both', 'scorch']
const PACK_ORDER = [...PACKS.map((pack) => pack.key), 'custom']
const PACK_SETTING_KEYS = PACKS.map(
  (pack) => /** @type {readonly [keyof ExportSettings, string]} */ ([pack.settingKey, pack.key]),
)

/**
 * @param {unknown} value
 * @returns {ExportSettings}
 */
function settingsOf(value) {
  return value !== null && typeof value === 'object' ? /** @type {ExportSettings} */ (value) : {}
}

/**
 * @param {number | undefined} value
 * @param {number} fallback
 * @returns {number}
 */
function numOr(value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

/**
 * Hits with duplicates removed, stored order preserved. Two hits are the
 * same when every stored field matches, so a repeat-gated copy of a hit
 * keeps its own place.
 * @param {WhyHit[]} hits
 * @returns {WhyHit[]}
 */
function dedupHits(hits) {
  /** @type {Set<string>} */
  const seen = new Set()
  /** @type {WhyHit[]} */
  const deduped = []
  for (const hit of hits) {
    const key = [
      hit.text,
      hit.source,
      hit.entry ?? '',
      hit.lemma ?? '',
      hit.pack ?? '',
      hit.repeatFrom ?? '',
    ].join('\u0000')
    if (seen.has(key)) continue
    seen.add(key)
    deduped.push(hit)
  }
  return deduped
}

/**
 * @param {ExportSettings} settings
 * @returns {string}
 */
function settingsLineOf(settings) {
  const parts = [
    `thr=${numOr(settings.threshold, DEFAULTS.threshold).toFixed(2)}`,
    `maxFrac=${numOr(settings.maxCutFraction, DEFAULTS.maxCutFraction).toFixed(2)}`,
    `fallback=${numOr(settings.scorchFallback, DEFAULTS.scorchFallback).toFixed(2)}`,
  ]
  const packsOff = PACK_SETTING_KEYS.filter(([key]) => settings[key] === false).map(
    ([, name]) => name,
  )
  if (packsOff.length > 0) parts.push(`packsOff:${packsOff.join(',')}`)
  if (settings.cutSentences === false) parts.push('cutSentences=false')
  if (settings.cutTails === false) parts.push('cutTails=false')
  if (settings.useDefaultWords === false) parts.push('useDefaultWords=false')
  if (settings.scorchOpaque === true) parts.push('scorchOpaque=true')
  if (settings.opaqueTags !== undefined) {
    const list = splitList(settings.opaqueTags)
    parts.push(`opaque=${list.join('|') || 'none'}`)
  } else {
    if (settings.useDefaultOpaqueTags === false) parts.push('defaultOpaque=false')
    const custom = splitList(settings.customOpaqueTags)
    if (custom.length > 0) parts.push(`customOpaque=${custom.join('|')}`)
  }
  if (Array.isArray(settings.ignoredKeys) && settings.ignoredKeys.length > 0) {
    parts.push(`ignoredKeys=${settings.ignoredKeys.length}`)
  }
  return `settings (export-time): ${parts.join(' ')}`
}

/**
 * Exportable totals over raw items: the replies and cuts the document
 * contains. Callers need this because the document is a string with no
 * summary object to read counts from.
 * @param {ExportItem[]} items
 * @returns {{ cuts: number, cutMessages: number }}
 */
export function exportableCutCounts(items) {
  let cuts = 0
  let cutMessages = 0
  for (const item of items) {
    const { record } = item
    if (!record || record.cuts.length === 0) continue
    cutMessages++
    cuts += record.cuts.length
  }
  return { cuts, cutMessages }
}

/**
 * Markdown feedback document from caller-prepared active-swipe records.
 * Records without cuts and items without a record contribute nothing.
 * @param {DebugExportInput} input
 * @returns {string}
 */
export function buildDebugExport(input) {
  const settings = settingsOf(input.settings)
  const fallback = numOr(settings.scorchFallback, DEFAULTS.scorchFallback)
  const opaqueTags = effectiveOpaqueTags(settings)
  /** @type {PreparedReply[]} */
  const replies = []
  let nextNum = 1
  for (const [position, item] of input.items.entries()) {
    const { record } = item
    if (!record || record.cuts.length === 0) continue
    // The priors window is the five eligible replies before this one,
    // oldest first (`priorTexts` in src/app/history.js); items are that
    // eligible list, so `repeatFrom` indexes this slice.
    const priorItems = input.items.slice(Math.max(0, position - 5), position)
    const priorMessages = priorItems.map((prior) => prior.messageIndex)
    const priorOriginals = priorItems.map((prior) => prior.record?.original ?? null)
    const { masked } = parseMarkup(record.original, {
      opaqueTags,
      scorchOpaque: settings.scorchOpaque,
    }).lane(LANES.scorch)
    const sorted = [...record.cuts].sort((a, b) => a.span[0] - b.span[0] || a.span[1] - b.span[1])
    const firstNum = nextNum
    const numbered = sorted.map((cut, index) => ({
      num: firstNum + index,
      kind: cut.kind,
      ...(cut.score !== undefined ? { score: cut.score } : {}),
      span: /** @type {Range} */ ([cut.span[0], cut.span[1]]),
      ...(cut.why !== undefined ? { why: cut.why } : {}),
      hits: dedupHits(cut.why?.hits ?? []),
    }))
    nextNum += sorted.length
    const { pieces, hudTags } = tagPiecesOf(record.original, opaqueTags)
    replies.push({
      messageIndex: item.messageIndex,
      swipeIndex: item.swipeIndex,
      original: record.original,
      found: sentences(masked),
      pieces,
      numbered,
      spans: /** @type {Range[]} */ ((record.spans ?? []).map(([start, end]) => [start, end])),
      priorMessages,
      priorOriginals,
      hudTags,
    })
  }

  const tally = tallyOf(replies)
  const { dictionary } = tally

  const totals = exportableCutCounts(input.items)
  /** @type {string[]} */
  const summaryParts = [
    `redpen v${VERSION}`,
    `messages=${input.messages} cutMessages=${totals.cutMessages} cuts=${totals.cuts}`,
  ]
  if (tally.byKind.size > 0) summaryParts.push(countText(tally.byKind, KIND_ORDER))
  if ((tally.byKind.get('scorch') ?? 0) > 0) {
    summaryParts.push(`whole=${tally.whole} partial=${tally.partial}`)
  }
  if (tally.repeatGated > 0) summaryParts.push(`repeat-gated=${tally.repeatGated}`)
  /** @type {string[]} */
  const lines = [...PROMPT, '', summaryParts.join(' · ')]
  /** @type {string[]} */
  const secondLine = []
  if (tally.guardCounts.size > 0) {
    secondLine.push(`guards: ${rankedCounts(tally.guardCounts, GUARD_ORDER, false)}`)
  }
  secondLine.push(`packs: ${rankedCounts(tally.packCounts, PACK_ORDER, true)}`)
  if (secondLine.length > 0) lines.push(secondLine.join(' · '))
  lines.push(settingsLineOf(settings))
  if (dictionary.size > 0) {
    lines.push('patterns:')
    for (const [entry, label] of dictionary) {
      lines.push(`${label}: ${entry.slice('pattern:'.length)}`)
    }
  }
  for (const reply of replies) {
    const stream = streamOf(reply)
    const why = whyLinesOf(reply, dictionary, fallback).join('\n')
    const header = `## msg ${reply.messageIndex} · swipe ${reply.swipeIndex}`
    lines.push('', stream ? `${header}\n${stream}\n\n${why}` : `${header}\n\n${why}`)
  }
  return `${lines.join('\n')}\n`
}
