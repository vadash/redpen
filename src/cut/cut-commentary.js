// @ts-strict

/** @typedef {import('../core/types.js').AnnotatedPiece} AnnotatedPiece */
/** @typedef {import('../core/types.js').Lane} Lane */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {{ start: number, end: number, key: string, tail: boolean, cluster: boolean, first: boolean }} Beat */

import { hitMatchesIgnore } from '../core/ignore-store.js'
import { LANES, parseMarkup } from '../core/markup.js'
import { overlaps, sentences } from '../core/text.js'
import { matchIgnored, tropeHit } from './cut-scorch-matchers.js'

const TERMINAL = /[.!?…*_]+$/u
const AMPLIFIER = /^a big one$/iu
const PREFIX = /\p{L}+ +\p{L}/u
const LISTED = /^(?:whether [a-z ]+ or not|before \w+ (?:can|could) stop \w+sel(?:f|ves))$/iu
const SEPARATOR = /[,;—–] *$| +$/u
const SUBJECT = '(?:she|he|they|we|i|you)'
const OBJECT = '(?:her|him|them|us|me|you)'
const VERDICT = `that(?:'s| is| was) (?:the (?:(?:actual|real|whole|biggest) )?problem|the (?:scary|scariest|worst|hardest|terrifying|funny|strange|weird|sad) part|the part ${SUBJECT} (?:can't|couldn't|won't|wouldn't|cannot) (?:admit|say out loud)|somehow worse)`
const PROBLEM = /^(?:and )?which (?:is|was) a problem$/iu
const COMMENTARY = new RegExp(
  `^(?:and )?(?:${VERDICT}|somehow,? that (?:makes|made) it (?:even )?worse|the reali[sz]ation hits? ${OBJECT} all at once|what ${SUBJECT} (?:means?|meant) (?:is|was)|something about that (?:feels?|felt) important|${SUBJECT} (?:knows?|knew) exactly what that (?:means?|meant)|the truth (?:keeps|kept) arriving ahead of ${OBJECT})$`,
  'iu',
)
const STRONG_COMMENTARY = new RegExp(`^the truth (?:keeps|kept) arriving ahead of ${OBJECT}$`, 'iu')

const ENDINGS = {
  commentary: `and ${VERDICT}`,
  know: `and ${SUBJECT} (?:knows?|knew) it(?: too)?`,
  mean: `and ${SUBJECT} (?:means?|meant) it`,
  hate: `and ${SUBJECT} (?:hates?|hated) that`,
  care: `and ${SUBJECT} (?:does|do|did)(?:n't| not) care`,
  close: "and it(?:'s| is| was) not even close",
  cost: `like it costs? ${OBJECT} something`,
  degree: `more than ${SUBJECT} should`,
  louder: `(?:which|that) (?:is|was) somehow louder than [^,;—–]+`,
}
const TAIL = new RegExp(
  `(?:[,;—–] *| +)(?:${Object.entries(ENDINGS)
    .map(([key, pattern]) => `(?<${key}>${pattern})`)
    .join('|')})$`,
  'iu',
)

/** @param {Lane} lane @param {number} start @param {number} end */
function protectedSpan(lane, start, end) {
  /** @param {import('../core/types.js').ReadonlyRange} range */
  const touches = ([a, b]) => overlaps(start, end, a, b)
  return (
    lane.guarded.some(touches) ||
    lane.quotes.some(touches) ||
    lane.chatBodies.some(touches) ||
    lane.labels.some(touches) ||
    lane.opaqueRanges.some(touches) ||
    lane.tokenRanges.some(touches)
  )
}

/** @param {string} text @param {number} start @returns {Beat | undefined} */
function ending(text, start) {
  const match = TAIL.exec(text)
  if (!match?.groups || !PREFIX.test(text.slice(0, match.index))) return
  const key = Object.keys(match.groups).find((name) => match.groups?.[name])
  if (key)
    return {
      start: start + match.index,
      end: start + text.length,
      key,
      tail: true,
      cluster: false,
      first: key === 'louder',
    }
}

/** @param {Lane} lane @param {Match[]} [kept] */
function beats(lane, kept) {
  /** @type {Beat[]} */
  const found = []
  let previousFormula = false
  let problem = false
  for (const { start, end } of sentences(lane.masked)) {
    const previous = found.at(-1)
    const adjacent =
      previousFormula && previous !== undefined && !protectedSpan(lane, previous.end, start)
    const followsProblem = adjacent && problem
    previousFormula = false
    if (protectedSpan(lane, start, end)) continue
    const text = lane.masked.slice(start, end).replace(TERMINAL, '').replaceAll('’', "'")
    problem = PROBLEM.test(text)
    if (problem || COMMENTARY.test(text) || (followsProblem && AMPLIFIER.test(text))) {
      if (adjacent) previous.cluster = true
      found.push({
        start,
        end: start + text.length,
        key: 'commentary',
        tail: false,
        cluster: adjacent,
        first: STRONG_COMMENTARY.test(text),
      })
      previousFormula = true
      continue
    }
    if (kept && kept.length > 0) protectListedTails(kept, start, text, end)
    const tail = ending(text, start)
    if (tail) found.push(tail)
  }
  return found
}

/** @param {Beat[]} current @param {string[]} priors @param {Settings} settings */
function history(current, priors, settings) {
  /** @type {Map<string, number>} */
  const evidence = new Map()
  const needed = new Set(current.map(({ key }) => key))
  for (const [at, prior] of priors.entries()) {
    if (needed.size === 0) break
    const lane = parseMarkup(prior, { opaqueTags: settings.opaqueTags }).lane(LANES.scorch)
    for (const { key } of beats(lane)) if (needed.delete(key)) evidence.set(key, at)
  }
  return evidence
}

/**
 * The pack owns the gates for these endings. Limit its already accepted
 * matches to the detachable clause so a short action cannot fall with it.
 * @param {Match[]} kept
 * @param {number} start
 * @param {string} text
 * @param {number} end
 */
function protectListedTails(kept, start, text, end) {
  for (const hit of kept) {
    if (hit.end < start + text.length || hit.end > end || hit.start <= start) continue
    if (hit.pack !== 'melodrama' || hit.source !== 'regex') continue
    if (!LISTED.test(text.slice(hit.start - start))) continue
    const prefix = text.slice(0, hit.start - start)
    const separator = SEPARATOR.exec(prefix)
    if (!separator || !PREFIX.test(prefix)) continue
    hit.start -= separator[0].length
    hit.end = Math.min(hit.end, start + text.length)
    hit.safeTrim = true
  }
}

/**
 * @param {Match} hit
 * @param {string} surface
 * @param {Lane} lane
 * @param {ReadonlySet<string>} ignored
 * @param {AnnotatedPiece[]} tagged
 * @param {ReadonlySet<string>} authoredPatterns
 */
function ignoredCommentary(hit, surface, lane, ignored, tagged, authoredPatterns) {
  if (ignored.size === 0) return false
  if (matchIgnored(hit, surface, ignored, authoredPatterns, { text: lane.masked })) return true
  return tagged.some(
    (piece) =>
      piece.start >= hit.start &&
      piece.end <= hit.end &&
      piece.lemma &&
      hitMatchesIgnore({ source: 'lemma', lemma: piece.lemma, text: piece.text }, ignored),
  )
}

/**
 * @param {Match[]} kept
 * @param {Lane} lane
 * @param {Settings} settings
 * @param {string[]} priors
 * @param {ReadonlySet<string>} ignored
 * @param {ReadonlySet<string>} authoredPatterns
 * @param {AnnotatedPiece[]} tagged
 */
export function addCommentary(kept, lane, settings, priors, ignored, authoredPatterns, tagged) {
  const current = beats(lane, kept)
  if (current.length === 0) return
  const evidence = history(current, priors, settings)
  const seen = new Set()
  for (const beat of current) {
    const { start, end, key, cluster, tail, first } = beat
    const local = cluster || seen.has(key)
    seen.add(key)
    const from = evidence.get(key)
    if (!local && from === undefined && !first) continue
    if (kept.some((other) => overlaps(start, end, other.start, other.end))) continue
    const surface = lane.masked.slice(start, end)
    const hit = tropeHit(start, end, 'commentary')
    if (ignoredCommentary(hit, surface, lane, ignored, tagged, authoredPatterns)) continue
    hit.pack = 'melodrama'
    hit.tier = first ? 'first' : 'repeat'
    if (tail) hit.safeTrim = true
    if (from !== undefined) hit.repeatFrom = from
    else if (!first) hit.repeatInReply = true
    kept.push(hit)
  }
}
