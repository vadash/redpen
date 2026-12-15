// @ts-strict

/** @typedef {import('../core/types.js').ChatMessage} ChatMessage */
/** @typedef {import('../scorch/tic-skeleton.js').Occurrence} Occurrence */
/** @typedef {import('../scorch/tic-skeleton.js').ContextReply} ContextReply */
/** @typedef {import('../scorch/tic-skeleton.js').ContextSentence} ContextSentence */
/** @typedef {{ opaqueTags?: string | string[], useDefaultOpaqueTags?: boolean, customOpaqueTags?: string | string[], dismissed?: Iterable<string>, adopted?: Iterable<string>, listed?: Iterable<string>, ignoredKeys?: Iterable<string> }} TicOptions */
/** @typedef {{ key: string, phrase: string, surfaceForms: string[], count: number, context: ContextReply[], lastReply: number }} TicRow */
/** @typedef {{ listedPatterns: RegExp[], plainPattern: RegExp | null, listedLemmas: Set<string> }} ListedMatchers */

import { eligible } from './history.js'
import { hitMatchesIgnore, normalizeWordKey, patternIgnoresSurface } from '../core/ignore-store.js'
import {
  effectiveOpaqueTags,
  escapeLiteral,
  regexOf,
  splitList,
  tieredBuiltinWords,
} from '../lists/lists.js'
import { pieces, segmentWords } from '../core/text.js'
import { entryLemmas } from '../scorch/pos.js'
import { englishTop3000 } from '../../3rdparty/english-top-3000-frequency.mjs'
import { collectOccurrences } from '../scorch/tic-skeleton.js'

const WINDOW = 10
const MIN_REPLIES = 3
const MIN_BIGRAM_REPLIES = 4
const MIN_UNIGRAM_REPLIES = 6
const MIN_CONTENT_UNIGRAM_REPLIES = 8

const TIC_INTENSIFIER =
  /^(?:literally|actually|basically|seriously|absolutely|totally|genuinely|obviously|canon)$/iu
const WHITESPACE_ONLY = /^\s+$/u
const WHITESPACE_RUN = /\s+/gu
const TRAILING_PERIOD = /\.$/u
const KEY_TYPE = /^[A-Z]:/u
const COMMON_WORDS = new Set(
  englishTop3000.map((word) => normalizeWordKey(word).replace(TRAILING_PERIOD, '')),
)

/**
 * Typed content words need stronger support than modifiers or intensifiers before
 * becoming suggestions, so scene props do not crowd out true habits.
 * @param {Occurrence} occurrence
 * @returns {number}
 */
function singleWordFloor(occurrence) {
  if (TIC_INTENSIFIER.test(occurrence.phrase)) return MIN_UNIGRAM_REPLIES
  return KEY_TYPE.test(occurrence.key) ? MIN_CONTENT_UNIGRAM_REPLIES : MIN_UNIGRAM_REPLIES
}

/**
 * A single-word candidate whose normalized lemma appears in the bundled frequency list.
 * The filter runs before pruning so a phrase that contains a common word still survives.
 * @param {Occurrence} occurrence
 * @returns {boolean}
 */
function isCommonSingleWord(occurrence) {
  if (occurrence.length !== 1 || TIC_INTENSIFIER.test(occurrence.phrase)) return false
  const [token] = occurrence.key.split(' ')
  if (!token) return false
  return COMMON_WORDS.has(normalizeWordKey(token.replace(KEY_TYPE, '')))
}

/**
 * Lexicographic order for normalized keys.
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function keyOrder(a, b) {
  if (a === b) return 0
  return a < b ? -1 : 1
}

/**
 * Displayed word count first, then replies, recency, and normalized key.
 * The skeleton length is a content-token count, so it cannot rank a phrase that displays stopwords.
 * @param {TicRow[]} rows
 * @returns {TicRow[]}
 */
function rankedRows(rows) {
  return rows
    .map((row) => ({
      row,
      words: segmentWords(row.phrase).length,
      key: normalizeWordKey(row.key),
    }))
    .sort(
      (a, b) =>
        b.words - a.words ||
        b.row.count - a.row.count ||
        b.row.lastReply - a.row.lastReply ||
        keyOrder(a.key, b.key),
    )
    .map(({ row }) => row)
}

/**
 * Join aligned pieces with `\s+` when every form had whitespace, nothing when all were tight, and `\s*` when forms disagreed.
 * @param {string[]} forms
 * @param {ReturnType<typeof pieces>[]} lists
 * @param {number} at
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
 * Distinct piece texts at one aligned position in first seen order, ignoring case. The adoption regex is case insensitive, so a case variant slot would be redundant.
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
 * @param {ReturnType<typeof pieces>[]} lists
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
 * Regex body alternating the whole forms, whitespace flexible.
 * @param {string[]} forms
 * @returns {string}
 */
function wholeBody(forms) {
  return `(?:${forms.map((form) => escapeLiteral(form).replace(WHITESPACE_RUN, '\\s+')).join('|')})`
}
/**
 * Regex entries match a surface form directly. Plain entries suppress by whole word match because scorch already cuts them, so a containing phrase is not new.
 * Only single words need lemma frames; phrases and regexes suppress their matched surfaces.
 * @param {string[]} listed
 * @returns {Promise<ListedMatchers>}
 */
async function compileListedMatchers(listed) {
  /** @type {RegExp[]} */
  const listedPatterns = []
  /** @type {string[]} */
  const plainLiterals = []
  /** @type {Set<string>} */
  const listedLemmas = new Set()
  /** @type {string[]} */
  const singleWords = []
  for (const entry of listed) {
    const pattern = regexOf(entry, false)
    if (pattern) listedPatterns.push(pattern)
    else if (entry.trim()) {
      const literal = entry.trim()
      plainLiterals.push(escapeLiteral(literal))
      if (pieces(literal).length <= 1) singleWords.push(literal)
    }
  }
  if (singleWords.length > 0)
    for (const lemma of await entryLemmas(singleWords)) listedLemmas.add(lemma)
  const plainPattern =
    plainLiterals.length > 0
      ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${plainLiterals.join('|')})(?![\\p{L}\\p{N}])`, 'iu')
      : null
  return { listedPatterns, plainPattern, listedLemmas }
}

let listedMatcherKey = ''
/** @type {Promise<ListedMatchers> | undefined} */
let listedMatcherCache

/**
 * One active list is shared across refreshes, so its regexes and lemma union survive per-entry cache eviction.
 * @param {Iterable<string>} listed
 * @returns {Promise<ListedMatchers>}
 */
function listedMatchers(listed) {
  const entries = [...listed]
  const key = entries.join('\0')
  if (listedMatcherCache && key === listedMatcherKey) return listedMatcherCache
  listedMatcherKey = key
  listedMatcherCache = compileListedMatchers(entries)
  return listedMatcherCache
}

/**
 * Context groups in chat order, oldest first.
 * @param {Map<number, ContextSentence[]>} contexts
 * @returns {ContextReply[]}
 */
function contextReplies(contexts) {
  return [...contexts]
    .sort(([a], [b]) => a - b)
    .map(([messageIndex, sentences]) => ({ messageIndex, sentences }))
}

/**
 * Drop suppressed candidates, then prune only when a surviving longer candidate covers every reply and contains the key as a contiguous slice.
 * A shorter unrelated habit on the same replies survives. A dismissed, adopted, or listed longer gram suppresses nothing.
 * @param {Occurrence[]} candidates
 * @param {TicOptions} options
 * @returns {Promise<TicRow[]>}
 */
async function rowsFrom(candidates, options) {
  if (candidates.length === 0) return []
  const dismissed = new Set(options.dismissed ?? [])
  const adopted = new Set(options.adopted ?? [])
  const ignored = new Set(options.ignoredKeys ?? [])
  const listed = new Set([...(options.listed ?? [])].map((entry) => entry.toLowerCase()))
  const { listedPatterns, plainPattern, listedLemmas } = await listedMatchers(options.listed ?? [])
  const survivors = candidates.filter(
    (occurrence) =>
      !dismissed.has(occurrence.key) &&
      !adopted.has(occurrence.key) &&
      ![occurrence.phrase, ...occurrence.surfaceForms].some(
        (text) => hitMatchesIgnore({ text }, ignored) || patternIgnoresSurface(ignored, text),
      ) &&
      !occurrence.key
        .split(' ')
        .some((lemma) => hitMatchesIgnore({ text: '', source: 'lemma', lemma }, ignored)) &&
      !listed.has(occurrence.phrase.toLowerCase()) &&
      !(
        listedLemmas.size > 0 && occurrence.key.split(' ').some((token) => listedLemmas.has(token))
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
      context: contextReplies(occurrence.contexts),
      lastReply: occurrence.lastReply,
    }))
  return rankedRows(rows)
}

/**
 * Repeat-gated entries can still survive, so only first-hit entries suppress suggestions.
 * @param {ChatMessage[]} chat
 * @param {import('../core/types.js').Settings} settings
 * @param {{ dismissed: string[], adopted: string[] }} [lists]
 */
export function chatTics(chat, settings, lists) {
  return findTics(chat, {
    ...lists,
    opaqueTags: effectiveOpaqueTags(settings),
    ignoredKeys: settings.ignoredKeys,
    listed: [
      ...tieredBuiltinWords(settings).first.map(({ entry }) => entry),
      ...splitList(settings.customWords),
    ],
  })
}

/**
 * Repeated phrases across the last ten assistant replies. A phrase counts once per reply.
 * Skip analysis entirely below the reply floor because no gram can reach it, which also avoids the tokeniser load.
 * An explicit opaqueTags option wins verbatim, even when empty.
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
  if (windowed.length < MIN_REPLIES) return []
  const found = await collectOccurrences(messages, windowed, opaqueTags)
  const candidates = [...found.values()].filter((occurrence) => {
    let minimum = MIN_REPLIES
    if (occurrence.length === 1) minimum = singleWordFloor(occurrence)
    else if (occurrence.length === 2 && !occurrence.whole) minimum = MIN_BIGRAM_REPLIES
    return occurrence.replies.size >= minimum
  })
  return rowsFrom(
    candidates.filter((occurrence) => !isCommonSingleWord(occurrence)),
    options,
  )
}

/**
 * Plain phrase when forms match. Else alternate the varied aligned pieces so unseen combinations of seen variants match.
 * A literal pipe in one form would split into two customWords entries, so the regex form keeps one. Differing piece counts fall back to whole forms.
 * @param {Iterable<string>} surfaceForms
 * @returns {string}
 */
export function adoptionEntry(surfaceForms) {
  const forms = [...new Set(surfaceForms)].filter(Boolean)
  if (forms.length <= 1) {
    const [form] = forms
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

export { TIC_INTENSIFIER }

// biome-ignore lint/performance/noBarrelFile: `clearTicCache` stays importable from this module per the public seam; its home is tic-skeleton.js
export { clearTicCache } from '../scorch/tic-skeleton.js'
