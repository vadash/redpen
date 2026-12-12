// @ts-strict

import { DEFAULTS } from './src/cut/cut.js'
import { markCutsUpdating, onMessage, openCuts, sweep } from './src/app/message-pipeline.js'
import { restorableCounts } from './src/app/history.js'
import { ignoreKeysEquivalent } from './src/core/ignore-store.js'
import { loadScorer } from './src/cut/model.js'
import {
  clearRecutQueue,
  configureIgnoreLifecycle,
  editIgnore,
  pinnedMesid,
  syncIgnoreReplicas,
} from './src/app/ignore-lifecycle.js'
import { mountSettings } from './src/app/settings-ui.js'
import { clearTicCache } from './src/app/tic.js'
import { refreshTics, renderIgnoreRows } from './src/app/tic-ui.js'
import { applySettings } from './src/app/ui-helpers.js'
/** @typedef {import('./src/core/types.js').RedpenDeps} RedpenDeps */
/** @typedef {import('./src/core/types.js').Settings} Settings */

const KEY = 'redpen'
const TRANSFORMERS = './3rdparty/transformers-4.3.2/transformers.js'
const INITIAL = Object.freeze({ enabled: true, ...DEFAULTS })
// SillyTavern context for the active chat.
const context = () => globalThis.SillyTavern.getContext()

/**
 * Settings with sentence and tail trimming forced on.
 * A stored opt-out from the old toggles must not strand trimming off, and no drawer control can restore it, so both stay forced on.
 * @returns {Settings}
 */
function settings() {
  const store = context().extensionSettings
  let current = store[KEY]
  if (current === null || current === undefined) {
    current = {}
    store[KEY] = current
  }
  const merged = applySettings(current, INITIAL)
  merged.cutSentences = true
  merged.cutTails = true
  return /** @type {Settings} */ (merged)
}

let scorer

/** @type {RedpenDeps} */
const deps = {
  processButton: null,
  restoreButton: null,
  exportButton: null,
  statusEl: null,
  ticsEl: null,
  ignoreCountEl: null,
  ignoreRowsEl: null,
  ignoreInputEl: null,
  wordsEl: null,
  batchRunning: false,
  batchCancelled: false,
  revertRunning: false,
  chatChanged: false,
  chatEpoch: 0,
  context,
  settings,
  trySave,
  reportError,
  loadedScorer,
  setStatus,
  errorToast,
  renderMessage,
  editIgnore,
  refreshCounts,
  syncIgnoreReplicas,
}
/**
 * Load the scorer once. A rejected load stays cached, so a broken model fails once and stays failed.
 * Callers toast the failure, so the loading text must not outlive it.
 */
function loadedScorer() {
  scorer ??= (async () => {
    try {
      const transformers = await import(TRANSFORMERS)
      setStatus('Loading model…')
      const score = await loadScorer(transformers, {
        onProgress: (event) => {
          if (event?.status !== 'progress' || typeof event.progress !== 'number') return
          const percent = event.progress <= 1 ? event.progress * 100 : event.progress
          setStatus(`Loading model… ${Math.round(percent)}%`)
        },
      })
      if (deps.statusEl?.textContent.startsWith('Loading model')) setStatus('')
      return score
    } catch (error) {
      if (deps.statusEl?.textContent.startsWith('Loading model')) setStatus('')
      throw error
    }
  })()
  return scorer
}

// Show the host error toast.
function errorToast(text) {
  globalThis.toastr?.error(text, 'Redpen')
}

/**
 * One failure channel for the host: log the error where the host user can see it, then toast it when the flow has user-facing text for it.
 * @param {unknown} error
 * @param {string} message
 * @param {string} [toastText]
 * @returns {void}
 */
function reportError(error, message, toastText) {
  // biome-ignore lint/suspicious/noConsole: a failed run must stay visible because the host gives no other error channel here
  console.error(message, error)
  if (toastText) errorToast(toastText)
}

/**
 * Re-render one message block when the host still shows it.
 * @param {number} id
 * @param {Awaited<ReturnType<typeof context>>['chat'][number]} message
 * @returns {void}
 */
function renderMessage(id, message) {
  if (document.querySelector(`#chat [mesid="${id}"]`)) context().updateMessageBlock(id, message)
}

// Replace the status line text.
function setStatus(text) {
  if (deps.statusEl) deps.statusEl.textContent = text
}

// Append a suffix to the status line.
function appendStatus(suffix) {
  if (!deps.statusEl) return
  deps.statusEl.textContent = deps.statusEl.textContent
    ? `${deps.statusEl.textContent} · ${suffix}`
    : suffix
}

// Save the chat and report a failure without dropping the cuts.
async function trySave() {
  try {
    await context().saveChat()
    return true
  } catch (error) {
    reportError(
      error,
      'Redpen kept its changes in memory but could not save the chat:',
      'Redpen could not save the chat. The cuts stay in memory for now.',
    )
    appendStatus('Save failed')
    return false
  }
}

// Refresh the restore button count and state.
function refreshCounts() {
  if (!deps.restoreButton) return
  const { restorable } = restorableCounts(context().chat)
  deps.restoreButton.textContent = `Restore (${restorable})`
  deps.restoreButton.disabled = restorable === 0
}

/**
 * Wire host events into the app modules. Queued ignore edits belong to the chat they were made in, so a pass for the previous chat must not run against this chat records.
 * A debounced save pending at the switch still fires into this chat, where syncIgnoreReplicas merges replicas before it persists.
 */
async function init() {
  configureIgnoreLifecycle(deps)
  const { eventSource, eventTypes } = context()
  eventSource.on(eventTypes.MESSAGE_RECEIVED, (id, type) => onMessage(id, type, deps))
  for (const type of [eventTypes.CHARACTER_MESSAGE_RENDERED, eventTypes.USER_MESSAGE_RENDERED])
    eventSource.on(type, (id) => sweep(id, deps))
  eventSource.on(eventTypes.MORE_MESSAGES_LOADED, () => sweep(undefined, deps))
  for (const type of [
    eventTypes.MESSAGE_SWIPED,
    eventTypes.MESSAGE_UPDATED,
    eventTypes.MESSAGE_EDITED,
  ])
    eventSource.on(type, (id) => {
      sweep(id, deps)
      refreshCounts()
      void refreshTics(deps)
    })
  eventSource.on(eventTypes.CHAT_CHANGED, () => {
    deps.chatEpoch++
    clearRecutQueue()
    syncIgnoreReplicas()
    renderIgnoreRows(deps)
    if (deps.batchRunning) deps.chatChanged = true
    sweep(undefined, deps)
    refreshCounts()
    clearTicCache()
    void refreshTics(deps)
  })
  document.addEventListener('click', (event) => {
    const { target } = event
    if (!(target instanceof Element)) return
    const ignoreButton = target.closest('[data-redpen-ignore-entry]')
    if (ignoreButton instanceof HTMLButtonElement && ignoreButton.dataset.redpenIgnoreEntry) {
      const entry = ignoreButton.dataset.redpenIgnoreEntry
      editIgnore(entry, false, pinnedMesid(ignoreButton))
      markCutsUpdating(ignoreButton)
      for (const button of document.querySelectorAll('[data-redpen-ignore-entry]'))
        if (
          button instanceof HTMLButtonElement &&
          button.dataset.redpenIgnoreEntry &&
          ignoreKeysEquivalent(button.dataset.redpenIgnoreEntry, entry)
        ) {
          button.disabled = true
          button.textContent = 'Ignored'
        }
      renderIgnoreRows(deps)
      return
    }
    const item = target.closest('.redpen_cuts')
    if (!item) return
    const mesid = item.closest('.mes')?.getAttribute('mesid')
    if (mesid === null || mesid === undefined) return
    void openCuts(Number(mesid), deps)
  })
  await mountSettings(deps)
  syncIgnoreReplicas()
  sweep(undefined, deps)
}

if (globalThis.SillyTavern && typeof document !== 'undefined') await init()
