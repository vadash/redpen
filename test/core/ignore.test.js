// Neighbour sentences keep a promoted whole cut observable because a lone sentence would revert under the whole-reply guard.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, fingerprintOf } from '../../src/cut/cut.js'
import {
  effectiveKeys,
  hitMatchesIgnore,
  hitsIntersect,
  lemmaKey,
  mergeIgnore,
  normalizeWordKey,
  patternIgnoreOverlaps,
  patternKey,
  stampEntry,
  tropeKey,
  wordIgnoreOverlaps,
  wordKey,
} from '../../src/core/ignore-store.js'
import { assertSpanInvariant, scorch } from '../scorer.js'
import { BODY_FIRST_PATTERNS } from '../../src/lists/list-body.js'
import { matchIgnored } from '../../src/cut/cut-scorch-matchers.js'

test('mergeIgnore keeps the newer stamp per key and gone wins a tie', () => {
  const a = { 'word:file': { gone: false, ts: 1 }, 'word:smell': { gone: true, ts: 5 } }
  const b = { 'word:file': { gone: true, ts: 2 }, 'word:smell': { gone: false, ts: 3 } }
  assert.deepEqual(mergeIgnore(a, b), {
    'word:file': { gone: true, ts: 2 },
    'word:smell': { gone: true, ts: 5 },
  })
  assert.deepEqual(mergeIgnore({ k: { gone: false, ts: 7 } }, { k: { gone: true, ts: 7 } }), {
    k: { gone: true, ts: 7 },
  })
  assert.deepEqual(mergeIgnore({ k: { gone: true, ts: 7 } }, { k: { gone: false, ts: 7 } }), {
    k: { gone: true, ts: 7 },
  })
})

test('mergeIgnore does not mutate its inputs', () => {
  const a = { k: { gone: false, ts: 1 } }
  const b = { k: { gone: true, ts: 2 }, j: { gone: false, ts: 1 } }
  const merged = mergeIgnore(a, b)
  merged.k.gone = false
  merged.j.gone = true
  assert.deepEqual(a, { k: { gone: false, ts: 1 } })
  assert.deepEqual(b, { k: { gone: true, ts: 2 }, j: { gone: false, ts: 1 } })
})

test('effectiveKeys returns only keys stamped not gone', () => {
  assert.deepEqual(
    effectiveKeys({
      'word:file': { gone: false, ts: 1 },
      'word:smell': { gone: true, ts: 2 },
      'trope:goldfish': { gone: false, ts: 3 },
    }).sort(),
    ['trope:goldfish', 'word:file'],
  )
  assert.deepEqual(effectiveKeys({}), [])
})

test('stampEntry returns a new map stamped at the given time', () => {
  const before = { 'word:file': { gone: false, ts: 1 } }
  const after = stampEntry(before, 'word:file', true, 9)
  assert.deepEqual(after, { 'word:file': { gone: true, ts: 9 } })
  assert.deepEqual(before, { 'word:file': { gone: false, ts: 1 } })
  const now = stampEntry(before, 'word:smell', false)
  assert.equal(now['word:smell'].gone, false)
  assert.ok(now['word:smell'].ts > 0)
})

test('key constructors normalize words and keep patterns exact', () => {
  assert.equal(normalizeWordKey('  File’D   Away\tToday '), "file'd away today")
  assert.equal(wordKey('FILE’D'), "word:file'd")
  assert.equal(lemmaKey('V:File'), 'lemma:V:file')
  assert.equal(lemmaKey('n:CLAUSES'), 'lemma:N:clauses')
  assert.equal(patternKey('/Balance Struck/iu'), 'pattern:/Balance Struck/iu')
  assert.equal(patternKey('  /smelled/  '), 'pattern:/smelled/')
  assert.equal(tropeKey('goldfish'), 'trope:goldfish')
})

test('fingerprintOf includes the ignore keys and the default is empty', () => {
  assert.deepEqual(DEFAULTS.ignoredKeys, [])
  assert.notEqual(fingerprintOf({ ignoredKeys: ['word:file'] }), fingerprintOf({}))
  assert.equal(
    fingerprintOf({ ignoredKeys: ['word:file', 'word:file'] }),
    fingerprintOf({ ignoredKeys: ['word:file'] }),
  )
})

test('hits carry their entry for word, lemma, and regex sources', async () => {
  const word = await scorch('like a legal gray area', { customWords: 'legal' })
  assert.deepEqual(word.cuts[0]?.why?.hits, [
    { text: 'legal', source: 'word', entry: 'word:legal', pack: 'custom' },
  ])

  const lemma = await scorch('He smelled of ozone today now. She waits there.', {
    customWords: 'smell',
  })
  assert.deepEqual(lemma.cuts[0]?.why?.hits, [
    { text: 'smelled', source: 'lemma', lemma: 'V:smell', entry: 'lemma:V:smell', pack: 'custom' },
  ])

  const regex = await scorch('He smelled of ozone today now. She waits there.', {
    customWords: '/smelled/',
  })
  assert.deepEqual(regex.cuts[0]?.why?.hits, [
    { text: 'smelled', source: 'regex', entry: 'pattern:/smelled/', pack: 'custom' },
  ])

  const knuckles = await scorch(
    'He nods there. His knuckles turned white around the cup. She sits down.',
    {
      useDefaultWords: true,
      customWords: '',
    },
    ['His knuckles turned white around the cup.', 'His knuckles turned white around the cup.'],
  )
  assert.deepEqual(knuckles.cuts[0]?.why?.hits, [
    {
      text: 'His knuckles turned white',
      source: 'regex',
      entry: patternKey(
        BODY_FIRST_PATTERNS.find(
          (pattern) => pattern.includes('knuckles\\s+(?:that') && !pattern.startsWith('/,'),
        ) ?? '',
      ),
      pack: 'body',
    },
  ])
})

test('structural hits carry their trope entry', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  const cases = [
    ['Her mouth opens, then closes, then opens again.', 'trope:goldfish'],
    ['You left the key, on the counter, before noon, at dawn.', 'trope:indictment'],
  ]
  for (const [sentence, entry] of cases) {
    const original = `He nods there. ${sentence} She sits down.`
    const { text, cuts } = await scorch(original, defaults, [sentence, sentence])
    assert.equal(text, 'He nods there. She sits down.')
    const structural = cuts
      .flatMap((cut) => cut.why?.hits ?? [])
      .find((hit) => hit.source === 'structural')
    assert.equal(structural?.entry, entry)
  }
})

test('two entries on one span both survive as hits', async () => {
  const original = 'like a legal gray area today now'
  const { cuts } = await scorch(original, { customWords: ['legal', '/legal/'] })
  assert.equal(cuts.length, 1)
  assert.deepEqual((cuts[0]?.why?.hits ?? []).map((hit) => hit.entry).sort(), [
    'pattern:/legal/',
    'word:legal',
  ])
  assertSpanInvariant(original, cuts)
})

const WORKED = 'She filed it away, balance struck, and said nothing. She sits down today now.'
const workedSettings = {
  customWords: ['file', '/balance struck/'],
}

test('worked example: no ignore cuts on the lemma and the pattern', async () => {
  const { text, cuts } = await scorch(WORKED, workedSettings)
  assert.equal(text, 'She sits down today now.')
  assert.deepEqual(
    (cuts[0]?.why?.hits ?? []).map((hit) => hit.entry),
    ['lemma:V:file', 'pattern:/balance struck/'],
  )
  assertSpanInvariant(WORKED, cuts)
})

test('ignoring the lemma key drops only the lemma hit', async () => {
  const { text, cuts } = await scorch(WORKED, { ...workedSettings, ignoredKeys: ['lemma:V:file'] })
  assert.equal(text, 'She filed it away, and said nothing. She sits down today now.')
  assert.deepEqual(
    cuts.flatMap((cut) => cut.why?.hits ?? []).map((hit) => hit.entry),
    ['pattern:/balance struck/'],
  )
})

test('ignoring the bare word drops the lemma hit for that lemma', async () => {
  for (const ignoredKeys of [['word:file'], ['file'], ['V:file']]) {
    const { text, cuts } = await scorch(WORKED, { ...workedSettings, ignoredKeys })
    assert.equal(text, 'She filed it away, and said nothing. She sits down today now.')
    assert.deepEqual(
      cuts.flatMap((cut) => cut.why?.hits ?? []).map((hit) => hit.entry),
      ['pattern:/balance struck/'],
    )
  }
})

test('ignoring the pattern key drops only the pattern hit', async () => {
  const { text, cuts } = await scorch(WORKED, {
    ...workedSettings,
    ignoredKeys: ['pattern:/balance struck/'],
  })
  assert.equal(text, 'She sits down today now.')
  assert.deepEqual(
    cuts.flatMap((cut) => cut.why?.hits ?? []).map((hit) => hit.entry),
    ['lemma:V:file'],
  )
})

test('a bare word ignore also drops word-source hits on that surface', async () => {
  const original = 'She can smell the ozone in the room today now. She sits down.'
  const plain = await scorch(original, { customWords: 'smell' })
  assert.ok((plain.cuts[0]?.why?.hits ?? []).length > 0)
  for (const ignoredKeys of [['word:smell'], ['smell']]) {
    const { text, cuts } = await scorch(original, { customWords: 'smell', ignoredKeys })
    assert.equal(text, original)
    assert.deepEqual(cuts, [])
  }
})

test('ignoring a word key leaves other entries cutting', async () => {
  const original = 'like a legal gray area today now'
  const { text, cuts } = await scorch(original, {
    customWords: 'legal',
    ignoredKeys: ['word:other'],
  })
  assert.notEqual(text, original)
  assert.equal(cuts.length, 1)
})

test('ignoring a trope key spares that structural sentence', async () => {
  const original = 'He nods there. Her mouth opens, then closes, then opens again. She sits down.'
  const { text, cuts } = await scorch(
    original,
    {
      useDefaultWords: true,
      customWords: '',
      ignoredKeys: ['trope:goldfish'],
    },
    ['Her mouth opens, then closes, then opens again.'],
  )
  assert.equal(text, original)
  assert.deepEqual(cuts, [])
})

test('ignoring the raw pattern string drops the regex hit', async () => {
  const original = 'He smelled of ozone today now.'
  const { text, cuts } = await scorch(original, {
    customWords: '/smelled/',
    ignoredKeys: ['/smelled/'],
  })
  assert.equal(text, original)
  assert.deepEqual(cuts, [])
})

test('a word key on the surface stops a regex hit', async () => {
  const original = 'He smelled of ozone today now.'
  for (const ignoredKeys of [['word:smelled'], ['smelled']]) {
    const { text, cuts } = await scorch(original, {
      customWords: '/smelled/',
      ignoredKeys,
    })
    assert.equal(text, original)
    assert.deepEqual(cuts, [])
  }
  const phrase = 'Her breath hitched in her chest today now.'
  const stopped = await scorch(phrase, {
    customWords: '/breath hitched/',
    ignoredKeys: ['word:breath hitched'],
  })
  assert.equal(stopped.text, phrase)
  assert.deepEqual(stopped.cuts, [])
})

test('single-word ignores and recuts cover a multiword regex hit', async () => {
  const surface = 'aftercare continues quietly'
  const original = `She waits there. ${surface}. He sits down.`
  const customWords = ['/aftercare[^.!?]*/iu']
  const plain = await scorch(original, { customWords })
  const hits = plain.cuts.flatMap((cut) => cut.why?.hits ?? [])
  assert.ok(hits.some((hit) => hit.text === surface))
  for (const key of ['word:aftercare', 'aftercare']) {
    assert.equal(hitsIntersect(hits, [key], original), true, key)
    const ignored = await scorch(original, { customWords, ignoredKeys: [key] })
    assert.equal(ignored.text, original, key)
    assert.deepEqual(ignored.cuts, [])
  }
})

test('a hyphenated word key stops a regex hit on its compound', async () => {
  const original = 'That part is non-negotiable terms today now, she said slowly.'
  const { text, cuts } = await scorch(original, {
    customWords: '/non-negotiable terms/',
    ignoredKeys: ['word:non-negotiable'],
  })
  assert.equal(text, original)
  assert.deepEqual(cuts, [])
})

test('a word key on the surface stops a structural trope hit', async () => {
  const original = 'He nods there. Her mouth opens, then closes, then opens again. She sits down.'
  const { text, cuts } = await scorch(
    original,
    {
      useDefaultWords: true,
      customWords: '',
      ignoredKeys: ['word:her mouth opens'],
    },
    ['Her mouth opens, then closes, then opens again.'],
  )
  assert.equal(text, original)
  assert.deepEqual(cuts, [])
})
test('ignoring a pattern leaves the lemma hit on the same span', async () => {
  const original = 'He smelled of ozone today now. She waits there.'
  const settings = { customWords: ['smell', '/smelled/'] }
  const plain = await scorch(original, settings)
  assert.equal(plain.text, 'She waits there.')
  assert.deepEqual(plain.cuts[0]?.why?.hits, [
    { text: 'smelled', source: 'regex', entry: 'pattern:/smelled/', pack: 'custom' },
  ])
  const ignored = await scorch(original, { ...settings, ignoredKeys: ['pattern:/smelled/'] })
  assert.equal(ignored.text, 'She waits there.')
  assert.deepEqual(ignored.cuts[0]?.why?.hits, [
    { text: 'smelled', source: 'lemma', lemma: 'V:smell', entry: 'lemma:V:smell', pack: 'custom' },
  ])
})

test('a user-typed regex ignore stops hits whose surface it matches', async () => {
  const original = 'He smelled of ozone today now. She waits there.'
  const settings = { customWords: '/smelled/' }
  const stopped = await scorch(original, {
    ...settings,
    ignoredKeys: ['pattern:/smell(ed|ing)/iu'],
  })
  assert.equal(stopped.text, original)
  assert.deepEqual(stopped.cuts, [])
  const kept = await scorch(original, { ...settings, ignoredKeys: ['pattern:/xyzzy/iu'] })
  assert.notEqual(kept.text, original)
  assert.ok(
    hitsIntersect([{ text: 'legal', source: 'word', entry: 'word:legal' }], ['pattern:/leg/iu']),
  )
})

test('white knuckles ignores only that phrase, not every knuckle hit', () => {
  const keys = new Set(['word:white knuckles'])
  assert.equal(hitMatchesIgnore({ text: 'white knuckles' }, keys), true)
  assert.equal(hitMatchesIgnore({ text: 'her knuckles turned white' }, keys), false)
  assert.equal(
    hitMatchesIgnore({ text: 'knuckle', source: 'lemma', lemma: 'N:knuckle' }, keys),
    false,
  )
  assert.equal(hitsIntersect([{ text: 'her knuckles turned white', source: 'regex' }], keys), false)
})

test('ignore keys match exact surface tokens and source lemmas', () => {
  const lemmaHit = { text: 'filed', source: 'lemma', lemma: 'V:file', entry: 'lemma:V:file' }
  assert.equal(hitMatchesIgnore(lemmaHit, new Set(['lemma:V:file'])), true)
  assert.equal(hitMatchesIgnore(lemmaHit, new Set(['word:file'])), true)
  assert.equal(hitMatchesIgnore(lemmaHit, new Set(['word:filed'])), true)
  assert.equal(hitMatchesIgnore(lemmaHit, new Set(['lemma:N:file'])), false)
  assert.equal(
    hitMatchesIgnore(
      { text: 'ledgers', source: 'word', entry: 'word:ledgers' },
      new Set(['word:ledger']),
    ),
    false,
  )
  assert.equal(
    hitMatchesIgnore(
      {
        text: 'Her mouth opens, closes, opens again',
        source: 'structural',
        entry: 'trope:goldfish',
      },
      new Set(['word:mouth opens']),
    ),
    true,
  )
  assert.equal(
    hitMatchesIgnore(
      { text: 'x', source: 'regex', entry: 'pattern:/x y/iu' },
      new Set(['/x y/iu']),
    ),
    true,
  )
})

/**
 * @param {string} text
 * @param {string} needle
 * @param {import('../../src/core/types.js').MatchSource} [source]
 * @returns {import('../../src/core/types.js').Match}
 */
const matchAt = (text, needle, source = 'word') => {
  const start = text.indexOf(needle)
  if (start < 0) throw new Error(`expected ${needle} in ${text}`)
  return { start, end: start + needle.length, source, entry: wordKey(needle) }
}

const ignoreContext = (text) => ({ text, sentences: [{ start: 0, end: text.length }] })

test('phrase and pattern ignores suppress only overlapping matches in one sentence', () => {
  const text = 'At the food court, she logged it for the record.'
  const context = ignoreContext(text)
  const logged = matchAt(text, 'logged')
  const court = matchAt(text, 'court')
  const record = matchAt(text, 'record')
  for (const ignored of [new Set(['word:food court']), new Set(['pattern:/food court/iu'])]) {
    assert.equal(matchIgnored(logged, 'logged', ignored, new Set(), context), false)
    assert.equal(matchIgnored(record, 'record', ignored, new Set(), context), false)
    assert.equal(matchIgnored(court, 'court', ignored, new Set(), context), true)
  }
  const apart = new Set(['word:the court'])
  assert.equal(matchIgnored(logged, 'logged', apart, new Set(), context), false)
  assert.equal(
    matchIgnored(matchAt(text, 'the food court'), 'the food court', apart, new Set(), context),
    false,
  )
})

test('phrase and pattern ignores overlap matches that cross sentence boundaries', () => {
  const text = 'Nods there. She met his eyes across the room. Then the room falls quiet.'
  const context = ignoreContext(text)
  const met = matchAt(text, 'met his eyes')
  const falls = matchAt(text, 'falls')
  const phrase = new Set(['word:nods there she met his eyes'])
  assert.equal(matchIgnored(met, 'met his eyes', phrase, new Set(), context), true)
  assert.equal(matchIgnored(falls, 'falls', phrase, new Set(), context), false)
  const heading = new Set(['pattern:/nods there\\.\\s+She met his eyes/iu'])
  assert.equal(matchIgnored(met, 'met his eyes', heading, new Set(), context), true)
  assert.equal(matchIgnored(falls, 'falls', heading, new Set(), context), false)
  const joining = new Set(['pattern:/across the room\\.\\s+Then the room falls/iu'])
  assert.equal(matchIgnored(met, 'met his eyes', joining, new Set(), context), false)
  assert.equal(matchIgnored(falls, 'falls', joining, new Set(), context), true)
})

test('a phrase or pattern ignore overlapping a word hit suppresses only that hit', async () => {
  const original = 'like a legal gray area, ledger waits there today now.'
  const settings = { customWords: ['legal', 'ledger'] }
  const plain = await scorch(original, settings)
  assert.deepEqual(
    plain.cuts.flatMap((cut) => cut.why?.hits ?? []).map((hit) => hit.entry),
    ['word:legal', 'word:ledger'],
  )
  for (const ignoredKeys of [['word:legal gray area'], ['pattern:/legal gray area/']]) {
    const kept = await scorch(original, { ...settings, ignoredKeys })
    assert.deepEqual(
      kept.cuts.flatMap((cut) => cut.why?.hits ?? []).map((hit) => hit.entry),
      ['word:ledger'],
    )
  }
  for (const ignoredKeys of [['word:gray area'], ['pattern:/gray area/']]) {
    const kept = await scorch(original, { ...settings, ignoredKeys })
    assert.deepEqual(
      kept.cuts.flatMap((cut) => cut.why?.hits ?? []).map((hit) => hit.entry),
      ['word:legal', 'word:ledger'],
    )
  }
})

test('a pattern ignore spanning a sentence boundary suppresses its overlapping hit', async () => {
  const original = 'Her chest rises. Then falls before dawn today now.'
  const settings = { customWords: ['/rises/'] }
  const plain = await scorch(original, settings)
  assert.deepEqual(
    plain.cuts.flatMap((cut) => cut.why?.hits ?? []).map((hit) => hit.entry),
    ['pattern:/rises/'],
  )
  for (const ignoredKeys of [
    ['pattern:/rises\\.\\s+Then falls/iu'],
    ['word:chest rises then falls'],
  ]) {
    const kept = await scorch(original, { ...settings, ignoredKeys })
    assert.equal(kept.text, original)
    assert.deepEqual(kept.cuts, [])
  }
})

test('a cross-sentence pattern ignore suppresses a repeat-gated hit', async () => {
  const text = 'He nods there. She met his eyes across the room. She sits down.'
  const prior = ['He held a steady gaze. She met his eyes across the room once before.']
  const repeat = {
    ...DEFAULTS,
    useDefaultWords: true,
    customWords: '',
    opaqueTags: [],
    packClerical: false,
    packLegal: false,
    packCounting: false,
    packQuips: false,
    packMelodrama: false,
    packBody: true,
    packErotica: false,
  }
  const plain = await scorch(text, repeat, prior)
  assert.equal(plain.text, 'He nods there. She sits down.')
  assert.ok(plain.cuts.flatMap((cut) => cut.why?.hits ?? []).some((hit) => hit.repeatFrom === 0))
  const ignored = await scorch(
    text,
    { ...repeat, ignoredKeys: ['pattern:/nods there\\.\\s+She met his eyes/iu'] },
    prior,
  )
  assert.equal(ignored.text, text)
  assert.deepEqual(ignored.cuts, [])
})

test('hitsIntersect locates phrase and pattern ignores overlapping recorded hits in the original', () => {
  const original = 'At the food court, she logged it for the record.'
  const logged = { text: 'logged', source: 'word', entry: 'word:logged' }
  const court = { text: 'court', source: 'word', entry: 'word:court' }
  assert.equal(hitsIntersect([court], ['word:food court']), false)
  for (const changed of [['word:food court'], ['pattern:/food court/iu']]) {
    assert.equal(hitsIntersect([court], changed, original), true)
    assert.equal(hitsIntersect([logged], changed, original), false)
    assert.equal(hitsIntersect([court], changed), false)
  }
  assert.equal(hitsIntersect([court], ['word:she logged'], original), false)
  assert.equal(hitsIntersect([court], ['pattern:/for the record/'], original), false)
})

test('hitsIntersect finds every hit occurrence and cross-sentence pattern overlap', () => {
  const repeated = 'She laughs breathless at the ceiling. Later breathless again.'
  const hit = { text: 'breathless', source: 'word', entry: 'word:breathless' }
  assert.equal(hitsIntersect([hit], ['word:laughs breathless'], repeated), true)
  assert.equal(hitsIntersect([hit], ['word:breathless again'], repeated), true)
  assert.equal(hitsIntersect([hit], ['word:at the ceiling'], repeated), false)
  const crossing = 'Her chest rises. Then falls before dawn.'
  const rises = { text: 'rises', source: 'regex', entry: 'pattern:/rises/' }
  assert.equal(hitsIntersect([rises], ['pattern:/rises\\.\\s+Then falls/iu'], crossing), true)
  const lip = { text: 'lip', source: 'word', entry: 'word:lip' }
  const biting = 'She bites her lip today.'
  for (const changed of [
    ['word:her lip'],
    ['pattern:/her lip/'],
    ['pattern:/bites her lip today/'],
  ])
    assert.equal(hitsIntersect([lip], changed, biting), true)
})

test('word ignore phrases overlap only their contiguous token range', () => {
  const text = 'He waits. At a food court.'
  const court = text.indexOf('court')
  assert.equal(wordIgnoreOverlaps(['word:At a food court.'], text, court, court + 5), true)
  assert.equal(wordIgnoreOverlaps(['word:At a food court.'], text, 0, 8), false)
  assert.equal(wordIgnoreOverlaps(['word:court'], text, court, court + 5), true)
  assert.equal(patternIgnoreOverlaps(['pattern:/court/'], text, court, court + 5), true)
  assert.equal(patternIgnoreOverlaps(['pattern:/court/'], text, 0, 8), false)
})
