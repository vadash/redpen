// @ts-strict
// Repeated-phrase and ignore-list UI. Host access arrives through deps.
// The busy flag, refresh timer, and refresh sequence live in the factory state.

/** @typedef {import('../core/types.js').RedpenDeps} RedpenDeps */

import { patternKey, tokenizeWords, wordKey } from '../core/ignore-store.js'
import { regexOf, splitList } from '../lists/lists.js'
import { adoptionEntry, chatTics } from './tic.js'
import { ensureTicListsOf, ticListsOf } from './ui-helpers.js'

/** @typedef {{ busy: boolean, refreshTimer: ReturnType<typeof setTimeout> | undefined, refreshSeq: number, rows: Awaited<ReturnType<typeof chatTics>>, phraseShown: number, wordShown: number, wordsOpen: boolean, wordsEl: HTMLDetailsElement | null, banSimilar?: (text: string) => Promise<boolean> }} TicUiState */
const WRAPPED_PATTERN = /^\/(.*)\/[a-z]*$/isu
const ROW_PAGE = 5
const SCOPE_HINT = 'Add saves to every chat. Dismiss hides only here.'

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
 * A repeated word has one normalized key token. Phrase keys join their tokens with spaces.
 * @param {Awaited<ReturnType<typeof chatTics>>[number]} row
 * @returns {boolean}
 */
function isWordRow(row) {
  return !row.key.includes(' ')
}

/**
 * Merge detector spans that overlap so each character carries one mark.
 * @param {ReadonlyArray<{ start: number, end: number }>} matches
 * @returns {{ start: number, end: number }[]}
 */
function mergedSpans(matches) {
  const sorted = [...matches].sort((a, b) => a.start - b.start || a.end - b.end)
  /** @type {{ start: number, end: number }[]} */
  const merged = []
  for (const match of sorted) {
    const last = merged.at(-1)
    if (last && match.start <= last.end) last.end = Math.max(last.end, match.end)
    else merged.push({ start: match.start, end: match.end })
  }
  return merged
}

/**
 * Append one sentence with every detector span wrapped in a mark.
 * @param {HTMLElement} parent
 * @param {string} text
 * @param {ReadonlyArray<{ start: number, end: number }>} matches
 */
function appendMarked(parent, text, matches) {
  let at = 0
  for (const match of mergedSpans(matches)) {
    if (match.start > at) parent.append(document.createTextNode(text.slice(at, match.start)))
    const mark = document.createElement('mark')
    mark.className = 'rp-tic-hit'
    mark.textContent = text.slice(match.start, match.end)
    parent.append(mark)
    at = match.end
  }
  if (at < text.length) parent.append(document.createTextNode(text.slice(at)))
}

/**
 * Context grouped by reply, oldest first, with every matching sentence in full and every detector span marked.
 * @param {Awaited<ReturnType<typeof chatTics>>[number]} row
 * @returns {HTMLDivElement}
 */
function ticContextEl(row) {
  const context = /** @type {HTMLDivElement} */ (document.createElement('div'))
  context.className = 'rp-tic-context'
  context.hidden = true
  for (const reply of row.context) {
    const group = document.createElement('div')
    group.className = 'rp-tic-context-reply'
    const label = document.createElement('small')
    label.className = 'rp-tic-context-label'
    label.textContent = `Message ${reply.messageIndex + 1}`
    group.append(label)
    for (const sentence of reply.sentences) {
      const line = document.createElement('p')
      line.className = 'rp-tic-context-sentence'
      appendMarked(line, sentence.text, sentence.matches)
      group.append(line)
    }
    context.append(group)
  }
  return context
}

/**
 * @param {Awaited<ReturnType<typeof chatTics>>[number]} row
 * @param {RedpenDeps} deps
 * @param {TicUiState} state
 * @param {(key: string, gone: boolean, messageIndex?: number) => void} editIgnore
 */
function ticRowEl(row, deps, state, editIgnore) {
  const block = document.createElement('div')
  block.className = 'rp-tic-row'
  const main = document.createElement('div')
  main.className = 'rp-tic-main'
  const copy = document.createElement('div')
  copy.className = 'rp-tic-copy'
  const phrase = document.createElement('span')
  phrase.className = 'rp-tic-phrase'
  phrase.textContent = row.phrase
  const meta = document.createElement('small')
  meta.className = 'rp-tic-meta'
  meta.textContent = `${row.count} ${row.count === 1 ? 'reply' : 'replies'}`
  copy.append(phrase, meta)
  const context = ticContextEl(row)
  const toggle = ticButton(
    'Context',
    () => {
      const expanded = toggle.getAttribute('aria-expanded') === 'true'
      toggle.setAttribute('aria-expanded', String(!expanded))
      toggle.setAttribute('aria-label', `${expanded ? 'Show' : 'Hide'} context for ${row.phrase}`)
      toggle.textContent = expanded ? 'Context' : 'Hide'
      context.hidden = expanded
    },
    state.busy,
  )
  toggle.classList.add('rp-tic-toggle')
  toggle.setAttribute('aria-expanded', 'false')
  toggle.setAttribute('aria-label', `Show context for ${row.phrase}`)
  main.append(copy, toggle)
  const add = ticButton('Add', () => void addTicToList(row, deps, state, editIgnore), state.busy)
  add.setAttribute('aria-label', `Add ${row.phrase} to the global list`)
  const dismiss = ticButton(
    'Dismiss',
    () => void dismissTic(row, deps, state, editIgnore),
    state.busy,
  )
  dismiss.setAttribute('aria-label', `Dismiss ${row.phrase} in this chat`)
  const actions = document.createElement('div')
  actions.className = 'rp-tic-actions'
  actions.append(add)
  if (state.banSimilar) {
    const sample = row.context[0]?.sentences[0]?.text || row.phrase
    const ban = ticButton('Ban similar', () => void banTicSimilar(sample, deps, state), state.busy)
    ban.setAttribute('aria-label', `Ban vibes similar to ${row.phrase}`)
    actions.append(ban)
  }
  actions.append(dismiss)
  block.append(main, context, actions)
  return block
}

/**
 * Rows up to the current page, then a control that raises the page before rendering again.
 * @param {Awaited<ReturnType<typeof chatTics>>} rows
 * @param {number} shown
 * @param {() => void} onMore
 * @param {RedpenDeps} deps
 * @param {TicUiState} state
 * @param {(key: string, gone: boolean, messageIndex?: number) => void} editIgnore
 * @returns {HTMLDivElement}
 */
function pagedRowsEl(rows, shown, onMore, deps, state, editIgnore) {
  const box = /** @type {HTMLDivElement} */ (document.createElement('div'))
  box.className = 'rp-tic-rows'
  for (const row of rows.slice(0, shown)) box.append(ticRowEl(row, deps, state, editIgnore))
  if (shown < rows.length) {
    const remaining = rows.length - shown
    box.append(ticButton(`Show ${Math.min(ROW_PAGE, remaining)} more`, onMore, state.busy))
  }
  return box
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
 * Read the words disclosure before replacing it so paging and action refreshes keep the user's choice.
 * @param {Awaited<ReturnType<typeof chatTics>>} rows
 * @param {RedpenDeps} deps
 * @param {TicUiState} state
 * @param {(key: string, gone: boolean, messageIndex?: number) => void} editIgnore
 */
function renderTics(rows, deps, state, editIgnore) {
  if (!deps.ticsEl) return
  if (state.wordsEl) state.wordsOpen = state.wordsEl.open
  state.wordsEl = null
  state.rows = rows
  const lists = ticLists(deps)
  const stored = lists.dismissed.length + lists.adopted.length
  deps.ticsEl.textContent = ''
  if (rows.length === 0 && stored === 0) {
    deps.ticsEl.hidden = true
    return
  }
  deps.ticsEl.hidden = false
  const phraseRows = rows.filter((row) => !isWordRow(row))
  const wordRows = rows.filter(isWordRow)
  if (rows.length > 0) {
    const scope = document.createElement('small')
    scope.className = 'rp-tic-scope'
    scope.textContent = SCOPE_HINT
    deps.ticsEl.append(scope)
  }
  if (phraseRows.length > 0) {
    const group = document.createElement('section')
    group.className = 'rp-tic-group'
    group.setAttribute('aria-label', 'Repeated phrases')
    const heading = document.createElement('div')
    heading.className = 'rp-tic-heading'
    const title = document.createElement('b')
    title.textContent = 'Repeated phrases'
    heading.append(title)
    group.append(heading)
    group.append(
      pagedRowsEl(
        phraseRows,
        state.phraseShown,
        () => {
          state.phraseShown += ROW_PAGE
          renderTics(state.rows, deps, state, editIgnore)
        },
        deps,
        state,
        editIgnore,
      ),
    )
    deps.ticsEl.append(group)
  }
  if (wordRows.length > 0) {
    const details = document.createElement('details')
    details.className = 'rp-tic-words'
    details.open = state.wordsOpen
    const summary = document.createElement('summary')
    summary.textContent = `Repeated words (${wordRows.length})`
    details.append(summary)
    details.append(
      pagedRowsEl(
        wordRows,
        state.wordShown,
        () => {
          state.wordShown += ROW_PAGE
          renderTics(state.rows, deps, state, editIgnore)
        },
        deps,
        state,
        editIgnore,
      ),
    )
    state.wordsEl = details
    deps.ticsEl.append(details)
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
    /** @type {Awaited<ReturnType<typeof chatTics>>} */
    let rows
    try {
      rows = await chatTics(deps.context().chat, options, lists)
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
  const previous = state.rows
  state.busy = true
  setTicButtonsDisabled(true, deps)
  try {
    await action()
    if ((await deps.trySave()) === false) {
      renderTics(previous, deps, state, editIgnore)
      return
    }
    await refreshTics(deps, state, editIgnore)
  } catch (error) {
    deps.reportError(error, message, toastText)
    renderTics(previous, deps, state, editIgnore)
  } finally {
    state.busy = false
    setTicButtonsDisabled(false, deps)
  }
}

/**
 * Guard a repeated-phrase "Ban similar" click with the shared tic busy flag and button disabling.
 * @param {string} sample
 * @param {RedpenDeps} deps
 * @param {TicUiState} state
 */
async function banTicSimilar(sample, deps, state) {
  if (state.busy || !state.banSimilar) return
  state.busy = true
  setTicButtonsDisabled(true, deps)
  try {
    await state.banSimilar(sample)
  } finally {
    state.busy = false
    setTicButtonsDisabled(false, deps)
  }
}

/**
 * @param {Awaited<ReturnType<typeof chatTics>>[number]} row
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
 * @param {Awaited<ReturnType<typeof chatTics>>[number]} row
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
 * @param {(text: string) => Promise<boolean>} [banSimilar]
 */
function createTicUi(deps, editIgnore, banSimilar) {
  /** @type {TicUiState} */
  const state = {
    busy: false,
    refreshTimer: undefined,
    refreshSeq: 0,
    rows: [],
    phraseShown: ROW_PAGE,
    wordShown: ROW_PAGE,
    wordsOpen: false,
    wordsEl: null,
    banSimilar,
  }
  return {
    addIgnoreFromInput: () => addIgnoreFromInput(deps, state, editIgnore),
    refreshTics: () => refreshTics(deps, state, editIgnore),
    renderIgnoreRows: () => renderIgnoreRows(deps, state, editIgnore),
    scheduleTicRefresh: () => scheduleTicRefresh(deps, state, editIgnore),
  }
}

export { createTicUi }
