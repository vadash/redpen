import assert from 'node:assert/strict'
import { test } from 'node:test'
// biome-ignore lint/performance/noNamespaceImport: loadUdParser takes the transformers namespace object
import * as transformers from '@huggingface/transformers'
import { configureTransformers, loadTokenizer } from '../../src/cut/model.js'
import {
  loadPrototypeBank,
  matchCustomPrototypes,
  scoreBuiltinPrototypes,
} from '../../src/scorch/prototypes.js'
import { loadUdParser } from '../../src/scorch/ud.js'
import {
  cosineSim,
  decodeUnitVectorInt8,
  encodeUnitVectorInt8,
  getUdEmbeddings,
  poolTokenVector,
} from '../../src/scorch/ud-embeddings.js'
import { decodeSlopHead, loadSlopHead, slopHeadPrior } from '../../src/scorch/ud-slop-head.js'

configureTransformers(transformers)
const tokenizer = await loadTokenizer(transformers)
const udParse = await loadUdParser(transformers, tokenizer)
const head = await loadSlopHead()
const bank = await loadPrototypeBank()

test('udParse attaches 256d embeddings without mutating UdToken keys and matches udParse.embed', async () => {
  assert.ok(udParse.embed)
  const text = 'She folded the receipt and put it on the counter.'
  const [tokens] = await udParse([text])
  assert.ok(tokens.length > 0)
  assert.deepEqual(Object.keys(tokens[0]).sort(), [
    'deprel',
    'end',
    'head',
    'start',
    'text',
    'upos',
  ])
  const emb = getUdEmbeddings(tokens)
  assert.ok(emb)
  assert.equal(emb.dim, 256)
  const pooled = poolTokenVector(tokens)
  assert.ok(pooled)
  const [embedded] = await udParse.embed([text])
  assert.equal(embedded.length, 256)
  assert.ok(cosineSim(pooled, embedded) > 0.999)
})

test('int8 unit vector base64 round-trip preserves cosine similarity above 0.9995', async () => {
  assert.ok(udParse.embed)
  const [vec] = await udParse.embed(['Her knuckles turned bone-white around the mug.'])
  const encoded = encodeUnitVectorInt8(vec)
  const decoded = decodeUnitVectorInt8(encoded)
  assert.ok(decoded)
  assert.equal(decoded.length, vec.length)
  assert.ok(cosineSim(vec, decoded) > 0.9995)
})

test('4th ELECTRA head separates unseen domain slop from clean RP prose and boundaries', async () => {
  assert.ok(head)
  assert.ok(udParse.embed)
  const texts = [
    'That ruling is binding under house statute with zero appeals.',
    'She logged the fourth infraction straight into her mental ledger.',
    'Not mercy, merely a colder calculation that cut far deeper.',
    'His knuckles blanched bloodless around the wooden stair rail.',
    'Can you pick up tomatoes and fresh basil before dinner?',
    'Please do not touch my jacket without asking me first.',
    'The morning train pulls into platform three at 8:15 sharp.',
  ]
  const vecs = await udParse.embed(texts)
  const probs = vecs.map((vec) => decodeSlopHead(vec, head))

  assert.ok(
    probs[0].lawyermaxxing > 0.75,
    `expected lawyermaxxing > 0.75, got ${probs[0].lawyermaxxing}`,
  )
  assert.ok(
    probs[1].counting_bookkeeping > 0.75,
    `expected counting_bookkeeping > 0.75, got ${probs[1].counting_bookkeeping}`,
  )
  assert.ok(
    probs[2].meta_commentary > 0.75,
    `expected meta_commentary > 0.75, got ${probs[2].meta_commentary}`,
  )
  assert.ok(probs[3].body_tic > 0.75, `expected body_tic > 0.75, got ${probs[3].body_tic}`)

  for (let i = 4; i < probs.length; i++) {
    const peak = Math.max(
      probs[i].lawyermaxxing,
      probs[i].counting_bookkeeping,
      probs[i].meta_commentary,
      probs[i].body_tic,
    )
    assert.ok(peak < 0.5, `clean text[${i}] scored too high (${peak}): ${texts[i]}`)
  }
})

test('slopHeadPrior respects disabled packs', () => {
  const probs = {
    lawyermaxxing: 0.95,
    counting_bookkeeping: 0.1,
    meta_commentary: 0.1,
    body_tic: 0.1,
    spoken_slop: 0.9,
  }
  const disabled = slopHeadPrior(
    probs,
    { counting: false, legal: false, clerical: false, quips: false, melodrama: false, body: false },
    { inDialogue: true },
  )
  assert.equal(disabled, null)

  const enabled = slopHeadPrior(
    probs,
    { counting: false, legal: true, clerical: false, quips: false, melodrama: false, body: false },
    { inDialogue: true },
  )
  assert.equal(enabled?.pack, 'legal')
})

test('built-in prototype bank separates domain slop from clean anchors via contrastive margin', async () => {
  assert.ok(bank)
  assert.ok(udParse.embed)
  const [slopVec, cleanVec] = await udParse.embed([
    'Her knuckles went bloodless white where she gripped the porch railing.',
    'She set the two grocery bags beside the kettle and put the milk away.',
  ])
  const allPacks = {
    counting: true,
    legal: true,
    clerical: true,
    quips: true,
    melodrama: true,
    body: true,
  }
  const slopHit = scoreBuiltinPrototypes(slopVec, bank, allPacks)
  const cleanHit = scoreBuiltinPrototypes(cleanVec, bank, allPacks)
  assert.ok(slopHit)
  assert.ok(cleanHit)
  assert.equal(slopHit.pack, 'body')
  assert.ok(slopHit.margin > 0.08, `expected positive margin > 0.08, got ${slopHit.margin}`)
  assert.ok(cleanHit.margin < 0.02, `expected clean margin < 0.02, got ${cleanHit.margin}`)
})

test('matchCustomPrototypes matches semantically similar phrasing and spares clean prose', async () => {
  assert.ok(udParse.embed)
  const [seed, paraphrase, unrelated] = await udParse.embed([
    'A hollow weight settled behind his ribs as the room grew silent.',
    'A heavy emptiness pooled behind her ribs as the parlor went quiet.',
    'Did you remember to grab the umbrella from the coat rack?',
  ])
  const custom = [
    {
      id: 'v-hollow',
      text: 'A hollow weight settled behind his ribs as the room grew silent.',
      vector: encodeUnitVectorInt8(seed),
    },
  ]
  const matched = matchCustomPrototypes(paraphrase, custom, bank)
  const spared = matchCustomPrototypes(unrelated, custom, bank)
  assert.ok(matched, 'expected paraphrased line to match custom prototype')
  assert.equal(matched.id, 'v-hollow')
  assert.equal(spared, null)
})
