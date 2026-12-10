import { DEFAULTS } from './src/cut.js'
import { buildDebugExport, builtinListText } from './src/debug-export.js'
import {
  eligible,
  processAll,
  processMessage,
  recordOf,
  restoreMessage,
  restorableCounts,
  revertAll,
  swipeIndex,
} from './src/history.js'
import { DEFAULT_WORDS, builtinWords, splitList } from './src/lists.js'
import { loadScorer, modelCached } from './src/model.js'
import { adoptionEntry, clearTicCache, findTics } from './src/tic.js'

const KEY = 'redpen'
const TRANSFORMERS = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2'
const INITIAL = Object.freeze({ enabled: true, ...DEFAULTS })
const LEGACY = ['keepOriginal', 'skipDialogue', 'notify']
const context = () => globalThis.SillyTavern.getContext()

function settings() {
  const store = context().extensionSettings
  let current = store[KEY]
  if (current === null || current === undefined) {
    current = {}
    store[KEY] = current
  }
  let migrated = false
  // One-time split of the old single `words` wall: entries beyond the
  // built-in list are the user's additions; a pared-down wall stays custom.
  if (current.words !== undefined) {
    const old = splitList(current.words)
    const defaults = splitList(DEFAULT_WORDS)
    const known = new Set(defaults.map((word) => word.toLowerCase()))
    const extra = old.filter((word) => !known.has(word.toLowerCase()))
    if (old.length >= defaults.length / 2) {
      current.useDefaultWords ??= true
      current.customWords ??= extra.join('\n')
    } else {
      current.useDefaultWords ??= false
      current.customWords ??= old.join('\n')
    }
    // biome-ignore lint/performance/noDelete: migration must remove the legacy key so it is not saved again
    delete current.words
    migrated = true
  }
  for (const key of LEGACY) {
    if (key in current) {
      delete current[key]
      migrated = true
    }
  }
  // A stored `undefined` must not override the initial value it shadows.
  for (const key of Object.keys(INITIAL)) {
    if (current[key] === undefined) {
      delete current[key]
    }
  }
  const merged = Object.assign(current, { ...INITIAL, ...current })
  if (migrated) context().saveSettingsDebounced()
  return merged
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
/** @type {HTMLTextAreaElement | null} */
let wordsEl = null
let batchRunning = false
let batchCancelled = false
let chatChanged = false
let chatEpoch = 0
function loadedScorer() {
  scorer ??= (async () => {
    const transformers = await import(TRANSFORMERS)
    if (!(await modelCached(transformers.env, globalThis.caches)))
      globalThis.toastr?.info('Loading the Redpen model (44 MB on first use).', 'Redpen')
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
    // biome-ignore lint/suspicious/noConsole: a failed save must stay visible because the host gives no other error channel here
    console.error('Redpen kept its changes in memory but could not save the chat:', error)
    errorToast('Redpen could not save the chat. The cuts stay in memory for now.')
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
  const stored = context().chatMetadata?.redpen
  const dismissed = stored?.dismissed
  const adopted = stored?.adopted
  return {
    dismissed: Array.isArray(dismissed) ? dismissed : [],
    adopted: Array.isArray(adopted) ? adopted : [],
  }
}

function ensureTicLists() {
  const host = context()
  host.chatMetadata ??= {}
  // biome-ignore lint/suspicious/noAssignInExpressions: stored is the live metadata record that callers mutate and save
  const stored = (host.chatMetadata.redpen ??= {})
  if (!Array.isArray(stored.dismissed)) stored.dismissed = []
  if (!Array.isArray(stored.adopted)) stored.adopted = []
  return stored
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
  button.addEventListener('click', onClick)
  return button
}

/** @param {Awaited<ReturnType<typeof findTics>>[number]} row */
function ticRowEl(row) {
  const block = document.createElement('div')
  block.className = 'redpen-tic-row'
  const phrase = document.createElement('div')
  phrase.textContent = `${row.phrase} (×${row.count} replies)`
  const example = document.createElement('small')
  example.textContent = row.example
  const actions = document.createElement('div')
  actions.className = 'redpen-tic-actions'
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
  footer.className = 'redpen-tic-footer'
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

async function refreshTics() {
  const epoch = chatEpoch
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
        opaqueTags: options.opaqueTags,
        dismissed: lists.dismissed,
        adopted: lists.adopted,
        listed: [...builtinWords(options), ...splitList(options.customWords)],
      })
    } catch (error) {
      // biome-ignore lint/suspicious/noConsole: a failed lookup must stay visible because the drawer section is where the user sees it
      console.error('Redpen could not look for repeated phrases:', error)
      if (epoch === chatEpoch && settings().enabled) renderTicFailure()
      return
    }
    if (epoch !== chatEpoch || !settings().enabled) return
    renderTics(rows)
  } catch (error) {
    // biome-ignore lint/suspicious/noConsole: a failed refresh must stay visible because the host gives no other error channel here
    console.error('Redpen could not look for repeated phrases:', error)
    errorToast('Redpen could not look for repeated phrases.')
    if (epoch === chatEpoch && enabled) renderTicFailure()
  }
}

/** @param {Awaited<ReturnType<typeof findTics>>[number]} row */
async function addTicToList(row) {
  try {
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
    await trySave()
    await refreshTics()
  } catch (error) {
    // biome-ignore lint/suspicious/noConsole: a failed add must stay visible because the host gives no other error channel here
    console.error('Redpen could not add the repeated phrase to its list:', error)
    errorToast('Redpen could not add the repeated phrase.')
    void refreshTics()
  }
}

/** @param {Awaited<ReturnType<typeof findTics>>[number]} row */
async function dismissTic(row) {
  try {
    const stored = ensureTicLists()
    if (!stored.dismissed.includes(row.key)) stored.dismissed.push(row.key)
    await trySave()
    await refreshTics()
  } catch (error) {
    // biome-ignore lint/suspicious/noConsole: a failed dismiss must stay visible because the host gives no other error channel here
    console.error('Redpen could not dismiss the repeated phrase:', error)
    errorToast('Redpen could not dismiss the repeated phrase.')
    void refreshTics()
  }
}

async function clearTics() {
  try {
    const stored = ensureTicLists()
    stored.dismissed.length = 0
    stored.adopted.length = 0
    await trySave()
    await refreshTics()
  } catch (error) {
    // biome-ignore lint/suspicious/noConsole: a failed clear must stay visible because the host gives no other error channel here
    console.error('Redpen could not clear the dismissed phrases:', error)
    errorToast('Redpen could not clear the dismissed phrases.')
    void refreshTics()
  }
}

function escapeHtml(text) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function cutsBody(record) {
  let html = ''
  let pos = 0
  for (const [start, end] of record.spans) {
    const from = Math.max(start, pos)
    if (from > pos) html += escapeHtml(record.original.slice(pos, from))
    const removed = record.original.slice(from, Math.max(end, from))
    html += `<span class="redpen-deleted">${escapeHtml(removed)}</span>`
    pos = Math.max(end, from)
  }
  return html + escapeHtml(record.original.slice(pos))
}

function sweepOne(mesid) {
  const block = document.querySelector(`#chat .mes[mesid="${mesid}"]`)
  if (!block) return
  const host = block.querySelector('.extraMesButtons')
  if (!host) return
  const message = context().chat[Number(mesid)]
  const record = message ? recordOf(message) : null
  const count = record?.cuts?.length ?? 0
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
  item.className = 'mes_button fa-solid fa-scissors redpen_cuts'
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
  const { chat, updateMessageBlock } = context()
  const message = chat[id]
  if (!message || message.is_user || message.is_system || !message.mes) return

  try {
    const status = await processMessage(message, await loadedScorer(), options, id, type)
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
      render: () => {
        if (document.querySelector(`#chat [mesid="${id}"]`)) updateMessageBlock(id, message)
      },
      sweepId: id,
    })
  } catch (error) {
    if (epoch !== chatEpoch) return
    if (context().chat[id] !== message) return
    // biome-ignore lint/suspicious/noConsole: a failed run must stay visible to the host user because the host gives no other error channel here
    console.error('Redpen left the message untouched:', error)
    errorToast('Redpen could not cut this reply. It was left unchanged.')
  }
}

async function openCuts(id) {
  const { chat, callGenericPopup, POPUP_TYPE, POPUP_RESULT } = context()
  const message = chat[id]
  if (!message) return
  const record = recordOf(message)
  if (!(record?.cuts.length > 0)) return
  const html =
    `<h3>Redpen cut ${record.cuts.length} from this message</h3>` +
    `<div class="redpen-cuts-text">${cutsBody(record)}</div>`
  const result = await callGenericPopup(html, POPUP_TYPE.TEXT, '', {
    wide: true,
    large: true,
    allowVerticalScrolling: true,
    okButton: 'Close',
    customButtons: [{ text: 'Restore original', result: POPUP_RESULT.CUSTOM1 }],
  })
  if (result !== POPUP_RESULT.CUSTOM1) return
  const current = context().chat[id]
  if (!current) return
  let restored = restoreMessage(current)
  if (restored === 'diverged') {
    const confirm = await callGenericPopup(
      'This message changed since Redpen cut it. Restoring discards those changes.',
      POPUP_TYPE.CONFIRM,
      '',
      { okButton: 'Restore original', cancelButton: 'Cancel' },
    )
    if (confirm !== POPUP_RESULT.AFFIRMATIVE) return
    restored = restoreMessage(current, true)
  }
  if (restored !== 'restored') return
  await finalize({
    render: () => {
      const { updateMessageBlock } = context()
      if (document.querySelector(`#chat [mesid="${id}"]`)) updateMessageBlock(id, current)
    },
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
      // biome-ignore lint/suspicious/noConsole: a failed model load must stay visible because the host gives no other error channel here
      console.error('Redpen could not load the model:', error)
      errorToast('Redpen could not load the model. The chat was not changed.')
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
      cancelled: () => batchCancelled,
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
        const { updateMessageBlock } = context()
        for (let index = 0; index < snapshot.length; index++) {
          const message = snapshot[index]
          if (message.mes === beforeTexts[index]) continue
          if (document.querySelector(`#chat [mesid="${index}"]`)) updateMessageBlock(index, message)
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
    const items = []
    let messages = 0
    for (let index = 0; index < chat.length; index++) {
      const message = chat[index]
      if (!eligible(message, index)) continue
      messages++
      const record = recordOf(message)
      if (!record) continue
      items.push({ messageIndex: index, swipeIndex: swipeIndex(message), record })
    }
    const exportedAt = new Date().toISOString()
    const result = buildDebugExport({ items, settings: settings(), messages, exportedAt })
    if (result.entries.length === 0) {
      setStatus(
        items.some((item) => item.record.cuts.length > 0)
          ? 'Existing cuts predate debug spans; re-cut to export.'
          : 'No exportable cuts yet.',
      )
      return
    }
    const stamp = `${exportedAt.slice(0, 10).replaceAll('-', '')}-${exportedAt.slice(11, 19).replaceAll(':', '')}`
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' }),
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
    // biome-ignore lint/suspicious/noConsole: a failed export must stay visible because the host gives no other error channel here
    console.error('Redpen could not export the debug report:', error)
    errorToast('Redpen could not export the debug report.')
  }
}

async function runRevertAll() {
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
  if (result !== POPUP_RESULT.AFFIRMATIVE) return
  const { chat } = context()
  const restoredIds = []
  const counts = revertAll(chat, (index) => restoredIds.push(index))
  const status =
    `Restored ${counts.restored} · Skipped changed ${counts.skippedChanged}` +
    ` · Cleared clean ${counts.clearedClean}`
  await finalize({
    render: () => {
      const { updateMessageBlock } = context()
      for (const id of restoredIds) {
        if (document.querySelector(`#chat [mesid="${id}"]`)) updateMessageBlock(id, chat[id])
      }
    },
    status,
  })
}

function readInput(input, percent) {
  if (input.type === 'checkbox') return input.checked
  if (input.tagName === 'TEXTAREA') return input.value
  return percent ? Number(input.value) / 100 : Number(input.value)
}

// biome-ignore lint/complexity/noExcessiveLinesPerFunction: one mount flow (panel, bindings, buttons) sharing panel refs; the steps do not separate cleanly
async function mountSettings() {
  const host =
    document.querySelector('#extensions_settings2') ??
    document.querySelector('#extensions_settings')
  if (!host) return
  const panel = document.createElement('div')
  panel.innerHTML = await (await fetch(new URL('./settings.html', import.meta.url))).text()
  host.append(panel)

  const options = settings()
  const save = () => context().saveSettingsDebounced()
  for (const input of /** @type {NodeListOf<HTMLInputElement>} */ (
    panel.querySelectorAll('[data-redpen]')
  )) {
    const name = input.dataset.redpen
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
      if (
        name === 'enabled' ||
        name === 'customWords' ||
        name === 'opaqueTags' ||
        name === 'useDefaultWords' ||
        name === 'packQuotes' ||
        name === 'packBody' ||
        name === 'packErotica' ||
        name === 'packAggressive'
      )
        void refreshTics()
    })
  }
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
  wordsEl = /** @type {HTMLTextAreaElement | null} */ (panel.querySelector('#redpen_words'))
  if (wordsEl) {
    if (wordsEl.value && !wordsEl.value.endsWith('\n')) wordsEl.value += '\n'
    wordsEl.setSelectionRange(wordsEl.value.length, wordsEl.value.length)
  }
  processButton?.addEventListener('click', () => {
    if (batchRunning) batchCancelled = true
    else void runBatch()
  })
  restoreButton?.addEventListener('click', () => void runRevertAll())
  exportButton?.addEventListener('click', () => exportDebug())
  const viewListButton = panel.querySelector('[data-redpen-viewlist]')
  viewListButton?.addEventListener('click', () => void openBuiltinList())
  const drawerToggle = panel.querySelector('.inline-drawer-toggle')
  drawerToggle?.addEventListener('click', () => void refreshTics())
  refreshCounts()
  void refreshTics()
}

async function init() {
  const { eventSource, eventTypes } = context()
  eventSource.on(eventTypes.MESSAGE_RECEIVED, onMessage)
  eventSource.on(eventTypes.CHARACTER_MESSAGE_RENDERED, (id) => sweep(id))
  eventSource.on(eventTypes.USER_MESSAGE_RENDERED, (id) => sweep(id))
  eventSource.on(eventTypes.MORE_MESSAGES_LOADED, () => sweep())
  eventSource.on(eventTypes.MESSAGE_SWIPED, (id) => {
    sweep(id)
    refreshCounts()
    void refreshTics()
  })
  eventSource.on(eventTypes.MESSAGE_UPDATED, (id) => {
    sweep(id)
    refreshCounts()
    void refreshTics()
  })
  eventSource.on(eventTypes.MESSAGE_EDITED, (id) => {
    sweep(id)
    refreshCounts()
    void refreshTics()
  })
  eventSource.on(eventTypes.CHAT_CHANGED, () => {
    chatEpoch++
    if (batchRunning) chatChanged = true
    sweep()
    refreshCounts()
    clearTicCache()
    void refreshTics()
  })
  document.addEventListener('click', (event) => {
    const { target } = event
    if (!(target instanceof Element)) return
    const item = target.closest('.redpen_cuts')
    if (!item) return
    const mesid = item.closest('.mes')?.getAttribute('mesid')
    if (mesid === null || mesid === undefined) return
    void openCuts(Number(mesid))
  })
  await mountSettings()
  sweep()
}

// The host loads this module for its side effects. A bare import has no host
// globals, so the wiring only runs where the host is present.
if (globalThis.SillyTavern && typeof document !== 'undefined') await init()
