import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { BODY_PATTERNS } from '../../src/lists/list-body.js'
import { assertSpanInvariant, scorer } from '../scorer.js'

// Q17 example tests for the body pack. The scorer is cold (every piece
// scores 0.01), so the model lane cuts nothing and only the scorch lane —
// driven by the word lists themselves — can remove text. A pattern case
// therefore proves the pattern matched, not just that some sentence fell:
// the anchor span must be gone from the result and a regex-sourced hit
// carrying that span must appear in a cut's why payload. Each slop sentence
// rides behind a clean carrier sentence, since a reply whose only sentence
// falls is left untouched.
//
// One case per BODY_PATTERNS entry, in pack order: [label, adjudicated
// example sentence, distinctive span]. Adjudicated examples come from the
// KEEP-PATTERNS section of 06-body.md; the 12 patterns that predate
// adjudication (breath hitches through spine straightens) and the 19
// KEEP-PHRASES folds (catches her breath through sculpted body) carry
// hand-written faithful examples. Seven adjudicated examples do not match
// their own pattern and are replaced with faithful ones:
// - tongue (#17): "darted out to wet her lips" — pattern needs
//   across/over/against after the verb; replaced with "swept over".
// - pulse (#45): "A pulse fluttered rapidly in her throat" — bare "A" plus
//   the adverb "rapidly" break the possessive + immediate-preposition shape.
// - blew breath (#52): "a long, shaky breath" — comma and two adjectives
//   break the single-adjective slot.
// - lungs (#55): "burned as if she had forgotten how to breathe" — pattern
//   needs the verb directly before "to work|expand|breathe".
// - shiver (#64): "A cold shiver ran..." — "cold" breaks the article slot.
// - wiped palms (#71): "his damp palms" — "damp" breaks the possessive slot.
// - heat neck (#85): "up the back of her neck" — "the back of" breaks the
//   preposition + possessive shape.
// Merged entries keep one case: #4 covers the adjudicated muscle-in-jaw and
// jaw-dropped examples, #10 the Adam's-apple bob, and #95 both the
// cheeks-flushed-pink and ears-burned-red phrases.
const CARRIER = 'He nods slowly.'

const BODY_ONLY = {
  ...DEFAULTS,
  useDefaultWords: true,
  packClerical: false,
  packLegal: false,
  packCounting: false,
  packQuips: false,
  packMelodrama: false,
  packBody: true,
  packErotica: false,
  customWords: '',
}

const runBody = (text) => redpen(text, scorer([]), BODY_ONLY, [text, text])

const PATTERN_CASES = [
  ['breath hitches', 'His breath hitches when the phone rings.', 'breath hitches'],
  ['hitched breath', 'A hitched breath escaped before she answered.', 'hitched breath'],
  ['pupils blew wide', 'Her pupils blew wide in the lamplight.', 'pupils blew wide'],
  [
    'muscle in jaw feathered',
    'A muscle in his jaw feathered as he held his temper.',
    'muscle in his jaw feathered',
  ],
  ['clenched jaw', 'His clenched jaw betrayed him.', 'clenched jaw'],
  ['white-knuckled', 'Her white-knuckled grip tightened on the rail.', 'white-knuckled'],
  ['knuckles whitened', 'His knuckles whitened around the handle.', 'knuckles whitened'],
  [
    'crescents into palms',
    'Small crescents into her palms marked where her nails had dug.',
    'crescents into her palms',
  ],
  ['throat bobbed', 'His throat bobbed as he swallowed hard.', 'throat bobbed'],
  [
    "Adam's apple bobbed",
    "His Adam's apple bobbed as he forced himself to look up.",
    "Adam's apple bobbed",
  ],
  [
    "let out a breath didn't know holding",
    "She let out a breath she didn't know she was holding.",
    "let out a breath she didn't know she was holding",
  ],
  ['spine straightens', 'His spine straightens when he hears his name.', 'spine straightens'],
  [
    'lips pressed into thin line',
    'Her lips pressed into a thin line as she read the letter.',
    'lips pressed into a thin line',
  ],
  [
    'worried lower lip',
    'He worried his lower lip while waiting for the verdict.',
    'worried his lower lip',
  ],
  [
    'chewed inside of cheek',
    'She chewed on the inside of her cheek to keep from laughing.',
    'chewed on the inside of her cheek',
  ],
  ['licked dry lips', 'He licked his dry lips before answering.', 'licked his dry lips'],
  ['tongue swept over lips', 'Her tongue swept over her lips.', 'tongue swept over her lips'],
  ['clicked tongue', 'He clicked his tongue in annoyance.', 'clicked his tongue'],
  ['sucked teeth', 'She sucked her teeth and looked away.', 'sucked her teeth'],
  [
    'ground molars',
    'He ground his molars together as the shouting continued.',
    'ground his molars',
  ],
  ['mouth went dry', 'His mouth went dry the moment the door creaked open.', 'mouth went dry'],
  [
    'corner of mouth twitched',
    'The corner of her mouth twitched upward despite herself.',
    'corner of her mouth twitched',
  ],
  [
    'forced tight smile',
    'He forced a tight smile onto his face and nodded.',
    'forced a tight smile onto his face',
  ],
  ['eyes went wide', 'Her eyes went wide as the glass shattered.', 'eyes went wide'],
  ['eyes narrowed', 'His eyes narrowed into suspicious slits.', 'eyes narrowed'],
  [
    'squeezed eyes shut',
    'She squeezed her eyes shut and counted to ten.',
    'squeezed her eyes shut',
  ],
  [
    'eyelids fluttered shut',
    'His eyelids fluttered shut under the warm sunlight.',
    'eyelids fluttered shut',
  ],
  [
    'gaze darted between',
    'Her gaze darted between the exit and the stranger.',
    'gaze darted between',
  ],
  ['blinked rapidly', 'He blinked rapidly to clear the sting from his eyes.', 'blinked rapidly'],
  [
    'tears pricked corners of eyes',
    'Tears pricked at the corners of her eyes.',
    'tears pricked at the corners of her eyes',
  ],
  ['eyes darkened', 'His eyes darkened at the mention of the name.', 'eyes darkened'],
  ['rolled eyes', 'She rolled her eyes and crossed the room.', 'rolled her eyes'],
  ['rubbed temples', 'He rubbed his temples as the headache set in.', 'rubbed his temples'],
  ['furrowed brow', 'She furrowed her brow at the torn page.', 'furrowed her brow'],
  ['arched eyebrow', 'He arched an eyebrow in silent disbelief.', 'arched an eyebrow'],
  ['averted gaze', 'She averted her gaze when he turned around.', 'averted her gaze'],
  ['held her gaze', 'He held her gaze without flinching.', 'held her gaze'],
  ['nostrils flared', 'His nostrils flared as he fought for composure.', 'nostrils flared'],
  [
    'pinched bridge of nose',
    'She pinched the bridge of her nose and sighed.',
    'pinched the bridge of her nose',
  ],
  ['scrunched nose', 'He scrunched his nose at the bitter smell.', 'scrunched his nose'],
  ['swallowed hard', 'She swallowed hard before stepping onto the stage.', 'swallowed hard'],
  [
    'lump formed in throat',
    'A lump formed in his throat as the train pulled away.',
    'lump formed in his throat',
  ],
  [
    'throat constricted',
    'Her throat constricted, stealing the rest of her sentence.',
    'throat constricted',
  ],
  [
    'cleared throat awkwardly',
    'He cleared his throat awkwardly in the silence.',
    'cleared his throat',
  ],
  [
    'pulse fluttered in throat',
    'Her pulse fluttered in her throat.',
    'pulse fluttered in her throat',
  ],
  [
    'rubbed back of neck',
    'He rubbed the back of his neck, avoiding the question.',
    'rubbed the back of his neck',
  ],
  [
    'tilted head to the side',
    'She tilted her head to the side, studying the map.',
    'tilted her head',
  ],
  [
    'head whipped around',
    'His head whipped around at the sound of footsteps.',
    'head whipped around',
  ],
  [
    'hairs on back of neck stood',
    'The hairs on the back of her neck stood up.',
    'hairs on the back of her neck stood',
  ],
  [
    'breath caught (possessive)',
    'Her breath caught as the shadow moved across the glass.',
    'breath caught',
  ],
  [
    'sucked in sharp breath',
    'He sucked in a sharp breath through his teeth.',
    'sucked in a sharp breath',
  ],
  ['blew out long breath', 'She blew out a long breath and sat down.', 'blew out a long breath'],
  ['held his breath', 'He held his breath until the footsteps passed.', 'held his breath'],
  [
    'air rushed from lungs',
    'All the air rushed from his lungs at once.',
    'air rushed from his lungs',
  ],
  [
    'lungs burned to breathe',
    'Her lungs burned to breathe as she ran up the hill.',
    'lungs burned to breathe',
  ],
  ['chest tightened', 'His chest tightened at the sight of the empty chair.', 'chest tightened'],
  [
    'heart hammered against ribs',
    'Her heart hammered against her ribs like a trapped bird.',
    'heart hammered against her ribs',
  ],
  [
    'heart skipped a beat',
    'His heart skipped a beat when the envelope slid under the door.',
    'heart skipped a beat',
  ],
  [
    'pressed hand against chest',
    'She pressed a hand against her chest, trying to steady herself.',
    'pressed a hand against her chest',
  ],
  [
    'stomach dropped',
    'His stomach dropped the instant he saw the missed calls.',
    'stomach dropped',
  ],
  [
    'bile rose in throat',
    'Bile rose in his throat as the truth sank in.',
    'bile rose in his throat',
  ],
  ['shoulders slumped', 'Her shoulders slumped under the weight of the news.', 'shoulders slumped'],
  [
    'squared shoulders',
    'He squared his shoulders and stepped into the hallway.',
    'squared his shoulders',
  ],
  ['shiver ran down spine', 'A shiver ran down his spine.', 'shiver ran down his spine'],
  [
    'back went ramrod straight',
    'Her back went ramrod straight at the sound of her name.',
    'back went ramrod straight',
  ],
  ['fingers curled', 'His fingers curled against the edge of his coat.', 'fingers curled'],
  [
    'balled hands into fists',
    'She balled her hands into tight fists at her sides.',
    'balled her hands into tight fists',
  ],
  [
    'dug nails into palms',
    'She dug her nails into her palms to stay grounded.',
    'dug her nails into her palms',
  ],
  [
    'knuckles popped',
    'His knuckles popped as he tightened his grip on the railing.',
    'knuckles popped',
  ],
  [
    'drummed fingers',
    'She drummed her fingers impatiently on the tabletop.',
    'drummed her fingers',
  ],
  ['wiped palms', 'He wiped his palms on his jeans.', 'wiped his palms'],
  [
    'dragged hand down face',
    'He dragged a hand down his face and let out a groan.',
    'dragged a hand down his face',
  ],
  [
    'raked fingers through hair',
    'She raked her fingers through her hair in frustration.',
    'raked her fingers through her hair',
  ],
  [
    'folded arms across chest',
    'He folded his arms across his chest and leaned back.',
    'folded his arms across his chest',
  ],
  [
    'wrapped arms around herself',
    'She wrapped her arms around herself against the draft.',
    'wrapped her arms around herself',
  ],
  [
    'gripped own elbow',
    'He gripped his own elbow as he waited in the corridor.',
    'gripped his own elbow',
  ],
  ['knees went weak', 'Her knees went weak when she saw the wreckage.', 'knees went weak'],
  [
    'shifted weight foot to foot',
    'He shifted his weight from foot to foot in the doorway.',
    'shifted his weight from foot to foot',
  ],
  [
    'bounced knee',
    'She bounced her knee under the desk while the clock ticked.',
    'bounced her knee',
  ],
  ['curled toes', 'He curled his toes inside his boots to keep from pacing.', 'curled his toes'],
  ['planted feet', 'She planted her feet and refused to budge.', 'planted her feet'],
  [
    'took involuntary step back',
    'He took an involuntary step back from the edge.',
    'took an involuntary step back',
  ],
  [
    'legs felt like lead',
    'Her legs felt like lead as she climbed the stairs.',
    'legs felt like lead',
  ],
  [
    'color drained from face',
    'All the color drained from his face.',
    'color drained from his face',
  ],
  ['heat crept up neck', 'Heat crept up her neck.', 'heat crept up her neck'],
  ['blood ran cold', 'His blood ran cold at the familiar laugh.', 'blood ran cold'],
  ['skin crawled', 'Her skin crawled under the unblinking stare.', 'skin crawled'],
  [
    'goosebumps along arms',
    'Goosebumps broke out along her arms.',
    'goosebumps broke out along her arms',
  ],
  [
    'sweat beaded on brow',
    'Sweat beaded on his brow despite the cold air.',
    'sweat beaded on his brow',
  ],
  [
    'vein throbbed at temple',
    'A vein throbbed at his temple as he kept silent.',
    'vein throbbed at his temple',
  ],
  ['face fell', 'Her face fell the second she heard the door latch.', 'face fell'],
  [
    'every muscle in back coiled',
    'Every muscle in his back coiled at the sound.',
    'every muscle in his back coiled',
  ],
  ['caught her breath', 'She caught her breath before she answered.', 'caught her breath'],
  ['cracked knuckles', 'He cracked his knuckles one by one.', 'cracked his knuckles'],
  ['cheeks flushed pink', 'Her cheeks flushed pink as he stared.', 'cheeks flushed pink'],
  ['cricked neck', 'She cricked her neck to ease the stiffness.', 'cricked her neck'],
  ['breaths hitched', 'Her breaths hitched as she laughed.', 'breaths hitched'],
  ['pupils dilated', 'His pupils dilated in the dim light.', 'pupils dilated'],
  ['glassy eyes', 'Her glassy eyes stared past him.', 'glassy eyes'],
  ['eyes looked glassy', 'His eyes looked glassy in the photograph.', 'eyes looked glassy'],
  ['hands trembled', 'His hands trembled as he signed the paper.', 'hands trembled'],
  ['palms were sweaty', 'His palms were sweaty as he reached for the key.', 'palms were sweaty'],
  ['heart fluttered', 'Her heart fluttered when she saw him.', 'heart fluttered'],
  ['went limp', 'She went limp in his arms.', 'went limp'],
  ['jolted through her spine', 'Pain jolted through her spine.', 'jolted through her spine'],
  ['muscles went taut', 'His muscles went taut under his shirt.', 'muscles went taut'],
  ['sculpted body', 'His sculpted body gleamed in the light.', 'sculpted body'],
  ['white knuckles', 'She waited with white knuckles around the cup.', 'white knuckles'],
  [
    'something settled in his chest',
    'Something settled in his chest as the door closed.',
    'something settled in his chest',
  ],
  [
    'removed fingers one by one',
    'He removed his fingers one by one from hers.',
    'removed his fingers one by one',
  ],
]

test('pattern cases cover every body pattern entry', () => {
  assert.equal(PATTERN_CASES.length, BODY_PATTERNS.length)
  assert.equal(PATTERN_CASES.length, 110)
})

for (const [label, sentence, anchor] of PATTERN_CASES) {
  test(`body pattern cuts: ${label}`, async () => {
    const text = `${CARRIER} ${sentence}`
    const result = await runBody(text)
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

test('body plain word cuts: nail-biting', async () => {
  const text = `${CARRIER} His nail-biting habit annoyed every teacher.`
  const result = await runBody(text)
  assert.notEqual(result.text, text)
  assert.ok(!result.text.toLowerCase().includes('nail-biting'), result.text)
  assert.ok(
    result.cuts.some((cut) =>
      (cut.why?.hits ?? []).some(
        (hit) => hit.source === 'word' && hit.text.toLowerCase() === 'nail-biting',
      ),
    ),
    'no word hit for nail-biting',
  )
  assertSpanInvariant(text, result.cuts)
})

test('structural goldfish sentence cuts', async () => {
  const text = 'He nods there. Her mouth opens, then closes, then opens again. She sits down.'
  const result = await runBody(text)
  assert.equal(result.text, 'He nods there. She sits down.')
  assertSpanInvariant(text, result.cuts)
})

test('bare spine sentence does not cut', async () => {
  const text = `${CARRIER} The spine of the book was cracked and loose.`
  assert.deepEqual(await runBody(text), { text, cuts: [], spans: [], failed: false })
})

test('ordinary action with a body part does not cut', async () => {
  const text = `${CARRIER} She lifted her hand and waved at the driver.`
  assert.deepEqual(await runBody(text), { text, cuts: [], spans: [], failed: false })
})

test('packBody off spares a body sentence', async () => {
  const text = `${CARRIER} Her eyes went wide as the glass shattered.`
  const result = await redpen(text, scorer([]), { ...BODY_ONLY, packBody: false })
  assert.equal(result.text, text)
})

test('first-person bite-lip tell is repeat-gated, not first-hit', async () => {
  const text = `${CARRIER} I bit my lip as the letter ended today now.`
  assert.deepEqual(await redpen(text, scorer([]), BODY_ONLY, []), {
    text,
    cuts: [],
    spans: [],
    failed: false,
  })
  const gated = await runBody(text)
  assert.equal(gated.text.includes('bit my lip'), false)
  assertSpanInvariant(text, gated.cuts)
})

test('second-person bite-lip tell gates from a matching prior', async () => {
  const text = `${CARRIER} You bit your lip as the letter ended today now.`
  assert.deepEqual(await redpen(text, scorer([]), BODY_ONLY, []), {
    text,
    cuts: [],
    spans: [],
    failed: false,
  })
  const gated = await runBody(text)
  assert.equal(gated.text.includes('bit your lip'), false)
  assertSpanInvariant(text, gated.cuts)
})

const EXTRA_PATTERN_CASES = [
  ['proper-name subject', 'Elena bit her lip hard.', 'bit her lip'],
  [
    'running hand',
    'Running a hand down his face, she sighed hard.',
    'running a hand down his face',
  ],
  ['lowering gaze', 'Lowering her gaze, she wept quietly today.', 'lowering her gaze'],
  ['tearing gaze', 'Tearing her eyes away, she fled the room.', 'tearing her eyes'],
  ['gnawing lip', 'Gnawing at her lip, she waited there.', 'gnawing at her lip'],
  ['nipping lip', 'Nipping at her lip, she waited there.', 'nipping at her lip'],
  ['crimson neck', 'Crimson crept up her neck slowly.', 'crimson crept up her neck'],
  ['scarlet face', 'Scarlet spread across his face.', 'scarlet spread across his face'],
]

for (const [label, sentence, anchor] of EXTRA_PATTERN_CASES) {
  test(`body pattern cuts: ${label}`, async () => {
    const text = `${CARRIER} ${sentence}`
    const result = await runBody(text)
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
