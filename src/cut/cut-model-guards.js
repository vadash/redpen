// @ts-strict

// Post-decision model guards and audit attribution: protects concrete events
// and cross-sentence antecedents across both whole-sentence and partial cuts,
// and attributes grammar and short-threshold rejections by guard name.

/** @typedef {import('../core/types.js').CutAudit} CutAudit */
/** @typedef {import('../core/types.js').ModelContext} ModelContext */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').SentenceDecision} SentenceDecision */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('../core/types.js').Span} Span */
/** @typedef {import('../core/types.js').UdToken} UdToken */
/** @typedef {{ sentence: Sentence, held: { inner: import('../core/types.js').Core, body: string, keptCredit: number }, candidates: { top: number, wordCount: number }, bodyTokens: UdToken[], rejectedPartial: boolean, rejectedGuards: Set<string>, decision?: SentenceDecision | null }} GuardState */

import { carriesReference, dropsEvent, hasAntecedent } from './cut-model-actions.js'
import { stillSlop } from './cut-model-candidates.js'
import { overlapsGuarded } from './cut-text.js'

const LEAD_PUNCT_GAP = /^[\s,;—–(]+/u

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
  if (top >= stillSlop(settings.threshold) && top < wholeBar) {
    audit.near.push({ text: state.held.body, score: top })
    if (top >= settings.threshold) bumpGuard(audit, 'shortThreshold')
  }
}

/**
 * Spans removed by `decision` in `body` coordinates.
 * @param {SentenceDecision} decision
 * @param {string} body
 * @returns {Span[]}
 */
function decisionSpans(decision, body) {
  if (decision.kind === 'sentence') return [{ start: 0, end: body.length }]
  if (decision.kind === 'both') return [decision.head, decision.tail]
  return [decision]
}

/**
 * UD tokens overlapping the omitted span(s) of `state.decision`.
 * @param {GuardState} state
 * @returns {UdToken[]}
 */
function omittedTokensOf(state) {
  if (!state.decision) return []
  if (state.decision.kind === 'sentence') return state.bodyTokens
  const spans = decisionSpans(state.decision, state.held.body)
  return state.bodyTokens.filter((token) =>
    spans.some((span) => token.start < span.end && span.start < token.end),
  )
}

/**
 * Whether any omitted span of `state.decision` itself carries an anaphoric reference.
 * @param {GuardState} state
 * @returns {boolean}
 */
function omittedCarriesReference(state) {
  if (!state.decision) return false
  if (state.decision.kind === 'sentence') return carriesReference(state.held.body, state.bodyTokens)
  const spans = decisionSpans(state.decision, state.held.body)
  return spans.some((span) => {
    const slice = state.held.body.slice(span.start, span.end).replace(LEAD_PUNCT_GAP, '')
    const subTokens = state.bodyTokens.filter(
      (token) => token.start < span.end && span.start < token.end,
    )
    return carriesReference(slice, subTokens)
  })
}

/**
 * Whether a planned model decision deletes a concrete event or scene prop.
 * @param {GuardState} state
 * @returns {boolean}
 */
function dropsPayload({ decision, bodyTokens, held: { body } }) {
  if (!decision) return false
  return decisionSpans(decision, body).some((span) => dropsEvent(bodyTokens, span, body))
}

/**
 * Protect antecedents across both whole-sentence and partial cuts. A deleted
 * stock beat between an antecedent and a reference can itself disappear; a
 * dialogue or HUD boundary ends the chain.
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
      if (state.decision && omittedCarriesReference(state)) {
        state.decision = null
        state.rejectedGuards.add('antecedent')
      }
    }
    if (!state.decision) {
      antecedent = undefined
    } else if (hasAntecedent(omittedTokensOf(state))) {
      antecedent = state
    } else if (state.decision.kind !== 'sentence') {
      antecedent = undefined
    }
  }
}

export { guardDecisions, recordRejection }
