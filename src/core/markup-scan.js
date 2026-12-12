// @ts-strict

/** @typedef {import('./types.js').Range} Range */
/** @typedef {import('./types.js').ReadonlyRange} ReadonlyRange */
/** @typedef {import('./types.js').Tag} Tag */
/** @typedef {import('./types.js').ScanResult} ScanResult */
/** @typedef {import('./types.js').MarkupOptions} MarkupOptions */

import { fenceLines, inlineCodeSpan, mergeRanges, subtractRanges } from './text.js'
import { splitList } from '../lists/lists.js'

const RAW_TAGS = new Set(['style', 'script', 'svg', 'pre', 'code'])
// Form controls are never prose: their content stays out of the scorch
// lane even when `scorchOpaque` unblanks ordinary opaque tags.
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
// Tags whose edges are sentence boundaries in masked views. Inline tags
// stay plain spaces so emphasis inside a sentence does not split it.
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
// Unknown tags are trusted only when a matching close exists; unpaired
// unknown tags (`<sigh>`) must not blind the rest of the reply. An unpaired
// unknown tag self-closes only when whitespace, sentence punctuation, or
// end-of-text follows its open end, so a content-hugging unclosed custom
// tag stays opaque.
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
// A styled div is a layout/HUD mock while an unstyled div is a prose container.
const DIV_STYLE_ATTR = /\sstyle\s*=/iu
// Boolean attributes carry no value; any other bare word in a tag open
// is prose, not markup (see `tagAttrsRead`).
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
const UNPAIRED_BOUNDARY = /[\s,.;:!?)\]}…—–]/u
const ATTR_NAME_END = /[A-Za-z0-9_-]$/u

/**
 * @param {string | string[] | null | undefined} value
 * @returns {Set<string>}
 */
function tagNames(value) {
  return new Set(splitList(value).map((name) => name.toLowerCase()))
}

/**
 * Whether the text between a tag name and its `>` reads as attributes.
 * Prose angle brackets (`<left and then she >`, comparisons and arrows
 * whose `>` sits sentences later) otherwise open an unclosed tag that
 * guards the rest of the reply from every cut. Tokens split on
 * unquoted whitespace; each must be a `name`, `name=value` (quoted or
 * bare value), or the self-closing `/`. More than one bare word that is
 * not a known boolean attribute is prose, not an attribute list.
 * @param {string} inner text after the tag name, before `>`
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

/**
 * @param {string} text
 * @param {MarkupOptions} [options]
 * @returns {ScanResult}
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity lint/complexity/noExcessiveLinesPerFunction: scanMarkup is one scanner over coupled tag and stack state; splitting it scatters that state across helpers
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
  let strayCloses = 0
  const fences = fenceLines(text)
  let fenceAt = 0

  while (at < text.length) {
    const start = text.indexOf('<', at)

    while (fenceAt < fences.length && fences[fenceAt].start < at) fenceAt++
    const fence = fences[fenceAt]
    if (fence && fence.start >= at && (start < 0 || start >= fence.start)) {
      const openEnd = Math.min(text.length, fence.lineEnd + 1)
      const closing = fences[fenceAt + 1]
      const closeStart = closing ? closing.start : text.length
      const closeEnd = closing ? closing.lineEnd : text.length
      markupRanges.push([fence.start, openEnd])
      if (closeStart > openEnd) rawRanges.push([openEnd, closeStart])
      if (closeEnd > closeStart) markupRanges.push([closeStart, closeEnd])
      at = closing ? Math.min(text.length, closeEnd + 1) : text.length
      fenceAt += closing ? 2 : 1
      continue
    }
    // Inline code spans (`` `...` ``) guard their contents like fences, so
    // a markup example inside one never opens a tag over the rest of the
    // reply. An unpaired backtick run stays ordinary text.
    const tick = text.indexOf('`', at)
    if (tick >= 0 && (start < 0 || tick < start)) {
      const span = inlineCodeSpan(text, tick)
      markupRanges.push(...span.markup)
      rawRanges.push(...span.raw)
      at = span.end
      continue
    }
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
      const index = innermostTagIndex(stack, name)
      if (index < 0) {
        strayCloses++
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
    const styledDiv = name === 'div' && DIV_STYLE_ATTR.test(text.slice(start, openEnd))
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
      opaque: raw || (opaqueNames.has(name) && (name !== 'div' || styledDiv)),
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
        at = pair.closeEnd
      } else {
        tag.unclosed = true
        tag.opaque = true
        tag.end = text.length
        rawRanges.push([openEnd, text.length])
        at = text.length
      }
      continue
    }

    const unknownUnpaired =
      !tag.selfClosing &&
      !tag.raw &&
      !KNOWN_TAGS.has(name) &&
      !opaqueNames.has(name) &&
      (openEnd >= text.length || UNPAIRED_BOUNDARY.test(text[openEnd] ?? '')) &&
      !rawClose(name, text, openEnd) &&
      !(name.includes(':') && rawClose(name.split(':')[0], text, openEnd))
    if (unknownUnpaired) {
      tag.selfClosing = true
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
    textRanges: subtractRanges([[0, text.length]], excluded),
    markupRanges,
    opaqueRanges,
    rawRanges,
    strayCloses,
  }
}

export { BLOCK_TAGS, HAS_CONTENT, TECHNICAL_TAGS, WS_CHAR, dropRanges, openTagEnd, scanMarkup }
