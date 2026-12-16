// @ts-strict

// Clause-level speech-act chaining for mock-authority legal rhetoric and counting
// echoes inside dialogue quotes.

/** @typedef {import('../core/types.js').Lane} Lane */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {'declare' | 'disclaim' | 'legit' | 'author' | 'enforce' | 'close'} Act */
/** @typedef {{ start: number, end: number, leadStart: number, leadSep: string, paraBreak: boolean, text: string, acts: Act[] }} Clause */

import { COUNT_NUM } from '../lists/list-counting.js'
import { matchIgnored, tropeHit } from './cut-scorch-matchers.js'

const ATTACHED = /^[,;—–]/u
const CONTINUATION = /^[,;—–][ \t]+(?:but|and|or|then)\b/iu
const CLAUSE_SEP = /(?:[.!?…]+(?:[ \t]*\n+[ \t]*|[ \t]+)|[ \t]*[,;—–][ \t]*|[ \t]*\n+[ \t]*)/gu
const WORD_SPLIT = /\s+/u
const LEAD_QUOTE = /^["“«]+/u
const TRAIL_QUOTE = /["”»]+$/u
const TRAIL_PUNCT = /[.!?…]+$/u
const NEXT_PUNCT = /^[.!?…]+/u
const TRAIL_SO = /^,?[ \t]*so(?=\.{3}|…)/iu
const INSTRUCTION_GUARD =
  /\b(?:if|unless|when|before|after|must|have to|need to|ask me|call me|don['‘’]t (?:touch|film|record|share|post))\b/iu

const IS = `(?:that|this|it)(?:['‘’]s| is)`
const CANON_MOD = '(?!(?:not|never|no|barely|hardly|my|your|his|her|their|our|its) )[a-z]+ '
const AUTHORITY_NOUN =
  '(?:rule|law|canon|format|policy|statute|decree|protocol|order of operations)'
const DECLARE_RE = new RegExp(
  `^(?:${IS} (?:(?:the|a) (?:new )?${AUTHORITY_NOUN}|(?:the )?(?:${CANON_MOD})?(?:just )?canon|official(?: (?:policy|law|rule))?)(?: (?:forever )?now)?|new (?:rule|canon|law|policy))$`,
  'iu',
)
const FUSED_DECLARE_AUTHOR_RE = new RegExp(
  `^${IS} (?:the|a) (?:new )?${AUTHORITY_NOUN} i (?:just )?(?:invented|made(?: up)?|wrote|decided)(?: just now| in the car| today| tonight)?$`,
  'iu',
)
const DISCLAIM_RE =
  /^i (?:(?:literally|honestly|genuinely) )?(?:don['‘’]t|do not) make (?:the )?(?:rules?|laws?|format|policy)$/iu
const LEGIT_RE = new RegExp(
  `^(?:(?:${IS} )?(?:(?:legally )?binding|locked(?: in(?: (?:in )?all (?:fifty|50) states)?)?|settled law|on the books)|effective immediately|(?:which means )?(?:the|your) (?:[a-z]+ ){1,3}is legally void)$`,
  'iu',
)
const AUTHOR_RE =
  /^i (?:just decided|said so|(?:just )?(?:(?:made|invented|wrote) (?:it|that|this|the rules?|the laws?)(?: up| a (?:rule|law))?))(?: just now| in the car| today| tonight)?$/iu
const ENFORCE_RE =
  /^i (?:just (?:enforce|witness|follow|report|observe) (?:them|it|this|that)|(?:do |actually )?make (?:the )?(?:rules?|laws?|format|policy))$/iu
const CLOSE_RE = new RegExp(
  `^(?:no appeals?|no exceptions?|end of discussion|case closed|${IS} live)$`,
  'iu',
)

const JOIN = String.raw`(?:[.!?…]+[ \t]+|[ \t]*[,;—–][ \t]*)`
const START = String.raw`(?:^|(?<=[.!?…"“«\n])[ \t]*|[,;—–][ \t]*)`
const END = String.raw`(?=[.!?…"”»]|[,;—–][ \t]+(?:but|and|or|then)\b|$)`
const COUNTED = `(?:twice|thrice|${COUNT_NUM} times)${JOIN}i counted`
const ECHO = `(${COUNT_NUM}) (?:stops?|days?|weeks?|hours?|minutes?|rounds?|steps?) in${JOIN}\\1`
const VERDICT = `(?:i counted|for the record|${IS} the (?:program|system|plan) working)`
const COUNTING = new RegExp(`${START}(?:${COUNTED}|${ECHO})(?:${JOIN}${VERDICT})*${END}`, 'giu')
const SURVIVING_COUNT = new RegExp(
  String.raw`\b(?:${COUNTED}|${ECHO})(?:${JOIN}${VERDICT})*\b[.!?…]*`,
  'giu',
)

const STARTERS = new Set(/** @type {Act[]} */ (['declare', 'disclaim', 'legit']))
const FOLLOWERS = new Set(
  /** @type {Act[]} */ (['author', 'legit', 'disclaim', 'enforce', 'close']),
)

/**
 * Classify one clause into zero, one, or two (fused relative) mock-authority speech acts.
 * @param {string} raw
 * @returns {Act[]}
 */
function classifyClause(raw) {
  const clean = raw.replace(TRAIL_PUNCT, '').trim()
  if (!clean || clean.split(WORD_SPLIT).length > 14) return []
  if (INSTRUCTION_GUARD.test(clean)) return []
  if (FUSED_DECLARE_AUTHOR_RE.test(clean)) return ['declare', 'author']
  if (DECLARE_RE.test(clean)) return ['declare']
  if (DISCLAIM_RE.test(clean)) return ['disclaim']
  if (LEGIT_RE.test(clean)) return ['legit']
  if (AUTHOR_RE.test(clean)) return ['author']
  if (ENFORCE_RE.test(clean)) return ['enforce']
  if (CLOSE_RE.test(clean)) return ['close']
  return []
}

/**
 * Split a quote slice into separator-aware clauses carrying exact offsets and speech-act tags.
 * @param {string} body
 * @returns {Clause[]}
 */
function splitClauses(body) {
  /** @type {Clause[]} */
  const clauses = []
  const openSkip = LEAD_QUOTE.exec(body)?.[0].length ?? 0
  const closeSkip = TRAIL_QUOTE.exec(body)?.[0].length ?? 0
  const innerEnd = Math.max(openSkip, body.length - closeSkip)
  let cursor = openSkip
  let leadStart = openSkip
  let leadSep = ''
  /** @param {number} end @param {string} sep @param {number} sepStart */
  const push = (end, sep, sepStart) => {
    const raw = body.slice(cursor, end)
    const leadWs = raw.length - raw.trimStart().length
    const trimmed = raw.trim().replace(TRAIL_PUNCT, '').trimEnd()
    if (trimmed) {
      const start = cursor + leadWs
      const clauseEnd = start + trimmed.length
      clauses.push({
        start,
        end: clauseEnd,
        leadStart,
        leadSep,
        paraBreak: leadSep.includes('\n'),
        text: trimmed,
        acts: classifyClause(trimmed),
      })
    }
    leadStart = sepStart
    leadSep = sep
  }
  for (const found of body.slice(openSkip, innerEnd).matchAll(CLAUSE_SEP)) {
    const sepStart = openSkip + (found.index ?? 0)
    push(sepStart, found[0], sepStart)
    cursor = sepStart + found[0].length
  }
  if (cursor < innerEnd) push(innerEnd, '', innerEnd)
  return clauses
}

/**
 * Extend a mock-authority cluster starting at `clauses[i]` while adjacent clauses remain rhetorical.
 * @param {Clause[]} clauses
 * @param {number} startAt
 * @returns {{ last: number, actCount: number }}
 */
function extendCluster(clauses, startAt) {
  let actCount = clauses[startAt].acts.length
  let last = startAt
  for (let j = startAt + 1; j < clauses.length; j++) {
    const next = clauses[j]
    if (next.paraBreak || next.acts.length === 0) break
    if (!next.acts.some((act) => FOLLOWERS.has(act))) break
    actCount += next.acts.length
    last = j
  }
  return { last, actCount }
}

/**
 * Emit surviving authority declarations/clusters and counting sequences for survivor review.
 * @param {string} body
 */
function* survivingRhetoric(body) {
  const clauses = splitClauses(body)
  for (let i = 0; i < clauses.length; i++) {
    const first = clauses[i]
    if (first.acts.length === 0 || !STARTERS.has(first.acts[0])) continue
    const { last } = extendCluster(clauses, i)
    const { end } = clauses[last]
    const trail = NEXT_PUNCT.exec(body.slice(end))?.[0] ?? ''
    yield { family: 'Invented authority', excerpt: body.slice(first.start, end + trail.length) }
    i = last
  }
  for (const match of body.matchAll(SURVIVING_COUNT))
    yield { family: 'Counting', excerpt: match[0] }
}

/**
 * Add one legal or counting chain match, preserving final punctuation on comma-led trims
 * and skipping head cuts that would strand a non-continuation clause.
 * @param {Match[]} kept
 * @param {Lane} lane
 * @param {number} start
 * @param {number} end
 * @param {string} pack
 * @param {ReadonlySet<string>} ignored
 * @param {ReadonlySet<string>} authoredPatterns
 */
function addSpan(kept, lane, start, end, pack, ignored, authoredPatterns) {
  const surface = lane.masked.slice(start, end)
  if (!surface || lane.skipRanges.some(([a, b]) => a < end && start < b)) return
  const attached = ATTACHED.test(surface)
  if (
    !attached &&
    ATTACHED.test(lane.masked[end] ?? '') &&
    !CONTINUATION.test(lane.masked.slice(end))
  )
    return
  const hit = tropeHit(start, end, pack === 'counting' ? 'rhetoric-counting' : 'rhetoric-legal')
  if (matchIgnored(hit, surface, ignored, authoredPatterns, { text: lane.masked })) return
  hit.pack = pack
  hit.tier = 'first'
  if (attached) hit.safeTrim = true
  kept.push(hit)
}

/**
 * Find legal speech-act chains (>=2 acts) within one quote body.
 * @param {Match[]} kept
 * @param {Lane} lane
 * @param {number} from
 * @param {string} body
 * @param {ReadonlySet<string>} ignored
 * @param {ReadonlySet<string>} authoredPatterns
 */
function addLegalChains(kept, lane, from, body, ignored, authoredPatterns) {
  const clauses = splitClauses(body)
  for (let i = 0; i < clauses.length; i++) {
    const first = clauses[i]
    if (first.acts.length === 0 || !STARTERS.has(first.acts[0])) continue
    const { last, actCount } = extendCluster(clauses, i)
    if (actCount < 2) continue
    const attached = i > 0 && !first.paraBreak && ATTACHED.test(first.leadSep.trimStart())
    const spanStart = attached
      ? from + first.leadStart + (first.leadSep.length - first.leadSep.trimStart().length)
      : from + first.start
    let spanEnd = from + clauses[last].end
    const soMatch = TRAIL_SO.exec(body.slice(clauses[last].end))
    if (soMatch) spanEnd += soMatch[0].length
    addSpan(kept, lane, spanStart, spanEnd, 'legal', ignored, authoredPatterns)
    i = last
  }
}

/**
 * @param {Match[]} kept
 * @param {Lane} lane
 * @param {Settings} settings
 * @param {string[]} _priors
 * @param {ReadonlySet<string>} ignored
 * @param {ReadonlySet<string>} authoredPatterns
 */
export function addRhetoric(kept, lane, settings, _priors, ignored, authoredPatterns) {
  if (!settings.packLegal && !settings.packCounting) return
  for (const [from, to] of lane.quotes) {
    const body = lane.masked.slice(from, to)
    if (settings.packLegal) addLegalChains(kept, lane, from, body, ignored, authoredPatterns)
    if (settings.packCounting) {
      for (const chain of body.matchAll(COUNTING)) {
        const surface = chain[0].trimStart()
        const end = from + (chain.index ?? 0) + chain[0].length
        addSpan(kept, lane, end - surface.length, end, 'counting', ignored, authoredPatterns)
      }
    }
  }
}

export { survivingRhetoric }
