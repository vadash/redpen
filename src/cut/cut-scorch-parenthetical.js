// @ts-strict

/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').ReadonlyRange} ReadonlyRange */
/** @typedef {import('../core/types.js').Sentence} Sentence */

import { HAS_WORD } from '../core/text.js'

const TRAILING_PUNCT = /^[\s.!?…]*$/u

/**
 * Flush one local dash bucket into pairs. An odd count drops a leading or trailing edge interruption dash (if present) so one stray edge dash never disables an interior aside pair; genuinely ambiguous interior odd runs stay unpaired.
 * @param {string} text
 * @param {number[]} dashes
 * @param {number} segStart
 * @param {number} segEnd
 * @param {Range[]} pairs
 */
function flushDashes(text, dashes, segStart, segEnd, pairs) {
  if (dashes.length < 2) return
  let startAt = 0
  let endAt = dashes.length
  if (dashes.length % 2 === 1) {
    const [first] = dashes
    const last = dashes.at(-1) ?? first
    if (!text.slice(segStart, first).trim()) startAt = 1
    else if (TRAILING_PUNCT.test(text.slice(last + 1, segEnd))) endAt = dashes.length - 1
    else return
  }
  for (let i = startAt; i + 1 < endAt; i += 2) {
    const open = dashes[i]
    const close = dashes[i + 1]
    const joinsWords = HAS_WORD.test(text[open - 1] ?? '') && HAS_WORD.test(text[close + 1] ?? '')
    pairs.push([joinsWords ? open + 1 : open, close + 1])
  }
}

/**
 * Close the top parenthesis frame on `stack`, flushing its inner dash bucket first.
 * @param {{ open: number, segStart: number, dashes: number[] }[]} stack
 * @param {string} text
 * @param {number} at
 * @param {Range[]} pairs
 */
function closeParenFrame(stack, text, at, pairs) {
  if (stack.length <= 1) return
  const frame = stack.pop()
  if (!frame) return
  flushDashes(text, frame.dashes, frame.segStart, at, pairs)
  pairs.push([frame.open, at + 1])
}

/**
 * @param {string} text
 * @param {number} from
 * @param {number} to
 * @param {Range[]} pairs
 */
function appendPairs(text, from, to, pairs) {
  /** @type {{ open: number, segStart: number, dashes: number[] }[]} */
  const stack = [{ open: -1, segStart: from, dashes: [] }]
  for (let at = from; at < to; at++) {
    const char = text[at]
    if (char === '(') {
      stack.push({ open: at, segStart: at + 1, dashes: [] })
    } else if (char === ')') {
      closeParenFrame(stack, text, at, pairs)
    } else if (char === ';' || char === '\n') {
      const frame = stack[stack.length - 1]
      flushDashes(text, frame.dashes, frame.segStart, at, pairs)
      frame.dashes = []
      frame.segStart = at + 1
    } else if (char === '—') {
      stack[stack.length - 1].dashes.push(at)
    }
  }
  while (stack.length > 0) {
    const frame = stack.pop()
    if (frame) flushDashes(text, frame.dashes, frame.segStart, to, pairs)
  }
}

/**
 * Remove a complete paired aside around a hit. Quote boundaries break
 * pairing so interrupted dialogue cannot swallow narration. Unpaired
 * punctuation stays subject to the ordinary sentence guards.
 * @param {Match[]} matches
 * @param {Sentence} sentence
 * @param {string} text
 * @param {ReadonlyArray<ReadonlyRange>} quotes
 * @returns {{ matches: Match[], ranges: Range[] }}
 */
function extendParentheticals(matches, sentence, text, quotes) {
  /** @type {Range[]} */
  const pairs = []
  let from = sentence.start
  for (const [quoteStart, quoteEnd] of quotes) {
    if (quoteEnd <= from) continue
    if (quoteStart >= sentence.end) break
    const start = Math.max(from, quoteStart)
    const end = Math.min(sentence.end, quoteEnd)
    appendPairs(text, from, start, pairs)
    appendPairs(text, start, end, pairs)
    from = end
  }
  appendPairs(text, from, sentence.end, pairs)
  /** @type {Range[]} */
  const ranges = []
  const widened = matches.map((match) => {
    let pair
    for (const candidate of pairs) {
      if (candidate[0] <= match.start && match.end <= candidate[1]) {
        if (!pair || candidate[0] < pair[0]) pair = candidate
      }
    }
    if (!pair) return match
    ranges.push(pair)
    return { ...match, start: pair[0], end: pair[1] }
  })
  return { matches: widened, ranges }
}

export { appendPairs, extendParentheticals }
