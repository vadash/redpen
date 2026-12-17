// @ts-strict

// Meta-commentary and antithesis-contrast UD dependency frames.
// Replaces hardcoded commentary endings and adds inline `Not X, Y`, em-dash contrast,
// and multi-negation contrast frames alongside repeat-gated verdicts.

/** @typedef {import('../core/types.js').AnnotatedPiece} AnnotatedPiece */
/** @typedef {import('../core/types.js').FrameHit} FrameHit */
/** @typedef {import('../core/types.js').Lane} Lane */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').UdToken} UdToken */

import {
  childrenOf,
  clauseSpan,
  deprelBase,
  descendantsOf,
  intactSpan,
  isPunctToken,
  lemmaOf,
  wordOf,
} from './ud-frames-core.js'

const EVAL_SUBJ = new Set(['that', 'which', 'it'])
const COMPARATIVE_EVAL = new Set([
  'louder',
  'worse',
  'quieter',
  'softer',
  'scarier',
  'sadder',
  'stranger',
  'harder',
])
const EVAL_ADJS = new Set([
  'scary',
  'worst',
  'hardest',
  'terrifying',
  'funny',
  'strange',
  'weird',
  'sad',
  'actual',
  'real',
  'whole',
  'biggest',
  'worse',
  'bad',
  'loud',
  'important',
])
const EVAL_NOUNS = new Set(['problem', 'part'])
const TAIL_EVAL_VERBS = new Set(['know', 'mean', 'hate', 'care'])
const PERSONAL_SUBJ = new Set(['she', 'he', 'they', 'we', 'i', 'you'])
const ADMIT_VERBS = new Set(['admit', 'say'])
const AMPLIFIER_WORDS = new Set(['a', 'big', 'one'])
const NEG_MARKERS = new Set(['not', 'never'])
const STRONG_NEG_LEAD = new Set(['never'])
const TERMINAL_MARK = /[.!?…*_]+$/u
const INLINE_CONTRAST_SEP = /[,;—–]/u
const NON_SPACE = /[^ \t]/u
const REALIZATION_WORDS = new Set(['realization', 'realisation'])
const TRUTH_ARRIVE_PREPS = new Set(['ahead'])

/**
 * Whether `tokens` contains a finite clause (subject or copula).
 * @param {readonly UdToken[]} tokens
 * @returns {boolean}
 */
function hasFiniteClause(tokens) {
  return tokens.some(
    (tok) => deprelBase(tok) === 'nsubj' || deprelBase(tok) === 'csubj' || tok.deprel === 'cop',
  )
}

/**
 * Build a commentary frame hit from a clause root.
 * @param {readonly UdToken[]} tokens
 * @param {number} rootIdx
 * @param {string} masked
 * @param {Sentence} sentence
 * @param {{ tier: 'first' | 'repeat', repeatKey?: string, attachSep?: boolean, narrationOnly?: boolean, stopConj?: boolean }} opts
 * @returns {FrameHit | null}
 */
function commentaryHit(tokens, rootIdx, masked, sentence, opts) {
  const span = clauseSpan(tokens, rootIdx, masked, sentence, {
    stopConj: opts.stopConj ?? false,
    attachSep: opts.attachSep ?? false,
  })
  if (!span) return null
  let { start } = span
  let safeTrim = span.attached
  if (opts.attachSep && !safeTrim && start > sentence.start && masked[start - 1] === ' ') {
    start--
    safeTrim = true
  }
  return {
    start,
    end: span.end,
    pack: 'melodrama',
    family: 'commentary',
    tier: opts.tier,
    safeTrim,
    ...(opts.repeatKey ? { repeatKey: opts.repeatKey } : {}),
    ...(opts.narrationOnly ? { narrationOnly: true } : {}),
  }
}

/**
 * High-specificity first-hit commentary sentences (`The truth kept arriving ahead of...`, `And he hated how much it mattered`, `And the worst part was she knew it`).
 * @param {readonly UdToken[]} tokens
 * @param {number} rootIdx
 * @param {string} rootLemma
 * @param {string} firstWord
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {number} start
 * @param {number} end
 * @returns {FrameHit | null}
 */
function strongStandaloneCommentary(tokens, rootIdx, rootLemma, firstWord, pieceMap, start, end) {
  if (
    (rootLemma === 'keep' || rootLemma === 'arrive') &&
    tokens.some((tok) => lemmaOf(tok, pieceMap) === 'truth') &&
    tokens.some((tok) => lemmaOf(tok, pieceMap) === 'arrive') &&
    tokens.some((tok) => TRUTH_ARRIVE_PREPS.has(wordOf(tok)))
  ) {
    return { start, end, pack: 'melodrama', family: 'commentary', tier: 'first' }
  }
  if (
    firstWord === 'and' &&
    (rootLemma === 'hate' || rootLemma === 'know') &&
    childrenOf(tokens, rootIdx, 'ccomp').length > 0 &&
    tokens.some((tok) => wordOf(tok) === 'how' && tok.start > tokens[rootIdx].end)
  ) {
    return { start, end, pack: 'melodrama', family: 'commentary', tier: 'first' }
  }
  if (
    firstWord === 'and' &&
    TAIL_EVAL_VERBS.has(rootLemma) &&
    childrenOf(tokens, rootIdx, 'nsubj').some(
      (s) =>
        lemmaOf(tokens[s], pieceMap) === 'part' &&
        childrenOf(tokens, s, 'amod').some((a) => EVAL_ADJS.has(lemmaOf(tokens[a], pieceMap))),
    )
  ) {
    return { start, end, pack: 'melodrama', family: 'commentary', tier: 'first' }
  }
  return null
}

/**
 * Copular abstract verdict sentence (`That's the scary part`, `Which was the scary part`, `And that is the part you will not admit`).
 * @param {readonly UdToken[]} tokens
 * @param {number} rootIdx
 * @param {string} rootLemma
 * @param {string} firstWord
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {number} start
 * @param {number} end
 * @returns {FrameHit | null}
 */
function copularCommentary(tokens, rootIdx, rootLemma, firstWord, pieceMap, start, end) {
  const hasCop = childrenOf(tokens, rootIdx, 'cop').length > 0
  const [subjIdx] = childrenOf(tokens, rootIdx, 'nsubj')
  const subjWord = subjIdx !== undefined ? wordOf(tokens[subjIdx]) : ''
  const isEvalPred =
    EVAL_NOUNS.has(rootLemma) || rootLemma === 'bad' || wordOf(tokens[rootIdx]) === 'worse'
  if (!hasCop || !EVAL_SUBJ.has(subjWord) || !isEvalPred) return null
  const relcl = childrenOf(tokens, rootIdx, 'acl')
  if (relcl.some((r) => childrenOf(tokens, r, 'obl').length > 0)) return null
  const hasEvalAdj = childrenOf(tokens, rootIdx, 'amod').some((a) =>
    EVAL_ADJS.has(lemmaOf(tokens[a], pieceMap)),
  )
  const hasAdmit = relcl.some((r) => ADMIT_VERBS.has(lemmaOf(tokens[r], pieceMap)))
  if (rootLemma === 'part' && !hasEvalAdj && !hasAdmit) return null
  const isStrong =
    firstWord === 'which' ||
    (firstWord === 'and' && hasAdmit) ||
    (rootLemma === 'bad' && tokens.some((tok) => wordOf(tok) === 'somehow'))
  return {
    start,
    end,
    pack: 'melodrama',
    family: 'commentary',
    tier: isStrong ? 'first' : 'repeat',
    repeatKey: 'commentary',
    ...(isStrong ? {} : { narrationOnly: true }),
  }
}

/**
 * Match standalone abstract meta-commentary sentences.
 * @param {readonly UdToken[]} tokens
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @returns {FrameHit | null}
 */
function standaloneCommentary(tokens, pieceMap) {
  const content = tokens.filter((tok) => !isPunctToken(tok))
  if (content.length < 3) return null
  const rootIdx = tokens.findIndex((tok) => tok.head === 0)
  if (rootIdx < 0) return null
  const rootLemma = lemmaOf(tokens[rootIdx], pieceMap)
  const firstWord = wordOf(content[0])
  const { start } = content[0]
  const { end } = content[content.length - 1]
  return (
    strongStandaloneCommentary(tokens, rootIdx, rootLemma, firstWord, pieceMap, start, end) ??
    copularCommentary(tokens, rootIdx, rootLemma, firstWord, pieceMap, start, end) ??
    formulaCommentary(tokens, rootIdx, rootLemma, pieceMap, start, end)
  )
}

/**
 * Match remaining repeat-gated abstract narration formulas (`The realization hits her all at once`, `Something about that feels important`, `He knows exactly what that means`, `Somehow that makes it worse`, `What she means is...`).
 * @param {readonly UdToken[]} tokens
 * @param {number} rootIdx
 * @param {string} rootLemma
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {number} start
 * @param {number} end
 * @returns {FrameHit | null}
 */
function formulaCommentary(tokens, rootIdx, rootLemma, pieceMap, start, end) {
  const hasColon = tokens.some((tok) => tok.text === ':')
  if (hasColon) return null
  if (
    rootLemma === 'hit' &&
    childrenOf(tokens, rootIdx, 'nsubj').some((s) => REALIZATION_WORDS.has(wordOf(tokens[s]))) &&
    childrenOf(tokens, rootIdx, 'advcl').length === 0
  ) {
    return {
      start,
      end,
      pack: 'melodrama',
      family: 'commentary',
      tier: 'repeat',
      repeatKey: 'commentary',
      narrationOnly: true,
    }
  }
  if (
    rootLemma === 'make' &&
    tokens.some((tok) => wordOf(tok) === 'somehow') &&
    tokens.some((tok) => wordOf(tok) === 'worse')
  ) {
    return {
      start,
      end,
      pack: 'melodrama',
      family: 'commentary',
      tier: 'repeat',
      repeatKey: 'commentary',
      narrationOnly: true,
    }
  }
  if (
    rootLemma === 'feel' &&
    tokens.some((tok) => wordOf(tok) === 'something') &&
    tokens.some((tok) => wordOf(tok) === 'important')
  ) {
    return {
      start,
      end,
      pack: 'melodrama',
      family: 'commentary',
      tier: 'repeat',
      repeatKey: 'commentary',
      narrationOnly: true,
    }
  }
  if (
    rootLemma === 'know' &&
    tokens.some((tok) => wordOf(tok) === 'exactly') &&
    childrenOf(tokens, rootIdx, 'ccomp').some((c) => lemmaOf(tokens[c], pieceMap) === 'mean')
  ) {
    return {
      start,
      end,
      pack: 'melodrama',
      family: 'commentary',
      tier: 'repeat',
      repeatKey: 'commentary',
      narrationOnly: true,
    }
  }
  const nonPunct = tokens.filter((tok) => !isPunctToken(tok))
  if (
    nonPunct.length <= 5 &&
    wordOf(nonPunct[0]) === 'what' &&
    nonPunct.some((tok) => lemmaOf(tok, pieceMap) === 'mean') &&
    ['is', 'was'].includes(wordOf(nonPunct[nonPunct.length - 1]))
  ) {
    return {
      start,
      end,
      pack: 'melodrama',
      family: 'commentary',
      tier: 'repeat',
      repeatKey: 'commentary',
      narrationOnly: true,
    }
  }
  return null
}

/**
 * Check a trailing coordinated copular/verb commentary tail (`..., and that's the problem`, `..., and she knows/means/hates it`, `..., and it's not even close`).
 * @param {readonly UdToken[]} tokens
 * @param {number} idx
 * @param {string} lemma
 * @param {string} word
 * @param {boolean} hasCop
 * @param {number | undefined} subjIdx
 * @param {string} subjWord
 * @param {string} masked
 * @param {Sentence} sentence
 * @returns {FrameHit | null}
 */
function coordinatedCommentaryTail(
  tokens,
  idx,
  lemma,
  word,
  hasCop,
  subjIdx,
  subjWord,
  masked,
  sentence,
) {
  if (!childrenOf(tokens, idx, 'cc').some((c) => wordOf(tokens[c]) === 'and')) return null
  if (hasCop && EVAL_SUBJ.has(subjWord)) {
    if (
      word === 'close' &&
      childrenOf(tokens, idx, 'advmod').some((a) => wordOf(tokens[a]) === 'not')
    ) {
      return commentaryHit(tokens, idx, masked, sentence, {
        tier: 'repeat',
        repeatKey: 'close',
        attachSep: true,
        narrationOnly: true,
      })
    }
    if (EVAL_NOUNS.has(lemma) || word === 'worse') {
      return commentaryHit(tokens, idx, masked, sentence, {
        tier: 'repeat',
        repeatKey: 'commentary',
        attachSep: true,
        narrationOnly: true,
      })
    }
  }
  if (
    !TAIL_EVAL_VERBS.has(lemma) ||
    subjIdx === undefined ||
    (!PERSONAL_SUBJ.has(subjWord) && tokens[subjIdx].upos !== 'PROPN')
  ) {
    return null
  }
  if (childrenOf(tokens, idx, 'ccomp').length > 0 || childrenOf(tokens, idx, 'advcl').length > 0)
    return null
  const objs = childrenOf(tokens, idx, 'obj')
  const validObj =
    lemma === 'care'
      ? childrenOf(tokens, idx, 'advmod').some(
          (a) => wordOf(tokens[a]) === "n't" || wordOf(tokens[a]) === 'not',
        )
      : objs.length === 1 && ['it', 'that'].includes(wordOf(tokens[objs[0]]))
  if (!validObj) return null
  return commentaryHit(tokens, idx, masked, sentence, {
    tier: 'repeat',
    repeatKey: lemma,
    attachSep: true,
    narrationOnly: true,
  })
}

/**
 * Check a trailing coordinated/subordinate evaluative clause.
 * @param {readonly UdToken[]} tokens
 * @param {number} idx
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} masked
 * @param {Sentence} sentence
 * @returns {FrameHit | null}
 */
function trailingCommentaryAt(tokens, idx, pieceMap, masked, sentence) {
  const token = tokens[idx]
  const rel = deprelBase(token)
  if (rel !== 'conj' && rel !== 'parataxis' && rel !== 'advcl' && rel !== 'acl' && rel !== 'xcomp')
    return null
  const lemma = lemmaOf(token, pieceMap)
  const word = wordOf(token)
  const hasCop = childrenOf(tokens, idx, 'cop').length > 0
  const [subjIdx] = childrenOf(tokens, idx, 'nsubj')
  const subjWord = subjIdx !== undefined ? wordOf(tokens[subjIdx]) : ''

  if (hasCop && EVAL_SUBJ.has(subjWord) && COMPARATIVE_EVAL.has(word)) {
    const somehow = tokens.some((tok) => tok.head === idx + 1 && wordOf(tok) === 'somehow')
    const than = [...descendantsOf(tokens, idx)].some((child) => wordOf(tokens[child]) === 'than')
    if (somehow || than) {
      return commentaryHit(tokens, idx, masked, sentence, { tier: 'first', attachSep: true })
    }
  }
  if (rel === 'conj' || rel === 'parataxis') {
    const conj = coordinatedCommentaryTail(
      tokens,
      idx,
      lemma,
      word,
      hasCop,
      subjIdx,
      subjWord,
      masked,
      sentence,
    )
    if (conj) return conj
  }
  if (
    rel === 'advcl' &&
    lemma === 'cost' &&
    childrenOf(tokens, idx, 'mark').some((m) => wordOf(tokens[m]) === 'like') &&
    childrenOf(tokens, idx, 'obj').some((o) => wordOf(tokens[o]) === 'something')
  ) {
    return commentaryHit(tokens, idx, masked, sentence, {
      tier: 'repeat',
      repeatKey: 'cost',
      attachSep: true,
      narrationOnly: true,
    })
  }
  if (
    rel === 'advcl' &&
    word === 'should' &&
    token.head > 0 &&
    wordOf(tokens[token.head - 1]) === 'more' &&
    childrenOf(tokens, idx, 'mark').some((m) => wordOf(tokens[m]) === 'than')
  ) {
    return commentaryHit(tokens, token.head - 1, masked, sentence, {
      tier: 'repeat',
      repeatKey: 'degree',
      attachSep: true,
      narrationOnly: true,
    })
  }
  return null
}

/**
 * Inline verbless antithesis contrast (`Not anger, relief.`, em-dash `Not fear` / `recognition.`, `Not a smirk, a grin.`).
 * @param {readonly UdToken[]} tokens
 * @param {string} masked
 * @returns {FrameHit | null}
 */
function inlineContrast(tokens, masked) {
  const content = tokens.filter((tok) => !isPunctToken(tok))
  if (content.length < 3 || content.length > 14) return null
  if (!NEG_MARKERS.has(wordOf(content[0]))) return null
  const rootIdx = tokens.findIndex((tok) => tok.head === 0)
  if (rootIdx < 0) return null
  const root = tokens[rootIdx]
  if (root.upos === 'PROPN' || root.upos === 'PUNCT') return null
  const negChild = childrenOf(tokens, rootIdx, 'advmod').some((c) =>
    NEG_MARKERS.has(wordOf(tokens[c])),
  )
  if (!negChild) return null
  if (
    childrenOf(tokens, rootIdx, 'nsubj').length > 0 ||
    childrenOf(tokens, rootIdx, 'cop').length > 0
  ) {
    return null
  }
  const partnerIdx = childrenOf(tokens, rootIdx).find((c) => {
    const rel = deprelBase(tokens[c])
    if (rel !== 'conj' && rel !== 'parataxis') return false
    if (tokens[c].upos !== root.upos) return false
    if (childrenOf(tokens, c, 'nsubj').length > 0 || childrenOf(tokens, c, 'cop').length > 0)
      return false
    return INLINE_CONTRAST_SEP.test(masked.slice(root.end, tokens[c].start))
  })
  if (partnerIdx === undefined) return null
  let { end } = tokens[partnerIdx]
  for (let i = partnerIdx + 1; i < tokens.length; i++) {
    if (isPunctToken(tokens[i])) continue
    if (tokens[i].head === partnerIdx + 1) end = Math.max(end, tokens[i].end)
    else break
  }
  return {
    start: content[0].start,
    end,
    pack: 'melodrama',
    family: 'contrast',
    tier: 'first',
  }
}

/**
 * Meta-commentary and inline contrast frames for one sentence's UD parse.
 * @param {readonly UdToken[]} tokens
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} masked
 * @param {Sentence} sentence
 * @returns {FrameHit[]}
 */
function commentaryFrames(tokens, pieceMap, masked, sentence) {
  /** @type {FrameHit[]} */
  const hits = []
  const inline = inlineContrast(tokens, masked)
  const solo = standaloneCommentary(tokens, pieceMap)
  if (inline) {
    hits.push(inline)
    return hits
  }
  if (solo) {
    hits.push(solo)
    return hits
  }
  for (let i = 0; i < tokens.length; i++) {
    if (isPunctToken(tokens[i])) continue
    const tail = trailingCommentaryAt(tokens, i, pieceMap, masked, sentence)
    if (tail) hits.push(tail)
  }
  return hits
}

/**
 * Check a `Not X. Not Y. [Z.]` verbless chain starting at `at`.
 * @param {Sentence[]} allSentences
 * @param {readonly (UdToken[] | undefined)[]} udBySentence
 * @param {string} masked
 * @param {Lane | undefined} lane
 * @param {number} at
 * @returns {{ hit: FrameHit, nextAt: number } | null}
 */
function doubleNotChainAt(allSentences, udBySentence, masked, lane, at) {
  const first = allSentences[at]
  const second = allSentences[at + 1]
  const third = allSentences[at + 2]
  const thirdToks = udBySentence[at + 2]
  const hasThird =
    third !== undefined &&
    thirdToks !== undefined &&
    !NON_SPACE.test(masked.slice(second.end, third.start)) &&
    !hasFiniteClause(thirdToks)
  const lastAt = hasThird ? at + 2 : at + 1
  const tail = allSentences[lastAt]
  const end = tail.start + masked.slice(tail.start, tail.end).replace(TERMINAL_MARK, '').length
  if (!intactSpan(masked, first.start, end, lane)) return null
  return {
    hit: { start: first.start, end, pack: 'melodrama', family: 'contrast', tier: 'first' },
    nextAt: lastAt,
  }
}

/**
 * Check `Which is a problem. A big one.` amplifier after a commentary hit.
 * @param {Sentence} first
 * @param {Sentence} second
 * @param {readonly UdToken[]} secondContent
 * @param {FrameHit[]} existing
 * @param {number} at
 * @returns {{ hit: FrameHit, nextAt: number } | null}
 */
function amplifierAt(first, second, secondContent, existing, at) {
  if (secondContent.length !== 3 || !secondContent.every((t) => AMPLIFIER_WORDS.has(wordOf(t))))
    return null
  const prev = existing.find(
    (h) => h.family === 'commentary' && h.start >= first.start && h.end <= first.end,
  )
  if (!prev) return null
  prev.cluster = true
  return {
    hit: {
      start: second.start,
      end: secondContent[2].end,
      pack: 'melodrama',
      family: 'commentary',
      tier: 'repeat',
      repeatKey: 'commentary',
      cluster: true,
      narrationOnly: true,
    },
    nextAt: at,
  }
}

/**
 * Check one adjacent sentence pair for `Never X. Y.`, `Not X. Not Y. Z.`, or commentary + `A big one.` amplifier.
 * @param {Sentence[]} allSentences
 * @param {readonly (UdToken[] | undefined)[]} udBySentence
 * @param {string} masked
 * @param {Lane | undefined} lane
 * @param {FrameHit[]} existing
 * @param {number} at
 * @returns {{ hit: FrameHit, nextAt: number } | null}
 */
function multiSentencePairAt(allSentences, udBySentence, masked, lane, existing, at) {
  const first = allSentences[at]
  const second = allSentences[at + 1]
  if (NON_SPACE.test(masked.slice(first.end, second.start))) return null
  const firstToks = udBySentence[at]
  const secondToks = udBySentence[at + 1]
  if (!firstToks?.length || !secondToks?.length) return null
  const firstContent = firstToks.filter((t) => !isPunctToken(t))
  const secondContent = secondToks.filter((t) => !isPunctToken(t))
  if (firstContent.length < 2 || secondContent.length === 0) return null
  const firstLead = wordOf(firstContent[0])
  const secondLead = wordOf(secondContent[0])
  const bothVerbless = !hasFiniteClause(firstToks) && !hasFiniteClause(secondToks)

  if (
    bothVerbless &&
    STRONG_NEG_LEAD.has(firstLead) &&
    !NEG_MARKERS.has(secondLead) &&
    intactSpan(masked, first.start, second.end, lane)
  ) {
    const end =
      second.start + masked.slice(second.start, second.end).replace(TERMINAL_MARK, '').length
    return {
      hit: { start: first.start, end, pack: 'melodrama', family: 'contrast', tier: 'first' },
      nextAt: at + 1,
    }
  }
  if (bothVerbless && firstLead === 'not' && secondLead === 'not') {
    return doubleNotChainAt(allSentences, udBySentence, masked, lane, at)
  }
  return amplifierAt(first, second, secondContent, existing, at)
}

/**
 * Multi-sentence `Never X. Y.` and `Not X. Not Y. Z.` verbless antithesis chains, plus adjacent commentary amplifier (`Which is a problem. A big one.`).
 * @param {Sentence[]} allSentences
 * @param {readonly (UdToken[] | undefined)[]} udBySentence
 * @param {string} masked
 * @param {Lane | undefined} lane
 * @param {FrameHit[]} existing
 * @returns {FrameHit[]}
 */
function multiSentenceCommentaryAndContrast(allSentences, udBySentence, masked, lane, existing) {
  /** @type {FrameHit[]} */
  const extra = []
  for (let at = 0; at + 1 < allSentences.length; at++) {
    const found = multiSentencePairAt(allSentences, udBySentence, masked, lane, existing, at)
    if (!found) continue
    extra.push(found.hit)
    at = found.nextAt
  }
  return extra
}

export { commentaryFrames, multiSentenceCommentaryAndContrast }
