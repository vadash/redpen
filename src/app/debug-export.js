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
  splitList,
} from '../lists/lists.js'
import { BLOCK_TAGS, LANES, parseMarkup, scanMarkup } from '../core/markup.js'
import { STRUCTURAL_DESCRIPTIONS } from '../scorch/pos.js'
import { sentences } from '../core/text.js'
import { DEFAULTS } from '../cut/cut.js'
import { GUARD_ORDER } from '../cut/cut-scorch-strands.js'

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

const VERSION = '10.0.0' // Keep in sync with manifest.json.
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
    pieces.push({ start: tag.start, end: tag.openEnd, kind })
    if (tag.closeEnd !== null) {
      pieces.push({ start: tag.closeStart ?? tag.end, end: tag.closeEnd, kind })
    }
    if (tag.opaque) {
      hudTags.push({ name: tag.name, start: tag.openEnd, end: tag.closeStart ?? tag.end })
    }
  }
  return { pieces: pieces.sort((a, b) => a.start - b.start), hudTags }
}

/**
 * Replacement text for one tag piece. In remainder mode a block edge is a
 * plain space (it collapses with surrounding whitespace) and a br is the
 * sentinel, so only br newlines survive the remainder collapse.
 * @param {TagPiece['kind']} kind
 * @param {boolean} remainder
 * @returns {string}
 */
function pieceText(kind, remainder) {
  if (kind === 'br') return remainder ? BR_SENTINEL : '\n'
  if (kind === 'block') return remainder ? ' ' : '\n\n'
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
      if (at === Math.max(piece.start, from)) out += pieceText(piece.kind, remainder)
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
 * Seam spacing of `scrub` in src/cut/cut.js (`clean`), mirrored so the
 * remainder does not show spacing the live cleanup already removed
 * (`, ` after an opening quote, ` ,`, `, .`). The straight closing
 * quote rule needs quote pairing and is not mirrored.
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
  const quoted = stripEmptyQuotes(text)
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
 * Capitalise the remainder's first letter when a removed range covered
 * the sentence opening, mirroring `capitaliseHeads`/`capitaliseScorchHeads`.
 * @param {string} original
 * @param {string} text
 * @param {number} sentenceStart
 * @param {Range[]} omit
 * @returns {string}
 */
function capitaliseRemainder(original, text, sentenceStart, omit) {
  const head = omit.find(([start, end]) => start <= sentenceStart && sentenceStart < end)
  if (!head || !isSentenceOpening(original, head[0])) return text
  let at = 0
  while (at < text.length) {
    const char = text.at(at)
    if (char === undefined || !' \t\n*_"“«'.includes(char)) break
    at++
  }
  const char = text.at(at)
  if (char === undefined || !LOWERCASE_LETTER.test(char)) return text
  return text.slice(0, at) + char.toUpperCase() + text.slice(at + 1)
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
 * new sentence at `*`, splitting a closer from its sentence.
 * @param {string} original
 * @param {Sentence[]} found
 * @param {TagPiece[]} pieces
 * @param {Range} span
 * @param {NumberedCut[]} numbered
 * @param {Range[]} spans
 * @returns {string | null} Null when no sentence overlaps; empty when nothing survives.
 */
function remainderOf(original, found, pieces, span, numbered, spans) {
  const sentence = found.find((candidate) => overlapsSentence(candidate, span))
  if (!sentence) return null
  let { end } = sentence
  while (end < original.length && (original[end] === '*' || original[end] === '_')) end++
  /**
   * @param {Range} range
   * @returns {boolean}
   */
  const overlaps = (range) => sentence.start < range[1] && range[0] < end
  const omit =
    spans.length > 0
      ? spans.filter(overlaps)
      : numbered.filter((cut) => overlaps(cut.span)).map((cut) => cut.span)
  const raw = sliceWalk(original, sentence.start, end, pieces, null, omit, true)
  let trimmed = raw.replace(/\s+/gu, ' ')
  while (trimmed.startsWith(BR_SENTINEL) || trimmed.startsWith(' ')) trimmed = trimmed.slice(1)
  while (trimmed.endsWith(BR_SENTINEL) || trimmed.endsWith(' ')) trimmed = trimmed.slice(0, -1)
  const joined = trimmed
    .replaceAll(BR_SENTINEL, '\n')
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
  return capitaliseRemainder(original, scrubRemainder(joined), sentence.start, omit)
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
  /** @type {Array<{ start: number, text: string }>} */
  const groups = []
  for (const [firstIndex, lastIndex] of emittedRuns(found, numbered)) {
    const first = found[firstIndex]
    const last = found[lastIndex]
    if (!first || !last) continue
    const text = tidyStream(sliceWalk(original, first.start, last.end, pieces, owned, [], false))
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
 * @param {WhyHit} hit
 * @param {ReadonlyMap<string, string>} dictionary Pattern entry to its Pn label.
 * @param {ReadonlyArray<number>} [priorMessages] Message indexes of the priors window, oldest first; maps `repeatFrom` to a message.
 * @returns {string}
 */
function hitText(hit, dictionary, priorMessages) {
  /** @type {string} */
  let entry
  if (hit.entry?.startsWith('pattern:')) {
    const label = dictionary.get(hit.entry)
    entry = label ? `pattern:${label}` : hit.entry
  } else {
    entry = hit.entry ?? hit.text
  }
  let head = ''
  if (hit.repeatFrom !== undefined) {
    const from = priorMessages?.[hit.repeatFrom]
    const suffix = from !== undefined ? `@msg${from}` : `(from=${hit.repeatFrom})`
    head = hit.pack ? `${hit.pack}/repeat${suffix}` : `/repeat${suffix}`
  } else if (hit.pack) head = hit.pack
  return head ? `${head} ${entry}` : entry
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
 * @returns {string}
 */
function scorchLine(cut, dictionary, fallback, priorMessages, hudTags) {
  /** @type {string[]} */
  const parts = [`C${cut.num}`, 'scorch']
  if (cut.why?.verdict) parts.push(cut.why.verdict)
  const hits = cut.hits.map((hit) => hitText(hit, dictionary, priorMessages)).join(', ')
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
 * a partial scorch or a head/tail/both model cut.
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
        ? scorchLine(cut, dictionary, fallback, reply.priorMessages, reply.hudTags)
        : modelLine(cut),
    )
    const wantsRemainder =
      (cut.kind === 'scorch' && cut.why?.verdict === 'partial') ||
      cut.kind === 'tail' ||
      cut.kind === 'head' ||
      cut.kind === 'both'
    if (!wantsRemainder) continue
    const remainder = remainderOf(
      reply.original,
      reply.found,
      reply.pieces,
      cut.span,
      reply.numbered,
      reply.spans,
    )
    if (remainder !== null) lines.push(`→ "${remainder}"`)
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
    const priorMessages = input.items
      .slice(Math.max(0, position - 5), position)
      .map((prior) => prior.messageIndex)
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
 * Built-in word list as one read-only string for the list inspector.
 * @returns {string}
 */
export function builtinListText() {
  return [
    'Built-in words and patterns (read-only):',
    '=== Clerical pack ===',
    ...CLERICAL_PLAIN_WORDS,
    ...CLERICAL_PATTERNS,
    'Note: single plain words match by lemma, except trap forms which match exactly. Field labels are ignored.',
    '=== Legal pack ===',
    ...LEGAL_PLAIN_WORDS,
    ...LEGAL_PATTERNS,
    '=== Counting pack ===',
    ...COUNTING_PLAIN_WORDS,
    ...COUNTING_PATTERNS,
    '=== Quips pack ===',
    'first-hit:',
    ...QUIPS_FIRST_PLAIN_WORDS,
    ...QUIPS_FIRST_PATTERNS,
    'repeat-gated:',
    ...QUIPS_PLAIN_WORDS,
    ...QUIPS_PATTERNS,
    '=== Melodrama pack ===',
    'first-hit:',
    ...MELODRAMA_FIRST_PLAIN_WORDS,
    ...MELODRAMA_FIRST_PATTERNS,
    'repeat-gated:',
    ...MELODRAMA_PLAIN_WORDS,
    ...MELODRAMA_PATTERNS,
    '=== Body pack ===',
    'first-hit:',
    ...BODY_FIRST_PLAIN_WORDS,
    ...BODY_FIRST_PATTERNS,
    'repeat-gated:',
    ...BODY_PLAIN_WORDS,
    ...BODY_PATTERNS,
    '=== Erotica pack ===',
    'first-hit:',
    ...EROTICA_FIRST_PLAIN_WORDS,
    ...EROTICA_FIRST_PATTERNS,
    'repeat-gated:',
    ...EROTICA_PLAIN_WORDS,
    ...EROTICA_PATTERNS,
    '=== Structural tropes ===',
    ...STRUCTURAL_DESCRIPTIONS,
  ].join('\n')
}
