// @ts-strict
// biome-ignore-all lint/complexity/noExcessiveCognitiveComplexity lint/complexity/noExcessiveLinesPerFunction: scanMarkup is one scanner over coupled tag and stack state; splitting it scatters that state across helpers

/**
 * @typedef {[number, number]} Range
 * @typedef {readonly [number, number]} ReadonlyRange
 * @typedef {Object} Tag
 * @property {string} name
 * @property {string} rawName
 * @property {number} start
 * @property {number} openEnd
 * @property {number | null} closeStart
 * @property {number | null} closeEnd
 * @property {number} end
 * @property {boolean} selfClosing
 * @property {boolean} unclosed
 * @property {boolean} opaque
 * @property {boolean} raw
 * @typedef {Object} ScanResult
 * @property {Tag[]} tags
 * @property {Range[]} textRanges
 * @property {Range[]} markupRanges
 * @property {Range[]} opaqueRanges
 * @property {Range[]} rawRanges
 * @typedef {Object} ParsedMarkup
 * @property {string} modelMasked
 * @property {string} scorchMasked
 * @property {ReadonlyArray<readonly [number, number]>} modelGuarded
 * @property {ReadonlyArray<readonly [number, number]>} scorchGuarded
 * @property {ReadonlyArray<readonly [number, number]>} markupRanges
 * @property {ReadonlyArray<readonly [number, number]>} tokenRanges
 * @typedef {Object} MarkupOptions
 * @property {string | string[]} [opaqueTags]
 */

import { blankRanges, mergeRanges, subtractRanges } from './text.js'

const RAW_TAGS = new Set(['style', 'script', 'svg'])
const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])
const HAS_CONTENT = /\S/u
const OPEN_TAG = /<([A-Za-z][A-Za-z0-9:_-]*)/uy
const CLOSE_TAG = /<\/([A-Za-z][A-Za-z0-9:_-]*)\s*>/uy
const TAG_SPLIT = /[\s,|]+/u

/**
 * @param {string | string[] | null | undefined} value
 * @returns {Set<string>}
 */
function tagNames(value) {
  const names = typeof value === 'string' ? value.split(TAG_SPLIT) : [...(value ?? [])]
  return new Set(names.filter(Boolean).map((name) => String(name).toLowerCase()))
}

/**
 * @param {string} text
 * @param {number} from
 * @returns {number}
 */
function openTagEnd(text, from) {
  let quote = ''
  for (let at = from; at < text.length; at++) {
    const char = text[at]
    if (quote) {
      if (char === quote) quote = ''
    } else if (char === '"' || char === "'") {
      quote = char
    } else if (char === '>') {
      return at + 1
    } else if (char === '<') {
      return -1
    }
  }
  return -1
}

/**
 * @param {string} name
 * @param {string} text
 * @param {number} from
 * @returns {{ closeStart: number, closeEnd: number } | null}
 */
function rawClose(name, text, from) {
  const close = new RegExp(`</${name}\\s*>`, 'giu')
  close.lastIndex = from
  const match = close.exec(text)
  return match ? { closeStart: match.index, closeEnd: match.index + match[0].length } : null
}

/**
 * @param {ReadonlyArray<ReadonlyRange>} ranges
 * @param {number} length
 * @returns {Range[]}
 */
function complementRanges(ranges, length) {
  /** @type {Range[]} */
  const found = []
  let at = 0
  for (const [start, end] of ranges) {
    if (start > at) found.push([at, start])
    at = Math.max(at, end)
  }
  if (at < length) found.push([at, length])
  return found
}

/**
 * @param {string} text
 * @param {ReadonlyArray<ReadonlyRange>} ranges
 * @returns {string}
 */
function dropRanges(text, ranges) {
  const merged = mergeRanges(ranges)
  /** @type {string[]} */
  const parts = []
  let at = 0
  for (const [start, end] of merged) {
    parts.push(text.slice(at, start))
    at = end
  }
  parts.push(text.slice(at))
  return parts.join('')
}

/**
 * @param {string} text
 * @param {MarkupOptions} [options]
 * @returns {ScanResult}
 */
function scanMarkup(text, { opaqueTags = [] } = {}) {
  const opaqueNames = tagNames(opaqueTags)
  /** @type {Tag[]} */
  const tags = []
  /** @type {Range[]} */
  const markupRanges = []
  /** @type {Range[]} */
  const opaqueRanges = []
  /** @type {Range[]} */
  const rawRanges = []
  /** @type {Tag[]} */
  const stack = []
  let at = 0

  while (at < text.length) {
    const start = text.indexOf('<', at)
    if (start < 0) break

    if (text.startsWith('<!--', start)) {
      const close = text.indexOf('-->', start + 4)
      const end = close < 0 ? text.length : close + 3
      markupRanges.push([start, end])
      at = end
      continue
    }

    CLOSE_TAG.lastIndex = start
    const close = CLOSE_TAG.exec(text)
    if (close) {
      const end = start + close[0].length
      const name = close[1].toLowerCase()
      markupRanges.push([start, end])
      const index = /** @type {{ findLastIndex: (predicate: (tag: Tag) => boolean) => number }} */ (
        /** @type {unknown} */ (stack)
      ).findLastIndex((openTag) => openTag.name === name)
      if (index < 0) {
        at = end
        continue
      }
      for (let above = stack.length - 1; above > index; above--) {
        stack[above].unclosed = true
        stack[above].opaque = true
        // An ancestor's close implicitly closes this tag here, so its
        // unclosed span ends at the ancestor's close, not at EOF.
        stack[above].closeStart = start
        stack[above].end = start
      }
      const tag = stack[index]
      stack.length = index
      tag.closeStart = start
      tag.closeEnd = end
      tag.end = end
      tag.unclosed = false
      if (tag.opaque) opaqueRanges.push([tag.openEnd, tag.closeStart])
      at = end
      continue
    }

    OPEN_TAG.lastIndex = start
    const open = OPEN_TAG.exec(text)
    if (!open) {
      at = start + 1
      continue
    }

    const openEnd = openTagEnd(text, start + open[0].length)
    if (openEnd < 0) {
      at = start + 1
      continue
    }

    const [, rawName] = open
    const name = rawName.toLowerCase()
    const selfClosing =
      VOID_TAGS.has(name) ||
      text
        .slice(start, openEnd - 1)
        .trimEnd()
        .endsWith('/')
    const raw = RAW_TAGS.has(name)
    const tag = {
      name,
      rawName,
      start,
      openEnd,
      closeStart: null,
      closeEnd: null,
      end: openEnd,
      selfClosing,
      unclosed: false,
      opaque: raw || opaqueNames.has(name),
      raw,
    }

    markupRanges.push([start, openEnd])
    tags.push(tag)
    at = openEnd

    if (selfClosing) continue

    // Raw contents are never parsed, so a close tag inside style, script, or svg stays inert.
    if (raw) {
      const pair = rawClose(name, text, openEnd)
      if (pair) {
        tag.closeStart = pair.closeStart
        tag.closeEnd = pair.closeEnd
        tag.end = pair.closeEnd
        markupRanges.push([pair.closeStart, pair.closeEnd])
        rawRanges.push([openEnd, pair.closeStart])
        opaqueRanges.push([openEnd, pair.closeStart])
        at = pair.closeEnd
      } else {
        tag.unclosed = true
        tag.opaque = true
        tag.end = text.length
        rawRanges.push([openEnd, text.length])
        opaqueRanges.push([openEnd, text.length])
        at = text.length
      }
      continue
    }

    stack.push(tag)
  }

  // A tag without its close stays opaque, so no lane cuts or prunes it.
  for (const tag of stack) {
    tag.unclosed = true
    tag.opaque = true
    tag.end = text.length
  }

  const excluded = mergeRanges([...markupRanges, ...opaqueRanges, ...rawRanges])
  return {
    tags,
    textRanges: complementRanges(excluded, text.length),
    markupRanges,
    opaqueRanges,
    rawRanges,
  }
}

/**
 * @param {Tag[]} tags
 * @returns {Range[]}
 */
function unclosedRanges(tags) {
  return tags
    .filter((tag) => tag.unclosed)
    .map((tag) => /** @type {Range} */ ([tag.openEnd, Math.max(tag.end, tag.openEnd)]))
}

// The model lane reads no opaque content, while the scorch lane must find words inside it.
// Both lanes hide an unclosed tag up to its known end: an ancestor's close, or EOF.
/**
 * @param {string} text
 * @param {MarkupOptions} [options]
 * @returns {ParsedMarkup}
 */
export function parseMarkup(text, { opaqueTags = [] } = {}) {
  const { tags, markupRanges, rawRanges, opaqueRanges } = scanMarkup(text, { opaqueTags })
  const unclosed = unclosedRanges(tags)
  /** @type {(ranges: ReadonlyArray<ReadonlyRange>) => ReadonlyArray<readonly [number, number]>} */
  const frozen = (ranges) => Object.freeze(mergeRanges(ranges).map((range) => Object.freeze(range)))
  return Object.freeze({
    modelMasked: blankRanges(text, [...markupRanges, ...rawRanges, ...unclosed, ...opaqueRanges]),
    scorchMasked: blankRanges(text, [...markupRanges, ...rawRanges, ...unclosed]),
    modelGuarded: frozen([...opaqueRanges, ...rawRanges, ...unclosed]),
    scorchGuarded: frozen([...rawRanges, ...unclosed]),
    markupRanges: frozen(markupRanges),
    tokenRanges: frozen([...markupRanges, ...rawRanges]),
  })
}

/**
 * @param {string} text
 * @param {ReadonlyArray<ReadonlyRange>} ranges
 * @returns {string}
 */
export function removeText(text, ranges) {
  const markup = mergeRanges(scanMarkup(text).markupRanges)
  return dropRanges(text, subtractRanges(mergeRanges(ranges), markup))
}

/**
 * @param {string} text
 * @param {MarkupOptions} [options]
 * @returns {string}
 */
export function pruneEmptyTags(text, { opaqueTags = [] } = {}) {
  let current = text
  while (true) {
    const { tags, markupRanges } = scanMarkup(current, { opaqueTags })
    /** @type {Range[]} */
    const doomed = []
    for (const tag of tags) {
      if (tag.selfClosing || tag.unclosed || tag.opaque || tag.raw || tag.closeStart === null)
        continue
      const open = tag.openEnd
      const close = tag.closeStart
      const blocked = tags.some(
        (other) =>
          other !== tag &&
          other.start >= open &&
          other.end <= close &&
          (other.opaque || other.raw || other.selfClosing),
      )
      if (blocked) continue
      const markup = markupRanges
        .filter(([start, end]) => start >= open && end <= close)
        .map(([start, end]) => /** @type {Range} */ ([start - open, end - open]))
      if (!HAS_CONTENT.test(dropRanges(current.slice(open, close), markup)))
        doomed.push([tag.start, tag.end])
    }
    if (doomed.length === 0) return current
    current = dropRanges(current, doomed)
  }
}
