import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findTics } from '../../src/app/tic.js'
import { cachedAnalysis } from '../../src/scorch/tic-skeleton.js'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { assertSpanInvariant, batchedScorer, scorch } from '../scorer.js'

test('model scoring skips stream handles, timestamps and messages while keeping adjacent narration', async () => {
  const score = batchedScorer([])
  const text = [
    'The lamp goes dark.',
    '  [19:42] **river_7:** wait for us',
    '  [19:43] <b>9sun</b>: I have a lantern.',
    '  [19:44] @ash: almost there!',
    'She takes the stairs.',
  ].join('\n')
  await redpen(text, score, { ...DEFAULTS, useDefaultWords: false, customWords: '' })
  assert.deepEqual(
    [...score.calls.batch.flat(), ...score.calls.lone],
    ['The lamp goes dark.', 'She takes the stairs.'],
  )
})

test('Scorch trims one message without damaging its handle or the next speaker', async () => {
  const text =
    '  **rain_2:** Meet me there.\n  [09:27] <b>7fox</b>: Paper trail. Keep the lamp.\n  > @mist: Sure!'
  const result = await scorch(text, { customWords: 'paper trail\nrain\nfox\nmist' })
  assert.equal(
    result.text,
    '  **rain_2:** Meet me there.\n  [09:27] <b>7fox</b>: Keep the lamp.\n  > @mist: Sure!',
  )
  assertSpanInvariant(text, result.cuts)
})

test('matches cannot bridge speakers, including when a prior supplies repeat evidence', async () => {
  const prior = 'cat_2: her breath\nsun9: catches the light\nfox: very nice'
  const settings = { useDefaultWords: true, customWords: '' }
  const text = 'Her breath catches. She flips the switch.'
  assert.equal((await scorch(text, settings, [prior])).text, text)
  assert.equal((await scorch(prior, { customWords: String.raw`/breath\s+catches/iu` })).text, prior)
})

test('built-in cuts keep a message for each speaker while trimming extra sentences', async () => {
  const text = 'rain_2: Her breath hitches.\nfox: A beat. Keep the lamp.\nrain_2: All good.'
  const result = await scorch(text, { useDefaultWords: true, customWords: '' })
  assert.equal(result.text, 'rain_2: Her breath hitches.\nfox: Keep the lamp.\nrain_2: All good.')
  assertSpanInvariant(text, result.cuts)
})

test('a whole-message cut preserves indentation, names and line separators', async () => {
  const text =
    '    **rain_2:** Paper trail.\n  [09:27] <b>7fox</b>: Keep the lamp.\n  > @mist: Sure!'
  assert.equal(
    (await scorch(text, { customWords: 'paper trail' })).text,
    '    **rain_2:**\n  [09:27] <b>7fox</b>: Keep the lamp.\n  > @mist: Sure!',
  )
})

test('suggestions and survivor analysis see only individual message bodies as dialogue', async () => {
  const messages = [
    { mes: 'Hello.' },
    ...['wait', 'ready', 'go'].map((word) => ({
      mes: `  **crimson_winter:** ${word}\n  [09:12] ice9: Her knuckles turned white.\n  <b>forest</b>: ${word}`,
    })),
  ]
  const rows = await findTics(messages)
  assert.deepEqual(
    rows.map((row) => row.phrase),
    ['knuckles turned white'],
  )
  assert.equal(rows[0].context[0].sentences[0].text, 'Her knuckles turned white.')
  const { masked, quotes } = await cachedAnalysis(messages[1].mes, [])
  assert.deepEqual(
    quotes.map(([a, b]) => masked.slice(a, b)),
    ['wait', 'Her knuckles turned white.', 'wait'],
  )
})

test('a touched stream line keeps its CRLF separator', async () => {
  const text = '  rain_2: Paper trail.\r\n  fox: catch me\r\n  mist: will do'
  assert.equal(
    (await scorch(text, { customWords: 'paper trail' })).text,
    '  rain_2:\r\n  fox: catch me\r\n  mist: will do',
  )
})

test('alternating plain speaker names identify a conversation without timestamps', async () => {
  const mes = 'Alix: Hold on.\nJo: Fine.\nAlix: Almost there.'
  const { quotes } = await cachedAnalysis(mes, [])
  assert.deepEqual(
    quotes.map(([a, b]) => mes.slice(a, b)),
    ['Hold on.', 'Fine.', 'Almost there.'],
  )
})

test('trackers, prose headings and an isolated handle remain outside simulated dialogue', async () => {
  const mes =
    'Mood: happy\nHealth: 80\nTime: noon\n\nFirst: a bell rang.\nNext: the gate swung open.\nFinally: birds scattered.\n\nriver_7: over here!'
  const { quotes } = await cachedAnalysis(mes, [])
  assert.deepEqual(quotes, [])
})
