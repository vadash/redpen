// @ts-strict

// Remainder preview: what survives of one sentence after a cut, shown
// the way live cleanup in src/cut/cut.js leaves it. Slice-local rules
// (edge emphasis, opening capitalisation) stay here; the shared
// primitives they call live in src/cut/cut-capitalise.js and
// src/cut/cut-cleanup.js.

import {
  INLINE_FORMATTING_TAGS,
  capitaliseSliceOpening,
  isSentenceOpening,
  quoteOpensSentence,
} from '../cut/cut-capitalise.js'
import { parityClosingQuotes, scrubFragmentText } from '../cut/cut-cleanup.js'
import { trailingQuote } from '../cut/cut-text.js'
import { ANY_WHITESPACE } from '../cut/cut-tidy.js'
import { BR_SENTINEL, overlapsSentence, sliceWalk } from './debug-stream.js'

/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('./debug-export-types.js').TagPiece} TagPiece */
/** @typedef {import('./debug-export-types.js').NumberedCut} NumberedCut */

const INLINE_TAG_STRIP = new RegExp(
  `<\\/?(?:${[...INLINE_FORMATTING_TAGS].join('|')})(?:\\s[^>]*)?>`,
  'giu',
)
const SPACE_OR_TAB = /[ \t]/u
const OPENING_RUN = /^[ \t*_"“«]*$/u
const EMPHASIS_BOUNDARY_BEFORE = /[.!?…[,;:]/u
const LEADING_EDGE_PUNCT = /^[,;:][ \t]*/u
const QUOTED_COMMA_END = /[,;]+([”’»"])[ \t]*$/u
const TRAILING_COMMAS = /[,;]+$/u

/**
 * Seam spacing of the live scrub (`scrubFragmentText` in
 * src/cut/cut-cleanup.js) on slice text, so the remainder does not show
 * spacing the live cleanup already removed (`, ` after an opening
 * quote, ` ,`, `, .`, space before a closing straight quote). Straight
 * quotes pair over the slice alone; the slice is already whitespace-
 * collapsed, so no double-space collapse runs.
 * @param {string} text
 * @returns {string}
 */
function scrubRemainder(text) {
  return scrubFragmentText(text, parityClosingQuotes(text), 0, {
    collapseSpaces: false,
    smartClosersFirst: false,
  })
}

/**
 * Drop emphasis runs at the remainder edges that have no partner inside
 * the slice (`**Heart …**` head cuts, a lone closer a whole-sentence
 * cut strands). A partner may sit outside the slice in kept text, so a
 * trailing run goes only when no marker remains inside and it sits at
 * a clause or sentence boundary; paired runs stay.
 * @param {string} text
 * @returns {string}
 */
function stripUnpairedEmphasisEdges(text) {
  let out = text
  for (const marker of ['*', '_']) out = stripUnpairedMarker(out, marker)
  return out
}

/**
 * One marker's edge runs in `stripUnpairedEmphasisEdges`.
 * @param {string} text
 * @param {string} marker
 * @returns {string}
 */
function stripUnpairedMarker(text, marker) {
  if (!text.includes(marker)) return text
  let out = text
  let lead = 0
  while (out[lead] === marker) lead++
  if (lead > 0 && out.split(marker).length - 1 === lead) out = out.slice(lead).trimStart()
  let trailing = 0
  while (trailing < out.length && out[out.length - 1 - trailing] === marker) trailing++
  if (trailing > 0) {
    const rest = out.slice(0, out.length - trailing)
    const before = rest.trimEnd().at(-1) ?? ''
    if (!rest.includes(marker) && (before === '' || EMPHASIS_BOUNDARY_BEFORE.test(before)))
      out = rest.trimEnd()
  }
  return out
}

/**
 * Capitalise the remainder's first letter when a removed range covered
 * the sentence opening.
 * @param {string} original
 * @param {string} text
 * @param {number} sentenceStart
 * @param {Range[]} omit
 * @returns {string}
 */
function capitaliseRemainder(original, text, sentenceStart, omit) {
  const head = omit.find(([start, end]) => {
    if (start <= sentenceStart && sentenceStart < end) return true
    // A cut starting inside the opening run (spaces, emphasis, opening
    // quotes) still orphans the sentence opener, as a scorch head cut
    // does (`"No no no," you` cut after the quote).
    return (
      start > sentenceStart &&
      isSentenceOpening(original, start) &&
      OPENING_RUN.test(original.slice(sentenceStart, start).replace(INLINE_TAG_STRIP, ''))
    )
  })
  if (!head || !isSentenceOpening(original, head[0])) return text
  return capitaliseSliceOpening(text)
}

/**
 * What survives of the first overlapping sentence after every removal
 * overlapping it is dropped: tags stripped, whitespace collapsed, br
 * newlines kept, seam spacing scrubbed, opening capitalised. Omitting
 * only the one cut would show the text another cut on the same sentence
 * removed as if it survived. `spans` (actual merged removals) win over
 * report cuts when present: a scorch span split at a model seam drops
 * its punctuation-only piece from the report, so the report alone
 * leaves a lone `.` the live text does not have. The sentence end
 * extends over a trailing emphasis run (`.*`): the segmenter starts a
 * new sentence at `*`, splitting a closer from its sentence. Reply-edge
 * punctuation (`clean` leading/trailing rules) and a quoted comma
 * orphaned by a seam after its quote are dropped the way live cleanup
 * drops them.
 * @param {string} original
 * @param {Sentence[]} found
 * @param {TagPiece[]} pieces
 * @param {Range} span
 * @param {NumberedCut[]} numbered
 * @param {Range[]} spans
 * @param {boolean} [attribution] Whether the previewed cut is scorch: only scorch removals orphan an attribution in the next sentence (`capitaliseAttributions` in src/cut/cut-capitalise.js).
 * @returns {string | null} Null when no sentence overlaps; empty when nothing survives.
 */
function remainderOf(original, found, pieces, span, numbered, spans, attribution = false) {
  const sentence = found.find((candidate) => overlapsSentence(candidate, span))
  if (!sentence) return null
  const tagRanges = pieces.map((piece) => /** @type {Range} */ ([piece.start, piece.end]))
  const first = sentenceSurvivor(original, sentence, pieces, tagRanges, numbered, spans)
  const cleaned = capitaliseRemainder(original, first.text, sentence.start, first.omit)
  if (cleaned.trim() !== '') return cleaned
  // The segmenter can give a cut quote its own sentence, leaving the
  // attribution in the next one: a scorch quote at a sentence opening
  // capitalises it live, so preview that sentence instead of nothing.
  if (!attribution) return cleaned
  const next = found[found.indexOf(sentence) + 1]
  if (!next) return cleaned
  const quoteRange = first.omit.find(
    ([start, end]) =>
      trailingQuote(original, start, end) >= 0 && quoteOpensSentence(original, start),
  )
  if (!quoteRange) return cleaned
  const [, quoteEnd] = quoteRange
  if (quoteEnd > next.start) return cleaned
  if (!SPACE_OR_TAB.test(original.slice(quoteEnd, next.start))) return cleaned
  for (let at = quoteEnd; at < next.start; at++) {
    const char = original[at] ?? ''
    const inTag = tagRanges.some(([start, end]) => start <= at && at < end)
    if (!inTag && !ANY_WHITESPACE.test(char) && char !== '*' && char !== '_') return cleaned
  }
  return capitaliseSliceOpening(
    sentenceSurvivor(original, next, pieces, tagRanges, numbered, spans).text,
    { attribution: true },
  )
}

/**
 * Survivor of one sentence after every overlapping removal is dropped,
 * with `clean` edge rules applied.
 * @param {string} original
 * @param {Sentence} cand
 * @param {TagPiece[]} pieces
 * @param {Range[]} tagRanges
 * @param {NumberedCut[]} numbered
 * @param {Range[]} spans
 * @returns {{ text: string, omit: Range[] }}
 */
function sentenceSurvivor(original, cand, pieces, tagRanges, numbered, spans) {
  let { end } = cand
  while (end < original.length && (original[end] === '*' || original[end] === '_')) end++
  /**
   * @param {Range} range
   * @returns {boolean}
   */
  const overlaps = (range) => cand.start < range[1] && range[0] < end
  const omit =
    spans.length > 0
      ? spans.filter(overlaps)
      : numbered.filter((cut) => overlaps(cut.span)).map((cut) => cut.span)
  const raw = sliceWalk(original, cand.start, end, pieces, null, omit, true)
  let trimmed = raw.replace(/\s+/gu, ' ')
  while (trimmed.startsWith(BR_SENTINEL) || trimmed.startsWith(' ')) trimmed = trimmed.slice(1)
  while (trimmed.endsWith(BR_SENTINEL) || trimmed.endsWith(' ')) trimmed = trimmed.slice(0, -1)
  const joined = trimmed
    .replaceAll(BR_SENTINEL, '\n')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
  const cleaned = applyRemainderEdges(
    stripUnpairedEmphasisEdges(scrubRemainder(joined)),
    original,
    cand.start,
    end,
    omit,
    tagRanges,
  )
  return { text: cleaned, omit }
}

/**
 * Reply-edge punctuation and a seam-orphaned quoted comma, dropped the
 * way `clean` in src/cut/cut-cleanup.js drops them. Normal dialogue
 * with no seam after its quote keeps the comma.
 * @param {string} cleaned
 * @param {string} original
 * @param {number} start Sentence start.
 * @param {number} end Sentence end (emphasis-extended).
 * @param {Range[]} omit
 * @param {Range[]} tagRanges
 * @returns {string}
 */
function applyRemainderEdges(cleaned, original, start, end, omit, tagRanges) {
  let out = cleaned
  if (start === 0 && omit.some(([rangeStart, rangeEnd]) => rangeStart <= 0 && 0 < rangeEnd))
    out = out.replace(LEADING_EDGE_PUNCT, '')
  /**
   * @param {number} at
   * @returns {boolean}
   */
  const hidden = (at) =>
    omit.some(([rangeStart, rangeEnd]) => rangeStart <= at && at < rangeEnd) ||
    tagRanges.some(([rangeStart, rangeEnd]) => rangeStart <= at && at < rangeEnd)
  /**
   * @param {number} from
   * @returns {number}
   */
  const visibleBefore = (from) => {
    let at = from
    while (at >= start && (hidden(at) || ANY_WHITESPACE.test(original[at] ?? ''))) at--
    return at
  }
  const lastVisible = visibleBefore(end - 1)
  const lastChar = original[lastVisible] ?? ''
  if (lastVisible >= start && '”’»"'.includes(lastChar)) {
    const commaAt = visibleBefore(lastVisible - 1)
    const prevChar = original[commaAt] ?? ''
    // Orphaned when the removal sits after the quote (attribution cut) or
    // between the comma and the quote (cut sealing the quote, `hand, <cut>…</cut>"`).
    const orphaned = omit.some(
      ([rangeStart, rangeEnd]) =>
        rangeStart > lastVisible || (rangeStart > commaAt && rangeEnd <= lastVisible),
    )
    if ((prevChar === ',' || prevChar === ';') && orphaned)
      out = out.replace(QUOTED_COMMA_END, '$1')
  }
  // The segmenter can split at the removed span's own terminator, leaving
  // the survivor ending at the comma (`…hand, <cut>okay.</cut>`) where live
  // cleanup drops it against the closing quote in the next sentence.
  if (
    (lastChar === ',' || lastChar === ';') &&
    omit.some(([rangeStart]) => rangeStart > lastVisible && rangeStart < end)
  )
    out = out.replace(TRAILING_COMMAS, '')
  if (omit.length > 0 && original.slice(end).trim() === '') out = out.replace(TRAILING_COMMAS, '')
  return out
}

export { remainderOf }
