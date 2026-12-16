// Training dataset and built-in prototype bank orchestrator for the 4th ELECTRA head
// and contrastive prototype matcher. Enforces zero overlap against the holdout paraphrase corpus
// and preserves template group IDs for leak-free grouped cross-validation.

import { readFileSync } from 'node:fs'
import { buildCleanNegatives } from './dataset-negatives.mjs'
import { buildCountingBookkeeping, buildLawyermaxxing } from './dataset-law-count.mjs'
import { buildBodyTics, buildMetaCommentary } from './dataset-meta-body.mjs'
import { buildNegativeAnchors, buildPositivePrototypes } from './dataset-prototypes.mjs'

const LABELS = [
  'lawyermaxxing',
  'counting_bookkeeping',
  'meta_commentary',
  'body_tic',
  'spoken_slop',
]

const NORM_PUNCT = /["'“”‘’*_,.;:!?\u2014\u2013-]+/gu
const NORM_SPACE = /\s+/gu
const LINE_SPLIT = /\r?\n/u
const OUTER_QUOTES = /^["“]|["”]$/gu
const SPOKEN_PRONOUN = /\b(?:you|your|you're|you've|you'll|i|i'm|i've|my|we|our|us|pal|kid)\b/iu
const THIRD_PERSON = /\b(?:she|he|her|his|herself|himself|they|their|themselves)\b/iu
const QUIP_LEGAL_HINT =
  /\b(?:canon|no right|no business|no position|who do you think|who gave you|what gives you|since when|how dare|aren't allowed|not your call|don't get|who put you|nobody asked|wouldn't dare|not up to you|can't decide|can't just|here's how|here's what|fair warning|full disclosure|by the book|guilty conscience|smoking gun)\b/iu

/**
 * Normalize a clause string for strict deduplication and holdout-leakage checking.
 * @param {string} text
 * @returns {string}
 */
function normalizeKey(text) {
  return text.toLowerCase().replace(NORM_PUNCT, ' ').replace(NORM_SPACE, ' ').trim()
}

/**
 * Load all normalized target and clean texts from the holdout paraphrase corpus so none ever enter training.
 * @returns {Set<string>}
 */
function loadHoldoutKeys() {
  const raw = JSON.parse(
    readFileSync(new URL('../lab-paraphrase-corpus.json', import.meta.url), 'utf8'),
  )
  /** @type {Set<string>} */
  const keys = new Set()
  for (const item of raw.slop ?? []) {
    if (item.target) keys.add(normalizeKey(item.target))
    if (item.carrierBefore) keys.add(normalizeKey(item.carrierBefore))
    if (item.carrierAfter) keys.add(normalizeKey(item.carrierAfter))
  }
  for (const item of raw.clean ?? []) {
    if (item.text) keys.add(normalizeKey(item.text))
  }
  return keys
}

/**
 * Read positive example sentences from `test/lists/cases/*.txt`, supporting both 1-field
 * (`counting.txt`, `quips.txt`) and 2/3-field (`legal.txt`, `clerical.txt`, `melodrama.txt`, `body.txt`, `## plain`) rows.
 * @param {string} file
 * @returns {string[]}
 */
function loadCasePositives(file) {
  const url = new URL(`../../test/lists/cases/${file}`, import.meta.url)
  const lines = readFileSync(url, 'utf8').split(LINE_SPLIT)
  /** @type {string[]} */
  const out = []
  let section = ''
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    if (trimmed.startsWith('## ')) {
      section = trimmed.slice(3).trim()
      continue
    }
    if (section !== 'patterns' && section !== 'extra' && section !== 'plain') continue
    const parts = line.split('\t').map((part) => part.trim())
    const sentence = parts.length >= 2 ? parts[1] : parts[0]
    if (sentence && sentence.length >= 6) out.push(sentence)
  }
  return out
}

/**
 * Deterministic Lehmer PRNG so dataset generation and splits are 100% reproducible.
 * @param {number} seed
 */
function makePrng(seed) {
  let state = (seed % 2147483646) + 1
  return () => {
    state = (state * 48271) % 2147483647
    return (state - 1) / 2147483646
  }
}

/**
 * Determine whether a list-case sentence is in spoken/dialogue register.
 * @param {string} text
 * @returns {boolean}
 */
function isSpokenCase(text) {
  if (text.includes('"') || text.includes('“')) return true
  const stripped = text.replace(OUTER_QUOTES, '')
  return SPOKEN_PRONOUN.test(stripped) && !THIRD_PERSON.test(stripped)
}

/**
 * Append labeled rows from existing list case files (`legal`, `clerical`, `counting`, `quips`, `melodrama`, `body`).
 * @param {Array<{ text: string, labels: Record<string, number>, group: string }>} raw
 */
function appendListCases(raw) {
  /** @type {readonly [string, Record<string, number>][]} */
  const caseSources = [
    ['legal.txt', { lawyermaxxing: 1 }],
    ['clerical.txt', { counting_bookkeeping: 1 }],
    ['counting.txt', { counting_bookkeeping: 1 }],
    ['melodrama.txt', { meta_commentary: 1 }],
    ['body.txt', { body_tic: 1 }],
  ]
  for (const [file, baseLabels] of caseSources) {
    loadCasePositives(file).forEach((text, idx) => {
      const spoken = isSpokenCase(text)
      raw.push({
        text: text.replace(OUTER_QUOTES, ''),
        labels: spoken ? { ...baseLabels, spoken_slop: 1 } : { ...baseLabels },
        group: `case-${file}-${idx}`,
      })
    })
  }
  loadCasePositives('quips.txt').forEach((text, idx) => {
    const clean = text.replace(OUTER_QUOTES, '')
    const spoken = isSpokenCase(text)
    const domain = QUIP_LEGAL_HINT.test(clean) ? { lawyermaxxing: 1 } : { meta_commentary: 1 }
    raw.push({
      text: clean,
      labels: spoken ? { ...domain, spoken_slop: 1 } : domain,
      group: `case-quips-${idx}`,
    })
  })
}

/**
 * Assemble the complete deduplicated, holdout-filtered training dataset with group IDs.
 */
function buildTrainingDataset() {
  const rand = makePrng(20261216)
  const holdout = loadHoldoutKeys()
  /** @type {Array<{ text: string, labels: Record<string, number>, group: string }>} */
  const raw = [
    ...buildLawyermaxxing(rand),
    ...buildCountingBookkeeping(rand),
    ...buildMetaCommentary(rand),
    ...buildBodyTics(rand),
    ...buildCleanNegatives(rand),
  ]
  appendListCases(raw)

  /** @type {Map<string, { text: string, y: number[], group: string }>} */
  const dedup = new Map()
  let leakedFiltered = 0
  for (const row of raw) {
    const key = normalizeKey(row.text)
    if (!key || key.length < 4) continue
    if (holdout.has(key)) {
      leakedFiltered++
      continue
    }
    const existing = dedup.get(key)
    const y = LABELS.map((label) => (row.labels[label] ? 1 : 0))
    if (existing) {
      for (let i = 0; i < LABELS.length; i++) existing.y[i] = Math.max(existing.y[i], y[i])
    } else {
      dedup.set(key, { text: row.text, y, group: row.group })
    }
  }
  return { rows: [...dedup.values()], leakedFiltered }
}

/**
 * Curated canonical prototype bank (strictly disjoint from holdout benchmark).
 */
function buildPrototypeSpecs() {
  const holdout = loadHoldoutKeys()
  const positive = buildPositivePrototypes().filter((item) => !holdout.has(normalizeKey(item.text)))
  const negative = buildNegativeAnchors()
    .filter((text) => !holdout.has(normalizeKey(text)))
    .map((text, idx) => ({ id: `clean-${idx + 1}`, text }))
  return { positive, negative }
}

export { LABELS, buildPrototypeSpecs, buildTrainingDataset, makePrng, normalizeKey }
