// @ts-strict

// Chat-local distributional syntactic auto-tics: recurring optional modifiers
// (amod+noun), possessive intransitive beats (nsubj+verb), and state-change
// verb+adjective complements (verb+comp) across recent replies, verified with
// UD on candidate sentences of the current reply.

/** @typedef {import('../core/types.js').AnnotatedPiece} AnnotatedPiece */
/** @typedef {import('../core/types.js').Lane} Lane */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('../core/types.js').Span} Span */
/** @typedef {import('../core/types.js').UdParse} UdParse */
/** @typedef {import('../core/types.js').UdToken} UdToken */
/** @typedef {'amod' | 'sv' | 'vc'} FrameKind */
/** @typedef {{ kind: FrameKind, key: string, start: number, end: number, sentence: Sentence, safeTrim: boolean, headStart: number, headEnd: number, depStart: number, depEnd: number }} FrameHit */

import { hitMatchesIgnore } from '../core/ignore-store.js'
import { LANES, parseMarkup } from '../core/markup.js'
import { sentences as sentenceRanges } from '../core/text.js'
import { analyzeSentences } from '../scorch/pos.js'
import {
  isAdjective,
  isAdverb,
  isConjunction,
  isDeterminer,
  isNegative,
  isNoun,
  isNumber,
  isPossessive,
  isPronoun,
  isProperNoun,
  isVerb,
} from '../scorch/pos-tags.js'
import { arcRule } from '../scorch/ud-arcs.js'
import { carriesReference, dropsEvent, hasAntecedent } from './cut-model-actions.js'
import { bareLemmaOf } from './cut-scorch-gates.js'
import { matchIgnored, tropeHit } from './cut-scorch-matchers.js'

const MIN_PRIORS = 3
const POSS_PRONOUN = /^(?:my|your|his|her|its|our|their)$/iu
const DEICTIC_ADJ = new Set([
  'same',
  'other',
  'another',
  'own',
  'next',
  'last',
  'first',
  'second',
  'third',
  'left',
  'right',
  'only',
  'former',
  'latter',
  'opposite',
  'far',
  'near',
  'top',
  'bottom',
  'front',
  'back',
  'inner',
  'outer',
  'upper',
  'lower',
  'new',
  'old',
  'single',
  'double',
  'half',
  'extra',
  'main',
  'real',
  'true',
  'wrong',
  'actual',
  'entire',
])
const DEGREE_WORD = /^(?:more|most|less|least|too|so|very|quite|rather|as|not|no|never)$/iu
const COMPARATIVE_FOLLOW = /^(?:than|as|enough|and|or|but)$/iu
const STATE_VERB =
  /^(?:go|come|fall|stay|grow|turn|remain|sound|feel|look|seem|become|drop|sink|slip|run|freeze)$/u
const WHITESPACE_ONLY = /^[ \t]+$/u
const CLAUSE_BREAK = /[,;—–:]/u
const POST_COMMA = /,[ \t]*(?:and[ \t]+)?$/u
const CLAUSE_END = /[,;—–.!?…:]/u
const TRAILING_TERMINAL = /[.!?…]$/u
const BLANK_ONLY = /^\s*$/u
const TRAIL_PUNCT_ONLY = /^[.!?…\s]*$/u
const COMP_SUFFIX = /(?:er|est)$/u
const PARTICIPIAL_VERB = /(?:ed|en)$/u
const CAPITALISED_POSS = /^[\p{Lu}][\p{L}\p{M}]*['’](?:s|S)?$/u
const PARTICLES = new Set(['out', 'down', 'up', 'off', 'away', 'back', 'flat', 'shut', 'still'])

/**
 * Bare lowercase lemma of an annotated piece.
 * @param {AnnotatedPiece} piece
 * @returns {string}
 */
function lemmaOf(piece) {
  return piece.lemma ? bareLemmaOf(piece.lemma) : piece.text.toLowerCase()
}

/**
 * Whether `span` touches any protected lane range (dialogue, opaque, guarded, label, token).
 * @param {Lane} lane
 * @param {number} start
 * @param {number} end
 * @returns {boolean}
 */
function touchesProtected(lane, start, end) {
  /** @param {import('../core/types.js').ReadonlyRange} range */
  const hit = ([a, b]) => a < end && start < b
  return (
    lane.quotes.some(hit) ||
    lane.opaqueRanges.some(hit) ||
    lane.guarded.some(hit) ||
    lane.labels.some(hit) ||
    lane.tokenRanges.some(hit)
  )
}

/**
 * Whether any piece in the sentence slice is a proper noun or capitalised possessive.
 * @param {AnnotatedPiece[]} slice
 * @returns {boolean}
 */
function hasProperIn(slice) {
  return slice.some((piece, at) => isProperNoun(slice, at) || CAPITALISED_POSS.test(piece.text))
}

/**
 * Trim span around a clause starting at `leadStart` through `tailEnd`.
 * @param {string} masked
 * @param {Sentence} sentence
 * @param {number} leadStart
 * @param {number} tailEnd
 * @returns {{ start: number, end: number, safeTrim: boolean }}
 */
function clauseSpanFor(masked, sentence, leadStart, tailEnd) {
  const before = masked.slice(sentence.start, leadStart)
  const commaLead = POST_COMMA.exec(before)
  const start = commaLead ? sentence.start + commaLead.index : leadStart
  const rest = masked.slice(tailEnd, sentence.end)
  const sep = CLAUSE_END.exec(rest)
  const rawEnd = sep ? tailEnd + sep.index : sentence.end
  const end =
    rawEnd === sentence.end && TRAILING_TERMINAL.test(masked.slice(start, rawEnd))
      ? rawEnd - 1
      : rawEnd
  const coversWhole =
    !commaLead && BLANK_ONLY.test(before) && TRAIL_PUNCT_ONLY.test(masked.slice(end, sentence.end))
  return { start, end, safeTrim: !coversWhole }
}

/**
 * Extract optional pre-nominal `amod + noun` candidates preceded by a determiner or possessive.
 * @param {AnnotatedPiece[]} slice
 * @param {Sentence} sentence
 * @param {string} masked
 * @returns {FrameHit[]}
 */
function extractAmodFrames(slice, sentence, masked) {
  /** @type {FrameHit[]} */
  const found = []
  for (let at = 1; at + 1 < slice.length; at++) {
    const prev = slice[at - 1]
    const adj = slice[at]
    const noun = slice[at + 1]
    if (!isAdjective(adj) || !isNoun(noun) || isPronoun(noun) || isProperNoun(slice, at + 1))
      continue
    if (!isDeterminer(prev) && !isPossessive(slice, at - 1)) continue
    if (!WHITESPACE_ONLY.test(masked.slice(prev.end, adj.start))) continue
    if (!WHITESPACE_ONLY.test(masked.slice(adj.end, noun.start))) continue
    const adjWord = adj.text.toLowerCase()
    const adjLemma = lemmaOf(adj)
    const nounLemma = lemmaOf(noun)
    if (
      adjLemma.length < 3 ||
      nounLemma.length < 3 ||
      DEICTIC_ADJ.has(adjLemma) ||
      DEICTIC_ADJ.has(adjWord) ||
      DEGREE_WORD.test(prev.text) ||
      isNegative(prev) ||
      isNumber(adj) ||
      COMP_SUFFIX.test(adjWord)
    )
      continue
    const after = slice[at + 2]
    if (after && COMPARATIVE_FOLLOW.test(after.text)) continue
    found.push({
      kind: 'amod',
      key: `amod:${adjLemma}|${nounLemma}`,
      start: adj.start,
      end: adj.end,
      sentence,
      safeTrim: true,
      headStart: noun.start,
      headEnd: noun.end,
      depStart: adj.start,
      depEnd: adj.end,
    })
  }
  return found
}

/**
 * Find the immediate predicate verb after a possessive common-noun subject.
 * @param {AnnotatedPiece[]} slice
 * @param {string} masked
 * @param {number} nounAt
 * @returns {number}
 */
function verbAfterSubject(slice, masked, nounAt) {
  for (let at = nounAt + 1; at < Math.min(slice.length, nounAt + 3); at++) {
    const gap = masked.slice(slice[at - 1].end, slice[at].start)
    if (CLAUSE_BREAK.test(gap)) return -1
    if (isVerb(slice[at])) return at
    if (!isAdverb(slice[at])) return -1
  }
  return -1
}

/**
 * Extract one possessive-subject + verb frame starting at `at`, or null.
 * @param {AnnotatedPiece[]} slice
 * @param {Sentence} sentence
 * @param {string} masked
 * @param {number} at
 * @returns {FrameHit | null}
 */
function subjectVerbAt(slice, sentence, masked, at) {
  const poss = slice[at]
  if (!POSS_PRONOUN.test(poss.text)) return null
  const nounAt = isAdjective(slice[at + 1]) && at + 2 < slice.length ? at + 2 : at + 1
  const noun = slice[nounAt]
  if (!noun || !isNoun(noun) || isPronoun(noun) || isProperNoun(slice, nounAt)) return null
  if (CLAUSE_BREAK.test(masked.slice(poss.end, noun.start))) return null
  const verbAt = verbAfterSubject(slice, masked, nounAt)
  if (verbAt < 0) return null
  const verb = slice[verbAt]
  const nounLemma = lemmaOf(noun)
  const verbLemma = lemmaOf(verb)
  if (nounLemma.length < 3 || verbLemma.length < 2) return null
  if (verbLemma === 'be' || verbLemma === 'have' || verbLemma === 'do') return null
  return {
    kind: 'sv',
    key: `sv:${nounLemma}|${verbLemma}`,
    ...clauseSpanFor(masked, sentence, poss.start, verb.end),
    sentence,
    headStart: verb.start,
    headEnd: verb.end,
    depStart: noun.start,
    depEnd: noun.end,
  }
}

/**
 * Extract possessive common-noun subject + intransitive verb frames (`her thighs shake`).
 * @param {AnnotatedPiece[]} slice
 * @param {Sentence} sentence
 * @param {string} masked
 * @returns {FrameHit[]}
 */
function extractSubjectVerbFrames(slice, sentence, masked) {
  if (hasProperIn(slice)) return []
  /** @type {FrameHit[]} */
  const found = []
  for (let at = 0; at + 2 < slice.length; at++) {
    const hit = subjectVerbAt(slice, sentence, masked, at)
    if (hit) found.push(hit)
  }
  return found
}

/**
 * Whether `piece` can act as a state-change complement (adjective, `still`, or past participle).
 * @param {AnnotatedPiece} piece
 * @param {boolean} allowStill
 * @returns {boolean}
 */
function isStateComplement(piece, allowStill) {
  const word = piece.text.toLowerCase()
  return (
    isAdjective(piece) ||
    (allowStill && word === 'still') ||
    (isVerb(piece) && PARTICIPIAL_VERB.test(word))
  )
}

/**
 * Find the adjectival/state complement immediately after a state-change verb.
 * @param {AnnotatedPiece[]} slice
 * @param {string} masked
 * @param {number} verbAt
 * @returns {number}
 */
function stateComplementAfter(slice, masked, verbAt) {
  for (let at = verbAt + 1; at < Math.min(slice.length, verbAt + 4); at++) {
    const gap = masked.slice(slice[at - 1].end, slice[at].start)
    if (CLAUSE_BREAK.test(gap)) return -1
    const piece = slice[at]
    const word = piece.text.toLowerCase()
    if (PARTICLES.has(word) && at + 1 < slice.length && isStateComplement(slice[at + 1], false))
      continue
    if (isAdverb(piece) && word !== 'still') continue
    if (isStateComplement(piece, at === verbAt + 1)) return at
    return -1
  }
  return -1
}

/**
 * Find the start of the clause heading `verbAt` (walking back over its subject).
 * @param {AnnotatedPiece[]} slice
 * @param {string} masked
 * @param {Sentence} sentence
 * @param {number} verbAt
 * @returns {number}
 */
function clauseStartBeforeVerb(slice, masked, sentence, verbAt) {
  let lead = slice[verbAt].start
  for (let at = verbAt - 1; at >= 0; at--) {
    if (CLAUSE_BREAK.test(masked.slice(slice[at].end, lead))) break
    if (isConjunction(slice, at)) break
    lead = slice[at].start
  }
  return Math.max(sentence.start, lead)
}

/**
 * Extract state-change verb + adjectival complement frames (`she went still`, `comes out small`).
 * @param {AnnotatedPiece[]} slice
 * @param {Sentence} sentence
 * @param {string} masked
 * @returns {FrameHit[]}
 */
function extractVerbCompFrames(slice, sentence, masked) {
  if (hasProperIn(slice)) return []
  /** @type {FrameHit[]} */
  const found = []
  for (let at = 0; at + 1 < slice.length; at++) {
    const verb = slice[at]
    if (!isVerb(verb)) continue
    const verbLemma = lemmaOf(verb)
    if (!STATE_VERB.test(verbLemma)) continue
    const compAt = stateComplementAfter(slice, masked, at)
    if (compAt < 0) continue
    const comp = slice[compAt]
    const compLemma = lemmaOf(comp)
    if (compLemma.length < 3 || DEICTIC_ADJ.has(compLemma)) continue
    const after = slice[compAt + 1]
    if (after && isNoun(after) && WHITESPACE_ONLY.test(masked.slice(comp.end, after.start)))
      continue
    const leadStart = clauseStartBeforeVerb(slice, masked, sentence, at)
    const span = clauseSpanFor(masked, sentence, leadStart, comp.end)
    found.push({
      kind: 'vc',
      key: `vc:${verbLemma}|${compLemma}`,
      ...span,
      sentence,
      headStart: verb.start,
      headEnd: verb.end,
      depStart: comp.start,
      depEnd: comp.end,
    })
  }
  return found
}

/**
 * Extract all narration syntactic frame candidates from a masked lane and its POS pieces.
 * @param {Lane} lane
 * @param {AnnotatedPiece[]} tagged
 * @returns {FrameHit[]}
 */
function framesInLane(lane, tagged) {
  /** @type {FrameHit[]} */
  const found = []
  for (const sentence of sentenceRanges(lane.masked)) {
    if (touchesProtected(lane, sentence.start, sentence.end)) continue
    const slice = tagged.filter(
      (piece) => piece.start >= sentence.start && piece.end <= sentence.end,
    )
    if (slice.length < 2) continue
    found.push(...extractAmodFrames(slice, sentence, lane.masked))
    found.push(...extractSubjectVerbFrames(slice, sentence, lane.masked))
    found.push(...extractVerbCompFrames(slice, sentence, lane.masked))
  }
  return found
}

/**
 * Analyze a prior or user text and extract its syntactic frame keys.
 * @param {string} text
 * @param {string[]} opaqueTags
 * @returns {Promise<Set<string>>}
 */
async function frameKeysOf(text, opaqueTags) {
  const lane = parseMarkup(text, { opaqueTags }).lane(LANES.scorch)
  const ranges = sentenceRanges(lane.masked).filter(
    (sentence) => !touchesProtected(lane, sentence.start, sentence.end),
  )
  if (ranges.length === 0) return new Set()
  const { pieces } = await analyzeSentences(lane.masked, ranges, { structural: false })
  return new Set(
    framesInLane(
      lane,
      pieces.filter((piece) => piece.word),
    ).map(({ key }) => key),
  )
}

/**
 * Collect prior-reply vote counts for keys present in the current reply, excluding user-mentioned keys.
 * @param {FrameHit[]} current
 * @param {string[]} priors
 * @param {readonly string[]} users
 * @param {string[]} opaqueTags
 * @returns {Promise<Map<string, Set<number>>>}
 */
async function frameEvidence(current, priors, users, opaqueTags) {
  const wanted = new Set(current.map(({ key }) => key))
  if (users.length > 0) {
    const userKeys = await Promise.all(users.map((user) => frameKeysOf(user, opaqueTags)))
    for (const keys of userKeys) {
      for (const key of keys) wanted.delete(key)
    }
  }
  /** @type {Map<string, Set<number>>} */
  const evidence = new Map()
  if (wanted.size === 0) return evidence
  const priorSets = await Promise.all(priors.map((prior) => frameKeysOf(prior, opaqueTags)))
  priorSets.forEach((keys, at) => {
    for (const key of keys) {
      if (!wanted.has(key)) continue
      const replies = evidence.get(key)
      if (replies) replies.add(at)
      else evidence.set(key, new Set([at]))
    }
  })
  return evidence
}

/**
 * Index of the UD token overlapping a local character span.
 * @param {UdToken[]} tokens
 * @param {number} start
 * @param {number} end
 * @returns {number}
 */
function tokenIndexAt(tokens, start, end) {
  return tokens.findIndex((token) => token.start < end && start < token.end)
}

/**
 * Verify an `amod` cut against the sentence's UD tree: the adjective must be an
 * `amod` dependent of the following noun with no kept children of its own.
 * @param {FrameHit} hit
 * @param {UdToken[]} tokens
 * @returns {boolean}
 */
function verifyAmodUd(hit, tokens) {
  const offset = hit.sentence.start
  const adjAt = tokenIndexAt(tokens, hit.depStart - offset, hit.depEnd - offset)
  const nounAt = tokenIndexAt(tokens, hit.headStart - offset, hit.headEnd - offset)
  if (adjAt < 0 || nounAt < 0) return false
  const adj = tokens[adjAt]
  const noun = tokens[nounAt]
  if (adj.deprel !== 'amod' || adj.head !== nounAt + 1 || noun.upos !== 'NOUN') return false
  const hasChild = tokens.some((token) => token.head === adjAt + 1 && token.deprel !== 'punct')
  if (hasChild) return false
  return !arcRule(tokens, new Set([adjAt])).promote
}

/**
 * Whether any token inside the clause span introduces a transitive object, proper noun, or clausal complement.
 * @param {UdToken[]} tokens
 * @param {Span} local
 * @returns {boolean}
 */
function hasClauseObjectOrName(tokens, local) {
  return tokens.some(
    (token) =>
      token.start < local.end &&
      local.start < token.end &&
      (token.upos === 'PROPN' ||
        token.deprel === 'obj' ||
        token.deprel === 'iobj' ||
        token.deprel === 'ccomp'),
  )
}

/**
 * Verify a `sv` or `vc` beat cut against UD, action guards, and next-sentence coreference.
 * @param {FrameHit} hit
 * @param {UdToken[]} tokens
 * @param {string} body
 * @param {string} nextBody
 * @param {UdToken[]} nextTokens
 * @returns {boolean}
 */
function verifyClauseUd(hit, tokens, body, nextBody, nextTokens) {
  const offset = hit.sentence.start
  /** @type {Span} */
  const local = { start: hit.start - offset, end: hit.end - offset }
  if (hasClauseObjectOrName(tokens, local)) return false
  if (dropsEvent(tokens, local, body)) return false
  if (nextBody && carriesReference(nextBody, nextTokens) && hasAntecedent(tokens)) return false
  const verbAt = tokenIndexAt(tokens, hit.headStart - offset, hit.headEnd - offset)
  const depAt = tokenIndexAt(tokens, hit.depStart - offset, hit.depEnd - offset)
  if (verbAt < 0 || depAt < 0) return false
  const dep = tokens[depAt]
  if (hit.kind === 'sv') {
    if (!dep.deprel.startsWith('nsubj') || dep.head !== verbAt + 1 || dep.upos !== 'NOUN')
      return false
  } else {
    const okComp =
      dep.head === verbAt + 1 &&
      (dep.deprel === 'xcomp' ||
        dep.deprel === 'acomp' ||
        dep.deprel === 'advmod' ||
        dep.deprel === 'amod')
    if (!okComp) return false
  }
  if (!hit.safeTrim) return true
  /** @type {Set<number>} */
  const deleted = new Set()
  tokens.forEach((token, index) => {
    if (token.start < local.end && local.start < token.end) deleted.add(index)
  })
  return !arcRule(tokens, deleted).promote
}

/**
 * Whether any piece inside `hit` is explicitly ignored by word/lemma ignore rules.
 * @param {FrameHit} hit
 * @param {AnnotatedPiece[]} tagged
 * @param {ReadonlySet<string>} ignored
 * @returns {boolean}
 */
function hitIgnored(hit, tagged, ignored) {
  if (ignored.size === 0) return false
  return tagged.some(
    (piece) =>
      ((piece.start < hit.end && hit.start < piece.end) ||
        (piece.start < hit.headEnd && hit.headStart < piece.end) ||
        (piece.start < hit.depEnd && hit.depStart < piece.end)) &&
      hitMatchesIgnore({ source: 'lemma', lemma: piece.lemma, text: piece.text }, ignored),
  )
}

/**
 * Batch-parse all sentences needed to verify supported frame hits (plus following sentences for antecedent checks).
 * @param {FrameHit[]} supported
 * @param {Sentence[]} allSentences
 * @param {string} masked
 * @param {UdParse} udParse
 * @returns {Promise<Map<number, UdToken[]>>}
 */
async function parseCandidateSentences(supported, allSentences, masked, udParse) {
  /** @type {Set<number>} */
  const needed = new Set()
  for (const hit of supported) {
    const at = allSentences.findIndex(
      (sentence) => sentence.start === hit.sentence.start && sentence.end === hit.sentence.end,
    )
    if (at < 0) continue
    needed.add(at)
    if (hit.kind !== 'amod' && at + 1 < allSentences.length) needed.add(at + 1)
  }
  const indices = [...needed]
  const parsed = await udParse(
    indices.map((at) => masked.slice(allSentences[at].start, allSentences[at].end)),
  )
  /** @type {Map<number, UdToken[]>} */
  const byIndex = new Map()
  indices.forEach((at, pos) => {
    byIndex.set(at, parsed[pos] ?? [])
  })
  return byIndex
}

/**
 * Add chat-local syntactic frame auto-tics (`amod`, `sv`, `vc`) corroborated across recent replies
 * and verified on the current reply with UD.
 * @param {Match[]} kept
 * @param {string[]} priors
 * @param {Settings} settings
 * @param {Lane} lane
 * @param {ReadonlySet<string>} ignored
 * @param {ReadonlySet<string>} authoredPatterns
 * @param {AnnotatedPiece[]} tagged
 * @param {UdParse | undefined} udParse
 * @param {string[]} opaqueTags
 */
async function addFrameTics(
  kept,
  priors,
  settings,
  lane,
  ignored,
  authoredPatterns,
  tagged,
  udParse,
  opaqueTags,
) {
  if (priors.length < MIN_PRIORS || !udParse) return
  const current = framesInLane(lane, tagged)
  if (current.length === 0) return
  const evidence = await frameEvidence(current, priors, settings.ticExclusions ?? [], opaqueTags)
  const supported = current.filter((hit) => (evidence.get(hit.key)?.size ?? 0) >= MIN_PRIORS)
  if (supported.length === 0) return
  const allSentences = sentenceRanges(lane.masked)
  const parsed = await parseCandidateSentences(supported, allSentences, lane.masked, udParse)
  for (const hit of supported) {
    emitVerifiedFrame(
      hit,
      kept,
      allSentences,
      parsed,
      evidence,
      lane,
      tagged,
      ignored,
      authoredPatterns,
    )
  }
}

/**
 * Verify one supported frame hit against UD and push it onto `kept` when clean.
 * @param {FrameHit} hit
 * @param {Match[]} kept
 * @param {Sentence[]} allSentences
 * @param {Map<number, UdToken[]>} parsed
 * @param {Map<string, Set<number>>} evidence
 * @param {Lane} lane
 * @param {AnnotatedPiece[]} tagged
 * @param {ReadonlySet<string>} ignored
 * @param {ReadonlySet<string>} authoredPatterns
 */
function emitVerifiedFrame(
  hit,
  kept,
  allSentences,
  parsed,
  evidence,
  lane,
  tagged,
  ignored,
  authoredPatterns,
) {
  if (kept.some((other) => other.start < hit.end && hit.start < other.end)) return
  if (hitIgnored(hit, tagged, ignored)) return
  const at = allSentences.findIndex(
    (sentence) => sentence.start === hit.sentence.start && sentence.end === hit.sentence.end,
  )
  const tokens = parsed.get(at) ?? []
  if (tokens.length === 0) return
  const body = lane.masked.slice(hit.sentence.start, hit.sentence.end)
  const next = allSentences[at + 1]
  const nextBody = next ? lane.masked.slice(next.start, next.end) : ''
  const ok =
    hit.kind === 'amod'
      ? verifyAmodUd(hit, tokens)
      : verifyClauseUd(hit, tokens, body, nextBody, parsed.get(at + 1) ?? [])
  if (!ok) return
  const surface = lane.masked.slice(hit.start, hit.end)
  const match = tropeHit(hit.start, hit.end, 'auto-frame')
  if (matchIgnored(match, surface, ignored, authoredPatterns, { text: lane.masked })) return
  match.pack = 'body'
  match.tier = 'repeat'
  match.repeatFrom = evidence.get(hit.key)?.values().next().value
  if (hit.safeTrim) match.safeTrim = true
  kept.push(match)
}

export { addFrameTics }
