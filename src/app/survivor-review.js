// @ts-strict

import { cachedAnalysis, gramsOf } from '../scorch/tic-skeleton.js'
import { TIC_INTENSIFIER } from './tic.js'

/** @typedef {import('../core/types.js').ChatMessage} ChatMessage */
/** @typedef {Awaited<ReturnType<typeof cachedAnalysis>>} Analysis */
/** @typedef {{ key: string, phrase: string, messages: number[], dialogue: boolean, position: number, consistent: boolean, varied: boolean, userCount: number, recent: number }} Frequency */

const SPACES = /\s+/gu
const BODY =
  /\b(?:body|face|breath|chest|thumb|fingers?|jaw|hands?|voice|thighs?|hips?|eyes?|knees?|shoulders?|lips?|spine|toes?)\b/iu
const VERB = /(?:^| )V:/u
const AMBIENT =
  /\bsomewhere\b[^.!?\n]{0,90}\b(?:buzz\w*|vibrat\w*|hum\w*|tick\w*|rattl\w*|ring\w*|chime\w*|bark\w*|clatter\w*|rumbl\w*)\b/iu
const GROUPS = [
  'Narrative habits',
  'Dialogue habits',
  'Recurring physical reactions',
  'Scene vocabulary',
]

/** @param {Frequency} row */
function category(row) {
  if (row.dialogue) return 1
  if (BODY.test(row.key)) return 2
  if (row.key === 'ambient sounds' || VERB.test(row.key)) return 0
  return 3
}

/**
 * One vote per reply. Position distinguishes a repeated opening or ending from scattered mentions.
 * @param {Map<string, Frequency>} counts
 * @param {string} key
 * @param {string} phrase
 * @param {number} message
 * @param {boolean} dialogue
 * @param {number} position
 */
function record(counts, key, phrase, message, dialogue, position) {
  const id = dialogue ? `quote:${key}` : key
  const row = counts.get(id)
  if (!row) {
    counts.set(id, {
      key,
      phrase,
      messages: [message],
      dialogue,
      position,
      consistent: true,
      varied: false,
      userCount: 0,
      recent: 0,
    })
    return
  }
  if (row.messages.at(-1) === message) return
  row.messages.push(message)
  row.consistent &&= position === row.position
  row.varied ||= row.phrase.toLowerCase() !== phrase.toLowerCase()
}

/** @param {Map<string, Frequency>} counts @param {Analysis} analysis @param {number} message */
function countPhrases(counts, { masked, quotes, sentences }, message) {
  for (const sentence of sentences) {
    const { tokens } = sentence
    if (tokens.length === 0) continue
    const dialogue = quotes.some(([a, b]) => a <= tokens[0].start && tokens[0].start < b)
    if (!dialogue && AMBIENT.test(masked.slice(sentence.start, sentence.end)))
      record(counts, 'ambient sounds', 'somewhere + background sound', message, false, 0)
    for (const { key, length, start, end } of gramsOf(sentence)) {
      if (length === 1 && !(dialogue && TIC_INTENSIFIER.test(masked.slice(start, end)))) continue
      const position = start === tokens[0].start ? 1 : Number(end === tokens.at(-1)?.end) * 2
      record(
        counts,
        key,
        masked.slice(start, end).replace(SPACES, ' '),
        message,
        dialogue,
        position,
      )
    }
  }
}

/**
 * A longer contiguous phrase includes every occurrence of its subgrams in these messages.
 * Equal reply counts therefore imply identical coverage in the same lane.
 * @param {Map<string, Frequency>} counts
 */
function rankedCandidates(counts) {
  const hidden = new Set()
  for (const row of counts.values()) {
    if (row.messages.length < 3) continue
    const first = row.key.indexOf(' ')
    const last = row.key.lastIndexOf(' ')
    if (first === last) continue
    for (const key of [row.key.slice(first + 1), row.key.slice(0, last)]) {
      const smaller = counts.get(row.dialogue ? `quote:${key}` : key)
      if (smaller?.messages.length === row.messages.length) hidden.add(smaller)
    }
  }
  return [...counts.values()].filter(
    (row) => !hidden.has(row) && row.messages.length >= (row.key.includes(' ') ? 3 : 6),
  )
}

/** @param {Analysis} analysis @param {Set<string>} keys */
function mentionedKeys(analysis, keys) {
  /** @type {Set<string>} */
  const seen = new Set()
  for (const sentence of analysis.sentences) {
    for (const { key } of gramsOf(sentence)) if (keys.has(key)) seen.add(key)
  }
  return seen
}

/**
 * Count user mentions without retaining their wording in the report.
 * @param {Frequency[]} rows
 * @param {ChatMessage[]} chat
 * @param {string[]} tags
 * @param {(() => boolean) | undefined} changed
 */
async function userMentions(rows, chat, tags, changed) {
  if (rows.length === 0) return
  const keys = new Set(rows.map((row) => row.key))
  /** @type {Map<string, number>} */
  const counts = new Map()
  for (const message of chat) {
    if (changed?.()) return
    if (!message.is_user || message.is_system || !message.mes) continue
    // biome-ignore lint/performance/noAwaitInLoops: allow cancellation and keep only one user analysis live
    const analysis = await cachedAnalysis(message.mes, tags)
    for (const key of mentionedKeys(analysis, keys)) counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  for (const row of rows) row.userCount = counts.get(row.key) ?? 0
}

/** @param {Frequency} row */
function rank(row) {
  const bonus =
    Number(row.consistent && row.position !== 0) + Number(row.varied) + Number(VERB.test(row.key))
  return row.messages.length + row.recent + bonus - Math.min(row.messages.length, row.userCount)
}

/** @param {string[]} tags */
export function survivorReview(tags) {
  /** @type {Map<string, Frequency>} */
  const counts = new Map()
  /** @type {number[]} */
  const recent = []
  /** @param {string} text @param {number} message */
  const observe = async (text, message) => {
    countPhrases(counts, await cachedAnalysis(text, tags), message)
    recent.push(message)
    if (recent.length > 10) recent.shift()
  }
  /** @param {ChatMessage[]} chat @param {() => boolean} [changed] */
  const summary = async (chat, changed) => {
    const lines = ['', '## Frequent phrases after replay across the whole chat', '']
    const rows = rankedCandidates(counts)
    await userMentions(rows, chat, tags, changed)
    for (const row of rows) row.recent = row.messages.filter((n) => n >= recent[0]).length
    rows.sort((a, b) => rank(b) - rank(a) || b.messages.length - a.messages.length)
    if (rows.length === 0) lines.push('None in three or more replies.')
    for (const [at, title] of GROUPS.entries()) {
      const group = rows.filter((row) => category(row) === at).slice(0, 10)
      if (group.length === 0) continue
      lines.push('', `### ${title}`, '')
      for (const { phrase, messages, userCount, recent: hits } of group)
        lines.push(
          `- ${phrase} · ${messages.length} replies · Messages ${messages.join(', ')} · ${hits} in last 10 · ${userCount} user ${userCount === 1 ? 'message' : 'messages'}`,
        )
    }
    return lines
  }
  return { observe, summary }
}
