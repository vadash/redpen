// @ts-strict

/** @typedef {import('./types.js').Range} Range */
/** @typedef {import('./types.js').ReadonlyRange} ReadonlyRange */
/**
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
 * @property {number} strayCloses Close tags matching no open tag on the stack.
 * @typedef {Object} LanePolicy
 * @property {'model' | 'scorch'} base Which base masking the lane starts from: model blanks opaque contents, scorch blanks them only when scorchOpaque is false.
 * @property {boolean} blankStatuses Blank status lines out of masked.
 * @property {boolean} adjacentQuoteBreaks Turn the gap between adjacent quotes into a sentence break in masked.
 * @property {boolean} guardQuotes Add dialogue ranges to guarded.
 * @property {boolean} guardStatuses Add status ranges to guarded.
 * @property {boolean} labels Compute HUD labels and capped ranges from masked.
 * @property {boolean} narration Blank statuses and dialogue out of masked into narration.
 * @typedef {Object} Lane
 * @property {string} masked
 * @property {string} narration
 * @property {ReadonlyArray<readonly [number, number]>} statuses
 * @property {ReadonlyArray<readonly [number, number]>} quotes
 * @property {ReadonlyArray<readonly [number, number]>} labels
 * @property {ReadonlyArray<readonly [number, number]>} cappedRanges
 * @property {ReadonlyArray<readonly [number, number]>} guarded
 * @property {ReadonlyArray<readonly [number, number]>} tokenRanges
 * @property {ReadonlyArray<readonly [number, number]>} opaqueRanges
 * @property {ReadonlyArray<readonly [number, number]>} skipRanges
 * @typedef {Object} Removal
 * @property {string} text
 * @property {Range[]} dropped
 * @typedef {Object} ParsedMarkup
 * @property {(policy: LanePolicy) => Lane} lane Build the masked lane view for one policy row, cached per row.
 * @typedef {Object} MarkupOptions
 * @property {string | string[]} [opaqueTags]
 * @property {boolean} [scorchOpaque] When false the scorch lane hides opaque contents like the model lane; default false keeps trackers untouched unless opted in.
 * @property {number[]} [cuts] Collapse points in the text where a cut removed content (`pruneEmptyTagsMapped` only): when present, only tags containing a point may prune.
 */

import { HAS_WORD, blankRanges, mergeRanges, subtractRanges } from './text.js'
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
const ALL_WHITESPACE = /^\s*$/u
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
const PARA_LEAD_CHAR = /[^\s*_]/u
const UNPAIRED_BOUNDARY = /[\s,.;:!?)\]}…—–]/u
const WS_RUN = /\s+/u
const ATTR_NAME_END = /[A-Za-z0-9_-]$/u
const BULLET_PREFIX = /^\s*[-*•]\s/u
const FIRST_LETTER = /[A-Za-z]/u
const ALNUM_CHAR = /[A-Za-z0-9]/u
const POSSESSIVE_END = /['’]s$/iu
const UPPER_FIRST_CHAR = /^\p{Lu}/u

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

const FENCE_LINE = /^```[^\n]*$/gmu

/**
 * Fence lines (```` ``` ```` at a line start) as bare lines, unpaired:
 * pairing happens in `scanMarkup` when the scan actually reaches a
 * fence outside a comment/raw block, so a ```` ``` ```` inside
 * `<!-- -->`, `<style>` or `<pre>` cannot shift every later pairing.
 * @param {string} text
 * @returns {{ start: number, lineEnd: number }[]}
 */
function fenceLines(text) {
  /** @type {{ start: number, lineEnd: number }[]} */
  const found = []
  for (const match of text.matchAll(FENCE_LINE)) {
    // Single-line inline code such as ```code``` is not a block fence opener.
    if (match[0].slice(3).includes('```')) continue
    found.push({ start: match.index, lineEnd: match.index + match[0].length })
  }
  return found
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

// The model lane reads no opaque content, while the scorch lane finds words inside it unless scorchOpaque is false.
// Both lanes hide an unclosed tag up to its known end: an ancestor's close, or EOF.
// Lane views build on first access, so a caller pays only for its lane.
/** @type {{ model: LanePolicy, scorch: LanePolicy, tic: LanePolicy }} */
const LANES = Object.freeze({
  model: Object.freeze({
    base: 'model',
    blankStatuses: false,
    adjacentQuoteBreaks: false,
    guardQuotes: true,
    guardStatuses: true,
    labels: false,
    narration: true,
  }),
  scorch: Object.freeze({
    base: 'scorch',
    blankStatuses: true,
    adjacentQuoteBreaks: true,
    guardQuotes: false,
    guardStatuses: true,
    labels: true,
    narration: false,
  }),
  tic: Object.freeze({
    base: 'model',
    blankStatuses: true,
    adjacentQuoteBreaks: false,
    guardQuotes: false,
    guardStatuses: true,
    labels: false,
    narration: false,
  }),
})
/**
 * @param {string} text
 * @param {MarkupOptions} [options]
 * @returns {ParsedMarkup}
 */
function parseMarkup(text, { opaqueTags = [], scorchOpaque = false } = {}) {
  const { tags, markupRanges, rawRanges, opaqueRanges } = scanMarkup(text, { opaqueTags })
  const unclosed = tags
    .filter((tag) => tag.unclosed)
    .map((tag) => /** @type {Range} */ ([tag.openEnd, Math.max(tag.end, tag.openEnd)]))
  // Block-level and opaque tags end sentences in both masked views: without
  // a break the segmenter runs the text on either side of the tag together
  // and a whole cut can swallow the neighbouring block. The break sits at
  // the tag's first byte, not its last: Scorch regexes run on the whole
  // masked text, so a trailing `[^.!?\n]*` would otherwise consume the
  // blanked tag bytes up to the far edge (`frame</details` in a hit).
  /** @type {number[]} */
  const breaks = []
  for (const tag of tags) {
    if (!BLOCK_TAGS.has(tag.name) && !(tag.opaque && !tag.unclosed)) continue
    breaks.push(tag.start)
    if (tag.closeEnd) breaks.push(tag.closeStart ?? tag.start)
  }
  // Raw blocks (style/script/svg/pre/code, fenced code) also end sentences.
  for (const [rawStart, rawEnd] of rawRanges) {
    if (rawStart > 0) breaks.push(rawStart - 1)
    if (rawEnd < text.length) breaks.push(rawEnd)
  }
  // Technical tags keep their content out of the scorch lane always.
  /** @type {Range[]} */
  const technicalRanges = tags
    .filter((tag) => TECHNICAL_TAGS.has(tag.name))
    .map((tag) => /** @type {Range} */ ([tag.openEnd, tag.closeStart ?? tag.end]))
  const modelMasked = blankRanges(
    text,
    [...markupRanges, ...rawRanges, ...unclosed, ...opaqueRanges],
    breaks,
  )
  const scorchMasked = blankRanges(
    text,
    [
      ...markupRanges,
      ...rawRanges,
      ...unclosed,
      ...technicalRanges,
      ...(scorchOpaque ? [] : opaqueRanges),
    ],
    breaks,
  )
  const modelGuarded = frozenRanges([...opaqueRanges, ...rawRanges, ...unclosed])
  const scorchGuarded = frozenRanges([
    ...rawRanges,
    ...unclosed,
    ...technicalRanges,
    ...(scorchOpaque ? [] : opaqueRanges),
  ])
  const tokenRanges = frozenRanges([...markupRanges, ...rawRanges])
  const opaqueFrozen = frozenRanges(opaqueRanges)
  /** @type {Map<LanePolicy, Lane>} */
  const views = new Map()
  /**
   * @param {LanePolicy} policy
   * @returns {Lane}
   */
  // biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one lane build over the shared masked and guarded views; splitting it scatters the view-freeze state
  const lane = (policy) => {
    let view = views.get(policy)
    if (view) return view
    const baseMasked = policy.base === 'scorch' ? scorchMasked : modelMasked
    const baseGuarded = policy.base === 'scorch' ? scorchGuarded : modelGuarded
    const statuses = statusRanges(baseMasked)
    const masked = blankRanges(
      baseMasked,
      policy.blankStatuses ? statuses : [],
      policy.adjacentQuoteBreaks ? adjacentQuoteBreaks(baseMasked, quoteRanges(baseMasked)) : [],
    )
    const quotes = quoteRanges(masked, statuses)
    const labels = policy.labels ? labelRanges(masked, opaqueRanges) : []
    view = Object.freeze({
      masked,
      narration: policy.narration ? blankRanges(masked, [...statuses, ...quotes]) : masked,
      statuses: frozenRanges(statuses),
      quotes: frozenRanges(quotes),
      labels: frozenRanges(labels),
      cappedRanges: frozenRanges(
        policy.labels ? cappedRangesFor(masked, opaqueRanges, labels) : [],
      ),
      guarded: frozenRanges([
        ...baseGuarded,
        ...(policy.guardQuotes ? quotes : []),
        ...(policy.guardStatuses ? statuses : []),
      ]),
      tokenRanges,
      opaqueRanges: opaqueFrozen,
      skipRanges: frozenRanges([...tokenRanges, ...baseGuarded]),
    })
    views.set(policy, view)
    return view
  }
  return Object.freeze({ lane })
}

/**
 * Text with `ranges` removed, plus the ranges actually dropped: markup
 * bytes inside a range stay, so the dropped set is the ranges minus the
 * markup ranges. Coordinate remaps downstream shift by this set alone.
 * @param {string} text
 * @param {ReadonlyArray<ReadonlyRange>} ranges
 * @returns {Removal}
 */
function removeRanges(text, ranges) {
  const markup = mergeRanges(scanMarkup(text).markupRanges)
  const dropped = subtractRanges(mergeRanges(ranges), markup)
  return { text: dropRanges(text, dropped), dropped }
}
/**
 * Whether `tag` sits inside an ancestor opaque tag's content span.
 * @param {Tag[]} tags
 * @param {Tag} tag
 * @returns {boolean}
 */
function insideOpaqueTag(tags, tag) {
  return tags.some(
    (other) =>
      other !== tag &&
      other.opaque &&
      tag.start >= other.openEnd &&
      tag.end <= (other.closeStart ?? other.end),
  )
}

/**
 * Collapse points remapped through merged ranges removed from the text:
 * a point before a range keeps its offset, a point inside a range lands
 * on the range's collapse position, a point after shifts left past it.
 * @param {number[]} points
 * @param {Range[]} merged
 * @returns {number[]}
 */
function shiftedPoints(points, merged) {
  return points.map((point) => {
    let shift = 0
    for (const [start, end] of merged) {
      if (point < start) break
      if (point >= end) {
        shift += end - start
        continue
      }
      return start - shift
    }
    return point - shift
  })
}

/**
 * Whether `tag` may prune at all: closed content tag, not inside an
 * ancestor opaque tag, and — when collapse `points` are supplied — its
 * interior holds a point, so only a tag a cut emptied qualifies.
 * @param {Tag} tag
 * @param {Tag[]} tags
 * @param {number[] | undefined} points
 * @returns {boolean}
 */
function tagPrunable(tag, tags, points) {
  if (
    tag.selfClosing ||
    tag.unclosed ||
    (tag.opaque && tag.name !== 'div') ||
    tag.closeStart === null
  )
    return false
  if (insideOpaqueTag(tags, tag)) return false
  const close = tag.closeStart
  return !points || points.some((point) => point >= tag.openEnd && point <= close)
}

/**
 * Whether `tag`'s interior holds no content once nested markup bytes are
 * discounted, and no opaque or void child blocks pruning it.
 * @param {string} current
 * @param {Tag} tag
 * @param {Tag[]} tags
 * @param {Range[]} markupRanges
 * @returns {boolean}
 */
function tagEmptied(current, tag, tags, markupRanges) {
  const open = tag.openEnd
  const close = tag.closeStart
  if (close === null) return false
  const blocked = tags.some(
    (other) =>
      other !== tag &&
      other.start >= open &&
      other.end <= close &&
      (other.opaque || other.selfClosing),
  )
  if (blocked) return false
  const markup = markupRanges
    .filter(([start, end]) => start >= open && end <= close)
    .map(([start, end]) => /** @type {Range} */ ([start - open, end - open]))
  return !HAS_CONTENT.test(dropRanges(current.slice(open, close), markup))
}

/**
 * Prune emptied content tags. A tag inside an ancestor opaque tag never
 * prunes: an empty HUD part (a progress-fill div, an icon) is layout, not
 * a cut remnant. When `cuts` collapse points are supplied, only a tag
 * whose interior holds a point may prune, so a pre-existing empty tag
 * elsewhere survives an unrelated cut; the returned points are remapped
 * into the pruned text for the next pass.
 * @param {string} text
 * @param {MarkupOptions} [options]
 * @returns {{ text: string, cuts: number[] | undefined }}
 */
function pruneEmptyTagsMapped(text, { opaqueTags = [], cuts } = {}) {
  let current = text
  /** @type {number[] | undefined} */
  let points = cuts ? [...cuts] : undefined
  while (true) {
    const { tags, markupRanges } = scanMarkup(current, { opaqueTags })
    /** @type {Range[]} */
    const doomed = []
    for (const tag of tags) {
      if (tagPrunable(tag, tags, points) && tagEmptied(current, tag, tags, markupRanges))
        doomed.push([tag.start, tag.end])
    }
    if (doomed.length === 0) return { text: current, cuts: points }
    const merged = mergeRanges(doomed)
    current = dropRanges(current, merged)
    if (points) points = shiftedPoints(points, merged)
  }
}

/**
 * @param {string} text
 * @param {MarkupOptions} [options]
 * @returns {string}
 */
function pruneEmptyTags(text, options = {}) {
  return pruneEmptyTagsMapped(text, options).text
}
const DIGIT_CHAR = /\d/u
const INCH_MEASURE = /\d['‘’]\d+$/u
const WORD_CHAR = /[\p{L}\p{N}]/u
const BLANK_LINE = /(?:\r?\n)[ \t]*(?:\r?\n)/u
const STATUS_LINE = /^\s*\[[^\]]*\]\s*$/u
const FIELD_LABEL =
  /^\s*(?:[-*•]\s*)?[*_]{0,2}\s*(?:\[[^\]]*\]\s*)?[*_]{0,2}\s*[A-Za-z][A-Za-z0-9 _'’;-]{0,40}(?:\s*:[*_]{0,2}|[*_]{0,2}\s*:)/u
const OPENING_QUOTES = new Set(['“', '«'])
const PIPE_LABEL =
  /\|\s*[*_]{0,2}\s*(?:\[[^\]]*\]\s*)?[*_]{0,2}\s*[A-Za-z][A-Za-z0-9 _'’;-]{0,40}(?:\s*:[*_]{0,2}|[*_]{0,2}\s*:)/gu
const CLOSING_QUOTES = new Set(['”', '»'])

/**
 * @param {string} text
 * @param {(line: string, lineStart: number) => void} fn
 * @returns {void}
 */
function eachLine(text, fn) {
  let lineStart = 0
  for (const line of text.split('\n')) {
    fn(line, lineStart)
    lineStart += line.length + 1
  }
}

/**
 * @param {string} text
 * @returns {Range[]}
 */
function statusRanges(text) {
  /** @type {Range[]} */
  const found = []
  eachLine(text, (line, lineStart) => {
    if (STATUS_LINE.test(line)) found.push([lineStart, lineStart + line.length])
  })
  return found
}

// Connectors allowed lowercase inside a Title-Case field name.
const SMALL_LABEL_WORDS = new Set(['of', 'the', 'and', 'for', 'at', 'in', 'on', 'a', 'an', 'de'])

/**
 * Whether a `FIELD_LABEL` match is a field label rather than prose that
 * merely opens a line with a colon (`First rule: don't move.`): inside an
 * opaque block any line-start colon shape is a HUD key, and outside one
 * only structural or HUD-shaped names count — a bullet, a bracket
 * prefix, emphasis markers hugging the name, a single-word name, a
 * possessive name, or a Title-Case name. A sentence-case opener is
 * narration, so slop words before its colon stay scorchable.
 * @param {string} raw matched label text
 * @param {number} start offset of `raw` in the masked text
 * @param {number} end offset just past `raw`
 * @param {ReadonlyArray<ReadonlyRange>} opaqueRanges
 * @returns {boolean}
 */
function isFieldLabel(raw, start, end, opaqueRanges) {
  if (opaqueRanges.some(([from, to]) => start >= from && end <= to)) return true
  if (BULLET_PREFIX.test(raw) || raw.includes('[')) return true
  const firstLetter = raw.search(FIRST_LETTER)
  if (firstLetter < 0) return false
  // `*` never occurs inside a label name, and a `_` before the first
  // letter is an emphasis opener; both mark a HUD-style label.
  if (raw.includes('*') || raw.slice(0, firstLetter).includes('_')) return true
  let lastLetter = raw.length - 1
  while (lastLetter > firstLetter && !ALNUM_CHAR.test(raw[lastLetter])) lastLetter--
  const tokens = raw
    .slice(firstLetter, lastLetter + 1)
    .split(WS_RUN)
    .filter(Boolean)
  if (tokens.length <= 1) return true
  // A possessive field name (`Kennedi's mood:`) or a Title-Case name
  // (`Current Mood:`, `Time of Day:`) reads as a HUD key, while a
  // sentence-case opener (`First rule:`, `The truth:`) is narration.
  if (tokens.some((token) => POSSESSIVE_END.test(token))) return true
  return tokens.every(
    (token) => UPPER_FIRST_CHAR.test(token) || SMALL_LABEL_WORDS.has(token.toLowerCase()),
  )
}

/**
 * @param {string} text
 * @param {ReadonlyArray<ReadonlyRange>} [opaqueRanges]
 * @returns {Range[]}
 */
function labelRanges(text, opaqueRanges = []) {
  /** @type {Range[]} */
  const found = []
  eachLine(text, (line, lineStart) => {
    const match = line.match(FIELD_LABEL)
    if (match) {
      // The label starts at its first non-blank byte: leading blanks may
      // be a blanked block tag, and a range starting there would fall
      // outside the opaque range the HUD row belongs to.
      const lead = match[0].length - match[0].trimStart().length
      const start = lineStart + lead
      if (isFieldLabel(match[0], start, lineStart + match[0].length, opaqueRanges))
        found.push([start, lineStart + match[0].length])
    }
    for (const pipe of line.matchAll(PIPE_LABEL))
      found.push([lineStart + pipe.index, lineStart + pipe.index + pipe[0].length])
  })
  return found
}

/**
 * HUD rows inside opaque ranges: labels there, plus lines that start
 * with `- `, `•` or `|`, or contain `|` (a `sola_board` row has no colon
 * label). A whole cut overlapping one caps to the matched words instead.
 * @param {string} text
 * @param {ReadonlyArray<ReadonlyRange>} opaqueRanges
 * @param {ReadonlyArray<ReadonlyRange>} labels
 * @returns {Range[]}
 */
function cappedRangesFor(text, opaqueRanges, labels) {
  /** @type {Range[]} */
  const found = []
  for (const [labelStart, labelEnd] of labels) {
    const range = opaqueRanges.find(([s, e]) => labelStart >= s && labelEnd <= e)
    if (!range) continue
    const lineStart = text.lastIndexOf('\n', labelStart - 1) + 1
    const newline = text.indexOf('\n', labelEnd)
    const lineEnd = newline < 0 ? text.length : newline
    found.push([Math.max(lineStart, range[0]), Math.min(lineEnd, range[1])])
  }
  eachLine(text, (line, lineStart) => {
    const lineEnd = lineStart + line.length
    const trimmed = line.trimStart()
    const row =
      trimmed.startsWith('- ') ||
      trimmed.startsWith('•') ||
      trimmed.startsWith('·') ||
      trimmed.startsWith('|') ||
      line.includes('|')
    if (!row) return
    for (const [s, e] of opaqueRanges) {
      const from = Math.max(lineStart, s)
      const to = Math.min(lineEnd, e)
      if (from < to) found.push([from, to])
    }
  })
  return found
}

/**
 * @param {string} text
 * @param {number} at
 * @returns {boolean}
 */
function atLineStart(text, at) {
  let before = at - 1
  while (text[before] === ' ' || text[before] === '\t') before--
  return before < 0 || text[before] === '\n'
}

/**
 * A reopening quote is followed directly by dialogue (skipping emphasis
 * markers); a closing quote at a line start is followed by prose instead.
 * @param {string} text
 * @param {number} at
 * @returns {boolean}
 */
function quoteReopens(text, at) {
  let next = at + 1
  while (text[next] === '*' || text[next] === '_') next++
  return HAS_WORD.test(text[next] ?? '')
}

/**
 * Whether a digit-followed `"`, while a quote is open, is a bare inch
 * mark rather than the close: the next `"` in the same paragraph exists
 * and is attached to the preceding word/punctuation (a real close, e.g.
 * `pipe!"`). When the next quote is whitespace-preceded (a later opening
 * quote) the digit quote still closes.
 * @param {string} text
 * @param {number} at
 * @returns {boolean}
 */
function bareInch(text, at) {
  const next = text.indexOf('"', at + 1)
  if (next < 0 || next === at + 1) return false
  if (BLANK_LINE.test(text.slice(at, next))) return false
  // No word between the quotes (`10"—"Wait!"`): the next quote opens the
  // following utterance, so the digit quote closes this one.
  if (!WORD_CHAR.test(text.slice(at + 1, next))) return false
  const before = text[next - 1]
  return before !== undefined && !WS_CHAR.test(before)
}

/**
 * @param {string} text
 * @param {number} at
 * @param {number} open
 * @param {Range[]} found
 * @returns {number} the open-quote offset after this character, or -1
 */
function quoteStep(text, at, open, found) {
  const char = text[at]
  if (char === '"') {
    // An inch mark after a digit (`6'2" tall`) is not an opening quote;
    // only skip it while no quote is open, so a closing quote after a
    // digit inside dialogue still closes. A feet/inches measure inside
    // dialogue (`5'10"`) ends digit-apostrophe-digit before the mark and
    // is skipped even while a quote is open.
    const inch = INCH_MEASURE.test(text.slice(Math.max(0, at - 16), at))
    if (
      DIGIT_CHAR.test(text[at - 1] ?? '') &&
      (open < 0 || inch || (open >= 0 && bareInch(text, at)))
    )
      return open
    if (open >= 0 && atLineStart(text, at) && quoteReopens(text, at)) {
      found.push([open, at])
      return at
    }
    if (open < 0) return at
    found.push([open, at + 1])
    return -1
  }
  if (OPENING_QUOTES.has(char)) return open < 0 ? at : open
  if (CLOSING_QUOTES.has(char) && open >= 0) {
    found.push([open, at + 1])
    return -1
  }
  return open
}

/**
 * Whether `at` (a newline) begins a blank line.
 * @param {string} text
 * @param {number} at
 * @returns {boolean}
 */
function blankLineAt(text, at) {
  let next = at
  if (text[next] === '\r') next++
  if (text[next] !== '\n') return false
  next++
  while (text[next] === ' ' || text[next] === '\t') next++
  if (text[next] === '\r') next++
  return text[next] === '\n'
}

/**
 * The first character of the paragraph following a blank line at `at`.
 * @param {string} text
 * @param {number} at
 * @returns {string}
 */
function paragraphLead(text, at) {
  const from = text.slice(at + 1)
  const start = from.search(PARA_LEAD_CHAR)
  return start < 0 ? '' : (from[start] ?? '')
}

/**
 * Whether the paragraph after the blank line at `at` carries the quote
 * to a close attached to its last word, rather than opening a new utterance.
 * @param {string} text
 * @param {number} at
 * @returns {boolean}
 */
function paragraphCarriesQuote(text, at) {
  for (let next = at + 1; next < text.length; next++) {
    if (blankLineAt(text, next)) return false
    const char = text[next] ?? ''
    if (char === '"') return !WS_CHAR.test(text[next - 1] ?? ' ')
    if (CLOSING_QUOTES.has(char)) return true
    if (OPENING_QUOTES.has(char)) return false
  }
  return false
}

/**
 * Quotes are scanned over the whole text because dialogue routinely spans
 * paragraphs. A paragraph that reopens its quote (`"Para one\n\n"Para two"`)
 * closes the previous span at the reopening quote instead of carrying it.
 * A blank line whose next paragraph does not reopen the quote closes the
 * span there, so one unclosed quote cannot swallow following narration
 * paragraphs, unless that paragraph carries the quote to a close
 * attached to its last word.
 * A quote left open at EOF names no range: a stray `"` (an inch mark, a
 * missed close) would otherwise turn the whole narration tail into dialogue.
 * @param {string} text
 * @param {ReadonlyArray<ReadonlyRange>} [statuses] Masked status ranges:
 * a status line blanked to spaces reads as a space-filled blank line, but
 * a quote spanning it stays open.
 * @returns {Range[]}
 */
function quoteRanges(text, statuses = []) {
  /** @type {Range[]} */
  const found = []
  let open = -1
  for (let at = 0; at < text.length; at++) {
    if (
      open >= 0 &&
      (text[open] === '"' || OPENING_QUOTES.has(text[open] ?? '')) &&
      blankLineAt(text, at) &&
      !statuses.some(([start, end]) => {
        const lineStart = text[at] === '\r' && text[at + 1] === '\n' ? at + 2 : at + 1
        const lineEnd = text.indexOf('\n', lineStart)
        return start < lineEnd && end > lineStart
      })
    ) {
      const lead = paragraphLead(text, at)
      if (lead !== '"' && !OPENING_QUOTES.has(lead) && !paragraphCarriesQuote(text, at)) {
        found.push([open, at])
        open = -1
        continue
      }
    }
    open = quoteStep(text, at, open, found)
  }
  return found
}

/**
 * Whitespace offsets between adjacent quotes (`"..." "..."`): a break
 * there keeps the segmenter from fusing two utterances (one left behind
 * when a cut removes the sentence between them) into a single sentence.
 * @param {string} text
 * @param {ReadonlyArray<ReadonlyRange>} quotes
 * @returns {number[]}
 */
function adjacentQuoteBreaks(text, quotes) {
  /** @type {number[]} */
  const breaks = []
  for (let index = 1; index < quotes.length; index++) {
    const [, prevEnd] = quotes[index - 1]
    const [start] = quotes[index]
    if (prevEnd < start && text[prevEnd] === ' ' && ALL_WHITESPACE.test(text.slice(prevEnd, start)))
      breaks.push(prevEnd)
  }
  return breaks
}

/**
 * @param {ReadonlyArray<ReadonlyRange>} ranges
 * @returns {ReadonlyArray<readonly [number, number]>}
 */
function frozenRanges(ranges) {
  return Object.freeze(mergeRanges(ranges).map((range) => Object.freeze(range)))
}

export {
  BLOCK_TAGS,
  LANES,
  parseMarkup,
  removeRanges,
  pruneEmptyTagsMapped,
  pruneEmptyTags,
  scanMarkup,
  openTagEnd,
  quoteRanges,
  OPENING_QUOTES,
  CLOSING_QUOTES,
}
