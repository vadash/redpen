import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, fingerprintOf } from '../../src/cut/cut.js'
import { modelRun, scorch } from '../scorer.js'

test('settings fingerprint covers every default and normalizes list spellings', () => {
  const expected =
    '[0.95,0.3,true,true,0.35,true,["legal"],[],true,[],false,true,true,true,true,true,true,true,["script","style"]]'
  assert.equal(
    fingerprintOf({ ...DEFAULTS, customWords: 'legal', opaqueTags: 'style|script' }),
    expected,
  )
  assert.equal(
    fingerprintOf({ ...DEFAULTS, customWords: ['legal'], opaqueTags: ['style', 'script'] }),
    expected,
  )
  assert.notEqual(fingerprintOf({ ...DEFAULTS, threshold: 0.9 }), expected)
  assert.equal(
    fingerprintOf({ ...DEFAULTS, ignoredKeys: ['word:b', 'word:a'] }),
    fingerprintOf({ ...DEFAULTS, ignoredKeys: ['word:a', 'word:b'] }),
  )
})

test('cut trailing narration leaves no orphaned comma inside the closing quote', async () => {
  const text = `"I'm fine," her breath hitched in her chest.`
  const result = await modelRun(text, ['her breath hitched in her chest'])
  assert.equal(result.text, `"I'm fine"`)
})

test('orphaned comma before a kept capitalised sentence is dropped', async () => {
  const text = `"I'm fine," her breath hitched. She left the room.`
  const result = await modelRun(text, ['her breath hitched'])
  assert.equal(result.text, `"I'm fine" She left the room.`)
})

test('orphaned comma before an emphasised, quoted, digit-led, or tagged sentence is dropped', async () => {
  const cases = [
    [`"I'm fine," her breath hitched. *He left the room.*`, `"I'm fine" *He left the room.*`],
    [
      `"I'm fine," her breath hitched. "Wait for me," she called out today.`,
      `"I'm fine" "Wait for me," she called out today.`,
    ],
    [
      `"I'm fine," her breath hitched.\n\n3 days passed quietly by.`,
      `"I'm fine"\n\n3 days passed quietly by.`,
    ],
    [
      `"I'm fine," her breath hitched. <i>He left the room.</i>`,
      `"I'm fine" <i>He left the room.</i>`,
    ],
    [
      `"I'm fine," her breath hitched. 'Come on.' She waits there today.`,
      `"I'm fine" 'Come on.' She waits there today.`,
    ],
    [`"I'm fine," her breath hitched badly. [She turned away.]`, `"I'm fine" [She turned away.]`],
  ]
  for (const [text, expected] of cases) {
    assert.equal((await modelRun(text, ['her breath hitched'])).text, expected, text)
  }
})

test('orphaned comma inside a closing tag at the reply end is dropped, a tagged attribution keeps it', async () => {
  const hot = ['heart hammering wildly in her chest']
  const lead = 'She filed the paper, heart hammering wildly in her chest. '
  assert.equal(
    (await modelRun(`${lead}<em>"I'm fine,"</em>`, hot)).text,
    `She filed the paper. <em>"I'm fine"</em>`,
  )
  assert.equal(
    (await modelRun(`${lead}<em>"I'm fine,"</em> she whispered quietly.`, hot)).text,
    `She filed the paper. <em>"I'm fine,"</em> she whispered quietly.`,
  )
})

test('a cut elsewhere keeps the comma in normal dialogue', async () => {
  const text = '"Stop it," Alice snapped at him today. The illegal clause binds them today now.'
  assert.equal(
    (await scorch(text, { customWords: 'illegal' })).text,
    '"Stop it," Alice snapped at him today. The clause binds them today now.',
  )
  const yes = '"Yes," I agreed with her today. The illegal clause binds them today now.'
  assert.equal(
    (await scorch(yes, { customWords: 'illegal' })).text,
    '"Yes," I agreed with her today. The clause binds them today now.',
  )
})

test('a leading decimal inside quotes keeps its dot', async () => {
  const text =
    'She raised the ".50 caliber" pistol up today. The illegal clause binds them today now.'
  assert.equal(
    (await scorch(text, { customWords: 'illegal' })).text,
    'She raised the ".50 caliber" pistol up today. The clause binds them today now.',
  )
})

test('a fallen mid-sentence quote leaves its continuation lowercase', async () => {
  const text = `She whispered, "That's arithmetic," and bolted from the room today.`
  assert.equal(
    (await scorch(text, { customWords: 'arithmetic' })).text,
    'She whispered, and bolted from the room today.',
  )
})
