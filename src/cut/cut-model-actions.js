// @ts-strict

/** @typedef {import('../core/types.js').UdToken} UdToken */
/** @typedef {import('../core/types.js').Span} Span */

import { MIN_WORDS_KEPT } from '../core/text.js'

const OBJECT_ACTION =
  /^(?:hand|pass|offer|deliver|return|collect|bring|give|gave|given|brought|send|sent|slide|slid|set|put|place|lay|laid|drop|take|took|taken|pick|push|pull|throw|threw|catch|caught|receive|carry|carri|switch|turn|lock|unlock|open|close|shut|press|tap|grab|kiss|touch|strike|struck|hide|hid)(?:s|es|ed|d|ing|ting|ping|ving)?$/iu
const SCENE_SUBJECT =
  /^(?:door(?:bell)?|bell|buzzer|alarm|chime|phone|mobile|screen|display|monitor|camera|radio|speaker|clock|timer|watch|device|engine|motor|lift|elevator|car|train|bus|light|bulb|lamp|switch|lock|window|glass|floor|board|headboard|chair|table|plate|cup|tray|kettle|sprinkler|fan|water|fire|wind|rain|snow|thunder|lightning|footstep|knock|siren)s?$/iu
const BEAT =
  /^(?:breath|breathing|air|sigh|smile|laugh|smirk|grin|shudder|pause|moment|beat|silence|heart|pulse|jaw|knuckles|gaze|eyes?|mouth|lips?|shoulders?|chest|brows?|throat|expression|face|voice|head|sentence|words?)$/iu
const PASSIVE =
  /^(?:wait|hesitat|paus|blink|smil|sigh|exhal|inhal|swallow|nod|trembl|shiver|shudder|stare|look|seem|feel|breathe|count|catch|caught)\w*$/iu
const TRANSITION =
  /^(?:leav(?:e|es|ing)|left|exit(?:s|ed|ing)?|depart(?:s|ed|ing)?|arriv(?:e|es|ed|ing)|return(?:s|ed|ing)?)$/iu
const HANG_UP = /^(?:hang(?:s|ing)?|hung)$/iu
const PARTICLE_UP = /^up$/iu

const CONDITION =
  /\b(?:unless|(?<!as )if|only when|as long as|provided that|until|without (?:\w+ ){0,3}(?:word|permission|consent|approval|signal|say[- ]so|go[- ]ahead|order|instruction|nod)|permission|consent|refus\w*|forbid\w*|instruct\w*|(?:told|asked|ordered) (?:\w+ )?(?:not )?to|(?:says?|said) (?:no|stop|yes))\b/iu
const REFERENCE =
  /^(?:then |and |but )?(?:it|its|this|that|these|those|they|them|the (?:same|other|first|second|latter|former))\b/iu

const IMPERSONAL = /^it (?:was|is|seem\w*|felt|feels?) (?:as (?:if|though)|like)\b/iu
const OBJECT_REFERENCE = /\b(?:it|them|that|those)\b/iu
const COMMENTARY = /,\s+(?:as (?:if|though)|like (?:a|an|the)|which (?:is|was|somehow|seems?))\b/iu
const WORD = /^words?$/iu
const PREDICATE = /^(?:root|conj|parataxis)$/u
const PARTICIPLE = /ing$/iu
const INSTRUCTION =
  /^(?:no|yes|stop|wait|enough|don['’]t|go|stay|leave|continue|proceed|halt|run)[.!?]*$/iu

/**
 * @param {string} body
 * @param {UdToken[]} tokens
 */
function carriesReference(body, tokens) {
  if (IMPERSONAL.test(body)) return false
  if (REFERENCE.test(body)) return true
  return tokens.length === 0
    ? OBJECT_REFERENCE.test(body)
    : tokens.some((token) => token.deprel === 'obj' && OBJECT_REFERENCE.test(token.text))
}

/** @param {UdToken[]} tokens */
function hasAntecedent(tokens) {
  return tokens.some(
    (token) =>
      (token.upos === 'NOUN' || token.upos === 'PROPN') &&
      (!BEAT.test(token.text) || WORD.test(token.text)),
  )
}

/**
 * @param {UdToken[]} tokens
 * @param {number} at
 * @param {boolean} subject
 * @param {boolean} beat
 */
function transitionEvent(tokens, at, subject, beat) {
  if (!subject || beat) return false
  const verb = tokens[at].text
  if (HANG_UP.test(verb)) return PARTICLE_UP.test(tokens[at + 1]?.text ?? '')
  return TRANSITION.test(verb)
}

/**
 * @param {UdToken[]} tokens
 * @param {number} at
 */
function predicateKind(tokens, at) {
  let generic = false
  let subject = false
  for (const child of tokens) {
    if (child.head !== at + 1) continue
    if (child.deprel.startsWith('nsubj')) {
      if (SCENE_SUBJECT.test(child.text)) return 'event'
      subject = true
    } else if (child.deprel === 'obj') {
      if (!BEAT.test(child.text) && OBJECT_ACTION.test(tokens[at].text)) return 'event'
    } else continue
    generic ||= BEAT.test(child.text)
  }
  if (transitionEvent(tokens, at, subject, generic)) return 'event'
  return generic || PASSIVE.test(tokens[at].text) ? 'beat' : 'action'
}

/**
 * Dependencies distinguish transfers from body tics such as taking a breath.
 * A second predicate can be a reaction if the first carries the action.
 * @param {UdToken[]} tokens
 * @param {Span} span
 * @param {string} body
 */
function dropsEvent(tokens, span, body) {
  const omitted = body.slice(span.start, span.end)
  if (CONDITION.test(omitted) || INSTRUCTION.test(omitted)) return true
  let predicates = 0
  let action = false
  for (const [at, token] of tokens.entries()) {
    if (token.upos !== 'VERB' || token.start < span.start || token.end > span.end) continue
    const kind = predicateKind(tokens, at)
    if (kind === 'event') return true
    if (!PREDICATE.test(token.deprel) || PARTICIPLE.test(token.text)) continue
    predicates++
    if (kind === 'action') action = true
  }
  return action && predicates > 1
}

/**
 * Only rescore a fully hot sentence when an isolated comparison follows a protected action.
 * @param {string} body
 * @param {UdToken[]} tokens
 * @returns {Span | null}
 */
function commentaryTail(body, tokens) {
  const start = body.search(COMMENTARY)
  if (start < 0 || !dropsEvent(tokens, { start: 0, end: start }, body)) return null
  let kept = 0
  let end = start
  for (const { upos, end: tokenEnd } of tokens) {
    if (upos === 'PUNCT') continue
    if (tokenEnd <= start) kept++
    else end = tokenEnd
  }
  return kept >= MIN_WORDS_KEPT && end > start ? { start, end } : null
}

export { carriesReference, commentaryTail, dropsEvent, hasAntecedent, INSTRUCTION }
