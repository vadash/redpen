// Training augmentation uses the same unit sphere as inference; mixup never crosses label buckets.
import { LABELS, makePrng } from './dataset.mjs'

const MLP_DEFAULTS = {
  hidden: 64,
  epochs: 42,
  warmup: 3,
  swa: 8,
  batch: 48,
  lr: 0.006,
  weightDecay: 0.035,
  noise: 0.01,
  dropout: 0.22,
  mixup: 0.2,
  posWeight: 2.4,
  spokenPosWeight: 2.8,
  cleanFocal: 2.5,
  swaLr: 0.3,
  logEpochs: true,
}

function createTrainer(options = {}) {
  const config = { ...MLP_DEFAULTS, ...options }

  const {
    hidden: HIDDEN,
    epochs: EPOCHS,
    warmup: WARMUP_EPOCHS,
    swa: SWA_EPOCHS,
    batch: BATCH_SIZE,
    lr: LR,
    weightDecay: WEIGHT_DECAY,
    noise: INPUT_NOISE,
    dropout: HIDDEN_DROPOUT,
    mixup: MIXUP_PROB,
    posWeight: POS_WEIGHT,
    spokenPosWeight: SPOKEN_POS_WEIGHT,
    cleanFocal: CLEAN_FOCAL,
  } = config

  const LABEL_POS_WEIGHTS = [
    POS_WEIGHT,
    POS_WEIGHT,
    POS_WEIGHT * 1.05,
    POS_WEIGHT,
    SPOKEN_POS_WEIGHT,
  ]

  const gelu = (x) => 0.5 * x * (1 + Math.tanh(0.7978845608028654 * (x + 0.044715 * x * x * x)))

  const sigmoid = (x) => (x >= 0 ? 1 / (1 + Math.exp(-x)) : Math.exp(x) / (1 + Math.exp(x)))

  /**
   * Derivative of the tanh-approximation GELU activation.
   */
  function geluGrad(x) {
    const c = 0.7978845608028654
    const inner = c * (x + 0.044715 * x * x * x)
    const th = Math.tanh(inner)
    const sech2 = 1 - th * th
    return 0.5 * (1 + th) + 0.5 * x * sech2 * c * (1 + 3 * 0.044715 * x * x)
  }

  /**
   * In-place Fisher-Yates shuffle using a deterministic PRNG.
   */
  function shuffle(arr, rand) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1))
      const tmp = arr[i]
      arr[i] = arr[j]
      arr[j] = tmp
    }
  }

  /**
   * Forward pass through layer 1 of the MLP (deterministic inference path).
   */
  function forwardHidden(vec, w1, b1, dim, z1, h1) {
    for (let i = 0; i < HIDDEN; i++) {
      let s = b1[i]
      const base = i * dim
      for (let d = 0; d < dim; d++) s += w1[base + d] * vec[d]
      z1[i] = s
      h1[i] = gelu(s)
    }
  }

  /**
   * Forward pass through the full MLP, returning per-label probabilities for one vector.
   */
  function predictFloat64(vec, model, dim) {
    const z1 = new Float64Array(HIDDEN)
    const h1 = new Float64Array(HIDDEN)
    forwardHidden(vec, model.w1, model.b1, dim, z1, h1)
    /** @type {Record<string, number>} */
    const out = {}
    for (let l = 0; l < LABELS.length; l++) {
      let s = model.b2[l]
      const base = l * HIDDEN
      for (let i = 0; i < HIDDEN; i++) s += model.w2[base + i] * h1[i]
      out[LABELS[l]] = sigmoid(s)
    }
    return out
  }

  /**
   * Compute mean clean-aware BCE validation loss over `rows`.
   */
  function evalValidationLoss(rows, model, dim) {
    const outDim = LABELS.length
    let loss = 0
    let weightSum = 0
    const z1 = new Float64Array(HIDDEN)
    const h1 = new Float64Array(HIDDEN)
    for (const row of rows) {
      forwardHidden(row.vec, model.w1, model.b1, dim, z1, h1)
      const w = (row.weight ?? 1) * (row.isClean ? 1.25 : 1)
      for (let l = 0; l < outDim; l++) {
        let s = model.b2[l]
        const base = l * HIDDEN
        for (let i = 0; i < HIDDEN; i++) s += model.w2[base + i] * h1[i]
        const p = Math.min(1 - 1e-7, Math.max(1e-7, sigmoid(s)))
        const y = row.y[l]
        loss -= w * (y * Math.log(p) + (1 - y) * Math.log(1 - p))
        weightSum += w
      }
    }
    return loss / Math.max(1, weightSum)
  }

  /**
   * Fill `xNoisy` with variance-matched uniform embedding noise for training regularization.
   */
  function perturbInput(vec, xNoisy, dim, rand) {
    const uScale = INPUT_NOISE * 1.7320508
    if (uScale <= 0) {
      for (let d = 0; d < dim; d++) xNoisy[d] = vec[d]
      return
    }
    let norm2 = 0
    for (let d = 0; d < dim; d++) {
      const value = vec[d] + (rand() * 2 - 1) * uScale
      xNoisy[d] = value
      norm2 += value * value
    }
    const inv = norm2 > 0 ? 1 / Math.sqrt(norm2) : 1
    for (let d = 0; d < dim; d++) xNoisy[d] *= inv
  }

  /**
   * Run layer 1 forward pass with inverted hidden dropout during training.
   */
  function forwardHiddenDropout(xNoisy, w1, b1, dim, scratch, rand) {
    const { z1, h1, dropMask } = scratch
    const invKeep = HIDDEN_DROPOUT < 1 ? 1 / (1 - HIDDEN_DROPOUT) : 1
    for (let i = 0; i < HIDDEN; i++) {
      let s = b1[i]
      const base = i * dim
      for (let d = 0; d < dim; d++) s += w1[base + d] * xNoisy[d]
      z1[i] = s
      const keep = HIDDEN_DROPOUT > 0 && rand() < HIDDEN_DROPOUT ? 0 : invKeep
      dropMask[i] = keep
      h1[i] = gelu(s) * keep
    }
  }

  /**
   * Prepare training input vector and soft targets using spherical embedding mixup or input noise.
   */
  function mixInput(row, partner, xNoisy, dim, lam, rand) {
    const uScale = INPUT_NOISE * 1.7320508
    let norm2 = 0
    for (let d = 0; d < dim; d++) {
      const noise = uScale > 0 ? (rand() * 2 - 1) * uScale : 0
      const value = lam * row.vec[d] + (1 - lam) * partner.vec[d] + noise
      xNoisy[d] = value
      norm2 += value * value
    }
    const inv = norm2 > 1e-12 ? 1 / Math.sqrt(norm2) : 1
    for (let d = 0; d < dim; d++) xNoisy[d] *= inv
  }
  function prepareSample(row, partner, scratch, dim, rand) {
    const { xNoisy, yEff } = scratch
    if (partner) {
      const lam = 0.72 + rand() * 0.25
      mixInput(row, partner, xNoisy, dim, lam, rand)
      for (let l = 0; l < LABELS.length; l++) yEff[l] = lam * row.y[l] + (1 - lam) * partner.y[l]
      return row.isClean ? lam * row.cleanBaseW + (1 - lam) * partner.cleanBaseW : 0
    }
    perturbInput(row.vec, xNoisy, dim, rand)
    for (let l = 0; l < LABELS.length; l++) yEff[l] = row.y[l]
    return row.isClean ? row.cleanBaseW : 0
  }

  /**
   * Accumulate backprop gradients for one sample with spherical embedding mixup, input noise,
   * hidden dropout, per-label positive weighting, and hard-negative focal clean weighting.
   */
  function accumulateOutputGrads(row, cleanBaseW, params, grads, scratch, bsz) {
    const [, , w2, b2] = params
    const [, , gw2, gb2] = grads
    const { yEff, h1, dh1 } = scratch
    dh1.fill(0)
    for (let l = 0; l < LABELS.length; l++) {
      let s = b2[l]
      const base = l * HIDDEN
      for (let i = 0; i < HIDDEN; i++) s += w2[base + i] * h1[i]
      const p = sigmoid(s)
      const t = yEff[l]
      const negW = cleanBaseW > 0 ? cleanBaseW * (1 + CLEAN_FOCAL * p * p) : 1
      const w = t * LABEL_POS_WEIGHTS[l] + (1 - t) * negW
      const dl = ((row.weight ?? 1) * w * (p - t)) / bsz
      gb2[l] += dl
      for (let i = 0; i < HIDDEN; i++) {
        gw2[base + i] += dl * h1[i]
        dh1[i] += dl * w2[base + i]
      }
    }
  }
  function accumulateSampleGrads(row, partner, params, grads, scratch, dim, bsz, rand) {
    const [w1, b1] = params
    const [gw1, gb1] = grads
    const { xNoisy, z1, dropMask, dh1 } = scratch
    const cleanBaseW = prepareSample(row, partner, scratch, dim, rand)
    forwardHiddenDropout(xNoisy, w1, b1, dim, scratch, rand)
    accumulateOutputGrads(row, cleanBaseW, params, grads, scratch, bsz)
    for (let i = 0; i < HIDDEN; i++) {
      const mask = dropMask[i]
      if (mask === 0) continue
      const dz = dh1[i] * mask * geluGrad(z1[i])
      gb1[i] += dz
      const base = i * dim
      for (let d = 0; d < dim; d++) gw1[base + d] += dz * xNoisy[d]
    }
  }

  /**
   * Apply one AdamW update step across parameter arrays.
   */
  function applyAdamW(params, grads, m, v, decays, lr, step) {
    const b1Corr = 1 - 0.9 ** step
    const b2Corr = 1 - 0.999 ** step
    for (let pi = 0; pi < params.length; pi++) {
      const p = params[pi]
      const g = grads[pi]
      const mp = m[pi]
      const vp = v[pi]
      const wd = decays[pi]
      for (let i = 0; i < p.length; i++) {
        mp[i] = 0.9 * mp[i] + 0.1 * g[i]
        vp[i] = 0.999 * vp[i] + 0.001 * g[i] * g[i]
        p[i] -= lr * (mp[i] / b1Corr / (Math.sqrt(vp[i] / b2Corr) + 1e-8) + wd * p[i])
      }
    }
  }

  /**
   * Add current `params` into running SWA sum arrays.
   */
  function accumulateSwa(swa, params) {
    for (let pi = 0; pi < params.length; pi++) {
      const dst = swa[pi]
      const src = params[pi]
      for (let i = 0; i < src.length; i++) dst[i] += src[i]
    }
  }

  /**
   * Convert accumulated SWA sum arrays into an averaged model snapshot.
   */
  function finalizeSwa(swa, count) {
    const inv = 1 / Math.max(1, count)
    const scaled = swa.map((arr) => {
      const out = new Float64Array(arr.length)
      for (let i = 0; i < arr.length; i++) out[i] = arr[i] * inv
      return out
    })
    return { w1: scaled[0], b1: scaled[1], w2: scaled[2], b2: scaled[3] }
  }

  /**
   * Clone parameter tuple into a plain model snapshot object.
   */
  function snapshotParams(params) {
    return {
      w1: Float64Array.from(params[0]),
      b1: Float64Array.from(params[1]),
      w2: Float64Array.from(params[2]),
      b2: Float64Array.from(params[3]),
    }
  }

  /**
   * Initialize MLP parameter arrays and optimizer state.
   */
  function initMlpState(dim, seed) {
    const outDim = LABELS.length
    const rand = makePrng(seed)
    const w1 = new Float64Array(HIDDEN * dim)
    const b1 = new Float64Array(HIDDEN)
    const w2 = new Float64Array(outDim * HIDDEN)
    const b2 = new Float64Array(outDim)
    for (let i = 0; i < w1.length; i++) w1[i] = (rand() * 2 - 1) * Math.sqrt(2 / dim)
    for (let i = 0; i < w2.length; i++) w2[i] = (rand() * 2 - 1) * Math.sqrt(2 / HIDDEN)
    b2.fill(-0.9)
    const params = [w1, b1, w2, b2]
    return {
      rand,
      params,
      swa: params.map((p) => new Float64Array(p.length)),
      decays: [WEIGHT_DECAY, 0, WEIGHT_DECAY, 0],
      m: params.map((p) => new Float64Array(p.length)),
      v: params.map((p) => new Float64Array(p.length)),
      grads: params.map((p) => new Float64Array(p.length)),
      scratch: {
        xNoisy: new Float64Array(dim),
        yEff: new Float64Array(outDim),
        z1: new Float64Array(HIDDEN),
        h1: new Float64Array(HIDDEN),
        dropMask: new Float64Array(HIDDEN),
        dh1: new Float64Array(HIDDEN),
      },
    }
  }

  function learningRateAt(epoch, totalEpochs) {
    const swaStart = Math.max(0, totalEpochs - SWA_EPOCHS)
    if (SWA_EPOCHS > 0 && epoch >= swaStart) return LR * config.swaLr
    const warmup = Math.min(WARMUP_EPOCHS, swaStart)
    if (epoch < warmup) return LR * ((epoch + 1) / warmup)
    const progress = (epoch - warmup) / Math.max(1, swaStart - warmup)
    return (
      LR *
      (config.swaLr + (1 - config.swaLr) * 0.5 * (1 + Math.cos(Math.PI * Math.min(1, progress))))
    )
  }

  function pickMixupPartner(row, pools, rand) {
    if (MIXUP_PROB <= 0 || rand() >= MIXUP_PROB) return null
    const pool = pools.get(row.y.join(''))
    return pool[Math.floor(rand() * pool.length)]
  }

  /**
   * Train a regularized 2-layer GELU MLP `[dim -> hidden -> outDim]` with AdamW and tail SWA.
   */
  function mixupPools(train) {
    const pools = new Map()
    for (const row of train) {
      const key = row.y.join('')
      const pool = pools.get(key)
      if (pool) pool.push(row)
      else pools.set(key, [row])
    }
    return pools
  }
  function trainEpoch(train, indices, pools, state, dim, step, lr) {
    let currentStep = step
    for (let start = 0; start < indices.length; start += BATCH_SIZE) {
      const end = Math.min(indices.length, start + BATCH_SIZE)
      for (const g of state.grads) g.fill(0)
      for (let bi = start; bi < end; bi++) {
        const row = train[indices[bi]]
        const partner = pickMixupPartner(row, pools, state.rand)
        accumulateSampleGrads(
          row,
          partner,
          state.params,
          state.grads,
          state.scratch,
          dim,
          end - start,
          state.rand,
        )
      }
      currentStep++
      applyAdamW(state.params, state.grads, state.m, state.v, state.decays, lr, currentStep)
    }
    return currentStep
  }
  function trainMlp(train, val, dim, { totalEpochs = EPOCHS, seed = 42 } = {}) {
    const state = initMlpState(dim, seed)
    const indices = train.map((_, idx) => idx)
    const pools = mixupPools(train)
    const swaStart = Math.max(0, totalEpochs - SWA_EPOCHS)
    let step = 0
    let swaCount = 0
    for (let epoch = 0; epoch < totalEpochs; epoch++) {
      shuffle(indices, state.rand)
      const lr = learningRateAt(epoch, totalEpochs)
      step = trainEpoch(train, indices, pools, state, dim, step, lr)
      if (val?.length > 0 && config.logEpochs) {
        const current = {
          w1: state.params[0],
          b1: state.params[1],
          w2: state.params[2],
          b2: state.params[3],
        }
        console.log(
          `seed=${seed} epoch=${epoch + 1}/${totalEpochs} lr=${lr.toFixed(5)} valBCE=${evalValidationLoss(val, current, dim).toFixed(4)} macroF1@0.5=${(100 * validationF1(val, current, dim)).toFixed(1)}%`,
        )
      }
      if (epoch >= swaStart) {
        accumulateSwa(state.swa, state.params)
        swaCount++
      }
    }
    const model = swaCount > 0 ? finalizeSwa(state.swa, swaCount) : snapshotParams(state.params)
    return { ...model, valLoss: val?.length > 0 ? evalValidationLoss(val, model, dim) : 0 }
  }

  function validationF1(rows, model, dim) {
    const tp = new Int32Array(LABELS.length)
    const fp = new Int32Array(LABELS.length)
    const fn = new Int32Array(LABELS.length)
    for (const row of rows) {
      const p = predictFloat64(row.vec, model, dim)
      for (let l = 0; l < LABELS.length; l++) {
        const pred = Number(p[LABELS[l]] >= 0.5)
        const truth = row.y[l]
        tp[l] += pred * truth
        fp[l] += pred * (1 - truth)
        fn[l] += (1 - pred) * truth
      }
    }
    let sum = 0
    for (let l = 0; l < LABELS.length; l++)
      sum += (2 * tp[l]) / Math.max(1, 2 * tp[l] + fp[l] + fn[l])
    return sum / LABELS.length
  }

  return { trainMlp, predictFloat64, perturbInput, prepareSample, learningRateAt }
}
export { createTrainer, MLP_DEFAULTS }
