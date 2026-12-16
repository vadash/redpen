import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildDebugReport } from '../../src/app/debug-review.js'
import { DEFAULTS } from '../../src/cut/cut.js'
import { scorer } from '../scorer.js'

const settings = { ...DEFAULTS, useDefaultWords: false, customWords: '' }
const greeting = { mes: 'Hello.' }
const REPEATED_RIBBON = /scarlet ribbon.*3.*2,4,5/iu

test('saved cuts and replay share the active swipe and keep the displayed prose once', async () => {
  const prefix = '[Private status]\nShe stays. '
  const original = `${prefix}He leaves. I counted.`
  const result = `${prefix}I counted.`
  const record = {
    original,
    result,
    cuts: [
      {
        kind: 'sentence',
        score: 0.98,
        removed: 'He leaves.',
        span: [prefix.length, prefix.length + 10],
      },
    ],
    spans: [[prefix.length, prefix.length + 10]],
  }
  const reply = {
    mes: result,
    swipe_id: 1,
    swipes: ['Inactive text.', result],
    swipe_info: [{}, { extra: { redpen: record } }],
  }
  const report = await buildDebugReport({
    chat: [greeting, reply],
    score: scorer([]),
    settings: DEFAULTS,
  })
  assert.ok(report)
  assert.ok(report.includes('## M2 S2'), report)
  assert.ok(report.includes('C1 model sentence 0.98'), report)
  assert.ok(report.includes('[He leaves.]'), report)
  assert.equal(report.split('She stays. I counted.').length - 1, 1, report)
  assert.ok(!report.includes('Private status'), report)
  assert.ok(report.includes('Would cut (Scorch'), report)
  assert.ok(!report.includes('Inactive text.'), report)
})

test('the report skips protected content and preserves prose and simulated speakers', async () => {
  const mes =
    '[Time: noon]\nShe waits. <details>Private tracker</details> He arrives.\n@a: Hi!\n@b: Hey!\n@a: Go!'
  const report = await buildDebugReport({ chat: [greeting, { mes }], score: scorer([]), settings })
  assert.ok(report)
  assert.ok(!report.includes('Private tracker') && !report.includes('Time: noon'), report)
  assert.ok(report.includes('She waits.') && report.includes('He arrives.'), report)
  assert.ok(report.includes('@b: Hey!'), report)
})

test('debug report identifies a tic once per reply and cites its messages', async () => {
  const chat = [
    greeting,
    { mes: 'She folded the scarlet ribbon. She folded the scarlet ribbon.' },
    { mes: 'She folded the scarlet ribbon.', is_user: true },
    { mes: 'She folded the scarlet ribbon.' },
    { mes: 'She folded the scarlet ribbon.' },
  ]
  const report = await buildDebugReport({ chat, score: scorer([]), settings })
  assert.ok(report)
  assert.match(report, REPEATED_RIBBON)
})

test('review distinguishes below-threshold narration from protected dialogue', async () => {
  const report = await buildDebugReport({
    chat: [greeting, { mes: 'Her breath hitches. "His breath hitches." She walks on.' }],
    score: scorer(['Her breath hitches', 'His breath hitches'], 0.9),
    settings,
  })
  assert.ok(report)
  assert.ok(report.includes('[near 0.900|Her breath hitches.]'), report)
  assert.ok(!report.includes('[near 0.900|His breath'), report)
})

test('review uses a valid pre-cut prior for repeat gates without exporting the original', async () => {
  const beat = 'She met his eyes across the room.'
  const reply = { mes: `He waits. ${beat}` }
  const score = scorer([])
  const first = await buildDebugReport({ chat: [greeting, reply], score, settings: DEFAULTS })
  assert.ok(first?.includes('- Repeat-gated'), first ?? '')
  const record = { original: `Private source. ${beat}`, result: 'He turns.', cuts: [], spans: [] }
  const prior = { mes: record.result, extra: { redpen: record } }
  const repeated = await buildDebugReport({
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
  const report = await buildDebugReport({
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
  const report = await buildDebugReport({
    chat: [greeting, { mes: `${whole} He sets the cup down on the table, jaw tight.` }],
    score: scorer([whole, 'jaw tight']),
    settings: { ...settings, maxCutFraction: 0.25 },
  })
  assert.ok(report?.includes(`[budget|${whole}]`), report ?? '')
})

test('review discards its report if the active swipe changes during analysis', async () => {
  const reply = { mes: 'She sits.', swipe_id: 0, swipes: ['She sits.', 'She stands.'] }
  const report = await buildDebugReport({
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
  const report = await buildDebugReport({ chat, score: scorer([]), settings: DEFAULTS })
  assert.ok(report)
  assert.ok(
    report.includes('2 displayed replies · 1 unchanged on replay · 1 with new cuts'),
    report,
  )
  assert.ok(report.includes('After replay: He waits.'), report)
  assert.deepEqual(chat, before)
})

test('surviving phrase counts include earlier replies outside the suggestion window', async () => {
  const chat = [
    greeting,
    { mes: 'She folded the scarlet ribbon.' },
    { mes: 'She drops the scarlet ribbon.' },
    { mes: 'She picks up the scarlet ribbon.' },
    ...Array.from({ length: 10 }, (_, n) => ({ mes: `Room ${n}.` })),
  ]
  const report = await buildDebugReport({ chat, score: scorer([]), settings })
  assert.ok(report?.includes('scarlet ribbon | 3/0/0 | 2,3,4'), report ?? '')
})

test('the survivor ranking separates character voice, gestures and props and collapses overlapping fragments', async () => {
  const chat = [
    greeting,
    { mes: 'Meet me in the cul de sac. Private request.', is_user: true },
    { mes: 'She enters the cul de sac. Her chest heaves. "Blue skies!"' },
    { mes: 'He leaves the cul de sac. His chest heaves. "Blue skies!"' },
    { mes: 'They cross the cul de sac. Her chest heaves. "Blue skies!"' },
  ]
  const report = await buildDebugReport({ chat, score: scorer([]), settings })
  assert.ok(report)
  const [table] = report.split('## Suggested tics')
  assert.ok(table.includes('### Recurring physical reactions\n\n- chest heaves'), table)
  assert.ok(table.includes('### Dialogue habits\n\n- Blue skies'), table)
  assert.ok(table.includes('### Scene vocabulary\n\n- cul de sac'), table)
  assert.ok(!table.includes('- cul de |') && !table.includes('- de sac |'), table)
  assert.ok(!report.includes('Private request.'))
})

test('the report counts user overlap without exposing user messages and keeps recurring ambient sounds for review', async () => {
  const chat = [
    greeting,
    { mes: 'I use a coffee table only on Tuesdays.', is_user: true },
    { mes: 'Somewhere a door rattles. A coffee table.' },
    { mes: 'Somewhere a phone vibrates. The coffee table.' },
    { mes: 'Somewhere a dog barks. The coffee table.' },
  ]
  const report = await buildDebugReport({ chat, score: scorer([]), settings })
  assert.ok(report?.includes('somewhere + background sound | 3/'), report ?? '')
  assert.ok(report?.includes('coffee table | 3/3/1 | 3,4,5'), report ?? '')
  assert.ok(!report?.includes('Tuesdays'))
})

test('the report identifies recurring dialogue intensifiers without suggesting a global ban', async () => {
  const chat = [
    greeting,
    ...['cold', 'dark', 'loud', 'late', 'warm', 'quiet'].map((word) => ({
      mes: `"It’s literally ${word}."`,
    })),
  ]
  const report = await buildDebugReport({ chat, score: scorer([]), settings })
  assert.ok(report?.includes('literally | 6/'), report ?? '')
})

test('review surfaces model guard counts and unclosed non-opaque tag warnings', async () => {
  const blinded =
    'She opens the door. <hotpink>He walks across the room, sets down the heavy bag, and speaks without pausing once.'
  const protectedOpaque =
    'She opens the door. <details>This long opaque block is intentionally opaque and should not warn.'
  const action = 'She crosses the room, and stays there.'
  const chat = [greeting, { mes: `${action} ${blinded}` }, { mes: protectedOpaque }]
  const report = await buildDebugReport({
    chat,
    score: scorer(['and stays there'], 0.97),
    settings,
  })
  assert.ok(report)
  assert.ok(report.includes('model guards: tailDropsClause=1'), report)
  assert.ok(report.includes('## Unclosed-tag warnings'), report)
  assert.ok(report.includes('- M2 <hotpink> blinds '), report)
  assert.ok(report.includes('- Unclosed tag warning: <hotpink> blinds '), report)
  assert.ok(!report.includes('<details> blinds'), report)
})
