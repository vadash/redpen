import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  applySettings,
  cutWhy,
  cutsBody,
  ensureTicListsOf,
  ticListsOf,
} from '../../src/app/ui-helpers.js'
import {
  DEFAULT_OPAQUE,
  DEFAULT_WORDS,
  effectiveOpaqueTags,
  splitList,
} from '../../src/lists/lists.js'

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

test('cutsBody renders a spans-only record as the plain original', () => {
  /** @type {[number, number][]} */
  const spans = [
    [2, 9],
    [5, 12],
  ]
  const record = { original: 'a <legal> word here', spans }
  assert.equal(cutsBody(record), 'a &lt;legal&gt; word here')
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
    cuts: /** @type {import('../../src/core/types.js').Cut[]} */ ([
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
    '<div class="redpen-cuts-section"><h4 class="redpen-cuts-heading"><span class="redpen-cuts-swatch redpen-cuts-swatch--model" aria-hidden="true"></span>Model cuts (1)</h4>' +
      '<ul class="redpen-cuts-why"><li>#3 &quot;Whole slop sentence here.&quot; — Model whole sentence (97%)</li></ul></div>' +
      '<div class="redpen-cuts-section"><h4 class="redpen-cuts-heading"><span class="redpen-cuts-swatch redpen-cuts-swatch--scorch" aria-hidden="true"></span>Scorch cuts (2)</h4>' +
      '<ul class="redpen-cuts-why">' +
      '<li>#1 &quot;smelled&quot; — Scorch partial: &quot;smelled&quot; (lemma smell) <button type="button" class="redpen-ignore-btn" data-redpen-ignore-entry="lemma:V:smell">Ignore &quot;smell&quot;</button></li>' +
      '<li>#2 &quot;legal&quot; — Scorch whole: &quot;legal&quot; — listed words take most of it <button type="button" class="redpen-ignore-btn" data-redpen-ignore-entry="word:legal">Ignore &quot;legal&quot;</button></li>' +
      '</ul></div>' +
      '<span class="redpen-deleted redpen-deleted--scorch" title="#1 Scorch partial: &quot;smelled&quot; (lemma smell)">smelled</span>' +
      ' <span class="redpen-deleted redpen-deleted--scorch" title="#2 Scorch whole: &quot;legal&quot; — listed words take most of it">legal</span>' +
      ' ozone. ' +
      '<span class="redpen-deleted redpen-deleted--model" title="#3 Model whole sentence (97%)">Whole slop sentence here.</span>',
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

test('cutsBody puts model then scorch sections before the annotated original, one button per distinct entry', () => {
  const original = 'filed balance struck. Whole slop sentence here. done now'
  const record = {
    original,
    spans: /** @type {[number, number][]} */ ([
      [0, 5],
      [6, 20],
      [22, 47],
    ]),
    cuts: /** @type {import('../../src/core/types.js').Cut[]} */ ([
      {
        kind: 'sentence',
        score: 0.99,
        removed: 'Whole slop sentence here.',
        span: /** @type {[number, number]} */ ([22, 47]),
      },
      {
        kind: 'scorch',
        removed: 'balance struck',
        span: /** @type {[number, number]} */ ([6, 20]),
        why: {
          hits: [
            { text: 'balance struck', source: 'regex', entry: 'pattern:/balance "struck"/iu' },
            { text: 'balance struck', source: 'structural', entry: 'trope:goldfish' },
          ],
          verdict: 'whole',
          guards: [],
        },
      },
      {
        kind: 'scorch',
        removed: 'filed',
        span: /** @type {[number, number]} */ ([0, 5]),
        why: {
          hits: [
            { text: 'filed', source: 'lemma', lemma: 'V:file', entry: 'lemma:V:file' },
            { text: 'filed', source: 'lemma', lemma: 'V:file', entry: 'lemma:V:file' },
          ],
          verdict: 'partial',
          guards: [],
        },
      },
    ]),
  }
  const body = cutsBody(record)
  assert.ok(body.indexOf('Model cuts (1)') < body.indexOf('Scorch cuts (2)'))
  assert.ok(
    body.indexOf('Scorch cuts (2)') < body.indexOf('<span class="redpen-deleted redpen-deleted--'),
  )
  assert.ok(body.includes('data-redpen-ignore-entry="lemma:V:file"'))
  assert.ok(body.includes('Ignore &quot;file&quot;'))
  assert.equal(body.match(/data-redpen-ignore-entry="lemma:V:file"/gu)?.length, 1)
  assert.ok(body.includes('data-redpen-ignore-entry="pattern:/balance &quot;struck&quot;/iu"'))
  assert.ok(body.includes('title="/balance &quot;struck&quot;/iu"'))
  assert.ok(body.includes('>Ignore pattern</button>'))
  assert.ok(body.includes('data-redpen-ignore-entry="trope:goldfish"'))
  assert.ok(body.includes('>Ignore trope</button>'))
  assert.ok(body.includes('title="#1 Scorch partial:'))
  assert.ok(body.includes('title="#3 Model whole sentence (99%)"'))
})

test('cutsBody always renders both section headers, None when a section is empty', () => {
  const scorchOnly = {
    original: 'legal words stay here today',
    spans: /** @type {[number, number][]} */ ([[0, 5]]),
    cuts: /** @type {import('../../src/core/types.js').Cut[]} */ ([
      {
        kind: 'scorch',
        removed: 'legal',
        span: /** @type {[number, number]} */ ([0, 5]),
        why: {
          hits: [{ text: 'legal', source: 'word', entry: 'word:legal' }],
          verdict: 'partial',
          guards: [],
        },
      },
    ]),
  }
  const body = cutsBody(scorchOnly)
  assert.ok(body.includes('Model cuts (0)'))
  assert.ok(body.includes('Scorch cuts (1)'))
  assert.ok(body.includes('<p class="redpen-cuts-none">None</p>'))
})

test('cutsBody renders an already ignored entry as a disabled Ignored button', () => {
  const record = {
    original: 'filed away today now here',
    spans: /** @type {[number, number][]} */ ([[0, 5]]),
    cuts: /** @type {import('../../src/core/types.js').Cut[]} */ ([
      {
        kind: 'scorch',
        removed: 'filed',
        span: /** @type {[number, number]} */ ([0, 5]),
        why: {
          hits: [{ text: 'filed', source: 'lemma', lemma: 'V:file', entry: 'lemma:V:file' }],
          verdict: 'partial',
          guards: [],
        },
      },
    ]),
  }
  for (const ignoredKeys of [['lemma:V:file'], ['word:file'], ['file']]) {
    const body = cutsBody(record, ignoredKeys)
    assert.ok(body.includes('data-redpen-ignore-entry="lemma:V:file" disabled>Ignored</button>'))
  }
  assert.ok(cutsBody(record, ['word:other']).includes('>Ignore &quot;file&quot;</button>'))
})

test('cutsBody gives legacy regex and structural hits no button', () => {
  const record = {
    original: 'legal words stay here today',
    spans: /** @type {[number, number][]} */ ([[0, 5]]),
    cuts: /** @type {import('../../src/core/types.js').Cut[]} */ ([
      {
        kind: 'scorch',
        removed: 'legal',
        span: /** @type {[number, number]} */ ([0, 5]),
        why: {
          hits: [
            { text: 'legal', source: 'regex' },
            { text: 'legal', source: 'structural' },
          ],
          verdict: 'partial',
          guards: [],
        },
      },
    ]),
  }
  assert.equal(cutsBody(record).includes('data-redpen-ignore-entry'), false)
})

test('a word key on the surface does not disable pattern or trope buttons', () => {
  const record = {
    original: 'He smelled it. His knuckles turned white today.',
    spans: /** @type {[number, number][]} */ ([
      [3, 10],
      [20, 41],
    ]),
    cuts: /** @type {import('../../src/core/types.js').Cut[]} */ ([
      {
        kind: 'scorch',
        removed: 'smelled',
        span: /** @type {[number, number]} */ ([3, 10]),
        why: {
          hits: [{ text: 'smelled', source: 'regex', entry: 'pattern:/smelled/' }],
          verdict: 'partial',
          guards: [],
        },
      },
      {
        kind: 'scorch',
        removed: 'His knuckles turned',
        span: /** @type {[number, number]} */ ([20, 41]),
        why: {
          hits: [{ text: 'His knuckles turned', source: 'structural', entry: 'trope:knuckles' }],
          verdict: 'whole',
          guards: [],
        },
      },
    ]),
  }
  const wordIgnored = cutsBody(record, ['word:smelled', 'word:his knuckles turned'])
  assert.ok(wordIgnored.includes('>Ignore pattern</button>'))
  assert.ok(wordIgnored.includes('>Ignore trope</button>'))
  assert.equal(wordIgnored.includes('disabled>Ignored'), false)
  for (const ignoredKeys of [
    ['pattern:/smelled/'],
    ['/smelled/'],
    ['trope:knuckles'],
    ['knuckles'],
  ]) {
    assert.ok(cutsBody(record, ignoredKeys).includes('disabled>Ignored</button>'))
  }
})
