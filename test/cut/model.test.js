// Surrounding sentences give cut candidates enough budget and surviving text to pass the whole-reply guard; the model scores each sentence body separately.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
// biome-ignore lint/performance/noNamespaceImport: loadScorer takes the transformers namespace object
import * as transformers from '@huggingface/transformers'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { configureTransformers, loadScorer } from '../../src/cut/model.js'
const score = await loadScorer(transformers)
const reference = JSON.parse(readFileSync(new URL('../reference.json', import.meta.url), 'utf8'))

test('q8 scoring keeps every reference sentence on the same side of 0.7 and 0.99', async () => {
  for (const { text, offsets, probs } of reference) {
    const expected = Math.max(...probs.filter((_, token) => offsets[token][1] > offsets[token][0]))
    const actual = Math.max(...(await score(text)).map((piece) => piece.prob))
    for (const threshold of [0.7, 0.99]) {
      assert.equal(
        actual >= threshold,
        expected >= threshold,
        `${text}: ${actual} vs ${expected} at ${threshold}`,
      )
    }
  }
})

test('the default pipeline cuts stock reactions and keeps the surrounding actions', async () => {
  const reply =
    'He pulls the chair out for you and sits down across the table. Her breath hitches. She crosses the room and stays there, chest heaving. The rain has stopped by the time you reach the car.'
  const { text } = await redpen(reply, score, DEFAULTS)
  assert.equal(text.includes('Her breath hitches'), false)
  assert.ok(text.includes('She crosses the room and stays there.'))
  assert.equal(text.includes('chest heaving'), false)
  assert.ok(text.includes('He pulls the chair out'))
  assert.ok(text.includes('The rain has stopped'))
})

test('the real model leaves a clean reply untouched', async () => {
  const reply =
    'He sets the cup down and opens the window. She hands you the keys and gets in on the passenger side.'
  assert.equal((await redpen(reply, score, DEFAULTS)).text, reply)
})

test('real parse trims a bite-lip clause past the UD piece cap to its comma boundary, no remnant', async () => {
  const fillerRaw = Array(45)
    .fill('she walks to the market and buys warm bread near the river')
    .join(', ')
  const filler = fillerRaw[0].toUpperCase() + fillerRaw.slice(1)
  const text = `He nods there. ${filler}, and she bites her lip with a practiced little giggle. She waits there today.`
  const { text: out } = await redpen(text, score, {
    ...DEFAULTS,
    useDefaultWords: true,
    customWords: '',
    scorchFallback: 0.35,
    threshold: 0.99,
  })
  assert.equal(out, `He nods there. ${filler}. She waits there today.`)
})

test('a run-on sentence past the token limit still scores its tail', async () => {
  const lead = Array(28).fill('she walks to the market and buys warm bread,').join(' ')
  const text = `${lead} her breath hitches badly in her chest.`
  const scored = await score(text)
  const tail = scored.slice(-8)
  assert.ok(Math.max(...tail.map((piece) => piece.prob)) > 0.5)
})

test('configureTransformers enables ONNX WASM worker proxy in browser environments with Worker support', () => {
  const hadWindow = Object.hasOwn(globalThis, 'window')
  const hadWorker = Object.hasOwn(globalThis, 'Worker')
  const prevWindow = globalThis.window
  const prevWorker = globalThis.Worker
  try {
    globalThis.window = /** @type {Window & typeof globalThis} */ ({})
    globalThis.Worker = /** @type {typeof Worker} */ (/** @type {unknown} */ (() => undefined))
    /** @type {{ env: { allowLocalModels: boolean, allowRemoteModels: boolean, useBrowserCache: boolean, useWasmCache: boolean, localModelPath: string, backends: { onnx: { wasm: { wasmPaths?: unknown, proxy?: boolean } } } } }} */
    const stub = {
      env: {
        allowLocalModels: false,
        allowRemoteModels: true,
        useBrowserCache: true,
        useWasmCache: true,
        localModelPath: '',
        backends: { onnx: { wasm: {} } },
      },
    }
    configureTransformers(
      /** @type {typeof import('@huggingface/transformers')} */ (/** @type {unknown} */ (stub)),
    )
    assert.equal(stub.env.backends.onnx.wasm.proxy, true)
  } finally {
    if (hadWindow) globalThis.window = prevWindow
    else Reflect.deleteProperty(globalThis, 'window')
    if (hadWorker) globalThis.Worker = prevWorker
    else Reflect.deleteProperty(globalThis, 'Worker')
  }
})
