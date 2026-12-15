// @ts-strict

/** @typedef {import('../core/types.js').Lane} Lane */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').Settings} Settings */

import { contains, overlaps, sentences } from '../core/text.js'
import { REPEATED_REQUEST } from '../lists/list-melodrama.js'

const INTERRUPTION = /\byou (?:can['‘’]t|cannot) just\s*(?:…|\.{2,}|[—–-])/iu
const REQUIREMENT =
  /\b(?:drop noted|consent|permission|privacy|private|confidential|safe ?word|off limits|i refuse|i (?:said|say) (?:no|stop)|i (?:don['‘’]t|do not) (?:want|agree|allow)|(?:don['‘’]t|do not) (?:touch|film|record|share|post|show|send)|stop (?:when|if)|ask (?:me )?(?:first|before)|(?:nobody|no one) (?:else|sees|gets|watches)|no (?:photos?|videos?|cameras?|recording)|(?:film|record)(?:ing|s|ed)? (?:me|us|it|this)|it (?:films|records)|footage|gets? cut out)\b/iu
const NON_NEGOTIABLE = /\bnon[- ]negotiable\b/iu
const LEGAL_JOKE =
  /\b(?:legally binding|rules are rules|in triplicate|no appeals?|just (?:invented|made up))\b/iu
const RULE_HEADER = /\b(?:rules? recap|one more rule|new rule|rule (?:number )?\w+)\s*[.:!?]?\s*$/iu
const MOCK_RULE =
  /,\s*that['‘’]s a (?:new )?rule i (?:just )?(?:invented|made up),\s*it['‘’]s (?:legally )?binding(?=[.!?])/iu
const MOCK_COUNSEL =
  /,\s*my (lawyer|attorney)\b[^,;.!?…\n]{0,60},\s*(?:which is me,\s*)?i(?:['‘’]m| am) (?:the|my own) \1(?=[.!?…])/iu

const ASIDE =
  /,\s*(?:for the record|and you know it|rules are rules|no appeals?|case closed|duly noted|that['‘’]s (?:just )?canon(?: now)?|i just decided|i (?:literally )?(?:don['‘’]t|do not) make the (?:rules|format))(?=[.!?…])/iu

const REQUEST = new RegExp(
  String.raw`^(${REPEATED_REQUEST})\b(?:[\s.,!?…—–-]+(?:just[\s.…]+)?\1\b)+$`,
  'iu',
)
const TERMINAL = /[.!?]+$/u

/**
 * Keep the first request and the final punctuation. A repeat can also match a shorter gated pair.
 * @param {Match} match
 * @param {Lane} lane
 * @returns {Match | null}
 */
function trimRequest(match, lane) {
  const { start, end } = match
  const surface = lane.masked.slice(start, end).replace(TERMINAL, '')
  const repeat = REQUEST.exec(surface)
  if (!repeat) return match
  if (lane.tokenRanges.some(([a, b]) => overlaps(start, end, a, b))) return null
  return { ...match, start: start + repeat[1].length, end: start + surface.length, safeTrim: true }
}

/**
 * A rule header can introduce the next sentence. Keep unrelated jokes in the same quote eligible.
 * @param {string} body
 */
function dialogueLines(body) {
  const lines = sentences(body)
  return lines.map(({ start, end }, i) => {
    const text = body.slice(start, end)
    const protect =
      INTERRUPTION.test(text) ||
      REQUIREMENT.test(text) ||
      (NON_NEGOTIABLE.test(text) && !LEGAL_JOKE.test(text)) ||
      (RULE_HEADER.test(text) && REQUIREMENT.test(body.slice(end, lines[i + 1]?.end)))
    const joke = MOCK_RULE.exec(text) ?? MOCK_COUNSEL.exec(text) ?? ASIDE.exec(text)
    const tail = joke && { start: start + joke.index, end: start + joke.index + joke[0].length }
    return { start, end, protect, tail }
  })
}

/**
 * @param {Match} match
 * @param {number} from
 * @param {{ start: number, end: number }} tail
 * @param {Lane} lane
 * @returns {Match | null}
 */
function tailMatch(match, from, tail, lane) {
  if (lane.tokenRanges.some(([a, b]) => overlaps(from + tail.start, from + tail.end, a, b)))
    return null
  return { ...match, start: from + tail.start, end: from + tail.end, safeTrim: true }
}

/**
 * @param {Match} match
 * @param {number} from
 * @param {ReturnType<typeof dialogueLines>} lines
 * @param {Lane} lane
 * @returns {Match | null}
 */
function guardedMatch(match, from, lines, lane) {
  const start = match.start - from
  const end = match.end - from
  const tailPack = match.pack === 'legal' || match.pack === 'clerical' || match.pack === 'quips'
  for (const line of lines) {
    if (!overlaps(start, end, line.start, line.end)) continue
    const { tail } = line
    if (
      tail &&
      tailPack &&
      (line.protect || !match.safeTrim) &&
      contains(start, end, tail.start, tail.end)
    )
      return tailMatch(match, from, tail, lane)
    if (line.protect) return null
  }
  return match
}

/**
 * @param {Match[]} matches
 * @param {Lane} lane
 * @param {Settings} settings
 * @returns {Match[]}
 */
export function protectDialogue(matches, lane, settings) {
  if (!settings.useDefaultWords || lane.quotes.length === 0 || matches.length === 0) return matches
  /** @type {Map<number, ReturnType<typeof dialogueLines>>} */
  const byQuote = new Map()
  /** @type {Match[]} */
  const kept = []
  for (const match of matches) {
    const quote = lane.quotes.find(([a, b]) => contains(match.start, match.end, a, b))
    if (!quote || match.tier === 'custom') {
      kept.push(match)
      continue
    }
    const trim = match.pack === 'melodrama' ? trimRequest(match, lane) : match
    if (trim !== match) {
      if (trim) kept.push(trim)
      continue
    }
    const [from, to] = quote
    let lines = byQuote.get(from)
    if (!lines) {
      lines = dialogueLines(lane.masked.slice(from, to))
      byQuote.set(from, lines)
    }
    const guarded = guardedMatch(match, from, lines, lane)
    if (guarded) kept.push(guarded)
  }
  return kept
}
