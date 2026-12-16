// @ts-strict

// POS-driven dialogue stutter and abandoned-prefix detector.
// Detects syntactically incomplete short segments restarted by a longer
// continuation (including across a vocalization bridge or interrupted dash),
// without a hardcoded English opener wordlist.

/** @typedef {import('../core/types.js').Lane} Lane */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').ScorchPiece} ScorchPiece */
/** @typedef {{ start: number, punctStart: number, punctEnd: number, punct: string, tokens: ScorchPiece[] }} Segment */

import { isAdjective, isDeterminer, isPronoun, isVerb, uposOf } from '../scorch/pos-tags.js'
import { tropeHit } from './cut-scorch-matchers.js'

const DELIM = /(?:\.{2,3}|…|\.|[—–]|[!?]+|\n)/gu
const HARD_BREAK = /[!?]|\n/u
const DASH = /^[—–]$/u
const UPPER_START = /^[\p{Lu}]/u
const COMMA_GAP = /^,[ \t]+$/u
const CLAUSE_GAP = /[,;:]$/u
const VOCATIVE_LEAD = /^[\p{L}'’-]+,[ \t]+/u
const VOCALIZATION = /^(?:[hmnau]+[gh]*|[aeiou]*h+|[mn]{2,}|n+g+h+|uh+|um+|ah+|oh+|mm+|hh+)$/iu
const AUX_CONTRACTION =
  /^(?:i['’](?:m|ve|ll|d)|(?:you|we|they)['’](?:re|ve|ll|d)|(?:he|she|it|that|there|this|what|who)['’](?:s|ll|d)|(?:can|won|don|doesn|didn|isn|aren|wasn|weren|haven|hasn|hadn|couldn|wouldn|shouldn)['’]t)(?:\b|$)/iu
const ALWAYS_OPEN_PRON = /^(?:i|we|they|he|she|my|your|his|her|its|our|their)$/iu
const BARE_OPEN_PRON = /^(?:you|it|this|that)$/iu
const OPEN_POS = new Set(['DET', 'ADP', 'AUX', 'SCONJ', 'CCONJ', 'PART', 'ADV'])
const RESTART_WORD = /[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)?/gu
const FILLER_MODIFIER =
  /\b(?:literally|actually|obviously|technically|genuinely|honestly|basically|seriously|officially|objectively|apparently)\b/giu

/**
 * @param {Lane} lane
 * @param {number} start
 * @param {number} end
 * @returns {boolean}
 */
function blocked(lane, start, end) {
  return [lane.tokenRanges, lane.guarded, lane.opaqueRanges, lane.statuses, lane.labels].some(
    (ranges) => ranges.some(([a, b]) => a < end && start < b),
  )
}

/**
 * Normalize a slice into comparable words, stripping disposable speech modifiers.
 * @param {string} text
 * @returns {string[]}
 */
function restartWords(text) {
  const cleaned = text.toLowerCase().replaceAll('’', "'").replace(FILLER_MODIFIER, ' ')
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
 * Whether `next` restarts `first` and continues past it.
 * @param {string[]} first
 * @param {string[]} next
 * @param {boolean} isDash
 * @returns {boolean}
 */
function repeatsStart(first, next, isDash) {
  if (startsWithWords(first, next)) return true
  if (
    isDash &&
    first.length >= 2 &&
    next.length >= first.length &&
    first.slice(0, -1).every((word, at) => next[at] === word) &&
    next[first.length - 1].startsWith(first[first.length - 1])
  )
    return true
  if (first.length < 2) return false
  if (first[0] !== "that's" && first[0] !== "it's") return false
  return startsWithWords(first.slice(1), next)
}

/**
 * @param {ScorchPiece} token
 * @returns {boolean}
 */
function isAuxOrSconj(token) {
  const pos = uposOf(token)
  return pos === 'AUX' || pos === 'SCONJ' || AUX_CONTRACTION.test(token.text)
}

/**
 * Whether the final token leaves an unfinished syntactic constituent.
 * @param {ScorchPiece[]} tokens
 * @returns {boolean}
 */
function isOpenEnd(tokens) {
  const last = tokens.at(-1)
  if (!last) return false
  const pos = uposOf(last)
  if (OPEN_POS.has(pos) || AUX_CONTRACTION.test(last.text)) return true
  if (isPronoun(last)) {
    if (ALWAYS_OPEN_PRON.test(last.text)) return true
    if (BARE_OPEN_PRON.test(last.text)) {
      const prev = tokens.length >= 2 ? tokens[tokens.length - 2] : undefined
      return !prev || !isVerb(prev)
    }
  }
  if (isAdjective(last) && tokens.length >= 2) {
    const prev = tokens[tokens.length - 2]
    return isDeterminer(prev) || (isPronoun(prev) && ALWAYS_OPEN_PRON.test(prev.text))
  }
  return false
}

/**
 * Complete lexical clauses (`I ran.`) and interjections (`No.`) stay protected;
 * open constituents, auxiliary/subordinator fragments and dash interruptions qualify.
 * @param {ScorchPiece[]} tokens
 * @param {boolean} isDash
 * @param {string} slice
 * @returns {boolean}
 */
function isIncompletePrefix(tokens, isDash, slice) {
  if (tokens.length === 0) return false
  if (isDash || isOpenEnd(tokens) || AUX_CONTRACTION.test(slice)) return true
  return isAuxOrSconj(tokens[0]) || (tokens.length >= 2 && isAuxOrSconj(tokens[1]))
}

/**
 * Whether a 1-token segment is a short non-lexical vocalization/gasp bridge (`Hhh.`, `Aahh.`).
 * @param {Segment} seg
 * @returns {boolean}
 */
function isVocalBridge(seg) {
  if (HARD_BREAK.test(seg.punct) || seg.tokens.length !== 1) return false
  const [token] = seg.tokens
  return uposOf(token) === 'INTJ' || VOCALIZATION.test(token.text)
}

/**
 * Split a quote slice into delimiter-bounded segments carrying their POS tokens.
 * @param {string} masked
 * @param {number} from
 * @param {number} to
 * @param {ScorchPiece[]} quoteTokens
 * @returns {Segment[]}
 */
function quoteSegments(masked, from, to, quoteTokens) {
  /** @type {Segment[]} */
  const segments = []
  const body = masked.slice(from, to)
  let cursor = from
  let tokAt = 0
  /** @param {number} end @param {number} punctEnd @param {string} punct */
  const push = (end, punctEnd, punct) => {
    while (tokAt < quoteTokens.length && quoteTokens[tokAt].start < cursor) tokAt++
    const first = tokAt
    while (tokAt < quoteTokens.length && quoteTokens[tokAt].end <= end) tokAt++
    const tokens = quoteTokens.slice(first, tokAt)
    if (tokens.length > 0) {
      segments.push({
        start: tokens[0].start,
        punctStart: end,
        punctEnd,
        punct,
        tokens,
      })
    }
    cursor = punctEnd
  }
  for (const found of body.matchAll(DELIM)) {
    const end = from + (found.index ?? 0)
    push(end, end + found[0].length, found[0])
  }
  if (cursor < to) push(to, to, '')
  return segments
}

/**
 * Candidate continuation words, optionally skipping a single leading vocative (`Pookie, ...`).
 * @param {string} text
 * @returns {string[][]}
 */
function continuationWordSets(text) {
  const base = restartWords(text)
  const sets = base.length > 0 ? [base] : []
  const voc = VOCATIVE_LEAD.exec(text)
  if (voc) {
    const stripped = restartWords(text.slice(voc[0].length))
    if (stripped.length > 0) sets.push(stripped)
  }
  return sets
}

/**
 * Check one suffix candidate starting at token index `at` inside `seg`.
 * @param {Lane} lane
 * @param {Segment} seg
 * @param {Segment} nextSeg
 * @param {string} nextText
 * @param {string[][]} nextSets
 * @param {number} at
 * @param {boolean} isDash
 * @param {boolean} bridged
 * @returns {Match | null}
 */
function matchCandidateAt(lane, seg, nextSeg, nextText, nextSets, at, isDash, bridged) {
  const fragTokens = seg.tokens.slice(at)
  const fragStart = fragTokens[0].start
  const fragSlice = lane.masked.slice(fragStart, seg.punctStart)
  const prevEnd = at > 0 ? seg.tokens[at - 1].end : seg.start
  const gap = at > 0 ? lane.masked.slice(prevEnd, fragStart) : ''
  const clauseStart = at === 0 || CLAUSE_GAP.test(gap.trimEnd())
  const open = clauseStart
    ? isIncompletePrefix(fragTokens, isDash, fragSlice)
    : !bridged && !isDash && fragTokens.length >= 2 && isOpenEnd(fragTokens)
  if (!open) return null
  const fragWords = restartWords(fragSlice)
  if (fragWords.length === 0 || fragWords.length > 5) return null
  const matched = nextSets.some((nextWords) =>
    clauseStart
      ? repeatsStart(fragWords, nextWords, isDash)
      : startsWithWords(fragWords, nextWords),
  )
  if (!matched) return null
  if (blocked(lane, fragStart, nextSeg.tokens[0]?.end ?? nextSeg.start)) return null
  const commaSeam =
    !bridged &&
    !isDash &&
    seg.punct === '.' &&
    at > 0 &&
    COMMA_GAP.test(gap) &&
    UPPER_START.test(nextText)
  return commaSeam
    ? tropeHit(prevEnd, seg.punctStart, 'abandoned-prefix')
    : tropeHit(fragStart, seg.punctEnd, 'abandoned-prefix')
}

/**
 * Find the earliest valid abandoned prefix within `seg` that `nextSeg` completes.
 * @param {Lane} lane
 * @param {Segment} seg
 * @param {Segment} nextSeg
 * @param {boolean} bridged
 * @returns {Match | null}
 */
function matchSegment(lane, seg, nextSeg, bridged) {
  const isDash = DASH.test(seg.punct)
  const nextText = lane.masked.slice(nextSeg.start, nextSeg.punctStart)
  const nextSets = continuationWordSets(nextText)
  if (nextSets.length === 0) return null
  const startMin = Math.max(0, seg.tokens.length - 7)
  for (let at = startMin; at < seg.tokens.length; at++) {
    const hit = matchCandidateAt(lane, seg, nextSeg, nextText, nextSets, at, isDash, bridged)
    if (hit) return hit
  }
  return null
}

/**
 * Resolve an abandoned-prefix hit for segment `i`, allowing one vocalization bridge.
 * @param {Lane} lane
 * @param {Segment[]} segments
 * @param {number} i
 * @returns {Match | null}
 */
function hitForSegment(lane, segments, i) {
  const seg = segments[i]
  if (!seg.punct || HARD_BREAK.test(seg.punct)) return null
  const direct = segments[i + 1]
  if (lane.masked.slice(seg.punctEnd, direct.start).includes('\n')) return null
  const hit = matchSegment(lane, seg, direct, false)
  if (hit) return hit
  if (i + 2 >= segments.length || !isVocalBridge(direct)) return null
  const after = segments[i + 2]
  if (lane.masked.slice(direct.punctEnd, after.start).includes('\n')) return null
  return matchSegment(lane, seg, after, true)
}

/**
 * Yield abandoned-prefix / stutter matches across every quote in `lane`.
 * @param {Lane} lane
 * @param {ScorchPiece[]} tagged
 * @returns {Generator<Match>}
 */
function* abandonedPrefixes(lane, tagged) {
  let tokCursor = 0
  for (const [from, to] of lane.quotes) {
    while (tokCursor < tagged.length && tagged[tokCursor].start < from) tokCursor++
    let endCursor = tokCursor
    while (endCursor < tagged.length && tagged[endCursor].end <= to) endCursor++
    const quoteTokens = tagged.slice(tokCursor, endCursor)
    if (quoteTokens.length < 2) continue
    const segments = quoteSegments(lane.masked, from, to, quoteTokens)
    for (let i = 0; i + 1 < segments.length; i++) {
      const hit = hitForSegment(lane, segments, i)
      if (hit) yield hit
    }
  }
}

export { abandonedPrefixes }
