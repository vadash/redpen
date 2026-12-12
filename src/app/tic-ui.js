// @ts-strict
// Repeated-phrase (tic) list and ignore-list UI. Host access and shared
// state arrive through the deps object the host entry owns; the busy flag,
// refresh timer, and refresh sequence are private to this module.

/** @typedef {import('../core/types.js').RedpenDeps} RedpenDeps */

import { patternKey, wordKey } from '../core/ignore-store.js'
import { effectiveOpaqueTags, regexOf, splitList, tieredBuiltinWords } from '../lists/lists.js'
import { adoptionEntry, findTics } from './tic.js'
import { ensureTicListsOf, ticListsOf } from './ui-helpers.js'

let ticBusy = false
/** @type {ReturnType<typeof setTimeout> | undefined} */
let ticRefreshTimer
let ticRefreshSeq = 0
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
 */
function ticRowEl(row, deps) {
  const block = document.createElement('div')
  block.className = 'rp-tic-row'
  const phrase = document.createElement('div')
  phrase.textContent = `${row.phrase} (×${row.count} replies)`
  const example = document.createElement('small')
  example.textContent = row.example
  const actions = document.createElement('div')
  actions.className = 'rp-tic-actions'
  actions.append(
    ticButton('Add to list', () => void addTicToList(row, deps)),
    ticButton('Dismiss', () => void dismissTic(row, deps)),
  )
  block.append(phrase, example, actions)
  return block
}

/**
 * @param {number} count
 * @param {RedpenDeps} deps
 */
function ticFooterEl(count, deps) {
  const footer = document.createElement('div')
  footer.className = 'rp-tic-footer'
  const label = document.createElement('small')
  label.textContent = `Hidden in this chat (${count})`
  footer.append(
    label,
    ticButton('Clear', () => void clearTics(deps)),
  )
  return footer
}

/**
 * @param {Awaited<ReturnType<typeof findTics>>} rows
 * @param {RedpenDeps} deps
 */
function renderTics(rows, deps) {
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
    for (const row of rows) deps.ticsEl.append(ticRowEl(row, deps))
  }
  if (stored > 0) deps.ticsEl.append(ticFooterEl(stored, deps))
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
 * @returns {HTMLDivElement}
 */
function ignoreRowEl(key, deps) {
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
    deps.editIgnore(key, true)
    renderIgnoreRows(deps)
  })
  row.append(label, remove)
  return row
}

/** @param {RedpenDeps} deps */
function renderIgnoreRows(deps) {
  if (!deps.ignoreRowsEl || !deps.ignoreCountEl) return
  // Callers sync first (mount, chat change, editIgnore); rendering never
  // persists, so it reads the effective keys sync/editIgnore just set.
  const keys = [...(deps.settings().ignoredKeys ?? [])].sort()
  deps.ignoreCountEl.textContent = String(keys.length)
  deps.ignoreRowsEl.textContent = ''
  deps.ignoreRowsEl.hidden = keys.length === 0
  for (const key of keys) deps.ignoreRowsEl.append(ignoreRowEl(key, deps))
}

/** @param {RedpenDeps} deps */
function addIgnoreFromInput(deps) {
  if (!deps.ignoreInputEl) return
  const typed = deps.ignoreInputEl.value.trim()
  if (!typed) return
  // A `/…/flags` entry is a pattern ignore; anything else is a word or
  // phrase ignore matching the hit surface whatever produced it. A
  // wrapped entry that does not compile is rejected with feedback
  // instead of silently stored as a literal word.
  const pattern = regexOf(typed)
  if (!pattern && WRAPPED_PATTERN.test(typed)) {
    deps.errorToast(`Redpen: invalid pattern ${typed} — check the regex and try again.`)
    return
  }
  deps.editIgnore(pattern ? patternKey(typed) : wordKey(typed), false)
  deps.ignoreInputEl.value = ''
  renderIgnoreRows(deps)
}

/** Debounced tic refresh for textarea settings: every keystroke would
 * otherwise re-parse replies under new opaque tags and recompile the
 * listed matchers. Discrete toggles refresh immediately.
 * @param {RedpenDeps} deps
 */
function scheduleTicRefresh(deps) {
  clearTimeout(ticRefreshTimer)
  ticRefreshTimer = setTimeout(() => {
    ticRefreshTimer = undefined
    void refreshTics(deps)
  }, 300)
}

/** @param {RedpenDeps} deps */
async function refreshTics(deps) {
  const epoch = deps.chatEpoch
  const seq = ++ticRefreshSeq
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
    const lists = ticLists(deps)
    /** @type {Awaited<ReturnType<typeof findTics>>} */
    let rows
    try {
      rows = await findTics(deps.context().chat, {
        opaqueTags: effectiveOpaqueTags(options),
        dismissed: lists.dismissed,
        adopted: lists.adopted,
        // Only first-hit builtins: repeat-gated entries must not suppress
        // suggestions for phrases scorch has not cut.
        listed: [
          ...tieredBuiltinWords(options).first.map(({ entry }) => entry),
          ...splitList(options.customWords),
        ],
      })
    } catch (error) {
      deps.reportError(error, 'Redpen could not look for repeated phrases:')
      if (epoch === deps.chatEpoch && seq === ticRefreshSeq && options.enabled)
        renderTicFailure(deps)
      return
    }
    if (epoch !== deps.chatEpoch || seq !== ticRefreshSeq || !options.enabled) return
    renderTics(rows, deps)
  } catch (error) {
    deps.reportError(
      error,
      'Redpen could not look for repeated phrases:',
      'Redpen could not look for repeated phrases.',
    )
    if (epoch === deps.chatEpoch && seq === ticRefreshSeq && enabled) renderTicFailure(deps)
  }
}

/**
 * One save-and-refresh cycle for a tic list mutation, with one failure report.
 * @param {string} message
 * @param {string} toastText
 * @param {() => void | Promise<void>} action
 * @param {RedpenDeps} deps
 * @returns {Promise<void>}
 */
async function ticAction(message, toastText, action, deps) {
  if (ticBusy) return
  ticBusy = true
  setTicButtonsDisabled(true, deps)
  try {
    await action()
    await deps.trySave()
    await refreshTics(deps)
  } catch (error) {
    deps.reportError(error, message, toastText)
    await refreshTics(deps)
  } finally {
    ticBusy = false
    setTicButtonsDisabled(false, deps)
  }
}

/**
 * @param {Awaited<ReturnType<typeof findTics>>[number]} row
 * @param {RedpenDeps} deps
 */
async function addTicToList(row, deps) {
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
  )
}

/**
 * @param {Awaited<ReturnType<typeof findTics>>[number]} row
 * @param {RedpenDeps} deps
 */
async function dismissTic(row, deps) {
  await ticAction(
    'Redpen could not dismiss the repeated phrase:',
    'Redpen could not dismiss the repeated phrase.',
    () => {
      const stored = ensureTicLists(deps)
      if (!stored.dismissed.includes(row.key)) stored.dismissed.push(row.key)
    },
    deps,
  )
}

/** @param {RedpenDeps} deps */
async function clearTics(deps) {
  await ticAction(
    'Redpen could not clear the dismissed phrases:',
    'Redpen could not clear the dismissed phrases.',
    () => {
      const stored = ensureTicLists(deps)
      stored.dismissed.length = 0
      stored.adopted.length = 0
    },
    deps,
  )
}

export { addIgnoreFromInput, refreshTics, renderIgnoreRows, scheduleTicRefresh }
