import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LANES, parseMarkup, pruneEmptyTags, removeRanges } from '../../src/core/markup.js'
import { sentences } from '../../src/core/text.js'
import { run } from '../scorer.js'

test('parse with scorchOpaque blanks opaque for the model but not for scorch', () => {
  const parsed = parseMarkup('<sola_hud>x</sola_hud> hi', {
    opaqueTags: ['sola_hud'],
    scorchOpaque: true,
  })
  const model = parsed.lane(LANES.model)
  const scorch = parsed.lane(LANES.scorch)
  assert.equal(model.masked, `\n${' '.repeat(10)}\n${' '.repeat(10)} hi`)
  assert.equal(scorch.masked, `\n${' '.repeat(9)}x\n${' '.repeat(10)} hi`)
  assert.deepEqual(model.guarded, [[10, 11]])
  assert.deepEqual(scorch.guarded, [])
  assert.deepEqual(model.tokenRanges, [
    [0, 10],
    [11, 22],
  ])
})

test('parse masks preserve length and newlines', () => {
  const text = '<hotpink>\nHer breath hitches.\n</hotpink>'
  const expected = `${' '.repeat(9)}\nHer breath hitches.\n${' '.repeat(10)}`
  const parsed = parseMarkup(text)
  assert.equal(parsed.lane(LANES.model).masked, expected)
  assert.equal(parsed.lane(LANES.scorch).masked, expected)
})

test('parse guards raw contents and unclosed tails in both lanes and opaque contents only for the model', () => {
  const text = '<style>a{}</style><sola_hud>x</sola_hud> <b>y'
  // (scorchOpaque on: opaque contents stay visible to the scorch lane)
  const parsed = parseMarkup(text, { opaqueTags: ['sola_hud'], scorchOpaque: true })
  assert.deepEqual(parsed.lane(LANES.model).guarded, [
    [7, 10],
    [28, 29],
    [44, 45],
  ])
  assert.deepEqual(parsed.lane(LANES.scorch).guarded, [
    [7, 10],
    [44, 45],
  ])
  const tail = parseMarkup('<b>y')
  assert.equal(tail.lane(LANES.model).masked, ' '.repeat(4))
  assert.equal(tail.lane(LANES.scorch).masked, ' '.repeat(4))
  assert.deepEqual(tail.lane(LANES.scorch).guarded, [[3, 4]])
})

test('an unclosed tag inside a closed parent ends at the parent close', async () => {
  const parsed = parseMarkup('<details><b>Note:</details>\n\nHer breath hitches.', {
    opaqueTags: ['details'],
    scorchOpaque: true,
  })
  assert.deepEqual(parsed.lane(LANES.scorch).guarded, [[12, 17]])
  assert.deepEqual(parsed.lane(LANES.model).guarded, [[9, 17]])
  assert.equal(parsed.lane(LANES.scorch).masked.endsWith('\n\nHer breath hitches.'), true)
  assert.equal(parsed.lane(LANES.model).masked.endsWith('\n\nHer breath hitches.'), true)
  assert.equal(
    await run('<details><b>Note:</details>\n\nHer breath hitches. He waits.', [
      'Her breath hitches',
    ]),
    '<details><b>Note:</details>\n\nHe waits.',
  )
})

test('parse keeps a quoted > inside the tag token', () => {
  assert.deepEqual(parseMarkup('<span title="a > b">x</span>').lane(LANES.model).tokenRanges, [
    [0, 20],
    [21, 28],
  ])
})

test('parse leaves a bare < as prose', () => {
  const parsed = parseMarkup('a < b')
  assert.deepEqual(parsed.lane(LANES.model).tokenRanges, [])
  assert.equal(parsed.lane(LANES.model).masked, 'a < b')
  assert.equal(parsed.lane(LANES.scorch).masked, 'a < b')
})

test('prose angle brackets do not open an unclosed tag over the rest', async () => {
  const prose = 'Wait <left and then she >. Her breath hitches badly today. He nods.'
  assert.equal(parseMarkup(prose).lane(LANES.scorch).masked, prose)
  assert.equal(await run(prose, ['Her breath hitches']), 'Wait <left and then she >. He nods.')
  const dotted = 'She looked <away. He waited there > for her breath hitches today.'
  assert.equal(parseMarkup(dotted).lane(LANES.model).masked, dotted)
  assert.equal(
    await run('x <b and c> then. Her breath hitches. He nods.', ['Her breath hitches']),
    'x <b and c> then. He nods.',
  )
})

test('genuine tag opens still parse, boolean attributes included', () => {
  const parsed = parseMarkup('<details open>note</details> <span title="a > b">x</span>')
  assert.deepEqual(
    parsed
      .lane(LANES.model)
      .tokenRanges.map(([a, b]) =>
        '<details open>note</details> <span title="a > b">x</span>'.slice(a, b),
      ),
    ['<details open>', '</details>', '<span title="a > b">', '</span>'],
  )
  assert.equal(parseMarkup('<b>y').lane(LANES.scorch).masked, ' '.repeat(4))
})

test('parse treats an unclosed comment as markup to the end', () => {
  const parsed = parseMarkup('a<!-- b')
  assert.deepEqual(parsed.lane(LANES.model).tokenRanges, [[1, 7]])
  assert.equal(parsed.lane(LANES.model).masked, 'a      ')
})

test('removeRanges deletes prose and keeps tag bytes when a range crosses them', () => {
  assert.equal(removeRanges('<b>x</b>y', [[0, 9]]).text, '<b></b>')
  assert.equal(
    removeRanges('abc', [
      [0, 2],
      [1, 3],
    ]).text,
    '',
  )
})

test('pruneEmptyTags prunes nested empty tags and keeps void, opaque, and punctuation-only tags', async () => {
  assert.equal(pruneEmptyTags('a<b><i></i></b>b'), 'ab')
  assert.equal(pruneEmptyTags('<hotpink></hotpink> She sits.'), ' She sits.')
  assert.equal(pruneEmptyTags('<div><br></div>'), '<div><br></div>')
  assert.equal(pruneEmptyTags('<div class="msg"></div> hi', { opaqueTags: ['div'] }), ' hi')
  assert.equal(
    pruneEmptyTags('<b><sola_hud></sola_hud></b>', { opaqueTags: ['sola_hud'] }),
    '<b><sola_hud></sola_hud></b>',
  )
  assert.equal(pruneEmptyTags('She stood up<em>.</em>'), 'She stood up<em>.</em>')
  assert.equal(pruneEmptyTags('<span>—</span>'), '<span>—</span>')
  assert.equal(pruneEmptyTags('<i>...</i>'), '<i>...</i>')
  assert.equal(pruneEmptyTags('a<b> </b>b'), 'ab')
  assert.equal(
    await run('She stood up, <em>her breath hitching.</em>', ['her breath hitching']),
    'She stood up<em>.</em>',
  )
})

test('pruneEmptyTags keeps empty tags inside an opaque ancestor', () => {
  const hud =
    '<sola_hud><div class="hp-fill" style="width:72%"></div><i class="fa-solid fa-heart"></i>HP</sola_hud>'
  assert.equal(pruneEmptyTags(hud, { opaqueTags: ['sola_hud'] }), hud)
  assert.equal(pruneEmptyTags(hud, { opaqueTags: ['sola_hud', 'div'] }), hud)
})

test('pruneEmptyTags with cut points prunes only tags holding a point', () => {
  const after = 'pre <span class="icon"></span> mid <b></b> post <i></i>'
  const point = after.indexOf('<b></b>') + 3
  assert.equal(
    pruneEmptyTags(after, { cuts: [point] }),
    'pre <span class="icon"></span> mid  post <i></i>',
  )
  assert.equal(pruneEmptyTags(after, { cuts: [] }), after)
})

test('an inch mark inside dialogue does not close the quote', () => {
  const text = `"He is 5'10" tall," she said today.`
  const parsed = parseMarkup(text)
  assert.deepEqual(
    [...parsed.lane(LANES.scorch).quotes].map(([a, b]) => text.slice(a, b)),
    [`"He is 5'10" tall,"`],
  )
})

test('sentences stop at block tag edges in the masked view', () => {
  const text = '<summary>Head</summary><br>Body text follows here.'
  const { masked: scorchMasked } = parseMarkup(text).lane(LANES.scorch)
  assert.deepEqual(
    sentences(scorchMasked).map((s) => scorchMasked.slice(s.start, s.end).trim()),
    ['Head', 'Body text follows here.'],
  )
})

test('markdown emphasis labels are HUD labels', () => {
  const text = '**Mood:** calm\n_Goal:_ rest\n- **Truth:** bent\nPlain: yes'
  const labels = parseMarkup(text)
    .lane(LANES.scorch)
    .labels.map(([a, b]) => text.slice(a, b))
  assert.deepEqual(labels, ['**Mood:**', '_Goal:_', '- **Truth:**', 'Plain:'])
})

test('plain multi-word prose openers are not HUD labels, opaque ones are', () => {
  const labelsOf = (text, options) =>
    parseMarkup(text, options)
      .lane(LANES.scorch)
      .labels.map(([a, b]) => text.slice(a, b))
  assert.deepEqual(labelsOf("First rule: don't move now\nThe truth: it was filed\nPlain: yes"), [
    'Plain:',
  ])
  assert.deepEqual(labelsOf('**Current Mood:** calm\n- Physical Health: 80'), [
    '**Current Mood:**',
    '- Physical Health:',
  ])
  const hud = '<sola_hud>Current Mood: calm\nPhysical Health: 80</sola_hud>'
  assert.deepEqual(labelsOf(hud, { opaqueTags: ['sola_hud'], scorchOpaque: true }), [
    'Current Mood:',
    'Physical Health:',
  ])
})

test('pre contents are raw and fenced blocks are guarded in both lanes', async () => {
  const pre = '<pre>Her breath hitches. noted</pre> She waits there today.'
  assert.equal(await run(pre, ['Her breath hitches']), pre)
  const fenced = 'She waits.\n```\nHer breath hitches. noted\n```\nHe stands there today.'
  assert.equal(await run(fenced, ['Her breath hitches']), fenced)
  const parsed = parseMarkup(fenced)
  assert.ok(
    parsed
      .lane(LANES.model)
      .guarded.some(([a, b]) => fenced.slice(a, b).includes('breath hitches')),
  )
  assert.ok(
    parsed
      .lane(LANES.scorch)
      .guarded.some(([a, b]) => fenced.slice(a, b).includes('breath hitches')),
  )
})

test('code contents are raw in both lanes, whatever the scorch opaque setting', async () => {
  const text = 'She waits <code>Her breath hitches</code> there today now.'
  assert.equal(await run(text, ['Her breath hitches']), text)
  assert.equal(await run(text, ['Her breath hitches'], { scorchOpaque: true }), text)
})

test('form control contents are never scorched, whatever the opaque settings', async () => {
  const texts = [
    'She waits <textarea>Her breath hitches</textarea> there today now.',
    'She waits <select><option>Her breath hitches</option></select> there today now.',
    'She waits <button>Her breath hitches</button> there today now.',
  ]
  const results = await Promise.all(
    texts.map((text) => run(text, ['Her breath hitches'], { scorchOpaque: true, opaqueTags: '' })),
  )
  results.forEach((result, at) => {
    assert.equal(result, texts[at])
  })
})

test('a fence line inside a style block does not shift later fence pairing', async () => {
  const text =
    '<style>\n```\n</style>\nShe waits.\n```\nHer breath hitches. noted\n```\nHe stands there today.'
  assert.equal(await run(text, ['Her breath hitches']), text)
  const parsed = parseMarkup(text)
  assert.ok(
    parsed.lane(LANES.scorch).guarded.some(([a, b]) => text.slice(a, b).includes('breath hitches')),
  )
})
