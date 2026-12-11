// @ts-strict
// Pure UI helpers extracted from index.js: settings merge, cuts
// body rendering, and tic list metadata reads/writes. Host access
// (context(), saving) stays in index.js; these take plain objects.

/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').Cut} Cut */
/** @typedef {import('../core/types.js').WhyHit} WhyHit */

import { hitCandidateKeys } from '../core/ignore-store.js'
import { DEFAULT_OPAQUE, splitList } from '../lists/lists.js'

/**
 * Merge stored settings over defaults in place: drop stored
 * `undefined` values that would shadow defaults, then assign
 * defaults under stored values.
 * @param {Record<string, any>} current Stored settings object (mutated, returned merged).
 * @param {Record<string, any>} initial Default values.
 * @returns {Record<string, any>}
 */
function applySettings(current, initial) {
  // Legacy single-field settings, migrated once: `words` became
  // `customWords`, and the old effective `opaqueTags` list became
  // `useDefaultOpaqueTags` + `customOpaqueTags`, preserving the
  // effective opaque list exactly. Stored new fields win; the legacy
  // keys are then dropped so the drawer controls govern again.
  if (current.words !== undefined) {
    if (current.customWords === undefined) current.customWords = current.words
    current.words = undefined
  }
  if (current.opaqueTags !== undefined) {
    const legacy = splitList(current.opaqueTags)
    const defaults = splitList(DEFAULT_OPAQUE)
    const coversDefaults = defaults.every((tag) => legacy.includes(tag))
    if (current.useDefaultOpaqueTags === undefined) current.useDefaultOpaqueTags = coversDefaults
    if (current.customOpaqueTags === undefined)
      current.customOpaqueTags = (
        coversDefaults ? legacy.filter((tag) => !defaults.includes(tag)) : legacy
      ).join('|')
    current.opaqueTags = undefined
  }
  // A stored `undefined` must not override the initial value it shadows.
  for (const key of Object.keys(initial)) {
    if (current[key] === undefined) delete current[key]
  }
  return Object.assign(current, { ...initial, ...current })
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
 * because the label stays short. `mesid` stamps the popup's message index
 * on the button so an Ignore click can pin that message for re-cutting
 * even outside the recent recut window.
 * @param {string} key
 * @param {boolean} ignored
 * @param {number} [mesid]
 * @returns {string}
 */
function ignoreButton(key, ignored, mesid) {
  const target =
    mesid === undefined ? '' : ` data-redpen-ignore-mesid="${escapeHtml(String(mesid))}"`
  const attrs = `type="button" class="redpen-ignore-btn" data-redpen-ignore-entry="${escapeHtml(key)}"${target}`
  if (ignored) return `<button ${attrs} disabled>Ignored</button>`
  if (key.startsWith('pattern:'))
    return `<button ${attrs} title="${escapeHtml(key.slice('pattern:'.length))}">Ignore pattern</button>`
  if (key.startsWith('trope:')) return `<button ${attrs}>Ignore trope</button>`
  let bare = key
  if (key.startsWith('word:')) bare = key.slice('word:'.length)
  else if (key.startsWith('lemma:')) bare = key.slice('lemma:'.length).replace(LEMMA_PREFIX, '')
  return `<button ${attrs}>${escapeHtml(`Ignore "${bare}"`)}</button>`
}

/**
 * Whether an entry button renders disabled. Uses the same candidate keys
 * as `matchIgnored`, so any ignore that stops this hit — its entry key, a
 * raw pattern or trope, or a word key on the hit surface — disables it.
 * @param {string} key
 * @param {WhyHit} hit
 * @param {ReadonlySet<string>} ignored
 * @returns {boolean}
 */
function entryIgnored(key, hit, ignored) {
  return ignored.has(key) || hitCandidateKeys(hit).some((candidate) => ignored.has(candidate))
}

/**
 * Ignore buttons for one scorch cut, one per distinct entry among its hits.
 * Hits without an entry get no button.
 * @param {Cut} cut
 * @param {ReadonlySet<string>} ignored
 * @param {number} [mesid]
 * @returns {string}
 */
function ignoreButtons(cut, ignored, mesid) {
  if (!cut.why) return ''
  /** @type {Set<string>} */
  const seen = new Set()
  /** @type {string[]} */
  const buttons = []
  for (const hit of cut.why.hits) {
    const key = hit.entry
    if (!key || seen.has(key)) continue
    seen.add(key)
    buttons.push(ignoreButton(key, entryIgnored(key, hit, ignored), mesid))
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
 * Display entries for `cutsBody`: record cuts in span order.
 * @param {{ cuts?: Cut[] }} record
 * @returns {{ span: Range, cut: Cut }[]}
 */
function cutEntries(record) {
  const cuts = (record.cuts ?? []).filter((cut) => Array.isArray(cut.span))
  return [...cuts]
    .sort((a, b) => a.span[0] - b.span[0] || a.span[1] - b.span[1])
    .map((cut) => ({ span: cut.span, cut }))
}

/**
 * One struck span and its why-list item: the span carries a
 * `` #number reason `` title and the item quotes a truncated excerpt of
 * what was removed, with Ignore buttons for scorch entries. Lane is the
 * scorch predicate, so a cut colours scorch iff it carries `why`.
 * @param {string} removed
 * @param {Cut} cut
 * @param {number} number
 * @param {ReadonlySet<string>} ignored
 * @param {number} [mesid]
 * @returns {{ html: string, item: string }}
 */
function struckSpan(removed, cut, number, ignored, mesid) {
  const lane = cut.why ? 'scorch' : 'model'
  const reason = cutWhy(cut)
  const excerpt = cut.removed?.trim() ? cut.removed.trim() : removed.trim()
  const shown = excerpt.length > 48 ? `${excerpt.slice(0, 48).trimEnd()}…` : excerpt
  return {
    html: `<span class="redpen-deleted redpen-deleted--${lane}" title="${escapeHtml(`#${number} ${reason}`)}">${escapeHtml(removed)}</span>`,
    item: `<li>#${number} ${escapeHtml(`"${shown}" — ${reason}`)}${ignoreButtons(cut, ignored, mesid)}</li>`,
  }
}

/**
 * Cuts view body: when the record carries cuts, Model and Scorch sections
 * (both always, `None` when empty) precede the annotated original, whose
 * spans keep the same global `#number` titles the section items carry.
 * A record without cuts renders the plain original.
 * @param {{ original: string, spans: Range[], cuts?: Cut[] }} record
 * @param {Iterable<string>} [ignoredKeys] Effective ignore keys; matching entries render disabled.
 * @param {number} [mesid] Popup message index stamped on Ignore buttons for immediate re-cut.
 * @returns {string}
 */
function cutsBody(record, ignoredKeys = [], mesid = undefined) {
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
    if (removed.trim().length === 0) {
      pos = Math.max(span[1], from)
      continue
    }
    const { html: spanHtml, item } = struckSpan(removed, cut, items.length + 1, ignored, mesid)
    html += spanHtml
    items.push({ scorch: Boolean(cut.why), item })
    pos = Math.max(span[1], from)
  }
  html += escapeHtml(record.original.slice(pos))
  if (items.length === 0) return html
  /**
   * @param {string} lane
   * @param {string} title
   * @param {{ scorch: boolean, item: string }[]} sectionItems
   * @returns {string}
   */
  const section = (lane, title, sectionItems) =>
    `<div class="redpen-cuts-section"><h4 class="redpen-cuts-heading"><span class="redpen-cuts-swatch redpen-cuts-swatch--${lane}" aria-hidden="true"></span>${title} (${sectionItems.length})</h4>` +
    (sectionItems.length > 0
      ? `<ul class="redpen-cuts-why">${sectionItems.map((entry) => entry.item).join('')}</ul>`
      : `<p class="redpen-cuts-none">None</p>`) +
    `</div>`
  return (
    section(
      'model',
      'Model cuts',
      items.filter((entry) => !entry.scorch),
    ) +
    section(
      'scorch',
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
