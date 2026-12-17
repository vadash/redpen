// Fold statistics are fitted on training groups only. Modern clean prose owns the centering origin.
import { LABELS, makePrng } from './dataset.mjs'
import { centerUnitVector, poolTokenVector } from '../../src/scorch/ud-embeddings.js'

const OUTER_QUOTES = /^["“]|["”]$/gu
const START_QUOTE = /^["“]/u
const HARD_DIALOGUE = /["“]|\b(?:you|your|don't|scared|afraid|love|kill|blade|sword|attack)\b/iu

function bucketOf(row) {
  const label = row.y.slice(0, 4).findIndex(Boolean)
  return label < 0 ? 'clean' : LABELS[label]
}

function withGroupWeights(rows) {
  const sizes = new Map()
  for (const row of rows) sizes.set(row.group, (sizes.get(row.group) ?? 0) + 1)
  const buckets = new Map()
  for (const row of rows) {
    const key = bucketOf(row)
    const stats = buckets.get(key) ?? { count: 0, sum: 0 }
    stats.count++
    stats.sum += 1 / Math.sqrt(sizes.get(row.group))
    buckets.set(key, stats)
  }
  return rows.map((row) => {
    const stats = buckets.get(bucketOf(row))
    return { ...row, weight: stats.count / (stats.sum * Math.sqrt(sizes.get(row.group))) }
  })
}

function computeMeanVector(rows, dim) {
  const base = rows.filter((row) => row.context === undefined)
  const modern = base.filter((row) => row.isClean && row.group.startsWith('real-hum-'))
  const clean = modern.length > 0 ? modern : base.filter((row) => row.isClean)
  const sizes = new Map()
  for (const row of clean) sizes.set(row.group, (sizes.get(row.group) ?? 0) + 1)
  const mean = new Float64Array(dim)
  let total = 0
  for (const row of clean) {
    const weight = 1 / sizes.get(row.group)
    total += weight
    for (let d = 0; d < dim; d++) mean[d] += row.vec[d] * weight
  }
  return Float32Array.from(mean, (value) => value / Math.max(1, total))
}

function makeStratifiedGroupFolds(rows, k, rand = makePrng(999)) {
  const groups = new Map()
  const totals = new Map()
  rows.forEach((row, idx) => {
    const bucket = `${bucketOf(row)}:${row.y[4] ? 'spoken' : 'narr'}`
    const group = groups.get(row.group) ?? { indices: [], counts: new Map(), tie: rand() }
    group.indices.push(idx)
    group.counts.set(bucket, (group.counts.get(bucket) ?? 0) + 1)
    totals.set(bucket, (totals.get(bucket) ?? 0) + 1)
    groups.set(row.group, group)
  })
  const sorted = [...groups.values()].sort(
    (a, b) => b.indices.length - a.indices.length || a.tie - b.tie,
  )
  /** @type {number[][]} */
  const folds = Array.from({ length: k }, () => [])
  const counts = Array.from({ length: k }, () => new Map())
  for (const group of sorted) {
    let best = 0
    let bestScore = Infinity
    for (let f = 0; f < k; f++) {
      let score =
        (2 * folds[f].length * group.indices.length + group.indices.length ** 2) / rows.length
      for (const [bucket, n] of group.counts)
        score += (2 * (counts[f].get(bucket) ?? 0) * n + n * n) / totals.get(bucket)
      if (score < bestScore) {
        best = f
        bestScore = score
      }
    }
    folds[best].push(...group.indices)
    for (const [bucket, n] of group.counts)
      counts[best].set(bucket, (counts[best].get(bucket) ?? 0) + n)
  }
  return folds
}

function centerRows(train, val, dim) {
  const mean = computeMeanVector(train, dim)
  return {
    mean,
    train: withGroupWeights(train.map((row) => ({ ...row, vec: centerUnitVector(row.vec, mean) }))),
    val: val.map((row) => ({ ...row, vec: centerUnitVector(row.vec, mean) })),
  }
}

function annotateRows(rows, vectors) {
  return rows.map((row, idx) => {
    const isClean = row.y.every((value) => value === 0)
    return {
      ...row,
      vec: vectors[idx],
      isClean,
      cleanBaseW: isClean ? 1.65 : 0,
      hardClean: isClean && HARD_DIALOGUE.test(row.text),
    }
  })
}

function contextualSpecs(rows) {
  const used = new Map()
  const specs = []
  const rand = makePrng(20261218)
  const sorted = rows.map((row) => ({ row, tie: rand() })).sort((a, b) => a.tie - b.tie)
  const actions = [
    'She lifted the hatch',
    'He shoved the door open',
    'They raised the lantern',
    'She pulled her blade free',
  ]
  for (const { row } of sorted) {
    const isClean = row.y.every((value) => value === 0)
    if (isClean && !HARD_DIALOGUE.test(row.text)) continue
    const count = used.get(row.group) ?? 0
    if (count >= (isClean ? 1 : 4)) continue
    used.set(row.group, count + 1)
    const target = row.text.replace(OUTER_QUOTES, '')
    const action = actions[specs.length % actions.length]
    const inDialogue = isClean ? START_QUOTE.test(row.text) : Boolean(row.y[4])
    const before = inDialogue ? '"' : `${action}; `
    const after = inDialogue ? `" she said as ${action.toLowerCase()}.` : ''
    specs.push({
      ...row,
      context: `${before}${target}${after}`,
      start: before.length,
      end: before.length + target.length,
    })
  }
  return specs
}

async function embedContextual(udParse, specs) {
  const parsed = await udParse(specs.map((row) => row.context))
  return specs.map((row, idx) => {
    const tokens = parsed[idx]
    const indices = tokens.flatMap((token, at) =>
      token.start < row.end &&
      token.end > row.start &&
      token.upos !== 'PUNCT' &&
      token.deprel !== 'punct'
        ? [at]
        : [],
    )
    const vec = indices.length > 0 ? poolTokenVector(tokens, indices) : null
    if (!vec) throw new Error(`Missing contextual target embedding: ${row.context}`)
    return {
      ...row,
      vec,
      isClean: row.y.every((value) => value === 0),
      cleanBaseW: row.y.some(Boolean) ? 0 : 1.65,
      hardClean: row.y.every((value) => value === 0) && HARD_DIALOGUE.test(row.text),
    }
  })
}

export {
  annotateRows,
  centerRows,
  computeMeanVector,
  contextualSpecs,
  embedContextual,
  makeStratifiedGroupFolds,
  withGroupWeights,
}
