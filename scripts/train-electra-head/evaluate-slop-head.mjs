// Holdout evaluation stays separate from training, calibration, and prototype pruning.
import { readFileSync, writeFileSync } from 'node:fs'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
// biome-ignore lint/performance/noNamespaceImport: the parser loader requires the transformers namespace
import * as transformers from '@huggingface/transformers'
import { configureTransformers, loadTokenizer } from '../../src/cut/model.js'
import { prototypePrior, unpackPrototypeBank } from '../../src/scorch/prototypes.js'
import { loadUdParser } from '../../src/scorch/ud.js'
import { decodeSlopHead, unpackSlopHead } from '../../src/scorch/ud-slop-head.js'
import { mutateCase } from '../lab-paraphrase.js'
import { LABELS } from './dataset.mjs'

const CORPUS = JSON.parse(
  readFileSync(new URL('../lab-paraphrase-corpus.json', import.meta.url), 'utf8'),
)
const DOMAIN = {
  lawyermaxxing: 0,
  prohibition: 0,
  indictment: 0,
  counting: 1,
  bookkeeping: 1,
  melodrama_commentary: 2,
  body_tic: 3,
}
const PACKS = {
  legal: true,
  clerical: true,
  counting: true,
  quips: true,
  melodrama: true,
  body: true,
}
const LEGACY_NARRATION_THRESHOLDS = {
  lawyermaxxing: 0.84,
  counting_bookkeeping: 0.84,
  meta_commentary: 0.86,
  body_tic: 0.91,
}

async function embedHoldout(udParse) {
  const slop = [
    ...CORPUS.slop.map((row) => ({ ...row, mutation: null })),
    ...CORPUS.slop.flatMap(mutateCase),
  ]
  const vectors = await udParse.embed([
    ...slop.map((row) => row.target),
    ...CORPUS.clean.map((row) => row.text),
  ])
  return { slop, clean: CORPUS.clean, vectors }
}

function evaluateArtifacts(holdout, rawHead, rawBank) {
  const head = unpackSlopHead(rawHead)
  const bank = unpackPrototypeBank(rawBank)
  const narration = head.narrationThresholds ?? LEGACY_NARRATION_THRESHOLDS
  const counts = {
    baseHits: 0,
    baseTotal: 0,
    paraphraseHits: 0,
    paraphraseTotal: 0,
    dialogueHits: 0,
    dialogueTotal: 0,
    cleanDialogueFp: 0,
    cleanNarrationFp: 0,
    prototypeCleanFp: 0,
  }
  const byLabel = Object.fromEntries(
    LABELS.slice(0, 4).map((label) => [label, { hits: 0, total: 0 }]),
  )
  holdout.slop.forEach((row, idx) => {
    const probs = decodeSlopHead(holdout.vectors[idx], head)
    const label = LABELS[DOMAIN[row.category]]
    const thresholds = row.mode === 'dialogue' ? head.thresholds : narration
    const hit = Number(probs[label] >= thresholds[label])
    byLabel[label].hits += hit
    byLabel[label].total++
    const kind = row.mutation === null ? 'base' : 'paraphrase'
    counts[`${kind}Hits`] += hit
    counts[`${kind}Total`]++
    if (row.mode === 'dialogue') {
      counts.dialogueHits += hit
      counts.dialogueTotal++
    }
  })
  holdout.clean.forEach((_, idx) => {
    const vec = holdout.vectors[holdout.slop.length + idx]
    const probs = decodeSlopHead(vec, head)
    counts.cleanDialogueFp += Number(
      LABELS.slice(0, 4).some((label) => probs[label] >= head.thresholds[label]),
    )
    counts.cleanNarrationFp += Number(
      LABELS.slice(0, 4).some((label) => probs[label] >= narration[label]),
    )
    counts.prototypeCleanFp += Number(
      Boolean(prototypePrior(vec, bank, PACKS, { inDialogue: true })),
    )
  })
  return { ...counts, cleanTotal: holdout.clean.length, byLabel }
}

async function main() {
  configureTransformers(transformers)
  const tokenizer = await loadTokenizer(transformers)
  const udParse = await loadUdParser(transformers, tokenizer)
  const holdout = await embedHoldout(udParse)
  const asset = (name) =>
    JSON.parse(
      readFileSync(
        new URL(`../../3rdparty/redpen-ud-electra-small-q8/${name}.json`, import.meta.url),
        'utf8',
      ),
    )
  const report = evaluateArtifacts(holdout, asset('slop-head'), asset('prototypes'))
  const out = process.argv.find((arg) => arg.startsWith('--out='))
  if (out) writeFileSync(out.slice(6), `${JSON.stringify(report, null, 2)}\n`)
  console.log(JSON.stringify(report, null, 2))
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main()
export { embedHoldout, evaluateArtifacts }
