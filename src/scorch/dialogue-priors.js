// @ts-strict

// Key-2 structural and semantic priors for Two-Key Dialogue Scoring.
// Pure language/UD analysis (no cut orchestration): evaluates whether a
// dialogue clause carries an independent slop signal (NUM/counting, legal/clerical
// root lemma, accusation/prohibition UD frame, contrastive `Not X, Y` arc,
// evaluative meta-commentary, body-state trope, or snowball-radar evidence).

/** @typedef {import('../core/types.js').AnnotatedPiece} AnnotatedPiece */
/** @typedef {import('../core/types.js').FramePacks} FramePacks */
/** @typedef {import('../core/types.js').Span} Span */
/** @typedef {import('../core/types.js').UdToken} UdToken */

import { ANATOMY_NOUNS } from './ud-frames-body.js'
import { isAgePredicate, isRelativeTime } from './ud-frames-counting.js'
import {
  childrenOf,
  deprelBase,
  isCompoundNumPart,
  isPunctToken,
  lemmaOf,
  parseNumberText,
  wordOf,
} from './ud-frames-core.js'

/**
 * @typedef {{ pack: string, reason: string, repeatFrom?: number, repeatSwipes?: number }} DialoguePriorHit
 */
/**
 * @typedef {{ pack: string, repeatFrom?: number, repeatSwipes?: number }} DialogueSnowballHit
 */
/**
 * @typedef {(tokens: readonly UdToken[], span: Span) => DialoguePriorHit | null} ExtraDialoguePrior
 */

const LEGAL_PRIOR_LEMMAS = new Set([
  'verdict',
  'ruling',
  'appeal',
  'statute',
  'ordinance',
  'bylaw',
  'precedent',
  'jurisdiction',
  'protocol',
  'canon',
  'decree',
  'subclause',
  'counsel',
  'attorney',
  'lawyer',
  'courtroom',
  'tribunal',
  'indictment',
  'prosecute',
  'prosecution',
  'plaintiff',
  'defendant',
  'overrule',
  'sustain',
  'unlawful',
  'illegal',
  'binding',
  'infraction',
  'amendment',
  'arbitrate',
  'litigate',
  'testimony',
  'exhibit',
  'affidavit',
  'subpoena',
  'docket',
  'objection',
  'guilty',
  'void',
  'enforceable',
  'enforce',
  'legislate',
  'mandate',
  'stipulation',
  'disclaimer',
  'liability',
  'sanction',
  'contempt',
  'acquittal',
  'conviction',
  'rule',
  'law',
  'policy',
  'clause',
])

const CLERICAL_PRIOR_LEMMAS = new Set([
  'ledger',
  'audit',
  'archive',
  'dossier',
  'logbook',
  'registry',
  'spreadsheet',
  'triplicate',
  'footnote',
  'redact',
  'itemize',
  'catalog',
  'catalogue',
  'inventory',
  'checklist',
  'filing',
  'tabulate',
  'annotate',
  'annotation',
  'memorandum',
  'arithmetic',
  'math',
  'calculus',
  'equation',
  'algorithm',
  'metric',
  'statistic',
  'appendix',
  'addendum',
  'citation',
  'transcript',
  'bureaucracy',
  'bureaucratic',
  'paperwork',
])

const BOOKKEEPING_VERBS = new Set(['file', 'log', 'note', 'chalk', 'index', 'enter', 'record'])
const RECORD_PREPS = new Set(['for', 'on', 'into', 'under'])
const DEBT_VERBS = new Set(['collect', 'owe', 'settle'])

const COUNTING_PRIOR_LEMMAS = new Set([
  'tally',
  'scoreboard',
  'scorecard',
  'strike',
  'infraction',
  'demerit',
  'notch',
  'deflection',
  'concession',
  'recount',
  'miscount',
])
const ANIMATE_COUNTERS = new Set(['i', 'we', 'you', 'she', 'he', 'they'])
const ANAPHORIC_PLURAL_DETS = new Set(['the', 'those', 'these'])
const ANAPHORIC_PLURAL_MODS = new Set(['other', 'same', 'first', 'last', 'next'])
const ONE_CHILD_RELS = new Set(['det', 'amod', 'compound', 'nmod'])

const CLOCK_PREPS = new Set(['at', 'by', 'until', 'around', 'after', 'before', 'past', 'since'])
const MUNDANE_NUM_HEADS = new Set([
  'minute',
  'second',
  'hour',
  'day',
  'week',
  'month',
  'year',
  'mile',
  'block',
  'meter',
  'metre',
  'foot',
  'inch',
  'yard',
  'dollar',
  'buck',
  'cent',
  'pound',
  'euro',
  'degree',
  'percent',
  'floor',
  'room',
  'street',
  'avenue',
  'road',
  'ticket',
  'cup',
  'glass',
  'bottle',
  'bag',
  'box',
  'pair',
  'seat',
  'coin',
  'page',
  'chapter',
  'person',
  'people',
  'kid',
  'man',
  'woman',
  'friend',
  'age',
  'old',
  'am',
  'pm',
  "o'clock",
  'oclock',
])

const ACCUSATION_PREPS = new Set([
  'in',
  'on',
  'at',
  'before',
  'after',
  'during',
  'outside',
  'inside',
  'without',
])

const NEG_MODALS = new Set(['can', 'could', 'do', 'may', 'get', 'will', 'would'])
const PROHIBITION_CUES = new Set([
  'just',
  'simply',
  'allow',
  'allowed',
  'decide',
  'rewrite',
  'declare',
  'invent',
  'fabricate',
  'decree',
])

const CONTRAST_HEDGE_FOLLOW = new Set([
  'today',
  'tomorrow',
  'tonight',
  'now',
  'yet',
  'really',
  'sure',
  'here',
  'there',
  'again',
  'mind',
  'anymore',
  'enough',
  'much',
  'even',
  'that',
  'this',
  'me',
  'you',
  'him',
  'her',
  'us',
  'them',
  'if',
  'when',
  'because',
  'unless',
  'until',
  'before',
  'after',
])

const META_EVAL_ADJS = new Set([
  'worse',
  'worst',
  'scary',
  'terrifying',
  'hilarious',
  'ironic',
  'absurd',
  'pathetic',
  'tragic',
  'ridiculous',
  'funny',
  'strange',
  'weird',
  'telling',
  'revealing',
  'hardest',
  'unspoken',
])

const BODY_STATE_VERBS = new Set([
  'open',
  'close',
  'part',
  'shut',
  'turn',
  'go',
  'clench',
  'tighten',
  'blanch',
  'whiten',
  'bleach',
  'hitch',
  'catch',
  'hammer',
  'pound',
  'race',
  'trace',
])

const CONTRAST_SEP = /[,;—–:]/u
const CLOCK_DIGITS = /^\d{1,2}:\d{2}$/u
const QUESTION_MARK = /\?\s*$/u
const ONE_MODIFIER = /^(?:a|an|this|that|another|no|every|any|good|bad|big|little|only)$/iu
const SCORE_HEAD_VERBS = new Set(['keep', 'settle', 'even'])

const LEGAL_HINT =
  /\b(?:verdicts?|rulings?|appeals?|statutes?|ordinances?|bylaws?|precedents?|jurisdiction|protocols?|canon|decrees?|subclauses?|counsel|attorneys?|lawyers?|courtrooms?|tribunals?|indict\w*|prosecut\w*|plaintiffs?|defendants?|overrul\w*|sustain\w*|unlawful|illegal|binding|infractions?|amendments?|arbitrat\w*|litigat\w*|testimon\w*|exhibits?|affidavits?|subpoenas?|dockets?|objections?|guilty|void|enforc\w*|legislat\w*|mandates?|stipulations?|disclaimers?|liabilit\w*|sanctions?|contempt|acquitt\w*|convict\w*|rules?|laws?|polic(?:y|ies)|clauses?)\b/iu
const CLERICAL_HINT =
  /\b(?:ledgers?|audits?|archiv\w*|dossiers?|logbooks?|registr(?:y|ies)|spreadsheets?|triplicate|footnotes?|redact\w*|itemiz\w*|catalog\w*|inventor(?:y|ies)|checklists?|fil(?:e|es|ed|ing)|tabulat\w*|annotat\w*|memorand\w*|arithmetic|math|calculus|equations?|algorithms?|metrics?|statistics?|appendix|addendum|citations?|transcripts?|bureaucrac\w*|bureaucratic|paperwork|log(?:s|ged|ging)?|not(?:e|es|ed|ing)|chalk(?:s|ed|ing)?|record(?:s|ed|ing)?|debts?)\b/iu
const COUNTING_HINT =
  /\b(?:\d+|zero|one|once|two|twice|three|thrice|four|five|six|seven|eight|nine|ten|eleven|twelve|dozen|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|count(?:s|ed|ing)?|tall(?:y|ies|ied)|score(?:board|card)?|strikes?|infractions?|demerits?|notches?|deflections?|concessions?|recount\w*|miscount\w*)\b/iu
const ACCUSE_PROHIBIT_HINT = /\b(?:you\b|nobody\s+gets?\s+to\b|(?:not|n['‘’]t)\s+allowed\b)/iu
const MELODRAMA_HINT =
  /\b(?:not|never|which|worse|worst|scary|terrifying|hilarious|ironic|absurd|pathetic|tragic|ridiculous|funny|strange|weird|telling|revealing|hardest|unspoken|practiced|living\s+thing|like|as\s+(?:if|though))\b/iu
const BODY_HINT = new RegExp(`\\b(?:${[...ANATOMY_NOUNS].join('|')})s?\\b`, 'iu')

/**
 * Neural dialogue probability threshold linked monotonically to `settings.threshold`.
 * Defaults to `0.87` at `threshold = 0.95`.
 * @param {number} [threshold]
 * @returns {number}
 */
function dialogueThreshold(threshold = 0.95) {
  return Math.min(threshold, Math.max(0.75, threshold - 0.08))
}

/**
 * Cheap lexical pre-filter deciding whether a hot dialogue sentence can match any enabled Key-2 prior.
 * @param {string} text
 * @param {FramePacks} packs
 * @returns {boolean}
 */
function hasDialoguePriorHint(text, packs) {
  if (packs.legal && (LEGAL_HINT.test(text) || ACCUSE_PROHIBIT_HINT.test(text))) return true
  if (packs.clerical && CLERICAL_HINT.test(text)) return true
  if (packs.counting && COUNTING_HINT.test(text)) return true
  if (packs.quips && ACCUSE_PROHIBIT_HINT.test(text)) return true
  if (packs.melodrama && MELODRAMA_HINT.test(text)) return true
  if (packs.body && BODY_HINT.test(text)) return true
  return false
}

/**
 * Indices of non-punctuation UD tokens overlapping `span`.
 * @param {readonly UdToken[]} tokens
 * @param {Span} span
 * @returns {number[]}
 */
function wordIndicesInSpan(tokens, span) {
  /** @type {number[]} */
  const found = []
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    if (isPunctToken(tok)) continue
    if (tok.start < span.end && span.start < tok.end) found.push(i)
  }
  return found
}

/**
 * Whether `idx` is a clerical/bookkeeping signal in `tokens`.
 * @param {readonly UdToken[]} tokens
 * @param {number} idx
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {readonly number[]} spanIdxs
 * @returns {boolean}
 */
function isClericalToken(tokens, idx, pieceMap, spanIdxs) {
  const tok = tokens[idx]
  const lemma = lemmaOf(tok, pieceMap)
  if (CLERICAL_PRIOR_LEMMAS.has(lemma)) return true
  if (BOOKKEEPING_VERBS.has(lemma) && tok.upos === 'VERB') return true
  if (lemma === 'record' && tok.upos === 'NOUN') {
    const hasCase = childrenOf(tokens, idx, 'case').some((c) => RECORD_PREPS.has(wordOf(tokens[c])))
    const headIdx = tok.head - 1
    const headVerb = headIdx >= 0 && BOOKKEEPING_VERBS.has(lemmaOf(tokens[headIdx], pieceMap))
    if (hasCase || headVerb) return true
  }
  if (lemma === 'debt') {
    return spanIdxs.some((other) => {
      const otherTok = tokens[other]
      const otherLemma = lemmaOf(otherTok, pieceMap)
      return (
        DEBT_VERBS.has(otherLemma) || (otherTok.deprel === 'case' && wordOf(otherTok) === 'like')
      )
    })
  }
  return false
}

/**
 * Whether `count` at `idx` is scorekeeping rather than evaluative intransitive "matter/qualify"
 * (`That doesn't count`, `If it did count`, `I count on you`).
 * @param {readonly UdToken[]} tokens
 * @param {number} idx
 * @returns {boolean}
 */
function isScorekeepingCount(tokens, idx) {
  const tok = tokens[idx]
  if (tok.upos !== 'VERB') return true
  const obls = childrenOf(tokens, idx, 'obl')
  if (obls.some((o) => childrenOf(tokens, o, 'case').some((c) => wordOf(tokens[c]) === 'on')))
    return false
  if (childrenOf(tokens, idx, new Set(['obj', 'ccomp', 'xcomp'])).length > 0) return true
  if (obls.some((o) => tokens[o].upos === 'NUM' || parseNumberText(tokens[o].text) !== null))
    return true
  const [subIdx] = childrenOf(tokens, idx, 'nsubj')
  if (subIdx === undefined) return false
  const sub = tokens[subIdx]
  return sub.upos === 'PROPN' || ANIMATE_COUNTERS.has(wordOf(sub))
}

/**
 * Whether `word === 'one'` or a definite plural numeral (`the other two`, `those two`) is an anaphor.
 * @param {readonly UdToken[]} tokens
 * @param {number} idx
 * @param {string} word
 * @returns {boolean}
 */
function isAnaphoricNumber(tokens, idx, word) {
  const tok = tokens[idx]
  if (word === 'one') {
    const next = tokens[idx + 1]
    const prev = tokens[idx - 1]
    if (tok.upos === 'PRON' || (next && wordOf(next) === 'of')) return true
    if (prev && (ONE_MODIFIER.test(wordOf(prev)) || prev.upos === 'ADJ')) return true
    return childrenOf(tokens, idx, ONE_CHILD_RELS).length > 0
  }
  const dets = childrenOf(tokens, idx, 'det').map((c) => wordOf(tokens[c]))
  if (!dets.some((d) => ANAPHORIC_PLURAL_DETS.has(d))) return false
  if (dets.includes('those') || dets.includes('these')) return true
  return childrenOf(tokens, idx, 'amod').some((c) => ANAPHORIC_PLURAL_MODS.has(wordOf(tokens[c])))
}

/**
 * Whether a numeral token at `idx` is a mundane clock/measure/age/anaphoric number rather than a tally.
 * @param {readonly UdToken[]} tokens
 * @param {number} idx
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @returns {boolean}
 */
function isMundaneNumber(tokens, idx, pieceMap) {
  const tok = tokens[idx]
  const word = wordOf(tok)
  if (word === 'once' || CLOCK_DIGITS.test(word) || isCompoundNumPart(tokens, idx)) return true
  if (isAnaphoricNumber(tokens, idx, word) || isRelativeTime(tokens, idx)) return true
  if (isAgePredicate(tokens, idx, pieceMap)) return true
  if (childrenOf(tokens, idx, 'case').some((c) => CLOCK_PREPS.has(wordOf(tokens[c])))) return true
  const headIdx = tok.head - 1
  if (headIdx >= 0) {
    const headLemma = lemmaOf(tokens[headIdx], pieceMap)
    if (MUNDANE_NUM_HEADS.has(headLemma)) return true
    const headClockCase = childrenOf(tokens, headIdx, 'case').some((c) =>
      CLOCK_PREPS.has(wordOf(tokens[c])),
    )
    if (headClockCase && headLemma !== 'time') return true
  }
  const next = tokens[idx + 1]
  return Boolean(next && !isPunctToken(next) && MUNDANE_NUM_HEADS.has(lemmaOf(next, pieceMap)))
}

/**
 * Check whether token `idx` carries a counting lemma or non-mundane tally numeral.
 * @param {readonly UdToken[]} tokens
 * @param {number} idx
 * @param {string} lemma
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @returns {DialoguePriorHit | null}
 */
function countingTokenPrior(tokens, idx, lemma, pieceMap) {
  if (COUNTING_PRIOR_LEMMAS.has(lemma)) return { pack: 'counting', reason: `lemma:${lemma}` }
  if (lemma === 'count' && isScorekeepingCount(tokens, idx))
    return { pack: 'counting', reason: 'lemma:count' }
  const tok = tokens[idx]
  if (lemma === 'score') {
    const headIdx = tok.head - 1
    const headLemma = headIdx >= 0 ? lemmaOf(tokens[headIdx], pieceMap) : ''
    if (SCORE_HEAD_VERBS.has(headLemma)) return { pack: 'counting', reason: 'lemma:score' }
  }
  if (
    (tok.upos === 'NUM' || parseNumberText(tok.text) !== null) &&
    !isMundaneNumber(tokens, idx, pieceMap)
  ) {
    return { pack: 'counting', reason: 'num' }
  }
  return null
}

/**
 * Check legal, clerical, and counting root lemmas or tally numerals inside `spanIdxs`.
 * @param {readonly UdToken[]} tokens
 * @param {readonly number[]} spanIdxs
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {FramePacks} packs
 * @returns {DialoguePriorHit | null}
 */
function lexicalDomainPrior(tokens, spanIdxs, pieceMap, packs) {
  for (const idx of spanIdxs) {
    const lemma = lemmaOf(tokens[idx], pieceMap)
    if (packs.legal && LEGAL_PRIOR_LEMMAS.has(lemma)) {
      return { pack: 'legal', reason: `lemma:${lemma}` }
    }
    if (packs.clerical && isClericalToken(tokens, idx, pieceMap, spanIdxs)) {
      return { pack: 'clerical', reason: `lemma:${lemma}` }
    }
    const countHit = packs.counting ? countingTokenPrior(tokens, idx, lemma, pieceMap) : null
    if (countHit) return countHit
  }
  return null
}

/**
 * Whether predicate `idx` forms a prohibition UD frame (`you can't just ...`, `nobody gets to ...`).
 * @param {readonly UdToken[]} tokens
 * @param {number} idx
 * @param {readonly number[]} subjs
 * @param {readonly number[]} spanIdxs
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @returns {boolean}
 */
function isProhibitionAt(tokens, idx, subjs, spanIdxs, pieceMap) {
  const lemma = lemmaOf(tokens[idx], pieceMap)
  if (
    subjs.some((c) => wordOf(tokens[c]) === 'nobody') &&
    lemma === 'get' &&
    childrenOf(tokens, idx, 'xcomp').length > 0
  ) {
    return true
  }
  if (!subjs.some((c) => wordOf(tokens[c]) === 'you')) return false
  const hasNeg = childrenOf(tokens, idx, 'advmod').some((c) => {
    const w = wordOf(tokens[c])
    return w === 'not' || w === "n't" || w === 'never'
  })
  if (!hasNeg) return false
  const hasModal = childrenOf(tokens, idx, 'aux').some((c) =>
    NEG_MODALS.has(lemmaOf(tokens[c], pieceMap)),
  )
  if (!hasModal) return false
  return (
    PROHIBITION_CUES.has(lemma) ||
    spanIdxs.some((i) => PROHIBITION_CUES.has(lemmaOf(tokens[i], pieceMap)))
  )
}

/**
 * Whether verb `idx` forms an accusation UD frame (`you` + action verb + >=2 spatial/temporal `obl`).
 * @param {readonly UdToken[]} tokens
 * @param {number} idx
 * @param {readonly number[]} subjs
 * @param {ReadonlySet<number>} spanSet
 * @returns {boolean}
 */
function isAccusationAt(tokens, idx, subjs, spanSet) {
  if (tokens[idx].upos !== 'VERB' || !subjs.some((c) => wordOf(tokens[c]) === 'you')) return false
  const obls = childrenOf(tokens, idx, 'obl').filter(
    (o) =>
      spanSet.has(o) &&
      childrenOf(tokens, o, 'case').some((c) => ACCUSATION_PREPS.has(wordOf(tokens[c]))),
  )
  return obls.length >= 2
}

/**
 * Check accusation (`you` + action verb + spatial/temporal `obl`) and prohibition UD frames.
 * @param {readonly UdToken[]} tokens
 * @param {readonly number[]} spanIdxs
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} body
 * @param {FramePacks} packs
 * @returns {DialoguePriorHit | null}
 */
function accusationOrProhibitionPrior(tokens, spanIdxs, pieceMap, body, packs) {
  const spanSet = new Set(spanIdxs)
  const isQuestion = QUESTION_MARK.test(body)
  const checkProhibit = packs.legal || packs.quips
  for (const idx of spanIdxs) {
    const tok = tokens[idx]
    if (tok.upos !== 'VERB' && tok.upos !== 'ADJ') continue
    const subjs = childrenOf(tokens, idx, 'nsubj').filter((c) => spanSet.has(c))
    if (checkProhibit && isProhibitionAt(tokens, idx, subjs, spanIdxs, pieceMap)) {
      return { pack: packs.legal ? 'legal' : 'quips', reason: 'prohibition' }
    }
    if (packs.legal && !isQuestion && isAccusationAt(tokens, idx, subjs, spanSet)) {
      return { pack: 'legal', reason: 'accusation' }
    }
  }
  return null
}

/**
 * Whether `spanIdxs` opens with a contrastive `Not X, Y` / `Never X, Y` arc.
 * @param {readonly UdToken[]} tokens
 * @param {readonly number[]} spanIdxs
 * @param {Span} span
 * @param {string} body
 * @returns {boolean}
 */
function isContrastSpan(tokens, spanIdxs, span, body) {
  if (spanIdxs.length < 3) return false
  const firstWord = wordOf(tokens[spanIdxs[0]])
  if (firstWord !== 'not' && firstWord !== 'never') return false
  const second = tokens[spanIdxs[1]]
  if (!second || CONTRAST_HEDGE_FOLLOW.has(wordOf(second))) return false
  return CONTRAST_SEP.test(body.slice(span.start, span.end))
}

/**
 * Whether token `idx` is an evaluative meta-commentary adjective (`which is worse/hilarious`, `worst part`, `unspoken`).
 * @param {readonly UdToken[]} tokens
 * @param {number} idx
 * @param {readonly number[]} spanIdxs
 * @param {ReadonlySet<number>} spanSet
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @returns {boolean}
 */
function isCommentaryAt(tokens, idx, spanIdxs, spanSet, pieceMap) {
  const tok = tokens[idx]
  const lemma = lemmaOf(tok, pieceMap)
  if (!META_EVAL_ADJS.has(lemma)) return false
  if (lemma === 'unspoken') return true
  const hasWhich =
    childrenOf(tokens, idx, 'nsubj').some((c) => wordOf(tokens[c]) === 'which') ||
    spanIdxs.some((i) => i < idx && wordOf(tokens[i]) === 'which')
  if (hasWhich) return true
  const headIdx = tok.head - 1
  if (headIdx < 0 || !spanSet.has(headIdx)) return false
  const headLemma = lemmaOf(tokens[headIdx], pieceMap)
  return headLemma === 'part' || headLemma === 'problem'
}

/**
 * Whether token `idx` heads a multi-word comparative simile (`like ...`, `as if ...`, `as though ...`).
 * @param {readonly UdToken[]} tokens
 * @param {number} idx
 * @param {readonly number[]} spanIdxs
 * @returns {boolean}
 */
function isSimileAt(tokens, idx, spanIdxs) {
  const tok = tokens[idx]
  const base = deprelBase(tok)
  if (base !== 'obl' && base !== 'nmod' && base !== 'advcl') return false
  const markers = childrenOf(tokens, idx, 'case').concat(childrenOf(tokens, idx, 'mark'))
  const hasMarker = markers.some((c) => {
    const w = wordOf(tokens[c])
    if (w === 'like') return true
    return (w === 'though' || w === 'if') && c > 0 && wordOf(tokens[c - 1]) === 'as'
  })
  if (!hasMarker) return false
  return spanIdxs.filter((i) => tokens[i].start >= tok.start - 10).length >= 3
}

/**
 * Check contrastive `Not X, Y` arc, evaluative `which is <adj>` commentary, or melodrama simile.
 * @param {readonly UdToken[]} tokens
 * @param {readonly number[]} spanIdxs
 * @param {Span} span
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} body
 * @returns {DialoguePriorHit | null}
 */
function melodramaPrior(tokens, spanIdxs, span, pieceMap, body) {
  if (isContrastSpan(tokens, spanIdxs, span, body)) {
    return { pack: 'melodrama', reason: 'contrast' }
  }
  const spanSet = new Set(spanIdxs)
  for (const idx of spanIdxs) {
    if (isCommentaryAt(tokens, idx, spanIdxs, spanSet, pieceMap)) {
      return { pack: 'melodrama', reason: 'commentary' }
    }
    if (isSimileAt(tokens, idx, spanIdxs)) {
      return { pack: 'melodrama', reason: 'simile' }
    }
  }
  return null
}

/**
 * Check anatomical body-state cue inside a dialogue clause (e.g. narrated beat wrapped in quotes).
 * @param {readonly UdToken[]} tokens
 * @param {readonly number[]} spanIdxs
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @returns {DialoguePriorHit | null}
 */
function bodyPrior(tokens, spanIdxs, pieceMap) {
  let hasAnatomy = false
  let hasStateVerb = false
  for (const idx of spanIdxs) {
    const lemma = lemmaOf(tokens[idx], pieceMap)
    if (ANATOMY_NOUNS.has(lemma)) hasAnatomy = true
    if (BODY_STATE_VERBS.has(lemma)) hasStateVerb = true
  }
  return hasAnatomy && hasStateVerb ? { pack: 'body', reason: 'body-state' } : null
}

/**
 * Evaluate Key-2 structural/semantic prior signals for one dialogue span `[span.start, span.end]`.
 * @param {{
 *   tokens: readonly UdToken[],
 *   span: Span,
 *   pieceMap: ReadonlyMap<string, AnnotatedPiece>,
 *   body: string,
 *   packs: FramePacks,
 *   snowball?: DialogueSnowballHit | null,
 *   extraPrior?: ExtraDialoguePrior,
 * }} input
 * @returns {DialoguePriorHit | null}
 */
function dialogueClausePrior({ tokens, span, pieceMap, body, packs, snowball, extraPrior }) {
  if (snowball) {
    return {
      pack: snowball.pack,
      reason: 'snowball',
      ...(snowball.repeatFrom !== undefined ? { repeatFrom: snowball.repeatFrom } : {}),
      ...(snowball.repeatSwipes !== undefined ? { repeatSwipes: snowball.repeatSwipes } : {}),
    }
  }
  const spanIdxs = wordIndicesInSpan(tokens, span)
  if (spanIdxs.length === 0) return null
  const domain = lexicalDomainPrior(tokens, spanIdxs, pieceMap, packs)
  if (domain) return domain
  const frame = accusationOrProhibitionPrior(tokens, spanIdxs, pieceMap, body, packs)
  if (frame) return frame
  if (packs.melodrama) {
    const melo = melodramaPrior(tokens, spanIdxs, span, pieceMap, body)
    if (melo) return melo
  }
  if (packs.body) {
    const bodyHit = bodyPrior(tokens, spanIdxs, pieceMap)
    if (bodyHit) return bodyHit
  }
  if (extraPrior) return extraPrior(tokens, span)
  return null
}

export { dialogueClausePrior, dialogueThreshold, hasDialoguePriorHint }
