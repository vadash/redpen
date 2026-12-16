// @ts-strict

// NLP-driven rhythm and discourse-padding cuts: cross-reply discourse openers
// (Then / Meanwhile / Suddenly), paragraph-final zero-overlap ambient scenery,
// and UD-verified structural antithesis pairs (Not X. Y.).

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
import { arcRule } from '../scorch/ud-arcs.js'
import { dropsEvent } from './cut-model-actions.js'
import { bareLemmaOf } from './cut-scorch-gates.js'
import { matchIgnored, tropeHit } from './cut-scorch-matchers.js'

const OPENER_RE =
  /^(Then|Meanwhile|Suddenly)(?:,[ \t]+|[ \t]+)(?=(?:he|she|they|we|you|it|the|a|an|her|his|their|your|my|our|that|this|there|[\p{Lu}][\p{L}]+)\b)/u
const CONDITIONAL_LEAD = /^(?:if|when|whenever|unless|once)\b/iu
const DISTAL_LOCATIVE =
  /\b(?:outside|somewhere|overhead|down\s+the\s+(?:hall|hallway|corridor|street|road|block|stairs|driveway)|in\s+the\s+(?:distance|next\s+room|hall|hallway|yard|street|driveway|alley|kitchen|background)|across\s+the\s+(?:street|yard|room|hall|lot|alley|courtyard)|far\s+off|from\s+outside|out\s+in\s+the)\b/iu
const CHARACTER_PRONOUN =
  /\b(?:i|me|my|mine|myself|you|your|yours|yourself|he|him|his|himself|she|her|hers|herself|we|us|our|ours|they|them|their|theirs)\b/iu
const NOT_LEAD = /^Not[ \t]+/u
const NEG_LEAD = /^(?:Not|No|Never)\b/u
const WORD_SPLIT = /\s+/u
const AMBIENT_MIN_PRIORS = 3
const CONTRAST_MIN_PRIORS = 2
const OPENER_LOCAL_MIN = 3
const OPENER_PRIOR_MIN = 3
const OPENER_ALWAYS_PRIOR_MIN = 4
const MAX_CONTRAST_LEN = 48

/**
 * Whether `span` touches any protected lane range.
 * @param {Lane} lane
 * @param {number} start
 * @param {number} end
 * @returns {boolean}
 */
function touchesProtected(lane, start, end) {
  /** @param {import('../core/types.js').ReadonlyRange} range */
  const hit = ([a, b]) => a < end && start < b
  return (
    lane.guarded.some(hit) ||
    lane.quotes.some(hit) ||
    lane.labels.some(hit) ||
    lane.opaqueRanges.some(hit) ||
    lane.tokenRanges.some(hit)
  )
}

/**
 * Extract sentence-initial discourse openers (`then`, `meanwhile`, `suddenly`) in narration.
 * @param {Lane} lane
 * @param {Sentence[]} ranges
 * @returns {Array<{ key: string, word: string, start: number, trimEnd: number, sentence: Sentence, index: number }>}
 */
function findOpeners(lane, ranges) {
  /** @type {Array<{ key: string, word: string, start: number, trimEnd: number, sentence: Sentence, index: number }>} */
  const found = []
  for (let at = 0; at < ranges.length; at++) {
    const sentence = ranges[at]
    if (touchesProtected(lane, sentence.start, sentence.end)) continue
    const slice = lane.masked.slice(sentence.start, sentence.end)
    const matched = OPENER_RE.exec(slice)
    if (!matched) continue
    if (at > 0) {
      const prev = lane.masked.slice(ranges[at - 1].start, ranges[at - 1].end).trim()
      if (CONDITIONAL_LEAD.test(prev) || prev.endsWith(':')) continue
    }
    const [, word] = matched
    const hasComma = slice[word.length] === ','
    found.push({
      key: word.toLowerCase(),
      word,
      start: sentence.start,
      trimEnd: sentence.start + word.length + (hasComma ? 1 : 0),
      sentence,
      index: at,
    })
  }
  return found
}

/**
 * Count distinct prior replies containing each needed opener key.
 * @param {Set<string>} wanted
 * @param {string[]} priors
 * @param {Settings} settings
 * @returns {Map<string, { count: number, first: number }>}
 */
function openerPriorVotes(wanted, priors, settings) {
  /** @type {Map<string, { count: number, first: number }>} */
  const votes = new Map()
  if (priors.length < OPENER_PRIOR_MIN || wanted.size === 0) return votes
  priors.forEach((prior, at) => {
    const lane = parseMarkup(prior, { opaqueTags: settings.opaqueTags }).lane(LANES.scorch)
    const keys = new Set(findOpeners(lane, sentenceRanges(lane.masked)).map(({ key }) => key))
    for (const key of keys) {
      if (!wanted.has(key)) continue
      const entry = votes.get(key)
      if (entry) entry.count++
      else votes.set(key, { count: 1, first: at })
    }
  })
  return votes
}

/**
 * Verify via UD that removing the opener leaves a finite clause and does not break coordination
 * (protecting idioms like `Then and only then does he call.` and verbless fragments like `Then the bathroom.`).
 * @param {UdToken[]} tokens
 * @param {number} trimLen
 * @returns {boolean}
 */
function openerUdSafe(tokens, trimLen) {
  if (tokens.length < 3) return false
  const [first] = tokens
  if (first.deprel !== 'advmod') return false
  const hasCoordinatedOpener = tokens.some(
    (token, at) => at > 0 && token.head === 1 && (token.deprel === 'conj' || token.deprel === 'cc'),
  )
  if (hasCoordinatedOpener) return false
  /** @type {Set<number>} */
  const deleted = new Set()
  tokens.forEach((token, at) => {
    if (token.start < trimLen) deleted.add(at)
  })
  if (arcRule(tokens, deleted).promote) return false
  const kept = tokens.filter((_, at) => !deleted.has(at))
  const hasRootClause = kept.some(
    (token) =>
      token.deprel === 'root' &&
      (token.upos === 'VERB' ||
        kept.some((child) => child.deprel === 'cop' || child.deprel === 'aux')),
  )
  const hasSubject = kept.some(
    (token) =>
      token.deprel.startsWith('nsubj') ||
      token.deprel.startsWith('csubj') ||
      token.deprel === 'expl',
  )
  return hasRootClause && hasSubject
}

/**
 * Map one opener group to its trim candidates under local burst or cross-reply thresholds.
 * @param {ReturnType<typeof findOpeners>} list
 * @param {{ count: number, first: number } | undefined} prior
 * @returns {Array<{ opener: ReturnType<typeof findOpeners>[number], local: boolean, repeatFrom?: number }>}
 */
function openerGroupCandidates(list, prior) {
  if (list.length >= OPENER_LOCAL_MIN)
    return list.slice(1).map((opener) => ({ opener, local: true }))
  if (!prior) return []
  if (prior.count >= OPENER_ALWAYS_PRIOR_MIN)
    return list.map((opener) => ({ opener, local: false, repeatFrom: prior.first }))
  if (prior.count >= OPENER_PRIOR_MIN && list.length >= 2)
    return list.slice(1).map((opener) => ({ opener, local: false, repeatFrom: prior.first }))
  return []
}

/**
 * Select which discourse openers exceed local burst or cross-reply thresholds.
 * @param {ReturnType<typeof findOpeners>} openers
 * @param {string[]} priors
 * @param {Settings} settings
 * @returns {Array<{ opener: ReturnType<typeof findOpeners>[number], local: boolean, repeatFrom?: number }>}
 */
function selectOpenerCandidates(openers, priors, settings) {
  /** @type {Map<string, ReturnType<typeof findOpeners>>} */
  const byKey = new Map()
  for (const opener of openers) {
    const list = byKey.get(opener.key)
    if (list) list.push(opener)
    else byKey.set(opener.key, [opener])
  }
  const votes = openerPriorVotes(new Set(byKey.keys()), priors, settings)
  return [...byKey.entries()].flatMap(([key, list]) => openerGroupCandidates(list, votes.get(key)))
}

/**
 * Trim excess sentence-initial discourse openers (`Then`, `Meanwhile`, `Suddenly`) using
 * both local burst evidence (>=3 in one reply) and cross-reply frequency (>=3 priors with >=2 local,
 * or >=4 priors with >=1 local).
 * @param {Match[]} kept
 * @param {Sentence[]} ranges
 * @param {Lane} lane
 * @param {Settings} settings
 * @param {string[]} priors
 * @param {ReadonlySet<string>} ignored
 * @param {ReadonlySet<string>} authoredPatterns
 * @param {UdParse | undefined} udParse
 */
async function trimDiscourseOpeners(
  kept,
  ranges,
  lane,
  settings,
  priors,
  ignored,
  authoredPatterns,
  udParse,
) {
  const openers = findOpeners(lane, ranges)
  if (openers.length === 0) return
  const candidates = selectOpenerCandidates(openers, priors, settings)
  if (candidates.length === 0) return
  const parsed = udParse
    ? await udParse(
        candidates.map(({ opener }) =>
          lane.masked.slice(opener.sentence.start, opener.sentence.end),
        ),
      )
    : null
  candidates.forEach(({ opener, local, repeatFrom }, at) => {
    const { start, trimEnd, word, sentence } = opener
    if (kept.some((match) => match.start < sentence.end && sentence.start < match.end)) return
    if (parsed && !openerUdSafe(parsed[at] ?? [], trimEnd - start)) return
    const hit = tropeHit(start, trimEnd, `${opener.key}-opener`)
    if (matchIgnored(hit, word, ignored, authoredPatterns, { text: lane.masked })) return
    kept.push({
      ...hit,
      pack: 'melodrama',
      tier: 'repeat',
      safeTrim: true,
      ...(local ? { repeatInReply: true } : { repeatFrom }),
    })
  })
}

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
 * Whether `lastNominals` shares any content noun with the earlier paragraph or next sentence.
 * @param {Set<string>} lastNominals
 * @param {Sentence[]} paragraph
 * @param {Sentence | undefined} nextSentence
 * @param {AnnotatedPiece[]} pieces
 * @returns {boolean}
 */
function overlapsContextNominals(lastNominals, paragraph, nextSentence, pieces) {
  const last = paragraph[paragraph.length - 1]
  const earlier = nominalLemmasIn(pieces, paragraph[0].start, last.start)
  if ([...lastNominals].some((lemma) => earlier.has(lemma))) return true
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
 * Inspect one paragraph's final sentence as an isolated ambient scenery candidate.
 * @param {Lane} lane
 * @param {Sentence[]} paragraph
 * @param {Sentence | undefined} nextSentence
 * @param {AnnotatedPiece[]} pieces
 * @returns {{ sentence: Sentence, keys: string[], subjectLemma: string } | null}
 */
function ambientCandidateIn(lane, paragraph, nextSentence, pieces) {
  if (paragraph.length < 2) return null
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
  if (overlapsContextNominals(lastNominals, paragraph, nextSentence, pieces)) return null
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
    const candidate = ambientCandidateIn(lane, paragraphs[pAt], paragraphs[pAt + 1]?.[0], pieces)
    if (candidate) found.push(candidate)
  }
  return found
}

/**
 * Ambient keys from one prior reply.
 * @param {string} text
 * @param {Settings} settings
 * @returns {Promise<Set<string>>}
 */
async function ambientKeysOf(text, settings) {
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
 * Verify via UD that an ambient candidate has a common-noun inanimate `nsubj` and no
 * direct object transfer or concrete character event.
 * @param {UdToken[]} tokens
 * @param {string} body
 * @returns {boolean}
 */
function ambientUdSafe(tokens, body) {
  if (tokens.length < 3) return false
  const root = tokens.findIndex((token) => token.deprel === 'root' && token.upos === 'VERB')
  if (root < 0) return false
  const subject = tokens.find(
    (token) =>
      token.head === root + 1 && (token.deprel.startsWith('nsubj') || token.deprel === 'compound'),
  )
  if (subject?.upos !== 'NOUN') return false
  const hasCoreObject = tokens.some(
    (token) =>
      token.deprel === 'obj' ||
      token.deprel === 'iobj' ||
      token.deprel === 'ccomp' ||
      token.upos === 'PROPN',
  )
  if (hasCoreObject) return false
  return !dropsEvent(tokens, { start: 0, end: body.length }, body)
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
  const priorSets = await Promise.all(priors.map((prior) => ambientKeysOf(prior, settings)))
  /** @type {Map<string, Set<number>>} */
  const votes = new Map()
  priorSets.forEach((keys, at) => {
    for (const key of keys) {
      if (!wanted.has(key)) continue
      const replies = votes.get(key)
      if (replies) replies.add(at)
      else votes.set(key, new Set([at]))
    }
  })
  const supported = filtered
    .map((candidate) => {
      const winner = candidate.keys.find((key) => (votes.get(key)?.size ?? 0) >= AMBIENT_MIN_PRIORS)
      return winner ? { ...candidate, repeatFrom: votes.get(winner)?.values().next().value } : null
    })
    .filter((entry) => entry !== null)
  if (supported.length === 0) return
  const parsed = await udParse(
    supported.map(({ sentence }) => lane.masked.slice(sentence.start, sentence.end)),
  )
  supported.forEach(({ sentence, repeatFrom }, at) => {
    if (kept.some((other) => other.start < sentence.end && sentence.start < other.end)) return
    const body = lane.masked.slice(sentence.start, sentence.end)
    if (!ambientUdSafe(parsed[at] ?? [], body)) return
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
) {
  if (!udParse) return
  const pairs = contrastPairs(lane, ranges)
  if (pairs.length === 0) return
  const local = pairs.length >= 2
  const prior = local ? { count: 0, first: undefined } : contrastPriorEvidence(priors, settings)
  if (!local && prior.count < CONTRAST_MIN_PRIORS) return
  const texts = pairs.flatMap(({ neg, pos }) => [
    lane.masked.slice(neg.start, neg.end),
    lane.masked.slice(pos.start, pos.end),
  ])
  const parsed = await udParse(texts)
  pairs.forEach(({ neg }, at) => {
    const negTokens = parsed[at * 2] ?? []
    const posTokens = parsed[at * 2 + 1] ?? []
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

export { addAmbientCuts, addContrastCuts, trimDiscourseOpeners }
