// @ts-strict

/** @typedef {import('./types.js').Range} Range */
/** @typedef {import('./types.js').ReadonlyRange} ReadonlyRange */
/** @typedef {import('./types.js').Tag} Tag */
/** @typedef {import('./types.js').LanePolicy} LanePolicy */
/** @typedef {import('./types.js').Lane} Lane */
/** @typedef {import('./types.js').ParsedMarkup} ParsedMarkup */
/** @typedef {import('./types.js').MarkupOptions} MarkupOptions */
/** @typedef {import('./types.js').Removal} Removal */
/** @typedef {import('./types.js').Lanes} Lanes */
/** @typedef {{ modelMasked: string, scorchMasked: string, modelGuarded: ReadonlyArray<ReadonlyRange>, scorchGuarded: ReadonlyArray<ReadonlyRange>, tokenRanges: ReadonlyArray<ReadonlyRange>, opaqueRanges: ReadonlyArray<ReadonlyRange>, chat: ReturnType<typeof chatRanges> }} LaneShared */

import { blankRanges, mergeRanges, statusRanges, subtractRanges } from './text.js'
import { BLOCK_TAGS, HAS_CONTENT, TECHNICAL_TAGS, dropRanges, scanMarkup } from './markup-scan.js'
import {
  adjacentQuoteBreaks,
  cappedRangesFor,
  chatRanges,
  frozenRanges,
  labelRanges,
  quoteRanges,
} from './markup-labels.js'

/** @type {Lanes} */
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
 * @param {LanePolicy} policy
 * @param {LaneShared} shared
 * @returns {Lane}
 */
function buildLaneView(policy, shared) {
  const { modelMasked, scorchMasked, modelGuarded, scorchGuarded, tokenRanges, opaqueRanges } =
    shared
  const baseMasked = policy.base === 'scorch' ? scorchMasked : modelMasked
  const baseGuarded = policy.base === 'scorch' ? scorchGuarded : modelGuarded
  const statuses = statusRanges(baseMasked)
  const { prefixes, bodies } = shared.chat
  const masked = blankRanges(
    baseMasked,
    policy.blankStatuses ? [...statuses, ...prefixes] : prefixes,
    policy.adjacentQuoteBreaks
      ? adjacentQuoteBreaks(baseMasked, quoteRanges(baseMasked, [], bodies))
      : [],
  )
  const quotes = quoteRanges(masked, statuses, bodies)
  const labels = policy.labels ? labelRanges(masked, opaqueRanges) : []
  return Object.freeze({
    masked,
    narration: policy.narration ? blankRanges(masked, [...statuses, ...quotes]) : masked,
    statuses: frozenRanges(statuses),
    quotes: frozenRanges(quotes),
    chatBodies: frozenRanges(bodies),
    labels: frozenRanges(labels),
    cappedRanges: frozenRanges(policy.labels ? cappedRangesFor(masked, opaqueRanges, labels) : []),
    guarded: frozenRanges([
      ...baseGuarded,
      ...prefixes,
      ...(policy.guardQuotes ? quotes : []),
      ...(policy.guardStatuses ? statuses : []),
    ]),
    tokenRanges,
    opaqueRanges,
    skipRanges: frozenRanges([...tokenRanges, ...baseGuarded, ...prefixes]),
  })
}

const PARSE_CACHE_LIMIT = 64
/** @type {Map<string, ParsedMarkup>} */
const parseCache = new Map()

/**
 * @param {string} text
 * @param {string | string[]} opaqueTags
 * @param {boolean} scorchOpaque
 * @param {boolean} cleanTrackers
 * @returns {string}
 */
function parseCacheKey(text, opaqueTags, scorchOpaque, cleanTrackers) {
  const opaque = Array.isArray(opaqueTags) ? opaqueTags.join('\0') : (opaqueTags ?? '')
  return `${opaque}\0${scorchOpaque ? 1 : 0}\0${cleanTrackers ? 1 : 0}\0${text}`
}

/**
 * @param {string} key
 * @returns {ParsedMarkup | undefined}
 */
function cachedParse(key) {
  const hit = parseCache.get(key)
  if (!hit) return undefined
  parseCache.delete(key)
  parseCache.set(key, hit)
  return hit
}

/**
 * @param {string} key
 * @param {ParsedMarkup} parsed
 */
function rememberParse(key, parsed) {
  parseCache.set(key, parsed)
  if (parseCache.size > PARSE_CACHE_LIMIT) {
    const oldest = parseCache.keys().next().value
    if (oldest !== undefined) parseCache.delete(oldest)
  }
}

/**
 * Parse markup into lane views.
 * Block and opaque tags end sentences in both masked views, break at the first byte so a scorch pattern cannot eat blanked tag bytes. Raw blocks also end sentences. The model lane never reads opaque content; the scorch lane reads it unless `scorchOpaque` is off. Technical tags stay out. Views build lazily.
 * @param {string} text
 * @param {MarkupOptions} [options]
 * @returns {ParsedMarkup}
 */
function parseMarkup(text, { opaqueTags = [], scorchOpaque = false, cleanTrackers = false } = {}) {
  const cacheKey = parseCacheKey(text, opaqueTags, scorchOpaque, cleanTrackers)
  const cached = cachedParse(cacheKey)
  if (cached) return cached
  const { tags, markupRanges, rawRanges, opaqueRanges } = scanMarkup(text, { opaqueTags })
  const unclosed = tags
    .filter((tag) => tag.unclosed)
    .map((tag) => /** @type {Range} */ ([tag.openEnd, Math.max(tag.end, tag.openEnd)]))
  /** @type {number[]} */
  const breaks = []
  for (const tag of tags) {
    if (!BLOCK_TAGS.has(tag.name) && !(tag.opaque && !tag.unclosed)) continue
    breaks.push(tag.start)
    if (tag.closeEnd) breaks.push(tag.closeStart ?? tag.start)
  }
  for (const [rawStart, rawEnd] of rawRanges) {
    if (rawStart > 0) breaks.push(rawStart - 1)
    if (rawEnd < text.length) breaks.push(rawEnd)
  }
  /** @type {Range[]} */
  const technicalRanges = tags
    .filter(
      (tag) => TECHNICAL_TAGS.has(tag.name) || (cleanTrackers && tag.name === 'internal_states'),
    )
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
  const shared = {
    chat: chatRanges(modelMasked),
    modelMasked,
    scorchMasked,
    modelGuarded,
    scorchGuarded,
    tokenRanges,
    opaqueRanges: frozenRanges(opaqueRanges),
  }
  /** @type {Map<LanePolicy, Lane>} */
  const views = new Map()
  /**
   * @param {LanePolicy} policy
   * @returns {Lane}
   */
  const lane = (policy) => {
    let view = views.get(policy)
    if (view) return view
    view = buildLaneView(policy, shared)
    views.set(policy, view)
    return view
  }
  const parsed = Object.freeze({ lane })
  rememberParse(cacheKey, parsed)
  return parsed
}

/**
 * Text with `ranges` removed.
 * Markup bytes inside a range stay, so the dropped set is the ranges minus the markup ranges. Coordinate remaps downstream shift by this set alone.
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
 * ancestor opaque tag, and, when collapse `points` are supplied, its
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
 * Prune emptied content tags.
 * A tag inside an ancestor opaque tag never prunes: an empty HUD part (a progress-fill div, an icon) is layout, not a cut remnant. Returned collapse points remap into the pruned text for the next pass.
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

export { LANES, parseMarkup, pruneEmptyTagsMapped, removeRanges }
// biome-ignore lint/performance/noBarrelFile: this module is the public seam importers use; scanner and label helpers live in their own modules so each export has one home
export { openTagEnd } from './markup-scan.js'
export { CLOSING_QUOTES, OPENING_QUOTES } from './markup-labels.js'
