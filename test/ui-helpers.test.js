import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applySettings, cutsBody, ensureTicListsOf, ticListsOf } from '../src/ui-helpers.js'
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
