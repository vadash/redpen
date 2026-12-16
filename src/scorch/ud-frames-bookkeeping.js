// @ts-strict

// Clerical / bookkeeping UD dependency frames: standalone participle fragments
// or filing verb + clerical target.

/** @typedef {import('../core/types.js').AnnotatedPiece} AnnotatedPiece */
/** @typedef {import('../core/types.js').FrameHit} FrameHit */
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').UdToken} UdToken */

import { childrenOf, clauseSpan, isPunctToken, lemmaOf, wordOf } from './ud-frames-core.js'

const BOOKKEEPING_VERBS = new Set([
  'file',
  'log',
  'note',
  'record',
  'enter',
  'archive',
  'chalk',
  'catalog',
  'catalogue',
  'audit',
  'itemize',
  'tally',
  'index',
  'tab',
  'mark',
  'stamp',
  'scribble',
  'jot',
  'redact',
  'put',
  'add',
  'slip',
  'tuck',
  'transfer',
  'keep',
  'cross-reference',
  'go',
])
const MIND_FILING_VERBS = new Set([
  'file',
  'filed',
  'log',
  'logged',
  'archive',
  'archived',
  'record',
  'recorded',
  'enter',
  'entered',
  'tuck',
  'slip',
  'store',
])
const BOOKKEEPING_TARGETS = new Set([
  'record',
  'ledger',
  'file',
  'vault',
  'tab',
  'book',
  'list',
  'column',
  'drawer',
  'spreadsheet',
  'margin',
  'archive',
  'folder',
  'dossier',
  'cabinet',
  'checklist',
  'inventory',
  'registry',
  'logbook',
  'footnote',
  'reference',
  'mind',
  'memory',
  'suspicious',
])
const BOOKKEEPING_FRAG_VERBS = new Set([
  'filed',
  'logged',
  'noted',
  'recorded',
  'archived',
  'cataloged',
  'catalogued',
  'indexed',
  'entered',
  'marked',
  'tabbed',
  'tallied',
  'audited',
  'itemized',
  'stamped',
])
const BOOKKEEPING_FRAG_MODS = new Set([
  'duly',
  'down',
  'away',
  'permanently',
  'forever',
  'officially',
  'quietly',
  'mentally',
  'silently',
  'properly',
  'already',
  'just',
  'now',
  'for',
  'later',
  'future',
  'reference',
  'the',
  'record',
  'on',
  'file',
  'in',
  'triplicate',
  'my',
  'ledger',
  'and',
])
const PHYSICAL_CONTAINERS = new Set(['folder', 'drawer', 'book'])
const PHYSICAL_FILE_ADJ = new Set([
  'blue',
  'red',
  'green',
  'yellow',
  'manila',
  'paper',
  'wooden',
  'metal',
  'heavy',
  'old',
  'worn',
  'front',
  'side',
  'top',
  'bottom',
  'desk',
  'kitchen',
  'hall',
])
const UNDER_FOR = new Set(['under', 'for'])
const GO_BOOK_TARGETS = new Set(['ledger', 'record', 'tab', 'log', 'books'])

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
 * Whether `tIdx` is a bookkeeping target for `verbLemma`, excluding literal physical containers.
 * @param {readonly UdToken[]} tokens
 * @param {number} tIdx
 * @param {string} verbLemma
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @returns {boolean}
 */
function isClericalTarget(tokens, tIdx, verbLemma, pieceMap) {
  const targetLemma = lemmaOf(tokens[tIdx], pieceMap)
  if (
    PHYSICAL_CONTAINERS.has(targetLemma) &&
    childrenOf(tokens, tIdx, 'amod').some((a) => PHYSICAL_FILE_ADJ.has(wordOf(tokens[a])))
  ) {
    return false
  }
  if (verbLemma === 'go') return GO_BOOK_TARGETS.has(targetLemma)
  if (targetLemma === 'mind' || targetLemma === 'memory') return MIND_FILING_VERBS.has(verbLemma)
  if (targetLemma === 'suspicious' || targetLemma === 'later') {
    return hasCase(tokens, tIdx, UNDER_FOR)
  }
  if (BOOKKEEPING_TARGETS.has(targetLemma)) return true
  return childrenOf(tokens, tIdx, 'nmod').some((m) =>
    BOOKKEEPING_TARGETS.has(lemmaOf(tokens[m], pieceMap)),
  )
}

/**
 * Clerical / bookkeeping dependency frames: standalone participle fragments or verb + clerical target.
 * @param {readonly UdToken[]} tokens
 * @param {ReadonlyMap<string, AnnotatedPiece>} pieceMap
 * @param {string} masked
 * @param {Sentence} sentence
 * @returns {FrameHit[]}
 */
function bookkeepingFrames(tokens, pieceMap, masked, sentence) {
  const content = tokens.filter((tok) => !isPunctToken(tok))
  if (content.length === 0) return []
  const rootIdx = tokens.findIndex((tok) => tok.head === 0)
  if (
    rootIdx >= 0 &&
    content.length <= 6 &&
    BOOKKEEPING_FRAG_VERBS.has(wordOf(tokens[rootIdx])) &&
    childrenOf(tokens, rootIdx, 'nsubj').length === 0 &&
    content.every(
      (tok) => BOOKKEEPING_FRAG_VERBS.has(wordOf(tok)) || BOOKKEEPING_FRAG_MODS.has(wordOf(tok)),
    )
  ) {
    return [
      {
        start: content[0].start,
        end: content[content.length - 1].end,
        pack: 'clerical',
        family: 'ud-bookkeeping',
        tier: 'first',
      },
    ]
  }
  /** @type {FrameHit[]} */
  const hits = []
  for (let i = 0; i < tokens.length; i++) {
    if (isPunctToken(tokens[i])) continue
    const lemma = lemmaOf(tokens[i], pieceMap)
    const word = wordOf(tokens[i])
    if (!BOOKKEEPING_VERBS.has(lemma) && !BOOKKEEPING_FRAG_VERBS.has(word)) continue
    const targets = [...childrenOf(tokens, i, 'obl'), ...childrenOf(tokens, i, 'obj')]
    if (!targets.some((tIdx) => isClericalTarget(tokens, tIdx, lemma, pieceMap))) continue
    const span = clauseSpan(tokens, i, masked, sentence, { stopConj: false, attachSep: false })
    if (span) {
      const start = tokens[i].head === 0 ? span.start : tokens[i].start
      hits.push({
        start,
        end: span.end,
        pack: 'clerical',
        family: 'ud-bookkeeping',
        tier: 'first',
      })
    }
  }
  return hits
}

export { bookkeepingFrames }
