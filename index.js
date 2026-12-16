// @ts-strict

import { DEFAULTS } from './src/cut/cut.js'
import { restorableCounts } from './src/app/history.js'
import { createIgnoreLifecycle } from './src/app/ignore-lifecycle.js'
import { createMessagePipeline } from './src/app/message-pipeline.js'
import { mountSettings } from './src/app/settings-ui.js'
import { clearTicCache } from './src/app/tic.js'
import { createTicUi } from './src/app/tic-ui.js'
import { applySettings } from './src/app/ui-helpers.js'
import { createVibeUi } from './src/app/vibe-ui.js'
import { loadScorer } from './src/cut/model.js'
/** @typedef {import('./src/core/types.js').RedpenDeps} RedpenDeps */
/** @typedef {import('./src/core/types.js').Settings} Settings */

const KEY = 'redpen'
const TRANSFORMERS = './3rdparty/transformers-4.3.2/transformers.js'
const INITIAL = Object.freeze({ enabled: true, ...DEFAULTS })
// SillyTavern context for the active chat.
const context = () => globalThis.SillyTavern.getContext()

/**
 * Effective host settings.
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
  return /** @type {Settings} */ (merged)
}

let scorer

/** @type {RedpenDeps} */
const deps = {
  processButton: null,
  restoreButton: null,
  exportButton: null,
  exportRunning: false,
  statusEl: null,
  ticsEl: null,
  ignoreCountEl: null,
  ignoreRowsEl: null,
  ignoreInputEl: null,
  vibeCountEl: null,
  vibeRowsEl: null,
  vibeInputEl: null,
  vibeAddEl: null,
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
  refreshCounts,
}

/** @type {ReturnType<typeof createIgnoreLifecycle>} */
let ignoreLifecycle
const vibeUi = createVibeUi(deps, () => ignoreLifecycle.queueAllRecut())
const ticUi = createTicUi(
  deps,
  (key, gone, messageIndex) => ignoreLifecycle.editIgnore(key, gone, messageIndex),
  (text) => vibeUi.banSimilarText(text),
)
const pipeline = createMessagePipeline(deps, ticUi.refreshTics)
ignoreLifecycle = createIgnoreLifecycle(deps, pipeline)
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
  deps.restoreButton.disabled = deps.exportRunning || restorable === 0
}

/**
 * Wire host events into the app modules. Queued ignore edits belong to the chat they were made in, so a pass for the previous chat must not run against this chat records.
 * A debounced save pending at the switch still fires into this chat, where syncIgnoreReplicas merges replicas before it persists.
 */
async function init() {
  const { eventSource, eventTypes } = context()
  eventSource.on(eventTypes.MESSAGE_RECEIVED, (id, type) => pipeline.onMessage(id, type))
  for (const type of [eventTypes.CHARACTER_MESSAGE_RENDERED, eventTypes.USER_MESSAGE_RENDERED])
    eventSource.on(type, (id) => pipeline.sweep(id))
  eventSource.on(eventTypes.MORE_MESSAGES_LOADED, () => pipeline.sweep(undefined))
  for (const type of [
    eventTypes.MESSAGE_SWIPED,
    eventTypes.MESSAGE_UPDATED,
    eventTypes.MESSAGE_EDITED,
  ])
    eventSource.on(type, (id) => {
      pipeline.sweep(id)
      refreshCounts()
      void ticUi.refreshTics()
    })
  eventSource.on(eventTypes.CHAT_CHANGED, () => {
    deps.chatEpoch++
    ignoreLifecycle.clearRecutQueue()
    ignoreLifecycle.syncIgnoreReplicas()
    ticUi.renderIgnoreRows()
    vibeUi.renderVibeRows()
    if (deps.batchRunning) deps.chatChanged = true
    pipeline.sweep(undefined)
    refreshCounts()
    clearTicCache()
    void ticUi.refreshTics()
  })
  document.addEventListener('click', (event) => {
    const { target } = event
    if (!(target instanceof Element)) return
    const ignoreButton = target.closest('[data-redpen-ignore-entry]')
    if (ignoreButton instanceof HTMLButtonElement && ignoreButton.dataset.redpenIgnoreEntry) {
      const entry = ignoreButton.dataset.redpenIgnoreEntry
      ignoreLifecycle.editIgnore(entry, false, ignoreLifecycle.pinnedMesid(ignoreButton))
      const options = settings()
      pipeline.refreshCutsPopup(context(), options.ignoredKeys, Boolean(options.enabled))
      ticUi.renderIgnoreRows()
      return
    }
    const item = target.closest('.redpen_cuts')
    if (!item) return
    const mesid = item.closest('.mes')?.getAttribute('mesid')
    if (mesid === null || mesid === undefined) return
    void pipeline.openCuts(Number(mesid))
  })
  await mountSettings(deps, {
    pipeline,
    ticUi,
    vibeUi,
    syncIgnoreReplicas: ignoreLifecycle.syncIgnoreReplicas,
  })
  ignoreLifecycle.syncIgnoreReplicas()
  pipeline.sweep(undefined)
}

if (globalThis.SillyTavern && typeof document !== 'undefined') await init()
