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

export { scorer }
