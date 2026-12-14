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
import { scorch, scorer } from '../scorer.js'

test('repeat-source export finds an inflected typed lemma in the prior', () => {
  const prior = 'She invoices the visitor before the door closes.'
  const current = 'She invoiced the visitor before the door closed.'
  const doc = buildDebugExport({
    items: [
      { messageIndex: 1, swipeIndex: 0, priorText: prior, record: null },
      {
        messageIndex: 2,
        swipeIndex: 0,
        priorText: current,
        record: {
          original: current,
          result: 'She waits.',
          spans: [[0, current.length]],
          cuts: [
            {
              kind: 'scorch',
              removed: current,
              span: [0, current.length],
              why: {
                hits: [
                  {
                    text: 'invoiced',
                    source: 'lemma',
                    entry: 'lemma:V:invoice',
                    lemma: 'V:invoice',
                    repeatFrom: 0,
                  },
                ],
                verdict: 'whole',
                guards: [],
              },
            },
          ],
        },
      },
    ],
    settings: DEFAULTS,
    messages: 2,
  })
  assert.ok(doc.includes('← "She invoices the visitor'), doc)
})

test('cross-sentence previews stay raw while live cleanup preserves the later sentence', async () => {
  const original = 'He waits there. "NO. No no no, I was THERE when you opened the door."'
  const result = await scorch(original, { customWords: '/\\bno[.!?]?\\s+no\\s+no\\s+no\\b/iu' })
  const doc = buildDebugExport({
    items: [
      {
        messageIndex: 1,
        swipeIndex: 0,
        priorText: original,
        record: { original, result: result.text, cuts: result.cuts, spans: result.spans },
      },
    ],
    settings: DEFAULTS,
    messages: 1,
  })
  assert.equal(result.text, 'He waits there. "I was THERE when you opened the door."')
  assert.ok(doc.includes('→ """'), doc)
})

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

test('repeat-source export shows the earlier wording when a related tic opened the gate', async () => {
  const prior = { mes: 'His breath hitched when the phone rang twice.' }
  const reply = { mes: 'Her breath caught in her throat. He sat down.' }
  const chat = [{ mes: 'Greeting.' }, prior, reply]
  await processMessage(reply, scorer([]), settings, 2, undefined, priorTexts(chat, 2))
  const doc = buildDebugExport({ items: recordsOf(chat), settings, messages: 2 })
  assert.ok(doc.includes('body/repeat@msg1 pattern:'), doc)
  assert.ok(doc.includes('← "His breath hitched'), doc)
})

test('repeat-source export distinguishes a repeat in the same reply', async () => {
  const reply = { mes: 'She met his eyes. She met his eyes. He sat down.' }
  const chat = [{ mes: 'Greeting.' }, reply]
  await processMessage(reply, scorer([]), settings, 1)
  const doc = buildDebugExport({ items: recordsOf(chat), settings, messages: 1 })
  assert.ok(doc.includes('body/repeat@same-reply pattern:'), doc)
})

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
