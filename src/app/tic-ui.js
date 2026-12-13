// @ts-strict
// Repeated-phrase and ignore-list UI. Host access arrives through deps.
// The busy flag, refresh timer, and refresh sequence live in the factory state.

/** @typedef {import('../core/types.js').RedpenDeps} RedpenDeps */

import { patternKey, tokenizeWords, wordKey } from '../core/ignore-store.js'
import { effectiveOpaqueTags, regexOf, splitList, tieredBuiltinWords } from '../lists/lists.js'
import { adoptionEntry, findTics } from './tic.js'
import { ensureTicListsOf, ticListsOf } from './ui-helpers.js'

/** @typedef {{ busy: boolean, refreshTimer: ReturnType<typeof setTimeout> | undefined, refreshSeq: number }} TicUiState */
const WRAPPED_PATTERN = /^\/(.*)\/[a-z]*$/isu

/**
 * @param {RedpenDeps} deps
 * @returns {{ dismissed: string[], adopted: string[] }}
 */
function ticLists(deps) {
  return ticListsOf(deps.context().chatMetadata)
}

/**
 * @param {RedpenDeps} deps
 * @returns {{ dismissed: string[], adopted: string[] }}
 */
function ensureTicLists(deps) {
  const host = deps.context()
  host.chatMetadata ??= {}
  return ensureTicListsOf(host.chatMetadata)
}

/**
 * @param {string} text
 * @param {() => void} onClick
 * @param {boolean} busy
 */
function ticButton(text, onClick, busy) {
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'menu_button'
  button.textContent = text
  button.disabled = busy
  button.addEventListener('click', onClick)
  return button
}

/**
 * @param {boolean} disabled
 * @param {RedpenDeps} deps
 */
function setTicButtonsDisabled(disabled, deps) {
  deps.ticsEl?.querySelectorAll('button').forEach((button) => {
    button.disabled = disabled
  })
}

/**
 * @param {Awaited<ReturnType<typeof findTics>>[number]} row
 * @param {RedpenDeps} deps
 * @param {TicUiState} state
 * @param {(key: string, gone: boolean, messageIndex?: number) => void} editIgnore
 */
function ticRowEl(row, deps, state, editIgnore) {
  const block = document.createElement('div')
  block.className = 'rp-tic-row'
  const phrase = document.createElement('div')
  phrase.textContent = `${row.phrase} (×${row.count} replies)`
  const example = document.createElement('small')
  example.textContent = row.example
  const actions = document.createElement('div')
  actions.className = 'rp-tic-actions'
  actions.append(
    ticButton('Add to list', () => void addTicToList(row, deps, state, editIgnore), state.busy),
    ticButton('Dismiss', () => void dismissTic(row, deps, state, editIgnore), state.busy),
  )
  block.append(phrase, example, actions)
  return block
}

/**
 * @param {number} count
 * @param {RedpenDeps} deps
 * @param {TicUiState} state
 * @param {(key: string, gone: boolean, messageIndex?: number) => void} editIgnore
 */
function ticFooterEl(count, deps, state, editIgnore) {
  const footer = document.createElement('div')
  footer.className = 'rp-tic-footer'
  const label = document.createElement('small')
  label.textContent = `Hidden in this chat (${count})`
  footer.append(
    label,
    ticButton('Clear', () => void clearTics(deps, state, editIgnore), state.busy),
  )
  return footer
}

/**
 * @param {Awaited<ReturnType<typeof findTics>>} rows
 * @param {RedpenDeps} deps
 * @param {TicUiState} state
 * @param {(key: string, gone: boolean, messageIndex?: number) => void} editIgnore
 */
function renderTics(rows, deps, state, editIgnore) {
  if (!deps.ticsEl) return
  const lists = ticLists(deps)
  const stored = lists.dismissed.length + lists.adopted.length
  deps.ticsEl.textContent = ''
  if (rows.length === 0 && stored === 0) {
    deps.ticsEl.hidden = true
    return
  }
  deps.ticsEl.hidden = false
  if (rows.length > 0) {
    const heading = document.createElement('div')
    heading.className = 'rp-tic-heading'
    const title = document.createElement('b')
    title.textContent = 'Repeated phrases'
    heading.append(title)
    deps.ticsEl.append(heading)
    for (const row of rows) deps.ticsEl.append(ticRowEl(row, deps, state, editIgnore))
  }
  if (stored > 0) deps.ticsEl.append(ticFooterEl(stored, deps, state, editIgnore))
}

/** @param {RedpenDeps} deps */
function renderTicFailure(deps) {
  if (!deps.ticsEl) return
  const line = document.createElement('div')
  line.textContent = 'Repeated phrases unavailable right now.'
  deps.ticsEl.textContent = ''
  deps.ticsEl.append(line)
  deps.ticsEl.hidden = false
}

/**
 * @param {string} key
 * @param {RedpenDeps} deps
 * @param {TicUiState} state
 * @param {(key: string, gone: boolean, messageIndex?: number) => void} editIgnore
 * @returns {HTMLDivElement}
 */
function ignoreRowEl(key, deps, state, editIgnore) {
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
    renderIgnoreRows(deps, state, editIgnore)
    void refreshTics(deps, state, editIgnore)
  })
  row.append(label, remove)
  return row
}

/**
 * Render ignore rows from effective keys. Callers sync first and rendering never persists, so read the keys sync just set.
 * @param {RedpenDeps} deps
 * @param {TicUiState} state
 * @param {(key: string, gone: boolean, messageIndex?: number) => void} editIgnore
 */
function renderIgnoreRows(deps, state, editIgnore) {
  if (!deps.ignoreRowsEl || !deps.ignoreCountEl) return
  const keys = [...(deps.settings().ignoredKeys ?? [])].sort()
  deps.ignoreCountEl.textContent = String(keys.length)
  deps.ignoreRowsEl.textContent = ''
  deps.ignoreRowsEl.hidden = keys.length === 0
  for (const key of keys) deps.ignoreRowsEl.append(ignoreRowEl(key, deps, state, editIgnore))
}

/**
 * Store a wrapped pattern only when it compiles. Reject a wrapped entry that fails with feedback instead of storing it as a literal word.
 * @param {RedpenDeps} deps
 * @param {TicUiState} state
 * @param {(key: string, gone: boolean, messageIndex?: number) => void} editIgnore
 */
function addIgnoreFromInput(deps, state, editIgnore) {
  if (!deps.ignoreInputEl) return
  const typed = deps.ignoreInputEl.value.trim()
  if (!typed) return
  const pattern = regexOf(typed)
  if (!pattern && WRAPPED_PATTERN.test(typed)) {
    deps.errorToast(`Redpen: invalid pattern ${typed} — check the regex and try again.`)
    return
  }
  if (!pattern && tokenizeWords(typed).length === 0) {
    deps.errorToast('Redpen: enter a word, phrase, or wrapped regex pattern.')
    return
  }
  editIgnore(pattern ? patternKey(typed) : wordKey(typed), false)
  deps.ignoreInputEl.value = ''
  renderIgnoreRows(deps, state, editIgnore)
  void refreshTics(deps, state, editIgnore)
}

/**
 * Debounce tics refresh for textarea settings. Each keystroke would otherwise reparse replies under new opaque tags and recompile listed matchers.
 * Discrete toggles refresh immediately instead.
 * @param {RedpenDeps} deps
 * @param {TicUiState} state
 * @param {(key: string, gone: boolean, messageIndex?: number) => void} editIgnore
 */
function scheduleTicRefresh(deps, state, editIgnore) {
  clearTimeout(state.refreshTimer)
  state.refreshTimer = setTimeout(() => {
    state.refreshTimer = undefined
    void refreshTics(deps, state, editIgnore)
  }, 300)
}

/**
 * List only first hit builtins as listed. Repeat gated entries must not suppress suggestions for phrases scorch has not cut.
 * @param {RedpenDeps} deps
 * @param {TicUiState} state
 * @param {(key: string, gone: boolean, messageIndex?: number) => void} editIgnore
 */
async function refreshTics(deps, state, editIgnore) {
  const epoch = deps.chatEpoch
  const seq = ++state.refreshSeq
  let enabled = false
  try {
    if (!deps.ticsEl) return
    const options = deps.settings()
    enabled = Boolean(options.enabled)
    if (!options.enabled) {
      deps.ticsEl.textContent = ''
      deps.ticsEl.hidden = true
      return
    }
    const panel = deps.ticsEl.closest('.rp-tab-panel')
    if (!panel?.checkVisibility()) return
    const lists = ticLists(deps)
    /** @type {Awaited<ReturnType<typeof findTics>>} */
    let rows
    try {
      rows = await findTics(deps.context().chat, {
        opaqueTags: effectiveOpaqueTags(options),
        dismissed: lists.dismissed,
        adopted: lists.adopted,
        ignoredKeys: options.ignoredKeys,
        listed: [
          ...tieredBuiltinWords(options).first.map(({ entry }) => entry),
          ...splitList(options.customWords),
        ],
      })
    } catch (error) {
      deps.reportError(error, 'Redpen could not look for repeated phrases:')
      if (epoch === deps.chatEpoch && seq === state.refreshSeq && options.enabled)
        renderTicFailure(deps)
      return
    }
    if (epoch !== deps.chatEpoch || seq !== state.refreshSeq || !options.enabled) return
    renderTics(rows, deps, state, editIgnore)
  } catch (error) {
    deps.reportError(
      error,
      'Redpen could not look for repeated phrases:',
      'Redpen could not look for repeated phrases.',
    )
    if (epoch === deps.chatEpoch && seq === state.refreshSeq && enabled) renderTicFailure(deps)
  }
}

/**
 * One save-and-refresh cycle for a tic list mutation, with one failure report.
 * @param {string} message
 * @param {string} toastText
 * @param {() => void | Promise<void>} action
 * @param {RedpenDeps} deps
 * @param {TicUiState} state
 * @param {(key: string, gone: boolean, messageIndex?: number) => void} editIgnore
 * @returns {Promise<void>}
 */
async function ticAction(message, toastText, action, deps, state, editIgnore) {
  if (state.busy) return
  state.busy = true
  setTicButtonsDisabled(true, deps)
  try {
    await action()
    await deps.trySave()
    await refreshTics(deps, state, editIgnore)
  } catch (error) {
    deps.reportError(error, message, toastText)
    await refreshTics(deps, state, editIgnore)
  } finally {
    state.busy = false
    setTicButtonsDisabled(false, deps)
  }
}

/**
 * @param {Awaited<ReturnType<typeof findTics>>[number]} row
 * @param {RedpenDeps} deps
 * @param {TicUiState} state
 * @param {(key: string, gone: boolean, messageIndex?: number) => void} editIgnore
 */
async function addTicToList(row, deps, state, editIgnore) {
  await ticAction(
    'Redpen could not add the repeated phrase to its list:',
    'Redpen could not add the repeated phrase.',
    () => {
      const options = deps.settings()
      const listed = splitList(options.customWords)
      const entry = adoptionEntry(row.surfaceForms)
      const already = listed.some((item) => item.toLowerCase() === entry.toLowerCase())
      if (!already) {
        const next = [...listed, entry].join('\n')
        options.customWords = next
        if (deps.wordsEl) deps.wordsEl.value = next
        deps.context().saveSettingsDebounced()
      }
      const stored = ensureTicLists(deps)
      if (!stored.adopted.includes(row.key)) stored.adopted.push(row.key)
    },
    deps,
    state,
    editIgnore,
  )
}

/**
 * @param {Awaited<ReturnType<typeof findTics>>[number]} row
 * @param {RedpenDeps} deps
 * @param {TicUiState} state
 * @param {(key: string, gone: boolean, messageIndex?: number) => void} editIgnore
 */
async function dismissTic(row, deps, state, editIgnore) {
  await ticAction(
    'Redpen could not dismiss the repeated phrase:',
    'Redpen could not dismiss the repeated phrase.',
    () => {
      const stored = ensureTicLists(deps)
      if (!stored.dismissed.includes(row.key)) stored.dismissed.push(row.key)
    },
    deps,
    state,
    editIgnore,
  )
}

/**
 * @param {RedpenDeps} deps
 * @param {TicUiState} state
 * @param {(key: string, gone: boolean, messageIndex?: number) => void} editIgnore
 */
async function clearTics(deps, state, editIgnore) {
  await ticAction(
    'Redpen could not clear the dismissed phrases:',
    'Redpen could not clear the dismissed phrases.',
    () => {
      const stored = ensureTicLists(deps)
      stored.dismissed.length = 0
      stored.adopted.length = 0
    },
    deps,
    state,
    editIgnore,
  )
}

/**
 * Create the tic UI for one host wiring.
 * @param {RedpenDeps} deps
 * @param {(key: string, gone: boolean, messageIndex?: number) => void} editIgnore
 */
function createTicUi(deps, editIgnore) {
  const state = { busy: false, refreshTimer: undefined, refreshSeq: 0 }
  return {
    addIgnoreFromInput: () => addIgnoreFromInput(deps, state, editIgnore),
    refreshTics: () => refreshTics(deps, state, editIgnore),
    renderIgnoreRows: () => renderIgnoreRows(deps, state, editIgnore),
    scheduleTicRefresh: () => scheduleTicRefresh(deps, state, editIgnore),
  }
}

export { createTicUi }
