// @ts-strict

/** @typedef {import('../core/types.js').Lane} Lane */
/** @typedef {import('../core/types.js').Match} Match */

import { COUNT_NUM } from '../lists/list-counting.js'
import { matchIgnored, tropeHit } from './cut-scorch-matchers.js'

const ATTACHED = /^[,;—–]/u
const CONTINUATION = /^[,;—–][ \t]+(?:but|and|or|then)\b/iu
const CANON_MODIFIER = '(?!(?:not|never|no|barely|hardly|my|your|his|her|their|our|its) )[a-z]+ '
const IS = `(?:that|this|it)(?:['‘’]s| is)`
const DECLARATION = `(?:${IS} (?:(?:the|a) (?:new )?(?:rule|law)|(?:the )?(?:${CANON_MODIFIER})?(?:just )?canon|official)(?: (?:forever )?now)?|new (?:rule|canon))`
const AUTHORITY = `i (?:just decided|said so|(?:just )?(?:made (?:it|that|this)(?: up| a (?:rule|law))?|invented (?:it|that|this))(?: just now| in the car| today| tonight)?)`
const LEGITIMACY = `(?:(?:${IS} )?(?:(?:legally )?binding|locked in(?: (?:in )?all (?:fifty|50) states)?)|effective immediately|(?:which means )?(?:the|your) (?:[a-z]+ ){1,3}is legally void)`
const DISCLAIMER = `i (?:literally )?(?:don['‘’]t|do not) make the (?:rules|format)`
const ENFORCEMENT = `i (?:just (?:enforce|witness|follow|report|observe) (?:them|it|this|that)|(?:do |actually )?make the rules)`
const CLOSURE = `(?:no appeals?|no exceptions|end of discussion|${IS} live)`
const JOIN = String.raw`(?:[.!?…]+[ \t]+|[ \t]*[,;—–][ \t]*)`
const START = String.raw`(?:^|(?<=[.!?…"“«\n])[ \t]*|[,;—–][ \t]*)`
const END = String.raw`(?=[.!?…"”»]|[,;—–][ \t]+(?:but|and|or|then)\b|$)`
const FOLLOW = `(?:${AUTHORITY}|${LEGITIMACY}|${DISCLAIMER}|${ENFORCEMENT}|${CLOSURE})`
const LEGAL = new RegExp(
  `${START}(?:${DECLARATION}|${DISCLAIMER}|${LEGITIMACY})${JOIN}${FOLLOW}(?:${JOIN}${FOLLOW})*(?:,? so(?=\\.{3}|…))?${END}`,
  'giu',
)
const COUNTED = `(?:twice|thrice|${COUNT_NUM} times)${JOIN}i counted`
const ECHO = `(${COUNT_NUM}) (?:stops?|days?|weeks?|hours?|minutes?|rounds?|steps?) in${JOIN}\\1`
const VERDICT = `(?:i counted|for the record|${IS} the (?:program|system|plan) working)`
const COUNTING = new RegExp(`${START}(?:${COUNTED}|${ECHO})(?:${JOIN}${VERDICT})*${END}`, 'giu')

const SURVIVING_AUTHORITY = new RegExp(
  String.raw`\b(?:${DECLARATION}|${DISCLAIMER}|${LEGITIMACY})(?:${JOIN}${FOLLOW})*\b[.!?…]*`,
  'giu',
)
const SURVIVING_COUNT = new RegExp(
  String.raw`\b(?:${COUNTED}|${ECHO})(?:${JOIN}${VERDICT})*\b[.!?…]*`,
  'giu',
)

/**
 * A surviving declaration or disclaimer can stand alone after a partial cut.
 * @param {string} body
 */
function* survivingRhetoric(body) {
  for (const match of body.matchAll(SURVIVING_AUTHORITY))
    yield { family: 'Invented authority', excerpt: match[0] }
  for (const match of body.matchAll(SURVIVING_COUNT))
    yield { family: 'Counting', excerpt: match[0] }
}

/**
 * A comma-led chain leaves its final punctuation on the surviving clause.
 * Whole sentences still use the normal quote and anti-empty guards.
 * @param {Match[]} kept
 * @param {Lane} lane
 * @param {number} from
 * @param {RegExpMatchArray} chain
 * @param {string} pack
 * @param {ReadonlySet<string>} ignored
 * @param {ReadonlySet<string>} authoredPatterns
 */
function addChain(kept, lane, from, chain, pack, ignored, authoredPatterns) {
  const surface = chain[0].trimStart()
  const end = from + (chain.index ?? 0) + chain[0].length
  const start = end - surface.length
  if (lane.skipRanges.some(([a, b]) => a < end && start < b)) return
  const attached = ATTACHED.test(surface)
  if (!attached && ATTACHED.test(lane.masked[end]) && !CONTINUATION.test(lane.masked.slice(end)))
    return
  const hit = tropeHit(start, end, pack === 'counting' ? 'rhetoric-counting' : 'rhetoric-legal')
  if (matchIgnored(hit, surface, ignored, authoredPatterns, { text: lane.masked })) return
  hit.pack = pack
  hit.tier = 'first'
  if (attached) hit.safeTrim = true
  kept.push(hit)
}

/**
 * @param {Match[]} kept
 * @param {Lane} lane
 * @param {import('../core/types.js').Settings} settings
 * @param {string[]} _priors
 * @param {ReadonlySet<string>} ignored
 * @param {ReadonlySet<string>} authoredPatterns
 */
export function addRhetoric(kept, lane, settings, _priors, ignored, authoredPatterns) {
  if (!settings.packLegal && !settings.packCounting) return
  for (const [from, to] of lane.quotes) {
    const body = lane.masked.slice(from, to)
    if (settings.packLegal)
      for (const chain of body.matchAll(LEGAL))
        addChain(kept, lane, from, chain, 'legal', ignored, authoredPatterns)
    if (settings.packCounting)
      for (const chain of body.matchAll(COUNTING))
        addChain(kept, lane, from, chain, 'counting', ignored, authoredPatterns)
  }
}

export { survivingRhetoric }
