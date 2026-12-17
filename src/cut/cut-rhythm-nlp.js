// @ts-strict

// NLP-driven rhythm cuts: paragraph-final zero-overlap ambient scenery
// (including single-sentence paragraphs) and UD-verified structural antithesis pairs (Not X. Y.).

/** @typedef {import('../core/types.js').AnnotatedPiece} AnnotatedPiece */
/** @typedef {import('../core/types.js').Lane} Lane */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('../core/types.js').UdParse} UdParse */
/** @typedef {import('../core/types.js').UdToken} UdToken */

import { hitMatchesIgnore } from '../core/ignore-store.js'
import { LANES, parseMarkup } from '../core/markup.js'
import { sentences as sentenceRanges } from '../core/text.js'
import { analyzeSentences } from '../scorch/pos.js'
import { isDeterminer, isNoun, isPronoun, isProperNoun, isVerb } from '../scorch/pos-tags.js'
import { resolveLocalUd } from './cut-rhythm-openers.js'
import { bareLemmaOf } from './cut-scorch-gates.js'
import { matchIgnored, tropeHit } from './cut-scorch-matchers.js'
import { touchesProtected } from './cut-text.js'

const DISTAL_LOCATIVE =
  /\b(?:outside|somewhere|overhead|down\s+the\s+(?:hall|hallway|corridor|street|road|block|stairs|driveway)|in\s+the\s+(?:distance|next\s+room|hall|hallway|yard|street|driveway|alley|kitchen|background)|across\s+the\s+(?:street|yard|room|hall|lot|alley|courtyard)|far\s+off|from\s+outside|out\s+in\s+the)\b/iu
const CHARACTER_PRONOUN =
  /\b(?:i|me|my|mine|myself|you|your|yours|yourself|he|him|his|himself|she|her|hers|herself|we|us|our|ours|they|them|their|theirs)\b/iu
const NOT_LEAD = /^Not[ \t]+/u
const NEG_LEAD = /^(?:Not|No|Never)\b/u
const WORD_SPLIT = /\s+/u
const AMBIENT_MIN_PRIORS = 3
const CONTRAST_MIN_PRIORS = 2
const MAX_CONTRAST_LEN = 48
const AMBIENT_CACHE_LIMIT = 64
/** @type {Map<string, Promise<Set<string>>>} */
const ambientCache = new Map()

/**
 * Group sentence ranges into paragraph slices separated by newlines in `masked`.
 * @param {string} masked
 * @param {Sentence[]} ranges
 * @returns {Sentence[][]}
 */
function paragraphsOf(masked, ranges) {
  /** @type {Sentence[][]} */
  const paragraphs = []
  /** @type {Sentence[]} */
  let current = []
  for (const sentence of ranges) {
    if (current.length > 0) {
      const prev = current[current.length - 1]
      if (masked.slice(prev.end, sentence.start).includes('\n')) {
        paragraphs.push(current)
        current = []
      }
    }
    current.push(sentence)
  }
  if (current.length > 0) paragraphs.push(current)
  return paragraphs
}

/**
 * Content noun/proper-noun lemmas inside a sentence slice.
 * @param {AnnotatedPiece[]} pieces
 * @param {number} start
 * @param {number} end
 * @returns {Set<string>}
 */
function nominalLemmasIn(pieces, start, end) {
  /** @type {Set<string>} */
  const lemmas = new Set()
  for (const piece of pieces) {
    if (piece.start < start || piece.end > end) continue
    if (!isNoun(piece) || isPronoun(piece)) continue
    const lemma = piece.lemma ? bareLemmaOf(piece.lemma) : piece.text.toLowerCase()
    if (lemma.length >= 3) lemmas.add(lemma)
  }
  return lemmas
}

/**
 * Whether `lastNominals` shares any content noun with the earlier paragraph, preceding paragraph
 * (for single-sentence paragraphs), or next sentence.
 * @param {Set<string>} lastNominals
 * @param {Sentence[]} paragraph
 * @param {Sentence[] | undefined} prevParagraph
 * @param {Sentence | undefined} nextSentence
 * @param {AnnotatedPiece[]} pieces
 * @returns {boolean}
 */
function overlapsContextNominals(lastNominals, paragraph, prevParagraph, nextSentence, pieces) {
  const last = paragraph[paragraph.length - 1]
  if (paragraph.length >= 2) {
    const earlier = nominalLemmasIn(pieces, paragraph[0].start, last.start)
    if ([...lastNominals].some((lemma) => earlier.has(lemma))) return true
  } else if (prevParagraph && prevParagraph.length > 0) {
    const prevEnd = prevParagraph[prevParagraph.length - 1].end
    const earlier = nominalLemmasIn(pieces, prevParagraph[0].start, prevEnd)
    if ([...lastNominals].some((lemma) => earlier.has(lemma))) return true
  }
  if (!nextSentence) return false
  const next = nominalLemmasIn(pieces, nextSentence.start, nextSentence.end)
  return [...lastNominals].some((lemma) => next.has(lemma))
}

/**
 * Pick the clause-body subject noun and predicate word from an ambient sentence slice,
 * skipping any leading locative before a comma and tolerating Wink POS noun-tagged `-s` verbs.
 * @param {AnnotatedPiece[]} slice
 * @param {string} masked
 * @param {Sentence} last
 * @returns {{ subject: AnnotatedPiece, predicate: AnnotatedPiece } | null}
 */
function ambientSubjectAndVerb(slice, masked, last) {
  const commaAt = masked.indexOf(',', last.start)
  const bodyStart = commaAt > last.start && commaAt < last.end ? commaAt + 1 : last.start
  const body = slice.filter((piece) => piece.start >= bodyStart)
  const pool = body.length >= 2 ? body : slice
  const verb = pool.find((piece, at) => at > 0 && isVerb(piece))
  const predicate = verb ?? (pool.length >= 2 ? pool[pool.length - 1] : undefined)
  if (!predicate) return null
  const before = pool.filter((piece) => piece.end <= predicate.start && !isPronoun(piece))
  const subject =
    before.find((piece) => isNoun(piece)) ??
    before.find((piece) => !isDeterminer(piece) && piece.text.length >= 3)
  if (!subject) return null
  return { subject, predicate }
}

/**
 * Inspect one paragraph's final sentence (including single-sentence paragraphs inside multi-paragraph replies)
 * as an isolated ambient scenery candidate.
 * @param {Lane} lane
 * @param {Sentence[][]} paragraphs
 * @param {number} pAt
 * @param {AnnotatedPiece[]} pieces
 * @returns {{ sentence: Sentence, keys: string[], subjectLemma: string } | null}
 */
function ambientCandidateIn(lane, paragraphs, pAt, pieces) {
  const paragraph = paragraphs[pAt]
  if (paragraphs.length < 2 && paragraph.length < 2) return null
  const last = paragraph[paragraph.length - 1]
  if (touchesProtected(lane, last.start, last.end)) return null
  const text = lane.masked.slice(last.start, last.end)
  if (CHARACTER_PRONOUN.test(text) || !text.endsWith('.')) return null
  const slice = pieces.filter((piece) => piece.start >= last.start && piece.end <= last.end)
  if (slice.length < 3 || slice.length > 14) return null
  if (slice.some((_piece, at) => isProperNoun(slice, at))) return null
  const pair = ambientSubjectAndVerb(slice, lane.masked, last)
  if (!pair) return null
  const lastNominals = nominalLemmasIn(pieces, last.start, last.end)
  if (lastNominals.size === 0) return null
  if (
    overlapsContextNominals(
      lastNominals,
      paragraph,
      paragraphs[pAt - 1],
      paragraphs[pAt + 1]?.[0],
      pieces,
    )
  ) {
    return null
  }
  const subjectLemma = pair.subject.lemma
    ? bareLemmaOf(pair.subject.lemma)
    : pair.subject.text.toLowerCase()
  const verbLemma = pair.predicate.lemma
    ? bareLemmaOf(pair.predicate.lemma)
    : pair.predicate.text.toLowerCase()
  const keys = [`amb:${subjectLemma}|${verbLemma}`]
  if (DISTAL_LOCATIVE.test(text)) keys.push('amb:distal-coda')
  return { sentence: last, keys, subjectLemma }
}

/**
 * Extract paragraph-final zero-overlap ambient scenery candidates from a lane and its POS pieces.
 * @param {Lane} lane
 * @param {Sentence[]} ranges
 * @param {AnnotatedPiece[]} pieces
 * @returns {Array<{ sentence: Sentence, keys: string[], subjectLemma: string }>}
 */
function ambientCandidates(lane, ranges, pieces) {
  const paragraphs = paragraphsOf(lane.masked, ranges)
  /** @type {Array<{ sentence: Sentence, keys: string[], subjectLemma: string }>} */
  const found = []
  for (let pAt = 0; pAt < paragraphs.length; pAt++) {
    const candidate = ambientCandidateIn(lane, paragraphs, pAt, pieces)
    if (candidate) found.push(candidate)
  }
  return found
}

/**
 * Ambient keys from one prior reply, excluding cached entries.
 * @param {string} text
 * @param {Settings} settings
 * @returns {Promise<Set<string>>}
 */
async function computeAmbientKeys(text, settings) {
  const lane = parseMarkup(text, { opaqueTags: settings.opaqueTags }).lane(LANES.scorch)
  const ranges = sentenceRanges(lane.masked)
  if (ranges.length < 2) return new Set()
  const { pieces } = await analyzeSentences(lane.masked, ranges, { structural: false })
  return new Set(
    ambientCandidates(
      lane,
      ranges,
      pieces.filter((piece) => piece.word),
    ).flatMap(({ keys }) => keys),
  )
}

/**
 * Ambient keys from one prior reply, cached per text and opaque-tag list.
 * @param {string} text
 * @param {Settings} settings
 * @returns {Promise<Set<string>>}
 */
function ambientKeysOf(text, settings) {
  if (typeof text !== 'string' || !text.trim()) return Promise.resolve(new Set())
  const tags = settings.opaqueTags
  const opaque = Array.isArray(tags) ? tags.join('\0') : (tags ?? '')
  const key = `${opaque}\0${text}`
  let pending = ambientCache.get(key)
  if (pending) {
    ambientCache.delete(key)
    ambientCache.set(key, pending)
  } else {
    pending = computeAmbientKeys(text, settings)
    ambientCache.set(key, pending)
    if (ambientCache.size > AMBIENT_CACHE_LIMIT) {
      const oldest = ambientCache.keys().next().value
      if (oldest !== undefined) ambientCache.delete(oldest)
    }
  }
  return pending
}

/**
 * Whether every ambient candidate already won or can no longer reach the minimum prior votes.
 * @param {readonly { keys: string[] }[]} candidates
 * @param {ReadonlyMap<string, Set<number>>} votes
 * @param {number} remaining
 * @returns {boolean}
 */
function ambientVotesSettled(candidates, votes, remaining) {
  return candidates.every(
    ({ keys }) =>
      keys.some((key) => (votes.get(key)?.size ?? 0) >= AMBIENT_MIN_PRIORS) ||
      keys.every((key) => (votes.get(key)?.size ?? 0) + remaining < AMBIENT_MIN_PRIORS),
  )
}

/**
 * Verify via UD that an ambient candidate has a common-noun inanimate `nsubj` and no
 * direct object transfer or concrete character event.
 * @param {UdToken[]} tokens
 * @returns {boolean}
 */
function ambientUdSafe(tokens) {
  if (tokens.length < 3) return false
  const root = tokens.findIndex((token) => token.deprel === 'root' && token.upos === 'VERB')
  if (root < 0) return false
  const subject = tokens.find(
    (token) =>
      token.head === root + 1 && (token.deprel.startsWith('nsubj') || token.deprel === 'compound'),
  )
  if (subject?.upos !== 'NOUN') return false
  return !tokens.some(
    (token) =>
      token.deprel === 'obj' ||
      token.deprel === 'iobj' ||
      token.deprel === 'ccomp' ||
      token.upos === 'PROPN',
  )
}

/**
 * Detect recurring paragraph-final ambient scenery sentences with zero overlap with the
 * surrounding paragraph and no user-message mention.
 * @param {Match[]} kept
 * @param {Sentence[]} ranges
 * @param {Lane} lane
 * @param {Settings} settings
 * @param {string[]} priors
 * @param {ReadonlySet<string>} ignored
 * @param {ReadonlySet<string>} authoredPatterns
 * @param {AnnotatedPiece[]} tagged
 * @param {UdParse | undefined} udParse
 * @param {(UdToken[] | undefined)[]} [udBySentence]
 */
async function addAmbientCuts(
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
) {
  if (priors.length < AMBIENT_MIN_PRIORS || !udParse) return
  const current = ambientCandidates(lane, ranges, tagged)
  if (current.length === 0) return
  const users = settings.ticExclusions ?? []
  const filtered = current.filter(
    ({ subjectLemma }) =>
      !users.some((user) => new RegExp(`\\b${subjectLemma}\\b`, 'iu').test(user)),
  )
  if (filtered.length === 0) return
  const wanted = new Set(filtered.flatMap(({ keys }) => keys))
  /** @type {Map<string, Set<number>>} */
  const votes = new Map()
  let remaining = priors.length
  for (let at = 0; at < priors.length; at++) {
    // biome-ignore lint/performance/noAwaitInLoops: sequential priors allow stopping once every candidate is settled
    const keys = await ambientKeysOf(priors[at], settings)
    for (const key of keys) {
      if (!wanted.has(key)) continue
      const replies = votes.get(key)
      if (replies) replies.add(at)
      else votes.set(key, new Set([at]))
    }
    remaining--
    if (remaining === 0 || ambientVotesSettled(filtered, votes, remaining)) break
  }
  const supported = filtered
    .map((candidate) => {
      const winner = candidate.keys.find((key) => (votes.get(key)?.size ?? 0) >= AMBIENT_MIN_PRIORS)
      return winner ? { ...candidate, repeatFrom: votes.get(winner)?.values().next().value } : null
    })
    .filter((entry) => entry !== null)
  if (supported.length === 0) return
  const udMap = await resolveLocalUd(
    supported.map(({ sentence }) => sentence),
    ranges,
    lane,
    udParse,
    udBySentence,
  )
  supported.forEach(({ sentence, repeatFrom }) => {
    if (kept.some((other) => other.start < sentence.end && sentence.start < other.end)) return
    if (!ambientUdSafe(udMap.get(sentence) ?? [])) return
    const end = sentence.end - 1
    if (
      ignored.size > 0 &&
      tagged.some(
        (piece) =>
          piece.start >= sentence.start &&
          piece.end <= end &&
          hitMatchesIgnore({ source: 'lemma', lemma: piece.lemma, text: piece.text }, ignored),
      )
    )
      return
    const surface = lane.masked.slice(sentence.start, end)
    const match = tropeHit(sentence.start, end, 'ambient-coda')
    if (matchIgnored(match, surface, ignored, authoredPatterns, { text: lane.masked })) return
    match.pack = 'melodrama'
    match.tier = 'repeat'
    match.repeatFrom = repeatFrom
    kept.push(match)
  })
}

/**
 * Find adjacent short `Not X. Y.` fragment pairs in narration.
 * @param {Lane} lane
 * @param {Sentence[]} ranges
 * @returns {Array<{ neg: Sentence, pos: Sentence }>}
 */
function contrastPairs(lane, ranges) {
  /** @type {Array<{ neg: Sentence, pos: Sentence }>} */
  const pairs = []
  for (let at = 0; at + 1 < ranges.length; at++) {
    const neg = ranges[at]
    const pos = ranges[at + 1]
    if (lane.masked[neg.end - 1] !== '.' || lane.masked[pos.end - 1] !== '.') continue
    if (neg.end - neg.start > MAX_CONTRAST_LEN || pos.end - pos.start > MAX_CONTRAST_LEN) continue
    if (touchesProtected(lane, neg.start, pos.end)) continue
    const negText = lane.masked.slice(neg.start, neg.end - 1)
    const posText = lane.masked.slice(pos.start, pos.end - 1)
    if (!NOT_LEAD.test(negText) || NEG_LEAD.test(posText)) continue
    const negWords = negText.trim().split(WORD_SPLIT).length
    const posWords = posText.trim().split(WORD_SPLIT).length
    if (negWords < 2 || negWords > 6 || posWords < 1 || posWords > 6) continue
    pairs.push({ neg, pos })
  }
  return pairs
}

/**
 * Whether a UD sentence is a verbless or participial fragment (no finite subject+predicate clause)
 * and what its head POS category is.
 * @param {UdToken[]} tokens
 * @returns {string | null}
 */
function fragmentHeadPos(tokens) {
  if (tokens.length === 0) return null
  const hasFiniteClause = tokens.some(
    (token) =>
      token.deprel.startsWith('nsubj') ||
      token.deprel.startsWith('csubj') ||
      token.deprel === 'cop',
  )
  if (hasFiniteClause) return null
  const root = tokens.find((token) => token.deprel === 'root')
  if (!root || root.upos === 'PROPN' || root.upos === 'PUNCT') return null
  return root.upos
}

/**
 * Verify via UD that a `Not X. Y.` pair consists of parallel verbless/participial fragments
 * with matching head POS (e.g. NOUN/NOUN, ADJ/ADJ, VERB-ing/VERB-ing).
 * @param {UdToken[]} negTokens
 * @param {UdToken[]} posTokens
 * @returns {boolean}
 */
function contrastUdSafe(negTokens, posTokens) {
  if (!negTokens.some((token) => token.text.toLowerCase() === 'not')) return false
  const negPos = fragmentHeadPos(negTokens)
  const posPos = fragmentHeadPos(posTokens)
  if (!negPos || !posPos) return false
  return negPos === posPos
}

/**
 * Count prior replies containing at least one `Not X. Y.` contrast pair.
 * @param {string[]} priors
 * @param {Settings} settings
 * @returns {{ count: number, first: number | undefined }}
 */
function contrastPriorEvidence(priors, settings) {
  let count = 0
  /** @type {number | undefined} */
  let first
  for (let at = 0; at < priors.length; at++) {
    const lane = parseMarkup(priors[at], { opaqueTags: settings.opaqueTags }).lane(LANES.scorch)
    if (contrastPairs(lane, sentenceRanges(lane.masked)).length === 0) continue
    if (first === undefined) first = at
    count++
    if (count >= CONTRAST_MIN_PRIORS) break
  }
  return { count, first }
}

/**
 * Trim the negated setup fragment (`Not X.`) in recurring UD-verified `Not X. Y.` antithesis pairs,
 * preserving the positive observation (`Y.`).
 * @param {Match[]} kept
 * @param {Sentence[]} ranges
 * @param {Lane} lane
 * @param {Settings} settings
 * @param {string[]} priors
 * @param {ReadonlySet<string>} ignored
 * @param {ReadonlySet<string>} authoredPatterns
 * @param {AnnotatedPiece[]} tagged
 * @param {UdParse | undefined} udParse
 * @param {(UdToken[] | undefined)[]} [udBySentence]
 */
async function addContrastCuts(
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
) {
  if (!udParse) return
  const pairs = contrastPairs(lane, ranges)
  if (pairs.length === 0) return
  const local = pairs.length >= 2
  const prior = local ? { count: 0, first: undefined } : contrastPriorEvidence(priors, settings)
  if (!local && prior.count < CONTRAST_MIN_PRIORS) return
  const udMap = await resolveLocalUd(
    pairs.flatMap(({ neg, pos }) => [neg, pos]),
    ranges,
    lane,
    udParse,
    udBySentence,
  )
  pairs.forEach(({ neg, pos }) => {
    const negTokens = udMap.get(neg) ?? []
    const posTokens = udMap.get(pos) ?? []
    if (!contrastUdSafe(negTokens, posTokens)) return
    const end = neg.end - 1
    if (kept.some((other) => other.start < end && neg.start < other.end)) return
    if (
      ignored.size > 0 &&
      tagged.some(
        (piece) =>
          piece.start >= neg.start &&
          piece.end <= end &&
          hitMatchesIgnore({ source: 'lemma', lemma: piece.lemma, text: piece.text }, ignored),
      )
    )
      return
    const surface = lane.masked.slice(neg.start, end)
    const match = tropeHit(neg.start, end, 'contrast')
    if (matchIgnored(match, surface, ignored, authoredPatterns, { text: lane.masked })) return
    match.pack = 'melodrama'
    match.tier = 'repeat'
    if (local) match.repeatInReply = true
    else match.repeatFrom = prior.first
    kept.push(match)
  })
}

export { addAmbientCuts, addContrastCuts }
