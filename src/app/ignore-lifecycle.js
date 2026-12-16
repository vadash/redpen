// @ts-strict
// Ignore-list lifecycle: the global and chat replica pair, debounced saves, and the re-cut queue.
// The factory owns mutable lifecycle state beyond the replicas.

/** @typedef {import('../core/types.js').ChatMessage} ChatMessage */
/** @typedef {import('../core/types.js').IgnoreMap} IgnoreMap */
/** @typedef {import('../core/types.js').RedpenDeps} RedpenDeps */
/** @typedef {import('../core/types.js').Settings} Settings */
/** @typedef {import('./history.js').HistoryRecord} HistoryRecord */
/** @typedef {{ index: number, message: ChatMessage }} ChangedMessage */
/** @typedef {{
 *   deps: RedpenDeps,
 *   finalize: (tail: { render?: () => void, status?: string, save?: boolean, sweepId?: string | number }) => Promise<void>,
 *   refreshCutsPopup: (context: ReturnType<RedpenDeps['context']>, ignoredKeys?: Iterable<string>, updating?: boolean) => void,
 *   busy: boolean,
 *   recutTimer: ReturnType<typeof setTimeout> | undefined,
 *   saveTimer: ReturnType<typeof setTimeout> | undefined,
 *   queued: Set<string>,
 *   pinned: Set<number>,
 *   restored: boolean,
 * }} Lifecycle */

import {
  processMessage,
  replyContext,
  recordOf,
  recutTargets,
  swipeIndex,
  writeRecord,
} from './history.js'
import { effectiveKeys, mergeIgnore, patternKey, stampEntry } from '../core/ignore-store.js'
import { builtinWords, regexOf, splitList } from '../lists/lists.js'

/**
 * Live global ignore map on extension settings, created when absent.
 * @param {Lifecycle} lifecycle
 * @returns {IgnoreMap}
 */
function globalIgnoreMap(lifecycle) {
  const options = lifecycle.deps.settings()
  const stored = options.ignoreMap
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) options.ignoreMap = {}
  return /** @type {IgnoreMap} */ (options.ignoreMap)
}

/**
 * Live chat ignore map on chat metadata, created when absent.
 * @param {Lifecycle} lifecycle
 * @returns {IgnoreMap}
 */
function chatIgnoreMap(lifecycle) {
  const current = lifecycle.deps.context()
  current.chatMetadata ??= {}
  current.chatMetadata.redpen ??= {}
  const stored = current.chatMetadata.redpen.ignore
  if (!stored || typeof stored !== 'object' || Array.isArray(stored))
    current.chatMetadata.redpen.ignore = {}
  return /** @type {IgnoreMap} */ (current.chatMetadata.redpen.ignore)
}

/**
 * @param {Lifecycle} lifecycle
 * @param {IgnoreMap} merged
 */
function writeIgnoreReplicas(lifecycle, merged) {
  lifecycle.deps.settings().ignoreMap = mergeIgnore(merged, null)
  const current = lifecycle.deps.context()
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
 * @param {Lifecycle} lifecycle
 * @returns {IgnoreMap}
 */
function syncIgnoreReplicas(lifecycle) {
  const merged = mergeIgnore(globalIgnoreMap(lifecycle), chatIgnoreMap(lifecycle))
  const options = lifecycle.deps.settings()
  if (
    !sameIgnoreMap(merged, options.ignoreMap) ||
    !sameIgnoreMap(merged, chatIgnoreMap(lifecycle))
  ) {
    writeIgnoreReplicas(lifecycle, merged)
    lifecycle.deps.context().saveSettingsDebounced()
  }
  options.ignoredKeys = effectiveKeys(merged)
  return merged
}

/**
 * Debounced chat save for ignore edits. Rapid clicks coalesce into one save instead of one concurrent request per click.
 * @param {Lifecycle} lifecycle
 */
function scheduleSave(lifecycle) {
  clearTimeout(lifecycle.saveTimer)
  lifecycle.saveTimer = setTimeout(() => {
    lifecycle.saveTimer = undefined
    void lifecycle.deps.trySave()
  }, 1000)
}

/**
 * Stamp one entry into both replicas, refresh keys, persist both stores, and schedule a re-cut of recent messages that used it.
 * `messageIndex` pins the cuts popup message for re-cut even outside the recent window.
 * @param {Lifecycle} lifecycle
 * @param {string} key
 * @param {boolean} gone
 * @param {number} [messageIndex]
 */
function editIgnore(lifecycle, key, gone, messageIndex) {
  const merged = stampEntry(syncIgnoreReplicas(lifecycle), key, gone)
  writeIgnoreReplicas(lifecycle, merged)
  lifecycle.deps.settings().ignoredKeys = effectiveKeys(merged)
  lifecycle.deps.context().saveSettingsDebounced()
  scheduleSave(lifecycle)
  scheduleRecut(lifecycle, [key], gone, messageIndex)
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
 * @param {Lifecycle} lifecycle
 * @param {Iterable<string>} changedKeys
 * @param {boolean} [restored]
 * @param {number} [messageIndex]
 */
function scheduleRecut(lifecycle, changedKeys, restored = false, messageIndex = undefined) {
  for (const key of changedKeys) lifecycle.queued.add(key)
  if (messageIndex !== undefined) lifecycle.pinned.add(messageIndex)
  if (restored) lifecycle.restored = true
  clearTimeout(lifecycle.recutTimer)
  lifecycle.recutTimer = setTimeout(() => {
    lifecycle.recutTimer = undefined
    void recutRecent(lifecycle)
  }, 1000)
}

/**
 * Drop queued ignore edits and their pending pass. They belong to the chat they were made in.
 * @param {Lifecycle} lifecycle
 */
function clearRecutQueue(lifecycle) {
  lifecycle.queued.clear()
  lifecycle.pinned.clear()
  lifecycle.restored = false
  clearTimeout(lifecycle.recutTimer)
  lifecycle.recutTimer = undefined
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
 * @param {Lifecycle} lifecycle
 * @returns {Promise<void>}
 */
async function recutRecent(lifecycle) {
  if (lifecycle.busy) return
  lifecycle.busy = true
  try {
    await drainRecutQueue(lifecycle)
  } finally {
    lifecycle.busy = false
  }
}

// Run queued recut requests against the current chat.
async function drainRecutQueue(lifecycle) {
  if (lifecycle.queued.size === 0 && !lifecycle.restored) return
  const current = lifecycle.deps.context()
  const epoch = lifecycle.deps.chatEpoch
  const keys = [...lifecycle.queued]
  const { restored } = lifecycle
  const pinned = [...lifecycle.pinned]
  lifecycle.queued.clear()
  lifecycle.pinned.clear()
  lifecycle.restored = false
  try {
    await recutKeys(lifecycle, keys, epoch, restored, pinned)
  } catch (error) {
    lifecycle.deps.reportError(
      error,
      'Redpen could not re-cut recent messages:',
      'Redpen could not re-cut recent messages.',
    )
  }
  if (epoch === lifecycle.deps.chatEpoch)
    lifecycle.refreshCutsPopup(current, lifecycle.deps.settings().ignoredKeys ?? [])
  return drainRecutQueue(lifecycle)
}

/**
 * Re-run recorded messages from each original under current settings. Automatic re-cuts honor the master toggle because `enabled` gates automatic work. Additions and removals scan the whole chat: a hit identifies an addition's target, but a removal's spared hit is absent, so a bound would leave older cuts stale.
 * @param {Lifecycle} lifecycle
 * @param {string[]} changedKeys
 * @param {number} epoch
 * @param {boolean} [restored]
 * @param {number[]} [pinned]
 */
async function recutKeys(lifecycle, changedKeys, epoch, restored = false, pinned = []) {
  const current = lifecycle.deps.context()
  const options = lifecycle.deps.settings()
  if (!options.enabled) return
  const authoredPatterns = new Set(
    [...builtinWords(options), ...splitList(options.customWords)]
      .filter((entry) => regexOf(entry, false))
      .map(patternKey),
  )
  const targets = recutTargets(
    current.chat,
    changedKeys,
    restored,
    current.chat.length,
    pinned,
    authoredPatterns,
  )
  if (targets.length === 0) return
  const score = await lifecycle.deps.loadedScorer()
  if (epoch !== lifecycle.deps.chatEpoch) return
  /** @type {ChangedMessage[]} */
  const changed = []
  /** @type {unknown} */
  let failure
  let failed = false
  await runSequentially(targets, async (target) => {
    let outcome
    try {
      outcome = await recutOne(lifecycle, target, score, options, epoch)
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
  if (epoch !== lifecycle.deps.chatEpoch) return
  if (changed.length > 0) {
    clearTimeout(lifecycle.saveTimer)
    lifecycle.saveTimer = undefined
    await lifecycle.finalize({
      render: () => {
        for (const { index, message } of changed) lifecycle.deps.renderMessage(index, message)
      },
    })
  }
  if (failed) throw failure
}

/**
 * Re-cut through a scratch message, so a scorer failure or mid-run edit or swipe discards the result instead of overwriting the live message.
 * The live message and its record change only when the re-cut text differs.
 * @param {Lifecycle} lifecycle
 * @param {{ index: number, message: ChatMessage, record: HistoryRecord }} target
 * @param {Awaited<ReturnType<typeof import('../cut/model.js').loadScorer>>} score
 * @param {Settings} options
 * @param {number} epoch
 * @returns {Promise<'changed' | 'skip' | 'abort'>}
 */
async function recutOne(lifecycle, { index, message, record }, score, options, epoch) {
  const current = lifecycle.deps.context()
  if (epoch !== lifecycle.deps.chatEpoch) return 'abort'
  if (current.chat[index] !== message) return 'skip'
  if (message.mes !== record.result) return 'skip'
  const mesAtStart = message.mes
  const swipeAtStart = swipeIndex(message)
  const probe = { mes: record.original }
  const context = replyContext(current.chat, index, options)
  const status = await processMessage(
    probe,
    score,
    context.options,
    index,
    undefined,
    context.priors,
  )
  if (epoch !== lifecycle.deps.chatEpoch) return 'abort'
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
 * Create the ignore-list lifecycle for one host wiring.
 * @param {RedpenDeps} deps
 * @param {{ finalize: Lifecycle['finalize'], refreshCutsPopup: Lifecycle['refreshCutsPopup'] }} pipeline
 */
function createIgnoreLifecycle(deps, { finalize, refreshCutsPopup }) {
  const lifecycle = /** @type {Lifecycle} */ ({
    deps,
    finalize,
    refreshCutsPopup,
    busy: false,
    recutTimer: undefined,
    saveTimer: undefined,
    queued: new Set(),
    pinned: new Set(),
    restored: false,
  })
  return {
    clearRecutQueue: () => clearRecutQueue(lifecycle),
    editIgnore: (key, gone, messageIndex) => editIgnore(lifecycle, key, gone, messageIndex),
    pinnedMesid,
    queueAllRecut: () => scheduleRecut(lifecycle, [], true),
    syncIgnoreReplicas: () => syncIgnoreReplicas(lifecycle),
  }
}

export { createIgnoreLifecycle }
