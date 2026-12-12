// @ts-strict
// Message cutting pipeline: per-message hooks, popups, batch run, revert,
// and debug export. Host access and shared state arrive through the deps
// object the host entry owns.

/** @typedef {import('../core/types.js').RedpenDeps} RedpenDeps */

import { buildDebugExport, exportableCutCounts } from './debug-export.js'
import { builtinListSections } from '../lists/lists.js'
import {
  processAll,
  processMessage,
  priorTexts,
  recordsOf,
  restoreMessage,
  restorableCounts,
  revertAll,
  stateOf,
  swipeIndex,
} from './history.js'
import { refreshTics } from './tic-ui.js'
import { cutsBody, escapeHtml } from './ui-helpers.js'

/**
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
  // A native button, not a div: keyboard focus plus Enter/Space come free
  // and fire the same delegated click in index.js. Reset/focus styles for
  // the button form live with `.redpen_cuts` in style.css.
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
 * Shared tail for the chat-changing flows: re-render changed blocks, report,
 * save, then refresh the cut buttons, restore count, and tic list. Callers
 * keep only their differences: `save: false` when a chat change aborted the
 * batch (nothing saved, status already carries that suffix).
 * @param {Object} tail
 * @param {() => void} [tail.render]
 * @param {string} [tail.status]
 * @param {boolean} [tail.save]
 * @param {string | number} [tail.sweepId]
 * @param {RedpenDeps} deps
 */
async function finalize({ render, status, save = true, sweepId }, deps) {
  render?.()
  if (status !== undefined) deps.setStatus(status)
  if (save) await deps.trySave()
  sweep(sweepId, deps)
  deps.refreshCounts()
  void refreshTics(deps)
}

/**
 * @param {number} id
 * @param {string} type
 * @param {RedpenDeps} deps
 */
async function onMessage(id, type, deps) {
  const epoch = deps.chatEpoch
  const options = deps.settings()
  if (!options.enabled || type === 'first_message') return
  const { chat } = deps.context()
  const message = chat[id]
  const priors = priorTexts(chat, id)
  if (!message || message.is_user || message.is_system || !message.mes) return

  try {
    const before = message.mes
    const status = await processMessage(
      message,
      await deps.loadedScorer(),
      options,
      id,
      type,
      priors,
    )
    // The chat may have changed while the model loaded or scored; the old
    // message must not be rendered into, or saved over, the new chat.
    if (epoch !== deps.chatEpoch) return
    // Same chat, but the slot may have been deleted or replaced while
    // loading/scoring; never render or save the detached message.
    if (deps.context().chat[id] !== message) return
    if (status === 'failed') {
      deps.errorToast('Redpen could not cut this reply. It was left unchanged.')
      return
    }
    if (status !== 'cut' && status !== 'clean') return
    await finalize(
      {
        // A clean pass leaves `mes` byte-identical (cleanup is seam-local), so
        // re-rendering only flickers; the save still persists the clean record.
        render: message.mes === before ? undefined : () => deps.renderMessage(id, message),
        sweepId: id,
      },
      deps,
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
 * @param {number} id
 * @param {RedpenDeps} deps
 */
async function openCuts(id, deps) {
  const epoch = deps.chatEpoch
  const { chat, callGenericPopup, POPUP_TYPE, POPUP_RESULT } = deps.context()
  const message = chat[id]
  if (!message) return
  const swipeAtOpen = swipeIndex(message)
  const { record, cutCount } = stateOf(message)
  if (!record || cutCount === 0) return
  // A swipe swaps `mes` and `swipe_id` on the same object, so the reference
  // check alone cannot tell the popup's target from the new swipe.
  const stillOpenTarget = () => {
    const now = deps.context().chat[id]
    return now === message && swipeIndex(now) === swipeAtOpen
  }
  const html =
    `<h3>Redpen cut ${cutCount} from this message</h3>` +
    `<div class="redpen-cuts-text">${cutsBody(record, deps.settings().ignoredKeys ?? [], id)}</div>`
  const result = await callGenericPopup(html, POPUP_TYPE.TEXT, '', {
    wide: true,
    large: true,
    allowVerticalScrolling: true,
    okButton: 'Close',
    customButtons: [{ text: 'Restore original', result: POPUP_RESULT.CUSTOM1 }],
  })
  if (result !== POPUP_RESULT.CUSTOM1 || epoch !== deps.chatEpoch) return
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
  )
}

/** @param {RedpenDeps} deps */
async function openBuiltinList(deps) {
  const { callGenericPopup, POPUP_TYPE } = deps.context()
  // One section per pack (the cuts-popup section classes): headings make
  // the ~1,950-line list scannable, and find-in-page still searches the
  // body text. No filter input: the generic popup offers no lifecycle
  // hook to wire one reliably.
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

/** @param {RedpenDeps} deps */
async function runBatch(deps) {
  if (deps.batchRunning || deps.revertRunning) return
  deps.batchRunning = true
  deps.batchCancelled = false
  deps.chatChanged = false
  const label = deps.processButton?.textContent
  if (deps.processButton) deps.processButton.textContent = 'Cancel'
  if (deps.exportButton) deps.exportButton.disabled = true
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
    // ST splices the live chat array on chat load, so the run holds its own snapshot of the message references.
    const snapshot = [...deps.context().chat]
    const beforeTexts = snapshot.map((message) => message.mes)
    const counts = await processAll(snapshot, score, deps.settings(), {
      cancelled: () => deps.batchCancelled || deps.chatChanged,
      onProgress: async (done, total) => {
        deps.setStatus(`Cutting slop… ${done} of ${total}`)
        // One macrotask per message keeps scrolling smooth and the Cancel
        // click handler running while the whole chat processes.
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
    )
  } finally {
    deps.batchRunning = false
    if (deps.processButton) deps.processButton.textContent = label ?? 'Cut whole chat'
    if (deps.exportButton) deps.exportButton.disabled = false
    deps.refreshCounts()
  }
}
/** @param {RedpenDeps} deps */
function exportDebug(deps) {
  try {
    const { chat } = deps.context()
    const items = recordsOf(chat)
    const exportedAt = new Date().toISOString()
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
    const stamp = `${exportedAt.slice(0, 10).replaceAll('-', '')}-${exportedAt.slice(11, 19).replaceAll(':', '')}`
    const url = URL.createObjectURL(new Blob([markdown], { type: 'text/markdown;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `redpen-debug-${stamp}.md`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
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

/** @param {RedpenDeps} deps */
async function runRevertAll(deps) {
  if (deps.batchRunning || deps.revertRunning) return
  deps.revertRunning = true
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
    )
  } finally {
    deps.revertRunning = false
  }
}

export {
  exportDebug,
  finalize,
  onMessage,
  openBuiltinList,
  openCuts,
  runBatch,
  runRevertAll,
  sweep,
}
