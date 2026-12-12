// @ts-strict

// Strand-guard arc rule over decoded UD tokens: a surviving clause
// promotes when it loses the token it hangs from.

const COMPLEMENTS = new Set(['obj', 'ccomp', 'xcomp'])
const REATTACH = new Set(['conj', 'advcl'])
const CONJUNCTS = new Set(['conj'])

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

export { arcRule }
