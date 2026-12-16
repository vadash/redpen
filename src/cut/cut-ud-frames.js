// @ts-strict

// Cut-lane adapter for the unified UD dependency-frame engine: applies ignore checks,
// repeat gating for commentary beats, listed melodrama tail trimming, and returns
// per-sentence UD tokens so downstream arc guards reuse the same parse.

/** @typedef {import('../core/types.js').AnnotatedPiece} AnnotatedPiece */
/** @typedef {import('../core/types.js').FrameHit} FrameHit */
/** @typedef {import('../core/types.js').FramePacks} FramePacks */
/** @typedef {import('../core/types.js').Lane} Lane */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('../core/types.js').UdParse} UdParse */
/** @typedef {import('../core/types.js').UdToken} UdToken */

import { hitMatchesIgnore } from '../core/ignore-store.js'
import { LANES, parseMarkup } from '../core/markup.js'
import { overlaps, sentences as sentenceRanges } from '../core/text.js'
import { analyzeSentences } from '../scorch/pos.js'
import { runUdFrames } from '../scorch/ud-frames.js'
import { matchIgnored, tropeHit } from './cut-scorch-matchers.js'
import { touchesProtected } from './cut-text.js'

const LISTED_TAIL = /^(?:whether [a-z ]+ or not|before \w+ (?:can|could) stop \w+sel(?:f|ves))$/iu
const TAIL_SEP = /[,;—–] *$| +$/u
const TERMINAL = /[.!?…*_]+$/u
const PREFIX = /\p{L}+ +\p{L}/u

const TRAILING_OUTER = /[\s"”»*_]$/u
const TRAILING_PUNCT = /[.!?…]$/u
const LEADING_OUTER = /[\s"“«*_]$/u
const THOUGHT_SPACE = /[ \t]/u

/**
 * Content and terminal punctuation bounds of one sentence slice, stripping outer quotes/emphasis and terminal punctuation.
 * @param {string} masked
 * @param {Sentence} sentence
 * @returns {{ start: number, contentEnd: number, punctEnd: number }}
 */
function sentenceContentBounds(masked, sentence) {
  const raw = masked.slice(sentence.start, sentence.end)
  let left = 0
  while (left < raw.length && LEADING_OUTER.test(raw[left])) left++
  let right = raw.length
  while (right > left && TRAILING_OUTER.test(raw[right - 1])) right--
  let contentEnd = right
  while (contentEnd > left && TRAILING_PUNCT.test(raw[contentEnd - 1])) contentEnd--
  return {
    start: sentence.start + left,
    contentEnd: sentence.start + contentEnd,
    punctEnd: sentence.start + right,
  }
}

/**
 * Whether sorted hits contiguously cover `[start, target]`.
 * @param {FrameHit[]} inside
 * @param {number} start
 * @param {number} target
 * @returns {boolean}
 */
function hitsCoverContent(inside, start, target) {
  let reach = start
  for (const hit of [...inside].sort((a, b) => a.start - b.start)) {
    if (hit.start > reach) break
    if (hit.end > reach) reach = hit.end
    if (reach >= target) return true
  }
  return reach >= target
}

/**
 * Extend one sentence's covering hits over leading field space and terminal punctuation.
 * @param {FrameHit[]} hits
 * @param {Sentence} sentence
 * @param {string} masked
 * @param {boolean} thought
 */
function absorbSentence(hits, sentence, masked, thought) {
  const { start, contentEnd, punctEnd } = sentenceContentBounds(masked, sentence)
  if (contentEnd <= start || punctEnd <= contentEnd) return
  const inside = hits.filter((h) => h.start >= start && h.end <= contentEnd)
  if (inside.length === 0 || !hitsCoverContent(inside, start, contentEnd)) return
  if (thought) {
    const first = inside.find((h) => h.start === start)
    if (first) while (first.start > 0 && THOUGHT_SPACE.test(masked[first.start - 1])) first.start--
  }
  const tail = inside.filter((h) => h.end === contentEnd).at(-1)
  if (!tail) return
  tail.end = punctEnd
  if (thought) tail.safeTrim = true
}

/**
 * Extend hits covering a whole sentence's content to include its terminal punctuation so quotes/fields don't retain an orphan period.
 * @param {FrameHit[]} hits
 * @param {Sentence[]} allSentences
 * @param {string} masked
 * @param {boolean} thought
 */
function absorbSentenceTerminals(hits, allSentences, masked, thought) {
  for (const sentence of allSentences) absorbSentence(hits, sentence, masked, thought)
}

/**
 * Clamp one listed melodrama regex match inside a sentence to its detachable tail.
 * @param {Match} hit
 * @param {number} start
 * @param {number} end
 * @param {string} text
 */
function clampListedTail(hit, start, end, text) {
  if (hit.end < start + text.length || hit.end > end || hit.start <= start) return
  if (hit.pack !== 'melodrama' || hit.source !== 'regex') return
  if (!LISTED_TAIL.test(text.slice(hit.start - start))) return
  const prefix = text.slice(0, hit.start - start)
  const separator = TAIL_SEP.exec(prefix)
  if (!separator || !PREFIX.test(prefix)) return
  hit.start -= separator[0].length
  hit.end = Math.min(hit.end, start + text.length)
  hit.safeTrim = true
}

/**
 * Clamp melodrama pack's listed `whether ... or not` / `before ... can stop ...self` matches
 * to their detachable clause so short actions do not fall with the tail.
 * @param {Match[]} kept
 * @param {Lane} lane
 * @param {Sentence[]} allSentences
 */
function protectListedTails(kept, lane, allSentences) {
  if (kept.length === 0) return
  for (const { start, end } of allSentences) {
    if (touchesProtected(lane, start, end)) continue
    const text = lane.masked.slice(start, end).replace(TERMINAL, '').replaceAll('’', "'")
    for (const hit of kept) clampListedTail(hit, start, end, text)
  }
}

/**
 * Whether `hit` is ignored by entry, text surface, or any contained wink lemma.
 * @param {Match} hit
 * @param {string} surface
 * @param {Lane} lane
 * @param {ReadonlySet<string>} ignored
 * @param {readonly AnnotatedPiece[]} tagged
 * @param {ReadonlySet<string>} authoredPatterns
 * @returns {boolean}
 */
function isFrameIgnored(hit, surface, lane, ignored, tagged, authoredPatterns) {
  if (ignored.size === 0) return false
  if (matchIgnored(hit, surface, ignored, authoredPatterns, { text: lane.masked })) return true
  return tagged.some(
    (piece) =>
      piece.start >= hit.start &&
      piece.end <= hit.end &&
      piece.lemma &&
      hitMatchesIgnore({ source: 'lemma', lemma: piece.lemma, text: piece.text }, ignored),
  )
}

/**
 * Mark adjacent narration-only commentary hits as mutually corroborating clusters.
 * @param {FrameHit[]} hits
 * @param {Lane} lane
 */
function markCommentaryClusters(hits, lane) {
  const solo = hits.filter((h) => h.family === 'commentary' && h.tier === 'repeat' && !h.safeTrim)
  for (let i = 1; i < solo.length; i++) {
    const prev = solo[i - 1]
    const cur = solo[i]
    if (!touchesProtected(lane, prev.end, cur.start) && cur.start - prev.end <= 4) {
      prev.cluster = true
      cur.cluster = true
    }
  }
}

/**
 * Extract repeat-gated commentary keys present in one prior reply.
 * @param {string} prior
 * @param {Settings} settings
 * @param {UdParse} udParse
 * @returns {Promise<Set<string>>}
 */
async function commentaryKeysInPrior(prior, settings, udParse) {
  /** @type {Set<string>} */
  const keys = new Set()
  if (typeof prior !== 'string' || !prior.trim()) return keys
  const lane = parseMarkup(prior, { opaqueTags: settings.opaqueTags }).lane(LANES.scorch)
  const ranges = sentenceRanges(lane.masked)
  const { pieces } = await analyzeSentences(lane.masked, ranges, { structural: false })
  const { hits } = await runUdFrames({
    masked: lane.masked,
    sentences: ranges,
    tagged: pieces,
    lane,
    packs: { counting: false, legal: false, clerical: false, quips: false, melodrama: true },
    udParse,
  })
  for (const hit of hits) {
    if (!hit.repeatKey) continue
    if (hit.narrationOnly && touchesProtected(lane, hit.start, hit.end)) continue
    keys.add(hit.repeatKey)
  }
  return keys
}

/**
 * Gather repeat evidence for repeat-gated commentary keys across prior replies.
 * @param {Set<string>} needed
 * @param {string[]} priors
 * @param {Settings} settings
 * @param {UdParse | undefined} udParse
 * @returns {Promise<Map<string, number>>}
 */
async function commentaryPriorEvidence(needed, priors, settings, udParse) {
  /** @type {Map<string, number>} */
  const evidence = new Map()
  if (needed.size === 0 || !udParse || priors.length === 0) return evidence
  const perPrior = await Promise.all(
    priors.map((prior) => commentaryKeysInPrior(prior, settings, udParse)),
  )
  for (const [at, keys] of perPrior.entries()) {
    for (const key of keys) {
      if (needed.delete(key)) evidence.set(key, at)
    }
    if (needed.size === 0) break
  }
  return evidence
}

/**
 * Enabled UD frame families for one call.
 * @param {Settings} settings
 * @returns {FramePacks}
 */
function framePacks(settings) {
  return {
    counting: Boolean(settings.packCounting),
    legal: Boolean(settings.packLegal),
    clerical: Boolean(settings.packClerical),
    quips: Boolean(settings.packQuips),
    melodrama: Boolean(settings.packMelodrama),
    body: Boolean(settings.packBody),
  }
}

/**
 * Drop skipped/protected raw hits and mark commentary clusters before evidence checks.
 * @param {FrameHit[]} hits
 * @param {Lane} lane
 * @param {Sentence[]} allSentences
 * @param {boolean} thought
 * @returns {FrameHit[]}
 */
function filterFrameHits(hits, lane, allSentences, thought) {
  const filtered = hits.filter((hit) => {
    if (lane.skipRanges.some(([a, b]) => overlaps(hit.start, hit.end, a, b))) return false
    if (hit.narrationOnly && !thought && touchesProtected(lane, hit.start, hit.end)) return false
    return true
  })
  absorbSentenceTerminals(filtered, allSentences, lane.masked, thought)
  markCommentaryClusters(filtered, lane)
  return filtered
}

/**
 * Chain keys whose first-hit span is ignored so every follower in the same chain is dropped.
 * @param {FrameHit[]} hits
 * @param {Lane} lane
 * @param {ReadonlySet<string>} ignored
 * @param {readonly AnnotatedPiece[]} tagged
 * @param {ReadonlySet<string>} authoredPatterns
 * @returns {Set<string>}
 */
function ignoredChainGroups(hits, lane, ignored, tagged, authoredPatterns) {
  /** @type {Set<string>} */
  const groups = new Set()
  for (const hit of hits) {
    if (hit.tier !== 'first' || !hit.repeatKey?.startsWith('chain:')) continue
    const surface = lane.masked.slice(hit.start, hit.end)
    const probe = tropeHit(hit.start, hit.end, hit.family)
    if (isFrameIgnored(probe, surface, lane, ignored, tagged, authoredPatterns)) {
      groups.add(hit.repeatKey)
    }
  }
  return groups
}

/**
 * Collect the total character span of each ignored chain key.
 * @param {FrameHit[]} hits
 * @param {ReadonlySet<string>} ignoredGroups
 * @returns {Map<string, [number, number]>}
 */
function ignoredChainSpans(hits, ignoredGroups) {
  /** @type {Map<string, [number, number]>} */
  const spans = new Map()
  for (const hit of hits) {
    if (!hit.repeatKey || !ignoredGroups.has(hit.repeatKey)) continue
    const span = spans.get(hit.repeatKey) ?? [hit.start, hit.end]
    span[0] = Math.min(span[0], hit.start)
    span[1] = Math.max(span[1], hit.end)
    spans.set(hit.repeatKey, span)
  }
  return spans
}

/**
 * Whether a non-grouped hit lies inside an ignored chain's total span.
 * @param {FrameHit} hit
 * @param {Map<string, [number, number]>} blockedSpan
 * @returns {boolean}
 */
function overlapsIgnoredChain(hit, blockedSpan) {
  if (hit.repeatKey) return false
  for (const [start, end] of blockedSpan.values()) {
    if (hit.start < end && start < hit.end) return true
  }
  return false
}

/**
 * Apply repeat evidence, ignore groups, and emit validated hits into `resolved`.
 * @param {FrameHit[]} hits
 * @param {Match[]} resolved
 * @param {Lane} lane
 * @param {boolean} thought
 * @param {Map<string, number>} evidence
 * @param {ReadonlySet<string>} ignored
 * @param {readonly AnnotatedPiece[]} tagged
 * @param {ReadonlySet<string>} authoredPatterns
 */
function emitFrameHits(hits, resolved, lane, thought, evidence, ignored, tagged, authoredPatterns) {
  const ignoredGroups = ignoredChainGroups(hits, lane, ignored, tagged, authoredPatterns)
  const blockedSpan = ignoredChainSpans(hits, ignoredGroups)
  const toEmit = thought ? mergeThoughtChains(hits) : hits
  const seenKeys = new Set()
  for (const hit of toEmit) {
    if (hit.repeatKey && ignoredGroups.has(hit.repeatKey)) continue
    if (overlapsIgnoredChain(hit, blockedSpan)) continue
    if (hit.tier === 'repeat') {
      const key = hit.repeatKey ?? hit.family
      const local = !thought && (Boolean(hit.cluster) || seenKeys.has(key))
      seenKeys.add(key)
      const from = evidence.get(key)
      if (!local && from === undefined) continue
      pushFrameMatch(resolved, lane, hit, ignored, tagged, authoredPatterns, from)
      continue
    }
    pushFrameMatch(resolved, lane, hit, ignored, tagged, authoredPatterns, undefined)
  }
}

/**
 * Convert raw UD frame hits into Scorch matches, applying protection, repeat gates, overlap dedupe, and ignores.
 * @param {{ resolved: Match[], lane: Lane, settings: Settings, priors: string[], ignored: ReadonlySet<string>, authoredPatterns: ReadonlySet<string>, tagged: AnnotatedPiece[], allSentences: Sentence[], udParse?: UdParse, thought?: boolean }} input
 * @returns {Promise<(UdToken[] | undefined)[]>}
 */
async function addUdFrames({
  resolved,
  lane,
  settings,
  priors,
  ignored,
  authoredPatterns,
  tagged,
  allSentences,
  udParse,
  thought = false,
}) {
  if (settings.packMelodrama && !thought) protectListedTails(resolved, lane, allSentences)
  const { hits, udBySentence } = await runUdFrames({
    masked: lane.masked,
    sentences: allSentences,
    tagged,
    lane,
    packs: framePacks(settings),
    udParse,
  })
  if (hits.length === 0) return udBySentence
  hits.sort((a, b) => a.start - b.start || b.end - a.end)
  const filtered = filterFrameHits(hits, lane, allSentences, thought)
  const repeatKeys = new Set(
    filtered
      .filter((h) => h.tier === 'repeat' && h.repeatKey && !h.cluster)
      .map((h) => /** @type {string} */ (h.repeatKey)),
  )
  const evidence = await commentaryPriorEvidence(repeatKeys, priors, settings, udParse)
  emitFrameHits(filtered, resolved, lane, thought, evidence, ignored, tagged, authoredPatterns)
  return udBySentence
}

/**
 * Merge multi-sentence authority chain hits into one span for tracker thoughts so trailing whitespace trims cleanly.
 * @param {FrameHit[]} hits
 * @returns {FrameHit[]}
 */
function mergeThoughtChains(hits) {
  /** @type {FrameHit[]} */
  const out = []
  /** @type {Map<string, FrameHit>} */
  const chains = new Map()
  for (const hit of hits) {
    if (hit.tier === 'first' && hit.repeatKey?.startsWith('chain:')) {
      const existing = chains.get(hit.repeatKey)
      if (existing) {
        existing.start = Math.min(existing.start, hit.start)
        existing.end = Math.max(existing.end, hit.end)
        continue
      }
      const copy = { ...hit }
      chains.set(hit.repeatKey, copy)
      out.push(copy)
      continue
    }
    out.push(hit)
  }
  return out
}

/**
 * Push one validated frame hit into `resolved` unless overlapped by custom/same-pack hits or ignored.
 * @param {Match[]} resolved
 * @param {Lane} lane
 * @param {FrameHit} hit
 * @param {ReadonlySet<string>} ignored
 * @param {readonly AnnotatedPiece[]} tagged
 * @param {ReadonlySet<string>} authoredPatterns
 * @param {number | undefined} repeatFrom
 */
function pushFrameMatch(resolved, lane, hit, ignored, tagged, authoredPatterns, repeatFrom) {
  if (
    resolved.some(
      (other) =>
        overlaps(hit.start, hit.end, other.start, other.end) &&
        (other.tier === 'custom' ||
          (hit.family === 'commentary' && other.pack === 'melodrama') ||
          (hit.family === 'body-state' && other.pack === 'body' && other.tier === 'first')),
    )
  ) {
    return
  }
  const surface = lane.masked.slice(hit.start, hit.end)
  if (!surface) return
  const match = tropeHit(hit.start, hit.end, hit.family)
  if (isFrameIgnored(match, surface, lane, ignored, tagged, authoredPatterns)) return
  match.pack = hit.pack
  match.tier = hit.tier
  if (hit.safeTrim) match.safeTrim = true
  if (repeatFrom !== undefined) match.repeatFrom = repeatFrom
  else if (hit.tier === 'repeat') match.repeatInReply = true
  resolved.push(match)
}

export { addUdFrames }
