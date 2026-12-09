import { DEFAULTS, redpen } from './src/cut.js'
import { loadScorer } from './src/model.js'

const KEY = 'redpen'
const TRANSFORMERS = 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2'
const INITIAL = Object.freeze({ enabled: true, ...DEFAULTS, notify: true })
const LEGACY = ['keepOriginal', 'skipDialogue']
const NOTE_LIMIT = 5
const NOTE_CHARS = 80
const context = () => globalThis.SillyTavern.getContext()

function settings() {
  const store = context().extensionSettings
  let current = store[KEY]
  if (current === null || current === undefined) {
    current = {}
    store[KEY] = current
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
function loadedScorer() {
  scorer ??= (async () => {
    const remote = await serverScorer()
    place = remote ? 'server' : 'browser'
    showPlace()
    if (remote) return remote
    globalThis.toastr?.info('Loading the Redpen model (44 MB on first use).', 'Redpen')
    return loadScorer(await import(TRANSFORMERS))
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

function summary(cuts) {
  const shown = cuts.slice(0, NOTE_LIMIT).map((cut) => {
    const text = cut.removed.replace(/\s+/gu, ' ').trim()
    return text.length > NOTE_CHARS ? `${text.slice(0, NOTE_CHARS - 1)}…` : text
  })
  if (cuts.length > NOTE_LIMIT) shown.push(`+${cuts.length - NOTE_LIMIT} more`)
  return shown.join(' · ')
}

async function onMessage(id, type) {
  const options = settings()
  if (!options.enabled || type === 'first_message') return
  const { chat, updateMessageBlock, saveChat } = context()
  const message = chat[id]
  if (!message || message.is_user || message.is_system || !message.mes) return

  try {
    const { text, cuts } = await redpen(message.mes, await loadedScorer(), options)
    if (!cuts.length) return
    message.mes = text
    if (Array.isArray(message.swipes) && Number.isInteger(message.swipe_id))
      message.swipes[message.swipe_id] = text
    if (document.querySelector(`#chat [mesid="${id}"]`)) updateMessageBlock(id, message)
    await saveChat()
    if (options.notify) globalThis.toastr?.info(summary(cuts), `Redpen cut ${cuts.length}`)
  } catch (error) {
    // biome-ignore lint/suspicious/noConsole: a failed run must stay visible to the host user because the host gives no other error channel here
    console.error('Redpen left the message untouched:', error)
  }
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
  place = (await serverScorer()) ? 'server' : 'browser'
  showPlace()
}

const { eventSource, eventTypes } = context()
eventSource.on(eventTypes.MESSAGE_RECEIVED, onMessage)
await mountSettings()
