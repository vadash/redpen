import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildDebugExport } from '../../src/app/debug-export.js'
import {
  processMessage,
  priorTexts,
  recordsOf,
  restoreMessage,
  writeRecord,
} from '../../src/app/history.js'
import { DEFAULTS } from '../../src/cut/cut.js'
import { scorer } from '../scorer.js'

const original = 'He nods there. She met his eyes across the room.'
const settings = {
  ...DEFAULTS,
  packClerical: false,
  packLegal: false,
  packCounting: false,
  packQuips: false,
  packMelodrama: false,
  packBody: true,
  packErotica: false,
}

for (const state of ['unprocessed', 'restored', 'diverged', 'valid']) {
  test(`repeat-source export quotes the ${state} prior used by the gate`, async () => {
    const prior = { mes: original }
    if (state !== 'unprocessed') {
      writeRecord(prior, {
        original: state === 'diverged' ? 'The stale original has no repeated beat.' : original,
        result: 'He nods there.',
        cuts: [{ kind: 'sentence', removed: 'She met his eyes across the room.', span: [15, 46] }],
        spans: [[15, 46]],
      })
      if (state === 'restored') restoreMessage(prior, true)
      if (state === 'valid') prior.mes = 'He nods there.'
    }
    const chat = [{ mes: 'Greeting.' }, prior, { mes: original }]
    assert.equal(
      await processMessage(chat[2], scorer([]), settings, 2, undefined, priorTexts(chat, 2)),
      'cut',
    )
    const doc = buildDebugExport({ items: recordsOf(chat), settings, messages: 2 })
    assert.ok(doc.includes('body/repeat@msg1 pattern:'), doc)
    assert.ok(doc.includes('← "He nods there. She met his eyes across the room."'), doc)
    assert.equal(doc.includes('stale original'), false)
  })
}
