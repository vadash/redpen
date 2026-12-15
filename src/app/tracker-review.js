// @ts-strict

import { trackerFields, trackerSuffix } from '../core/markup-trackers.js'
import { isStopWord } from '../core/text.js'
import { matchersFor } from '../cut/cut-scorch-matchers.js'
import { tieredBuiltinWords } from '../lists/lists.js'
import { TIC_INTENSIFIER } from './tic.js'

/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {{ phrase: string, messages: number[], eligible: number, echoes: number, suffixes: number[] }} Expression */
/** @typedef {{ expressions: Map<string, Expression>, protectedHits: Map<string, number[]> }} Section */

const RUN = /\p{L}+(?:['’]\p{L}+)*(?:[ \t]+\p{L}+(?:['’]\p{L}+)*)*/gu
const SPACES = /[ \t]+/gu
const TERMINAL = /[.!?…]+$/u
const SEPARATOR = /^[,\s]+/u
const SECTIONS = new Set(['INTERNAL THOUGHTS', "GM'S NOTEBOOK", 'QUESTS', 'NPC AGENDAS'])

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
      if (content && phrase.length <= 40) yield phrase
    }
  }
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
    if (rows.length === 0 && section.protectedHits.size === 0) continue
    lines.push('', `### ${name}`)
    for (const { phrase, messages, eligible, echoes, suffixes } of rows) {
      const next = eligible ? ` | next prose ${echoes}/${eligible}` : ''
      const suffix = suffixes.length > 0 ? ` | candidate suffix at ${examples(suffixes)}` : ''
      lines.push(`- ${phrase} | ${snapshots(messages)}${next}${suffix}`)
    }
    for (const [pack, ids] of section.protectedHits)
      lines.push(`- Protected state | ${pack} pack | ${snapshots(ids)}`)
  }
  return lines.length > 0 ? ['', '## Tracker review', ...lines] : []
}

/** @param {Settings} settings */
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
  return Array.from(packs, ([pack, entries]) => ({ pack, matchers: matchersFor(entries) }))
}

/**
 * Protected values can contain personal data. Keep only the pack and snapshot IDs.
 * @param {Section} section
 * @param {ReturnType<typeof enabledPacks>} packs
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
  /** @type {ReturnType<typeof enabledPacks> | undefined} */
  let packs
  /** @param {string} text @param {string} prose @param {number} id */
  const observe = (text, prose, id) => {
    nextProse(pending, prose)
    for (const { section: title, kind, start, end } of trackerFields(text)) {
      const name = SECTIONS.has(title) ? title : 'Other protected fields'
      let section = sections.get(name)
      if (!section) {
        section = { expressions: new Map(), protectedHits: new Map() }
        sections.set(name, section)
      }
      const value = text.slice(start, end)
      if (kind === 'protected') {
        packs ??= enabledPacks(settings)
        protectedMatches(section, packs, value, id)
        continue
      }
      for (const phrase of expressions(value)) record(section, pending, phrase, id)
      if (kind !== 'thought') candidateSuffix(section, pending, value, id)
    }
  }
  return { observe, summary: () => summaryLines(sections) }
}
