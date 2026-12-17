import assert from 'node:assert/strict'
import { test } from 'node:test'
import { LANES, parseMarkup, pruneEmptyTagsMapped, removeRanges } from '../../src/core/markup.js'
import { sentences } from '../../src/core/text.js'
import { effectiveOpaqueTags } from '../../src/lists/lists.js'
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

test('tracker cleaning guards internal states while Scorch can still read other HUDs', () => {
  const text = '<internal_states>secret</internal_states><hud>visible</hud>'
  const options = { cleanTrackers: true, scorchOpaque: true, opaqueTags: 'hud' }
  const parsed = parseMarkup(text, { ...options, opaqueTags: effectiveOpaqueTags(options) })
  assert.equal(parsed.lane(LANES.scorch).masked.trim(), 'visible')
  assert.equal(parsed.lane(LANES.model).masked.trim(), '')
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
  assert.equal(pruneEmptyTagsMapped('a<b><i></i></b>b').text, 'ab')
  assert.equal(pruneEmptyTagsMapped('<hotpink></hotpink> She sits.').text, ' She sits.')
  assert.equal(pruneEmptyTagsMapped('<div><br></div>').text, '<div><br></div>')
  assert.equal(
    pruneEmptyTagsMapped('<div class="msg"></div> hi', { opaqueTags: ['div'] }).text,
    ' hi',
  )
  assert.equal(
    pruneEmptyTagsMapped('<b><sola_hud></sola_hud></b>', { opaqueTags: ['sola_hud'] }).text,
    '<b><sola_hud></sola_hud></b>',
  )
  assert.equal(pruneEmptyTagsMapped('She stood up<em>.</em>').text, 'She stood up<em>.</em>')
  assert.equal(pruneEmptyTagsMapped('<span>—</span>').text, '<span>—</span>')
  assert.equal(pruneEmptyTagsMapped('<i>...</i>').text, '<i>...</i>')
  assert.equal(pruneEmptyTagsMapped('a<b> </b>b').text, 'ab')
  assert.equal(
    await run('She stood up, <em>her breath hitching.</em>', ['her breath hitching']),
    'She stood up<em>.</em>',
  )
})

test('pruneEmptyTags keeps empty tags inside an opaque ancestor', () => {
  const hud =
    '<sola_hud><div class="hp-fill" style="width:72%"></div><i class="fa-solid fa-heart"></i>HP</sola_hud>'
  assert.equal(pruneEmptyTagsMapped(hud, { opaqueTags: ['sola_hud'] }).text, hud)
  assert.equal(pruneEmptyTagsMapped(hud, { opaqueTags: ['sola_hud', 'div'] }).text, hud)
})

test('pruneEmptyTags with cut points prunes only tags holding a point', () => {
  const after = 'pre <span class="icon"></span> mid <b></b> post <i></i>'
  const point = after.indexOf('<b></b>') + 3
  assert.equal(
    pruneEmptyTagsMapped(after, { cuts: [point] }).text,
    'pre <span class="icon"></span> mid  post <i></i>',
  )
  assert.equal(pruneEmptyTagsMapped(after, { cuts: [] }).text, after)
})

test('a detached multi-paragraph closer keeps following same-line dialogue separate', () => {
  const text = '"First part.\n\nSecond part. " "Next dialogue." She waits there.'
  const lane = parseMarkup(text).lane(LANES.model)
  assert.deepEqual(
    lane.quotes.map(([start, end]) => text.slice(start, end)),
    ['"First part.\n\nSecond part. "', '"Next dialogue."'],
  )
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

test('semantic prose containers are visible, divs stay opaque by default', () => {
  const opaqueTags = effectiveOpaqueTags({})
  const defaultTags = Array.from(opaqueTags)
  assert.equal(defaultTags.includes('div'), true)
  assert.equal(defaultTags.includes('section'), false)
  assert.equal(defaultTags.includes('article'), false)
  assert.equal(defaultTags.includes('li'), false)
  for (const text of [
    '<p>Her breath hitching badly.</p>',
    '<section>Her breath hitching badly.</section>',
    '<ul><li>Her breath hitching badly.</li></ul>',
  ]) {
    const parsed = parseMarkup(text, { opaqueTags })
    assert.equal(parsed.lane(LANES.scorch).masked.includes('breath hitching'), true)
    assert.equal(parsed.lane(LANES.model).masked.includes('breath hitching'), true)
  }
  for (const [text, needle] of [
    ['<div>HUDTEXT here</div> tail', 'HUDTEXT'],
    ['<div class="msg her">$20.00 received</div> tail', '$20.00 received'],
    ['<div style="width:340px">HUDTEXT here</div> tail', 'HUDTEXT'],
  ]) {
    const parsed = parseMarkup(text, { opaqueTags })
    assert.equal(parsed.lane(LANES.model).masked.includes(needle), false)
    assert.equal(parsed.lane(LANES.scorch).masked.includes(needle), false)
  }
})

test('pruneEmptyTags prunes inside prose and keeps a cut-emptied tag inside a div', () => {
  const prose = '<section>Hello. <em></em></section>'
  const prosePoint = prose.indexOf('<em>') + 4
  assert.equal(
    pruneEmptyTagsMapped(prose, { opaqueTags: ['div'], cuts: [prosePoint] }).text,
    '<section>Hello. </section>',
  )
  const card = '<div>Hello. <em></em></div>'
  const cardPoint = card.indexOf('<em>') + 4
  assert.equal(pruneEmptyTagsMapped(card, { opaqueTags: ['div'], cuts: [cardPoint] }).text, card)
})

test('a bare inch mark inside dialogue does not close the quote', () => {
  const text = '"Grab that 10" pipe!" she said.'
  const parsed = parseMarkup(text)
  assert.deepEqual(
    [...parsed.lane(LANES.scorch).quotes].map(([a, b]) => text.slice(a, b)),
    ['"Grab that 10" pipe!"'],
  )
})

test('a detached closing quote still carries the quote across a blank line', () => {
  for (const text of ['"First part.\n\nSecond part "', '"First part.\n\nSecond part ended. "']) {
    const quotes = [...parseMarkup(text).lane(LANES.scorch).quotes].map(([a, b]) =>
      text.slice(a, b),
    )
    assert.deepEqual(quotes, [text])
  }
  const newDialogue = '"First part.\n\nSecond part "New line."'
  const quotes = [...parseMarkup(newDialogue).lane(LANES.scorch).quotes].map(([a, b]) =>
    newDialogue.slice(a, b),
  )
  assert.equal(quotes.length, 2)
  assert.equal(quotes[0].includes('Second part'), false)
  assert.equal(quotes[1], '"New line."')
})

test('an unclosed quote closes at a blank line before narration', () => {
  const text = '"Leave now and never come back.\n\nShe said, "Leave." He nodded.'
  const parsed = parseMarkup(text)
  assert.deepEqual(
    [...parsed.lane(LANES.scorch).quotes].map(([a, b]) => text.slice(a, b)),
    ['"Leave now and never come back.', '"Leave."'],
  )
  const reopening = '"Para one\n\n"Para two" she said.'
  const parsedReopening = parseMarkup(reopening)
  assert.deepEqual(
    [...parsedReopening.lane(LANES.scorch).quotes].map(([a, b]) => reopening.slice(a, b)),
    ['"Para one\n\n"Para two"'],
  )
})

test('a single-line triple-backtick code span is not a fence opener', () => {
  const text = 'Intro line here.\n```inline code```\nHer breath hitching badly today.'
  const parsed = parseMarkup(text)
  assert.equal(parsed.lane(LANES.scorch).masked.includes('breath hitching'), true)
})

test('Scorch leaves a comment-wrapped widget and a classed div alone', async () => {
  for (const [text, hot] of [
    [
      'She waits.\n<!-- GFX_START -->\n<div>$20.00 received</div>\n<!-- GFX_END -->\nHe nods.',
      '$20.00 received',
    ],
    ['She waits.\n<div class="msg her">Payment logged</div>\nHe nods.', 'Payment logged'],
  ]) {
    assert.equal(await run(text, [hot]), text)
  }
})

test('inline code spans guard markup examples without blinding the rest', () => {
  for (const tag of ['<div>', '<sigh>']) {
    const text = `She typed \`${tag}\` and waited there today. Her breath hitching badly.`
    assert.equal(parseMarkup(text).lane(LANES.scorch).masked.includes('breath hitching'), true)
  }
  const coded = 'She typed `Her breath hitches` and waited there today now.'
  assert.equal(parseMarkup(coded).lane(LANES.scorch).masked.includes('breath hitches'), false)
  assert.equal(parseMarkup(coded).lane(LANES.scorch).masked.includes('waited there today'), true)
})

test('stray backticks paragraphs apart do not guard the prose between them', async () => {
  const text =
    'She can`t wait there today.\n\nHer breath hitches badly today.\n\nHe said `foo`bar and waited there today now.'
  const parsed = parseMarkup(text)
  assert.equal(parsed.lane(LANES.scorch).masked.includes('breath hitches badly'), true)
  assert.equal(parsed.lane(LANES.model).masked.includes('breath hitches badly'), true)
  assert.equal(
    await run(text, ['Her breath hitches']),
    text.replace('Her breath hitches badly today.\n\n', ''),
  )
})

test('a code span across a soft line break within a paragraph still guards its contents', () => {
  const text = 'She typed `line one\nstill <div> example` and waited there today now.'
  const { masked } = parseMarkup(text).lane(LANES.scorch)
  assert.equal(masked.includes('still'), false)
  assert.equal(masked.includes('and waited there today'), true)
})

test('an unpaired unknown emote tag does not blind the rest', () => {
  const sigh = 'He paused. <sigh> Her breath hitching badly today.'
  assert.equal(parseMarkup(sigh).lane(LANES.scorch).masked.includes('breath hitching'), true)
  const chuckles = 'He laughed. <chuckles softly> Her breath hitching badly today.'
  assert.equal(parseMarkup(chuckles).lane(LANES.scorch).masked.includes('breath hitching'), true)
  const heavy = 'It landed <heavy>SMACK.</heavy> Hard today.'
  const heavyMasked = parseMarkup(heavy).lane(LANES.scorch).masked
  assert.equal(heavyMasked.includes('SMACK'), true)
  assert.equal(heavyMasked.includes('<heavy>'), false)
  assert.equal(heavyMasked.includes('</heavy>'), false)
})

test('an unpaired unknown emote followed by punctuation does not blind the rest', () => {
  const texts = [
    '<sigh>, she walked away. Her breath hitching badly today.',
    '<nods>. Her breath hitching badly today.',
    '<chuckles softly>! Her breath hitching badly today.',
    'He laughed. *<sigh>* Her breath hitching badly today.',
    'He laughed. "<gasp>" Her breath hitching badly today.',
    'He laughed. _<chuckle>_ Her breath hitching badly today.',
    'He laughed. «<gasp>» Her breath hitching badly today.',
  ]
  for (const text of texts)
    assert.equal(
      parseMarkup(text).lane(LANES.scorch).masked.includes('breath hitching'),
      true,
      text,
    )
})

test('a digit quote before an em-dash rejoined quote still closes', () => {
  const text = '"I scored 10"—"Wait!" she said.'
  const parsed = parseMarkup(text)
  assert.deepEqual(
    [...parsed.lane(LANES.scorch).quotes].map(([a, b]) => text.slice(a, b)),
    ['"I scored 10"', '"Wait!"'],
  )
})

test('an unclosed quote closes at space-filled and CRLF blank lines, smart quotes included', () => {
  const texts = [
    '"Leave now.\n \nShe walked away. More narration here.',
    '"Leave now.\r\n\r\nShe walked away. More narration here.',
    '“Leave now.\n\nShe walked away. More narration here.',
  ]
  for (const text of texts) {
    const quotes = [...parseMarkup(text).lane(LANES.scorch).quotes].map(([a, b]) =>
      text.slice(a, b),
    )
    assert.equal(quotes.length, 1, text)
    assert.equal(quotes[0].includes('She walked'), false, text)
  }
})

test('a colon-variant custom tag closes on its base-name close', () => {
  const text =
    '<hotpink:heavy>"OH MY GOD," she yelled. Her breath hitching badly today.</hotpink> He waits there now.'
  const { masked } = parseMarkup(text).lane(LANES.scorch)
  assert.equal(masked.includes('breath hitching'), true)
  assert.equal(masked.includes('He waits'), true)
  assert.equal(masked.includes('<hotpink:heavy>'), false)
  assert.equal(masked.includes('</hotpink>'), false)
})

test('an unclosed custom inline tag before later matched pairs does not blind following prose', () => {
  const missingClose = [
    '<pink>"First line."</pink>',
    '<pink>"Forgot the closer here."',
    'She crosses the room and shuts the door.',
    '<pink>"Later closed line."</pink>',
  ].join('\n\n')
  const typoClose = [
    '<pink>"Typoed closer here."</png>',
    'She crosses the room and shuts the door.',
    '<pink>"Later closed line."</pink>',
  ].join('\n\n')
  const unquotedPeer = [
    '<hotpink>Unquoted unclosed line.',
    'She crosses the room and shuts the door.',
    '<hotpink>Later closed line.</hotpink>',
  ].join('\n\n')
  for (const text of [missingClose, typoClose, unquotedPeer]) {
    const parsed = parseMarkup(text)
    assert.equal(parsed.lane(LANES.model).narration.includes('She crosses the room'), true, text)
    assert.equal(parsed.lane(LANES.scorch).masked.includes('She crosses the room'), true, text)
  }
  assert.equal(
    parseMarkup(typoClose).lane(LANES.scorch).masked.includes('Typoed closer here.'),
    true,
  )
})

test('an unclosed inline formatting tag stops guarding at a blank line while keeping container tags opaque', () => {
  const inlineTag = '<i>Unclosed italic lead.\n\nShe crosses the room and shuts the door.'
  const inlineParsed = parseMarkup(inlineTag)
  assert.equal(inlineParsed.lane(LANES.scorch).masked.includes('Unclosed italic'), false)
  assert.equal(inlineParsed.lane(LANES.scorch).masked.includes('She crosses the room'), true)
  assert.equal(inlineParsed.lane(LANES.model).narration.includes('She crosses the room'), true)

  const opaqueTag = '<sola_hud>Unclosed HUD.\n\nShe crosses the room and shuts the door.'
  const opaqueParsed = parseMarkup(opaqueTag, { opaqueTags: ['sola_hud'] })
  assert.equal(opaqueParsed.lane(LANES.scorch).masked.includes('She crosses the room'), false)
  assert.equal(opaqueParsed.lane(LANES.model).narration.includes('She crosses the room'), false)
})
