// @ts-strict
// Ignore-list lifecycle: the global and chat replica pair, debounced saves, and the re-cut queue.
// The host entry owns deps once at startup. This module owns mutable lifecycle state beyond the replicas.

/** @typedef {import('../core/types.js').ChatMessage} ChatMessage */
/** @typedef {import('../core/types.js').IgnoreMap} IgnoreMap */
/** @typedef {import('../core/types.js').RedpenDeps} RedpenDeps */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('./history.js').HistoryRecord} HistoryRecord */
/** @typedef {{ index: number, message: ChatMessage }} ChangedMessage */
/** @typedef {{ context: RedpenDeps['context'], settings: RedpenDeps['settings'], trySave: RedpenDeps['trySave'], reportError: RedpenDeps['reportError'], loadedScorer: RedpenDeps['loadedScorer'], renderMessage: RedpenDeps['renderMessage'], epoch: RedpenDeps, deps: RedpenDeps }} IgnoreLifecycleHost */

import { finalize, refreshCutsPopup } from './message-pipeline.js'
import {
  processMessage,
  priorTexts,
  recordOf,
  recutTargets,
  swipeIndex,
  writeRecord,
} from './history.js'
import { effectiveKeys, mergeIgnore, stampEntry } from '../core/ignore-store.js'

/** @type {IgnoreLifecycleHost | undefined} */
let host

let recutBusy = false
/** @type {ReturnType<typeof setTimeout> | undefined} */
let recutTimer
/** @type {ReturnType<typeof setTimeout> | undefined} */
let saveTimer
/** @type {Set<string>} */
const recutQueued = new Set()
/** @type {Set<number>} */
const recutPinned = new Set()
let recutRestored = false

/**
 * Live global ignore map on extension settings, created when absent. The fallback only keeps the unconfigured probe path from throwing.
 * @returns {IgnoreMap}
 */
function globalIgnoreMap() {
  const options = host?.settings()
  if (!options) return {}
  const stored = options.ignoreMap
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) options.ignoreMap = {}
  return /** @type {IgnoreMap} */ (options.ignoreMap)
}

/**
 * Live chat ignore map on chat metadata, created when absent.
 * @returns {IgnoreMap}
 */
function chatIgnoreMap() {
  const current = host?.context()
  if (!current) return {}
  current.chatMetadata ??= {}
  current.chatMetadata.redpen ??= {}
  const stored = current.chatMetadata.redpen.ignore
  if (!stored || typeof stored !== 'object' || Array.isArray(stored))
    current.chatMetadata.redpen.ignore = {}
  return /** @type {IgnoreMap} */ (current.chatMetadata.redpen.ignore)
}

/** @param {IgnoreMap} merged */
function writeIgnoreReplicas(merged) {
  const options = host?.settings()
  if (options) options.ignoreMap = mergeIgnore(merged, null)
  const current = host?.context()
  if (!current) return
  current.chatMetadata ??= {}
  current.chatMetadata.redpen ??= {}
  current.chatMetadata.redpen.ignore = mergeIgnore(merged, null)
}

/**
 * Structural equality of two ignore maps: same keys and same gone and ts stamps, in any key order.
 * String comparison would call converged replicas unequal when key order differs, re-saving both stores on every chat switch.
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
 * Converge the global and chat replicas: merge into one map and write it back to both only when one differs.
 * Convergence debounces global settings only. The chat replica persists on the next host save.
 * @returns {IgnoreMap}
 */
function syncIgnoreReplicas() {
  const merged = mergeIgnore(globalIgnoreMap(), chatIgnoreMap())
  const options = host?.settings()
  if (!options) return merged
  if (!sameIgnoreMap(merged, options.ignoreMap) || !sameIgnoreMap(merged, chatIgnoreMap())) {
    writeIgnoreReplicas(merged)
    host?.context().saveSettingsDebounced()
  }
  options.ignoredKeys = effectiveKeys(merged)
  return merged
}

/**
 * Debounced chat save for ignore edits. Rapid clicks coalesce into one save instead of one concurrent request per click.
 */
function scheduleSave() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = undefined
    void host?.trySave()
  }, 1000)
}

/**
 * Stamp one entry into both replicas, refresh keys, persist both stores, and schedule a re-cut of recent messages that used it.
 * `messageIndex` pins the cuts popup message for re-cut even outside the recent window.
 * @param {string} key
 * @param {boolean} gone
 * @param {number} [messageIndex]
 */
function editIgnore(key, gone, messageIndex) {
  const merged = stampEntry(syncIgnoreReplicas(), key, gone)
  writeIgnoreReplicas(merged)
  const options = host?.settings()
  if (options) options.ignoredKeys = effectiveKeys(merged)
  host?.context().saveSettingsDebounced()
  scheduleSave()
  scheduleRecut([key], gone, messageIndex)
}
/**
 * Popup message index on an Ignore button, or undefined when none or malformed.
 * @param {HTMLButtonElement} button
 * @returns {number | undefined}
 */
function pinnedMesid(button) {
  const pinned = Number(button.dataset.redpenIgnoreMesid)
  return Number.isInteger(pinned) && pinned >= 0 ? pinned : undefined
}

/**
 * Queue changed keys for one debounced pass. `restored` means a queued edit removed an entry, so hits cannot identify targets.
 * @param {Iterable<string>} changedKeys
 * @param {boolean} [restored]
 * @param {number} [messageIndex]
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
 * Drop queued ignore edits and their pending pass. They belong to the chat they were made in.
 */
function clearRecutQueue() {
  recutQueued.clear()
  recutPinned.clear()
  recutRestored = false
  clearTimeout(recutTimer)
  recutTimer = undefined
}

/**
 * Run step over items one at a time in order, stopping when a step returns abort.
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
 * Drain queued edits into re-cuts. Keys queued during a pass ride the recursion, so the busy guard loses no edit.
 * Drop failed or stale batches instead of requeueing them, so errors never repeat from previous chat keys.
 * @returns {Promise<void>}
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

// Run queued recut requests against the current chat.
async function drainRecutQueue() {
  if (recutQueued.size === 0) return
  const current = host?.context()
  if (!current) return
  const epoch = host?.epoch.chatEpoch ?? 0
  const keys = [...recutQueued]
  const restored = recutRestored
  const pinned = [...recutPinned]
  recutQueued.clear()
  recutPinned.clear()
  recutRestored = false
  try {
    await recutKeys(keys, epoch, restored, pinned)
  } catch (error) {
    host?.reportError(
      error,
      'Redpen could not re-cut recent messages:',
      'Redpen could not re-cut recent messages.',
    )
  }
  if (epoch === (host?.epoch.chatEpoch ?? epoch))
    refreshCutsPopup(current, host?.settings()?.ignoredKeys ?? [])
  return drainRecutQueue()
}

/**
 * Re-run recent recorded messages from each recorded original under current settings. Automatic re-cuts honor the master toggle, unlike the explicit whole chat commands, because `enabled` gates automatic work. A key addition scans the whole chat because only records whose hits mention it target; a removal bounds work to the newest ten records.
 * @param {string[]} changedKeys
 * @param {number} epoch
 * @param {boolean} [restored]
 * @param {number[]} [pinned]
 */
async function recutKeys(changedKeys, epoch, restored = false, pinned = []) {
  const current = host?.context()
  const options = host?.settings()
  if (!current || !options) return
  if (!options.enabled) return
  const targets = recutTargets(
    current.chat,
    changedKeys,
    restored,
    restored ? 10 : current.chat.length,
    pinned,
  )
  if (targets.length === 0) return
  const score = await host?.loadedScorer()
  if (score === undefined) return
  if (epoch !== (host?.epoch.chatEpoch ?? epoch)) return
  /** @type {ChangedMessage[]} */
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
  if (epoch !== (host?.epoch.chatEpoch ?? epoch)) return
  if (changed.length > 0) {
    const renderAll = host?.renderMessage
    const fullDeps = host?.deps
    if (renderAll && fullDeps) {
      clearTimeout(saveTimer)
      saveTimer = undefined
      await finalize(
        {
          render: () => {
            for (const { index, message } of changed) renderAll(index, message)
          },
        },
        fullDeps,
      )
    }
  }
  if (failed) throw failure
}

/**
 * Re-cut through a scratch message, so a scorer failure or mid-run edit or swipe discards the result instead of overwriting the live message.
 * The live message and its record change only when the re-cut text differs.
 * @param {{ index: number, message: ChatMessage, record: HistoryRecord }} target
 * @param {Awaited<ReturnType<typeof import('../cut/model.js').loadScorer>>} score
 * @param {Settings} options
 * @param {number} epoch
 * @returns {Promise<'changed' | 'skip' | 'abort'>}
 */
async function recutOne({ index, message, record }, score, options, epoch) {
  const current = host?.context()
  if (!current) return 'abort'
  if (epoch !== (host?.epoch.chatEpoch ?? epoch)) return 'abort'
  if (current.chat[index] !== message) return 'skip'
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
    priorTexts(current.chat, index),
  )
  if (epoch !== (host?.epoch.chatEpoch ?? epoch)) return 'abort'
  if (current.chat[index] !== message) return 'skip'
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

/**
 * Hand the host wiring over once at startup, before any lifecycle call.
 * @param {RedpenDeps} deps
 */
function configureIgnoreLifecycle(deps) {
  host = {
    context: deps.context,
    settings: deps.settings,
    trySave: deps.trySave,
    reportError: deps.reportError,
    loadedScorer: deps.loadedScorer,
    renderMessage: deps.renderMessage,
    epoch: deps,
    deps,
  }
}

export { clearRecutQueue, configureIgnoreLifecycle, editIgnore, pinnedMesid, syncIgnoreReplicas }
