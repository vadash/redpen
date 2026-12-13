// @ts-strict

// Raw sentence preview after recorded removals. No live punctuation or capitalisation cleanup is simulated.

import { overlapsSentence, sliceWalk } from './debug-stream.js'

/**
 * Actual removal spans take precedence over report cuts, which can omit seam punctuation.
 * @param {import('./debug-export-types.js').PreparedReply} reply
 * @param {import('../core/types.js').Range} span
 * @returns {string | null}
 */
function remainderOf(reply, span) {
  const sentence = reply.found.find((candidate) => overlapsSentence(candidate, span))
  if (!sentence) return null
  const omit = reply.spans.length > 0 ? reply.spans : reply.numbered.map((cut) => cut.span)
  return sliceWalk(reply.original, sentence.start, sentence.end, reply.pieces, null, omit, true)
    .replace(/\s+/gu, ' ')
    .trim()
}

export { remainderOf }
