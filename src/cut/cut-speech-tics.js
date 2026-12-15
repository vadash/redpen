// @ts-strict

/** @typedef {import('../core/types.js').Lane} Lane */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('../core/types.js').ScorchPiece} ScorchPiece */
/** @typedef {{ start: number, end: number, line: string, offset: number }} Use */

import { LANES, parseMarkup } from '../core/markup.js'
import { sentences } from '../core/text.js'
import { isAdjective, isAdverb, isDeterminer, isNoun, isVerb } from '../scorch/pos-tags.js'
import { matcherHit, matchIgnored } from './cut-scorch-matchers.js'

const MODIFIER =
  /\b(?:literally|actually|obviously|technically|genuinely|honestly|basically|seriously|officially|objectively|apparently)\b/giu
const CHAT_NAME = /(@?[\p{L}\p{N}_][\p{L}\p{M}\p{N}_.-]*)\s*[*_`]*\s*:[*_`]*\s*$/u
const SPEAKING =
  '(?:says?|said|asks?|asked|replies|replied|whispers?|whispered|shouts?|shouted|adds?|added)'
const NAME = String.raw`([\p{Lu}][\p{L}\p{M}_-]*)`
const LEAD = new RegExp(String.raw`(?:^|[\s>*])${NAME}(?:\s+${SPEAKING}[:,]|:)\s*$`, 'u')
const ATTRIBUTION = new RegExp(String.raw`^\s*${NAME}\s+${SPEAKING}\b`, 'u')
const INVERTED = new RegExp(String.raw`^\s*${SPEAKING}\s+${NAME}`, 'u')
const CONTRAST =
  /\?|\b(?:but|instead|rather|figuratively|metaphorically|unlike|whereas|not|never|except|if|unless)\b|n['’]t\b/iu
const SUBJECT = /\b(?:i|you|we|they|he|she|it|that|this|there)(?:['’](?:s|m|re|ve|d|ll))?[ \t]+$/iu
const COPULA = /(?:['’](?:s|m|re)|\b(?:is|am|are|was|were))[ \t]+$/iu
const MEANINGFUL =
  /^(?:mean|translate|interpret|declare|announce|confirm|register|certif|measure|assess|evaluat|injur|hurt|ill\b|correct\b|true\b|speaking\b|answer|respond|testif|report|swear)/iu

const NEXT_WORD = /^[ \t]+\p{L}/u
const COMPLEMENT = /^(?:why|how|what|where|when|so)$/iu
const RESTART =
  /(?:^|["“«.!?][ \t]*)((?:(?:that['’]s|it['’]s|while|when|if|because|as) (?:the|a|an)|(?:i|he|she|it) was|(?:you|we|they) were|(?:you|i|we|they|he|she) can['’]t|(?:it|that)['’]s))\.[ \t]+(?=\1[ \t]+\p{L})/giu

/** @param {Lane} lane */
function* abandonedPrefixes(lane) {
  for (const [from, to] of lane.quotes) {
    const body = lane.masked.slice(from, to)
    for (const found of body.matchAll(RESTART)) {
      const [, prefix] = found
      const end = from + found.index + found[0].length
      const start = from + found.index + found[0].indexOf(prefix)
      if (blocked(lane, start, end + prefix.length + 1)) continue
      yield matcherHit(start, start + prefix.length + 1, 'structural', undefined, prefix)
    }
  }
}

/** @param {Lane} lane @param {string} text @param {number} start @param {number} end */
function speaker(lane, text, start, end) {
  if (lane.chatBodies.some(([from]) => from === start)) {
    const prefix = text.slice(text.lastIndexOf('\n', start - 1) + 1, start)
    return CHAT_NAME.exec(prefix)?.[1].toLowerCase() ?? ''
  }
  const before = lane.masked.slice(Math.max(0, start - 80), start)
  const after = lane.masked.slice(end, end + 80)
  const name = LEAD.exec(before)?.[1] ?? ATTRIBUTION.exec(after)?.[1] ?? INVERTED.exec(after)?.[1]
  return name?.toLowerCase() ?? ''
}

/** @param {Lane} lane @param {number} start @param {number} end */
function blocked(lane, start, end) {
  return [lane.tokenRanges, lane.guarded, lane.opaqueRanges, lane.statuses, lane.labels].some(
    (ranges) => ranges.some(([a, b]) => a < end && start < b),
  )
}

/** @param {Lane} lane @param {string} text */
function* modifiers(lane, text) {
  for (const [start, end] of lane.quotes) {
    const body = lane.masked.slice(start, end)
    let name
    for (const found of body.matchAll(MODIFIER)) {
      const from = start + found.index
      const to = from + found[0].length
      if (blocked(lane, from, to)) continue
      name ??= speaker(lane, text, start, end)
      yield {
        key: `${name}:${found[0].toLowerCase()}`,
        start: from,
        end: to,
        line: body,
        offset: start,
      }
    }
  }
}

/** @param {Lane} lane @param {string} text */
function repeatedUses(lane, text) {
  /** @type {Map<string, Use[]>} */
  const uses = new Map()
  for (const use of modifiers(lane, text)) {
    const group = uses.get(use.key) ?? []
    group.push(use)
    uses.set(use.key, group)
  }
  for (const [key, group] of uses) if (group.length < 2) uses.delete(key)
  return uses
}

/**
 * A reply contributes one vote per speaker and modifier, even across separate quotes.
 * @param {Map<string, Use[]>} uses
 * @param {string[]} priors
 * @param {Settings} settings
 */
function priorVotes(uses, priors, settings) {
  /** @type {Map<string, number[]>} */
  const votes = new Map()
  for (let at = Math.max(0, priors.length - 5); at < priors.length; at++) {
    const text = priors[at]
    const lane = parseMarkup(text, { opaqueTags: settings.opaqueTags }).lane(LANES.scorch)
    for (const { key } of modifiers(lane, text)) {
      if (!uses.has(key)) continue
      const history = votes.get(key) ?? []
      if (history.at(-1) === at) continue
      history.push(at)
      votes.set(key, history)
    }
  }
  return votes
}

/** @param {Use} use @param {ScorchPiece[]} tagged @param {Lane} lane */
function disposable({ start, end, line, offset }, tagged, lane) {
  const sentence = sentences(line).find(
    (part) => part.start <= start - offset && start - offset < part.end,
  )
  if (!sentence || CONTRAST.test(line.slice(sentence.start, sentence.end))) return false
  const before = line.slice(sentence.start, start - offset)
  const after = line.slice(end - offset, sentence.end)
  if (!NEXT_WORD.test(after) || MEANINGFUL.test(after.trimStart())) return false
  const index = tagged.findIndex((piece) => piece.start === start)
  const next = tagged[index + 1]
  if (index < 1 || !next || !isAdverb(tagged[index])) return false
  if (blocked(lane, tagged[index - 1].start, next.end)) return false
  if (COPULA.test(before)) {
    return (
      isAdjective(next) ||
      isVerb(next) ||
      isDeterminer(next) ||
      isNoun(next) ||
      COMPLEMENT.test(next.text)
    )
  }
  return SUBJECT.test(before) && isVerb(next)
}

/**
 * @param {Match[]} kept
 * @param {Lane} lane
 * @param {Settings} settings
 * @param {string[]} priors
 * @param {ReadonlySet<string>} ignored
 * @param {ReadonlySet<string>} authoredPatterns
 * @param {ScorchPiece[]} tagged
 * @param {string} text
 */
export function addSpeechTics(
  kept,
  lane,
  settings,
  priors,
  ignored,
  authoredPatterns,
  tagged,
  text,
) {
  /** @param {Match} hit */
  function trim(hit) {
    if (kept.some((other) => other.start < hit.end && hit.start < other.end)) return
    const surface = lane.masked.slice(hit.start, hit.end)
    if (matchIgnored(hit, surface, ignored, authoredPatterns, { text: lane.masked })) return
    hit.safeTrim = true
    kept.push(hit)
  }
  if (settings.packMelodrama)
    for (const hit of abandonedPrefixes(lane))
      trim({ ...hit, pack: 'melodrama', tier: 'first', repeatInReply: true })
  if (!settings.packQuips || priors.length < 2) return
  const uses = repeatedUses(lane, text)
  if (uses.size === 0) return
  for (const [key, history] of priorVotes(uses, priors, settings)) {
    if (history.length < 2) continue
    const group = uses.get(key) ?? []
    for (let i = history.length === 2 ? 2 : 1; i < group.length; i++) {
      const use = group[i]
      if (!disposable(use, tagged, lane)) continue
      const { start, end } = use
      const hit = matcherHit(start, end, 'word', undefined, lane.masked.slice(start, end))
      trim({ ...hit, pack: 'quips', tier: 'repeat', repeatFrom: history[0] })
    }
  }
}

export { disposable, modifiers }
