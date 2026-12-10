import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../src/cut.js'
import { MELODRAMA_PATTERNS } from '../src/list-melodrama.js'
import { assertSpanInvariant, scorer } from './scorer.js'

// Q17 example tests for the melodrama pack. The scorer is cold (every piece
// scores 0.01), so the model lane cuts nothing and only the scorch lane —
// driven by the word lists themselves — can remove text. A pattern case
// therefore proves the pattern matched, not just that some sentence fell:
// the anchor span must be gone from the result and a regex-sourced hit
// carrying that span must appear in a cut's why payload. Each slop sentence
// rides behind a clean carrier sentence, since a reply whose only sentence
// falls is left untouched. All other family packs are off, so a cut here
// can only come from a melodrama entry. The slice brief said 142 pattern
// entries; the file carries 144 (the 142 converted templates plus the
// pre-existing Slice A threatened-to-consume pattern and the
// ellipsis-repeat pattern). The count test pins the real length.
//
// Misses found on first run and resolved (each reported to Main):
// - Pattern fixes in src/list-melodrama.js (conversion bugs, adjudicated
//   examples kept verbatim):
//   * punctuated repeat class `[.!]` -> `[.!?]`: the part 2 template
//     `<word>? <word>? <word>?` ("Why? Why? Why?") never matched.
//   * was/is torn|caught and was/is ready agreement widened to
//     was|is|were|am|are: adjudicated examples use "I am torn", "They were
//     caught", "You are caught", "you are ready", all missed the narrow
//     was/is verb.
//   * takes-everything: `(has|have)` plus optional `not`, so "It takes
//     everything I have not to walk out" matches.
//   * had/has-never-felt: optional adjective before `life`, so "in his
//     entire life" matches.
//   * reality-sank-in: optional adjective before `reality`, so "the harsh
//     reality of their exile sank in" matches.
//   * punctuated repeat alternation extended to the comma-group word
//     set (plus retained `duck`), so "Gone. Gone. Gone." matches.
//   * ellipsis-repeat pattern added for the part 2 template
//     `<word>... <word>... <word>` ("Never... never... never again"),
//     covering the same extended word set with `...` or `…` separators.
// - Example replacements (adjudicated example contradicts its own template
//   or uses a filler outside the pattern's closed person set):
//   * feels-a-mix: adjudicated "I feel a mix..." (template: feels) ->
//     "She feels a mix of pride and nausea right now."
//   * no-matter-what-does: adjudicated "No matter what I do..." (template:
//     does) -> "No matter what she does, he refuses to trust her."
//   * gripped: adjudicated "gripped the entire crowd" (template: <person>,
//     converted to the closed pronoun set) -> "gripped him."
//   * felt-a-mix: adjudicated "felt a mix of terror, awe, and bitter
//     regret" comma-lists three feelings (template: X and Y) ->
//     "She felt a mix of terror and bitter regret."
//   * was-caught: adjudicated "caught between two rival factions" has a
//     single-thing filler (template: <thing> and <thing>) ->
//     "They were caught between rival factions and a locked gate."
const CARRIER = 'He nods slowly.'

const MELODRAMA_ONLY = {
  ...DEFAULTS,
  useDefaultWords: true,
  packClerical: false,
  packLegal: false,
  packCounting: false,
  packQuips: false,
  packMelodrama: true,
  packBody: false,
  packErotica: false,
  customWords: '',
  opaqueTags: [],
  scorchFallback: 0.35,
}

const runMelodrama = (text) => redpen(text, scorer([]), MELODRAMA_ONLY)

// One case per MELODRAMA_PATTERNS entry, in pack order: [label, adjudicated
// example sentence, distinctive span]. Adjudicated examples come from
// 05-melodrama-part1.md (repeat shapes) and 05-melodrama-part2.md
// (stock-formula templates); the final threatened-to-consume pattern is a
// pre-existing Slice A entry with a hand-written faithful example. The
// span is the pattern's fixed head plus its first slot filler, so it must
// sit inside the regex hit whenever the pattern fires.
const PATTERN_CASES = [
  ['triple comma repeat (extended)', 'Yes, yes, yes!', 'yes, yes, yes'],
  ['triple punctuated repeat', 'Go! Go! Go!', 'go! go! go!'],
  ['triple ellipsis repeat', 'Never... never... never again.', 'never... never... never'],
  ['triple em-dash repeat', 'Yes—yes—yes!', 'yes—yes—yes'],
  [
    'double phrase repeat',
    'Listen to me, listen to me, you have to hear this.',
    'listen to me, listen to me',
  ],
  [
    'like <thing>, <thing>, and <thing>',
    'The news hit her like thunder, lightning, and hail all at once.',
    'like thunder, lightning, and hail',
  ],
  [
    'like <thing>, like <thing>, like <thing>',
    'It tore through him like wildfire, like a hurricane, like the end of days.',
    'like wildfire, like a hurricane',
  ],
  [
    'like <thing>—<adj>, <adj>, and <adj>',
    'His voice sounded like distant thunder—low, ominous, and unstoppable.',
    'like distant thunder—low, ominous, and unstoppable',
  ],
  [
    'as <adj> as <thing>, as <adj> as <thing>',
    'His tone was as sharp as a razor, as unforgiving as stone.',
    'as sharp as a razor, as unforgiving as stone',
  ],
  [
    'as <adj> as <thing> and as <adj> as <thing>',
    'She was as fierce as a tempest and as steady as a mountain.',
    'as fierce as a tempest and as steady as a mountain',
  ],
  [
    'as <adj> as <thing>, yet as <adj> as <thing>',
    'The promise felt as fragile as glass, yet as heavy as iron.',
    'as fragile as glass, yet as heavy as iron',
  ],
  [
    'a mix of <feeling> and <feeling>',
    'He felt a mix of anger and pity.',
    'a mix of anger and pity',
  ],
  [
    'felt a mix of <feeling> and <feeling>',
    'She felt a mix of terror and bitter regret.',
    'felt a mix of terror and bitter regret',
  ],
  [
    'feels a mix of <feeling> and <feeling>',
    'She feels a mix of pride and nausea right now.',
    'feels a mix of pride and nausea',
  ],
  [
    'a cocktail of <feeling> and <feeling>',
    'His mind swirled with a cocktail of guilt and desperation.',
    'a cocktail of guilt and desperation',
  ],
  [
    'a cocktail of <feeling>, <feeling>, and <feeling>',
    'She endured a cocktail of fury, heartbreak, and exhaustion.',
    'a cocktail of fury, heartbreak, and exhaustion',
  ],
  [
    'a whirlwind of <feeling> and <feeling>',
    'Her thoughts became a whirlwind of panic and longing.',
    'a whirlwind of panic and longing',
  ],
  [
    'a storm of <feeling> and <feeling>',
    'A storm of jealousy and grief raged beneath his calm facade.',
    'a storm of jealousy and grief',
  ],
  [
    'a tempest of <feeling> and <feeling>',
    'A tempest of rage and sorrow threatened to tear him apart.',
    'a tempest of rage and sorrow',
  ],
  ['a sea of <feeling>', 'She felt lost in a sea of doubt.', 'a sea of doubt'],
  [
    'an ocean of <feeling>',
    'Between them lay an ocean of unspoken regret.',
    'an ocean of unspoken regret',
  ],
  ['a wave of <feeling>', 'A wave of relief washed over the room.', 'a wave of relief'],
  [
    'a tidal wave of <feeling>',
    'A tidal wave of realization crashed down on her.',
    'a tidal wave of realization',
  ],
  ['a tsunami of <feeling>', 'He braced himself against a tsunami of grief.', 'a tsunami of grief'],
  ['a surge of <feeling>', 'A surge of defiance rose within him.', 'a surge of defiance'],
  ['a flood of <feeling>', 'Opening the box unleashed a flood of memories.', 'a flood of memories'],
  ['a torrent of <feeling>', 'A torrent of shame overwhelmed her.', 'a torrent of shame'],
  ['a cascade of <feeling>', 'A cascade of panic followed the announcement.', 'a cascade of panic'],
  [
    "couldn't help but <verb>",
    "She couldn't help but admire his nerve.",
    "couldn't help but admire",
  ],
  [
    "can't help but <verb>",
    "I can't help but wonder what would have happened.",
    "can't help but wonder",
  ],
  [
    'could not help but <verb>',
    'He could not help but flinch at the accusation.',
    'could not help but flinch',
  ],
  [
    "couldn't shake the feeling that <thing>",
    "She couldn't shake the feeling that they were walking into a trap.",
    'shake the feeling that',
  ],
  [
    "can't shake the feeling that <thing>",
    "I can't shake the feeling that something is wrong.",
    "can't shake the feeling that",
  ],
  [
    "couldn't escape the feeling that <thing>",
    "He couldn't escape the feeling that time was running out.",
    'escape the feeling that',
  ],
  [
    "couldn't bring <person>self to <verb>",
    "I couldn't bring myself to tell him the truth.",
    'bring myself to tell',
  ],
  [
    "can't bring <person>self to <verb>",
    "She can't bring herself to look at the photograph.",
    'bring herself to look',
  ],
  ["couldn't bear to <verb>", "He couldn't bear to watch her leave.", "couldn't bear to watch"],
  ["can't bear to <verb>", "I can't bear to lose another ally.", "can't bear to lose"],
  [
    'little did <person> know',
    'Little did she know, the messenger had already been intercepted.',
    'little did she know',
  ],
  [
    'little does <person> know',
    'Little does he know, the entire council is listening.',
    'little does he know',
  ],
  [
    'little do <person> know',
    'Little do they know what waits beyond the gate.',
    'little do they know',
  ],
  [
    'unbeknownst to <person>',
    'Unbeknownst to him, she had copied the key hours ago.',
    'unbeknownst to him',
  ],
  [
    'for what felt like <thing>',
    'They stood in silence for what felt like an eternity.',
    'for what felt like an eternity',
  ],
  [
    'for what seemed like <thing>',
    'She waited by the door for what seemed like hours.',
    'for what seemed like hours',
  ],
  [
    'was torn between <thing> and <thing>',
    'He was torn between protecting his sister and keeping his oath.',
    'was torn between protecting',
  ],
  [
    'is torn between <thing> and <thing>',
    'I am torn between staying here and running away.',
    'torn between staying here and running',
  ],
  [
    'felt torn between <thing> and <thing>',
    'She felt torn between vengeance and mercy.',
    'felt torn between vengeance and mercy',
  ],
  [
    'was caught between <thing> and <thing>',
    'They were caught between rival factions and a locked gate.',
    'caught between rival factions and a locked gate',
  ],
  [
    'is caught between <thing> and <thing>',
    'You are caught between a lie and a promise.',
    'caught between a lie and a promise',
  ],
  [
    'found <person>self torn between <thing> and <thing>',
    'He found himself torn between pride and survival.',
    'found himself torn between pride and survival',
  ],
  [
    'found <person>self caught between <thing> and <thing>',
    'She found herself caught between duty and love.',
    'found herself caught between duty and love',
  ],
  [
    'whether <person> liked it or not',
    'The truth was coming out, whether he liked it or not.',
    'whether he liked it or not',
  ],
  [
    'whether <person> like it or not',
    'We are partners now, whether you like it or not.',
    'whether you like it or not',
  ],
  [
    'whether <person> likes it or not',
    'She has to face the council, whether she likes it or not.',
    'whether she likes it or not',
  ],
  [
    'whether <person> wanted it or not',
    'War was coming, whether they wanted it or not.',
    'whether they wanted it or not',
  ],
  [
    'whether <person> want it or not',
    'Change is here, whether we want it or not.',
    'whether we want it or not',
  ],
  [
    'whether <person> realized it or not',
    'He had crossed a line, whether he realized it or not.',
    'whether he realized it or not',
  ],
  [
    'whether <person> knew it or not',
    'She was already playing their game, whether she knew it or not.',
    'whether she knew it or not',
  ],
  [
    'whether <person> was ready or not',
    'Midnight arrived, whether he was ready or not.',
    'whether he was ready or not',
  ],
  [
    'whether <person> is ready or not',
    'The reckoning comes tomorrow, whether you are ready or not.',
    'whether you are ready or not',
  ],
  ["to <person>'s <feeling>", 'To her utter horror, the vault was empty.', 'to her utter horror'],
  [
    "much to <person>'s <feeling>",
    'Much to his chagrin, the door locked behind him.',
    'much to his chagrin',
  ],
  [
    "as if <thing> wasn't enough",
    "As if the betrayal wasn't enough, the storm cut the power.",
    "wasn't enough",
  ],
  [
    "as if <thing> weren't enough",
    "As if her silence weren't enough, she turned her back completely.",
    "weren't enough",
  ],
  [
    'nothing could have prepared <person> for <thing>',
    'Nothing could have prepared him for the sight inside the hall.',
    'nothing could have prepared him for',
  ],
  [
    'nothing can prepare <person> for <thing>',
    'Nothing can prepare you for the weight of that crown.',
    'nothing can prepare you for',
  ],
  [
    'never before had <person> <verb>',
    'Never before had she witnessed such reckless defiance.',
    'never before had she witnessed',
  ],
  [
    "never in <person>'s life had <person> <verb>",
    'Never in my life have I heard a colder confession.',
    'never in my life have i heard',
  ],
  [
    "had never felt so <adj> in <person>'s life",
    'He had never felt so powerless in his entire life.',
    'had never felt so powerless',
  ],
  [
    "has never felt so <adj> in <person>'s life",
    'She has never felt so betrayed in her life.',
    'has never felt so betrayed in her life',
  ],
  [
    'it took everything <person> had to <verb>',
    'It took everything she had to keep her voice steady.',
    'it took everything she had to keep',
  ],
  [
    'it takes everything <person> has to <verb>',
    'It takes everything I have not to walk out right now.',
    'it takes everything i have',
  ],
  [
    "it took every ounce of <person>'s <thing> to <verb>",
    'It took every ounce of his willpower to stay seated.',
    'every ounce of his willpower to stay',
  ],
  [
    "it took all of <person>'s <thing> not to <verb>",
    'It took all of her restraint not to tear the contract up.',
    'all of her restraint not to tear',
  ],
  [
    "with every fiber of <person>'s being",
    'I despise this plan with every fiber of my being.',
    'with every fiber of my being',
  ],
  [
    "with every ounce of <person>'s <thing>",
    'He pushed the gate shut with every ounce of his strength.',
    'with every ounce of his strength',
  ],
  [
    "from the bottom of <person>'s <thing>",
    'She meant every word from the bottom of her heart.',
    'from the bottom of her heart',
  ],
  [
    "from the depths of <person>'s <thing>",
    'The vow came from the depths of his soul.',
    'from the depths of his soul',
  ],
  [
    "in the depths of <person>'s <thing>",
    'In the depths of her despair, she heard the knock.',
    'in the depths of her despair',
  ],
  [
    'knew then that <thing>',
    'He knew then that nothing would ever be the same.',
    'knew then that nothing',
  ],
  ['knows now that <thing>', 'She knows now that mercy was a mistake.', 'knows now that mercy'],
  [
    'realized then that <thing>',
    'I realized then that we had already lost.',
    'realized then that we',
  ],
  [
    'realizes now that <thing>',
    'He realizes now that the warning was meant for him.',
    'realizes now that the',
  ],
  [
    'in that moment, <thing>',
    'In that moment, every illusion shattered.',
    'in that moment, every illusion',
  ],
  [
    'at that exact moment, <thing>',
    'At that exact moment, the bell tolled across the square.',
    'at that exact moment, the bell',
  ],
  [
    'for one brief, <adj> moment, <thing>',
    'For one brief, foolish moment, she believed him.',
    'for one brief, foolish moment,',
  ],
  [
    'for a fleeting second, <thing>',
    'For a fleeting second, hope flared in his chest.',
    'for a fleeting second, hope',
  ],
  [
    'the weight of <thing> settled over <person>',
    'The weight of the prophecy settled over them.',
    'the weight of the prophecy settled over them',
  ],
  [
    'the weight of <thing> crashed down on <person>',
    'The weight of his failure crashed down on him.',
    'the weight of his failure crashed down on him',
  ],
  [
    'the reality of <thing> sank in',
    'Slowly, the harsh reality of their exile sank in.',
    'reality of their exile sank in',
  ],
  [
    'the gravity of <thing> hit <person>',
    'The gravity of the mistake hit me all at once.',
    'the gravity of the mistake hit me',
  ],
  ['washed over <person>', 'A sudden dread washed over her.', 'a sudden dread washed over her'],
  [
    'washes over <person>',
    'A bitter exhaustion washes over him.',
    'a bitter exhaustion washes over him',
  ],
  [
    'surged through <person>',
    'A fierce pride surged through me.',
    'a fierce pride surged through me',
  ],
  [
    'surges through <person>',
    'A reckless energy surges through them.',
    'a reckless energy surges through them',
  ],
  [
    'coursed through <person>',
    'A wild euphoria coursed through her.',
    'a wild euphoria coursed through her',
  ],
  ['gripped <person>', 'A paralyzing terror gripped him.', 'gripped him'],
  ['seized <person>', 'A sudden fury seized him.', 'a sudden fury seized him'],
  [
    'consumed <person>',
    'An all-consuming emptiness consumed her thoughts.',
    'emptiness consumed her',
  ],
  [
    'threatened to <verb> <person>',
    'A crushing sorrow threatened to break him.',
    'threatened to break him',
  ],
  [
    'no matter how hard <person> tried',
    "No matter how hard she tried, she couldn't erase the memory.",
    'no matter how hard she tried',
  ],
  [
    'no matter how hard <person> tries',
    'No matter how hard he tries, the guilt stays.',
    'no matter how hard he tries',
  ],
  [
    'no matter what <person> did',
    'No matter what they did, the storm kept closing in.',
    'no matter what they did',
  ],
  [
    'no matter what <person> does',
    'No matter what she does, he refuses to trust her.',
    'no matter what she does',
  ],
  [
    'no matter how much <person> <verb>',
    'No matter how much he begged, the gate stayed shut.',
    'no matter how much he begged',
  ],
  [
    'if only <person> had <verb>',
    'If only she had listened before sunrise.',
    'if only she had listened',
  ],
  [
    'if <person> only knew',
    'If you only knew what I sacrificed to bring you here.',
    'if you only knew',
  ],
  [
    'all <person> could do was <verb>',
    'All he could do was watch the bridge burn.',
    'all he could do was watch',
  ],
  ['all <person> can do is <verb>', 'All we can do is brace for impact.', 'all we can do is brace'],
  [
    'there was nothing <person> could do but <verb>',
    'There was nothing she could do but accept the terms.',
    'there was nothing she could do but accept',
  ],
  [
    'there is nothing <person> can do but <verb>',
    'There is nothing I can do but wait.',
    'there is nothing i can do but wait',
  ],
  [
    'had no choice but to <verb>',
    'He had no choice but to draw the blade.',
    'had no choice but to draw',
  ],
  [
    'has no choice but to <verb>',
    'She has no choice but to play along.',
    'has no choice but to play',
  ],
  [
    'the <adj> silence between <person> was <adj>',
    'The heavy silence between them was suffocating.',
    'heavy silence between them was suffocating',
  ],
  [
    'the tension between <person> was <adj>',
    'The tension between them was thick enough to slice.',
    'tension between them was thick',
  ],
  [
    'the air between <person> crackled with <thing>',
    'The air between us crackled with unspoken hostility.',
    'air between us crackled with unspoken hostility',
  ],
  [
    'the air grew thick with <thing>',
    'As she spoke, the air grew thick with dread.',
    'the air grew thick with dread',
  ],
  [
    'found <person>self <verb>ing',
    'He found himself staring at the empty throne.',
    'found himself staring',
  ],
  [
    'finds <person>self <verb>ing',
    'She finds herself wondering if he ever lied.',
    'finds herself wondering',
  ],
  [
    "against <person>'s better judgment",
    'Against my better judgment, I unlocked the door.',
    'against my better judgment',
  ],
  [
    "against all <person>'s instincts",
    'Against all her instincts, she took his hand.',
    'against all her instincts',
  ],
  [
    "despite <person>'s best efforts",
    'Despite his best efforts, the secret leaked.',
    'despite his best efforts',
  ],
  [
    'at the mercy of <thing>',
    'Their ship drifted at the mercy of the tide.',
    'at the mercy of the tide',
  ],
  ['on the brink of <thing>', 'The kingdom stood on the brink of ruin.', 'on the brink of ruin'],
  [
    'on the verge of <thing>',
    'She was on the verge of losing everything.',
    'on the verge of losing everything',
  ],
  ['on the edge of <thing>', 'They lingered on the edge of an abyss.', 'on the edge of an abyss'],
  [
    'teetering on the edge of <thing>',
    'His sanity was teetering on the edge of collapse.',
    'teetering on the edge of collapse',
  ],
  [
    'hanging by a <thing>',
    'Our alliance is hanging by a single thread.',
    'hanging by a single thread',
  ],
  [
    "etched into <person>'s <thing>",
    'That expression remained etched into his memory forever.',
    'etched into his memory',
  ],
  [
    "burned into <person>'s <thing>",
    'Her final words were burned into my mind.',
    'burned into my mind',
  ],
  [
    "seared into <person>'s <thing>",
    'The betrayal was seared into her soul.',
    'seared into her soul',
  ],
  [
    "carved into <person>'s <thing>",
    'The loss felt carved into his very bones.',
    'carved into his very bones',
  ],
  [
    'haunted by the <thing> of <thing>',
    'He was haunted by the ghost of what they used to be.',
    'haunted by the ghost of what',
  ],
  [
    'driven by <feeling> and <feeling>',
    'She marched forward, driven by desperation and spite.',
    'driven by desperation and spite',
  ],
  ['consumed by <feeling>', 'He became utterly consumed by vengeance.', 'consumed by vengeance'],
  ['blinded by <feeling>', 'Blinded by rage, she missed the warning sign.', 'blinded by rage'],
  ['paralyzed by <feeling>', "Paralyzed by shock, he couldn't utter a word.", 'paralyzed by shock'],
  ['crippled by <feeling>', 'Crippled by doubt, she lowered the key.', 'crippled by doubt'],
  [
    'fueled by <feeling>',
    'Fueled by adrenaline and fury, he broke through the line.',
    'fueled by adrenaline and fury',
  ],
  [
    'drowning in <feeling>',
    'She felt like she was drowning in her own regret.',
    'drowning in her own regret',
  ],
  [
    'suffocating under <thing>',
    "He was suffocating under the weight of everyone's expectations.",
    'suffocating under the weight of',
  ],
  [
    'crushed beneath the weight of <thing>',
    'She collapsed, crushed beneath the weight of her grief.',
    'crushed beneath the weight of her grief',
  ],
  [
    'there was no <verb>ing from <thing>',
    'There was no escaping from the past.',
    'there was no escaping from the past',
  ],
  [
    'threatened to consume (slice-a)',
    'Grief threatened to consume her.',
    'threatened to consume her',
  ],
]

test('pattern cases cover every melodrama pattern entry', () => {
  assert.equal(PATTERN_CASES.length, MELODRAMA_PATTERNS.length)
})

for (const [label, sentence, anchor] of PATTERN_CASES) {
  test(`melodrama pattern cuts: ${label}`, async () => {
    const text = `${CARRIER} ${sentence}`
    const result = await runMelodrama(text)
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

// Repeat shapes across each alternation word group: the compact triple
// group (okay|wait|stop|no|please|fine) in comma form, every word of the
// punctuated group in ! form plus . and ? samples, the em-dash group, and
// a sample of the double-phrase group. Generated from the word lists so
// every group member is exercised at least once.
const cap = (word) => word.charAt(0).toUpperCase() + word.slice(1)

for (const word of ['okay', 'wait', 'stop', 'no', 'please', 'fine']) {
  test(`melodrama repeat comma triple cuts: ${word}`, async () => {
    const sentence = `${cap(word)}, ${word}, ${word}, you have to hear me out.`
    const text = `${CARRIER} ${sentence}`
    const result = await runMelodrama(text)
    assert.notEqual(result.text, text)
    assert.ok(
      !result.text.toLowerCase().includes(`${word}, ${word}, ${word}`),
      `repeat survived: ${word}`,
    )
    assert.ok(
      result.cuts.some((cut) =>
        (cut.why?.hits ?? []).some(
          (hit) =>
            hit.source === 'regex' && hit.text.toLowerCase().includes(`${word}, ${word}, ${word}`),
        ),
      ),
      `no regex hit for comma triple: ${word}`,
    )
    assertSpanInvariant(text, result.cuts)
  })
}

for (const word of [
  'okay',
  'wait',
  'stop',
  'no',
  'please',
  'fine',
  'yes',
  'go',
  'run',
  'why',
  'never',
  'enough',
  'help',
  'move',
  'duck',
]) {
  test(`melodrama repeat punctuated triple cuts (!): ${word}`, async () => {
    const sentence = `${cap(word)}! ${cap(word)}! ${cap(word)}!`
    const text = `${CARRIER} ${sentence}`
    const result = await runMelodrama(text)
    assert.notEqual(result.text, text)
    assert.ok(result.text.startsWith(CARRIER), result.text)
    assert.ok(
      result.cuts.some((cut) =>
        (cut.why?.hits ?? []).some(
          (hit) =>
            hit.source === 'regex' && hit.text.toLowerCase().includes(`${word}! ${word}! ${word}!`),
        ),
      ),
      `no regex hit for ! triple: ${word}`,
    )
    assertSpanInvariant(text, result.cuts)
  })
}

for (const word of ['yes', 'no', 'never', 'enough']) {
  test(`melodrama repeat punctuated triple cuts (.): ${word}`, async () => {
    const sentence = `${cap(word)}. ${cap(word)}. ${cap(word)}.`
    const text = `${CARRIER} ${sentence}`
    const result = await runMelodrama(text)
    assert.notEqual(result.text, text)
    assert.ok(
      result.cuts.some((cut) =>
        (cut.why?.hits ?? []).some(
          (hit) =>
            hit.source === 'regex' && hit.text.toLowerCase().includes(`${word}. ${word}. ${word}.`),
        ),
      ),
      `no regex hit for . triple: ${word}`,
    )
    assertSpanInvariant(text, result.cuts)
  })
}

for (const word of ['why', 'okay', 'no']) {
  test(`melodrama repeat punctuated triple cuts (?): ${word}`, async () => {
    const sentence = `${cap(word)}? ${cap(word)}? ${cap(word)}?`
    const text = `${CARRIER} ${sentence}`
    const result = await runMelodrama(text)
    assert.notEqual(result.text, text)
    assert.ok(
      result.cuts.some((cut) =>
        (cut.why?.hits ?? []).some(
          (hit) =>
            hit.source === 'regex' && hit.text.toLowerCase().includes(`${word}? ${word}? ${word}?`),
        ),
      ),
      `no regex hit for ? triple: ${word}`,
    )
    assertSpanInvariant(text, result.cuts)
  })
}

for (const [word, punct] of [
  ['gone', '.'],
  ['sorry', '!'],
  ['what', '?'],
]) {
  test(`melodrama repeat extended punctuated triple cuts: ${word}`, async () => {
    const sentence = `${cap(word)}${punct} ${cap(word)}${punct} ${cap(word)}${punct}`
    const text = `${CARRIER} ${sentence}`
    const result = await runMelodrama(text)
    assert.notEqual(result.text, text)
    assert.ok(result.text.startsWith(CARRIER), result.text)
    assert.ok(
      result.cuts.some((cut) =>
        (cut.why?.hits ?? []).some(
          (hit) =>
            hit.source === 'regex' &&
            hit.text.toLowerCase().includes(`${word}${punct} ${word}${punct} ${word}${punct}`),
        ),
      ),
      `no regex hit for extended punctuated triple: ${word}`,
    )
    assertSpanInvariant(text, result.cuts)
  })
}

for (const [word, dots, sentence] of [
  ['never', '...', 'Never... never... never again.'],
  ['sorry', '...', "Sorry... sorry... sorry, I didn't mean to startle you."],
  ['okay', '…', 'Okay… okay… okay, listen to me.'],
]) {
  test(`melodrama repeat ellipsis triple cuts: ${word}`, async () => {
    const text = `${CARRIER} ${sentence}`
    const result = await runMelodrama(text)
    assert.notEqual(result.text, text)
    assert.ok(result.text.startsWith(CARRIER), result.text)
    assert.ok(
      !result.text.toLowerCase().includes(`${word}${dots} ${word}${dots} ${word}`),
      `ellipsis repeat survived: ${word}`,
    )
    assert.ok(
      result.cuts.some((cut) =>
        (cut.why?.hits ?? []).some(
          (hit) =>
            hit.source === 'regex' &&
            hit.text.toLowerCase().includes(`${word}${dots} ${word}${dots} ${word}`),
        ),
      ),
      `no regex hit for ellipsis triple: ${word}`,
    )
    assertSpanInvariant(text, result.cuts)
  })
}

for (const word of ['yes', 'look', 'listen']) {
  test(`melodrama repeat em-dash triple cuts: ${word}`, async () => {
    const sentence = `${cap(word)}—${word}—${word}, look at what you made me do!`
    const text = `${CARRIER} ${sentence}`
    const result = await runMelodrama(text)
    assert.notEqual(result.text, text)
    assert.ok(
      !result.text.toLowerCase().includes(`${word}—${word}—${word}`),
      `em-dash repeat survived: ${word}`,
    )
    assert.ok(
      result.cuts.some((cut) =>
        (cut.why?.hits ?? []).some(
          (hit) =>
            hit.source === 'regex' && hit.text.toLowerCase().includes(`${word}—${word}—${word}`),
        ),
      ),
      `no regex hit for em-dash triple: ${word}`,
    )
    assertSpanInvariant(text, result.cuts)
  })
}

for (const [phrase, sentence] of [
  ['come on', 'Come on, come on, get up now.'],
  ['hold on', 'Hold on, hold on, I am coming.'],
  ["don't move", "Don't move, don't move a muscle."],
  ['trust me', 'Trust me, trust me, I have a plan.'],
  ['shut up', 'Shut up, shut up, he is still talking.'],
]) {
  test(`melodrama repeat double phrase cuts: ${phrase}`, async () => {
    const text = `${CARRIER} ${sentence}`
    const result = await runMelodrama(text)
    assert.notEqual(result.text, text)
    assert.ok(
      !result.text.toLowerCase().includes(`${phrase}, ${phrase}`),
      `double repeat survived: ${phrase}`,
    )
    assert.ok(
      result.cuts.some((cut) =>
        (cut.why?.hits ?? []).some(
          (hit) =>
            hit.source === 'regex' && hit.text.toLowerCase().includes(`${phrase}, ${phrase}`),
        ),
      ),
      `no regex hit for double repeat: ${phrase}`,
    )
    assertSpanInvariant(text, result.cuts)
  })
}

test('melodrama repeat bare-space triple cuts', async () => {
  const text = `${CARRIER} Okay okay okay, listen to me.`
  const result = await runMelodrama(text)
  assert.notEqual(result.text, text)
  assert.ok(
    result.cuts.some((cut) =>
      (cut.why?.hits ?? []).some(
        (hit) => hit.source === 'regex' && hit.text.toLowerCase().includes('okay okay okay'),
      ),
    ),
    'no regex hit for bare-space triple',
  )
  assertSpanInvariant(text, result.cuts)
})

test('melodrama repeat spaced-dash triple cuts', async () => {
  const text = `${CARRIER} Okay - okay - okay, listen to me.`
  const result = await runMelodrama(text)
  assert.notEqual(result.text, text)
  assert.ok(
    result.cuts.some((cut) =>
      (cut.why?.hits ?? []).some(
        (hit) => hit.source === 'regex' && hit.text.toLowerCase().includes('okay - okay - okay'),
      ),
    ),
    'no regex hit for spaced-dash triple',
  )
  assertSpanInvariant(text, result.cuts)
})

// Representative plain entries per adjudicated group: [group, entry,
// sentence]. The entry must leave the result and appear as an exact
// word-sourced hit.
const PLAIN_CASES = [
  ['part1 stock simile', 'like a moth to a flame', 'She was drawn to him like a moth to a flame.'],
  ['part1 stock simile', 'moths to a flame', 'They circled like moths to a flame.'],
  ['part1 stock simile', 'lamb to the slaughter', 'He went like a lamb to the slaughter.'],
  ['part1 stock simile', 'deer in the headlights', 'She froze like a deer in the headlights.'],
  ['part1 stock simile', 'ticking time bomb', 'The secret sat there like a ticking time bomb.'],
  ['part1 stock simile', 'house of cards', 'His whole plan was a house of cards.'],
  ['part1 stock simile', 'bolt from the blue', 'The news arrived like a bolt from the blue.'],
  [
    'part1 stock simile',
    'calm before the storm',
    'There was a calm before the storm that morning.',
  ],
  ['part1 stock simile', 'eye of the storm', 'She stood in the eye of the storm.'],
  ['part1 stock simile', 'force of nature', 'Fear tore through him like a force of nature.'],
  [
    'part1 stock simile',
    'weight of the world',
    'The weight of the world settled on his shoulders.',
  ],
  ['part1 stock simile', 'phoenix from the ashes', 'She rose like a phoenix from the ashes.'],
  ['part2 stock simile', 'as old as time', 'Their rivalry was as old as time.'],
  ['part2 stock simile', 'as cold as ice', 'Her stare was as cold as ice.'],
  ['part2 stock simile', 'as dark as the abyss', 'His eyes were as dark as the abyss.'],
  ['part2 stock simile', 'like a ghost', 'She drifted past him like a ghost.'],
  ['part2 stock phrase', 'in slow motion', 'He watched it happen in slow motion.'],
  ['part2 stock phrase', 'time stood still', 'As she entered, time stood still.'],
  ['part2 stock phrase', 'deafening silence', 'A deafening silence filled the room.'],
  ['part2 stock phrase', 'point of no return', 'They had reached the point of no return.'],
  ['part2 stock phrase', 'all or nothing', 'With them it was all or nothing.'],
  ['part2 stock phrase', 'in the blink of an eye', 'He was gone in the blink of an eye.'],
  ['part2 stock phrase', 'once and for all', 'She told him once and for all to leave.'],
  ['part2 stock phrase', 'against all odds', 'Against all odds, the little boat made it home.'],
  ['part2 stock phrase', 'twist of fate', 'A twist of fate brought them together.'],
  ['part2 stock phrase', 'written in the stars', 'Their meeting was written in the stars.'],
  ['part2 stock phrase', 'cruel irony', 'It was a cruel irony that he was locked out.'],
  ['slice-a plain', 'heart-wrenching', 'It was a heart-wrenching goodbye.'],
  [
    'slice-a plain',
    'falling apart at the seams',
    'His whole life felt like falling apart at the seams.',
  ],
]

for (const [group, entry, sentence] of PLAIN_CASES) {
  test(`melodrama plain (${group}) cuts: ${entry}`, async () => {
    const text = `${CARRIER} ${sentence}`
    const result = await runMelodrama(text)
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

test('melodrama pack off spares a melodrama sentence', async () => {
  const text = `${CARRIER} She was drawn to him like a moth to a flame.`
  const result = await redpen(text, scorer([]), { ...MELODRAMA_ONLY, packMelodrama: false })
  assert.deepEqual(result, { text, cuts: [], spans: [], failed: false })
})

// Fishing endings are excluded from the pack: the ending sentence must
// survive untouched with melodrama isolated.
test("fishing ending 'The choice is yours.' does not cut via melodrama", async () => {
  const text = `${CARRIER} The choice is yours.`
  const result = await runMelodrama(text)
  assert.deepEqual(result, { text, cuts: [], spans: [], failed: false })
})

test('double single-word repeat does not cut (triple only)', async () => {
  const text = `${CARRIER} Okay, okay, I hear you.`
  const result = await runMelodrama(text)
  assert.deepEqual(result, { text, cuts: [], spans: [], failed: false })
})
