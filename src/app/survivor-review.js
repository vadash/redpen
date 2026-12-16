// @ts-strict

import { LANES, parseMarkup } from '../core/markup.js'
import { pieces } from '../core/text.js'
import { disposable, modifiers } from '../cut/cut-speech-tics.js'
import { COUNT_NUM } from '../lists/list-counting.js'
import { analyzeSentences } from '../scorch/pos.js'
import { cachedAnalysis, gramsOf } from '../scorch/tic-skeleton.js'
import { TIC_INTENSIFIER } from './tic.js'

const SURV_CLAUSE_SEP = /(?:[.!?…]+(?:[ \t]*\n+[ \t]*|[ \t]+)|[ \t]*[,;—–][ \t]*|[ \t]*\n+[ \t]*)/gu
const SURV_LEAD_Q = /^["“«]+/u
const SURV_TRAIL_Q = /["”»]+$/u
const SURV_TRAIL_P = /[.!?…]+$/u
const SURV_NEXT_P = /^[.!?…]+/u
const SURV_LINE_PREFIX = /^- M\d+\s+/u
const SURV_IS = `(?:that|this|it)(?:['‘’]s| is)`
const SURV_STARTER = new RegExp(
  `^(?:${SURV_IS} (?:(?:the|a) (?:new )?(?:rule|law|canon|format|policy|statute|decree|protocol)|(?:the )?(?:[a-z]+ )?(?:just )?canon|official(?: (?:policy|law|rule))?)(?: (?:forever )?now)?|new (?:rule|canon|law|policy)|i (?:(?:literally|honestly|genuinely) )?(?:don['‘’]t|do not) make (?:the )?(?:rules?|laws?|format|policy))$`,
  'iu',
)
const SURV_FOLLOWER =
  /^(?:i (?:just (?:decided|enforce|witness|follow|report|observe)|said so|(?:just )?(?:made|invented|wrote)|(?:do |actually )?make)|(?:that|this|it)(?:['‘’]s| is) (?:(?:legally )?binding|locked|live)|effective immediately|no (?:appeals?|exceptions?)|case closed)\b/iu
const SURV_JOIN = String.raw`(?:[.!?…]+[ \t]+|[ \t]*[,;—–][ \t]*)`
const SURV_COUNT = new RegExp(
  String.raw`\b(?:(?:twice|thrice|${COUNT_NUM} times)${SURV_JOIN}i counted|(${COUNT_NUM}) (?:stops?|days?|weeks?|hours?|minutes?|rounds?|steps?) in${SURV_JOIN}\1)\b[.!?…]*`,
  'giu',
)

/**
 * Emit surviving authority declarations/clusters and counting sequences inside one quote slice for survivor review.
 * @param {string} body
 */
function* survivingRhetoric(body) {
  const openSkip = SURV_LEAD_Q.exec(body)?.[0].length ?? 0
  const closeSkip = SURV_TRAIL_Q.exec(body)?.[0].length ?? 0
  const innerEnd = Math.max(openSkip, body.length - closeSkip)
  /** @type {{ start: number, end: number, paraBreak: boolean, text: string }[]} */
  const clauses = []
  let cursor = openSkip
  let paraBreak = false
  /** @param {number} end @param {string} sep */
  const push = (end, sep) => {
    const raw = body.slice(cursor, end)
    const leadWs = raw.length - raw.trimStart().length
    const text = raw.trim().replace(SURV_TRAIL_P, '').trimEnd()
    if (text)
      clauses.push({ start: cursor + leadWs, end: cursor + leadWs + text.length, paraBreak, text })
    paraBreak = sep.includes('\n')
  }
  for (const found of body.slice(openSkip, innerEnd).matchAll(SURV_CLAUSE_SEP)) {
    const at = openSkip + (found.index ?? 0)
    push(at, found[0])
    cursor = at + found[0].length
  }
  if (cursor < innerEnd) push(innerEnd, '')
  for (let i = 0; i < clauses.length; i++) {
    if (!SURV_STARTER.test(clauses[i].text)) continue
    let last = i
    while (
      last + 1 < clauses.length &&
      !clauses[last + 1].paraBreak &&
      SURV_FOLLOWER.test(clauses[last + 1].text)
    )
      last++
    const { end } = clauses[last]
    const trail = SURV_NEXT_P.exec(body.slice(end))?.[0] ?? ''
    yield {
      family: 'Invented authority',
      excerpt: body.slice(clauses[i].start, end + trail.length),
    }
    i = last
  }
  for (const match of body.matchAll(SURV_COUNT)) yield { family: 'Counting', excerpt: match[0] }
}

/** @typedef {import('../core/types.js').ChatMessage} ChatMessage */
/** @typedef {Awaited<ReturnType<typeof cachedAnalysis>>} Analysis */
/** @typedef {{ uses: number, current: number, peak: number, multi: number, streak: number, longest: number, removable: number, userUses: number }} Concentration */
/** @typedef {{ key: string, phrase: string, messages: number[], dialogue?: Concentration, position: number, consistent: boolean, varied: boolean, userCount: number, recent: number }} Frequency */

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
 * Count every dialogue use but keep one vote per reply for the existing rankings.
 * @param {Map<string, Frequency>} counts
 * @param {string} key
 * @param {string} phrase
 * @param {number} message
 * @param {boolean} dialogue
 * @param {number} position
 * @param {number} [previous]
 * @param {boolean} [removable]
 */
function record(counts, key, phrase, message, dialogue, position, previous, removable = false) {
  const id = dialogue ? `quote:${key}` : key
  let row = counts.get(id)
  if (!row) {
    row = {
      key,
      phrase: phrase.includes(' ') ? phrase : phrase.toLowerCase(),
      messages: [],
      position,
      consistent: true,
      varied: false,
      userCount: 0,
      recent: 0,
    }
    if (dialogue)
      row.dialogue = {
        uses: 0,
        current: 0,
        peak: 0,
        multi: 0,
        streak: 0,
        longest: 0,
        removable: 0,
        userUses: 0,
      }
    counts.set(id, row)
  }
  const last = row.messages.at(-1)
  const stats = row.dialogue
  if (stats) {
    if (last !== message) {
      stats.current = 0
      stats.streak = last === previous ? stats.streak + 1 : 1
      stats.longest = Math.max(stats.longest, stats.streak)
    }
    stats.uses++
    stats.current++
    stats.peak = Math.max(stats.peak, stats.current)
    if (stats.current === 2) stats.multi++
    if (removable) stats.removable++
  }
  if (last === message) return
  row.messages.push(message)
  row.consistent &&= position === row.position
  row.varied ||= row.phrase.toLowerCase() !== phrase.toLowerCase()
}

/**
 * @param {Map<string, Frequency>} counts
 * @param {Analysis} analysis
 * @param {number} message
 * @param {Map<number, boolean>} fillers
 * @param {number} [previous]
 */
function countPhrases(counts, { masked, quotes, sentences }, message, fillers, previous) {
  for (const sentence of sentences) {
    const { tokens } = sentence
    if (tokens.length === 0) continue
    const dialogue = quotes.some(([a, b]) => a <= tokens[0].start && tokens[0].start < b)
    if (!dialogue && AMBIENT.test(masked.slice(sentence.start, sentence.end)))
      record(counts, 'ambient sounds', 'somewhere + background sound', message, false, 0)
    for (const { key, length, start, end } of gramsOf(sentence)) {
      if (
        length === 1 &&
        !(dialogue && (fillers.has(start) || TIC_INTENSIFIER.test(masked.slice(start, end))))
      )
        continue
      const position = start === tokens[0].start ? 1 : Number(end === tokens.at(-1)?.end) * 2
      record(
        counts,
        key,
        masked.slice(start, end).replace(SPACES, ' '),
        message,
        dialogue,
        position,
        previous,
        length === 1 && fillers.get(start),
      )
    }
  }
}

/**
 * A shorter phrase can occur more often in the same set of replies, especially in dialogue.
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
      if (
        smaller?.messages.length === row.messages.length &&
        smaller.dialogue?.uses === row.dialogue?.uses
      )
        hidden.add(smaller)
    }
  }
  return [...counts.values()].filter(
    (row) => !hidden.has(row) && row.messages.length >= (row.key.includes(' ') ? 3 : 6),
  )
}

/** @typedef {{ messages: number, uses: number, last?: ChatMessage }} MentionCount */

/** @param {Map<string, MentionCount>} counts @param {Analysis} analysis @param {ChatMessage} message */
function countMentions(counts, analysis, message) {
  for (const sentence of analysis.sentences) {
    for (const { key } of gramsOf(sentence)) {
      const count = counts.get(key)
      if (!count) continue
      count.uses++
      if (count.last !== message) count.messages++
      count.last = message
    }
  }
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
  /** @type {Map<string, MentionCount>} */
  const counts = new Map(rows.map(({ key }) => [key, { messages: 0, uses: 0 }]))
  for (const message of chat) {
    if (changed?.()) return
    if (!message.is_user || message.is_system || !message.mes) continue
    // biome-ignore lint/performance/noAwaitInLoops: allow cancellation and keep only one user analysis live
    const analysis = await cachedAnalysis(message.mes, tags)
    countMentions(counts, analysis, message)
  }
  for (const row of rows) {
    const count = counts.get(row.key)
    row.userCount = count?.messages ?? 0
    if (row.dialogue) row.dialogue.userUses = count?.uses ?? 0
  }
}

/** @param {Frequency} row */
function rank(row) {
  const bonus =
    Number(row.consistent && row.position !== 0) + Number(row.varied) + Number(VERB.test(row.key))
  return row.messages.length + row.recent + bonus - Math.min(row.messages.length, row.userCount)
}

/**
 * The syntax check intentionally precedes pack, ignore and speaker-frequency gates.
 * @param {string} text
 * @param {string[]} tags
 */
async function dialogueFillers(text, tags) {
  const lane = parseMarkup(text, { opaqueTags: tags }).lane(LANES.scorch)
  /** @type {Map<number, boolean>} */
  const fillers = new Map()
  const uses = modifiers(lane, text)
  const first = uses.next()
  if (first.done) return fillers
  const { pieces: tagged } = await analyzeSentences(lane.masked, undefined, {
    structural: false,
    pieces: pieces(lane.masked).filter((piece) => piece.word),
  })
  fillers.set(first.value.start, disposable(first.value, tagged, lane))
  for (const use of uses) fillers.set(use.start, disposable(use, tagged, lane))
  return fillers
}

/** @param {Concentration} stats */
function concentration(stats) {
  return ` | ${stats.uses} uses · ${stats.multi} multi · peak ${stats.peak} · streak ${stats.longest} · ${stats.userUses} user uses · ${stats.removable} removable`
}

/** @param {Frequency} row */
function frequencyLine({ phrase, messages, userCount, recent, dialogue }) {
  return `- ${phrase} | ${messages.length}/${recent}/${userCount} | ${messages.join(',')}${dialogue ? concentration(dialogue) : ''}`
}

/** @param {string[]} tags */
export function survivorReview(tags) {
  /** @type {Map<string, Frequency>} */
  const counts = new Map()
  /** @type {number[]} */
  const recent = []
  /** @type {Map<string, string[]>} */
  const rhetoric = new Map()
  /** @param {string} text @param {number} message */
  const observe = async (text, message) => {
    const analysis = await cachedAnalysis(text, tags)
    const fillers = analysis.quotes.length > 0 ? await dialogueFillers(text, tags) : new Map()
    countPhrases(counts, analysis, message, fillers, recent.at(-1))
    for (const [from, to] of analysis.quotes) {
      for (const { family, excerpt } of survivingRhetoric(analysis.masked.slice(from, to))) {
        const group = rhetoric.get(family) ?? []
        group.push(`- M${message} ${excerpt.length > 120 ? `${excerpt.slice(0, 119)}…` : excerpt}`)
        rhetoric.set(family, group)
      }
    }
    recent.push(message)
    if (recent.length > 10) recent.shift()
  }
  /** @param {ChatMessage[]} chat @param {() => boolean} [changed] */
  const summary = async (chat, changed) => {
    const lines = [
      '',
      '## Frequent phrases after replay',
      'Phrase | replies/last 10/user messages | message IDs',
      'Dialogue concentration counts multi-use replies, peak uses per reply, longest reply streak and syntactically removable fillers before repeat gates.',
    ]
    const rows = rankedCandidates(counts)
    await userMentions(rows, chat, tags, changed)
    for (const row of rows) row.recent = row.messages.filter((n) => n >= recent[0]).length
    rows.sort((a, b) => rank(b) - rank(a) || b.messages.length - a.messages.length)
    if (rows.length === 0) lines.push('None in three or more replies.')
    for (const [at, title] of GROUPS.entries()) {
      const group = rows.filter((row) => category(row) === at).slice(0, 10)
      if (group.length === 0) continue
      lines.push('', `### ${title}`, '')
      for (const row of group) lines.push(frequencyLine(row))
    }
    if (rhetoric.size > 0) lines.push('', '## Surviving rhetorical sequences')
    for (const [family, group] of rhetoric) lines.push('', `### ${family}`, ...group)
    return lines
  }
  /**
   * Surviving phrase and rhetorical candidates suitable for one-click "Ban similar" adoption.
   * @returns {{ text: string, kind: 'rhetoric' | 'phrase', count: number }[]}
   */
  const candidates = () => {
    /** @type {{ text: string, kind: 'rhetoric' | 'phrase', count: number }[]} */
    const out = []
    for (const group of rhetoric.values()) {
      for (const line of group) {
        const cleaned = line.replace(SURV_LINE_PREFIX, '').trim()
        if (cleaned) out.push({ text: cleaned, kind: 'rhetoric', count: 1 })
      }
    }
    for (const row of rankedCandidates(counts).slice(0, 15)) {
      out.push({ text: row.phrase, kind: 'phrase', count: row.messages.length })
    }
    return out
  }
  return { observe, summary, candidates }
}
