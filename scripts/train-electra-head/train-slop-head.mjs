// Train the JS head and prototype bank without changing the shared UD encoder or pooling contract.
import { writeFileSync } from 'node:fs'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
// biome-ignore lint/performance/noNamespaceImport: the parser loader requires the transformers namespace
import * as transformers from '@huggingface/transformers'
import { configureTransformers, loadTokenizer } from '../../src/cut/model.js'
import { loadUdParser } from '../../src/scorch/ud.js'
import { decodeSlopHead, unpackSlopHead } from '../../src/scorch/ud-slop-head.js'
import { buildTrainingDataset, makePrng } from './dataset.mjs'
import { buildPrototypeArtifact, measureQuantDrift, serializeHead } from './train-artifacts.mjs'
import {
  applyCalibration,
  calibrateModel,
  fitCalibration,
  measureMetrics,
  selectThresholds,
} from './train-calibration.mjs'
import {
  annotateRows,
  centerRows,
  contextualSpecs,
  embedContextual,
  makeStratifiedGroupFolds,
} from './train-data.mjs'
import { createTrainer, MLP_DEFAULTS } from './train-mlp.mjs'

const ENV_KEYS = {
  hidden: 'HIDDEN',
  epochs: 'EPOCHS',
  warmup: 'WARMUP',
  swa: 'SWA',
  batch: 'BATCH',
  lr: 'LR',
  weightDecay: 'WD',
  noise: 'NOISE',
  dropout: 'DROPOUT',
  mixup: 'MIXUP',
  posWeight: 'POS_WEIGHT',
  spokenPosWeight: 'SPOKEN_POS_WEIGHT',
  cleanFocal: 'CLEAN_FOCAL',
  swaLr: 'SWA_LR',
}

function configFromEnv() {
  const config = { ...MLP_DEFAULTS }
  const integerKeys = new Set(['hidden', 'epochs', 'warmup', 'swa', 'batch'])
  for (const [key, suffix] of Object.entries(ENV_KEYS)) {
    const raw = process.env[`SLOP_${suffix}`]
    if (raw !== undefined && raw !== '') {
      const value = Number(raw)
      if (Number.isFinite(value)) config[key] = integerKeys.has(key) ? Math.round(value) : value
    }
  }
  return config
}

async function embedTraining(udParse) {
  const { rows, leakedFiltered } = buildTrainingDataset()
  const start = performance.now()
  const vectors = await udParse.embed(rows.map((row) => row.text))
  const base = annotateRows(rows, vectors)
  const contexts = await embedContextual(udParse, contextualSpecs(rows))
  const embedded = [...base, ...contexts]
  console.log(
    `Embedded ${base.length} isolated + ${contexts.length} contextual clauses in ${((performance.now() - start) / 1000).toFixed(1)}s; ${leakedFiltered} holdout overlaps excluded`,
  )
  return { base, embedded, dim: vectors[0].length, leakedFiltered }
}

function runGroupedCv(embedded, dim, config = MLP_DEFAULTS, { folds = 5, seed = 2026 } = {}) {
  const split = makeStratifiedGroupFolds(embedded, folds, makePrng(999))
  const predictions = new Array(embedded.length)
  let loss = 0
  const trainer = createTrainer(config)
  split.forEach((indices, f) => {
    const valSet = new Set(indices)
    const rawTrain = embedded.filter((_, idx) => !valSet.has(idx))
    const rawVal = embedded.filter((_, idx) => valSet.has(idx))
    const centered = centerRows(rawTrain, rawVal, dim)
    const model = trainer.trainMlp(centered.train, centered.val, dim, { seed: seed + 17 * f })
    loss += model.valLoss
    const raw = serializeHead(model, centered.mean, dim, {
      thresholds: {},
      narrationThresholds: {},
    })
    const head = unpackSlopHead(raw)
    for (const idx of indices) predictions[idx] = decodeSlopHead(embedded[idx].vec, head)
    console.log(
      `Fold ${f + 1}/${folds}: train=${rawTrain.length} val=${rawVal.length} valBCE=${model.valLoss.toFixed(4)}`,
    )
  })
  return { predictions, folds: split, loss: loss / folds }
}

function calibrateCv(rows, predictions) {
  const calibration = fitCalibration(rows, predictions)
  const calibrated = applyCalibration(predictions, calibration)
  const cuts = selectThresholds(rows, calibrated)
  return { calibration, cuts, metrics: measureMetrics(rows, calibrated, cuts) }
}

async function trainArtifacts(udParse, embedded, dim, config, cv, seed = 2026) {
  const centered = centerRows(embedded, [], dim)
  const trainer = createTrainer(config)
  const model = trainer.trainMlp(centered.train, null, dim, { seed })
  const calibrated = calibrateModel(model, cv.calibration)
  const head = {
    ...serializeHead(calibrated, centered.mean, dim, cv.cuts, cv.calibration),
    training: { config, seed, datasetRows: embedded.length },
  }
  const quantDrift = measureQuantDrift(
    embedded,
    calibrated,
    centered.mean,
    head,
    trainer.predictFloat64,
  )
  const { bank, audit } = await buildPrototypeArtifact(udParse, embedded, centered.mean)
  return { head, bank, quantDrift, prototypeAudit: audit }
}

function writeArtifacts(artifacts) {
  const root = new URL('../../3rdparty/redpen-ud-electra-small-q8/', import.meta.url)
  writeFileSync(new URL('slop-head.json', root), JSON.stringify(artifacts.head))
  writeFileSync(new URL('prototypes.json', root), JSON.stringify(artifacts.bank))
}

async function main() {
  const config = configFromEnv()
  console.log(`Config: ${JSON.stringify(config)}`)
  configureTransformers(transformers)
  const tokenizer = await loadTokenizer(transformers)
  const udParse = await loadUdParser(transformers, tokenizer)
  const { base, embedded, dim, leakedFiltered } = await embedTraining(udParse)
  const rawCv = runGroupedCv(embedded, dim, config)
  const cv = calibrateCv(base, rawCv.predictions.slice(0, base.length))
  console.log(`Grouped OOF calibration-fit metrics: ${JSON.stringify(cv.metrics)}`)
  console.log(`Calibration: ${JSON.stringify(cv.calibration)}`)
  console.log(`Thresholds: ${JSON.stringify(cv.cuts)}`)
  if (process.env.SLOP_DRY_RUN === '1') return
  const artifacts = await trainArtifacts(udParse, embedded, dim, config, cv)
  writeArtifacts(artifacts)
  console.log(
    `Prototype pruning removed ${artifacts.prototypeAudit.removed.length}: ${JSON.stringify(artifacts.prototypeAudit.removed)}`,
  )
  const report = {
    config,
    datasetRows: embedded.length,
    leakedFiltered,
    cvLoss: rawCv.loss,
    ...cv,
    quantDrift: artifacts.quantDrift,
    prototypeAudit: artifacts.prototypeAudit,
    retainedPrototypes: artifacts.bank.positive.length,
    negativeAnchors: artifacts.bank.negative.length,
  }
  if (process.env.SLOP_REPORT)
    writeFileSync(process.env.SLOP_REPORT, `${JSON.stringify(report, null, 2)}\n`)
  console.log(
    `Artifacts written: ${artifacts.bank.positive.length} positive prototypes, ${artifacts.bank.negative.length} anchors; maximum quantized probability drift=${artifacts.quantDrift.toFixed(5)}`,
  )
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main()
export { calibrateCv, embedTraining, runGroupedCv, trainArtifacts, writeArtifacts }
