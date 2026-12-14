// @ts-strict
// Message pipeline: per-message hooks, popups, batch run, revert, and debug export.
// Host access and shared state arrive through the deps object the host entry owns.

/** @typedef {import('../core/types.js').RedpenDeps} RedpenDeps */

import { buildDebugExport, exportableCutCounts } from './debug-export.js'
import { buildMissedExport } from './missed-export.js'
import { builtinListSections } from '../lists/lists.js'
import {
  eligible,
  processAll,
  processMessage,
  replyContext,
  recordsOf,
  restoreMessage,
  restorableCounts,
  revertAll,
  stateOf,
  swipeIndex,
} from './history.js'
import { cutsBody, escapeHtml } from './ui-helpers.js'

/**
 * Use a native button, not a div, so keyboard focus and Enter and Space come free and fire the same delegated click.
 * @param {string} mesid
 * @param {RedpenDeps} deps
 */
function sweepOne(mesid, deps) {
  const block = document.querySelector(`#chat .mes[mesid="${mesid}"]`)
  if (!block) return
  const host = block.querySelector('.extraMesButtons')
  if (!host) return
  const message = deps.context().chat[Number(mesid)]
  const count = message ? stateOf(message).cutCount : 0
  const existing = host.querySelector('.redpen_cuts')
  if (!count) {
    existing?.remove()
    return
  }
  const title = `Redpen cuts (${count})`
  if (existing) {
    existing.setAttribute('title', title)
    existing.setAttribute('aria-label', title)
    return
  }
  const item = document.createElement('button')
  item.type = 'button'
  item.className = 'mes_button fa-solid fa-pen-nib redpen_cuts'
  item.title = title
  item.setAttribute('aria-label', title)
  host.append(item)
}

/**
 * @param {string | number | null | undefined} id
 * @param {RedpenDeps} deps
 */
function sweep(id, deps) {
  if (id !== undefined && id !== null && id !== '') {
    sweepOne(String(id), deps)
    return
  }
  for (const block of document.querySelectorAll('#chat .mes')) {
    const mesid = block.getAttribute('mesid')
    if (mesid !== null) sweepOne(mesid, deps)
  }
}

/**
 * Shared tail for chat changing flows: re-render changed blocks, report, save, then refresh cut buttons, restore count, and tic list.
 * Keep only caller differences here. `save: false` marks a chat change abort where nothing saved and the status already carries that suffix.
 * @param {{ render?: () => void, status?: string, save?: boolean, sweepId?: string | number }} tail
 * @param {RedpenDeps} deps
 * @param {() => Promise<void>} refreshTics
 */
async function finalize({ render, status, save = true, sweepId }, deps, refreshTics) {
  render?.()
  if (status !== undefined) deps.setStatus(status)
  if (save) await deps.trySave()
  sweep(sweepId, deps)
  deps.refreshCounts()
  void refreshTics()
}

/**
 * If the chat changes during loading or scoring, never render or save the old message into the new chat. A deleted or replaced slot in the same chat also blocks both.
 * A clean pass leaves text byte identical, so skip re-render to avoid flicker. The save still persists the clean record.
 * @param {number} id
 * @param {string} type
 * @param {RedpenDeps} deps
 * @param {() => Promise<void>} refreshTics
 */
async function onMessage(id, type, deps, refreshTics) {
  const epoch = deps.chatEpoch
  const options = deps.settings()
  if (!options.enabled || type === 'first_message') return
  const { chat } = deps.context()
  const message = chat[id]
  if (!message || message.is_user || message.is_system || !message.mes) return
  const context = replyContext(chat, id, options)

  try {
    const before = message.mes
    const status = await processMessage(
      message,
      await deps.loadedScorer(),
      context.options,
      id,
      type,
      context.priors,
    )
    if (epoch !== deps.chatEpoch) return
    if (deps.context().chat[id] !== message) return
    if (status === 'failed') {
      deps.errorToast('Redpen could not cut this reply. It was left unchanged.')
      return
    }
    if (status !== 'cut' && status !== 'clean') return
    await finalize(
      {
        render: message.mes === before ? undefined : () => deps.renderMessage(id, message),
        sweepId: id,
      },
      deps,
      refreshTics,
    )
  } catch (error) {
    if (epoch !== deps.chatEpoch) return
    if (deps.context().chat[id] !== message) return
    deps.reportError(
      error,
      'Redpen left the message untouched:',
      'Redpen could not cut this reply. It was left unchanged.',
    )
  }
}

/**
 * Popup body for a message's cuts; shared by the initial open and the
 * refresh after an ignore edit re-cuts the message.
 * @param {number} id
 * @param {{ original: string, spans: import('../core/types.js').Range[], cuts?: import('../core/types.js').Cut[] } | null} record
 * @param {number} cutCount
 * @param {Iterable<string>} [ignoredKeys]
 * @returns {string}
 */
function cutsPopupBody(id, record, cutCount, ignoredKeys = []) {
  if (!record || cutCount === 0)
    return '<h3>Redpen cuts</h3><p class="redpen-cuts-none">No cuts remain on this message.</p>'
  return (
    `<h3>Redpen cut ${cutCount} from this message</h3>` +
    '<small class="rp-hint" data-redpen-cuts-status hidden></small>' +
    `<div class="redpen-cuts-text">${cutsBody(record, ignoredKeys, id)}</div>`
  )
}

/**
 * @param {number} id
 * @param {{ original: string, spans: import('../core/types.js').Range[], cuts?: import('../core/types.js').Cut[] } | null} record
 * @param {number} cutCount
 * @param {Iterable<string>} [ignoredKeys]
 * @returns {string}
 */
function cutsPopupHtml(id, record, cutCount, ignoredKeys = []) {
  return `<div data-redpen-cuts-popup="${id}">${cutsPopupBody(id, record, cutCount, ignoredKeys)}</div>`
}

/**
 * Re-render an open cuts popup from the message's current record.
 * @param {ReturnType<RedpenDeps['context']>} context
 * @param {Iterable<string>} [ignoredKeys]
 * @param {boolean} [updating]
 */
function refreshCutsPopup(context, ignoredKeys = [], updating = false) {
  const root = document.querySelector('[data-redpen-cuts-popup]')
  if (!(root instanceof HTMLElement)) return
  const id = Number(root.dataset.redpenCutsPopup)
  if (!Number.isInteger(id) || id < 0) return
  const message = context.chat[id]
  if (!message) return
  const { record, cutCount } = stateOf(message)
  root.innerHTML = cutsPopupBody(id, record, cutCount, ignoredKeys)
  const status = root.querySelector('[data-redpen-cuts-status]')
  if (updating && status instanceof HTMLElement) {
    status.textContent = 'Updating cuts…'
    status.hidden = false
  }
}

/**
 * A swipe swaps text and swipe id on the same object, so a reference check alone cannot tell the popup target from the new swipe.
 * The slot may change while the popup stays open, and the epoch cannot catch a same chat swap. Never restore into the swipe now at this id.
 * @param {number} id
 * @param {RedpenDeps} deps
 * @param {() => Promise<void>} refreshTics
 */
async function openCuts(id, deps, refreshTics) {
  const epoch = deps.chatEpoch
  const { chat, callGenericPopup, POPUP_TYPE, POPUP_RESULT } = deps.context()
  const message = chat[id]
  if (!message) return
  const swipeAtOpen = swipeIndex(message)
  const { record, cutCount } = stateOf(message)
  if (!record || cutCount === 0) return
  // True while the popup target message and swipe stay unchanged.
  const stillOpenTarget = () => {
    const now = deps.context().chat[id]
    return now === message && swipeIndex(now) === swipeAtOpen
  }
  const html = cutsPopupHtml(id, record, cutCount, deps.settings().ignoredKeys ?? [])
  const result = await callGenericPopup(html, POPUP_TYPE.TEXT, '', {
    wide: true,
    large: true,
    allowVerticalScrolling: true,
    okButton: 'Close',
    customButtons: [{ text: 'Restore original', result: POPUP_RESULT.CUSTOM1 }],
  })
  if (result !== POPUP_RESULT.CUSTOM1 || epoch !== deps.chatEpoch) return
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
    if (confirm !== POPUP_RESULT.AFFIRMATIVE || epoch !== deps.chatEpoch) return
    if (!stillOpenTarget()) return
    target = deps.context().chat[id]
    restored = restoreMessage(target, true)
  }
  if (restored === 'none' || epoch !== deps.chatEpoch) return
  await finalize(
    {
      render: () => deps.renderMessage(id, target),
      sweepId: id,
    },
    deps,
    refreshTics,
  )
}

/**
 * One section per pack so headings make the long list scannable and find in page still searches the body.
 * No filter input follows because the generic popup offers no lifecycle hook to wire one reliably.
 * @param {RedpenDeps} deps
 */
async function openBuiltinList(deps) {
  const { callGenericPopup, POPUP_TYPE } = deps.context()
  const html = builtinListSections()
    .map(
      ({ title, lines }) =>
        `<section class="redpen-cuts-section"><h4 class="redpen-cuts-heading">${escapeHtml(title)}</h4>` +
        `<div class="redpen-cuts-text">${escapeHtml(lines.join('\n'))}</div></section>`,
    )
    .join('')
  await callGenericPopup(html, POPUP_TYPE.TEXT, '', {
    wide: true,
    large: true,
    allowVerticalScrolling: true,
    okButton: 'Close',
  })
}

/**
 * The host splices the live chat array on chat load, so hold a snapshot of message references for the run.
 * Yield one macrotask per message so scrolling stays smooth and the Cancel click handler runs during the batch.
 * @param {RedpenDeps} deps
 * @param {() => Promise<void>} refreshTics
 */
async function runBatch(deps, refreshTics) {
  if (deps.batchRunning || deps.revertRunning || deps.missedRunning) return
  deps.batchRunning = true
  deps.batchCancelled = false
  deps.chatChanged = false
  const label = deps.processButton?.textContent
  if (deps.processButton) deps.processButton.textContent = 'Cancel'
  if (deps.exportButton) deps.exportButton.disabled = true
  if (deps.missedButton) deps.missedButton.disabled = true
  if (deps.restoreButton) deps.restoreButton.disabled = true
  try {
    let score
    try {
      score = await deps.loadedScorer()
    } catch (error) {
      deps.reportError(
        error,
        'Redpen could not load the model:',
        'Redpen could not load the model. The chat was not changed.',
      )
      deps.setStatus('Model failed to load. Nothing was cut.')
      return
    }
    if (deps.chatChanged) {
      deps.setStatus('Nothing saved (chat changed)')
      return
    }
    const snapshot = [...deps.context().chat]
    const beforeTexts = snapshot.map((message) => message.mes)
    const counts = await processAll(snapshot, score, deps.settings(), {
      cancelled: () => deps.batchCancelled || deps.chatChanged,
      onProgress: async (done, total) => {
        deps.setStatus(`Cutting slop… ${done} of ${total}`)
        await new Promise((wake) => setTimeout(wake, 0))
      },
    })
    if (counts.error) {
      deps.reportError(
        counts.error,
        'Redpen stopped the batch:',
        deps.chatChanged
          ? 'Redpen stopped. Nothing was saved (chat changed); remaining replies were left unchanged.'
          : 'Redpen stopped. Cuts made so far were saved; remaining replies were left unchanged.',
      )
    }
    const attempted = counts.cut + counts.clean + counts.failed + counts.recorded
    let text =
      `Cut ${counts.cut} · Clean ${counts.clean} · Failed ${counts.failed}` +
      ` · Already processed ${counts.recorded}`
    if (counts.stopped) text += ` · Stopped at ${attempted} of ${counts.total}`
    await finalize(
      {
        render: () => {
          if (deps.chatChanged) return
          for (let index = 0; index < snapshot.length; index++) {
            const message = snapshot[index]
            if (message.mes === beforeTexts[index]) continue
            deps.renderMessage(index, message)
          }
        },
        status: deps.chatChanged ? `${text} · Nothing saved (chat changed)` : text,
        save: !deps.chatChanged,
      },
      deps,
      refreshTics,
    )
  } finally {
    deps.batchRunning = false
    if (deps.processButton) deps.processButton.textContent = label ?? 'Cut whole chat'
    if (deps.exportButton) deps.exportButton.disabled = false
    if (deps.missedButton) deps.missedButton.disabled = false
    deps.refreshCounts()
  }
}

/**
 * @param {'debug' | 'missed'} kind
 * @param {string} markdown
 */
function downloadReport(kind, markdown) {
  const exportedAt = new Date().toISOString()
  const stamp = `${exportedAt.slice(0, 10).replaceAll('-', '')}-${exportedAt.slice(11, 19).replaceAll(':', '')}`
  const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `redpen-${kind}-${stamp}.md`
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

/** @param {RedpenDeps} deps */
async function exportMissed(deps) {
  if (deps.batchRunning || deps.revertRunning || deps.missedRunning) return
  const { chat } = deps.context()
  if (!chat.some(eligible)) {
    deps.setStatus('No replies to review yet.')
    return
  }
  const epoch = deps.chatEpoch
  const { length } = chat
  // The host can replace the chat in place while the model loads.
  const changed = () => epoch !== deps.chatEpoch || chat.length !== length
  deps.missedRunning = true
  if (deps.missedButton) deps.missedButton.disabled = true
  if (deps.processButton) deps.processButton.disabled = true
  if (deps.restoreButton) deps.restoreButton.disabled = true
  try {
    const score = await deps.loadedScorer()
    const markdown = changed()
      ? null
      : await buildMissedExport({
          chat,
          score,
          settings: { ...deps.settings() },
          chatMetadata: deps.context().chatMetadata,
          changed,
          progress: async (done, total) => {
            deps.setStatus(`Reviewing replies… ${done} of ${total}`)
            await new Promise((wake) => setTimeout(wake, 0))
          },
        })
    if (!markdown || changed()) {
      deps.setStatus('Nothing exported (chat changed).')
      return
    }
    downloadReport('missed', markdown)
    deps.setStatus('Exported missed slop report. Chat unchanged.')
  } catch (error) {
    deps.setStatus('Missed slop report failed. Chat unchanged.')
    deps.reportError(
      error,
      'Redpen could not export missed slop:',
      'Redpen could not export missed slop.',
    )
  } finally {
    deps.missedRunning = false
    if (deps.missedButton) deps.missedButton.disabled = false
    if (deps.processButton) deps.processButton.disabled = false
    deps.refreshCounts()
  }
}

/** @param {RedpenDeps} deps */
function exportDebug(deps) {
  try {
    const { chat } = deps.context()
    const items = recordsOf(chat)
    const totals = exportableCutCounts(items)
    if (totals.cuts === 0) {
      deps.setStatus(
        items.some((item) => item.cutCount > 0)
          ? 'Existing cuts predate debug spans; re-cut to export.'
          : 'No exportable cuts yet.',
      )
      return
    }
    const markdown = buildDebugExport({
      items,
      settings: deps.settings(),
      messages: items.length,
    })
    downloadReport('debug', markdown)
    deps.setStatus(
      `Exported debug report: ${totals.cuts} cuts from ${totals.cutMessages} messages.`,
    )
  } catch (error) {
    deps.reportError(
      error,
      'Redpen could not export the debug report:',
      'Redpen could not export the debug report.',
    )
  }
}

/**
 * @param {RedpenDeps} deps
 * @param {() => Promise<void>} refreshTics
 */
async function runRevertAll(deps, refreshTics) {
  if (deps.batchRunning || deps.revertRunning || deps.missedRunning) return
  deps.revertRunning = true
  if (deps.missedButton) deps.missedButton.disabled = true
  try {
    const epoch = deps.chatEpoch
    const { callGenericPopup, POPUP_TYPE, POPUP_RESULT } = deps.context()
    const before = restorableCounts(deps.context().chat)
    if (!before.restorable) {
      deps.refreshCounts()
      return
    }
    let text = `Restore ${before.restorable} messages to pre-Redpen text?`
    if (before.diverged > 0) text += ` ${before.diverged} changed message(s) will be skipped.`
    const result = await callGenericPopup(text, POPUP_TYPE.CONFIRM, '', {
      okButton: 'Restore all',
      cancelButton: 'Cancel',
    })
    if (result !== POPUP_RESULT.AFFIRMATIVE || epoch !== deps.chatEpoch) return
    const { chat } = deps.context()
    const restoredIds = []
    const counts = revertAll(chat, (index) => restoredIds.push(index))
    const status =
      `Restored ${counts.restored} · Skipped changed ${counts.skippedChanged}` +
      ` · Cleared clean ${counts.clearedClean}`
    await finalize(
      {
        render: () => {
          for (const id of restoredIds) deps.renderMessage(id, chat[id])
        },
        status,
      },
      deps,
      refreshTics,
    )
  } finally {
    deps.revertRunning = false
    if (deps.missedButton) deps.missedButton.disabled = false
  }
}

/**
 * Create the message pipeline for one host wiring.
 * @param {RedpenDeps} deps
 * @param {() => Promise<void>} refreshTics
 */
function createMessagePipeline(deps, refreshTics) {
  return {
    exportDebug: () => exportDebug(deps),
    exportMissed: () => exportMissed(deps),
    finalize: (tail) => finalize(tail, deps, refreshTics),
    onMessage: (id, type) => onMessage(id, type, deps, refreshTics),
    openBuiltinList: () => openBuiltinList(deps),
    openCuts: (id) => openCuts(id, deps, refreshTics),
    refreshCutsPopup,
    runBatch: () => runBatch(deps, refreshTics),
    runRevertAll: () => runRevertAll(deps, refreshTics),
    sweep: (id) => sweep(id, deps),
  }
}

export { createMessagePipeline, refreshCutsPopup }
