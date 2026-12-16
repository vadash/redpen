// @ts-strict
// Banned vibes ("Ban similar") UI: embeds a surviving slop example with the frozen
// ELECTRA encoder, stores a compact int8 unit vector in `settings.customPrototypes`,
// and triggers a recut across recorded chat messages.

/** @typedef {import('../core/types.js').CustomPrototype} CustomPrototype */
/** @typedef {import('../core/types.js').RedpenDeps} RedpenDeps */
/** @typedef {{ busy: boolean }} VibeUiState */

import { encodeUnitVectorInt8 } from '../scorch/ud-embeddings.js'

const MAX_LABEL_CHARS = 72
const WHITESPACE = /\s+/gu
const EMBED_STATUS = 'Embedding…'

/**
 * Normalize example text for deduplication and stable ID generation.
 * @param {string} text
 * @returns {string}
 */
function normalizeVibeText(text) {
  return text.trim().replace(WHITESPACE, ' ')
}

/**
 * Deterministic short id derived from normalized example text (djb2 arithmetic hash).
 * @param {string} text
 * @returns {string}
 */
function vibeIdFor(text) {
  const lowered = text.toLowerCase()
  let hash = 5381
  for (let i = 0; i < lowered.length; i++) {
    hash = (hash * 33 + lowered.charCodeAt(i)) % 4294967291
  }
  return `v${hash.toString(36)}`
}

/**
 * Live mutable `customPrototypes` array on extension settings.
 * @param {RedpenDeps} deps
 * @returns {CustomPrototype[]}
 */
function ensureCustomPrototypes(deps) {
  const options = deps.settings()
  if (!Array.isArray(options.customPrototypes)) {
    options.customPrototypes = []
  } else if (Object.isFrozen(options.customPrototypes)) {
    options.customPrototypes = [...options.customPrototypes]
  }
  return /** @type {CustomPrototype[]} */ (options.customPrototypes)
}

/**
 * Build one banned-vibe row mirroring the ignore-list row layout.
 * @param {CustomPrototype} item
 * @param {(id: string) => void} onRemove
 * @returns {HTMLDivElement}
 */
function vibeRowEl(item, onRemove) {
  const row = document.createElement('div')
  row.className = 'rp-ignore-row'
  const label = document.createElement('span')
  label.className = 'rp-ignore-label'
  label.textContent =
    item.text.length > MAX_LABEL_CHARS
      ? `“${item.text.slice(0, MAX_LABEL_CHARS - 1)}…”`
      : `“${item.text}”`
  label.title = item.text
  const remove = document.createElement('button')
  remove.type = 'button'
  remove.className = 'menu_button'
  remove.dataset.redpenVibeRemove = item.id
  remove.textContent = '×'
  remove.setAttribute('aria-label', `Remove banned vibe: ${item.text}`)
  remove.addEventListener('click', () => onRemove(item.id))
  row.append(label, remove)
  return row
}

/**
 * Render all saved custom prototypes into the drawer list and update its count badge.
 * @param {RedpenDeps} deps
 * @param {(id: string) => void} onRemove
 */
function renderVibeRows(deps, onRemove) {
  const items = Array.isArray(deps.settings().customPrototypes)
    ? /** @type {readonly CustomPrototype[]} */ (deps.settings().customPrototypes)
    : []
  if (deps.vibeCountEl) deps.vibeCountEl.textContent = String(items.length)
  if (!deps.vibeRowsEl) return
  deps.vibeRowsEl.textContent = ''
  deps.vibeRowsEl.hidden = items.length === 0
  for (const item of items) deps.vibeRowsEl.append(vibeRowEl(item, onRemove))
}

/**
 * Toggle the busy state and drawer add-button disabled flag for one vibe-embedding cycle.
 * @param {boolean} busy
 * @param {RedpenDeps} deps
 * @param {VibeUiState} state
 */
function setVibeBusy(busy, deps, state) {
  state.busy = busy
  if (deps.vibeAddEl) deps.vibeAddEl.disabled = busy
}

/**
 * Embed one example sentence with the frozen ELECTRA encoder, store it in settings, and queue recut.
 * @param {string} rawText
 * @param {RedpenDeps} deps
 * @param {VibeUiState} state
 * @param {() => void} onRecut
 * @param {() => void} render
 * @returns {Promise<boolean>}
 */
async function banSimilarText(rawText, deps, state, onRecut, render) {
  if (state.busy) return false
  const text = normalizeVibeText(rawText)
  if (!text) return false
  setVibeBusy(true, deps, state)
  try {
    const score = await deps.loadedScorer()
    if (!score.udParse?.embed) {
      deps.errorToast('Semantic vibe banning is unavailable with this scorer.')
      return false
    }
    deps.setStatus?.(EMBED_STATUS)
    const [vec] = await score.udParse.embed([text])
    if (!vec || vec.length === 0) {
      deps.errorToast('Could not extract an embedding for that text.')
      return false
    }
    const list = ensureCustomPrototypes(deps)
    const id = vibeIdFor(text)
    const vector = encodeUnitVectorInt8(vec)
    const existing = list.findIndex(
      (item) => item.id === id || item.text.toLowerCase() === text.toLowerCase(),
    )
    if (existing >= 0) list[existing] = { id, text, vector }
    else list.push({ id, text, vector })
    deps.context().saveSettingsDebounced()
    render()
    onRecut()
    return true
  } catch (error) {
    deps.reportError(
      error,
      'Redpen could not save the banned vibe:',
      'Redpen could not save that banned vibe.',
    )
    return false
  } finally {
    if (deps.statusEl?.textContent === EMBED_STATUS) deps.setStatus?.('')
    setVibeBusy(false, deps, state)
  }
}

/**
 * Remove one banned vibe by id, persist settings, update the list, and queue recut.
 * @param {string} id
 * @param {RedpenDeps} deps
 * @param {() => void} onRecut
 * @param {() => void} render
 */
function removeVibe(id, deps, onRecut, render) {
  const list = ensureCustomPrototypes(deps)
  const next = list.filter((item) => item.id !== id)
  if (next.length === list.length) return
  deps.settings().customPrototypes = next
  deps.context().saveSettingsDebounced()
  render()
  onRecut()
}

/**
 * Create the Banned Vibes UI controller for one host wiring.
 * @param {RedpenDeps} deps
 * @param {() => void} onRecut
 */
function createVibeUi(deps, onRecut) {
  /** @type {VibeUiState} */
  const state = { busy: false }
  // Re-render the banned-vibes list in place.
  const render = () => renderVibeRows(deps, (id) => removeVibe(id, deps, onRecut, render))
  return {
    addVibeFromInput: async () => {
      if (state.busy) return false
      const raw = deps.vibeInputEl?.value ?? ''
      const saved = await banSimilarText(raw, deps, state, onRecut, render)
      if (saved && deps.vibeInputEl) deps.vibeInputEl.value = ''
      return saved
    },
    /** @param {string} text */
    banSimilarText: (text) => banSimilarText(text, deps, state, onRecut, render),
    /** @param {string} id */
    removeVibe: (id) => removeVibe(id, deps, onRecut, render),
    renderVibeRows: render,
  }
}

export { createVibeUi, normalizeVibeText, vibeIdFor }
