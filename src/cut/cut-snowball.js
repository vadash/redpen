// @ts-strict

// Cut-lane adapter for the dependency-triple Snowball Radar: batches narration UD parses
// (reusing `udBySentence`), checks inactive-swipe consensus and rolling-window burstiness,
// verifies arc/action/antecedent safety, and emits `body` repeat matches.

/** @typedef {import('../core/types.js').AnnotatedPiece} AnnotatedPiece */
/** @typedef {import('../core/types.js').Lane} Lane */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('../core/types.js').UdParse} UdParse */
/** @typedef {import('../core/types.js').UdToken} UdToken */
/** @typedef {import('../scorch/snowball.js').SnowballTriple} SnowballTriple */
/** @typedef {import('../scorch/snowball.js').SnowballVerdict} SnowballVerdict */
/** @typedef {{ triple: SnowballTriple, sentenceIdx: number, verdict: SnowballVerdict }} SupportedTriple */

import { hitMatchesIgnore } from '../core/ignore-store.js'
import { overlaps } from '../core/text.js'
import {
  cacheSentenceKeys,
  collectSnowballEvidence,
  extractSentenceTriples,
  narrationNeedingParse,
} from '../scorch/snowball.js'
import { arcRule } from '../scorch/ud-arcs.js'
import { copyUdEmbeddings } from '../scorch/ud-embeddings.js'
import { buildPieceMap } from '../scorch/ud-frames-core.js'
import { carriesReference, dropsEvent, hasAntecedent } from './cut-model-actions.js'
import { matchIgnored, tropeHit } from './cut-scorch-matchers.js'
import { touchesProtected } from './cut-text.js'

/**
 * Shift document-relative UD tokens into sentence-local coordinates (`0..body.length`).
 * @param {readonly UdToken[]} tokens
 * @param {number} offset
 * @returns {UdToken[]}
 */
function toLocalTokens(tokens, offset) {
  return tokens.map((token) => ({
    ...token,
    start: token.start - offset,
    end: token.end - offset,
  }))
}

/**
 * Parse any unparsed sentence indices in `wanted` into `udBySentence` in one batched call.
 * @param {readonly number[]} wanted
 * @param {Sentence[]} allSentences
 * @param {string} masked
 * @param {UdParse} udParse
 * @param {(UdToken[] | undefined)[]} udBySentence
 */
async function ensureUdParsed(wanted, allSentences, masked, udParse, udBySentence) {
  const missing = [...new Set(wanted)].filter((idx) => !udBySentence[idx]?.length)
  if (missing.length === 0) return
  const parsed = await udParse(
    missing.map((idx) => masked.slice(allSentences[idx].start, allSentences[idx].end)),
  )
  missing.forEach((idx, at) => {
    const offset = allSentences[idx].start
    const local = parsed[at] ?? []
    const shifted = local.map((tok) => ({
      ...tok,
      start: tok.start + offset,
      end: tok.end + offset,
    }))
    copyUdEmbeddings(local, shifted)
    udBySentence[idx] = shifted
  })
}

/**
 * Whether any piece inside the triple's cut span (or its head/dependent tokens) is ignored.
 * @param {SnowballTriple} triple
 * @param {readonly UdToken[]} tokens
 * @param {readonly AnnotatedPiece[]} tagged
 * @param {ReadonlySet<string>} ignored
 * @returns {boolean}
 */
function triplePiecesIgnored(triple, tokens, tagged, ignored) {
  if (ignored.size === 0) return false
  const head = tokens[triple.headIdx]
  const dep = tokens[triple.depIdx]
  return tagged.some(
    (piece) =>
      (overlaps(piece.start, piece.end, triple.start, triple.end) ||
        (head !== undefined && overlaps(piece.start, piece.end, head.start, head.end)) ||
        (dep !== undefined && overlaps(piece.start, piece.end, dep.start, dep.end))) &&
      hitMatchesIgnore({ source: 'lemma', lemma: piece.lemma, text: piece.text }, ignored),
  )
}

/**
 * Verify one triggered snowball triple against UD arc promotion, concrete scene-event guards,
 * and next-sentence coreference.
 * @param {SupportedTriple} item
 * @param {Sentence[]} allSentences
 * @param {readonly (UdToken[] | undefined)[]} udBySentence
 * @param {string} masked
 * @returns {boolean}
 */
function verifyTripleCut(item, allSentences, udBySentence, masked) {
  const { triple, sentenceIdx } = item
  const sentence = allSentences[sentenceIdx]
  const docTokens = udBySentence[sentenceIdx]
  if (!docTokens?.length) return false
  const localTokens = toLocalTokens(docTokens, sentence.start)
  const localSpan = { start: triple.start - sentence.start, end: triple.end - sentence.start }
  const body = masked.slice(sentence.start, sentence.end)
  if (triple.kind === 'amod') {
    /** @type {Set<number>} */
    const deleted = new Set()
    localTokens.forEach((tok, idx) => {
      if (tok.start < localSpan.end && localSpan.start < tok.end) deleted.add(idx)
    })
    return deleted.size > 0 && !arcRule(localTokens, deleted).promote
  }
  if (!triple.anatomy && dropsEvent(localTokens, localSpan, body)) return false
  const nextSent = allSentences[sentenceIdx + 1]
  const nextDoc = udBySentence[sentenceIdx + 1]
  if (nextSent && nextDoc?.length) {
    const nextBody = masked.slice(nextSent.start, nextSent.end)
    const nextLocal = toLocalTokens(nextDoc, nextSent.start)
    if (carriesReference(nextBody, nextLocal) && hasAntecedent(localTokens)) return false
  }
  if (!triple.safeTrim || triple.independentLead) return true
  /** @type {Set<number>} */
  const deleted = new Set()
  localTokens.forEach((tok, idx) => {
    if (tok.start < localSpan.end && localSpan.start < tok.end) deleted.add(idx)
  })
  return deleted.size > 0 && !arcRule(localTokens, deleted).promote
}

/**
 * Collect candidate narration sentences and their extracted snowball triples.
 * @param {Lane} lane
 * @param {Sentence[]} allSentences
 * @param {readonly AnnotatedPiece[]} tagged
 * @param {UdParse} udParse
 * @param {(UdToken[] | undefined)[]} udBySentence
 * @param {readonly string[]} priors
 * @param {readonly string[]} alternateSwipes
 * @returns {Promise<Array<{ triple: SnowballTriple, sentenceIdx: number }>>}
 */
async function currentReplyTriples(
  lane,
  allSentences,
  tagged,
  udParse,
  udBySentence,
  priors,
  alternateSwipes,
) {
  /** @type {number[]} */
  const narrationIndices = []
  allSentences.forEach((sent, idx) => {
    if (touchesProtected(lane, sent.start, sent.end)) return
    if (lane.masked.slice(sent.start, sent.end).trim()) narrationIndices.push(idx)
  })
  if (narrationIndices.length === 0) return []
  const unparsed = narrationIndices.filter((idx) => !udBySentence[idx]?.length)
  if (unparsed.length > 0) {
    const wanted = narrationNeedingParse(unparsed, allSentences, tagged, priors, alternateSwipes)
    if (wanted.length > 0) {
      await ensureUdParsed(wanted, allSentences, lane.masked, udParse, udBySentence)
    }
  }
  const pieceMap = buildPieceMap(tagged)
  /** @type {Array<{ triple: SnowballTriple, sentenceIdx: number }>} */
  const extracted = []
  for (const idx of narrationIndices) {
    const tokens = udBySentence[idx]
    if (!tokens?.length) continue
    const sent = allSentences[idx]
    const triples = extractSentenceTriples(tokens, pieceMap, lane.masked, sent)
    const slice = lane.masked.slice(sent.start, sent.end).trim()
    if (slice) cacheSentenceKeys(slice, new Set(triples.map((triple) => triple.key)))
    for (const triple of triples) extracted.push({ triple, sentenceIdx: idx })
  }
  return extracted
}

/**
 * Emit verified snowball cuts into `kept`, deduplicating overlapping clause/modifier hits by highest score.
 * @param {SupportedTriple[]} supported
 * @param {Match[]} kept
 * @param {Lane} lane
 * @param {Sentence[]} allSentences
 * @param {readonly (UdToken[] | undefined)[]} udBySentence
 * @param {readonly AnnotatedPiece[]} tagged
 * @param {ReadonlySet<string>} ignored
 * @param {ReadonlySet<string>} authoredPatterns
 */
function emitSnowballHits(
  supported,
  kept,
  lane,
  allSentences,
  udBySentence,
  tagged,
  ignored,
  authoredPatterns,
) {
  supported.sort(
    (a, b) =>
      b.verdict.score - a.verdict.score ||
      a.triple.start - b.triple.start ||
      a.triple.end - b.triple.end,
  )
  for (const item of supported) {
    const { triple, sentenceIdx, verdict } = item
    if (kept.some((other) => overlaps(other.start, other.end, triple.start, triple.end))) continue
    const tokens = udBySentence[sentenceIdx] ?? []
    if (triplePiecesIgnored(triple, tokens, tagged, ignored)) continue
    const surface = lane.masked.slice(triple.start, triple.end)
    const hit = tropeHit(triple.start, triple.end, 'snowball')
    if (matchIgnored(hit, surface, ignored, authoredPatterns, { text: lane.masked })) continue
    if (!verifyTripleCut(item, allSentences, udBySentence, lane.masked)) continue
    hit.pack = 'body'
    hit.tier = 'repeat'
    if (triple.safeTrim) hit.safeTrim = true
    if (verdict.repeatSwipes !== undefined) hit.repeatSwipes = verdict.repeatSwipes
    else if (verdict.repeatFrom !== undefined) hit.repeatFrom = verdict.repeatFrom
    kept.push(hit)
  }
}

/**
 * Filter extracted triples to triggered entries outside user-excluded clauses and collect
 * next-sentence indices needed for antecedent verification.
 * @param {readonly { triple: SnowballTriple, sentenceIdx: number }[]} extracted
 * @param {ReadonlyMap<string, SnowballVerdict>} verdicts
 * @param {ReadonlySet<string>} userKeys
 * @param {number} sentenceCount
 * @returns {{ supported: SupportedTriple[], nextNeeded: number[] }}
 */
function filterSupportedTriples(extracted, verdicts, userKeys, sentenceCount) {
  /** @type {Set<string>} */
  const excludedClauses = new Set()
  for (const { triple, sentenceIdx } of extracted) {
    if (userKeys.has(triple.key)) excludedClauses.add(`${sentenceIdx}:${triple.clauseRootIdx}`)
  }
  /** @type {SupportedTriple[]} */
  const supported = []
  /** @type {number[]} */
  const nextNeeded = []
  for (const { triple, sentenceIdx } of extracted) {
    if (excludedClauses.has(`${sentenceIdx}:${triple.clauseRootIdx}`)) continue
    const verdict = verdicts.get(triple.key)
    if (!verdict?.triggered) continue
    supported.push({ triple, sentenceIdx, verdict })
    if (triple.kind === 'clause' && sentenceIdx + 1 < sentenceCount)
      nextNeeded.push(sentenceIdx + 1)
  }
  return { supported, nextNeeded }
}

/**
 * Add chat-local dependency-triple Snowball Radar matches corroborated by inactive-swipe
 * consensus (>= 2 swipes) or rolling-window burstiness across prior replies.
 * @param {{ kept: Match[], lane: Lane, settings: Settings, priors: string[], ignored: ReadonlySet<string>, authoredPatterns: ReadonlySet<string>, tagged: AnnotatedPiece[], allSentences: Sentence[], udParse?: UdParse, udBySentence: (UdToken[] | undefined)[] }} input
 */
async function addSnowballTics({
  kept,
  lane,
  settings,
  priors,
  ignored,
  authoredPatterns,
  tagged,
  allSentences,
  udParse,
  udBySentence,
}) {
  if (!udParse) return
  const alternateSwipes = settings.alternateSwipes ?? []
  if (priors.length < 2 && alternateSwipes.length < 2) return
  const extracted = await currentReplyTriples(
    lane,
    allSentences,
    tagged,
    udParse,
    udBySentence,
    priors,
    alternateSwipes,
  )
  if (extracted.length === 0) return
  const { verdicts, userKeys } = await collectSnowballEvidence({
    currentTriples: extracted.map(({ triple }) => triple),
    priors,
    alternateSwipes,
    userExclusions: settings.ticExclusions ?? [],
    opaqueTags: settings.opaqueTags,
    udParse,
  })
  const { supported, nextNeeded } = filterSupportedTriples(
    extracted,
    verdicts,
    userKeys,
    allSentences.length,
  )
  if (supported.length === 0) return
  if (nextNeeded.length > 0) {
    await ensureUdParsed(nextNeeded, allSentences, lane.masked, udParse, udBySentence)
  }
  emitSnowballHits(
    supported,
    kept,
    lane,
    allSentences,
    udBySentence,
    tagged,
    ignored,
    authoredPatterns,
  )
}

export { addSnowballTics }
