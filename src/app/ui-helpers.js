// @ts-strict
// Pure UI helpers extracted from index.js: settings migration, cuts
// body rendering, and tic list metadata reads/writes. Host access
// (context(), saving) stays in index.js; these take plain objects.

/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').Cut} Cut */
/** @typedef {import('../core/types.js').WhyHit} WhyHit */

import { hitCandidateKeys, lemmaKey, wordKey } from '../core/ignore-store.js'
import { DEFAULT_OPAQUE, DEFAULT_WORDS, splitList } from '../lists/lists.js'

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
 * Human labels for scorch guard names in `why.guards`.
 * @type {Record<string, string>}
 */
const GUARD_LABELS = {
  fraction: 'listed words take most of it',
  below: 'remnant below the word floor',
  dangling: 'remnant would dangle',
  'verb-stranded': 'remnant would strand a verb',
  'hud-capped': 'capped to matched words in a HUD',
  'comma-trim': 'comma-led clause trim',
}

const LEMMA_PREFIX = /^[NV]:/u

/**
 * One scorch hit as `` "text" `` plus its source qualifier, when any.
 * @param {WhyHit} hit
 * @returns {string}
 */
function whyHitText(hit) {
  const base = `"${hit.text}"`
  if (hit.source === 'lemma') {
    const lemma = (hit.lemma ?? '').replace(LEMMA_PREFIX, '')
    return lemma ? `${base} (lemma ${lemma})` : base
  }
  if (hit.source === 'regex') return `${base} (pattern)`
  if (hit.source === 'structural') return `${base} (structural trope)`
  return base
}

/**
 * One Ignore button for an entry key, disabled when the entry is already
 * effectively ignored. Pattern entries carry the full pattern as the title
 * because the label stays short.
 * @param {string} key
 * @param {boolean} ignored
 * @returns {string}
 */
function ignoreButton(key, ignored) {
  const attrs = `type="button" class="redpen-ignore-btn" data-redpen-ignore-entry="${escapeHtml(key)}"`
  if (ignored) return `<button ${attrs} disabled>Ignored</button>`
  if (key.startsWith('pattern:'))
    return `<button ${attrs} title="${escapeHtml(key.slice('pattern:'.length))}">Ignore pattern</button>`
  if (key.startsWith('trope:')) return `<button ${attrs}>Ignore trope</button>`
  const bare = key.startsWith('word:')
    ? key.slice('word:'.length)
    : key.startsWith('lemma:')
      ? key.slice('lemma:'.length).replace(LEMMA_PREFIX, '')
      : key
  return `<button ${attrs}>${escapeHtml(`Ignore "${bare}"`)}</button>`
}

/**
 * Whether an entry button renders disabled. Pattern and trope entries
 * filter only on their prefixed key or the raw pattern or trope behind it,
 * so a word key on the hit surface must not disable their buttons; word
 * and lemma buttons use every candidate key for the hit.
 * @param {string} key
 * @param {WhyHit} hit
 * @param {ReadonlySet<string>} ignored
 * @returns {boolean}
 */
function entryIgnored(key, hit, ignored) {
  if (key.startsWith('pattern:'))
    return ignored.has(key) || ignored.has(key.slice('pattern:'.length))
  if (key.startsWith('trope:')) return ignored.has(key) || ignored.has(key.slice('trope:'.length))
  return ignored.has(key) || hitCandidateKeys(hit).some((candidate) => ignored.has(candidate))
}

/**
 * Ignore buttons for one scorch cut, one per distinct entry among its hits.
 * Legacy hits recorded before entries existed key from their surface word
 * or their typed lemma; legacy pattern and structural hits get no button
 * because no entry names them.
 * @param {Cut} cut
 * @param {ReadonlySet<string>} ignored
 * @returns {string}
 */
function ignoreButtons(cut, ignored) {
  if (!cut.why) return ''
  /** @type {Set<string>} */
  const seen = new Set()
  /** @type {string[]} */
  const buttons = []
  for (const hit of cut.why.hits) {
    const key =
      hit.entry ??
      (hit.source === 'word'
        ? wordKey(hit.text)
        : hit.source === 'lemma' && hit.lemma
          ? lemmaKey(hit.lemma)
          : null)
    if (!key || seen.has(key)) continue
    seen.add(key)
    buttons.push(ignoreButton(key, entryIgnored(key, hit, ignored)))
  }
  return buttons.length > 0 ? ` ${buttons.join(' ')}` : ''
}

/**
 * Plain-text reason one cut fired: model kind and percentage score, or the
 * scorch verdict with its hits and the guards that shaped the cut.
 * @param {Cut} cut
 * @returns {string}
 */
function cutWhy(cut) {
  if (cut.why) {
    const hits = cut.why.hits.map(whyHitText).join(', ') || 'listed match'
    const guards = cut.why.guards.map((guard) => GUARD_LABELS[guard] ?? guard)
    return `Scorch ${cut.why.verdict}: ${hits}${guards.length > 0 ? ` — ${guards.join('; ')}` : ''}`
  }
  const score = cut.score !== undefined ? ` (${Math.round(cut.score * 100)}%)` : ''
  if (cut.kind === 'sentence') return `Model whole sentence${score}`
  if (cut.kind === 'tail') return `Model tail${score}`
  if (cut.kind === 'head') return `Model head${score}`
  return `Cut${score}`
}

/**
 * Display entries for `cutsBody`: record cuts in span order when present,
 * else the raw spans of legacy span-only records.
 * @param {{ spans: Range[], cuts?: Cut[] }} record
 * @returns {{ span: Range, cut: Cut | null }[]}
 */
function cutEntries(record) {
  const cuts = (record.cuts ?? []).filter((cut) => Array.isArray(cut.span))
  return cuts.length > 0
    ? [...cuts]
        .sort((a, b) => a.span[0] - b.span[0] || a.span[1] - b.span[1])
        .map((cut) => ({ span: cut.span, cut }))
    : record.spans.map((span) => ({ span, cut: null }))
}

/**
 * One struck span and its why-list item: with a cut, the span carries a
 * `` #number reason `` title and the item quotes a truncated excerpt of
 * what was removed, with Ignore buttons for scorch entries; span-only
 * entries render the bare struck span.
 * @param {string} removed
 * @param {Cut | null} cut
 * @param {number} number
 * @param {ReadonlySet<string>} ignored
 * @returns {{ html: string, item: string | null }}
 */
function struckSpan(removed, cut, number, ignored) {
  if (!cut)
    return { html: `<span class="redpen-deleted">${escapeHtml(removed)}</span>`, item: null }
  const reason = cutWhy(cut)
  const excerpt = cut.removed?.trim() ? cut.removed.trim() : removed.trim()
  const shown = excerpt.length > 48 ? `${excerpt.slice(0, 48).trimEnd()}…` : excerpt
  return {
    html: `<span class="redpen-deleted" title="${escapeHtml(`#${number} ${reason}`)}">${escapeHtml(removed)}</span>`,
    item: `<li>#${number} ${escapeHtml(`"${shown}" — ${reason}`)}${ignoreButtons(cut, ignored)}</li>`,
  }
}

/**
 * Cuts view body: when the record carries cuts, Model and Scorch sections
 * (both always, `None` when empty) precede the annotated original, whose
 * spans keep the same global `#number` titles the section items carry.
 * Legacy span-only records render the bare annotated diff.
 * @param {{ original: string, spans: Range[], cuts?: Cut[] }} record
 * @param {Iterable<string>} [ignoredKeys] Effective ignore keys; matching entries render disabled.
 * @returns {string}
 */
function cutsBody(record, ignoredKeys = []) {
  const ignored = new Set(ignoredKeys)
  const entries = cutEntries(record)
  let html = ''
  let pos = 0
  /** @type {{ scorch: boolean, item: string }[]} */
  const items = []
  for (const { span, cut } of entries) {
    const from = Math.max(span[0], pos)
    if (from > pos) html += escapeHtml(record.original.slice(pos, from))
    const removed = record.original.slice(from, Math.max(span[1], from))
    if (cut && removed.trim().length === 0) {
      pos = Math.max(span[1], from)
      continue
    }
    const { html: spanHtml, item } = struckSpan(removed, cut, items.length + 1, ignored)
    html += spanHtml
    if (item) items.push({ scorch: Boolean(cut?.why), item })
    pos = Math.max(span[1], from)
  }
  html += escapeHtml(record.original.slice(pos))
  if (items.length === 0) return html
  /**
   * @param {string} title
   * @param {{ scorch: boolean, item: string }[]} sectionItems
   * @returns {string}
   */
  const section = (title, sectionItems) =>
    `<div class="redpen-cuts-section"><h4 class="redpen-cuts-heading">${title} (${sectionItems.length})</h4>` +
    (sectionItems.length > 0
      ? `<ul class="redpen-cuts-why">${sectionItems.map((entry) => entry.item).join('')}</ul>`
      : `<p class="redpen-cuts-none">None</p>`) +
    `</div>`
  return (
    section(
      'Model cuts',
      items.filter((entry) => !entry.scorch),
    ) +
    section(
      'Scorch cuts',
      items.filter((entry) => entry.scorch),
    ) +
    html
  )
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

export { applySettings, cutWhy, cutsBody, ensureTicListsOf, escapeHtml, ticListsOf }
