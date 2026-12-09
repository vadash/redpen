import { DEFAULT_OPAQUE, DEFAULT_WORDS } from './lists.js'
import { maskMarkup, pruneEmptyTags, removeText, scanMarkup } from './markup.js'
import { scorch } from './scorch.js'
import { pieces, sentences } from './text.js'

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
const TAIL_PUNCTUATION = new Set([',', ';', '—', '–'])
const CLAUSE_OPENERS = new Set([
  'and', 'but', 'or', 'nor', 'so', 'yet',
  'as', 'while', 'when', 'whenever', 'because', 'before', 'after', 'until', 'till', 'since', 'though', 'although', 'if', 'unless', 'whereas', 'once',
])
const OPENING_QUOTES = new Set(['“', '«'])
const CLOSING_QUOTES = new Set(['”', '»'])
const MARKUP = new Set(['*', '_', '"', ...OPENING_QUOTES, ...CLOSING_QUOTES])

function merge(ranges) {
  const merged = []
  for (const [start, end] of ranges.filter(([start, end]) => start < end).sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1)
    if (last && start <= last[1]) last[1] = Math.max(last[1], end)
    else merged.push([start, end])
  }
  return merged
}

function blank(text, ranges) {
  const parts = []
  let at = 0
  for (const [start, end] of merge(ranges)) {
    parts.push(text.slice(at, start), text.slice(start, end).replace(/[^\n]/g, ' '))
    at = end
  }
  parts.push(text.slice(at))
  return parts.join('')
}

function statusRanges(text) {
  const found = []
  let lineStart = 0
  for (const line of text.split('\n')) {
    if (/^\s*\[[^\]]*\]\s*$/u.test(line)) found.push([lineStart, lineStart + line.length])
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

async function decide(body, score, settings) {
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

async function modelCuts(text, score, settings) {
  if (!settings.cutSentences && !settings.cutTails) return []

  const scan = scanMarkup(text, { opaqueTags: settings.opaqueTags })
  const unclosed = scan.tags.filter(tag => tag.unclosed).map(tag => [tag.openEnd, text.length])
  const masked = blank(maskMarkup(text, { hideOpaque: true, opaqueTags: settings.opaqueTags }), unclosed)
  const statuses = statusRanges(masked)
  const quotes = quoteRanges(masked)
  const narration = blank(masked, [...statuses, ...quotes])
  const guarded = merge([...quotes, ...scan.opaqueRanges, ...scan.rawRanges, ...unclosed, ...statuses])
  const candidates = []

  for (const sentence of sentences(masked)) {
    const inner = core(narration, sentence)
    const body = narration.slice(inner.start, inner.end)
    if (!HAS_WORD.test(body)) continue
    const decision = await decide(body, score, settings)
    if (!decision) continue
    const range = decision.kind === 'sentence'
      ? sentenceRange(narration, sentence, inner)
      : tailRange(narration, inner.start + decision.start, inner.start + decision.end)
    if (range.end <= range.start) continue
    if (guarded.some(([start, end]) => range.start < end && start < range.end)) continue
    candidates.push({ kind: decision.kind, score: decision.score, start: range.start, end: range.end })
  }

  const size = (narration.match(/[\p{L}\p{N}]/gu) ?? []).length
  const budget = size * settings.maxCutFraction
  const accepted = []
  let spent = 0
  for (const cut of candidates.sort((a, b) => b.score - a.score || a.start - b.start)) {
    const cost = (narration.slice(cut.start, cut.end).match(/[\p{L}\p{N}]/gu) ?? []).length
    if (spent + cost > budget) continue
    spent += cost
    accepted.push(cut)
  }
  return accepted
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
  const intermediate = model.length ? removeText(text, model.map(cut => [cut.start, cut.end]), scan.markupRanges) : text
  const scorched = scorch(intermediate, config)
  const cuts = [
    ...model.map(cut => ({ kind: cut.kind, score: cut.score, removed: text.slice(cut.start, cut.end).trim() })),
    ...scorched.cuts,
  ]
  if (!cuts.length) return { text, cuts: [] }

  const result = tidy(pruneEmptyTags(scorched.text, { opaqueTags: config.opaqueTags }))
  if (!result) return { text, cuts: [] }
  if (!HAS_WORD.test(result) && HAS_WORD.test(text)) return { text, cuts: [] }
  return { text: result, cuts }
}
