import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { trailingQuote } from '../../src/cut/cut-text.js'
import { scorer, scorch, stubUd } from '../scorer.js'

const scorchPriors = (text, settings, priors) =>
  redpen(
    text,
    scorer([]),
    {
      ...DEFAULTS,
      useDefaultWords: false,
      customWords: [],
      opaqueTags: [],
      scorchFallback: 0.35,
      ...settings,
    },
    priors,
  )

test('a comma-led knuckles clause trims instead of taking the main clause', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  assert.equal(
    (
      await scorchPriors(
        'He nods there. She set the mug down, her knuckles turning white. She sits down.',
        defaults,
        ['His knuckles turned white around the cup.', 'His knuckles turned white around the cup.'],
      )
    ).text,
    'He nods there. She set the mug down. She sits down.',
  )
  assert.equal(
    (
      await scorchPriors(
        'He nods there. She set the mug down, her knuckles turning white, and smiled at him today. She sits down.',
        defaults,
        ['His knuckles turned white around the cup.', 'His knuckles turned white around the cup.'],
      )
    ).text,
    'He nods there. She set the mug down, and smiled at him today. She sits down.',
  )
  assert.equal(
    (
      await scorchPriors(
        'Her voice comes out strangled, low, furious, and her knuckles go white on the sofa fabric.',
        defaults,
        ['His knuckles turned white around the cup.', 'His knuckles turned white around the cup.'],
      )
    ).text,
    'Her voice comes out strangled, low, furious.',
  )
})

test('a post-comma coordinator tail trims instead of promoting', async () => {
  const udParse = stubUd({
    he: ['nsubj', 'PRON', 'nods'],
    nods: ['root', 'VERB', null],
    she: ['nsubj', 'PRON', 'sets'],
    sets: ['root', 'VERB', null],
    the: ['det', 'DET', 'cup'],
    cup: ['obj', 'NOUN', 'sets'],
    down: ['advmod', 'ADV', 'sets'],
    and: ['cc', 'CCONJ', 'curl'],
    her: ['nmod:poss', 'PRON', 'fingers'],
    fingers: ['nsubj', 'NOUN', 'curl'],
    curl: ['conj', 'VERB', 'sets'],
    above: ['case', 'ADP', 'cords'],
    knotted: ['amod', 'ADJ', 'cords'],
    cords: ['obl', 'NOUN', 'curl'],
    nearby: ['advmod', 'ADV', 'curl'],
  })
  const { text, cuts } = await scorch(
    'He nods there. She sets the cup down, and her fingers curl above knotted cords nearby. She waits there.',
    { customWords: 'her fingers curl' },
    [],
    udParse,
  )
  assert.equal(text, 'He nods there. She sets the cup down. She waits there.')
  assert.equal(cuts[0]?.removed, ', and her fingers curl above knotted cords nearby')
})

test('a post-comma tail inside a quote stops at the quote punctuation, not its attribution', async () => {
  const { text, cuts } = await scorch(
    'He nods. "She works late, filed without looking up." he muttered.',
    { customWords: 'filed' },
  )
  assert.equal(text, 'He nods. "She works late." he muttered.')
  assert.deepEqual(
    cuts.map((cut) => cut.removed),
    [', filed without looking up'],
  )
})

test('a comma-led breath clause trims instead of taking the main clause', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  assert.equal(
    (await scorch('She set the cup down, her breath hitched. She waits there today now.', defaults))
      .text,
    'She set the cup down. She waits there today now.',
  )
  assert.equal(
    (
      await scorch(
        'She set the cup down, and her breath hitched. She waits there today now.',
        defaults,
      )
    ).text,
    'She set the cup down. She waits there today now.',
  )
  assert.equal(
    (
      await scorch(
        'She set the heavy cup down on the wooden table and her breath hitched. She waits there today now.',
        defaults,
      )
    ).text,
    'She set the heavy cup down on the wooden table. She waits there today now.',
  )
})

test('a knuckles clause after a closing quote keeps the quote mark', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  assert.equal(
    (
      await scorchPriors('"Set that down right now," her knuckles turned white.', defaults, [
        'His knuckles turned white around the cup.',
        'His knuckles turned white around the cup.',
      ])
    ).text,
    '"Set that down right now".',
  )
})

test('pinned comma-led trims never promote through UD arcs, with content words needed to pin the quoted trim above the floor', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  const priors = [
    'His knuckles turned white around the cup.',
    'His knuckles turned white around the cup.',
  ]
  assert.equal(
    (await scorchPriors('She set the mug down, her knuckles turning white.', defaults, priors))
      .text,
    'She set the mug down.',
  )
  assert.equal(
    (await scorchPriors('"Set that down right now," her knuckles turning white.', defaults, priors))
      .text,
    '"Set that down right now".',
  )
  assert.equal(
    (
      await scorchPriors(
        'She set the mug down, her knuckles turning white, holding a legal gray area today now.',
        { useDefaultWords: true, customWords: 'legal' },
        priors,
      )
    ).text,
    'She set the mug down, holding a gray area today now.',
  )
})

test('a comma-led lip clause trailing a with-phrase that hangs from the deleted verb trims to the sentence end instead of promoting', async () => {
  assert.equal(
    (
      await scorchPriors(
        'He nods there. Her back arches deeper, tits pressing into your squeezing palms, and she bites her lip with a practiced little giggle. She waits there today.',
        { useDefaultWords: true, customWords: '' },
        [],
      )
    ).text,
    'He nods there. Her back arches deeper, tits pressing into your squeezing palms. She waits there today.',
  )
})

test('a copula predicate cut takes the whole sentence, a kept complement stays partial', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  const kept = 'He nods there. She waits there.'
  const tropes = ["It's illegal.", 'The shirt is illegal, she said today now.']
  const results = await Promise.all(
    tropes.map((trope) => scorch(`He nods there. ${trope} She waits there.`, defaults)),
  )
  results.forEach((result, at) => {
    assert.equal(result.text, kept, tropes[at])
  })
  assert.equal(
    (
      await scorch("He nods there. You're wrecked today. She waits there.", {
        customWords: 'wrecked',
      })
    ).text,
    kept,
  )
  const partial = await scorch(
    'He nods there. Like a filed gray area today now. She waits.',
    defaults,
  )
  assert.ok(partial.text.includes('a gray area'), partial.text)
})

test('a verbless interior clause with only modifiers kept takes the whole sentence', async () => {
  const text =
    'He nods there. He laughed, blatant treason plain to see, and left the room today. She waits there.'
  assert.equal(
    (await scorch(text, { customWords: 'treason' })).text,
    'He nods there. She waits there.',
  )
})

test('deleted noun heads never leave a determiner or a mis-tagged adjunct', async () => {
  {
    const text = "He nods there. That's a ledger I just invented today now. She waits there."
    assert.equal(
      (
        await scorch(text, {
          customWords: String.raw`/ledger I just invented[^.!?\n]*/iu`,
        })
      ).text,
      'He nods there. She waits there.',
    )
  }
  {
    const kept = 'He nods there. She waits there.'
    const text = await scorch(
      'He nods there. Read receipt deployed itself onto the desk today now. She waits there.',
      { customWords: 'receipt' },
    )
    assert.equal(text.text, kept)
  }
})

test('a comma before the match blocks coordinator and complement stranding', async () => {
  const coordinator = await scorch('She stood powerful and, canon, she left the room today now.', {
    customWords: 'canon',
  })
  assert.ok(coordinator.text.includes('she left the room'), coordinator.text)
  const complement = await scorch('She counts, terms, on her fingers today now and then.', {
    customWords: 'terms',
  })
  assert.ok(complement.text.includes('on her fingers'), complement.text)
})

test('a triple repeat match includes its final punctuation', async () => {
  const { cuts } = await scorch('He nods there. "Okay. Okay. Okay." she said slowly today now.', {
    useDefaultWords: true,
    customWords: '',
  })
  assert.equal(cuts[0].why?.hits[0].text, 'Okay. Okay. Okay.')
})

test('a space-separated triple repeat matches without punctuation', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  const cases = [
    ['He nods there. Okay okay okay then she said it again today. She waits.', 'Okay okay okay'],
    ['He nods there. Fine fine fine she said and turned away today. She waits.', 'Fine fine fine'],
  ]
  const results = await Promise.all(cases.map(([text]) => scorch(text, defaults)))
  results.forEach(({ cuts }, at) => {
    assert.equal(cuts[0].why?.hits[0].text, cases[at][1], cases[at][0])
  })
})

test('a mid-sentence cut does not leave doubled commas', async () => {
  assert.equal(
    (await scorch('Vova standing, wrecked, two steps away today.', { customWords: 'wrecked' }))
      .text,
    'Vova standing, two steps away today.',
  )
})

test('the built-in list and custom words apply independently', async () => {
  const text = 'Like a filed gray area here today.'
  assert.equal((await scorch(text, { customWords: 'gray' })).text, 'Like a filed area here today.')
  assert.equal(
    (await scorch(text, { useDefaultWords: true, customWords: 'gray' })).text,
    'Like a area here today.',
  )
})

test('scorch deletes inside quotation marks', async () => {
  assert.equal(
    (await scorch('"That legal claim stands," she says to him.', { customWords: 'legal' })).text,
    '"That claim stands," she says to him.',
  )
})

test('an emptied quote pair and its spare spaces are cleaned away', async () => {
  const udParse = stubUd({
    he: ['nsubj', 'PRON', 'said'],
    said: ['root', 'VERB', null],
    legal: ['advmod', 'ADJ', 'said'],
    loudly: ['advmod', 'ADV', 'said'],
    today: ['advmod', 'NOUN', 'said'],
  })
  assert.equal(
    (await scorch('He said "legal" loudly today.', { customWords: 'legal' }, [], udParse)).text,
    'He said loudly today.',
  )
})

test('a quote emptied to its period leaves no empty quote pair behind', async () => {
  const settings = { customWords: 'filed' }
  assert.equal(
    (
      await scorch(
        'He nods first. She slowly said those words, "Filed." She waits there.',
        settings,
      )
    ).text,
    'He nods first. She slowly said those words, She waits there.',
  )
  assert.equal(
    (
      await scorch(
        'He nods first. She slowly said those words, “Filed.” She waits there.',
        settings,
      )
    ).text,
    'He nods first. She slowly said those words, She waits there.',
  )
})

test('a trailing fallen quote goes whole and leaves no stranded comma', async () => {
  const { text, cuts } = await scorch(
    'She quietly stepped into the bright room and said, "Filed."',
    { customWords: 'filed' },
  )
  assert.equal(text, 'She quietly stepped into the bright room and said')
  assert.deepEqual(
    cuts.map((cut) => cut.removed),
    ['"Filed."'],
  )
})

test('opaque tag values are scorched while the tags themselves survive, and a cut that would empty the element is skipped whole', async () => {
  const text = '<sola_hud>Legal status stands calm today.</sola_hud> He nods.'
  assert.equal(
    (await scorch(text, { customWords: 'legal', opaqueTags: 'sola_hud', scorchOpaque: true })).text,
    '<sola_hud> status stands calm today.</sola_hud> He nods.',
  )
  assert.equal(
    (
      await scorch('<sola_hud>Legal.</sola_hud> He nods.', {
        customWords: 'legal',
        opaqueTags: 'sola_hud',
        scorchOpaque: true,
      })
    ).text,
    '<sola_hud>Legal.</sola_hud> He nods.',
  )
})

test('style, script, and comment contents are untouched', async () => {
  assert.equal(
    (await scorch('<style>.legal{}</style> He nods.', { customWords: 'legal' })).text,
    '<style>.legal{}</style> He nods.',
  )
  assert.equal(
    (await scorch('<script>legal()</script> He nods.', { customWords: 'legal' })).text,
    '<script>legal()</script> He nods.',
  )
  assert.equal(
    (await scorch('<!-- legal --> He nods.', { customWords: 'legal' })).text,
    '<!-- legal --> He nods.',
  )
})

test('tag attributes are untouched', async () => {
  assert.equal(
    (await scorch('<span title="legal">He nods.</span>', { customWords: 'legal' })).text,
    '<span title="legal">He nods.</span>',
  )
})

test('cleanup never rewrites empty or punctuated attributes', async () => {
  assert.equal(
    (await scorch('<span title="">Legal. He nods.</span>', { customWords: 'legal' })).text,
    '<span title=""> He nods.</span>',
  )
  const text = '<sola_hud title="a  ,  b">Legal status stands calm today.</sola_hud> He nods.'
  assert.equal(
    (await scorch(text, { customWords: 'legal', opaqueTags: 'sola_hud', scorchOpaque: true })).text,
    '<sola_hud title="a  ,  b"> status stands calm today.</sola_hud> He nods.',
  )
})

test('cleanup leaves nested markup, raw blocks, and indentation inside opaque untouched', async () => {
  const original =
    'Ledger noted. She smiled at him warmly.\n<details>\n  <summary>Notes</summary>\n    - <b>bold</b> item here\n<style>.x{content:"a  b"}</style>\n</details>'
  const { text } = await redpen(original, scorer([]), DEFAULTS)
  assert.equal(
    text,
    'She smiled at him warmly.\n<details>\n  <summary>Notes</summary>\n    - <b>bold</b> item here\n<style>.x{content:"a  b"}</style>\n</details>',
  )
})

test('an unrelated cut leaves empty tags and spacing inside an untouched opaque HUD alone', async () => {
  const hud =
    '<sola_hud><div class="hp-fill" style="width:72%"></div><i class="fa-solid fa-heart"></i>HP:  100  |  MP:  50</sola_hud>'
  const { text } = await scorch(`${hud} She noticed the ledger today now.`, {
    customWords: 'ledger',
    opaqueTags: 'sola_hud',
    scorchOpaque: false,
  })
  assert.equal(text, `${hud} She noticed the ledger today now.`)
})

test('cleanup prunes only tags emptied by the cut, not pre-existing empty tags', async () => {
  const { text } = await scorch(
    'She kept <i class="fa-solid fa-heart"></i> a <b>ledger</b> book warm today now.',
    { customWords: 'ledger' },
  )
  assert.equal(text, 'She kept <i class="fa-solid fa-heart"></i> a book warm today now.')
})

test('opaque spacing is scrubbed only when scorching inside opaque tags', async () => {
  const { text } = await scorch('<sola_hud>HP:  legal 100</sola_hud> She sits down today.', {
    customWords: 'legal',
    opaqueTags: 'sola_hud',
    scorchOpaque: true,
  })
  assert.equal(text, '<sola_hud>HP: 100</sola_hud> She sits down today.')
})

test('a quote inside a comment does not flip closing-quote spacing for the reply', async () => {
  const original = '<!-- a " comment --> She said "hello ." Ledger noted. He smiled warmly at her.'
  const { text } = await redpen(original, scorer([]), DEFAULTS)
  assert.equal(text, '<!-- a " comment --> She said "hello." He smiled warmly at her.')
})

test('an empty word list is a no-op', async () => {
  assert.deepEqual(await scorch('Legal stuff.', { customWords: '' }), {
    text: 'Legal stuff.',
    cuts: [],
    spans: [],
    failed: false,
  })
  assert.equal((await scorch('Legal stuff.', { customWords: [] })).text, 'Legal stuff.')
})

test('a status line is protected, bare, tag-wrapped, or inside a scorched quote', async () => {
  const cases = [
    ['[legal status]\nHe nods.', '[legal status]\nHe nods.'],
    ['<small>[legal status]</small>\nHe nods.', '<small>[legal status]</small>\nHe nods.'],
    ['<p>[legal status]</p>\nHe nods.', '<p>[legal status]</p>\nHe nods.'],
  ]
  const results = await Promise.all(cases.map(([input]) => scorch(input, { customWords: 'legal' })))
  results.forEach((result, at) => {
    assert.equal(result.text, cases[at][1])
  })
  const { text } = await scorch(
    '"That\'s a new rule.\n[🕰️ Morning]\nI just made it up tonight." She smiles at him there.',
    { customWords: 'new rule' },
  )
  assert.equal(text, '"[🕰️ Morning]\nI just made it up tonight." She smiles at him there.')
})

test('trailingQuote skips a tag whose quoted attribute holds a >', () => {
  const text = '"Done." <b title="a>b"> '
  assert.equal(trailingQuote(text, 0, text.length), 6)
})
