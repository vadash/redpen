// @ts-strict

import { scanMarkup } from '../src/core/markup-scan.js'
import { blankRanges, HAS_WORD } from '../src/core/text.js'
import { replyContext } from '../src/app/history.js'
import { redpen } from '../src/cut/cut.js'
import { syntheticChats } from './lab-synthetic.js'

/** @typedef {import('../src/core/types.js').Range} Range */
/** @typedef {import('../src/core/types.js').ChatMessage & {slop?: string[], repeat?: string[], action?: string[], dialogue?: string[], broken?: string[]}} Reply */

const words = new Intl.Segmenter('en', { granularity: 'word' })

/**
 * Labels identify a single occurrence. Ambiguous labels would give credit for cutting a different occurrence.
 * @param {string} text
 * @param {string} label
 * @returns {Range}
 */
function locate(text, label) {
  const start = text.indexOf(label)
  if (!label || start < 0 || start !== text.lastIndexOf(label)) {
    throw new Error(`Expected one occurrence of ${JSON.stringify(label)} in ${text}`)
  }
  return [start, start + label.length]
}

/**
 * @param {string} text
 * @param {Range[]} ranges
 */
function tags(text, ranges) {
  return ranges.map(([start, end]) => text.slice(start, end)).join('\n')
}

/**
 * @param {Reply} reply
 * @param {string} after
 * @param {Range[]} spans Original offsets, before cleanup.
 * @returns {Record<string, [number, number]>}
 */
function measureReply(reply, after, spans) {
  const { mes, action = [], dialogue = [], slop = [], repeat = [], broken = [] } = reply
  const beforeMarkup = scanMarkup(mes).markupRanges
  const afterMarkup = scanMarkup(after).markupRanges
  const targets = [...slop, ...repeat].map((label) => locate(mes, label))
  const removed = new Set(targets)
  let cuts = 0
  let hits = 0
  for (const { index, segment, isWordLike } of words.segment(blankRanges(mes, beforeMarkup))) {
    if (!isWordLike) continue
    const end = index + segment.length
    const cut = spans.some(([a, b]) => a <= index && b >= end)
    const target = targets.find(([a, b]) => a <= index && b >= end)
    if (!cut) {
      if (target) removed.delete(target)
      continue
    }
    cuts++
    if (target) hits++
  }
  const intact = (/** @type {string} */ label) => {
    locate(mes, label)
    return after.includes(label)
  }
  const tagged = beforeMarkup.length > 0
  return {
    slopRecall: [removed.size, targets.length],
    cutPrecision: [hits, cuts],
    actionPreservation: [action.filter(intact).length, action.length],
    dialogueDamage: [dialogue.length - dialogue.filter(intact).length, dialogue.length],
    brokenRemainders: [
      Number(broken.some((fragment) => after.includes(fragment) && !mes.includes(fragment))),
      Number(broken.length > 0),
    ],
    repeatedFamilySurvival: [
      targets.slice(slop.length).filter((t) => !removed.has(t)).length,
      repeat.length,
    ],
    tagCorruption: [
      Number(tagged && tags(mes, beforeMarkup) !== tags(after, afterMarkup)),
      Number(tagged),
    ],
    emptyReplies: [Number(!HAS_WORD.test(blankRanges(after, afterMarkup))), 1],
  }
}

/**
 * @param {Map<string, [number, number]>} totals
 * @param {Record<string, [number, number]>} metrics
 */
function accumulate(totals, metrics) {
  for (const [name, [count, total]] of Object.entries(metrics)) {
    const [n, d] = totals.get(name) ?? [0, 0]
    totals.set(name, [n + count, d + total])
  }
}

/**
 * @param {import('../src/core/types.js').Score} score
 * @param {import('../src/core/types.js').Settings} settings
 * @param {boolean} summaryOnly
 */
async function runSurvival(score, settings, summaryOnly) {
  /** @type {Map<string, [number, number]>} */
  const totals = new Map()
  console.log('Synthetic full replies (hand-labeled)')
  for (const [scene, chat] of Object.entries(syntheticChats)) {
    for (const [index, reply] of chat.entries()) {
      if (index === 0 || reply.is_user) continue
      const { options, priors } = replyContext(chat, index, settings)
      const result = await redpen(reply.mes, score, options, priors)
      if (result.failed) throw new Error(`Scoring failed in ${scene} #${index}`)
      accumulate(totals, measureReply(reply, result.text, result.spans))
      if (!summaryOnly) console.log(`\n${scene} #${index}\n${reply.mes}\n=> ${result.text}`)
    }
  }
  for (const [name, [count, total]] of totals) {
    const rate = total ? `${((100 * count) / total).toFixed(1)}%` : 'n/a'
    console.log(`  ${name}: ${count}/${total} (${rate})`)
  }
}

export { measureReply, runSurvival }
