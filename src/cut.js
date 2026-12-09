import { DEFAULT_OPAQUE, DEFAULT_WORDS, splitList } from './lists.js'
import { maskMarkup, pruneEmptyTags, removeText, scanMarkup } from './markup.js'
import { blankRanges, mergeRanges, pieces, sentences, subtractRanges } from './text.js'

export { pieces, sentences }

export const DEFAULTS = Object.freeze({
  threshold: 0.95,
  maxCutFraction: 0.3,
  cutSentences: true,
  cutTails: true,
  scorchFallback: 0.35,
  words: DEFAULT_WORDS,
  opaqueTags: DEFAULT_OPAQUE,
})

const MIN_WORDS_KEPT = 3
const SPAN_FLOOR = 0.5
const STILL_SLOP = 0.7
const HAS_WORD = /[\p{L}\p{N}]/u
const STATUS_LINE = /^\s*\[[^\]]*\]\s*$/u
const FIELD_LABEL = /^\s*[A-Za-z][A-Za-z0-9 _-]{0,40}:/u
const ESCAPE = /[.*+?^${}()|[\]\\]/g
const TAIL_PUNCTUATION = new Set([',', ';', '—', '–'])
const CLAUSE_OPENERS = new Set([
  'and', 'but', 'or', 'nor', 'so', 'yet',
  'as', 'while', 'when', 'whenever', 'because', 'before', 'after', 'until', 'till', 'since', 'though', 'although', 'if', 'unless', 'whereas', 'once',
])
const OPENING_QUOTES = new Set(['“', '«'])
const CLOSING_QUOTES = new Set(['”', '»'])
const MARKUP = new Set(['*', '_', '"', ...OPENING_QUOTES, ...CLOSING_QUOTES])

function statusRanges(text) {
  const found = []
  let lineStart = 0
  for (const line of text.split('\n')) {
    if (STATUS_LINE.test(line)) found.push([lineStart, lineStart + line.length])
    lineStart += line.length + 1
  }
  return found
}

function labelRanges(text) {
  const found = []
  let lineStart = 0
  for (const line of text.split('\n')) {
    const match = line.match(FIELD_LABEL)
    if (match) found.push([lineStart, lineStart + match[0].length])
    lineStart += line.length + 1
  }
  return found
}

function quoteRanges(text) {
  const found = []
  let lineStart = 0
  for (const line of text.split('\n')) {
    let open = -1
    for (let at = 0; at < line.length; at++) {
      const char = line[at]
      if (char === '"') {
        if (open < 0) open = at
        else {
          found.push([lineStart + open, lineStart + at + 1])
          open = -1
        }
      } else if (OPENING_QUOTES.has(char)) {
        if (open < 0) open = at
      } else if (CLOSING_QUOTES.has(char) && open >= 0) {
        found.push([lineStart + open, lineStart + at + 1])
        open = -1
      }
    }
    if (open >= 0) found.push([lineStart + open, lineStart + line.length])
    lineStart += line.length + 1
  }
  return found
}

function core(text, sentence) {
  const edge = char => MARKUP.has(char) || /\s/u.test(char)
  let { start, end } = sentence
  while (start < end && edge(text[start])) start++
  while (end > start && edge(text[end - 1])) end--
  return { start, end, lead: start - sentence.start, trail: sentence.end - end }
}

const hot = piece => piece.prob >= SPAN_FLOOR

function tailOf(scored) {
  const words = scored.filter(piece => piece.word)
  const w = words.findIndex(hot)
  if (w < MIN_WORDS_KEPT || !words.slice(w).every(hot)) return null
  const first = words[w]
  const before = scored[scored.indexOf(first) - 1]
  const end = words.at(-1).end
  if (before && TAIL_PUNCTUATION.has(before.text)) return { start: before.start, end }
  if (CLAUSE_OPENERS.has(first.text.toLowerCase())) return { start: first.start, end }
  return null
}

async function readsClean(text, score) {
  return (await score(text)).every(piece => !piece.word || piece.prob < STILL_SLOP)
}

async function modelSentence(body, score, settings) {
  const scored = await score(body)
  const words = scored.filter(piece => piece.word)
  const hotWords = words.filter(hot)
  if (!hotWords.length) return null
  const top = Math.max(...hotWords.map(piece => piece.prob))
  if (top < settings.threshold) return null
  const whole = settings.cutSentences ? { kind: 'sentence', score: top } : null
  if (hotWords.length === words.length) return whole

  const tail = settings.cutTails ? tailOf(scored) : null
  if (tail && (await readsClean(body.slice(0, tail.start) + body.slice(tail.end), score))) return { kind: 'tail', score: top, ...tail }
  return hotWords.length * 2 > words.length ? whole : null
}

function sentenceRange(text, sentence, inner) {
  const balanced = inner.lead === inner.trail
  let start = balanced ? sentence.start : inner.start
  let end = balanced ? sentence.end : inner.end
  if (!balanced && inner.lead && !inner.trail) {
    while (text[end] === ' ') end++
    return { start, end }
  }
  let space = end
  while (text[space] === ' ') space++
  if (space > end && text[space] !== undefined && text[space] !== '\n' && !(inner.trail && !balanced)) return { start, end: space }
  while (start > 0 && text[start - 1] === ' ') start--
  return { start, end }
}

function tailRange(text, start, end) {
  while (start > 0 && text[start - 1] === ' ') start--
  return { start, end }
}

function tidy(text) {
  return text
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function matcher(words) {
  const unique = [...new Set(words)].sort((a, b) => b.length - a.length)
  if (!unique.length) return null
  return new RegExp(`\\b(?:${unique.map(word => word.replace(ESCAPE, '\\$&')).join('|')})\\b`, 'giu')
}

// Rescan without opaque tags: the scorch lane has already pruned with the configured list.
function clean(text, opaqueTags = []) {
  const { markupRanges, rawRanges } = scanMarkup(text, { opaqueTags })
  const scrub = (fragment, start, end) => {
    let out = fragment
      .replace(/"[ \t]*"/g, '')
      .replace(/“[ \t]*”/gu, '')
      .replace(/«[ \t]*»/gu, '')
      .replace(/[ \t]{2,}/g, ' ')
      .replace(/[ \t]+([,.;:!?…])/gu, '$1')
      .replace(/[ \t]+\n/g, '\n')
    if (start === 0) out = out.replace(/^[ \t\n]+/u, '')
    if (end === text.length) out = out.replace(/[ \t\n]+$/u, '')
    return out
  }
  const parts = []
  let at = 0
  for (const [start, end] of mergeRanges([...markupRanges, ...rawRanges])) {
    parts.push(scrub(text.slice(at, start), at, start), text.slice(start, end))
    at = end
  }
  parts.push(scrub(text.slice(at), at, text.length))
  return parts.join('')
}

function guardRanges(scan, unclosed, ranges = []) {
  return mergeRanges([...scan.rawRanges, ...unclosed, ...ranges])
}

function modelContext(text, settings) {
  const scan = scanMarkup(text, { opaqueTags: settings.opaqueTags })
  const unclosed = scan.tags.filter(tag => tag.unclosed).map(tag => [tag.openEnd, text.length])
  const masked = blankRanges(maskMarkup(text, { hideOpaque: true, opaqueTags: settings.opaqueTags }), unclosed)
  const statuses = statusRanges(masked)
  const quotes = quoteRanges(masked)
  const narration = blankRanges(masked, [...statuses, ...quotes])
  const guarded = guardRanges(scan, unclosed, [...scan.opaqueRanges, ...quotes, ...statuses])
  return { scan, unclosed, masked, statuses, quotes, narration, guarded }
}

async function modelDecide(sentence, context, settings, score) {
  const inner = core(context.narration, sentence)
  const body = context.narration.slice(inner.start, inner.end)
  if (!HAS_WORD.test(body)) return null
  const decision = await modelSentence(body, score, settings)
  if (!decision) return null
  const range = decision.kind === 'sentence'
    ? sentenceRange(context.narration, sentence, inner)
    : tailRange(context.narration, inner.start + decision.start, inner.start + decision.end)
  if (range.end <= range.start) return null
  return { kind: decision.kind, score: decision.score, ranges: [[range.start, range.end]] }
}

function scorchContext(text, settings) {
  const words = splitList(settings.words)
  if (!words.length) return null
  const pattern = matcher(words)
  if (!pattern) return null

  const opaqueTags = settings.opaqueTags ?? []
  const scan = scanMarkup(text, { opaqueTags })
  const unclosed = scan.tags.filter(tag => tag.unclosed).map(tag => [tag.openEnd, text.length])
  const masked = blankRanges(maskMarkup(text, { opaqueTags }), [...statusRanges(text), ...unclosed])
  const labels = labelRanges(masked)
  const matches = [...masked.matchAll(pattern)].map(match => ({
    start: match.index,
    end: match.index + match[0].length,
  })).filter(match => !labels.some(([start, end]) => match.start < end && start < match.end))
  if (!matches.length) return null

  return {
    scan,
    masked,
    labels,
    matches,
    found: pieces(masked).filter(piece => piece.word),
    fallback: settings.scorchFallback ?? 0.35,
    guarded: guardRanges(scan, unclosed),
  }
}

function scorchDecide(sentence, context) {
  const { matches, found, labels } = context
  const inSentence = matches.filter(match => match.start < sentence.end && sentence.start < match.end)
  if (!inSentence.length) return null
  const wordPieces = found.filter(piece => piece.start >= sentence.start && piece.end <= sentence.end)
  if (!wordPieces.length) return null
  const removed = wordPieces.filter(piece => inSentence.some(match => piece.start >= match.start && piece.end <= match.end)).length
  if (!removed) return null
  const remaining = wordPieces.length - removed
  const whole = removed / wordPieces.length >= context.fallback || remaining < MIN_WORDS_KEPT
  const ranges = whole
    ? subtractRanges([[sentence.start, sentence.end]], mergeRanges([...labels, ...context.guarded]))
    : inSentence.map(match => [match.start, match.end])
  return { whole, ranges }
}

async function sentenceDecisions(text, settings, lane) {
  const context = lane.context(text, settings)
  if (!context) return null
  const planned = []
  for (const sentence of sentences(context.masked)) {
    const decision = await lane.decide(sentence, context, settings)
    if (!decision) continue
    const { ranges } = decision
    if (!ranges.length) continue
    if (ranges.some(([start, end]) => context.guarded.some(([from, to]) => start < to && from < end))) continue
    planned.push(decision)
  }
  return { context, planned }
}

const modelLane = score => ({
  context: modelContext,
  decide: (sentence, context, settings) => modelDecide(sentence, context, settings, score),
})

const scorchLane = {
  context: scorchContext,
  decide: scorchDecide,
}

async function modelCuts(text, score, settings) {
  if (!settings.cutSentences && !settings.cutTails) return []

  const found = await sentenceDecisions(text, settings, modelLane(score))
  if (!found) return []
  const { context, planned } = found

  const size = (context.narration.match(/[\p{L}\p{N}]/gu) ?? []).length
  const budget = size * settings.maxCutFraction
  const accepted = []
  let spent = 0
  for (const cut of planned.sort((a, b) => b.score - a.score || a.ranges[0][0] - b.ranges[0][0])) {
    const [start, end] = cut.ranges[0]
    const cost = (context.narration.slice(start, end).match(/[\p{L}\p{N}]/gu) ?? []).length
    if (spent + cost > budget) continue
    spent += cost
    accepted.push(cut)
  }
  return accepted
}

async function scorchCuts(text, settings) {
  const found = await sentenceDecisions(text, settings, scorchLane)
  if (!found) return { text, cuts: [] }
  const { context, planned } = found

  // Keep the last sentence when removal would take every word, so redpen never reverts the whole reply.
  const collected = mergeRanges(planned.flatMap(entry => entry.ranges))
  const covered = context.found.every(piece => collected.some(([start, end]) => piece.start >= start && piece.end <= end))
  if (covered) {
    const last = planned.findLast(entry => entry.whole && entry.ranges.length)
    if (last) last.ranges = []
  }

  const removals = planned.flatMap(entry => entry.ranges)
  if (!removals.length) return { text, cuts: [] }

  const ranges = mergeRanges(removals)
  const cuts = ranges
    .map(([start, end]) => ({ kind: 'scorch', removed: text.slice(start, end).trim() }))
    .filter(cut => cut.removed)
  if (!cuts.length) return { text, cuts: [] }
  const removed = removeText(text, ranges, context.scan.markupRanges)
  return { text: clean(pruneEmptyTags(removed, { opaqueTags: settings.opaqueTags })), cuts }
}

export async function redpen(text, score, settings = DEFAULTS) {
  const config = { ...DEFAULTS, ...settings }
  let model
  try {
    model = await modelCuts(text, score, config)
  } catch (error) {
    console.error('redpen: scorer failed', error)
    return { text, cuts: [] }
  }

  const scan = scanMarkup(text, { opaqueTags: config.opaqueTags })
  const intermediate = model.length ? removeText(text, model.map(cut => cut.ranges[0]), scan.markupRanges) : text
  const scorched = await scorchCuts(intermediate, config)
  const cuts = [
    ...model.map(cut => ({
      kind: cut.kind,
      score: cut.score,
      removed: text.slice(cut.ranges[0][0], cut.ranges[0][1]).trim(),
    })),
    ...scorched.cuts,
  ]
  if (!cuts.length) return { text, cuts: [] }

  const result = tidy(pruneEmptyTags(scorched.text, { opaqueTags: config.opaqueTags }))
  if (!result) return { text, cuts: [] }
  if (!HAS_WORD.test(result) && HAS_WORD.test(text)) return { text, cuts: [] }
  if (result === text) return { text, cuts: [] }
  return { text: result, cuts }
}
