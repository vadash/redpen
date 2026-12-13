// @ts-strict

/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').Sentence} Sentence */

/**
 * Remove a complete paired aside around a hit. Unpaired punctuation stays
 * subject to the ordinary sentence guards.
 * @param {Match[]} matches
 * @param {Sentence} sentence
 * @param {string} text
 * @returns {{ matches: Match[], ranges: Range[] }}
 */
export function extendParentheticals(matches, sentence, text) {
  /** @type {number[]} */
  const opens = []
  /** @type {Range[]} */
  const pairs = []
  let dash = -1
  for (let at = sentence.start; at < sentence.end; at++) {
    const char = text[at]
    if (char === '(') opens.push(at)
    else if (char === ')') {
      const start = opens.pop()
      if (start !== undefined) pairs.push([start, at + 1])
    } else if (char === '—') {
      if (dash < 0) dash = at
      else {
        pairs.push([dash, at + 1])
        dash = -1
      }
    }
  }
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
