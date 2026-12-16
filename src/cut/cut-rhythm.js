// @ts-strict

/** @typedef {import('../core/types.js').Lane} Lane */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {Sentence & { text: string }} Beat */
/** @typedef {'negative' | 'manner' | 'echo' | 'escalation'} Fingerprint */
/** @typedef {{ key: Fingerprint, tails: Beat[] }} Rhythm */

import { hitMatchesIgnore } from '../core/ignore-store.js'
import { LANES, parseMarkup } from '../core/markup.js'
import { sentences } from '../core/text.js'
import { analyzeSentences } from '../scorch/pos.js'
import { addAmbientCuts, addContrastCuts } from './cut-rhythm-nlp.js'
import { trimDiscourseOpeners } from './cut-rhythm-openers.js'
import { matchIgnored, tropeHit } from './cut-scorch-matchers.js'
import { touchesProtected } from './cut-text.js'

const ANCHOR = /^(?:he|she|they|i|you|we) (\p{L}+)$/u
const ECHO = /^(?:actually|just|really|truly|genuinely) (\p{L}+)$/u
const MANNER =
  /^(?:slowly|carefully|deliberately|precisely|methodically|gently|softly|quietly|silently|steadily|intentionally|painfully|agonizingly|agonisingly|tentatively|hesitantly|patiently|reverently|firmly|cautiously|reluctantly|purposefully)$/u
const NEGATIVE =
  /^(?:(he|she|they|i|you|we) )?(?:(does|do|did|could|would|should|might|will)(?:n't| not)|(can)(?:'t| not|not)|(wo)n't) (?:even )?(?:move|speak|blink|breathe|flinch|react|respond|answer|stir|budge|hesitate|look away|say a word)$/u
const EMPHASIS = /^(?:very|really|utterly|absolutely|completely|[a-z]+ly) ([a-z]+)$/u
const REQUIRED_PRIORS = 2

/**
 * Normalize matched negative auxiliary so `won't`/`will not` and `can't`/`cannot` share one identity.
 * @param {RegExpExecArray} matched
 * @returns {string}
 */
function negativeAux(matched) {
  if (matched[3]) return 'can'
  if (matched[4]) return 'will'
  return matched[2] ?? ''
}

/**
 * Match grammatical roles before discarding the variable words. A negative
 * fragment must share its anchor's auxiliary and cannot carry a new subject.
 * @param {string} anchor
 * @param {string} next
 * @returns {Fingerprint | undefined}
 */
function fingerprint(anchor, next) {
  if (MANNER.test(next) && MANNER.test(anchor)) return 'manner'
  const negative = NEGATIVE.exec(next)
  if (negative && !negative[1]) {
    const lead = NEGATIVE.exec(anchor)
    if (lead?.[1] && negativeAux(lead) === negativeAux(negative)) return 'negative'
  }
  const echo = ECHO.exec(next)
  if (echo && ANCHOR.exec(anchor)?.[1] === echo[1]) return 'echo'
  if (EMPHASIS.exec(next)?.[1] === anchor) return 'escalation'
}

/** @param {Lane} lane @param {Sentence[]} ranges */
function rhythms(lane, ranges) {
  /** @type {Rhythm[]} */
  const found = []
  /** @type {Beat | undefined} */
  let anchor
  /** @type {Rhythm | undefined} */
  let run
  for (const { start, end } of ranges) {
    if (lane.masked[end - 1] !== '.' || end - start > 48) {
      anchor = undefined
      run = undefined
      continue
    }
    const text = lane.masked
      .slice(start, end - 1)
      .toLowerCase()
      .replaceAll('’', "'")
    const beat = { start, end: end - 1, text }
    const key = anchor && fingerprint(anchor.text, text)
    if (!key || !anchor || touchesProtected(lane, anchor.start, end)) {
      anchor = beat
      run = undefined
      continue
    }
    if (run?.key !== key) {
      run = { key, tails: [] }
      found.push(run)
    }
    run.tails.push(beat)
  }
  return found
}

/** @param {Rhythm} rhythm */
function hasLocalEvidence({ key, tails }) {
  return key === 'echo' || tails.length >= 2
}

/**
 * Each earlier reply gets one vote per shape. Stop reading history once all
 * the ambiguous pairs have enough evidence.
 * @param {Rhythm[]} current
 * @param {string[]} priors
 * @param {import('../core/types.js').Settings} settings
 */
function priorEvidence(current, priors, settings) {
  /** @type {Map<Fingerprint, number>} */
  const evidence = new Map()
  if (priors.length < REQUIRED_PRIORS) return evidence
  /** @type {Map<Fingerprint, number[]>} */
  const wanted = new Map()
  for (const rhythm of current) {
    if (!hasLocalEvidence(rhythm)) wanted.set(rhythm.key, [])
  }
  for (const [at, prior] of priors.entries()) {
    if (wanted.size === 0) break
    const lane = parseMarkup(prior, { opaqueTags: settings.opaqueTags }).lane(LANES.scorch)
    for (const { key } of rhythms(lane, sentences(lane.masked))) {
      const votes = wanted.get(key)
      if (!votes || votes.at(-1) === at) continue
      votes.push(at)
      if (votes.length < REQUIRED_PRIORS) continue
      evidence.set(key, votes[0])
      wanted.delete(key)
    }
  }
  return evidence
}

/**
 * @param {Rhythm[]} current
 * @param {string} text
 * @param {ReadonlySet<string>} ignored
 */
async function ignoredBeats(current, text, ignored) {
  /** @type {Set<number>} */
  const skipped = new Set()
  if (ignored.size === 0) return skipped
  const ranges = current.flatMap(({ tails }) => tails)
  const { pieces } = await analyzeSentences(text, ranges, { structural: false })
  for (const { start, end } of ranges) {
    if (
      pieces.some(
        (piece) =>
          piece.lemma &&
          piece.start >= start &&
          piece.end <= end &&
          hitMatchesIgnore({ source: 'lemma', lemma: piece.lemma, text: piece.text }, ignored),
      )
    )
      skipped.add(start)
  }
  return skipped
}

/**
 * @param {Match[]} kept
 * @param {Lane} lane
 * @param {import('../core/types.js').Settings} settings
 * @param {string[]} priors
 * @param {ReadonlySet<string>} ignored
 * @param {ReadonlySet<string>} authoredPatterns
 * @param {import('../core/types.js').AnnotatedPiece[]} [tagged]
 * @param {import('../core/types.js').UdParse} [udParse]
 * @param {(import('../core/types.js').UdToken[] | undefined)[]} [udBySentence]
 */
async function addRhythmMatches(
  kept,
  lane,
  settings,
  priors,
  ignored,
  authoredPatterns,
  tagged,
  udParse,
  udBySentence,
) {
  const ranges = sentences(lane.masked)
  await trimDiscourseOpeners(
    kept,
    ranges,
    lane,
    settings,
    priors,
    ignored,
    authoredPatterns,
    tagged,
    udParse,
    udBySentence,
  )
  if (tagged) {
    await addAmbientCuts(
      kept,
      ranges,
      lane,
      settings,
      priors,
      ignored,
      authoredPatterns,
      tagged,
      udParse,
      udBySentence,
    )
    await addContrastCuts(
      kept,
      ranges,
      lane,
      settings,
      priors,
      ignored,
      authoredPatterns,
      tagged,
      udParse,
      udBySentence,
    )
  }
  const current = rhythms(lane, ranges)
  if (current.length === 0) return
  const evidence = priorEvidence(current, priors, settings)
  const skipped = await ignoredBeats(current, lane.masked, ignored)
  for (const rhythm of current) {
    pushRhythmTails(kept, rhythm, evidence, skipped, lane, ignored, authoredPatterns)
  }
}

/**
 * Push non-ignored rhythm tails when supported by local or prior evidence.
 * @param {Match[]} kept
 * @param {Rhythm} rhythm
 * @param {Map<Fingerprint, number>} evidence
 * @param {Set<number>} skipped
 * @param {Lane} lane
 * @param {ReadonlySet<string>} ignored
 * @param {ReadonlySet<string>} authoredPatterns
 */
function pushRhythmTails(kept, rhythm, evidence, skipped, lane, ignored, authoredPatterns) {
  const local = hasLocalEvidence(rhythm)
  if (!local && !evidence.has(rhythm.key)) return
  for (const { start, end } of rhythm.tails) {
    if (skipped.has(start) || kept.some((other) => other.start < end && start < other.end)) continue
    const surface = lane.masked.slice(start, end)
    const match = tropeHit(start, end, 'rhythm')
    if (matchIgnored(match, surface, ignored, authoredPatterns, { text: lane.masked })) continue
    match.pack = 'melodrama'
    match.tier = 'repeat'
    if (local) match.repeatInReply = true
    else match.repeatFrom = evidence.get(rhythm.key)
    kept.push(match)
  }
}

export { addRhythmMatches }
