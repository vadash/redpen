// @ts-strict
// Ignore-list replica model: one stamp per entry key, merged last-write-wins
// so two storage replicas converge without coordination.

/** @typedef {import('./types.js').IgnoreEntry} IgnoreEntry */
/** @typedef {import('./types.js').IgnoreMap} IgnoreMap */
const TYPED_LEMMA = /^([NV]):(.*)$/iu

/**
 * @param {string} text
 * @returns {string}
 */
function normalizeWordKey(text) {
  return text.trim().toLowerCase().replace(/[‘’]/gu, "'").replace(/\s+/gu, ' ')
}

/**
 * @param {string} text
 * @returns {string}
 */
function wordKey(text) {
  return `word:${normalizeWordKey(text)}`
}

/**
 * @param {string} typed Typed lemma (`V:file`, `N:cats`) or a bare lemma word.
 * @returns {string}
 */
function lemmaKey(typed) {
  const match = TYPED_LEMMA.exec(typed.trim())
  if (!match) return `lemma:${normalizeWordKey(typed)}`
  return `lemma:${match[1].toUpperCase()}:${normalizeWordKey(match[2])}`
}

/**
 * @param {string} entry Exact list entry as written, slashes and flags included.
 * @returns {string}
 */
function patternKey(entry) {
  return `pattern:${entry.trim()}`
}

/**
 * @param {string} trope Structural trope id.
 * @returns {string}
 */
function tropeKey(trope) {
  return `trope:${trope.trim()}`
}

/**
 * Per-key last-write-wins union: the higher stamp wins and `gone` wins a tie,
 * so concurrent edits converge whatever order replicas merge in. Entries are
 * copied, so neither input is mutated or aliased by the result.
 * @param {IgnoreMap | null | undefined} a
 * @param {IgnoreMap | null | undefined} b
 * @returns {IgnoreMap}
 */
function mergeIgnore(a, b) {
  /** @type {IgnoreMap} */
  const merged = {}
  for (const source of [a, b]) {
    for (const [key, entry] of Object.entries(source ?? {})) {
      const held = merged[key]
      if (!held || entry.ts > held.ts || (entry.ts === held.ts && entry.gone))
        merged[key] = { gone: entry.gone, ts: entry.ts }
    }
  }
  return merged
}

/**
 * @param {IgnoreMap | null | undefined} map
 * @returns {string[]} Keys present and not gone.
 */
function effectiveKeys(map) {
  return Object.keys(map ?? {}).filter((key) => map?.[key]?.gone === false)
}

/**
 * @param {IgnoreMap | null | undefined} map
 * @param {string} key
 * @param {boolean} gone
 * @param {number} [ts]
 * @returns {IgnoreMap}
 */
function stampEntry(map, key, gone, ts = Date.now()) {
  return { ...(map ?? {}), [key]: { gone, ts } }
}

export {
  effectiveKeys,
  lemmaKey,
  mergeIgnore,
  normalizeWordKey,
  patternKey,
  stampEntry,
  tropeKey,
  wordKey,
}
