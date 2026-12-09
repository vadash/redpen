import { DEFAULTS } from './src/cut.js'
import {
  isDiverged,
  menuCount,
  processAll,
  processMessage,
  recordOf,
  restoreMessage,
  restorableCounts,
  revertAll,
} from './src/history.js'
import { DEFAULT_WORDS, splitList } from './src/lists.js'
import { loadScorer, modelCached } from './src/model.js'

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
  }
  for (const key of LEGACY) delete current[key]
  return Object.assign(current, { ...INITIAL, ...current })
}

const SERVER = '/api/plugins/redpen'

async function serverScorer() {
  const headers = () => ({ ...context().getRequestHeaders(), 'Content-Type': 'application/json' })
  const status = await fetch(`${SERVER}/status`, { headers: headers() }).catch(() => null)
  if (!status?.ok) return null
  return async (text) => {
    const response = await fetch(`${SERVER}/score`, {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ texts: [text] }),
    })
    if (!response.ok) throw new Error(`Redpen server plugin answered ${response.status}`)
    return (await response.json()).scores[0]
  }
}

let scorer
let place
/** @type {HTMLButtonElement | null} */
let processButton = null
/** @type {HTMLButtonElement | null} */
let restoreButton = null
/** @type {HTMLElement | null} */
let statusEl = null
let batchRunning = false
let batchCancelled = false
let chatChanged = false
function loadedScorer() {
  scorer ??= (async () => {
    const remote = await serverScorer()
    place = remote ? 'server' : 'browser'
    showPlace()
    if (remote) return remote
    const transformers = await import(TRANSFORMERS)
    if (!(await modelCached(transformers.env, globalThis.caches)))
      globalThis.toastr?.info('Loading the Redpen model (44 MB on first use).', 'Redpen')
    return loadScorer(transformers)
  })().catch((error) => {
    scorer = undefined
    throw error
  })
  return scorer
}

function showPlace() {
  const label = document.querySelector('[data-redpen-place]')
  if (label && place)
    label.textContent =
      place === 'server'
        ? 'The model runs on your SillyTavern server.'
        : 'The model runs in this browser.'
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
  restoreButton.textContent = `Restore all (${restorable})`
  restoreButton.disabled = restorable === 0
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
  const count = message ? menuCount(message) : 0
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

async function onMessage(id, type) {
  const options = settings()
  if (!options.enabled || type === 'first_message') return
  const { chat, updateMessageBlock } = context()
  const message = chat[id]
  if (!message || message.is_user || message.is_system || !message.mes) return

  try {
    const status = await processMessage(message, await loadedScorer(), options, id, type)
    if (status === 'failed') {
      errorToast('Redpen could not cut this reply. It was left unchanged.')
      return
    }
    if (status !== 'cut' && status !== 'clean') return
    if (document.querySelector(`#chat [mesid="${id}"]`)) updateMessageBlock(id, message)
    await trySave()
    sweep(id)
    refreshCounts()
  } catch (error) {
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
  const divergedNow = isDiverged(current)
  if (divergedNow) {
    const confirm = await callGenericPopup(
      'This message changed since Redpen cut it. Restoring discards those changes.',
      POPUP_TYPE.CONFIRM,
      '',
      { okButton: 'Restore original', cancelButton: 'Cancel' },
    )
    if (confirm !== POPUP_RESULT.AFFIRMATIVE) return
  }
  if (restoreMessage(current, divergedNow) !== 'restored') return
  const { updateMessageBlock } = context()
  if (document.querySelector(`#chat [mesid="${id}"]`)) updateMessageBlock(id, current)
  await trySave()
  sweep(id)
  refreshCounts()
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one host flow (load, batch, save, refresh) sharing batch state; the steps do not separate cleanly
async function runBatch() {
  if (batchRunning) return
  batchRunning = true
  batchCancelled = false
  chatChanged = false
  const label = processButton?.textContent
  if (processButton) processButton.textContent = 'Cancel'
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
      onProgress: (done, total) => setStatus(`Cutting slop… ${done} of ${total}`),
    })
    if (!chatChanged) {
      const { updateMessageBlock } = context()
      for (let index = 0; index < snapshot.length; index++) {
        const message = snapshot[index]
        if (message.mes === beforeTexts[index]) continue
        if (document.querySelector(`#chat [mesid="${index}"]`)) updateMessageBlock(index, message)
      }
    }
    const attempted = counts.cut + counts.clean + counts.failed + counts.recorded
    let text =
      `Cut ${counts.cut} · Clean ${counts.clean} · Failed ${counts.failed}` +
      ` · Already processed ${counts.recorded}`
    if (counts.stopped) text += ` · Stopped at ${attempted} of ${counts.total}`
    setStatus(text)
    if (chatChanged) setStatus(`${text} · Nothing saved (chat changed)`)
    else await trySave()
    sweep()
    refreshCounts()
  } finally {
    batchRunning = false
    if (processButton) processButton.textContent = label ?? 'Cut slop in this whole chat'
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
  const { chat, updateMessageBlock } = context()
  const restoredIds = []
  chat.forEach((message, index) => {
    if (menuCount(message) > 0 && !isDiverged(message)) restoredIds.push(index)
  })
  const counts = revertAll(chat)
  for (const id of restoredIds) {
    if (document.querySelector(`#chat [mesid="${id}"]`)) updateMessageBlock(id, chat[id])
  }
  const status =
    `Restored ${counts.restored} · Skipped changed ${counts.skippedChanged}` +
    ` · Cleared clean ${counts.clearedClean}`
  setStatus(status)
  await trySave()
  sweep()
  refreshCounts()
}

function readInput(input, percent) {
  if (input.type === 'checkbox') return input.checked
  if (input.tagName === 'TEXTAREA') return input.value
  return percent ? Number(input.value) / 100 : Number(input.value)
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
    })
  }
  processButton = /** @type {HTMLButtonElement | null} */ (
    panel.querySelector('[data-redpen-process]')
  )
  restoreButton = /** @type {HTMLButtonElement | null} */ (
    panel.querySelector('[data-redpen-restore]')
  )
  statusEl = /** @type {HTMLElement | null} */ (panel.querySelector('[data-redpen-status]'))
  processButton?.addEventListener('click', () => {
    if (batchRunning) batchCancelled = true
    else void runBatch()
  })
  restoreButton?.addEventListener('click', () => void runRevertAll())
  refreshCounts()
  place = (await serverScorer()) ? 'server' : 'browser'
  showPlace()
}

const { eventSource, eventTypes } = context()
eventSource.on(eventTypes.MESSAGE_RECEIVED, onMessage)
eventSource.on(eventTypes.CHARACTER_MESSAGE_RENDERED, (id) => sweep(id))
eventSource.on(eventTypes.USER_MESSAGE_RENDERED, (id) => sweep(id))
eventSource.on(eventTypes.MORE_MESSAGES_LOADED, () => sweep())
eventSource.on(eventTypes.MESSAGE_SWIPED, (id) => {
  sweep(id)
  refreshCounts()
})
eventSource.on(eventTypes.MESSAGE_UPDATED, (id) => {
  sweep(id)
  refreshCounts()
})
eventSource.on(eventTypes.MESSAGE_EDITED, (id) => {
  sweep(id)
  refreshCounts()
})
eventSource.on(eventTypes.CHAT_CHANGED, () => {
  if (batchRunning) chatChanged = true
  sweep()
  refreshCounts()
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
