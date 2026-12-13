// @ts-strict

// Why lines and the export tally: one line per cut in C# order, each with its remainder preview where one survives.

import { regexOf } from '../lists/lists.js'
import { WORD_CHAR } from './debug-stream.js'
import { remainderOf } from './debug-remainder.js'

/** @typedef {import('../core/types.js').WhyHit} WhyHit */
/** @typedef {import('../core/types.js').ScorchWhy} ScorchWhy */
/** @typedef {import('./debug-export-types.js').NumberedCut} NumberedCut */
/** @typedef {import('./debug-export-types.js').HudTag} HudTag */
/** @typedef {import('./debug-export-types.js').PreparedReply} PreparedReply */
/** @typedef {import('./debug-export-types.js').Tally} Tally */

const ENTRY_PREFIX = /^(?:word:|lemma:(?:[NV]:)?)/u

/**
 * Excerpt around the first hit occurrence, tags stripped. A pattern entry falls back to its regex because the prior may word the pattern differently.
 * Empty when no prior original or needle is available, so repeat attribution shows its source instead of naming an absent message.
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
 * Word snapped excerpt around the match, ellipsised where truncated.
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
 * Hit label with its source. `priorMessages` maps `repeatFrom` to a message. A repeat hit appends the source excerpt found in the parallel prior originals.
 * @param {WhyHit} hit
 * @param {ReadonlyMap<string, string>} dictionary
 * @param {ReadonlyArray<number>} [priorMessages]
 * @param {ReadonlyArray<string | null>} [priorOriginals]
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
 * Guard label with its values. `fallback` is the resolved threshold for the fraction comparison.
 * @param {string} guard
 * @param {ScorchWhy | undefined} why
 * @param {number} fallback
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
 * Scorch why line. Priors map repeat hits to their source message and excerpt. HUD tag ranges feed the hud capped guard.
 * @param {NumberedCut} cut
 * @param {ReadonlyMap<string, string>} dictionary
 * @param {number} fallback
 * @param {ReadonlyArray<number>} [priorMessages]
 * @param {HudTag[]} [hudTags]
 * @param {ReadonlyArray<string | null>} [priorOriginals]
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
 * Cuts that removed the half a model head or tail left in its sentence, so an empty survivor names them instead of reading as the model cut the whole sentence.
 * @param {PreparedReply} reply
 * @param {NumberedCut} cut
 * @returns {number[]}
 */
function restCuttersOf(reply, cut) {
  if (cut.kind !== 'tail' && cut.kind !== 'head') return []
  const sentence = reply.found.find(
    (candidate) => candidate.start < cut.span[1] && cut.span[0] < candidate.end,
  )
  if (!sentence) return []
  const [keptStart, keptEnd] =
    cut.kind === 'tail' ? [sentence.start, cut.span[0]] : [cut.span[1], sentence.end]
  if (keptEnd <= keptStart) return []
  return reply.numbered
    .filter((other) => other !== cut && other.span[0] < keptEnd && keptStart < other.span[1])
    .map((other) => other.num)
}

/**
 * Remainder preview. A model head or tail whose kept half another cut removed names those cuts, so the empty survivor does not read as this cut's own work.
 * @param {PreparedReply} reply
 * @param {NumberedCut} cut
 * @param {string} remainder
 * @returns {string}
 */
function remainderLine(reply, cut, remainder) {
  const rest = remainder === '' ? restCuttersOf(reply, cut) : []
  if (rest.length === 0) return `→ "${remainder}"`
  return `→ "" (rest cut by ${rest.map((num) => `C${num}`).join(', ')})`
}

/**
 * Whether a sentence cut starts after a quote that closed earlier in the same sentence. The survivor is the untouched dialogue before the cut, so its preview says nothing about the cut.
 * @param {PreparedReply} reply
 * @param {NumberedCut} cut
 * @returns {boolean}
 */
function cutsAfterClosedQuote(reply, cut) {
  const sentence = reply.found.find(
    (candidate) => candidate.start <= cut.span[0] && cut.span[0] < candidate.end,
  )
  if (!sentence) return false
  return reply.quotes.some(([, end]) => end > sentence.start && end <= cut.span[0])
}

/**
 * One why line per cut in C# order. A remainder line always follows a partial scorch or head, tail, or both model cut, even when empty.
 * An empty model survivor names the cuts that took its kept half.
 * After a whole or sentence cut it follows only for a word bearing survivor. A lone quote kept for other sentences previews nothing.
 * @param {PreparedReply} reply
 * @param {ReadonlyMap<string, string>} dictionary
 * @param {number} fallback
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
    if (cut.kind === 'sentence' && cutsAfterClosedQuote(reply, cut)) continue
    const remainder = remainderOf(
      reply.original,
      reply.found,
      reply.pieces,
      cut.span,
      reply.numbered,
      reply.spans,
      cut.kind === 'scorch',
      reply.quotes,
    )
    if (remainder === null) continue
    if (!alwaysRemainder && !WORD_CHAR.test(remainder)) continue
    lines.push(remainderLine(reply, cut, remainder))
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
 * @returns {string}
 */
function rankedCounts(counts, order, includeAll) {
  const names = includeAll
    ? [...order, ...[...counts.keys()].filter((key) => !order.includes(key))]
    : [...counts.keys()]
  // Rank a key by its position in the preferred order.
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
 * Summary counts and the pattern dictionary over prepared replies in global C# order, so dictionary labels follow first use.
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

export { countText, rankedCounts, tallyOf, whyLinesOf }
