import { DEFAULTS } from './src/cut/cut.js'
import { buildDebugExport, builtinListText } from './src/app/debug-export.js'
import {
  processAll,
  processMessage,
  priorTexts,
  recordOf,
  recordsOf,
  recutTargets,
  restoreMessage,
  restorableCounts,
  revertAll,
  stateOf,
  swipeIndex,
  writeRecord,
} from './src/app/history.js'
import {
  effectiveKeys,
  mergeIgnore,
  patternKey,
  stampEntry,
  wordKey,
} from './src/core/ignore-store.js'
import { builtinWords, effectiveOpaqueTags, regexOf, splitList } from './src/lists/lists.js'
import { loadScorer } from './src/cut/model.js'
import { adoptionEntry, clearTicCache, findTics } from './src/app/tic.js'
import {
  applySettings,
  cutsBody,
  ensureTicListsOf,
  escapeHtml,
  ticListsOf,
} from './src/app/ui-helpers.js'
/** @typedef {import('./src/core/types.js').ChatMessage} ChatMessage */
/** @typedef {import('./src/core/types.js').IgnoreMap} IgnoreMap */
/** @typedef {import('./src/app/history.js').HistoryRecord} HistoryRecord */

const KEY = 'redpen'
const TRANSFORMERS = './3rdparty/transformers-4.3.2/transformers.js'
const INITIAL = Object.freeze({ enabled: true, ...DEFAULTS })
const PACK_KEYS = [
  'packClerical',
  'packLegal',
  'packCounting',
  'packQuips',
  'packMelodrama',
  'packBody',
  'packErotica',
]
const context = () => globalThis.SillyTavern.getContext()

function settings() {
  const store = context().extensionSettings
  let current = store[KEY]
  if (current === null || current === undefined) {
    current = {}
    store[KEY] = current
  }
  return applySettings(current, INITIAL)
}

let scorer
/** @type {HTMLButtonElement | null} */
let processButton = null
/** @type {HTMLButtonElement | null} */
let restoreButton = null
/** @type {HTMLButtonElement | null} */
let exportButton = null
/** @type {HTMLElement | null} */
let statusEl = null
/** @type {HTMLElement | null} */
let ticsEl = null
/** @type {HTMLElement | null} */
let ignoreCountEl = null
/** @type {HTMLElement | null} */
let ignoreRowsEl = null
/** @type {HTMLInputElement | null} */
let ignoreInputEl = null
/** @type {HTMLTextAreaElement | null} */
let wordsEl = null
let batchRunning = false
let ticBusy = false
let batchCancelled = false
let chatChanged = false
let chatEpoch = 0
let recutBusy = false
/** @type {ReturnType<typeof setTimeout> | undefined} */
let recutTimer
/** @type {ReturnType<typeof setTimeout> | undefined} */
let ticRefreshTimer
let ticRefreshSeq = 0
/** @type {Set<string>} */
const recutQueued = new Set()
/** Set when a queued edit removed an ignore entry: hits then cannot identify targets. */
let recutRestored = false
function loadedScorer() {
  scorer ??= (async () => {
    const transformers = await import(TRANSFORMERS)
    setStatus('Loading model…')
    return loadScorer(transformers, {
      onProgress: (event) => {
        if (event?.status !== 'progress' || typeof event.progress !== 'number') return
        const percent = event.progress <= 1 ? event.progress * 100 : event.progress
        setStatus(`Loading model… ${Math.round(percent)}%`)
      },
    })
  })().catch((error) => {
    scorer = undefined
    throw error
  })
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
  if (statusEl) statusEl.textContent = text
}

function appendStatus(suffix) {
  if (!statusEl) return
  statusEl.textContent = statusEl.textContent ? `${statusEl.textContent} · ${suffix}` : suffix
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
  if (!restoreButton) return
  const { restorable } = restorableCounts(context().chat)
  restoreButton.textContent = `Restore (${restorable})`
  restoreButton.disabled = restorable === 0
}

function ticLists() {
  return ticListsOf(context().chatMetadata)
}

/**
 * @returns {{ dismissed: string[], adopted: string[] }}
 */
function ensureTicLists() {
  const host = context()
  host.chatMetadata ??= {}
  return ensureTicListsOf(host.chatMetadata)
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
  settings().ignoreMap = merged
  const host = context()
  host.chatMetadata ??= {}
  host.chatMetadata.redpen ??= {}
  host.chatMetadata.redpen.ignore = merged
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
 * keys the scorch lane reads from settings.
 * @returns {IgnoreMap}
 */
function syncIgnoreReplicas() {
  const merged = mergeIgnore(globalIgnoreMap(), chatIgnoreMap())
  const options = settings()
  if (!sameIgnoreMap(merged, options.ignoreMap) || !sameIgnoreMap(merged, chatIgnoreMap())) {
    writeIgnoreReplicas(merged)
    context().saveSettingsDebounced()
    void trySave()
  }
  options.ignoredKeys = effectiveKeys(merged)
  return merged
}

/**
 * Stamp one ignore entry into both replicas, refresh the effective keys,
 * persist both stores, and schedule a re-cut of recent messages that used
 * the entry.
 * @param {string} key
 * @param {boolean} gone
 */
function editIgnore(key, gone) {
  const merged = stampEntry(syncIgnoreReplicas(), key, gone)
  writeIgnoreReplicas(merged)
  settings().ignoredKeys = effectiveKeys(merged)
  context().saveSettingsDebounced()
  void trySave()
  scheduleRecut([key], gone)
}

/**
 * @param {Iterable<string>} changedKeys
 * @param {boolean} [restored] an entry was removed from the ignore list
 */
function scheduleRecut(changedKeys, restored = false) {
  for (const key of changedKeys) recutQueued.add(key)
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
  const epoch = chatEpoch
  const keys = [...recutQueued]
  const restored = recutRestored
  recutQueued.clear()
  recutRestored = false
  try {
    await recutKeys(keys, epoch, restored)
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
 * original, under current settings.
 * @param {string[]} changedKeys
 * @param {number} epoch
 * @param {boolean} [restored]
 */
async function recutKeys(changedKeys, epoch, restored = false) {
  const options = settings()
  if (!options.enabled) return
  const targets = recutTargets(context().chat, changedKeys, restored)
  if (targets.length === 0) return
  const score = await loadedScorer()
  if (epoch !== chatEpoch) return
  /** @type {{ index: number, message: ChatMessage }[]} */
  const changed = []
  let aborted = false
  await runSequentially(targets, async (target) => {
    const outcome = await recutOne(target, score, options, epoch)
    if (outcome === 'abort') {
      aborted = true
      return 'abort'
    }
    if (outcome !== 'changed') return
    changed.push({ index: target.index, message: target.message })
    await new Promise((wake) => setTimeout(wake, 0))
  })
  if (aborted || changed.length === 0 || epoch !== chatEpoch) return
  await finalize({
    render: () => {
      for (const { index, message } of changed) renderMessage(index, message)
    },
  })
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
  if (epoch !== chatEpoch) return 'abort'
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
  if (epoch !== chatEpoch) return 'abort'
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

/**
 * @param {string} text
 * @param {() => void} onClick
 */
function ticButton(text, onClick) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'menu_button'
  button.textContent = text
  button.disabled = ticBusy
  button.addEventListener('click', onClick)
  return button
}

/** @param {boolean} disabled */
function setTicButtonsDisabled(disabled) {
  ticsEl?.querySelectorAll('button').forEach((button) => {
    button.disabled = disabled
  })
}

/** @param {Awaited<ReturnType<typeof findTics>>[number]} row */
function ticRowEl(row) {
  const block = document.createElement('div')
  block.className = 'rp-tic-row'
  const phrase = document.createElement('div')
  phrase.textContent = `${row.phrase} (×${row.count} replies)`
  const example = document.createElement('small')
  example.textContent = row.example
  const actions = document.createElement('div')
  actions.className = 'rp-tic-actions'
  actions.append(
    ticButton('Add to list', () => void addTicToList(row)),
    ticButton('Dismiss', () => void dismissTic(row)),
  )
  block.append(phrase, example, actions)
  return block
}

/** @param {number} count */
function ticFooterEl(count) {
  const footer = document.createElement('div')
  footer.className = 'rp-tic-footer'
  const label = document.createElement('small')
  label.textContent = `Hidden in this chat (${count})`
  footer.append(
    label,
    ticButton('Clear', () => void clearTics()),
  )
  return footer
}

/** @param {Awaited<ReturnType<typeof findTics>>} rows */
function renderTics(rows) {
  if (!ticsEl) return
  const lists = ticLists()
  const stored = lists.dismissed.length + lists.adopted.length
  ticsEl.textContent = ''
  if (rows.length === 0 && stored === 0) {
    ticsEl.hidden = true
    return
  }
  ticsEl.hidden = false
  if (rows.length > 0) {
    const heading = document.createElement('div')
    heading.className = 'rp-tic-heading'
    const title = document.createElement('b')
    title.textContent = 'Repeated phrases'
    heading.append(title)
    ticsEl.append(heading)
    for (const row of rows) ticsEl.append(ticRowEl(row))
  }
  if (stored > 0) ticsEl.append(ticFooterEl(stored))
}

function renderTicFailure() {
  if (!ticsEl) return
  const line = document.createElement('div')
  line.textContent = 'Repeated phrases unavailable right now.'
  ticsEl.textContent = ''
  ticsEl.append(line)
  ticsEl.hidden = false
}

/** @param {string} key
 * @returns {HTMLDivElement}
 */
function ignoreRowEl(key) {
  const row = document.createElement('div')
  row.className = 'rp-ignore-row'
  const label = document.createElement('span')
  label.className = 'rp-ignore-label'
  let text = key
  if (key.startsWith('word:')) text = `"${key.slice('word:'.length)}"`
  else if (key.startsWith('lemma:')) text = key.slice('lemma:'.length)
  else if (key.startsWith('pattern:')) {
    const raw = key.slice('pattern:'.length)
    text = raw.length > 28 ? `${raw.slice(0, 28)}…` : raw
    label.title = raw
  } else if (key.startsWith('trope:')) text = `trope ${key.slice('trope:'.length)}`
  label.textContent = text
  const remove = document.createElement('button')
  remove.type = 'button'
  remove.className = 'menu_button'
  remove.textContent = '×'
  remove.setAttribute('data-redpen-ignore-remove', key)
  remove.setAttribute('aria-label', `Remove ${text}`)
  remove.addEventListener('click', () => {
    editIgnore(key, true)
    renderIgnoreRows()
  })
  row.append(label, remove)
  return row
}

function renderIgnoreRows() {
  if (!ignoreRowsEl || !ignoreCountEl) return
  // Callers sync first (mount, chat change, editIgnore); rendering never
  // persists, so it reads the effective keys sync/editIgnore just set.
  const keys = [...(settings().ignoredKeys ?? [])].sort()
  ignoreCountEl.textContent = String(keys.length)
  ignoreRowsEl.textContent = ''
  ignoreRowsEl.hidden = keys.length === 0
  for (const key of keys) ignoreRowsEl.append(ignoreRowEl(key))
}

function addIgnoreFromInput() {
  if (!ignoreInputEl) return
  const typed = ignoreInputEl.value.trim()
  if (!typed) return
  // A `/…/flags` entry is a pattern ignore; anything else is a word or
  // phrase ignore matching the hit surface whatever produced it.
  editIgnore(regexOf(typed) ? patternKey(typed) : wordKey(typed), false)
  ignoreInputEl.value = ''
  renderIgnoreRows()
}

/** Debounced tic refresh for textarea settings: every keystroke would
 * otherwise re-parse replies under new opaque tags and recompile the
 * listed matchers. Discrete toggles refresh immediately. */
function scheduleTicRefresh() {
  clearTimeout(ticRefreshTimer)
  ticRefreshTimer = setTimeout(() => {
    ticRefreshTimer = undefined
    void refreshTics()
  }, 300)
}

async function refreshTics() {
  const epoch = chatEpoch
  const seq = ++ticRefreshSeq
  let enabled = false
  try {
    if (!ticsEl) return
    const options = settings()
    enabled = Boolean(options.enabled)
    if (!options.enabled) {
      ticsEl.textContent = ''
      ticsEl.hidden = true
      return
    }
    const lists = ticLists()
    /** @type {Awaited<ReturnType<typeof findTics>>} */
    let rows
    try {
      rows = await findTics(context().chat, {
        opaqueTags: effectiveOpaqueTags(options),
        dismissed: lists.dismissed,
        adopted: lists.adopted,
        listed: [...builtinWords(options), ...splitList(options.customWords)],
      })
    } catch (error) {
      reportError(error, 'Redpen could not look for repeated phrases:')
      if (epoch === chatEpoch && seq === ticRefreshSeq && options.enabled) renderTicFailure()
      return
    }
    if (epoch !== chatEpoch || seq !== ticRefreshSeq || !options.enabled) return
    renderTics(rows)
  } catch (error) {
    reportError(
      error,
      'Redpen could not look for repeated phrases:',
      'Redpen could not look for repeated phrases.',
    )
    if (epoch === chatEpoch && seq === ticRefreshSeq && enabled) renderTicFailure()
  }
}

/**
 * One save-and-refresh cycle for a tic list mutation, with one failure report.
 * @param {string} message
 * @param {string} toastText
 * @param {() => void | Promise<void>} action
 * @returns {Promise<void>}
 */
async function ticAction(message, toastText, action) {
  if (ticBusy) return
  ticBusy = true
  setTicButtonsDisabled(true)
  try {
    await action()
    await trySave()
    await refreshTics()
  } catch (error) {
    reportError(error, message, toastText)
    await refreshTics()
  } finally {
    ticBusy = false
    setTicButtonsDisabled(false)
  }
}

/** @param {Awaited<ReturnType<typeof findTics>>[number]} row */
async function addTicToList(row) {
  await ticAction(
    'Redpen could not add the repeated phrase to its list:',
    'Redpen could not add the repeated phrase.',
    () => {
      const options = settings()
      const listed = splitList(options.customWords)
      const entry = adoptionEntry(row.surfaceForms)
      const already = listed.some((item) => item.toLowerCase() === entry.toLowerCase())
      if (!already) {
        const next = [...listed, entry].join('\n')
        options.customWords = next
        if (wordsEl) wordsEl.value = next
        context().saveSettingsDebounced()
      }
      const stored = ensureTicLists()
      if (!stored.adopted.includes(row.key)) stored.adopted.push(row.key)
    },
  )
}

/** @param {Awaited<ReturnType<typeof findTics>>[number]} row */
async function dismissTic(row) {
  await ticAction(
    'Redpen could not dismiss the repeated phrase:',
    'Redpen could not dismiss the repeated phrase.',
    () => {
      const stored = ensureTicLists()
      if (!stored.dismissed.includes(row.key)) stored.dismissed.push(row.key)
    },
  )
}

async function clearTics() {
  await ticAction(
    'Redpen could not clear the dismissed phrases:',
    'Redpen could not clear the dismissed phrases.',
    () => {
      const stored = ensureTicLists()
      stored.dismissed.length = 0
      stored.adopted.length = 0
    },
  )
}

function sweepOne(mesid) {
  const block = document.querySelector(`#chat .mes[mesid="${mesid}"]`)
  if (!block) return
  const host = block.querySelector('.extraMesButtons')
  if (!host) return
  const message = context().chat[Number(mesid)]
  const count = message ? stateOf(message).cutCount : 0
  const existing = host.querySelector('.redpen_cuts')
  if (!count) {
    existing?.remove()
    return
  }
  const title = `Redpen cuts (${count})`
  if (existing) {
    existing.setAttribute('title', title)
    return
  }
  const item = document.createElement('div')
  item.className = 'mes_button fa-solid fa-pen-nib redpen_cuts'
  item.title = title
  host.append(item)
}

function sweep(id) {
  if (id !== undefined && id !== null && id !== '') {
    sweepOne(String(id))
    return
  }
  for (const block of document.querySelectorAll('#chat .mes')) {
    const mesid = block.getAttribute('mesid')
    if (mesid !== null) sweepOne(mesid)
  }
}

/**
 * Shared tail for the chat-changing flows: re-render changed blocks, report,
 * save, then refresh the cut buttons, restore count, and tic list. Callers
 * keep only their differences: `save: false` when a chat change aborted the
 * batch (nothing saved, status already carries that suffix).
 * @param {Object} tail
 * @param {() => void} [tail.render]
 * @param {string} [tail.status]
 * @param {boolean} [tail.save]
 * @param {string | number} [tail.sweepId]
 */
async function finalize({ render, status, save = true, sweepId }) {
  render?.()
  if (status !== undefined) setStatus(status)
  if (save) await trySave()
  sweep(sweepId)
  refreshCounts()
  void refreshTics()
}

async function onMessage(id, type) {
  const epoch = chatEpoch
  const options = settings()
  if (!options.enabled || type === 'first_message') return
  const { chat } = context()
  const message = chat[id]
  const priors = priorTexts(chat, id)
  if (!message || message.is_user || message.is_system || !message.mes) return

  try {
    const status = await processMessage(message, await loadedScorer(), options, id, type, priors)
    // The chat may have changed while the model loaded or scored; the old
    // message must not be rendered into, or saved over, the new chat.
    if (epoch !== chatEpoch) return
    // Same chat, but the slot may have been deleted or replaced while
    // loading/scoring; never render or save the detached message.
    if (context().chat[id] !== message) return
    if (status === 'failed') {
      errorToast('Redpen could not cut this reply. It was left unchanged.')
      return
    }
    if (status !== 'cut' && status !== 'clean') return
    await finalize({
      render: () => renderMessage(id, message),
      sweepId: id,
    })
  } catch (error) {
    if (epoch !== chatEpoch) return
    if (context().chat[id] !== message) return
    reportError(
      error,
      'Redpen left the message untouched:',
      'Redpen could not cut this reply. It was left unchanged.',
    )
  }
}

async function openCuts(id) {
  const epoch = chatEpoch
  const { chat, callGenericPopup, POPUP_TYPE, POPUP_RESULT } = context()
  const message = chat[id]
  if (!message) return
  const swipeAtOpen = swipeIndex(message)
  const { record, cutCount } = stateOf(message)
  if (!record || cutCount === 0) return
  // A swipe swaps `mes` and `swipe_id` on the same object, so the reference
  // check alone cannot tell the popup's target from the new swipe.
  const stillOpenTarget = () => {
    const now = context().chat[id]
    return now === message && swipeIndex(now) === swipeAtOpen
  }
  const html =
    `<h3>Redpen cut ${cutCount} from this message</h3>` +
    `<div class="redpen-cuts-text">${cutsBody(record, settings().ignoredKeys ?? [])}</div>`
  const result = await callGenericPopup(html, POPUP_TYPE.TEXT, '', {
    wide: true,
    large: true,
    allowVerticalScrolling: true,
    okButton: 'Close',
    customButtons: [{ text: 'Restore original', result: POPUP_RESULT.CUSTOM1 }],
  })
  if (result !== POPUP_RESULT.CUSTOM1 || epoch !== chatEpoch) return
  // The slot may have been deleted, replaced, or swiped while the popup was
  // open (same chat, so the epoch alone cannot catch it); never restore
  // into whichever swipe now sits at `id`.
  if (!stillOpenTarget()) return
  let target = message
  let restored = restoreMessage(target)
  if (restored === 'diverged') {
    const confirm = await callGenericPopup(
      'This message changed since Redpen cut it. Restoring discards those changes.',
      POPUP_TYPE.CONFIRM,
      '',
      { okButton: 'Restore original', cancelButton: 'Cancel' },
    )
    if (confirm !== POPUP_RESULT.AFFIRMATIVE || epoch !== chatEpoch) return
    if (!stillOpenTarget()) return
    target = context().chat[id]
    restored = restoreMessage(target, true)
  }
  if (restored === 'none' || epoch !== chatEpoch) return
  await finalize({
    render: () => renderMessage(id, target),
    sweepId: id,
  })
}

async function openBuiltinList() {
  const { callGenericPopup, POPUP_TYPE } = context()
  const html = `<div class="redpen-cuts-text">${escapeHtml(builtinListText())}</div>`
  await callGenericPopup(html, POPUP_TYPE.TEXT, '', {
    wide: true,
    large: true,
    allowVerticalScrolling: true,
    okButton: 'Close',
  })
}

async function runBatch() {
  if (batchRunning) return
  batchRunning = true
  batchCancelled = false
  chatChanged = false
  const label = processButton?.textContent
  if (processButton) processButton.textContent = 'Cancel'
  if (exportButton) exportButton.disabled = true
  try {
    let score
    try {
      score = await loadedScorer()
    } catch (error) {
      reportError(
        error,
        'Redpen could not load the model:',
        'Redpen could not load the model. The chat was not changed.',
      )
      setStatus('Model failed to load. Nothing was cut.')
      return
    }
    if (chatChanged) {
      setStatus('Nothing saved (chat changed)')
      return
    }
    // ST splices the live chat array on chat load, so the run holds its own snapshot of the message references.
    const snapshot = [...context().chat]
    const beforeTexts = snapshot.map((message) => message.mes)
    const counts = await processAll(snapshot, score, settings(), {
      cancelled: () => batchCancelled || chatChanged,
      onProgress: async (done, total) => {
        setStatus(`Cutting slop… ${done} of ${total}`)
        // One macrotask per message keeps scrolling smooth and the Cancel
        // click handler running while the whole chat processes.
        await new Promise((wake) => setTimeout(wake, 0))
      },
    })
    const attempted = counts.cut + counts.clean + counts.failed + counts.recorded
    let text =
      `Cut ${counts.cut} · Clean ${counts.clean} · Failed ${counts.failed}` +
      ` · Already processed ${counts.recorded}`
    if (counts.stopped) text += ` · Stopped at ${attempted} of ${counts.total}`
    await finalize({
      render: () => {
        if (chatChanged) return
        for (let index = 0; index < snapshot.length; index++) {
          const message = snapshot[index]
          if (message.mes === beforeTexts[index]) continue
          renderMessage(index, message)
        }
      },
      status: chatChanged ? `${text} · Nothing saved (chat changed)` : text,
      save: !chatChanged,
    })
  } finally {
    batchRunning = false
    if (processButton) processButton.textContent = label ?? 'Cut whole chat'
    if (exportButton) exportButton.disabled = false
  }
}

function exportDebug() {
  try {
    const { chat } = context()
    const items = recordsOf(chat)
    const exportedAt = new Date().toISOString()
    const result = buildDebugExport({
      items,
      settings: settings(),
      messages: items.length,
      exportedAt,
    })
    if (result.entries.length === 0) {
      setStatus(
        items.some((item) => item.cutCount > 0)
          ? 'Existing cuts predate debug spans; re-cut to export.'
          : 'No exportable cuts yet.',
      )
      return
    }
    const stamp = `${exportedAt.slice(0, 10).replaceAll('-', '')}-${exportedAt.slice(11, 19).replaceAll(':', '')}`
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(result)], { type: 'application/json' }),
    )
    const link = document.createElement('a')
    link.href = url
    link.download = `redpen-debug-${stamp}.json`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    setStatus(
      `Exported debug report: ${result.summary.cuts} cuts from ${result.summary.cutMessages} messages.`,
    )
  } catch (error) {
    reportError(
      error,
      'Redpen could not export the debug report:',
      'Redpen could not export the debug report.',
    )
  }
}

async function runRevertAll() {
  const epoch = chatEpoch
  const { callGenericPopup, POPUP_TYPE, POPUP_RESULT } = context()
  const before = restorableCounts(context().chat)
  if (!before.restorable) {
    refreshCounts()
    return
  }
  let text = `Restore ${before.restorable} messages to pre-Redpen text?`
  if (before.diverged > 0) text += ` ${before.diverged} changed message(s) will be skipped.`
  const result = await callGenericPopup(text, POPUP_TYPE.CONFIRM, '', {
    okButton: 'Restore all',
    cancelButton: 'Cancel',
  })
  if (result !== POPUP_RESULT.AFFIRMATIVE || epoch !== chatEpoch) return
  const { chat } = context()
  const restoredIds = []
  const counts = revertAll(chat, (index) => restoredIds.push(index))
  const status =
    `Restored ${counts.restored} · Skipped changed ${counts.skippedChanged}` +
    ` · Cleared clean ${counts.clearedClean}`
  await finalize({
    render: () => {
      for (const id of restoredIds) renderMessage(id, chat[id])
    },
    status,
  })
}

function readInput(input, percent) {
  if (input.type === 'checkbox') return input.checked
  if (input.tagName === 'TEXTAREA') return input.value
  return percent ? Number(input.value) / 100 : Number(input.value)
}

/**
 * Bind every `[data-redpen]` settings input in the fetched panel to its
 * settings key, with slider readouts and the tic refresh hook.
 * @param {HTMLElement} panel
 * @param {ReturnType<typeof settings>} options
 */
function bindSettingInputs(panel, options) {
  const save = () => context().saveSettingsDebounced()
  const ticSettings = new Set([
    'enabled',
    'customWords',
    'customOpaqueTags',
    'useDefaultOpaqueTags',
    'useDefaultWords',
    ...PACK_KEYS,
  ])
  for (const input of /** @type {NodeListOf<HTMLInputElement>} */ (
    panel.querySelectorAll('[data-redpen]')
  )) {
    const name = input.dataset.redpen
    if (name === undefined) continue
    const percent = input.dataset.unit === 'percent'
    const show = () => {
      const label = panel.querySelector(`[data-redpen-value="${name}"]`)
      if (label)
        label.textContent = percent
          ? `${Math.round(/** @type {number} */ (options[name]) * 100)}%`
          : Number(options[name]).toFixed(3)
    }
    if (input.type === 'checkbox') input.checked = /** @type {boolean} */ (options[name])
    else
      input.value = percent
        ? /** @type {string} */ (
            /** @type {unknown} */ (/** @type {number} */ (options[name]) * 100)
          )
        : /** @type {string} */ (options[name])
    show()
    input.addEventListener('input', () => {
      options[name] = readInput(input, percent)
      show()
      save()
      if (ticSettings.has(name)) {
        if (input.tagName === 'TEXTAREA') scheduleTicRefresh()
        else void refreshTics()
      }
    })
  }
}

/**
 * Dim the pack toggles while the built-in list master switch is off.
 * @param {HTMLElement} panel
 * @param {ReturnType<typeof settings>} options
 */
function bindPackToggles(panel, options) {
  const packInputs = PACK_KEYS.map((name) =>
    panel.querySelector(/** @type {string} */ (`[data-redpen="${name}"]`)),
  )
  const syncPacks = () => {
    for (const input of packInputs) {
      if (input instanceof HTMLInputElement) input.disabled = !options.useDefaultWords
    }
  }
  syncPacks()
  panel.querySelector('[data-redpen="useDefaultWords"]')?.addEventListener('input', syncPacks)
}

/** @param {HTMLElement} panel */
function bindSettingsButtons(panel) {
  processButton = /** @type {HTMLButtonElement | null} */ (
    panel.querySelector('[data-redpen-process]')
  )
  restoreButton = /** @type {HTMLButtonElement | null} */ (
    panel.querySelector('[data-redpen-restore]')
  )
  exportButton = /** @type {HTMLButtonElement | null} */ (
    panel.querySelector('[data-redpen-export]')
  )
  statusEl = /** @type {HTMLElement | null} */ (panel.querySelector('[data-redpen-status]'))
  ticsEl = /** @type {HTMLElement | null} */ (panel.querySelector('[data-redpen-tics]'))
  ignoreCountEl = /** @type {HTMLElement | null} */ (
    panel.querySelector('[data-redpen-ignore-count]')
  )
  ignoreRowsEl = /** @type {HTMLElement | null} */ (
    panel.querySelector('[data-redpen-ignore-rows]')
  )
  ignoreInputEl = /** @type {HTMLInputElement | null} */ (
    panel.querySelector('[data-redpen-ignore-input]')
  )
  wordsEl = /** @type {HTMLTextAreaElement | null} */ (panel.querySelector('#redpen_words'))
  processButton?.addEventListener('click', () => {
    if (batchRunning) batchCancelled = true
    else void runBatch()
  })
  restoreButton?.addEventListener('click', () => void runRevertAll())
  exportButton?.addEventListener('click', () => exportDebug())
  panel.querySelector('[data-redpen-ignore-add]')?.addEventListener('click', addIgnoreFromInput)
  ignoreInputEl?.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    addIgnoreFromInput()
  })
  const viewListButton = panel.querySelector('[data-redpen-viewlist]')
  viewListButton?.addEventListener('click', () => void openBuiltinList())
}

/** @param {HTMLElement} panel */
function bindSettingsTabs(panel) {
  const tabButtons = /** @type {NodeListOf<HTMLButtonElement>} */ (
    panel.querySelectorAll('[data-rp-tab]')
  )
  for (const tabButton of tabButtons) {
    tabButton.addEventListener('click', () => {
      for (const other of tabButtons) {
        const active = other === tabButton
        other.classList.toggle('active', active)
        other.setAttribute('aria-selected', String(active))
        const target = other.dataset.rpTab
        if (target) panel.querySelector(`#${target}`)?.classList.toggle('active', active)
      }
    })
  }
  const drawerToggle = panel.querySelector('.inline-drawer-toggle')
  drawerToggle?.addEventListener('click', () => void refreshTics())
}

async function mountSettings() {
  const host =
    document.querySelector('#extensions_settings2') ??
    document.querySelector('#extensions_settings')
  if (!host) return
  const panel = document.createElement('div')
  panel.innerHTML = await (await fetch(new URL('./settings.html', import.meta.url))).text()
  host.append(panel)

  const options = settings()
  bindSettingInputs(panel, options)
  bindPackToggles(panel, options)
  bindSettingsButtons(panel)
  bindSettingsTabs(panel)
  refreshCounts()
  void refreshTics()
  syncIgnoreReplicas()
  renderIgnoreRows()
}

async function init() {
  const { eventSource, eventTypes } = context()
  eventSource.on(eventTypes.MESSAGE_RECEIVED, onMessage)
  for (const type of [eventTypes.CHARACTER_MESSAGE_RENDERED, eventTypes.USER_MESSAGE_RENDERED])
    eventSource.on(type, (id) => sweep(id))
  eventSource.on(eventTypes.MORE_MESSAGES_LOADED, () => sweep())
  for (const type of [
    eventTypes.MESSAGE_SWIPED,
    eventTypes.MESSAGE_UPDATED,
    eventTypes.MESSAGE_EDITED,
  ])
    eventSource.on(type, (id) => {
      sweep(id)
      refreshCounts()
      void refreshTics()
    })
  eventSource.on(eventTypes.CHAT_CHANGED, () => {
    chatEpoch++
    // Queued ignore edits belong to the chat they were made in; a pass for
    // the previous chat must not run against this one's records.
    recutQueued.clear()
    recutRestored = false
    syncIgnoreReplicas()
    renderIgnoreRows()
    if (batchRunning) chatChanged = true
    sweep()
    refreshCounts()
    clearTicCache()
    void refreshTics()
  })
  document.addEventListener('click', (event) => {
    const { target } = event
    if (!(target instanceof Element)) return
    const ignoreButton = target.closest('[data-redpen-ignore-entry]')
    if (ignoreButton instanceof HTMLButtonElement && ignoreButton.dataset.redpenIgnoreEntry) {
      const entry = ignoreButton.dataset.redpenIgnoreEntry
      editIgnore(entry, false)
      for (const button of document.querySelectorAll('[data-redpen-ignore-entry]'))
        if (button instanceof HTMLButtonElement && button.dataset.redpenIgnoreEntry === entry) {
          button.disabled = true
          button.textContent = 'Ignored'
        }
      renderIgnoreRows()
      return
    }
    const item = target.closest('.redpen_cuts')
    if (!item) return
    const mesid = item.closest('.mes')?.getAttribute('mesid')
    if (mesid === null || mesid === undefined) return
    void openCuts(Number(mesid))
  })
  await mountSettings()
  syncIgnoreReplicas()
  sweep()
}

// The host loads this module for its side effects. A bare import has no host
// globals, so the wiring only runs where the host is present.
if (globalThis.SillyTavern && typeof document !== 'undefined') await init()
