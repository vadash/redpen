import assert from 'node:assert/strict'
import { test } from 'node:test'
import { redpen } from '../../src/cut/cut.js'
import { assertSpanInvariant, scorer } from '../scorer.js'

for (const [line, kept = line] of [
  ["Also your shirt is giving middle school gym class and I'm keeping it. Chair's open, intern."],
  [
    "Okay so, dating is a brand deal now, it's pending, my lawyer is looking at it, which is me, I'm the lawyer.",
    "Okay so, dating is a brand deal now, it's pending.",
  ],
  ["I'll drive, I haven't decided who rides with me."],
  ['One more rule. If I actually beg, like BEG beg, that part gets cut out...'],
  ['I’m leaving, for the record!', 'I’m leaving!'],
  ['I’m keeping it.', ''],
  ['Rules are rules, kid.', ''],
  ['That goes straight into my ledger.', ''],
  ['I called my lawyer.', ''],
  ['Bring the ledger.', ''],
  ['If we go, the contract stays here.', ''],
]) {
  test(`dialogue fallback keeps “${kept}” from “${line}”`, async () => {
    const text = `She paused. “${line}”`
    const result = await redpen(text, scorer([]), {}, [text, text])
    assertSpanInvariant(text, result.cuts)
    assert.equal(result.text, kept ? `She paused. “${kept}”` : 'She paused.')
  })
}

for (const [line, kept = line] of [
  ['I called my lawyer.'],
  ['Bring the ledger.'],
  ['If we go, the contract stays here.'],
  ['I’ll bring the ledger, that’s canon.', 'I’ll bring the ledger.'],
]) {
  test(`protectSceneProps opt-in keeps “${kept}” from “${line}”`, async () => {
    const text = `She paused. “${line}”`
    const result = await redpen(text, scorer([]), { protectSceneProps: true }, [text, text])
    assertSpanInvariant(text, result.cuts)
    assert.equal(result.text, `She paused. “${kept}”`)
  })
}

test('custom rules can still cut a literal reference in dialogue even with protectSceneProps', async () => {
  const text = 'She paused. “I called my lawyer.”'
  const result = await redpen(text, scorer([]), {
    customWords: 'lawyer',
    protectSceneProps: true,
  })
  assert.equal(result.text, 'She paused.')
})
