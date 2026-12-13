import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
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
