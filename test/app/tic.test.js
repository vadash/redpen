import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { adoptionEntry, clearTicCache, findTics } from '../../src/app/tic.js'
import { splitList } from '../../src/lists/lists.js'

const KEY = 'N:knuckle V:turn white'

const surfaces = ['knuckles turned white', 'knuckles turn white', 'knuckles turning white']
/**
 * @param {Partial<{ key: string, phrase: string, surfaceForms: string[], count: number, example: string, lastReply: number }>} [patch]
 * @returns {{ key: string, phrase: string, surfaceForms: string[], count: number, example: string, lastReply: number }}
 */
const row = (patch = {}) => ({
  key: KEY,
  phrase: 'knuckles turning white',
  surfaceForms: surfaces,
  count: 3,
  example: 'Her knuckles turning white.',
  lastReply: 3,
  ...patch,
})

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
  assert.deepEqual(rows, [row({})])
})

test('does not fire below the three-reply floor', async () => {
  const messages = [
    { mes: 'Hello.' },
    { mes: 'Her knuckles turned white today.' },
    { mes: 'His knuckles turn white.' },
  ]
  assert.deepEqual(await findTics(messages), [])
})

test('fires for a single word repeated across six or more replies', async () => {
  const verbs = ['hangs', 'lingers', 'clings', 'hovers', 'drifts', 'settles', 'sits']
  const nouns = ['harbor', 'market', 'garden', 'station', 'rooftop', 'alley', 'field']
  const messages = [{ mes: 'Hello.' }]
  for (const [at, verb] of verbs.entries())
    messages.push({ mes: `The ozone ${verb} over the ${nouns[at]} today.` })
  const rows = await findTics(messages)
  const hit = rows.find((candidate) => candidate.key === 'N:ozone')
  assert.ok(hit, `expected an ozone row, got ${JSON.stringify(rows)}`)
  assert.equal(hit.count, 7)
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
  for (let at = 1; at <= 24; at++) messages.push({ mes: `Unique${at} passage${at}.` })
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

test('ignores repetition inside default opaque HUD tags by default', async () => {
  const messages = [
    { mes: 'Hello.' },
    { mes: '<sola_hud>her knuckles turned white</sola_hud> Alpha opens.' },
    { mes: '<char_matrix>his knuckles turn white</char_matrix> Bravo closes.' },
    { mes: '<details>knuckles turning white</details> Cinder falls.' },
  ]
  assert.deepEqual(await findTics(messages), [])
  assert.deepEqual(await findTics(messages, {}), [])
  const unprotected = await findTics(messages, { useDefaultOpaqueTags: false })
  assert.ok(
    unprotected.some((found) => found.key === KEY),
    JSON.stringify(unprotected),
  )
})

test('fires for a whole two-token sentence repeated across three replies', async () => {
  const messages = [
    { mes: 'Hello.' },
    { mes: 'Noted today.' },
    { mes: 'Noted today.' },
    { mes: 'Noted today.' },
  ]
  assert.deepEqual(await findTics(messages), [
    row({
      key: 'V:note today',
      phrase: 'Noted today',
      surfaceForms: ['Noted today'],
      example: 'Noted today.',
    }),
  ])
})

test('an embedded two-word phrase needs four replies, a whole-sentence one needs three', async () => {
  const sentences = [
    'She noted today the time carefully.',
    'She noted today the door firmly.',
    'She noted today his name softly.',
    'She noted today the cup slowly.',
  ]
  const embedded = (count) => [
    { mes: 'Hello.' },
    ...sentences.slice(0, count).map((mes) => ({ mes })),
  ]
  assert.deepEqual(await findTics(embedded(3)), [])
  const rows = await findTics(embedded(4))
  assert.ok(rows.some((found) => found.phrase.toLowerCase().includes('noted today')))
})

test('drops a proper noun without breaking the phrase that follows it', async () => {
  /** @type {[string[], string][]} */
  const cases = [
    [["Maria's", "Maria's", "Maria's"], "Maria's knuckles turning white."],
    [["Zorblax's", "Zorblax's", "Gandalf's"], "Gandalf's knuckles turning white."],
  ]
  for (const [names, example] of cases) {
    const messages = [
      { mes: 'Hello.' },
      { mes: `${names[0]} knuckles turned white today.` },
      { mes: `${names[1]} knuckles turn white.` },
      { mes: `${names[2]} knuckles turning white.` },
    ]
    assert.deepEqual(await findTics(messages), [row({ example })], example)
  }
})

test('an invented name tagged proper elsewhere in the reply drops its sentence-initial uses', async () => {
  const reply =
    'Kaelen stepped across the room slowly toward the door. She waved at Kaelen warmly today.'
  const messages = [
    { mes: 'Hello.' },
    ...Array.from({ length: 7 }, () => ({ mes: reply })),
    { mes: 'Goodbye.' },
  ]
  const rows = await findTics(messages)
  assert.ok(!rows.some((found) => found.key.toLowerCase().includes('kaelen')))
})

test('a capitalised dialogue opener is not a proper noun form', async () => {
  const messages = [
    { mes: 'Hello.' },
    ...Array.from({ length: 7 }, () => ({ mes: 'She shouted, "Desist!"' })),
    { mes: 'Goodbye.' },
  ]
  const rows = await findTics(messages)
  assert.ok(
    rows.some((found) => found.phrase.toLowerCase().includes('desist')),
    JSON.stringify(rows),
  )
})

test('an all-caps dialogue word does not suppress its lowercase uses', async () => {
  const base = 'She told him to go harder now.'
  const messages = [{ mes: 'Hello.' }]
  for (let at = 0; at < 5; at++) messages.push({ mes: base })
  messages.push({ mes: 'She shouted HARDER and then told him to go harder now.' })
  const rows = await findTics(messages)
  const hit = rows.find((found) => found.phrase === 'told him to go harder')
  assert.ok(hit, JSON.stringify(rows))
  assert.equal(hit.count, 6)
})

test('a listed base word suppresses its inflected candidate by lemma token', async () => {
  const fillers = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel']
  const messages = [
    { mes: 'Hello.' },
    ...fillers.map((filler) => ({ mes: `She audited ${filler} tomes with care.` })),
  ]
  const rows = await findTics(messages, { listed: ['audit'] })
  assert.ok(!rows.some((found) => found.phrase.includes('audit')), JSON.stringify(rows))
})

test('large listed sets suppress without leaking into later list revisions', async () => {
  const listed = [
    ...Array.from({ length: 300 }, (_, at) => `/absent${at}/iu`),
    ...Array.from({ length: 300 }, (_, at) => `absent phrase ${at}`),
    'knuckles',
  ]
  const messages = workedMessages()
  assert.deepEqual(await findTics(messages, { listed }), [])
  assert.deepEqual(await findTics(messages, { listed }), [])
  listed.pop()
  assert.deepEqual(await findTics(messages, { listed }), [row({})])
})

test('noun-only listed entries do not hide repeated verb phrases', async () => {
  const messages = [
    { mes: 'Hello.' },
    ...['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel'].map((name) => ({
      mes: `She permits ${name} entry today.`,
    })),
  ]
  const rows = await findTics(messages, { listed: ['permit'] })
  assert.ok(
    rows.some((found) => found.key.includes('V:permit')),
    JSON.stringify(rows),
  )
})

test('a listed phrase never suppresses its first word by lemma alone', async () => {
  const messages = workedMessages()
  assert.deepEqual(await findTics(messages, { listed: ['knuckles tapped'] }), [row({})])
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
  const rows = await findTics(messages, { opaqueTags: 'hud' })
  assert.deepEqual(
    rows.map((found) => found.phrase),
    ['bravo runs quickly today'],
  )
})

test('hides a row whose key is dismissed or adopted, or whose phrase is already listed', async () => {
  for (const options of [
    { dismissed: [KEY] },
    { adopted: new Set([KEY]) },
    { listed: ['KNUCKLES TURNING WHITE'] },
  ]) {
    assert.deepEqual(await findTics(workedMessages(), options), [])
  }
})

test('keeps only the longest gram when shorter grams share the same reply set', async () => {
  const messages = [
    { mes: 'Hello.' },
    { mes: 'Her knuckles turned white today.' },
    { mes: 'His knuckles turn white today.' },
    { mes: 'Her knuckles turning white today.' },
  ]
  assert.deepEqual(await findTics(messages), [
    row({
      key: 'N:knuckle V:turn white today',
      phrase: 'knuckles turning white today',
      surfaceForms: [
        'knuckles turned white today',
        'knuckles turn white today',
        'knuckles turning white today',
      ],
      example: 'Her knuckles turning white today.',
    }),
  ])
})

function twoHabitsMessages() {
  return [
    { mes: 'Hello.' },
    { mes: 'Her knuckles turned white today. Silence filled the room.' },
    { mes: 'His knuckles turn white today. Silence filled the room.' },
    { mes: 'Her knuckles turning white today. Silence filled the room.' },
  ]
}

test('keeps a shorter unrelated gram sharing the same reply set as a longer one', async () => {
  const keys = (await findTics(twoHabitsMessages())).map((found) => found.key)
  assert.deepEqual(keys.sort(), ['N:knuckle V:turn white today', 'N:silence V:fill N:room'])
})

test('a dismissed longest gram does not suppress an unrelated shorter gram', async () => {
  const rows = await findTics(twoHabitsMessages(), {
    dismissed: ['N:knuckle V:turn white today'],
  })
  assert.ok(rows.some((found) => found.key === 'N:silence V:fill N:room'))
  assert.ok(!rows.some((found) => found.key === 'N:knuckle V:turn white today'))
})

test('keeps a sub-gram that occurs in replies its longer gram does not cover', async () => {
  const messages = [
    { mes: 'Hello.' },
    { mes: 'Her knuckles turned white today.' },
    { mes: 'His knuckles turn white today.' },
    { mes: 'Her knuckles turning white today.' },
    { mes: 'Her knuckles turned white.' },
  ]
  const keys = (await findTics(messages)).map((found) => found.key)
  assert.deepEqual(keys.sort(), ['N:knuckle V:turn white', 'N:knuckle V:turn white today'])
})

test('stops firing once fewer than three occurrences remain in the last ten replies', async () => {
  const messages = [
    { mes: 'Hello.' },
    { mes: 'Her knuckles turned white.' },
    { mes: 'His knuckles turn white.' },
    { mes: 'Her knuckles turning white.' },
  ]
  for (let at = 4; at <= 13; at++) messages.push({ mes: `Unique${at} passage${at}.` })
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
    row({
      phrase: 'Knuckles turning white',
      surfaceForms: ['knuckles turned white', 'knuckles turn white', 'Knuckles turning white'],
      example: '"Knuckles turning white."',
    }),
  ])
})

/** @param {string} entry */
function patternOf(entry) {
  return new RegExp(entry.slice(1, entry.lastIndexOf('/')), 'iu')
}

test('adopts a regex alternating the aligned slots that varied', async () => {
  const rows = await findTics(workedMessages())
  assert.equal(rows.length, 1)
  const pattern = patternOf(adoptionEntry(rows[0].surfaceForms))
  assert.ok(pattern.test('Her knuckles turned white.'))
  assert.ok(pattern.test('His knuckles turn white.'))
  assert.ok(pattern.test('His knuckles turning white.'))
  assert.ok(!pattern.test('His knuckles turned black.'))
})

test('adopts the plain phrase when every occurrence surfaces identically', async () => {
  const messages = [
    { mes: 'Hello.' },
    { mes: 'Noted today.' },
    { mes: 'Noted today.' },
    { mes: 'Noted today.' },
  ]
  const rows = await findTics(messages)
  assert.equal(rows.length, 1)
  assert.equal(adoptionEntry(rows[0].surfaceForms), rows[0].phrase)
})

test('a single surface form containing a pipe adopts as one regex entry', () => {
  const entry = adoptionEntry(['this | that'])
  assert.ok(entry.startsWith('/'))
  const pattern = patternOf(entry)
  assert.ok(pattern.test('this | that.'))
  assert.equal(pattern.test('this that.'), false)
  assert.deepEqual(splitList(entry), [entry])
})

test('ranks a five-word phrase in three replies above a two-word phrase in six', async () => {
  const telescope = [
    'She checked the amber telescope quietly.',
    'He wiped the amber telescope slowly.',
    'They carried the amber telescope upstairs.',
    'We polished the amber telescope carefully.',
    'I adjusted the amber telescope gently.',
    'You watched the amber telescope closely.',
  ]
  const messages = [
    { mes: 'Hello.' },
    ...telescope.map((mes, at) => ({
      mes: at < 3 ? `${mes} The silver compass in dark drift.` : mes,
    })),
  ]
  const rows = await findTics(messages)
  assert.deepEqual(
    rows.map((found) => found.phrase),
    ['silver compass in dark drift', 'amber telescope'],
  )
})

test('breaks displayed-word ties by reply count', async () => {
  const messages = [
    { mes: 'Hello.' },
    { mes: 'She checked the amber telescope quietly. Silver compass.' },
    { mes: 'He carried the amber telescope gently. Silver compass.' },
    { mes: 'They hid the amber telescope nearby. Silver compass.' },
    { mes: 'I polished the amber telescope today.' },
  ]
  const rows = await findTics(messages)
  assert.deepEqual(
    rows.map((found) => found.phrase.toLowerCase()),
    ['amber telescope', 'silver compass'],
  )
})

test('breaks reply-count ties by recency', async () => {
  const messages = [
    { mes: 'Hello.' },
    { mes: 'Amber telescope.' },
    { mes: 'Amber telescope.' },
    { mes: 'Amber telescope.' },
    { mes: 'Silver compass.' },
    { mes: 'Silver compass.' },
    { mes: 'Silver compass.' },
  ]
  const rows = await findTics(messages)
  assert.deepEqual(
    rows.map((found) => found.phrase.toLowerCase()),
    ['silver compass', 'amber telescope'],
  )
})

test('breaks recency ties by normalized key', async () => {
  const messages = [
    { mes: 'Hello.' },
    { mes: 'Amber telescope. Zebra crossing.' },
    { mes: 'Amber telescope. Zebra crossing.' },
    { mes: 'Amber telescope. Zebra crossing.' },
  ]
  const rows = await findTics(messages)
  assert.deepEqual(
    rows.map((found) => found.phrase.toLowerCase()),
    ['amber telescope', 'zebra crossing'],
  )
})

test('drops a common single word but keeps its phrase', async () => {
  const repeatedWord = [
    { mes: 'Hello.' },
    { mes: 'The smile lingered by the harbor.' },
    { mes: 'A smile drifted across the market.' },
    { mes: 'Her smile vanished behind the garden.' },
    { mes: 'His smile returned near the station.' },
    { mes: 'Their smile faded by the rooftop.' },
    { mes: 'Its smile brightened in the alley.' },
  ]
  const words = await findTics(repeatedWord)
  assert.ok(!words.some((found) => found.phrase.toLowerCase() === 'smile'))
  assert.ok(!words.some((found) => found.key === 'N:smile' || found.key === 'V:smile'))
  const repeatedPhrase = [
    { mes: 'Hello.' },
    ...Array.from({ length: 3 }, () => ({ mes: 'The quiet smile returned.' })),
  ]
  const phrases = await findTics(repeatedPhrase)
  assert.ok(
    phrases.some((found) => found.key.split(' ').length > 1 && found.phrase.includes('smile')),
    JSON.stringify(phrases),
  )
})

test('keeps intervening possessive variants aligned for adoption', async () => {
  const messages = [
    { mes: 'Hello.' },
    { mes: 'He goes in his pocket.' },
    { mes: 'She went in her pocket.' },
    { mes: 'It goes in my pocket.' },
  ]
  const rows = await findTics(messages)
  assert.equal(rows.length, 1)
  assert.deepEqual(rows[0].surfaceForms, [
    'goes in his pocket',
    'went in her pocket',
    'goes in my pocket',
  ])
  const pattern = patternOf(adoptionEntry(rows[0].surfaceForms))
  assert.ok(pattern.test('She went in my pocket.'))
  assert.ok(pattern.test('It went in her pocket.'))
  assert.ok(!pattern.test('She went in my coat.'))
})

test('builds aligned slots across punctuation-bearing variants', () => {
  const entry = adoptionEntry([
    'mouth opened, closed, and opened',
    'mouth opens, closes, and opens',
  ])
  assert.ok(patternOf(entry).test('Her mouth opened, closes, and opens.'))
  assert.ok(!patternOf(entry).test('Her mouth opened, closed, and shut.'))
  const flex = adoptionEntry(['goes in his pocket', 'goes in pocket'])
  assert.ok(patternOf(flex).test('He goes in his pocket.'))
  assert.ok(patternOf(flex).test('He goes in pocket.'))
  assert.ok(!patternOf(flex).test('He goes in my pocket.'))
})

test('hides a row whose adoption regex is already listed', async () => {
  const entry = adoptionEntry([
    'knuckles turned white',
    'knuckles turn white',
    'knuckles turning white',
  ])
  assert.deepEqual(await findTics(workedMessages(), { listed: [entry] }), [])
})

test('hides a row a listed regex already catches, even when the entry differs', async () => {
  for (const entry of ['/knuckles turning white/iu', String.raw`/knuckles\s+turn\w*\s+white/iu`]) {
    assert.deepEqual(await findTics(workedMessages(), { listed: [entry] }), [])
  }
})

test('hides a row a plain listed entry already covers inside its forms', async () => {
  assert.deepEqual(await findTics(workedMessages(), { listed: ['knuckles'] }), [])
  assert.deepEqual(await findTics(workedMessages(), { listed: ['turning white'] }), [])
})

test('global ignores suppress matching tics without hiding unrelated habits', async () => {
  for (const key of [
    'word:knuckles',
    'word:turning white',
    'pattern:/knuckles\\s+turn/iu',
    'lemma:N:knuckle',
  ]) {
    assert.deepEqual(await findTics(workedMessages(), { ignoredKeys: [key] }), [], key)
  }
  assert.deepEqual(await findTics(workedMessages(), { ignoredKeys: ['word:wine'] }), [row({})])
})

test('never forms a gram across a quote boundary', async () => {
  const closing = [
    { mes: 'Hello.' },
    { mes: '"Arithmetic." she nodded.' },
    { mes: '"Arithmetic." he nodded.' },
    { mes: '"Arithmetic." she nodded.' },
  ]
  assert.deepEqual(await findTics(closing), [])
  const opening = [
    { mes: 'Hello.' },
    { mes: 'She nodded at "arithmetic" today.' },
    { mes: 'He nodded at "arithmetic" today.' },
    { mes: 'She nodded at "arithmetic" today.' },
  ]
  assert.deepEqual(await findTics(opening), [])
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
