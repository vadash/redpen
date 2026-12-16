// @ts-strict

// UD-first constituent candidate generator: enumerates detachable tail, head,
// and interior subtrees (`advcl`, `acl`, `obl`, `parataxis`, `conj`, `appos`,
// `ccomp`) scored by span-local probability.
/** @typedef {import('../core/types.js').ScoredPiece} ScoredPiece */
/** @typedef {import('../core/types.js').Span} Span */
/** @typedef {import('../core/types.js').UdToken} UdToken */

import { MIN_WORDS_KEPT } from '../core/text.js'
import { isHotRun, spanStats, wordPieces } from './cut-model-candidates.js'

const TAIL_SUBTREE_RELS = new Set(['advcl', 'acl', 'obl', 'parataxis', 'conj', 'appos', 'ccomp'])
const HEAD_SUBTREE_RELS = new Set(['advcl', 'obl', 'parataxis', 'appos', 'ccomp', 'advmod'])
const TRAIL_CLAUSE_RELS = new Set(['root', 'parataxis', 'conj', 'advcl', 'ccomp'])
const PUNCT_BOUND_TAILS = new Set(['obl', 'conj', 'parataxis', 'appos'])
const TEMPORAL_SUBORDINATORS = new Set(['as', 'while', 'when', 'whenever'])
const AS_CONTINUATIONS = new Set(['if', 'though', 'soon', 'long', 'to'])
const CLAUSE_COORDINATORS = new Set(['and', 'but', 'or', 'nor', 'so', 'yet'])
const COMPARATIVE_CASE = /^(?:like|as|without)$/iu
const LEAD_PUNCT = /^[,;—–]$/u
const TERMINAL_PUNCT = /^[.!?…]+$/u
const SPACE = /[ \t]/u
const EMPHASIS = /[*_]/u

/**
 * Base UD deprel before any `:` subtype.
 * @param {UdToken} token
 * @returns {string}
 */
function deprelBase(token) {
  return token.deprel.split(':')[0]
}

/**
 * @param {readonly UdToken[]} tokens
 * @returns {number[][]}
 */
function childrenOf(tokens) {
  /** @type {number[][]} */
  const children = Array.from({ length: tokens.length }, () => [])
  tokens.forEach((token, at) => {
    const parent = token.head - 1
    if (parent >= 0 && parent < tokens.length) children[parent].push(at)
  })
  return children
}

/**
 * @param {number[][]} children
 * @param {number} root
 * @returns {Set<number>}
 */
function descendantsOf(children, root) {
  /** @type {Set<number>} */
  const visited = new Set([root])
  const queue = [root]
  for (let i = 0; i < queue.length; i++) {
    for (const child of children[queue[i]]) {
      if (visited.has(child)) continue
      visited.add(child)
      queue.push(child)
    }
  }
  return visited
}

/**
 * @param {readonly UdToken[]} tokens
 * @param {Set<number>} tree
 * @returns {{ minAt: number, maxAt: number, wordTokens: number }}
 */
function treeBounds(tokens, tree) {
  let minAt = tokens.length
  let maxAt = -1
  let wordTokens = 0
  for (const idx of tree) {
    if (tokens[idx].upos === 'PUNCT') continue
    wordTokens++
    if (idx < minAt) minAt = idx
    if (idx > maxAt) maxAt = idx
  }
  return { minAt, maxAt, wordTokens }
}

/**
 * Whether every non-punctuation token inside `[minAt, maxAt]` belongs to `tree`.
 * @param {readonly UdToken[]} tokens
 * @param {Set<number>} tree
 * @param {number} minAt
 * @param {number} maxAt
 * @returns {boolean}
 */
function contiguousRange(tokens, tree, minAt, maxAt) {
  for (let i = minAt; i <= maxAt; i++) {
    if (!tree.has(i) && tokens[i].upos !== 'PUNCT') return false
  }
  return true
}

/**
 * Whether `tree` occupies a contiguous suffix of `tokens` with only terminal punctuation after it.
 * @param {readonly UdToken[]} tokens
 * @param {Set<number>} tree
 * @param {number} minAt
 * @param {number} maxAt
 * @returns {boolean}
 */
function contiguousTrailingTree(tokens, tree, minAt, maxAt) {
  if (!contiguousRange(tokens, tree, minAt, maxAt)) return false
  for (let i = maxAt + 1; i < tokens.length; i++) {
    if (tokens[i].upos !== 'PUNCT' || !TERMINAL_PUNCT.test(tokens[i].text)) return false
  }
  return true
}

/**
 * Extend left over one separating comma/semicolon/dash, closing emphasis marks, and horizontal whitespace.
 * @param {string} body
 * @param {number} start
 * @returns {{ start: number, punctuated: boolean }}
 */
function cleanStart(body, start) {
  let at = start
  while (at > 0 && SPACE.test(body[at - 1])) at--
  while (at > 0 && EMPHASIS.test(body[at - 1])) at--
  if (at > 0 && LEAD_PUNCT.test(body[at - 1])) {
    at--
    while (at > 0 && EMPHASIS.test(body[at - 1])) at--
    while (at > 0 && SPACE.test(body[at - 1])) at--
    return { start: at, punctuated: true }
  }
  return { start: at, punctuated: false }
}

/**
 * Extend right past one separating comma/semicolon/dash and any immediately closing emphasis marks.
 * @param {string} body
 * @param {number} end
 * @returns {number}
 */
function sepEndAfter(body, end) {
  let at = end
  while (at < body.length && SPACE.test(body[at])) at++
  while (at < body.length && EMPHASIS.test(body[at])) at++
  if (at < body.length && LEAD_PUNCT.test(body[at])) {
    at++
    while (at < body.length && EMPHASIS.test(body[at])) at++
    return at
  }
  return -1
}

/**
 * @param {readonly UdToken[]} tokens
 * @param {number[][]} children
 * @param {number} at
 * @returns {boolean}
 */
function hasComparativeCase(tokens, children, at) {
  return children[at].some(
    (child) => tokens[child].deprel === 'case' && COMPARATIVE_CASE.test(tokens[child].text),
  )
}

/**
 * Whether `tokens[at]` is a detachable trailing constituent subtree.
 * @param {readonly UdToken[]} tokens
 * @param {number[][]} children
 * @param {number} at
 * @returns {'free' | 'punctuated' | null}
 */
function tailAttachment(tokens, children, at) {
  const token = tokens[at]
  if (token.head <= 0) return null
  const base = deprelBase(token)
  if (base === 'nmod') return hasComparativeCase(tokens, children, at) ? 'free' : null
  if (!TAIL_SUBTREE_RELS.has(base)) return null
  if (base === 'obl' && hasComparativeCase(tokens, children, at)) return 'free'
  return PUNCT_BOUND_TAILS.has(base) ? 'punctuated' : 'free'
}

/**
 * @param {readonly Span[]} spans
 * @param {Span} target
 * @returns {boolean}
 */
function hasSpan(spans, target) {
  return spans.some((other) => other.start === target.start && other.end === target.end)
}

/**
 * @param {string} body
 * @param {readonly UdToken[]} tokens
 * @param {ScoredPiece[]} scored
 * @param {ScoredPiece[]} words
 * @param {Set<number>} tree
 * @param {'free' | 'punctuated'} mode
 * @param {number} keptCredit
 * @param {number} floor
 * @param {number} minPeak
 * @returns {Span | null}
 */
function trailingSubtreeSpan(body, tokens, scored, words, tree, mode, keptCredit, floor, minPeak) {
  const { minAt, maxAt, wordTokens } = treeBounds(tokens, tree)
  if (minAt <= 0 || maxAt < minAt || !contiguousTrailingTree(tokens, tree, minAt, maxAt))
    return null
  const { start, punctuated } = cleanStart(body, tokens[minAt].start)
  if (mode === 'punctuated' && !punctuated) return null
  if (!punctuated && wordTokens < 2) return null
  const { end } = tokens[maxAt]
  if (start <= 0 || end <= start) return null
  if (words.filter((piece) => piece.end <= start).length + keptCredit < MIN_WORDS_KEPT) return null
  const subWords = words.filter((piece) => piece.start >= start && piece.end <= end)
  if (subWords.length === 0 || !isHotRun(subWords, tokens, floor)) return null
  return spanStats(scored, { start, end }).peak >= minPeak ? { start, end } : null
}

/**
 * Detachable trailing UD subtrees (`advcl`, `acl`, `obl`, `parataxis`, `conj`, `appos`, `ccomp`,
 * and comparative/privative `nmod`) forming a hot run above `minPeak`.
 * @param {string} body
 * @param {readonly UdToken[]} tokens
 * @param {ScoredPiece[]} scored
 * @param {number} keptCredit
 * @param {number} floor
 * @param {number} minPeak
 * @returns {Span[]}
 */
function subtreeTailCandidates(body, tokens, scored, keptCredit, floor, minPeak) {
  if (tokens.length < MIN_WORDS_KEPT + 1) return []
  const children = childrenOf(tokens)
  const words = wordPieces(scored)
  /** @type {Span[]} */
  const found = []
  for (let at = 0; at < tokens.length; at++) {
    const mode = tailAttachment(tokens, children, at)
    if (!mode) continue
    const span = trailingSubtreeSpan(
      body,
      tokens,
      scored,
      words,
      descendantsOf(children, at),
      mode,
      keptCredit,
      floor,
      minPeak,
    )
    if (span && !hasSpan(found, span)) found.push(span)
  }
  found.sort((a, b) => a.start - b.start)
  return found
}

/**
 * Consume an optional comma right after a boundary coordinator or temporal subordinator.
 * @param {string} body
 * @param {number} end
 * @returns {number}
 */
function consumeTrailingSep(body, end) {
  const after = sepEndAfter(body, end)
  return after > 0 ? after : end
}

/**
 * Next non-punctuation token after `idx`, or undefined.
 * @param {readonly UdToken[]} tokens
 * @param {number} idx
 * @returns {UdToken | undefined}
 */
function nextWordToken(tokens, idx) {
  for (let i = idx + 1; i < tokens.length; i++) {
    if (tokens[i].upos !== 'PUNCT') return tokens[i]
  }
  return undefined
}

/**
 * Seam for a trailing clause headed by a temporal subordinator `mark` child.
 * @param {string} body
 * @param {readonly UdToken[]} tokens
 * @param {number[]} marks
 * @param {number} minAt
 * @returns {{ cutEnd: number, hotEnd: number } | null}
 */
function markClauseSeam(body, tokens, marks, minAt) {
  if (marks.length > 1 || marks[0] !== minAt) return null
  const markTok = tokens[marks[0]]
  const markWord = markTok.text.toLowerCase()
  if (!TEMPORAL_SUBORDINATORS.has(markWord)) return null
  const after = nextWordToken(tokens, marks[0])
  if (!after) return null
  if (markWord === 'as' && AS_CONTINUATIONS.has(after.text.toLowerCase())) return null
  return { cutEnd: consumeTrailingSep(body, markTok.end), hotEnd: markTok.start }
}

/**
 * Seam for a trailing clause led by a punctuated `cc` coordinator.
 * @param {string} body
 * @param {readonly UdToken[]} tokens
 * @param {number} minAt
 * @returns {{ cutEnd: number, hotEnd: number } | null}
 */
function coordClauseSeam(body, tokens, minAt) {
  const firstTok = tokens[minAt]
  const before = cleanStart(body, firstTok.start)
  if (!before.punctuated) return null
  const after = nextWordToken(tokens, minAt)
  if (!after || after.upos === 'SCONJ') return null
  return { cutEnd: consumeTrailingSep(body, firstTok.end), hotEnd: before.start }
}

/**
 * Compute the head cut seam before a trailing clause child (`parataxis`, `conj`, `advcl`, `ccomp`).
 * @param {string} body
 * @param {readonly UdToken[]} tokens
 * @param {number[][]} children
 * @param {number} at
 * @param {number} minAt
 * @returns {{ cutEnd: number, hotEnd: number } | null}
 */
function trailingClauseSeam(body, tokens, children, at, minAt) {
  const marks = children[at].filter((child) => deprelBase(tokens[child]) === 'mark')
  if (marks.length > 0) return markClauseSeam(body, tokens, marks, minAt)
  const firstTok = tokens[minAt]
  const firstWord = firstTok.text.toLowerCase()
  if (
    firstTok.head === at + 1 &&
    firstTok.deprel === 'advmod' &&
    TEMPORAL_SUBORDINATORS.has(firstWord)
  )
    return { cutEnd: consumeTrailingSep(body, firstTok.end), hotEnd: firstTok.start }
  if (
    firstTok.head === at + 1 &&
    (deprelBase(firstTok) === 'cc' || firstTok.deprel === 'advmod') &&
    CLAUSE_COORDINATORS.has(firstWord)
  )
    return coordClauseSeam(body, tokens, minAt)
  const before = cleanStart(body, firstTok.start)
  if (!before.punctuated) return null
  const sepEnd = sepEndAfter(body, before.start)
  return sepEnd > 0 ? { cutEnd: sepEnd, hotEnd: before.start } : null
}

/**
 * Evaluate one head span candidate against hot-run, kept-word, and span-local peak bars.
 * @param {readonly UdToken[]} tokens
 * @param {ScoredPiece[]} scored
 * @param {ScoredPiece[]} words
 * @param {number} start
 * @param {number} cutEnd
 * @param {number} hotEnd
 * @param {number} floor
 * @param {number} minPeak
 * @returns {Span | null}
 */
function checkHeadCandidate(tokens, scored, words, start, cutEnd, hotEnd, floor, minPeak) {
  if (cutEnd <= start) return null
  if (words.filter((word) => word.start >= cutEnd).length < MIN_WORDS_KEPT) return null
  const headWords = words.filter((word) => word.start >= start && word.end <= hotEnd)
  if (headWords.length === 0 || !isHotRun(headWords, tokens, floor)) return null
  return spanStats(scored, { start, end: hotEnd }).peak >= minPeak ? { start, end: cutEnd } : null
}

/**
 * Whether a token `at` starts a trailing clause whose prefix can be detached as a head cut.
 * A trailing `parataxis`/`conj` after a comma is eligible even when UD attaches trailing
 * particles or adverbs to the earlier root instead of `at`.
 * @param {readonly UdToken[]} tokens
 * @param {Set<number>} tree
 * @param {string} base
 * @param {number} minAt
 * @param {number} maxAt
 * @returns {boolean}
 */
function canSplitBeforeClause(tokens, tree, base, minAt, maxAt) {
  if (contiguousTrailingTree(tokens, tree, minAt, maxAt)) return true
  if (base !== 'parataxis' && base !== 'conj') return false
  for (let i = maxAt + 1; i < tokens.length; i++) {
    if (tokens[i].upos === 'PUNCT') continue
    if (tokens[i].head - 1 >= minAt) continue
    const rel = deprelBase(tokens[i])
    if (rel !== 'compound' && rel !== 'advmod' && rel !== 'obl') return false
  }
  return true
}

/**
 * Head candidate derived from one token `at`, if any.
 * @param {string} body
 * @param {readonly UdToken[]} tokens
 * @param {number[][]} children
 * @param {ScoredPiece[]} scored
 * @param {ScoredPiece[]} words
 * @param {number} firstWordAt
 * @param {number} at
 * @param {number} floor
 * @param {number} minPeak
 * @returns {Span | null}
 */
function headFromToken(body, tokens, children, scored, words, firstWordAt, at, floor, minPeak) {
  const base = deprelBase(tokens[at])
  const tree = descendantsOf(children, at)
  const { minAt, maxAt, wordTokens } = treeBounds(tokens, tree)
  if (wordTokens === 0 || maxAt < minAt) return null
  const { start } = tokens[firstWordAt]
  if (
    tokens[at].head > 0 &&
    HEAD_SUBTREE_RELS.has(base) &&
    minAt === firstWordAt &&
    contiguousRange(tokens, tree, minAt, maxAt)
  ) {
    const cutEnd = sepEndAfter(body, tokens[maxAt].end)
    return checkHeadCandidate(
      tokens,
      scored,
      words,
      start,
      cutEnd,
      tokens[maxAt].end,
      floor,
      minPeak,
    )
  }
  if (
    TRAIL_CLAUSE_RELS.has(base) &&
    minAt > firstWordAt &&
    canSplitBeforeClause(tokens, tree, base, minAt, maxAt)
  ) {
    const seam = trailingClauseSeam(body, tokens, children, at, minAt)
    if (!seam) return null
    return checkHeadCandidate(
      tokens,
      scored,
      words,
      start,
      seam.cutEnd,
      seam.hotEnd,
      floor,
      minPeak,
    )
  }
  return null
}

/**
 * Detachable leading UD candidates: both sentence-initial detachable subtrees and
 * hot prefixes before a trailing clause (`root`, `parataxis`, `conj`, `advcl`, `ccomp`).
 * @param {string} body
 * @param {readonly UdToken[]} tokens
 * @param {ScoredPiece[]} scored
 * @param {number} floor
 * @param {number} minPeak
 * @returns {Span[]}
 */
function subtreeHeadCandidates(body, tokens, scored, floor, minPeak) {
  const firstWordAt = tokens.findIndex((token) => token.upos !== 'PUNCT')
  if (firstWordAt < 0 || tokens.length < MIN_WORDS_KEPT + 2) return []
  const children = childrenOf(tokens)
  const words = wordPieces(scored)
  /** @type {Span[]} */
  const found = []
  for (let at = 0; at < tokens.length; at++) {
    const span = headFromToken(
      body,
      tokens,
      children,
      scored,
      words,
      firstWordAt,
      at,
      floor,
      minPeak,
    )
    if (span && !hasSpan(found, span)) found.push(span)
  }
  found.sort((a, b) => b.end - a.end)
  return found
}

export { subtreeHeadCandidates, subtreeTailCandidates }
