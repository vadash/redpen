import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  applySettings,
  cutWhy,
  cutsBody,
  ensureTicListsOf,
  ticListsOf,
} from '../../src/app/ui-helpers.js'
import { DEFAULT_OPAQUE, effectiveOpaqueTags } from '../../src/lists/lists.js'

const INITIAL = { enabled: true, threshold: 0.95, useDefaultWords: true, customWords: '' }

test('applySettings merges stored values over defaults', () => {
  const merged = applySettings({ customWords: 'y', threshold: 0.5 }, { ...INITIAL })
  assert.equal(merged.customWords, 'y')
  assert.equal(merged.threshold, 0.5)
  assert.equal(merged.enabled, true)
})

test('applySettings drops undefined shadows', () => {
  const merged = applySettings({ threshold: undefined, customWords: 'x' }, { ...INITIAL })
  assert.equal(merged.threshold, 0.95)
  assert.equal(merged.customWords, 'x')
})

test('effectiveOpaqueTags resolves packs', () => {
  const merged = applySettings(
    { customOpaqueTags: 'my_hud' },
    { useDefaultOpaqueTags: true, customOpaqueTags: '' },
  )
  assert.ok(effectiveOpaqueTags(merged).includes('internal_states'))
  assert.ok(effectiveOpaqueTags(merged).includes('my_hud'))
  assert.deepEqual(effectiveOpaqueTags({ opaqueTags: 'bond' }), ['bond'])
  assert.deepEqual(effectiveOpaqueTags({ useDefaultOpaqueTags: false, customOpaqueTags: 'bond' }), [
    'bond',
  ])
})

test('applySettings migrates legacy words and opaqueTags once', () => {
  const initial = { ...INITIAL, useDefaultOpaqueTags: true, customOpaqueTags: '' }
  const subset = applySettings({ words: 'legal', opaqueTags: 'sola_hud|my_hud' }, { ...initial })
  assert.equal(subset.customWords, 'legal')
  assert.equal(subset.words, undefined)
  assert.equal(subset.opaqueTags, undefined)
  assert.equal(subset.useDefaultOpaqueTags, false)
  assert.equal(subset.customOpaqueTags, 'sola_hud|my_hud')
  assert.deepEqual(effectiveOpaqueTags(subset).sort(), ['my_hud', 'sola_hud'])
  const full = applySettings({ opaqueTags: `${DEFAULT_OPAQUE}|my_hud` }, { ...initial })
  assert.equal(full.useDefaultOpaqueTags, true)
  assert.equal(full.customOpaqueTags, 'my_hud')
  assert.ok(effectiveOpaqueTags(full).includes('my_hud'))
  assert.ok(effectiveOpaqueTags(full).includes('internal_states'))
  const both = applySettings(
    { opaqueTags: 'bond', useDefaultOpaqueTags: false, customOpaqueTags: 'hud' },
    { ...initial },
  )
  assert.equal(both.useDefaultOpaqueTags, false)
  assert.equal(both.customOpaqueTags, 'hud')
  assert.equal(both.opaqueTags, undefined)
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
        why: {
          hits: [{ text: 'legal', source: 'word', entry: 'word:legal' }],
          verdict: 'whole',
          guards: ['fraction'],
        },
      },
      {
        kind: 'scorch',
        removed: 'smelled',
        span: /** @type {[number, number]} */ ([0, 7]),
        why: {
          hits: [{ text: 'smelled', source: 'lemma', lemma: 'V:smell', entry: 'lemma:V:smell' }],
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

test('cutsBody stamps the popup message index on Ignore buttons when given', () => {
  const record = {
    original: 'legal words stay here today',
    spans: /** @type {[number, number][]} */ ([[0, 5]]),
    cuts: /** @type {import('../../src/core/types.js').Cut[]} */ ([
      {
        kind: 'scorch',
        span: [0, 5],
        removed: 'legal',
        why: {
          hits: [{ text: 'legal', source: 'word', entry: 'word:legal' }],
          verdict: 'partial',
          guards: [],
        },
      },
    ]),
  }
  assert.ok(cutsBody(record, [], 7).includes('data-redpen-ignore-mesid="7"'))
  assert.equal(cutsBody(record).includes('data-redpen-ignore-mesid'), false)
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

test('cutsBody gives entry-less hits no button', () => {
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

test('a word key on the surface disables pattern and trope buttons like matchIgnored', () => {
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
  assert.equal(wordIgnored.includes('>Ignore pattern</button>'), false)
  assert.equal(wordIgnored.includes('>Ignore trope</button>'), false)
  assert.equal(wordIgnored.match(/disabled>Ignored/gu)?.length, 2)
  for (const ignoredKeys of [
    ['pattern:/smelled/'],
    ['/smelled/'],
    ['trope:knuckles'],
    ['knuckles'],
  ]) {
    assert.ok(cutsBody(record, ignoredKeys).includes('disabled>Ignored</button>'))
  }
})

test('cutsBody truncates the preview without splitting an emoji', () => {
  const original = `${'a'.repeat(47)}😀 tail`
  const record = {
    original,
    spans: /** @type {[number, number][]} */ ([[0, original.length]]),
    cuts: /** @type {import('../../src/core/types.js').Cut[]} */ ([
      {
        kind: 'sentence',
        score: 0.99,
        removed: original,
        span: /** @type {[number, number]} */ ([0, original.length]),
      },
    ]),
  }
  const body = cutsBody(record)
  assert.ok(body.includes(`${'a'.repeat(47)}😀…`))
  assert.equal(body.includes('\uD83D…'), false)
})
