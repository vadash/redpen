// @ts-strict

// Unified UD anatomical frames: goldfish mouth (single- and multi-sentence)
// and hand/knuckle/finger/lip color & tension states across narration and dialogue.

/** @typedef {import('../core/types.js').AnnotatedPiece} AnnotatedPiece */
/** @typedef {import('../core/types.js').FrameHit} FrameHit */
/** @typedef {import('../core/types.js').Lane} Lane */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').UdToken} UdToken */

import {
  childrenOf,
  clauseSpan,
  deprelBase,
  intactSpan,
  isPunctToken,
  leadingSeparatorStart,
  lemmaOf,
  subtreeSpan,
  wordOf,
} from './ud-frames-core.js'

const ANATOMY_NOUNS = new Set(
  'mouth lip jaw knuckle finger fingertip hand fist thumb palm wrist throat neck nape chest shoulder knee thigh brow eyebrow forehead temple eye eyelid lid lash eyelash pupil gaze breath breathing pulse heart tongue tooth molar spine stomach gut belly cheek cheekbone chin nostril nose lung rib ribcage arm forearm elbow leg foot heel toe skin flesh vein muscle hip waist scalp crown body'.split(
    ' ',
  ),
)

const MOUTH_NOUNS = new Set(['mouth', 'lip', 'jaw'])
const OPEN_VERBS = new Set(['open', 'reopen', 'part', 'gape', 'drop', 'unhinge'])
const CLOSE_VERBS = new Set(['close', 'shut', 'clamp', 'seal'])
const CLOSE_ASSIST_VERBS = new Set(['press', 'snap', 'click'])
const OPEN_STATE_WORDS = new Set(['open', 'ajar', 'agape'])
const CLOSE_STATE_WORDS = new Set(['shut', 'closed', 'tight', 'together'])

const STATE_NOUNS = new Set(['knuckle', 'finger', 'hand', 'fist', 'lip'])
const PALLOR_NOUNS = new Set(['knuckle', 'finger'])
const LIP_PALLOR_ADJS = new Set(['bloodless', 'ashen', 'chalky'])
const SELF_COLOR_VERBS = new Set(
  'whiten whitens whitened whitening blanch blanches blanched blanching bleach bleaches bleached bleaching pale pales paled paling'.split(
    ' ',
  ),
)
const STATE_VERBS = new Set([
  'turn',
  'go',
  'grow',
  'drain',
  'tighten',
  'clench',
  ...SELF_COLOR_VERBS,
])
const TENSION_VERBS = new Set(['go', 'turn', 'grow', 'tighten', 'clench'])
const CORE_PALLOR = new Set([
  'white',
  'pale',
  'ashen',
  'chalky',
  'bloodless',
  'bone-white',
  'chalk-white',
])
const TENSION_COMP = new Set(['tight', 'taut', 'rigid'])
const RELATIVE_PRONOUNS = new Set(['that', 'which', 'who'])
const ANAPHORIC_OBJ = new Set(['it', 'them'])
const CHAIN_RELS = new Set(['conj', 'parataxis', 'advcl', 'xcomp', 'ccomp', 'dep'])
const COMP_RELS = new Set(['xcomp', 'obj', 'advmod', 'obl', 'amod', 'compound', 'dep', 'acomp'])

const MOUTH_HINT = /\b(?:mouth|lips?|jaw)\b/iu
const COLOR_TENSION_HINT =
  /\b(?:knuckles?|fingers?|hands?|fists?|lips?)\b.*\b(?:white|pale|ashen|chalky|bloodless|bone[- ]?white|chalk[- ]?white|tight|taut|rigid|whit\w*|blanch\w*|bleach\w*|pal(?:e|es|ed|ing))\b/iu
const BODY_HINT = new RegExp(`${MOUTH_HINT.source}|${COLOR_TENSION_HINT.source}`, 'iu')
const NON_SPACE = /[^ \t]/u
const QUOTE_COMMA_BEFORE = /[,;—–]["”»*_]*[ \t]*$/u
const COORD_LEAD = /,[ \t]*(?:and|or|but)[ \t]+$/iu
const LEAD_QUOTE_MARK = /^["“«*_]+/u
const TERMINAL_MARK = /[.!?…*_"”»]+$/u

/**
 * Character span of a sentence's inner content without outer quote/emphasis/terminal marks.
 * @param {string} masked
 * @param {Sentence} sentence
 * @returns {{ start: number, end: number }}
 */
function contentBounds(masked, sentence) {
  const raw = masked.slice(sentence.start, sentence.end)
  const ws = raw.length - raw.trimStart().length
  const lead = LEAD_QUOTE_MARK.exec(raw.trimStart())?.[0].length ?? 0
  const start = sentence.start + ws + lead
  const end = sentence.start + raw.replace(TERMINAL_MARK, '').trimEnd().length
  return { start, end: Math.max(start, end) }
}

/**
 * Whether token `idx` has a close-state dependent or adjacent close-state word (`snapped shut`, `pressed together`).
 * @param {readonly UdToken[]} tokens
 * @param {number} idx
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @returns {boolean}
 */
function hasCloseStateCompanion(tokens, idx, pieceMap) {
  for (const child of childrenOf(tokens, idx)) {
    if (
      CLOSE_STATE_WORDS.has(wordOf(tokens[child])) ||
      CLOSE_STATE_WORDS.has(lemmaOf(tokens[child], pieceMap))
    ) {
      return true
    }
  }
  const next = tokens[idx + 1]
  return next !== undefined && CLOSE_STATE_WORDS.has(wordOf(next))
}

/**
 * Whether token `idx` expresses an opening mouth motion or state.
 * @param {readonly UdToken[]} tokens
 * @param {number} idx
 * @param {string} word
 * @param {string} lemma
 * @param {boolean} allowStateAdj
 * @returns {boolean}
 */
function isOpenToken(tokens, idx, word, lemma, allowStateAdj) {
  const { upos } = tokens[idx]
  if (OPEN_VERBS.has(lemma) && (upos === 'VERB' || (allowStateAdj && upos === 'ADJ'))) return true
  if (lemma === 'fall' && upos === 'VERB') {
    const next = tokens[idx + 1]
    return (
      childrenOf(tokens, idx).some((c) => OPEN_STATE_WORDS.has(wordOf(tokens[c]))) ||
      (next !== undefined && OPEN_STATE_WORDS.has(wordOf(next)))
    )
  }
  return allowStateAdj && OPEN_STATE_WORDS.has(word) && upos === 'ADJ'
}

/**
 * Whether token `idx` expresses a closing mouth motion or state.
 * @param {readonly UdToken[]} tokens
 * @param {number} idx
 * @param {string} word
 * @param {string} lemma
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {boolean} allowStateAdj
 * @returns {boolean}
 */
function isCloseToken(tokens, idx, word, lemma, pieceMap, allowStateAdj) {
  const { upos } = tokens[idx]
  if (CLOSE_VERBS.has(lemma) && (upos === 'VERB' || (allowStateAdj && upos === 'ADJ'))) return true
  if (CLOSE_ASSIST_VERBS.has(lemma) && upos === 'VERB') {
    return hasCloseStateCompanion(tokens, idx, pieceMap)
  }
  return allowStateAdj && CLOSE_STATE_WORDS.has(word) && word !== 'together' && upos === 'ADJ'
}

/**
 * Polarity (`'open'`, `'close'`, or `null`) of one UD token in a goldfish mouth context.
 * @param {readonly UdToken[]} tokens
 * @param {number} idx
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {boolean} allowStateAdj
 * @returns {'open' | 'close' | null}
 */
function goldfishPolarity(tokens, idx, pieceMap, allowStateAdj) {
  const tok = tokens[idx]
  if (isPunctToken(tok)) return null
  const word = wordOf(tok)
  const lemma = lemmaOf(tok, pieceMap)
  if (word === 'close' && tokens[idx + 1] && wordOf(tokens[idx + 1]) === 'to') return null
  if (tok.deprel === 'amod' && tok.head > 0) {
    const head = tokens[tok.head - 1]
    if (head && !MOUTH_NOUNS.has(lemmaOf(head, pieceMap))) return null
  }
  if (isOpenToken(tokens, idx, word, lemma, allowStateAdj)) return 'open'
  if (isCloseToken(tokens, idx, word, lemma, pieceMap, allowStateAdj)) return 'close'
  return null
}

/**
 * Whether predicate `predIdx` introduces a foreign non-mouth subject or non-mouth object.
 * Allows an actor subject (`He opened his mouth`) when the direct object is a mouth noun
 * or anaphoric `it`/`them` (`Closed it. Opened it again.`).
 * @param {readonly UdToken[]} tokens
 * @param {number} predIdx
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {boolean} [allowAnaphoricObj]
 * @returns {boolean}
 */
function hasForeignSubjectOrObject(tokens, predIdx, pieceMap, allowAnaphoricObj = false) {
  const children = childrenOf(tokens, predIdx)
  let hasMouthObj = false
  for (const child of children) {
    if (deprelBase(tokens[child]) !== 'obj') continue
    const lemma = lemmaOf(tokens[child], pieceMap)
    const word = wordOf(tokens[child])
    if (MOUTH_NOUNS.has(lemma)) {
      hasMouthObj = true
      continue
    }
    if (allowAnaphoricObj && ANAPHORIC_OBJ.has(word)) {
      hasMouthObj = true
      continue
    }
    if (!CLOSE_STATE_WORDS.has(word)) return true
  }
  if (hasMouthObj) return false
  for (const child of children) {
    if (deprelBase(tokens[child]) !== 'nsubj') continue
    const lemma = lemmaOf(tokens[child], pieceMap)
    if (!MOUTH_NOUNS.has(lemma) && !RELATIVE_PRONOUNS.has(wordOf(tokens[child]))) return true
  }
  return false
}

/**
 * Collect seed predicate indices attached to a mouth-area noun `mouthIdx`.
 * @param {readonly UdToken[]} tokens
 * @param {number} mouthIdx
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @returns {number[]}
 */
function mouthSeedPredicates(tokens, mouthIdx, pieceMap) {
  /** @type {number[]} */
  const seeds = []
  const mouth = tokens[mouthIdx]
  const base = deprelBase(mouth)
  if ((base === 'nsubj' || base === 'obj') && mouth.head > 0) {
    seeds.push(mouth.head - 1)
  }
  for (const child of childrenOf(tokens, mouthIdx)) {
    const rel = deprelBase(tokens[child])
    if (
      rel === 'acl' ||
      rel === 'amod' ||
      rel === 'parataxis' ||
      rel === 'conj' ||
      rel === 'advcl'
    ) {
      if (goldfishPolarity(tokens, child, pieceMap, true) !== null) seeds.push(child)
    }
  }
  return seeds
}

/**
 * Queue coordinated/subordinate neighbors of predicate `idx` during goldfish traversal.
 * @param {readonly UdToken[]} tokens
 * @param {number} idx
 * @param {number} mouthIdx
 * @param {ReadonlySet<number>} visited
 * @param {number[]} queue
 */
function enqueueChainNeighbors(tokens, idx, mouthIdx, visited, queue) {
  for (const child of childrenOf(tokens, idx)) {
    if (CHAIN_RELS.has(deprelBase(tokens[child]))) queue.push(child)
  }
  const { head } = tokens[idx]
  if (head > 0 && CHAIN_RELS.has(deprelBase(tokens[idx]))) {
    const parent = head - 1
    if (!visited.has(parent) && parent !== mouthIdx) queue.push(parent)
  }
}

/**
 * Walk coordinated/subordinate goldfish predicates belonging to one mouth-area noun.
 * @param {readonly UdToken[]} tokens
 * @param {number} mouthIdx
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @returns {Array<{ idx: number, polarity: 'open' | 'close' }>}
 */
function collectGoldfishPredicates(tokens, mouthIdx, pieceMap) {
  const queue = mouthSeedPredicates(tokens, mouthIdx, pieceMap)
  /** @type {Set<number>} */
  const visited = new Set()
  /** @type {Array<{ idx: number, polarity: 'open' | 'close' }>} */
  const found = []
  while (queue.length > 0) {
    const idx = queue.shift()
    if (idx === undefined || visited.has(idx)) continue
    visited.add(idx)
    if (hasForeignSubjectOrObject(tokens, idx, pieceMap, found.length > 0)) continue
    const polarity = goldfishPolarity(tokens, idx, pieceMap, true)
    if (polarity) found.push({ idx, polarity })
    enqueueChainNeighbors(tokens, idx, mouthIdx, visited, queue)
  }
  return found
}

/**
 * Leftmost character offset of a noun phrase (its determiner/possessive/modifiers, excluding trailing clauses).
 * @param {readonly UdToken[]} tokens
 * @param {number} nounIdx
 * @returns {number}
 */
function npLeadStart(tokens, nounIdx) {
  const { start: nounStart } = tokens[nounIdx]
  let start = nounStart
  const stack = [...childrenOf(tokens, nounIdx)]
  while (stack.length > 0) {
    const idx = stack.pop()
    if (idx === undefined) continue
    const tok = tokens[idx]
    if (tok.start >= nounStart) continue
    const base = deprelBase(tok)
    if (
      base === 'det' ||
      base === 'nmod' ||
      base === 'amod' ||
      base === 'compound' ||
      base === 'case'
    ) {
      if (!isPunctToken(tok) && tok.start < start) ({ start } = tok)
      stack.push(...childrenOf(tokens, idx))
    }
  }
  return start
}

/**
 * Whether `start` begins a comma- or dash-led detachable clause inside `sentence`.
 * @param {string} masked
 * @param {number} contentStart
 * @param {number} start
 * @returns {{ start: number, safeTrim: boolean }}
 */
function attachCommaLead(masked, contentStart, start) {
  if (start <= contentStart) return { start, safeTrim: false }
  const sep = leadingSeparatorStart(masked, contentStart, start)
  if (sep.attached) return { start: sep.start, safeTrim: true }
  const before = masked.slice(contentStart, start)
  const coord = COORD_LEAD.exec(before)
  if (coord) return { start: start - coord[0].length, safeTrim: true }
  if (QUOTE_COMMA_BEFORE.test(before)) return { start, safeTrim: true }
  return { start, safeTrim: false }
}

/**
 * Detect single-sentence goldfish-mouth frames (`Her mouth opens, closes, and opens again`,
 * `Clara's jaw dropped, clamped shut, and parted once more`).
 * @param {readonly UdToken[]} tokens
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} masked
 * @param {Sentence} sentence
 * @returns {FrameHit[]}
 */
function singleGoldfishFrames(tokens, pieceMap, masked, sentence) {
  /** @type {FrameHit[]} */
  const hits = []
  const bounds = contentBounds(masked, sentence)
  for (let i = 0; i < tokens.length; i++) {
    if (!MOUTH_NOUNS.has(lemmaOf(tokens[i], pieceMap))) continue
    const preds = collectGoldfishPredicates(tokens, i, pieceMap)
    const hasOpen = preds.some((p) => p.polarity === 'open')
    const hasClose = preds.some((p) => p.polarity === 'close')
    if (!hasOpen || !hasClose) continue
    let rawStart = npLeadStart(tokens, i)
    let { end } = tokens[i]
    for (const { idx } of preds) {
      const span = subtreeSpan(tokens, idx, { stopConj: true })
      if (span) {
        rawStart = Math.min(rawStart, span.start)
        end = Math.max(end, span.end)
      }
    }
    const touchesRoot = tokens[i].head === 0 || preds.some(({ idx }) => tokens[idx].head === 0)
    const hasOtherClause = tokens.some(
      (tok, at) =>
        at !== i &&
        !preds.some((p) => p.idx === at) &&
        tok.upos === 'VERB' &&
        deprelBase(tok) === 'conj' &&
        hasForeignSubjectOrObject(tokens, at, pieceMap),
    )
    if (touchesRoot && !hasOtherClause) {
      hits.push({
        start: bounds.start,
        end: bounds.end,
        pack: 'body',
        family: 'goldfish',
        tier: 'first',
      })
      return hits
    }
    const { start, safeTrim } = attachCommaLead(masked, bounds.start, rawStart)
    hits.push({
      start,
      end,
      pack: 'body',
      family: 'goldfish',
      tier: 'first',
      safeTrim,
    })
  }
  return hits
}

/**
 * Polarity summary of a short standalone sentence for multi-sentence goldfish detection.
 * @param {readonly UdToken[]} tokens
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {boolean} requireMouth
 * @returns {{ open: boolean, close: boolean } | null}
 */
function sentenceMouthPolarity(tokens, pieceMap, requireMouth) {
  const content = tokens.filter((tok) => !isPunctToken(tok))
  if (content.length === 0 || content.length > (requireMouth ? 8 : 5)) return null
  if (requireMouth) {
    const mouthIdx = tokens.findIndex((tok) => MOUTH_NOUNS.has(lemmaOf(tok, pieceMap)))
    if (mouthIdx < 0) return null
    const preds = collectGoldfishPredicates(tokens, mouthIdx, pieceMap)
    if (preds.length === 0) return null
    return {
      open: preds.some((p) => p.polarity === 'open'),
      close: preds.some((p) => p.polarity === 'close'),
    }
  }
  let open = false
  let close = false
  for (let i = 0; i < tokens.length; i++) {
    if (hasForeignSubjectOrObject(tokens, i, pieceMap, true)) return null
    const pol = goldfishPolarity(tokens, i, pieceMap, true)
    if (pol === 'open') open = true
    if (pol === 'close') close = true
  }
  return open || close ? { open, close } : null
}

/**
 * Emit per-sentence goldfish chain hits sharing `groupKey`.
 * @param {Sentence[]} allSentences
 * @param {string} masked
 * @param {number} startAt
 * @param {number} lastAt
 * @param {string} groupKey
 * @returns {FrameHit[]}
 */
function buildGoldfishChainHits(allSentences, masked, startAt, lastAt, groupKey) {
  /** @type {FrameHit[]} */
  const chain = []
  for (let i = startAt; i <= lastAt; i++) {
    const span = contentBounds(masked, allSentences[i])
    if (span.end > span.start) {
      chain.push({
        start: span.start,
        end: span.end,
        pack: 'body',
        family: 'goldfish',
        tier: 'first',
        repeatKey: groupKey,
      })
    }
  }
  return chain
}

/**
 * Try to build a multi-sentence goldfish chain starting at sentence index `at`.
 * @param {Sentence[]} allSentences
 * @param {readonly (UdToken[] | undefined)[]} udBySentence
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} masked
 * @param {Lane | undefined} lane
 * @param {number} at
 * @returns {{ chain: FrameHit[], lastAt: number } | null}
 */
function goldfishChainAt(allSentences, udBySentence, pieceMap, masked, lane, at) {
  const tokens = udBySentence[at]
  const lead = tokens?.length ? sentenceMouthPolarity(tokens, pieceMap, true) : null
  if (!lead || (lead.open && lead.close)) return null
  let sawOpen = lead.open
  let sawClose = lead.close
  let lastAt = at
  while (lastAt + 1 < allSentences.length && lastAt - at < 3) {
    if (NON_SPACE.test(masked.slice(allSentences[lastAt].end, allSentences[lastAt + 1].start))) {
      break
    }
    const nextToks = udBySentence[lastAt + 1]
    const nextPol = nextToks?.length ? sentenceMouthPolarity(nextToks, pieceMap, false) : null
    if (!nextPol) break
    sawOpen ||= nextPol.open
    sawClose ||= nextPol.close
    lastAt++
  }
  if (lastAt === at || !sawOpen || !sawClose) return null
  const firstBounds = contentBounds(masked, allSentences[at])
  const lastBounds = contentBounds(masked, allSentences[lastAt])
  if (!intactSpan(masked, firstBounds.start, lastBounds.end, lane)) return null
  const groupKey = `chain:goldfish:${firstBounds.start}:${lastBounds.end}`
  return { chain: buildGoldfishChainHits(allSentences, masked, at, lastAt, groupKey), lastAt }
}

/**
 * Detect multi-sentence goldfish fragments (`Her mouth opened. Closed. Opened again.`).
 * @param {Sentence[]} allSentences
 * @param {readonly (UdToken[] | undefined)[]} udBySentence
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} masked
 * @param {Lane | undefined} lane
 * @param {readonly FrameHit[]} existing
 * @returns {FrameHit[]}
 */
function multiSentenceBodyFrames(allSentences, udBySentence, pieceMap, masked, lane, existing) {
  /** @type {FrameHit[]} */
  const hits = []
  for (let at = 0; at + 1 < allSentences.length; at++) {
    const sent = allSentences[at]
    if (existing.some((h) => h.family === 'goldfish' && h.start < sent.end && sent.start < h.end)) {
      continue
    }
    const found = goldfishChainAt(allSentences, udBySentence, pieceMap, masked, lane, at)
    if (!found) continue
    hits.push(...found.chain)
    at = found.lastAt
  }
  return hits
}

/**
 * Whether `verbIdx` has a pallor or tension complement in its dependents or immediately following words.
 * @param {readonly UdToken[]} tokens
 * @param {number} verbIdx
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {boolean} allowTension
 * @returns {boolean}
 */
function hasStateComplement(tokens, verbIdx, pieceMap, allowTension) {
  /** @param {UdToken} tok */
  const matches = (tok) => {
    const word = wordOf(tok)
    const lemma = lemmaOf(tok, pieceMap)
    if (CORE_PALLOR.has(word) || CORE_PALLOR.has(lemma)) return true
    return allowTension && (TENSION_COMP.has(word) || TENSION_COMP.has(lemma))
  }
  for (const child of childrenOf(tokens, verbIdx)) {
    if (!COMP_RELS.has(deprelBase(tokens[child]))) continue
    if (matches(tokens[child])) return true
    for (const grand of childrenOf(tokens, child)) {
      if (matches(tokens[grand])) return true
    }
  }
  for (let k = verbIdx + 1; k < tokens.length && k <= verbIdx + 3; k++) {
    const tok = tokens[k]
    if (isPunctToken(tok) && tok.text !== '-') break
    if (matches(tok)) return true
  }
  return false
}

/**
 * Whether a verb predicate `verbIdx` attached to state noun `nounLemma` satisfies the color/tension frame.
 * @param {readonly UdToken[]} tokens
 * @param {number} verbIdx
 * @param {string} nounLemma
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @returns {boolean}
 */
function matchesVerbState(tokens, verbIdx, nounLemma, pieceMap) {
  const vLemma = lemmaOf(tokens[verbIdx], pieceMap)
  if (!STATE_VERBS.has(vLemma)) return false
  if (SELF_COLOR_VERBS.has(vLemma) && PALLOR_NOUNS.has(nounLemma)) return true
  if (hasStateComplement(tokens, verbIdx, pieceMap, TENSION_VERBS.has(vLemma))) return true
  return false
}

/**
 * Whether an adjective token `adjIdx` is a valid pallor predicate for `nounLemma`.
 * @param {UdToken} adjTok
 * @param {string} nounLemma
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @returns {boolean}
 */
function matchesCopularPallor(adjTok, nounLemma, pieceMap) {
  const word = wordOf(adjTok)
  const lemma = lemmaOf(adjTok, pieceMap)
  if (PALLOR_NOUNS.has(nounLemma)) return CORE_PALLOR.has(word) || CORE_PALLOR.has(lemma)
  if (nounLemma === 'lip') return LIP_PALLOR_ADJS.has(word) || LIP_PALLOR_ADJS.has(lemma)
  return false
}

/**
 * Resolve the clause root for a matched body-state predicate, expanding to a governing `fist tightened until ...` clause.
 * @param {readonly UdToken[]} tokens
 * @param {number} predIdx
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @returns {number}
 */
function expandTensionParent(tokens, predIdx, pieceMap) {
  const pred = tokens[predIdx]
  if (deprelBase(pred) !== 'advcl' || pred.head <= 0) return predIdx
  const parentIdx = pred.head - 1
  const pLemma = lemmaOf(tokens[parentIdx], pieceMap)
  if (pLemma !== 'tighten' && pLemma !== 'clench') return predIdx
  const hasBodySubj = childrenOf(tokens, parentIdx, 'nsubj').some((s) =>
    STATE_NOUNS.has(lemmaOf(tokens[s], pieceMap)),
  )
  return hasBodySubj ? parentIdx : predIdx
}

/**
 * Build a `body-state` FrameHit for `predIdx` (or a relative clause `knuckles that turn white`).
 * @param {readonly UdToken[]} tokens
 * @param {number} nounIdx
 * @param {number} predIdx
 * @param {boolean} isRelative
 * @param {string} masked
 * @param {Sentence} sentence
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @returns {FrameHit | null}
 */
function buildBodyStateHit(tokens, nounIdx, predIdx, isRelative, masked, sentence, pieceMap) {
  const bounds = contentBounds(masked, sentence)
  if (isRelative) {
    const relSpan = subtreeSpan(tokens, predIdx, { stopConj: true })
    if (!relSpan) return null
    return {
      start: Math.min(npLeadStart(tokens, nounIdx), relSpan.start),
      end: Math.max(tokens[nounIdx].end, relSpan.end),
      pack: 'body',
      family: 'body-state',
      tier: 'first',
      safeTrim: false,
    }
  }
  const rootIdx = expandTensionParent(tokens, predIdx, pieceMap)
  const raw = clauseSpan(tokens, rootIdx, masked, sentence, {
    stopConj: true,
    attachSep: false,
  })
  if (!raw) return null
  const startRaw = Math.min(raw.start, npLeadStart(tokens, nounIdx))
  const { start, safeTrim } = attachCommaLead(masked, bounds.start, startRaw)
  return {
    start,
    end: raw.end,
    pack: 'body',
    family: 'body-state',
    tier: 'first',
    safeTrim,
  }
}

/**
 * Inspect one child of a state noun for participial/relative verb states or post-nominal pallor adjectives.
 * @param {readonly UdToken[]} tokens
 * @param {number} nounIdx
 * @param {number} child
 * @param {string} nounLemma
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} masked
 * @param {Sentence} sentence
 * @returns {FrameHit | null}
 */
function childStateHit(tokens, nounIdx, child, nounLemma, pieceMap, masked, sentence) {
  const cBase = deprelBase(tokens[child])
  if (cBase === 'acl') {
    if (!matchesVerbState(tokens, child, nounLemma, pieceMap)) return null
    const isRel = tokens[child].deprel === 'acl:relcl'
    return buildBodyStateHit(tokens, nounIdx, child, isRel, masked, sentence, pieceMap)
  }
  if (
    (cBase === 'amod' || cBase === 'appos') &&
    tokens[child].start > tokens[nounIdx].end &&
    matchesCopularPallor(tokens[child], nounLemma, pieceMap)
  ) {
    return buildBodyStateHit(tokens, nounIdx, child, false, masked, sentence, pieceMap)
  }
  return null
}

/**
 * Detect body-state hits anchored on one state noun token `nounIdx`.
 * @param {readonly UdToken[]} tokens
 * @param {number} nounIdx
 * @param {string} nounLemma
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} masked
 * @param {Sentence} sentence
 * @returns {FrameHit[]}
 */
function stateHitsAtNoun(tokens, nounIdx, nounLemma, pieceMap, masked, sentence) {
  const tok = tokens[nounIdx]
  if (deprelBase(tok) === 'nsubj' && tok.head > 0) {
    const headIdx = tok.head - 1
    if (
      matchesVerbState(tokens, headIdx, nounLemma, pieceMap) ||
      matchesCopularPallor(tokens[headIdx], nounLemma, pieceMap)
    ) {
      const hit = buildBodyStateHit(tokens, nounIdx, headIdx, false, masked, sentence, pieceMap)
      return hit ? [hit] : []
    }
  }
  /** @type {FrameHit[]} */
  const hits = []
  for (const child of childrenOf(tokens, nounIdx)) {
    const hit = childStateHit(tokens, nounIdx, child, nounLemma, pieceMap, masked, sentence)
    if (hit) hits.push(hit)
  }
  return hits
}

/**
 * Detect hand/knuckle/finger/fist/lip color & tension state frames
 * (`His knuckles turned white`, `Mara's fingers went chalky`, `Her knuckles blanched`, `Devon's fist tightened until his knuckles turned pale`).
 * @param {readonly UdToken[]} tokens
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} masked
 * @param {Sentence} sentence
 * @returns {FrameHit[]}
 */
function bodyStateFrames(tokens, pieceMap, masked, sentence) {
  /** @type {FrameHit[]} */
  const hits = []
  for (let i = 0; i < tokens.length; i++) {
    const nounLemma = lemmaOf(tokens[i], pieceMap)
    if (!STATE_NOUNS.has(nounLemma)) continue
    hits.push(...stateHitsAtNoun(tokens, i, nounLemma, pieceMap, masked, sentence))
  }
  return hits
}

/**
 * Run all single-sentence body UD frames (goldfish + color/tension states).
 * @param {readonly UdToken[]} tokens
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} masked
 * @param {Sentence} sentence
 * @returns {FrameHit[]}
 */
function bodyFrames(tokens, pieceMap, masked, sentence) {
  return [
    ...singleGoldfishFrames(tokens, pieceMap, masked, sentence),
    ...bodyStateFrames(tokens, pieceMap, masked, sentence),
  ]
}

export { ANATOMY_NOUNS, BODY_HINT, MOUTH_HINT, bodyFrames, multiSentenceBodyFrames }
