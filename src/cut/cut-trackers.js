// @ts-strict

/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').Match} Match */
/** @typedef {import('../core/types.js').ScorchDecision} ScorchDecision */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {ReturnType<typeof trackerFields>[number]} Field */

import { trackerFields, trackerSuffix } from '../core/markup-trackers.js'
import { dropRanges } from '../core/markup-scan.js'
import { isStopWord, mergeRanges, segmentWords, sentences } from '../core/text.js'
import { scorchMatches } from './cut-scorch-match.js'
import { matchIgnored, tropeHit } from './cut-scorch-matchers.js'

const TERMINAL = /[.!?…]+$/u
const SPACE = /[ \t]/u
const SENTENCE_END = /[.!?…]/u
const SEPARATOR = /[,;—–]/u

/** @param {string} value @param {Match} hit */
function sentenceEnd(value, hit) {
  const before = value.slice(0, hit.start).trimEnd()
  if (before && !SENTENCE_END.test(before.at(-1) ?? '')) return -1
  let { end } = hit
  while (end < value.length && SENTENCE_END.test(value[end])) end++
  if (end === value.length || SENTENCE_END.test(value[end - 1])) return end
  return SEPARATOR.test(value[end]) ? end + 1 : -1
}

/**
 * @param {string} value
 * @param {Match} hit
 * @param {number} fallback
 * @returns {Range | undefined}
 */
function sentenceFallback(value, hit, fallback) {
  const sentence = sentences(value).find((part) => part.start <= hit.start && hit.end <= part.end)
  if (!sentence) return
  const words = segmentWords(value.slice(sentence.start, sentence.end))
  if (words.length === 0) return
  const removed = words.filter(
    (word) => word.start >= hit.start - sentence.start && word.end <= hit.end - sentence.start,
  ).length
  if (removed / words.length < fallback) return
  return [sentence.start, sentence.end]
}

/**
 * Only validated trims and complete sentences are detachable without a dependency parse.
 * A partial sentence hit falls back to the whole sentence when enough of it is slop.
 * Keep the punctuation of a surviving clause and consume only the space at the cut.
 * @param {string} value
 * @param {Match} hit
 * @param {number} fallback
 * @returns {Range | undefined}
 */
function thoughtRange(value, hit, fallback) {
  let { start } = hit
  let end = hit.safeTrim || hit.tier === 'custom' ? hit.end : sentenceEnd(value, hit)
  if (end < 0) {
    const range = sentenceFallback(value, hit, fallback)
    if (!range) return
    const [from, to] = range
    start = from
    end = to
  }
  if (end === value.length || SENTENCE_END.test(value[end]) || SEPARATOR.test(value[end])) {
    while (start > 0 && SPACE.test(value[start - 1])) start--
  } else if (start === 0 || SPACE.test(value[start - 1])) {
    while (end < value.length && SPACE.test(value[end])) end++
  }
  return [start, end]
}

/** @param {string} value @param {Settings} settings @returns {Match | undefined} */
function suffixMatch(value, settings) {
  if (!settings.useDefaultWords || !settings.packClerical) return
  const body = value.replace(TERMINAL, '')
  const start = trackerSuffix(body)
  if (start < 0) return
  const surface = body.slice(start)
  const hit = tropeHit(start, body.length, 'tracker-suffix')
  if (matchIgnored(hit, surface, new Set(settings.ignoredKeys), new Set(), { text: value })) return
  return { ...hit, pack: 'clerical', safeTrim: true }
}

/**
 * Preserve reply indices for repeat provenance. A missing speaker contributes no evidence.
 * @param {Field} field
 * @param {string[]} priors
 * @param {Field[][]} history
 */
function thoughtHistory(field, priors, history) {
  if (!field.speaker) return []
  return history.map((fields, i) =>
    fields
      .filter(
        (other) =>
          other.kind === 'thought' &&
          other.section === field.section &&
          other.speaker === field.speaker,
      )
      .map(({ start, end }) => priors[i].slice(start, end))
      .join('\n'),
  )
}

/**
 * Field decisions never promote to a whole row. Labels and neighboring values cannot
 * satisfy the guard against leaving a thought with only punctuation or function words.
 * @param {string} text
 * @param {Settings} settings
 * @param {string[]} [priors]
 * @param {import('../core/types.js').UdParse} [udParse]
 * @returns {Promise<ScorchDecision[]>}
 */
async function trackerDecisions(text, settings, priors = [], udParse = undefined) {
  const fields = trackerFields(text).filter((field) => field.kind !== 'protected')
  if (fields.length === 0) return []
  const hasThought = fields.some((field) => field.kind === 'thought')
  const history = hasThought ? priors.map((prior) => trackerFields(prior)) : []
  const extSource =
    hasThought && settings.extendedPriors && settings.extendedPriors.length > priors.length
      ? [...settings.extendedPriors]
      : null
  const extHistory = extSource ? extSource.map((prior) => trackerFields(prior)) : null
  const decisions = await Promise.all(
    fields.map(async (field) => {
      const value = text.slice(field.start, field.end)
      if (field.kind !== 'thought') {
        const hit = suffixMatch(value, settings)
        return hit && fieldDecision(field.start, value, [hit], settings.scorchFallback)
      }
      const priorValues = thoughtHistory(field, priors, history)
      const extValues =
        extSource && extHistory ? thoughtHistory(field, extSource, extHistory) : undefined
      const scoped = {
        ...settings,
        alternateSwipes: [],
        scorchOpaque: false,
        ...(extValues ? { extendedPriors: extValues } : { extendedPriors: undefined }),
      }
      const result = await scorchMatches(value, scoped, priorValues, undefined, true, udParse)
      return result
        ? fieldDecision(field.start, value, result.kept, settings.scorchFallback)
        : undefined
    }),
  )
  return decisions.filter((decision) => decision !== undefined)
}

/**
 * @param {number} start
 * @param {string} value
 * @param {Match[]} hits
 * @returns {ScorchDecision | undefined}
 */
function fieldDecision(start, value, hits, fallback) {
  /** @type {Range[]} */
  const ranges = []
  /** @type {Match[]} */
  const matches = []
  for (const hit of hits) {
    const range = thoughtRange(value, hit, fallback)
    if (!range) continue
    ranges.push(range)
    matches.push({ ...hit, start: start + hit.start, end: start + hit.end })
  }
  if (ranges.length === 0) return
  const kept = dropRanges(value, ranges)
  if (!segmentWords(kept).some((piece) => !isStopWord(piece.text))) return
  return {
    whole: false,
    ranges: mergeRanges(ranges).map(([a, b]) => [start + a, start + b]),
    matches,
    guards: [],
  }
}

export { trackerDecisions }
