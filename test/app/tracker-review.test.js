import assert from 'node:assert/strict'
import { test } from 'node:test'
import { trackerReview } from '../../src/app/tracker-review.js'
import { DEFAULTS } from '../../src/cut/cut.js'

const PACK_TIER_INDEX = /(?:first|repeat)#\d+/u

function snapshot(section, body) {
  return `<internal_states><details><summary>INTERNAL STATES (Turn: 1)</summary><details><summary>${section}</summary><br>${body}<br></details></details></internal_states>`
}

function thoughts(value) {
  return snapshot('INTERNAL THOUGHTS', `- <b>Ari</b> | Internal Thoughts: ${value}`)
}

test('a snapshot gets one vote and only the immediate next assistant prose can echo it', async () => {
  const review = trackerReview(DEFAULTS)
  const text = thoughts('Silver lining. Silver lining.')
  await review.observe(text, 'Silver lining.', 2)
  await review.observe('A silver linings exhibit.', 'A silver linings exhibit.', 5)
  await review.observe(text, 'Silver lining.', 7)
  await review.observe(text, 'A SILVER lining! Silver lining.', 9)
  const lines = review.summary()
  const report = lines.join('\n')
  assert.ok(report.includes('INTERNAL THOUGHTS'), report)
  const row = lines.find((line) => line.includes('silver lining'))
  assert.ok(row?.includes('1/2') && row.includes('2,7,9'), report)
  assert.equal(lines.filter((line) => line.startsWith('- ')).length, 1, report)
  assert.ok(!report.includes('Ari') && !report.includes('Internal Thoughts:'), report)
})

test('repetition stays in the same section and only the latest snapshot is visible', async () => {
  const review = trackerReview(DEFAULTS)
  const stale = thoughts('Winter moon.')
  const note = snapshot("GM'S NOTEBOOK", '- [T] Winter moon.')
  await review.observe(stale, '', 1)
  await review.observe(stale + note, '', 4)
  await review.observe('Winter moon.', 'Winter moon.', 6)
  assert.deepEqual(review.summary(), [])
  await review.observe(note, '', 8)
  const report = review.summary().join('\n')
  assert.ok(report.includes("GM'S NOTEBOOK") && report.includes('winter moon'), report)
  assert.ok(report.includes('4,8') && report.includes('1/1'), report)
  assert.ok(!report.includes('INTERNAL THOUGHTS'), report)
})

test('candidate suffixes identify exact removable endings without the underlying quest', async () => {
  const review = trackerReview(DEFAULTS)
  const quest = (description) => snapshot('QUESTS', `- <b>Side:</b> Active ${description}`)
  await review.observe(quest('Private tape growing, confessions now on file.'), '', 3)
  await review.observe(quest('Keep the key now on file until morning.'), '', 5)
  const lines = review.summary()
  const candidate = lines.find((line) => line.includes('candidate suffix'))
  assert.ok(candidate?.includes('now on file') && candidate.endsWith('at 3'), lines.join('\n'))
  assert.ok(!lines.join('\n').includes('confessions'))
})

test('protected state reports only enabled pack hits once per snapshot, without field text', async () => {
  const text = snapshot("GM'S NOTEBOOK", '- [R] Private ledger, ledger.<br>- [D] Secret invoice.')
  const review = trackerReview(DEFAULTS)
  await review.observe(text, '', 12)
  await review.observe(text, '', 15)
  const rows = review.summary().filter((line) => line.startsWith('- '))
  assert.deepEqual(rows, ['- Protected state | clerical pack | 2 snapshots (12,15)'])
  const disabled = trackerReview({ ...DEFAULTS, packClerical: false })
  await disabled.observe(text, '', 2)
  assert.deepEqual(disabled.summary(), [])
  const off = trackerReview({ ...DEFAULTS, useDefaultWords: false })
  await off.observe(text, '', 2)
  assert.deepEqual(off.summary(), [])
})

test('unknown protected headings cannot expose personal text in the report', async () => {
  const review = trackerReview(DEFAULTS)
  await review.observe(snapshot('Private name and address', '- Account: ledger.'), '', 3)
  const report = review.summary().join('\n')
  assert.ok(report.includes('clerical pack'), report)
  assert.ok(!report.includes('PRIVATE NAME') && !report.includes('ledger'), report)
})

test('ordinary prose and single mentions provide no tracker diagnostics', async () => {
  const review = trackerReview(DEFAULTS)
  await review.observe('Wind rising.', 'Wind rising.', 1)
  await review.observe(thoughts('Wind rising.'), 'Wind rising.', 3)
  assert.deepEqual(review.summary(), [])
})

test('non-protected notes report entries reached by typed lemmas', async () => {
  const review = trackerReview(DEFAULTS)
  await review.observe(snapshot("GM'S NOTEBOOK", '- [T] She invoiced the client.'), '', 6)
  const report = review.summary().join('\n')
  assert.ok(report.includes('- Pack hits | clerical | invoice | 1 snapshot (6)'), report)
})

test('non-protected notes report matched pack entries and single words stay out', async () => {
  const review = trackerReview(DEFAULTS)
  await review.observe(snapshot("GM'S NOTEBOOK", '- [T] He kept a mental ledger.'), '', 4)
  const report = review.summary().join('\n')
  assert.ok(report.includes('- Pack hits | clerical | mental ledger | 1 snapshot (4)'), report)
  const unigram = trackerReview(DEFAULTS)
  await unigram.observe(thoughts('Sleep.'), '', 1)
  await unigram.observe(thoughts('Sleep.'), '', 2)
  assert.deepEqual(unigram.summary(), [])
})

test('regex pack hits render pack tier indices instead of raw regex source', async () => {
  const review = trackerReview(DEFAULTS)
  await review.observe(
    snapshot("GM'S NOTEBOOK", '- [T] She stayed calm, her knuckles go white on the wheel.'),
    '',
    8,
  )
  const report = review.summary().join('\n')
  assert.ok(report.includes('- Pack hits | body |'), report)
  assert.match(report, PACK_TIER_INDEX)
  assert.ok(!report.includes('(?:'), report)
})
