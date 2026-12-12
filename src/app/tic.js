// @ts-strict

/** @typedef {import('../core/types.js').ChatMessage} ChatMessage */
/** @typedef {import('./tic-skeleton.js').Occurrence} Occurrence */
/**
 * @typedef {Object} TicOptions
 * @property {string | string[]} [opaqueTags] Explicit effective list; wins verbatim when present (empty means none). Absent: `effectiveOpaqueTags(options)` (default HUD pack on unless `useDefaultOpaqueTags` is false, plus `customOpaqueTags`).
 * @property {boolean} [useDefaultOpaqueTags]
 * @property {string | string[]} [customOpaqueTags]
 * @property {Iterable<string>} [dismissed]
 * @property {Iterable<string>} [adopted]
 * @property {Iterable<string>} [listed]
 * @typedef {Object} TicRow
 * @property {string} key
 * @property {string} phrase
 * @property {string[]} surfaceForms
 * @property {number} count
 * @property {string} example
 * @property {number} lastReply
 */

import { eligible } from './history.js'
import { effectiveOpaqueTags, escapeLiteral, regexOf } from '../lists/lists.js'
import { pieces } from '../core/text.js'
// biome-ignore lint/style/noExportedImports: `clearTicCache` stays importable from this module per the public seam; `export … from` would trip the barrel rule instead
import { clearTicCache, collectOccurrences } from './tic-skeleton.js'

const WINDOW = 10
const MIN_REPLIES = 3
const MIN_BIGRAM_REPLIES = 4
const MIN_UNIGRAM_REPLIES = 6
const LEMMA_TOKEN_PREFIX = /^[NV]:/u

const WHITESPACE_ONLY = /^\s+$/u
const WHITESPACE_RUN = /\s+/gu

/**
 * Regex join between aligned pieces: `\s+` where every form had
 * whitespace, nothing where all were tight (`opened,`), `\s*` where
 * forms disagreed.
 * @param {string[]} forms
 * @param {ReturnType<typeof pieces>[]} lists
 * @param {number} at piece index being joined from the previous one
 * @returns {string}
 */
function joinerFor(forms, lists, at) {
  const gaps = lists.map((list, index) => {
    const before = list[at - 1]
    const current = list[at]
    return before && current ? forms[index].slice(before.end, current.start) : ''
  })
  if (gaps.every((gap) => gap === '')) return ''
  return gaps.every((gap) => WHITESPACE_ONLY.test(gap)) ? '\\s+' : '\\s*'
}

/**
 * Distinct piece texts at one aligned position, in first-seen order,
 * ignoring case: the adoption regex is `/i`, so a `Knuckles`/`knuckles`
 * slot would be redundant.
 * @param {ReturnType<typeof pieces>[]} lists
 * @param {number} at
 * @returns {string[]}
 */
function variantsAt(lists, at) {
  /** @type {string[]} */
  const variants = []
  for (const list of lists) {
    const seen = list[at]
    if (seen && !variants.some((variant) => variant.toLowerCase() === seen.text.toLowerCase())) {
      variants.push(seen.text)
    }
  }
  return variants
}

/**
 * Regex body for forms whose piece lists align position by position.
 * @param {string[]} forms
 * @param {ReturnType<typeof pieces>[]} lists equal-length piece lists
 * @returns {string}
 */
function alignedBody(forms, lists) {
  const [first] = lists
  if (!first) return ''
  let body = ''
  for (let at = 0; at < first.length; at++) {
    if (!first[at]) continue
    if (at > 0) body += joinerFor(forms, lists, at)
    const variants = variantsAt(lists, at)
    body +=
      variants.length === 1
        ? escapeLiteral(variants[0])
        : `(?:${variants.map((variant) => escapeLiteral(variant)).join('|')})`
  }
  return body
}

/**
 * Regex body alternating the whole forms, whitespace-flexible.
 * @param {string[]} forms
 * @returns {string}
 */
function wholeBody(forms) {
  return `(?:${forms.map((form) => escapeLiteral(form).replace(WHITESPACE_RUN, '\\s+')).join('|')})`
}
/**
 * Matchers for the listed entries: regex entries (builtin patterns,
 * adopted entries, user regexes) match a surface form directly; plain
 * entries suppress by whole-word match inside a surface form (scorch
 * already cuts them, so a containing phrase is not new) and share one
 * alternation regex built once per call. `plainListed` also carries the
 * plain entries themselves, so an inflected candidate (`audited`, key
 * `V:audit`) suppresses against the listed base (`audit`) that scorch
 * cuts by lemma.
 * @param {Iterable<string>} listed
 * @returns {{ listedPatterns: RegExp[], plainPattern: RegExp | null, plainListed: Set<string> }}
 */
function listedMatchers(listed) {
  /** @type {RegExp[]} */
  const listedPatterns = []
  /** @type {string[]} */
  const plainLiterals = []
  /** @type {Set<string>} */
  const plainListed = new Set()
  for (const entry of listed) {
    const pattern = regexOf(entry, false)
    if (pattern) listedPatterns.push(pattern)
    else if (entry.trim()) {
      plainLiterals.push(escapeLiteral(entry.trim()))
      plainListed.add(entry.trim().toLowerCase())
    }
  }
  const plainPattern =
    plainLiterals.length > 0
      ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${plainLiterals.join('|')})(?![\\p{L}\\p{N}])`, 'iu')
      : null
  return { listedPatterns, plainPattern, plainListed }
}
/**
 * Drops suppressed candidates, then prunes a candidate only when a surviving
 * longer candidate covers every reply it occurs in and contains its key as a
 * contiguous token slice. A shorter unrelated habit on the same replies
 * survives, and a dismissed, adopted, or listed longer gram suppresses
 * nothing. Sorts by count, then most recent reply.
 * @param {Occurrence[]} candidates
 * @param {TicOptions} options
 * @returns {TicRow[]}
 */
function rowsFrom(candidates, options) {
  const dismissed = new Set(options.dismissed ?? [])
  const adopted = new Set(options.adopted ?? [])
  const listed = new Set([...(options.listed ?? [])].map((entry) => entry.toLowerCase()))
  const { listedPatterns, plainPattern, plainListed } = listedMatchers(options.listed ?? [])
  const survivors = candidates.filter(
    (occurrence) =>
      !dismissed.has(occurrence.key) &&
      !adopted.has(occurrence.key) &&
      !listed.has(occurrence.phrase.toLowerCase()) &&
      !(
        plainListed.size > 0 &&
        occurrence.key
          .split(' ')
          .some((token) => plainListed.has(token.replace(LEMMA_TOKEN_PREFIX, '').toLowerCase()))
      ) &&
      !(
        plainPattern &&
        [occurrence.phrase, ...occurrence.surfaceForms].some((form) =>
          plainPattern.test(form.replace(WHITESPACE_RUN, ' ')),
        )
      ) &&
      !listedPatterns.some((pattern) =>
        [occurrence.phrase, ...occurrence.surfaceForms].some((form) => pattern.test(form)),
      ) &&
      !listed.has(adoptionEntry(occurrence.surfaceForms).toLowerCase()),
  )
  /** @type {TicRow[]} */
  const rows = survivors
    .filter(
      (occurrence) =>
        !survivors.some(
          (other) =>
            other !== occurrence &&
            other.length > occurrence.length &&
            ` ${other.key} `.includes(` ${occurrence.key} `) &&
            [...occurrence.replies].every((reply) => other.replies.has(reply)),
        ),
    )
    .map((occurrence) => ({
      key: occurrence.key,
      phrase: occurrence.phrase,
      surfaceForms: [...occurrence.surfaceForms],
      count: occurrence.replies.size,
      example: occurrence.example,
      lastReply: occurrence.lastReply,
    }))
  rows.sort((a, b) => b.count - a.count || b.lastReply - a.lastReply)
  return rows
}

/**
 * Repeated phrases across the last ten assistant replies. A phrase counts
 * once per reply.
 * @param {ChatMessage[]} messages
 * @param {TicOptions} [options]
 * @returns {Promise<TicRow[]>}
 */
export async function findTics(messages, options = {}) {
  const opaqueTags = effectiveOpaqueTags(options)
  /** @type {number[]} */
  const eligibleIndexes = []
  messages.forEach((message, at) => {
    if (eligible(message, at)) eligibleIndexes.push(at)
  })
  const windowed = eligibleIndexes.slice(-WINDOW)
  // No gram can reach MIN_REPLIES distinct replies below the floor, so
  // skip the analysis entirely (and the wink load it triggers).
  if (windowed.length < MIN_REPLIES) return []
  const found = await collectOccurrences(messages, windowed, opaqueTags)
  const candidates = [...found.values()].filter((occurrence) => {
    let minimum = MIN_REPLIES
    if (occurrence.length === 1) minimum = MIN_UNIGRAM_REPLIES
    else if (occurrence.length === 2 && !occurrence.whole) minimum = MIN_BIGRAM_REPLIES
    return occurrence.replies.size >= minimum
  })
  return rowsFrom(candidates, options)
}

/**
 * The `customWords` entry adopting a row: the plain phrase when every
 * occurrence surfaced identically, else a `/.../iu` regex alternating
 * the aligned pieces that varied (verb inflections, intervening
 * possessives), so unseen combinations of seen variants still match.
 * Pieces are words plus single punctuation marks. Forms with differing
 * piece counts fall back to alternating the whole forms.
 * @param {Iterable<string>} surfaceForms
 * @returns {string}
 */
export function adoptionEntry(surfaceForms) {
  const forms = [...new Set(surfaceForms)].filter(Boolean)
  if (forms.length <= 1) {
    const [form] = forms
    // A literal `|` would split into two entries in `customWords`; the
    // regex form keeps it one entry (splitList never splits inside `/.../`).
    return form?.includes('|')
      ? `/(?<![\\p{L}\\p{N}_])${wholeBody([form])}(?![\\p{L}\\p{N}_])/iu`
      : (form ?? '')
  }
  const lists = forms.map((form) => pieces(form))
  const [first] = lists
  const body =
    first && lists.every((list) => list.length === first.length)
      ? alignedBody(forms, lists)
      : wholeBody(forms)
  return `/(?<![\\p{L}\\p{N}_])${body}(?![\\p{L}\\p{N}_])/iu`
}

export { clearTicCache }
