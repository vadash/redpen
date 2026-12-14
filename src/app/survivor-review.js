// @ts-strict

import { narrationBodies } from '../cut/cut-model.js'
import { cachedAnalysis, gramsOf } from '../scorch/tic-skeleton.js'

/** @typedef {import('../core/types.js').Score} Score */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {{ phrase: string, messages: number[] }} Frequency */

const REFERENCES = [
  'Her breath hitches.',
  'His jaw clenches.',
  'A ghost of a smile plays on his lips.',
  'He releases a breath he did not know he was holding.',
  'The silence stretches between them.',
  'Something unreadable flickers across her face.',
  'She files it away for later.',
]
const SPACES = /\s+/gu

/**
 * Both vectors are unit length. Keep only the closest pair in each reply.
 * @param {string[]} bodies
 * @param {Float32Array[]} vectors
 * @param {Float32Array[]} references
 */
function nearest(bodies, vectors, references) {
  let best = 0.9
  let match = ''
  for (const [at, vector] of vectors.entries()) {
    for (const [index, reference] of references.entries()) {
      let cosine = 0
      for (let i = 0; i < vector.length; i++) cosine += vector[i] * reference[i]
      if (cosine < best || (cosine === best && match)) continue
      best = cosine
      match = `- Similar narration (cosine ${cosine.toFixed(3)} to “${REFERENCES[index]}”): ${bodies[at].replace(SPACES, ' ')}`
    }
  }
  return match
}

/**
 * Count one vote per message. The export needs neither the drawer's adopted-word filters
 * nor the full sentence contexts for every phrase in a long chat.
 * @param {Map<string, Frequency>} counts
 * @param {Awaited<ReturnType<typeof cachedAnalysis>>} analysis
 * @param {number} message
 */
function countPhrases(counts, { masked, sentences }, message) {
  for (const sentence of sentences) {
    for (const { key, length, start, end } of gramsOf(sentence)) {
      if (length < 2) continue
      const row = counts.get(key)
      if (!row)
        counts.set(key, {
          phrase: masked.slice(start, end).replace(SPACES, ' '),
          messages: [message],
        })
      else if (row.messages.at(-1) !== message) row.messages.push(message)
    }
  }
}

/**
 * @param {Score} score
 * @param {Settings & { opaqueTags: string[] }} settings
 */
export function survivorReview(score, settings) {
  /** @type {Map<string, Frequency>} */
  const counts = new Map()
  /** @type {Float32Array[] | undefined} */
  let references
  /** @param {string} text @param {number} message @param {string[]} lines */
  const observe = async (text, message, lines) => {
    countPhrases(counts, await cachedAnalysis(text, settings.opaqueTags), message)
    if (!score.embed) return
    const bodies = narrationBodies(text, settings)
    if (bodies.length === 0) return
    references ??= await score.embed(REFERENCES)
    const match = nearest(bodies, await score.embed(bodies), references)
    if (match) lines.push(match)
  }
  /** Limit the frequency table so the reply excerpts stay easy to find. */
  const summary = () => {
    const lines = ['', '## Frequent phrases after replay across the whole chat', '']
    const rows = [...counts.values()]
      .filter((row) => row.messages.length >= 3)
      .sort((a, b) => b.messages.length - a.messages.length)
      .slice(0, 20)
    if (rows.length === 0) lines.push('None in three or more replies.')
    for (const { phrase, messages } of rows)
      lines.push(`- ${phrase} · ${messages.length} replies · Messages ${messages.join(', ')}`)
    if (references)
      lines.push(
        '',
        'Similar narration shows the closest example per reply at cosine 0.900 or above. Review these leads by hand. Similarity never triggers a cut.',
      )
    return lines
  }
  return { observe, summary }
}
