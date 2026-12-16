// @ts-strict

// Post-decision model guards and audit attribution: protects concrete events
// and cross-sentence antecedents, and attributes grammar and short-threshold
// rejections by guard name for debug review.

/** @typedef {import('../core/types.js').CutAudit} CutAudit */
/** @typedef {import('../core/types.js').ModelContext} ModelContext */
/** @typedef {import('../core/types.js').ModelDecision} ModelDecision */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').SentenceDecision} SentenceDecision */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('../core/types.js').UdToken} UdToken */
/** @typedef {{ sentence: Sentence, held: { inner: import('../core/types.js').Core, body: string, keptCredit: number }, candidates: { top: number, wordCount: number }, bodyTokens: UdToken[], rejectedPartial: boolean, rejectedGuards: Set<string>, decision?: SentenceDecision | null }} GuardState */

import { carriesReference, dropsEvent, hasAntecedent } from './cut-model-actions.js'
import { STILL_SLOP } from './cut-model-candidates.js'
import { overlapsGuarded } from './cut-text.js'

/**
 * Increment one guard counter on `audit.guards` when attribution is enabled.
 * @param {CutAudit} audit
 * @param {string} key
 * @returns {void}
 */
function bumpGuard(audit, key) {
  if (!audit.guards) return
  audit.guards[key] = (audit.guards[key] ?? 0) + 1
}

/**
 * Record why an unresolved or vetoed sentence stayed uncut.
 * @param {GuardState} state
 * @param {Settings} settings
 * @param {number} wholeBar
 * @param {CutAudit} [audit]
 * @returns {void}
 */
function recordRejection(state, settings, wholeBar, audit) {
  if (!audit) return
  const { top } = state.candidates
  const blockedByGuard =
    state.rejectedPartial ||
    state.rejectedGuards.has('dropsEvent') ||
    state.rejectedGuards.has('antecedent')
  if (blockedByGuard) {
    audit.grammar.push(state.held.body)
    for (const reason of state.rejectedGuards) bumpGuard(audit, reason)
    return
  }
  if (top >= STILL_SLOP && top < wholeBar) {
    audit.near.push({ text: state.held.body, score: top })
    if (top >= settings.threshold) bumpGuard(audit, 'shortThreshold')
  }
}

/**
 * Whether a planned model decision deletes a concrete event or scene prop.
 * @param {GuardState} state
 * @returns {boolean}
 */
function dropsPayload({ decision, bodyTokens, held: { body } }) {
  if (!decision) return false
  if (decision.kind === 'both')
    return (
      dropsEvent(bodyTokens, decision.head, body) || dropsEvent(bodyTokens, decision.tail, body)
    )
  const span = decision.kind === 'sentence' ? { start: 0, end: body.length } : decision
  return dropsEvent(bodyTokens, span, body)
}

/**
 * A stock beat between an antecedent and a reference can itself disappear.
 * A dialogue or HUD boundary ends the chain.
 * @param {GuardState[]} states
 * @param {ModelContext} context
 * @returns {void}
 */
function guardDecisions(states, context) {
  /** @type {GuardState | undefined} */
  let antecedent
  for (const state of states) {
    if (dropsPayload(state)) {
      state.decision = null
      state.rejectedGuards.add('dropsEvent')
    }
    if (
      antecedent &&
      carriesReference(state.held.body, state.bodyTokens) &&
      !overlapsGuarded([[antecedent.sentence.end, state.sentence.start]], context.guarded)
    ) {
      antecedent.decision = null
      antecedent.rejectedGuards.add('antecedent')
      if (state.decision?.kind === 'sentence') {
        state.decision = null
        state.rejectedGuards.add('antecedent')
      }
    }
    if (state.decision?.kind !== 'sentence') antecedent = undefined
    else if (hasAntecedent(state.bodyTokens)) antecedent = state
  }
}

export { guardDecisions, recordRejection }
