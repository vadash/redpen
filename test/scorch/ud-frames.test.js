import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { assertSpanInvariant, scorer } from '../scorer.js'

const CARRIER_BEFORE = 'She sets the mug down.'
const CARRIER_AFTER = 'He closes the cupboard.'
const KEPT = `${CARRIER_BEFORE} ${CARRIER_AFTER}`

/**
 * @param {string} target
 * @param {Partial<import('../../src/core/types.js').Settings>} [overrides]
 */
async function cut(target, overrides = {}) {
  const text = `${CARRIER_BEFORE} ${target} ${CARRIER_AFTER}`
  const result = await redpen(text, scorer([]), { ...DEFAULTS, ...overrides })
  assertSpanInvariant(text, result.cuts)
  return result.text
}

test('UD counting frames catch numbers >20, named subjects, tallies, and numeral echoes', async () => {
  for (const line of [
    '"Three times now. THREE. I counted."',
    '"That makes four deflections since lunch."',
    '"Keep score if you want, that is twenty-four warnings already."',
    'Mara counted four infractions before he reached the sink.',
    'That was three. He waited for four.',
    'That brought the running total to thirty-one quiet concessions.',
    'Twice now. Twice, without blinking.',
    '"Not two, not three, five separate excuses in one evening."',
    '"Point one for honesty, minus three for timing."',
  ]) {
    assert.equal(await cut(line), KEPT, line)
  }
})

test('UD counting frames spare clock times, ages, distances, and ordinary physical counts', async () => {
  for (const clean of [
    'The bakery opens at six thirty, so she sets her watch.',
    'She was nineteen when her family sold the farmhouse.',
    'He turns twenty-eight next Thursday.',
    'He counts out fourteen dollars in crumpled bills.',
    'They waited forty minutes for the late train.',
    'We count three horses in the field.',
    'She knocked three times.',
    '"Meet me at seven near the fountain," he says.',
    'where r u. im doing rounds in 45',
    "\"You're twenty-five, I'm eighteen, that's seven years.\"",
    '"Then I\'m back here by like two, because honestly she only has like two hours of yelling in her."',
    '"I wanted you to catch me. Once. Just once."',
  ]) {
    assert.equal(await cut(clean), `${CARRIER_BEFORE} ${clean} ${CARRIER_AFTER}`, clean)
  }
})

test('UD authority and prohibition frames generalize across tense, voice, narration, and synonyms', async () => {
  for (const line of [
    '"That is a new rule. I just made it."',
    '"I do not make the rules, I only enforce them."',
    'She did not make the rules, she merely witnessed them.',
    'That became official canon the moment it left her mouth.',
    'It was simple math, cold and undeniable.',
    '"That is unlawful and you know it."',
    '"You can\'t just say that and turn around."',
    '"You don\'t get to rewrite what happened."',
    '"You are not allowed to look that calm right now."',
    'She did not get to vanish and pretend nothing shifted.',
    'He could not just say her name like that and walk out.',
    'Nobody gets to change the terms halfway down the street.',
  ]) {
    assert.equal(await cut(line), KEPT, line)
  }
})

test('UD bookkeeping frames catch participle fragments and clerical target clauses while sparing physical files', async () => {
  for (const line of [
    '"Noted down."',
    '"Logged and archived."',
    'Recorded.',
    'Filed.',
    'She entered it into the column marked unfinished business.',
    'Archived in the back of his mind, tabbed and cross-referenced.',
    'She cataloged the hesitation and chalked it up in the margin.',
    '"Put that in the permanent file."',
  ]) {
    assert.equal(await cut(line), KEPT, line)
  }
  const literal = 'She tucked the tax form into the blue folder on her desk.'
  assert.equal(
    await cut(literal, { packLegal: false, packCounting: false }),
    `${CARRIER_BEFORE} ${literal} ${CARRIER_AFTER}`,
  )
})

test('UD indictment frames catch declarative 2-PP accusations, indefinites, and comma-less variants', async () => {
  for (const line of [
    '"You left the gate unlocked, in the rain, at midnight."',
    '"You kissed him in a dark room before breakfast."',
    '"You lied to me on the porch after dinner."',
    '"You hid my coat in a locked closet during the storm."',
    '"You took the spare keys. In my kitchen. At two in the morning."',
    'You dropped the suitcase in the lobby in front of everyone.',
    'You called her from a quiet hallway after midnight.',
  ]) {
    assert.equal(await cut(line), KEPT, line)
  }
  const clean = '"You left the porch window open again."'
  assert.equal(await cut(clean), `${CARRIER_BEFORE} ${clean} ${CARRIER_AFTER}`)
})

test('UD commentary and contrast frames catch inline Not X, Y and strong meta-commentary', async () => {
  for (const line of [
    'Not anger, relief.',
    'Not fear—recognition.',
    'Never guilt. Just quiet calculation.',
    'Which was the scary part.',
    'Which really was the scary part.',
    "Which isn't a problem.",
    'Which might be a problem.',
    'And he hated how much it mattered.',
    'And the worst part was she knew it.',
    '"And that is the part you will not admit out loud."',
    '"Not a smirk, a grin, which is somehow worse."',
    'The truth kept arriving half a second ahead of her voice.',
    '"And we both know how loud that silence just got."',
    'Not triumph. Not sorrow. Something sharper in between.',
  ]) {
    assert.equal(await cut(line), KEPT, line)
  }
  assert.equal(
    await cut(
      'Her hips keep rolling on the buried toy, desperate, chasing any friction, and her voice comes apart into a thin wheedling thing with no volume left in it at all, which is somehow louder than all the screaming was.',
    ),
    `${CARRIER_BEFORE} Her hips keep rolling on the buried toy, desperate, chasing any friction, and her voice comes apart into a thin wheedling thing with no volume left in it at all. ${CARRIER_AFTER}`,
  )
  assert.equal(
    await cut('She goes quiet above you, which is louder than anything she has done all night.'),
    `${CARRIER_BEFORE} She goes quiet above you. ${CARRIER_AFTER}`,
  )
  for (const comparative of [
    'louder',
    'worse',
    'quieter',
    'softer',
    'scarier',
    'sadder',
    'stranger',
    'harder',
  ]) {
    assert.equal(
      await cut(`She goes quiet, which is somehow ${comparative}.`),
      `${CARRIER_BEFORE} She goes quiet. ${CARRIER_AFTER}`,
      comparative,
    )
  }
})
