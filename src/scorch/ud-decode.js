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
const COMPLEMENTS = new Set(['obj', 'ccomp', 'xcomp'])
const REATTACH = new Set(['conj', 'advcl'])
const CONJUNCTS = new Set(['conj'])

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
 * Contract one cycle into a supernode. Outside-to-outside scores stay;
 * each outside node keeps its best arc into the cycle (`outgoing`) and
 * its best replacement arc from a cycle member (`incoming`), with the
 * replaced cycle-internal score removed so the contraction gains the
 * cycle total once.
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
 * Expand contracted parents back into `p` in place. An outside node
 * whose contracted parent is the supernode takes its outgoing cycle
 * member; the cycle member whose incoming arc the supernode took
 * points back at the outside head.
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
 * @param {Float32Array} hidden flat [T,256]
 * @param {Array<[number, number]>} spans per-word [start,end) piece ranges
 * @returns {Float32Array} flat [n,256]
 */
function meanPool(hidden, spans) {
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
 * Best label index for one deprel biaffine scoring pass: the
 * dependent term, then the dependent-to-head term over the head
 * vector, then the head term. The first label wins ties.
 * @param {UdHeads} H
 * @param {Float32Array} rdepVec
 * @param {Float32Array} hv
 * @returns {number}
 */
function bestLabelIndex(H, rdepVec, hv) {
  const relDim = H.rel_root.length
  const L = H.labels.length
  let best = -Infinity
  let arg = 0
  for (let l = 0; l < L; l++) {
    let s = H.rel_b[l]
    const U = H.rel_U[l]
    for (let d = 0; d < relDim; d++) {
      s += H.rel_wdep[l][d] * rdepVec[d]
      let t = 0
      for (let e = 0; e < relDim; e++) t += U[d][e] * hv[e]
      s += rdepVec[d] * t
    }
    for (let e = 0; e < relDim; e++) s += H.rel_whead[l][e] * hv[e]
    if (s > best) {
      best = s
      arg = l
    }
  }
  return arg
}

/**
 * Decode arcs, deprels, and UPOS labels from word vectors.
 * @param {Float32Array} wordVecs flat [n,256]
 * @param {UdHeads} H parsed heads file
 * @returns {DecodedToken[]} head 0=root, else 1-based token id
 */
function decodeUD(wordVecs, H) {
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
    return {
      head: h,
      deprel: H.labels[bestLabelIndex(H, rdep[i], hv)],
      ...(upos ? { upos: upos[i] } : {}),
    }
  })
}

/**
 * Head index of `t` inside `[lo, hi)`, or -1 when the head is root,
 * outside the slice, or excluded from the slice.
 * @param {{head: number}} t
 * @param {number} lo
 * @param {number} hi
 * @param {ReadonlySet<number>} [excluded]
 * @returns {number}
 */
function arcHeadAt(t, lo, hi, excluded) {
  if (t.head === 0) return -1
  const at = t.head - 1
  if (excluded?.has(at)) return -1
  return at >= lo && at < hi ? at : -1
}

/**
 * Deprel base before any `:` subtype.
 * @param {{deprel: string}} t
 * @returns {string}
 */
function deprelBase(t) {
  return t.deprel.split(':')[0]
}

/**
 * Reason to promote when a kept token hangs from a deleted head and
 * cannot reattach: a reattach-kind dependent with a surviving head
 * never promotes unless a kept coordinator still points at it (the
 * `cc` of a surviving conjunct strands when its first conjunct dies).
 * Null when no token in the slice promotes this way.
 * @param {Array<{head: number, text?: string, deprel: string, upos?: string}>} tokens
 * @param {ReadonlySet<number>} deleted
 * @param {number} lo
 * @param {number} hi
 * @param {ReadonlySet<number>} excluded
 * @returns {string | null}
 */
function keptArcReason(tokens, deleted, lo, hi, excluded) {
  for (let i = lo; i < hi; i++) {
    const t = tokens[i]
    if (
      deleted.has(i) ||
      excluded.has(i) ||
      t.deprel === 'punct' ||
      t.upos === 'PUNCT' ||
      t.text === '*' ||
      t.text === '_'
    )
      continue
    const headIdx = arcHeadAt(t, lo, hi, excluded)
    if (headIdx < 0 || !deleted.has(headIdx)) continue
    const headTok = tokens[headIdx]
    const reHead = arcHeadAt(headTok, lo, hi, excluded)
    if (REATTACH.has(deprelBase(t)) && reHead >= 0 && !deleted.has(reHead)) {
      const strandedCc = tokens.some(
        (child, k) =>
          k >= lo &&
          k < hi &&
          !excluded.has(k) &&
          !deleted.has(k) &&
          arcHeadAt(child, lo, hi, excluded) === i &&
          deprelBase(child) === 'cc',
      )
      if (!strandedCc) continue
    }
    return `kept ${t.deprel} head deleted`
  }
  return null
}

/**
 * Reason to promote when a deleted subject belongs to a kept head.
 * Null when no deleted token in the slice is such a subject.
 * @param {Array<{head: number, deprel: string, upos?: string}>} tokens
 * @param {ReadonlySet<number>} deleted
 * @param {number} lo
 * @param {number} hi
 * @param {ReadonlySet<number>} excluded
 * @returns {string | null}
 */
function deletedSubjectReason(tokens, deleted, lo, hi, excluded) {
  for (let i = lo; i < hi; i++) {
    const t = tokens[i]
    if (!deleted.has(i) || excluded.has(i)) continue
    const headIdx = arcHeadAt(t, lo, hi, excluded)
    if (headIdx < 0 || deleted.has(headIdx)) continue
    if (deprelBase(t) === 'nsubj' || deprelBase(t) === 'csubj')
      return 'deleted subject of kept head'
  }
  return null
}

/**
 * Reason to promote when a deleted copula belongs to a predicate with
 * a kept subject. Null when no deleted token in the slice is such a
 * copula.
 * @param {Array<{head: number, deprel: string, upos?: string}>} tokens
 * @param {ReadonlySet<number>} deleted
 * @param {number} lo
 * @param {number} hi
 * @param {ReadonlySet<number>} excluded
 * @returns {string | null}
 */
function deletedCopulaReason(tokens, deleted, lo, hi, excluded) {
  for (let i = lo; i < hi; i++) {
    const t = tokens[i]
    if (!deleted.has(i) || excluded.has(i) || t.deprel !== 'cop') continue
    const headIdx = arcHeadAt(t, lo, hi, excluded)
    if (headIdx < 0 || deleted.has(headIdx)) continue
    for (let j = lo; j < hi; j++) {
      const s = tokens[j]
      if (
        arcHeadAt(s, lo, hi, excluded) === headIdx &&
        deprelBase(s) === 'nsubj' &&
        !deleted.has(j) &&
        !excluded.has(j)
      )
        return 'deleted copula of predicate'
    }
  }
  return null
}

/**
 * Reason to promote when a deleted object or oblique strands a kept
 * phrasal particle of the same verb (`picked up the cup` minus `cup`
 * leaves `picked up`). Null when no such particle survives.
 * @param {Array<{head: number, deprel: string, upos?: string}>} tokens
 * @param {ReadonlySet<number>} deleted
 * @param {number} lo
 * @param {number} hi
 * @param {ReadonlySet<number>} excluded
 * @returns {string | null}
 */
function strandedParticleReason(tokens, deleted, lo, hi, excluded) {
  for (let i = lo; i < hi; i++) {
    const t = tokens[i]
    if (!deleted.has(i) || excluded.has(i)) continue
    const base = deprelBase(t)
    if (base !== 'obj' && base !== 'obl') continue
    const headIdx = arcHeadAt(t, lo, hi, excluded)
    if (headIdx < 0 || deleted.has(headIdx)) continue
    const stranded = tokens.some(
      (child, k) =>
        k >= lo &&
        k < hi &&
        !excluded.has(k) &&
        !deleted.has(k) &&
        arcHeadAt(child, lo, hi, excluded) === headIdx &&
        (child.deprel === 'compound:prt' || child.deprel === 'prt'),
    )
    if (stranded) return 'particle stranded by deleted object'
  }
  return null
}

/**
 * Whether token `headIdx` has a kept, non-excluded child in the slice
 * whose deprel base is in `bases`.
 * @param {Array<{head: number, deprel: string, upos?: string}>} tokens
 * @param {ReadonlySet<number>} deleted
 * @param {number} lo
 * @param {number} hi
 * @param {ReadonlySet<number>} excluded
 * @param {number} headIdx
 * @param {ReadonlySet<string>} bases
 * @returns {boolean}
 */
function hasKeptChildOf(tokens, deleted, lo, hi, excluded, headIdx, bases) {
  for (let j = lo; j < hi; j++) {
    const child = tokens[j]
    if (deleted.has(j) || excluded.has(j)) continue
    if (arcHeadAt(child, lo, hi, excluded) === headIdx && bases.has(deprelBase(child))) return true
  }
  return false
}

/**
 * Reason to promote when a deleted `obj` or `ccomp` leaves its kept
 * head with no surviving `obj`/`ccomp`/`xcomp` (`signed contracts`
 * minus `contracts` leaves `signed` stranded) and no surviving `conj`
 * child of the deleted object itself (`kept ledgers and journals`
 * minus `ledgers and` reattaches `journals`). Null when no such
 * dependent is deleted.
 * @param {Array<{head: number, deprel: string, upos?: string}>} tokens
 * @param {ReadonlySet<number>} deleted
 * @param {number} lo
 * @param {number} hi
 * @param {ReadonlySet<number>} excluded
 * @returns {string | null}
 */
function deletedObjectReason(tokens, deleted, lo, hi, excluded) {
  for (let i = lo; i < hi; i++) {
    const t = tokens[i]
    if (!deleted.has(i) || excluded.has(i)) continue
    const base = deprelBase(t)
    if (base !== 'obj' && base !== 'ccomp') continue
    const headIdx = arcHeadAt(t, lo, hi, excluded)
    if (headIdx < 0 || deleted.has(headIdx)) continue
    const surviving =
      hasKeptChildOf(tokens, deleted, lo, hi, excluded, headIdx, COMPLEMENTS) ||
      hasKeptChildOf(tokens, deleted, lo, hi, excluded, i, CONJUNCTS)
    if (!surviving) return 'deleted object of kept verb'
  }
  return null
}

/**
 * Promote a cut when a surviving clause loses the token it hangs from.
 * Only tokens inside the slice count. A head outside the slice counts as
 * root, so a quote fragment does not promote on a head the caller left out.
 * `excluded` indices (fallen quotes inside the slice) never judge as
 * dependents and count as outside heads, while kept tokens either side
 * of an excluded run still judge arcs between themselves.
 * @param {Array<{head: number, deprel: string, upos?: string}>} tokens 0-based, head 0=root else 1-based
 * @param {ReadonlySet<number>} deleted 0-based token indices proposed for deletion
 * @param {number} [sliceStart] first token index of the slice
 * @param {number} [sliceEnd] slice end, exclusive
 * @param {ReadonlySet<number>} [excluded] token indices left out of the slice
 * @returns {{promote: boolean, reason: string}}
 */
function arcRule(tokens, deleted, sliceStart = 0, sliceEnd = tokens.length, excluded = new Set()) {
  if (tokens.length === 0) return { promote: false, reason: '' }
  const lo = Math.max(0, sliceStart)
  const hi = Math.min(tokens.length, sliceEnd)
  const reason =
    keptArcReason(tokens, deleted, lo, hi, excluded) ??
    deletedSubjectReason(tokens, deleted, lo, hi, excluded) ??
    deletedCopulaReason(tokens, deleted, lo, hi, excluded) ??
    strandedParticleReason(tokens, deleted, lo, hi, excluded) ??
    deletedObjectReason(tokens, deleted, lo, hi, excluded)
  return reason ? { promote: true, reason } : { promote: false, reason: '' }
}

export { directedMST, meanPool, decodeUD, arcRule }
