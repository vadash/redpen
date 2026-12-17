// Training dataset and built-in prototype bank orchestrator for the 4th ELECTRA head
// and contrastive prototype matcher. Enforces zero overlap against the holdout paraphrase corpus
// and preserves template group IDs for leak-free grouped cross-validation.

import { readFileSync } from 'node:fs'
import { loadEpubRows, loadJsonl } from './dataset-corpora.mjs'
import { tropeGroup } from './dataset-groups.mjs'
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
const SPOKEN_PRONOUN = /\b(?:you|your|you're|you've|you'll|we|our|us|pal|kid)\b/iu
const CASE_PADDING = /today now|there today/iu
const THIRD_PERSON = /\b(?:she|he|her|his|herself|himself|they|their|themselves)\b/iu
const SPOKEN_FRAGMENT =
  /^(?:logged|filed|noted|recorded|archived|cataloged|entered|duly noted|duly archived|case closed|motion denied|objection|overruled|sustained|strike\b|for the record|let the record|rules are rules|it(?:'s| is| was) (?:just )?(?:basic |simple )?(?:arithmetic|math)|that(?:'s| is| was) (?:a new |strictly |completely )?(?:rule|law|illegal|unlawful|arithmetic|not nothing)|no (?:exceptions|appeals|loopholes)|effective immediately)/iu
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
    for (const prior of item.priors ?? []) keys.add(normalizeKey(prior))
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
    if (trimmed.startsWith('## ')) {
      section = trimmed.slice(3).trim()
      continue
    }
    if (!trimmed || trimmed.startsWith('#')) continue
    if (section !== 'patterns' && section !== 'extra' && section !== 'plain') continue
    const parts = line.split('\t').map((part) => part.trim())
    const sentence = parts.length >= 2 ? parts[1] : parts[0]
    if (sentence && sentence.length >= 6 && !CASE_PADDING.test(sentence)) out.push(sentence)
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
  const stripped = text.replace(OUTER_QUOTES, '').trim()
  if (THIRD_PERSON.test(stripped)) return false
  return SPOKEN_PRONOUN.test(stripped) || SPOKEN_FRAGMENT.test(stripped)
}

/**
 * Clean fiction retains document or chapter groups; positive variants share trope families.
 * @param {Array<{ text: string, labels: Record<string, number>, group: string }>} raw
 */
function appendRealCorpora(raw) {
  for (const row of [...loadJsonl('corpus-human-fiction.jsonl'), ...loadEpubRows()]) {
    const text = String(row.text ?? '')
    const group = `real-hum-${String(row.group ?? 'doc')}`
    if (text) raw.push({ text, labels: {}, group })
  }
  for (const row of loadJsonl('corpus-ai-slop.jsonl')) {
    const text = String(row.text ?? '')
    const group = `real-ai-${String(row.group ?? 'doc')}`
    const labelList = Array.isArray(row.labels) ? row.labels : []
    /** @type {Record<string, number>} */
    const labels = {}
    for (const name of labelList) labels[String(name)] = 1
    if (text && Object.keys(labels).length > 0) raw.push({ text, labels, group })
  }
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
      const domain = normalizeKey(text) === 'a beat' ? { meta_commentary: 1 } : baseLabels
      raw.push({
        text: text.replace(OUTER_QUOTES, ''),
        labels: spoken ? { ...domain, spoken_slop: 1 } : { ...domain },
        group: `case-${file}-${idx}`,
      })
    })
  }
  loadCasePositives('quips.txt').forEach((text, idx) => {
    const clean = text.replace(OUTER_QUOTES, '')
    const spoken = isSpokenCase(text)
    const domain = QUIP_LEGAL_HINT.test(clean)
      ? { lawyermaxxing: 1, meta_commentary: 0 }
      : { lawyermaxxing: 0, meta_commentary: 1 }
    raw.push({
      text: clean,
      labels: spoken ? { ...domain, spoken_slop: 1 } : domain,
      group: `case-quips-${idx}`,
    })
  })
}

/**
 * Duplicate positives can union labels, but a clean/slop collision is a curation error.
 * @param {{ y: number[], group: string }} existing
 * @param {number[]} y
 * @param {{ text: string, group: string }} row
 */
function mergeLabels(existing, y, row) {
  if (existing.y.some(Boolean) !== y.some(Boolean)) {
    throw new Error(`Conflicting clean/slop labels: ${row.text} (${existing.group}, ${row.group})`)
  }
  for (let i = 0; i < LABELS.length; i++) existing.y[i] = Math.max(existing.y[i], y[i])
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
  appendRealCorpora(raw)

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
      mergeLabels(existing, y, row)
    } else {
      const group =
        y.some(Boolean) && !row.group.startsWith('trope-')
          ? tropeGroup(row.text, row.group)
          : row.group
      dedup.set(key, { text: row.text, y, group })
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
