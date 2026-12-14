// @ts-strict

import { contains, overlaps } from '../core/text.js'
import { LEADING_YOU } from './pos-tropes-locative.js'

/** @typedef {import('../core/types.js').Lane} Lane */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').MatchRange} MatchRange */

const BREAK = /[\r\n"“”«»]/u
const YOU = /\byou\b/iu
const GAP = /[^ \t]/u
const END = /[.!?…]+["”»*_]*$/u
const FOCUS = /^you$/iu
const ACCUSATION =
  /^you (?:just |really )?(?:did|said|told|asked|wrote|brought|sent|left|put|called|gave|made|took|walked|came|went|showed up|stood|sat)\b(?: [\p{L}’'-]+){0,7}$/iu
const PLACE = /^(?:in|on|at|inside|outside|into) (?:my|our|the|your)(?: [\p{L}'’-]+){1,3}$/iu
const TIME =
  /^(?:at|before|after|past) (?:dawn|sunrise|sunset|dusk|noon|midday|midnight|nightfall|(?:\d{1,2}(?::\d{2})?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?: (?:o['’]clock|in the (?:morning|afternoon|evening)|at night|am|pm))?)$/iu
const PRAISE = /\bdid (?:well|right|great|good|fine|best)\b/iu
const PERSONAL = /\b(?:my|our|me|this|that)\b/iu
const CONFRONTATION = /^(?:to my face|in front of (?:me|everyone|them|us)|in public)$/iu
const EVIDENCE = /^(?:with (?:witnesses|everyone watching|people watching)|on (?:camera|record))$/iu
const PARTICIPLE = /^(?:wearing|holding|carrying|using) (?:my|our)(?: [\p{L}'’-]+){1,3}$/iu
const VERDICT =
  /^(?:and |so )?you expect me to (?:be|act|feel|stay|pretend)\b(?: [\p{L}'’-]+){1,7}$/iu

/**
 * A lane can mask intervening tags and guards with spaces. Only a
 * single speaker's unbroken text may supply the accusation.
 * @param {MatchRange} span
 * @param {Lane} [lane]
 */
function intactIndictment({ start, end }, lane) {
  if (!lane) return true
  return (
    !lane.skipRanges.some(([a, b]) => overlaps(start, end, a, b)) &&
    !lane.labels.some(([a, b]) => overlaps(start, end, a, b)) &&
    !lane.quotes.some(([a, b]) => overlaps(start, end, a, b) && !contains(start, end, a, b))
  )
}

/**
 * @param {string} first
 * @param {string} second
 * @param {string} third
 */
function reconstruction(first, second, third) {
  if (FOCUS.test(first)) return PLACE.test(second) && TIME.test(third)
  if (!ACCUSATION.test(first) || PRAISE.test(first)) return false
  if (CONFRONTATION.test(second)) return EVIDENCE.test(third)
  if (TIME.test(second)) return PARTICIPLE.test(third)
  return PLACE.test(second) && TIME.test(third) && (PERSONAL.test(first) || PERSONAL.test(second))
}

/**
 * @param {string} text
 * @param {Sentence[]} ranges
 * @param {number} at
 * @param {Lane} [lane]
 * @returns {MatchRange | null}
 */
function fragmentedIndictment(text, ranges, at, lane) {
  const first = ranges[at]
  const second = ranges[at + 1]
  const third = ranges[at + 2]
  if (!first || !second || !third) return null
  const lead = text.slice(first.start, first.end)
  if (!LEADING_YOU.test(lead)) return null
  if (
    GAP.test(text.slice(first.end, second.start)) ||
    GAP.test(text.slice(second.end, third.start))
  )
    return null
  const start = first.start + lead.search(YOU)
  const opening = text.slice(start, first.end).replace(END, '')
  const detail = text.slice(second.start, second.end).replace(END, '')
  const evidence = text.slice(third.start, third.end).replace(END, '')
  if (!reconstruction(opening, detail, evidence)) return null
  const span = {
    start,
    end: third.start + evidence.length,
    kind: /** @type {const} */ ('legal'),
    trope: 'indictment',
  }
  if (BREAK.test(text.slice(start, span.end)) || !intactIndictment(span, lane)) return null
  const fourth = ranges[at + 3]
  if (fourth && !GAP.test(text.slice(third.end, fourth.start))) {
    const sentence = text.slice(fourth.start, fourth.end)
    const verdict = sentence.replace(END, '')
    const end = fourth.start + verdict.length
    if (
      VERDICT.test(verdict) &&
      sentence.includes('?') &&
      !BREAK.test(text.slice(span.end, end)) &&
      intactIndictment({ start, end }, lane)
    )
      span.end = end
  }
  return span
}

export { fragmentedIndictment, intactIndictment }
