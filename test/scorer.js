import assert from 'node:assert/strict'
import { DEFAULTS, redpen } from '../src/cut.js'
import { pieces } from '../src/text.js'

const scorer =
  (hot, prob = 0.999) =>
  (text) => {
    const spans = hot
      .filter((h) => text.includes(h))
      .map((h) => [text.indexOf(h), text.indexOf(h) + h.length])
    return pieces(text).map((p) => ({
      ...p,
      prob: spans.some(([a, z]) => p.start >= a && p.end <= z) ? prob : 0.01,
    }))
  }

// Batch twin of the fake: identical lone scores plus a `batch` adapter over
// the same rule, with per-entry call logs so tests prove the prefetch path
// served a text instead of falling through to a lone call.
const batchedScorer = (hot, prob = 0.999) => {
  const lone = scorer(hot, prob)
  const calls = { lone: [], batch: [] }
  const score = (text) => {
    calls.lone.push(text)
    return lone(text)
  }
  score.batch = (texts) => {
    calls.batch.push([...texts])
    return Promise.resolve(texts.map(lone))
  }
  score.calls = calls
  return score
}

// The model-lane tests turn scorch off so legal words in prose cannot interfere.
// biome-ignore lint/style/useDefaultParameterLast: prob stays positional in existing calls while settings is usually omitted
const run = async (text, hot, settings = {}, prob) =>
  (
    await redpen(text, scorer(hot, prob), {
      ...DEFAULTS,
      useDefaultWords: false,
      customWords: '',
      maxCutFraction: 1,
      ...settings,
    })
  ).text

// Scorch-lane tests use a cold model scorer so only the word list can cut.
const scorch = (text, settings = {}) =>
  redpen(text, scorer([]), {
    ...DEFAULTS,
    useDefaultWords: false,
    customWords: [],
    opaqueTags: [],
    scorchFallback: 0.35,
    ...settings,
  })

function assertSpanInvariant(original, cuts) {
  // biome-ignore lint/suspicious/noMisplacedAssertion: shared invariant, only called from test bodies
  for (const cut of cuts) assert.equal(original.slice(cut.span[0], cut.span[1]).trim(), cut.removed)
}

export { assertSpanInvariant, batchedScorer, run, scorch, scorer }
