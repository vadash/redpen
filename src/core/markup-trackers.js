// @ts-strict

import { scanMarkup, TECHNICAL_TAGS } from './markup-scan.js'
import { blankRanges } from './text.js'

/** @typedef {import('./types.js').Tag} Tag */
/** @typedef {import('./types.js').Range} Range */
/** @typedef {{ section: string, speaker: string, kind: 'thought' | 'note' | 'quest' | 'agenda' | 'protected', start: number, end: number }} TrackerField */

const TRACKER = 'internal_states'
const HAS_TRACKER = /<internal_states\b/iu
const ROOT = /^INTERNAL STATES(?:\s*\(TURN:\s*\d+\))?$/u
const HEADING_DECORATION = /^[^\p{L}\p{N}<]+/u
const FORMAT = new Set(['b', 'strong', 'i', 'em', 'u', 's'])
const LABEL = /^[\p{L}][\p{L} '’_-]*:\s*/u
const MARKER = /^\[[^\]]+\]\s*/u
const NOTE = /^\[T\]\s+/iu
const THOUGHT = /^internal thoughts\s*:/iu
const AGENDA = /^agenda\s*:/iu
const QUEST =
  /^(?:main|side)\s*:\s*(?:(?:active|completed?|failed|pending|inactive|paused|ongoing|in progress|locked|abandoned)\b\s*)?(?:[—–:-]\s*)?/iu
const BULLET = /^\s*[-*•–—]?\s*/u
const NAME = /^[\p{L}][\p{L}\p{M} '’.-]*$/u
const LETTER = /\p{L}/u
const STRUCTURE = /[={}[\]]/u
const MARKUP = /[<>`]/u
const FILING =
  /(?:,?\s+(?:now\s+)?(?:on file|on record|logged|documented|archived)|,?\s+duly noted)$/iu
const UNCERTAIN = /\b(?:no|not|never|without|unrecorded|missing|lost|deleted|if|unless)\b/iu
const RECORDED = /\b(?:recorded|logged|documented|archived|filed|on tape|on record)$/iu
const RECORDING_CONTENT =
  /\b(?:recorded\b|(?:tape|recording)\b)[^.!?\n]{0,100}\b(?:confessions?|interviews?|conversations?|testimony|statements?|footage)\b/iu

/** @param {string} text @returns {Range[]} */
function trackerRanges(text) {
  if (!HAS_TRACKER.test(text)) return []
  return scanMarkup(text, { opaqueTags: [TRACKER] })
    .tags.filter((tag) => tag.name === TRACKER)
    .map((tag) => [tag.start, tag.end])
}

/** @param {Tag[]} tags @param {number} parent */
function* children(tags, parent) {
  let from = tags[parent].openEnd
  const end = tags[parent].closeStart ?? from
  for (let i = parent + 1; i < tags.length && tags[i].start < end; i++) {
    if (tags[i].start < from) continue
    from = tags[i].end
    yield i
  }
}

/** @param {string} text @param {Tag[]} tags @param {number} index */
function heading(text, tags, index) {
  const details = tags[index]
  const summary = tags[index + 1]
  if (details?.name !== 'details' || details.unclosed || !details.closeStart) return null
  if (summary?.name !== 'summary' || !summary.closeStart || !summary.closeEnd) return null
  if (summary.end > details.closeStart || text.slice(details.openEnd, summary.start).trim())
    return null
  const title = text
    .slice(summary.openEnd, summary.closeStart)
    .replace(HEADING_DECORATION, '')
    .replaceAll('’', "'")
    .trim()
    .toUpperCase()
  return { title, start: summary.end, end: details.closeStart }
}

/**
 * @param {string} section
 * @param {string} cell
 * @param {number} column
 * @param {string} speaker
 * @returns {[TrackerField['kind'], string]}
 */
function classifyCell(section, cell, column, speaker) {
  const fallback = cell.replace(LABEL, '').replace(MARKER, '')
  if (section === 'INTERNAL THOUGHTS' && column === 1 && speaker) {
    if (THOUGHT.test(cell)) return ['thought', cell.replace(LABEL, '')]
    if (!LABEL.test(cell)) return ['thought', cell]
  }
  if (section === "GM'S NOTEBOOK" && column === 0 && NOTE.test(cell)) {
    return ['note', fallback]
  }
  if (section === 'QUESTS' && column === 0 && QUEST.test(cell)) {
    return ['quest', cell.replace(QUEST, '')]
  }
  if (section === 'NPC AGENDAS' && speaker && column > 0 && AGENDA.test(cell)) {
    return ['agenda', cell.replace(LABEL, '')]
  }
  return ['protected', fallback]
}

/**
 * @param {TrackerField[]} fields
 * @param {string} text
 * @param {string} section
 * @param {string} line
 * @param {number} start
 */
function collectRow(fields, text, section, line, start) {
  if (!line.trim() || MARKUP.test(line)) return
  const cells = line.split('|')
  const first = cells[0].replace(BULLET, '').trimEnd()
  const speaker = cells.length > 1 && NAME.test(first) ? first.toLowerCase() : ''
  let offset = start
  for (const [column, raw] of cells.entries()) {
    const cell = column === 0 ? first : raw.trim()
    const end = offset + raw.trimEnd().length
    offset += raw.length + 1
    if (!cell || (!column && speaker)) continue
    const [kind, value] = classifyCell(section, cell, column, speaker)
    const from = end - value.length
    if (!value || text.slice(from, end).includes('<')) continue
    const structured = !LETTER.test(value) || STRUCTURE.test(value) || LABEL.test(value)
    fields.push({ section, speaker, kind: structured ? 'protected' : kind, start: from, end })
  }
}

/**
 * Blank formatting around names and labels to keep source offsets intact.
 * Other nested tags can hold their own rows, so skip their contents.
 * @param {TrackerField[]} fields
 * @param {string} text
 * @param {Tag[]} tags
 * @param {number} index
 * @param {{title: string, start: number, end: number}} section
 * @param {Range[]} rawRanges
 */
function collectSection(fields, text, tags, index, section, rawRanges) {
  const { title, start, end } = section
  const protectedRanges = rawRanges.filter(([a, b]) => a < end && b > start)
  /** @type {Range[]} */
  const masks = []
  /** @type {number[]} */
  const breaks = []
  for (const i of children(tags, index)) {
    const tag = tags[i]
    if (tag.start < start) continue
    if (tag.name === 'br') {
      masks.push([tag.start - start, tag.end - start])
      breaks.push(tag.start - start)
    } else if (FORMAT.has(tag.name) && tag.closeStart && !tag.unclosed) {
      masks.push(
        [tag.start - start, tag.openEnd - start],
        [tag.closeStart - start, tag.end - start],
      )
    } else protectedRanges.push([tag.start, tag.end])
  }
  const content = blankRanges(text.slice(start, end), masks, breaks)
  let from = start
  for (const row of content.split('\n')) {
    const rowStart = from
    from += row.length + 1
    if (!protectedRanges.some(([a, b]) => a < rowStart + row.length && b > rowStart)) {
      collectRow(fields, text, title, row, rowStart)
    }
  }
}

/** @param {Tag[]} tags */
function lastSnapshot(tags) {
  let index = tags.length - 1
  while (index >= 0 && tags[index].name !== TRACKER) index--
  if (index < 0 || !tags[index].closeEnd) return -1
  for (let i = 0; i < index; i++) {
    const tag = tags[i]
    if (tag.end <= tags[index].start) continue
    if (tag.unclosed || TECHNICAL_TAGS.has(tag.name) || tag.name === TRACKER) return -1
  }
  return index
}

/**
 * Only the latest snapshot goes into the next prompt. A malformed last snapshot
 * must not make an older one eligible for editing.
 * @param {string} text
 * @returns {TrackerField[]}
 */
function trackerFields(text) {
  if (!HAS_TRACKER.test(text)) return []
  const { tags, rawRanges } = scanMarkup(text, { opaqueTags: [TRACKER] })
  const index = lastSnapshot(tags)
  if (index < 0) return []
  const root = index + 1
  const outer = heading(text, tags, root)
  if (!outer || outer.end >= tags[index].end || !ROOT.test(outer.title)) return []
  /** @type {TrackerField[]} */
  const fields = []
  for (const i of children(tags, root)) {
    const section = heading(text, tags, i)
    if (section) collectSection(fields, text, tags, i, section, rawRanges)
  }
  return fields
}

/** @param {string} text */
function trackerSuffix(text) {
  const match = FILING.exec(text)
  if (!match) return -1
  const prefix = text.slice(0, match.index)
  if (!prefix.trim() || UNCERTAIN.test(prefix)) return -1
  return RECORDED.test(prefix.trimEnd()) || RECORDING_CONTENT.test(prefix) ? match.index : -1
}

export { trackerFields, trackerRanges, trackerSuffix }
