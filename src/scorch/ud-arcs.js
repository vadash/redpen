// @ts-strict

// Strand-guard arc rule over decoded UD tokens: a surviving clause
// promotes when it loses the token it hangs from.

const COMPLEMENTS = new Set(['obj', 'ccomp'])
const REATTACH = new Set(['conj', 'advcl'])
const CONJUNCTS = new Set(['conj'])
const AUX_MARK = new Set(['aux', 'mark'])
const NOMINAL = new Set(['NOUN', 'PROPN', 'PRON'])
const DEGREE = new Set(['so', 'too', 'such', 'enough'])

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
 * Whether `t` is punctuation or a placeholder that never counts as a
 * word for arc judgement.
 * @param {{deprel: string, text?: string, upos?: string}} t
 * @returns {boolean}
 */
function isPunct(t) {
  return t.deprel === 'punct' || t.upos === 'PUNCT' || t.text === '*' || t.text === '_'
}

/**
 * Reason to promote when a deleted head leaves a kept token hanging
 * and it cannot reattach. A reattach dependent (`conj`, `advcl`) with
 * a surviving head promotes only when a kept `cc` still points at it.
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
    if (deleted.has(i) || excluded.has(i) || isPunct(t)) continue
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
 * Punctuation-bounded clause around `at` inside the slice.
 * @param {Array<{deprel: string, upos?: string, text?: string}>} tokens
 * @param {number} lo
 * @param {number} hi
 * @param {ReadonlySet<number>} excluded
 * @param {number} at
 * @returns {[number, number]}
 */
function clauseOf(tokens, lo, hi, excluded, at) {
  let from = at
  while (from > lo && !excluded.has(from - 1) && !isPunct(tokens[from - 1])) from--
  let to = at + 1
  while (to < hi && !excluded.has(to) && !isPunct(tokens[to])) to++
  return [from, to]
}

/**
 * Whether the clause `[from, to)` holds a kept predicate other than `skip`.
 * @param {Array<{upos?: string, deprel: string}>} tokens
 * @param {ReadonlySet<number>} deleted
 * @param {number} from
 * @param {number} to
 * @param {number} skip
 * @returns {boolean}
 */
function hasKeptPredicate(tokens, deleted, from, to, skip) {
  for (let k = from; k < to; k++) {
    if (k === skip || deleted.has(k)) continue
    const t = tokens[k]
    if (t.upos === 'VERB' || t.upos === 'AUX' || deprelBase(t) === 'cop') return true
  }
  return false
}

/**
 * Whether the nearest kept word before `at` is a nominal that heads its
 * own phrase, so a following participle can stand as its predicate.
 * @param {Array<{head: number, deprel: string, upos?: string}>} tokens
 * @param {ReadonlySet<number>} deleted
 * @param {number} lo
 * @param {number} hi
 * @param {ReadonlySet<number>} excluded
 * @param {number} at
 * @returns {boolean}
 */
function hasNominalAnchor(tokens, deleted, lo, hi, excluded, at) {
  let anchor = at - 1
  while (anchor >= lo && (deleted.has(anchor) || excluded.has(anchor) || isPunct(tokens[anchor])))
    anchor--
  const before = tokens[anchor]
  if (!before || !NOMINAL.has(before.upos ?? '')) return false
  return arcHeadAt(before, lo, hi, excluded) < at
}

/**
 * Reason to promote when a deleted participial verb leaves its
 * punctuation-bounded clause with no predicate (`Drop [is] noted` minus
 * `noted` leaves a bare `Drop`). A verb deleted as a nominal modifier
 * strands the clause when no kept verb, auxiliary, or copula remains
 * before the next boundary. Null otherwise.
 * @param {Array<{head: number, deprel: string, upos?: string}>} tokens
 * @param {ReadonlySet<number>} deleted
 * @param {number} lo
 * @param {number} hi
 * @param {ReadonlySet<number>} excluded
 * @returns {string | null}
 */
function deletedParticipleReason(tokens, deleted, lo, hi, excluded) {
  for (let i = lo; i < hi; i++) {
    if (!deleted.has(i) || excluded.has(i)) continue
    const t = tokens[i]
    if (t.upos !== 'VERB') continue
    const base = deprelBase(t)
    if (base !== 'acl' && base !== 'amod') continue
    const headIdx = arcHeadAt(t, lo, hi, excluded)
    if (headIdx < 0 || deleted.has(headIdx)) continue
    if (!hasNominalAnchor(tokens, deleted, lo, hi, excluded, i)) continue
    const [from, to] = clauseOf(tokens, lo, hi, excluded, i)
    if (!hasKeptPredicate(tokens, deleted, from, to, i))
      return 'deleted participle of verbless clause'
  }
  return null
}

/**
 * Reason to promote when a deleted auxiliary or marker belonged to a
 * kept head (`wants to dance` minus `to` leaves `wants dance`). Null
 * when no deleted token in the slice is such a dependent.
 * @param {Array<{head: number, deprel: string, upos?: string}>} tokens
 * @param {ReadonlySet<number>} deleted
 * @param {number} lo
 * @param {number} hi
 * @param {ReadonlySet<number>} excluded
 * @returns {string | null}
 */
function deletedAuxMarkReason(tokens, deleted, lo, hi, excluded) {
  for (let i = lo; i < hi; i++) {
    const t = tokens[i]
    if (!deleted.has(i) || excluded.has(i)) continue
    const base = deprelBase(t)
    if (!AUX_MARK.has(base)) continue
    const headIdx = arcHeadAt(t, lo, hi, excluded)
    if (headIdx < 0 || deleted.has(headIdx)) continue
    return `deleted ${base} of kept head`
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
        child.deprel === 'compound:prt',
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
 * Kept xcomp that still heads its own predicate. A bare participial
 * xcomp after the deleted object is a reduced clause hanging off that
 * object (`read receipt deployed`), so it does not survive the cut.
 * @param {Array<{head: number, deprel: string, upos?: string}>} tokens
 * @param {ReadonlySet<number>} deleted
 * @param {number} lo
 * @param {number} hi
 * @param {ReadonlySet<number>} excluded
 * @param {number} headIdx
 * @param {number} objIdx
 * @returns {boolean}
 */
function hasStandingXcomp(tokens, deleted, lo, hi, excluded, headIdx, objIdx) {
  for (let j = lo; j < hi; j++) {
    const child = tokens[j]
    if (deleted.has(j) || excluded.has(j)) continue
    if (arcHeadAt(child, lo, hi, excluded) !== headIdx) continue
    if (deprelBase(child) !== 'xcomp') continue
    if (j <= objIdx || child.upos !== 'VERB') return true
    const marked = tokens.some(
      (mark, k) =>
        k >= lo &&
        k < hi &&
        !deleted.has(k) &&
        !excluded.has(k) &&
        deprelBase(mark) === 'mark' &&
        arcHeadAt(mark, lo, hi, excluded) === j,
    )
    if (marked) return true
  }
  return false
}

/**
 * Reason to promote when a deleted `obj` or `ccomp` leaves its kept
 * head with no surviving complement and no surviving `conj` child of
 * the deleted object. Null when no such dependent is deleted.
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
      hasStandingXcomp(tokens, deleted, lo, hi, excluded, headIdx, i) ||
      hasKeptChildOf(tokens, deleted, lo, hi, excluded, i, CONJUNCTS)
    if (!surviving) return 'deleted object of kept verb'
  }
  return null
}

/**
 * Nearest token before `at` that survives the cut.
 * @param {Array<{head: number, text?: string, deprel: string, upos?: string}>} tokens
 * @param {ReadonlySet<number>} deleted
 * @param {ReadonlySet<number>} excluded
 * @param {number} lo
 * @param {number} at
 * @returns {{head: number, text?: string, deprel: string, upos?: string} | undefined}
 */
function survivingBefore(tokens, deleted, excluded, lo, at) {
  for (let k = at - 1; k >= lo; k--) {
    if (deleted.has(k) || excluded.has(k)) continue
    return tokens[k]
  }
  return undefined
}

/**
 * Reason to promote when a deleted conjunct strands the coordinator of
 * the conjunct after it (`, breathless and high` minus `breathless`
 * leaves `, and high`). A kept word before it, with no punctuation
 * between, gives the coordinator a conjunct to lean on, so that case
 * stays.
 * @param {Array<{head: number, text?: string, deprel: string, upos?: string}>} tokens
 * @param {ReadonlySet<number>} deleted
 * @param {number} lo
 * @param {number} hi
 * @param {ReadonlySet<number>} excluded
 * @returns {string | null}
 */
function strandedCoordinatorReason(tokens, deleted, lo, hi, excluded) {
  for (let i = lo; i < hi - 1; i++) {
    if (!deleted.has(i) || excluded.has(i)) continue
    const cc = tokens[i + 1]
    if (deleted.has(i + 1) || excluded.has(i + 1) || deprelBase(cc) !== 'cc') continue
    const headIdx = arcHeadAt(cc, lo, hi, excluded)
    if (headIdx < 0 || deleted.has(headIdx)) continue
    const keptBefore = tokens.some(
      (t, k) => k >= lo && k < i && !deleted.has(k) && !excluded.has(k) && !isPunct(t),
    )
    const prev = survivingBefore(tokens, deleted, excluded, lo, i)
    if (keptBefore && prev !== undefined && !isPunct(prev)) continue
    return 'stranded coordinator after deleted conjunct'
  }
  return null
}

/**
 * Whether following heads from `from` reaches `to` without leaving the
 * slice or crossing a deleted or excluded token.
 * @param {Array<{head: number}>} tokens
 * @param {ReadonlySet<number>} deleted
 * @param {number} lo
 * @param {number} hi
 * @param {ReadonlySet<number>} excluded
 * @param {number} from
 * @param {number} to
 * @returns {boolean}
 */
function degreeChainReaches(tokens, deleted, lo, hi, excluded, from, to) {
  let cur = from
  for (let steps = 0; steps <= hi - lo; steps++) {
    if (cur === to) return true
    if (cur !== from && (deleted.has(cur) || excluded.has(cur))) return false
    const { head } = tokens[cur]
    if (head === 0) return false
    const next = head - 1
    if (next < lo || next >= hi) return false
    cur = next
  }
  return false
}

/**
 * Reason to promote when a deleted head ends a clause and a kept degree
 * result follows it (`bites her lip so hard it goes white` minus
 * `bites her lip`). The result may attach outside the clause, so the
 * strand shows only through a degree word right after the deleted run.
 * Null otherwise.
 * @param {Array<{head: number, text?: string, deprel: string, upos?: string}>} tokens
 * @param {ReadonlySet<number>} deleted
 * @param {number} lo
 * @param {number} hi
 * @param {ReadonlySet<number>} excluded
 * @returns {string | null}
 */
function strandedDegreeReason(tokens, deleted, lo, hi, excluded) {
  for (let d = lo; d < hi; d++) {
    if (!degreeStartsAfterDeletion(tokens, deleted, lo, d, excluded)) continue
    for (let i = d + 1; i < hi; i++) {
      if (!keptPredicateRoot(tokens, deleted, lo, hi, excluded, i)) continue
      if (!degreeChainReaches(tokens, deleted, lo, hi, excluded, d, i)) continue
      return 'degree result stranded after deleted head'
    }
  }
  return null
}

/**
 * Whether token `at` is a kept degree word whose previous token was
 * deleted, the surface join a result clause makes with its lost head.
 * @param {Array<{head: number, text?: string, deprel: string, upos?: string}>} tokens
 * @param {ReadonlySet<number>} deleted
 * @param {number} lo
 * @param {number} at
 * @param {ReadonlySet<number>} excluded
 * @returns {boolean}
 */
function degreeStartsAfterDeletion(tokens, deleted, lo, at, excluded) {
  const token = tokens[at]
  if (deleted.has(at) || excluded.has(at) || isPunct(token)) return false
  if (!DEGREE.has((token.text ?? '').toLowerCase())) return false
  return at > lo && deleted.has(at - 1) && !isPunct(tokens[at - 1])
}

/**
 * Whether token `at` is a kept predicate with its head outside the
 * slice, so only the degree chain below it can reveal the strand.
 * @param {Array<{head: number, deprel: string, upos?: string}>} tokens
 * @param {ReadonlySet<number>} deleted
 * @param {number} lo
 * @param {number} hi
 * @param {ReadonlySet<number>} excluded
 * @param {number} at
 * @returns {boolean}
 */
function keptPredicateRoot(tokens, deleted, lo, hi, excluded, at) {
  const token = tokens[at]
  if (deleted.has(at) || excluded.has(at) || isPunct(token)) return false
  if (token.upos !== 'VERB' && token.upos !== 'AUX') return false
  return arcHeadAt(token, lo, hi, excluded) === -1
}

/**
 * Promote a cut when a surviving clause loses the token it hangs from.
 * Only slice tokens count; a head outside the slice counts as root.
 * `excluded` tokens never judge as dependents and count as outside
 * heads, while kept tokens either side of an excluded run still judge
 * arcs between themselves.
 * @param {Array<{head: number, deprel: string, upos?: string}>} tokens
 * @param {ReadonlySet<number>} deleted
 * @param {number} [sliceStart]
 * @param {number} [sliceEnd]
 * @param {ReadonlySet<number>} [excluded]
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
    deletedParticipleReason(tokens, deleted, lo, hi, excluded) ??
    deletedAuxMarkReason(tokens, deleted, lo, hi, excluded) ??
    strandedParticleReason(tokens, deleted, lo, hi, excluded) ??
    deletedObjectReason(tokens, deleted, lo, hi, excluded) ??
    strandedCoordinatorReason(tokens, deleted, lo, hi, excluded) ??
    strandedDegreeReason(tokens, deleted, lo, hi, excluded)
  return reason ? { promote: true, reason } : { promote: false, reason: '' }
}

export { arcRule }
