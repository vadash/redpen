import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildDebugReport } from '../../src/app/debug-review.js'
import { DEFAULTS } from '../../src/cut/cut.js'
import { scorer } from '../scorer.js'

const greeting = { mes: 'Welcome.' }
const settings = { ...DEFAULTS, useDefaultWords: false, customWords: '' }

test('tracker-only replay reports the omission without repeating unchanged prose', async () => {
  const note = `<details><summary>GM'S NOTEBOOK</summary>- [T] Interview recorded, now on file.</details>`
  const tracker = `<internal_states><details><summary>INTERNAL STATES</summary>${note}</details></internal_states>`
  const report = await buildDebugReport({
    chat: [greeting, { mes: `She waits. ${tracker}` }],
    settings: { ...DEFAULTS, cleanTrackers: true },
    score: scorer([]),
  })
  assert.ok(report)
  assert.ok(report.includes('Would cut') && report.includes('now on file'), report)
  assert.ok(!report.includes('Interview recorded') && !report.includes('After replay:'), report)
})

test('saved tracker cuts keep field context when cleaning blanks the masked view', async () => {
  const note = `<details><summary>GM'S NOTEBOOK</summary>- [T] Private tape growing, confessions now on file.</details>`
  const tracker = `<internal_states><details><summary>INTERNAL STATES</summary>${note}</details></internal_states>`
  const original = `She waits. ${tracker}`
  const start = original.indexOf('now on file')
  const record = {
    original,
    result: original.replace('now on file', ''),
    cuts: [
      {
        kind: 'scorch',
        removed: 'now on file',
        span: [start, start + 'now on file'.length],
      },
    ],
    spans: [[start, start + 'now on file'.length]],
  }
  const report = await buildDebugReport({
    chat: [greeting, { mes: original, extra: { redpen: record } }],
    settings: { ...DEFAULTS, cleanTrackers: true, useDefaultWords: false, customWords: '' },
    score: scorer([]),
  })
  assert.ok(report)
  assert.ok(report.includes('confessions [now on file]'), report)
})

test('dialogue concentration separates repeated uses, reply streaks and disposable syntax', async () => {
  const chat = [
    greeting,
    { mes: '"It is literally cold. I literally mean it. It is literally dark."' },
    { mes: 'Literally twice. Literally private.', is_user: true },
    { mes: '"It is literally late."' },
    { mes: '"It is literally warm?"' },
    { mes: 'She literally left.' },
    { mes: '"It is literally quiet. It is literally hot."' },
    { mes: '"It is literally bright."' },
    { mes: '"It is literally loud."' },
  ]
  const report = await buildDebugReport({ chat, settings, score: scorer([]) })
  assert.ok(report)
  assert.ok(report.includes('literally | 6/6/1 | 2,4,5,7,8,9'), report)
  assert.ok(
    report.includes('9 uses · 2 multi · peak 3 · streak 3 · 2 user uses · 7 removable'),
    report,
  )
  assert.ok(!report.includes('Literally private.'))
})

test('surviving sequences group punctuation variants and standalone declarations by family', async () => {
  const chat = [
    greeting,
    { mes: '"That’s the rule now, I just decided."' },
    { mes: '"That’s canon forever now…"' },
    { mes: '"I literally do not make the rules! I just enforce them."' },
    { mes: '"Three times—I counted!"' },
    { mes: 'Twice. I counted. <internal_states>"New rule. No appeals."</internal_states>' },
  ]
  const report = await buildDebugReport({
    chat,
    settings: { ...settings, scorchOpaque: true, opaqueTags: [] },
    score: scorer([]),
  })
  assert.ok(report)
  assert.ok(
    report.includes(
      '### Invented authority\n- M2 That’s the rule now, I just decided.\n- M3 That’s canon forever now…\n- M4 I literally do not make the rules! I just enforce them.',
    ),
    report,
  )
  assert.ok(report.includes('### Counting\n- M5 Three times—I counted!'), report)
  assert.ok(!report.includes('No appeals.'), report)
})

test('second-pass damage highlights a lost sentence boundary only on a saved cut reply', async () => {
  const mes =
    '"Your coat reminds me of my favorite childhood detective and I’m keeping it. Dinner is ready."'
  const original = `He sighed. ${mes}`
  const record = {
    original,
    result: mes,
    cuts: [{ kind: 'sentence', score: 0.99, removed: 'He sighed.', span: [0, 10] }],
    spans: [[0, 10]],
  }
  const report = await buildDebugReport({
    chat: [greeting, { mes, extra: { redpen: record } }, { mes }],
    settings: { ...settings, customWords: '/and I’m keeping it\\./iu', scorchFallback: 1 },
    score: scorer([]),
  })
  assert.ok(report)
  const [summary] = report.split('## Frequent phrases')
  assert.ok(summary.includes('## Second-pass damage review'), summary)
  assert.ok(summary.includes('Join risk:'), summary)
  assert.ok(summary.includes('- M2 [join risk] and I’m keeping it.'), report)
  assert.ok(!summary.includes('- M3 '), summary)
  assert.ok(summary.includes('1 with new cuts and no saved cuts'), summary)
})
test('second-pass damage separates benign new cuts from join damage', async () => {
  const mes = 'Alpha beta. Obvious slop.'
  const original = `He sighed. ${mes}`
  const record = {
    original,
    result: mes,
    cuts: [{ kind: 'sentence', score: 0.99, removed: 'He sighed.', span: [0, 10] }],
    spans: [[0, 10]],
  }
  const report = await buildDebugReport({
    chat: [greeting, { mes, extra: { redpen: record } }, { mes }],
    settings: { ...settings, customWords: '/Obvious slop\\./iu', scorchFallback: 1 },
    score: scorer([]),
  })
  assert.ok(report)
  const [summary] = report.split('## Frequent phrases')
  assert.ok(summary.includes('Benign new cuts:'), summary)
  assert.ok(summary.includes('- M2 Obvious slop.'), summary)
  assert.ok(!summary.includes('[join risk] Obvious slop.'), summary)
})
test('single-word dialogue habits display in lowercase', async () => {
  const chat = [
    greeting,
    { mes: '"It is LITERALLY cold."' },
    ...Array.from({ length: 5 }, () => ({ mes: '"It is literally cold."' })),
  ]
  const report = await buildDebugReport({ chat, settings, score: scorer([]) })
  assert.ok(report)
  assert.ok(report.includes('### Dialogue habits\n\n- literally | 6/'), report)
  assert.ok(!report.includes('- LITERALLY |'), report)
})
