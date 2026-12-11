import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { CLERICAL_PATTERNS } from '../../src/lists/list-clerical.js'
import { assertSpanInvariant, scorer } from '../scorer.js'

// Q17 example tests for the clerical pack. The scorer is cold (every piece
// scores 0.01), so the model lane cuts nothing and only the scorch lane —
// driven by the word lists themselves — can remove text. A pattern case
// therefore proves the pattern matched, not just that some sentence fell:
// the anchor span must be gone from the result and a regex-sourced hit
// carrying that span must appear in a cut's why payload. Each slop sentence
// rides behind a clean carrier sentence, since a reply whose only sentence
// falls is left untouched.
const CARRIER = 'He nods slowly.'

const CLERICAL_ONLY = {
  ...DEFAULTS,
  useDefaultWords: true,
  packClerical: true,
  packLegal: false,
  packCounting: false,
  packQuips: false,
  packMelodrama: false,
  packBody: false,
  packErotica: false,
  customWords: '',
}

const runClerical = (text) => redpen(text, scorer([]), CLERICAL_ONLY)

// One case per CLERICAL_PATTERNS entry, in pack order: [label, adjudicated
// example sentence, distinctive span]. Adjudicated examples come from the
// KEEP-PATTERNS section of 01-clerical-part2.md; the five Slice A patterns
// that predate adjudication and the counted-item pattern carry hand-written
// faithful examples. The span is the pattern's fixed head plus its first
// slot filler, so it must sit inside the regex hit whenever the pattern fires.
const PATTERN_CASES = [
  ['that goes in my ledger', 'That goes in my ledger of grudges.', 'that goes in my ledger'],
  [
    "it's arithmetic",
    "It's pure cold arithmetic, nothing more mysterious than that.",
    "it's pure cold arithmetic",
  ],
  ['mental note', 'She made a mental note of his ring.', 'mental note'],
  ['added it to my ledger', 'She added it to my ledger without a word.', 'added it to my ledger'],
  ['taking notes', 'He was taking notes on everything she said.', 'taking notes'],
  [
    'filed under category',
    "He filed her sudden silence under things he wasn't supposed to ask about.",
    'filed her sudden silence under things',
  ],
  [
    'added to her mental ledger',
    'She added the unspoken apology to her mental ledger.',
    'added the unspoken apology to her mental ledger',
  ],
  [
    'entered into the ledger of her heart',
    'Every kindness was entered into the ledger of her heart.',
    'entered into the ledger of her heart',
  ],
  [
    'kept a running tab on',
    'He kept a running tab on every time she pulled away.',
    'kept a running tab on',
  ],
  [
    'balance the ledger between them',
    'Nothing could balance the ledger between them after that night.',
    'balance the ledger between them',
  ],
  [
    'paid what was owed',
    'She felt she had finally paid what was owed to his memory.',
    'paid what was owed to his memory',
  ],
  [
    'the balance sheet of their marriage',
    'The balance sheet of their marriage was written entirely in compromises.',
    'the balance sheet of their marriage',
  ],
  [
    'checked off his mental checklist',
    'He checked another fear off his mental checklist as she stepped inside.',
    'checked another fear off his mental checklist',
  ],
  [
    'scribbled in the margins of',
    'Their best moments were scribbled in the margins of an otherwise quiet year.',
    'scribbled in the margins of',
  ],
  [
    'took a quick mental inventory of',
    "He took a quick mental inventory of every lie he'd told her.",
    'took a quick mental inventory of',
  ],
  [
    'write off the ledger',
    "You can't just write a decade of loyalty off the ledger.",
    'write a decade of loyalty off the ledger',
  ],
  [
    'accrued a quiet debt of gratitude',
    'They had accrued a quiet debt of gratitude neither would mention.',
    'accrued a quiet debt of gratitude',
  ],
  [
    'owed her a debt of patience',
    "He felt he owed her a debt of patience she hadn't asked for.",
    'owed her a debt of patience',
  ],
  [
    'in the red with his brother',
    'Emotionally, he was still deep in the red with his brother.',
    'in the red with his brother',
  ],
  [
    'put on his tab',
    'She mentally put the sharp remark on his tab.',
    'put the sharp remark on his tab',
  ],
  [
    'kept the emotional receipts for',
    "He kept the emotional receipts for every favor he'd ever done her.",
    'kept the emotional receipts for',
  ],
  [
    'cross-referenced against',
    'She cross-referenced his excuse against the look in his eyes.',
    'cross-referenced his excuse against',
  ],
  [
    'slipped into a back drawer',
    'He slipped the memory into a back drawer of his mind and shut it.',
    'slipped the memory into a back drawer',
  ],
  [
    'a quiet footnote to',
    'Their kiss felt like a quiet footnote to a much longer argument.',
    'a quiet footnote to',
  ],
  [
    'the sum total of their years',
    'The sum total of their years together came down to a single cold goodbye.',
    'the sum total of their years',
  ],
  [
    'did the cold math on',
    'She did the cold math on how much trust she had left to spend.',
    'did the cold math on',
  ],
  [
    'compounding interest in',
    'Resentment collected compounding interest in the silence between them.',
    'compounding interest in',
  ],
  [
    'closed the books on',
    'He had closed the books on his own grief years ago.',
    'closed the books on',
  ],
  [
    'tallied against him',
    'Every hesitation was tallied against him in the quiet of her mind.',
    'tallied against him',
  ],
  [
    'stamped the promise overdue',
    'Her heart had stamped the promise overdue months ago.',
    'stamped the promise overdue',
  ],
  [
    'on the credit side of the ledger',
    'She placed his honesty on the credit side of the ledger.',
    'on the credit side of the ledger',
  ],
  [
    'written in permanent ink',
    "Some hurts are written in permanent ink on the mind's ledger.",
    'written in permanent ink',
  ],
  [
    'an unspoken IOU for',
    'His lingering touch felt like an unspoken IOU for tomorrow.',
    'an unspoken IOU for',
  ],
  [
    'reconcile against',
    'She tried to reconcile the gentle boy she knew against the stranger in front of her.',
    'reconcile the gentle boy she knew against',
  ],
  [
    'a growing deficit of warmth',
    'There was a growing deficit of warmth in every letter he sent.',
    'a growing deficit of warmth',
  ],
  [
    'transferred to the quiet archive',
    'He transferred the sting of betrayal to the quiet archive of old wounds.',
    'transferred the sting of betrayal to the quiet archive',
  ],
  [
    'itemized every slight in the back of her mind',
    'She itemized every slight in the back of her mind while smiling.',
    'itemized every slight in the back of her mind',
  ],
  ['item one:', 'Item one: the door, left unlocked again.', 'item one:'],
  [
    'felt pure arithmetic',
    'She felt pure arithmetic creep into her chest today.',
    'felt pure arithmetic',
  ],
  ['log that away', '"Log that away." She nodded there today.', 'log that away'],
]

test('pattern cases cover every clerical pattern entry', () => {
  assert.equal(PATTERN_CASES.length, CLERICAL_PATTERNS.length)
})

for (const [label, sentence, anchor] of PATTERN_CASES) {
  test(`clerical pattern cuts: ${label}`, async () => {
    const text = `${CARRIER} ${sentence}`
    const result = await runClerical(text)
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

// Representative plain entries per adjudicated group, plus the pre-existing
// Slice A plain entries: [group, entry, sentence]. The entry must leave the
// result and appear as an exact word-sourced hit.
const PLAIN_CASES = [
  ['part1 keep-word', 'accountant', 'The accountant reviewed every line twice that morning.'],
  ['part1 keep-word', 'bureaucracy', 'The bureaucracy behind the counter moved slowly.'],
  ['part1 keep-word', 'dossier', 'Her dossier lay open on the desk.'],
  ['part1 keep-word', 'spreadsheet', 'The spreadsheet filled the whole screen.'],
  ['part1 keep-word', 'imbalance', 'The imbalance in the columns showed at once.'],
  ['part2 keep-word', 'strikethrough', 'The strikethrough ran through his name.'],
  ['part2 keep-word', 'subledger', 'The subledger balanced to the penny.'],
  ['part2 keep-word', 'voucher', 'He kept the voucher in his pocket.'],
  ['part2 keep-word', 'transcript', 'The transcript ran to forty pages.'],
  [
    'part2 keep-phrase',
    'balanced the books',
    'She balanced the books and closed the shop for the night.',
  ],
  ['part2 keep-phrase', 'emotional ledger', 'Her emotional ledger grew longer by the day.'],
  ['part2 keep-phrase', 'debt of gratitude', 'He carried a debt of gratitude he never named.'],
  ['part2 keep-phrase', 'mental checklist', 'His mental checklist had a hundred small items.'],
  ['slice-a plain', 'invoice', 'The invoice was due at the end of the month.'],
  ['slice-a plain', 'paper trail', 'Every payment left a paper trail behind it.'],
]

for (const [group, entry, sentence] of PLAIN_CASES) {
  test(`clerical plain (${group}) cuts: ${entry}`, async () => {
    const text = `${CARRIER} ${sentence}`
    const result = await runClerical(text)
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

// Trap-form exactness: filed/logged are plain entries whose bases
// are traps in src/scorch/pos.js, so they match exactly and never lemmatize. The
// exact forms cut; inflections that are not themselves plain entries —
// file, log, balances, and the trimmed everyday `balance` — must not cut.
const TRAP_EXACT_CASES = [
  ['filed', 'She filed the letter without reading it.'],
  ['logged', 'He logged the call in the book.'],
]

for (const [entry, sentence] of TRAP_EXACT_CASES) {
  test(`clerical trap exact form cuts: ${entry}`, async () => {
    const text = `${CARRIER} ${sentence}`
    const result = await runClerical(text)
    assert.notEqual(result.text, text)
    assert.ok(!result.text.toLowerCase().includes(entry.toLowerCase()), `entry survived: ${entry}`)
    assertSpanInvariant(text, result.cuts)
  })
}

const TRAP_INFLECTION_CASES = [
  ['file', 'She will file the papers tomorrow morning.'],
  ['log', 'He made a log of the trip in his notebook.'],
  ['balances', 'She balances the checkbook every Sunday morning.'],
  ['balance', 'She checked the balance twice before paying.'],
]

for (const [form, sentence] of TRAP_INFLECTION_CASES) {
  test(`clerical trap inflection does not cut: ${form}`, async () => {
    const text = `${CARRIER} ${sentence}`
    const result = await runClerical(text)
    assert.deepEqual(result, { text, cuts: [], spans: [], failed: false })
  })
}
