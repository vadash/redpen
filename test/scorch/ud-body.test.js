import assert from 'node:assert/strict'
import { test } from 'node:test'
import { assertSpanInvariant, scorch } from '../scorer.js'

const settings = { useDefaultWords: true, packBody: true }
const kept = 'He nods there. She sits down.'

test('unified goldfish frame catches mouth/lips/jaw open-close paraphrases including proper names and multi-sentence fragments', async () => {
  const cases = [
    'Her mouth opens, closes, and opens again.',
    'His lips parted, then snapped shut without a sound.',
    "Clara's jaw dropped, clamped shut, and parted once more.",
    'His jaw unhinged, shut tight, and parted again.',
    'Her mouth opened. Closed. Opened again.',
    'He opened his mouth. Closed it. Opened it again.',
    'She opened her mouth, closed it, and opened it again.',
  ]
  for (const line of cases) {
    const input = `He nods there. ${line} She sits down.`
    const result = await scorch(input, settings)
    assert.equal(result.text, kept, line)
    assertSpanInvariant(input, result.cuts)
  }
})

test('unified body-state frame catches knuckles/fingers/fists color and tension paraphrases in narration and dialogue', async () => {
  const narration = [
    "Mara's fingers went chalky around the steel rim.",
    'Her knuckles blanched until the skin looked bloodless.',
    "Devon's fist tightened until his knuckles turned pale.",
    'His knuckles went white on the strap of his duffel.',
    'Her fingers were ashen on the railing.',
  ]
  for (const line of narration) {
    const input = `He nods there. ${line} She sits down.`
    const result = await scorch(input, settings)
    assert.equal(result.text, kept, line)
    assertSpanInvariant(input, result.cuts)
  }

  const dialogue =
    'She points at his hand. "Look at you, your knuckles are turning white over a receipt." She folds the paper.'
  const dlgRes = await scorch(dialogue, settings)
  assert.equal(dlgRes.text.includes('knuckles are turning white'), false)
  assertSpanInvariant(dialogue, dlgRes.cuts)
})

test('unified body frames spare single-polarity mouth actions and non-pallor colors', async () => {
  for (const safe of [
    'He nods there. She opens her mouth to speak. She sits down.',
    'He nods there. His knuckles turned red around the cup. She sits down.',
    'He nods there. Her mouth opens as the door closes now today. She sits down.',
    'He nods there. Your mouth opens, and you close your eyes now today. She sits down.',
  ]) {
    assert.equal((await scorch(safe, settings)).text, safe, safe)
  }
})
