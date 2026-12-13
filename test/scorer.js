// Shared test scorers backed by the real local UD parser, loaded once per test process.
import assert from 'node:assert/strict'
import { DEFAULTS, redpen } from '../src/cut/cut.js'
import { configureTransformers, loadTokenizer } from '../src/cut/model.js'
import { pieces } from '../src/core/text.js'
import { loadUdParser } from '../src/scorch/ud.js'

/** @typedef {import('../src/core/types.js').UdParse} UdParse */

/** @type {Promise<UdParse> | undefined} */
let cachedUd

/**
 * Load the real parser on first use and share it across the whole test process.
 * @type {UdParse}
 */
const udParse = (texts) => {
  cachedUd ??= import('@huggingface/transformers').then(async (transformers) => {
    configureTransformers(transformers)
    const tokenizer = await loadTokenizer(transformers)
    return loadUdParser(transformers, tokenizer)
  })
  return cachedUd.then((parse) => parse(texts))
}

/**
 * Explicit per-word `[deprel, upos, headWord]` roles for edge-topology tests the real model misattaches.
 * Punctuation stays punct.
 * @param {Record<string, [string, string, string | null]>} roles
 * @returns {UdParse}
 */
const stubUd = (roles) => async (texts) =>
  texts.map((text) => {
    const list = pieces(text)
    const heads = new Map(list.map((piece, at) => [piece.text.toLowerCase(), at + 1]))
    return list.map((piece) => {
      if (!piece.word)
        return {
          text: piece.text,
          start: piece.start,
          end: piece.end,
          head: 0,
          deprel: 'punct',
          upos: 'PUNCT',
        }
      const [deprel, upos, headWord] = roles[piece.text.toLowerCase()] ?? ['dep', 'X', null]
      return {
        text: piece.text,
        start: piece.start,
        end: piece.end,
        head: headWord ? (heads.get(headWord) ?? 0) : 0,
        deprel,
        upos,
      }
    })
  })

const scorer = (hot, prob = 0.999, parse = udParse) => {
  const score = (text) => {
    const spans = hot
      .filter((h) => text.includes(h))
      .map((h) => [text.indexOf(h), text.indexOf(h) + h.length])
    return pieces(text).map((p) => ({
      ...p,
      prob: spans.some(([a, z]) => p.start >= a && p.end <= z) ? prob : 0.01,
    }))
  }
  score.udParse = parse
  return score
}

// Call logs let batch tests prove the prefetch path served a text instead of falling through to a lone call.
const batchedScorer = (hot, prob = 0.999) => {
  const lone = scorer(hot, prob)
  /** @type {{ lone: string[], batch: string[][] }} */
  const calls = { lone: [], batch: [] }
  const score = (text) => {
    calls.lone.push(text)
    return lone(text)
  }
  score.batch = (texts) => {
    calls.batch.push([...texts])
    return Promise.resolve(texts.map(lone))
  }
  score.udParse = lone.udParse
  score.calls = calls
  return score
}

const modelRun = async (text, hot, settings, prob) =>
  redpen(text, scorer(hot, prob), {
    ...DEFAULTS,
    useDefaultWords: false,
    customWords: '',
    maxCutFraction: 1,
    ...(settings ?? {}),
  })

// biome-ignore lint/style/useDefaultParameterLast: prob stays positional in existing calls while settings is usually omitted
const run = async (text, hot, settings = {}, prob) =>
  (await modelRun(text, hot, settings, prob)).text

const scorch = (text, settings = {}, priors = [], parse = udParse) =>
  redpen(
    text,
    scorer([], 0.999, parse),
    {
      ...DEFAULTS,
      useDefaultWords: false,
      customWords: [],
      opaqueTags: [],
      scorchFallback: 0.35,
      ...settings,
    },
    priors,
  )

function assertSpanInvariant(original, cuts) {
  // biome-ignore lint/suspicious/noMisplacedAssertion: shared invariant, only called from test bodies
  for (const cut of cuts) assert.equal(original.slice(cut.span[0], cut.span[1]).trim(), cut.removed)
}

export { assertSpanInvariant, batchedScorer, modelRun, run, scorch, scorer, stubUd, udParse }
