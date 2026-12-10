import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS } from '../src/cut.js'
import {
  clearRecord,
  eligible,
  processAll,
  processMessage,
  recordOf,
  restorableCounts,
  restoreMessage,
  revertAll,
  writeRecord,
} from '../src/history.js'
import { scorer } from './scorer.js'

// A scorer that records every text it sees, throws on texts containing "Boom", and
// otherwise flags the worked-example phrases like the cut-test scorer.
function trackingScorer(calls) {
  const base = scorer(['Her breath hitches', 'jaw tight'])
  return (text) => {
    calls.push(text)
    if (text.includes('Boom')) throw new Error('model down')
    return base(text)
  }
}

const settings = { ...DEFAULTS, useDefaultWords: false, customWords: '', maxCutFraction: 1 }
const worked = 'She crosses the room. Her breath hitches. He sets the cup down, jaw tight.'
const workedResult = 'She crosses the room. He sets the cup down.'

function silent(fn) {
  const original = console.error
  console.error = () => undefined
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      console.error = original
    })
}

test('processMessage cuts the active swipe and records the original in both places', async () => {
  const message = {
    mes: worked,
    swipes: [worked],
    swipe_id: 0,
    extra: { keep: 'top' },
    swipe_info: [{ extra: { keep: 'slot' } }],
  }
  const status = await processMessage(
    message,
    scorer(['Her breath hitches', 'jaw tight']),
    settings,
    1,
  )
  assert.equal(status, 'cut')
  assert.equal(message.mes, workedResult)
  assert.equal(message.swipes[0], workedResult)
  const record = recordOf(message)
  assert.equal(record.original, worked)
  assert.equal(record.result, workedResult)
  assert.deepEqual(
    record.cuts.map((c) => [c.kind, c.removed]),
    [
      ['sentence', 'Her breath hitches.'],
      ['tail', ', jaw tight'],
    ],
  )
  assert.deepEqual(
    record.spans.map(([start, end]) => worked.slice(start, end)),
    ['Her breath hitches. ', ', jaw tight'],
  )
  assert.deepEqual(message.extra.redpen, record)
  assert.deepEqual(message.swipe_info[0].extra.redpen, record)
  assert.equal(message.extra.keep, 'top')
  assert.equal(message.swipe_info[0].extra.keep, 'slot')
  assert.equal(recordOf(message)?.cuts.length ?? 0, 2)
})

test('restoreMessage brings back the original exactly and clears both records', async () => {
  const message = {
    mes: worked,
    swipes: [worked],
    swipe_id: 0,
    extra: { keep: 'top' },
    swipe_info: [{ extra: { keep: 'slot' } }],
  }
  await processMessage(message, scorer(['Her breath hitches', 'jaw tight']), settings, 1)
  assert.equal(restoreMessage(message), 'restored')
  assert.equal(message.mes, worked)
  assert.equal(message.swipes[0], worked)
  assert.equal(recordOf(message), null)
  assert.equal(message.extra.redpen, undefined)
  assert.equal(message.swipe_info[0].extra.redpen, undefined)
  assert.equal(message.extra.keep, 'top')
  assert.equal(message.swipe_info[0].extra.keep, 'slot')
  assert.equal(recordOf(message)?.cuts.length ?? 0, 0)
})

test('a zero-cut reply is recorded as clean and clears unconditionally on restore', async () => {
  const text = 'He sets the cup down on the table.'
  const message = { mes: text, swipes: [text], swipe_id: 0, swipe_info: [{ extra: {} }] }
  const status = await processMessage(message, scorer([]), settings, 1)
  assert.equal(status, 'clean')
  assert.equal(message.mes, text)
  const record = recordOf(message)
  assert.equal(record?.original, text)
  assert.equal(record?.result, text)
  assert.deepEqual(record?.cuts, [])
  assert.deepEqual(record?.spans, [])
  assert.equal(typeof record?.fingerprint, 'string')
  assert.deepEqual(message.swipe_info[0].extra.redpen, record)
  assert.equal(recordOf(message)?.cuts.length ?? 0, 0)
  message.mes = 'Edited after processing.'
  assert.equal(record?.cuts.length, 0)
  assert.equal(restoreMessage(message), 'clean-cleared')
  assert.equal(message.mes, 'Edited after processing.')
  assert.equal(recordOf(message), null)
})

test('a scorer failure applies nothing and records nothing', async () => {
  const text = 'like a legal gray area'
  const message = { mes: text, swipes: [text], swipe_id: 0, swipe_info: [{ extra: {} }] }
  const status = await silent(() =>
    processMessage(
      message,
      () => {
        throw new Error('model down')
      },
      { ...DEFAULTS, useDefaultWords: false, customWords: 'legal' },
      1,
    ),
  )
  assert.equal(status, 'failed')
  assert.equal(message.mes, text)
  assert.equal(message.swipes[0], text)
  assert.equal(recordOf(message), null)
  assert.equal(message.extra?.redpen, undefined)
  assert.equal(message.swipe_info[0].extra.redpen, undefined)
})

test('a recorded message is skipped without calling the scorer', async () => {
  const message = { mes: worked, swipes: [worked], swipe_id: 0, swipe_info: [{ extra: {} }] }
  await processMessage(message, scorer(['Her breath hitches', 'jaw tight']), settings, 1)
  const calls = []
  const status = await processMessage(message, trackingScorer(calls), settings, 1)
  assert.equal(status, 'recorded')
  assert.deepEqual(calls, [])
  assert.equal(message.mes, workedResult)
})

test('recordOf returns the recorded original from either slot, else null', () => {
  const record = {
    original: worked,
    result: workedResult,
    cuts: [{ kind: 'sentence', removed: 'Her breath hitches.', span: [22, 41] }],
    spans: [],
  }
  assert.equal(recordOf({ mes: workedResult, extra: { redpen: record } })?.original, worked)
  const swiped = {
    mes: workedResult,
    swipes: [workedResult],
    swipe_id: 0,
    swipe_info: [{ extra: { redpen: record } }],
    extra: { redpen: record },
  }
  assert.equal(recordOf(swiped)?.original, worked)
  assert.equal(recordOf({ mes: worked }), null)
})
test('a clean record re-scans when the threshold lowers, but not under the same settings', async () => {
  const message = { mes: worked, swipes: [worked], swipe_id: 0, swipe_info: [{ extra: {} }] }
  const score = scorer(['Her breath hitches', 'jaw tight'], 0.95)
  const strict = { ...settings, threshold: 0.99 }
  assert.equal(await processMessage(message, score, strict, 1), 'clean')
  assert.notEqual(recordOf(message), null)
  const calls = []
  const counting = (text) => {
    calls.push(text)
    return score(text)
  }
  assert.equal(await processMessage(message, counting, strict, 1), 'recorded')
  assert.deepEqual(calls, [])
  assert.equal(await processMessage(message, score, { ...settings, threshold: 0.9 }, 1), 'cut')
  assert.equal(message.mes, workedResult)
  assert.equal(recordOf(message)?.original, worked)
})

test('a clean record re-scans when customWords gains a phrase', async () => {
  const text = 'like a legal gray area'
  const message = { mes: text, swipes: [text], swipe_id: 0, swipe_info: [{ extra: {} }] }
  const base = { ...DEFAULTS, useDefaultWords: false, customWords: '' }
  assert.equal(await processMessage(message, scorer([]), base, 1), 'clean')
  assert.equal(
    await processMessage(message, scorer([]), { ...base, customWords: 'legal' }, 1),
    'cut',
  )
  assert.equal(message.mes, 'like a gray area')
})

test('a hand-edited clean message stays recorded when settings change', async () => {
  const text = 'He sets the cup down on the table.'
  const message = { mes: text, swipes: [text], swipe_id: 0, swipe_info: [{ extra: {} }] }
  assert.equal(await processMessage(message, scorer([]), settings, 1), 'clean')
  message.mes = 'Edited by hand after scanning.'
  assert.equal(
    await processMessage(message, scorer([]), { ...settings, threshold: 0.5 }, 1),
    'recorded',
  )
  assert.equal(message.mes, 'Edited by hand after scanning.')
  assert.notEqual(recordOf(message), null)
})

test('a swipe or edit during scoring discards the result', async () => {
  const base = scorer(['Her breath hitches', 'jaw tight'])
  const fresh = 'A brand new swipe opens the scene. Her breath hitches.'
  const swiped = {
    mes: worked,
    swipes: [worked],
    swipe_id: 0,
    extra: {},
    swipe_info: [{ extra: {} }],
  }
  let swapped = false
  const swapping = (text) => {
    if (!swapped) {
      swapped = true
      swiped.swipes.push(fresh)
      swiped.swipe_info.push({ extra: {} })
      swiped.swipe_id = 1
      swiped.mes = fresh
    }
    return base(text)
  }
  assert.equal(await processMessage(swiped, swapping, settings, 1), 'recorded')
  assert.equal(swiped.mes, fresh)
  assert.deepEqual(swiped.swipes, [worked, fresh])
  assert.equal(recordOf(swiped), null)
  assert.equal(swiped.extra.redpen, undefined)

  const editedText = 'The user rewrote this reply by hand.'
  const edited = {
    mes: worked,
    swipes: [worked],
    swipe_id: 0,
    extra: {},
    swipe_info: [{ extra: {} }],
  }
  let didEdit = false
  const editing = (text) => {
    if (!didEdit) {
      didEdit = true
      edited.mes = editedText
      edited.swipes[0] = editedText
    }
    return base(text)
  }
  assert.equal(await processMessage(edited, editing, settings, 1), 'recorded')
  assert.equal(edited.mes, editedText)
  assert.equal(edited.swipes[0], editedText)
  assert.equal(recordOf(edited), null)
})

test('ineligible messages are skipped without calling the scorer', async () => {
  const cases = [
    { message: { mes: worked, is_user: true }, index: 1 },
    { message: { mes: worked, is_system: true }, index: 1 },
    { message: { mes: worked }, index: 0 },
    { message: { mes: '' }, index: 1 },
    { message: { mes: '   ' }, index: 1 },
  ]
  for (const { message, index } of cases) {
    const calls = []
    // biome-ignore lint/performance/noAwaitInLoops: cases run sequentially so a failure names its case
    const status = await processMessage(message, trackingScorer(calls), settings, index)
    assert.equal(status, 'ineligible')
    assert.deepEqual(calls, [])
    assert.equal(recordOf(message), null)
  }
  assert.equal(eligible({ mes: worked }, 1), true)
  assert.equal(eligible({ mes: worked }, 0), false)
  assert.equal(eligible({ mes: worked, is_user: true }, 1), false)
})
test('eligibility takes precedence over a recorded greeting', async () => {
  const text = 'Recorded greeting at the top stays.'
  const greeting = { mes: text }
  writeRecord(greeting, {
    original: text,
    result: text,
    cuts: [{ kind: 'sentence', score: 0.9, removed: 'Recorded greeting', span: [0, 17] }],
    spans: [[0, 8]],
  })
  const calls = []
  assert.equal(await processMessage(greeting, trackingScorer(calls), settings, 0), 'ineligible')
  assert.deepEqual(calls, [])
  assert.equal(greeting.mes, text)
  assert.notEqual(recordOf(greeting), null)

  const cuttable = { mes: worked, swipes: [worked], swipe_id: 0, swipe_info: [{ extra: {} }] }
  const counts = await processAll(
    [greeting, cuttable],
    scorer(['Her breath hitches', 'jaw tight']),
    settings,
  )
  assert.deepEqual(counts, {
    cut: 1,
    clean: 0,
    failed: 0,
    recorded: 0,
    stopped: false,
    total: 1,
  })
  assert.equal(greeting.mes, text)
  assert.notEqual(recordOf(greeting), null)
  assert.equal(cuttable.mes, workedResult)
})

test('only the active swipe is applied and recorded', async () => {
  const message = {
    mes: worked,
    swipes: ['An earlier swipe stays as it was.', worked],
    swipe_id: 1,
    extra: {},
    swipe_info: [{ extra: { a: 1 } }, { extra: { b: 2 } }],
  }
  await processMessage(message, scorer(['Her breath hitches', 'jaw tight']), settings, 1)
  assert.equal(message.swipes[0], 'An earlier swipe stays as it was.')
  assert.equal(message.swipes[1], workedResult)
  assert.equal(message.swipe_info[0].extra.redpen, undefined)
  assert.equal(message.swipe_info[0].extra.a, 1)
  assert.deepEqual(message.swipe_info[1].extra.redpen, recordOf(message))
  assert.equal(message.swipe_info[1].extra.b, 2)
  assert.equal(restoreMessage(message), 'restored')
  assert.equal(message.swipes[1], worked)
  assert.equal(message.swipe_info[1].extra.redpen, undefined)
  assert.equal(message.extra.redpen, undefined)
})

test('a fresh swipe does not inherit the previous swipe record', async () => {
  const first = {
    mes: worked,
    swipes: [worked],
    swipe_id: 0,
    extra: {},
    swipe_info: [{ extra: {} }],
  }
  await processMessage(first, scorer(['Her breath hitches', 'jaw tight']), settings, 1)
  const previous = recordOf(first)
  const fresh = 'He opens the book on the window seat now. Her breath hitches.'
  const message = {
    mes: fresh,
    swipes: [workedResult, fresh],
    swipe_id: 1,
    extra: { redpen: previous },
    swipe_info: [{ extra: { redpen: previous } }, { extra: {} }],
  }
  assert.equal(recordOf(message), null)
  assert.equal(recordOf(message)?.cuts.length ?? 0, 0)
  assert.equal(await processMessage(message, scorer(['Her breath hitches']), settings, 1), 'cut')
  assert.equal(message.mes, 'He opens the book on the window seat now.')
  assert.equal(message.swipes[0], workedResult)
  assert.equal(restoreMessage(message), 'restored')
  assert.equal(message.mes, fresh)
  assert.equal(message.swipes[0], workedResult)
})

test('a fresh swipe slot cloned from the previous record is not recorded', async () => {
  const first = {
    mes: worked,
    swipes: [worked],
    swipe_id: 0,
    extra: {},
    swipe_info: [{ extra: {} }],
  }
  await processMessage(first, scorer(['Her breath hitches', 'jaw tight']), settings, 1)
  const previous = recordOf(first)
  const fresh = 'He opens the book on the window seat now. Her breath hitches.'
  const message = {
    mes: fresh,
    swipes: [workedResult, fresh],
    swipe_id: 1,
    extra: { redpen: previous },
    swipe_info: [{ extra: { redpen: previous } }, { extra: { redpen: { ...previous } } }],
  }
  assert.equal(recordOf(message), null)
  assert.equal(await processMessage(message, scorer(['Her breath hitches']), settings, 1), 'cut')
  assert.equal(message.mes, 'He opens the book on the window seat now.')
  assert.equal(restoreMessage(message), 'restored')
  assert.equal(message.mes, fresh)
})

test('a hand-edited owner swipe keeps its record despite a later clone', async () => {
  const first = {
    mes: worked,
    swipes: [worked],
    swipe_id: 0,
    extra: {},
    swipe_info: [{ extra: {} }],
  }
  await processMessage(first, scorer(['Her breath hitches', 'jaw tight']), settings, 1)
  const previous = recordOf(first)
  const fresh = 'He opens the book on the window seat now. Her breath hitches.'
  const edited = `${workedResult} She pats the table twice.`
  const message = {
    mes: edited,
    swipes: [edited, fresh],
    swipe_id: 0,
    extra: { redpen: previous },
    swipe_info: [{ extra: { redpen: previous } }, { extra: { redpen: { ...previous } } }],
  }
  assert.notEqual(recordOf(message), null)
  assert.notEqual(recordOf(message)?.result, message.mes)
  assert.equal(recordOf(message)?.cuts.length ?? 0, 2)
  const calls = []
  assert.equal(await processMessage(message, trackingScorer(calls), settings, 1), 'recorded')
  assert.deepEqual(calls, [])
  assert.equal(message.mes, edited)
})

test('a continued reply reprocesses the joined original and records it', async () => {
  const score = scorer(['Her breath hitches', 'jaw tight'])
  const message = {
    mes: worked,
    swipes: [worked],
    swipe_id: 0,
    extra: {},
    swipe_info: [{ extra: {} }],
  }
  await processMessage(message, score, settings, 1)
  const appended = ' Her breath hitches.'
  message.mes = workedResult + appended
  message.swipes[0] = message.mes
  assert.equal(await processMessage(message, score, settings, 1), 'recorded')
  assert.equal(message.mes, workedResult + appended)
  assert.equal(await processMessage(message, score, settings, 1, 'continue'), 'cut')
  assert.equal(message.mes, workedResult)
  assert.equal(recordOf(message)?.original, worked + appended)
  message.mes = workedResult + appended
  message.swipes[0] = message.mes
  assert.equal(await processMessage(message, score, settings, 1, 'append'), 'cut')
  assert.equal(recordOf(message)?.original, worked + appended + appended)
  assert.equal(restoreMessage(message), 'restored')
  assert.equal(message.mes, worked + appended + appended)
})

test('a continued hand-edited reply stays recorded and untouched', async () => {
  const score = scorer(['Her breath hitches', 'jaw tight'])
  const message = {
    mes: worked,
    swipes: [worked],
    swipe_id: 0,
    extra: {},
    swipe_info: [{ extra: {} }],
  }
  await processMessage(message, score, settings, 1)
  message.mes = 'The user rewrote this reply. Her breath hitches.'
  assert.equal(await processMessage(message, score, settings, 1, 'continue'), 'recorded')
  assert.equal(message.mes, 'The user rewrote this reply. Her breath hitches.')
  assert.equal(restoreMessage(message), 'diverged')
})

test('writeRecord creates missing containers without clobbering existing keys', () => {
  const record = { original: 'a', result: 'a', cuts: [], spans: [] }
  const bare = { mes: 'a' }
  writeRecord(bare, record)
  assert.deepEqual(bare.extra.redpen, record)
  assert.deepEqual(recordOf(bare), record)
  clearRecord(bare)
  assert.equal(recordOf(bare), null)
  assert.deepEqual(bare.extra, {})

  const swiped = { mes: 'a', swipes: ['a'], swipe_id: 0, extra: { keep: 1 } }
  writeRecord(swiped, record)
  assert.deepEqual(swiped.swipe_info[0].extra.redpen, record)
  assert.equal(swiped.extra.keep, 1)
  assert.deepEqual(recordOf(swiped), record)

  const topOnly = { mes: 'a', swipes: ['a'], swipe_id: 0, extra: { redpen: record } }
  assert.deepEqual(recordOf(topOnly), record)
})

test('diverged messages block restore and keep their record', async () => {
  const message = { mes: worked, swipes: [worked], swipe_id: 0, swipe_info: [{ extra: {} }] }
  await processMessage(message, scorer(['Her breath hitches', 'jaw tight']), settings, 1)
  assert.equal(recordOf(message)?.result, message.mes)
  message.mes = 'The user rewrote this reply.'
  assert.notEqual(recordOf(message)?.result, message.mes)
  assert.equal(restoreMessage(message), 'diverged')
  assert.equal(message.mes, 'The user rewrote this reply.')
  assert.equal(recordOf(message)?.cuts.length ?? 0, 2)
  assert.notEqual(recordOf(message), null)
})

test('forced restore restores a diverged message and clears its record', async () => {
  const message = { mes: worked, swipes: [worked], swipe_id: 0, swipe_info: [{ extra: {} }] }
  await processMessage(message, scorer(['Her breath hitches', 'jaw tight']), settings, 1)
  message.mes = 'The user rewrote this reply.'
  assert.equal(restoreMessage(message), 'diverged')
  assert.equal(message.mes, 'The user rewrote this reply.')
  assert.equal(restoreMessage(message, true), 'restored')
  assert.equal(message.mes, worked)
  assert.equal(message.swipes[0], worked)
  assert.equal(recordOf(message), null)
  assert.equal('redpen' in message.extra, false)
  assert.equal('redpen' in message.swipe_info[0].extra, false)
})

test('restoreMessage on an unrecorded message is none', () => {
  const message = { mes: 'Nothing was ever cut here.' }
  assert.equal(restoreMessage(message), 'none')
  assert.equal(message.mes, 'Nothing was ever cut here.')
})

test('revertAll and restorableCounts bucket restored, diverged, and clean records', async () => {
  const restorable = { mes: worked, swipes: [worked], swipe_id: 0, swipe_info: [{ extra: {} }] }
  await processMessage(restorable, scorer(['Her breath hitches', 'jaw tight']), settings, 1)
  const diverged = { mes: worked, swipes: [worked], swipe_id: 0, swipe_info: [{ extra: {} }] }
  await processMessage(diverged, scorer(['Her breath hitches', 'jaw tight']), settings, 1)
  diverged.mes = 'Changed since the cut.'
  const cleanText = 'He sets the cup down on the table.'
  const clean = { mes: cleanText, swipes: [cleanText], swipe_id: 0, swipe_info: [{ extra: {} }] }
  await processMessage(clean, scorer([]), settings, 1)
  const plain = { mes: 'Never processed at all.' }
  const messages = [restorable, diverged, clean, plain]

  assert.deepEqual(restorableCounts(messages), { restorable: 1, diverged: 1, clean: 1 })
  assert.equal(restorable.mes, workedResult)
  assert.equal(diverged.mes, 'Changed since the cut.')
  assert.notEqual(recordOf(restorable), null)
  assert.notEqual(recordOf(clean), null)

  assert.deepEqual(revertAll(messages), { restored: 1, skippedChanged: 1, clearedClean: 1 })
  assert.equal(restorable.mes, worked)
  assert.equal(recordOf(restorable), null)
  assert.equal(diverged.mes, 'Changed since the cut.')
  assert.notEqual(recordOf(diverged), null)
  assert.equal(clean.mes, cleanText)
  assert.equal(recordOf(clean), null)
  assert.equal(plain.mes, 'Never processed at all.')
})

// biome-ignore lint/complexity/noExcessiveLinesPerFunction: one scenario assertion sequence; splitting it would scatter the setup it verifies
test('processAll buckets cut, clean, failed, and recorded over eligible messages', async () => {
  const greeting = { mes: 'Greeting unique phrase opens the chat.' }
  const recordedText = 'Recorded unique phrase remains. Another sentence stays.'
  const recorded = {
    mes: recordedText,
    swipes: [recordedText],
    swipe_id: 0,
    swipe_info: [{ extra: {} }],
  }
  writeRecord(recorded, {
    original: recordedText,
    result: recordedText,
    cuts: [
      { kind: 'sentence', score: 0.9, removed: 'Recorded unique phrase remains.', span: [0, 31] },
    ],
    spans: [[0, 10]],
  })
  const cleanText = 'He sets the cup down on the table.'
  const clean = { mes: cleanText }
  const failedText = 'Boom unique phrase lands here.'
  const failed = { mes: failedText }
  const cuttable = { mes: worked, swipes: [worked], swipe_id: 0, swipe_info: [{ extra: {} }] }
  const messages = [greeting, recorded, clean, failed, cuttable]
  const calls = []
  const progress = []
  const counts = await silent(() =>
    processAll(messages, trackingScorer(calls), settings, {
      onProgress: (done, total) => progress.push([done, total]),
    }),
  )
  assert.deepEqual(counts, {
    cut: 1,
    clean: 1,
    failed: 1,
    recorded: 1,
    stopped: false,
    total: 4,
  })
  assert.deepEqual(progress, [
    [1, 4],
    [2, 4],
    [3, 4],
    [4, 4],
  ])
  assert.equal(
    calls.every((text) => !text.includes('Recorded unique phrase')),
    true,
  )
  assert.equal(
    calls.every((text) => !text.includes('Greeting unique phrase')),
    true,
  )
  assert.equal(greeting.mes, 'Greeting unique phrase opens the chat.')
  assert.equal(recordOf(greeting), null)
  assert.equal(failed.mes, failedText)
  assert.equal(recordOf(failed), null)
  assert.equal(clean.mes, cleanText)
  assert.notEqual(recordOf(clean), null)
  assert.equal(cuttable.mes, workedResult)
})

test('processAll stops between messages when cancelled', async () => {
  const greeting = { mes: 'Greeting unique phrase opens the chat.' }
  const first = { mes: worked, swipes: [worked], swipe_id: 0, swipe_info: [{ extra: {} }] }
  const second = { mes: worked, swipes: [worked], swipe_id: 0, swipe_info: [{ extra: {} }] }
  const third = { mes: worked, swipes: [worked], swipe_id: 0, swipe_info: [{ extra: {} }] }
  const progress = []
  let done = 0
  const counts = await processAll(
    [greeting, first, second, third],
    scorer(['Her breath hitches', 'jaw tight']),
    settings,
    {
      cancelled: () => done >= 1,
      onProgress: (d, total) => {
        done = d
        progress.push([d, total])
      },
    },
  )
  assert.deepEqual(counts, {
    cut: 1,
    clean: 0,
    failed: 0,
    recorded: 0,
    stopped: true,
    total: 3,
  })
  assert.deepEqual(progress, [[1, 3]])
  assert.equal(first.mes, workedResult)
  assert.equal(second.mes, worked)
  assert.equal(recordOf(second), null)
  assert.equal(third.mes, worked)
  assert.equal(recordOf(third), null)
})
