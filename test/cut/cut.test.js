import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isSentenceOpening } from '../../src/cut/cut-capitalise.js'
import { DEFAULTS, fingerprintOf } from '../../src/cut/cut.js'
import { effectiveOpaqueTags } from '../../src/lists/lists.js'
import { modelRun, scorch } from '../scorer.js'

test('settings fingerprint covers every default and normalizes list spellings', () => {
  const expected =
    '[0.95,0.25,true,true,0.25,true,["legal"],[],true,[],false,true,true,true,true,true,true,true,["script","style"]]'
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
  assert.equal(result.text, `"I'm fine."`)
})

test('orphaned comma before a kept capitalised sentence is dropped', async () => {
  const text = `"I'm fine," her breath hitched. She left the room.`
  const result = await modelRun(text, ['her breath hitched'])
  assert.equal(result.text, `"I'm fine." She left the room.`)
})

test('orphaned comma before an emphasised, quoted, digit-led, or tagged sentence is dropped', async () => {
  const cases = [
    [`"I'm fine," her breath hitched. *He left the room.*`, `"I'm fine." *He left the room.*`],
    [
      `"I'm fine," her breath hitched. "Wait for me," she called out today.`,
      `"I'm fine." "Wait for me," she called out today.`,
    ],
    [
      `"I'm fine," her breath hitched.\n\n3 days passed quietly by.`,
      `"I'm fine."\n\n3 days passed quietly by.`,
    ],
    [
      `"I'm fine," her breath hitched. <i>He left the room.</i>`,
      `"I'm fine." <i>He left the room.</i>`,
    ],
    [
      `"I'm fine," her breath hitched. 'Come on.' She waits there today.`,
      `"I'm fine." 'Come on.' She waits there today.`,
    ],
    [`"I'm fine," her breath hitched badly. [She turned away.]`, `"I'm fine." [She turned away.]`],
  ]
  for (const [text, expected] of cases) {
    assert.equal((await modelRun(text, ['her breath hitched'])).text, expected, text)
  }
})

test('a complete comma tail trims before the closing quote, including before attribution', async () => {
  const opts = { customWords: ['/okay\\. Okay okay\\./iu'] }
  const cut = 'okay. Okay okay.'
  assert.equal(
    (
      await scorch(
        `"I'll talk, don't take the hand, ${cut}"\n\nShe waits there quietly today.`,
        opts,
      )
    ).text,
    `"I'll talk, don't take the hand."\n\nShe waits there quietly today.`,
  )
  assert.equal(
    (await scorch(`"I'll talk, don't take the hand, ${cut}" She waits there quietly today.`, opts))
      .text,
    `"I'll talk, don't take the hand." She waits there quietly today.`,
  )
  assert.equal(
    (await scorch(`"I'll talk, don't take the hand, ${cut}" she whispered quietly today.`, opts))
      .text,
    `"I'll talk, don't take the hand" she whispered quietly today.`,
  )
  assert.equal(
    (await scorch(`"I'll talk, don't take the hand, ${cut}"`, opts)).text,
    `"I'll talk, don't take the hand."`,
  )
})

test('a cut at an inline-tagged sentence opening capitalises the survivor', async () => {
  const long = 'put it back right now and keep walking all the way to the corner store today'
  const opts = { customWords: ['no no no'] }
  const expected = `"Put it back right now and keep walking all the way to the corner store today. She waits there quietly.`
  for (const tag of ['em', 'i', 'span', 'q', 'font', 'pink']) {
    assert.equal(
      (await scorch(`"<${tag}>No no no</${tag}>, ${long}. She waits there quietly.`, opts)).text,
      expected,
    )
  }
  for (const tag of ['p', 'div', 'blockquote']) {
    assert.equal(
      (await scorch(`"<${tag}>No no no</${tag}>, ${long}. She waits there quietly."`, opts)).text,
      `${expected}"`,
    )
  }
})

test('a word cut after a plural possessive keeps its continuation lowercase', async () => {
  for (const apostrophe of ['’', "'"]) {
    const text = `The drivers${apostrophe} needless contract covers every trip along the coast today.`
    const result = await scorch(text, { customWords: ['/needless/'] })
    assert.equal(
      result.text,
      `The drivers${apostrophe} contract covers every trip along the coast today.`,
    )
  }
})

test('a block, inline, or paired custom tag before the cut reads as a sentence opening', () => {
  const opaque = effectiveOpaqueTags()
  /** @type {Array<[string, boolean]>} */
  const cases = [
    ['<p>No', true],
    ['<div class="wide">No', false],
    ['<div style="height:2em">No', false],
    ['She froze.<br>No', true],
    ['"<span>No</span>', true],
    ['"<pink>No</pink>', true],
    ['"<pink:whisper>No</pink:whisper>', true],
    ['"<pink:whisper>No</pink>', true],
    ['She said <span>No</span>', false],
    ['She said <pink>No</pink>', false],
    ['<sola_hud>No', false],
  ]
  for (const [text, expected] of cases)
    assert.equal(isSentenceOpening(text, text.lastIndexOf('No'), opaque), expected, text)
  const prose = 'He said. <a and b> no'
  assert.equal(isSentenceOpening(prose, prose.lastIndexOf('no'), opaque), false)
})

test('an unrelated cut keeps a tagged quote comma at EOF or before attribution', async () => {
  const hot = ['heart hammering wildly in her chest']
  const lead = 'She filed the paper, heart hammering wildly in her chest. '
  assert.equal(
    (await modelRun(`${lead}<em>"I'm fine,"</em>`, hot)).text,
    `She filed the paper. <em>"I'm fine,"</em>`,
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

test('a cut removing a sentence-opening word leaves no orphaned leading comma', async () => {
  const opts = { customWords: ['word'] }
  assert.equal(
    (
      await scorch(
        'She waits for him.\n\nWord, she arched her back, gasping softly into the dark.',
        opts,
      )
    ).text,
    'She waits for him.\n\nShe arched her back, gasping softly into the dark.',
  )
  assert.equal(
    (
      await scorch(
        'She waits for him. Word, she arched her back, gasping softly into the dark today.',
        opts,
      )
    ).text,
    'She waits for him. She arched her back, gasping softly into the dark today.',
  )
})

test('a model cut that leaves only a tag does not empty the reply', async () => {
  const text = 'That goes in my ledger.<br>'
  const result = await modelRun(text, ['That goes in my ledger.'])
  assert.equal(result.text, text)
  assert.deepEqual(result.cuts, [])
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
