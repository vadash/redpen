// @ts-strict

// UD-verified sentence-initial discourse opener trimming and shared sentence-local UD cache helper.

/** @typedef {import('../core/types.js').AnnotatedPiece} AnnotatedPiece */
/** @typedef {import('../core/types.js').Lane} Lane */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('../core/types.js').UdParse} UdParse */
/** @typedef {import('../core/types.js').UdToken} UdToken */

import { LANES, parseMarkup } from '../core/markup.js'
import { sentences as sentenceRanges } from '../core/text.js'
import { isAdverb } from '../scorch/pos-tags.js'
import { arcRule } from '../scorch/ud-arcs.js'
import { copyUdEmbeddings } from '../scorch/ud-embeddings.js'
import { matchIgnored, tropeHit } from './cut-scorch-matchers.js'
import { touchesProtected } from './cut-text.js'

const FALLBACK_OPENER_RE =
  /^(Then|Meanwhile|Suddenly|Eventually|Finally|Gradually|Instantly|Immediately|Abruptly|Afterward|Afterwards|Soon|Later)(?:,[ \t]+|[ \t]+)(?=\p{L})/u
const OPENER_FOLLOW = /^(,)?[ \t]+(\p{L}+)\b/u
const OPENER_BLOCKED_FOLLOW = /^(?:and|or|nor|only|again|still|more|less|too|very)$/iu
const CONDITIONAL_LEAD = /^(?:if|when|whenever|unless|once)\b/iu
const CORE_DISCOURSE_OPENERS = new Set(['then', 'meanwhile', 'suddenly'])
const PROTECTED_OPENERS = new Set(
  'not never no only even just always almost nearly barely hardly scarcely rarely seldom here there where when why how once twice perhaps maybe too very quite rather so yes well now yet already still instead however otherwise therefore thus back away down up out in off outside inside downstairs upstairs overhead somewhere everywhere nowhere today tomorrow yesterday tonight'.split(
    ' ',
  ),
)
const OPENER_LOCAL_MIN = 3
const OPENER_PRIOR_MIN = 3
const OPENER_ALWAYS_PRIOR_MIN = 4

/**
 * Shift document-relative UD tokens into sentence-local offsets.
 * @param {readonly UdToken[]} tokens
 * @param {number} offset
 * @returns {UdToken[]}
 */
function localUd(tokens, offset) {
  return tokens.map((token) => ({
    ...token,
    start: token.start - offset,
    end: token.end - offset,
  }))
}

/**
 * Resolve sentence-local UD tokens for `targets`, reusing `udBySentence` and batch-parsing only misses.
 * @param {readonly Sentence[]} targets
 * @param {Sentence[]} ranges
 * @param {Lane} lane
 * @param {UdParse} udParse
 * @param {(UdToken[] | undefined)[] | undefined} udBySentence
 * @returns {Promise<Map<Sentence, UdToken[]>>}
 */
async function resolveLocalUd(targets, ranges, lane, udParse, udBySentence) {
  /** @type {Map<Sentence, UdToken[]>} */
  const udMap = new Map()
  /** @type {Array<{ sentence: Sentence, idx: number }>} */
  const missing = []
  for (const sent of targets) {
    if (udMap.has(sent) || missing.some((entry) => entry.sentence === sent)) continue
    const idx = ranges.indexOf(sent)
    const cached = idx >= 0 ? udBySentence?.[idx] : undefined
    if (cached?.length) udMap.set(sent, localUd(cached, sent.start))
    else missing.push({ sentence: sent, idx })
  }
  if (missing.length > 0) {
    const parsed = await udParse(
      missing.map(({ sentence }) => lane.masked.slice(sentence.start, sentence.end)),
    )
    missing.forEach(({ sentence, idx }, pos) => {
      const toks = parsed[pos] ?? []
      udMap.set(sentence, toks)
      if (udBySentence && idx >= 0) {
        const shifted = toks.map((tok) => ({
          ...tok,
          start: tok.start + sentence.start,
          end: tok.end + sentence.start,
        }))
        copyUdEmbeddings(toks, shifted)
        udBySentence[idx] = shifted
      }
    })
  }
  return udMap
}

/**
 * Whether sentence index `at` is preceded by a conditional lead or colon that binds a sentence-initial adverb.
 * @param {Lane} lane
 * @param {Sentence[]} ranges
 * @param {number} at
 * @returns {boolean}
 */
function hasConditionalPrev(lane, ranges, at) {
  if (at <= 0) return false
  const prev = lane.masked.slice(ranges[at - 1].start, ranges[at - 1].end).trim()
  return CONDITIONAL_LEAD.test(prev) || prev.endsWith(':')
}

/**
 * Extract one sentence-initial adverbial discourse opener using wink POS tags when available.
 * @param {Lane} lane
 * @param {Sentence} sentence
 * @param {readonly AnnotatedPiece[] | undefined} tagged
 * @returns {{ key: string, word: string, start: number, trimEnd: number } | null}
 */
function openerAtSentence(lane, sentence, tagged) {
  const slice = lane.masked.slice(sentence.start, sentence.end)
  if (tagged) {
    const first = tagged.find(
      (piece) => piece.word && piece.start >= sentence.start && piece.end <= sentence.end,
    )
    if (!first || first.start !== sentence.start) return null
    const key = first.text.toLowerCase()
    if (PROTECTED_OPENERS.has(key)) return null
    if (!isAdverb(first) && !CORE_DISCOURSE_OPENERS.has(key)) return null
    const follow = OPENER_FOLLOW.exec(slice.slice(first.text.length))
    if (!follow || OPENER_BLOCKED_FOLLOW.test(follow[2])) return null
    return {
      key,
      word: first.text,
      start: sentence.start,
      trimEnd: first.end + (follow[1] ? 1 : 0),
    }
  }
  const matched = FALLBACK_OPENER_RE.exec(slice)
  if (!matched) return null
  const [, word] = matched
  const hasComma = slice[word.length] === ','
  return {
    key: word.toLowerCase(),
    word,
    start: sentence.start,
    trimEnd: sentence.start + word.length + (hasComma ? 1 : 0),
  }
}

/**
 * Extract sentence-initial discourse/adverbial openers in narration (UD-verified downstream).
 * @param {Lane} lane
 * @param {Sentence[]} ranges
 * @param {readonly AnnotatedPiece[] | undefined} tagged
 * @returns {Array<{ key: string, word: string, start: number, trimEnd: number, sentence: Sentence, index: number }>}
 */
function findOpeners(lane, ranges, tagged) {
  /** @type {Array<{ key: string, word: string, start: number, trimEnd: number, sentence: Sentence, index: number }>} */
  const found = []
  for (let at = 0; at < ranges.length; at++) {
    const sentence = ranges[at]
    if (touchesProtected(lane, sentence.start, sentence.end)) continue
    if (hasConditionalPrev(lane, ranges, at)) continue
    const hit = openerAtSentence(lane, sentence, tagged)
    if (hit) found.push({ ...hit, sentence, index: at })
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
  const escaped = [...wanted].map((w) => w.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'))
  const wantedRe = new RegExp(`^(${escaped.join('|')})(?:,[ \\t]+|[ \\t]+)(?=\\p{L})`, 'iu')
  priors.forEach((prior, at) => {
    const lane = parseMarkup(prior, { opaqueTags: settings.opaqueTags }).lane(LANES.scorch)
    const ranges = sentenceRanges(lane.masked)
    /** @type {Set<string>} */
    const keys = new Set()
    for (let i = 0; i < ranges.length; i++) {
      const sentence = ranges[i]
      if (touchesProtected(lane, sentence.start, sentence.end)) continue
      if (hasConditionalPrev(lane, ranges, i)) continue
      const match = wantedRe.exec(lane.masked.slice(sentence.start, sentence.end))
      if (match) keys.add(match[1].toLowerCase())
    }
    for (const key of keys) {
      const entry = votes.get(key)
      if (entry) entry.count++
      else votes.set(key, { count: 1, first: at })
    }
  })
  return votes
}

/**
 * Verify via UD that the opener is a clause-level `advmod`/`discourse` attached to the finite root
 * predicate and that removing it leaves a finite clause without breaking coordination.
 * @param {UdToken[]} tokens
 * @param {number} trimLen
 * @returns {boolean}
 */
function openerUdSafe(tokens, trimLen) {
  if (tokens.length < 3) return false
  const [first] = tokens
  if (first.upos !== 'ADV' || (first.deprel !== 'advmod' && first.deprel !== 'discourse')) {
    return false
  }
  const head = first.head > 0 ? tokens[first.head - 1] : undefined
  if (head && head.deprel !== 'root' && head.upos !== 'VERB') return false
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
  if (list.length >= OPENER_LOCAL_MIN) {
    return list.slice(1).map((opener) => ({ opener, local: true }))
  }
  if (!prior) return []
  if (prior.count >= OPENER_ALWAYS_PRIOR_MIN) {
    return list.map((opener) => ({ opener, local: false, repeatFrom: prior.first }))
  }
  if (prior.count >= OPENER_PRIOR_MIN && list.length >= 2) {
    return list.slice(1).map((opener) => ({ opener, local: false, repeatFrom: prior.first }))
  }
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
 * Trim excess sentence-initial discourse openers using wink POS + UD `advmod`/`discourse` verification,
 * local burst evidence (>=3 in one reply), and cross-reply frequency.
 * @param {Match[]} kept
 * @param {Sentence[]} ranges
 * @param {Lane} lane
 * @param {Settings} settings
 * @param {string[]} priors
 * @param {ReadonlySet<string>} ignored
 * @param {ReadonlySet<string>} authoredPatterns
 * @param {readonly AnnotatedPiece[] | undefined} tagged
 * @param {UdParse | undefined} udParse
 * @param {(UdToken[] | undefined)[]} [udBySentence]
 */
async function trimDiscourseOpeners(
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
  const openers = findOpeners(lane, ranges, tagged)
  if (openers.length === 0) return
  const candidates = selectOpenerCandidates(openers, priors, settings)
  if (candidates.length === 0) return
  const udMap = udParse
    ? await resolveLocalUd(
        candidates.map(({ opener }) => opener.sentence),
        ranges,
        lane,
        udParse,
        udBySentence,
      )
    : null
  candidates.forEach(({ opener, local, repeatFrom }) => {
    const { start, trimEnd, word, sentence } = opener
    if (kept.some((match) => match.start < sentence.end && sentence.start < match.end)) return
    if (udMap && !openerUdSafe(udMap.get(sentence) ?? [], trimEnd - start)) return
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

export { resolveLocalUd, trimDiscourseOpeners }
