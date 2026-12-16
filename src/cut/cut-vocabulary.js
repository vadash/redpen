// @ts-strict

/** @typedef {import('../core/types.js').AnnotatedPiece} AnnotatedPiece */
/** @typedef {import('../core/types.js').Lane} Lane */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').Settings} Settings */

import { patternKey } from '../core/ignore-store.js'
import { LANES, parseMarkup } from '../core/markup.js'
import { CANON } from '../lists/list-quips.js'
import { analyzeSentences } from '../scorch/pos.js'
import { isNoun } from '../scorch/pos-tags.js'

const ARTICLE = /^(?:a|an|the)\s+$/iu
const CANON_KEY = patternKey(CANON)
const USER_CANON = /\bcanon\b/iu
const FIGURATIVE =
  /\b(?:mental(?:ly)?|emotional(?:ly)?|imaginary|internal|invisible|metaphorical)(?:\s+[\w'’]+){0,5}\s+$/iu
const SCENE_NOUNS = new Set([
  'N:ledger',
  'N:invoice',
  'N:logbook',
  'N:dossier',
  'N:spreadsheet',
  'N:subledger',
  'N:court',
  'N:courtroom',
  'N:judge',
  'N:lawyer',
  'N:attorney',
  'N:permit',
  'N:contract',
  'N:lease',
  'N:warrant',
])

/**
 * A user can introduce a prop and still get a figurative use in the same reply.
 * @param {AnnotatedPiece} piece
 * @param {string} masked
 */
export function sceneNoun(piece, masked) {
  if (!SCENE_NOUNS.has(piece.lemma) || !isNoun(piece)) return false
  const before = masked.slice(Math.max(0, piece.start - 80), piece.start)
  return !FIGURATIVE.test(before)
}

/**
 * Only a bare noun or its article can share protection. Longer authored
 * phrases and patterns carry their own evidence of rhetoric.
 * @param {Match} match
 * @param {AnnotatedPiece} noun
 * @param {string} masked
 */
export function nounHit(match, noun, masked) {
  if (match.pack !== 'clerical' && match.pack !== 'legal') return false
  if (match.source !== 'word' && match.source !== 'lemma') return false
  return match.start === noun.start || ARTICLE.test(masked.slice(match.start, noun.start))
}

/**
 * @param {Match[]} matches
 * @param {AnnotatedPiece[]} tagged
 * @param {Lane} lane
 * @param {Settings} settings
 * @returns {Promise<Match[]>}
 */
export async function protectUserVocabulary(matches, tagged, lane, settings) {
  const users = settings.ticExclusions
  if (matches.length === 0 || !users || users.length === 0) return matches
  const filtered = users.some((text) => USER_CANON.test(text))
    ? matches.filter((match) => match.entry !== CANON_KEY)
    : matches
  if (!settings.protectSceneProps) return filtered
  /** @type {Map<number, AnnotatedPiece>} */
  const nouns = new Map()
  for (const piece of tagged) {
    if (sceneNoun(piece, lane.masked)) nouns.set(piece.end, piece)
  }
  if (nouns.size === 0) return filtered
  /** @type {Map<Match, string>} */
  const candidates = new Map()
  for (const match of filtered) {
    const noun = nouns.get(match.end)
    if (noun && nounHit(match, noun, lane.masked)) candidates.set(match, noun.lemma)
  }
  if (candidates.size === 0) return filtered
  const needed = new Set(candidates.values())
  await Promise.all(
    users.map(async (text) => {
      const { masked } = parseMarkup(text, { opaqueTags: settings.opaqueTags }).lane(LANES.tic)
      const { pieces } = await analyzeSentences(masked, undefined, { structural: false })
      for (const piece of pieces) {
        if (needed.has(piece.lemma) && sceneNoun(piece, masked)) needed.delete(piece.lemma)
      }
    }),
  )
  return filtered.filter((match) => {
    const lemma = candidates.get(match)
    return !lemma || needed.has(lemma)
  })
}
