// @ts-strict

// Stream rendering: tag pieces, the segment walker behind both the
// marked stream and the remainder survivor, and merged-span display.

import { BLOCK_TAGS, scanMarkup } from '../core/markup.js'

/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('./debug-export-types.js').TagPiece} TagPiece */
/** @typedef {import('./debug-export-types.js').HudTag} HudTag */
/** @typedef {import('./debug-export-types.js').NumberedCut} NumberedCut */
/** @typedef {import('./debug-export-types.js').PreparedReply} PreparedReply */

// Stands in for a `<br>` newline while remainder whitespace collapses, so
// only br newlines survive collapsing (original newlines do not).
const BR_SENTINEL = '\u0001'
const ANY_WHITESPACE = /\s/u
const WORD_CHAR = /[\p{L}\p{N}]/u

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

export {
  ANY_WHITESPACE,
  BR_SENTINEL,
  WORD_CHAR,
  overlapsSentence,
  sliceWalk,
  streamOf,
  tagPiecesOf,
}
