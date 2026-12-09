import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { clearTicCache, findTics } from '../src/tic.js'

const KEY = 'N:knuckle V:turn white'

beforeEach(() => {
  clearTicCache()
})

function workedMessages() {
  return [
    { mes: 'Hello.' },
    { mes: 'Her knuckles turned white today.' },
    { mes: 'His knuckles turn white.' },
    { mes: 'Her knuckles turning white.' },
  ]
}

test('fires once for the same phrase across three replies with different verb forms', async () => {
  const rows = await findTics(workedMessages())
  assert.deepEqual(rows, [
    {
      key: KEY,
      phrase: 'knuckles turning white',
      count: 3,
      example: 'Her knuckles turning white.',
      lastReply: 3,
    },
  ])
})

test('surfaces the last duplicate gram within the latest sentence', async () => {
  const messages = [
    { mes: 'Hello.' },
    { mes: 'Her knuckles turned white today.' },
    { mes: 'His knuckles turn white.' },
    { mes: 'Her knuckles turned white and his knuckles turn white.' },
  ]
  const rows = await findTics(messages)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].key, KEY)
  assert.equal(rows[0].phrase, 'knuckles turn white')
  assert.equal(rows[0].example, 'Her knuckles turned white and his knuckles turn white.')
})

test('does not fire when only two of three occurrences fall in the last ten replies', async () => {
  const messages = [{ mes: 'Hello.' }]
  for (let at = 1; at <= 24; at++) messages.push({ mes: `Unique${at} passage.` })
  messages[14] = { mes: 'The sprinkler ticks outside.' }
  messages[23] = { mes: 'The sprinkler ticks outside.' }
  messages[24] = { mes: 'The sprinkler ticks outside.' }
  assert.deepEqual(await findTics(messages), [])
})

test('ignores repetition that appears only in bracketed status lines', async () => {
  const messages = [
    { mes: 'Hello.' },
    { mes: '[knuckles turned white]\nAlpha opens.' },
    { mes: '[knuckles turn white]\nBravo closes.' },
    { mes: '[knuckles turning white]\nCinder falls.' },
  ]
  assert.deepEqual(await findTics(messages), [])
})

test('ignores repetition that appears only inside opaque tags', async () => {
  const messages = [
    { mes: 'Hello.' },
    { mes: '<hud>her knuckles turned white</hud> Alpha opens.' },
    { mes: '<hud>his knuckles turn white</hud> Bravo closes.' },
    { mes: '<hud>knuckles turning white</hud> Cinder falls.' },
  ]
  assert.deepEqual(await findTics(messages, { opaqueTags: 'hud' }), [])
})

test('fires for a whole two-token sentence repeated across three replies', async () => {
  const messages = [
    { mes: 'Hello.' },
    { mes: 'Noted down.' },
    { mes: 'Noted down.' },
    { mes: 'Noted down.' },
  ]
  assert.deepEqual(await findTics(messages), [
    { key: 'V:note down', phrase: 'Noted down', count: 3, example: 'Noted down.', lastReply: 3 },
  ])
})

test('drops a proper noun without breaking the phrase that follows it', async () => {
  const messages = [
    { mes: 'Hello.' },
    { mes: "Maria's knuckles turned white today." },
    { mes: "Maria's knuckles turn white." },
    { mes: "Maria's knuckles turning white." },
  ]
  assert.deepEqual(await findTics(messages), [
    {
      key: KEY,
      phrase: 'knuckles turning white',
      count: 3,
      example: "Maria's knuckles turning white.",
      lastReply: 3,
    },
  ])
})

test('drops an untagged capitalised possessive name', async () => {
  const messages = [
    { mes: 'Hello.' },
    { mes: "Zorblax's knuckles turned white today." },
    { mes: "Zorblax's knuckles turn white." },
    { mes: "Gandalf's knuckles turning white." },
  ]
  assert.deepEqual(await findTics(messages), [
    {
      key: KEY,
      phrase: 'knuckles turning white',
      count: 3,
      example: "Gandalf's knuckles turning white.",
      lastReply: 3,
    },
  ])
})

test('phrase and example come from masked text, without tag fragments', async () => {
  const messages = [
    { mes: 'Hello.' },
    { mes: 'Her <em>cold</em> eyes widened slowly.' },
    { mes: 'Her <em>cold</em> eyes widened slowly.' },
    { mes: 'Her <em>cold</em> eyes widened slowly.' },
  ]
  const rows = await findTics(messages)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].phrase, 'cold eyes widened slowly')
  assert.equal(rows[0].example, 'Her cold eyes widened slowly.')
})

test('tokens either side of an opaque tag never form a gram', async () => {
  const messages = [
    { mes: 'Hello.' },
    { mes: 'Alpha <hud>secret stuff</hud> bravo runs quickly today.' },
    { mes: 'Alpha <hud>secret stuff</hud> bravo runs quickly today.' },
    { mes: 'Alpha <hud>secret stuff</hud> bravo runs quickly today.' },
  ]
  // Only the contiguous right-hand side may fire.
  const rows = await findTics(messages, { opaqueTags: 'hud' })
  assert.deepEqual(
    rows.map((row) => row.phrase),
    ['bravo runs quickly today'],
  )
})

test('hides a row whose key is dismissed', async () => {
  assert.deepEqual(await findTics(workedMessages(), { dismissed: [KEY] }), [])
})

test('hides a row whose key is adopted', async () => {
  assert.deepEqual(await findTics(workedMessages(), { adopted: new Set([KEY]) }), [])
})

test('hides a row whose phrase is already listed, ignoring case', async () => {
  assert.deepEqual(await findTics(workedMessages(), { listed: ['KNUCKLES TURNING WHITE'] }), [])
})

test('keeps only the longest gram when shorter grams share the same reply set', async () => {
  const messages = [
    { mes: 'Hello.' },
    { mes: 'Her knuckles turned white today.' },
    { mes: 'His knuckles turn white today.' },
    { mes: 'Her knuckles turning white today.' },
  ]
  assert.deepEqual(await findTics(messages), [
    {
      key: 'N:knuckle V:turn white today',
      phrase: 'knuckles turning white today',
      count: 3,
      example: 'Her knuckles turning white today.',
      lastReply: 3,
    },
  ])
})

test('stops firing once fewer than three occurrences remain in the last ten replies', async () => {
  const messages = [
    { mes: 'Hello.' },
    { mes: 'Her knuckles turned white.' },
    { mes: 'His knuckles turn white.' },
    { mes: 'Her knuckles turning white.' },
  ]
  for (let at = 4; at <= 13; at++) messages.push({ mes: `Unique${at} passage.` })
  assert.equal((await findTics(messages.slice(0, 4))).length, 1)
  assert.deepEqual(await findTics(messages), [])
})

test('counts a repeated phrase inside dialogue sentences', async () => {
  const messages = [
    { mes: 'Hello.' },
    { mes: '"Her knuckles turned white." She paused.' },
    { mes: '"His knuckles turn white." He lingered.' },
    { mes: '"Knuckles turning white." They waited.' },
  ]
  assert.deepEqual(await findTics(messages), [
    {
      key: KEY,
      phrase: 'Knuckles turning white',
      count: 3,
      example: '"Knuckles turning white."',
      lastReply: 3,
    },
  ])
})

test('never fires on the greeting alone', async () => {
  const messages = [
    { mes: 'Her knuckles turn white.' },
    { mes: 'His knuckles turned white.' },
    { mes: 'Knuckles turning white.' },
  ]
  assert.deepEqual(await findTics(messages), [])
})

test('keys the cache by opaque tags and survives clearing', async () => {
  const messages = [
    { mes: 'Hello.' },
    { mes: '<hud>Her knuckles turned white.</hud> Alpha opens.' },
    { mes: '<hud>His knuckles turn white.</hud> Bravo closes.' },
    { mes: '<hud>Knuckles turning white.</hud> Cinder falls.' },
  ]
  assert.deepEqual(await findTics(messages, { opaqueTags: 'hud' }), [])
  assert.equal((await findTics(messages)).length, 1)
  clearTicCache()
  assert.deepEqual(await findTics(messages, { opaqueTags: 'hud' }), [])
})
