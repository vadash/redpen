import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildMissedExport } from '../../src/app/missed-export.js'
import { DEFAULTS } from '../../src/cut/cut.js'
import { scorer } from '../scorer.js'

const settings = { ...DEFAULTS, useDefaultWords: false, customWords: '' }
const greeting = { mes: 'Hello.' }
const REPEATED_RIBBON = /scarlet ribbon.*3 replies.*2, 4, 5/iu

test('missed report identifies a tic once per reply and cites its messages', async () => {
  const chat = [
    greeting,
    { mes: 'She folded the scarlet ribbon. She folded the scarlet ribbon.' },
    { mes: 'She folded the scarlet ribbon.', is_user: true },
    { mes: 'She folded the scarlet ribbon.' },
    { mes: 'She folded the scarlet ribbon.' },
  ]
  const report = await buildMissedExport({ chat, score: scorer([]), settings })
  assert.ok(report)
  assert.match(report, REPEATED_RIBBON)
})

test('review distinguishes below-threshold narration from protected dialogue', async () => {
  const report = await buildMissedExport({
    chat: [greeting, { mes: 'Her breath hitches. "His breath hitches." She walks on.' }],
    score: scorer(['Her breath hitches', 'His breath hitches'], 0.9),
    settings,
  })
  assert.ok(report)
  const findings = report.split('\n').filter((line) => line.startsWith('- Below threshold'))
  assert.equal(findings.length, 1, report)
  assert.ok(findings[0].includes('0.900') && findings[0].includes('Her breath'), report)
  assert.ok(!findings[0].includes('His breath'), report)
})

test('review uses a valid pre-cut prior for repeat gates without exporting the original', async () => {
  const beat = 'She met his eyes across the room.'
  const reply = { mes: `He waits. ${beat}` }
  const score = scorer([])
  const first = await buildMissedExport({ chat: [greeting, reply], score, settings: DEFAULTS })
  assert.ok(first?.includes('- Repeat-gated'), first ?? '')
  const record = { original: `Private source. ${beat}`, result: 'He turns.', cuts: [], spans: [] }
  const prior = { mes: record.result, extra: { redpen: record } }
  const repeated = await buildMissedExport({
    chat: [greeting, prior, reply],
    score,
    settings: DEFAULTS,
  })
  assert.ok(repeated)
  assert.ok(repeated.includes('Would cut (Scorch'), repeated)
  assert.ok(!repeated.includes('Private source'), repeated)
})

test('review separates the first gated beat from later cuts in one reply', async () => {
  const beat = 'She met his eyes across the room.'
  const report = await buildMissedExport({
    chat: [greeting, { mes: `He waits. ${beat} ${beat} ${beat}` }],
    score: scorer([]),
    settings: DEFAULTS,
  })
  assert.ok(report)
  assert.ok(report.includes('Repeat-gated (first occurrence): She met his eyes'), report)
  assert.equal(report.split('- Would cut (Scorch').length - 1, 1, report)
})

test('review explains when model confidence passes but the cut budget is exhausted', async () => {
  const whole =
    'Her breath hitches and her heart pounds loudly against her ribs while her jaw clenches.'
  const report = await buildMissedExport({
    chat: [greeting, { mes: `${whole} He sets the cup down on the table, jaw tight.` }],
    score: scorer([whole, 'jaw tight']),
    settings: { ...settings, maxCutFraction: 0.25 },
  })
  assert.ok(report?.includes(`Cut budget reached: ${whole}`), report ?? '')
})

test('review discards its report if the active swipe changes during analysis', async () => {
  const reply = { mes: 'She sits.', swipe_id: 0, swipes: ['She sits.', 'She stands.'] }
  const report = await buildMissedExport({
    chat: [greeting, reply],
    settings,
    score: scorer([]),
    progress: () => {
      reply.swipe_id = 1
      reply.mes = reply.swipes[1]
      return Promise.resolve()
    },
  })
  assert.equal(report, null)
})

test('reports the replay remainder and distinguishes existing cuts from additional cuts', async () => {
  const text = 'He waits. I counted.'
  const chat = [greeting, { mes: 'She folds the map.' }, { mes: text }]
  const before = structuredClone(chat)
  const report = await buildMissedExport({ chat, score: scorer([]), settings: DEFAULTS })
  assert.ok(report)
  assert.ok(
    report.includes('2 displayed replies · 1 unchanged on replay · 1 with new cuts'),
    report,
  )
  assert.ok(report.includes('After replay\n\n```\nHe waits.\n```'), report)
  assert.deepEqual(chat, before)
})

test('surviving phrase counts include earlier replies outside the suggestion window', async () => {
  const chat = [
    greeting,
    { mes: 'She folded the scarlet ribbon.' },
    { mes: 'She folds the scarlet ribbon.' },
    { mes: 'She folded the scarlet ribbon.' },
    ...Array.from({ length: 10 }, (_, n) => ({ mes: `Room ${n}.` })),
  ]
  const report = await buildMissedExport({ chat, score: scorer([]), settings })
  assert.ok(report?.includes('scarlet ribbon · 3 replies · Messages 2, 3, 4'), report ?? '')
})

test('similarity ranks only surviving narration and never changes the replay result', async () => {
  const score = Object.assign(scorer([]), {
    embed: (texts) =>
      Promise.resolve(
        texts.map((body) => Float32Array.from(body.includes('window') ? [0, 1] : [1, 0])),
      ),
  })
  const text =
    'Her breath hitches. "His jaw tightens." <details>Private.</details> She opens the window.'
  const report = await buildMissedExport({ chat: [greeting, { mes: text }], score, settings })
  assert.ok(report)
  const similar = report.split('\n').filter((line) => line.startsWith('- Similar narration'))
  assert.equal(similar.length, 1, report)
  assert.ok(similar[0].includes('Her breath hitches.'), report)
  assert.ok(!similar[0].includes('His jaw') && !similar[0].includes('Private'), report)
  assert.ok(report.includes('1 unchanged on replay'), report)
})
