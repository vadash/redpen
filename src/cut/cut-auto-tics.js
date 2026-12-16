// @ts-strict

/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../scorch/tic-skeleton.js').AnalyzedSentence} AnalyzedSentence */
/** @typedef {{ start: number, end: number, key: string, safeTrim: boolean }} Gesture */

import { hitMatchesIgnore } from '../core/ignore-store.js'
import { effectiveOpaqueTags } from '../lists/lists.js'
import { cachedAnalysis } from '../scorch/tic-skeleton.js'
import { addFrameTics } from './cut-auto-frames.js'
import { bareLemmaOf } from './cut-scorch-gates.js'
import { matchIgnored, tropeHit } from './cut-scorch-matchers.js'

const MIN_PRIORS = 3
const BODY =
  /\b(?:thumbs?|fingers?|fingertips?|hands?|knees?|shoulders?|lips?|jaw|brows?|eyelids?)\b/iu
const MOTION =
  /^(?:trace|draw|drum|tap|twitch|tremble|quiver|flutter|flex|curl|uncurl|fidget|shake|shiver|bob|bounce|rub|press|scratch|circle|stroke)$/u
const MANNER =
  /^(?:idle|idly|slow|slowly|small|tiny|lazy|lazily|absent|absently|absentmindedly|nervous|nervously|restlessly|soft|softly|quiet|quietly|slight|slightly|gentle|gently|faint|faintly|rhythmic|rhythmically|deliberate|deliberately)$/u
const SHAPE = /^(?:circle|pattern|rhythm|beat|arc|spiral)$/u
const LEAD = /^\s*(?:(?:he|she|they|i|you)\s+)?(?:his|her|their|my|your|our)?\s*$/iu
const GAP = /^\s+(?:(?:a|an|in|his|her|their|my|your|our)\s+)*$/iu
const TRAIL = /^[.!?…\s]*$/u
const CLAUSE_SEP = /[,;—–.!?…:]/u
const CONTACT =
  /^\s+(?:on|along|against|over|across|into|through|under|beneath|between|around|down)\s+(?:(?:his|her|their|my|your|our|the|that|a|an)\s+)?(?:(?:soft|warm|tight|slick|smooth|damp|wet|bare|inner|outer|upper|lower)\s+)?(?:palm|wrist|skin|hand|arm|back|shoulder|knee|thigh|hip|cheek|crown|scalp|head|neck|nape|temple|jaw|mouth|lips|chest|stomach|belly|waist|ribs|spine|spot|throat)$/iu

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
  return {
    start: start + lead.length - lead.trimStart().length,
    end: last.end,
    key,
    safeTrim: false,
  }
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
 * Find the clause boundary and leading subject or possessive before a body token.
 * @param {string} masked
 * @param {number} start
 * @param {number} first
 */
function clauseLead(masked, start, first) {
  for (let at = first - 1; at >= start; at--) {
    if (CLAUSE_SEP.test(masked[at])) return { from: at + 1, lead: masked.slice(at + 1, first) }
  }
  return { from: start, lead: masked.slice(start, first) }
}

/**
 * @param {AnalyzedSentence['tokens']} tokens
 * @param {string} masked
 * @param {number} bodyAt
 * @returns {number}
 */
function motionAfter(tokens, masked, bodyAt) {
  for (let at = bodyAt + 1; at < Math.min(tokens.length, bodyAt + 5); at++) {
    if (CLAUSE_SEP.test(masked.slice(tokens[at - 1].end, tokens[at].start))) return -1
    if (MOTION.test(bareLemmaOf(tokens[at].token))) return at
  }
  return -1
}

/**
 * @param {AnalyzedSentence['tokens']} tokens
 * @param {number} motionAt
 * @returns {number}
 */
function shapeAfter(tokens, motionAt) {
  for (let at = motionAt + 1; at < Math.min(tokens.length, motionAt + 4); at++) {
    const lemma = bareLemmaOf(tokens[at].token)
    if (SHAPE.test(lemma)) return at
    if (!MANNER.test(lemma)) return -1
  }
  return -1
}

/**
 * @param {AnalyzedSentence['tokens']} tokens
 * @param {string} masked
 * @param {number} shapeAt
 * @returns {number}
 */
function contactEnd(tokens, masked, shapeAt) {
  const shapeEnd = tokens[shapeAt].end
  const next = tokens[shapeAt + 1]
  if (!next) return shapeEnd
  if (!CONTACT.test(masked.slice(shapeEnd, next.end)))
    return CLAUSE_SEP.test(masked.slice(shapeEnd, next.start)) ? shapeEnd : -1
  const after = tokens[shapeAt + 2]
  if (after && !CLAUSE_SEP.test(masked.slice(next.end, after.start))) return -1
  return next.end
}

/**
 * @param {AnalyzedSentence['tokens']} tokens
 * @param {string} body
 * @param {number} motionAt
 * @param {number} shapeAt
 */
function clauseKey(tokens, body, motionAt, shapeAt) {
  const motion = bareLemmaOf(tokens[motionAt].token)
  const words = [body, motion]
  for (let at = motionAt + 1; at < shapeAt; at++) words.push(bareLemmaOf(tokens[at].token))
  words.push(bareLemmaOf(tokens[shapeAt].token))
  return gestureKey(words)
}

/**
 * @param {AnalyzedSentence['tokens']} tokens
 * @param {string} masked
 * @param {number} start
 * @param {number} end
 * @param {number} bodyAt
 * @returns {{ gesture: Gesture, shapeAt: number } | undefined}
 */
function clauseGestureAt(tokens, masked, start, end, bodyAt) {
  const bodyToken = tokens[bodyAt]
  const body = bareLemmaOf(bodyToken.token)
  if (!BODY.test(body)) return
  const { from, lead } = clauseLead(masked, start, bodyToken.start)
  if (!LEAD.test(lead)) return
  const motionAt = motionAfter(tokens, masked, bodyAt)
  if (motionAt < 0) return
  const shapeAt = shapeAfter(tokens, motionAt)
  if (shapeAt < 0) return
  const key = clauseKey(tokens, body, motionAt, shapeAt)
  if (!key) return
  const spanEnd = contactEnd(tokens, masked, shapeAt)
  if (spanEnd < 0 || spanEnd > end) return
  return {
    gesture: {
      start: from + lead.length - lead.trimStart().length,
      end: spanEnd,
      key,
      safeTrim: true,
    },
    shapeAt,
  }
}

/**
 * Match a gesture inside real prose, from its possessive or body through its shape
 * and optional contact point. Clause-level matches use safe trimming so the rest of
 * the sentence stays intact.
 * @param {AnalyzedSentence} sentence
 * @param {string} masked
 * @returns {Gesture[]}
 */
function clauseGestures({ tokens, start, end }, masked) {
  /** @type {Gesture[]} */
  const found = []
  for (let bodyAt = 0; bodyAt < tokens.length; bodyAt++) {
    const match = clauseGestureAt(tokens, masked, start, end, bodyAt)
    if (!match) continue
    found.push(match.gesture)
    bodyAt = match.shapeAt
  }
  return found
}

/**
 * @param {AnalyzedSentence} sentence
 * @param {string} masked
 * @returns {Gesture[]}
 */
function gesturesOf(sentence, masked) {
  const whole = gestureOf(sentence, masked)
  if (whole) return [whole]
  return clauseGestures(sentence, masked)
}

/**
 * User requests can mention the habit inside a longer sentence or a quotation.
 * @param {AnalyzedSentence} sentence
 * @param {string} masked
 * @param {Set<string>} wanted
 */
function excludeGestures(sentence, masked, wanted) {
  const { tokens } = sentence
  for (let at = 0; at + 3 <= tokens.length; at++) {
    if (!BODY.test(tokens[at].token) && bareLemmaOf(tokens[at].token) !== 'run') continue
    for (let to = at + 3; to <= Math.min(at + 5, tokens.length); to++) {
      const { start } = tokens[at]
      const { end } = tokens[to - 1]
      const gesture = gestureOf({ tokens: tokens.slice(at, to), start, end }, masked)
      if (gesture) wanted.delete(gesture.key)
    }
  }
  for (const gesture of gesturesOf(sentence, masked)) wanted.delete(gesture.key)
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
    found.push(...gesturesOf(sentence, masked))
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
 * Add recurring body-gesture matches from prior replies.
 * @param {Match[]} kept
 * @param {string} text
 * @param {string[]} priors
 * @param {import('../core/types.js').Settings} settings
 * @param {import('../core/types.js').Lane} lane
 * @param {ReadonlySet<string>} ignored
 * @param {ReadonlySet<string>} authoredPatterns
 * @param {string[]} tags
 */
async function addGestureTics(kept, text, priors, settings, lane, ignored, authoredPatterns, tags) {
  if (!BODY.test(lane.masked)) return
  const current = await gestures(text, tags, ignored)
  if (current.length === 0) return
  const evidence = await gestureEvidence(current, priors, settings.ticExclusions ?? [], tags)
  for (const { start, end, key, safeTrim } of current) {
    const replies = evidence.get(key)
    if (!replies || replies.size < MIN_PRIORS) continue
    if (kept.some((other) => other.start < end && start < other.end)) continue
    if (lane.labels.some(([a, b]) => a < end && start < b)) continue
    const surface = lane.masked.slice(start, end)
    const match = tropeHit(start, end, 'auto-gesture')
    if (matchIgnored(match, surface, ignored, authoredPatterns, { text: lane.masked })) continue
    match.pack = 'body'
    match.tier = 'repeat'
    match.repeatFrom = replies.values().next().value
    if (safeTrim) match.safeTrim = true
    kept.push(match)
  }
}

/**
 * Add recurring gesture and syntactic-frame auto-tics.
 * @param {Match[]} kept
 * @param {string} text
 * @param {string[]} priors
 * @param {import('../core/types.js').Settings} settings
 * @param {import('../core/types.js').Lane} lane
 * @param {ReadonlySet<string>} ignored
 * @param {ReadonlySet<string>} authoredPatterns
 * @param {import('../core/types.js').AnnotatedPiece[]} [tagged]
 * @param {import('../core/types.js').UdParse} [udParse]
 */
export async function addAutomaticTics(
  kept,
  text,
  priors,
  settings,
  lane,
  ignored,
  authoredPatterns,
  tagged,
  udParse,
) {
  if (priors.length < MIN_PRIORS) return
  const tags = effectiveOpaqueTags(settings)
  await addGestureTics(kept, text, priors, settings, lane, ignored, authoredPatterns, tags)
  if (tagged)
    await addFrameTics(
      kept,
      priors,
      settings,
      lane,
      ignored,
      authoredPatterns,
      tagged,
      udParse,
      tags,
    )
}
