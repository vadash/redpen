// @ts-strict

// Courtroom-indictment UD frames: single-sentence `You + past VERB + >=2 spatial/temporal/evidential PPs`
// and multi-sentence fragmented indictments (`You. In my kitchen. At midnight.`).

/** @typedef {import('../core/types.js').AnnotatedPiece} AnnotatedPiece */
/** @typedef {import('../core/types.js').FrameHit} FrameHit */
/** @typedef {import('../core/types.js').Lane} Lane */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').UdToken} UdToken */

import {
  childrenOf,
  deprelBase,
  intactSpan,
  isPunctToken,
  lemmaOf,
  subtreeSpan,
  wordOf,
} from './ud-frames-core.js'

const INDICTMENT_CASE = new Set([
  'in',
  'on',
  'at',
  'before',
  'after',
  'during',
  'outside',
  'inside',
  'with',
  'without',
  'to',
  'from',
  'past',
  'into',
  'onto',
  'out',
  'behind',
  'under',
])
const DISCOURSE_IN = new Set([
  'fact',
  'truth',
  'reality',
  'short',
  'silence',
  'surprise',
  'relief',
  'pain',
  'vain',
])
const DISCOURSE_AT = new Set(['least', 'once', 'all', 'first', 'last'])
const PRAISE_AFTER_DID = new Set(['well', 'right', 'great', 'good', 'fine', 'best'])
const INDICTMENT_LEAD = new Set(['and', 'no', 'so', 'well'])
const PARTICIPLE_LEAD = new Set(['wearing', 'holding', 'carrying', 'using'])
const FIRST_LETTER_WORD = /[\p{L}']+/u
const ALL_LETTER_WORDS = /[\p{L}']+/gu
const EXPECT_VERBS = new Set(['expect', 'want'])
const VERDICT_END = /[.!?…]+["”»*_]*$/u
const NON_SPACE = /[^ \t]/u
const PAST_SKIP = new Set(['am', 'is', 'are', 'do', 'does', 'have', 'has', 'will', 'can', 'may'])
const DEICTIC_ADVERBS = new Set(['there', 'here'])

/**
 * First letter word of a sentence slice, ignoring leading quotes, emphasis, and punctuation.
 * @param {string} slice
 * @returns {string}
 */
function firstWordOf(slice) {
  return FIRST_LETTER_WORD.exec(slice)?.[0].toLowerCase() ?? ''
}

/**
 * Whether a sentence slice starts with a word that can open an indictment fragment (`In my kitchen.`, `Wearing my shirt.`).
 * @param {string} slice
 * @returns {boolean}
 */
function startsIndictmentFragment(slice) {
  const word = firstWordOf(slice)
  return INDICTMENT_CASE.has(word) || PARTICIPLE_LEAD.has(word)
}

/**
 * Count words in a sentence slice that can serve as indictment case prepositions.
 * @param {string} slice
 * @returns {number}
 */
function indictmentCaseCount(slice) {
  let count = 0
  for (const word of slice.toLowerCase().match(ALL_LETTER_WORDS) ?? []) {
    if (INDICTMENT_CASE.has(word)) count++
  }
  return count
}

/**
 * Whether `token` looks like a past-tense verb (not present/future auxiliary or base present).
 * @param {readonly UdToken[]} tokens
 * @param {number} verbIdx
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @returns {boolean}
 */
function isPastVerb(tokens, verbIdx, pieceMap) {
  const token = tokens[verbIdx]
  if (token.upos !== 'VERB') return false
  const auxes = childrenOf(tokens, verbIdx, 'aux').map((c) => wordOf(tokens[c]))
  if (auxes.some((w) => PAST_SKIP.has(w))) return false
  const word = wordOf(token)
  const lemma = lemmaOf(token, pieceMap)
  if (word !== lemma) return !word.endsWith('s') && !word.endsWith('ing')
  return word === 'put' || word === 'left' || word === 'shut' || word === 'hit' || word === 'cut'
}

/**
 * Whether token `ppIdx` is a qualifying spatial/temporal/evidential PP (excluding discourse phrases like `in fact` or `at last`).
 * @param {readonly UdToken[]} tokens
 * @param {number} ppIdx
 * @returns {boolean}
 */
function isIndictmentPP(tokens, ppIdx) {
  const cases = childrenOf(tokens, ppIdx, 'case').map((c) => wordOf(tokens[c]))
  if (cases.length === 0 || !cases.some((c) => INDICTMENT_CASE.has(c))) return false
  const headWord = wordOf(tokens[ppIdx])
  if (cases.includes('in') && DISCOURSE_IN.has(headWord)) return false
  if (cases.includes('at') && DISCOURSE_AT.has(headWord)) return false
  return true
}

/**
 * Collect qualifying PP dependents rooted at `verbIdx` (including `nmod` PPs chained off an `obl`/`obj` child).
 * @param {readonly UdToken[]} tokens
 * @param {number} verbIdx
 * @returns {number[]}
 */
function indictmentPPs(tokens, verbIdx) {
  /** @type {Set<number>} */
  const found = new Set()
  /** @param {number} idx */
  const visit = (idx) => {
    if (isIndictmentPP(tokens, idx)) found.add(idx)
    for (const child of childrenOf(tokens, idx, 'nmod')) visit(child)
  }
  for (const idx of childrenOf(tokens, verbIdx, 'obl')) {
    if (isIndictmentPP(tokens, idx)) found.add(idx)
    for (const child of childrenOf(tokens, idx, 'nmod')) visit(child)
  }
  for (const seed of childrenOf(tokens, verbIdx, 'obj')) {
    for (const child of childrenOf(tokens, seed, 'nmod')) visit(child)
  }
  for (const adv of childrenOf(tokens, verbIdx, 'advmod')) {
    if (!DEICTIC_ADVERBS.has(wordOf(tokens[adv]))) continue
    for (const child of childrenOf(tokens, adv, 'obl')) visit(child)
    for (const child of childrenOf(tokens, adv, 'nmod')) visit(child)
  }
  return [...found].sort((a, b) => a - b)
}

/**
 * Whether the verb has a praise adverb directly after `did` (`You did well...`) or a coordinated clause with a new subject (`...and I went home`).
 * @param {readonly UdToken[]} tokens
 * @param {number} verbIdx
 * @returns {boolean}
 */
function indictmentDisqualified(tokens, verbIdx) {
  if (wordOf(tokens[verbIdx]) === 'did') {
    const praise = childrenOf(tokens, verbIdx, 'advmod').some((c) =>
      PRAISE_AFTER_DID.has(wordOf(tokens[c])),
    )
    if (praise) return true
  }
  return childrenOf(tokens, verbIdx, 'conj').some((conjIdx) =>
    childrenOf(tokens, conjIdx, 'nsubj').some((s) => wordOf(tokens[s]) !== 'you'),
  )
}

/**
 * Leading `you` subject index of a sentence-initial accusation verb, or -1 if the sentence does not start with `you`.
 * @param {readonly UdToken[]} tokens
 * @param {number} verbIdx
 * @returns {number}
 */
function leadingYouSubject(tokens, verbIdx) {
  const [subjIdx] = childrenOf(tokens, verbIdx, 'nsubj')
  if (subjIdx === undefined || wordOf(tokens[subjIdx]) !== 'you') return -1
  for (let i = 0; i < subjIdx; i++) {
    if (isPunctToken(tokens[i])) continue
    if (!INDICTMENT_LEAD.has(wordOf(tokens[i]))) return -1
  }
  return subjIdx
}

/**
 * Single-sentence courtroom indictment (`You + past VERB + >=2 PPs`).
 * @param {readonly UdToken[]} tokens
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} masked
 * @param {Lane | undefined} lane
 * @returns {FrameHit | null}
 */
function singleIndictment(tokens, pieceMap, masked, lane) {
  const rootIdx = tokens.findIndex((tok) => tok.head === 0 && tok.upos === 'VERB')
  if (rootIdx < 0) return null
  let verbIdx = rootIdx
  if (leadingYouSubject(tokens, rootIdx) < 0) {
    verbIdx =
      childrenOf(tokens, rootIdx, 'ccomp').find(
        (c) => tokens[c].upos === 'VERB' && leadingYouSubject(tokens, c) >= 0,
      ) ?? -1
    if (verbIdx < 0) return null
  }
  if (!isPastVerb(tokens, verbIdx, pieceMap) || indictmentDisqualified(tokens, verbIdx)) return null
  const pps = indictmentPPs(tokens, verbIdx)
  if (pps.length < 2) return null
  const { start: youStart } = tokens[leadingYouSubject(tokens, verbIdx)]
  let start = youStart
  let end = 0
  if (verbIdx === rootIdx) {
    const nonPunct = tokens.filter((tok) => !isPunctToken(tok))
    end = nonPunct[nonPunct.length - 1]?.end ?? 0
  } else {
    const span = subtreeSpan(tokens, verbIdx, { stopConj: true })
    if (!span) return null
    const { start: spanStart, end: spanEnd } = span
    start = spanStart
    end = spanEnd
    const quote = lane?.quotes.find(([a, b]) => a <= start && start < b)
    if (quote) end = Math.min(end, quote[1])
  }
  if (end <= start || !intactSpan(masked, start, end, lane)) return null
  return { start, end, pack: 'legal', family: 'indictment', tier: 'first' }
}

/**
 * Whether a parsed sentence is a rootless spatial/temporal/evidential or participial fragment (`In my kitchen.`, `At midnight.`, `Wearing my shirt.`).
 * @param {readonly UdToken[]} tokens
 * @returns {boolean}
 */
function isIndictmentFragment(tokens) {
  const content = tokens.filter((tok) => !isPunctToken(tok))
  if (content.length < 2 || content.length > 8) return false
  const hasFinite = tokens.some(
    (tok) => deprelBase(tok) === 'nsubj' || deprelBase(tok) === 'csubj' || tok.deprel === 'cop',
  )
  if (hasFinite) return false
  const rootIdx = tokens.findIndex((tok) => tok.head === 0)
  if (rootIdx < 0) return false
  if (isIndictmentPP(tokens, rootIdx)) return true
  const firstWord = wordOf(content[0])
  if (INDICTMENT_CASE.has(firstWord)) {
    const secondWord = wordOf(content[1])
    if (firstWord === 'in' && DISCOURSE_IN.has(secondWord)) return false
    if (firstWord === 'at' && DISCOURSE_AT.has(secondWord)) return false
    return true
  }
  return PARTICIPLE_LEAD.has(firstWord)
}

/**
 * Whether a trailing sentence is an accusatory rhetorical question (`And you expect me to be normal about that?`).
 * @param {readonly UdToken[]} tokens
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} sentenceText
 * @returns {boolean}
 */
function isExpectQuestion(tokens, pieceMap, sentenceText) {
  if (!sentenceText.includes('?')) return false
  const rootIdx = tokens.findIndex((tok) => tok.head === 0)
  if (rootIdx < 0 || !EXPECT_VERBS.has(lemmaOf(tokens[rootIdx], pieceMap))) return false
  return childrenOf(tokens, rootIdx, 'nsubj').some((s) => wordOf(tokens[s]) === 'you')
}

/**
 * Whether the lead sentence qualifies to open a fragmented indictment (`You.` or `You + past VERB ...`), returning its `you` start offset and initial PP count.
 * @param {readonly UdToken[]} tokens
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @returns {{ start: number, ppCount: number } | null}
 */
function fragmentLead(tokens, pieceMap) {
  const content = tokens.filter((tok) => !isPunctToken(tok))
  if (content.length === 0) return null
  if (content.length === 1 && wordOf(content[0]) === 'you') {
    return { start: content[0].start, ppCount: 0 }
  }
  const rootIdx = tokens.findIndex((tok) => tok.head === 0 && tok.upos === 'VERB')
  if (rootIdx < 0) return null
  const youIdx = leadingYouSubject(tokens, rootIdx)
  if (youIdx < 0) return null
  if (!isPastVerb(tokens, rootIdx, pieceMap) || indictmentDisqualified(tokens, rootIdx)) return null
  return { start: tokens[youIdx].start, ppCount: indictmentPPs(tokens, rootIdx).length }
}

/**
 * Extend one fragmented indictment from sentence `at` across adjacent rootless PP/participial fragments and an optional `you expect me to...?` verdict.
 * @param {Sentence[]} allSentences
 * @param {readonly (UdToken[] | undefined)[]} udBySentence
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} masked
 * @param {Lane | undefined} lane
 * @param {number} at
 * @returns {{ hit: FrameHit, lastAt: number } | null}
 */
function fragmentedIndictmentAt(allSentences, udBySentence, pieceMap, masked, lane, at) {
  const firstTokens = udBySentence[at]
  if (!firstTokens || firstTokens.length === 0) return null
  const lead = fragmentLead(firstTokens, pieceMap)
  if (!lead) return null
  let { ppCount } = lead
  let lastAt = at
  let fragCount = 0
  while (lastAt + 1 < allSentences.length && fragCount < 3) {
    if (NON_SPACE.test(masked.slice(allSentences[lastAt].end, allSentences[lastAt + 1].start)))
      break
    const nextTokens = udBySentence[lastAt + 1]
    if (!nextTokens || !isIndictmentFragment(nextTokens)) break
    fragCount++
    ppCount++
    lastAt++
  }
  if (fragCount === 0 || ppCount < 2) return null
  let end =
    allSentences[lastAt].start +
    masked.slice(allSentences[lastAt].start, allSentences[lastAt].end).replace(VERDICT_END, '')
      .length
  const nextAt = lastAt + 1
  const maybeFourth = allSentences[nextAt]
  const fourthTokens = udBySentence[nextAt]
  if (
    maybeFourth &&
    fourthTokens &&
    !NON_SPACE.test(masked.slice(allSentences[lastAt].end, maybeFourth.start))
  ) {
    const fourthText = masked.slice(maybeFourth.start, maybeFourth.end)
    const candidateEnd = maybeFourth.start + fourthText.replace(VERDICT_END, '').length
    if (
      isExpectQuestion(fourthTokens, pieceMap, fourthText) &&
      intactSpan(masked, lead.start, candidateEnd, lane)
    ) {
      end = candidateEnd
      lastAt = nextAt
    }
  }
  if (!intactSpan(masked, lead.start, end, lane)) return null
  return {
    hit: { start: lead.start, end, pack: 'legal', family: 'indictment', tier: 'first' },
    lastAt,
  }
}

/**
 * Multi-sentence fragmented indictment across adjacent parsed sentences (`You. In my kitchen. At dawn.`, `You took the spare keys. In my kitchen. At two in the morning.`).
 * @param {Sentence[]} allSentences
 * @param {readonly (UdToken[] | undefined)[]} udBySentence
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} masked
 * @param {Lane | undefined} lane
 * @returns {FrameHit[]}
 */
function fragmentedIndictments(allSentences, udBySentence, pieceMap, masked, lane) {
  /** @type {FrameHit[]} */
  const hits = []
  for (let at = 0; at < allSentences.length; at++) {
    const found = fragmentedIndictmentAt(allSentences, udBySentence, pieceMap, masked, lane, at)
    if (!found) continue
    hits.push(found.hit)
    at = found.lastAt
  }
  return hits
}

export { fragmentedIndictments, indictmentCaseCount, singleIndictment, startsIndictmentFragment }
