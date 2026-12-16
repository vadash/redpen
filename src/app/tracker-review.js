// @ts-strict

import { trackerFields, trackerSuffix } from '../core/markup-trackers.js'
import { isStopWord } from '../core/text.js'
import { matchersFor } from '../cut/cut-scorch-matchers.js'
import { PACKS, regexOf, tieredBuiltinWords } from '../lists/lists.js'
import { entryLemmas } from '../scorch/pos.js'
import { cachedAnalysis } from '../scorch/tic-skeleton.js'
import { TIC_INTENSIFIER } from './tic.js'

/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('../scorch/tic-skeleton.js').RetainedToken} RetainedToken */
/** @typedef {{ phrase: string, messages: number[], eligible: number, echoes: number, suffixes: number[] }} Expression */
/** @typedef {{ entries: Set<string>, ids: number[] }} PackHit */
/** @typedef {{ expressions: Map<string, Expression>, protectedHits: Map<string, number[]>, packHits: Map<string, PackHit> }} Section */
/** @typedef {{ pack: string, matchers: ReturnType<typeof matchersFor>, words: Map<string, string>, lemmas: Map<string, string> }} PackIndex */

const RUN = /\p{L}+(?:['’]\p{L}+)*(?:[ \t]+\p{L}+(?:['’]\p{L}+)*)*/gu
const SPACES = /[ \t]+/gu
const TERMINAL = /[.!?…]+$/u
const SEPARATOR = /^[,\s]+/u
const SECTIONS = new Set(['INTERNAL THOUGHTS', "GM'S NOTEBOOK", 'QUESTS', 'NPC AGENDAS'])
const REGEX_ENTRY = /^\/(.+)\/[a-z]*$/u
const WHITESPACE = /\s/u
const TYPED_PREFIX = /^[NV]:/u

/** @param {string} text */
function normalize(text) {
  return text.toLowerCase().replaceAll('’', "'").replace(SPACES, ' ')
}

/** @param {string} text */
function* expressions(text) {
  for (const [run] of text.matchAll(RUN)) yield* shortPhrases(normalize(run).split(' '))
}

/** @param {string[]} words */
function* shortPhrases(words) {
  for (let i = 0; i < words.length; i++) {
    let phrase = ''
    let content = false
    for (let j = i; j < Math.min(i + 3, words.length); j++) {
      const word = words[j]
      phrase = phrase ? `${phrase} ${word}` : word
      content ||= !isStopWord(word) || TIC_INTENSIFIER.test(word)
      if (content && phrase.length <= 40 && j > i) yield phrase
    }
  }
}

/**
 * @param {Map<string, Section>} sections
 * @param {string} title
 * @returns {Section}
 */
function sectionFor(sections, title) {
  const name = SECTIONS.has(title) ? title : 'Other protected fields'
  let section = sections.get(name)
  if (!section) {
    section = {
      expressions: new Map(),
      protectedHits: new Map(),
      packHits: new Map(),
    }
    sections.set(name, section)
  }
  return section
}

/**
 * @param {RetainedToken[]} tokens
 * @param {number} start
 * @param {number} end
 * @returns {RetainedToken[]}
 */
function tokensIn(tokens, start, end) {
  return tokens
    .filter((token) => token.start >= start && token.end <= end)
    .map(({ token, start: from, end: to }) => ({
      token,
      start: from - start,
      end: to - start,
    }))
}

/** @param {Section} section @param {Expression[]} pending @param {string} phrase @param {number} id */
function record(section, pending, phrase, id) {
  let row = section.expressions.get(phrase)
  if (!row) {
    row = { phrase, messages: [], eligible: 0, echoes: 0, suffixes: [] }
    section.expressions.set(phrase, row)
  }
  if (row.messages.at(-1) !== id) {
    row.messages.push(id)
    pending.push(row)
  }
  return row
}

/** @param {Section} section */
function repeated(section) {
  const rows = [...section.expressions.values()].filter(
    (row) => row.messages.length >= 2 || row.suffixes.length > 0,
  )
  rows.sort(
    (a, b) =>
      b.suffixes.length - a.suffixes.length ||
      b.messages.length - a.messages.length ||
      b.phrase.length - a.phrase.length ||
      b.echoes - a.echoes,
  )
  /** @type {Expression[]} */
  const chosen = []
  for (const row of rows) {
    if (chosen.length >= 8) break
    if (
      chosen.some(
        (other) =>
          other.messages.length === row.messages.length &&
          ` ${other.phrase} `.includes(` ${row.phrase} `),
      )
    )
      continue
    chosen.push(row)
  }
  return chosen
}

/** @param {number[]} ids */
function examples(ids) {
  return ids.length > 6 ? `${ids.slice(0, 6).join(',')},…` : ids.join(',')
}

/** @param {number[]} ids */
function snapshots(ids) {
  return `${ids.length} snapshot${ids.length === 1 ? '' : 's'} (${examples(ids)})`
}

/** @param {Map<string, Section>} sections */
function summaryLines(sections) {
  /** @type {string[]} */
  const lines = []
  for (const [name, section] of sections) {
    const rows = repeated(section)
    if (rows.length === 0 && section.protectedHits.size === 0 && section.packHits.size === 0)
      continue
    lines.push('', `### ${name}`)
    for (const { phrase, messages, eligible, echoes, suffixes } of rows) {
      const next = eligible ? ` | next prose ${echoes}/${eligible}` : ''
      const suffix = suffixes.length > 0 ? ` | candidate suffix at ${examples(suffixes)}` : ''
      lines.push(`- ${phrase} | ${snapshots(messages)}${next}${suffix}`)
    }
    for (const [pack, ids] of section.protectedHits)
      lines.push(`- Protected state | ${pack} pack | ${snapshots(ids)}`)
    for (const [pack, hit] of section.packHits) {
      const entries = [...hit.entries]
        .sort()
        .slice(0, 8)
        .map((entry) => entryLabel(pack, entry))
        .join(', ')
      lines.push(`- Pack hits | ${pack} | ${entries} | ${snapshots(hit.ids)}`)
    }
  }
  return lines.length > 0 ? ['', '## Tracker review', ...lines] : []
}

/**
 * Format a built-in pack entry without leaking raw regex source into the report.
 * @param {string} packKey
 * @param {string} entry
 */
function entryLabel(packKey, entry) {
  if (!REGEX_ENTRY.test(entry)) return entry
  const pack = PACKS.find(({ key }) => key === packKey)
  if (pack) {
    for (const tier of /** @type {const} */ (['first', 'repeat'])) {
      const at = pack[tier].indexOf(entry)
      if (at >= 0) return `${tier}#${at + 1}`
    }
  }
  return 'pattern'
}

/** @param {Settings} settings @returns {Promise<PackIndex[]>} */
function enabledPacks(settings) {
  const { first, repeat } = tieredBuiltinWords(settings)
  /** @type {Map<string, string[]>} */
  const packs = new Map()
  for (const tier of [first, repeat]) {
    for (const { pack, entry } of tier) {
      const entries = packs.get(pack)
      if (entries) entries.push(entry)
      else packs.set(pack, [entry])
    }
  }
  return Promise.all(
    Array.from(packs, async ([pack, entries]) => {
      const plain = entries.filter((entry) => !regexOf(entry))
      const words = new Map(plain.map((entry) => [normalize(entry), entry]))
      const singles = plain.filter((entry) => !WHITESPACE.test(entry))
      const lemmas = new Map()
      for (const lemma of await entryLemmas(singles)) {
        const entry = words.get(normalize(lemma.replace(TYPED_PREFIX, '')))
        if (entry && !lemmas.has(lemma)) lemmas.set(lemma, entry)
      }
      return { pack, matchers: matchersFor(entries), words, lemmas }
    }),
  )
}

/**
 * @param {Set<string>} found
 * @param {import('../core/types.js').Range[]} covered
 * @param {{ matchers: PackIndex['matchers'], words: PackIndex['words'] }} index
 * @param {string} value
 */
function addMatcherMatches(found, covered, { matchers, words }, value) {
  for (const matcher of matchers) {
    if (value.search(matcher.pattern) === -1) continue
    if (matcher.source === 'regex') {
      if (matcher.entry) found.add(matcher.entry)
      continue
    }
    const pattern = matcher.pattern.global
      ? matcher.pattern
      : new RegExp(matcher.pattern.source, `${matcher.pattern.flags}g`)
    for (const match of value.matchAll(pattern)) {
      const start = match.index ?? 0
      covered.push([start, start + match[0].length])
      const entry = words.get(normalize(match[0]))
      if (entry) found.add(entry)
    }
  }
}

/**
 * @param {PackIndex} index
 * @param {string} value
 * @param {RetainedToken[]} tokens
 */
function matchedEntries({ matchers, words, lemmas: entryByLemma }, value, tokens) {
  const found = new Set()
  const covered = []
  addMatcherMatches(found, covered, { matchers, words }, value)
  for (const { token, start, end } of tokens) {
    if (covered.some(([from, to]) => from < end && start < to)) continue
    const entry = entryByLemma.get(token)
    if (entry) found.add(entry)
  }
  return found
}

/**
 * @param {Section} section
 * @param {PackIndex[]} packs
 * @param {string} value
 * @param {number} id
 * @param {RetainedToken[]} tokens
 */
function notePackHits(section, packs, value, id, tokens) {
  for (const index of packs) {
    const entries = matchedEntries(index, value, tokens)
    if (entries.size === 0) continue
    let hit = section.packHits.get(index.pack)
    if (!hit) {
      hit = { entries: new Set(), ids: [] }
      section.packHits.set(index.pack, hit)
    }
    if (hit.ids.at(-1) !== id) hit.ids.push(id)
    for (const entry of entries) hit.entries.add(entry)
  }
}

/**
 * Protected values can contain personal data. Keep only the pack and snapshot IDs.
 * @param {Section} section
 * @param {PackIndex[]} packs
 * @param {string} value
 * @param {number} id
 */
function protectedMatches(section, packs, value, id) {
  for (const { pack, matchers } of packs) {
    const ids = section.protectedHits.get(pack)
    if (ids?.at(-1) === id) continue
    if (!matchers.some(({ pattern }) => value.search(pattern) !== -1)) continue
    if (ids) ids.push(id)
    else section.protectedHits.set(pack, [id])
  }
}

/** @param {Expression[]} pending @param {string} prose */
function nextProse(pending, prose) {
  if (pending.length === 0) return
  const seen = new Set(expressions(prose))
  for (const row of pending) {
    row.eligible++
    if (seen.has(row.phrase)) row.echoes++
  }
  pending.length = 0
}

/** @param {Section} section @param {Expression[]} pending @param {string} value @param {number} id */
function candidateSuffix(section, pending, value, id) {
  const plain = value.replace(TERMINAL, '')
  const at = trackerSuffix(plain)
  if (at < 0) return
  const phrase = normalize(plain.slice(at).replace(SEPARATOR, ''))
  const row = record(section, pending, phrase, id)
  if (row.suffixes.at(-1) !== id) row.suffixes.push(id)
}

/** @param {Settings} settings */
export function trackerReview(settings) {
  /** @type {Map<string, Section>} */
  const sections = new Map()
  /** @type {Expression[]} */
  const pending = []
  /** @type {Promise<PackIndex[]> | undefined} */
  let packsPromise
  /** @param {string} text @param {string} prose @param {number} id */
  const observe = async (text, prose, id) => {
    nextProse(pending, prose)
    const fields = [...trackerFields(text)]
    const needsPacks = fields.some(({ kind }) => kind !== 'thought')
    if (needsPacks) packsPromise ??= enabledPacks(settings)
    const packs = packsPromise ? await packsPromise : []
    const analyzed = needsPacks
      ? (await cachedAnalysis(text, [])).sentences.flatMap(({ tokens: found }) => found)
      : []
    for (const { section: title, kind, start, end } of fields) {
      const section = sectionFor(sections, title)
      const value = text.slice(start, end)
      if (kind === 'protected') {
        protectedMatches(section, packs, value, id)
        continue
      }
      for (const phrase of expressions(value)) record(section, pending, phrase, id)
      if (kind === 'thought') continue
      candidateSuffix(section, pending, value, id)
      notePackHits(section, packs, value, id, tokensIn(analyzed, start, end))
    }
  }
  return { observe, summary: () => summaryLines(sections) }
}
