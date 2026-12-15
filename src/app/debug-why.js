// @ts-strict

// Why lines and the export tally: one line per cut in C# order, each with its remainder preview where one survives.

import { PACKS, regexOf } from '../lists/lists.js'
import { familyEntries } from '../lists/repeat-families.js'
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
  for (const entry of [hit.entry, ...familyEntries(hit.entry)]) {
    if (entry?.startsWith('pattern:')) {
      const match = regexOf(entry.slice('pattern:'.length), false)?.exec(plain)
      if (match) return snippetWindow(plain, match.index, match[0].length)
    } else if (entry?.startsWith('word:')) {
      const word = entry.slice('word:'.length)
      const at = plain.toLowerCase().indexOf(word)
      if (at >= 0) return snippetWindow(plain, at, word.length)
    }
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
 * The pack, tier and one-based position locate a built-in rule without copying the regex.
 * @param {WhyHit} hit
 */
function ruleOf(hit) {
  if (!hit.entry?.startsWith('pattern:')) return hit.entry ?? hit.text
  const pack = PACKS.find(({ key }) => key === hit.pack)
  if (pack) {
    const pattern = hit.entry.slice('pattern:'.length)
    for (const tier of /** @type {const} */ (['first', 'repeat'])) {
      const at = pack[tier].indexOf(pattern)
      if (at >= 0) return `${tier}#${at + 1} "${hit.text}"`
    }
  }
  return hit.entry
}

/**
 * Hit label with its source. `priorMessages` maps `repeatFrom` to a message. A repeat hit appends the source excerpt found in the parallel prior originals.
 * @param {WhyHit} hit
 * @param {ReadonlyMap<string, string> | null} dictionary
 * @param {ReadonlyArray<number>} [priorMessages]
 * @param {ReadonlyArray<string | null>} [priorOriginals]
 * @returns {string}
 */
function hitText(hit, dictionary, priorMessages, priorOriginals) {
  const label = hit.entry && dictionary?.get(hit.entry)
  let entry = hit.entry ?? hit.text
  if (!dictionary) entry = ruleOf(hit)
  else if (label) entry = `pattern:${label}`
  let head = hit.pack ?? ''
  let source = ''
  if (hit.repeatFrom !== undefined) {
    const from = priorMessages?.[hit.repeatFrom]
    const suffix = from !== undefined ? `@msg${from}` : `(from=${hit.repeatFrom})`
    head += `/repeat${suffix}`
    const prior = priorOriginals?.[hit.repeatFrom]
    if (prior && dictionary) {
      const snippet = priorSnippetOf(prior, hit)
      if (snippet) source = ` ← "${snippet}"`
    }
  } else if (hit.repeatInReply) head += '/repeat@same-reply'
  else if (hit.repeatSwipes) head += `/repeat@${hit.repeatSwipes}-swipes`
  return `${head ? `${head} ${entry}` : entry}${source}`
}

/**
 * A saved fraction can predate the current fallback setting.
 * @param {string} guard
 * @param {ScorchWhy | undefined} why
 * @param {number | null} fallback
 * @returns {string}
 */
function guardText(guard, why, fallback) {
  if (guard === 'fraction' && why?.fraction !== undefined) {
    return `fraction=${why.fraction.toFixed(2)}${fallback === null ? '' : `≥${fallback.toFixed(2)}`}`
  }
  if (guard === 'below' && why?.keptPieces !== undefined && why?.keptContent !== undefined) {
    return `below(kept=${why.keptPieces},content=${why.keptContent})`
  }
  return guard
}

/**
 * Scorch why line. Priors map repeat hits to their source message and excerpt. HUD tag ranges feed the hud capped guard.
 * @param {NumberedCut} cut
 * @param {ReadonlyMap<string, string> | null} dictionary
 * @param {number | null} fallback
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
 * @param {PreparedReply} reply
 * @param {NumberedCut} cut
 * @param {ReadonlyMap<string, string> | null} dictionary
 * @param {number | null} fallback
 */
function reasonOf(reply, cut, dictionary, fallback) {
  if (cut.kind !== 'scorch') return modelLine(cut)
  return scorchLine(
    cut,
    dictionary,
    fallback,
    reply.priorMessages,
    reply.hudTags,
    reply.priorOriginals,
  )
}

/**
 * One why line per cut in C# order. Partial cuts include a raw omission preview, not live cleanup output.
 * @param {PreparedReply} reply
 * @param {ReadonlyMap<string, string>} dictionary
 * @param {number} fallback
 * @returns {string[]}
 */
function whyLinesOf(reply, dictionary, fallback) {
  /** @type {string[]} */
  const lines = []
  for (const cut of reply.numbered) {
    lines.push(reasonOf(reply, cut, dictionary, fallback))
    const alwaysRemainder =
      (cut.kind === 'scorch' && cut.why?.verdict === 'partial') ||
      cut.kind === 'tail' ||
      cut.kind === 'middle' ||
      cut.kind === 'head' ||
      cut.kind === 'both'
    if (!alwaysRemainder) continue
    const remainder = remainderOf(reply, cut.span)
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
  if (cut.hits.some((hit) => hit.repeatFrom !== undefined || hit.repeatInReply || hit.repeatSwipes))
    tally.repeatGated++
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

export { countText, rankedCounts, reasonOf, tallyOf, whyLinesOf }
