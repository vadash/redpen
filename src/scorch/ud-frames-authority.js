// @ts-strict

// UD dependency frames for mock-authority rule-making, legal verdicts, and prohibitions.

/** @typedef {import('../core/types.js').AnnotatedPiece} AnnotatedPiece */
/** @typedef {import('../core/types.js').FrameHit} FrameHit */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').UdToken} UdToken */

import {
  childrenOf,
  clauseSpan,
  deprelBase,
  isPunctToken,
  lemmaOf,
  wordOf,
} from './ud-frames-core.js'

const VERDICT_SUBJ = new Set(['that', 'this', 'it', 'we', 'you', 'there'])
const AUTHORITY_VERBS = new Set([
  'make',
  'invent',
  'fabricate',
  'write',
  'create',
  'decide',
  'enforce',
  'witness',
  'follow',
  'break',
  'add',
  'declare',
  'decree',
  'issue',
  'report',
  'observe',
  'set',
  'amend',
  'change',
  'rewrite',
  'establish',
  'invented',
  'decreed',
])
const AUTHORITY_NOUNS = new Set([
  'rule',
  'ruling',
  'law',
  'policy',
  'canon',
  'statute',
  'protocol',
  'format',
  'order',
  'decree',
  'precedent',
  'ordinance',
  'bylaw',
  'term',
])
const AUTHORITY_VERDICT_PREDS = new Set([
  'rule',
  'ruling',
  'law',
  'policy',
  'canon',
  'statute',
  'protocol',
  'format',
  'ordinance',
  'precedent',
  'illegal',
  'unlawful',
  'binding',
  'void',
  'official',
  'arithmetic',
  'math',
  'calculus',
  'settled',
  'dismissed',
  'overruled',
  'sustained',
  'guilty',
  'innocent',
  'forbidden',
  'prohibited',
  'live',
  'closed',
])
const STRONG_VERDICT_PREDS = new Set([
  'illegal',
  'unlawful',
  'binding',
  'arithmetic',
  'math',
  'guilty',
  'overruled',
  'sustained',
])
const VERDICT_EXTRA_SUBJ = new Set(['one', 'precedent', 'verdict', 'ruling'])
const RULE_FOLLOW_VERBS = new Set([
  'decide',
  'say',
  'make',
  'invent',
  'fabricate',
  'write',
  'enforce',
  'witness',
  'follow',
  'report',
  'observe',
  'decree',
  'declare',
  'live',
])
const FORMAT_PARTNERS = new Set(['lock', 'locked', 'binding', 'canon', 'rule', 'law'])
const FOLLOWER_VERBS = new Set([
  'decide',
  'say',
  'witness',
  'enforce',
  'follow',
  'report',
  'observe',
  'lock',
  'locked',
  'make',
  'invent',
  'write',
  'create',
  'fabricate',
])
const LEGAL_ADV = new Set(['legally'])
const PROHIBITION_ADVS = new Set(['just', 'simply'])
const PROHIBITION_SUBJ = new Set(['you', 'he', 'she', 'they', 'we', 'i', 'nobody', 'no'])
const MODAL_NEG = new Set(['can', 'ca', 'could', 'do', 'did', 'does', 'will', 'wo', 'would'])
const BE_AUX = new Set(['are', 'is', 'was', 'were', "'re"])
const NEG_WORDS = new Set(['not', "n't", 'never', 'no', 'nobody'])
const POSS_WORDS = new Set(['my', 'your', 'his', 'her', 'their', 'our'])
const COND_MARKS = new Set(['if', 'unless', 'when'])
const LITERAL_PLACE_PREP = new Set(['in', 'from', 'at'])
const INSTRUCTION_GUARD =
  /\b(?:if|unless|when|before|after|must|have to|need to|ask me|call me|don['‘’]t (?:touch|film|record|share|post))\b/iu
const BARE_DONT_MAKE_RULES = /^i (?:don['‘’]t|do not) make the rules$/iu
const LITERAL_GEO_GUARD = /\b(?:in|under|of) [A-Z][a-z]+/u

const BECOME_VERBS = new Set(['become', 'be'])
const ONE_QUANTIFIER = new Set(['one', 'single'])

/**
 * Whether `idx` has a negation child (`not`, `n't`, `never`).
 * @param {readonly UdToken[]} tokens
 * @param {number} idx
 * @returns {boolean}
 */
function isNegated(tokens, idx) {
  return childrenOf(tokens, idx).some((c) => NEG_WORDS.has(wordOf(tokens[c])))
}

/**
 * Whether `headIdx` has a `case` child in `preps`.
 * @param {readonly UdToken[]} tokens
 * @param {number} headIdx
 * @param {ReadonlySet<string>} preps
 * @returns {boolean}
 */
function hasCase(tokens, headIdx, preps) {
  return childrenOf(tokens, headIdx, 'case').some((c) => preps.has(wordOf(tokens[c])))
}

/**
 * Build a clause-scoped hit for authority, prohibition, or bookkeeping families.
 * @param {readonly UdToken[]} tokens
 * @param {number} rootIdx
 * @param {string} masked
 * @param {Sentence} sentence
 * @param {string} pack
 * @param {string} family
 * @param {boolean} stopConj
 * @returns {FrameHit | null}
 */
function buildHit(tokens, rootIdx, masked, sentence, pack, family, stopConj) {
  const span = clauseSpan(tokens, rootIdx, masked, sentence, {
    stopConj,
    attachSep: rootIdx > 0 && tokens[rootIdx].head !== 0,
  })
  if (!span) return null
  return {
    start: span.start,
    end: span.end,
    pack,
    family,
    tier: 'first',
    safeTrim: span.attached,
  }
}

/**
 * Prohibition frame (`You can't just...`, `You don't get to...`, `You are not allowed to...`, `Nobody gets to...`).
 * @param {readonly UdToken[]} tokens
 * @param {number} idx
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} masked
 * @param {Sentence} sentence
 * @returns {FrameHit | null}
 */
function prohibitionHit(tokens, idx, pieceMap, masked, sentence, legal) {
  const token = tokens[idx]
  const lemma = lemmaOf(token, pieceMap)
  const word = wordOf(token)
  const [subjIdx] = childrenOf(tokens, idx, 'nsubj')
  const subjWord = subjIdx !== undefined ? wordOf(tokens[subjIdx]) : ''
  if (!PROHIBITION_SUBJ.has(subjWord)) return null
  const auxWords = childrenOf(tokens, idx, 'aux').map((c) => wordOf(tokens[c]))
  const advWords = childrenOf(tokens, idx, 'advmod').map((c) => wordOf(tokens[c]))
  const negated = isNegated(tokens, idx)
  const hasModal = auxWords.some((w) => MODAL_NEG.has(w))

  if (
    hasModal &&
    negated &&
    (PROHIBITION_ADVS.has(word) || advWords.some((w) => PROHIBITION_ADVS.has(w)))
  ) {
    return buildHit(tokens, idx, masked, sentence, 'quips', 'ud-prohibition', false)
  }
  if (lemma === 'get') {
    if (!legal) return null
    const hasTo = childrenOf(tokens, idx, 'xcomp').some((x) =>
      childrenOf(tokens, x, 'mark').some((m) => wordOf(tokens[m]) === 'to'),
    )
    if (hasTo && ((negated && hasModal) || subjWord === 'nobody' || subjWord === 'no')) {
      return buildHit(tokens, idx, masked, sentence, 'quips', 'ud-prohibition', false)
    }
  }
  if (
    legal &&
    lemma === 'allow' &&
    negated &&
    childrenOf(tokens, idx, 'xcomp').length > 0 &&
    auxWords.some((w) => BE_AUX.has(w))
  ) {
    return buildHit(tokens, idx, masked, sentence, 'quips', 'ud-prohibition', false)
  }
  return null
}

/**
 * Predicate-argument rule-making frame (`make/invent/enforce/witness/add/decree + rule/law/policy/canon/statute/format`).
 * @param {readonly UdToken[]} tokens
 * @param {number} idx
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} masked
 * @param {Sentence} sentence
 * @returns {FrameHit | null}
 */
function ruleMakingHit(tokens, idx, pieceMap, masked, sentence) {
  const lemma = lemmaOf(tokens[idx], pieceMap)
  if (!AUTHORITY_VERBS.has(lemma)) return null
  const args = [
    ...childrenOf(tokens, idx, 'obj'),
    ...childrenOf(tokens, idx, 'nsubj'),
    ...childrenOf(tokens, idx, 'obl'),
    ...childrenOf(tokens, idx, 'xcomp'),
  ]
  const hasArg = args.some(
    (a) =>
      AUTHORITY_NOUNS.has(lemmaOf(tokens[a], pieceMap)) ||
      childrenOf(tokens, a, 'compound').some((c) =>
        AUTHORITY_NOUNS.has(lemmaOf(tokens[c], pieceMap)),
      ),
  )
  const hasProhibitionList =
    lemma === 'add' &&
    args.some((a) => {
      const argLemma = lemmaOf(tokens[a], pieceMap)
      if (argLemma !== 'list' && argLemma !== 'thing') return false
      return tokens.some(
        (other, j) =>
          (lemmaOf(other, pieceMap) === 'allow' || lemmaOf(other, pieceMap) === 'permit') &&
          isNegated(tokens, j),
      )
    })
  if (!hasArg && !hasProhibitionList) return null
  const hit = buildHit(tokens, idx, masked, sentence, 'legal', 'ud-authority', true)
  if (!hit) return null
  const text = masked.slice(hit.start, hit.end)
  if (INSTRUCTION_GUARD.test(text)) return null
  if (BARE_DONT_MAKE_RULES.test(text.trim())) {
    const paired = tokens.some((other, j) => {
      if (j === idx) return false
      const rel = deprelBase(other)
      const isPredicate =
        other.upos === 'VERB' ||
        other.upos === 'ADJ' ||
        rel === 'parataxis' ||
        rel === 'conj' ||
        rel === 'ccomp' ||
        rel === 'advcl'
      if (!isPredicate) return false
      const otherLemma = lemmaOf(other, pieceMap)
      return RULE_FOLLOW_VERBS.has(otherLemma) || AUTHORITY_VERDICT_PREDS.has(otherLemma)
    })
    if (!paired) return null
  }
  return hit
}

/**
 * Whether token `idx` is existential `there + be + authority_noun`.
 * @param {readonly UdToken[]} tokens
 * @param {number} idx
 * @param {string} lemma
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @returns {boolean}
 */
function isExistentialAuthority(tokens, idx, lemma, pieceMap) {
  return (
    tokens[idx].upos === 'VERB' &&
    lemma === 'be' &&
    childrenOf(tokens, idx, 'expl').some((e) => wordOf(tokens[e]) === 'there') &&
    childrenOf(tokens, idx, 'nsubj').some((s) => AUTHORITY_NOUNS.has(lemmaOf(tokens[s], pieceMap)))
  )
}

/**
 * Root token to build one verdict hit around, hoisting `which means ...` ccomp to its matrix clause.
 * @param {readonly UdToken[]} tokens
 * @param {number} idx
 * @param {boolean} isBecome
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @returns {number}
 */
function verdictRootIdx(tokens, idx, isBecome, pieceMap) {
  const rootIdx = isBecome ? tokens[idx].head - 1 : idx
  if (deprelBase(tokens[rootIdx]) !== 'ccomp' || tokens[rootIdx].head <= 0) return rootIdx
  const matrixIdx = tokens[rootIdx].head - 1
  if (lemmaOf(tokens[matrixIdx], pieceMap) !== 'mean') return rootIdx
  const whichSubject = childrenOf(tokens, matrixIdx, 'nsubj').some(
    (s) => wordOf(tokens[s]) === 'which',
  )
  return whichSubject ? matrixIdx : rootIdx
}

/**
 * Whether the verdict predicate carries a permitted subject or strong verdict lemma.
 * @param {readonly UdToken[]} tokens
 * @param {number} idx
 * @param {string} lemma
 * @returns {boolean}
 */
function verdictSubjectAllowed(tokens, idx, lemma) {
  const [subjIdx] = childrenOf(tokens, idx, 'nsubj')
  if (subjIdx === undefined) return true
  const subjWord = wordOf(tokens[subjIdx])
  if (VERDICT_SUBJ.has(subjWord) || VERDICT_EXTRA_SUBJ.has(subjWord)) return true
  if (STRONG_VERDICT_PREDS.has(lemma)) return true
  return (
    lemma === 'void' &&
    childrenOf(tokens, idx, 'advmod').some((a) => LEGAL_ADV.has(wordOf(tokens[a])))
  )
}

/**
 * Copular, existential, or resultative authority verdict (`That is a new rule`, `There are rules`, `That is illegal`, `It is basic arithmetic`).
 * @param {readonly UdToken[]} tokens
 * @param {number} idx
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} masked
 * @param {Sentence} sentence
 * @param {string} sentenceText
 * @returns {FrameHit | null}
 */
function verdictAuthorityHit(tokens, idx, pieceMap, masked, sentence, sentenceText) {
  const token = tokens[idx]
  const lemma = lemmaOf(token, pieceMap)
  if (isExistentialAuthority(tokens, idx, lemma, pieceMap)) {
    return INSTRUCTION_GUARD.test(sentenceText)
      ? null
      : buildHit(tokens, idx, masked, sentence, 'legal', 'ud-authority', true)
  }
  if (!AUTHORITY_VERDICT_PREDS.has(lemma)) return null
  const hasCop = childrenOf(tokens, idx, 'cop').length > 0
  const isBecome =
    token.head > 0 &&
    deprelBase(token) === 'xcomp' &&
    BECOME_VERBS.has(lemmaOf(tokens[token.head - 1], pieceMap))
  if (!hasCop && !isBecome) return null
  const rootIdx = verdictRootIdx(tokens, idx, isBecome, pieceMap)
  const hit = buildHit(tokens, rootIdx, masked, sentence, 'legal', 'ud-authority', true)
  if (!hit) return null
  const clauseText = masked.slice(hit.start, hit.end)
  const sentRootIdx = tokens.findIndex((tok) => tok.head === 0)
  const rootSpan =
    sentRootIdx >= 0 && sentRootIdx !== rootIdx
      ? clauseSpan(tokens, sentRootIdx, masked, sentence, { stopConj: true, attachSep: false })
      : null
  const rootClauseText = rootSpan ? masked.slice(rootSpan.start, rootSpan.end) : ''
  if (
    verdictGuarded(tokens, idx, rootIdx, lemma, pieceMap, clauseText) ||
    (rootClauseText && INSTRUCTION_GUARD.test(rootClauseText))
  ) {
    return null
  }
  return verdictSubjectAllowed(tokens, idx, lemma) ? hit : null
}

/**
 * Guard literal geography, negated/possessive canon, conditionals, and standalone format/official clauses.
 * @param {readonly UdToken[]} tokens
 * @param {number} predIdx
 * @param {number} rootIdx
 * @param {string} lemma
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} sentenceText
 * @returns {boolean}
 */
function verdictGuarded(tokens, predIdx, rootIdx, lemma, pieceMap, sentenceText) {
  if (LITERAL_GEO_GUARD.test(sentenceText) || INSTRUCTION_GUARD.test(sentenceText)) return true
  if (
    childrenOf(tokens, predIdx, 'nmod').some(
      (m) => tokens[m].upos === 'PROPN' && hasCase(tokens, m, LITERAL_PLACE_PREP),
    )
  ) {
    return true
  }
  if (
    lemma === 'canon' &&
    childrenOf(tokens, predIdx).some((c) => {
      const w = wordOf(tokens[c])
      return NEG_WORDS.has(w) || POSS_WORDS.has(w)
    })
  ) {
    return true
  }
  if (
    (lemma === 'rule' || lemma === 'law') &&
    childrenOf(tokens, predIdx).some(
      (c) => deprelBase(tokens[c]) === 'nummod' && ONE_QUANTIFIER.has(wordOf(tokens[c])),
    )
  ) {
    return true
  }
  if (
    childrenOf(tokens, rootIdx, 'advcl').some((c) =>
      childrenOf(tokens, c, 'mark').some((m) => COND_MARKS.has(wordOf(tokens[m]))),
    )
  ) {
    return true
  }
  if (lemma === 'format' || lemma === 'official') {
    const paired = tokens.some(
      (other, j) =>
        j !== predIdx &&
        (RULE_FOLLOW_VERBS.has(lemmaOf(other, pieceMap)) ||
          FORMAT_PARTNERS.has(lemmaOf(other, pieceMap))),
    )
    if (!paired) return true
  }
  return false
}

/**
 * Match secondary rhetorical follower clauses (`I just decided`, `I just witness them`, `locked`) inside a sentence that already has a legal authority hit.
 * @param {readonly UdToken[]} tokens
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} masked
 * @param {Sentence} sentence
 * @param {FrameHit[]} existing
 * @returns {FrameHit[]}
 */
function authorityFollowers(tokens, pieceMap, masked, sentence, existing) {
  if (!existing.some((h) => h.family === 'ud-authority')) return []
  /** @type {FrameHit[]} */
  const extra = []
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]
    if (isPunctToken(token) || token.head === 0) continue
    const rel = deprelBase(token)
    if (rel !== 'parataxis' && rel !== 'conj') continue
    const lemma = lemmaOf(token, pieceMap)
    if (!FOLLOWER_VERBS.has(lemma) && !FOLLOWER_VERBS.has(wordOf(token))) continue
    const hit = buildHit(tokens, i, masked, sentence, 'legal', 'ud-authority', true)
    if (hit && !INSTRUCTION_GUARD.test(masked.slice(hit.start, hit.end))) extra.push(hit)
  }
  return extra
}

/**
 * Authority-family hits attached to one token.
 * @param {readonly UdToken[]} tokens
 * @param {number} idx
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} masked
 * @param {Sentence} sentence
 * @param {string} sentenceText
 * @param {{ legal: boolean, quips: boolean }} enabled
 * @returns {FrameHit[]}
 */
function authorityHitsAt(tokens, idx, pieceMap, masked, sentence, sentenceText, enabled) {
  /** @type {FrameHit[]} */
  const found = []
  if (enabled.legal || enabled.quips) {
    const proh = prohibitionHit(tokens, idx, pieceMap, masked, sentence, enabled.legal)
    if (proh) found.push(proh)
  }
  if (!enabled.legal) return found
  const rule = ruleMakingHit(tokens, idx, pieceMap, masked, sentence)
  if (rule) found.push(rule)
  const verdict = verdictAuthorityHit(tokens, idx, pieceMap, masked, sentence, sentenceText)
  if (verdict) found.push(verdict)
  return found
}

/**
 * Add follower clauses and mark all authority hits non-safe-trim when a root authority hit exists.
 * @param {readonly UdToken[]} tokens
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} masked
 * @param {Sentence} sentence
 * @param {FrameHit[]} hits
 */
function finishAuthorityHits(tokens, pieceMap, masked, sentence, hits) {
  hits.push(...authorityFollowers(tokens, pieceMap, masked, sentence, hits))
  if (!hits.some((h) => h.family === 'ud-authority' && !h.safeTrim)) return
  for (const hit of hits) {
    if (hit.family === 'ud-authority') hit.safeTrim = false
  }
}

/**
 * Rule-making, mock-authority verdict, and prohibition frames over one sentence's UD tokens.
 * @param {readonly UdToken[]} tokens
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} masked
 * @param {Sentence} sentence
 * @param {{ legal: boolean, quips: boolean }} enabled
 * @returns {FrameHit[]}
 */
function authorityFrames(tokens, pieceMap, masked, sentence, enabled) {
  /** @type {FrameHit[]} */
  const hits = []
  const sentenceText = masked.slice(sentence.start, sentence.end)
  for (let i = 0; i < tokens.length; i++) {
    if (isPunctToken(tokens[i])) continue
    hits.push(...authorityHitsAt(tokens, i, pieceMap, masked, sentence, sentenceText, enabled))
  }
  if (enabled.legal) finishAuthorityHits(tokens, pieceMap, masked, sentence, hits)
  return hits
}

export { authorityFrames }
