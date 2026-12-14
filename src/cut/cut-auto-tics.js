// @ts-strict

/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../scorch/tic-skeleton.js').AnalyzedSentence} AnalyzedSentence */
/** @typedef {{ start: number, end: number, key: string }} Gesture */

import { hitMatchesIgnore } from '../core/ignore-store.js'
import { effectiveOpaqueTags } from '../lists/lists.js'
import { cachedAnalysis } from '../scorch/tic-skeleton.js'
import { bareLemmaOf } from './cut-scorch-gates.js'
import { matchIgnored, matcherHit } from './cut-scorch-matchers.js'

const MIN_PRIORS = 3
const BODY =
  /\b(?:thumbs?|fingers?|fingertips?|hands?|knees?|shoulders?|lips?|jaw|brows?|eyelids?)\b/iu
const MOTION =
  /^(?:trace|draw|drum|tap|twitch|tremble|quiver|flutter|flex|curl|uncurl|fidget|shake|shiver|bob|bounce)$/u
const MANNER =
  /^(?:idle|idly|slow|slowly|small|tiny|lazy|lazily|absent|absently|absentmindedly|nervous|nervously|restlessly|soft|softly|quiet|quietly|slight|slightly|gentle|gently|faint|faintly|rhythmic|rhythmically|deliberate|deliberately)$/u
const SHAPE = /^(?:circle|pattern|rhythm|beat|arc|spiral)$/u
const LEAD = /^\s*(?:(?:he|she|they|i|you)\s+)?(?:his|her|their|my|your|our)?\s*$/iu
const GAP = /^\s+(?:(?:a|an|in|his|her|their|my|your|our)\s+)*$/iu
const TRAIL = /^[.!?…\s]*$/u
const CONTACT =
  /^\s+(?:on|along|against|over|across)\s+(?:his|her|their|my|your|our)\s+(?:palm|wrist|skin|hand|arm|back|shoulder|knee|thigh|hip|cheek)$/iu

/**
 * Require a self-contained physical beat. A name or a scene object can be absent
 * from a lemma skeleton, so check the discarded text before cutting the sentence.
 * @param {AnalyzedSentence} sentence
 * @param {string} masked
 * @returns {Gesture | undefined}
 */
function gestureOf({ tokens, start, end }, masked) {
  if (tokens.length < 3 || tokens.length > 5) return
  const [first] = tokens
  const last = tokens[tokens.length - 1]
  const lead = masked.slice(start, first.start)
  if (!LEAD.test(lead) || !TRAIL.test(masked.slice(last.end, end))) return
  const contact = CONTACT.test(masked.slice(tokens[tokens.length - 2].end, last.end))
  const length = contact ? tokens.length - 1 : tokens.length
  if (length < 3) return
  const words = [bareLemmaOf(first.token)]
  for (let at = 1; at < length; at++) {
    if (!GAP.test(masked.slice(tokens[at - 1].end, tokens[at].start))) return
    words.push(bareLemmaOf(tokens[at].token))
  }
  const key = gestureKey(words)
  if (!key) return
  return { start: start + lead.length - lead.trimStart().length, end: last.end, key }
}

/** @param {string[]} words */
function gestureKey(words) {
  const running = words[0] === 'run'
  const body = words[running ? 1 : 0]
  if (!BODY.test(body)) return
  const motion = running ? 'trace' : words[1]
  if (!MOTION.test(motion)) return
  const tail = words[words.length - 1]
  const shape = SHAPE.test(tail) ? tail : ''
  if (!shape && (motion === 'trace' || motion === 'draw')) return
  const modifiersEnd = shape ? words.length - 1 : words.length
  for (let at = 2; at < modifiersEnd; at++) {
    if (!MANNER.test(words[at])) return
  }
  return `${body} ${motion} ${shape}`.trimEnd()
}

/**
 * User requests can mention the habit inside a longer sentence or a quotation.
 * @param {AnalyzedSentence} sentence
 * @param {string} masked
 * @param {Set<string>} wanted
 */
function excludeGestures({ tokens }, masked, wanted) {
  for (let at = 0; at + 3 <= tokens.length; at++) {
    if (!BODY.test(tokens[at].token) && bareLemmaOf(tokens[at].token) !== 'run') continue
    for (let to = at + 3; to <= Math.min(at + 5, tokens.length); to++) {
      const { start } = tokens[at]
      const { end } = tokens[to - 1]
      const gesture = gestureOf({ tokens: tokens.slice(at, to), start, end }, masked)
      if (gesture) wanted.delete(gesture.key)
    }
  }
}

/**
 * @param {string} text
 * @param {string[]} opaqueTags
 * @param {ReadonlySet<string>} [ignored]
 * @returns {Promise<Gesture[]>}
 */
async function gestures(text, opaqueTags, ignored) {
  if (!BODY.test(text)) return []
  const { sentences, masked, quotes } = await cachedAnalysis(text, opaqueTags)
  /** @type {Gesture[]} */
  const found = []
  for (const sentence of sentences) {
    if (quotes.some(([a, b]) => a < sentence.end && sentence.start < b)) continue
    const gesture = gestureOf(sentence, masked)
    if (!gesture) continue
    if (
      ignored?.size &&
      sentence.tokens.some(({ token, start, end }) =>
        hitMatchesIgnore(
          { source: 'lemma', lemma: token, text: masked.slice(start, end) },
          ignored,
        ),
      )
    )
      continue
    found.push(gesture)
  }
  return found
}

/**
 * @param {Gesture[]} current
 * @param {string[]} priors
 * @param {readonly string[]} users
 * @param {string[]} tags
 */
async function gestureEvidence(current, priors, users, tags) {
  const wanted = new Set(current.map(({ key }) => key))
  const mentions = users.filter((user) => BODY.test(user)).map((user) => cachedAnalysis(user, tags))
  for (const { sentences, masked } of await Promise.all(mentions)) {
    for (const sentence of sentences) excludeGestures(sentence, masked, wanted)
  }
  /** @type {Map<string, Set<number>>} */
  const evidence = new Map()
  if (wanted.size === 0) return evidence
  const earlier = await Promise.all(priors.map((prior) => gestures(prior, tags)))
  for (const [at, beats] of earlier.entries()) {
    for (const { key } of beats) {
      if (!wanted.has(key)) continue
      const replies = evidence.get(key)
      if (replies) replies.add(at)
      else evidence.set(key, new Set([at]))
    }
  }
  return evidence
}

/**
 * Only current candidates need evidence. Keep the first prior index for provenance
 * and give each reply at most one vote for each habit.
 * @param {Match[]} kept
 * @param {string} text
 * @param {string[]} priors
 * @param {import('../core/types.js').Settings} settings
 * @param {import('../core/types.js').Lane} lane
 * @param {ReadonlySet<string>} ignored
 * @param {ReadonlySet<string>} authoredPatterns
 */
export async function addAutomaticTics(
  kept,
  text,
  priors,
  settings,
  lane,
  ignored,
  authoredPatterns,
) {
  if (priors.length < MIN_PRIORS || !BODY.test(lane.masked)) return
  const tags = effectiveOpaqueTags(settings)
  const current = await gestures(text, tags, ignored)
  if (current.length === 0) return
  const evidence = await gestureEvidence(current, priors, settings.ticExclusions ?? [], tags)
  for (const { start, end, key } of current) {
    const replies = evidence.get(key)
    if (!replies || replies.size < MIN_PRIORS) continue
    if (kept.some((other) => other.start < end && start < other.end)) continue
    if (lane.labels.some(([a, b]) => a < end && start < b)) continue
    const surface = lane.masked.slice(start, end)
    const match = matcherHit(start, end, 'word', undefined, surface)
    if (matchIgnored(match, surface, ignored, authoredPatterns, { text: lane.masked })) continue
    match.pack = 'body'
    match.tier = 'repeat'
    match.repeatFrom = replies.values().next().value
    kept.push(match)
  }
}
