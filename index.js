// @ts-strict

import { DEFAULTS } from './src/cut/cut.js'
import { finalize, onMessage, openCuts, sweep } from './src/app/message-pipeline.js'
import {
  processMessage,
  priorTexts,
  recordOf,
  recutTargets,
  restorableCounts,
  swipeIndex,
  writeRecord,
} from './src/app/history.js'
import {
  effectiveKeys,
  ignoreKeysEquivalent,
  mergeIgnore,
  stampEntry,
} from './src/core/ignore-store.js'
import { loadScorer } from './src/cut/model.js'
import { mountSettings } from './src/app/settings-ui.js'
import { clearTicCache } from './src/app/tic.js'
import { refreshTics, renderIgnoreRows } from './src/app/tic-ui.js'
import { applySettings } from './src/app/ui-helpers.js'
/** @typedef {import('./src/core/types.js').ChatMessage} ChatMessage */
/** @typedef {import('./src/core/types.js').IgnoreMap} IgnoreMap */
/** @typedef {import('./src/app/history.js').HistoryRecord} HistoryRecord */
/**
 * Shared state owned here and passed to the extracted modules, which read
 * and write fields as `deps.x` and call host-facing helpers through the
 * callback fields.
 * @typedef {Object} RedpenDeps
 * @property {HTMLButtonElement | null} processButton
 * @property {HTMLButtonElement | null} restoreButton
 * @property {HTMLButtonElement | null} exportButton
 * @property {HTMLElement | null} statusEl
 * @property {HTMLElement | null} ticsEl
 * @property {HTMLElement | null} ignoreCountEl
 * @property {HTMLElement | null} ignoreRowsEl
 * @property {HTMLInputElement | null} ignoreInputEl
 * @property {HTMLTextAreaElement | null} wordsEl
 * @property {boolean} batchRunning
 * @property {boolean} batchCancelled
 * @property {boolean} revertRunning
 * @property {boolean} chatChanged
 * @property {number} chatEpoch
 * @property {typeof context} context
 * @property {typeof settings} settings
 * @property {typeof trySave} trySave
 * @property {typeof reportError} reportError
 * @property {typeof loadedScorer} loadedScorer
 * @property {typeof setStatus} setStatus
 * @property {typeof errorToast} errorToast
 * @property {typeof renderMessage} renderMessage
 * @property {typeof editIgnore} editIgnore
 * @property {typeof refreshCounts} refreshCounts
 * @property {typeof syncIgnoreReplicas} syncIgnoreReplicas
 */

const KEY = 'redpen'
const TRANSFORMERS = './3rdparty/transformers-4.3.2/transformers.js'
const INITIAL = Object.freeze({ enabled: true, ...DEFAULTS })
const context = () => globalThis.SillyTavern.getContext()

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
  return merged
}

let scorer
let recutBusy = false
/** @type {ReturnType<typeof setTimeout> | undefined} */
let recutTimer
/** @type {ReturnType<typeof setTimeout> | undefined} */
let saveTimer
/** @type {Set<string>} */
const recutQueued = new Set()
/** @type {Set<number>} */
const recutPinned = new Set()
/** Set when a queued edit removed an ignore entry: hits then cannot identify targets. */
let recutRestored = false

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

/** Live global ignore map on extension settings, created when absent.
 * @returns {IgnoreMap}
 */
function globalIgnoreMap() {
  const options = settings()
  const stored = options.ignoreMap
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) options.ignoreMap = {}
  return options.ignoreMap
}

/** Live chat ignore map on chat metadata, created when absent.
 * @returns {IgnoreMap}
 */
function chatIgnoreMap() {
  const host = context()
  host.chatMetadata ??= {}
  host.chatMetadata.redpen ??= {}
  const stored = host.chatMetadata.redpen.ignore
  if (!stored || typeof stored !== 'object' || Array.isArray(stored))
    host.chatMetadata.redpen.ignore = {}
  return host.chatMetadata.redpen.ignore
}

/** @param {IgnoreMap} merged */
function writeIgnoreReplicas(merged) {
  settings().ignoreMap = mergeIgnore(merged, null)
  const host = context()
  host.chatMetadata ??= {}
  host.chatMetadata.redpen ??= {}
  host.chatMetadata.redpen.ignore = mergeIgnore(merged, null)
}

/**
 * Structural equality of two ignore maps: same keys, same `gone`/`ts`
 * stamps, in any key order. Comparing `JSON.stringify` output would call
 * converged replicas unequal whenever their stored key order differs,
 * re-saving both stores on every chat switch for no change.
 * @param {IgnoreMap | null | undefined} a
 * @param {IgnoreMap | null | undefined} b
 * @returns {boolean}
 */
function sameIgnoreMap(a, b) {
  const left = a ?? {}
  const right = b ?? {}
  const keys = Object.keys(left)
  if (keys.length !== Object.keys(right).length) return false
  return keys.every((key) => {
    const heldLeft = left[key]
    const heldRight = right[key]
    return (
      heldLeft !== undefined &&
      heldRight !== undefined &&
      heldLeft.gone === heldRight.gone &&
      heldLeft.ts === heldRight.ts
    )
  })
}

/**
 * Converge the global and chat ignore replicas: merge into one map, write it
 * back to both replicas only when one differs, then refresh the effective
 * keys the scorch lane reads from settings. Convergence writes in memory and
 * debounces the global settings only; the chat replica persists on the next
 * host save (an explicit `editIgnore` still saves the chat).
 * @returns {IgnoreMap}
 */
function syncIgnoreReplicas() {
  const merged = mergeIgnore(globalIgnoreMap(), chatIgnoreMap())
  const options = settings()
  if (!sameIgnoreMap(merged, options.ignoreMap) || !sameIgnoreMap(merged, chatIgnoreMap())) {
    writeIgnoreReplicas(merged)
    context().saveSettingsDebounced()
  }
  options.ignoredKeys = effectiveKeys(merged)
  return merged
}

/**
 * Debounced chat save for ignore edits: rapid clicks on several ignore
 * rows coalesce into one `saveChat()` instead of one concurrent POST
 * per click.
 */
function scheduleSave() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = undefined
    void trySave()
  }, 1000)
}

/**
 * Stamp one ignore entry into both replicas, refresh the effective keys,
 * persist both stores, and schedule a re-cut of recent messages that used
 * the entry.
 * @param {string} key
 * @param {boolean} gone
 * @param {number} [messageIndex] Cuts-popup message to re-cut even outside the recent window.
 */
function editIgnore(key, gone, messageIndex) {
  const merged = stampEntry(syncIgnoreReplicas(), key, gone)
  writeIgnoreReplicas(merged)
  settings().ignoredKeys = effectiveKeys(merged)
  context().saveSettingsDebounced()
  scheduleSave()
  scheduleRecut([key], gone, messageIndex)
}
/**
 * Popup message index stamped on an Ignore button, or undefined when the
 * button carries none (or a malformed one).
 * @param {HTMLButtonElement} button
 * @returns {number | undefined}
 */
function pinnedMesid(button) {
  const pinned = Number(button.dataset.redpenIgnoreMesid)
  return Number.isInteger(pinned) && pinned >= 0 ? pinned : undefined
}

/**
 * @param {Iterable<string>} changedKeys
 * @param {boolean} [restored] an entry was removed from the ignore list
 * @param {number} [messageIndex] cuts-popup message to pin for immediate re-cut
 */
function scheduleRecut(changedKeys, restored = false, messageIndex = undefined) {
  for (const key of changedKeys) recutQueued.add(key)
  if (messageIndex !== undefined) recutPinned.add(messageIndex)
  if (restored) recutRestored = true
  clearTimeout(recutTimer)
  recutTimer = setTimeout(() => {
    recutTimer = undefined
    void recutRecent()
  }, 1000)
}

/**
 * Run `step` over `items` one at a time, in order, stopping when a step
 * returns `'abort'`.
 * @template T
 * @param {T[]} items
 * @param {(item: T) => Promise<'abort' | void>} step
 * @param {number} [at]
 * @returns {Promise<void>}
 */
async function runSequentially(items, step, at = 0) {
  if (at >= items.length) return
  if ((await step(items[at])) === 'abort') return
  return runSequentially(items, step, at + 1)
}

/**
 * Drain queued ignore edits into re-cuts. Keys queued while a pass runs are
 * picked up by the drain recursion, so no edit is lost to the busy guard. The
 * snapshot batch is dropped, never requeued, when it fails or the chat
 * changes under it: re-arming it would toast an error every second forever,
 * and its keys belong to the previous chat. A failed batch is reported once;
 * the next ignore edit schedules a fresh pass.
 */
async function recutRecent() {
  if (recutBusy) return
  recutBusy = true
  try {
    await drainRecutQueue()
  } finally {
    recutBusy = false
  }
}

async function drainRecutQueue() {
  if (recutQueued.size === 0) return
  const epoch = deps.chatEpoch
  const keys = [...recutQueued]
  const restored = recutRestored
  const pinned = [...recutPinned]
  recutQueued.clear()
  recutPinned.clear()
  recutRestored = false
  try {
    await recutKeys(keys, epoch, restored, pinned)
  } catch (error) {
    reportError(
      error,
      'Redpen could not re-cut recent messages:',
      'Redpen could not re-cut recent messages.',
    )
  }
  return drainRecutQueue()
}

/**
 * Re-run recent recorded messages that used a changed entry — or, with
 * `restored`, every unchanged recorded message in the window, since a message
 * spared while the entry was ignored has no hit for it — from each recorded
 * original, under current settings. Pinned messages (the cuts-popup message
 * whose Ignore button was clicked) re-cut even outside the window.
 * @param {string[]} changedKeys
 * @param {number} epoch
 * @param {boolean} [restored]
 * @param {number[]} [pinned]
 */
async function recutKeys(changedKeys, epoch, restored = false, pinned = []) {
  const options = settings()
  // Automatic re-cuts honor the master toggle, like onMessage; the explicit
  // Cut whole chat / Restore buttons do not — `enabled` gates automatic work.
  if (!options.enabled) return
  const targets = recutTargets(context().chat, changedKeys, restored, 10, pinned)
  if (targets.length === 0) return
  const score = await loadedScorer()
  if (epoch !== deps.chatEpoch) return
  /** @type {{ index: number, message: ChatMessage }[]} */
  const changed = []
  /** @type {unknown} */
  let failure
  let failed = false
  await runSequentially(targets, async (target) => {
    let outcome
    try {
      outcome = await recutOne(target, score, options, epoch)
    } catch (error) {
      if (!failed) {
        failure = error
        failed = true
      }
      return 'abort'
    }
    if (outcome === 'abort') {
      return 'abort'
    }
    if (outcome !== 'changed') return
    changed.push({ index: target.index, message: target.message })
    await new Promise((wake) => setTimeout(wake, 0))
  })
  if (epoch !== deps.chatEpoch) return
  if (changed.length > 0) {
    await finalize(
      {
        render: () => {
          for (const { index, message } of changed) renderMessage(index, message)
        },
      },
      deps,
    )
  }
  if (failed) throw failure
}

/**
 * Re-cut one target through a scratch message, so a scorer failure or a
 * mid-run edit or swipe discards the result instead of overwriting the live
 * message. The live message and its record are replaced only when the
 * re-cut text differs.
 * @param {{ index: number, message: ChatMessage, record: HistoryRecord }} target
 * @param {Awaited<ReturnType<typeof loadedScorer>>} score
 * @param {ReturnType<typeof settings>} options
 * @param {number} epoch
 * @returns {Promise<'changed' | 'skip' | 'abort'>}
 */
async function recutOne({ index, message, record }, score, options, epoch) {
  if (epoch !== deps.chatEpoch) return 'abort'
  if (context().chat[index] !== message) return 'skip'
  if (message.mes !== record.result) return 'skip'
  const mesAtStart = message.mes
  const swipeAtStart = swipeIndex(message)
  const probe = { mes: record.original }
  const status = await processMessage(
    probe,
    score,
    options,
    index,
    undefined,
    priorTexts(context().chat, index),
  )
  if (epoch !== deps.chatEpoch) return 'abort'
  if (context().chat[index] !== message) return 'skip'
  if (message.mes !== mesAtStart || swipeIndex(message) !== swipeAtStart) return 'skip'
  if (status !== 'cut' && status !== 'clean') return 'skip'
  if (probe.mes === mesAtStart) return 'skip'
  const fresh = recordOf(probe)
  if (!fresh) return 'skip'
  message.mes = probe.mes
  if (swipeAtStart >= 0 && message.swipes) message.swipes[swipeAtStart] = probe.mes
  writeRecord(message, fresh)
  return 'changed'
}

async function init() {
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
    recutQueued.clear()
    recutPinned.clear()
    recutRestored = false
    clearTimeout(recutTimer)
    recutTimer = undefined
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
