// @ts-strict

// Pure-UD trailing subtree candidates: optional non-core dependents
// (advcl, acl/acl:relcl, and comparative/privative obl) whose tokens
// score hot under the model even when no comma/opener list caught them.
/** @typedef {import('../core/types.js').ScoredPiece} ScoredPiece */
/** @typedef {import('../core/types.js').Span} Span */
/** @typedef {import('../core/types.js').UdToken} UdToken */

import { MIN_WORDS_KEPT } from '../core/text.js'
import { isHotRun, wordPieces } from './cut-model-candidates.js'

const ADJUNCT_DEPREL = /^(?:advcl|acl)(?::|$)/u
const COMPARATIVE_CASE = /^(?:like|as|without)$/iu
const LEAD_PUNCT = /^[,;—–]$/u
const TERMINAL_PUNCT = /^[.!?…]+$/u
const SPACE = /[ \t]/u

/**
 * @param {UdToken[]} tokens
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
 * @param {UdToken[]} tokens
 * @param {number[][]} children
 * @param {number} at
 * @returns {boolean}
 */
function removableAdjunct(tokens, children, at) {
  const token = tokens[at]
  if (token.head <= 0) return false
  if (ADJUNCT_DEPREL.test(token.deprel)) return true
  const isPrepMod =
    token.deprel === 'obl' ||
    token.deprel.startsWith('obl:') ||
    token.deprel === 'nmod' ||
    token.deprel.startsWith('nmod:')
  if (!isPrepMod) return false
  return children[at].some(
    (child) => tokens[child].deprel === 'case' && COMPARATIVE_CASE.test(tokens[child].text),
  )
}

/**
 * Whether every non-punctuation token inside the span belongs to the subtree
 * and only terminal punctuation follows it.
 * @param {UdToken[]} tokens
 * @param {Set<number>} tree
 * @param {number} minAt
 * @param {number} maxAt
 * @returns {boolean}
 */
function contiguousTrailingTree(tokens, tree, minAt, maxAt) {
  for (let i = minAt; i <= maxAt; i++) {
    if (!tree.has(i) && tokens[i].upos !== 'PUNCT') return false
  }
  for (let i = maxAt + 1; i < tokens.length; i++) {
    if (tokens[i].upos !== 'PUNCT' || !TERMINAL_PUNCT.test(tokens[i].text)) return false
  }
  return true
}

/**
 * Extend left over a separating comma/dash or whitespace so the remainder
 * ends cleanly on the preceding word before terminal punctuation.
 * @param {string} body
 * @param {number} start
 * @returns {number}
 */
function cleanStart(body, start) {
  let at = start
  while (at > 0 && SPACE.test(body[at - 1])) at--
  if (at > 0 && LEAD_PUNCT.test(body[at - 1])) {
    at--
    while (at > 0 && SPACE.test(body[at - 1])) at--
  }
  return at
}

/**
 * @param {UdToken[]} tokens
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
 * @param {string} body
 * @param {UdToken[]} tokens
 * @param {ScoredPiece[]} words
 * @param {Set<number>} tree
 * @param {number} keptCredit
 * @param {number} threshold
 * @returns {Span | null}
 */
function trailingSubtreeSpan(body, tokens, words, tree, keptCredit, threshold) {
  const { minAt, maxAt, wordTokens } = treeBounds(tokens, tree)
  if (wordTokens < 2 || minAt === 0 || maxAt < minAt) return null
  if (!contiguousTrailingTree(tokens, tree, minAt, maxAt)) return null
  const start = cleanStart(body, tokens[minAt].start)
  const { end } = tokens[maxAt]
  if (start <= 0 || end <= start) return null
  if (words.filter((piece) => piece.end <= start).length + keptCredit < MIN_WORDS_KEPT) return null
  const subWords = words.filter((piece) => piece.start >= start && piece.end <= end)
  if (subWords.length < 2 || !isHotRun(subWords)) return null
  const peak = Math.max(...subWords.map((piece) => piece.prob))
  return peak >= threshold ? { start, end } : null
}

/**
 * @param {Span[]} spans
 * @param {Span} target
 * @returns {boolean}
 */
function hasSpan(spans, target) {
  return spans.some((other) => other.start === target.start && other.end === target.end)
}

/**
 * Trailing non-core UD subtrees whose model token probabilities form a hot run
 * above threshold and leave at least MIN_WORDS_KEPT words before the cut.
 * @param {string} body
 * @param {UdToken[]} tokens
 * @param {ScoredPiece[]} scored
 * @param {Span[]} existing
 * @param {number} keptCredit
 * @param {number} threshold
 * @returns {Span[]}
 */
export function subtreeTailCandidates(body, tokens, scored, existing, keptCredit, threshold) {
  if (tokens.length < MIN_WORDS_KEPT + 2) return []
  const children = childrenOf(tokens)
  const words = wordPieces(scored)
  /** @type {Span[]} */
  const found = []
  for (let at = 0; at < tokens.length; at++) {
    if (!removableAdjunct(tokens, children, at)) continue
    const span = trailingSubtreeSpan(
      body,
      tokens,
      words,
      descendantsOf(children, at),
      keptCredit,
      threshold,
    )
    if (!span) continue
    if (!hasSpan(existing, span) && !hasSpan(found, span)) found.push(span)
  }
  found.sort((a, b) => a.start - b.start)
  return found
}
