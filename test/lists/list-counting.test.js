import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { COUNTING_PATTERNS } from '../../src/lists/list-counting.js'
import { scorer } from '../scorer.js'

// Pack isolated: counting on, every other family off, cold scorer so only a
// counting hit can cut (via scorch), never the model lane.
const settings = {
  ...DEFAULTS,
  useDefaultWords: true,
  customWords: '',
  opaqueTags: [],
  scorchFallback: 0.35,
  maxCutFraction: 1,
  packCounting: true,
  packClerical: false,
  packLegal: false,
  packQuips: false,
  packMelodrama: false,
  packBody: false,
  packErotica: false,
}
const cold = scorer([])
const kept = 'He nods there. She sits down.'
const embed = (sentence) => `He nods there. ${sentence} She sits down.`

// One adjudicated example per COUNTING_PATTERNS entry, in pattern order
// (wordlist-input/adjudicated/03-counting.md; the redistributed entries at
// the head of the pack use their existing cut-scorch examples). Two
// examples fell outside the one-ten slot and were replaced with in-slot
// numbers: "twelve glances" -> "nine glances", "to eleven" -> "to six".
const cases = [
  "That's four times now.",
  'Strike one for the ledger tonight.',
  'Point one.',
  'Count: three for the ledger.',
  'I counted three before the door opened.',
  "That's four lies now.",
  "That's three apologies in five minutes.",
  "That's six times he's interrupted her.",
  'That makes three flinches.',
  'Make that five excuses.',
  'Three times. Three times too many.',
  'Two half-truths. Two too many.',
  "That's one too many warnings.",
  'Three sighs too many.',
  'He dodged the question not once, not twice, but four times.',
  'Not once, not two times, five times she ignored the knock.',
  'Six excuses and counting.',
  'She was up to six deflections now.',
  'He had hit four warnings without blinking.',
  "We're at five interruptions now.",
  "We're up to eight bad jokes.",
  'He counted off four painful seconds of silence.',
  'She counted to ten under her breath before turning around.',
  'I had counted nine glances toward the door.',
  'She counted every flinch, every twitch, every swallowed word.',
  'She counted seven micro-expressions before he spoke.',
  "He wasn't sure why, but he was keeping count of the lies.",
  'She kept a running count of his half-truths.',
  'He added another lie to the mental tally.',
  'She added one more to the count.',
  'He silently added the sneer to his running tally.',
  'He mentally ticked off the third contradiction.',
  'He ticked them off on his fingers one by one.',
  'He raised a second finger without looking up.',
  'By her count, that was the eighth evasion.',
  'Nine, by her count.',
  "At his last count, she'd checked her watch six times.",
  'She lost count at seven excuses.',
  'He lost count after the fifth interruption.',
  'She stopped counting after the fourth threat.',
  'He gave up counting at ten.',
  "I had lost count of how many times he'd sighed.",
  "She couldn't even count how many times he'd pivoted.",
  'That brought the tally to six.',
  'The count stood at four unanswered messages.',
  'Another notch on the mental scoreboard.',
  'One more for the running count.',
  'Counting three heartbeats, she let the silence stretch.',
  'Every second ticked by while he counted her stolen breaths.',
  'On the count of three, he expected another excuse.',
  'One... two... three... right on cue, he blinked.',
  "Strike four: you didn't call.",
  "That's strike three, darling.",
  'Consider that strike one.',
  "You're on strike two already.",
  "Don't make it strike three.",
  'Count four: leaving the door unlocked.',
  "Point one—you're late.",
  "Point number two: you didn't bring the key.",
  'Number three: stop interrupting me.',
  'Reason four: you never listen.',
  'Warning number six arrived right on time.',
  'Count them: three empty promises.',
  'First: the hesitation. Second: the deflection.',
  "One: you're wrong. Two: you're loud.",
  'Oh for four, pal.',
  'Me: three. You: zero.',
  'Score: two to one in her favor.',
  'That puts you at four demerits.',
  'Minus five points for lack of originality.',
  'Ten points to the guy who finally shut up.',
  'Mark one down for the cynic.',
  'Chalk that up as strike two.',
  'More red flags than she could count.',
  'Too many micro-aggressions to count.',
  'Two lies down, five to go.',
  'One down, three more to catch.',
  'Another blink makes six.',
  "That's two strikes, don't push for three.",
  "One more interruption and that's four.",
  '"Three," he counted aloud when she flinched again.',
  'She began to count the seconds aloud.',
  'He counted aloud every time she checked her phone.',
  "He didn't bother counting the excuses anymore.",
  "And there's number four, right on schedule.",
  'That was four. She waited for five.',
  "Five—no, six times he'd glanced at the door.",
  'Four, make that five apologies.',
  'Wait, make it seven.',
  'Not a single flinch escaped her count.',
  'She kept a mental tick for every time he looked away.',
  'Another shrug to add to the count.',
  "That wasn't three lies, it was four.",
  "He told himself he wasn't counting, except he was at six already.",
]

test('one adjudicated example per counting pattern', () => {
  assert.equal(cases.length, COUNTING_PATTERNS.length)
})

cases.forEach((sentence, index) => {
  test(`counting pattern ${index + 1} cuts: ${sentence}`, async () => {
    const result = await redpen(embed(sentence), cold, settings)
    assert.equal(result.text, kept, sentence)
    assert.ok(result.cuts.length > 0, sentence)
  })
})

test('plural counting frames and full second clauses cut', async () => {
  for (const sentence of [
    'They were up to three by then now.',
    'They were keeping count of every penny today.',
    "We weren't counting, except for the seconds today.",
    'First: stay quiet today. Second: watch the door now.',
    "One: stay quiet today. Two: she's armed now.",
  ]) {
    const result = await redpen(embed(sentence), cold, settings)
    assert.equal(result.text, kept, sentence)
  }
})

// Bare ordinary counts are not scorekeeping: no cut. The first four are the
// exact spared-guard sentences from the counting tests in cut-scorch.test.js
// ('i counted only cuts...' and 'counted, rules variants...'), the next two
// are its tally-fragment guards, then plain-count forms and the Slice 2
// ordinary-prose counterexamples for narrowed/deleted patterns.
const spared = [
  'I counted forty seconds before the door opened.',
  'I counted on him today now, she said slowly.',
  'I counted to ten just now today, she said slowly.',
  'She did it four times today now, she said slowly.',
  'At that point one of the guards stepped forward.',
  'We count three horses in the field.',
  'She knocked three times.',
  'He counted to ten just now.',
  'The score was four to two at halftime today.',
  'One more for the road, she said, pouring another cup.',
  'Another notch on the belt and he would call it a day.',
  'Ninety percent of voters would notice the change.',
  'Fourth: add the flour and stir well today.',
  'Strike one of the match heads against the box today.',
  'Every penny counted toward the rent today.',
  'Every minute ticked by as they waited today now.',
]

test('bare ordinary counts are spared', async () => {
  const exact = 'He waits there. I counted forty seconds before the door opened. She left.'
  assert.equal((await redpen(exact, cold, settings)).text, exact)
  for (const sentence of spared) {
    const text = embed(sentence)
    const result = await redpen(text, cold, settings)
    assert.equal(result.text, text, sentence)
  }
})
