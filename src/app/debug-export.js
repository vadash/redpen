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
  EROTICA_PATTERNS,
  EROTICA_PLAIN_WORDS,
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
  regexOf,
  splitList,
} from '../lists/lists.js'
import { BLOCK_TAGS, LANES, parseMarkup, scanMarkup } from '../core/markup.js'
import { STRUCTURAL_DESCRIPTIONS } from '../scorch/pos.js'
import { sentences } from '../core/text.js'
import { DEFAULTS } from '../cut/cut.js'
import { trailingQuote } from '../cut/cut-text.js'
import { GUARD_ORDER } from '../cut/cut-scorch-remnant.js'

/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').WhyHit} WhyHit */
/** @typedef {import('../core/types.js').ScorchWhy} ScorchWhy */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/**
 * @typedef {Object} ExportSourceCut
 * @property {string} kind
 * @property {number} [score]
 * @property {string} removed
 * @property {Range} span
 * @property {ScorchWhy} [why]
 * @typedef {Object} ExportSourceRecord
 * @property {string} original
 * @property {string} [result] Post-cut text of the recorded swipe; never exported verbatim.
 * @property {ExportSourceCut[]} cuts
 * @property {Range[]} [spans] Actual removed ranges (merged model+scorch spans); preferred remainder omission when present, since report cuts can miss seam punctuation.
 * @typedef {Object} ExportItem
 * @property {number} messageIndex
 * @property {number} swipeIndex
 * @property {ExportSourceRecord | null} record Null on unrecorded messages; contributes nothing.
 * @typedef {Object} DebugExportInput
 * @property {ExportItem[]} items
 * @property {ExportSettings} settings Partial settings allowed: absent fields fall back to engine defaults in the settings line.
 * @property {number} messages Scanned message count, printed as-is.
 * @typedef {Partial<import('../core/types.js').Settings>} ExportSettings
 * @typedef {Object} NumberedCut
 * @property {number} num Global C# in span order per reply, input order across replies.
 * @property {string} kind
 * @property {number} [score]
 * @property {Range} span
 * @property {ScorchWhy} [why]
 * @property {WhyHit[]} hits Deduped why hits in stored order; empty on model cuts.
 * @typedef {Object} TagPiece
 * @property {number} start
 * @property {number} end
 * @property {'br' | 'block' | 'inline'} kind
 * @property {string} name Lowercase tag name.
 * @property {boolean} opaque Whether the tag is opaque (content lane-guarded).
 * @property {boolean} close Whether this piece is the closing tag.
 * @typedef {Object} HudTag
 * @property {string} name
 * @property {number} start Content start (openEnd).
 * @property {number} end Content end (closeStart, or tag end when unclosed).
 * @typedef {Object} PreparedReply
 * @property {number} messageIndex
 * @property {number} swipeIndex
 * @property {string} original
 * @property {Sentence[]} found Sentences of the scorch masked view; offsets are original coordinates.
 * @property {TagPiece[]} pieces Tag byte ranges of the original, in offset order.
 * @property {NumberedCut[]} numbered Cuts in span order with global numbers assigned.
 * @property {Range[]} spans Actual removed ranges; empty on legacy records without spans.
 * @property {number[]} priorMessages Message indexes of the five-prior window, oldest first.
 * @property {Array<string | null>} priorOriginals Recorded originals of the priors window, parallel to priorMessages; null where the prior item carries no record.
 * @property {HudTag[]} hudTags Opaque tag content ranges by tag name.
 * @typedef {Object} Tally
 * @property {Map<string, string>} dictionary Patterns used at least twice, Pn in first-use order.
 * @property {Map<string, number>} byKind
 * @property {Map<string, number>} guardCounts
 * @property {Map<string, number>} packCounts Distinct pack per cut.
 * @property {number} whole Scorch whole verdicts.
 * @property {number} partial Scorch partial verdicts.
 * @property {number} repeatGated Cuts carrying at least one repeat-gated hit.
 */

const VERSION = '11.0.0' // Synced with manifest.json by scripts/bump.mjs.
const PROMPT = [
  'Judge Redpen cuts. ⟦C#⟧ marks text Redpen deleted; the why-line after each reply gives its reason.',
  'For every cut decide correct (slop, or fragment left by a word cut) or wrong (good prose cut, or broken remainder).',
  'Reply ONLY with the WRONG list first — `C#: <one-line reason>` — then `ok: <count>`. Cite C# exactly; invent no cuts.',
]
const KIND_ORDER = ['sentence', 'tail', 'head', 'both', 'scorch']
const PACK_ORDER = [
  'clerical',
  'legal',
  'counting',
  'quips',
  'melodrama',
  'body',
  'erotica',
  'custom',
]
/** @type {ReadonlyArray<readonly [keyof ExportSettings, string]>} */
const PACK_SETTING_KEYS = [
  ['packClerical', 'clerical'],
  ['packLegal', 'legal'],
  ['packCounting', 'counting'],
  ['packQuips', 'quips'],
  ['packMelodrama', 'melodrama'],
  ['packBody', 'body'],
  ['packErotica', 'erotica'],
]
// Stands in for a `<br>` newline while remainder whitespace collapses, so
// only br newlines survive collapsing (original newlines do not).
const BR_SENTINEL = '\u0001'
const LOWERCASE_LETTER = /\p{Ll}/u
const ANY_WHITESPACE = /\s/u
const SPACE_OR_TAB = /[ \t]/u
const WORD_CHAR = /[\p{L}\p{N}]/u
const OPENING_RUN = /^[ \t*_"“«]*$/u
/** Inline formatting tags a sentence opening may sit inside (`"<em>…`). Mirrors `INLINE_FORMATTING_TAGS` in src/cut/cut.js; keep in sync. */
const INLINE_FORMATTING_TAGS = new Set([
  'a',
  'b',
  'em',
  'i',
  'mark',
  's',
  'small',
  'strong',
  'sub',
  'sup',
  'u',
])
const INLINE_TAG_NAME = /^<\/?([a-z][\w-]*)/iu
const EMPHASIS_BOUNDARY_BEFORE = /[.!?…[,;:]/u
const LEADING_EDGE_PUNCT = /^[,;:][ \t]*/u
const QUOTED_COMMA_END = /[,;]+([”’»"])[ \t]*$/u
const TRAILING_COMMAS = /[,;]+$/u
const ENTRY_PREFIX = /^(?:word|lemma):/u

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
 * @param {string} text
 * @param {string[]} opaqueTags
 * @returns {{ pieces: TagPiece[], hudTags: HudTag[] }}
 */
function tagPiecesOf(text, opaqueTags) {
  const { tags } = scanMarkup(text, { opaqueTags })
  /** @type {TagPiece[]} */
  const pieces = []
  /** @type {HudTag[]} */
  const hudTags = []
  for (const tag of tags) {
    /** @type {TagPiece['kind']} */
    let kind = 'inline'
    if (tag.name === 'br') kind = 'br'
    else if (BLOCK_TAGS.has(tag.name)) kind = 'block'
    pieces.push({
      start: tag.start,
      end: tag.openEnd,
      kind,
      name: tag.name,
      opaque: tag.opaque,
      close: false,
    })
    if (tag.closeEnd !== null) {
      pieces.push({
        start: tag.closeStart ?? tag.end,
        end: tag.closeEnd,
        kind,
        name: tag.name,
        opaque: tag.opaque,
        close: true,
      })
    }
    if (tag.opaque) {
      hudTags.push({ name: tag.name, start: tag.openEnd, end: tag.closeStart ?? tag.end })
    }
  }
  return { pieces: pieces.sort((a, b) => a.start - b.start), hudTags }
}

/**
 * Replacement text for one tag piece. In the stream an opaque edge keeps
 * its tag name (`‹div›`/`‹/div›`) so a HUD boundary is not mistaken for
 * narration; inline tags vanish. In remainder mode a block edge is a
 * plain space (it collapses with surrounding whitespace) and a br is the
 * sentinel, so only br newlines survive the remainder collapse.
 * @param {TagPiece} piece
 * @param {boolean} remainder
 * @returns {string}
 */
function pieceText(piece, remainder) {
  if (piece.opaque && !remainder) return piece.close ? `‹/${piece.name}›` : `‹${piece.name}›`
  if (piece.kind === 'br') return remainder ? BR_SENTINEL : '\n'
  if (piece.kind === 'block') return remainder ? ' ' : '\n\n'
  return ''
}

/**
 * Sorted breakpoints inside `[from, to)`: the range edges plus every tag,
 * cut, and omitted boundary clipped to the range.
 * @param {number} from
 * @param {number} to
 * @param {TagPiece[]} pieces
 * @param {NumberedCut[] | null} numbered
 * @param {ReadonlyArray<Range>} omit Ranges dropped entirely (remainder mode).
 * @returns {number[]}
 */
function slicePoints(from, to, pieces, numbered, omit) {
  /** @type {Set<number>} */
  const points = new Set([from, to])
  /**
   * @param {number} start
   * @param {number} end
   */
  const addClipped = (start, end) => {
    if (end <= from || start >= to) return
    points.add(Math.max(start, from))
    points.add(Math.min(end, to))
  }
  for (const piece of pieces) addClipped(piece.start, piece.end)
  if (numbered) for (const cut of numbered) addClipped(cut.span[0], cut.span[1])
  for (const range of omit) addClipped(range[0], range[1])
  return [...points].sort((a, b) => a - b)
}

/**
 * Marker text at a segment edge when the containing cut changes.
 * @param {number} at
 * @param {NumberedCut[] | null} numbered
 * @param {number} open Number of the currently open cut, 0 when none.
 * @returns {{ text: string, open: number }}
 */
function markerAt(at, numbered, open) {
  if (!numbered) return { text: '', open }
  const here = numbered.find((cut) => cut.span[0] <= at && at < cut.span[1])
  const hereNum = here ? here.num : 0
  if (hereNum === open) return { text: '', open }
  let text = ''
  if (open > 0) text += '⟦/⟧'
  if (hereNum > 0) text += `⟦C${hereNum}⟧`
  return { text, open: hereNum }
}

/**
 * Renders `original[from, to)` segment by segment: tag bytes become their
 * replacement text, cut spans gain markers when `numbered` is given, and
 * the `omit` range drops out entirely (remainder mode). Every cut and tag
 * boundary inside the range is a breakpoint, so no segment straddles a
 * marker edge or a tag edge.
 * @param {string} original
 * @param {number} from
 * @param {number} to
 * @param {TagPiece[]} pieces
 * @param {NumberedCut[] | null} numbered
 * @param {ReadonlyArray<Range>} omit
 * @param {boolean} remainder
 * @returns {string}
 */
function sliceWalk(original, from, to, pieces, numbered, omit, remainder) {
  const sorted = slicePoints(from, to, pieces, numbered, omit)
  let out = ''
  let open = 0
  for (let index = 0; index + 1 < sorted.length; index++) {
    const at = sorted[index]
    const next = sorted[index + 1]
    if (at === undefined || next === undefined || at >= next) continue
    if (omit.some(([omitStart, omitEnd]) => omitStart <= at && at < omitEnd)) continue
    const { text, open: nextOpen } = markerAt(at, numbered, open)
    out += text
    open = nextOpen
    const piece = pieces.find((candidate) => candidate.start <= at && at < candidate.end)
    if (piece) {
      // A piece split by a cut boundary emits its replacement once, at its
      // first segment inside the range.
      if (at === Math.max(piece.start, from)) out += pieceText(piece, remainder)
    } else {
      out += original.slice(at, next)
    }
  }
  if (open > 0) out += '⟦/⟧'
  return out
}

/**
 * @param {string} text
 * @returns {string}
 */
function tidyStream(text) {
  return text
    .replace(/[ \t]+(?=\n)/gu, '')
    .replace(/\n{3,}/gu, '\n\n')
    .trim()
}

/**
 * @param {Sentence} sentence
 * @param {Range} span
 * @returns {boolean}
 */
function overlapsSentence(sentence, span) {
  return sentence.start < span[1] && span[0] < sentence.end
}

/**
 * Spaces before a straight closing quote, paired over the survivor
 * quotes (`"Alpha "`), mirroring `closeQuoteSpaces` in src/cut/cut.js
 * on the remainder text. An odd-positioned quote is an opener and
 * keeps its separating space.
 * @param {string} text
 * @returns {string}
 */
function closeStraightQuoteSpaces(text) {
  let inside = false
  let out = ''
  for (let at = 0; at < text.length; at++) {
    const char = text[at]
    if (char === '"') {
      inside = !inside
      out += char
      continue
    }
    if ((char === ' ' || char === '\t') && inside) {
      let next = at
      while (next < text.length && (text[next] === ' ' || text[next] === '\t')) next++
      if (text[next] === '"') {
        at = next - 1
        continue
      }
    }
    out += char ?? ''
  }
  return out
}

/**
 * Seam spacing of `scrub` in src/cut/cut.js (`clean`), mirrored so the
 * remainder does not show spacing the live cleanup already removed
 * (`, ` after an opening quote, ` ,`, `, .`, space before a closing
 * straight quote).
 * @param {string} text
 * @returns {string}
 */
function scrubRemainder(text) {
  /** @type {(value: string) => string} */
  const stripEmptyQuotes = (value) =>
    value
      .replace(/""/gu, '')
      .replace(/“[ \t]*”/gu, '')
      .replace(/«[ \t]*»/gu, '')
  const quoted = stripEmptyQuotes(closeStraightQuoteSpaces(text))
    .replace(/[ \t]+([”’»])/gu, '$1')
    .replace(/(^|\s)(["“«])\s*(?:[,;:]+|\.(?![\d.]))\s*/gu, '$1$2')
  return stripEmptyQuotes(quoted)
    .replace(/,(\s*,)+/gu, ',')
    .replace(/[ \t]+([,.;:!?…])/gu, '$1')
    .replace(/([,;:])\s*([.!?])/gu, '$2')
    .replace(/,([”’»"])\s*([.!?])/gu, '$1$2')
}

/**
 * Mirrors `isSentenceOpening` in src/cut/cut.js; keep in sync.
 * @param {string} text
 * @param {number} start
 * @returns {boolean}
 */
function isSentenceOpening(text, start) {
  let i = start - 1
  while (i >= 0) {
    const char = text.at(i) ?? ''
    if (
      char === ' ' ||
      char === '\t' ||
      char === '*' ||
      char === '_' ||
      char === '"' ||
      char === '“' ||
      char === '«'
    ) {
      i--
      continue
    }
    if (char === '>') {
      const open = text.lastIndexOf('<', i)
      const name =
        open >= 0 ? INLINE_TAG_NAME.exec(text.slice(open, i + 1))?.[1]?.toLowerCase() : undefined
      if (!name || !INLINE_FORMATTING_TAGS.has(name)) break
      i = open - 1
      continue
    }
    break
  }
  if (i < 0) return true
  const char = text.at(i) ?? ''
  return (
    char === '\n' ||
    char === '.' ||
    char === '!' ||
    char === '?' ||
    char === '…' ||
    char === '”' ||
    char === '’' ||
    char === '»'
  )
}

/**
 * Drop emphasis runs at the remainder edges that have no partner inside
 * the remainder, mirroring the boundary orphans `stripOrphanEmphasis`
 * in src/cut/cut.js removes (`**Heart …**` head cuts, a lone closer a
 * whole-sentence cut strands). A trailing run goes only at a clause or
 * sentence boundary; paired runs stay.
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
 * the sentence opening, mirroring `capitaliseHeads`/`capitaliseScorchHeads`.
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
    // quotes) still orphans the sentence opener, as in
    // `capitaliseScorchHeads` (`"No no no," you` cut after the quote).
    return (
      start > sentenceStart &&
      isSentenceOpening(original, start) &&
      OPENING_RUN.test(
        original
          .slice(sentenceStart, start)
          .replace(/<\/?(?:a|b|em|i|mark|s|small|strong|sub|sup|u)(?:\s[^>]*)?>/giu, ''),
      )
    )
  })
  if (!head || !isSentenceOpening(original, head[0])) return text
  let at = 0
  while (at < text.length) {
    const char = text.at(at)
    if (char === undefined || !' \t\n*_"“«'.includes(char)) break
    at++
  }
  const char = text.at(at)
  if (char === undefined || !LOWERCASE_LETTER.test(char)) return text
  const upper = char.toUpperCase()
  // A letter whose uppercase expands (ß -> SS) keeps its casing live
  // (`uppercaseShifted` in src/cut/cut.js).
  if (upper.length !== 1) return text
  return text.slice(0, at) + upper + text.slice(at + 1)
}

/** Words that continue a kept clause after a removed quote, never open one. Mirrors `CONTINUATION_WORDS` in src/cut/cut.js; keep in sync. */
const CONTINUATION_WORDS = new Set([
  'and',
  'but',
  'or',
  'nor',
  'yet',
  'so',
  'then',
  'while',
  'when',
  'as',
  'after',
  'before',
  'until',
  'because',
])
const LABEL_TERMINATOR = /[.!?…]/u
const WORD_LETTERS = /^\p{L}+/u

/**
 * Whether the removed range at `at` opened a sentence (or a HUD label
 * row), mirroring `quoteOpensSentence` in src/cut/cut.js; keep in sync.
 * @param {string} text
 * @param {number} at
 * @returns {boolean}
 */
function quoteOpensSentence(text, at) {
  let i = at - 1
  while (i >= 0) {
    const char = text[i]
    if (
      char === ' ' ||
      char === '\t' ||
      char === '*' ||
      char === '_' ||
      char === '"' ||
      char === '“' ||
      char === '«'
    ) {
      i--
      continue
    }
    if (char === '>') {
      const open = text.lastIndexOf('<', i)
      if (open < 0) break
      i = open - 1
      continue
    }
    break
  }
  if (i < 0) return true
  const char = text[i]
  if (char === '\n' || char === '.' || char === '!' || char === '?' || char === '…') return true
  if (char !== ':') return false
  const lineStart = Math.max(text.lastIndexOf('\n', i - 1), text.lastIndexOf('>', i - 1)) + 1
  const label = text.slice(lineStart, i).trim()
  return label.length > 0 && label.length <= 40 && !LABEL_TERMINATOR.test(label)
}

/**
 * Capitalise an orphaned attribution's first letter the way
 * `capitaliseAttributions` in src/cut/cut.js does: continuation words
 * and `-ly` adverbs stay lowercase, as does a letter whose uppercase
 * expands.
 * @param {string} text
 * @returns {string}
 */
function capitaliseAttributionText(text) {
  let at = 0
  while (at < text.length) {
    const char = text.at(at)
    if (char === undefined || !' \t\n*_"“«'.includes(char)) break
    at++
  }
  const char = text.at(at)
  if (char === undefined || !LOWERCASE_LETTER.test(char)) return text
  const bare = (WORD_LETTERS.exec(text.slice(at))?.[0] ?? '').toLowerCase()
  if (CONTINUATION_WORDS.has(bare) || bare.endsWith('ly')) return text
  const upper = char.toUpperCase()
  if (upper.length !== 1) return text
  return text.slice(0, at) + upper + text.slice(at + 1)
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
 * @param {boolean} [attribution] Whether the previewed cut is scorch: only scorch removals orphan an attribution in the next sentence (`capitaliseAttributions` in src/cut/cut.js).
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
  return capitaliseAttributionText(
    sentenceSurvivor(original, next, pieces, tagRanges, numbered, spans).text,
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
 * way `clean` in src/cut/cut.js drops them. Normal dialogue with no
 * seam after its quote keeps the comma.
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

/**
 * Runs of sentence indexes to emit: touched sentences plus one neighbour
 * each side, deduped into consecutive runs.
 * @param {Sentence[]} found
 * @param {NumberedCut[]} numbered
 * @returns {Array<readonly [number, number]>} First and last index per run.
 */
function emittedRuns(found, numbered) {
  /** @type {Set<number>} */
  const emit = new Set()
  for (let index = 0; index < found.length; index++) {
    const sentence = found[index]
    if (!sentence) continue
    if (!numbered.some((cut) => overlapsSentence(sentence, cut.span))) continue
    emit.add(index)
    if (index > 0) emit.add(index - 1)
    if (index + 1 < found.length) emit.add(index + 1)
  }
  /** @type {Array<readonly [number, number]>} */
  const runs = []
  let runStart = -1
  let previous = -1
  for (const index of [...emit].sort((a, b) => a - b)) {
    if (runStart < 0) {
      runStart = index
    } else if (index !== previous + 1) {
      runs.push([runStart, previous])
      runStart = index
    }
    previous = index
  }
  if (runStart >= 0) runs.push([runStart, previous])
  return runs
}

/**
 * Whether `[from, to)` holds no word outside markup (`sliceWalk` strips
 * tag bytes): a seam piece the report dropped, per `reportCuts` in
 * src/cut/cut.js.
 * @param {string} original
 * @param {TagPiece[]} pieces
 * @param {number} from
 * @param {number} to
 * @returns {boolean}
 */
function wordlessGap(original, pieces, from, to) {
  if (from >= to) return false
  return !WORD_CHAR.test(sliceWalk(original, from, to, pieces, null, [], false))
}

/**
 * Extend the first cut in a merged span back over its wordless leading
 * gap (leading blanks stay outside the marker).
 * @param {string} original
 * @param {TagPiece[]} pieces
 * @param {NumberedCut} first
 * @param {number} spanStart
 * @returns {void}
 */
function joinLeadingGap(original, pieces, first, spanStart) {
  if (first.span[0] <= spanStart || !wordlessGap(original, pieces, spanStart, first.span[0])) return
  let at = spanStart
  while (at < first.span[0] && ANY_WHITESPACE.test(original[at] ?? '')) at++
  if (at < first.span[0]) first.span[0] = at
}

/**
 * Extend each cut in a merged span over the wordless gap that follows
 * it, up to the next cut.
 * @param {string} original
 * @param {TagPiece[]} pieces
 * @param {NumberedCut[]} inside Span-ordered cuts inside one merged span.
 * @returns {void}
 */
function joinInternalGaps(original, pieces, inside) {
  for (let index = 0; index + 1 < inside.length; index++) {
    const current = inside[index]
    const next = inside[index + 1]
    if (!current || !next) continue
    if (
      current.span[1] < next.span[0] &&
      wordlessGap(original, pieces, current.span[1], next.span[0])
    )
      current.span[1] = next.span[0]
  }
}

/**
 * Extend the last cut in a merged span over its wordless trailing gap
 * (trailing blanks stay outside the marker).
 * @param {string} original
 * @param {TagPiece[]} pieces
 * @param {NumberedCut} last
 * @param {number} spanEnd
 * @returns {void}
 */
function joinTrailingGap(original, pieces, last, spanEnd) {
  if (last.span[1] >= spanEnd || !wordlessGap(original, pieces, last.span[1], spanEnd)) return
  let at = spanEnd
  while (at > last.span[1] && ANY_WHITESPACE.test(original[at - 1] ?? '')) at--
  if (at > last.span[1]) last.span[1] = at
}

/**
 * Stream marker ranges: report spans extended over wordless gaps inside
 * a merged actual-removal span (`record.spans`), so a seam piece the
 * report dropped (punctuation or tag bytes at a model+scorch seam) does
 * not read as kept text. A leading gap joins the first cut inside the
 * span, other gaps the preceding cut. Wordful gaps keep their text
 * unmarked rather than attributing it to the wrong cut.
 * @param {PreparedReply} reply
 * @returns {NumberedCut[]}
 */
function displayCutsOf(reply) {
  const cuts = reply.numbered.map((cut) => ({
    ...cut,
    span: /** @type {Range} */ ([cut.span[0], cut.span[1]]),
  }))
  if (cuts.length === 0 || reply.spans.length === 0) return cuts
  const { original, pieces } = reply
  for (const [spanStart, spanEnd] of reply.spans) {
    const inside = cuts
      .filter((cut) => cut.span[0] < spanEnd && spanStart < cut.span[1])
      .sort((a, b) => a.span[0] - b.span[0])
    const [first] = inside
    const last = inside.at(-1)
    if (!first || !last) continue
    joinLeadingGap(original, pieces, first, spanStart)
    joinInternalGaps(original, pieces, inside)
    joinTrailingGap(original, pieces, last, spanEnd)
  }
  return cuts
}

/**
 * The reply stream: sentences touched by any cut plus one neighbour on
 * each side, each sentence once, disjoint groups separated by a standalone
 * gap line. A cut overlapping no sentence stands alone on its own line.
 * @param {PreparedReply} reply
 * @returns {string}
 */
function streamOf(reply) {
  const { found, numbered, original, pieces } = reply
  const owned = numbered.filter((cut) =>
    found.some((sentence) => overlapsSentence(sentence, cut.span)),
  )
  const ownedNums = new Set(owned.map((cut) => cut.num))
  const displayOwned = displayCutsOf(reply).filter((cut) => ownedNums.has(cut.num))
  /** @type {Array<{ start: number, text: string }>} */
  const groups = []
  for (const [firstIndex, lastIndex] of emittedRuns(found, numbered)) {
    const first = found[firstIndex]
    const last = found[lastIndex]
    if (!first || !last) continue
    const text = tidyStream(
      sliceWalk(original, first.start, last.end, pieces, displayOwned, [], false),
    )
    if (text) groups.push({ start: first.start, text })
  }
  for (const cut of numbered) {
    if (owned.includes(cut)) continue
    const raw = sliceWalk(original, cut.span[0], cut.span[1], pieces, null, [], false)
    groups.push({ start: cut.span[0], text: `⟦C${cut.num}⟧${tidyStream(raw)}⟦/⟧` })
  }
  groups.sort((a, b) => a.start - b.start)
  return groups.map((group) => group.text).join('\n…\n')
}

/**
 * Short excerpt of a prior reply around the first occurrence of the hit
 * (`hit.text`, then the bare word/lemma entry; a `pattern:` entry falls
 * back to its compiled regex, since the prior may word the same pattern
 * differently), tags stripped. Empty
 * when no prior original is available or neither needle appears, so a
 * repeat attribution can be checked against its source instead of
 * naming a message the document may not contain.
 * @param {string} prior
 * @param {WhyHit} hit
 * @returns {string}
 */
function priorSnippetOf(prior, hit) {
  const plain = prior
    .replace(/<[^>]*>/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
  const needles = [hit.text, hit.entry?.replace(ENTRY_PREFIX, '')].filter(
    (needle) => typeof needle === 'string' && needle.length > 0,
  )
  for (const needle of needles) {
    if (typeof needle !== 'string') continue
    const at = plain.toLowerCase().indexOf(needle.toLowerCase())
    if (at < 0) continue
    return snippetWindow(plain, at, needle.length)
  }
  if (hit.entry?.startsWith('pattern:')) {
    const pattern = regexOf(hit.entry.slice('pattern:'.length), false)
    const match = pattern?.exec(plain)
    if (match) return snippetWindow(plain, match.index, match[0].length)
  }
  return ''
}

/**
 * Word-snapped excerpt of `plain` around `[at, at + length)`, about 24
 * characters of context each side, ellipsised where truncated.
 * @param {string} plain
 * @param {number} at
 * @param {number} length
 * @returns {string}
 */
function snippetWindow(plain, at, length) {
  let start = Math.max(0, at - 24)
  if (start > 0) {
    const space = plain.indexOf(' ', start)
    if (space >= 0 && space < at) start = space + 1
  }
  let end = Math.min(plain.length, at + length + 24)
  if (end < plain.length) {
    const space = plain.lastIndexOf(' ', end)
    if (space > at + length) end = space
  }
  const body = plain.slice(start, end).replaceAll('"', '“')
  return `${start > 0 ? '…' : ''}${body}${end < plain.length ? '…' : ''}`
}

/**
 * @param {WhyHit} hit
 * @param {ReadonlyMap<string, string>} dictionary Pattern entry to its Pn label.
 * @param {ReadonlyArray<number>} [priorMessages] Message indexes of the priors window, oldest first; maps `repeatFrom` to a message.
 * @param {ReadonlyArray<string | null>} [priorOriginals] Recorded originals parallel to `priorMessages`; a repeat hit appends the source excerpt found there.
 * @returns {string}
 */
function hitText(hit, dictionary, priorMessages, priorOriginals) {
  /** @type {string} */
  let entry
  if (hit.entry?.startsWith('pattern:')) {
    const label = dictionary.get(hit.entry)
    entry = label ? `pattern:${label}` : hit.entry
  } else {
    entry = hit.entry ?? hit.text
  }
  let head = ''
  let source = ''
  if (hit.repeatFrom !== undefined) {
    const from = priorMessages?.[hit.repeatFrom]
    const suffix = from !== undefined ? `@msg${from}` : `(from=${hit.repeatFrom})`
    head = hit.pack ? `${hit.pack}/repeat${suffix}` : `/repeat${suffix}`
    const prior = priorOriginals?.[hit.repeatFrom]
    if (prior) {
      const snippet = priorSnippetOf(prior, hit)
      if (snippet) source = ` ← "${snippet}"`
    }
  } else if (hit.pack) head = hit.pack
  return `${head ? `${head} ${entry}` : entry}${source}`
}

/**
 * @param {string} guard
 * @param {ScorchWhy | undefined} why
 * @param {number} fallback Resolved scorch fallback for the fraction comparison.
 * @returns {string}
 */
function guardText(guard, why, fallback) {
  if (guard === 'fraction' && why?.fraction !== undefined) {
    return `fraction=${why.fraction.toFixed(2)}≥${fallback.toFixed(2)}`
  }
  if (guard === 'below' && why?.keptPieces !== undefined && why?.keptContent !== undefined) {
    return `below(kept=${why.keptPieces},content=${why.keptContent})`
  }
  return guard
}

/**
 * @param {NumberedCut} cut
 * @param {ReadonlyMap<string, string>} dictionary
 * @param {number} fallback Resolved scorch fallback for guard rendering.
 * @param {ReadonlyArray<number>} [priorMessages] Priors window message indexes for repeat rendering.
 * @param {HudTag[]} [hudTags] Opaque tag ranges for the hud-capped guard.
 * @param {ReadonlyArray<string | null>} [priorOriginals] Priors window originals for repeat source excerpts.
 * @returns {string}
 */
function scorchLine(cut, dictionary, fallback, priorMessages, hudTags, priorOriginals) {
  /** @type {string[]} */
  const parts = [`C${cut.num}`, 'scorch']
  if (cut.why?.verdict) parts.push(cut.why.verdict)
  const hits = cut.hits
    .map((hit) => hitText(hit, dictionary, priorMessages, priorOriginals))
    .join(', ')
  if (hits) parts.push(hits)
  const guards = cut.why?.guards ?? []
  if (guards.length > 0) {
    const hudTag = hudTags?.find((tag) => tag.start <= cut.span[0] && cut.span[1] <= tag.end)
    const rendered = guards.map((guard) =>
      guard === 'hud-capped' && hudTag
        ? `hud-capped(<${hudTag.name}>)`
        : guardText(guard, cut.why, fallback),
    )
    parts.push(`guards: ${rendered.join(', ')}`)
  }
  return parts.join(' ')
}

/**
 * @param {NumberedCut} cut
 * @returns {string}
 */
function modelLine(cut) {
  /** @type {string[]} */
  const parts = [`C${cut.num}`, 'model', cut.kind]
  if (cut.score !== undefined) parts.push(cut.score.toFixed(2))
  return parts.join(' ')
}

/**
 * One why line per cut in C# order, with the remainder line directly after
 * a partial scorch or a head/tail/both model cut (always, even when the
 * survivor is empty), and after a whole scorch or model sentence cut
 * only when a word-bearing survivor remains — a cleaned fragment the
 * stream still shows in pre-cleanup form (orphaned quote comma, capitalised
 * attribution). A lone quote a multi-sentence quote keeps for its
 * surviving sentences is not prose and previews nothing.
 * @param {PreparedReply} reply
 * @param {ReadonlyMap<string, string>} dictionary
 * @param {number} fallback Resolved scorch fallback for guard rendering.
 * @returns {string[]}
 */
function whyLinesOf(reply, dictionary, fallback) {
  /** @type {string[]} */
  const lines = []
  for (const cut of reply.numbered) {
    lines.push(
      cut.kind === 'scorch'
        ? scorchLine(
            cut,
            dictionary,
            fallback,
            reply.priorMessages,
            reply.hudTags,
            reply.priorOriginals,
          )
        : modelLine(cut),
    )
    const alwaysRemainder =
      (cut.kind === 'scorch' && cut.why?.verdict === 'partial') ||
      cut.kind === 'tail' ||
      cut.kind === 'head' ||
      cut.kind === 'both'
    const wholeRemainder =
      (cut.kind === 'scorch' && cut.why?.verdict === 'whole') || cut.kind === 'sentence'
    if (!alwaysRemainder && !wholeRemainder) continue
    const remainder = remainderOf(
      reply.original,
      reply.found,
      reply.pieces,
      cut.span,
      reply.numbered,
      reply.spans,
      cut.kind === 'scorch',
    )
    if (remainder === null) continue
    // A whole/sentence survivor with no word is quote punctuation a
    // multi-sentence quote keeps for its other sentences (`→ """`),
    // not surviving prose.
    if (!alwaysRemainder && !WORD_CHAR.test(remainder)) continue
    lines.push(`→ "${remainder}"`)
  }
  return lines
}

/**
 * Keys of a count map in `order` first, then any remaining keys sorted.
 * @param {ReadonlyMap<string, number>} counts
 * @param {string[]} order
 * @returns {string[]}
 */
function orderedKeys(counts, order) {
  const known = order.filter((key) => counts.has(key))
  const rest = [...counts.keys()].filter((key) => !order.includes(key)).sort()
  return [...known, ...rest]
}

/**
 * Counts joined in descending count order, ties by `order` position then
 * name. With `includeAll`, every name in `order` appears even at zero.
 * @param {ReadonlyMap<string, number>} counts
 * @param {ReadonlyArray<string>} order
 * @param {boolean} includeAll
 * @returns {string}
 */
function rankedCounts(counts, order, includeAll) {
  const names = includeAll
    ? [...order, ...[...counts.keys()].filter((key) => !order.includes(key))]
    : [...counts.keys()]
  const rank = (/** @type {string} */ key) => {
    const at = order.indexOf(key)
    return at < 0 ? order.length : at
  }
  return names
    .sort(
      (a, b) =>
        (counts.get(b) ?? 0) - (counts.get(a) ?? 0) || rank(a) - rank(b) || a.localeCompare(b),
    )
    .map((key) => `${key}=${counts.get(key) ?? 0}`)
    .join(' ')
}

/**
 * @param {ReadonlyMap<string, number>} counts
 * @param {string[]} order
 * @returns {string}
 */
function countText(counts, order) {
  return orderedKeys(counts, order)
    .map((key) => `${key}=${counts.get(key)}`)
    .join(' ')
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
 * @param {Tally} tally
 * @param {NumberedCut} cut
 * @param {Map<string, number>} patternCounts
 */
function tallyCut(tally, cut, patternCounts) {
  tally.byKind.set(cut.kind, (tally.byKind.get(cut.kind) ?? 0) + 1)
  if (cut.why?.verdict === 'whole') tally.whole++
  else if (cut.why?.verdict === 'partial') tally.partial++
  for (const guard of cut.why?.guards ?? []) {
    tally.guardCounts.set(guard, (tally.guardCounts.get(guard) ?? 0) + 1)
  }
  if (cut.hits.some((hit) => hit.repeatFrom !== undefined)) tally.repeatGated++
  /** @type {Set<string>} */
  const packs = new Set()
  for (const hit of cut.hits) if (hit.pack) packs.add(hit.pack)
  for (const pack of packs) tally.packCounts.set(pack, (tally.packCounts.get(pack) ?? 0) + 1)
  for (const hit of cut.hits) {
    if (hit.entry?.startsWith('pattern:')) {
      patternCounts.set(hit.entry, (patternCounts.get(hit.entry) ?? 0) + 1)
    }
  }
}

/**
 * Summary counts and the pattern dictionary over prepared replies, in
 * global C# order so dictionary labels follow first use.
 * @param {PreparedReply[]} replies
 * @returns {Tally}
 */
function tallyOf(replies) {
  /** @type {Tally} */
  const tally = {
    dictionary: new Map(),
    byKind: new Map(),
    guardCounts: new Map(),
    packCounts: new Map(),
    whole: 0,
    partial: 0,
    repeatGated: 0,
  }
  /** @type {Map<string, number>} */
  const patternCounts = new Map()
  for (const reply of replies) {
    for (const cut of reply.numbered) tallyCut(tally, cut, patternCounts)
  }
  for (const [entry, count] of patternCounts) {
    if (count >= 2) tally.dictionary.set(entry, `P${tally.dictionary.size + 1}`)
  }
  return tally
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

/**
 * Built-in words and patterns grouped by pack, for the list inspector.
 * `builtinListText` is this joined flat, so the two views cannot drift.
 * @returns {{ title: string, lines: string[] }[]}
 */
export function builtinListSections() {
  return [
    {
      title: 'Clerical pack',
      lines: [
        ...CLERICAL_PLAIN_WORDS,
        ...CLERICAL_PATTERNS,
        'Note: single plain words match by lemma, except trap forms which match exactly. Field labels are ignored.',
      ],
    },
    { title: 'Legal pack', lines: [...LEGAL_PLAIN_WORDS, ...LEGAL_PATTERNS] },
    { title: 'Counting pack', lines: [...COUNTING_PLAIN_WORDS, ...COUNTING_PATTERNS] },
    {
      title: 'Quips pack',
      lines: [
        'first-hit:',
        ...QUIPS_FIRST_PLAIN_WORDS,
        ...QUIPS_FIRST_PATTERNS,
        'repeat-gated:',
        ...QUIPS_PLAIN_WORDS,
        ...QUIPS_PATTERNS,
      ],
    },
    {
      title: 'Melodrama pack',
      lines: [
        'first-hit:',
        ...MELODRAMA_FIRST_PLAIN_WORDS,
        ...MELODRAMA_FIRST_PATTERNS,
        'repeat-gated:',
        ...MELODRAMA_PLAIN_WORDS,
        ...MELODRAMA_PATTERNS,
      ],
    },
    {
      title: 'Body pack',
      lines: [
        'first-hit:',
        ...BODY_FIRST_PLAIN_WORDS,
        ...BODY_FIRST_PATTERNS,
        'repeat-gated:',
        ...BODY_PLAIN_WORDS,
        ...BODY_PATTERNS,
      ],
    },
    {
      title: 'Erotica pack',
      lines: [
        'first-hit:',
        ...EROTICA_FIRST_PLAIN_WORDS,
        ...EROTICA_FIRST_PATTERNS,
        'repeat-gated:',
        ...EROTICA_PLAIN_WORDS,
        ...EROTICA_PATTERNS,
      ],
    },
    { title: 'Structural tropes', lines: [...STRUCTURAL_DESCRIPTIONS] },
  ]
}

/**
 * Built-in word list as one read-only string for the list inspector.
 * @returns {string}
 */
export function builtinListText() {
  return [
    'Built-in words and patterns (read-only):',
    ...builtinListSections().flatMap(({ title, lines }) => [`=== ${title} ===`, ...lines]),
  ].join('\n')
}
