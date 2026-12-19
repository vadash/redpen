// @ts-strict

// Clause widening runs before the remnant verdict so viable clauses can survive partial cuts.
/** @typedef {import('../core/types.js').Sentence} Sentence */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').ScorchContext} ScorchContext */
/** @typedef {import('../core/types.js').UdToken} UdToken */

import { OPENING_QUOTES } from '../core/markup.js'
import { isVerb } from '../scorch/pos-tags.js'
import { arcRule } from '../scorch/ud-arcs.js'
import { tailDropsClause } from './cut-model-validate.js'
import {
  belowFloors,
  clauseCeiling,
  partialVerdict,
  piecesIn,
  remnant,
  removedBy,
} from './cut-scorch-remnant.js'
import { extendParentheticals } from './cut-scorch-parenthetical.js'
import { nounHit, sceneNoun } from './cut-vocabulary.js'

const ALL_BLANK = /^\s*$/u
const CLAUSE_LEFT_STOP = /[:.!?…"“”«»]/u
const CLAUSE_LEFT_SEP = /[,;—]/u
const LEAD_CLAUSE_SEP = /[,;]/u
const SENTENCE_END_PUNCT = /[.!?…]/u
const DOMAIN_CLAUSE_PACKS = new Set(['legal', 'clerical', 'counting'])

/**
 * Quote verdicts use a subrange of the parsed sentence.
 * @param {ScorchContext} context
 * @param {Sentence} sentence
 * @returns {import('../core/types.js').UdToken[]}
 */
function sentenceTokens(context, sentence) {
  const at = context.sentences.findIndex(
    (candidate) => sentence.start >= candidate.start && sentence.end <= candidate.end,
  )
  return context.ud[at] ?? []
}

/**
 * Base deprel before any `:` subtype.
 * @param {{ deprel: string }} token
 * @returns {string}
 */
function deprelBase(token) {
  return token.deprel.split(':')[0]
}

/**
 * End of the comma clause at `match`: next `,`/`;`, else the last word.
 * A match inside a quote stops at the quote's own sentence punctuation,
 * so a fused attribution after the closing mark never joins the cut.
 * @param {ScorchContext} context
 * @param {Sentence} sentence
 * @param {Match} match
 * @returns {number}
 */
function trailingClauseEnd(context, sentence, match) {
  const { masked, found } = context
  const { end: matchEnd } = match
  const { end: ceiling, boundary: boundaryPattern } = clauseCeiling(context, sentence, match)
  const boundary = masked.slice(matchEnd, ceiling).search(boundaryPattern)
  if (boundary >= 0) return matchEnd + boundary
  let end = matchEnd
  for (const piece of found) {
    if (piece.start >= matchEnd && piece.end <= ceiling) end = Math.max(end, piece.end)
  }
  return end
}

/**
 * Widen a comma-led match to its clause end so trailing modifiers die
 * with the deleted head instead of forcing a whole cut.
 * @param {Match[]} matches
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @returns {Match[]}
 */
function extendCommaClauses(matches, sentence, context) {
  const tokens = sentenceTokens(context, sentence)
  return matches.map((match) => {
    if (context.masked[match.start] !== ',') return match
    const end = Math.max(match.end, trailingClauseEnd(context, sentence, match))
    if (end === match.end || tailDropsClause(tokens, { start: match.end, end })) return match
    return { ...match, end }
  })
}

/**
 * A deleted conjunct takes its adjacent coordinator, so the kept conjunct does not end in `and`.
 * @param {Match[]} matches
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @returns {Match[]}
 */
function extendCoordinators(matches, sentence, context) {
  const tokens = sentenceTokens(context, sentence)
  return matches.map((match) => {
    const conjunct = tokens.findIndex(
      (token) =>
        token.start >= match.start && token.end <= match.end && deprelBase(token) === 'conj',
    )
    if (conjunct < 0) return match
    const coordinator = tokens.find(
      (token) =>
        token.head === conjunct + 1 &&
        deprelBase(token) === 'cc' &&
        token.start >= sentence.start &&
        token.end <= match.start &&
        ALL_BLANK.test(context.masked.slice(token.end, match.start)),
    )
    return coordinator ? { ...match, start: coordinator.start } : match
  })
}

const POST_COMMA = /,[ \t]*(?:and[ \t]+)?$/u

/**
 * Whether deleting `match` strands the post-comma tail it heads.
 * @param {ScorchContext} context
 * @param {Sentence} sentence
 * @param {Match} match
 * @returns {boolean}
 */
function tailArcPromotes(context, sentence, match) {
  const tokens = sentenceTokens(context, sentence)
  if (tokens.length === 0) return false
  const before = context.masked.slice(sentence.start, match.start)
  const tailStart = POST_COMMA.test(before) ? sentence.start + before.lastIndexOf(',') : match.start
  const { end: ceiling, boundary: boundaryPattern } = clauseCeiling(context, sentence, match)
  const boundary = context.masked.slice(match.end, ceiling).search(boundaryPattern)
  const boundaryAt = boundary < 0 ? ceiling : match.end + boundary
  const lo = tokens.findIndex((token) => token.end > tailStart)
  const hiAt = tokens.findIndex((token) => token.start >= boundaryAt)
  const hi = hiAt < 0 ? tokens.length : hiAt
  if (lo < 0 || hi <= lo) return false
  /** @type {Set<number>} */
  const deleted = new Set()
  tokens.forEach((token, index) => {
    if (token.start < match.end && match.start < token.end) deleted.add(index)
  })
  return arcRule(tokens, deleted, lo, hi).promote
}

/**
 * Widen a match heading a post-comma tail to the comma and tail end.
 * @param {Match[]} matches
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @returns {Match[]}
 */
function extendPostCommaTails(matches, sentence, context) {
  return matches.map((match) => {
    const before = context.masked.slice(sentence.start, match.start)
    if (context.masked[match.start] === ',' || !POST_COMMA.test(before)) return match
    const start = sentence.start + before.lastIndexOf(',')
    const end =
      match.end > sentence.end
        ? (piecesIn(context, match.start, sentence.end).at(-1)?.end ?? sentence.end)
        : Math.max(match.end, trailingClauseEnd(context, sentence, match))
    const terminal =
      piecesIn(context, match.end, end).every((piece) => removedBy(piece, matches)) &&
      !belowFloors(remnant({ start: sentence.start, end: start }, context, matches))
    if (!terminal && !tailArcPromotes(context, sentence, match)) return match
    return { ...match, start, end }
  })
}

/**
 * @param {UdToken[]} tokens
 * @param {number} at
 * @param {number} head
 */
function underHead(tokens, at, head) {
  let index = at
  for (let left = tokens.length; left > 0 && index >= 0; left--) {
    if (index === head) return true
    index = (tokens[index]?.head ?? 0) - 1
  }
  return false
}

/**
 * @param {UdToken[]} tokens
 * @param {number} at
 * @param {Match} match
 */
function tailHead(tokens, at, match) {
  const marker = tokens[at]
  const head = marker.head - 1
  const predicate = tokens[head]
  if (head <= at || !predicate) return -1
  if (
    marker.text.toLowerCase() === 'like' &&
    (marker.deprel === 'case' || marker.deprel === 'mark')
  )
    return head
  if (marker.deprel !== 'cc' || (match.pack !== 'body' && match.pack !== 'melodrama')) return -1
  if (deprelBase(predicate) !== 'conj' || predicate.upos !== 'VERB') return -1
  return predicate.start >= match.start && predicate.end <= match.end ? head : -1
}

/**
 * @param {UdToken[]} tokens
 * @param {number} at
 * @param {number} head
 * @param {number} ceiling
 */
function subtreeEnd(tokens, at, head, ceiling) {
  let { end } = tokens[at]
  for (let i = at + 1; i < tokens.length; i++) {
    const token = tokens[i]
    if (token.end > ceiling || !underHead(tokens, i, head)) break
    if (
      i > head &&
      token.deprel === 'cc' &&
      tailDropsClause(tokens, { start: token.start, end: ceiling })
    )
      break
    if (token.upos !== 'PUNCT') ({ end } = token)
  }
  return end
}

/**
 * Only a contiguous modifier can be detached without moving words.
 * @param {UdToken[]} tokens
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match} match
 */
function detachableTail(tokens, sentence, context, match) {
  if (!match.pack || match.tier === 'custom') return match
  for (let at = tokens.length - 1; at >= 0; at--) {
    const marker = tokens[at]
    if (marker.start > match.start || marker.start < sentence.start) continue
    const head = tailHead(tokens, at, match)
    if (head < 0) continue
    if (
      !tokens.some(
        (token) =>
          token.start >= sentence.start &&
          token.end <= marker.start &&
          token.upos === 'VERB' &&
          token.head === 0,
      )
    )
      continue
    const end = subtreeEnd(tokens, at, head, sentence.end)
    const comma = tokens[at - 1]
    const start = comma?.text === ',' && comma.start >= sentence.start ? comma.start : marker.start
    if (
      end < match.end ||
      end < tokens[head].end ||
      tailDropsClause(tokens, { start: marker.end, end })
    )
      continue
    if (context.quotes.some(([a, b]) => a < end && start < b && (a > start || b < end))) continue
    return { ...match, start, end }
  }
  return match
}

/**
 * A widened reaction may carry a participle, but a second predicate with its own subject carries scene detail.
 * @param {UdToken[]} tokens
 * @param {Match[]} matches
 * @param {Match[]} removed
 */
function losesAction(tokens, matches, removed) {
  return tokens.some((token, index) => {
    if (token.upos !== 'VERB' || !removedBy(token, removed) || removedBy(token, matches))
      return false
    if (deprelBase(token) === 'conj') {
      const coordinated = tokens.some((child) => child.head === index + 1 && child.deprel === 'cc')
      return (
        coordinated &&
        tokens.some(
          (child) => child.head === index + 1 && (child.deprel === 'obj' || child.deprel === 'obl'),
        )
      )
    }
    return (
      deprelBase(token) === 'advcl' &&
      tokens.some((child) => child.head === index + 1 && deprelBase(child) === 'nsubj')
    )
  })
}

/**
 * A noun and its article can generate separate hits on the same prop. Drop both
 * before evaluating any exact suffix trim so the action keeps its object.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match} match
 */
function spokenProp(sentence, context, match) {
  if (!context.protectSceneProps) return false
  if (match.safeTrim || (match.pack !== 'legal' && match.pack !== 'clerical')) return false
  const quote = context.quotes.find(([a, b]) => a <= match.start && match.end <= b)
  if (!quote) return false
  const noun = context.found.find((piece) => piece.end === match.end)
  if (!noun || !nounHit(match, noun, context.masked) || !sceneNoun(noun, context.masked))
    return false
  const start = Math.max(sentence.start, quote[0])
  const end = Math.min(sentence.end, quote[1])
  return context.found.some((piece) => piece.start >= start && piece.end <= end && isVerb(piece))
}

const CLAUSE_BREAK = /[,;—]\s*(?:(?:and|but)\s+)?$/iu

/**
 * A failed cut after a complete spoken clause must not take its decision with it.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} matches
 */
function independentLead(sentence, context, matches) {
  const first = matches.reduce((a, b) => (a.start < b.start ? a : b))
  const quote = context.quotes.find(([a, b]) => a <= first.start && first.end <= b)
  if (!quote) return false
  const start = Math.max(sentence.start, quote[0])
  const before = context.masked.slice(start, first.start)
  if (!CLAUSE_BREAK.test(before)) return false
  return context.found.some(
    (piece) => piece.start >= start && piece.end <= first.start && isVerb(piece),
  )
}

/**
 * Shared sentence and quote verdict. Comma-led matches take their modifiers before remnant guards run.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} candidates
 * @returns {{ removed: Match[], verdict: import('../core/types.js').PartialVerdict }}
 */
function clauseVerdict(sentence, context, candidates) {
  const matches =
    context.quotes.length > 0 && !candidates.some((match) => match.tier === 'custom')
      ? candidates.filter((match) => !spokenProp(sentence, context, match))
      : candidates
  if (matches.length === 0 || matches.some((match) => match.safeTrim))
    return protectedVerdict(sentence, context, matches)
  const coordinated = extendCoordinators(matches, sentence, context)
  const parenthetical = extendParentheticals(coordinated, sentence, context.masked, context.quotes)
  const tails = extendPostCommaTails(parenthetical.matches, sentence, context)
  const removed = extendCommaClauses(tails, sentence, context)
  const verdict = partialVerdict(sentence, context, removed, parenthetical.ranges)
  if (!matches.every((match) => match.pack && match.tier !== 'custom'))
    return (
      customClauseFallback(sentence, context, matches, removed, verdict, parenthetical.ranges) ?? {
        removed,
        verdict,
      }
    )
  const tokens = sentenceTokens(context, sentence)
  const preserve = { removed: [], verdict: { ...verdict, whole: false } }
  if (!verdict.whole) return losesAction(tokens, matches, removed) ? preserve : { removed, verdict }
  return resolveWholeVerdict(
    sentence,
    context,
    tokens,
    matches,
    removed,
    verdict,
    parenthetical.ranges,
    preserve,
  )
}

/**
 * Resolve a promoted whole-sentence verdict: try detaching a tail modifier first, then fall back
 * to a containing domain clause before letting `independentLead` or `losesAction` drop the cut.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {UdToken[]} tokens
 * @param {Match[]} matches
 * @param {Match[]} removed
 * @param {import('../core/types.js').PartialVerdict} verdict
 * @param {import('../core/types.js').Range[]} parentheticalRanges
 * @param {{ removed: Match[], verdict: import('../core/types.js').PartialVerdict }} preserve
 * @returns {{ removed: Match[], verdict: import('../core/types.js').PartialVerdict }}
 */
function resolveWholeVerdict(
  sentence,
  context,
  tokens,
  matches,
  removed,
  verdict,
  parentheticalRanges,
  preserve,
) {
  const detached = matches.map((match, index) => {
    const tail = detachableTail(tokens, sentence, context, match)
    if (tail === match) return removed[index]
    parentheticalRanges.push([tail.start, tail.end])
    return tail
  })
  if (detached.some((match, index) => match !== removed[index])) {
    if (losesAction(tokens, matches, detached)) return preserve
    const partial = partialVerdict(sentence, context, detached, parentheticalRanges)
    if (!partial.whole) return { removed: detached, verdict: partial }
  }
  const blockedByLead = context.quotes.length > 0 && independentLead(sentence, context, matches)
  const blockedByAction = losesAction(tokens, matches, [sentence]) && !belowFloors(verdict.counts)
  if (blockedByLead || blockedByAction) {
    return (
      domainClauseFallback(sentence, context, tokens, matches, removed, parentheticalRanges) ??
      preserve
    )
  }
  return { removed, verdict }
}

/**
 * Detector-validated deletions keep their anchor even when other hits would promote the sentence.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} matches
 * @returns {{ removed: Match[], verdict: import('../core/types.js').PartialVerdict }}
 */
function protectedVerdict(sentence, context, matches) {
  const ordinary = matches.filter((match) => !match.safeTrim)
  if (ordinary.length === 0) {
    const counts = remnant(sentence, context, matches)
    counts.fractionHit = false
    return {
      removed: matches,
      verdict: {
        counts,
        commaTrim: false,
        below: false,
        dangling: false,
        falls: false,
        remainderFails: false,
        whole: false,
      },
    }
  }
  const safe = matches.filter((match) => match.safeTrim)
  const widened = clauseVerdict(sentence, context, ordinary).removed
  const removed = widened.map((match, index) =>
    safe.some((trim) => trim.start < match.end && match.start < trim.end) ? ordinary[index] : match,
  )
  removed.push(...safe)
  return { removed, verdict: { ...partialVerdict(sentence, context, removed), whole: false } }
}

/**
 * Nearest comma or semicolon left of `from` without crossing `floor` or a clause stop.
 * @param {string} masked
 * @param {number} from
 * @param {number} floor
 * @returns {number}
 */
function leftClauseSep(masked, from, floor) {
  for (let at = from - 1; at >= floor; at--) {
    const char = masked[at] ?? ''
    if (CLAUSE_LEFT_STOP.test(char)) return -1
    if (CLAUSE_LEFT_SEP.test(char)) return at
  }
  return -1
}

/**
 * Lower bound for clause widening: opening quote interior when inside a quote, else sentence start.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match} match
 * @returns {number}
 */
function clauseFloor(sentence, context, match) {
  const quote = context.quotes.find(([from, to]) => from <= match.start && match.end <= to)
  if (!quote) return sentence.start
  const opener = context.masked[quote[0]] ?? ''
  const inside = quote[0] < quote[1] && (opener === '"' || OPENING_QUOTES.has(opener))
  return Math.max(sentence.start, inside ? quote[0] + 1 : quote[0])
}

/**
 * Widen a hit to its containing comma, semicolon, or em-dash clause within the same
 * sentence or quote, stopping at colons, quote edges, and sentence punctuation.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match} match
 * @returns {Match}
 */
function containingClause(sentence, context, match) {
  const { masked, quotes } = context
  const { end: ceiling, boundary } = clauseCeiling(context, sentence, match)
  const floor = clauseFloor(sentence, context, match)
  const leftSep = CLAUSE_LEFT_SEP.test(masked[match.start] ?? '')
    ? match.start
    : leftClauseSep(masked, match.start, floor)
  const rightOffset = masked.slice(match.end, ceiling).search(boundary)
  const rightSep = rightOffset >= 0 ? match.end + rightOffset : -1
  let { start, end } = match
  if (leftSep >= 0) {
    start = leftSep
    end =
      rightSep >= 0 ? rightSep : (piecesIn(context, match.end, ceiling).at(-1)?.end ?? match.end)
  } else if (rightSep >= 0 && LEAD_CLAUSE_SEP.test(masked[rightSep] ?? '')) {
    start = piecesIn(context, floor, match.start)[0]?.start ?? match.start
    end = rightSep
  } else {
    return match
  }
  if (start === match.start && end === match.end) return match
  if (quotes.some(([from, to]) => from < end && start < to && (from > start || to < end)))
    return match
  return { ...match, start, end }
}

/**
 * Exclude widened semicolon and em-dash clauses from fraction and dangling checks just like parentheticals.
 * @param {ScorchContext} context
 * @param {Match[]} widened
 * @param {Match[]} removed
 * @param {import('../core/types.js').Range[]} parentheticalRanges
 * @returns {import('../core/types.js').Range[]}
 */
function clauseExcludes(context, widened, removed, parentheticalRanges) {
  return [
    ...parentheticalRanges,
    ...widened
      .filter((match, index) => {
        if (match === removed[index]) return false
        const sep = context.masked[match.start]
        return sep === ';' || sep === '—'
      })
      .map((match) => /** @type {import('../core/types.js').Range} */ ([match.start, match.end])),
  ]
}

/**
 * When a custom hit fails partial guards, try trimming its containing comma/semicolon clause
 * before condemning an entire multi-clause sentence or quote.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {Match[]} matches
 * @param {Match[]} removed
 * @param {import('../core/types.js').PartialVerdict} verdict
 * @param {import('../core/types.js').Range[]} parentheticalRanges
 * @returns {{ removed: Match[], verdict: import('../core/types.js').PartialVerdict } | null}
 */
function customClauseFallback(sentence, context, matches, removed, verdict, parentheticalRanges) {
  if (!verdict.whole || !matches.some((match) => match.tier === 'custom')) return null
  const widened = matches.map((match, index) =>
    match.tier === 'custom' ? containingClause(sentence, context, removed[index]) : removed[index],
  )
  if (!widened.some((match, index) => match !== removed[index])) return null
  const partial = partialVerdict(
    sentence,
    context,
    widened,
    clauseExcludes(context, widened, removed, parentheticalRanges),
  )
  return partial.whole ? null : { removed: widened, verdict: partial }
}

/**
 * When a built-in domain hit would be vetoed by `independentLead` or `losesAction`, try trimming
 * its containing comma, semicolon, or em-dash clause before dropping the cut completely.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {UdToken[]} tokens
 * @param {Match[]} matches
 * @param {Match[]} removed
 * @param {import('../core/types.js').Range[]} parentheticalRanges
 * @returns {{ removed: Match[], verdict: import('../core/types.js').PartialVerdict } | null}
 */
function domainClauseFallback(sentence, context, tokens, matches, removed, parentheticalRanges) {
  if (!matches.some((match) => match.pack && DOMAIN_CLAUSE_PACKS.has(match.pack))) return null
  const widened = matches.map((match, index) =>
    match.pack && DOMAIN_CLAUSE_PACKS.has(match.pack)
      ? containingClause(sentence, context, removed[index])
      : removed[index],
  )
  if (!widened.some((match, index) => match !== removed[index])) return null
  if (losesAction(tokens, matches, widened)) return null
  const partial = partialVerdict(
    sentence,
    context,
    widened,
    clauseExcludes(context, widened, removed, parentheticalRanges),
  )
  return partial.whole ? null : { removed: widened, verdict: partial }
}

/**
 * Index of an immediately preceding colon before `from` (skipping horizontal space, emphasis markers,
 * and optionally a single line break without crossing a blank line), or -1 if none.
 * @param {string} text
 * @param {number} from
 * @param {boolean} [allowNewline]
 * @returns {number}
 */
function colonBefore(text, from, allowNewline = false) {
  let newlines = 0
  let at = from - 1
  while (at >= 0) {
    const char = text[at]
    if (char === ' ' || char === '\t' || char === '*' || char === '_') {
      at--
    } else if (allowNewline && char === '\r') {
      at--
    } else if (allowNewline && char === '\n') {
      if (++newlines > 1) return -1
      at--
    } else {
      break
    }
  }
  return at >= 0 && text[at] === ':' ? at : -1
}

/**
 * Whether `tokens` contain a finite predicate inside `[start, end)`.
 * @param {UdToken[]} tokens
 * @param {number} start
 * @param {number} end
 * @returns {boolean}
 */
function hasFinitePredicate(tokens, start, end) {
  return tokens.some(
    (token) =>
      token.start >= start &&
      token.end <= end &&
      (token.upos === 'VERB' || (token.upos === 'AUX' && deprelBase(token) === 'cop')),
  )
}

/**
 * Start offset of a detachable comma/semicolon lead-in phrase ending at `colonAt` whose removal
 * alongside `cutEnd` leaves a complete finite clause before it, or -1 if none qualifies.
 * @param {Sentence} sentence
 * @param {ScorchContext} context
 * @param {number} colonAt
 * @param {number} cutEnd
 * @returns {number}
 */
function colonLeadInStart(sentence, context, colonAt, cutEnd) {
  const { masked, quotes } = context
  if (!SENTENCE_END_PUNCT.test(masked.slice(cutEnd, sentence.end))) return -1
  const leadStart = leftClauseSep(masked, colonAt, sentence.start)
  if (leadStart < sentence.start) return -1
  if (
    quotes.some(
      ([from, to]) =>
        (from > leadStart && from < cutEnd && to > cutEnd) ||
        (from < leadStart && to > leadStart && to < cutEnd),
    )
  )
    return -1
  const prefix = { start: sentence.start, end: leadStart }
  if (belowFloors(remnant(prefix, context, []))) return -1
  const tokens = sentenceTokens(context, sentence)
  if (tokens.length > 0 && !hasFinitePredicate(tokens, sentence.start, leadStart)) return -1
  const verdict = partialVerdict(
    sentence,
    context,
    [{ start: leadStart, end: cutEnd }],
    [[leadStart, cutEnd]],
  )
  return verdict.below || verdict.dangling ? -1 : leadStart
}

export { clauseVerdict, colonBefore, colonLeadInStart, extendCommaClauses }
