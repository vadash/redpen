// @ts-strict

// Dependency-triple Snowball Radar: extracts normalized UD triples (head_lemma, deprel, dep_lemma)
// with PROPN -> <CHAR> normalization, weights them by inverse English frequency, and triggers on
// inactive-swipe consensus (>= 2 swipes) or rolling-window burstiness across prior replies.

/** @typedef {import('../core/types.js').AnnotatedPiece} AnnotatedPiece */
/** @typedef {import('../core/types.js').Lane} Lane */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').UdParse} UdParse */
/** @typedef {import('../core/types.js').UdToken} UdToken */
/** @typedef {'amod' | 'clause'} TripleKind */
/** @typedef {{ key: string, kind: TripleKind, head: string, deprel: string, dep: string, weight: number, anatomy: boolean, headIdx: number, depIdx: number, clauseRootIdx: number, start: number, end: number, safeTrim: boolean, independentLead?: boolean }} SnowballTriple */
/** @typedef {{ triggered: boolean, repeatFrom?: number, repeatSwipes?: number, score: number }} SnowballVerdict */

import { englishTop3000 } from '../../3rdparty/english-top-3000-frequency.mjs'
import { LANES, parseMarkup } from '../core/markup.js'
import { overlaps, sentences as sentenceRanges } from '../core/text.js'
import { analyzeSentences } from './pos.js'
import { ANATOMY_NOUNS } from './ud-frames-body.js'
import {
  buildPieceMap,
  childrenOf,
  clauseSpan,
  deprelBase,
  isPunctToken,
  leadingSeparatorStart,
  lemmaOf,
  wordOf,
} from './ud-frames-core.js'

const BURSTINESS_THRESHOLD = 1.8
const ANATOMY_BURST_THRESHOLD = 3.0
const SWIPE_MIN_WEIGHT = 0.45
const SENTENCE_CACHE_LIMIT = 512

const TRAILING_PERIOD = /\.$/u
const COMP_SUFFIX = /(?:er|est)$/u
const DEGREE_WORD = /^(?:more|most|less|least|too|so|very|quite|rather|as|not|no|never)$/iu
const COMPARATIVE_FOLLOW = /^(?:than|as|enough|and|or|but)$/iu
const COORD_LEAD = /,[ \t]*(?:and|or|but)[ \t]+$/iu
const LEAD_QUOTE_MARK = /^["“«*_]+/u
const TERMINAL_MARK = /[.!?…*_"”»]+$/u
const COMMA_BEFORE_COORD = /^[ \t]*,[ \t]*/u

const DEICTIC_ADJ = new Set([
  'left',
  'right',
  'other',
  'another',
  'front',
  'back',
  'upper',
  'lower',
  'inner',
  'outer',
  'top',
  'bottom',
  'next',
  'last',
  'first',
  'second',
  'third',
  'same',
  'own',
  'only',
  'few',
  'many',
  'several',
  'each',
  'every',
  'both',
  'half',
  'more',
  'most',
  'less',
  'least',
  'much',
  'such',
  'certain',
  'various',
  'different',
  'real',
  'main',
  'far',
  'near',
  'close',
  'high',
  'low',
  'wide',
  'deep',
  'past',
  'present',
  'future',
  'old',
  'new',
  'young',
])

const STATE_VERBS = new Set([
  'go',
  'come',
  'fall',
  'stay',
  'grow',
  'turn',
  'remain',
  'sound',
  'feel',
  'look',
  'seem',
  'become',
  'drop',
  'sink',
  'slip',
  'freeze',
])

const STATE_COMP_WORDS = new Set([
  'still',
  'quiet',
  'silent',
  'flat',
  'shut',
  'limp',
  'rigid',
  'taut',
  'stiff',
  'small',
  'hoarse',
  'rough',
  'raw',
  'dry',
  'cold',
  'pale',
  'white',
  'tight',
  'thin',
  'hollow',
  'blank',
  'empty',
  'dead',
  'numb',
  'heavy',
  'thick',
  'sharp',
  'soft',
  'low',
  'wide',
])

const DIRECTIONAL_ADVS = new Set([
  'outside',
  'inside',
  'home',
  'upstairs',
  'downstairs',
  'back',
  'away',
  'in',
  'out',
  'up',
  'down',
  'there',
  'here',
  'forward',
  'ahead',
  'around',
  'over',
  'through',
  'across',
  'along',
  'off',
  'on',
])

const GESTURE_SHAPES = new Set([
  'circle',
  'pattern',
  'rhythm',
  'beat',
  'arc',
  'spiral',
  'line',
  'sigh',
  'breath',
  'laugh',
  'chuckle',
  'smile',
  'smirk',
  'gaze',
  'stare',
  'glance',
  'silence',
  'pause',
])

const GENERIC_LEMMAS = new Set([
  '<CHAR>',
  'be',
  'have',
  'do',
  'say',
  'get',
  'make',
  'take',
  'see',
  'know',
  'think',
  'want',
  'give',
  'use',
  'find',
  'tell',
  'ask',
])

/** @type {Map<string, number>} */
const FREQ_RANK = new Map()
englishTop3000.forEach((word, rank) => {
  const key = word.toLowerCase().replace(TRAILING_PERIOD, '')
  if (key && !FREQ_RANK.has(key)) FREQ_RANK.set(key, rank)
})
const LOG_MAX_RANK = Math.log1p(englishTop3000.length)

/** @type {Map<string, ReadonlySet<string>>} */
const sentenceTripleCache = new Map()

/**
 * Inverse-frequency rarity weight of one normalized lemma using the top-3000 English rank list.
 * @param {string} lemma
 * @returns {number}
 */
function wordRarity(lemma) {
  if (GENERIC_LEMMAS.has(lemma)) return 0.15
  const rank = FREQ_RANK.get(lemma)
  if (rank === undefined) return 1.35
  return 0.3 + 0.7 * (Math.log1p(rank) / LOG_MAX_RANK)
}

/**
 * Inverse-frequency weight of one dependency triple `(head, deprel, dep)`.
 * @param {string} head
 * @param {string} deprel
 * @param {string} dep
 * @param {boolean} anatomy
 * @returns {number}
 */
function tripleWeight(head, deprel, dep, anatomy) {
  const headR = deprel === 'state' && STATE_VERBS.has(head) ? 0.85 : wordRarity(head)
  const depR = wordRarity(dep)
  return headR * depR * (anatomy ? 1.15 : 1)
}

/**
 * Normalized lemma of a UD token, collapsing proper nouns to `<CHAR>`.
 * @param {UdToken} token
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @returns {string}
 */
function normLemma(token, pieceMap) {
  if (token.upos === 'PROPN') return '<CHAR>'
  return lemmaOf(token, pieceMap)
}

/**
 * Whether a verb at `verbIdx` has a concrete non-anatomy/non-gesture direct object, `iobj`, or `ccomp`.
 * @param {readonly UdToken[]} tokens
 * @param {number} verbIdx
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @returns {boolean}
 */
function hasSceneObject(tokens, verbIdx, pieceMap) {
  for (const child of childrenOf(tokens, verbIdx)) {
    const base = deprelBase(tokens[child])
    if (base === 'iobj' || base === 'ccomp') return true
    if (base === 'obj') {
      const lemma = lemmaOf(tokens[child], pieceMap)
      if (!ANATOMY_NOUNS.has(lemma) && !GESTURE_SHAPES.has(lemma)) return true
    }
  }
  return false
}

/**
 * Whether `verbIdx` has a coordinated verb child that shares its subject (deleting `verbIdx` would strand the tail).
 * @param {readonly UdToken[]} tokens
 * @param {number} verbIdx
 * @returns {boolean}
 */
function hasSharedSubjectConj(tokens, verbIdx) {
  for (const child of childrenOf(tokens, verbIdx, 'conj')) {
    if (tokens[child].upos !== 'VERB') continue
    const hasOwnSubj = childrenOf(tokens, child).some((c) => deprelBase(tokens[c]) === 'nsubj')
    if (!hasOwnSubj) return true
  }
  return false
}

/**
 * Whether `verbIdx` has an independent coordinated clause (`... and the only thing ...`) starting after it.
 * @param {readonly UdToken[]} tokens
 * @param {number} verbIdx
 * @returns {number | null}
 */
function independentConjStart(tokens, verbIdx) {
  for (const child of childrenOf(tokens, verbIdx, 'conj')) {
    if (tokens[child].start <= tokens[verbIdx].end) continue
    const hasOwnSubj = childrenOf(tokens, child).some((c) => deprelBase(tokens[c]) === 'nsubj')
    if (!hasOwnSubj) continue
    const [cc] = childrenOf(tokens, child, 'cc')
    return cc !== undefined ? tokens[cc].start : tokens[child].start
  }
  return null
}

/**
 * Inner content bounds `[start, end]` of a sentence without outer quote/emphasis/terminal marks.
 * @param {string} masked
 * @param {Sentence} sentence
 * @returns {{ start: number, end: number }}
 */
function contentBounds(masked, sentence) {
  const raw = masked.slice(sentence.start, sentence.end)
  const ws = raw.length - raw.trimStart().length
  const lead = LEAD_QUOTE_MARK.exec(raw.trimStart())?.[0].length ?? 0
  const start = sentence.start + ws + lead
  const end = sentence.start + raw.replace(TERMINAL_MARK, '').trimEnd().length
  return { start, end: Math.max(start, end) }
}

/**
 * Compute cut span and `safeTrim` for a clause-level snowball triple rooted at `rootIdx`.
 * @param {readonly UdToken[]} tokens
 * @param {number} rootIdx
 * @param {string} masked
 * @param {Sentence} sentence
 * @returns {{ start: number, end: number, safeTrim: boolean, independentLead: boolean } | null}
 */
function clauseCutSpan(tokens, rootIdx, masked, sentence) {
  if (hasSharedSubjectConj(tokens, rootIdx)) return null
  const raw = clauseSpan(tokens, rootIdx, masked, sentence, {
    stopConj: true,
    attachSep: false,
  })
  if (!raw) return null
  const bounds = contentBounds(masked, sentence)
  const conjAt = independentConjStart(tokens, rootIdx)
  if (conjAt !== null && raw.start <= bounds.start + 1 && conjAt > raw.end) {
    const gap = masked.slice(raw.end, conjAt)
    const commaMatch = COMMA_BEFORE_COORD.exec(gap)
    const end = commaMatch ? raw.end + commaMatch[0].length : raw.end
    return { start: raw.start, end, safeTrim: true, independentLead: true }
  }
  if (raw.start > bounds.start) {
    const sep = leadingSeparatorStart(masked, bounds.start, raw.start)
    if (sep.attached)
      return { start: sep.start, end: raw.end, safeTrim: true, independentLead: false }
    const before = masked.slice(bounds.start, raw.start)
    const coord = COORD_LEAD.exec(before)
    if (coord) {
      return {
        start: raw.start - coord[0].length,
        end: raw.end,
        safeTrim: true,
        independentLead: false,
      }
    }
  }
  const coversWhole = raw.start <= bounds.start + 1 && raw.end >= bounds.end - 1
  return { start: raw.start, end: raw.end, safeTrim: !coversWhole, independentLead: false }
}

/**
 * Extract an optional pre-nominal `amod` triple when `depIdx` is a trimmable adjective on a determined noun.
 * @param {readonly UdToken[]} tokens
 * @param {number} depIdx
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @returns {SnowballTriple | null}
 */
function amodTripleAt(tokens, depIdx, pieceMap) {
  const dep = tokens[depIdx]
  if (dep.deprel !== 'amod' || dep.upos !== 'ADJ' || dep.head <= 0) return null
  const headIdx = dep.head - 1
  const head = tokens[headIdx]
  if (head?.upos !== 'NOUN' || dep.end > head.start) return null
  const hasDet = childrenOf(tokens, headIdx).some(
    (c) => tokens[c].deprel === 'det' || tokens[c].deprel === 'nmod:poss',
  )
  if (!hasDet) return null
  const depWord = wordOf(dep)
  const depLemma = normLemma(dep, pieceMap)
  const headLemma = normLemma(head, pieceMap)
  if (DEICTIC_ADJ.has(depWord) || DEICTIC_ADJ.has(depLemma) || COMP_SUFFIX.test(depWord)) {
    return null
  }
  const prev = tokens[depIdx - 1]
  if (prev && DEGREE_WORD.test(wordOf(prev))) return null
  const next = tokens[depIdx + 1]
  if (next && COMPARATIVE_FOLLOW.test(wordOf(next))) return null
  const hasModOrConj = childrenOf(tokens, depIdx).some((c) => {
    const base = deprelBase(tokens[c])
    return base === 'conj' || base === 'cc' || base === 'advmod'
  })
  if (hasModOrConj) return null
  const anatomy = ANATOMY_NOUNS.has(headLemma)
  return {
    key: `amod:${headLemma}|${depLemma}`,
    kind: 'amod',
    head: headLemma,
    deprel: 'amod',
    dep: depLemma,
    weight: tripleWeight(headLemma, 'amod', depLemma, anatomy),
    anatomy,
    headIdx,
    depIdx,
    clauseRootIdx: headIdx,
    start: dep.start,
    end: dep.end,
    safeTrim: true,
  }
}

/**
 * Classify a clause-level dependency relation (`nsubj`, `obj`, `obl`, or `state`), or `null` when ineligible.
 * @param {UdToken} dep
 * @param {string} base
 * @param {string} headLemma
 * @param {string} depLemma
 * @param {string} depWord
 * @returns {string | null}
 */
function classifyClauseRel(dep, base, headLemma, depLemma, depWord) {
  if (base === 'nsubj' && dep.upos === 'NOUN') return 'nsubj'
  if (base === 'obj' && dep.upos === 'NOUN') {
    return ANATOMY_NOUNS.has(depLemma) || GESTURE_SHAPES.has(depLemma) ? 'obj' : null
  }
  if (base === 'obl' && dep.upos === 'NOUN') {
    return ANATOMY_NOUNS.has(depLemma) || GESTURE_SHAPES.has(depLemma) ? 'obl' : null
  }
  const stateRel = base === 'xcomp' || base === 'acomp' || base === 'advmod' || base === 'amod'
  if (
    stateRel &&
    STATE_VERBS.has(headLemma) &&
    !DIRECTIONAL_ADVS.has(depWord) &&
    (dep.upos === 'ADJ' || STATE_COMP_WORDS.has(depWord))
  ) {
    return 'state'
  }
  return null
}

/**
 * Extract one clause-level triple (`nsubj`, `obj`, `state`, `obl`) if `depIdx` qualifies.
 * @param {readonly UdToken[]} tokens
 * @param {number} depIdx
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} masked
 * @param {Sentence} sentence
 * @returns {SnowballTriple | null}
 */
function clauseTripleAt(tokens, depIdx, pieceMap, masked, sentence) {
  const dep = tokens[depIdx]
  if (dep.head <= 0) return null
  const headIdx = dep.head - 1
  const head = tokens[headIdx]
  if (head?.upos !== 'VERB' || hasSceneObject(tokens, headIdx, pieceMap)) return null
  const headLemma = normLemma(head, pieceMap)
  const depLemma = normLemma(dep, pieceMap)
  const rel = classifyClauseRel(dep, deprelBase(dep), headLemma, depLemma, wordOf(dep))
  if (!rel) return null
  const span = clauseCutSpan(tokens, headIdx, masked, sentence)
  if (!span) return null
  const anatomy =
    ANATOMY_NOUNS.has(headLemma) || ANATOMY_NOUNS.has(depLemma) || GESTURE_SHAPES.has(depLemma)
  return {
    key: `${rel}:${headLemma}|${depLemma}`,
    kind: 'clause',
    head: headLemma,
    deprel: rel,
    dep: depLemma,
    weight: tripleWeight(headLemma, rel, depLemma, anatomy),
    anatomy,
    headIdx,
    depIdx,
    clauseRootIdx: headIdx,
    start: span.start,
    end: span.end,
    safeTrim: span.safeTrim,
    independentLead: span.independentLead,
  }
}

/**
 * Extract all normalized UD dependency triples from one parsed narration sentence.
 * @param {readonly UdToken[]} tokens
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} masked
 * @param {Sentence} sentence
 * @returns {SnowballTriple[]}
 */
function extractSentenceTriples(tokens, pieceMap, masked, sentence) {
  /** @type {SnowballTriple[]} */
  const out = []
  for (let i = 0; i < tokens.length; i++) {
    if (isPunctToken(tokens[i])) continue
    const amod = amodTripleAt(tokens, i, pieceMap)
    if (amod) {
      out.push(amod)
      continue
    }
    const clause = clauseTripleAt(tokens, i, pieceMap, masked, sentence)
    if (clause) out.push(clause)
  }
  return out
}

/**
 * Store one sentence's triple key set in the bounded LRU cache.
 * @param {string} text
 * @param {ReadonlySet<string>} keys
 */
function cacheSentenceKeys(text, keys) {
  if (sentenceTripleCache.has(text)) sentenceTripleCache.delete(text)
  sentenceTripleCache.set(text, keys)
  if (sentenceTripleCache.size > SENTENCE_CACHE_LIMIT) {
    const oldest = sentenceTripleCache.keys().next().value
    if (oldest !== undefined) sentenceTripleCache.delete(oldest)
  }
}

/**
 * Build a cheap stem pre-filter regex from the current reply's triple lemmas so unrelated
 * prior/swipe sentences never incur UD parses.
 * @param {readonly SnowballTriple[]} triples
 * @returns {RegExp | null}
 */
function stemFilterFor(triples) {
  /** @type {Set<string>} */
  const stems = new Set()
  for (const { head, dep } of triples) {
    if (head.length >= 3 && head !== '<CHAR>') stems.add(head.slice(0, 3))
    if (dep.length >= 3 && dep !== '<CHAR>') stems.add(dep.slice(0, 3))
  }
  if (stems.size === 0) return null
  const escaped = [...stems].map((s) => s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'))
  return new RegExp(`\\b(?:${escaped.join('|')})`, 'iu')
}

/**
 * Extract clean narration (or all-text for user exclusions) candidate sentences from one text.
 * @param {string} text
 * @param {string[] | string | undefined} opaqueTags
 * @param {RegExp} stemRe
 * @param {boolean} allowQuotes
 * @returns {string[]}
 */
function candidateSentencesOf(text, opaqueTags, stemRe, allowQuotes) {
  if (typeof text !== 'string' || !text.trim()) return []
  const lane = parseMarkup(text, { opaqueTags }).lane(LANES.scorch)
  /** @type {string[]} */
  const out = []
  for (const { start, end } of sentenceRanges(lane.masked)) {
    if (
      !allowQuotes &&
      (lane.quotes.some(([a, b]) => overlaps(start, end, a, b)) ||
        lane.statuses.some(([a, b]) => overlaps(start, end, a, b)) ||
        lane.opaqueRanges.some(([a, b]) => overlaps(start, end, a, b)) ||
        lane.skipRanges.some(([a, b]) => overlaps(start, end, a, b)))
    ) {
      continue
    }
    const slice = lane.masked.slice(start, end).trim()
    if (slice && stemRe.test(slice)) out.push(slice)
  }
  return out
}

/**
 * Ensure every unique uncached sentence in `pool` is UD-parsed and cached in one batched call.
 * @param {readonly string[]} pool
 * @param {UdParse} udParse
 */
async function warmSentenceCache(pool, udParse) {
  const missing = [...new Set(pool)].filter((s) => !sentenceTripleCache.has(s))
  if (missing.length === 0) return
  const [parsedList, taggedList] = await Promise.all([
    udParse(missing),
    Promise.all(
      missing.map((s) => analyzeSentences(s, [{ start: 0, end: s.length }], { structural: false })),
    ),
  ])
  missing.forEach((slice, at) => {
    const tokens = parsedList[at] ?? []
    const pieceMap = buildPieceMap(taggedList[at]?.pieces ?? [])
    const triples = extractSentenceTriples(tokens, pieceMap, slice, { start: 0, end: slice.length })
    cacheSentenceKeys(slice, new Set(triples.map((t) => t.key)))
  })
}

/**
 * Union of cached triple keys appearing across a list of candidate sentences.
 * @param {readonly string[]} slices
 * @returns {Set<string>}
 */
function keysFromSlices(slices) {
  /** @type {Set<string>} */
  const keys = new Set()
  for (const slice of slices) {
    const hit = sentenceTripleCache.get(slice)
    if (!hit) continue
    for (const key of hit) keys.add(key)
  }
  return keys
}

/**
 * Evaluate whether one triple is triggered by inactive-swipe consensus or rolling-window burstiness.
 * @param {SnowballTriple} triple
 * @param {{ count: number, first: number } | undefined} priorVote
 * @param {number} swipeCount
 * @param {ReadonlySet<string>} userKeys
 * @param {number} [minPriors]
 * @param {number} [burstThreshold]
 * @returns {SnowballVerdict}
 */
function evaluateSnowball(
  triple,
  priorVote,
  swipeCount,
  userKeys,
  minPriors = 3,
  burstThreshold = BURSTINESS_THRESHOLD,
) {
  if (userKeys.has(triple.key)) return { triggered: false, score: 0 }
  if (swipeCount >= 2 && triple.weight >= SWIPE_MIN_WEIGHT) {
    return { triggered: true, repeatSwipes: swipeCount, score: swipeCount * triple.weight }
  }
  if (!priorVote) return { triggered: false, score: 0 }
  const burstiness = priorVote.count * triple.weight
  if (priorVote.count >= minPriors && burstiness >= burstThreshold) {
    return { triggered: true, repeatFrom: priorVote.first, score: burstiness }
  }
  if (triple.anatomy && priorVote.count >= 2 && burstiness >= ANATOMY_BURST_THRESHOLD) {
    return { triggered: true, repeatFrom: priorVote.first, score: burstiness }
  }
  return { triggered: false, score: burstiness }
}

/**
 * Collect prior-reply votes, inactive-swipe consensus, and user exclusions for `currentTriples`
 * in one batched UD call (with sentence-level LRU caching).
 * @param {{ currentTriples: readonly SnowballTriple[], priors: readonly string[], alternateSwipes: readonly string[], userExclusions: readonly string[], opaqueTags?: string | string[], udParse: UdParse, sliceOf?: (text: string, stemRe: RegExp) => string[], minPriors?: number, burstThreshold?: number }} input
 * @returns {Promise<{ verdicts: Map<string, SnowballVerdict>, userKeys: Set<string> }>}
 */
async function collectSnowballEvidence({
  currentTriples,
  priors,
  alternateSwipes,
  userExclusions,
  opaqueTags,
  udParse,
  sliceOf,
  minPriors = 3,
  burstThreshold = BURSTINESS_THRESHOLD,
}) {
  /** @type {Map<string, SnowballVerdict>} */
  const verdicts = new Map()
  /** @type {Set<string>} */
  const userKeys = new Set()
  if (currentTriples.length === 0) return { verdicts, userKeys }
  const stemRe = stemFilterFor(currentTriples)
  if (!stemRe) return { verdicts, userKeys }
  const extract = sliceOf ?? ((text, re) => candidateSentencesOf(text, opaqueTags, re, false))
  const priorSlices = priors.map((text) => extract(text, stemRe))
  const swipeSlices = alternateSwipes.map((text) => extract(text, stemRe))
  const userSlices = userExclusions.map((text) =>
    candidateSentencesOf(text, opaqueTags, stemRe, true),
  )

  const allPool = [...priorSlices.flat(), ...swipeSlices.flat(), ...userSlices.flat()]
  await warmSentenceCache(allPool, udParse)
  for (const slices of userSlices) {
    for (const key of keysFromSlices(slices)) userKeys.add(key)
  }
  /** @type {Map<string, { count: number, first: number }>} */
  const priorVotes = new Map()
  priorSlices.forEach((slices, at) => {
    for (const key of keysFromSlices(slices)) {
      const entry = priorVotes.get(key)
      if (entry) entry.count++
      else priorVotes.set(key, { count: 1, first: at })
    }
  })
  /** @type {Map<string, number>} */
  const swipeVotes = new Map()
  for (const slices of swipeSlices) {
    for (const key of keysFromSlices(slices)) {
      swipeVotes.set(key, (swipeVotes.get(key) ?? 0) + 1)
    }
  }
  for (const triple of currentTriples) {
    if (verdicts.has(triple.key)) continue
    verdicts.set(
      triple.key,
      evaluateSnowball(
        triple,
        priorVotes.get(triple.key),
        swipeVotes.get(triple.key) ?? 0,
        userKeys,
        minPriors,
        burstThreshold,
      ),
    )
  }
  return { verdicts, userKeys }
}

/** Clear the sentence-level snowball triple cache. */
function clearSnowballCache() {
  sentenceTripleCache.clear()
}

export {
  ANATOMY_BURST_THRESHOLD,
  BURSTINESS_THRESHOLD,
  SWIPE_MIN_WEIGHT,
  clearSnowballCache,
  collectSnowballEvidence,
  evaluateSnowball,
  extractSentenceTriples,
  tripleWeight,
  wordRarity,
}
