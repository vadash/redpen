import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applySettings, cutWhy, cutsBody, ensureTicListsOf, ticListsOf } from '../src/ui-helpers.js'
import { DEFAULT_OPAQUE, DEFAULT_WORDS, effectiveOpaqueTags, splitList } from '../src/lists.js'

const INITIAL = { enabled: true, threshold: 0.95, useDefaultWords: true, customWords: '' }
const LEGACY = ['keepOriginal', 'skipDialogue', 'notify']

test('applySettings splits a full legacy words wall into defaults plus extras', () => {
  const wall = [...splitList(DEFAULT_WORDS), 'my tsar phrase'].join('\n')
  const { merged, migrated } = applySettings({ words: wall }, { ...INITIAL }, LEGACY)
  assert.equal(migrated, true)
  assert.equal(merged.words, undefined)
  assert.equal(merged.useDefaultWords, true)
  assert.equal(merged.customWords, 'my tsar phrase')
  assert.equal(merged.threshold, 0.95)
})

test('applySettings keeps a pared-down words wall as custom words', () => {
  const { merged, migrated } = applySettings({ words: 'legal\ncanon' }, { ...INITIAL }, LEGACY)
  assert.equal(migrated, true)
  assert.equal(merged.useDefaultWords, false)
  assert.equal(merged.customWords, 'legal\ncanon')
})

test('applySettings deletes legacy keys and undefined shadows', () => {
  const current = { keepOriginal: true, threshold: undefined, customWords: 'x' }
  const { merged, migrated } = applySettings(current, { ...INITIAL }, LEGACY)
  assert.equal(migrated, true)
  assert.equal('keepOriginal' in merged, false)
  assert.equal(merged.threshold, 0.95)
  assert.equal(merged.customWords, 'x')
})

test('applySettings leaves a clean stored object unmigrated', () => {
  const { merged, migrated } = applySettings({ customWords: 'y' }, { ...INITIAL }, LEGACY)
  assert.equal(migrated, false)
  assert.equal(merged.customWords, 'y')
  assert.equal(merged.enabled, true)
})

test('applySettings splits a stored opaqueTags wall and effectiveOpaqueTags resolves packs', () => {
  const initial = { ...INITIAL, useDefaultOpaqueTags: true, customOpaqueTags: '' }
  const wall = [...splitList(DEFAULT_OPAQUE), 'my_hud'].join('\n')
  const { merged, migrated } = applySettings({ opaqueTags: wall }, { ...initial }, LEGACY)
  assert.equal(migrated, true)
  assert.equal(merged.opaqueTags, undefined)
  assert.equal(merged.useDefaultOpaqueTags, true)
  assert.equal(merged.customOpaqueTags, 'my_hud')
  assert.ok(effectiveOpaqueTags(merged).includes('internal_states'))
  assert.ok(effectiveOpaqueTags(merged).includes('my_hud'))
  assert.deepEqual(effectiveOpaqueTags({ opaqueTags: 'bond' }), ['bond'])
  assert.deepEqual(effectiveOpaqueTags({ useDefaultOpaqueTags: false, customOpaqueTags: 'bond' }), [
    'bond',
  ])
})

test('cutsBody wraps spans, escapes markup, and clamps overlaps', () => {
  /** @type {[number, number][]} */
  const spans = [
    [2, 9],
    [5, 12],
  ]
  const record = { original: 'a <legal> word here', spans }
  assert.equal(
    cutsBody(record),
    'a <span class="redpen-deleted">&lt;legal&gt;</span><span class="redpen-deleted"> wo</span>rd here',
  )
  assert.equal(cutsBody({ original: 'plain & simple', spans: [] }), 'plain &amp; simple')
})

test('cutsBody with cuts adds reason titles and a numbered why list in span order', () => {
  const original = 'smelled legal ozone. Whole slop sentence here.'
  const record = {
    original,
    spans: /** @type {[number, number][]} */ ([
      [0, 7],
      [8, 13],
      [21, 46],
    ]),
    cuts: /** @type {import('../src/types.js').Cut[]} */ ([
      {
        kind: 'sentence',
        score: 0.967,
        removed: 'Whole slop sentence here.',
        span: /** @type {[number, number]} */ ([21, 46]),
      },
      {
        kind: 'scorch',
        removed: 'legal',
        span: /** @type {[number, number]} */ ([8, 13]),
        why: { hits: [{ text: 'legal', source: 'word' }], verdict: 'whole', guards: ['fraction'] },
      },
      {
        kind: 'scorch',
        removed: 'smelled',
        span: /** @type {[number, number]} */ ([0, 7]),
        why: {
          hits: [{ text: 'smelled', source: 'lemma', lemma: 'V:smell' }],
          verdict: 'partial',
          guards: [],
        },
      },
    ]),
  }
  assert.equal(
    cutsBody(record),
    '<span class="redpen-deleted" title="#1 Scorch partial: &quot;smelled&quot; (lemma smell)">smelled</span>' +
      ' <span class="redpen-deleted" title="#2 Scorch whole: &quot;legal&quot; — listed words take most of it">legal</span>' +
      ' ozone. ' +
      '<span class="redpen-deleted" title="#3 Model whole sentence (97%)">Whole slop sentence here.</span>' +
      '<ol class="redpen-cuts-why">' +
      '<li>&quot;smelled&quot; — Scorch partial: &quot;smelled&quot; (lemma smell)</li>' +
      '<li>&quot;legal&quot; — Scorch whole: &quot;legal&quot; — listed words take most of it</li>' +
      '<li>&quot;Whole slop sentence here.&quot; — Model whole sentence (97%)</li>' +
      '</ol>',
  )
})

test('cutWhy formats structural and regex hits, unknown guards, and scoreless model kinds', () => {
  assert.equal(
    cutWhy({
      kind: 'scorch',
      removed: 'white knuckles',
      span: [0, 15],
      why: {
        hits: [{ text: 'white knuckles', source: 'structural' }],
        verdict: 'whole',
        guards: ['hud-capped', 'mystery'],
      },
    }),
    'Scorch whole: "white knuckles" (structural trope) — capped to matched words in a HUD; mystery',
  )
  assert.equal(
    cutWhy({
      kind: 'scorch',
      removed: 'strike',
      span: [0, 6],
      why: { hits: [{ text: 'strike', source: 'regex' }], verdict: 'partial', guards: [] },
    }),
    'Scorch partial: "strike" (pattern)',
  )
  assert.equal(cutWhy({ kind: 'tail', removed: 'and more', span: [4, 12] }), 'Model tail')
  assert.equal(
    cutWhy({ kind: 'head', removed: 'raw opening', span: [0, 11], score: 0.5 }),
    'Model head (50%)',
  )
})

test('ticListsOf defaults missing or malformed lists to empty', () => {
  assert.deepEqual(ticListsOf(undefined), { dismissed: [], adopted: [] })
  assert.deepEqual(
    ticListsOf(/** @type {any} */ ({ redpen: { dismissed: 'no', adopted: ['x'] } })),
    { dismissed: [], adopted: ['x'] },
  )
})

test('ensureTicListsOf creates and repairs lists on the metadata object', () => {
  /** @type {{ redpen?: { dismissed: string[], adopted: string[] } }} */
  const metadata = {}
  const lists = /** @type {{ dismissed: string[], adopted: string[] }} */ (
    ensureTicListsOf(metadata)
  )
  assert.deepEqual(lists, { dismissed: [], adopted: [] })
  assert.equal(lists, metadata.redpen)
  const broken = /** @type {any} */ ({ redpen: { dismissed: 1 } })
  assert.deepEqual(ensureTicListsOf(broken), { dismissed: [], adopted: [] })
})
