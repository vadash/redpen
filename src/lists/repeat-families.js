// @ts-strict
// Keep authored entries unchanged for pattern ignores and cut provenance.

/** @type {Map<string, string>} */
const families = new Map()
/** @type {Set<string>} */
const wordFamilies = new Set()

/**
 * @param {string} family
 * @param {string} entry
 */
function inFamily(family, entry) {
  const pattern = entry.startsWith('/')
  if (!pattern) wordFamilies.add(`family:${family}`)
  families.set(pattern ? `pattern:${entry}` : `word:${entry}`, `family:${family}`)
  return entry
}

/** @param {string} entry */
function repeatFamily(entry) {
  return families.get(entry)
}

/** @param {string | undefined} entry */
function* familyEntries(entry) {
  const family = entry && families.get(entry)
  if (!family) return
  for (const [key, value] of families) if (value === family && key !== entry) yield key
}

/** @param {string} key */
function needsWordMatcher(key) {
  const identity = key.slice(key.indexOf('|') + 1)
  return identity.startsWith('word:') || wordFamilies.has(identity)
}

export { familyEntries, inFamily, needsWordMatcher, repeatFamily }
