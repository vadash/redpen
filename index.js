// @ts-strict

import { DEFAULTS } from './src/cut/cut.js'
import { onMessage, openCuts, sweep } from './src/app/message-pipeline.js'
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

const KEY = 'redpen'
const TRANSFORMERS = './3rdparty/transformers-4.3.2/transformers.js'
const INITIAL = Object.freeze({ enabled: true, ...DEFAULTS })
const context = () => globalThis.SillyTavern.getContext()

/** @returns {import('./src/core/types.js').Settings} */
function settings() {
  const store = context().extensionSettings
  let current = store[KEY]
  if (current === null || current === undefined) {
    current = {}
    store[KEY] = current
  }
  const merged = applySettings(current, INITIAL)
  // Sentence/tail trimming has no drawer controls: always on, so a
  // stored opt-out from the old toggles cannot strand the setting.
  merged.cutSentences = true
  merged.cutTails = true
  return /** @type {import('./src/core/types.js').Settings} */ (merged)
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
function loadedScorer() {
  // A rejected load stays cached, so a broken model fails once and stays failed.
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
      // Callers toast the failure; the loading text must not outlive it.
      if (deps.statusEl?.textContent.startsWith('Loading model')) setStatus('')
      throw error
    }
  })()
  return scorer
}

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

function setStatus(text) {
  if (deps.statusEl) deps.statusEl.textContent = text
}

function appendStatus(suffix) {
  if (!deps.statusEl) return
  deps.statusEl.textContent = deps.statusEl.textContent
    ? `${deps.statusEl.textContent} · ${suffix}`
    : suffix
}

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

function refreshCounts() {
  if (!deps.restoreButton) return
  const { restorable } = restorableCounts(context().chat)
  deps.restoreButton.textContent = `Restore (${restorable})`
  deps.restoreButton.disabled = restorable === 0
}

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
    // Queued ignore edits belong to the chat they were made in; a pass for
    // the previous chat must not run against this one's records.
    clearRecutQueue()
    // A pending debounced save survives the switch: `syncIgnoreReplicas`
    // below writes the merged replicas into this chat, and its fire
    // persists them instead of saving the previous chat stale.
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

// The host loads this module for its side effects. A bare import has no host
// globals, so the wiring only runs where the host is present.
if (globalThis.SillyTavern && typeof document !== 'undefined') await init()
