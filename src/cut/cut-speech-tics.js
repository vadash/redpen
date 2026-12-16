// @ts-strict

/** @typedef {import('../core/types.js').Lane} Lane */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('../core/types.js').ScorchPiece} ScorchPiece */
/** @typedef {'modifier' | 'whole' | 'hedge'} UseKind */
/** @typedef {{ kind: UseKind, name: string, word: string, start: number, end: number, line: string, offset: number }} Use */

import { LANES, parseMarkup } from '../core/markup.js'
import { sentences } from '../core/text.js'
import {
  isAdjective,
  isAdverb,
  isConjunction,
  isDeterminer,
  isNoun,
  isNumber,
  isPreposition,
  isPronoun,
  isVerb,
} from '../scorch/pos-tags.js'
import { matcherHit, matchIgnored, tropeHit } from './cut-scorch-matchers.js'
import { abandonedPrefixes } from './cut-speech-stutter.js'

const PRIOR_WINDOW = 5
const ROLLING_WINDOW = 10
const MODIFIER =
  /\b(?:literally|actually|obviously|technically|genuinely|honestly|basically|seriously|officially|objectively|apparently)\b/giu
const A_WHOLE = /\ba[ \t]+(whole)\b/giu
const LIKE_HEDGE = /,[ \t]*like[ \t]*,/giu
const USER_LIKE_HEDGE = /,[ \t]*like[ \t]*,/iu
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
const VOWEL_START = /^[aeiou]/iu
const WHOLE_BEFORE_CONTRAST = /\b(?:not|never|only|half|part|than|into|as)[ \t]+a[ \t]*$/iu
const LITERAL_WHOLE_NOUN = new Set([
  'second',
  'minute',
  'hour',
  'day',
  'week',
  'month',
  'year',
  'decade',
  'century',
  'night',
  'morning',
  'afternoon',
  'evening',
  'weekend',
  'summer',
  'winter',
  'time',
  'life',
  'world',
  'country',
  'city',
  'town',
  'family',
  'team',
  'group',
  'crowd',
  'room',
  'floor',
  'building',
  'bottle',
  'glass',
  'cup',
  'mug',
  'plate',
  'bowl',
  'pot',
  'pan',
  'box',
  'bag',
  'pack',
  'jar',
  'can',
  'carton',
  'loaf',
  'cake',
  'pie',
  'pizza',
  'steak',
  'chicken',
  'fish',
  'apple',
  'orange',
  'melon',
  'pound',
  'ounce',
  'gallon',
  'liter',
  'meter',
  'mile',
  'inch',
  'foot',
  'yard',
  'half',
  'quarter',
  'third',
  'percent',
  'number',
  'integer',
  'set',
  'pair',
  'dozen',
  'hundred',
  'thousand',
  'million',
  'lot',
  'bunch',
  'ton',
  'pile',
  'stack',
  'row',
  'line',
  'page',
  'chapter',
  'book',
  'story',
  'song',
  'album',
  'movie',
  'season',
  'series',
  'milk',
  'wheat',
  'grain',
  'body',
  'other',
  'another',
])
const SIMILE_VERB = /^(?:feel|look|sound|seem|taste|smell|act|behave)$/u
const TYPED_PREFIX = /^[NV]:/u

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

/**
 * Yield disposable `-ly` modifiers in quotes (used by survivor review and speech-tic budgeting).
 * @param {Lane} lane
 * @param {string} text
 * @returns {Generator<Use>}
 */
function* modifiers(lane, text) {
  for (const [start, end] of lane.quotes) {
    const body = lane.masked.slice(start, end)
    let name
    for (const found of body.matchAll(MODIFIER)) {
      const from = start + (found.index ?? 0)
      const to = from + found[0].length
      if (blocked(lane, from, to)) continue
      name ??= speaker(lane, text, start, end)
      yield {
        kind: 'modifier',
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
 * Yield syntactic intensifier (`a whole <NP>`) and parenthetical hedge (`, like,`) candidates.
 * @param {Lane} lane
 * @param {string} text
 * @returns {Generator<Use>}
 */
function* intensifierUses(lane, text) {
  for (const [start, end] of lane.quotes) {
    const body = lane.masked.slice(start, end)
    let name
    for (const found of body.matchAll(A_WHOLE)) {
      const wholeAt = (found.index ?? 0) + found[0].length - found[1].length
      const from = start + wholeAt
      const to = from + found[1].length
      if (blocked(lane, start + (found.index ?? 0), to)) continue
      name ??= speaker(lane, text, start, end)
      yield {
        kind: 'whole',
        name,
        word: 'a whole',
        start: from,
        end: to,
        line: body,
        offset: start,
      }
    }
    for (const found of body.matchAll(LIKE_HEDGE)) {
      const from = start + (found.index ?? 0)
      const to = from + found[0].length
      if (blocked(lane, from, to)) continue
      name ??= speaker(lane, text, start, end)
      yield {
        kind: 'hedge',
        name,
        word: ', like,',
        start: from,
        end: to,
        line: body,
        offset: start,
      }
    }
  }
}

/**
 * Yield every speech-tic candidate across quotes (modifiers + syntactic intensifiers/hedges).
 * @param {Lane} lane
 * @param {string} text
 * @returns {Generator<Use>}
 */
function* allUses(lane, text) {
  yield* modifiers(lane, text)
  yield* intensifierUses(lane, text)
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
  const all = [...allUses(lane, text)].filter(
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
 * Select the rolling 10-reply prior window and its offset relative to the 5-reply `priors` array.
 * @param {string[]} priors
 * @param {Settings} settings
 * @returns {{ window: readonly string[], recentBase: number }}
 */
function rollingWindow(priors, settings) {
  const source =
    settings.extendedPriors && settings.extendedPriors.length > priors.length
      ? settings.extendedPriors
      : priors
  const window = source.slice(-ROLLING_WINDOW)
  return { window, recentBase: Math.max(0, window.length - priors.length) }
}

/**
 * A reply contributes one vote per speaker and modifier, even across separate quotes.
 * An untagged current key accepts prior uses of the word under any attribution,
 * and an untagged prior use votes for every current key of that word.
 * @param {Map<string, Use[]>} uses
 * @param {readonly string[]} window
 * @param {Settings} settings
 */
function priorVotes(uses, window, settings) {
  /** @type {Map<string, number[]>} */
  const votes = new Map()
  const keysByWord = keysByWordFor(uses)
  for (let at = 0; at < window.length; at++) {
    const text = window[at]
    const lane = parseMarkup(text, { opaqueTags: settings.opaqueTags }).lane(LANES.scorch)
    for (const use of allUses(lane, text)) {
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
 * @param {UseKind} kind
 * @param {Settings} settings
 * @returns {boolean}
 */
function usedByUser(word, kind, settings) {
  const exclusions = settings.ticExclusions ?? []
  if (exclusions.length === 0) return false
  if (kind === 'hedge') return exclusions.some((text) => USER_LIKE_HEDGE.test(text))
  const target = kind === 'whole' ? 'whole' : word
  const pattern = new RegExp(`\\b${target}\\b`, 'iu')
  return exclusions.some((text) => pattern.test(text))
}

/**
 * Exhaust allowance when a speaker uses the filler in >=4 of the last 5 replies
 * or >=5 of the last 10 replies, eliminating the 5-reply sawtooth leak.
 * @param {number[]} history
 * @param {number} windowLen
 * @param {string} word
 * @param {UseKind} kind
 * @param {Settings} settings
 */
function firstCutIndex(history, windowLen, word, kind, settings) {
  const recentStart = Math.max(0, windowLen - PRIOR_WINDOW)
  const recentCount = history.filter((at) => at >= recentStart).length
  const exhausted =
    (recentCount >= 4 || history.length >= 5) && word !== '' && !usedByUser(word, kind, settings)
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
 * Bare lowercase lemma without typed `N:`/`V:` prefix.
 * @param {ScorchPiece} piece
 * @returns {string}
 */
function bareLemma(piece) {
  return (piece.lemma ? piece.lemma.replace(TYPED_PREFIX, '') : piece.text).toLowerCase()
}

/**
 * Whether `next` (or `next + head` for `ADJ + NOUN`) forms a non-literal countable noun phrase.
 * @param {ScorchPiece[]} tagged
 * @param {number} index
 * @param {number} sentenceEnd
 * @returns {boolean}
 */
function validWholeHead(tagged, index, sentenceEnd) {
  const next = tagged[index + 1]
  if (!next || next.start >= sentenceEnd) return false
  if (VOWEL_START.test(next.text) || LITERAL_WHOLE_NOUN.has(bareLemma(next))) return false
  if (isNoun(next) && !isPronoun(next)) return true
  if (!isAdjective(next)) return false
  const head = tagged[index + 2]
  if (!head || head.start >= sentenceEnd || LITERAL_WHOLE_NOUN.has(bareLemma(head))) return false
  return isNoun(head) && !isPronoun(head)
}

/**
 * Pre-nominal intensifier `a whole <NP>` (`a whole doctor`, `a whole chore list`),
 * protecting literal durations, measurements, divisible quantities, and vowel-initial nouns.
 * @param {Use} use
 * @param {ScorchPiece[]} tagged
 * @param {Lane} lane
 * @returns {boolean}
 */
function disposableWhole({ start, end, line, offset }, tagged, lane) {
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
  if (CONTRAST.test(clause) || LEAD_CONTRAST.test(continuation)) return false
  if (WHOLE_BEFORE_CONTRAST.test(before)) return false
  const index = tagged.findIndex((piece) => piece.start === start)
  const prev = tagged[index - 1]
  const next = tagged[index + 1]
  if (index < 1 || !prev || !next || !isDeterminer(prev) || prev.text.toLowerCase() !== 'a')
    return false
  if (blocked(lane, prev.start, next.end)) return false
  return validWholeHead(tagged, index, offset + sentence.end)
}

/**
 * Parenthetical `, like,` hedge. Drops both commas after a verb/aux/conjunction/preposition
 * and keeps one comma after a nominal/modifier so appositives remain clean.
 * @param {Use} use
 * @param {ScorchPiece[]} tagged
 * @param {Lane} lane
 * @returns {[number, number] | null}
 */
function hedgeSpan({ start, end, line, offset }, tagged, lane) {
  const sentence = sentences(line).find(
    (part) => part.start <= start - offset && start - offset < part.end,
  )
  if (!sentence) return null
  const slice = line.slice(sentence.start, sentence.end)
  if (CONTRAST.test(slice)) return null
  const index = tagged.findIndex(
    (piece) => piece.start >= start && piece.end <= end && piece.text.toLowerCase() === 'like',
  )
  const prev = tagged[index - 1]
  const next = tagged[index + 1]
  if (index < 1 || !prev || !next) return null
  if (prev.start < offset + sentence.start || next.start >= offset + sentence.end) return null
  if (blocked(lane, prev.start, next.end)) return null
  if (SIMILE_VERB.test(bareLemma(prev))) return null
  const dropBoth =
    isVerb(prev) ||
    isConjunction(tagged, index - 1) ||
    isPreposition(tagged, index - 1) ||
    isDeterminer(prev) ||
    isPronoun(prev)
  return dropBoth ? [start, end] : [start, end - 1]
}

/**
 * Build a validated trim match for one speech-tic use, or null when protected.
 * @param {Use} use
 * @param {ScorchPiece[]} tagged
 * @param {Lane} lane
 * @returns {Match | null}
 */
function hitForUse(use, tagged, lane) {
  if (use.kind === 'modifier') {
    if (!disposable(use, tagged, lane)) return null
    return matcherHit(use.start, use.end, 'word', undefined, lane.masked.slice(use.start, use.end))
  }
  if (use.kind === 'whole') {
    if (!disposableWhole(use, tagged, lane)) return null
    return matcherHit(use.start, use.end, 'word', undefined, 'whole')
  }
  const span = hedgeSpan(use, tagged, lane)
  return span ? tropeHit(span[0], span[1], 'speech-hedge') : null
}

/**
 * Map a rolling-window vote history back to the 5-reply `priors` index when present.
 * @param {number[]} history
 * @param {number} recentBase
 * @returns {number | undefined}
 */
function repeatOrigin(history, recentBase) {
  const inRecent = history.find((at) => at >= recentBase)
  return inRecent !== undefined ? inRecent - recentBase : undefined
}

/**
 * Apply the per-speaker rolling budget for one group of speech-tic uses.
 * @param {Match[]} kept
 * @param {Lane} lane
 * @param {Settings} settings
 * @param {ReadonlySet<string>} ignored
 * @param {ReadonlySet<string>} authoredPatterns
 * @param {ScorchPiece[]} tagged
 * @param {Use[]} group
 * @param {number[]} history
 * @param {number} windowLen
 * @param {number} recentBase
 */
function trimUseGroup(
  kept,
  lane,
  settings,
  ignored,
  authoredPatterns,
  tagged,
  group,
  history,
  windowLen,
  recentBase,
) {
  const [first] = group
  if (!first) return
  const origin = repeatOrigin(history, recentBase)
  const startAt = firstCutIndex(history, windowLen, first.word, first.kind, settings)
  for (let i = startAt; i < group.length; i++) {
    const hit = hitForUse(group[i], tagged, lane)
    if (!hit) continue
    trimHit(kept, lane, ignored, authoredPatterns, {
      ...hit,
      pack: 'quips',
      tier: 'repeat',
      ...(origin !== undefined ? { repeatFrom: origin } : {}),
    })
  }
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
    for (const hit of abandonedPrefixes(lane, tagged))
      trimHit(kept, lane, ignored, authoredPatterns, {
        ...hit,
        pack: 'melodrama',
        tier: 'first',
      })
  const { window, recentBase } = rollingWindow(priors, settings)
  if (!settings.packQuips || window.length < 2) return
  const uses = currentUses(lane, text, kept)
  for (const [key, history] of priorVotes(uses, window, settings)) {
    if (history.length < 2) continue
    trimUseGroup(
      kept,
      lane,
      settings,
      ignored,
      authoredPatterns,
      tagged,
      uses.get(key) ?? [],
      history,
      window.length,
      recentBase,
    )
  }
}

export { disposable, modifiers }
