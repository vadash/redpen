// @ts-strict

/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').ReadonlyRange} ReadonlyRange */
/** @typedef {import('../core/types.js').Sentence} Sentence */

import { HAS_WORD } from '../core/text.js'

/**
 * @param {string} text
 * @param {number} from
 * @param {number} to
 * @returns {boolean}
 */
function hasOddDashes(text, from, to) {
  let odd = false
  for (let at = text.indexOf('—', from); at >= 0 && at < to; at = text.indexOf('—', at + 1))
    odd = !odd
  return odd
}

/**
 * @param {string} text
 * @param {number} from
 * @param {number} to
 * @param {Range[]} pairs
 */
function appendPairs(text, from, to, pairs) {
  /** @type {number[]} */
  const opens = []
  const oddDashes = hasOddDashes(text, from, to)
  let dash = -1
  for (let at = from; at < to; at++) {
    switch (text[at]) {
      case '(':
        opens.push(at)
        break
      case ')': {
        const start = opens.pop()
        if (start !== undefined) pairs.push([start, at + 1])
        break
      }
      case '—': {
        if (oddDashes) break
        if (dash < 0) {
          dash = at
          break
        }
        const joinsWords = HAS_WORD.test(text[dash - 1] ?? '') && HAS_WORD.test(text[at + 1] ?? '')
        pairs.push([joinsWords ? dash + 1 : dash, at + 1])
        dash = -1
        break
      }
    }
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
