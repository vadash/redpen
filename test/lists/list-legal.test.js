// With a cold scorer the model lane cuts nothing, so the scorch lane
// driven by the word lists is the only lane that can remove text. The
// anchor span is the pattern fixed head plus its first slot filler, so
// it must sit inside the regex hit whenever the pattern fires.

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULTS, redpen } from '../../src/cut/cut.js'
import { scorer } from '../scorer.js'
import { packCases, readCaseRows } from './harness.js'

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

const rows = readCaseRows('legal', {
  patterns: 3,
  extra: 3,
  'trap-exact': 2,
  repeat: 2,
})

test('repeat-gated legal entries need a prior hit', async () => {
  for (const [entry, sentence] of [
    ...rows.repeat,
    ['courts', 'The courts cleared the backlog that afternoon.'],
    ['judges', 'The judges reviewed the brief before lunch.'],
  ]) {
    const text = `${CARRIER} ${sentence}`
    assert.deepEqual(await runLegal(text), { text, cuts: [], spans: [], failed: false }, entry)
    assert.equal((await redpen(text, scorer([]), LEGAL_ONLY, [text])).text, CARRIER, entry)
  }
})

test('invented rules take their prohibition or verdict with them', async () => {
  for (const rule of [
    'That’s a rule now. I just made it.',
    'I don’t make the rules, I just witness them.',
    '“I literally do not make the rules. I do make the rules.”',
    'That’s the law, I made it in the car.',
    'That’s the rule now, I just decided.',
    'I just made it a rule, so...',
    'New rule. You don’t get to do that.',
    'I’m adding that to the list of things you’re not allowed to do.',
    '“New rule. You can’t do that anymore. No exceptions.”',
    'That’s a rule now. Effective immediately. No appeals.',
    'The verdict. Guilty. On all counts.',
  ]) {
    assert.equal(
      (await runLegal(`${CARRIER} ${rule} She left.`)).text,
      `${CARRIER} She left.`,
      rule,
    )
  }
})

test('ordinary rules and explanations survive without a punchline', async () => {
  const text = 'I don’t make the rules. I do make the schedules. That’s the law in Rome.'
  assert.equal((await runLegal(text)).text, text)
})

packCases('legal', rows)
