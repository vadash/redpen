// @ts-strict

/** @typedef {import('../core/types.js').UdToken} UdToken */
/** @typedef {import('../core/types.js').Span} Span */

import { MIN_WORDS_KEPT } from '../core/text.js'

const OBJECT_ACTION =
  /^(?:hand|pass|offer|deliver|return|collect|bring|give|gave|given|brought|send|sent|slide|slid|set|put|place|lay|laid|drop|take|took|taken|pick|push|pull|throw|threw|catch|caught|receive|carry|carri|switch|turn|lock|unlock|open|close|shut|press|tap|grab|kiss|touch|strike|struck|hide|hid)(?:s|es|ed|d|ing|ting|ping|ving)?$/iu
const SCENE_SUBJECT =
  /^(?:door(?:bell)?|bell|buzzer|alarm|chime|phone|mobile|screen|display|monitor|camera|radio|speaker|clock|timer|watch|device|engine|motor|lift|elevator|car|train|bus|light|bulb|lamp|switch|lock|window|glass|floor|board|headboard|chair|table|plate|cup|tray|kettle|sprinkler|fan|water|fire|wind|rain|snow|thunder|lightning|footstep|knock|siren)s?$/iu
const BEAT =
  /^(?:breath|breathing|air|sigh|smile|laugh|smirk|grin|shudder|pause|moment|beat|silence|heart|pulse|jaw|knuckles|gaze|eyes?|mouth|lips?|shoulders?|chest|brows?|throat|expression|face|voice|head|sentence|sentences|words?|word|sound|sounds|noise|moan|whine|squeal|squeak|yelp|scream|sob|giggle|whisper|purr|gasp|argument|tone|volume|pitch)$/iu
const BEAT_SUBJECT =
  /^(?:breath|breathing|air|voice|sound|sounds|noise|laugh|moan|whine|squeal|squeak|yelp|scream|sob|giggle|whisper|purr|gasp|sigh|words?|sentences?|argument|face|expression|gaze|jaw|knuckles|heart|pulse|grin|smile|smirk|tone|volume|pitch|pause|beat|silence)$/iu
const GENERIC_OBJ =
  /^(?:thing|things|nothing|something|anything|everything|all|it|itself|words?|consonants?|vowels?|volume|fight)$/iu
const STATIVE_BEAT_VERB =
  /^(?:go(?:es|ing)?|went|gone|paus(?:e|es|ed|ing)|hesitat(?:e|es|ed|ing)|still(?:s|ed|ing)?|freez(?:e|es|ing)|froze|fad(?:e|es|ed|ing)|di(?:e|es|ed|ying)|crack(?:s|ed|ing)?|break(?:s|ing)?|broke|thin(?:s|ned|ning)?|drop(?:s|ped|ping)?|catch(?:es|ing)?|caught|hitch(?:es|ed|ing)?|stutter(?:s|ed|ing)?|falter(?:s|ed|ing)?|trembl(?:e|es|ed|ing)|shiver(?:s|ed|ing)?|shudder(?:s|ed|ing)?|flush(?:es|ed|ing)?|burn(?:s|ed|ing)?|tighten(?:s|ed|ing)?|clench(?:es|ed|ing)?|stiffen(?:s|ed|ing)?|soften(?:s|ed|ing)?|darken(?:s|ed|ing)?|widen(?:s|ed|ing)?|narrow(?:s|ed|ing)?)$/iu
const SECOND_PERSON_POSS = /^your$/iu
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

/**
 * @param {UdToken} token
 * @param {Span} span
 * @returns {boolean}
 */
function insideSpan(token, span) {
  return token.start >= span.start && token.end <= span.end
}

/**
 * Whether a direct dependent of a coordinated predicate stays compatible with
 * an involuntary beat reaction (additive `and`, beat subject, no concrete object).
 * @param {UdToken[]} children
 * @param {Span} span
 * @returns {boolean}
 */
function beatConjChildren(children, span) {
  const ccs = children.filter((child) => child.deprel === 'cc' && insideSpan(child, span))
  if (ccs.length === 0 || ccs.some((child) => child.text.toLowerCase() !== 'and')) return false
  if (children.some((child) => child.deprel === 'mark' && insideSpan(child, span))) return false
  const subjects = children.filter(
    (child) =>
      (child.deprel.startsWith('nsubj') || child.deprel.startsWith('csubj')) &&
      insideSpan(child, span),
  )
  if (subjects.length === 0 || subjects.some((child) => !BEAT_SUBJECT.test(child.text)))
    return false
  return !children.some(
    (child) =>
      (child.deprel === 'obj' || child.deprel === 'iobj') &&
      !BEAT_SUBJECT.test(child.text) &&
      !GENERIC_OBJ.test(child.text),
  )
}

/**
 * Whether a coordinated finite predicate inside a tail span is an involuntary
 * vocal/respiratory/facial reaction beat rather than a concrete second action.
 * @param {UdToken[]} tokens
 * @param {number} at
 * @param {Span} span
 * @returns {boolean}
 */
function isBeatConjPredicate(tokens, at, span) {
  const children = tokens.filter((child) => child.head === at + 1)
  return beatConjChildren(children, span) && predicateKind(tokens, at) !== 'event'
}

/**
 * Whether a short narration sentence is a pure non-eventive beat (verbless beat NP
 * or intransitive stative reaction with no concrete objects, props, or references).
 * @param {UdToken[]} tokens
 * @param {string} body
 * @returns {boolean}
 */
function isPureBeatSentence(tokens, body) {
  if (tokens.length === 0) return false
  if (dropsEvent(tokens, { start: 0, end: body.length }, body)) return false
  if (carriesReference(body, tokens)) return false
  for (const token of tokens) {
    if (token.upos === 'PROPN' || SCENE_SUBJECT.test(token.text)) return false
    if (SECOND_PERSON_POSS.test(token.text)) return false
    if (
      (token.deprel === 'obj' || token.deprel === 'iobj' || token.deprel.startsWith('obl')) &&
      !BEAT_SUBJECT.test(token.text)
    )
      return false
  }
  const verbRoots = tokens.flatMap((token, at) =>
    token.head === 0 && (token.upos === 'VERB' || token.upos === 'AUX') ? [at] : [],
  )
  if (verbRoots.length === 0) {
    return tokens.some(
      (token) => token.head === 0 && token.upos === 'NOUN' && BEAT_SUBJECT.test(token.text),
    )
  }
  return verbRoots.every((at) => {
    if (STATIVE_BEAT_VERB.test(tokens[at].text)) return true
    const hasBeatSubj = tokens.some(
      (child) =>
        child.head === at + 1 && child.deprel.startsWith('nsubj') && BEAT_SUBJECT.test(child.text),
    )
    return hasBeatSubj && predicateKind(tokens, at) === 'beat'
  })
}

export {
  carriesReference,
  commentaryTail,
  dropsEvent,
  hasAntecedent,
  isBeatConjPredicate,
  isPureBeatSentence,
  INSTRUCTION,
}
