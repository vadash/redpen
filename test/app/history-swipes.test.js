import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  processAll,
  processMessage,
  recordOf,
  restoreMessage,
  stateOf,
  writeRecord,
} from '../../src/app/history.js'
import { DEFAULTS } from '../../src/cut/cut.js'
import { scorer } from '../scorer.js'

const original = 'She crosses the room. Her breath hitches.'
const result = 'She crosses the room.'
const fresh = 'He opens the book on the window seat now.'

function clonedMessage(cut = true) {
  const record = {
    original: cut ? original : result,
    result,
    cuts: cut ? [{ kind: 'sentence', removed: 'Her breath hitches.', span: [22, 41] }] : [],
    spans: cut ? [[22, 41]] : [],
  }
  return {
    mes: result,
    swipes: [result, fresh, result, 'Another independent result.'],
    swipe_id: 0,
    extra: { redpen: record },
    swipe_info: [
      { extra: { redpen: record, keep: 'owner' } },
      { extra: { redpen: structuredClone(record), keep: 'clone' } },
      { extra: { redpen: structuredClone(record) } },
      { extra: {} },
    ],
  }
}

for (const cut of [true, false]) {
  test(`restoring a ${cut ? 'cut' : 'clean'} owner never promotes its stale swipe clone`, async () => {
    const message = clonedMessage(cut)
    assert.equal(restoreMessage(message), cut ? 'restored' : 'clean-cleared')
    message.swipe_id = 1
    message.mes = fresh
    assert.equal(stateOf(message).state, 'none')
    assert.equal(restoreMessage(message, true), 'none')
    assert.equal(message.mes, fresh)
    assert.equal(message.swipe_info[1].extra.keep, 'clone')
    assert.equal(
      await processMessage(message, scorer([]), { ...DEFAULTS, useDefaultWords: false }, 1),
      'clean',
    )
    assert.equal(recordOf(message)?.original, fresh)

    message.swipe_id = 2
    message.mes = result
    assert.equal(recordOf(message)?.original, cut ? original : result)
    assert.equal(restoreMessage(message), cut ? 'restored' : 'clean-cleared')
    assert.equal(message.mes, cut ? original : result)
  })
}

test('restoring an owner preserves a separately processed later swipe', () => {
  const message = clonedMessage()
  message.swipe_id = 1
  message.mes = fresh
  writeRecord(message, { original: fresh, result: fresh, cuts: [], spans: [] })
  message.swipe_id = 0
  message.mes = result
  assert.equal(restoreMessage(message), 'restored')
  message.swipe_id = 1
  message.mes = fresh
  assert.equal(recordOf(message)?.original, fresh)
})

const active = 'Her breath caught. She opens the window.'
const variant = 'His breath hitched. He sits down.'
const other = 'She forgot how to breathe. The door swings open.'

test('two distinct alternate swipes establish a family without modifying either source', async () => {
  const alternate = { original: variant, result: 'He sits down.', cuts: [], spans: [] }
  const message = {
    mes: active,
    swipe_id: 1,
    swipes: [alternate.result, active, other],
    swipe_info: [{ extra: { redpen: alternate } }, {}, {}],
  }
  const before = structuredClone(message)
  await processAll([{ mes: 'Hello' }, message], scorer([]), DEFAULTS)
  assert.equal(message.mes, 'She opens the window.')
  assert.equal(recordOf(message)?.cuts[0].why?.hits[0].repeatSwipes, 2)
  assert.deepEqual(message.swipes, [alternate.result, message.mes, other])
  assert.deepEqual(message.swipe_info[0], before.swipe_info[0])
  assert.deepEqual(message.swipe_info[2], before.swipe_info[2])
  assert.ok(!JSON.stringify(recordOf(message)).includes('The door swings open'))
  message.swipes[2] = 'He lifted his suitcase.'
  await processAll([{ mes: 'Hello' }, message], scorer([]), DEFAULTS)
  assert.equal(message.mes, active)
})

test('one alternate, duplicates, hidden text and unrelated beats cannot establish a habit', async () => {
  for (const second of [variant, active, `<details>${other}</details>`, 'She met his eyes.']) {
    const message = { mes: active, swipes: [active, variant, second], swipe_id: 0 }
    await processAll([{ mes: 'Hello' }, message], scorer([]), DEFAULTS)
    assert.equal(message.mes, active)
  }
})

test('prior hit on one repeat key does not skip swipe voting for another unmet key', async () => {
  const prior = { mes: 'Her breath hitched as the bell rang.' }
  const reply = 'Her breath caught. She met his eyes across the room. He opens the window.'
  const swipeA = 'His gaze flicked up toward the door. He sits down.'
  const swipeB = 'Her eyes darted toward the stairs. He stands up.'
  const message = { mes: reply, swipes: [reply, swipeA, swipeB], swipe_id: 0 }
  await processAll([{ mes: 'Hello' }, prior, message], scorer([]), DEFAULTS)
  assert.equal(message.mes, 'He opens the window.')
})

test('alternate swipes split across word and lemma variants still combine into two votes', async () => {
  const reply = 'Her ministrations eased his pain today. He opens the window.'
  const swipeA = 'His ministrations eased her pain back then. He sits down.'
  const swipeB = 'Her ministration eased his pain yesterday. He stands up.'
  const message = { mes: reply, swipes: [reply, swipeA, swipeB], swipe_id: 0 }
  await processAll([{ mes: 'Hello' }, message], scorer([]), DEFAULTS)
  assert.equal(message.mes, 'He opens the window.')
})
