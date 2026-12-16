import assert from 'node:assert/strict'
import { test } from 'node:test'
import { redpen } from '../../src/cut/cut.js'
import { scorer } from '../scorer.js'

const modelOnly = { useDefaultWords: false }
/** @returns {import('../../src/core/types.js').CutAudit} */
const auditOf = () => ({ near: [], gated: [], grammar: [], budget: [] })

test('missed slop includes borderline narration and excludes protected text', async () => {
  const audit = auditOf()
  const text = 'He sets the cup down, jaw tight. "Jaw tight." <hud>Jaw tight.</hud>'
  const result = await redpen(
    text,
    scorer(['jaw tight', 'Jaw tight'], 0.83),
    { ...modelOnly, opaqueTags: 'hud' },
    [],
    audit,
  )
  assert.equal(result.text, text)
  assert.deepEqual(audit.near, [{ text: 'He sets the cup down, jaw tight.', score: 0.83 }])
})

test('missed slop accounts for the higher short sentence threshold', async () => {
  const audit = auditOf()
  await redpen(
    'She stares at the red wine. She ties the rope.',
    scorer(['She stares at the red wine'], 0.97),
    modelOnly,
    [],
    audit,
  )
  assert.deepEqual(audit.near, [{ text: 'She stares at the red wine.', score: 0.97 }])
})

test('missed slop distinguishes protected actions from cuts over budget', async () => {
  const audit = auditOf()
  const action = 'She crosses the room, and stays there.'
  const filler =
    'His breath catches in his throat as he struggles to remember how to breathe again for the first time.'
  const text = `${action} ${filler}`
  const result = await redpen(text, scorer(['and stays there', filler]), modelOnly, [], audit)
  assert.equal(result.text, text)
  assert.deepEqual(audit.grammar, [action])
  assert.deepEqual(audit.budget, [filler])
})

test('missed slop reports only the surviving first occurrence of a repeated tic', async () => {
  const audit = auditOf()
  const result = await redpen(
    'She met his eyes. She met his eyes. He sat down.',
    scorer([]),
    {},
    [],
    audit,
  )
  assert.equal(result.text, 'She met his eyes. He sat down.')
  assert.deepEqual(audit.gated, ['She met his eyes'])
})

test('guard attribution separates tailDropsClause and shortThreshold rejections', async () => {
  const audit = { ...auditOf(), guards: {} }
  const action = 'She crosses the room, and stays there.'
  const shortLine = 'She stares at the red wine.'
  const text = `${action} ${shortLine} She ties the rope.`
  await redpen(
    text,
    scorer(['and stays there', 'She stares at the red wine'], 0.97),
    modelOnly,
    [],
    audit,
  )
  assert.equal(audit.guards.tailDropsClause, 1)
  assert.equal(audit.guards.shortThreshold, 1)
})
