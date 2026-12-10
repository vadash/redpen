import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../src/cut.js'
import { EROTICA_PATTERNS } from '../src/list-erotica.js'
import { assertSpanInvariant, scorer } from './scorer.js'

// Q17 example tests for the erotica pack. Erotica isolated (every other
// family pack false) and the scorer is cold (every piece scores 0.01), so
// the model lane cuts nothing and only the scorch lane — driven by the
// erotica word lists themselves — can remove text. A pattern case proves
// the pattern matched, not just that some sentence fell: the anchor span
// must be gone and a regex-sourced hit carrying that span must appear in
// a cut's why payload. Each slop sentence rides behind a clean carrier
// sentence, since a reply whose only sentence falls is left untouched.
//
// One case per EROTICA_PATTERNS entry, in pack order (54 = 17 part-1 +
// 1 part-2 + 36 part-3). Part 1 patterns carry hand-written faithful
// examples (the adjudication lists regex forms only); part 2's example
// and most part-3 examples are the adjudicated 07-erotica examples.
// Part 3 has 37 adjudicated patterns but only 36 erotica entries: the
// <breath-word> <hitch-verb> pattern is not converted here — it is the
// body home (`breath hitches|hitched|hitching` in src/list-body.js), so
// it is covered below as a single-home negative probe instead.
//
// Eight adjudicated part-3 examples missed their converted pattern
// (verified by probing redpen with a cold scorer): each inserts a word
// between slot elements that the restricted slot lexicon does not
// allow, so the example — not the pattern — was replaced with the slot
// template's own form, keeping the adjudicated core image:
// - core fluttered: "with desperate anticipation" -> "with anticipation"
// - eyes glazed: "with reckless need" -> "with need"
// - nerve sang: "beneath his worshipful touch" -> "beneath his touch"
// - mouth devoured: "devoured hers" (bare possessive pronoun, no body
//   part slot) -> "devoured her mouth"
// - swallowed moan: "her broken moans" -> "her moan"
// - aftershocks: "through her trembling thighs" -> "through her thighs"
// - pulse hammered: "hammered wildly against" -> "hammered against"
// - breath ghosted: "over the curve of her collarbone"
//   -> "over her collarbone"
// Broadening the patterns with a generic optional-adjective slot would
// defeat the part-3 restricted-lexicon instruction, so no src fix.
const CARRIER = 'He nods slowly.'

const EROTICA_ONLY = {
  ...DEFAULTS,
  useDefaultWords: true,
  packClerical: false,
  packLegal: false,
  packCounting: false,
  packQuips: false,
  packMelodrama: false,
  packBody: false,
  packErotica: true,
  customWords: '',
}

const runErotica = (text) => redpen(text, scorer([]), EROTICA_ONLY)

// [label, example sentence, distinctive span]. The span is the pattern's
// fixed text, so it must sit inside the regex hit whenever it fires.
const PATTERN_CASES = [
  ['breathless', 'His voice turned breathless in the quiet room.', 'breathless'],
  ['blaze', 'A blazing look crossed his face in the doorway.', 'blazing'],
  ['burn', 'His eyes burned as he stared at her in silence.', 'burned'],
  ['erupt', 'A laugh erupted from her before she could stop it.', 'erupted'],
  ['explode', 'The old engine would explode if they pushed it further.', 'explode'],
  ['fever', 'Her skin felt feverish beneath his palm.', 'feverish'],
  ['flare', 'His temper flared at the careless remark.', 'flared'],
  ['flush', 'A flush rose in her cheeks as she turned away.', 'flush'],
  ['ignite', 'The match could ignite the dry leaves on the pile.', 'ignite'],
  ['kindle', 'Her words kindled something old in his chest.', 'kindled'],
  ['liquefy', 'The wax liquefied beside the warm lamp.', 'liquefied'],
  ['melt', 'The snow began to melt on the sunny hillside.', 'melt'],
  ['gasp', 'She gave a small gasp when the door swung open.', 'gasp'],
  ['groan', 'He let out a low groan as he lifted the crate.', 'groan'],
  ['mewl', 'The hungry kitten mewled beside the warm stove.', 'mewled'],
  ['moan', 'She tried not to moan when the news reached her.', 'moan'],
  ['murmur', 'A low murmur rose from the crowd in the hall.', 'murmur'],
  ['sexual tension', 'The sexual tension between them was hard to ignore.', 'sexual tension'],
  [
    'voice thick with desire',
    'His voice was thick with desire as he leaned closer.',
    'voice was thick with desire',
  ],
  [
    'voice dropped an octave',
    'Her voice dropped an octave, gravelly and low.',
    'voice dropped an octave',
  ],
  [
    'breath escaped in a groan',
    'His breath escaped in a ragged groan.',
    'breath escaped in a ragged groan',
  ],
  [
    'belly pooled with heat',
    'Her belly pooled with searing heat.',
    'belly pooled with searing heat',
  ],
  ['heat coiled low', 'Heat coiled low in her stomach.', 'heat coiled low in her stomach'],
  [
    'core fluttered with anticipation',
    'Her core fluttered with anticipation.',
    'core fluttered with anticipation',
  ],
  [
    'pupils blew wide with hunger',
    'His pupils blew wide with dark hunger.',
    'pupils blew wide with dark hunger',
  ],
  ['eyes glazed with need', 'Her eyes were glazed with need.', 'eyes were glazed with need'],
  ['punishing grip on hips', 'He kept a punishing grip on her hips.', 'punishing grip on her hips'],
  [
    'steel wrapped in silk',
    'It felt like steel wrapped in silk beneath her palms.',
    'steel wrapped in silk',
  ],
  [
    'touch seared skin like a brand',
    'His touch seared her skin like a white-hot brand.',
    'touch seared her skin like a white-hot brand',
  ],
  [
    'wave of euphoria crashed over her',
    'A tidal wave of euphoria crashed over her.',
    'wave of euphoria crashed over her',
  ],
  [
    'back arched off the mattress',
    'Her back arched off the mattress at the sudden pressure.',
    'back arched off the mattress',
  ],
  [
    'nerve ending sang beneath his touch',
    'Every nerve ending sang beneath his touch.',
    'nerve ending sang beneath his touch',
  ],
  [
    'thought evaporated into light',
    'Every coherent thought evaporated into blinding white light.',
    'thought evaporated into blinding white light',
  ],
  [
    'control snapped like a bowstring',
    'His last shred of control snapped like a taut bowstring.',
    'control snapped like a taut bowstring',
  ],
  ['mouth devoured her mouth', 'His mouth devoured her mouth.', 'mouth devoured her mouth'],
  [
    'hands mapped every curve',
    'His calloused hands mapped every curve of her waist.',
    'hands mapped every curve of her waist',
  ],
  [
    'pace turned punishing',
    'His relentless pace turned punishing as the edge neared.',
    'pace turned punishing',
  ],
  [
    'growl vibrated in his chest',
    'A low growl vibrated deep in his chest.',
    'growl vibrated deep in his chest',
  ],
  ['swallowed her moan', 'He swallowed her moan with his mouth.', 'swallowed her moan'],
  [
    'electric current spiked through her veins',
    'Electric current spiked straight through her veins.',
    'electric current spiked straight through her veins',
  ],
  [
    'teetering on the precipice of oblivion',
    'She hung teetering on the precipice of utter oblivion.',
    'teetering on the precipice of utter oblivion',
  ],
  [
    'pushed her over the edge',
    'The sudden angle pushed her straight over the edge.',
    'pushed her straight over the edge',
  ],
  [
    'chasing her release',
    'She ground her hips down, frantically chasing her release.',
    'chasing her release',
  ],
  [
    'aftershocks rippled through her thighs',
    'Sweet aftershocks rippled through her thighs.',
    'aftershocks rippled through her thighs',
  ],
  [
    'undone for anyone else',
    'She knew she was thoroughly undone for anyone else.',
    'she was thoroughly undone for anyone else',
  ],
  [
    'pulse hammered against his lips',
    'Her pulse hammered against his lips.',
    'pulse hammered against his lips',
  ],
  [
    'flush bloomed across her chest',
    'A crimson flush bloomed across her chest and throat.',
    'flush bloomed across her chest',
  ],
  [
    'knees turned to water',
    'Her knees turned to water beneath his mouth.',
    'knees turned to water',
  ],
  [
    'dug half-moon crescents',
    'Her fingernails dug half-moon crescents into his shoulders.',
    'dug half-moon crescents into his shoulders',
  ],
  [
    'worshipped every inch of her torso',
    'He worshipped every inch of her torso with his tongue.',
    'worshipped every inch of her torso',
  ],
  [
    'air thick with hunger',
    'The bedroom air grew thick with unspoken hunger.',
    'air grew thick with unspoken hunger',
  ],
  [
    'completely boneless',
    'He kissed her until she was completely boneless.',
    'she was completely boneless',
  ],
  [
    'core ached for friction',
    'Her swollen core ached desperately for friction.',
    'core ached desperately for friction',
  ],
  [
    'breath ghosted over her collarbone',
    'His hot breath ghosted over her collarbone.',
    'breath ghosted over her collarbone',
  ],
]

test('pattern cases cover every erotica pattern entry', () => {
  assert.equal(PATTERN_CASES.length, EROTICA_PATTERNS.length)
})

for (const [label, sentence, anchor] of PATTERN_CASES) {
  test(`erotica pattern cuts: ${label}`, async () => {
    const text = `${CARRIER} ${sentence}`
    const result = await runErotica(text)
    assert.notEqual(result.text, text)
    assert.ok(result.text.startsWith(CARRIER), result.text)
    assert.ok(
      !result.text.toLowerCase().includes(anchor.toLowerCase()),
      `slop span survived: ${anchor}`,
    )
    assert.ok(
      result.cuts.some((cut) =>
        (cut.why?.hits ?? []).some(
          (hit) => hit.source === 'regex' && hit.text.toLowerCase().includes(anchor.toLowerCase()),
        ),
      ),
      `no regex hit carrying ${anchor}`,
    )
    assertSpanInvariant(text, result.cuts)
  })
}

// Representative plain entries per adjudicated group, plus the
// pre-existing Slice A plain entries: [group, entry, sentence]. The
// entry must leave the result and appear as an exact word-sourced hit.
const PLAIN_CASES = [
  ['slice-a plain', 'velvet', 'The velvet curtain hung behind the stage.'],
  ['slice-a plain', 'molten', 'The molten wax dripped down the candle side.'],
  ['slice-a plain', 'ozone', 'A sharp ozone smell hung in the cold air.'],
  [
    'slice-a phrase',
    'ruined for anyone else',
    'The old city was ruined for anyone else after that summer.',
  ],
  ['part1 keep-word', 'alabaster', 'Her alabaster skin caught the morning light.'],
  ['part1 keep-word', 'incandescent', 'The incandescent lamp lit the whole workshop.'],
  ['part1 keep-word', 'languid', 'Her languid movements slowed the dance in the hall.'],
  ['part2 keep-word', 'musk', 'A hint of musk clung to the old coat.'],
  ['part2 keep-word', 'sandalwood', 'The sandalwood box sat on the mantel shelf.'],
  ['part2 keep-word', 'sultry', 'The sultry afternoon pressed on the crowd outside.'],
  ['part3 keep-phrase', 'liquid fire', 'The kitchen sauce was liquid fire on the tongue.'],
  [
    'part3 keep-phrase',
    'featherlight touch',
    'He offered a featherlight touch to the bruised leaf.',
  ],
]

for (const [group, entry, sentence] of PLAIN_CASES) {
  test(`erotica plain (${group}) cuts: ${entry}`, async () => {
    const text = `${CARRIER} ${sentence}`
    const result = await runErotica(text)
    assert.notEqual(result.text, text)
    assert.ok(!result.text.toLowerCase().includes(entry.toLowerCase()), `entry survived: ${entry}`)
    assert.ok(
      result.cuts.some((cut) =>
        (cut.why?.hits ?? []).some(
          (hit) => hit.source === 'word' && hit.text.toLowerCase() === entry.toLowerCase(),
        ),
      ),
      `no word hit for ${entry}`,
    )
    assertSpanInvariant(text, result.cuts)
  })
}

// Trap-form exactness. Verified against the actual pool first: `slick`,
// `charge` and `charged` are the listed plain forms (src/list-erotica.js)
// and all three sit in TRAP_ENTRIES in src/pos.js, so they match exactly
// and never lemmatize. `slicks`, `slicked`, `charging` and `charges` are
// not listed anywhere in the pool, so nothing in the lemma lane can
// reach them back to `slick`/`charge` — the exact forms below cut, the
// unlisted inflections must not.
const TRAP_EXACT_CASES = [
  ['slick', 'His hair looked slick before the photograph.'],
  ['charged', 'The air felt charged before the storm broke over the hills.'],
  ['charge', 'They will charge a fee for the extra bag at the desk.'],
]

for (const [entry, sentence] of TRAP_EXACT_CASES) {
  test(`erotica trap exact form cuts: ${entry}`, async () => {
    const text = `${CARRIER} ${sentence}`
    const result = await runErotica(text)
    assert.notEqual(result.text, text)
    assert.ok(!result.text.toLowerCase().includes(entry.toLowerCase()), `entry survived: ${entry}`)
    assert.ok(
      result.cuts.some((cut) =>
        (cut.why?.hits ?? []).some(
          (hit) => hit.source === 'word' && hit.text.toLowerCase() === entry.toLowerCase(),
        ),
      ),
      `no word hit for ${entry}`,
    )
    assertSpanInvariant(text, result.cuts)
  })
}

const TRAP_INFLECTION_CASES = [
  ['slicks', 'He slicks his hair down before breakfast.'],
  ['slicked', 'She slicked her hair back before breakfast.'],
  ['charging', 'He was charging the phone by the door.'],
  ['charges', 'The shop charges a fee for every bag.'],
]

for (const [form, sentence] of TRAP_INFLECTION_CASES) {
  test(`erotica trap inflection does not cut: ${form}`, async () => {
    const text = `${CARRIER} ${sentence}`
    const result = await runErotica(text)
    assert.deepEqual(result, { text, cuts: [], spans: [], failed: false })
  })
}

// Single-home / negative probes, all with the body pack off and erotica
// on. Bare slot nouns (hands, hips) fire nothing without their verb and
// feeling slots. The jaw tic and the two bare body patterns live in the
// body pack only: `jaw clenched` (body jaw pattern), `pupils blown wide`
// (body pupils pattern — the erotica pupils pattern additionally needs
// `with <desire|lust|need|hunger|want>`, absent here) and `breath
// hitched` (body breath pattern, not converted into erotica) must all
// survive an erotica-only pool.
const NEGATIVE_CASES = [
  ['bare anatomy nouns', 'She rested her hands on her hips and looked toward the door.'],
  ['jaw clenched with anger', 'His jaw clenched with anger as he listened to the news.'],
  ['pupils blown wide', 'With pupils blown wide, he stared at the dark doorway.'],
  ['breath hitched', 'Her breath hitched as she reached for the handle.'],
]

for (const [label, sentence] of NEGATIVE_CASES) {
  test(`erotica-only does not cut: ${label}`, async () => {
    const text = `${CARRIER} ${sentence}`
    const result = await runErotica(text)
    assert.deepEqual(result, { text, cuts: [], spans: [], failed: false })
  })
}

test('packErotica off spares an erotica pattern sentence', async () => {
  const text = `${CARRIER} His voice was thick with desire as he leaned closer.`
  const result = await redpen(text, scorer([]), { ...EROTICA_ONLY, packErotica: false })
  assert.deepEqual(result, { text, cuts: [], spans: [], failed: false })
})
