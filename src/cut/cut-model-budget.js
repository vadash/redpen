// @ts-strict

/** @typedef {import('../core/types.js').CutAudit} CutAudit */
/** @typedef {import('../core/types.js').ModelContext} ModelContext */
/** @typedef {import('../core/types.js').ModelDecision} ModelDecision */
/** @typedef {import('../core/types.js').Settings} Settings */

import { HAS_WORD } from '../core/text.js'
import { FRAGMENT_SENTENCE } from './cut-model-candidates.js'
import { INSTRUCTION } from './cut-model-actions.js'

const BUDGET_FLOOR = 75
const BUDGET_FLOOR_CAP = 0.55
const BODY_BEAT =
  /\b(?:breath|breathing|heartbeat|pulse|jaw|knuckles|gaze|eyelids|brows?|throat|lips|nostrils|shoulders|heart|eyes|mouth)\b/iu
const REACTION =
  /\b(?:hitch|catch|caught|tight|clench|hammer|pound|race|racing|skip|whiten|tense|flutter|flick|dart|widen|narrow|darken|linger|soften|shudder|trembl|open|clos|press|part|twitch|shift|drop|swallow|blink|sigh|exhal|inhal)\w*\b/iu
const FILLER =
  /\b(?:for (?:a|one) (?:\w+ )?(?:moment|beat|second)|silence (?:stretch|settle|hang|hung|linger)\w*|unspoken|something (?:like|in|about)|hesitat\w*|seemed to|as (?:if|though)|couldn['’]t help but|(?:let out|took|drew) a (?:\w+ )?(?:breath|sigh))\b/iu

/** @param {string} value */
function countChars(value) {
  let count = 0
  for (const char of value) if (HAS_WORD.test(char)) count++
  return count
}

/**
 * Compare only the proposed omissions. The action between a head and tail survives either way.
 * @param {ModelDecision} cut
 * @param {string} narration
 * @param {(text: string) => boolean} repeated
 */
function removalPriority(cut, narration, repeated) {
  let priority = 0
  for (const [start, end] of cut.ranges) {
    const text = narration.slice(start, end)
    const generic = FILLER.test(text) || (BODY_BEAT.test(text) && REACTION.test(text))
    if (generic) priority = Math.max(priority, 2)
    if (repeated(text)) {
      if (generic) return 3
      priority = Math.max(priority, 1)
    }
  }
  return priority
}

/**
 * Extend over a stranded one-word fragment, the condemned sentence's other half. Never across guarded or token ranges or a fragment a planned cut already covers, so characters are never charged or reported twice.
 * @param {ModelDecision} cut
 * @param {ModelContext} context
 * @param {ModelDecision[]} planned
 */
function extendSentenceOverFragment(cut, context, planned) {
  if (cut.kind !== 'sentence') return
  const [range] = cut.ranges
  const at = context.sentences.findIndex(
    (sentence) => range[0] < sentence.end && sentence.start < range[1],
  )
  if (at < 0) return
  const next = context.sentences[at + 1]
  if (!next || range[1] > next.start) return
  const gap = context.narration.slice(range[1], next.start)
  if (gap.includes('\n') || HAS_WORD.test(gap)) return
  const fragment = context.narration.slice(next.start, next.end)
  if (!FRAGMENT_SENTENCE.test(fragment) || INSTRUCTION.test(fragment)) return
  const stops = [...context.guarded, ...context.tokenRanges]
  if (stops.some(([from, to]) => from < next.end && range[1] < to)) return
  const covered = planned.some(
    (other) =>
      other !== cut && other.ranges.some(([from, to]) => from < next.end && next.start < to),
  )
  if (covered) return
  range[1] = next.end
}

/**
 * The floor lets a short reply afford one slop sentence. A rejected cut must not keep its extension because later cuts judge fragment coverage against every planned range.
 * @param {ModelDecision[]} planned
 * @param {ModelContext} context
 * @param {Settings} settings
 * @param {CutAudit | undefined} audit
 * @param {(text: string) => boolean} repeated
 * @param {number} [priorSpent]
 * @returns {ModelDecision[]}
 */
export function budgetCuts(planned, context, settings, audit, repeated, priorSpent = 0) {
  if (planned.length === 0) return planned
  const size = countChars(context.narration)
  const singleTail = planned.length === 1 && planned[0]?.kind === 'tail'
  const floor = singleTail ? BUDGET_FLOOR : Math.min(BUDGET_FLOOR, size * BUDGET_FLOOR_CAP)
  const budget = Math.max(size * settings.maxCutFraction, floor)
  const competing = planned.length > 1 && size > budget
  const ranked = planned.map((cut) => ({
    cut,
    priority: competing ? removalPriority(cut, context.narration, repeated) : 0,
  }))
  ranked.sort(
    (a, b) =>
      Number(a.cut.kind === 'sentence') - Number(b.cut.kind === 'sentence') ||
      b.priority - a.priority ||
      b.cut.score - a.cut.score ||
      a.cut.ranges[0][0] - b.cut.ranges[0][0],
  )
  /** @type {ModelDecision[]} */
  const accepted = []
  let spent = priorSpent
  for (const { cut } of ranked) {
    const [, extendedFrom] = cut.ranges[0]
    extendSentenceOverFragment(cut, context, planned)
    const cost = cut.ranges.reduce(
      (total, [start, end]) => total + countChars(context.narration.slice(start, end)),
      0,
    )
    if (spent + cost > budget) {
      cut.ranges[0][1] = extendedFrom
      for (const [start, end] of cut.ranges)
        audit?.budget.push(context.narration.slice(start, end).trim())
      continue
    }
    spent += cost
    accepted.push(cut)
  }
  return accepted
}

export { countChars }
