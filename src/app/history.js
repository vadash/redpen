// @ts-strict

/** @typedef {import('../core/types.js').Range} Range */
/** @typedef {import('../core/types.js').Cut} Cut */
/** @typedef {import('../core/types.js').SwipeInfo} SwipeInfo */
/** @typedef {import('../core/types.js').ChatMessage} ChatMessage */
/** @typedef {import('../core/types.js').CodedError} CodedError */
/** @typedef {import('../core/types.js').HistoryRecord} HistoryRecord */
/** @typedef {import('../core/types.js').ProcessHooks} ProcessHooks */
/** @typedef {import('../core/types.js').ProcessCounts} ProcessCounts */
/** @typedef {import('../core/types.js').RevertCounts} RevertCounts */
/** @typedef {import('../core/types.js').RestorableCounts} RestorableCounts */
/** @typedef {import('../core/types.js').RecordStateName} RecordStateName */
/** @typedef {import('../core/types.js').RecordState} RecordState */
/** @typedef {import('../core/types.js').RecordEntry} RecordEntry */
/** @typedef {import('../core/types.js').RecutTarget} RecutTarget */

import { fingerprintOf, redpen } from '../cut/cut.js'
import { hitsIntersect } from '../core/ignore-store.js'

/**
 * Active swipe index, or -1 when the message carries no swipes.
 * @param {ChatMessage} message
 * @returns {number}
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
 * The slot holds the record; a swipe switch replaces the top level from it.
 * Without a slot record the swipe is unprocessed when another slot carries one, so the mirrored top level must not count. Holding an earlier record while the message differs marks a stale clone.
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
  const index = swipeIndex(message)
  const record = recordOf(message)
  // biome-ignore lint/performance/noDelete: clearing must remove the key so the host no longer sees the record
  if (message.extra) delete message.extra.redpen
  for (const [at, slot] of (message.swipe_info ?? []).entries()) {
    const staleClone =
      record &&
      at > index &&
      sameRecord(slot.extra?.redpen, record) &&
      message.swipes?.[at] !== record.result
    if (at !== index && !staleClone) continue
    // biome-ignore lint/performance/noDelete: stale clones must not become owners when their source is cleared
    if (slot.extra) delete slot.extra.redpen
  }
}

/**
 * `index === 0` marks the greeting, which carries no marker field of its own. Position is the only signal.
 * @param {ChatMessage} message
 * @param {number} [index]
 * @returns {boolean}
 */
function eligible(message, index) {
  if (message.is_user || message.is_system) return false
  if (index === 0) return false
  return typeof message.mes === 'string' && message.mes.trim() !== ''
}

const PRIOR_WINDOW = 5
const EXTENDED_PRIOR_WINDOW = 10
const TRAILING_BLANK_RUN = /(?:\r?\n[ \t]*){2,}$/u
const LEADING_BLANKS_AND_SPACES = /^((?:\r?\n[ \t]*){2,})[ \t]+/u
const LEADING_SPACES = /^[ \t]+/u

/**
 * Use the recorded original only while the displayed result still belongs to it.
 * @param {ChatMessage} message
 * @param {HistoryRecord | null} [record]
 * @returns {string}
 */
function priorText(message, record = recordOf(message)) {
  return record && message.mes === record.result ? record.original : message.mes
}

/**
 * Nearest eligible priors before `index`, oldest first, at most five.
 * A prior counts from its recorded original while its record is valid. Diverged, restored, unprocessed, and stale clone messages count from displayed text.
 * @param {ChatMessage[]} chat
 * @param {number} index
 * @param {string[]} [users]
 * @returns {string[]}
 */
function priorTexts(chat, index, users, limit = PRIOR_WINDOW) {
  /** @type {string[]} */
  const texts = []
  for (let at = Math.min(index, chat.length) - 1; at >= 0 && texts.length < limit; at--) {
    const message = chat[at]
    if (at > 0 && message?.is_user && !message.is_system && message.mes) users?.push(message.mes)
    if (!message || !eligible(message, at)) continue
    texts.push(priorText(message))
  }
  return texts.reverse()
}

/**
 * Count each generation once. A stored original belongs to a swipe only while its displayed text still matches.
 * @param {ChatMessage} message
 */
function alternateSwipes(message) {
  const active = swipeIndex(message)
  const { swipes } = message
  if (active < 0 || !swipes || swipes.length < 3) return []
  const original = priorText(message)
  /** @type {Set<string>} */
  const alternatives = new Set()
  for (let at = swipes.length - 1; at >= 0 && alternatives.size < PRIOR_WINDOW; at--) {
    if (at === active) continue
    const displayed = swipes[at]
    const record = /** @type {HistoryRecord | undefined} */ (
      message.swipe_info?.[at]?.extra?.redpen
    )
    const text = record && displayed === record.result ? record.original : displayed
    if (text && text !== original && text !== message.mes) alternatives.add(text)
  }
  return [...alternatives]
}

/**
 * The reply context is read-only and never enters saved settings.
 * @param {ChatMessage[]} chat
 * @param {number} index
 * @param {Parameters<typeof redpen>[2]} settings
 */
function replyContext(chat, index, settings) {
  /** @type {string[]} */
  const users = []
  const priors = priorTexts(chat, index, users)
  const extended = priorTexts(chat, index, undefined, EXTENDED_PRIOR_WINDOW)
  const alternatives = alternateSwipes(chat[index])
  if (users.length === 0 && alternatives.length < 2 && extended.length <= priors.length)
    return { priors, options: settings }
  return {
    priors,
    options: {
      ...settings,
      ...(users.length > 0 ? { ticExclusions: users } : {}),
      ...(alternatives.length >= 2 ? { alternateSwipes: alternatives } : {}),
      ...(extended.length > priors.length ? { extendedPriors: extended } : {}),
    },
  }
}

/**
 * Derive record state from current text. A `continue` or `append` receipt that extends the recorded result is `continued`.
 * Clean or cut under different settings with unchanged text is
 * `clean-rescan` or `cut-rescan`. Callers that pass neither
 * fingerprint nor type see `clean` or `restorable` instead.
 * @param {ChatMessage} message
 * @param {string} [fingerprint]
 * @param {string} [type]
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
  const rescan = fingerprint !== undefined && record.fingerprint !== fingerprint && unchanged
  if (cuts === 0) return { ...found, state: rescan ? 'clean-rescan' : 'clean' }
  if (!unchanged) return { ...found, state: 'diverged' }
  return { ...found, state: rescan ? 'cut-rescan' : 'restorable' }
}

/**
 * Record state for every eligible message in chat order, including unrecorded ones with record null and state `none`, so callers can count eligible messages from the same walk.
 * @param {ChatMessage[]} chat
 * @returns {RecordEntry[]}
 */
function recordsOf(chat) {
  /** @type {RecordEntry[]} */
  const entries = []
  for (const [messageIndex, message] of chat.entries()) {
    if (!eligible(message, messageIndex)) continue
    const state = stateOf(message)
    entries.push({ messageIndex, ...state, priorText: priorText(message, state.record) })
  }
  return entries
}

/**
 * One recut target at `index`, or null when the message is ineligible, unrecorded, or hand edited since recording.
 * Outside a restored pass its recorded hits must also intersect `changed`, including phrases and patterns that only partly cover a hit in the recorded original.
 * @param {ChatMessage[]} chat
 * @param {number} index
 * @param {ReadonlySet<string>} changed
 * @param {boolean} restored
 * @param {ReadonlySet<string>} authoredPatterns
 * @returns {RecutTarget | null}
 */
function recutTargetAt(chat, index, changed, restored, authoredPatterns) {
  const message = chat[index]
  if (!message || !eligible(message, index)) return null
  const record = recordOf(message)
  if (!record || message.mes !== record.result) return null
  const hits = record.cuts.flatMap((cut) => cut.why?.hits ?? [])
  return restored || hitsIntersect(hits, changed, record.original, authoredPatterns)
    ? { index, message, record }
    : null
}

/**
 * Targets after an ignore edit, newest first, from the newest `limit` records. Hand edits skip.
 * With `restored`, unchanged messages target: a spared message has no hit for the entry.
 * A fingerprint mismatch never skips: an ignore edit changes it by design; the recorded original is the input.
 * Pinned indexes follow the same rules outside it.
 * @param {ChatMessage[]} chat
 * @param {Iterable<string>} changedKeys
 * @param {boolean} [restored]
 * @param {number} [limit]
 * @param {Iterable<number>} [pinned]
 * @param {ReadonlySet<string>} [authoredPatterns]
 * @returns {RecutTarget[]}
 */
function recutTargets(
  chat,
  changedKeys,
  restored = false,
  limit = 10,
  pinned = [],
  authoredPatterns = new Set(),
) {
  const changed = new Set(changedKeys)
  /** @type {RecutTarget[]} */
  const targets = []
  let recorded = 0
  for (let index = chat.length - 1; index >= 0 && recorded < limit; index--) {
    const message = chat[index]
    if (!message || !eligible(message, index)) continue
    if (!recordOf(message)) continue
    recorded++
    const target = recutTargetAt(chat, index, changed, restored, authoredPatterns)
    if (target) targets.push(target)
  }
  const seen = new Set(targets.map((target) => target.index))
  for (const index of pinned) {
    if (seen.has(index)) continue
    const target = recutTargetAt(chat, index, changed, restored, authoredPatterns)
    if (target) {
      targets.push(target)
      seen.add(index)
    }
  }
  targets.sort((a, b) => b.index - a.index)
  return targets
}

/**
 * Eligibility runs first, so ineligible messages never count as recorded.
 * Continued receipts rebuild from the recorded original plus appended text, trimmed at the join.
 * Clean and cut records rescan under new settings; hand-edited records never do.
 * A swipe or edit during scoring discards the result.
 * @param {ChatMessage} message
 * @param {Parameters<typeof redpen>[1]} score
 * @param {Parameters<typeof redpen>[2]} settings
 * @param {number} [index]
 * @param {string} [type]
 * @param {string[]} [priors]
 * @returns {Promise<'ineligible' | 'recorded' | 'failed' | 'cut' | 'clean'>}
 */
async function processMessage(message, score, settings, index, type, priors) {
  if (!eligible(message, index)) return 'ineligible'
  let original = message.mes
  const fingerprint = fingerprintOf(settings)
  const { record, state, appended } = stateOf(message, fingerprint, type)
  if (record && state !== 'continued' && state !== 'clean-rescan' && state !== 'cut-rescan')
    return 'recorded'
  if (record) {
    const { original: recorded } = record
    if (state === 'continued') {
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

// Process eligible messages in order with progress and cancellation.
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
      const { options, priors } = replyContext(messages, index, settings)
      // biome-ignore lint/performance/noAwaitInLoops: messages process in order so cancellation and progress hooks observe each result before the next starts
      status = await processMessage(message, score, options, index, undefined, priors)
    } catch (error) {
      if (/** @type {CodedError} */ (error)?.code !== 'REDPEN_ASSET') throw error
      counts.stopped = true
      counts.error = /** @type {Error} */ (error)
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
 * @param {boolean} [forceDiverged]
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
 * Walk every message, not the eligible only records, because revert restores any recorded message, so counts must match it.
 * @param {ChatMessage[]} messages
 * @returns {RestorableCounts}
 */
function restorableCounts(messages) {
  /** @type {RestorableCounts} */
  const counts = { restorable: 0, diverged: 0, clean: 0 }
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
  replyContext,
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
