// @ts-strict

// Eventivity, scene-prop transitivity, and cross-sentence reference checks
// for the model lane, using wink bare lemmas and UD dependency structure.
/** @typedef {import('../core/types.js').UdToken} UdToken */
/** @typedef {import('../core/types.js').Span} Span */

import { MIN_WORDS_KEPT } from '../core/text.js'
import { verbForm, wordLemma } from '../scorch/pos.js'

const CONTACT_ACTION_VERBS = new Set([
  'hand',
  'pass',
  'offer',
  'deliver',
  'return',
  'collect',
  'bring',
  'give',
  'send',
  'slide',
  'set',
  'put',
  'place',
  'lay',
  'drop',
  'take',
  'pick',
  'push',
  'pull',
  'throw',
  'catch',
  'receive',
  'carry',
  'switch',
  'turn',
  'lock',
  'unlock',
  'open',
  'close',
  'shut',
  'press',
  'tap',
  'grab',
  'kiss',
  'touch',
  'strike',
  'hide',
])

const SCENE_SUBJECT_NOUNS = new Set([
  'door',
  'doorbell',
  'bell',
  'buzzer',
  'alarm',
  'chime',
  'phone',
  'mobile',
  'screen',
  'display',
  'monitor',
  'camera',
  'radio',
  'speaker',
  'clock',
  'timer',
  'watch',
  'device',
  'engine',
  'motor',
  'lift',
  'elevator',
  'car',
  'train',
  'bus',
  'light',
  'bulb',
  'lamp',
  'switch',
  'lock',
  'window',
  'glass',
  'floor',
  'board',
  'headboard',
  'chair',
  'table',
  'plate',
  'cup',
  'tray',
  'kettle',
  'sprinkler',
  'fan',
  'water',
  'fire',
  'wind',
  'rain',
  'snow',
  'thunder',
  'lightning',
  'footstep',
  'knock',
  'siren',
])

const BEAT_NOUNS = new Set([
  'breath',
  'breathing',
  'air',
  'sigh',
  'smile',
  'laugh',
  'smirk',
  'grin',
  'shudder',
  'pause',
  'moment',
  'beat',
  'silence',
  'heart',
  'pulse',
  'jaw',
  'knuckle',
  'gaze',
  'eye',
  'mouth',
  'lip',
  'shoulder',
  'chest',
  'brow',
  'throat',
  'expression',
  'face',
  'voice',
  'head',
  'sentence',
  'word',
  'sound',
  'noise',
  'moan',
  'whine',
  'squeal',
  'squeak',
  'yelp',
  'scream',
  'sob',
  'giggle',
  'whisper',
  'purr',
  'gasp',
  'argument',
  'tone',
  'volume',
  'pitch',
])

const BEAT_SUBJECT_NOUNS = new Set([
  'breath',
  'breathing',
  'air',
  'voice',
  'sound',
  'noise',
  'laugh',
  'moan',
  'whine',
  'squeal',
  'squeak',
  'yelp',
  'scream',
  'sob',
  'giggle',
  'whisper',
  'purr',
  'gasp',
  'sigh',
  'word',
  'sentence',
  'argument',
  'face',
  'expression',
  'gaze',
  'jaw',
  'knuckle',
  'heart',
  'pulse',
  'grin',
  'smile',
  'smirk',
  'tone',
  'volume',
  'pitch',
  'pause',
  'beat',
  'silence',
])

const GENERIC_OBJ_NOUNS = new Set([
  'thing',
  'nothing',
  'something',
  'anything',
  'everything',
  'all',
  'it',
  'itself',
  'word',
  'consonant',
  'vowel',
  'volume',
  'fight',
])

const ABSTRACT_OBJ_NOUNS = new Set([
  'edge',
  'space',
  'distance',
  'time',
  'second',
  'minute',
  'way',
  'kind',
  'sort',
  'part',
  'fact',
  'truth',
  'point',
  'sense',
  'thought',
  'idea',
  'feeling',
  'emotion',
  'question',
  'answer',
  'memory',
  'attention',
  'focus',
  'control',
  'balance',
  'composure',
  'temper',
  'grip',
  'rule',
  'law',
  'policy',
  'statute',
  'record',
  'ledger',
  'archive',
  'itinerary',
  'portfolio',
  'career',
  'math',
  'arithmetic',
  'calculus',
  'science',
  'war',
  'count',
  'tally',
  'score',
  'number',
  'name',
  'reason',
  'excuse',
  'detail',
  'habit',
  'pattern',
  'stance',
  'posture',
  'weight',
  'heat',
  'cold',
  'warmth',
  'chill',
  'tension',
  'pressure',
  'effort',
  'relief',
  'anger',
  'fear',
  'doubt',
  'guilt',
  'shame',
  'pride',
])

const STATIVE_BEAT_VERBS = new Set([
  'go',
  'pause',
  'hesitate',
  'still',
  'freeze',
  'fade',
  'die',
  'crack',
  'break',
  'thin',
  'drop',
  'catch',
  'hitch',
  'stutter',
  'falter',
  'tremble',
  'shiver',
  'shudder',
  'flush',
  'burn',
  'tighten',
  'clench',
  'stiffen',
  'soften',
  'darken',
  'widen',
  'narrow',
])

const PASSIVE_VERBS = new Set([
  'wait',
  'hesitate',
  'pause',
  'blink',
  'smile',
  'sigh',
  'exhale',
  'inhale',
  'swallow',
  'nod',
  'tremble',
  'shiver',
  'shudder',
  'stare',
  'look',
  'seem',
  'feel',
  'breathe',
  'count',
  'catch',
])

const NON_EVENT_VERBS = new Set([
  'have',
  'be',
  'do',
  'make',
  'let',
  'get',
  'keep',
  'find',
  'know',
  'think',
  'want',
  'need',
  'try',
  'mean',
  'hold',
  'grip',
  'clutch',
  'trace',
  'watch',
  'see',
  'hear',
  'notice',
  'register',
  'file',
  'log',
  'note',
  'record',
  'archive',
  'catalog',
  'tally',
  'add',
  'mark',
  'play',
  'lose',
  'gain',
  'cross',
  'cover',
  'match',
  'say',
  'tell',
  'speak',
  'ask',
  'call',
  'answer',
  'repeat',
  'declare',
  'decree',
  'invent',
  'write',
  'cite',
  'enforce',
  'follow',
  'rule',
  'judge',
  'audit',
  'itemize',
  'score',
  'reach',
  'fill',
  'echo',
])

const TRANSITION_VERBS = new Set(['leave', 'exit', 'depart', 'arrive', 'return'])
const SIMILE_MARKERS = new Set(['like', 'as'])
const SECOND_PERSON_POSS = /^your$/iu

const CONDITION =
  /\b(?:unless|(?<!as )if|only when|as long as|provided that|until|without (?:\w+ ){0,3}(?:word|permission|consent|approval|signal|say[- ]so|go[- ]ahead|order|instruction|nod)|permission|consent|refus\w*|forbid\w*|instruct\w*|(?:told|asked|ordered) (?:\w+ )?(?:not )?to|(?:says?|said) (?:no|stop|yes))\b/iu
const REFERENCE =
  /^(?:then |and |but )?(?:it|its|this|that|these|those|they|them|the (?:same|other|first|second|latter|former))\b/iu

const IMPERSONAL = /^it (?:was|is|seem\w*|felt|feels?) (?:as (?:if|though)|like)\b/iu
const OBJECT_REFERENCE = /\b(?:it|them|that|those)\b/iu
const COMMENTARY = /,\s+(?:as (?:if|though)|like (?:a|an|the)|which (?:is|was|somehow|seems?))\b/iu
const PREDICATE = /^(?:root|conj|parataxis)$/u
const INSTRUCTION =
  /^(?:no|yes|stop|wait|enough|don['’]t|go|stay|leave|continue|proceed|halt|run)[.!?]*$/iu

/**
 * Bare wink lemma for a UD token.
 * @param {UdToken} token
 * @returns {string}
 */
function tokenLemma(token) {
  return wordLemma(token.text, token.upos)
}

/**
 * @param {string} body
 * @param {UdToken[]} tokens
 */
function carriesReference(body, tokens) {
  if (IMPERSONAL.test(body)) return false
  if (REFERENCE.test(body)) return true
  return tokens.length === 0
    ? OBJECT_REFERENCE.test(body)
    : tokens.some(
        (token) =>
          (token.deprel === 'obj' || token.deprel === 'obl') && OBJECT_REFERENCE.test(token.text),
      )
}

/** @param {UdToken[]} tokens */
function hasAntecedent(tokens) {
  return tokens.some((token) => {
    if (token.upos !== 'NOUN' && token.upos !== 'PROPN') return false
    const lemma = tokenLemma(token)
    return !BEAT_NOUNS.has(lemma) || lemma === 'word'
  })
}

/**
 * @param {UdToken[]} tokens
 * @param {number} at
 * @param {string} lemma
 * @param {boolean} subject
 * @param {boolean} beat
 */
function transitionEvent(tokens, at, lemma, subject, beat) {
  if (!subject || beat) return false
  if (lemma === 'hang') return (tokens[at + 1]?.text.toLowerCase() ?? '') === 'up'
  return TRANSITION_VERBS.has(lemma)
}

/**
 * Whether a transitive object child represents a concrete scene prop or target.
 * Contact/transfer verbs protect any non-beat object (including pronouns like `kiss her`),
 * while general non-stative/non-passive verbs protect concrete non-body nouns.
 * @param {string} verbLemma
 * @param {UdToken} objToken
 * @param {boolean} beatSubject
 * @returns {boolean}
 */
function isConcreteObjectEvent(verbLemma, objToken, beatSubject) {
  const objLemma = tokenLemma(objToken)
  if (BEAT_NOUNS.has(objLemma)) return false
  if (CONTACT_ACTION_VERBS.has(verbLemma)) return true
  if (beatSubject) return false
  if (objToken.upos !== 'NOUN' && objToken.upos !== 'PROPN') return false
  if (GENERIC_OBJ_NOUNS.has(objLemma) || ABSTRACT_OBJ_NOUNS.has(objLemma)) return false
  return (
    !PASSIVE_VERBS.has(verbLemma) &&
    !STATIVE_BEAT_VERBS.has(verbLemma) &&
    !NON_EVENT_VERBS.has(verbLemma)
  )
}

/**
 * Whether `objIdx` is governed by a simile marker (`like` or `as`) rather than acting as a literal scene prop.
 * @param {UdToken[]} tokens
 * @param {number} objIdx
 * @returns {boolean}
 */
function isSimileObject(tokens, objIdx) {
  return tokens.some(
    (child) =>
      child.head === objIdx + 1 &&
      (child.deprel === 'case' || child.deprel === 'mark') &&
      SIMILE_MARKERS.has(child.text.toLowerCase()),
  )
}

/**
 * Whether an infinitival/subordinate verb with no own subject inherits a beat subject from its head.
 * @param {UdToken[]} tokens
 * @param {number} at
 * @returns {boolean}
 */
function inheritsBeatSubject(tokens, at) {
  const headIdx = tokens[at].head - 1
  if (headIdx < 0 || headIdx >= tokens.length) return false
  return tokens.some(
    (child) =>
      child.head === headIdx + 1 &&
      child.deprel.startsWith('nsubj') &&
      BEAT_NOUNS.has(tokenLemma(child)),
  )
}

/**
 * @param {UdToken[]} tokens
 * @param {number} at
 */
function predicateKind(tokens, at) {
  const verbLemma = tokenLemma(tokens[at])
  let generic = false
  let subject = false
  /** @type {UdToken[]} */
  const objects = []
  for (let childIdx = 0; childIdx < tokens.length; childIdx++) {
    const child = tokens[childIdx]
    if (child.head !== at + 1) continue
    if (child.deprel.startsWith('nsubj')) {
      const subjLemma = tokenLemma(child)
      if (SCENE_SUBJECT_NOUNS.has(subjLemma)) return 'event'
      subject = true
      generic ||= BEAT_NOUNS.has(subjLemma)
    } else if (child.deprel === 'obj') {
      if (!isSimileObject(tokens, childIdx)) objects.push(child)
      generic ||= BEAT_NOUNS.has(tokenLemma(child))
    }
  }
  if (!subject) generic ||= inheritsBeatSubject(tokens, at)
  if (objects.some((child) => isConcreteObjectEvent(verbLemma, child, generic))) return 'event'
  if (transitionEvent(tokens, at, verbLemma, subject, generic)) return 'event'
  return generic || PASSIVE_VERBS.has(verbLemma) ? 'beat' : 'action'
}

/**
 * Dependencies distinguish transfers and concrete transitive actions from body tics.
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
    if (!PREDICATE.test(token.deprel) || verbForm(token.text) === 'participle') continue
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
  if (subjects.length === 0 || subjects.some((child) => !BEAT_SUBJECT_NOUNS.has(tokenLemma(child))))
    return false
  return !children.some((child) => {
    if (child.deprel !== 'obj' && child.deprel !== 'iobj') return false
    const lemma = tokenLemma(child)
    return !BEAT_SUBJECT_NOUNS.has(lemma) && !GENERIC_OBJ_NOUNS.has(lemma)
  })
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
    const lemma = tokenLemma(token)
    if (token.upos === 'PROPN' || SCENE_SUBJECT_NOUNS.has(lemma)) return false
    if (SECOND_PERSON_POSS.test(token.text)) return false
    if (
      (token.deprel === 'obj' || token.deprel === 'iobj' || token.deprel.startsWith('obl')) &&
      !BEAT_SUBJECT_NOUNS.has(lemma) &&
      !(token.deprel === 'obj' && GENERIC_OBJ_NOUNS.has(lemma))
    )
      return false
  }
  const verbRoots = tokens.flatMap((token, at) =>
    token.head === 0 && (token.upos === 'VERB' || token.upos === 'AUX') ? [at] : [],
  )
  if (verbRoots.length === 0) {
    return tokens.some(
      (token) =>
        token.head === 0 && token.upos === 'NOUN' && BEAT_SUBJECT_NOUNS.has(tokenLemma(token)),
    )
  }
  return verbRoots.every((at) => {
    if (STATIVE_BEAT_VERBS.has(tokenLemma(tokens[at]))) return true
    const hasBeatSubj = tokens.some(
      (child) =>
        child.head === at + 1 &&
        child.deprel.startsWith('nsubj') &&
        BEAT_SUBJECT_NOUNS.has(tokenLemma(child)),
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
