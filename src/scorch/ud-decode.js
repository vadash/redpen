// @ts-strict

// Pure-JS UD decoder: biaffine heads over mean-pooled word embeddings,
// Chu-Liu/Edmonds MST for arcs, and the strand-guard arc rule. The
// contraction scheme follows the standard Chu-Liu/Edmonds formulation.

/**
 * Trained head weights from the vendored heads file.
 * @typedef {Object} UdHeads
 * @property {string[]} labels
 * @property {string[]} upos_labels
 * @property {number[][]} arc_dep_weight
 * @property {number[]} arc_dep_bias
 * @property {number[][]} arc_head_weight
 * @property {number[]} arc_head_bias
 * @property {number[][]} arc_U
 * @property {number[]} arc_wdep
 * @property {number[]} arc_whead
 * @property {number} arc_b
 * @property {number[]} arc_root
 * @property {number[][]} rel_dep_weight
 * @property {number[]} rel_dep_bias
 * @property {number[][]} rel_head_weight
 * @property {number[]} rel_head_bias
 * @property {number[][][]} rel_U
 * @property {number[][]} rel_wdep
 * @property {number[][]} rel_whead
 * @property {number[]} rel_b
 * @property {number[]} rel_root
 * @property {number[][]} upos_weight
 * @property {number[]} upos_bias
 */

/**
 * One decoded token without offsets. Head 0 is root. Any other head is a
 * 1-based token id.
 * @typedef {Object} DecodedToken
 * @property {number} head
 * @property {string} deprel
 * @property {string} [upos]
 */
const REATTACH = new Set(['conj', 'advcl', 'acl'])

/**
 * @param {number} x
 * @returns {number}
 */
const gelu = (x) => 0.5 * x * (1 + Math.tanh(0.7978845608028654 * (x + 0.044715 * x * x * x)))

/**
 * @param {Float32Array} x
 * @param {number[][]} w
 * @param {number[]} b
 * @param {Float32Array} out
 * @returns {Float32Array}
 */
function mlp(x, w, b, out) {
  for (let j = 0; j < w.length; j++) {
    let s = b[j]
    const row = w[j]
    for (let d = 0; d < x.length; d++) s += row[d] * x[d]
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
 * Maximum spanning arborescence rooted at 0 by Chu-Liu/Edmonds contraction.
 * @param {number[][]} scores scores[d][h] is the score of head h for token d
 * @returns {number[]} parent per node, 0 for the root
 */
export function directedMST(scores) {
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
  /** @type {number[] | null} */
  let cycle = null
  for (let start = 1; start < n && !cycle; start++) {
    const seen = new Map()
    let v = start
    while (v !== 0 && !seen.has(v)) {
      seen.set(v, seen.size)
      v = p[v]
    }
    if (v !== 0) cycle = [...seen.keys()].slice(seen.get(v))
  }
  if (!cycle) return p
  const cs = new Set(cycle)
  const outside = Array.from({ length: n }, (_, i) => i).filter((i) => !cs.has(i))
  const k = outside.length
  const small = Array.from({ length: k + 1 }, () => new Array(k + 1).fill(-Infinity))
  const outgoing = new Map()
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
  const np = directedMST(small)
  for (let i = 1; i < k; i++)
    p[outside[i]] = np[i] === k ? (outgoing.get(outside[i]) ?? 0) : outside[np[i]]
  const outsideHead = outside[np[k]]
  p[incoming.get(outsideHead) ?? 0] = outsideHead
  return p
}

/**
 * Mean-pool piece embeddings to words.
 * @param {Float32Array} hidden flat [T,256]
 * @param {Array<[number, number]>} spans per-word [start,end) piece ranges
 * @returns {Float32Array} flat [n,256]
 */
export function meanPool(hidden, spans) {
  const out = new Float32Array(spans.length * 256)
  spans.forEach(([a, b], w) => {
    const cnt = Math.max(1, b - a)
    for (let t = a; t < b; t++) {
      for (let d = 0; d < 256; d++) out[w * 256 + d] += hidden[t * 256 + d] / cnt
    }
    if (b <= a) out.set(hidden.subarray(0, 256), w * 256)
  })
  return out
}

/**
 * Decode arcs, deprels, and UPOS labels from word vectors.
 * @param {Float32Array} wordVecs flat [n,256]
 * @param {UdHeads} H parsed heads file
 * @returns {DecodedToken[]} head 0=root, else 1-based token id
 */
export function decodeUD(wordVecs, H) {
  if (wordVecs.length === 0) return []
  const n = wordVecs.length / 256
  const vec = (i) => wordVecs.subarray(i * 256, (i + 1) * 256)
  const arcDim = H.arc_wdep.length
  /** @type {Float32Array[]} */
  const dep = []
  /** @type {Float32Array[]} */
  const head = []
  for (let i = 0; i < n; i++) {
    dep.push(mlp(vec(i), H.arc_dep_weight, H.arc_dep_bias, new Float32Array(arcDim)))
    head.push(mlp(vec(i), H.arc_head_weight, H.arc_head_bias, new Float32Array(arcDim)))
  }
  const tmp = dep.map((dv) => {
    const t = new Float32Array(arcDim)
    for (let e = 0; e < arcDim; e++) {
      let s = 0
      for (let d = 0; d < arcDim; d++) s += dv[d] * H.arc_U[d][e]
      t[e] = s
    }
    return t
  })
  const scores = [new Array(n + 1).fill(0)]
  for (let i = 0; i < n; i++) {
    const row = new Array(n + 1)
    row[0] = dot(dep[i], H.arc_root) + dot(dep[i], H.arc_wdep) + H.arc_b
    for (let j = 0; j < n; j++) {
      row[j + 1] =
        j === i
          ? -Infinity
          : dot(tmp[i], head[j]) + dot(dep[i], H.arc_wdep) + dot(head[j], H.arc_whead) + H.arc_b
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
    rdep.push(mlp(vec(i), H.rel_dep_weight, H.rel_dep_bias, new Float32Array(relDim)))
    rhead.push(mlp(vec(i), H.rel_head_weight, H.rel_head_bias, new Float32Array(relDim)))
  }
  const rroot = Float32Array.from(H.rel_root)
  const upos = H.upos_weight
    ? Array.from({ length: n }, (_, i) => {
        let best = -Infinity
        let arg = 0
        for (let l = 0; l < H.upos_labels.length; l++) {
          const s = dot(vec(i), H.upos_weight[l]) + H.upos_bias[l]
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
    let best = -Infinity
    let arg = 0
    for (let l = 0; l < L; l++) {
      let s = H.rel_b[l]
      const U = H.rel_U[l]
      for (let d = 0; d < relDim; d++) {
        s += H.rel_wdep[l][d] * rdep[i][d]
        let t = 0
        for (let e = 0; e < relDim; e++) t += U[d][e] * hv[e]
        s += rdep[i][d] * t
      }
      for (let e = 0; e < relDim; e++) s += H.rel_whead[l][e] * hv[e]
      if (s > best) {
        best = s
        arg = l
      }
    }
    return { head: h, deprel: H.labels[arg], ...(upos ? { upos: upos[i] } : {}) }
  })
}

/**
 * Promote a cut when a surviving clause loses the token it hangs from.
 * Only tokens inside the slice count. A head outside the slice counts as
 * root, so a quote fragment does not promote on a head the caller left out.
 * @param {Array<{head: number, deprel: string}>} tokens 0-based, head 0=root else 1-based
 * @param {ReadonlySet<number>} deleted 0-based token indices proposed for deletion
 * @param {number} [sliceStart] first token index of the slice
 * @param {number} [sliceEnd] slice end, exclusive
 * @returns {{promote: boolean, reason: string}}
 */
export function arcRule(tokens, deleted, sliceStart = 0, sliceEnd = tokens.length) {
  if (tokens.length === 0) return { promote: false, reason: '' }
  const lo = Math.max(0, sliceStart)
  const hi = Math.min(tokens.length, sliceEnd)
  /** @param {number} at @returns {boolean} */
  const inSlice = (at) => at >= lo && at < hi
  /**
   * Head index inside the slice, or -1 when the head is root or outside it.
   * @param {{head: number}} t
   * @returns {number}
   */
  const headAt = (t) => {
    if (t.head === 0) return -1
    const at = t.head - 1
    return inSlice(at) ? at : -1
  }
  /** @param {{deprel: string}} t @returns {string} */
  const bit = (t) => t.deprel.split(':')[0]
  for (let i = lo; i < hi; i++) {
    const t = tokens[i]
    if (deleted.has(i) || t.deprel === 'punct') continue
    const headIdx = headAt(t)
    if (headIdx < 0 || !deleted.has(headIdx)) continue
    const headTok = tokens[headIdx]
    const reHead = headAt(headTok)
    if (REATTACH.has(bit(t)) && reHead >= 0 && !deleted.has(reHead)) continue
    return { promote: true, reason: `kept ${t.deprel} head deleted` }
  }
  for (let i = lo; i < hi; i++) {
    const t = tokens[i]
    if (!deleted.has(i)) continue
    const headIdx = headAt(t)
    if (headIdx < 0 || deleted.has(headIdx)) continue
    if (bit(t) === 'nsubj' || bit(t) === 'csubj')
      return { promote: true, reason: 'deleted subject of kept head' }
  }
  for (let i = lo; i < hi; i++) {
    const t = tokens[i]
    if (!deleted.has(i) || t.deprel !== 'cop') continue
    const headIdx = headAt(t)
    if (headIdx < 0 || deleted.has(headIdx)) continue
    for (let j = lo; j < hi; j++) {
      const s = tokens[j]
      if (headAt(s) === headIdx && bit(s) === 'nsubj' && !deleted.has(j))
        return { promote: true, reason: 'deleted copula of predicate' }
    }
  }
  return { promote: false, reason: '' }
}
