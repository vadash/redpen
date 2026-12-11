// @ts-strict

/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').WhyHit} WhyHit */
/** @typedef {import('../core/types.js').ScorchWhy} ScorchWhy */
/** @typedef {import('../core/types.js').Cut} Cut */
/** @typedef {import('../core/types.js').SwipeInfo} SwipeInfo */
/** @typedef {import('../core/types.js').ChatMessage} ChatMessage */
/**
 * @typedef {Object} HistoryRecord
 * @property {string} original
 * @property {string} result
 * @property {Cut[]} cuts
 * @property {Range[]} spans
 * @property {string} [fingerprint] settings fingerprint the record was written under; absent on records written before fingerprints existed
 */
/**
 * @typedef {Object} ProcessHooks
 * @property {() => boolean} [cancelled]
 * @property {(done: number, total: number) => void} [onProgress]
 * @typedef {Object} ProcessCounts
 * @property {number} cut
 * @property {number} clean
 * @property {number} failed
 * @property {number} recorded
 * @property {boolean} stopped
 * @property {Error & { code?: string }} [error] Asset failure that stopped the batch, present only when stopped for that reason.
 * @property {number} total
 * @typedef {Object} RevertCounts
 * @property {number} restored
 * @property {number} skippedChanged
 * @property {number} clearedClean
 * @typedef {Object} RestorableCounts
 * @property {number} restorable
 * @property {number} diverged
 * @property {number} clean
 * @typedef {'none' | 'clean' | 'clean-rescan' | 'continued' | 'restorable' | 'diverged'} RecordStateName
 * @typedef {Object} RecordState
 * @property {HistoryRecord | null} record
 * @property {number} swipeIndex
 * @property {number} cutCount
 * @property {string} appended Text appended past the recorded result; empty unless continued.
 * @property {RecordStateName} state
 * @typedef {Object} RecordEntry
 * @property {number} messageIndex
 * @property {number} swipeIndex
 * @property {HistoryRecord | null} record
 * @property {number} cutCount
 * @property {string} appended
 * @property {RecordStateName} state
 */

import { fingerprintOf, redpen } from '../cut/cut.js'
import { hitsIntersect } from '../core/ignore-store.js'

/**
 * @param {ChatMessage} message
 * @returns {number} active swipe index, or -1 when the message carries no swipes
 */
function swipeIndex(message) {
  if (!(Array.isArray(message.swipes) && message.swipes.length > 0)) return -1
  const id = message.swipe_id
  return typeof id === 'number' && Number.isInteger(id) && id >= 0 && id < message.swipes.length
    ? id
    : 0
}

/**
 * @param {HistoryRecord} record
 * @returns {number}
 */
function cutCount(record) {
  return record.cuts.length
}

/**
 * @param {unknown} a
 * @param {unknown} b
 * @returns {boolean}
 */
function sameRecord(a, b) {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  const left = /** @type {HistoryRecord} */ (a)
  const right = /** @type {HistoryRecord} */ (b)
  return left.original === right.original && left.result === right.result
}

/**
 * The active swipe slot holds the record for swipeable messages and the top
 * level mirrors it, because a swipe switch replaces the top level from the
 * slot. A top level record still counts when no slot carries one (a record
 * written before swipe slots existed). When another slot carries a record,
 * an active slot without one is an unprocessed swipe: its top level still
 * mirrors the previous swipe, so it must not count as recorded. The host
 * also clones the top level into a fresh swipe's slot when saving it, so a
 * slot holding another swipe's record while the message differs from that
 * record's result is stale for the same reason. The clone lands in a later
 * slot than the record's owner, so only an earlier carrier makes the active
 * slot a clone; the first carrier whose swipe is hand-edited keeps its
 * record (and its diverged state) even if a later clone exists.
 * @param {ChatMessage} message
 * @returns {HistoryRecord | null}
 */
function recordOf(message) {
  const index = swipeIndex(message)
  if (index >= 0) {
    const slot = message.swipe_info?.[index]?.extra?.redpen
    if (slot !== undefined && slot !== null) {
      const record = /** @type {HistoryRecord} */ (slot)
      const first = (message.swipe_info ?? []).findIndex((entry) =>
        sameRecord(entry?.extra?.redpen, record),
      )
      const stale = message.mes !== record.result && first >= 0 && first !== index
      return stale ? null : record
    }
    const anySlot = (message.swipe_info ?? []).some(
      (entry) => entry?.extra?.redpen !== undefined && entry?.extra?.redpen !== null,
    )
    if (anySlot) return null
  }
  const top = message.extra?.redpen
  if (top !== undefined && top !== null) return /** @type {HistoryRecord} */ (top)
  return null
}

/**
 * @param {ChatMessage} message
 * @param {HistoryRecord} record
 * @returns {void}
 */
function writeRecord(message, record) {
  if (!message.extra || typeof message.extra !== 'object') message.extra = {}
  message.extra.redpen = record
  const index = swipeIndex(message)
  if (index < 0) return
  if (!Array.isArray(message.swipe_info)) message.swipe_info = []
  while (message.swipe_info.length <= index) message.swipe_info.push({})
  const slot = /** @type {SwipeInfo} */ (message.swipe_info[index])
  if (!slot.extra || typeof slot.extra !== 'object') slot.extra = {}
  slot.extra.redpen = record
}

/**
 * @param {ChatMessage} message
 * @returns {void}
 */
function clearRecord(message) {
  // biome-ignore lint/performance/noDelete: clearing must remove the key so the host no longer sees the record
  if (message.extra) delete message.extra.redpen
  const index = swipeIndex(message)
  const extra = index >= 0 ? message.swipe_info?.[index]?.extra : undefined
  // biome-ignore lint/performance/noDelete: clearing must remove the key so the host no longer sees the record
  if (extra) delete extra.redpen
}

/**
 * The greeting carries no marker field of its own in the chat data, so position
 * is the only signal: the first message is the greeting.
 * @param {ChatMessage} message
 * @param {number} [index]
 * @returns {boolean}
 */
function eligible(message, index) {
  if (message.is_user || message.is_system) return false
  if (index === 0) return false
  return typeof message.mes === 'string' && message.mes.trim() !== ''
}

/** Number of previous eligible replies the repeat gate counts. Fixed in code, not a setting. */
const PRIOR_WINDOW = 5
const TRAILING_BLANK_RUN = /(?:\r?\n[ \t]*){2,}$/u
const LEADING_BLANKS_AND_SPACES = /^((?:\r?\n[ \t]*){2,})[ \t]+/u
const LEADING_SPACES = /^[ \t]+/u

/**
 * Texts of the nearest eligible replies before `index`, oldest first, at most
 * five. A prior counts from its recorded original while its record is valid
 * (displayed text still equals the recorded result); diverged, restored,
 * unprocessed, and stale-clone messages count from displayed text instead.
 * @param {ChatMessage[]} chat
 * @param {number} index
 * @returns {string[]}
 */
function priorTexts(chat, index) {
  /** @type {string[]} */
  const texts = []
  for (let at = Math.min(index, chat.length) - 1; at >= 0 && texts.length < PRIOR_WINDOW; at--) {
    const message = chat[at]
    if (!message || !eligible(message, at)) continue
    const record = recordOf(message)
    texts.push(
      record && message.mes === record.result && typeof record.original === 'string'
        ? record.original
        : message.mes,
    )
  }
  return texts.reverse()
}

/**
 * One derivation of a message's record state from its current text. A
 * `continue` or `append` receipt that extends the recorded result is
 * `continued`; a clean record under different settings whose text still
 * equals its result is `clean-rescan`. Callers deciding restore or counts
 * pass neither fingerprint nor type, so they see `clean` instead.
 * @param {ChatMessage} message
 * @param {string} [fingerprint] current settings fingerprint
 * @param {string} [type] MESSAGE_RECEIVED type (`continue` or `append` continue the same message)
 * @returns {RecordState}
 */
function stateOf(message, fingerprint, type) {
  const record = recordOf(message)
  const swipe = swipeIndex(message)
  if (!record) return { record: null, swipeIndex: swipe, cutCount: 0, appended: '', state: 'none' }
  const cuts = cutCount(record)
  const unchanged = message.mes === record.result
  const found = { record, swipeIndex: swipe, cutCount: cuts, appended: '' }
  if (
    (type === 'continue' || type === 'append') &&
    message.mes.startsWith(record.result) &&
    message.mes.length > record.result.length
  ) {
    return { ...found, appended: message.mes.slice(record.result.length), state: 'continued' }
  }
  if (cuts === 0) {
    const rescan = fingerprint !== undefined && record.fingerprint !== fingerprint && unchanged
    return { ...found, state: rescan ? 'clean-rescan' : 'clean' }
  }
  return { ...found, state: unchanged ? 'restorable' : 'diverged' }
}

/**
 * Record state for every eligible message in chat order, including
 * unrecorded ones (`record: null`, state `none`) so callers can count
 * eligible messages from the same walk.
 * @param {ChatMessage[]} chat
 * @returns {RecordEntry[]}
 */
function recordsOf(chat) {
  /** @type {RecordEntry[]} */
  const entries = []
  for (const [messageIndex, message] of chat.entries()) {
    if (!eligible(message, messageIndex)) continue
    entries.push({ messageIndex, ...stateOf(message) })
  }
  return entries
}

/**
 * One recut target at `index`, or null when the message is ineligible,
 * unrecorded, hand-edited since recording, or — outside a restored pass —
 * its recorded hits do not intersect `changed`.
 * @param {ChatMessage[]} chat
 * @param {number} index
 * @param {ReadonlySet<string>} changed
 * @param {boolean} restored
 * @returns {{ index: number, message: ChatMessage, record: HistoryRecord } | null}
 */
function recutTargetAt(chat, index, changed, restored) {
  const message = chat[index]
  if (!message || !eligible(message, index)) return null
  const record = recordOf(message)
  if (!record || message.mes !== record.result) return null
  const hits = record.cuts.flatMap((cut) => cut.why?.hits ?? [])
  return restored || hitsIntersect(hits, changed) ? { index, message, record } : null
}

/**
 * Newest recorded messages to re-cut after an ignore edit, newest first. The
 * window counts the newest `limit` eligible messages carrying a record;
 * inside it, messages whose text no longer equals the recorded result (a hand
 * edit) are skipped. Normally only messages whose hits intersect
 * `changedKeys` are targets. With `restored` (an ignore entry was removed)
 * every unchanged recorded message in the window is a target: a message
 * spared while the entry was ignored carries no hit for it — a clean one has
 * no hits at all — so hits cannot identify it, and the re-cut itself skips
 * messages whose result does not change. A fingerprint mismatch alone never
 * skips: an ignore edit changes the fingerprint by design, and the recorded
 * original is the re-cut input. Indices in `pinned` (the message whose cuts
 * popup carried the clicked Ignore button) are targets under the same
 * recorded, unchanged, and hit rules even when they fall outside the
 * window, so the clicked message re-cuts immediately instead of staying
 * cut under a button that already reads Ignored.
 * @param {ChatMessage[]} chat
 * @param {Iterable<string>} changedKeys
 * @param {boolean} [restored]
 * @param {number} [limit]
 * @param {Iterable<number>} [pinned]
 * @returns {{ index: number, message: ChatMessage, record: HistoryRecord }[]}
 */
function recutTargets(chat, changedKeys, restored = false, limit = 10, pinned = []) {
  const changed = new Set(changedKeys)
  /** @type {{ index: number, message: ChatMessage, record: HistoryRecord }[]} */
  const targets = []
  let recorded = 0
  for (let index = chat.length - 1; index >= 0 && recorded < limit; index--) {
    const message = chat[index]
    if (!message || !eligible(message, index)) continue
    if (!recordOf(message)) continue
    recorded++
    const target = recutTargetAt(chat, index, changed, restored)
    if (target) targets.push(target)
  }
  const seen = new Set(targets.map((target) => target.index))
  for (const index of pinned) {
    if (seen.has(index)) continue
    const target = recutTargetAt(chat, index, changed, restored)
    if (target) {
      targets.push(target)
      seen.add(index)
    }
  }
  targets.sort((a, b) => b.index - a.index)
  return targets
}

/**
 * Eligibility is decided before the recorded check, so an ineligible message
 * is never counted as recorded. A scorer failure is reported without
 * applying or recording anything. A `continue` or `append` receipt carries
 * text appended to the recorded result; when the message still starts with
 * that result, the whole reply is rebuilt from the recorded original plus
 * the appended text and processed again, so a sentence or quote spanning
 * the join is scored whole and restore returns the joined original. A
 * hand-edited message does not start with the recorded result and stays
 * recorded, keeping its diverged restore behaviour. A clean record (no cuts)
 * written under different settings re-scans from its original on the next
 * pass, so a later threshold or wordlist change can still cut it; a
 * hand-edited clean message stays recorded. Cut records never re-scan
 * implicitly: restore, then re-process. A swipe or edit that lands while
 * scoring runs also stays recorded: the result is discarded rather than
 * written over the new text or into the new swipe's slot.
 * @param {ChatMessage} message
 * @param {Parameters<typeof redpen>[1]} score
 * @param {Parameters<typeof redpen>[2]} settings
 * @param {number} [index]
 * @param {string} [type] MESSAGE_RECEIVED type (`continue` or `append` continue the same message)
 * @param {string[]} [priors] Previous eligible replies' texts for the repeat gate, position-relative to `index`; absent means repeat-gated entries never fire.
 * @returns {Promise<'ineligible' | 'recorded' | 'failed' | 'cut' | 'clean'>}
 */
async function processMessage(message, score, settings, index, type, priors) {
  if (!eligible(message, index)) return 'ineligible'
  let original = message.mes
  const fingerprint = fingerprintOf(settings)
  const { record, state, appended } = stateOf(message, fingerprint, type)
  if (record && state !== 'continued' && state !== 'clean-rescan') return 'recorded'
  if (record) {
    const { original: recorded } = record
    if (state === 'continued') {
      // The recorded original may end in a blank line that tidy stripped
      // from the result, while the appended text starts with a space:
      // joining verbatim leaves `…\n\n He nodded.` in the rebuilt reply.
      let rest = appended
      if (TRAILING_BLANK_RUN.test(recorded)) rest = rest.replace(LEADING_SPACES, '')
      rest = rest.replace(LEADING_BLANKS_AND_SPACES, '$1')
      original = recorded + rest
    } else original = recorded
  }
  const mesAtStart = message.mes
  const swipeAtStart = swipeIndex(message)
  const result = await redpen(original, score, settings, priors)
  if (result.failed) return 'failed'
  if (message.mes !== mesAtStart || swipeIndex(message) !== swipeAtStart) return 'recorded'
  message.mes = result.text
  if (swipeAtStart >= 0 && message.swipes) message.swipes[swipeAtStart] = result.text
  writeRecord(message, {
    original,
    result: result.text,
    cuts: result.cuts,
    spans: result.spans,
    fingerprint,
  })
  return result.cuts.length > 0 ? 'cut' : 'clean'
}

/**
 * @param {ChatMessage[]} messages
 * @param {Parameters<typeof redpen>[1]} score
 * @param {Parameters<typeof redpen>[2]} settings
 * @param {ProcessHooks} [hooks]
 * @returns {Promise<ProcessCounts>}
 */
async function processAll(messages, score, settings, hooks) {
  const indexes = messages.flatMap((message, index) => (eligible(message, index) ? [index] : []))
  /** @type {ProcessCounts} */
  const counts = {
    cut: 0,
    clean: 0,
    failed: 0,
    recorded: 0,
    stopped: false,
    total: indexes.length,
  }
  let done = 0
  for (const index of indexes) {
    const message = /** @type {ChatMessage} */ (messages[index])
    if (hooks?.cancelled?.()) {
      counts.stopped = true
      break
    }
    let status
    try {
      // biome-ignore lint/performance/noAwaitInLoops: messages process in order so cancellation and progress hooks observe each result before the next starts
      status = await processMessage(
        message,
        score,
        settings,
        index,
        undefined,
        priorTexts(messages, index),
      )
    } catch (error) {
      if (/** @type {{ code?: string }} */ (error)?.code !== 'REDPEN_ASSET') throw error
      counts.stopped = true
      counts.error = /** @type {Error & { code?: string }} */ (error)
      break
    }
    if (status === 'cut') counts.cut++
    else if (status === 'clean') counts.clean++
    else if (status === 'failed') counts.failed++
    else if (status === 'recorded') counts.recorded++
    done++
    await hooks?.onProgress?.(done, counts.total)
  }
  return counts
}

/**
 * @param {ChatMessage} message
 * @param {boolean} [forceDiverged] restore a diverged message anyway, discarding the later edits
 * @returns {'restored' | 'clean-cleared' | 'diverged' | 'none'}
 */
function restoreMessage(message, forceDiverged = false) {
  const { record, state } = stateOf(message)
  if (!record) return 'none'
  if (state === 'clean' || state === 'clean-rescan') {
    clearRecord(message)
    return 'clean-cleared'
  }
  if (state === 'diverged' && !forceDiverged) return 'diverged'
  message.mes = record.original
  const swipe = swipeIndex(message)
  if (swipe >= 0 && message.swipes) message.swipes[swipe] = record.original
  clearRecord(message)
  return 'restored'
}

/**
 * @param {ChatMessage[]} messages
 * @param {(index: number) => void} [onRestored] called with the index of each restored message
 * @returns {RevertCounts}
 */
function revertAll(messages, onRestored) {
  /** @type {RevertCounts} */
  const counts = { restored: 0, skippedChanged: 0, clearedClean: 0 }
  for (const [index, message] of messages.entries()) {
    const status = restoreMessage(message)
    if (status === 'restored') {
      counts.restored++
      onRestored?.(index)
    } else if (status === 'diverged') counts.skippedChanged++
    else if (status === 'clean-cleared') counts.clearedClean++
  }
  return counts
}

/**
 * @param {ChatMessage[]} messages
 * @returns {RestorableCounts}
 */
function restorableCounts(messages) {
  /** @type {RestorableCounts} */
  const counts = { restorable: 0, diverged: 0, clean: 0 }
  // Walk stateOf for every message, not the eligible-only recordsOf:
  // revertAll restores any recorded message, so counts must match it.
  for (const message of messages) {
    const { state } = stateOf(message)
    if (state === 'clean' || state === 'clean-rescan') counts.clean++
    else if (state === 'diverged') counts.diverged++
    else if (state === 'restorable') counts.restorable++
  }
  return counts
}

export {
  recordOf,
  writeRecord,
  clearRecord,
  priorTexts,
  stateOf,
  recordsOf,
  recutTargets,
  processMessage,
  processAll,
  restoreMessage,
  revertAll,
  restorableCounts,
  swipeIndex,
  eligible,
}
