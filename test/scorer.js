import assert from 'node:assert/strict'
import { DEFAULTS, redpen } from '../src/cut/cut.js'
import { pieces } from '../src/core/text.js'
import { analyzeSentences } from '../src/scorch/pos.js'
import { splitWords } from '../src/scorch/ud.js'
import { isNegative, isNoun, uposOf } from '../src/scorch/pos-tags.js'

// Deterministic offline fake UD trees for tests. One projective tree per
// sentence: wink tags pick each clause head (copula predicate, else first
// finite verb, else first verb), noun-phrase runs hang their modifiers off
// the run head, and remaining words attach to the clause verb in order.
// Contraction fragments (`'s`, `'ve`, `n't` pieces) read as cop/aux tokens.
// Arc-label bases mirror Electra (`case` -> noun, `obl` -> verb,
// `compound:prt`); attachment points can still differ.
// Probe `loadScorer(...).udParse` for shapes this fake never emits.

const SUBORDINATORS = new Set([
  'until',
  'while',
  'as',
  'when',
  'whenever',
  'before',
  'after',
  'because',
  'since',
  'if',
  'unless',
  'although',
  'though',
  'once',
])
const COORDINATORS = new Set(['and', 'but', 'or', 'nor', 'so', 'yet'])
const CLAUSE_PUNCT = new Set([',', ';', ':', '—', '–', '…'])
const COP_FRAGMENTS = new Set(['s', 'm', 're'])
const AUX_FRAGMENTS = new Set(['ve', 'll', 'd', 'nt', 't'])

/** @typedef {import('../src/core/types.js').AnnotatedPiece} ScorerPiece */
const COPULA_FORMS = new Set(['is', 'are', 'was', 'were', 'be', 'been', 'being', 'am'])

/**
 * @param {ScorerPiece} piece
 * @returns {string}
 */
function wordOf(piece) {
  return piece.text.toLowerCase()
}

/**
 * Untyped base of a typed lemma (`V:go` -> `go`); '' when none.
 * @param {ScorerPiece} piece
 * @returns {string}
 */
function baseOf(piece) {
  const at = piece.lemma.indexOf(':')
  return at >= 0 ? piece.lemma.slice(at + 1) : piece.lemma
}

/**
 * @param {ScorerPiece} piece
 * @returns {boolean}
 */
function ingForm(piece) {
  const word = wordOf(piece)
  return word.length > 3 && word.endsWith('ing')
}

/**
 * @param {ScorerPiece} piece
 * @returns {boolean}
 */
function isGerund(piece) {
  const pos = uposOf(piece)
  if (pos === 'NOUN') return ingForm(piece)
  if (pos !== 'VERB' && pos !== 'AUX') return false
  return ingForm(piece) && baseOf(piece) !== wordOf(piece)
}

/**
 * Previous piece that can govern an infinitive reading, scanning back
 * over adverbs and negated particles within a three-piece window.
 * @param {ScorerPiece[]} wordPieces
 * @param {number} at
 * @returns {ScorerPiece | null}
 */
function governingAt(wordPieces, at) {
  for (let k = at - 1; k >= 0 && at - k <= 3; k--) {
    const piece = wordPieces[k]
    if (!piece) continue
    const pos = uposOf(piece)
    if (pos === 'ADV') continue
    if (pos === 'PART' && isNegative(piece)) continue
    return piece
  }
  return null
}

/**
 * Whether the piece at `at` is an infinitive: a base-form verb governed
 * by `to`, a modal auxiliary, or a negated auxiliary.
 * @param {ScorerPiece[]} wordPieces
 * @param {number} at
 * @returns {boolean}
 */
function isInfinitive(wordPieces, at) {
  const piece = wordPieces[at]
  if (!piece) return false
  if (uposOf(piece) !== 'VERB') return false
  const base = baseOf(piece)
  if (base && base !== wordOf(piece)) return false
  const governing = governingAt(wordPieces, at)
  if (!governing) return false
  return wordOf(governing) === 'to' || uposOf(governing) === 'AUX'
}

/**
 * @param {string} text
 * @returns {Promise<import('../src/core/types.js').UdToken[]>}
 */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one projective pass over clause segments; splitting it scatters segment state
async function fakeUdTokens(text) {
  const all = pieces(text)
  if (all.length === 0) return []
  const { pieces: tagged } = await analyzeSentences(text, [{ start: 0, end: text.length }], {
    structural: false,
  })
  /** @type {Array<{ at: number, text: string, start: number, end: number, word: boolean, upos: string, piece: (typeof tagged)[number], wordAt: number, frag: string }>} */
  const tokens = []
  let cursor = 0
  // splitWords is the production tokenizer: keep underscores and apostrophe
  // fragments in one token where Electra does.
  for (const word of splitWords(text)) {
    /** @type {number[]} */
    const members = []
    while (cursor < all.length && all[cursor].start < word.end) {
      if (all[cursor].end > word.start) members.push(cursor)
      cursor++
    }
    const pieceAt = members.find((index) => all[index].word) ?? members[0] ?? 0
    const tagPiece = tagged[pieceAt] ?? all[pieceAt]
    const lower = word.text.toLowerCase()
    let frag = ''
    if (word.text.startsWith("'") || word.text.startsWith('’')) {
      const suffix = lower.slice(1)
      if (COP_FRAGMENTS.has(suffix)) frag = 'cop'
      else if (AUX_FRAGMENTS.has(suffix)) frag = 'aux'
    }
    tokens.push({
      at: tokens.length,
      text: word.text,
      start: word.start,
      end: word.end,
      word: members.some((index) => all[index].word),
      upos: frag ? 'AUX' : uposOf(/** @type {any} */ (tagPiece)),
      piece: /** @type {any} */ (tagPiece),
      wordAt: -1,
      frag,
    })
  }
  const wordPieces = tokens
    .filter((token) => token.word)
    .map((token) => ({ ...token.piece, text: token.text, start: token.start, end: token.end }))
  let wordAt = -1
  for (const token of tokens) if (token.word) token.wordAt = wordAt++
  const words = tokens.filter((token) => token.word)
  /** @type {Map<number, number>} token index -> head token index (1-based output later) */
  const headOf = new Map()
  /** @type {Map<number, string>} */
  const relOf = new Map()
  /**
   * @param {number} at
   * @param {number} head
   * @param {string} rel
   */
  const attach = (at, head, rel) => {
    headOf.set(at, head)
    relOf.set(at, rel)
  }
  const isCop = (/** @type {(typeof tokens)[number]} */ token) =>
    token.frag === 'cop' || (token.upos === 'AUX' && COPULA_FORMS.has(token.text.toLowerCase()))
  const POSSESSIVES = new Set(['my', 'your', 'his', 'her', 'its', 'our', 'their'])
  const isPossessiveTok = (/** @type {(typeof tokens)[number]} */ token) =>
    token.upos === 'PRON' && POSSESSIVES.has(token.text.toLowerCase())
  const isVerbTok = (/** @type {(typeof tokens)[number]} */ token) =>
    token.upos === 'VERB' ||
    (token.upos === 'NOUN' && token.text.length > 3 && token.text.toLowerCase().endsWith('ing'))
  const isFiniteTok = (/** @type {(typeof tokens)[number]} */ token) =>
    isVerbTok(token) && !isGerund(token.piece) && !isInfinitive(wordPieces, token.wordAt)
  const isNominal = (/** @type {(typeof tokens)[number]} */ token) => isNoun(token.piece)
  /**
   * A verb-tagged token inside a noun phrase (`filed` in `a filed gray
   * area`, `Read` in `Read receipt deployed`) reads as a modifier, not
   * the clause verb: nominal before it, nominal or adjective after it.
   * @param {typeof tokens} list
   * @param {number} pos
   * @returns {boolean}
   */
  const npInternal = (list, pos) => {
    const token = list[pos]
    if (!token || !isVerbTok(token)) return false
    const next = list[pos + 1]
    if (!next) return false
    if (pos === 0) return isNominal(next) && list.slice(1).some((member) => isVerbTok(member))
    const prev = list[pos - 1]
    if (!prev) return false
    const prevOk =
      prev.upos === 'DET' ||
      prev.upos === 'ADJ' ||
      prev.upos === 'NUM' ||
      isPossessiveTok(prev) ||
      ((prev.upos === 'NOUN' || prev.upos === 'PROPN') && pos - 1 === 0)
    const nextOk = isNominal(next) || next.upos === 'ADJ'
    return prevOk && nextOk
  }

  // Clause segments over all tokens: clause punctuation, coordinators, and
  // subordinators open a new segment.
  /** @type {Array<{ words: typeof tokens, kind: string, verbAt: number, headAt: number, copAt: number }>} */
  const segments = []
  {
    /** @type {typeof tokens} */
    let current = []
    let kind = 'start'
    /**
     * @param {string} nextKind
     */
    const flush = (nextKind) => {
      if (current.length > 0)
        segments.push({ words: current, kind, verbAt: -1, headAt: -1, copAt: -1 })
      current = []
      kind = nextKind
    }
    for (const token of tokens) {
      if (!token.word) {
        if (CLAUSE_PUNCT.has(token.text)) flush('punct')
        continue
      }
      const lower = token.text.toLowerCase()
      if (current.length > 0 && SUBORDINATORS.has(lower)) flush('sub')
      else if (current.length > 0 && COORDINATORS.has(lower)) flush('cc')
      current.push(token)
    }
    flush('start')
  }
  for (const segment of segments) {
    const cop = segment.words.find((token) => isCop(token))
    segment.copAt = cop ? cop.at : -1
    if (cop) {
      const firstAt = segment.words.findIndex(
        (token) =>
          token.at > cop.at &&
          !isCop(token) &&
          !isPossessiveTok(token) &&
          token.frag === '' &&
          token.upos !== 'DET' &&
          token.upos !== 'ADV' &&
          token.upos !== 'PART' &&
          token.upos !== 'CCONJ' &&
          token.upos !== 'SCONJ' &&
          (token.upos === 'ADJ' || isNominal(token) || token.upos === 'VERB'),
      )
      let predicate = firstAt >= 0 ? segment.words[firstAt] : undefined
      if (firstAt >= 0) {
        let headAt = firstAt
        for (let at = firstAt; at < segment.words.length; at++) {
          const token = segment.words[at]
          if (
            token.upos === 'ADJ' ||
            token.upos === 'NUM' ||
            token.upos === 'DET' ||
            isNominal(token)
          ) {
            if (isNominal(token) && !isPossessiveTok(token)) headAt = at
            continue
          }
          break
        }
        predicate = segment.words[headAt]
      }
      segment.verbAt = cop.at
      segment.headAt = predicate ? predicate.at : cop.at
    } else {
      const finite = segment.words.find(
        (token, at) => isFiniteTok(token) && !npInternal(segment.words, at),
      )
      const auxMain = segment.words.find(
        (token, at) =>
          token.upos === 'AUX' &&
          !isCop(token) &&
          !segment.words.slice(at + 1).some((member) => isVerbTok(member)),
      )
      const verb =
        finite ??
        auxMain ??
        segment.words.find((token, at) => isVerbTok(token) && !npInternal(segment.words, at))
      segment.verbAt = verb ? verb.at : -1
      segment.headAt = segment.verbAt
    }
  }
  /**
   * Last nominal token of the noun-phrase run opening at `from` in `list`.
   * @param {typeof tokens} list
   * @param {number} from position in list
   * @returns {number} position of the run head in list, or -1 when no run
   */
  const runHeadAt = (list, from) => {
    let head = -1
    for (let at = from; at < list.length; at++) {
      const token = list[at]
      const possessive = isPossessiveTok(token)
      const member =
        token.upos === 'DET' ||
        token.upos === 'ADJ' ||
        token.upos === 'NUM' ||
        isNominal(token) ||
        npInternal(list, at)
      if (!member) break
      if (isNominal(token) && !possessive) head = at
      if (token.upos === 'PRON' && !possessive) break
    }
    return head
  }
  const rootSegment = segments.find((segment) => segment.headAt >= 0)
  const rootAt = rootSegment
    ? rootSegment.headAt
    : (words.find((token) => token.upos === 'NOUN' || token.upos === 'PROPN')?.at ??
      words.find((token) => token.upos === 'PRON' && !isPossessiveTok(token))?.at ??
      words.find((token) => token.upos === 'ADJ')?.at ??
      words[0]?.at ??
      0)
  attach(rootAt, -1, 'root')

  for (const segment of segments) {
    const list = segment.words
    const segHead = segment.headAt
    const segVerb = segment.verbAt
    if (segHead >= 0 && segHead !== rootAt) {
      attach(segHead, rootAt, segment.kind === 'sub' ? 'advcl' : 'conj')
    }
    if (segment.copAt >= 0 && segment.copAt !== segHead) attach(segment.copAt, segHead, 'cop')
    let currentVerb = -1
    let pendingPrep = -1
    let pendingPrepHead = -1
    let lastNominal = -1
    let subjectDone = false
    let seenVerb = false
    for (let pos = 0; pos < list.length; pos++) {
      const token = list[pos]
      if (headOf.has(token.at)) {
        if (token.at === segVerb && segVerb >= 0 && token.at !== segment.copAt) {
          currentVerb = token.at
          seenVerb = true
        }
        continue
      }
      const lower = token.text.toLowerCase()
      const runHeadPos = runHeadAt(list, pos)
      const startsRun =
        runHeadPos >= pos &&
        (token.upos === 'DET' ||
          token.upos === 'ADJ' ||
          token.upos === 'NUM' ||
          isNominal(token) ||
          npInternal(list, pos)) &&
        runHeadPos > pos - 1 &&
        // a run must hold a nominal; a lone adjective before a verb is not one
        list.slice(pos, runHeadPos + 1).some((member) => isNominal(member))
      if (startsRun && !(token.upos === 'ADJ' && runHeadPos === pos && !isNominal(token))) {
        const headToken = list[runHeadPos]
        for (let at = pos; at < runHeadPos; at++) {
          const member = list[at]
          let rel = 'nummod'
          if (isPossessiveTok(member)) rel = 'poss'
          else if (isNominal(member)) rel = 'compound'
          else if (member.upos === 'DET') rel = 'det'
          else if (member.upos === 'ADJ' || isVerbTok(member)) rel = 'amod'
          attach(member.at, headToken.at, rel)
        }
        if (headToken.at === segHead || headToken.at === rootAt) {
          if (pendingPrep >= 0) {
            attach(pendingPrep, headToken.at, 'case')
            pendingPrep = -1
            pendingPrepHead = -1
          }
          // clause or sentence head, already attached
        } else if (pendingPrep >= 0) {
          attach(headToken.at, pendingPrepHead >= 0 ? pendingPrepHead : pendingPrep, 'obl')
          attach(pendingPrep, headToken.at, 'case')
          pendingPrep = -1
          pendingPrepHead = -1
        } else if (!seenVerb && segVerb >= 0 && !subjectDone) {
          const ahead = list
            .slice(runHeadPos + 1)
            .find((member, off) => isVerbTok(member) && !npInternal(list, runHeadPos + 1 + off))
          let subjectHead = segVerb
          if (segHead >= 0) subjectHead = segHead
          if (ahead) subjectHead = ahead.at
          attach(headToken.at, subjectHead, 'nsubj')
          subjectDone = true
        } else if (currentVerb >= 0) {
          attach(headToken.at, currentVerb, 'obj')
        } else if (segHead >= 0) {
          attach(headToken.at, segHead, 'obj')
        } else {
          attach(headToken.at, rootAt, 'dep')
        }
        lastNominal = headToken.at
        pos = runHeadPos
        continue
      }
      if (isVerbTok(token)) {
        let rel = 'conj'
        if (isInfinitive(wordPieces, token.wordAt)) rel = 'xcomp'
        else if (isGerund(token.piece)) rel = 'advcl'
        let verbHead = rootAt
        if (segHead >= 0) verbHead = segHead
        if (currentVerb >= 0) verbHead = currentVerb
        attach(token.at, verbHead, rel)
        currentVerb = token.at
        seenVerb = true
        subjectDone = false
        continue
      }
      if (token.at === segVerb || token.at === segHead) {
        currentVerb = token.at
        seenVerb = true
        continue
      }
      if (token.upos === 'AUX' || token.frag !== '') {
        const nextVerb = list
          .slice(pos + 1)
          .find((member) => isVerbTok(member) || member.at === segVerb)
        let auxHead = rootAt
        if (segHead >= 0) auxHead = segHead
        if (currentVerb >= 0) auxHead = currentVerb
        if (nextVerb) auxHead = nextVerb.at
        attach(token.at, auxHead, nextVerb ? 'aux' : 'advmod')
        continue
      }
      if (SUBORDINATORS.has(lower)) {
        let markHead = rootAt
        if (segHead >= 0) markHead = segHead
        if (segVerb >= 0) markHead = segVerb
        attach(token.at, markHead, 'mark')
        continue
      }
      if (COORDINATORS.has(lower) || token.upos === 'CCONJ') {
        attach(token.at, segVerb >= 0 ? segVerb : rootAt, 'cc')
        continue
      }
      if (
        currentVerb >= 0 &&
        ['down', 'up', 'out', 'off', 'back', 'away', 'over'].includes(lower) &&
        token.upos === 'ADP'
      ) {
        attach(token.at, currentVerb, 'compound:prt')
        continue
      }
      if (token.upos === 'ADP') {
        let prepHead = rootAt
        if (segHead >= 0) prepHead = segHead
        if (lastNominal >= 0) prepHead = lastNominal
        if (currentVerb >= 0) prepHead = currentVerb
        if (pendingPrep >= 0) attach(pendingPrep, prepHead, 'case')
        pendingPrep = token.at
        pendingPrepHead = prepHead
        continue
      }
      if (lower === 'to' && token.upos === 'PART') {
        const nextVerb = list.slice(pos + 1).find((member) => isVerbTok(member))
        attach(token.at, nextVerb ? nextVerb.at : rootAt, 'mark')
        continue
      }
      let verbTarget = rootAt
      if (segHead >= 0) verbTarget = segHead
      if (segVerb >= 0) verbTarget = segVerb
      if (currentVerb >= 0) verbTarget = currentVerb
      attach(token.at, verbTarget, token.upos === 'ADJ' && currentVerb < 0 ? 'amod' : 'advmod')
    }
    if (pendingPrep >= 0)
      attach(pendingPrep, pendingPrepHead >= 0 ? pendingPrepHead : rootAt, 'case')
  }

  return tokens.map((token) => ({
    text: token.text,
    start: token.start,
    end: token.end,
    head: token.at === rootAt ? 0 : (headOf.get(token.at) ?? rootAt) + 1,
    deprel: token.word ? (relOf.get(token.at) ?? 'dep') : 'punct',
    upos: token.word ? token.upos : '',
  }))
}

/**
 * @param {string[]} texts
 * @returns {Promise<import('../src/core/types.js').UdToken[][]>}
 */
const fakeUdParse = (texts) => Promise.all(texts.map(fakeUdTokens))

const scorer = (hot, prob = 0.999, udParse = fakeUdParse) => {
  const score = (text) => {
    const spans = hot
      .filter((h) => text.includes(h))
      .map((h) => [text.indexOf(h), text.indexOf(h) + h.length])
    return pieces(text).map((p) => ({
      ...p,
      prob: spans.some(([a, z]) => p.start >= a && p.end <= z) ? prob : 0.01,
    }))
  }
  score.udParse = udParse
  return score
}

// Call logs let batch tests prove the prefetch path served a text instead of falling through to a lone call.
const batchedScorer = (hot, prob = 0.999) => {
  const lone = scorer(hot, prob)
  /** @type {{ lone: string[], batch: string[][] }} */
  const calls = { lone: [], batch: [] }
  const score = (text) => {
    calls.lone.push(text)
    return lone(text)
  }
  score.batch = (texts) => {
    calls.batch.push([...texts])
    return Promise.resolve(texts.map(lone))
  }
  score.udParse = lone.udParse
  score.calls = calls
  return score
}

const modelRun = async (text, hot, settings, prob) =>
  redpen(text, scorer(hot, prob), {
    ...DEFAULTS,
    useDefaultWords: false,
    customWords: '',
    maxCutFraction: 1,
    ...(settings ?? {}),
  })

// biome-ignore lint/style/useDefaultParameterLast: prob stays positional in existing calls while settings is usually omitted
const run = async (text, hot, settings = {}, prob) =>
  (await modelRun(text, hot, settings, prob)).text

const scorch = (text, settings = {}, priors = []) =>
  redpen(
    text,
    scorer([]),
    {
      ...DEFAULTS,
      useDefaultWords: false,
      customWords: [],
      opaqueTags: [],
      scorchFallback: 0.35,
      ...settings,
    },
    priors,
  )

function assertSpanInvariant(original, cuts) {
  // biome-ignore lint/suspicious/noMisplacedAssertion: shared invariant, only called from test bodies
  for (const cut of cuts) assert.equal(original.slice(cut.span[0], cut.span[1]).trim(), cut.removed)
}

export { assertSpanInvariant, batchedScorer, fakeUdParse, modelRun, run, scorch, scorer }
