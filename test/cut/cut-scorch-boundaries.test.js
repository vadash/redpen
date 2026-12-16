import assert from 'node:assert/strict'
import { test } from 'node:test'
import { capitaliseAttributions } from '../../src/cut/cut-capitalise.js'
import { removeRanges } from '../../src/core/markup.js'
import { assertSpanInvariant, scorch, stubUd } from '../scorer.js'

test('regex entries cut structural templates plain words miss', async () => {
  const patterns =
    String.raw`/\byou\s+did\b[^.!?]{1,40},\s+in\b[^.!?]{1,40},\s+at\b[^.!?]*/iu` +
    '\n' +
    String.raw`/\bstrike one\b\.?/iu`
  assert.equal(
    (
      await scorch(
        'He nods there. You did the dishes, in the sink, at midnight sharp. Strike one. She sits down.',
        {
          customWords: patterns,
        },
      )
    ).text,
    'He nods there. She sits down.',
  )
})

test('audit in a simile survives first hit and cuts once it repeats', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  const text =
    "He nods there. Then she walks past him into his own living room like it's a clinic she's auditing, heels loud on the floor between the boxes, and sets something on the coffee table with a clunk."
  assert.equal((await scorch(text, defaults)).text, text)
  assert.equal(
    (await scorch(text, defaults, ['She audits the room.'])).text,
    'He nods there. Then she walks past him into his own living room, heels loud on the floor between the boxes, and sets something on the coffee table with a clunk.',
  )
})

test('everyday balance and claim are spared by default, condition spared', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  for (const text of [
    'She lost her balance on the railing with both arms out wide today.',
    'She made her claim for the credit on the work today now.',
    'Her medical condition kept her home today now.',
  ]) {
    assert.equal((await scorch(`He nods there. ${text}`, defaults)).text, `He nods there. ${text}`)
  }
})

test('broken remnants promote to whole instead of stranding function words', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  for (const sentence of [
    'The ledger snaps shut on the desk today.',
    'A sterile accounting is documented here now.',
    'There is no invoice on that one tonight.',
    'The ledger applies to anything in this room tonight.',
  ]) {
    assert.equal((await scorch(`He nods there. ${sentence}`, defaults)).text, 'He nods there.')
  }
})

test('a whole cut before a closing tag keeps the tag out of the span', async () => {
  const original = '<div>Some intro text here. "Filed under legal protocol now</div> He nods there.'
  const { cuts } = await scorch(original, {
    useDefaultWords: true,
    customWords: '',
    opaqueTags: 'div',
    scorchOpaque: true,
  })
  assert.ok(cuts.length > 0)
  assertSpanInvariant(original, cuts)
  assert.ok(!cuts[0].removed.endsWith('<'))
})

test('scorch inside opaque tags can be turned off, and bulleted labels are protected', async () => {
  const hud = '<bond>Mask: filed protocol</bond> He nods there.'
  assert.equal(
    (
      await scorch(hud, {
        useDefaultWords: true,
        customWords: '',
        opaqueTags: 'bond',
        scorchOpaque: false,
      })
    ).text,
    hud,
  )
  const labelled = '- Side: filed down\nHe nods there today.'
  assert.equal((await scorch(labelled, { customWords: 'side' })).text, labelled)
})

test('a slop word before a prose colon is cut, a HUD label word is not', async () => {
  const udParse = stubUd({
    first: ['advmod', 'NOUN', 'waits'],
    filed: ['amod', 'VERB', 'rule'],
    rule: ['dep', 'NOUN', 'waits'],
    he: ['nsubj', 'PRON', 'waits'],
    waits: ['root', 'VERB', null],
    there: ['obj', 'PRON', 'waits'],
    now: ['advmod', 'ADV', 'waits'],
    today: ['advmod', 'NOUN', 'waits'],
  })
  assert.equal(
    (
      await scorch(
        'First filed rule: he waits there now today.',
        { customWords: 'filed' },
        [],
        udParse,
      )
    ).text,
    'First rule: he waits there now today.',
  )
  assert.equal(
    (await scorch('Filed: he waits there now today.', { customWords: 'filed' })).text,
    'Filed: he waits there now today.',
  )
})

test('structural patterns cut goldfish-mouth and white-knuckles sentences', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  const kept = 'He nods there. She sits down.'
  const tropes = [
    'Her mouth opens, then closes, then opens again.',
    'Her mouth opens and closes.',
    'His jaw opens and closes and opens again.',
    'His mouth slowly opened, closed, and opened again.',
    'His mouth that opens, closes and opens again.',
    'Her mouth fell open, closed, and opened again.',
    'His mouth open, closed, and opened again.',
    'His knuckles turned white around the cup.',
    'Her knuckles turned bone-white around the cup.',
    'His knuckles that turn white gripped the cup.',
    'His mouth opened in shock, closed, and opened again.',
    'His knuckles going white around the cup today.',
    'His knuckles had turned white around the cup.',
    'Her knuckles were white around the cup today.',
    'Her knuckles grows pale around the cup today.',
    'Her knuckles blanches white around the cup today.',
  ]
  const results = await Promise.all(
    tropes.map((trope) => scorch(`He nods there. ${trope} She sits down.`, defaults)),
  )
  results.forEach((result) => {
    assert.equal(result.text, kept)
  })
  const spared = [
    'He nods there. She opens her mouth to speak. She sits down.',
    'He nods there. His knuckles turned red around the cup. She sits down.',
    'He nods there. Her mouth opens, a sound close to a sob escaping now today. She sits down.',
    'He nods there. Her mouth opens as the door closes now today. She sits down.',
    'He nods there. Your mouth opens, and you close your eyes now today. She sits down.',
  ]
  const sparedResults = await Promise.all(spared.map((text) => scorch(text, defaults)))
  sparedResults.forEach((result, at) => {
    assert.equal(result.text, spared[at])
  })
})

test('structural indictment cuts every verb, spare praise and uncommaed prose', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  const kept = 'He nods there. She sits down.'
  const tropes = [
    'You left the key, on the counter, before noon, at dawn.',
    'You stood there, in the doorway, before midnight, at dawn.',
    '"You left the key, on the counter, before noon, at dawn."',
    'And you left the key, on the counter, before noon, at dawn.',
    'No, you left the key, on the counter, before noon, at dawn.',
    'You left it, in the kitchen, on the table, at noon today.',
    'You did it, on Monday, in June, at dawn.',
    'You just stood there, in the doorway, before midnight, at dawn.',
    'You never even looked there, in the doorway, before midnight, at dawn.',
  ]
  const results = await Promise.all(
    tropes.map((trope) => scorch(`He nods there. ${trope} She sits down.`, defaults)),
  )
  results.forEach((result) => {
    assert.equal(result.text, kept)
  })
  const spared = [
    'He nods there. You left the key on the counter at noon today. She sits down.',
    'He nods there. You did well, in fact, at least until dawn. She sits down.',
    'He nods there. You sat down, in silence, at the table. She sits down.',
    'He nods there. You looked up, in surprise, at the noise. She sits down.',
    'He nods there. You sat down, in the chair, at the table. She sits down.',
    'He nods there. You left the key, on the counter, at noon. She sits down.',
    'He nods there. You just did well, in the kitchen, on the porch, at noon today. She sits down.',
    'He nods there. You fell asleep, in my arms, before midnight. She sits down.',
    'He nods there. You kissed her, on the mouth, on a dare. She sits down.',
    'He nods there. You waited, in the hallway, after class. She sits down.',
  ]
  const sparedResults = await Promise.all(spared.map((text) => scorch(text, defaults)))
  sparedResults.forEach((result, at) => {
    assert.equal(result.text, spared[at])
  })
})

test('an indictment ending in an ellipsis keeps its attribution', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  assert.equal(
    (
      await scorch(
        'He nods first. "You left the cup, in the kitchen, before noon, at dawn…" she said slowly today now. She waits there.',
        defaults,
      )
    ).text,
    'He nods first. She said slowly today now. She waits there.',
  )
})

test('clerical fragments follow only their own filing cue', async () => {
  const settings = { useDefaultWords: true, packLegal: false, packCounting: false }
  for (const filing of [
    'Duly noted. For future reference. Permanently.',
    'Cataloged. In triplicate.',
  ]) {
    const original = `She waits. ${filing} He opens the door.`
    const result = await scorch(original, settings)
    assert.equal(result.text, 'She waits. He opens the door.')
    assertSpanInvariant(original, result.cuts)
  }
})

test('related fragments stop at new actions, different counts, speakers and markup', async () => {
  for (const [original, expected] of [
    ['That’s three times now. Four. She left.', 'Four. She left.'],
    ['That’s 3 times now. 3.14 meters remained.', '3.14 meters remained.'],
    ['That’s three times now. Three men arrived. She left.', 'Three men arrived. She left.'],
    ['That’s three times now. He left. Three.', 'He left. Three.'],
    ['That’s three times now.\nThree. She left.', 'Three. She left.'],
    ['That’s three times now. <em>Three.</em> She left.', '<em>Three.</em> She left.'],
    ['She waits. <em>Four times. Four.</em> She left.', 'She waits. She left.'],
    ['“That’s three times now.” “Three.” She left.', '“Three.” She left.'],
    ['New rule.\nI just made it. She left.', 'I just made it. She left.'],
    ['New rule. I just made it home. She left.', 'I just made it home. She left.'],
    ['Noted. For later we packed lunch. She left.', 'For later we packed lunch. She left.'],
    [
      'That’s three times now. Three. In under ten minutes she left.',
      'In under ten minutes she left.',
    ],
  ]) {
    const result = await scorch(original, { useDefaultWords: true })
    assert.equal(result.text, expected, original)
    assertSpanInvariant(original, result.cuts)
  }
})

test('pack switches and ignores protect whole sequences and Scorch keeps a last reply', async () => {
  for (const [sequence, off, ignored] of [
    ['Four times. Four. In under ten minutes.', 'packCounting', 'four'],
    ['New rule. You don’t get to do that.', 'packLegal', 'new rule'],
    ['Duly noted. Permanently.', 'packClerical', 'noted'],
  ]) {
    const text = `${sequence} She left.`
    const builtins = { useDefaultWords: true }
    assert.equal((await scorch(text, { ...builtins, [off]: false })).text, text)
    assert.equal((await scorch(text, { ...builtins, ignoredKeys: [`word:${ignored}`] })).text, text)
    assert.ok((await scorch(sequence, builtins)).text.trim())
  }
})

test('unmatched fragments survive beside cuts, across lines, and as the last reply content', async () => {
  for (const [original, customWords, expected] of [
    [`"That's three times now. THREE. I counted."`, 'three times now|counted', '"THREE."'],
    [
      `"That's three times now.\nTHREE. Look." He nods there today.`,
      'three times now',
      '"THREE. Look." He nods there today.',
    ],
    ['He knocked three times. Three. I counted.', 'counted', 'He knocked three times. Three.'],
  ]) {
    const result = await scorch(original, { customWords })
    assert.equal(result.text, expected)
    assertSpanInvariant(original, result.cuts)
  }
})

test('a partial cut after a dangling function word takes the whole sentence, even when a dying oblique strands its case preposition', async () => {
  const kept = 'He nods there. She sits down.'
  const cases = [
    ['He nods there. She quietly lost her balance. She sits down.', 'balance'],
    ['He nods there. She quietly broke the vase. She sits down.', 'vase'],
    ['He nods there. She quietly lost her balance, then smiled there. She sits down.', 'balance'],
  ]
  const results = await Promise.all(
    cases.map(([text, words]) => scorch(text, { customWords: words })),
  )
  results.forEach((result) => {
    assert.equal(result.text, kept)
  })
  assert.equal(
    (
      await scorch('He nods there. She quietly relied on balance. She sits down.', {
        customWords: 'balance',
      })
    ).text,
    kept,
  )
})

test('built-in patterns stop at newlines, ellipses and closing quotes, and the lone ellipsis survives unsplit', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  assert.equal(
    (await scorch('"Strike one"\n\nHe stared at her. She waits there.', defaults)).text,
    'He stared at her. She waits there.',
  )
  assert.equal(
    (await scorch('He nods there. Exhibit A... She backed away slowly.', defaults)).text,
    'He nods there. She backed away slowly.',
  )
  const udParse = stubUd({
    exhibit: ['dep', 'PROPN', 'backed'],
    a: ['advmod', 'DET', 'backed'],
    she: ['nsubj', 'PRON', 'backed'],
    backed: ['root', 'VERB', null],
    away: ['advmod', 'ADV', 'backed'],
    slowly: ['advmod', 'ADV', 'backed'],
  })
  assert.equal(
    (await scorch('He nods there. Exhibit A… She backed away slowly.', defaults, [], udParse)).text,
    'He nods there.… She backed away slowly.',
  )
  assert.equal(
    (await scorch('He nods there. Strike one\n\nShe sits down.', defaults)).text,
    'He nods there.\n\nShe sits down.',
  )
  assert.equal(
    (await scorch('Count: three for the ledger.\nShe sits down.', defaults)).text,
    'She sits down.',
  )
  assert.equal(
    (await scorch('Point one: the ledger page.\nShe sits down.', defaults)).text,
    'She sits down.',
  )
})

test('clause-opener tropes take their whole sentence, not a fragment', async () => {
  const defaults = { useDefaultWords: true, customWords: '' }
  const kept = 'He nods there. She sits down.'
  const tropes = [
    'There are rules about how you talk to people here.',
    'There are laws about how you talk to people here in this town.',
    'That goes in my ledger because she wrote every single detail down by hand.',
    "It's arithmetic that even a child could work out without help today.",
    'That’s illegal in every county around here and no one argues otherwise.',
  ]
  const results = await Promise.all(
    tropes.map((trope) => scorch(`He nods there. ${trope} She sits down.`, defaults)),
  )
  results.forEach((result) => {
    assert.equal(result.text, kept)
  })
})

test('a comma parenthetical opener still trims to the main clause', async () => {
  const result = await scorch(
    'For the record, I disagree with everything you said in that long speech today.',
    { useDefaultWords: true, customWords: '' },
  )
  assert.equal(result.text, 'I disagree with everything you said in that long speech today.')
})

test('a deletion at a quote start leaves no stray punctuation', async () => {
  assert.equal(
    (
      await scorch(
        'She waits. "For the record, I never agreed to stay here all night." He nods slowly there.',
        {
          customWords: 'for the record',
        },
      )
    ).text,
    'She waits. "I never agreed to stay here all night." He nods slowly there.',
  )
  assert.equal(
    (
      await scorch('She waits. "...well that legal claim stands firm." He nods slowly.', {
        customWords: 'legal',
      })
    ).text,
    'She waits. "...well that claim stands firm." He nods slowly.',
  )
})

test('a fallback inside a multi-sentence quote cuts only the condemned sentence', async () => {
  assert.equal(
    (
      await scorch(
        'He nods first. "That\'s a new rule. I just made it up tonight." She smiles at him there.',
        { customWords: 'new rule' },
      )
    ).text,
    'He nods first. "I just made it up tonight." She smiles at him there.',
  )
})

test('a fallback inside a multi-sentence quote takes the newline separator with the condemned sentence', async () => {
  const settings = { customWords: 'illegal', useDefaultWords: false }
  assert.equal(
    (
      await scorch(
        'He nods first today. "First is illegal stuff.\nSecond fine here now." She smiles at him there today.',
        settings,
      )
    ).text,
    'He nods first today. "Second fine here now." She smiles at him there today.',
  )
  assert.equal(
    (
      await scorch(
        'He nods first today. "First fine here now today.\nSecond is illegal." She smiles at him there today.',
        settings,
      )
    ).text,
    'He nods first today. "First fine here now today." She smiles at him there today.',
  )
})

test('a fallback crossing out of a multi-sentence quote spares the clean quote half', async () => {
  const original =
    'She watches. "Well then. Learn from ME—" The recording takes everything now, the mug set down careful like evidence. She waits there.'
  const { text, cuts } = await scorch(original, { customWords: 'evidence' })
  assert.equal(text, 'She watches. "Well then. Learn from ME—" She waits there.')
  assert.ok(cuts.some((cut) => cut.removed.includes('evidence')))
  assertSpanInvariant(original, cuts)
})

test('adjacent quotes stay separate sentences in the scorch lane', async () => {
  const original = 'He waits there. "A legal claim " "Keep this." She leaves now.'
  const { text, cuts } = await scorch(original, { customWords: 'legal claim' })
  assert.equal(text, 'He waits there. "Keep this." She leaves now.')
  assertSpanInvariant(original, cuts)
})

test('an opaque pipe row caps the cut and reports only the HUD guard', async () => {
  const original =
    'He waits there. <board>Status | blue | Keep the ledger beside the lamp.</board> She leaves now.'
  const { text, cuts } = await scorch(original, {
    customWords: 'ledger',
    opaqueTags: 'board',
    scorchOpaque: true,
  })
  assert.equal(
    text,
    'He waits there. <board>Status | blue | Keep the beside the lamp.</board> She leaves now.',
  )
  assert.equal(cuts[0]?.why?.verdict, 'partial')
  assert.deepEqual(cuts[0]?.why?.guards, ['hud-capped'])
  assertSpanInvariant(original, cuts)
})

test('internal_states counts as opaque by default', async () => {
  const { text } = await scorch('<internal_states>traits: legal</internal_states> He nods there.', {
    useDefaultWords: true,
    customWords: '',
    scorchOpaque: true,
  })
  assert.ok(text.includes('traits:'), text)
})

test('a cut quote capitalises its orphaned lowercase attribution', async () => {
  const cases = [
    [
      'He nods first. "That\'s illegal!" she snapped at him loudly. She waits there.',
      "that's illegal",
    ],
    [
      'He nods first. Her <em>legal breath hitches.</em> "That\'s illegal!" she snapped at him loudly. She waits there.',
      "legal|breath|hitches|that's illegal",
    ],
    [
      'He nods first. *"That\'s illegal!"* she snapped at him loudly. She waits there.',
      "that's illegal",
    ],
    [
      'He nods first. <em>"That\'s illegal!"</em> she snapped at him loudly. She waits there.',
      "that's illegal",
    ],
  ]
  const kept = 'He nods first. She snapped at him loudly. She waits there.'
  const results = await Promise.all(
    cases.map(([text, words]) => scorch(text, { customWords: words })),
  )
  results.forEach((result) => {
    assert.equal(result.text, kept)
  })
  assert.equal(
    (
      await scorch(
        'He nods first. *"Hello there. That\'s illegal!"* she snapped at him loudly. She waits there.',
        { customWords: "that's illegal" },
      )
    ).text,
    'He nods first. *"Hello there."* she snapped at him loudly. She waits there.',
  )
})

test('attribution capitalisation uses wink POS for -ly words instead of a blind suffix check', async () => {
  for (const [word, expected] of [
    ['only', 'Only'],
    ['early', 'Early'],
    ['family', 'Family'],
    ['emily', 'Emily'],
    ['italy', 'Italy'],
    ['july', 'July'],
    ['friendly', 'Friendly'],
    ['likely', 'Likely'],
    ['quietly', 'quietly'],
    ['softly', 'softly'],
  ]) {
    const head = 'Speaker: '
    const quote = '"Hello."'
    const text = `${head}${quote} ${word} waited near the doorway today.`
    /** @type {[number, number]} */
    const span = [head.length, head.length + quote.length]
    const removal = removeRanges(text, [span])
    assert.equal(
      await capitaliseAttributions(text, [span], removal, [span]),
      `Speaker:  ${expected} waited near the doorway today.`,
      word,
    )
  }
})

test('a cut quote leaves a lowercase chat handle uncapitalised', async () => {
  const result = await scorch(
    `He nods first. "That's illegal!" user98_ivan snapped at him loudly. She waits there.`,
    { customWords: "that's illegal" },
  )
  assert.equal(result.text, 'He nods first. user98_ivan snapped at him loudly. She waits there.')
  const emphasised = await scorch(
    `He nods first. "That's illegal!" _she_ snapped at him loudly. She waits there.`,
    { customWords: "that's illegal" },
  )
  assert.equal(emphasised.text, 'He nods first. _She_ snapped at him loudly. She waits there.')
})

test('a letter whose uppercase expands keeps its casing and offsets intact because splicing the expansion would shift later offsets', async () => {
  const original =
    'He nods first. "That\'s illegal!" ßela snapped at him loudly. She waits there today.'
  const result = await scorch(original, { customWords: "that's illegal" })
  assert.equal(result.text, 'He nods first. ßela snapped at him loudly. She waits there today.')
  assertSpanInvariant(original, result.cuts)
})

test('a scorch cut at a sentence opening capitalises the orphaned lowercase letter', async () => {
  assert.equal(
    (await scorch('No no no, you moved the cup today now please.', { customWords: 'No no no' }))
      .text,
    'You moved the cup today now please.',
  )
  assert.equal(
    (
      await scorch('For the record, she left the room today now.', {
        customWords: 'For the record',
      })
    ).text,
    'She left the room today now.',
  )
  assert.equal(
    (
      await scorch('She moved the cup, no no no, today now please.', {
        customWords: 'no no no',
      })
    ).text,
    'She moved the cup, today now please.',
  )
})

test('a sentence-opening cut strips a leftover dash and capitalises the kept word', async () => {
  const opts = { customWords: 'No no no' }
  assert.equal(
    (await scorch('No no no — you moved the cup today now please.', opts)).text,
    'You moved the cup today now please.',
  )
  assert.equal(
    (await scorch('"No no no – you moved the cup today now please."', opts)).text,
    '"You moved the cup today now please."',
  )
  assert.equal(
    (await scorch('She turned. No no no — you moved the cup today now please.', opts)).text,
    'She turned. You moved the cup today now please.',
  )
})

test('fallen quotes take the condemned quote whole and spare viable remainders', async () => {
  const cases = [
    [
      'He nods first. "That is illegal." she said slowly today now. She waits there.',
      'illegal',
      'He nods first. She said slowly today now. She waits there.',
    ],
    [
      'He nods first. "Her legal claim stands firm." she said slowly today now. She waits there.',
      'legal claim',
      'He nods first. She said slowly today now. She waits there.',
    ],
    [
      'He nods first. "That illegal clause binds the parties today." she said slowly today now. She waits there.',
      'illegal',
      'He nods first. "That clause binds the parties today." she said slowly today now. She waits there.',
    ],
    [
      `He is 6'2" tall. That legal claim stands firm. She waits there.`,
      'legal claim',
      `He is 6'2" tall. She waits there.`,
    ],
    [
      `He nods there. "That's a rule," he said, "that's illegal." She sits down.`,
      'rule|illegal',
      'He nods there. She sits down.',
    ],
    [
      `He nods there. She is 6'2" tall today. "That's illegal," he said slowly today now. She sits down.`,
      'illegal',
      `He nods there. She is 6'2" tall today. He said slowly today now. She sits down.`,
    ],
  ]
  const results = await Promise.all(
    cases.map(([text, words]) => scorch(text, { customWords: words })),
  )
  results.forEach((result, at) => {
    assert.equal(result.text, cases[at][2], cases[at][1])
  })
})
