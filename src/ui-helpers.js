// @ts-strict
// Pure UI helpers extracted from index.js: settings migration, cuts
// body rendering, and tic list metadata reads/writes. Host access
// (context(), saving) stays in index.js; these take plain objects.

/** @typedef {import('./types.js').Range} Range */

import { DEFAULT_OPAQUE, DEFAULT_WORDS, splitList } from './lists.js'

/**
 * Migrate a stored settings object in place and merge it over
 * `initial`: split a legacy `words` wall into useDefaultWords +
 * customWords, drop legacy keys, drop stored `undefined` values that
 * would shadow defaults, then assign defaults under stored values.
 * @param {Record<string, any>} current Stored settings object (mutated, returned merged).
 * @param {Record<string, any>} initial Default values.
 * @param {string[]} legacyKeys One-time legacy keys to delete.
 * @returns {{ merged: Record<string, any>, migrated: boolean }}
 */
function applySettings(current, initial, legacyKeys) {
  let migrated = false
  // One-time split of the old single `words` wall: entries beyond the
  // built-in list are the user's additions; a pared-down wall stays custom.
  const words = /** @type {string | undefined} */ (current.words)
  if (words !== undefined) {
    const old = splitList(words)
    const defaults = splitList(DEFAULT_WORDS)
    const known = new Set(defaults.map((word) => word.toLowerCase()))
    const extra = old.filter((word) => !known.has(word.toLowerCase()))
    if (old.length >= defaults.length / 2) {
      current.useDefaultWords ??= true
      current.customWords ??= extra.join('\n')
    } else {
      current.useDefaultWords ??= false
      current.customWords ??= old.join('\n')
    }
    // biome-ignore lint/performance/noDelete: migration must remove the legacy key so it is not saved again
    delete current.words
    migrated = true
  }
  // One-time split of a stored `opaqueTags` wall (the full default list
  // saved verbatim by older versions): entries beyond the shipped
  // defaults are the user's additions; newly shipped defaults then
  // reach the install on upgrade instead of staying missing forever.
  const opaque = /** @type {string | string[] | undefined} */ (current.opaqueTags)
  if (opaque !== undefined && 'useDefaultOpaqueTags' in initial) {
    const stored = splitList(opaque)
    const defaults = splitList(DEFAULT_OPAQUE)
    const known = new Set(defaults.map((name) => name.toLowerCase()))
    const extra = stored.filter((name) => !known.has(name.toLowerCase()))
    if (stored.length >= defaults.length / 2) {
      current.useDefaultOpaqueTags ??= true
      current.customOpaqueTags ??= extra.join('\n')
    } else {
      current.useDefaultOpaqueTags ??= false
      current.customOpaqueTags ??= stored.join('\n')
    }
    // biome-ignore lint/performance/noDelete: migration must remove the legacy key so it is not saved again
    delete current.opaqueTags
    migrated = true
  }
  for (const key of legacyKeys) {
    if (key in current) {
      delete current[key]
      migrated = true
    }
  }
  // A stored `undefined` must not override the initial value it shadows.
  for (const key of Object.keys(initial)) {
    if (current[key] === undefined) {
      delete current[key]
    }
  }
  const merged = Object.assign(current, { ...initial, ...current })
  return { merged, migrated }
}

/**
 * Escape text for HTML content.
 * @param {string} text
 * @returns {string}
 */
function escapeHtml(text) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/**
 * Cuts view body: original text with each span wrapped in a deleted
 * marker, spans clamped to forward order.
 * @param {{ original: string, spans: Range[] }} record
 * @returns {string}
 */
function cutsBody(record) {
  let html = ''
  let pos = 0
  for (const [start, end] of record.spans) {
    const from = Math.max(start, pos)
    if (from > pos) html += escapeHtml(record.original.slice(pos, from))
    const removed = record.original.slice(from, Math.max(end, from))
    html += `<span class="redpen-deleted">${escapeHtml(removed)}</span>`
    pos = Math.max(end, from)
  }
  return html + escapeHtml(record.original.slice(pos))
}

/**
 * Tic lists stored on chat metadata, defaulting to empty lists.
 * @param {{ redpen?: { dismissed?: unknown, adopted?: unknown } } | undefined} metadata
 * @returns {{ dismissed: string[], adopted: string[] }}
 */
function ticListsOf(metadata) {
  const stored = metadata?.redpen
  const dismissed = stored?.dismissed
  const adopted = stored?.adopted
  return {
    dismissed: Array.isArray(dismissed) ? dismissed : [],
    adopted: Array.isArray(adopted) ? adopted : [],
  }
}

/**
 * Live tic lists on chat metadata, created when absent. Callers mutate
 * the returned lists and save the metadata themselves.
 * @param {{ redpen?: { dismissed?: string[], adopted?: string[] } }} metadata
 * @returns {{ dismissed: string[], adopted: string[] }}
 */
function ensureTicListsOf(metadata) {
  // biome-ignore lint/suspicious/noAssignInExpressions: stored is the live metadata record that callers mutate and save
  const stored = (metadata.redpen ??= {})
  if (!Array.isArray(stored.dismissed)) stored.dismissed = []
  if (!Array.isArray(stored.adopted)) stored.adopted = []
  return /** @type {{ dismissed: string[], adopted: string[] }} */ (stored)
}

export { applySettings, cutsBody, ensureTicListsOf, escapeHtml, ticListsOf }
