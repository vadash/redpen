// @ts-strict
// Ignore-list lifecycle: the global/chat replica pair, debounced saves,
// and the re-cut queue for recent messages that used an edited entry.
// The host entry owns `deps` and hands it over once at startup; this
// module owns every mutable lifecycle state beyond the replicas.
// Replica merge primitives stay in the core ignore store.

/** @typedef {import('../core/types.js').ChatMessage} ChatMessage */
/** @typedef {import('../core/types.js').IgnoreMap} IgnoreMap */
/** @typedef {import('../core/types.js').RedpenDeps} RedpenDeps */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('./history.js').HistoryRecord} HistoryRecord */

import { finalize } from './message-pipeline.js'
import {
  processMessage,
  priorTexts,
  recordOf,
  recutTargets,
  swipeIndex,
  writeRecord,
} from './history.js'
import { effectiveKeys, mergeIgnore, stampEntry } from '../core/ignore-store.js'

/**
 * Host wiring handed over once at startup. Every field already rides on
 * the shared deps object; nothing new is invented for this module.
 * @typedef {Object} IgnoreLifecycleHost
 * @property {RedpenDeps['context']} context
 * @property {RedpenDeps['settings']} settings
 * @property {RedpenDeps['trySave']} trySave
 * @property {RedpenDeps['reportError']} reportError
 * @property {RedpenDeps['loadedScorer']} loadedScorer
 * @property {RedpenDeps['renderMessage']} renderMessage
 * @property {{ chatEpoch: number }} epoch Shared chat-epoch holder (the deps object).
 * @property {RedpenDeps} deps Full deps, passed through to `finalize`.
 */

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
/** Set when a queued edit removed an ignore entry: hits then cannot identify targets. */
let recutRestored = false

/** Live global ignore map on extension settings, created when absent.
 * @returns {IgnoreMap}
 */
function globalIgnoreMap() {
  const options = host?.settings()
  // configureIgnoreLifecycle runs before every lifecycle call; the
  // fallback only keeps the unconfigured probe path from throwing.
  if (!options) return {}
  const stored = options.ignoreMap
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) options.ignoreMap = {}
  return /** @type {IgnoreMap} */ (options.ignoreMap)
}

/** Live chat ignore map on chat metadata, created when absent.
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
 * Debounced chat save for ignore edits: rapid clicks on several ignore
 * rows coalesce into one `saveChat()` instead of one concurrent POST
 * per click.
 */
function scheduleSave() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    saveTimer = undefined
    void host?.trySave()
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
  const options = host?.settings()
  if (options) options.ignoredKeys = effectiveKeys(merged)
  host?.context().saveSettingsDebounced()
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

/** Drops queued ignore edits and their pending pass; they belong to the chat they were made in. */
function clearRecutQueue() {
  recutQueued.clear()
  recutPinned.clear()
  recutRestored = false
  clearTimeout(recutTimer)
  recutTimer = undefined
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
  const current = host?.context()
  const options = host?.settings()
  if (!current || !options) return
  // Automatic re-cuts honor the master toggle, like onMessage; the explicit
  // Cut whole chat / Restore buttons do not — `enabled` gates automatic work.
  if (!options.enabled) return
  const targets = recutTargets(current.chat, changedKeys, restored, 10, pinned)
  if (targets.length === 0) return
  const score = await host?.loadedScorer()
  if (score === undefined) return
  if (epoch !== (host?.epoch.chatEpoch ?? epoch)) return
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
  if (epoch !== (host?.epoch.chatEpoch ?? epoch)) return
  if (changed.length > 0) {
    const renderAll = host?.renderMessage
    const fullDeps = host?.deps
    if (renderAll && fullDeps) {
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
 * Re-cut one target through a scratch message, so a scorer failure or a
 * mid-run edit or swipe discards the result instead of overwriting the live
 * message. The live message and its record are replaced only when the
 * re-cut text differs.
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
