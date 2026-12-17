// @ts-strict

// Unified UD dependency-frame engine: cheap wink/lexical pre-filter, single batched ELECTRA UD
// parse across candidate sentences, and 5 generic frame families (counting, authority/prohibition,
// bookkeeping, indictment, meta-commentary/contrast) across narration and dialogue.

/** @typedef {import('../core/types.js').AnnotatedPiece} AnnotatedPiece */
/** @typedef {import('../core/types.js').FrameHit} FrameHit */
/** @typedef {import('../core/types.js').FramePacks} FramePacks */
/** @typedef {import('../core/types.js').Lane} Lane */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').UdParse} UdParse */
/** @typedef {import('../core/types.js').UdToken} UdToken */

import { contains } from '../core/text.js'
import { copyUdEmbeddings } from './ud-embeddings.js'
import { authorityFrames } from './ud-frames-authority.js'
import { BODY_HINT, MOUTH_HINT, bodyFrames, multiSentenceBodyFrames } from './ud-frames-body.js'
import { bookkeepingFrames } from './ud-frames-bookkeeping.js'
import { commentaryFrames, multiSentenceCommentaryAndContrast } from './ud-frames-commentary.js'
import {
  buildPieceMap,
  intactSpan,
  isCompoundNumPart,
  isPunctToken,
  lemmaOf,
  numValue,
  wordOf,
} from './ud-frames-core.js'
import { SCORE_NOUNS, countingFrames } from './ud-frames-counting.js'
import {
  fragmentedIndictments,
  indictmentCaseCount,
  singleIndictment,
  startsIndictmentFragment,
} from './ud-frames-indictment.js'

const COUNTING_HINT =
  /\b(?:\d+|zero|one|once|two|twice|three|thrice|four|five|six|seven|eight|nine|ten|eleven|twelve|dozen|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|count(?:s|ed|ing)?|tall(?:y|ies|ied)|score(?:board|card)?|strikes?|notches?|points?|infractions?|warnings?|deflections?|concessions?|demerits?)\b/iu
const AUTHORITY_HINT =
  /\b(?:rules?|rulings?|laws?|polic(?:y|ies)|canon|statutes?|protocols?|formats?|orders?|decrees?|precedents?|ordinances?|bylaws?|terms?|illegal|unlawful|binding|void|official|arithmetic|math|calculus|settled|dismissed|overruled|sustained|guilty|innocent|forbidden|prohibited|appeals?|exceptions?|amendments?|verdicts?|locked|live|said so|decided|enforc\w*|witness\w*|allow\w*|list of (?:things|stuff))\b/iu
const PROHIBITION_HINT =
  /\b(?:(?:can['‘’]?t|cannot|can not|couldn['‘’]?t|could not|don['‘’]?t|do not|didn['‘’]?t|did not|doesn['‘’]?t|does not|won['‘’]?t|wouldn['‘’]?t)\b.*\b(?:just|simply|get|allow\w*)|(?:not|n['‘’]t)\s+allowed\b|nobody\s+gets?\s+to\b)\b/iu
const BOOKKEEPING_HINT =
  /\b(?:fil(?:e|es|ed|ing)|log(?:s|ged|ging)?|not(?:e|es|ed|ing)|record(?:s|ed|ing)?|enter(?:s|ed|ing)?|archiv(?:e|es|ed|ing)|chalk(?:s|ed|ing)?|catalog(?:u?e?[sd]?|u?ing)?|audit(?:s|ed|ing)?|itemiz(?:e|es|ed|ing)|tall(?:y|ies|ied)|index(?:es|ed|ing)?|tab(?:s|bed)?|mark(?:s|ed|ing)?|stamp(?:s|ed|ing)?|scribbl\w*|jot\w*|redact\w*|cross-referenc\w*|ledger|vault|column|drawer|spreadsheet|margin|folder|dossier|cabinet|checklist|inventory|registry|logbook|footnote|reference|suspicious|triplicate|permanent file|back of (?:my|his|her|their) mind)\b/iu
const INDICTMENT_LEAD = /^\s*["“«*_]*\s*(?:(?:and|no|so|well)[,\s]+)?you\b/iu
const LONE_YOU = /^\s*[^\p{L}\p{N}]*you\b[^\p{L}\p{N}]*$/iu
const START_NOT = /^\s*[^\p{L}\p{N}]*(?:not|never)\b/iu
const START_AND = /^\s*[^\p{L}\p{N}]*and\b/iu
const START_WHAT = /^\s*[^\p{L}\p{N}]*what\b/iu
const SUBJ_HINT = /\b(?:that|which|it)\b/iu
const COPULA_HINT =
  /(?:['’](?:s|re)\b|\b(?:is|isn['’]t|was|wasn['’]t|are|aren['’]t|were|weren['’]t|be|been|being)\b)/iu
const EVAL_ADJ_HINT =
  /\b(?:scary|worst|hardest|terrifying|funny|strange|weird|sad|actual|real|whole|biggest|worse|bad|loud|important)\b/iu
const EVAL_VERB_HINT =
  /\b(?:know(?:s|ing|n)?|knew|mean(?:s|t|ing)?|hat(?:e|es|ed|ing)|car(?:e|es|ed|ing))\b/iu
const ADMIT_SAY_HINT = /\b(?:admit(?:s|ted|ting)?|say(?:s|ing)?|said)\b/iu
const SOMEHOW_HINT = /\bsomehow\b/iu
const COMPARATIVE_HINT = /\b(?:louder|worse|quieter|softer|scarier|sadder|stranger|harder)\b/iu
const MEAN_HINT = /\bmean(?:s|t|ing)?\b/iu
const KNOW_HINT = /\b(?:know(?:s|ing|n)?|knew)\b/iu
const HATE_HINT = /\bhat(?:e|es|ed|ing)\b/iu
const CARE_HINT = /\bcar(?:e|es|ed|ing)\b/iu
const COST_HINT = /\bcost(?:s|ing)?\b/iu
const REALIZATION_HINT = /\breali[sz]ation\b/iu
const HIT_HINT = /\bhit(?:s|ting)?\b/iu
const A_BIG_ONE_HINT = /\ba\s+big\s+one\b/iu
const LETTER_WORD = /\p{L}+/gu
const TRUTH_HINT = /\btruth\b/iu
const AHEAD_HINT = /\bahead\b/iu
const PART_HINT = /\bpart\b/iu
const HOW_HINT = /\bhow\b/iu
const PROBLEM_BAD_WORSE_HINT = /\b(?:problem|bad|worse)\b/iu
const PROBLEM_PART_WORSE_HINT = /\b(?:problem|part|worse)\b/iu
const SOMETHING_HINT = /\bsomething\b/iu
const IMPORTANT_HINT = /\bimportant\b/iu
const EXACTLY_HINT = /\bexactly\b/iu
const IS_WAS_HINT = /\b(?:is|was)\b/iu
const LIKE_HINT = /\blike\b/iu
const MORE_HINT = /\bmore\b/iu
const THAN_HINT = /\bthan\b/iu
const SHOULD_HINT = /\bshould\b/iu
const AND_HINT = /\band\b/iu
const NOT_HINT = /\bnot\b/iu
const CLOSE_HINT = /\bclose\b/iu
const IT_THAT_HINT = /\b(?:it|that)\b/iu
const CONTRACTED_NOT_HINT = /n['’]t/iu

const LEAD_QUOTE_MARK = /^["“«*_]+/u
const TERMINAL_MARK = /[.!?…*_"”»]+$/u
const NON_SPACE = /[^ \t]/u
const COUNT_ECHO_UNITS = new Set([
  'time',
  'occasion',
  'stop',
  'day',
  'week',
  'hour',
  'minute',
  'round',
  'step',
  'strike',
  'warning',
  'excuse',
  'lie',
])
const ECHO_DIRECT_FOLLOW_RE =
  /^(?:i counted|for the record|(?:that|this|it)(?:['‘’]s| is) the (?:program|system|plan) working)$/iu
const ECHO_TIME_FOLLOW_RE = /^in (?:under |less than |just )?[\w -]+$/iu
const AUTH_STARTER_RE =
  /^(?:(?:that|this|it)(?:['‘’]s| is) (?:official|(?:a |the )?(?:new )?(?:rule|law|canon|policy|format|statute|verdict))(?: (?:forever )?now)?|new (?:rule|law|canon|policy)|the verdict|i (?:literally )?(?:don['‘’]t|do not) make the (?:rules?|laws?|format|policy))$/iu
const AUTH_FOLLOWER_RE =
  /^(?:i (?:just )?(?:made(?: (?:it|that|this|them)(?: up)?| up| (?:the )?(?:rules?|laws?|format|policy))|(?:invented|wrote|created)(?: (?:it|that|this|them|(?:the )?(?:rules?|laws?|format|policy)))?|(?:enforce|witness|follow|report|observe)(?: (?:it|that|this|them))?|decided|said so)|i (?:do |actually )?make (?:the )?(?:rules?|laws?|format|policy)|(?:that|this|it)(?:['‘’]s| is) (?:live|binding|legally binding|locked|settled law)|effective immediately|no (?:appeals?|exceptions?|amendments?)|case closed|end of discussion|guilty|innocent|denied|dismissed|on all counts|you (?:don['‘’]t get to|can['‘’]t|['‘’]re not allowed to|are not allowed to) do (?:that|this|it)(?: anymore| again)?)$/iu
const BOOKKEEPING_TAIL_RE =
  /^(?:for (?:future reference|later|the record|the minutes)|permanently|forever|in triplicate|on file|in (?:the|my|his|her|their) (?:mental )?(?:ledger|record|archive|file))$/iu
const QUOTE_ONLY_STARTER_RE = /^(?:that|this|it)(?:['‘’]s| is) official$/iu
const WAITED_FOR_RE = /^(?:he|she|they|i|we|you|[A-Z][a-z]+) waited for /u
const BARE_I_COUNTED = /^i counted$/iu
const COUNT_CORE_VERBS = new Set(['be', 'make', 'count', 'tally', 'have', 'get'])

/** @type {string[]} */
const STRUCTURAL_DESCRIPTIONS = [
  'goldfish mouth: mouth/lips/jaw with opposite open/close polarity predicates (UD frame, single- and multi-sentence)',
  'body color/tension state: knuckles/fingers/hands/fists/lips turning pale, white, ashen, chalky, bloodless, or tight (UD frame)',
  'snowball radar: recurring dependency triples across prior replies or >=2 inactive swipes (UD + frequency weighting)',
  'indictment: second-person past accusation with two or more spatial/temporal/evidential PPs (UD frame)',
]

/**
 * Strong standalone commentary shapes (`And ... how ... hate/know`, `And <eval> part ...`, truth arriving ahead).
 * @param {string} slice
 * @returns {boolean}
 */
function strongCommentaryCandidate(slice) {
  if (TRUTH_HINT.test(slice) && AHEAD_HINT.test(slice)) return true
  if (!START_AND.test(slice)) return false
  if (PART_HINT.test(slice) && EVAL_ADJ_HINT.test(slice)) return true
  return HOW_HINT.test(slice) && (KNOW_HINT.test(slice) || HATE_HINT.test(slice))
}

/**
 * Copular verdict shapes (`That's the scary part`, `Which is a problem`, `It's bad`).
 * @param {string} slice
 * @param {boolean} copular
 * @returns {boolean}
 */
function copularCommentaryCandidate(slice, copular) {
  if (!copular) return false
  if (COMPARATIVE_HINT.test(slice) && THAN_HINT.test(slice)) return true
  if (PROBLEM_BAD_WORSE_HINT.test(slice)) return true
  return PART_HINT.test(slice) && (EVAL_ADJ_HINT.test(slice) || ADMIT_SAY_HINT.test(slice))
}

/**
 * Formula commentary shapes (`realization hits`, `somehow worse`, `something feels important`, `knows exactly what that means`, `what she means is`).
 * @param {string} slice
 * @returns {boolean}
 */
function formulaCommentaryCandidate(slice) {
  if (REALIZATION_HINT.test(slice) && HIT_HINT.test(slice)) return true
  if (SOMEHOW_HINT.test(slice) && COMPARATIVE_HINT.test(slice)) return true
  if (SOMETHING_HINT.test(slice) && IMPORTANT_HINT.test(slice)) return true
  if (EXACTLY_HINT.test(slice) && MEAN_HINT.test(slice) && KNOW_HINT.test(slice)) return true
  if (START_WHAT.test(slice) && MEAN_HINT.test(slice) && IS_WAS_HINT.test(slice)) return true
  if (COST_HINT.test(slice) && LIKE_HINT.test(slice) && SOMETHING_HINT.test(slice)) return true
  return MORE_HINT.test(slice) && THAN_HINT.test(slice) && SHOULD_HINT.test(slice)
}

/**
 * Coordinated commentary tail shapes (`and ... not even close`, `and that's the problem`, `and she knows it`, `and she didn't care`).
 * @param {string} slice
 * @param {boolean} copular
 * @returns {boolean}
 */
function coordinatedCommentaryCandidate(slice, copular) {
  if (!AND_HINT.test(slice)) return false
  if (NOT_HINT.test(slice) && CLOSE_HINT.test(slice)) return true
  if (copular && PROBLEM_PART_WORSE_HINT.test(slice)) return true
  if (!EVAL_VERB_HINT.test(slice)) return false
  if (IT_THAT_HINT.test(slice)) return true
  return CARE_HINT.test(slice) && (NOT_HINT.test(slice) || CONTRACTED_NOT_HINT.test(slice))
}

/**
 * Cheap pre-filter for commentary and contrast frame shapes; each branch matches the surface words of at least one frame rule in `ud-frames-commentary.js`.
 * @param {string} slice
 * @returns {boolean}
 */
function commentaryCandidate(slice) {
  if (START_NOT.test(slice) || A_BIG_ONE_HINT.test(slice)) return true
  if (strongCommentaryCandidate(slice)) return true
  const copular = SUBJ_HINT.test(slice) && COPULA_HINT.test(slice)
  if (copularCommentaryCandidate(slice, copular)) return true
  if (formulaCommentaryCandidate(slice)) return true
  return coordinatedCommentaryCandidate(slice, copular)
}

/**
 * Whether a sentence slice is a candidate indictment lead (`You...`), with either enough case words for a single accusation or a following indictment fragment.
 * @param {string} slice
 * @param {string} nextSlice
 * @returns {boolean}
 */
function indictmentLeadCandidate(slice, nextSlice) {
  if (!INDICTMENT_LEAD.test(slice)) return false
  if (LONE_YOU.test(slice)) return true
  if (indictmentCaseCount(slice) >= 2) return true
  return nextSlice !== '' && startsIndictmentFragment(nextSlice)
}

/**
 * Letter-run word count of a sentence slice, conservative for short goldfish checks.
 * @param {string} slice
 * @returns {number}
 */
function letterWordCount(slice) {
  return slice.match(LETTER_WORD)?.length ?? 0
}

/**
 * Cheap pre-filter deciding whether one sentence slice can match any enabled UD frame family.
 * @param {string} slice
 * @param {FramePacks} packs
 * @param {string} [nextSlice]
 * @returns {boolean}
 */
function hasFrameCandidate(slice, packs, nextSlice = '') {
  if (packs.counting && COUNTING_HINT.test(slice)) return true
  if (packs.legal && (AUTHORITY_HINT.test(slice) || indictmentLeadCandidate(slice, nextSlice)))
    return true
  if (packs.quips && PROHIBITION_HINT.test(slice)) return true
  if (packs.clerical && BOOKKEEPING_HINT.test(slice)) return true
  if (packs.melodrama && commentaryCandidate(slice)) return true
  if (packs.body && BODY_HINT.test(slice)) return true
  return false
}

/**
 * Add up to `count` neighboring sentence indices after `at`.
 * @param {Set<number>} wanted
 * @param {number} at
 * @param {number} count
 * @param {number} limit
 */
function addNeighbors(wanted, at, count, limit) {
  for (let k = 1; k <= count && at + k < limit; k++) wanted.add(at + k)
}

/**
 * @param {string} masked
 * @param {Sentence[]} allSentences
 * @param {number} at
 * @returns {string}
 */
function sentenceSlice(masked, allSentences, at) {
  const sentence = allSentences[at]
  return masked.slice(sentence.start, sentence.end)
}

/**
 * Add short goldfish follower sentences after a short mouth opener; `sentenceMouthPolarity` rejects longer followers.
 * @param {string} masked
 * @param {Sentence[]} allSentences
 * @param {Set<number>} wanted
 * @param {number} at
 * @param {number} total
 */
function addShortGoldfishNeighbors(masked, allSentences, wanted, at, total) {
  for (let k = 1; k <= 2 && at + k < total; k++) {
    if (letterWordCount(sentenceSlice(masked, allSentences, at + k)) <= 7) wanted.add(at + k)
  }
}

/**
 * Add trailing neighbors only where the multi-sentence frame can consume them.
 * @param {string} masked
 * @param {Sentence[]} allSentences
 * @param {FramePacks} packs
 * @param {Set<number>} wanted
 */
function addFrameNeighbors(masked, allSentences, packs, wanted) {
  const total = allSentences.length
  for (let at = 0; at < total; at++) {
    const slice = sentenceSlice(masked, allSentences, at)
    if (!slice.trim()) continue
    const nextSlice = at + 1 < total ? sentenceSlice(masked, allSentences, at + 1) : ''
    if (
      packs.legal &&
      indictmentLeadCandidate(slice, nextSlice) &&
      startsIndictmentFragment(nextSlice)
    )
      addNeighbors(wanted, at, 3, total)
    if (packs.melodrama && START_NOT.test(slice)) addNeighbors(wanted, at, 2, total)
    if (packs.counting && COUNTING_HINT.test(slice)) addNeighbors(wanted, at, 1, total)
    if (packs.body && MOUTH_HINT.test(slice) && letterWordCount(slice) <= 10)
      addShortGoldfishNeighbors(masked, allSentences, wanted, at, total)
  }
}

/**
 * Determine which sentence indices need UD parsing, including trailing neighbors of indictment, counting, authority, and contrast starters.
 * @param {string} masked
 * @param {Sentence[]} allSentences
 * @param {FramePacks} packs
 * @returns {number[]}
 */
function candidateSentenceIndices(masked, allSentences, packs) {
  /** @type {Set<number>} */
  const wanted = new Set()
  const total = allSentences.length
  for (let at = 0; at < total; at++) {
    const slice = sentenceSlice(masked, allSentences, at)
    if (!slice.trim()) continue
    const nextSlice = at + 1 < total ? sentenceSlice(masked, allSentences, at + 1) : ''
    if (hasFrameCandidate(slice, packs, nextSlice)) wanted.add(at)
  }
  addFrameNeighbors(masked, allSentences, packs, wanted)
  return [...wanted].sort((a, b) => a - b)
}

/**
 * First numeric value in a sentence's UD tokens (ignoring compound tens halves).
 * @param {readonly UdToken[]} tokens
 * @returns {{ idx: number, val: number } | null}
 */
function firstNumIn(tokens) {
  for (let i = 0; i < tokens.length; i++) {
    if (isCompoundNumPart(tokens, i)) continue
    const val = numValue(tokens, i)
    if (val !== null) return { idx: i, val }
  }
  return null
}

/**
 * Whether sentence `at` can open a cross-sentence counting echo (`Two stops in.`, `Three times now.`, `Twice.`, `That was three.`).
 * @param {readonly UdToken[]} tokens
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @returns {{ val: number, start: number, hasOrdinaryVerb: boolean, needsCounted: boolean } | null}
 */
function echoLeadInfo(tokens, pieceMap) {
  const num = firstNumIn(tokens)
  if (!num) return null
  const head = tokens[tokens[num.idx].head - 1]
  const headLemma = head ? lemmaOf(head, pieceMap) : ''
  const root = tokens.find((tok) => tok.head === 0)
  const rootLemma = root ? lemmaOf(root, pieceMap) : ''
  const hasOrdinaryVerb =
    root !== undefined && root.upos === 'VERB' && !COUNT_CORE_VERBS.has(rootLemma)
  if (head && head.upos === 'NOUN' && !COUNT_ECHO_UNITS.has(headLemma)) return null
  const content = tokens.filter((tok) => !isPunctToken(tok))
  if (content.length === 0) return null
  const hasScoreNoun = tokens.some((tok) => SCORE_NOUNS.has(lemmaOf(tok, pieceMap)))
  const needsCounted = hasOrdinaryVerb || (num.val === 1 && !hasScoreNoun)
  return { val: num.val, start: content[0].start, hasOrdinaryVerb, needsCounted }
}

/**
 * Whether a following sentence is a valid echo continuation (`THREE.`, `Twice, without blinking.`, `I counted.`, `He waited for four.`).
 * @param {readonly UdToken[]} tokens
 * @param {string} cleanText
 * @param {number} leadVal
 * @param {boolean} leadOrdinaryVerb
 * @param {boolean} sawEcho
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @returns {{ ok: boolean, counted: boolean, echo?: boolean }}
 */
function isCrossEchoFollower(tokens, cleanText, leadVal, leadOrdinaryVerb, sawEcho, pieceMap) {
  const content = tokens.filter((tok) => !isPunctToken(tok))
  if (content.length === 0) return { ok: false, counted: false }
  if (ECHO_DIRECT_FOLLOW_RE.test(cleanText)) {
    const counted = BARE_I_COUNTED.test(cleanText)
    if (counted && tokens.some((tok) => wordOf(tok) === 'on')) return { ok: false, counted: false }
    return { ok: true, counted }
  }
  if (ECHO_TIME_FOLLOW_RE.test(cleanText)) {
    return sawEcho ? { ok: true, counted: false } : { ok: false, counted: false }
  }
  const num = firstNumIn(tokens)
  if (!num) return { ok: false, counted: false }
  if (num.val === leadVal) {
    const head = tokens[tokens[num.idx].head - 1]
    if (head && head.upos === 'NOUN' && !COUNT_ECHO_UNITS.has(lemmaOf(head, pieceMap))) {
      return { ok: false, counted: false }
    }
    if (leadOrdinaryVerb && content.length <= 2) return { ok: false, counted: false }
    return { ok: true, counted: false, echo: true }
  }
  if (num.val === leadVal + 1 && WAITED_FOR_RE.test(cleanText)) {
    return { ok: true, counted: true }
  }
  return { ok: false, counted: false }
}

/**
 * Strip leading/trailing quote, emphasis, and sentence-terminal punctuation from one sentence slice.
 * @param {string} raw
 * @returns {string}
 */
function stripSentenceEdges(raw) {
  return raw.trim().replace(LEAD_QUOTE_MARK, '').replace(TERMINAL_MARK, '').trim()
}

/**
 * Character span `[start, end]` of the inner prose of a sentence without outer quote/terminal marks.
 * @param {string} masked
 * @param {Sentence} sentence
 * @returns {{ start: number, end: number }}
 */
function innerSpan(masked, sentence) {
  const raw = masked.slice(sentence.start, sentence.end)
  const lead = LEAD_QUOTE_MARK.exec(raw.trimStart())?.[0].length ?? 0
  const ws = raw.length - raw.trimStart().length
  const start = sentence.start + ws + lead
  const end = sentence.start + raw.replace(TERMINAL_MARK, '').trimEnd().length
  return { start, end: Math.max(start, end) }
}

/**
 * Try to extend a cross-sentence counting echo starting at `at`.
 * @param {Sentence[]} allSentences
 * @param {readonly (UdToken[] | undefined)[]} udBySentence
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} masked
 * @param {Lane | undefined} lane
 * @param {number} at
 * @returns {{ hit: FrameHit, lastAt: number } | null}
 */
function crossEchoAt(allSentences, udBySentence, pieceMap, masked, lane, at) {
  const leadToks = udBySentence[at]
  if (!leadToks?.length) return null
  const lead = echoLeadInfo(leadToks, pieceMap)
  if (!lead) return null
  let lastAt = at
  let sawCounted = false
  let sawEcho = false
  while (lastAt + 1 < allSentences.length && lastAt - at < 4) {
    if (NON_SPACE.test(masked.slice(allSentences[lastAt].end, allSentences[lastAt + 1].start)))
      break
    const next = allSentences[lastAt + 1]
    const nextToks = udBySentence[lastAt + 1]
    if (!nextToks?.length) break
    const clean = stripSentenceEdges(masked.slice(next.start, next.end))
    const check = isCrossEchoFollower(
      nextToks,
      clean,
      lead.val,
      lead.hasOrdinaryVerb,
      sawEcho,
      pieceMap,
    )
    if (!check.ok) break
    if (check.counted) sawCounted = true
    if (check.echo) sawEcho = true
    lastAt++
  }
  if (lastAt === at || (lead.needsCounted && !sawCounted)) return null
  const { end } = innerSpan(masked, allSentences[lastAt])
  if (!intactSpan(masked, lead.start, end, lane)) return null
  return {
    hit: { start: lead.start, end, pack: 'counting', family: 'ud-counting-echo', tier: 'first' },
    lastAt,
  }
}

/**
 * Detect cross-sentence numeral echoes (`Two stops in. TWO. That is the program working.`, `Twice. I counted.`, `That was three. He waited for four.`).
 * @param {Sentence[]} allSentences
 * @param {readonly (UdToken[] | undefined)[]} udBySentence
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} masked
 * @param {Lane | undefined} lane
 * @returns {FrameHit[]}
 */
function crossSentenceCountingEchoes(allSentences, udBySentence, pieceMap, masked, lane) {
  /** @type {FrameHit[]} */
  const hits = []
  for (let at = 0; at + 1 < allSentences.length; at++) {
    const found = crossEchoAt(allSentences, udBySentence, pieceMap, masked, lane, at)
    if (!found) continue
    hits.push(found.hit)
    at = found.lastAt
  }
  return hits
}

/**
 * Try to extend a multi-sentence authority chain starting at `at`.
 * @param {Sentence[]} allSentences
 * @param {string} masked
 * @param {Lane | undefined} lane
 * @param {number} at
 * @returns {{ hits: FrameHit[], lastAt: number } | null}
 */
function authorityChainAt(allSentences, masked, lane, at) {
  const first = allSentences[at]
  const firstSpan = innerSpan(masked, first)
  const firstClean = stripSentenceEdges(masked.slice(first.start, first.end))
  if (!AUTH_STARTER_RE.test(firstClean)) return null
  if (
    QUOTE_ONLY_STARTER_RE.test(firstClean) &&
    !lane?.quotes.some(([a, b]) => contains(firstSpan.start, firstSpan.end, a, b))
  ) {
    return null
  }
  let lastAt = at
  while (lastAt + 1 < allSentences.length && lastAt - at < 4) {
    if (NON_SPACE.test(masked.slice(allSentences[lastAt].end, allSentences[lastAt + 1].start)))
      break
    const next = allSentences[lastAt + 1]
    const nextClean = stripSentenceEdges(masked.slice(next.start, next.end))
    if (!AUTH_FOLLOWER_RE.test(nextClean)) break
    lastAt++
  }
  if (lastAt === at) return null
  const tailSpan = innerSpan(masked, allSentences[lastAt])
  if (!intactSpan(masked, firstSpan.start, tailSpan.end, lane)) return null
  /** @type {FrameHit[]} */
  const hits = []
  const groupKey = `chain:${firstSpan.start}:${tailSpan.end}`
  for (let i = at; i <= lastAt; i++) {
    const span = innerSpan(masked, allSentences[i])
    if (span.end > span.start) {
      hits.push({
        start: span.start,
        end: span.end,
        pack: 'legal',
        family: 'ud-authority',
        tier: 'first',
        repeatKey: groupKey,
      })
    }
  }
  return { hits, lastAt }
}

/**
 * Chain multi-sentence authority declarations with their followers (`It's official. I said so.`, `That's a new rule. I just made it. It's live.`, `The verdict. Guilty. On all counts.`).
 * @param {Sentence[]} allSentences
 * @param {string} masked
 * @param {Lane | undefined} lane
 * @returns {FrameHit[]}
 */
function crossSentenceAuthorityChains(allSentences, masked, lane) {
  /** @type {FrameHit[]} */
  const hits = []
  for (let at = 0; at + 1 < allSentences.length; at++) {
    const found = authorityChainAt(allSentences, masked, lane, at)
    if (!found) continue
    hits.push(...found.hits)
    at = found.lastAt
  }
  return hits
}

/**
 * Sentence indices holding a bookkeeping cue hit.
 * @param {Sentence[]} allSentences
 * @param {FrameHit[]} existing
 * @returns {Set<number>}
 */
function bookkeepingCueIndices(allSentences, existing) {
  /** @type {Set<number>} */
  const cues = new Set()
  for (const hit of existing) {
    if (hit.family !== 'ud-bookkeeping') continue
    const at = allSentences.findIndex(
      (sentence) => hit.start < sentence.end && sentence.start < hit.end,
    )
    if (at >= 0) cues.add(at)
  }
  return cues
}

/**
 * Tail fragment hits following one bookkeeping cue sentence.
 * @param {Sentence[]} allSentences
 * @param {string} masked
 * @param {number} at
 * @returns {FrameHit[]}
 */
function bookkeepingTailsAt(allSentences, masked, at) {
  /** @type {FrameHit[]} */
  const added = []
  for (let next = at + 1; next < allSentences.length && next - at <= 3; next++) {
    const gap = masked.slice(allSentences[next - 1].end, allSentences[next].start)
    if (NON_SPACE.test(gap)) break
    const sentence = allSentences[next]
    const clean = stripSentenceEdges(masked.slice(sentence.start, sentence.end))
    if (!BOOKKEEPING_TAIL_RE.test(clean)) break
    const span = innerSpan(masked, sentence)
    if (span.end > span.start) {
      added.push({
        start: span.start,
        end: span.end,
        pack: 'clerical',
        family: 'ud-bookkeeping',
        tier: 'first',
      })
    }
  }
  return added
}

/**
 * Assign one chain key to a cue hit and its absorbed tail hits so ignores cover the whole run.
 * @param {FrameHit[]} existing
 * @param {Sentence} cue
 * @param {FrameHit[]} added
 */
function groupBookkeepingTails(existing, cue, added) {
  if (added.length === 0) return
  const groupKey = `chain:bk:${cue.start}:${added.at(-1)?.end}`
  for (const hit of existing) {
    if (hit.family === 'ud-bookkeeping' && hit.start < cue.end && cue.start < hit.end) {
      hit.repeatKey = groupKey
    }
  }
  for (const hit of added) hit.repeatKey = groupKey
}

/**
 * Extend a bookkeeping filing cue across adjacent short tail fragments (`Duly noted. For future reference. Permanently.`).
 * @param {Sentence[]} allSentences
 * @param {string} masked
 * @param {FrameHit[]} existing
 * @returns {FrameHit[]}
 */
function bookkeepingTailHits(allSentences, masked, existing) {
  /** @type {FrameHit[]} */
  const tails = []
  for (const at of bookkeepingCueIndices(allSentences, existing)) {
    const added = bookkeepingTailsAt(allSentences, masked, at)
    groupBookkeepingTails(existing, allSentences[at], added)
    tails.push(...added)
  }
  return tails
}

/**
 * Evaluate all enabled single-sentence UD frame families on one parsed sentence.
 * @param {readonly UdToken[]} tokens
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} masked
 * @param {Sentence} sentence
 * @param {Lane | undefined} lane
 * @param {FramePacks} packs
 * @returns {FrameHit[]}
 */
function framesInSentence(tokens, pieceMap, masked, sentence, lane, packs) {
  /** @type {FrameHit[]} */
  const hits = []
  if (packs.counting) hits.push(...countingFrames(tokens, pieceMap, masked, sentence))
  if (packs.legal || packs.quips) {
    hits.push(
      ...authorityFrames(tokens, pieceMap, masked, sentence, {
        legal: packs.legal,
        quips: packs.quips,
      }),
    )
  }
  if (packs.clerical) hits.push(...bookkeepingFrames(tokens, pieceMap, masked, sentence))
  if (packs.legal) {
    const ind = singleIndictment(tokens, pieceMap, masked, lane)
    if (ind) hits.push(ind)
  }
  if (packs.melodrama) hits.push(...commentaryFrames(tokens, pieceMap, masked, sentence))
  if (packs.body) hits.push(...bodyFrames(tokens, pieceMap, masked, sentence))
  return hits
}

/**
 * Run the unified UD dependency-frame engine over candidate sentences in one batched UD call.
 * Returns both raw-offset frame hits and the per-sentence UD token cache for downstream arc guards.
 * @param {{ masked: string, sentences: Sentence[], tagged: readonly AnnotatedPiece[], lane?: Lane, packs: FramePacks, udParse?: UdParse, preParsed?: (UdToken[] | undefined)[] }} input
 * @returns {Promise<{ hits: FrameHit[], udBySentence: (UdToken[] | undefined)[] }>}
 */
async function runUdFrames({ masked, sentences, tagged, lane, packs, udParse, preParsed }) {
  /** @type {(UdToken[] | undefined)[]} */
  const udBySentence = preParsed ? [...preParsed] : sentences.map(() => undefined)
  if (
    !packs.counting &&
    !packs.legal &&
    !packs.clerical &&
    !packs.quips &&
    !packs.melodrama &&
    !packs.body
  ) {
    return { hits: [], udBySentence }
  }
  if (!udParse) {
    return {
      hits: packs.legal ? crossSentenceAuthorityChains(sentences, masked, lane) : [],
      udBySentence,
    }
  }
  const indices = candidateSentenceIndices(masked, sentences, packs)
  const missing = indices.filter((idx) => !udBySentence[idx]?.length)
  if (missing.length > 0) {
    const parsed = await udParse(
      missing.map((idx) => masked.slice(sentences[idx].start, sentences[idx].end)),
    )
    missing.forEach((idx, at) => {
      const offset = sentences[idx].start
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
  const pieceMap = buildPieceMap(tagged)
  /** @type {FrameHit[]} */
  const hits = []
  for (const idx of indices) {
    const tokens = udBySentence[idx]
    if (!tokens?.length) continue
    hits.push(...framesInSentence(tokens, pieceMap, masked, sentences[idx], lane, packs))
  }
  if (packs.clerical) {
    hits.push(...bookkeepingTailHits(sentences, masked, hits))
  }
  if (packs.counting) {
    hits.push(...crossSentenceCountingEchoes(sentences, udBySentence, pieceMap, masked, lane))
  }
  if (packs.legal) {
    hits.push(...crossSentenceAuthorityChains(sentences, masked, lane))
    hits.push(...fragmentedIndictments(sentences, udBySentence, pieceMap, masked, lane))
  }
  if (packs.melodrama) {
    hits.push(...multiSentenceCommentaryAndContrast(sentences, udBySentence, masked, lane, hits))
  }
  if (packs.body) {
    hits.push(...multiSentenceBodyFrames(sentences, udBySentence, pieceMap, masked, lane, hits))
  }
  return { hits, udBySentence }
}

export { STRUCTURAL_DESCRIPTIONS, candidateSentenceIndices, hasFrameCandidate, runUdFrames }
