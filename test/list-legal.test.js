import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../src/cut.js'
import { LEGAL_PATTERNS } from '../src/list-legal.js'
import { assertSpanInvariant, scorer } from './scorer.js'

// Q17 example tests for the legal pack. The scorer is cold (every piece
// scores 0.01), so the model lane cuts nothing and only the scorch lane —
// driven by the word lists themselves — can remove text. A pattern case
// therefore proves the pattern matched, not just that some sentence fell:
// the anchor span must be gone from the result and a regex-sourced hit
// carrying that span must appear in a cut's why payload. Each slop sentence
// rides behind a clean carrier sentence, since a reply whose only sentence
// falls is left untouched.
//
// One case per LEGAL_PATTERNS entry, in pack order: [label, example
// sentence, distinctive span]. The slice brief said 88 entries; the file
// carries 90 (10 pre-existing Slice A + 14 adjudicated part 2 + 64
// adjudicated part 3 + 2 rule patterns moved from counting). The count
// test pins the real 90. Sources per range:
// - 0-9 (Slice A): hand-written faithful examples; no adjudicated example
//   exists for these. #7 anchors to the end of the message, so its carrier
//   wrapping puts it last, which is its natural shape.
// - 10-23 (part 2): the adjudication gives bare phrases; each is embedded
//   minimally in a carrier sentence with house filler, wording unchanged.
// - 24-87 (part 3): adjudicated example sentences verbatim.
// - 88-89: examples from the counting results that moved to legal.
// Every adjudicated example matched as written after that minimal
// embedding; no example was replaced and no pattern needed a fix.
const CARRIER = 'He nods slowly.'

const LEGAL_ONLY = {
  ...DEFAULTS,
  useDefaultWords: true,
  packLegal: true,
  packClerical: false,
  packCounting: false,
  packQuips: false,
  packMelodrama: false,
  packBody: false,
  packErotica: false,
  customWords: '',
}

const runLegal = (text) => redpen(text, scorer([]), LEGAL_ONLY)

// The span is the pattern's fixed head plus its first slot filler, so it
// must sit inside the regex hit whenever the pattern fires.
const PATTERN_CASES = [
  [
    'exhibit letter',
    'Exhibit C: the muddy footprints trailing all the way to the fridge.',
    'exhibit c',
  ],
  ['there are rules', 'There are rules in this house, young man.', 'there are rules'],
  ["that's the law", "That's the law around here, friend.", "that's the law"],
  ["that's illegal", "That's illegal around here, friend.", "that's illegal"],
  [
    'for future reference',
    'She filed it for future reference in the blue folder.',
    'for future reference',
  ],
  ['just made the rules', 'I just made the rules around here.', 'just made the rules'],
  [
    'new rules we just invented',
    'These are new rules we just invented yesterday.',
    'new rules we just invented',
  ],
  ['just made it (message-final)', 'I just made it.', 'just made it'],
  ['in the vault', 'He put it in the vault for safekeeping.', 'in the vault'],
  ['rule one (optional number)', 'Rule one: keep your hands to yourself.', 'rule one'],
  ['justifiable homicide', 'He called it justifiable homicide today now.', 'justifiable homicide'],
  ['malice aforethought', 'The charge was malice aforethought today now.', 'malice aforethought'],
  [
    'mitigating circumstances',
    'Those were mitigating circumstances today now.',
    'mitigating circumstances',
  ],
  ['null and void', 'The contract was null and void today now.', 'null and void'],
  ['overturned the ruling', 'The panel overturned the ruling today now.', 'overturned the ruling'],
  ['plea bargain', 'They struck a plea bargain today now.', 'plea bargain'],
  ['pleaded guilty', 'He pleaded guilty today now.', 'pleaded guilty'],
  [
    'presumption of innocence',
    'She invoked the presumption of innocence today.',
    'presumption of innocence',
  ],
  ['probable cause', 'The officers needed probable cause today now.', 'probable cause'],
  ['restraining order', 'He faced a restraining order today now.', 'restraining order'],
  ['ruled in favor of', 'The judge ruled in favor of the plaintiff today.', 'ruled in favor of'],
  [
    'sentenced to five years',
    'The judge sentenced him to five years today.',
    'sentenced him to five years',
  ],
  [
    'settlement agreement',
    'They reached a settlement agreement today now.',
    'settlement agreement',
  ],
  [
    'suppress the evidence',
    'The lawyer tried to suppress the evidence today.',
    'suppress the evidence',
  ],
  [
    'accused of in the first degree',
    'You are accused of stubbornness in the first degree.',
    'accused of stubbornness',
  ],
  [
    'acquitted of',
    'One half-smile from him and he was instantly acquitted of all wrongdoing.',
    'acquitted of all wrongdoing',
  ],
  [
    'act as judge and jury',
    'Stop acting as judge and jury over my life choices.',
    'acting as judge and jury',
  ],
  [
    'admitted into evidence as exhibit',
    'The burnt toast was admitted into evidence as Exhibit B.',
    'admitted into evidence as exhibit b',
  ],
  ['against the law to', 'Is it against the law to just sit here and brood?', 'against the law to'],
  [
    'airtight alibi for',
    "You'd better have an airtight alibi for Tuesday night.",
    'airtight alibi for',
  ],
  [
    'appeal decision to',
    'Can I appeal your decision to leave the party early?',
    'appeal your decision to',
  ],
  [
    'beyond a reasonable doubt that',
    'She knew beyond a reasonable doubt that he was lying.',
    'beyond a reasonable doubt that',
  ],
  ['breach of', 'Telling everyone my secret was a massive breach of trust.', 'breach of trust'],
  [
    'build a case against',
    'Stop trying to build a case against me out of thin air.',
    'build a case against',
  ],
  ['by order of', 'You have to take a nap, by order of your exhausted best friend.', 'by order of'],
  ['case closed on', "As far as I'm concerned, case closed on that argument.", 'case closed on'],
  [
    'charged with',
    'He looked at her as if she had been charged with caring too much.',
    'charged with',
  ],
  [
    'confess under oath',
    'Even under oath, he would never confess to liking that song.',
    'confess to liking',
  ],
  [
    'count of the indictment',
    'Count two of the indictment is that you never answer your phone.',
    'count two of the indictment',
  ],
  [
    'cross-examine about',
    "You don't need to cross-examine me about where I went.",
    'cross-examine me about',
  ],
  [
    'enter into evidence',
    'She slapped the crumpled receipt onto the table and entered it into evidence.',
    'entered it into evidence',
  ],
  [
    'find a loophole in',
    'He was already trying to find a loophole in her promise.',
    'find a loophole in',
  ],
  ['found guilty of', 'You have been found guilty of extreme dramatic flair.', 'found guilty of'],
  [
    'got off on a technicality',
    'He only got off on a technicality because I was too tired to argue.',
    'got off on a technicality',
  ],
  [
    'guilty of',
    'She was guilty of overthinking every single pause in the conversation.',
    'guilty of overthinking',
  ],
  [
    'guilty until proven',
    'Around here, everyone is guilty until proven asleep.',
    'guilty until proven asleep',
  ],
  [
    'held in contempt of',
    'Keep talking and you will be held in contempt of dinner.',
    'held in contempt of',
  ],
  [
    'illegal in states',
    'Looking that good in a sweater should be illegal in forty-eight states.',
    'illegal in forty-eight states',
  ],
  [
    'immunity from',
    "Being cute doesn't grant you immunity from doing the dishes.",
    'immunity from',
  ],
  [
    'in violation of',
    'That tone of voice is in direct violation of our truce.',
    'in direct violation of',
  ],
  [
    'incriminate yourself by',
    "Don't incriminate yourself by trying to explain it further.",
    'incriminate yourself by',
  ],
  [
    'issue a warrant',
    'Do I need to issue a warrant just to get an honest answer?',
    'issue a warrant',
  ],
  [
    'let the record show',
    'Let the record show my complete and utter lack of surprise.',
    'let the record show',
  ],
  ['liable for', 'I am not liable for any emotional damage caused by this movie.', 'liable for'],
  ['no evidence of', 'His stony expression offered no evidence of remorse.', 'no evidence of'],
  [
    'objection comma',
    "Objection, hearsay—you didn't even see me take the last cookie.",
    'objection, hearsay',
  ],
  [
    'off the record comma',
    'Off the record, I think your brother has lost his mind.',
    'off the record',
  ],
  [
    'on trial for',
    'I feel like I am constantly on trial for wanting a little quiet.',
    'on trial for',
  ],
  [
    'outside jurisdiction',
    'What you do on your own time is outside my jurisdiction.',
    'outside my jurisdiction',
  ],
  ['overruled comma', 'Overruled, we are definitely ordering pizza tonight.', 'overruled,'],
  ['petition for', 'He wanted to petition her for five more minutes of sleep.', 'petition her for'],
  ['plead guilty to', 'I plead guilty to stealing the last slice of cake.', 'plead guilty to'],
  [
    'plead not guilty to',
    'He would plead not guilty to jealousy even if his jaw was clenched.',
    'plead not guilty to',
  ],
  [
    'present your case for',
    'Go ahead, present your case for staying up past midnight.',
    'present your case for',
  ],
  [
    'presumed innocent until',
    'Can I at least be presumed innocent until you check the pantry?',
    'presumed innocent until',
  ],
  [
    'sentenced to of',
    'You are sentenced to an hour of listening to me complain.',
    'sentenced to an hour of',
  ],
  [
    'serving a sentence of',
    'He sat on the couch, serving a sentence of awkward silence.',
    'serving a sentence of',
  ],
  [
    'should be illegal to',
    'It should be illegal to wake someone up before eight in the morning.',
    'should be illegal to',
  ],
  [
    'signed sealed and',
    'The deal was signed, sealed, and notarized with a handshake.',
    'signed, sealed, and notarized',
  ],
  [
    'statute of limitations on',
    'Surely the statute of limitations on that embarrassment has expired.',
    'statute of limitations on',
  ],
  [
    'strike from the record',
    'Please strike that terrible joke from the record immediately.',
    'strike that terrible joke from the record',
  ],
  [
    'sue for',
    "I'm going to sue you for emotional distress if you keep humming that.",
    'sue you for',
  ],
  ['sustained comma', 'Sustained, you may stop apologizing now.', 'sustained,'],
  [
    'swear on that',
    'I could swear on a stack of Bibles that you smiled first.',
    'swear on a stack of bibles that',
  ],
  [
    'take to court over',
    "You wouldn't actually take me to court over a borrowed hoodie.",
    'take me to court over',
  ],
  [
    'terms and conditions of',
    "You didn't read the terms and conditions of befriending me.",
    'terms and conditions of',
  ],
  ['testify to', 'Any of our friends could testify to how terrible your cooking is.', 'testify to'],
  [
    'burden of proof falls on',
    'If you want to accuse me, the burden of proof falls on you.',
    'the burden of proof falls on',
  ],
  [
    'the court finds',
    'By my count, the court finds you utterly impossible.',
    'the court finds you utterly',
  ],
  [
    'the verdict was',
    'He waited for her expression to announce that the verdict was guilty.',
    'the verdict was guilty',
  ],
  [
    'treat like a criminal for',
    'Stop treating me like a criminal for wanting a midnight snack.',
    'treating me like a criminal for',
  ],
  [
    'under oath comma',
    'Under oath, he would have had to admit he actually liked it.',
    'under oath,',
  ],
  [
    'under section of',
    'Under section four of our unspoken agreement, you pay for tacos.',
    'under section four of',
  ],
  [
    'violates clause of',
    'Leaving wet towels on the bed violates clause three of living with me.',
    'violates clause three of',
  ],
  [
    'waive your right to',
    'By eating that chili, you waive your right to complain about heartburn.',
    'waive your right to',
  ],
  [
    'within jurisdiction',
    'Fixing your bad mood is not within my jurisdiction.',
    'within my jurisdiction',
  ],
  [
    'you did in on at',
    'You ate my yogurt, in the kitchen, on Tuesday, at midnight.',
    'you ate my yogurt',
  ],
  [
    'circumstantial at best',
    'Your excuses are circumstantial at best.',
    'are circumstantial at best',
  ],
  ['rule colon', "Rule one: don't lie.", 'rule one'],
  ['rule number colon', 'Rule number four: keep your hands to yourself.', 'rule number four'],
]

test('pattern cases cover every legal pattern entry', () => {
  assert.equal(PATTERN_CASES.length, LEGAL_PATTERNS.length)
  assert.equal(PATTERN_CASES.length, 90)
})

for (const [label, sentence, anchor] of PATTERN_CASES) {
  test(`legal pattern cuts: ${label}`, async () => {
    const text = `${CARRIER} ${sentence}`
    const result = await runLegal(text)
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

// Trap-form exactness for legal traps now in TRAP_ENTRIES (src/pos.js):
// sentenced and pardoned are plain legal entries whose bases must never
// lemmatize, so the exact forms cut and the non-listed bases survive.
// `charged` is the same shape one pack over: its plain entry and trap sit
// in src/list-erotica.js (off here), so under the legal pack alone its
// exact legal form is the `charged with` pattern above, and the
// non-listed inflection `charging` must not cut. `guilty` is not in
// TRAP_ENTRIES, so it carries no trap probe.
const TRAP_EXACT_CASES = [
  ['sentenced', 'He was sentenced yesterday morning in court.'],
  ['pardoned', 'He was pardoned for the old offense today now.'],
  ['charged with', 'He was charged with caring too much today.'],
]

for (const [entry, sentence] of TRAP_EXACT_CASES) {
  test(`legal trap exact form cuts: ${entry}`, async () => {
    const text = `${CARRIER} ${sentence}`
    const result = await runLegal(text)
    assert.notEqual(result.text, text)
    assert.ok(!result.text.toLowerCase().includes(entry.toLowerCase()), `entry survived: ${entry}`)
    assertSpanInvariant(text, result.cuts)
  })
}

const TRAP_INFLECTION_CASES = [
  ['sentence', 'The sentence was long and harsh today now.'],
  ['pardon', 'Pardon me for interrupting you just now today.'],
  ['charging', 'Charging the battery took all afternoon today now.'],
]

for (const [form, sentence] of TRAP_INFLECTION_CASES) {
  test(`legal trap inflection does not cut: ${form}`, async () => {
    const text = `${CARRIER} ${sentence}`
    const result = await runLegal(text)
    assert.deepEqual(result, { text, cuts: [], spans: [], failed: false })
  })
}
