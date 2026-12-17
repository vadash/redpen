// @ts-strict

// Pure-JS UD decoder: biaffine heads over mean-pooled word embeddings
// and Chu-Liu/Edmonds MST for arcs.

/** @typedef {import('../core/types.js').UdHeads} UdHeads */
/** @typedef {import('../core/types.js').DecodedToken} DecodedToken */
/** @typedef {{ labels: string[], upos_labels: string[], arc_dep_weight: Float64Array, arc_dep_bias: Float64Array, arc_head_weight: Float64Array, arc_head_bias: Float64Array, arc_U: Float64Array, arc_wdep: Float64Array, arc_whead: Float64Array, arc_b: number, arc_root: Float64Array, rel_dep_weight: Float64Array, rel_dep_bias: Float64Array, rel_head_weight: Float64Array, rel_head_bias: Float64Array, rel_U: Float64Array, rel_wdep: Float64Array, rel_whead: Float64Array, rel_b: Float64Array, rel_root: Float64Array, upos_weight?: Float64Array, upos_bias?: Float64Array }} FlatUdHeads */

/**
 * @param {number} x
 * @returns {number}
 */
const gelu = (x) => 0.5 * x * (1 + Math.tanh(0.7978845608028654 * (x + 0.044715 * x * x * x)))

/**
 * @param {any} values
 * @returns {Float64Array}
 */
function flattenMatrix(values) {
  if (values instanceof Float64Array) return values
  if (!values) return new Float64Array(0)
  return Float64Array.from(values.flat(Infinity))
}

/**
 * Convert parsed head JSON into flat Float64Array weights for tight decode loops.
 * @param {any} raw
 * @returns {FlatUdHeads}
 */
function prepareHeads(raw) {
  return {
    labels: raw.labels ?? [],
    upos_labels: raw.upos_labels ?? [],
    arc_dep_weight: flattenMatrix(raw.arc_dep_weight),
    arc_dep_bias: flattenMatrix(raw.arc_dep_bias),
    arc_head_weight: flattenMatrix(raw.arc_head_weight),
    arc_head_bias: flattenMatrix(raw.arc_head_bias),
    arc_U: flattenMatrix(raw.arc_U),
    arc_wdep: flattenMatrix(raw.arc_wdep),
    arc_whead: flattenMatrix(raw.arc_whead),
    arc_b: raw.arc_b,
    arc_root: flattenMatrix(raw.arc_root),
    rel_dep_weight: flattenMatrix(raw.rel_dep_weight),
    rel_dep_bias: flattenMatrix(raw.rel_dep_bias),
    rel_head_weight: flattenMatrix(raw.rel_head_weight),
    rel_head_bias: flattenMatrix(raw.rel_head_bias),
    rel_U: flattenMatrix(raw.rel_U),
    rel_wdep: flattenMatrix(raw.rel_wdep),
    rel_whead: flattenMatrix(raw.rel_whead),
    rel_b: flattenMatrix(raw.rel_b),
    rel_root: flattenMatrix(raw.rel_root),
    upos_weight: raw.upos_weight ? flattenMatrix(raw.upos_weight) : undefined,
    upos_bias: raw.upos_bias ? flattenMatrix(raw.upos_bias) : undefined,
  }
}

/** @type {WeakMap<object, FlatUdHeads>} */
const flatHeadsCache = new WeakMap()

/**
 * @param {UdHeads | FlatUdHeads} heads
 * @returns {FlatUdHeads}
 */
function ensureFlatHeads(heads) {
  if (heads.arc_dep_weight instanceof Float64Array) return /** @type {FlatUdHeads} */ (heads)
  const key = /** @type {object} */ (heads)
  const cached = flatHeadsCache.get(key)
  if (cached) return cached
  const prepared = prepareHeads(heads)
  flatHeadsCache.set(key, prepared)
  return prepared
}

/**
 * @param {Float32Array} x
 * @param {Float64Array} w flat [rows, cols]
 * @param {Float64Array} b
 * @param {Float32Array} out
 * @param {number} cols
 * @returns {Float32Array}
 */
function mlp(x, w, b, out, cols) {
  for (let j = 0; j < b.length; j++) {
    let s = b[j]
    const row = j * cols
    for (let d = 0; d < x.length; d++) s += w[row + d] * x[d]
    out[j] = gelu(s)
  }
  return out
}

/**
 * @param {ArrayLike<number>} a
 * @param {ArrayLike<number>} b
 * @returns {number}
 */
const dot = (a, b) => {
  let s = 0
  for (let i = 0; i < a.length; i++) s += a[i] * b[i]
  return s
}

/**
 * Best-scoring parent per node, ignoring self arcs. The root keeps 0.
 * @param {number[][]} scores
 * @returns {number[]}
 */
function initialParents(scores) {
  const n = scores.length
  const p = new Array(n).fill(0)
  for (let d = 1; d < n; d++) {
    let best = -Infinity
    for (let h = 0; h < n; h++)
      if (h !== d && scores[d][h] > best) {
        best = scores[d][h]
        p[d] = h
      }
  }
  return p
}

/**
 * First parent cycle reachable from nodes 1..n-1, or null when the
 * parent pointers are acyclic.
 * @param {number[]} p
 * @returns {number[] | null}
 */
function findCycle(p) {
  for (let start = 1; start < p.length; start++) {
    const seen = new Map()
    let v = start
    while (v !== 0 && !seen.has(v)) {
      seen.set(v, seen.size)
      v = p[v]
    }
    if (v !== 0) return [...seen.keys()].slice(seen.get(v))
  }
  return null
}

/**
 * Contract one cycle into a supernode. Outside nodes keep their best
 * arc into the cycle (`outgoing`) and best replacement arc from a
 * cycle member (`incoming`). The replacement value subtracts the
 * replaced cycle-internal score, so the contraction gains the cycle
 * total once.
 * @param {number[][]} scores
 * @param {number[]} p
 * @param {number[]} cycle
 * @param {number[]} outside
 * @returns {{ small: number[][], outgoing: Map<number, number>, incoming: Map<number, number> }}
 */
function contractCycle(scores, p, cycle, outside) {
  const k = outside.length
  const small = Array.from({ length: k + 1 }, () => new Array(k + 1).fill(-Infinity))
  /** @type {Map<number, number>} */
  const outgoing = new Map()
  /** @type {Map<number, number>} */
  const incoming = new Map()
  const total = cycle.reduce((s, c) => s + scores[c][p[c]], 0)
  for (let i = 0; i < k; i++)
    for (let j = 0; j < k; j++) small[i][j] = scores[outside[i]][outside[j]]
  for (let i = 0; i < k; i++) {
    const d = outside[i]
    let best = -Infinity
    for (const c of cycle)
      if (scores[d][c] > best) {
        best = scores[d][c]
        outgoing.set(d, c)
      }
    small[i][k] = best
    best = -Infinity
    for (const c of cycle) {
      const val = total - scores[c][p[c]] + scores[c][d]
      if (val > best) {
        best = val
        incoming.set(d, c)
      }
    }
    small[k][i] = best
  }
  return { small, outgoing, incoming }
}

/**
 * Expand contracted parents back into `p` in place. A contracted
 * parent that is the supernode expands to its `outgoing` cycle
 * member, and the `incoming` cycle member then points back at the
 * outside head.
 * @param {number[]} p
 * @param {number[]} outside
 * @param {number[]} contracted
 * @param {Map<number, number>} outgoing
 * @param {Map<number, number>} incoming
 */
function applyContraction(p, outside, contracted, outgoing, incoming) {
  const k = outside.length
  for (let i = 1; i < k; i++)
    p[outside[i]] = contracted[i] === k ? (outgoing.get(outside[i]) ?? 0) : outside[contracted[i]]
  const outsideHead = outside[contracted[k]]
  p[incoming.get(outsideHead) ?? 0] = outsideHead
}

/**
 * Maximum spanning arborescence rooted at 0 by Chu-Liu/Edmonds contraction.
 * @param {number[][]} scores scores[d][h] is the score of head h for token d
 * @returns {number[]} parent per node, 0 for the root
 */
function directedMST(scores) {
  const p = initialParents(scores)
  const cycle = findCycle(p)
  if (!cycle) return p
  const cs = new Set(cycle)
  const outside = Array.from({ length: scores.length }, (_, i) => i).filter((i) => !cs.has(i))
  const { small, outgoing, incoming } = contractCycle(scores, p, cycle, outside)
  const contracted = directedMST(small)
  applyContraction(p, outside, contracted, outgoing, incoming)
  return p
}

/**
 * Mean-pool piece embeddings to words.
 * @param {Float32Array} hidden flat [T,dim]
 * @param {Array<[number, number]>} spans per-word [start,end) piece ranges
 * @param {number} [dim]
 * @returns {Float32Array} flat [n,dim]
 */
function meanPool(hidden, spans, dim = 256) {
  const out = new Float32Array(spans.length * dim)
  spans.forEach(([a, b], w) => {
    const base = w * dim
    if (b <= a) {
      out.set(hidden.subarray(0, dim), base)
      return
    }
    for (let t = a; t < b; t++) {
      const src = t * dim
      for (let d = 0; d < dim; d++) out[base + d] += hidden[src + d]
    }
    const inv = 1 / (b - a)
    for (let d = 0; d < dim; d++) out[base + d] *= inv
  })
  return out
}

/**
 * Project one dependent vector through the arc biaffine matrix: `dep * arc_U`.
 * @param {Float32Array} dep
 * @param {Float64Array} arcU
 * @param {number} arcDim
 * @returns {Float32Array}
 */
function projectArc(dep, arcU, arcDim) {
  const out = new Float32Array(arcDim)
  for (let d = 0; d < arcDim; d++) {
    const dv = dep[d]
    if (dv === 0) continue
    const row = d * arcDim
    for (let e = 0; e < arcDim; e++) out[e] += dv * arcU[row + e]
  }
  return out
}

/**
 * Project `rel_U` against one head vector once, so every dependent sharing the head reuses it.
 * @param {Float64Array} relU flat [labels, relDim, relDim]
 * @param {Float32Array} hv
 * @param {number} labels
 * @param {number} relDim
 * @returns {Float64Array} flat [labels, relDim]
 */
function headProjection(relU, hv, labels, relDim) {
  const proj = new Float64Array(labels * relDim)
  for (let l = 0; l < labels; l++) {
    for (let d = 0; d < relDim; d++) {
      const row = (l * relDim + d) * relDim
      let t = 0
      for (let e = 0; e < relDim; e++) t += relU[row + e] * hv[e]
      proj[l * relDim + d] = t
    }
  }
  return proj
}

/**
 * Best label index for one deprel biaffine scoring pass: the
 * dependent term, then the dependent-to-head term over the precomputed
 * head projection, then the head term. The first label wins ties.
 * @param {FlatUdHeads} H
 * @param {Float32Array} rdepVec
 * @param {Float32Array} hv
 * @param {Float64Array} proj
 * @returns {number}
 */
function bestLabelIndex(H, rdepVec, hv, proj) {
  const relDim = H.rel_root.length
  const L = H.labels.length
  let best = -Infinity
  let arg = 0
  for (let l = 0; l < L; l++) {
    let s = H.rel_b[l]
    const base = l * relDim
    for (let d = 0; d < relDim; d++) {
      s += H.rel_wdep[base + d] * rdepVec[d]
      s += rdepVec[d] * proj[base + d]
    }
    for (let e = 0; e < relDim; e++) s += H.rel_whead[base + e] * hv[e]
    if (s > best) {
      best = s
      arg = l
    }
  }
  return arg
}

/**
 * Decode arcs, deprels, and UPOS labels from word vectors.
 * @param {Float32Array} wordVecs flat [n,dim]
 * @param {UdHeads | FlatUdHeads} rawHeads parsed heads file
 * @param {number} [dim]
 * @returns {DecodedToken[]} head 0=root, else 1-based token id
 */
function decodeUD(wordVecs, rawHeads, dim) {
  if (wordVecs.length === 0) return []
  const H = ensureFlatHeads(rawHeads)
  const arcDim = H.arc_wdep.length
  const hiddenDim = dim ?? (arcDim > 0 ? H.arc_dep_weight.length / arcDim : 256)
  const n = wordVecs.length / hiddenDim
  // Slice one dim-wide word vector.
  const vec = (i) => wordVecs.subarray(i * hiddenDim, (i + 1) * hiddenDim)
  /** @type {Float32Array[]} */
  const dep = new Array(n)
  /** @type {Float32Array[]} */
  const head = new Array(n)
  for (let i = 0; i < n; i++) {
    dep[i] = mlp(vec(i), H.arc_dep_weight, H.arc_dep_bias, new Float32Array(arcDim), hiddenDim)
    head[i] = mlp(vec(i), H.arc_head_weight, H.arc_head_bias, new Float32Array(arcDim), hiddenDim)
  }
  const tmp = dep.map((dv) => projectArc(dv, H.arc_U, arcDim))
  const depArc = dep.map((dv) => dot(dv, H.arc_wdep))
  const headArc = head.map((hv) => dot(hv, H.arc_whead))
  const scores = [new Array(n + 1).fill(0)]
  for (let i = 0; i < n; i++) {
    const row = new Array(n + 1)
    row[0] = dot(dep[i], H.arc_root) + depArc[i] + H.arc_b
    for (let j = 0; j < n; j++) {
      row[j + 1] = j === i ? -Infinity : dot(tmp[i], head[j]) + depArc[i] + headArc[j] + H.arc_b
    }
    scores.push(row)
  }
  const heads = directedMST(scores).slice(1)
  const relDim = H.rel_root.length
  const L = H.labels.length
  /** @type {Float32Array[]} */
  const rdep = []
  /** @type {Float32Array[]} */
  const rhead = []
  for (let i = 0; i < n; i++) {
    rdep.push(mlp(vec(i), H.rel_dep_weight, H.rel_dep_bias, new Float32Array(relDim), hiddenDim))
    rhead.push(mlp(vec(i), H.rel_head_weight, H.rel_head_bias, new Float32Array(relDim), hiddenDim))
  }
  const rroot = Float32Array.from(H.rel_root)
  /** @type {Map<number, Float64Array>} */
  const projections = new Map()
  const uposWeights = H.upos_weight
  const uposBiases = H.upos_bias
  const upos =
    uposWeights && uposWeights.length > 0 && uposBiases
      ? Array.from({ length: n }, (_, i) => {
          const v = vec(i)
          let best = -Infinity
          let arg = 0
          for (let l = 0; l < H.upos_labels.length; l++) {
            let s = 0
            const base = l * hiddenDim
            for (let d = 0; d < hiddenDim; d++) s += uposWeights[base + d] * v[d]
            s += uposBiases[l]
            if (s > best) {
              best = s
              arg = l
            }
          }
          return H.upos_labels[arg]
        })
      : null
  return heads.map((h, i) => {
    const hv = h === 0 ? rroot : rhead[h - 1]
    let proj = projections.get(h)
    if (!proj) {
      proj = headProjection(H.rel_U, hv, L, relDim)
      projections.set(h, proj)
    }
    return {
      head: h,
      deprel: H.labels[bestLabelIndex(H, rdep[i], hv, proj)],
      ...(upos ? { upos: upos[i] } : {}),
    }
  })
}

export { meanPool, decodeUD, prepareHeads }
