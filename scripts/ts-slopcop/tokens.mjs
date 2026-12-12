import { estimateTokenCount } from 'tokenx'

/** @param {string} text @returns {number} */
export function countTokens(text) {
  return estimateTokenCount(text)
}
