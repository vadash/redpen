// @ts-strict
// Settings drawer: panel fetch, input bindings, and button wiring.
// Host access and shared state arrive through the deps object the host entry owns.

/** @typedef {import('../core/types.js').RedpenDeps} RedpenDeps */

import { PACKS } from '../lists/lists.js'
import { exportDebug, openBuiltinList, runBatch, runRevertAll } from './message-pipeline.js'
import { addIgnoreFromInput, refreshTics, renderIgnoreRows, scheduleTicRefresh } from './tic-ui.js'

const PACK_KEYS = PACKS.map((pack) => pack.settingKey)
const LOW_THRESHOLD = 0.92
const THRESHOLD_HINT = 'Higher cuts less. Default 0.95.'
const LOW_THRESHOLD_HINT = 'Below 0.92 starts cutting real action and sensory detail.'

/**
 * Drawer hint for the confidence slider; warns under the documented floor.
 * @param {number} threshold
 * @returns {string}
 */
function thresholdHint(threshold) {
  return threshold < LOW_THRESHOLD ? LOW_THRESHOLD_HINT : THRESHOLD_HINT
}

/**
 * @param {HTMLInputElement} input
 * @param {boolean} percent
 */
function readInput(input, percent) {
  if (input.type === 'checkbox') return input.checked
  if (input.tagName === 'TEXTAREA') return input.value
  return percent ? Number(input.value) / 100 : Number(input.value)
}

/**
 * @param {HTMLElement} panel
 * @param {ReturnType<RedpenDeps['settings']>} options
 * @param {RedpenDeps} deps
 */
function bindSettingInputs(panel, options, deps) {
  // Persist settings after a control change.
  const save = () => deps.context().saveSettingsDebounced()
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
    // Show the input value in its readout label.
    const show = () => {
      const label = panel.querySelector(`[data-redpen-value="${name}"]`)
      if (label)
        label.textContent = percent
          ? `${Math.round(/** @type {number} */ (options[name]) * 100)}%`
          : Number(options[name]).toFixed(2)
      if (name === 'threshold') {
        const hint = panel.querySelector('[data-redpen-hint="threshold"]')
        const low = Number(options[name]) < LOW_THRESHOLD
        if (hint) {
          hint.textContent = thresholdHint(Number(options[name]))
          hint.classList.toggle('rp-hint--warn', low)
        }
      }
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
        if (input.tagName === 'TEXTAREA') scheduleTicRefresh(deps)
        else void refreshTics(deps)
      }
    })
  }
}

/**
 * Disable the pack toggles while the built-in list master switch is off.
 * @param {HTMLElement} panel
 * @param {ReturnType<RedpenDeps['settings']>} options
 */
function bindPackToggles(panel, options) {
  const packInputs = PACK_KEYS.map((name) =>
    panel.querySelector(/** @type {string} */ (`[data-redpen="${name}"]`)),
  )
  // Disable pack inputs when builtin words are off.
  const syncPacks = () => {
    for (const input of packInputs) {
      if (input instanceof HTMLInputElement) input.disabled = !options.useDefaultWords
    }
  }
  syncPacks()
  panel.querySelector('[data-redpen="useDefaultWords"]')?.addEventListener('input', syncPacks)
}

/**
 * @param {HTMLElement} panel
 * @param {RedpenDeps} deps
 */
function bindSettingsButtons(panel, deps) {
  deps.processButton = /** @type {HTMLButtonElement | null} */ (
    panel.querySelector('[data-redpen-process]')
  )
  deps.restoreButton = /** @type {HTMLButtonElement | null} */ (
    panel.querySelector('[data-redpen-restore]')
  )
  deps.exportButton = /** @type {HTMLButtonElement | null} */ (
    panel.querySelector('[data-redpen-export]')
  )
  deps.statusEl = /** @type {HTMLElement | null} */ (panel.querySelector('[data-redpen-status]'))
  deps.ticsEl = /** @type {HTMLElement | null} */ (panel.querySelector('[data-redpen-tics]'))
  deps.ignoreCountEl = /** @type {HTMLElement | null} */ (
    panel.querySelector('[data-redpen-ignore-count]')
  )
  deps.ignoreRowsEl = /** @type {HTMLElement | null} */ (
    panel.querySelector('[data-redpen-ignore-rows]')
  )
  deps.ignoreInputEl = /** @type {HTMLInputElement | null} */ (
    panel.querySelector('[data-redpen-ignore-input]')
  )
  deps.wordsEl = /** @type {HTMLTextAreaElement | null} */ (panel.querySelector('#redpen_words'))
  deps.processButton?.addEventListener('click', () => {
    if (deps.batchRunning) deps.batchCancelled = true
    else void runBatch(deps)
  })
  deps.restoreButton?.addEventListener('click', () => void runRevertAll(deps))
  deps.exportButton?.addEventListener('click', () => exportDebug(deps))
  panel.querySelector('[data-redpen-ignore-add]')?.addEventListener('click', () => {
    addIgnoreFromInput(deps)
  })
  deps.ignoreInputEl?.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    addIgnoreFromInput(deps)
  })
  const viewListButton = panel.querySelector('[data-redpen-viewlist]')
  viewListButton?.addEventListener('click', () => void openBuiltinList(deps))
}

/**
 * @param {HTMLElement} panel
 * @param {RedpenDeps} deps
 */
function bindSettingsTabs(panel, deps) {
  const tabButtons = [
    .../** @type {NodeListOf<HTMLButtonElement>} */ (panel.querySelectorAll('[data-rp-tab]')),
  ]
  /**
   * Toggle active and aria-selected on buttons and panels. Roving tabindex keeps the active tab at 0 and the rest at -1.
   * @param {HTMLButtonElement} tabButton
   */
  const activate = (tabButton) => {
    for (const other of tabButtons) {
      const active = other === tabButton
      other.classList.toggle('active', active)
      other.setAttribute('aria-selected', String(active))
      other.setAttribute('tabindex', active ? '0' : '-1')
      const target = other.dataset.rpTab
      if (target) panel.querySelector(`#${target}`)?.classList.toggle('active', active)
    }
  }
  for (const [at, tabButton] of tabButtons.entries()) {
    tabButton.addEventListener('click', () => activate(tabButton))
    tabButton.addEventListener('keydown', (event) => {
      let nextAt
      switch (event.key) {
        case 'ArrowRight':
          nextAt = (at + 1) % tabButtons.length
          break
        case 'ArrowLeft':
          nextAt = (at - 1 + tabButtons.length) % tabButtons.length
          break
        case 'Home':
          nextAt = 0
          break
        case 'End':
          nextAt = tabButtons.length - 1
          break
        default:
          return
      }
      event.preventDefault()
      const next = tabButtons[nextAt]
      if (!next) return
      activate(next)
      next.focus()
    })
  }
  const initiallyActive =
    tabButtons.find((tabButton) => tabButton.getAttribute('aria-selected') === 'true') ??
    tabButtons[0]
  if (initiallyActive) activate(initiallyActive)
  const drawerToggle = panel.querySelector('.inline-drawer-toggle')
  drawerToggle?.addEventListener('click', () => void refreshTics(deps))
}

/**
 * Do not refresh tics at mount. The list renders only inside the drawer, and tab binding refreshes it on drawer toggle, so mount avoids loading the tokeniser before any cut.
 * Settings, chat change, and finalize paths refresh tics while the drawer is in use.
 * @param {RedpenDeps} deps
 */
async function mountSettings(deps) {
  const host =
    document.querySelector('#extensions_settings2') ??
    document.querySelector('#extensions_settings')
  if (!host) return
  const panel = document.createElement('div')
  panel.innerHTML = await (await fetch(new URL('../../settings.html', import.meta.url))).text()
  host.append(panel)

  const options = deps.settings()
  bindSettingInputs(panel, options, deps)
  bindPackToggles(panel, options)
  bindSettingsButtons(panel, deps)
  bindSettingsTabs(panel, deps)
  deps.refreshCounts()
  deps.syncIgnoreReplicas()
  renderIgnoreRows(deps)
}

export { bindSettingsTabs, mountSettings, thresholdHint }
