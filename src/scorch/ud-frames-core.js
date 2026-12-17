// @ts-strict

// Core UD + wink-lemma primitives shared by the dependency-frame families.

/** @typedef {import('../core/types.js').AnnotatedPiece} AnnotatedPiece */
/** @typedef {import('../core/types.js').Lane} Lane */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').UdToken} UdToken */

import { contains, overlaps } from '../core/text.js'

const TYPED_PREFIX = /^[NV]:/iu
const SMART_QUOTES = /[‘’]/gu
const LEAD_SEP = /[,;—–][ \t]*$/u
const LINE_BREAK = /[\r\n]/u
const DIGITS = /^\d+$/u
const HYPHEN_SPLIT = /[-–—]/u
const CLAUSE_STOP_RELS = new Set(['conj', 'parataxis'])

/** @type {ReadonlyMap<string, number>} */
const NUMBER_WORDS = new Map([
  ['zero', 0],
  ['one', 1],
  ['once', 1],
  ['two', 2],
  ['twice', 2],
  ['three', 3],
  ['thrice', 3],
  ['four', 4],
  ['five', 5],
  ['six', 6],
  ['seven', 7],
  ['eight', 8],
  ['nine', 9],
  ['ten', 10],
  ['eleven', 11],
  ['twelve', 12],
  ['dozen', 12],
  ['thirteen', 13],
  ['fourteen', 14],
  ['fifteen', 15],
  ['sixteen', 16],
  ['seventeen', 17],
  ['eighteen', 18],
  ['nineteen', 19],
  ['twenty', 20],
  ['thirty', 30],
  ['forty', 40],
  ['fifty', 50],
  ['sixty', 60],
  ['seventy', 70],
  ['eighty', 80],
  ['ninety', 90],
  ['hundred', 100],
])

/**
 * Base UD deprel before any `:` subtype.
 * @param {{ deprel: string }} token
 * @returns {string}
 */
function deprelBase(token) {
  return token.deprel.split(':')[0]
}

/**
 * Whether a UD token is punctuation or markdown emphasis filler.
 * @param {UdToken} token
 * @returns {boolean}
 */
function isPunctToken(token) {
  return (
    token.upos === 'PUNCT' || token.deprel === 'punct' || token.text === '*' || token.text === '_'
  )
}

/**
 * Lowercased surface of a UD token with curly apostrophes normalized.
 * @param {UdToken} token
 * @returns {string}
 */
function wordOf(token) {
  return token.text.toLowerCase().replace(SMART_QUOTES, "'")
}

/**
 * Index annotated wink pieces by exact character span for O(1) lemma lookup.
 * @param {readonly AnnotatedPiece[]} pieces
 * @returns {Map<string, AnnotatedPiece>}
 */
function buildPieceMap(pieces) {
  /** @type {Map<string, AnnotatedPiece>} */
  const map = new Map()
  for (const piece of pieces) {
    if (!piece.word) continue
    map.set(`${piece.start}:${piece.end}`, piece)
  }
  return map
}

/**
 * Bare wink lemma aligned to a UD token's character span, falling back to lowercased surface.
 * @param {UdToken} token
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @returns {string}
 */
function lemmaOf(token, pieceMap) {
  const piece = pieceMap.get(`${token.start}:${token.end}`)
  if (piece) {
    if (piece.rawLemma) return piece.rawLemma.toLowerCase()
    if (piece.lemma) return piece.lemma.replace(TYPED_PREFIX, '').toLowerCase()
  }
  return wordOf(token)
}

/**
 * Zero-based indices of direct children of `headIdx`, optionally filtered by deprel.
 * @param {readonly UdToken[]} tokens
 * @param {number} headIdx
 * @param {string | ReadonlySet<string>} [deprel]
 * @returns {number[]}
 */
function childrenOf(tokens, headIdx, deprel) {
  const target = headIdx + 1
  /** @type {number[]} */
  const found = []
  for (let at = 0; at < tokens.length; at++) {
    const token = tokens[at]
    if (token.head !== target) continue
    if (deprel === undefined) {
      found.push(at)
      continue
    }
    const base = deprelBase(token)
    if (typeof deprel === 'string') {
      if (token.deprel === deprel || base === deprel) found.push(at)
    } else if (deprel.has(token.deprel) || deprel.has(base)) {
      found.push(at)
    }
  }
  return found
}

/**
 * All zero-based token indices in the subtree rooted at `rootIdx`, optionally pruning subtrees where `skip(idx)` holds.
 * @param {readonly UdToken[]} tokens
 * @param {number} rootIdx
 * @param {(idx: number) => boolean} [skip]
 * @returns {Set<number>}
 */
function descendantsOf(tokens, rootIdx, skip) {
  /** @type {Set<number>} */
  const seen = new Set([rootIdx])
  const queue = [rootIdx]
  while (queue.length > 0) {
    const head = /** @type {number} */ (queue.pop())
    const target = head + 1
    for (let at = 0; at < tokens.length; at++) {
      if (seen.has(at) || tokens[at].head !== target) continue
      if (skip?.(at)) continue
      seen.add(at)
      queue.push(at)
    }
  }
  return seen
}

/**
 * Character span `[start, end]` covering all non-punctuation tokens in `rootIdx`'s subtree.
 * @param {readonly UdToken[]} tokens
 * @param {number} rootIdx
 * @param {{ stopConj?: boolean, skip?: (idx: number) => boolean }} [options]
 * @returns {{ start: number, end: number } | null}
 */
function subtreeSpan(tokens, rootIdx, options = {}) {
  const { stopConj = false, skip } = options
  const members = descendantsOf(tokens, rootIdx, (idx) => {
    if (stopConj && CLAUSE_STOP_RELS.has(deprelBase(tokens[idx]))) return true
    return skip ? skip(idx) : false
  })
  let start = Number.POSITIVE_INFINITY
  let end = -1
  for (const idx of members) {
    const token = tokens[idx]
    if (isPunctToken(token)) continue
    if (token.start < start) ({ start } = token)
    if (token.end > end) ({ end } = token)
  }
  return end > start ? { start, end } : null
}

/**
 * Offset of an immediately preceding comma/semicolon/dash separator before `start`, or `start` if none.
 * @param {string} masked
 * @param {number} floor
 * @param {number} start
 * @returns {{ start: number, attached: boolean }}
 */
function leadingSeparatorStart(masked, floor, start) {
  const gap = masked.slice(floor, start)
  const found = LEAD_SEP.exec(gap)
  if (!found) return { start, attached: false }
  return { start: floor + found.index, attached: true }
}

/**
 * Compute a clause span for `rootIdx`, attaching a leading separator when the clause is a detachable tail.
 * @param {readonly UdToken[]} tokens
 * @param {number} rootIdx
 * @param {string} masked
 * @param {Sentence} sentence
 * @param {{ stopConj?: boolean, attachSep?: boolean, skip?: (idx: number) => boolean }} [options]
 * @returns {{ start: number, end: number, attached: boolean } | null}
 */
function clauseSpan(tokens, rootIdx, masked, sentence, options = {}) {
  const raw = subtreeSpan(tokens, rootIdx, options)
  if (!raw) return null
  const { attachSep = false } = options
  if (!attachSep) return { ...raw, attached: false }
  const { start, attached } = leadingSeparatorStart(masked, sentence.start, raw.start)
  return { start, end: raw.end, attached }
}

/**
 * Whether `[start, end]` stays inside one unbroken speaker/markup region without crossing tags, labels, quotes, or newlines.
 * @param {string} masked
 * @param {number} start
 * @param {number} end
 * @param {Lane | undefined} lane
 * @param {boolean} [allowNewline]
 * @returns {boolean}
 */
function intactSpan(masked, start, end, lane, allowNewline = false) {
  if (!allowNewline && LINE_BREAK.test(masked.slice(start, end))) return false
  if (!lane) return true
  if (lane.skipRanges.some(([a, b]) => overlaps(start, end, a, b))) return false
  if (lane.labels.some(([a, b]) => overlaps(start, end, a, b))) return false
  if (lane.chatBodies.some(([a, b]) => overlaps(start, end, a, b) && !contains(start, end, a, b)))
    return false
  return !lane.quotes.some(([a, b]) => overlaps(start, end, a, b) && !contains(start, end, a, b))
}

/**
 * Parse a single surface string into a numeric value (`twenty-four` -> 24, `twice` -> 2, `12` -> 12).
 * @param {string} surface
 * @returns {number | null}
 */
function parseNumberText(surface) {
  const lower = surface.toLowerCase()
  if (DIGITS.test(lower)) return Number.parseInt(lower, 10)
  const direct = NUMBER_WORDS.get(lower)
  if (direct !== undefined) return direct
  const parts = lower.split(HYPHEN_SPLIT).filter(Boolean)
  if (parts.length !== 2) return null
  const left = NUMBER_WORDS.get(parts[0])
  const right = NUMBER_WORDS.get(parts[1])
  if (left !== undefined && right !== undefined && left >= 20 && right < 10) return left + right
  return null
}

/**
 * Canonical numeric value for a UD numeral/multiplicative token, folding compound tens (`twenty - four` -> 24).
 * @param {readonly UdToken[]} tokens
 * @param {number} idx
 * @returns {number | null}
 */
/**
 * Whether `tokens[idx]` is the tens half before a hyphenated ones numeral (`twenty - five`).
 * @param {readonly UdToken[]} tokens
 * @param {number} idx
 * @returns {boolean}
 */
function isHyphenatedTens(tokens, idx) {
  const token = tokens[idx]
  if (token?.upos !== 'NUM') return false
  const tens = parseNumberText(wordOf(token))
  if (tens === null || tens < 20 || tens % 10 !== 0) return false
  const sep = tokens[idx + 1]
  const onesTok = tokens[idx + 2]
  if (!sep || !onesTok || !HYPHEN_SPLIT.test(sep.text) || onesTok.upos !== 'NUM') return false
  const ones = parseNumberText(wordOf(onesTok))
  return ones !== null && ones > 0 && ones < 10
}

/**
 * Canonical numeric value for a UD numeral/multiplicative token, folding compound tens (`twenty - four` -> 24).
 * @param {readonly UdToken[]} tokens
 * @param {number} idx
 * @returns {number | null}
 */
function numValue(tokens, idx) {
  const token = tokens[idx]
  if (!token) return null
  const lower = wordOf(token)
  if (token.upos !== 'NUM' && lower !== 'once' && lower !== 'twice' && lower !== 'thrice') {
    return null
  }
  const base = parseNumberText(lower)
  if (base === null) return null
  if (base > 0 && base < 10) {
    const compoundChild = childrenOf(tokens, idx, 'compound')
      .map((childIdx) => parseNumberText(wordOf(tokens[childIdx])))
      .find((val) => val !== null && val >= 20)
    if (typeof compoundChild === 'number') return compoundChild + base
    if (idx >= 2 && isHyphenatedTens(tokens, idx - 2)) {
      const tens = parseNumberText(wordOf(tokens[idx - 2]))
      if (tens !== null) return tens + base
    }
  }
  return base
}

/**
 * Whether `tokens[idx]` is the tens half of a split compound numeral (`twenty` in `twenty-four`).
 * @param {readonly UdToken[]} tokens
 * @param {number} idx
 * @returns {boolean}
 */
function isCompoundNumPart(tokens, idx) {
  const token = tokens[idx]
  if (token.upos !== 'NUM') return false
  if (isHyphenatedTens(tokens, idx)) return true
  if (deprelBase(token) !== 'compound') return false
  const head = tokens[token.head - 1]
  return head !== undefined && head.upos === 'NUM'
}

export {
  buildPieceMap,
  childrenOf,
  clauseSpan,
  deprelBase,
  descendantsOf,
  intactSpan,
  isCompoundNumPart,
  isPunctToken,
  leadingSeparatorStart,
  lemmaOf,
  numValue,
  parseNumberText,
  subtreeSpan,
  wordOf,
}
