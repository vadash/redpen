// @ts-strict
// Unknown tags are trusted when a matching close exists or when unpaired at a boundary / proven inline by a closed same-tag peer; other unclosed inline tags cap at the paragraph break so formatting typos cannot blind later prose.
// A div is a layout or HUD mock; semantic containers such as section and article hold prose.

/** @typedef {import('./types.js').Range} Range */
/** @typedef {import('./types.js').ReadonlyRange} ReadonlyRange */
/** @typedef {import('./types.js').Tag} Tag */
/** @typedef {import('./types.js').ScanResult} ScanResult */
/** @typedef {import('./types.js').MarkupOptions} MarkupOptions */

import { fenceLines, inlineCodeSpan, mergeRanges, subtractRanges } from './text.js'
import { splitList } from '../lists/lists.js'

const RAW_TAGS = new Set(['style', 'script', 'svg', 'pre', 'code'])
const TECHNICAL_TAGS = new Set(['textarea', 'input', 'select', 'option', 'button'])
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
const BLOCK_TAGS = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'br',
  'dd',
  'details',
  'div',
  'dl',
  'dt',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'summary',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'ul',
])
const KNOWN_TAGS = new Set([
  ...BLOCK_TAGS,
  ...VOID_TAGS,
  ...RAW_TAGS,
  ...TECHNICAL_TAGS,
  'span',
  'em',
  'strong',
  'b',
  'i',
  'u',
  's',
  'a',
  'small',
  'sub',
  'sup',
  'mark',
  'q',
  'cite',
  'abbr',
  'time',
  'font',
  'center',
  'strike',
  'tt',
  'big',
])
const HAS_CONTENT = /\S/u
const OPEN_TAG = /<([A-Za-z][A-Za-z0-9:_-]*)(?=[\s/>])/uy
const CLOSE_TAG = /<\/([A-Za-z][A-Za-z0-9:_-]*)\s*>/uy
const BOOLEAN_ATTRS = new Set([
  'async',
  'autofocus',
  'autoplay',
  'checked',
  'controls',
  'default',
  'defer',
  'disabled',
  'hidden',
  'loop',
  'multiple',
  'muted',
  'open',
  'playsinline',
  'readonly',
  'required',
  'reversed',
  'selected',
])
const ATTR_TOKEN = /^([A-Za-z_][A-Za-z0-9_:.-]*?)(?:=("[^"]*"|'[^']*'|[^\s"'=<>`]+))?\/?$/u
const WS_CHAR = /\s/u
const BLANK_LINE = /\r?\n[ \t]*\r?\n/u
const UNPAIRED_BOUNDARY = /[\s,.;:!?)\]}…—–"'“”‘’«»*_]/u
const ATTR_NAME_END = /[A-Za-z0-9_-]$/u

/**
 * @param {string | string[] | null | undefined} value
 * @returns {Set<string>}
 */
function tagNames(value) {
  return new Set(splitList(value).map((name) => name.toLowerCase()))
}

/**
 * Whether the text between a tag name and `>` reads as attributes.
 * Prose angle brackets (comparisons and arrows whose `>` sits sentences later) would otherwise open an unclosed tag that guards the rest of the reply from every cut.
 * @param {string} inner
 * @returns {boolean}
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one tokenise-then-validate pass over quoted attribute text; splitting it scatters the quote/token state
function tagAttrsRead(inner) {
  /** @type {string[]} */
  const tokens = []
  let token = ''
  let quote = ''
  for (const char of inner) {
    if (quote) {
      token += char
      if (char === quote) quote = ''
    } else if (char === '"' || char === "'") {
      quote = char
      token += char
    } else if (WS_CHAR.test(char)) {
      if (token) tokens.push(token)
      token = ''
    } else token += char
  }
  if (token) tokens.push(token)
  let bare = 0
  for (const entry of tokens) {
    if (entry === '/') continue
    const match = ATTR_TOKEN.exec(entry)
    if (!match) return false
    const [, name, value] = match
    if (value !== undefined) continue
    if (!name || !ATTR_NAME_END.test(name)) return false
    if (BOOLEAN_ATTRS.has(name.toLowerCase())) continue
    bare++
    if (bare > 1) return false
  }
  return true
}

/**
 * Index just past the `>` closing a tag open whose name ends at `from`,
 * or -1 when no such close reads as markup before another `<` or EOF.
 * @param {string} text
 * @param {number} from index just after the tag name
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
      return tagAttrsRead(text.slice(from, at)) ? at + 1 : -1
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
 * @param {Tag[]} stack
 * @param {string} name
 * @returns {number}
 */
function innermostTagIndex(stack, name) {
  for (let at = stack.length - 1; at >= 0; at--) {
    if (stack[at]?.name === name) return at
  }
  for (let at = stack.length - 1; at >= 0; at--) {
    const stackName = stack[at]?.name
    if (stackName && (stackName.startsWith(`${name}:`) || name.startsWith(`${stackName}:`)))
      return at
  }
  return -1
}

/** @typedef {{ tags: Tag[], markupRanges: Range[], opaqueRanges: Range[], rawRanges: Range[], stack: Tag[], opaqueNames: Set<string>, fences: import('./types.js').FenceLine[], fenceAt: number, at: number, strayCloses: number }} ScanState */

/**
 * @param {string} text
 * @param {import('./types.js').FenceLine} fence
 * @param {ScanState} state
 */
function scanFence(text, fence, state) {
  const openEnd = Math.min(text.length, fence.lineEnd + 1)
  const closing = state.fences[state.fenceAt + 1]
  const closeStart = closing ? closing.start : text.length
  const closeEnd = closing ? closing.lineEnd : text.length
  state.markupRanges.push([fence.start, openEnd])
  if (closeStart > openEnd) state.rawRanges.push([openEnd, closeStart])
  if (closeEnd > closeStart) state.markupRanges.push([closeStart, closeEnd])
  state.at = closing ? Math.min(text.length, closeEnd + 1) : text.length
  state.fenceAt += closing ? 2 : 1
}

/**
 * @param {string} text
 * @param {number} start
 * @param {ScanState} state
 * @returns {boolean}
 */
function scanFenceOrCode(text, start, state) {
  const { at, fences, markupRanges, rawRanges } = state
  while (state.fenceAt < fences.length && fences[state.fenceAt].start < at) state.fenceAt++
  const fence = fences[state.fenceAt]
  if (fence && (start < 0 || start >= fence.start)) {
    scanFence(text, fence, state)
    return true
  }
  const tick = text.indexOf('`', at)
  if (tick < 0 || (start >= 0 && tick >= start)) return false
  const span = inlineCodeSpan(text, tick)
  markupRanges.push(...span.markup)
  rawRanges.push(...span.raw)
  state.at = span.end
  return true
}

/**
 * @param {string} name
 * @returns {string}
 */
function baseTagName(name) {
  const colon = name.indexOf(':')
  return colon < 0 ? name : name.slice(0, colon)
}

/**
 * Whether another tag with the same base name closed cleanly within a single paragraph.
 * @param {Tag} tag
 * @param {Tag[]} tags
 * @param {string} text
 * @returns {boolean}
 */
function hasClosedInlinePeer(tag, tags, text) {
  const base = baseTagName(tag.name)
  return tags.some(
    (other) =>
      other !== tag &&
      !other.selfClosing &&
      !other.unclosed &&
      other.closeStart !== null &&
      baseTagName(other.name) === base &&
      !BLANK_LINE.test(text.slice(other.openEnd, other.closeStart)),
  )
}

/**
 * Cap an unclosed inline tag at the first paragraph break or later structural/same-name open.
 * @param {Tag} tag
 * @param {string} text
 * @param {Tag[]} tags
 * @param {Set<string>} opaqueNames
 * @param {number} endBound
 * @returns {number}
 */
function inlineUnclosedEnd(tag, text, tags, opaqueNames, endBound) {
  let bound = endBound
  const blank = BLANK_LINE.exec(text.slice(tag.openEnd, bound))
  if (blank) bound = tag.openEnd + blank.index
  const base = baseTagName(tag.name)
  for (const other of tags) {
    if (other.start < tag.openEnd || other.start >= bound) continue
    if (
      BLOCK_TAGS.has(other.name) ||
      RAW_TAGS.has(other.name) ||
      TECHNICAL_TAGS.has(other.name) ||
      opaqueNames.has(other.name) ||
      baseTagName(other.name) === base
    ) {
      bound = other.start
      break
    }
  }
  return bound
}

/**
 * Resolve a tag left unclosed at an ancestor close or EOF.
 * Unpaired unknown tags at boundary punctuation or proven inline by a closed peer self-close;
 * other unclosed inline tags cap at the end of their paragraph instead of blinding later prose.
 * @param {Tag} tag
 * @param {string} text
 * @param {ScanState} state
 * @param {number} endBound
 * @param {boolean} setCloseStart
 */
function resolveUnclosedTag(tag, text, state, endBound, setCloseStart) {
  const { opaqueNames, tags } = state
  const isContainer =
    tag.raw || opaqueNames.has(tag.name) || TECHNICAL_TAGS.has(tag.name) || BLOCK_TAGS.has(tag.name)
  if (isContainer) {
    tag.unclosed = true
    tag.opaque = true
    if (setCloseStart) tag.closeStart = endBound
    tag.end = endBound
    return
  }
  const isUnpairedUnknown =
    !KNOWN_TAGS.has(tag.name) &&
    (tag.openEnd >= endBound ||
      UNPAIRED_BOUNDARY.test(text[tag.openEnd] ?? '') ||
      hasClosedInlinePeer(tag, tags, text))
  if (isUnpairedUnknown) {
    tag.selfClosing = true
    tag.unclosed = false
    tag.opaque = false
    tag.end = tag.openEnd
    return
  }
  const capped = inlineUnclosedEnd(tag, text, tags, opaqueNames, endBound)
  tag.unclosed = true
  tag.opaque = true
  if (setCloseStart) tag.closeStart = capped
  tag.end = capped
}

/**
 * @param {string} text
 * @param {number} start
 * @param {ScanState} state
 * @returns {boolean}
 */
function handleCloseTag(text, start, state) {
  CLOSE_TAG.lastIndex = start
  const close = CLOSE_TAG.exec(text)
  if (!close) return false
  const { stack, markupRanges, opaqueRanges } = state
  const end = start + close[0].length
  const name = close[1].toLowerCase()
  markupRanges.push([start, end])
  state.at = end
  const index = innermostTagIndex(stack, name)
  if (index < 0) {
    state.strayCloses++
    return true
  }
  for (let above = stack.length - 1; above > index; above--) {
    resolveUnclosedTag(stack[above], text, state, start, true)
  }
  const tag = stack[index]
  stack.length = index
  tag.closeStart = start
  tag.closeEnd = end
  tag.end = end
  tag.unclosed = false
  if (tag.opaque) opaqueRanges.push([tag.openEnd, tag.closeStart])
  return true
}

/**
 * @param {string} text
 * @param {number} start
 * @param {ScanState} state
 */
function handleOpenTag(text, start, state) {
  state.at = start + 1
  OPEN_TAG.lastIndex = start
  const open = OPEN_TAG.exec(text)
  if (!open) return
  const openEnd = openTagEnd(text, start + open[0].length)
  if (openEnd < 0) return
  const { opaqueNames, markupRanges, rawRanges } = state
  const [, rawName] = open
  const name = rawName.toLowerCase()
  const selfClosing =
    VOID_TAGS.has(name) ||
    text
      .slice(start, openEnd - 1)
      .trimEnd()
      .endsWith('/')
  const raw = RAW_TAGS.has(name)
  /** @type {Tag} */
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
  state.tags.push(tag)
  state.at = openEnd
  if (selfClosing) return
  if (raw) {
    const pair = rawClose(name, text, openEnd)
    if (pair) {
      tag.closeStart = pair.closeStart
      tag.closeEnd = pair.closeEnd
      tag.end = pair.closeEnd
      markupRanges.push([pair.closeStart, pair.closeEnd])
      rawRanges.push([openEnd, pair.closeStart])
      state.at = pair.closeEnd
    } else {
      tag.unclosed = true
      tag.opaque = true
      tag.end = text.length
      rawRanges.push([openEnd, text.length])
      state.at = text.length
    }
    return
  }
  state.stack.push(tag)
}

/**
 * Inline code guards markup examples. Ancestor closes end descendants at that position;
 * unclosed container tags stay opaque through EOF while inline formatting tags resolve locally.
 * @param {string} text
 * @param {MarkupOptions} [options]
 * @returns {ScanResult}
 */
function scanMarkup(text, { opaqueTags = [] } = {}) {
  /** @type {ScanState} */
  const state = {
    tags: [],
    markupRanges: [],
    opaqueRanges: [],
    rawRanges: [],
    stack: [],
    opaqueNames: tagNames(opaqueTags),
    fences: fenceLines(text),
    fenceAt: 0,
    at: 0,
    strayCloses: 0,
  }
  while (state.at < text.length) {
    const start = text.indexOf('<', state.at)
    if (scanFenceOrCode(text, start, state)) continue
    if (start < 0) break
    if (text.startsWith('<!--', start)) {
      const close = text.indexOf('-->', start + 4)
      const end = close < 0 ? text.length : close + 3
      state.markupRanges.push([start, end])
      state.at = end
      continue
    }
    if (!handleCloseTag(text, start, state)) handleOpenTag(text, start, state)
  }
  for (const tag of state.stack) resolveUnclosedTag(tag, text, state, text.length, false)
  const { tags, markupRanges, opaqueRanges, rawRanges, strayCloses } = state
  const excluded = mergeRanges([...markupRanges, ...opaqueRanges, ...rawRanges])
  return {
    tags,
    textRanges: subtractRanges([[0, text.length]], excluded),
    markupRanges,
    opaqueRanges,
    rawRanges,
    strayCloses,
  }
}

export { BLOCK_TAGS, HAS_CONTENT, TECHNICAL_TAGS, WS_CHAR, dropRanges, openTagEnd, scanMarkup }
