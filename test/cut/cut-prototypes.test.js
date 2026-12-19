import assert from 'node:assert/strict'
import { test } from 'node:test'
// biome-ignore lint/performance/noNamespaceImport: loadUdParser takes the transformers namespace object
import * as transformers from '@huggingface/transformers'
import { DEFAULTS, fingerprintOf, redpen } from '../../src/cut/cut.js'
import { scorchContext } from '../../src/cut/cut-scorch-match.js'
import { configureTransformers, loadTokenizer } from '../../src/cut/model.js'
import { loadUdParser } from '../../src/scorch/ud.js'
import { encodeUnitVectorInt8, getUdEmbeddings } from '../../src/scorch/ud-embeddings.js'
import { assertSpanInvariant, scorer } from '../scorer.js'

const SETTINGS = { ...DEFAULTS, useDefaultWords: true, customWords: '' }

configureTransformers(transformers)
const sharedTokenizer = await loadTokenizer(transformers)
const embedUd = await loadUdParser(transformers, sharedTokenizer)

test('custom Ban Vibe prototype cuts semantically similar narration and dialogue even with default packs off', async () => {
  assert.ok(embedUd.embed)

  const [seedVec] = await embedUd.embed([
    'A hollow weight settled behind his ribs as the room grew silent.',
  ])
  const customPrototypes = [
    {
      id: 'v-hollow',
      text: 'A hollow weight settled behind his ribs as the room grew silent.',
      vector: encodeUnitVectorInt8(seedVec),
    },
  ]

  const text =
    'She unlocked the back door. A heavy emptiness pooled behind her ribs as the kitchen went quiet. She set the groceries down.'
  const res = await redpen(
    text,
    scorer([], 0.01, embedUd),
    { ...DEFAULTS, useDefaultWords: false, customWords: '', customPrototypes },
    [],
  )
  assert.equal(res.text, 'She unlocked the back door. She set the groceries down.')
  assertSpanInvariant(text, res.cuts)
  assert.ok(res.cuts.some((cut) => cut.why?.hits.some((h) => h.entry === 'vibe:v-hollow')))

  const ignoredRes = await redpen(
    text,
    scorer([], 0.01, embedUd),
    {
      ...DEFAULTS,
      useDefaultWords: false,
      customWords: '',
      customPrototypes,
      ignoredKeys: ['vibe:v-hollow'],
    },
    [],
  )
  assert.equal(ignoredRes.text, text)
  assert.equal(ignoredRes.cuts.length, 0)
})

test('two-key narration semantic check cuts warm paraphrased slop confirmed by 4th ELECTRA head while sparing clean narration', async () => {
  const slopLine = 'She spoke with the quiet precision of someone who had rehearsed every goodbye.'
  const slopText = `She hung her coat by the stairs. ${slopLine} She walked into the kitchen.`
  const res = await redpen(slopText, scorer([slopLine], 0.84, embedUd), SETTINGS, [])
  assert.equal(res.text, 'She hung her coat by the stairs. She walked into the kitchen.')
  assertSpanInvariant(slopText, res.cuts)
  assert.ok(
    res.cuts.some((cut) => cut.why?.hits.some((h) => h.entry === 'trope:semantic-melodrama')),
  )

  const cleanText =
    'She hung her coat by the stairs. Warm bread cooled on the wire rack beside the sink.'
  const cleanRes = await redpen(
    cleanText,
    scorer(['Warm bread cooled on the wire rack beside the sink'], 0.84, embedUd),
    SETTINGS,
    [],
  )
  assert.equal(cleanRes.text, cleanText)
  assert.equal(cleanRes.cuts.length, 0)

  const clockText = 'The text lands at eleven exactly. She reads it twice.'
  const clockRes = await redpen(
    clockText,
    scorer(['The text lands at eleven exactly'], 0.86, embedUd),
    SETTINGS,
    [],
  )
  assert.equal(clockRes.text, clockText)
  assert.equal(clockRes.cuts.length, 0)
})

test('two-key narration semantic spares short beats, negated-action restraint, and multi-predicate action sequences', async () => {
  const cases = [
    ['His head dives.', 'His head dives.'],
    ['She comes watching herself.', 'She comes watching herself.'],
    [
      'Her whole arm trembles with the effort of not pushing it in herself.',
      'Her whole arm trembles',
    ],
    [
      'Her head lifts off the cushion and points toward his voice, and her real voice comes out cracked, cam register gone.',
      'Her head lifts off the cushion',
    ],
  ]
  for (const [line, hot] of cases) {
    const text = `She hung her coat by the stairs. ${line} She walked into the kitchen.`
    const res = await redpen(text, scorer([hot], 0.86, embedUd), SETTINGS, [])
    assert.equal(res.text, text, line)
    assert.equal(res.cuts.length, 0, line)
  }

  const shortDomain = 'She kept a private score.'
  const domainText = `She hung her coat by the stairs. ${shortDomain} She walked into the kitchen.`
  const domainSettings = {
    ...SETTINGS,
    packBody: false,
    packMelodrama: false,
    packLegal: false,
    packClerical: false,
    packQuips: false,
    packCounting: true,
  }
  assert.equal(
    (await redpen(domainText, scorer([], 0.01, embedUd), domainSettings, [])).text,
    domainText,
  )
  const domainRes = await redpen(
    domainText,
    scorer([shortDomain], 0.86, embedUd),
    domainSettings,
    [],
  )
  assert.equal(domainRes.text, 'She hung her coat by the stairs. She walked into the kitchen.')
  assert.ok(
    domainRes.cuts.some((cut) => cut.why?.hits.some((h) => h.entry === 'trope:semantic-counting')),
  )
})

test('fingerprintOf changes when customPrototypes change and ignores prototype array order', () => {
  const a = { id: 'v1', text: 'one', vector: 'AAAA' }
  const b = { id: 'v2', text: 'two', vector: 'BBBB' }
  assert.notEqual(fingerprintOf({ ...DEFAULTS, customPrototypes: [a] }), fingerprintOf(DEFAULTS))
  assert.equal(
    fingerprintOf({ ...DEFAULTS, customPrototypes: [a, b] }),
    fingerprintOf({ ...DEFAULTS, customPrototypes: [b, a] }),
  )
})

test('scorchContext preserves ELECTRA UD embeddings on sentences parsed in udForSentences', async () => {
  const ctx = await scorchContext(
    'She opened the door. The silver compass rattled softly on the table.',
    { ...DEFAULTS, useDefaultWords: false, customWords: 'silver compass' },
    [],
    embedUd,
  )
  assert.ok(ctx)
  const parsed = ctx.ud.find((tokens) => tokens.length > 0)
  assert.ok(parsed)
  const emb = getUdEmbeddings(parsed)
  assert.ok(emb && emb.dim > 0 && emb.vectors.length === parsed.length * emb.dim)
})
