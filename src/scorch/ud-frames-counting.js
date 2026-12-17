// @ts-strict

// Counting and tallying UD dependency frames: scorekeeping nouns, counting verbs,
// copular/resultative count verdicts, and within-sentence/cross-sentence numeral echoes.

/** @typedef {import('../core/types.js').AnnotatedPiece} AnnotatedPiece */
/** @typedef {import('../core/types.js').FrameHit} FrameHit */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').UdToken} UdToken */

import {
  childrenOf,
  clauseSpan,
  deprelBase,
  isCompoundNumPart,
  isPunctToken,
  lemmaOf,
  numValue,
  subtreeSpan,
  wordOf,
} from './ud-frames-core.js'

const SCORE_NOUNS = new Set([
  'count',
  'tally',
  'score',
  'scoreboard',
  'scorecard',
  'strike',
  'strikeout',
  'occasion',
  'mark',
  'notch',
  'point',
  'infraction',
  'warning',
  'deflection',
  'round',
  'concession',
  'demerit',
  'excuse',
  'interruption',
  'hesitation',
  'apology',
  'contradiction',
  'evasion',
  'flinch',
  'lie',
])
const SCORE_CONTEXT_VERBS = new Set([
  'be',
  'make',
  'hit',
  'reach',
  'put',
  'bring',
  'push',
  'count',
  'tally',
  'keep',
  'add',
  'mark',
  'chalk',
  'stand',
  'tick',
  'consider',
])
const COUNTING_VERBS = new Set(['count', 'tally', 'tabulate', 'enumerate', 'strike'])
const VERDICT_SUBJ = new Set(['that', 'this', 'it', 'we', 'you', 'there'])
const VERDICT_VERBS = new Set(['be', 'make', 'hit', 'reach', 'put', 'bring', 'push'])
const TOTAL_NOUNS = new Set(['total', 'count', 'tally', 'score'])
const NOW_ADVS = new Set(['now', 'today', 'already'])
const TIME_PREPS = new Set(['at', 'around', 'before', 'after', 'by', 'past', 'until', 'since'])
const CLOCK_SUFFIX = new Set(['am', 'pm', "o'clock"])
const AGE_SUBJ = new Set(['she', 'he', 'i'])
const PLURAL_AGE_SUBJ = new Set(['you', 'we', 'they'])
const NEG_WORDS = new Set(['not', "n't", 'never', 'no', 'nobody'])
const EXCLUDED_UNIT = new Set([
  'dollar',
  'cent',
  'euro',
  'pound',
  'bill',
  'coin',
  'minute',
  'hour',
  'second',
  'day',
  'week',
  'month',
  'year',
  'decade',
  'block',
  'mile',
  'kilometer',
  'kilometre',
  'meter',
  'metre',
  'foot',
  'inch',
  'yard',
  'floor',
  'page',
  'room',
  'degree',
  'percent',
  'box',
  'cup',
  'mug',
  'coffee',
  'muffin',
  'horse',
  'hanger',
  'piece',
  'slice',
  'bunch',
  'apple',
  'bottle',
  'chair',
  'car',
  'step',
  'knock',
  'road',
  'belt',
  'am',
  'pm',
  'o',
  "o'clock",
])
const ORDINARY_COUNT_OBJS = new Set([
  'dollar',
  'bill',
  'coin',
  'change',
  'cash',
  'money',
  'penny',
  'horse',
  'sheep',
  'head',
  'box',
  'chair',
  'ticket',
  'vote',
  'card',
  'step',
  'second',
  'minute',
  'hour',
  'day',
  'year',
  'egg',
  'apple',
  'bag',
  'bottle',
])
const COUNT_ECHO_UNITS = new Set([
  'time',
  'occasion',
  'stop',
  'day',
  'week',
  'hour',
  'minute',
  'round',
  'step',
  'strike',
  'warning',
  'excuse',
  'lie',
])
const ECHO_ALLOWED_TAILS = new Set(['i', 'for', 'in', 'that', 'this', 'it', 'and', 'without'])
const ECHO_BOUNDARY = /[.!?,;—–]/u

/**
 * Locate the clause root (verb or copular predicate) owning token `idx`.
 * @param {readonly UdToken[]} tokens
 * @param {number} idx
 * @returns {number}
 */
function clauseRootOf(tokens, idx) {
  let at = idx
  for (let steps = tokens.length; steps > 0 && at >= 0; steps--) {
    const token = tokens[at]
    if (
      token.head === 0 ||
      token.upos === 'VERB' ||
      childrenOf(tokens, at, 'cop').length > 0 ||
      deprelBase(token) === 'parataxis' ||
      deprelBase(token) === 'conj'
    ) {
      return at
    }
    at = token.head - 1
  }
  return idx
}

/**
 * Whether a token at `idx` is part of a clock time (`at six thirty`, `at 3:00`, `at seven`, `by like two`).
 * @param {readonly UdToken[]} tokens
 * @param {number} idx
 * @returns {boolean}
 */
function isClockTime(tokens, idx) {
  const token = tokens[idx]
  if (token.text.includes(':')) return true
  const cases = childrenOf(tokens, idx, 'case').map((c) => wordOf(tokens[c]))
  if (cases.some((prep) => TIME_PREPS.has(prep))) {
    const val = numValue(tokens, idx)
    if (val !== null && val >= 1 && val <= 12) return true
  }
  const next = tokens[idx + 1]
  if (next && CLOCK_SUFFIX.has(wordOf(next))) return true
  return childrenOf(tokens, idx).some(
    (c) => tokens[c].upos === 'NUM' && deprelBase(tokens[c]) === 'nmod',
  )
}

/**
 * Whether a bare numeral at `idx` is an informal relative-time offset (`in 45`, `in 10`, `in five`).
 * @param {readonly UdToken[]} tokens
 * @param {number} idx
 * @returns {boolean}
 */
function isRelativeTime(tokens, idx) {
  if (!childrenOf(tokens, idx, 'case').some((c) => wordOf(tokens[c]) === 'in')) return false
  const val = numValue(tokens, idx)
  return val !== null && val >= 1
}

/**
 * Whether `idx` is an age predicate (`She was nineteen when...`, `You're twenty-five`, `He turns twenty-eight`).
 * @param {readonly UdToken[]} tokens
 * @param {number} idx
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @returns {boolean}
 */
function isAgePredicate(tokens, idx, pieceMap) {
  const [subIdx] = childrenOf(tokens, idx, 'nsubj')
  if (subIdx === undefined) return false
  const sub = tokens[subIdx]
  const subWord = wordOf(sub)
  const val = numValue(tokens, idx)
  if (sub.upos === 'PROPN' || AGE_SUBJ.has(subWord)) {
    if (val !== null && val >= 5 && val <= 99) return true
  }
  if (
    PLURAL_AGE_SUBJ.has(subWord) &&
    childrenOf(tokens, idx, 'cop').length > 0 &&
    childrenOf(tokens, idx, 'case').length === 0 &&
    val !== null &&
    val >= 10 &&
    val <= 99
  ) {
    return true
  }
  return lemmaOf(tokens[idx], pieceMap) === 'turn'
}

/**
 * Build a counting frame hit from a clause root.
 * @param {readonly UdToken[]} tokens
 * @param {number} rootIdx
 * @param {string} masked
 * @param {Sentence} sentence
 * @returns {FrameHit | null}
 */
function makeCountingHit(tokens, rootIdx, masked, sentence) {
  const span = clauseSpan(tokens, rootIdx, masked, sentence, {
    stopConj: true,
    attachSep: rootIdx > 0 && tokens[rootIdx].head !== 0,
  })
  if (!span) return null
  return {
    start: span.start,
    end: span.end,
    pack: 'counting',
    family: 'ud-counting',
    tier: 'first',
    safeTrim: span.attached,
  }
}

/**
 * Match NUM modifying a scorekeeping noun (`four deflections`, `strike two`, `point one`).
 * @param {readonly UdToken[]} tokens
 * @param {number} numIdx
 * @param {number} headIdx
 * @param {number} rootIdx
 * @param {string} headLemma
 * @param {string} masked
 * @param {Sentence} sentence
 * @returns {FrameHit | null}
 */
function scoreNounHit(tokens, numIdx, headIdx, rootIdx, headLemma, masked, sentence) {
  if (!SCORE_NOUNS.has(headLemma)) return null
  if (childrenOf(tokens, numIdx, 'case').length > 0) return null
  const headCases = childrenOf(tokens, headIdx, 'case').map((c) => wordOf(tokens[c]))
  if (headLemma === 'score' && masked.toLowerCase().includes('halftime')) return null
  if (headLemma === 'point' && headCases.includes('at')) return null
  if (headLemma === 'occasion' && headCases.includes('on')) return null
  if (headLemma === 'strike' && childrenOf(tokens, numIdx, 'nmod').length > 0) return null
  return makeCountingHit(tokens, rootIdx, masked, sentence)
}

/**
 * Match `count/tally` verb + NUM while sparing literal money/time/inventory counts.
 * @param {readonly UdToken[]} tokens
 * @param {number} numIdx
 * @param {number} headIdx
 * @param {number} rootIdx
 * @param {string} headLemma
 * @param {string} rootLemma
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} masked
 * @param {Sentence} sentence
 * @returns {FrameHit | null}
 */
function countVerbHit(
  tokens,
  numIdx,
  headIdx,
  rootIdx,
  headLemma,
  rootLemma,
  pieceMap,
  masked,
  sentence,
) {
  let verbIdx = -1
  if (COUNTING_VERBS.has(rootLemma) && tokens[rootIdx].upos === 'VERB') verbIdx = rootIdx
  else if (COUNTING_VERBS.has(headLemma) && headIdx >= 0 && tokens[headIdx].upos === 'VERB')
    verbIdx = headIdx
  if (verbIdx < 0) return null
  if (childrenOf(tokens, verbIdx, 'compound').some((c) => wordOf(tokens[c]) === 'out')) return null
  if (childrenOf(tokens, numIdx, 'case').some((c) => ['to', 'on'].includes(wordOf(tokens[c]))))
    return null
  if (lemmaOf(tokens[verbIdx], pieceMap) === 'strike') {
    if (childrenOf(tokens, numIdx, 'nmod').length > 0) return null
    if (childrenOf(tokens, verbIdx, 'obj').some((obj) => obj !== numIdx)) return null
  }
  if (headIdx >= 0 && headIdx !== verbIdx && ORDINARY_COUNT_OBJS.has(headLemma)) return null
  const [objIdx] = childrenOf(tokens, verbIdx, 'obj')
  if (objIdx !== undefined && ORDINARY_COUNT_OBJS.has(lemmaOf(tokens[objIdx], pieceMap)))
    return null
  return makeCountingHit(tokens, verbIdx, masked, sentence)
}

/**
 * Match `NUM times` or `running total to NUM` in scorekeeping clauses.
 * @param {readonly UdToken[]} tokens
 * @param {number} headIdx
 * @param {number} rootIdx
 * @param {string} headLemma
 * @param {string} rootLemma
 * @param {string} masked
 * @param {Sentence} sentence
 * @returns {FrameHit | null}
 */
function timeOrTotalHit(tokens, headIdx, rootIdx, headLemma, rootLemma, masked, sentence) {
  if (headLemma === 'time') {
    const hasCop = childrenOf(tokens, rootIdx, 'cop').length > 0
    const hasScoreVerb = SCORE_CONTEXT_VERBS.has(rootLemma) || hasCop
    const isFragment = rootIdx === headIdx && childrenOf(tokens, headIdx, 'nsubj').length === 0
    const hasSignal =
      childrenOf(tokens, headIdx, 'advmod').some((c) => NOW_ADVS.has(wordOf(tokens[c]))) ||
      childrenOf(tokens, headIdx, 'parataxis').length > 0
    if (!hasScoreVerb && !(isFragment && hasSignal)) return null
    return makeCountingHit(tokens, rootIdx, masked, sentence)
  }
  if (TOTAL_NOUNS.has(headLemma) && SCORE_CONTEXT_VERBS.has(rootLemma)) {
    return makeCountingHit(tokens, rootIdx, masked, sentence)
  }
  return null
}

/**
 * Match copular or resultative count verdicts (`That was three`, `That brought the total to 31`).
 * @param {readonly UdToken[]} tokens
 * @param {number} numIdx
 * @param {number} headIdx
 * @param {number} rootIdx
 * @param {string} headLemma
 * @param {string} rootLemma
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} masked
 * @param {Sentence} sentence
 * @returns {FrameHit | null}
 */
function verdictNumHit(
  tokens,
  numIdx,
  headIdx,
  rootIdx,
  headLemma,
  rootLemma,
  pieceMap,
  masked,
  sentence,
) {
  const token = tokens[numIdx]
  const isCopPred =
    childrenOf(tokens, numIdx, 'cop').length > 0 ||
    (VERDICT_VERBS.has(rootLemma) &&
      (deprelBase(token) === 'obj' || deprelBase(token) === 'obl' || numIdx === rootIdx))
  if (!isCopPred || isAgePredicate(tokens, numIdx, pieceMap)) return null
  const [subjIdx] = childrenOf(tokens, rootIdx, 'nsubj')
  const subjWord = subjIdx !== undefined ? wordOf(tokens[subjIdx]) : ''
  const isTotalTransfer =
    (rootLemma === 'bring' || rootLemma === 'push') &&
    childrenOf(tokens, rootIdx, 'obj').some((o) => TOTAL_NOUNS.has(lemmaOf(tokens[o], pieceMap)))
  if (isTotalTransfer) return makeCountingHit(tokens, rootIdx, masked, sentence)
  if (!VERDICT_SUBJ.has(subjWord) || EXCLUDED_UNIT.has(headLemma)) return null
  const head = headIdx >= 0 ? tokens[headIdx] : undefined
  if (
    head &&
    headIdx !== rootIdx &&
    head.upos === 'NOUN' &&
    !SCORE_NOUNS.has(headLemma) &&
    headLemma !== 'time'
  ) {
    return null
  }
  return makeCountingHit(tokens, rootIdx, masked, sentence)
}

/**
 * Evaluate one numeral token across all counting sub-patterns.
 * @param {readonly UdToken[]} tokens
 * @param {number} numIdx
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} masked
 * @param {Sentence} sentence
 * @returns {FrameHit | null}
 */
function countingNumHit(tokens, numIdx, pieceMap, masked, sentence) {
  if (
    isCompoundNumPart(tokens, numIdx) ||
    isClockTime(tokens, numIdx) ||
    isRelativeTime(tokens, numIdx)
  )
    return null
  const headIdx = tokens[numIdx].head - 1
  const headToken = headIdx >= 0 ? tokens[headIdx] : undefined
  const headLemma = headToken ? lemmaOf(headToken, pieceMap) : ''
  const nounHeadLemma = headToken?.upos === 'NOUN' ? headLemma : ''
  const rootIdx = clauseRootOf(tokens, numIdx)
  const rootLemma = lemmaOf(tokens[rootIdx], pieceMap)
  return (
    scoreNounHit(tokens, numIdx, headIdx, rootIdx, nounHeadLemma, masked, sentence) ??
    countVerbHit(
      tokens,
      numIdx,
      headIdx,
      rootIdx,
      headLemma,
      rootLemma,
      pieceMap,
      masked,
      sentence,
    ) ??
    timeOrTotalHit(tokens, headIdx, rootIdx, nounHeadLemma, rootLemma, masked, sentence) ??
    verdictNumHit(
      tokens,
      numIdx,
      headIdx,
      rootIdx,
      headLemma,
      rootLemma,
      pieceMap,
      masked,
      sentence,
    )
  )
}

/**
 * Whether two same-value numerals in one sentence form a rhetorical count echo rather than ordinary prose.
 * @param {readonly UdToken[]} tokens
 * @param {number} firstIdx
 * @param {number} secondIdx
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} masked
 * @returns {boolean}
 */
function isEchoPair(tokens, firstIdx, secondIdx, pieceMap, masked) {
  const between = masked.slice(tokens[firstIdx].end, tokens[secondIdx].start)
  if (!ECHO_BOUNDARY.test(between)) return false
  const secondHead = tokens[tokens[secondIdx].head - 1]
  if (
    secondHead !== undefined &&
    secondHead.upos === 'NOUN' &&
    !COUNT_ECHO_UNITS.has(lemmaOf(secondHead, pieceMap))
  ) {
    return false
  }
  const firstHead = tokens[tokens[firstIdx].head - 1]
  const firstHeadLemma = firstHead ? lemmaOf(firstHead, pieceMap) : ''
  if (
    firstHead !== undefined &&
    firstHead.upos === 'NOUN' &&
    !COUNT_ECHO_UNITS.has(firstHeadLemma) &&
    !SCORE_NOUNS.has(firstHeadLemma)
  ) {
    return false
  }
  const firstRoot = tokens[clauseRootOf(tokens, firstIdx)]
  const firstRootLemma = lemmaOf(firstRoot, pieceMap)
  const ordinaryVerb =
    firstRoot.upos === 'VERB' &&
    !SCORE_CONTEXT_VERBS.has(firstRootLemma) &&
    !COUNTING_VERBS.has(firstRootLemma)
  return !ordinaryVerb || masked.toLowerCase().includes('counted')
}

/**
 * Extend an echo span over trailing `I counted` / `For the record` tokens.
 * @param {readonly UdToken[]} tokens
 * @param {number} afterIdx
 * @param {number} initialEnd
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @returns {number}
 */
function extendEchoEnd(tokens, afterIdx, initialEnd, pieceMap) {
  let end = initialEnd
  for (let k = afterIdx + 1; k < tokens.length; k++) {
    if (isPunctToken(tokens[k])) continue
    if (
      ECHO_ALLOWED_TAILS.has(wordOf(tokens[k])) ||
      COUNTING_VERBS.has(lemmaOf(tokens[k], pieceMap))
    ) {
      end = Math.max(end, tokens[k].end)
    }
  }
  return end
}

/**
 * Detect numeral echoes within a single UD sentence (`Three times now. THREE. I counted.`, `Twice now. Twice.`).
 * @param {readonly UdToken[]} tokens
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} masked
 * @returns {FrameHit[]}
 */
function countingEchoInSentence(tokens, pieceMap, masked) {
  /** @type {Array<{ idx: number, val: number }>} */
  const nums = []
  for (let i = 0; i < tokens.length; i++) {
    if (isCompoundNumPart(tokens, i) || isClockTime(tokens, i) || isRelativeTime(tokens, i))
      continue
    const val = numValue(tokens, i)
    if (val !== null) nums.push({ idx: i, val })
  }
  for (let i = 0; i + 1 < nums.length; i++) {
    const first = nums[i]
    const second = nums[i + 1]
    if (first.val !== second.val) continue
    if (
      first.val === 1 &&
      wordOf(tokens[first.idx]) === 'once' &&
      !masked.toLowerCase().includes('counted')
    )
      continue
    if (!isEchoPair(tokens, first.idx, second.idx, pieceMap, masked)) continue
    const startSpan = subtreeSpan(tokens, clauseRootOf(tokens, first.idx), { stopConj: true })
    const endSpan = subtreeSpan(tokens, clauseRootOf(tokens, second.idx), { stopConj: false })
    if (!startSpan || !endSpan) continue
    const end = extendEchoEnd(tokens, second.idx, endSpan.end, pieceMap)
    return [
      {
        start: Math.min(startSpan.start, tokens[first.idx].start),
        end,
        pack: 'counting',
        family: 'ud-counting-echo',
        tier: 'first',
        safeTrim: false,
      },
    ]
  }
  return []
}

/**
 * Counting / tallying frame family over one sentence's UD tokens.
 * @param {readonly UdToken[]} tokens
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} masked
 * @param {Sentence} sentence
 * @returns {FrameHit[]}
 */
function countingFrames(tokens, pieceMap, masked, sentence) {
  const hits = countingEchoInSentence(tokens, pieceMap, masked)
  for (let i = 0; i < tokens.length; i++) {
    if (numValue(tokens, i) === null) continue
    const hit = countingNumHit(tokens, i, pieceMap, masked, sentence)
    if (hit) hits.push(hit)
  }
  const negNums = tokens.filter(
    (_tok, i) =>
      numValue(tokens, i) !== null &&
      childrenOf(tokens, i, 'advmod').some((c) => NEG_WORDS.has(wordOf(tokens[c]))),
  )
  if (negNums.length >= 2) {
    const nonPunct = tokens.filter((tok) => !isPunctToken(tok))
    if (nonPunct.length > 0) {
      hits.push({
        start: nonPunct[0].start,
        end: nonPunct[nonPunct.length - 1].end,
        pack: 'counting',
        family: 'ud-counting',
        tier: 'first',
      })
    }
  }
  return hits
}

export {
  COUNTING_VERBS,
  SCORE_NOUNS,
  TOTAL_NOUNS,
  countingFrames,
  isAgePredicate,
  isClockTime,
  isRelativeTime,
}
