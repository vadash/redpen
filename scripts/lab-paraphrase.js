// @ts-strict

// Anti-benchmaxxing evaluation harness: holdout slop recall, deterministic paraphrase mutations, clean fiction FP rate, and tag/empty safety.

import { readFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { scanMarkup } from '../src/core/markup-scan.js'
import { HAS_WORD, blankRanges } from '../src/core/text.js'
import { DEFAULTS, redpen } from '../src/cut/cut.js'
import { loadScorer } from '../src/cut/model.js'

/** @typedef {import('../src/core/types.js').Range} Range */
/** @typedef {import('../src/core/types.js').Score} Score */
/** @typedef {import('../src/core/types.js').Settings} Settings */
/** @typedef {'lawyermaxxing' | 'prohibition' | 'counting' | 'bookkeeping' | 'indictment' | 'body_tic' | 'melodrama_commentary'} SlopCategory */
/** @typedef {'clean_dialogue' | 'clean_boundaries' | 'clean_numbers' | 'clean_actions' | 'clean_narration' | 'clean_markup'} CleanCategory */
/** @typedef {{ id: string, category: SlopCategory, mode: 'narration' | 'dialogue', carrierBefore?: string, target: string, carrierAfter?: string, tags?: [string, string], priors?: string[] }} SlopCase */
/** @typedef {{ id: string, category: CleanCategory, text: string }} CleanCase */
/** @typedef {'tense' | 'pronoun_name' | 'quote_wrap' | 'punct_markdown' | 'synonym'} MutationKind */

const CORPUS = /** @type {{ slop: readonly SlopCase[], clean: readonly CleanCase[] }} */ (
  JSON.parse(readFileSync(new URL('./lab-paraphrase-corpus.json', import.meta.url), 'utf8'))
)
const SLOP_CASES = CORPUS.slop
const CLEAN_CASES = CORPUS.clean
/** @typedef {{ id: string, baseId: string, category: SlopCase['category'], mode: 'narration' | 'dialogue', mutation: MutationKind | null, carrierBefore: string, target: string, carrierAfter: string, tags?: [string, string], priors?: string[] }} EvalCase */
/** @typedef {{ hits: number, total: number, rate: number }} RateStat */

const WORD_SEGMENTER = new Intl.Segmenter('en', { granularity: 'word' })
const RECALL_THRESHOLD = 0.7

/** @type {readonly [string, string][]} */
const TENSE_PAIRS = [
  ["don't", "didn't"],
  ['do not', 'did not'],
  ["can't", "couldn't"],
  ['cannot', 'could not'],
  ['that is', 'that was'],
  ['it is', 'it was'],
  ['we are', 'we were'],
  ['you are', 'you were'],
  ['i am', 'i was'],
  ['opens', 'opened'],
  ['closes', 'closed'],
  ['makes', 'made'],
  ['turns', 'turned'],
  ['goes', 'went'],
  ['counts', 'counted'],
  ['files', 'filed'],
  ['logs', 'logged'],
  ['notes', 'noted'],
  ['keeps', 'kept'],
  ['hates', 'hated'],
  ['knows', 'knew'],
  ['stands', 'stood'],
  ['becomes', 'became'],
  ['parts', 'parted'],
  ['drops', 'dropped'],
  ['blanches', 'blanched'],
  ['tightens', 'tightened'],
  ['leaves', 'left'],
  ['kisses', 'kissed'],
  ['lies', 'lied'],
  ['hides', 'hid'],
  ['takes', 'took'],
  ['calls', 'called'],
  ['waits', 'waited'],
  ['walks', 'walked'],
  ['throws', 'threw'],
  ['is', 'was'],
  ['are', 'were'],
]

/** @type {readonly [string, string][]} */
const PRONOUN_NAME_PAIRS = [
  ['her knuckles', "Mara's knuckles"],
  ['his knuckles', "Devon's knuckles"],
  ["Mara's fingers", 'her fingers'],
  ["Clara's jaw", 'her jaw'],
  ["Devon's fist", 'his fist'],
  ['her mouth', "Clara's mouth"],
  ['his lips', "Marcus's lips"],
  ['his jaw', "Tomas's jaw"],
  ['his thumb', "Devon's thumb"],
  ['her breath', "Elena's breath"],
  ['her whole face', "Nadia's whole face"],
  ['she counted', 'Elena counted'],
  ['he counted', 'Tomas counted'],
  ['she did not', 'Mara did not'],
  ['she filed', 'Nadia filed'],
  ['she entered', 'Clara entered'],
  ['she cataloged', 'Mara cataloged'],
  ['Elena was', 'she was'],
  ['he moved', 'Devon moved'],
  ['he hated', 'Devon hated'],
  ['she knew', 'Clara knew'],
  ['I counted', 'Mara counted'],
  ['I just made', 'Elena just made'],
  ['my ledger', "Devon's ledger"],
  ['my verdict', "Tomas's verdict"],
  ['your knuckles', "Devon's knuckles"],
  ['her voice', "Nadia's voice"],
  ['his mind', "Tomas's mind"],
]

/** @type {readonly [string, string][]} */
const SYNONYM_PAIRS = [
  ['rules', 'policies'],
  ['rule', 'statute'],
  ['law', 'ordinance'],
  ['made', 'decreed'],
  ['invented', 'fabricated'],
  ['counted', 'tallied'],
  ['opens', 'parts'],
  ['opened', 'parted'],
  ['closes', 'shuts'],
  ['closed', 'snapped shut'],
  ['three', 'twenty-seven'],
  ['two', 'fourteen'],
  ['four', 'nineteen'],
  ['five', 'thirty-two'],
  ['six', 'twenty-three'],
  ['seven', 'eighteen'],
  ['twice', 'nineteen times'],
  ['white', 'chalky'],
  ['pale', 'ashen'],
  ['knuckles', 'fingers'],
  ['ledger', 'spreadsheet'],
  ['arithmetic', 'math'],
  ['illegal', 'unlawful'],
  ['logged', 'recorded'],
  ['filed', 'cataloged'],
  ['noted', 'marked'],
  ['archived', 'indexed'],
  ['record', 'dossier'],
  ['verdict', 'ruling'],
  ['format', 'protocol'],
  ['canon', 'precedent'],
  ['anger', 'fury'],
  ['fear', 'dread'],
  ['relief', 'calm'],
  ['smirk', 'sneer'],
  ['mouth', 'lips'],
]

const EMPHASIS_TARGET =
  /\b(rule|rules|law|illegal|arithmetic|verdict|canon|statute|format|counted|count|three|four|five|six|seven|twice|filed|logged|noted|recorded|archived|ledger|knuckles|fingers|white|chalky|mouth|lips|jaw|anger|fear|beat|just|never|always|scary|worse|silence|midnight|kitchen|porch)\b/iu
const COMMA_GAP = /, /gu
const EMDASH_GAP = /\u2014/gu
const SENTENCE_GAP = /\. (?=[A-Z])/gu
const OUTER_QUOTES = /^["\u201c](.+)["\u201d]$/su
const REGEX_META = /[.*+?^${}()|[\]\\]/gu
const HAS_UPPER = /[A-Z]/u

/**
 * Escape literal text for RegExp construction.
 * @param {string} value
 * @returns {string}
 */
function escapeRegex(value) {
  return value.replace(REGEX_META, '\\$&')
}

/**
 * Match the letter casing of a replaced surface word.
 * @param {string} source
 * @param {string} replacement
 * @returns {string}
 */
function matchCase(source, replacement) {
  if (source === source.toUpperCase() && HAS_UPPER.test(source)) return replacement.toUpperCase()
  const [first] = source
  if (first && first === first.toUpperCase() && first !== first.toLowerCase()) {
    return `${replacement[0].toUpperCase()}${replacement.slice(1)}`
  }
  return replacement
}

/**
 * Build a single-pass bidirectional word-boundary replacer from pairs.
 * @param {readonly [string, string][]} pairs
 * @returns {(text: string) => string}
 */
function buildBidirectionalSwapper(pairs) {
  /** @type {Map<string, string>} */
  const lookup = new Map()
  /** @type {string[]} */
  const keys = []
  for (const [left, right] of pairs) {
    const lowerLeft = left.toLowerCase()
    const lowerRight = right.toLowerCase()
    if (!lookup.has(lowerLeft)) {
      lookup.set(lowerLeft, right)
      keys.push(left)
    }
    if (!lookup.has(lowerRight)) {
      lookup.set(lowerRight, left)
      keys.push(right)
    }
  }
  keys.sort((a, b) => b.length - a.length)
  const pattern = new RegExp(
    `(?<![A-Za-z'])(?:${keys.map(escapeRegex).join('|')})(?![A-Za-z'])`,
    'giu',
  )
  return (text) =>
    text.replace(pattern, (found) => {
      const mapped = lookup.get(found.toLowerCase())
      return mapped ? matchCase(found, mapped) : found
    })
}

const swapTense = buildBidirectionalSwapper(TENSE_PAIRS)
const swapPronounName = buildBidirectionalSwapper(PRONOUN_NAME_PAIRS)
const swapSynonym = buildBidirectionalSwapper(SYNONYM_PAIRS)

/**
 * Apply punctuation and markdown emphasis jitter deterministically.
 * @param {string} text
 * @returns {string}
 */
function jitterPunctMarkdown(text) {
  let next = text
  if (COMMA_GAP.test(next)) {
    next = next.replace(COMMA_GAP, ' \u2014 ')
  } else if (EMDASH_GAP.test(next)) {
    next = next.replace(EMDASH_GAP, ', ')
  } else if (SENTENCE_GAP.test(next)) {
    next = next.replace(SENTENCE_GAP, '.\n')
  }
  let emphasized = false
  next = next.replace(EMPHASIS_TARGET, (word) => {
    if (emphasized) return word
    emphasized = true
    return `*${word}*`
  })
  if (next === text) next = `*${text}*`
  return next
}

/**
 * Wrap narration in dialogue quotes or unwrap dialogue into narration.
 * @param {SlopCase} item
 * @returns {{ target: string, mode: 'narration' | 'dialogue', carrierAfter: string } | null}
 */
function flipQuoteMode(item) {
  const after = item.carrierAfter ?? ''
  if (item.mode === 'narration') {
    const wrapped = `"${item.target}"`
    return {
      target: wrapped,
      mode: 'dialogue',
      carrierAfter: after ? `She muttered it under her breath. ${after}` : 'She muttered it.',
    }
  }
  const match = OUTER_QUOTES.exec(item.target)
  if (!match) return null
  return {
    target: match[1],
    mode: 'narration',
    carrierAfter: after,
  }
}

/**
 * Generate all deterministic paraphrase variants for one holdout slop case.
 * @param {SlopCase} item
 * @returns {EvalCase[]}
 */
function mutateCase(item) {
  /** @type {EvalCase[]} */
  const variants = []
  const baseBefore = item.carrierBefore ?? ''
  const baseAfter = item.carrierAfter ?? ''
  /** @type {Array<[MutationKind, string, 'narration' | 'dialogue', string]>} */
  const candidates = [
    ['tense', swapTense(item.target), item.mode, baseAfter],
    ['pronoun_name', swapPronounName(item.target), item.mode, baseAfter],
    ['punct_markdown', jitterPunctMarkdown(item.target), item.mode, baseAfter],
    ['synonym', swapSynonym(item.target), item.mode, baseAfter],
  ]
  const quoteFlipped = flipQuoteMode(item)
  if (quoteFlipped) {
    candidates.push([
      'quote_wrap',
      quoteFlipped.target,
      quoteFlipped.mode,
      quoteFlipped.carrierAfter,
    ])
  }
  for (const [mutation, nextTarget, nextMode, nextAfter] of candidates) {
    if (nextTarget === item.target && nextMode === item.mode) continue
    variants.push({
      id: `${item.id}::${mutation}`,
      baseId: item.id,
      category: item.category,
      mode: nextMode,
      mutation,
      carrierBefore: baseBefore,
      target: nextTarget,
      carrierAfter: nextAfter,
      tags: item.tags,
      priors: item.priors,
    })
  }
  return variants
}

/**
 * Assemble full reply text and record exact byte spans of the target and carriers.
 * @param {EvalCase} entry
 * @returns {{ text: string, targetSpan: Range, carrierSpans: Range[] }}
 */
function assembleReply(entry) {
  const openTag = entry.tags ? entry.tags[0] : ''
  const closeTag = entry.tags ? entry.tags[1] : ''
  /** @type {Range[]} */
  const carrierSpans = []
  let text = openTag
  if (entry.carrierBefore.length > 0) {
    const start = text.length
    text += entry.carrierBefore
    carrierSpans.push([start, text.length])
    text += ' '
  }
  const targetStart = text.length
  text += entry.target
  const targetEnd = text.length
  if (entry.carrierAfter.length > 0) {
    text += ' '
    const start = text.length
    text += entry.carrierAfter
    carrierSpans.push([start, text.length])
  }
  text += closeTag
  return { text, targetSpan: [targetStart, targetEnd], carrierSpans }
}

/**
 * Check markup tag balance, stray closes, and verbatim survival of remaining tags.
 * @param {string} before
 * @param {string} after
 * @returns {{ tagViolation: boolean, emptyReply: boolean }}
 */
function checkSafety(before, after) {
  const scanBefore = scanMarkup(before)
  const scanAfter = scanMarkup(after)
  const openBefore = scanBefore.tags.filter((tag) => !tag.selfClosing).length
  const closeBefore =
    scanBefore.tags.filter((tag) => !tag.selfClosing && tag.closeEnd !== null).length +
    scanBefore.strayCloses
  const openAfter = scanAfter.tags.filter((tag) => !tag.selfClosing).length
  const closeAfter =
    scanAfter.tags.filter((tag) => !tag.selfClosing && tag.closeEnd !== null).length +
    scanAfter.strayCloses
  const beforeSet = new Set(scanBefore.markupRanges.map(([a, b]) => before.slice(a, b)))
  const survivingCorrupted = scanAfter.markupRanges.some(
    ([a, b]) => !beforeSet.has(after.slice(a, b)),
  )
  const balancedBroke = openBefore === closeBefore && openAfter !== closeAfter
  const newStrays = scanAfter.strayCloses > scanBefore.strayCloses
  const newUnclosed =
    scanAfter.tags.filter((tag) => tag.unclosed).length >
    scanBefore.tags.filter((tag) => tag.unclosed).length
  const emptyReply = !HAS_WORD.test(blankRanges(after, scanAfter.markupRanges))
  return {
    tagViolation: balancedBroke || newStrays || newUnclosed || survivingCorrupted,
    emptyReply,
  }
}

/**
 * Count total and cut words inside a set of raw spans.
 * @param {string} text
 * @param {readonly Range[]} markupRanges
 * @param {readonly Range[]} cutSpans
 * @param {readonly Range[]} regionSpans
 * @returns {{ total: number, cut: number }}
 */
function countWordsInRegions(text, markupRanges, cutSpans, regionSpans) {
  let total = 0
  let cut = 0
  for (const { index, segment, isWordLike } of WORD_SEGMENTER.segment(
    blankRanges(text, markupRanges),
  )) {
    if (!isWordLike) continue
    const end = index + segment.length
    const inRegion = regionSpans.some(([a, b]) => index >= a && end <= b)
    if (!inRegion) continue
    total++
    if (cutSpans.some(([a, b]) => a <= index && b >= end)) cut++
  }
  return { total, cut }
}

/**
 * Compute percentile from a sorted numeric array.
 * @param {number[]} sorted
 * @param {number} p
 * @returns {number}
 */
function percentile(sorted, p) {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))
  return Math.round(sorted[idx] * 100) / 100
}

/**
 * Build a ratio summary object with rounded percentage.
 * @param {number} hits
 * @param {number} total
 * @returns {RateStat}
 */
function statOf(hits, total) {
  return {
    hits,
    total,
    rate: total > 0 ? Math.round((hits / total) * 10000) / 100 : 0,
  }
}

/**
 * Increment a [hits, total] counter in a Map.
 * @param {Map<string, [number, number]>} map
 * @param {string} key
 * @param {boolean} hit
 */
function bumpStat(map, key, hit) {
  const [h, t] = map.get(key) ?? [0, 0]
  map.set(key, [h + Number(hit), t + 1])
}

/**
 * Convert a counter map into a plain record of RateStats.
 * @param {Map<string, [number, number]>} map
 * @returns {Record<string, RateStat>}
 */
function mapToStats(map) {
  /** @type {Record<string, RateStat>} */
  const out = {}
  for (const [key, [hits, total]] of map) out[key] = statOf(hits, total)
  return out
}

/**
 * Convert holdout SlopCase items into base EvalCase items.
 * @param {readonly SlopCase[]} cases
 * @returns {EvalCase[]}
 */
function baseEvalCases(cases) {
  return cases.map((item) => ({
    id: item.id,
    baseId: item.id,
    category: item.category,
    mode: item.mode,
    mutation: null,
    carrierBefore: item.carrierBefore ?? '',
    target: item.target,
    carrierAfter: item.carrierAfter ?? '',
    tags: item.tags,
    priors: item.priors,
  }))
}

/**
 * Evaluate base and paraphrased slop cases and collect recall/safety tallies.
 * @param {EvalCase[]} allSlop
 * @param {Score} score
 * @param {Settings} settings
 * @param {number[]} latencies
 */
async function evaluateSlopCases(allSlop, score, settings, latencies) {
  const tally = {
    baseHits: 0,
    paraHits: 0,
    dialogueHits: 0,
    dialogueTotal: 0,
    baseDialogueHits: 0,
    baseDialogueTotal: 0,
    carrierDamaged: 0,
    tagSafetyViolations: 0,
    emptyReplyCount: 0,
  }
  /** @type {Map<string, [number, number]>} */
  const baseByCategory = new Map()
  /** @type {Map<string, [number, number]>} */
  const paraByCategory = new Map()
  /** @type {Map<string, [number, number]>} */
  const byMutation = new Map()
  /** @type {{ id: string, category: string, mode: string, target: string }[]} */
  const baseMisses = []

  for (const entry of allSlop) {
    const { text, targetSpan, carrierSpans } = assembleReply(entry)
    const beforeMarkup = scanMarkup(text).markupRanges
    const started = performance.now()
    const result = await redpen(text, score, settings, entry.priors ?? [])
    latencies.push(performance.now() - started)
    if (result.failed) throw new Error(`Scoring failed on ${entry.id}`)

    const { tagViolation, emptyReply } = checkSafety(text, result.text)
    tally.tagSafetyViolations += Number(tagViolation)
    tally.emptyReplyCount += Number(emptyReply)

    const targetWords = countWordsInRegions(text, beforeMarkup, result.spans, [targetSpan])
    const carrierWords = countWordsInRegions(text, beforeMarkup, result.spans, carrierSpans)
    const hit = targetWords.total > 0 && targetWords.cut / targetWords.total >= RECALL_THRESHOLD
    tally.carrierDamaged += Number(carrierWords.cut > 0)

    if (entry.mutation === null) {
      tally.baseHits += Number(hit)
      if (!hit) {
        baseMisses.push({
          id: entry.id,
          category: entry.category,
          mode: entry.mode,
          target: entry.target,
        })
      }
      bumpStat(baseByCategory, entry.category, hit)
      if (entry.mode === 'dialogue') {
        tally.baseDialogueTotal++
        tally.baseDialogueHits += Number(hit)
      }
    } else {
      tally.paraHits += Number(hit)
      bumpStat(paraByCategory, entry.category, hit)
      bumpStat(byMutation, entry.mutation, hit)
    }

    if (entry.mode === 'dialogue') {
      tally.dialogueTotal++
      tally.dialogueHits += Number(hit)
    }
  }

  return { tally, baseByCategory, paraByCategory, byMutation, baseMisses }
}

/**
 * Evaluate clean human fiction negatives and collect false-positive/safety tallies.
 * @param {readonly CleanCase[]} cleanCases
 * @param {Score} score
 * @param {Settings} settings
 * @param {number[]} latencies
 */
async function evaluateCleanCases(cleanCases, score, settings, latencies) {
  let cleanFpCases = 0
  let cleanCutWords = 0
  let cleanTotalWords = 0
  let tagSafetyViolations = 0
  let emptyReplyCount = 0
  /** @type {Map<string, [number, number]>} */
  const cleanByCategory = new Map()
  /** @type {{ id: string, category: string, removed: string[] }[]} */
  const cleanFps = []

  for (const clean of cleanCases) {
    const beforeMarkup = scanMarkup(clean.text).markupRanges
    const started = performance.now()
    const result = await redpen(clean.text, score, settings, [])
    latencies.push(performance.now() - started)
    if (result.failed) throw new Error(`Scoring failed on ${clean.id}`)

    const { tagViolation, emptyReply } = checkSafety(clean.text, result.text)
    tagSafetyViolations += Number(tagViolation)
    emptyReplyCount += Number(emptyReply)

    const words = countWordsInRegions(clean.text, beforeMarkup, result.spans, [
      [0, clean.text.length],
    ])
    cleanTotalWords += words.total
    cleanCutWords += words.cut
    const fp = result.cuts.length > 0
    if (fp) {
      cleanFpCases++
      cleanFps.push({
        id: clean.id,
        category: clean.category,
        removed: result.cuts.map((cut) => cut.removed),
      })
    }
    bumpStat(cleanByCategory, clean.category, fp)
  }

  return {
    cleanFpCases,
    cleanCutWords,
    cleanTotalWords,
    tagSafetyViolations,
    emptyReplyCount,
    cleanByCategory,
    cleanFps,
  }
}

/**
 * Run the full holdout + paraphrase + clean negative evaluation suite.
 * @param {Score} score
 * @param {Settings} [settings]
 */
async function runParaphraseEval(score, settings = DEFAULTS) {
  const baseCases = baseEvalCases(SLOP_CASES)
  const mutatedCases = SLOP_CASES.flatMap(mutateCase)
  const allSlop = [...baseCases, ...mutatedCases]
  /** @type {number[]} */
  const latencies = []

  const slop = await evaluateSlopCases(allSlop, score, settings, latencies)
  const clean = await evaluateCleanCases(CLEAN_CASES, score, settings, latencies)

  const sortedLatencies = [...latencies].sort((a, b) => a - b)
  const totalLatency = latencies.reduce((sum, ms) => sum + ms, 0)

  return {
    summary: {
      baseRecall: statOf(slop.tally.baseHits, baseCases.length),
      paraphraseRecall: statOf(slop.tally.paraHits, mutatedCases.length),
      dialogueRecall: statOf(slop.tally.dialogueHits, slop.tally.dialogueTotal),
      baseDialogueRecall: statOf(slop.tally.baseDialogueHits, slop.tally.baseDialogueTotal),
      cleanFpRate: statOf(clean.cleanFpCases, CLEAN_CASES.length),
      cleanWordFpRate: statOf(clean.cleanCutWords, clean.cleanTotalWords),
      carrierDamageRate: statOf(slop.tally.carrierDamaged, allSlop.length),
      tagSafetyViolations: slop.tally.tagSafetyViolations + clean.tagSafetyViolations,
      emptyReplyCount: slop.tally.emptyReplyCount + clean.emptyReplyCount,
    },
    counts: {
      baseSlop: baseCases.length,
      mutatedSlop: mutatedCases.length,
      cleanNegatives: CLEAN_CASES.length,
      totalEvaluations: allSlop.length + CLEAN_CASES.length,
    },
    byCategory: {
      base: mapToStats(slop.baseByCategory),
      paraphrase: mapToStats(slop.paraByCategory),
    },
    byMutation: mapToStats(slop.byMutation),
    byCleanCategory: mapToStats(clean.cleanByCategory),
    latencyMs: {
      p50: percentile(sortedLatencies, 0.5),
      p95: percentile(sortedLatencies, 0.95),
      mean: latencies.length > 0 ? Math.round((totalLatency / latencies.length) * 100) / 100 : 0,
      total: Math.round(totalLatency),
    },
    baseMisses: slop.baseMisses,
    cleanFps: clean.cleanFps,
  }
}

/**
 * Format a percentage stat cell.
 * @param {RateStat} stat
 * @returns {string}
 */
function fmtStat(stat) {
  return `${stat.hits}/${stat.total} (${stat.rate.toFixed(1)}%)`
}

/**
 * Render Markdown summary tables for a paraphrase evaluation report.
 * @param {Awaited<ReturnType<typeof runParaphraseEval>>} report
 * @returns {string}
 */
function formatMarkdownReport(report) {
  const { summary, byCategory, byMutation, byCleanCategory, latencyMs } = report
  const lines = [
    '## Paraphrase Benchmark Summary',
    '',
    '| Metric | Value |',
    '| --- | ---: |',
    `| Base Recall | ${fmtStat(summary.baseRecall)} |`,
    `| Paraphrase Recall | ${fmtStat(summary.paraphraseRecall)} |`,
    `| Dialogue Recall (All) | ${fmtStat(summary.dialogueRecall)} |`,
    `| Dialogue Recall (Base) | ${fmtStat(summary.baseDialogueRecall)} |`,
    `| Clean FP Rate (Cases) | ${fmtStat(summary.cleanFpRate)} |`,
    `| Clean FP Rate (Words) | ${fmtStat(summary.cleanWordFpRate)} |`,
    `| Carrier Damage Rate | ${fmtStat(summary.carrierDamageRate)} |`,
    `| Tag Safety Violations | ${summary.tagSafetyViolations} |`,
    `| Empty-Reply Count | ${summary.emptyReplyCount} |`,
    `| Latency (p50 / p95 / mean) | ${latencyMs.p50}ms / ${latencyMs.p95}ms / ${latencyMs.mean}ms |`,
    '',
    '### By Slop Category',
    '',
    '| Category | Base Recall | Paraphrase Recall |',
    '| --- | ---: | ---: |',
  ]
  for (const category of Object.keys(byCategory.base)) {
    const base = byCategory.base[category]
    const para = byCategory.paraphrase[category] ?? statOf(0, 0)
    lines.push(`| ${category} | ${fmtStat(base)} | ${fmtStat(para)} |`)
  }
  lines.push('', '### By Mutation Transform', '', '| Transform | Recall |', '| --- | ---: |')
  for (const [mutation, stat] of Object.entries(byMutation)) {
    lines.push(`| ${mutation} | ${fmtStat(stat)} |`)
  }
  lines.push('', '### Clean Negatives by Category', '', '| Category | FP Rate |', '| --- | ---: |')
  for (const [category, stat] of Object.entries(byCleanCategory)) {
    lines.push(`| ${category} | ${fmtStat(stat)} |`)
  }
  return lines.join('\n')
}

/**
 * CLI entry point for standalone benchmark execution.
 */
async function main() {
  const args = process.argv.slice(2)
  const asJson = args.includes('--json')
  const verbose = args.includes('--verbose')
  const outFlag = args.find((arg) => arg.startsWith('--out='))
  const outPath = outFlag ? outFlag.slice('--out='.length) : null
  const score = await loadScorer(await import('@huggingface/transformers'))
  const report = await runParaphraseEval(score, DEFAULTS)
  if (outPath) await writeFile(outPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8')
  if (asJson) {
    console.log(JSON.stringify(report, null, 2))
    return
  }
  console.log(formatMarkdownReport(report))
  if (verbose) {
    console.log(`\nClean FPs (${report.cleanFps.length}):`)
    for (const fp of report.cleanFps) {
      console.log(`  ${fp.id} (${fp.category}): ${JSON.stringify(fp.removed)}`)
    }
    console.log(`\nBase misses (${report.baseMisses.length}):`)
    for (const miss of report.baseMisses) {
      console.log(`  ${miss.id} [${miss.category}/${miss.mode}]: ${miss.target}`)
    }
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]
if (isMain) {
  main().catch((error) => {
    console.error('Paraphrase lab failed:', error)
    process.exit(1)
  })
}

export { formatMarkdownReport, mutateCase, runParaphraseEval }
