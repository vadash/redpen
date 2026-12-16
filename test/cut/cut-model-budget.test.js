import assert from 'node:assert/strict'
import { test } from 'node:test'
import { redpen } from '../../src/cut/cut.js'
import { scorer } from '../scorer.js'

const settings = { useDefaultWords: false, maxCutFraction: 0.25 }
const action = 'She handed the brass key to the guard at the eastern gate.'
const breath = 'Her breath hitched and her heart hammered against her ribs.'
const pause = 'For a long moment the silence stretched between them.'

test('a transfer is protected before budget ranking', async () => {
  const audit = { near: [], gated: [], grammar: [], budget: [] }
  const result = await redpen(`${action} ${breath}`, scorer([action, breath]), settings, [], audit)
  assert.equal(result.text, action)
  assert.deepEqual(audit.budget, [])
})

test('a tight budget removes a generic pause before a concrete action', async () => {
  const result = await redpen(`${action} ${pause}`, scorer([action, pause]), settings)
  assert.equal(result.text, action)
})

test('competing tails rank the proposed omissions without the actions they leave behind', async () => {
  const transfer = 'handing the brass key to the guard at the eastern gate'
  const reaction = 'his heart hammering loudly against his ribs'
  const first = `She crossed the bridge, ${transfer}.`
  const result = await redpen(
    `${first} He shut the door, ${reaction}.`,
    scorer([transfer, reaction]),
    settings,
  )
  assert.equal(result.text, `${first} He shut the door.`)
})

test('an earlier narrated beat breaks a tie between two kinds of filler', async () => {
  const result = await redpen(`${breath} ${pause}`, scorer([breath, pause]), settings, [
    'He turned away. For a long moment, the silence stretched between them.',
  ])
  assert.equal(result.text, breath)
})

test('confidence breaks ties between equally generic beats before source order', async () => {
  const lower = scorer([breath], 0.996)
  const higher = scorer([pause], 0.999)
  const score = Object.assign((text) => (text === breath ? lower(text) : higher(text)), {
    udParse: higher.udParse,
  })
  const result = await redpen(`${breath} ${pause}`, score, settings)
  assert.equal(result.text, breath)
})

test('dialogue and opaque history leave equal beats in source order', async () => {
  const result = await redpen(`${breath} ${pause}`, scorer([breath, pause]), settings, [
    `"${pause}"`,
    `<div>${pause}</div>`,
    'For a long moment "Wait!" the silence stretched between them.',
  ])
  assert.equal(result.text, pause)
})

test('budget floor caps at 55% on tiny replies instead of letting 75 chars take most of the reply', async () => {
  const keeper = 'She walked out onto the bright balcony.'
  const slopA = 'Her breath hitched inside her tight throat.'
  const slopB = 'His knuckles turned white around the cold mug.'
  const text = `${keeper} ${slopA} ${slopB}`
  const audit = { near: [], gated: [], grammar: [], budget: [] }
  const result = await redpen(text, scorer([slopA, slopB]), settings, [], audit)
  assert.equal(result.text, `${keeper} ${slopB}`)
  assert.deepEqual(audit.budget, [slopB])
})

test('competing partial tails break ties by span-local score rather than sentence-wide max', async () => {
  const first =
    'She steps across the bright kitchen toward the sunlit porch window, eyes darting nervously across every quiet corner of the room.'
  const second =
    'He sets the warm iron kettle beside the blue stoneware mugs, breath hitching sharply against his tight ribs for a second.'
  const text = `${first} ${second}`
  const tailA = 'eyes darting nervously across every quiet corner of the room'
  const tailB = 'breath hitching sharply against his tight ribs for a second'
  const baseA = scorer([tailA], 0.999)
  const baseB = scorer([tailB], 0.995)
  const score = Object.assign(
    (candidate) => {
      if (candidate.includes('eyes darting')) {
        return baseA(candidate).map((piece) =>
          piece.word && piece.prob >= 0.5 && piece.text !== 'eyes'
            ? { ...piece, prob: 0.55 }
            : piece,
        )
      }
      return baseB(candidate)
    },
    { udParse: baseA.udParse },
  )
  const result = await redpen(text, score, {
    useDefaultWords: false,
    maxCutFraction: 0.25,
  })
  assert.equal(result.text, `${first} He sets the warm iron kettle beside the blue stoneware mugs.`)
})
