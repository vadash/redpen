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

export { batchedScorer, scorer }
