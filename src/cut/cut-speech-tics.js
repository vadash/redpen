// @ts-strict

/** @typedef {import('../core/types.js').Lane} Lane */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('../core/types.js').ScorchPiece} ScorchPiece */
/** @typedef {{ name: string, word: string, start: number, end: number, line: string, offset: number }} Use */

import { LANES, parseMarkup } from '../core/markup.js'
import { sentences } from '../core/text.js'
import {
  isAdjective,
  isAdverb,
  isDeterminer,
  isNoun,
  isNumber,
  isPreposition,
  isVerb,
} from '../scorch/pos-tags.js'
import { matcherHit, matchIgnored, tropeHit } from './cut-scorch-matchers.js'

const MODIFIER =
  /\b(?:literally|actually|obviously|technically|genuinely|honestly|basically|seriously|officially|objectively|apparently)\b/giu
const CHAT_NAME = /(@?[\p{L}\p{N}_][\p{L}\p{M}\p{N}_.-]*)\s*[*_`]*\s*:[*_`]*\s*$/u
const SPEAKING =
  '(?:says?|said|asks?|asked|replies|replied|whispers?|whispered|shouts?|shouted|adds?|added)'
const NAME = String.raw`([\p{Lu}][\p{L}\p{M}_-]*)`
const LEAD_SAYS = new RegExp(String.raw`(?:^|[\s>*])${NAME}\s+${SPEAKING}[:,]\s*$`, 'u')
const LEAD_COLON = /([\p{Lu}][\p{L}\p{M}_-]*)[ \t]*:[ \t]*$/u
const LABEL_PREFIX = /(?:^|\n[ \t]*|["”»][ \t]*)$/u
const LABEL_NOUN =
  /^(?:diagnosis|note|notes|warning|summary|status|result|reason|label|title|description|heading|message|reply|response|question|answer|thought|thoughts|agenda|quest|location|date|time|mood|plan|rule|condition|task|progress)$/iu
const ATTRIBUTION = new RegExp(String.raw`^\s*${NAME}\s+${SPEAKING}\b`, 'u')
const INVERTED = new RegExp(String.raw`^\s*${SPEAKING}\s+${NAME}`, 'u')
const CONTRAST =
  /\?|\b(?:but|instead|rather|figuratively|metaphorically|unlike|whereas|except|if|unless)\b/iu
const LEAD_CONTRAST =
  /^[ \t]*(?:but|instead|rather|whereas|except|if|unless|unlike|figuratively|metaphorically)\b/iu
const NEGATED_WORD = /^(?:not|never|cannot)$|n['’]t$/iu
const PREV_WORD = /(\p{L}+(?:['’]\p{L}+)?)[ \t]*$/u
const NEXT_WORD = /^[ \t]+(\p{L}+(?:['’]\p{L}+)?)/u
const CLAUSE_BREAK = /[,;—–.!?…]/gu
const CLAUSE_BOUNDARY = /[,;—–.!?…]/u
const MODAL = '(?:can|could|will|would|should|shall|may|might|must|just)'
const SUBJECT = new RegExp(
  String.raw`\b(?:i|you|we|they|he|she|it|that|this|there)(?:['’](?:s|m|re|ve|d|ll))?[ \t]+(?:${MODAL}[ \t]+)?$`,
  'iu',
)
const COPULA = /(?:['’](?:s|m|re)|\b(?:is|am|are|was|were))[ \t]+$/iu
const MEANINGFUL =
  /^(?:mean|translate|interpret|declare|announce|confirm|register|certif|measure|assess|evaluat|injur|hurt|ill\b|correct\b|true\b|speaking\b|answer|respond|testif|report|swear)/iu

const NEXT_WORD_CHECK = /^[ \t]+\p{L}/u
const COMPLEMENT = /^(?:why|how|what|where|when|so)$/iu
const RESTART =
  /(?:^|(?<=[\s"“«.,;!?\u2014\u2013]))((?:(?:that['’]s|it['’]s|while|when|if|because|as)[ \t]+(?:a whole|an|a|the|my)|(?:i|he|she|it)[ \t]+was|(?:you|we|they)[ \t]+were|(?:you|i|we|they|he|she)[ \t]+(?:can['’]t|can)|(?:it|that)['’]s|a whole))([^.!?…"”»\n]*)(\.[ \t]+)/giu
const RESTART_FILLER = new RegExp(MODIFIER.source, 'giu')
const RESTART_WORD = /[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)?/gu
const RESTART_END = /^[^.!?…"”»\n]*/u

/**
 * @param {string} text
 * @returns {string[]}
 */
function restartWords(text) {
  const cleaned = text.toLowerCase().replaceAll('’', "'").replace(RESTART_FILLER, ' ')
  return cleaned.match(RESTART_WORD) ?? []
}

/**
 * @param {string[]} prefix
 * @param {string[]} next
 * @returns {boolean}
 */
function startsWithWords(prefix, next) {
  return (
    prefix.length > 0 &&
    next.length > prefix.length &&
    prefix.every((word, at) => next[at] === word)
  )
}

/**
 * @param {string[]} first
 * @param {string[]} next
 * @returns {boolean}
 */
function repeatsStart(first, next) {
  if (startsWithWords(first, next)) return true
  if (first.length < 2) return false
  if (first[0] !== "that's" && first[0] !== "it's") return false
  return startsWithWords(first.slice(1), next)
}

/** @param {Lane} lane */
function* abandonedPrefixes(lane) {
  for (const [from, to] of lane.quotes) {
    const body = lane.masked.slice(from, to)
    for (const found of body.matchAll(RESTART)) {
      const [, prefix, tail, close] = found
      const start = from + found.index + found[0].indexOf(prefix)
      const after = start + prefix.length + tail.length + close.length
      const next = lane.masked.slice(after, to).match(RESTART_END)?.[0] ?? ''
      if (!repeatsStart(restartWords(`${prefix}${tail}`), restartWords(next))) continue
      if (blocked(lane, start, after + prefix.length + 1)) continue
      yield tropeHit(start, start + prefix.length + tail.length + 1, 'abandoned-prefix')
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
  const said = LEAD_SAYS.exec(before)?.[1]
  if (said) return said.toLowerCase()
  const colon = LEAD_COLON.exec(before)
  if (colon && !LABEL_NOUN.test(colon[1])) {
    const prefix = before.slice(0, colon.index)
    if (LABEL_PREFIX.test(prefix)) return colon[1].toLowerCase()
  }
  const name = ATTRIBUTION.exec(after)?.[1] ?? INVERTED.exec(after)?.[1]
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
        name,
        word: found[0].toLowerCase(),
        start: from,
        end: to,
        line: body,
        offset: start,
      }
    }
  }
}

/**
 * Current uses grouped under reply-scoped keys. Attributed and untagged
 * quotes share one budget unless two named speakers or chat bodies make
 * the speaker meaningful. Uses overlapped by an already accepted cut do
 * not consume the per-reply allowance.
 * @param {Lane} lane
 * @param {string} text
 * @param {Match[]} kept
 */
function currentUses(lane, text, kept) {
  const all = [...modifiers(lane, text)].filter(
    (use) => !kept.some((other) => other.start < use.end && use.start < other.end),
  )
  const names = new Set(all.map(({ name }) => name).filter(Boolean))
  const bucket = lane.chatBodies.length > 0 || names.size >= 2
  /** @type {Map<string, Use[]>} */
  const uses = new Map()
  for (const use of all) {
    const key = bucket && use.name ? `${use.name}:${use.word}` : `:${use.word}`
    const group = uses.get(key) ?? []
    group.push(use)
    uses.set(key, group)
  }
  return uses
}

/**
 * @param {Map<string, Use[]>} uses
 * @returns {Map<string, Set<string>>}
 */
function keysByWordFor(uses) {
  /** @type {Map<string, Set<string>>} */
  const keysByWord = new Map()
  for (const [key, group] of uses) {
    const word = group[0]?.word
    if (!word) continue
    const keys = keysByWord.get(word) ?? new Set()
    keys.add(key)
    keysByWord.set(word, keys)
  }
  return keysByWord
}

/**
 * @param {Map<string, Set<string>>} keysByWord
 * @param {Use} use
 * @returns {string[]}
 */
function matchingKeys(keysByWord, use) {
  const keys = keysByWord.get(use.word)
  if (!keys) return []
  if (!use.name) return [...keys]
  const matched = []
  if (keys.has(`:${use.word}`)) matched.push(`:${use.word}`)
  if (keys.has(`${use.name}:${use.word}`)) matched.push(`${use.name}:${use.word}`)
  return matched
}

/**
 * @param {Map<string, number[]>} votes
 * @param {string[]} keys
 * @param {number} at
 */
function recordVotes(votes, keys, at) {
  for (const key of keys) {
    const history = votes.get(key) ?? []
    if (history.at(-1) === at) continue
    history.push(at)
    votes.set(key, history)
  }
}

/**
 * A reply contributes one vote per speaker and modifier, even across separate quotes.
 * An untagged current key accepts prior uses of the word under any attribution,
 * and an untagged prior use votes for every current key of that word.
 * @param {Map<string, Use[]>} uses
 * @param {string[]} priors
 * @param {Settings} settings
 */
function priorVotes(uses, priors, settings) {
  /** @type {Map<string, number[]>} */
  const votes = new Map()
  const keysByWord = keysByWordFor(uses)
  for (let at = Math.max(0, priors.length - 5); at < priors.length; at++) {
    const text = priors[at]
    const lane = parseMarkup(text, { opaqueTags: settings.opaqueTags }).lane(LANES.scorch)
    for (const use of modifiers(lane, text)) {
      recordVotes(votes, matchingKeys(keysByWord, use), at)
    }
  }
  return votes
}

/**
 * @param {string} text
 * @param {number} from
 * @param {number} to
 * @returns {{ clause: string, continuation: string }}
 */
function localClause(text, from, to) {
  let start = 0
  for (const match of text.slice(0, from).matchAll(CLAUSE_BREAK))
    start = match.index + match[0].length
  const boundary = CLAUSE_BOUNDARY.exec(text.slice(to))
  if (!boundary) return { clause: text.slice(start), continuation: '' }
  const end = to + boundary.index + boundary[0].length
  return { clause: text.slice(start, end), continuation: text.slice(end) }
}

/**
 * @param {string} before
 * @param {string} after
 * @returns {boolean}
 */
function negatedNear(before, after) {
  const prev = PREV_WORD.exec(before)?.[1] ?? ''
  const next = NEXT_WORD.exec(after)?.[1] ?? ''
  return NEGATED_WORD.test(prev) || NEGATED_WORD.test(next)
}

/**
 * @param {string} word
 * @param {Settings} settings
 */
function usedByUser(word, settings) {
  const pattern = new RegExp(`\\b${word}\\b`, 'iu')
  return (settings.ticExclusions ?? []).some((text) => pattern.test(text))
}

/**
 * @param {number[]} history
 * @param {string} word
 * @param {Settings} settings
 */
function firstCutIndex(history, word, settings) {
  const needed = 4
  const exhausted = history.length >= needed && word !== '' && !usedByUser(word, settings)
  if (exhausted) return 0
  return history.length === 2 ? 2 : 1
}

/**
 * @param {Match[]} kept
 * @param {Lane} lane
 * @param {ReadonlySet<string>} ignored
 * @param {ReadonlySet<string>} authoredPatterns
 * @param {Match} hit
 */
function trimHit(kept, lane, ignored, authoredPatterns, hit) {
  if (kept.some((other) => other.start < hit.end && hit.start < other.end)) return
  const surface = lane.masked.slice(hit.start, hit.end)
  if (matchIgnored(hit, surface, ignored, authoredPatterns, { text: lane.masked })) return
  hit.safeTrim = true
  kept.push(hit)
}

/** @param {Use} use @param {ScorchPiece[]} tagged @param {Lane} lane */
function disposable({ start, end, line, offset }, tagged, lane) {
  const sentence = sentences(line).find(
    (part) => part.start <= start - offset && start - offset < part.end,
  )
  if (!sentence) return false
  const from = start - offset
  const to = end - offset
  const { clause, continuation } = localClause(
    line.slice(sentence.start, sentence.end),
    from - sentence.start,
    to - sentence.start,
  )
  const before = line.slice(sentence.start, from)
  const after = line.slice(to, sentence.end)
  if (CONTRAST.test(clause) || LEAD_CONTRAST.test(continuation) || negatedNear(before, after))
    return false
  if (!NEXT_WORD_CHECK.test(after) || MEANINGFUL.test(after.trimStart())) return false
  const index = tagged.findIndex((piece) => piece.start === start)
  const next = tagged[index + 1]
  if (index < 1 || !next || !isAdverb(tagged[index])) return false
  if (blocked(lane, tagged[index - 1].start, next.end)) return false
  if (COPULA.test(before)) {
    if (COMPLEMENT.test(next.text)) return true
    if (isAdverb(next)) {
      const follow = tagged[index + 2]
      return (
        Boolean(follow) &&
        (isVerb(follow) || isAdjective(follow) || isPreposition(tagged, index + 2))
      )
    }
    return (
      isAdjective(next) ||
      isVerb(next) ||
      isDeterminer(next) ||
      isNoun(next) ||
      isPreposition(tagged, index + 1) ||
      isNumber(next)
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
  if (settings.packMelodrama)
    for (const hit of abandonedPrefixes(lane))
      trimHit(kept, lane, ignored, authoredPatterns, {
        ...hit,
        pack: 'melodrama',
        tier: 'first',
      })
  if (!settings.packQuips || priors.length < 2) return
  const uses = currentUses(lane, text, kept)
  for (const [key, history] of priorVotes(uses, priors, settings)) {
    if (history.length < 2) continue
    const group = uses.get(key) ?? []
    const word = group[0]?.word ?? ''
    for (let i = firstCutIndex(history, word, settings); i < group.length; i++) {
      const use = group[i]
      if (!disposable(use, tagged, lane)) continue
      const { start, end } = use
      const hit = matcherHit(start, end, 'word', undefined, lane.masked.slice(start, end))
      trimHit(kept, lane, ignored, authoredPatterns, {
        ...hit,
        pack: 'quips',
        tier: 'repeat',
        repeatFrom: history[0],
      })
    }
  }
}

export { disposable, modifiers }
