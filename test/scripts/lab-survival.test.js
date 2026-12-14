import assert from 'node:assert/strict'
import { test } from 'node:test'
import { measureReply } from '../../scripts/lab-survival.js'

test('an overcut loses precision and action even when it gets all the slop', () => {
  const reply = {
    mes: 'He ran. Breath caught. "Wait!"',
    action: ['He ran.'],
    repeat: ['Breath caught.'],
    dialogue: ['"Wait!"'],
  }
  assert.deepEqual(measureReply(reply, '"Wait!"', [[0, 22]]), {
    slopRecall: [1, 1],
    cutPrecision: [2, 4],
    actionPreservation: [0, 1],
    dialogueDamage: [0, 1],
    brokenRemainders: [0, 0],
    repeatedFamilySurvival: [0, 1],
    tagCorruption: [0, 0],
    emptyReplies: [0, 1],
  })
})

test('a partial cut can leave a broken fragment and a surviving recurrence', () => {
  const reply = {
    mes: 'Go. Her breath caught in her throat.',
    repeat: ['Her breath caught in her throat.'],
    broken: ['In her throat.'],
  }
  const metrics = measureReply(reply, 'Go. In her throat.', [[4, 21]])
  assert.deepEqual(metrics.slopRecall, [0, 1])
  assert.deepEqual(metrics.repeatedFamilySurvival, [1, 1])
  assert.deepEqual(metrics.brokenRemainders, [1, 1])
})

test('balanced tags with changed attributes can hide an empty reply and lost dialogue', () => {
  const reply = { mes: '<b id="a">"Go!"</b>', dialogue: ['"Go!"'] }
  const metrics = measureReply(reply, '<b id="b"></b>', [[0, reply.mes.length]])
  assert.deepEqual(metrics.cutPrecision, [0, 1])
  assert.deepEqual(metrics.dialogueDamage, [1, 1])
  assert.deepEqual(metrics.tagCorruption, [1, 1])
  assert.deepEqual(metrics.emptyReplies, [1, 1])
})

test('a repeated label must identify which occurrence belongs to the family', () => {
  const reply = { mes: 'Once. Once.', repeat: ['Once.'] }
  assert.throws(() => measureReply(reply, 'Once.', [[0, 5]]), {
    message: 'Expected one occurrence of "Once." in Once. Once.',
  })
})
