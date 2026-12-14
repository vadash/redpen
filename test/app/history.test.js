import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, fingerprintOf } from '../../src/cut/cut.js'
import {
  clearRecord,
  eligible,
  priorTexts,
  processAll,
  processMessage,
  recordOf,
  recutTargets,
  restorableCounts,
  restoreMessage,
  revertAll,
  writeRecord,
} from '../../src/app/history.js'
import { scorer } from '../scorer.js'

function trackingScorer(calls) {
  const base = scorer(['Her breath hitches', 'jaw tight'])
  const wrapped = (text) => {
    calls.push(text)
    if (text.includes('Boom')) throw new Error('model down')
    return base(text)
  }
  wrapped.udParse = base.udParse
  return wrapped
}

const PARSE_EXPLODED = /parse exploded/u

/** @param {string} marker Slice text whose parse fails with an asset-coded error. */
function assetScorer(marker) {
  const score = scorer(['Her breath hitches', 'jaw tight'])
  const real = score.udParse
  score.udParse = (/** @type {string[]} */ texts) => {
    if (texts.some((text) => text.includes(marker))) {
      const error = /** @type {Error & { code?: string }} */ (new Error('model asset missing'))
      error.code = 'REDPEN_ASSET'
      throw error
    }
    return real(texts)
  }
  return score
}

const settings = { ...DEFAULTS, useDefaultWords: false, customWords: '', maxCutFraction: 1 }
const worked = 'She crosses the room. Her breath hitches. He sets the cup down, jaw tight.'
const workedResult = 'She crosses the room. He sets the cup down.'

/** @param {string} text */
const msg = (text) => ({
  mes: text,
  swipes: [text],
  swipe_id: 0,
  extra: {},
  swipe_info: [{ extra: {} }],
})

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
  assert.ok(record)
  assert.equal(record.original, worked)
  assert.equal(record.result, workedResult)
  assert.deepEqual(
    [...record.cuts].sort((a, b) => a.span[0] - b.span[0]).map((c) => [c.kind, c.removed]),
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
})

test('a zero-cut reply is recorded as clean and clears unconditionally on restore', async () => {
  const text = 'He sets the cup down on the table.'
  const message = msg(text)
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
  message.mes = 'Edited after processing.'
  assert.equal(restoreMessage(message), 'clean-cleared')
  assert.equal(message.mes, 'Edited after processing.')
  assert.equal(recordOf(message), null)
})

test('a scorer failure applies nothing and records nothing', async () => {
  const text = 'like a legal gray area'
  const message = msg(text)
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
  const message = msg(worked)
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
  const message = msg(worked)
  const score = scorer(['Her breath hitches', 'jaw tight'], 0.95)
  const strict = { ...settings, threshold: 0.99 }
  assert.equal(await processMessage(message, score, strict, 1), 'clean')
  assert.notEqual(recordOf(message), null)
  const calls = []
  const counting = (text) => {
    calls.push(text)
    return score(text)
  }
  counting.udParse = score.udParse
  assert.equal(await processMessage(message, counting, strict, 1), 'recorded')
  assert.deepEqual(calls, [])
  assert.equal(await processMessage(message, score, { ...settings, threshold: 0.9 }, 1), 'cut')
  assert.equal(message.mes, workedResult)
  assert.equal(recordOf(message)?.original, worked)
})

test('a cut record re-scans from its original when settings change', async () => {
  const message = msg(worked)
  const score = scorer(['Her breath hitches', 'jaw tight'])
  assert.equal(await processMessage(message, score, settings, 1), 'cut')
  assert.equal(message.mes, workedResult)
  const strict = { ...settings, threshold: 1 }
  assert.equal(await processMessage(message, score, strict, 1), 'clean')
  assert.equal(message.mes, worked)
  assert.equal(recordOf(message)?.original, worked)
  assert.equal(await processMessage(message, score, strict, 1), 'recorded')
})

test('a clean record re-scans when customWords gains a phrase', async () => {
  const text = 'like a legal gray area'
  const message = msg(text)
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
  const message = msg(text)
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
  const swiped = msg(worked)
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
  swapping.udParse = base.udParse
  assert.equal(await processMessage(swiped, swapping, settings, 1), 'recorded')
  assert.equal(swiped.mes, fresh)
  assert.deepEqual(swiped.swipes, [worked, fresh])
  assert.equal(recordOf(swiped), null)
  assert.equal(swiped.extra.redpen, undefined)

  const editedText = 'The user rewrote this reply by hand.'
  const edited = msg(worked)
  let didEdit = false
  const editing = (text) => {
    if (!didEdit) {
      didEdit = true
      edited.mes = editedText
      edited.swipes[0] = editedText
    }
    return base(text)
  }
  editing.udParse = base.udParse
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

  const cuttable = msg(worked)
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

test('processAll stops at an asset error, keeps earlier cuts, and carries the error', async () => {
  const boom = 'Boom she puts the ledger down today now.'
  const messages = [msg('A greeting.'), msg(worked), msg(boom), msg(worked)]
  const counts = await processAll(messages, assetScorer('Boom'), {
    ...settings,
    customWords: 'ledger',
  })
  assert.equal(counts.cut, 1)
  assert.equal(counts.stopped, true)
  assert.equal(counts.total, 3)
  assert.equal(counts.error?.code, 'REDPEN_ASSET')
  assert.equal(messages[1].mes, workedResult)
  assert.equal(messages[2].mes, boom)
  assert.equal(messages[3].mes, worked)
})

test('processAll rethrows a non-asset parse error', async () => {
  const crashing = scorer([], 0.999, () => {
    throw new Error('parse exploded')
  })
  await assert.rejects(
    processAll([msg('A greeting.'), msg('She puts the ledger down today now.')], crashing, {
      ...settings,
      customWords: 'ledger',
    }),
    PARSE_EXPLODED,
  )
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

test('a fresh swipe does not inherit the previous swipe record, cloned slot or not', async () => {
  const first = msg(worked)
  await processMessage(first, scorer(['Her breath hitches', 'jaw tight']), settings, 1)
  const previous = recordOf(first)
  const fresh = 'He opens the book on the window seat now. Her breath hitches.'
  for (const slot of [{ extra: {} }, { extra: { redpen: { ...previous } } }]) {
    const message = {
      mes: fresh,
      swipes: [workedResult, fresh],
      swipe_id: 1,
      extra: { redpen: previous },
      swipe_info: [{ extra: { redpen: previous } }, slot],
    }
    assert.equal(recordOf(message), null)
    assert.equal(await processMessage(message, scorer(['Her breath hitches']), settings, 1), 'cut')
    assert.equal(message.mes, 'He opens the book on the window seat now.')
    assert.equal(message.swipes[0], workedResult)
    assert.equal(restoreMessage(message), 'restored')
    assert.equal(message.mes, fresh)
    assert.equal(message.swipes[0], workedResult)
  }
})

test('a hand-edited owner swipe keeps its record despite a later clone', async () => {
  const first = msg(worked)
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
  const message = msg(worked)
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

test('a continued reply after a blank-line original drops the appended leading space at the seam', async () => {
  const score = scorer([])
  const message = msg('She smiled today.\n\n')
  assert.equal(await processMessage(message, score, settings, 1), 'clean')
  assert.equal(recordOf(message)?.result, 'She smiled today.\n\n')
  message.mes = 'She smiled today.\n\n He nodded today.'
  message.swipes[0] = message.mes
  assert.equal(await processMessage(message, score, settings, 1, 'continue'), 'clean')
  assert.equal(recordOf(message)?.original, 'She smiled today.\n\nHe nodded today.')
  assert.equal(message.mes, 'She smiled today.\n\nHe nodded today.')
})

test('a continued hand-edited reply stays recorded and untouched', async () => {
  const score = scorer(['Her breath hitches', 'jaw tight'])
  const message = msg(worked)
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

test('diverged messages block restore, keep their record, and restore when forced', async () => {
  const message = msg(worked)
  await processMessage(message, scorer(['Her breath hitches', 'jaw tight']), settings, 1)
  assert.equal(recordOf(message)?.result, message.mes)
  message.mes = 'The user rewrote this reply.'
  assert.notEqual(recordOf(message)?.result, message.mes)
  assert.equal(restoreMessage(message), 'diverged')
  assert.equal(message.mes, 'The user rewrote this reply.')
  assert.equal(recordOf(message)?.cuts.length ?? 0, 2)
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
  const restorable = msg(worked)
  await processMessage(restorable, scorer(['Her breath hitches', 'jaw tight']), settings, 1)
  const diverged = msg(worked)
  await processMessage(diverged, scorer(['Her breath hitches', 'jaw tight']), settings, 1)
  diverged.mes = 'Changed since the cut.'
  const cleanText = 'He sets the cup down on the table.'
  const clean = msg(cleanText)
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

test('processAll buckets cut, clean, failed, and recorded over eligible messages', async () => {
  const greeting = { mes: 'Greeting unique phrase opens the chat.' }
  const recordedText = 'Recorded unique phrase remains. Another sentence stays.'
  const recorded = msg(recordedText)
  writeRecord(recorded, {
    original: recordedText,
    result: recordedText,
    cuts: [
      { kind: 'sentence', score: 0.9, removed: 'Recorded unique phrase remains.', span: [0, 31] },
    ],
    spans: [[0, 10]],
    fingerprint: fingerprintOf(settings),
  })
  const cleanText = 'He sets the cup down on the table.'
  const clean = { mes: cleanText }
  const failedText = 'Boom unique phrase lands here.'
  const failed = { mes: failedText }
  const cuttable = msg(worked)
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
  const first = msg(worked)
  const second = msg(worked)
  const third = msg(worked)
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

/** @param {string} result @param {Array<import('../../src/core/types.js').WhyHit> | null} hits @returns {{ mes: string, is_user: boolean }} */
function recordedMessage(result, hits, original = `${result} original tail`) {
  const message = { mes: result, is_user: false }
  writeRecord(message, {
    original,
    result,
    cuts: hits
      ? [
          {
            kind: 'scorch',
            removed: 'x',
            span: [0, 1],
            why: { hits, verdict: 'partial', guards: [] },
          },
        ]
      : [],
    spans: hits ? [[0, 1]] : [],
    fingerprint: 'stale',
  })
  return message
}

const fileHit = { text: 'filed', source: 'lemma', lemma: 'V:file', entry: 'lemma:V:file' }
const otherHit = { text: 'legal', source: 'word', entry: 'word:legal' }

test('recutTargets picks newest intersecting recorded messages, newest first', () => {
  const diverged = recordedMessage('diverged result', [fileHit])
  diverged.mes = 'hand edited after recording'
  const user = recordedMessage('user result', [fileHit])
  user.is_user = true
  const chat = [
    { mes: 'greeting words here' },
    recordedMessage('result one', [otherHit]),
    recordedMessage('result two', [fileHit]),
    user,
    diverged,
    recordedMessage('result clean', null),
    { mes: 'unrecorded words here' },
    recordedMessage('result six', [otherHit]),
    recordedMessage('result seven', [fileHit]),
  ]
  assert.deepEqual(
    recutTargets(chat, ['lemma:V:file']).map((target) => target.index),
    [8, 2],
  )
  assert.deepEqual(
    recutTargets(chat, ['file']).map((target) => target.index),
    [8, 2],
  )
  assert.deepEqual(recutTargets(chat, ['word:absent']), [])
})

test('recutTargets finds an old affected message when the caller scans the chat', () => {
  const chat = [
    { mes: 'greeting words here' },
    recordedMessage('old result', [fileHit]),
    ...Array.from({ length: 12 }, (_, at) => recordedMessage(`newer ${at}`, [otherHit])),
  ]
  assert.deepEqual(
    recutTargets(chat, ['lemma:V:file'], false, chat.length).map((target) => target.index),
    [1],
  )
})

test('recutTargets limits the window to the newest recorded messages', () => {
  const chat = [
    { mes: 'greeting words here' },
    ...Array.from({ length: 12 }, (_, at) => recordedMessage(`result ${at}`, [fileHit])),
  ]
  assert.deepEqual(
    recutTargets(chat, ['lemma:V:file']).map((target) => target.index),
    [12, 11, 10, 9, 8, 7, 6, 5, 4, 3],
  )
  assert.deepEqual(
    recutTargets(chat, ['lemma:V:file'], false, 3).map((target) => target.index),
    [12, 11, 10],
  )
})

test('recutTargets includes a pinned message outside the window, deduped and hit-filtered', () => {
  const diverged = recordedMessage('pinned diverged', [fileHit])
  diverged.mes = 'hand edited after recording'
  const chat = [
    { mes: 'greeting words here' },
    recordedMessage('pinned old', [fileHit]),
    diverged,
    recordedMessage('pinned clean old', null),
    ...Array.from({ length: 10 }, (_, at) => recordedMessage(`result ${at}`, [fileHit])),
  ]
  assert.deepEqual(
    recutTargets(chat, ['lemma:V:file'], false, 10, [1]).map((target) => target.index),
    [13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 1],
  )
  assert.deepEqual(
    recutTargets(chat, ['lemma:V:file'], false, 10, [3, 13, 2]).map((target) => target.index),
    [13, 12, 11, 10, 9, 8, 7, 6, 5, 4],
  )
})

test('recutTargets intersects a lemma hit via its bare word form', () => {
  const hit = { text: 'filed', source: 'lemma', lemma: 'V:file', entry: 'lemma:V:file' }
  const chat = [{ mes: 'greeting words here' }, recordedMessage('lemma result', [hit])]
  assert.deepEqual(
    recutTargets(chat, ['word:file']).map((target) => target.index),
    [1],
  )
})

test('recutTargets with restored rechecks unchanged messages and counts diverged records toward the window', () => {
  const diverged = recordedMessage('diverged result', [fileHit])
  diverged.mes = 'hand edited after recording'
  const chat = [
    { mes: 'greeting words here' },
    recordedMessage('result clean', null),
    recordedMessage('result other', [otherHit]),
    recordedMessage('result file', [fileHit]),
    diverged,
    { mes: 'unrecorded words here' },
  ]
  assert.deepEqual(
    recutTargets(chat, ['lemma:V:file'], true).map((target) => target.index),
    [3, 2, 1],
  )
  assert.deepEqual(
    recutTargets(chat, ['lemma:V:file'], true, 2).map((target) => target.index),
    [3],
  )
})

test('priorTexts takes the five nearest eligible replies before the target', () => {
  const reply = (text, extra = {}) => ({ mes: text, ...extra })
  const chat = [
    reply('greeting met his eyes'),
    reply('first eligible reply met his eyes'),
    reply('a user note', { is_user: true }),
    reply('second eligible reply'),
    reply('   '),
    reply('third eligible reply'),
    reply('fourth eligible reply'),
    reply('fifth eligible reply'),
    reply('sixth eligible reply'),
    reply('the target reply'),
  ]
  assert.deepEqual(priorTexts(chat, 9), [
    'second eligible reply',
    'third eligible reply',
    'fourth eligible reply',
    'fifth eligible reply',
    'sixth eligible reply',
  ])
  assert.deepEqual(priorTexts(chat, 1), [])
  assert.deepEqual(priorTexts(chat, 0), [])
})

test('temporary tics respect recent user phrasing during a whole-chat cut', async () => {
  const reply = 'The train stopped. Her thumb traced small circles. The doors opened.'
  for (const user of ['Her thumb traced idle circles.', 'The train slowed.']) {
    const messages = [
      { mes: 'Greeting.' },
      { mes: 'His thumb traces idle circles.' },
      { mes: 'Her thumb traced slow circles.' },
      { mes: 'His thumb tracing absent circles.' },
      { is_user: true, mes: user },
      { mes: reply },
    ]
    await processAll(messages, scorer([]), DEFAULTS)
    assert.equal(
      messages[5].mes,
      user.includes('thumb') ? reply : 'The train stopped. The doors opened.',
    )
  }
})

test('priorTexts counts a valid record original, displayed text otherwise', () => {
  const valid = {
    mes: 'cut result shown',
    swipes: ['cut result shown'],
    swipe_id: 0,
    extra: {},
    swipe_info: [{ extra: {} }],
  }
  writeRecord(valid, {
    original: 'pre-cut original met his eyes',
    result: 'cut result shown',
    cuts: [],
    spans: [],
  })
  const diverged = {
    mes: 'hand edited displayed text',
    swipes: ['hand edited displayed text'],
    swipe_id: 0,
    extra: {},
    swipe_info: [{ extra: {} }],
  }
  writeRecord(diverged, {
    original: 'stale original should not count',
    result: 'recorded result',
    cuts: [],
    spans: [],
  })
  const chat = [{ mes: 'greeting words' }, valid, diverged, { mes: 'target reply' }]
  assert.deepEqual(priorTexts(chat, 3), [
    'pre-cut original met his eyes',
    'hand edited displayed text',
  ])
})

test('processAll opens the repeat gate from earlier replies in the same batch', async () => {
  const gated = {
    ...DEFAULTS,
    useDefaultWords: true,
    customWords: '',
    opaqueTags: [],
    packClerical: false,
    packLegal: false,
    packCounting: false,
    packQuips: false,
    packMelodrama: false,
    packBody: true,
    packErotica: false,
  }
  const first = msg('He nods there. She met his eyes across the room.')
  const second = msg('He nods there. She met his eyes across the room.')
  const third = msg('He nods there. She met his eyes across the room.')
  const chat = [{ mes: 'greeting words' }, first, second, third]
  const counts = await processAll(chat, scorer([]), gated)
  assert.equal(first.mes, 'He nods there. She met his eyes across the room.')
  assert.equal(second.mes, 'He nods there.')
  assert.equal(third.mes, 'He nods there.')
  assert.deepEqual({ cut: counts.cut, clean: counts.clean }, { cut: 2, clean: 1 })
})
