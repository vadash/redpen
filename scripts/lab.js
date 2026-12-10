import { readFile } from 'node:fs/promises'
import { DEFAULTS, redpen } from '../src/cut.js'
import { recordOf } from '../src/history.js'
import { scanMarkup } from '../src/markup.js'
import { loadScorer } from '../src/model.js'
import process from 'node:process'

const USAGE = 'Usage: node scripts/lab.js <chat.jsonl>'
const SNIPPET = 120
const KINDS = ['sentence', 'tail', 'head', 'scorch']

const [, , path] = process.argv
if (!path) {
  console.error(USAGE)
  process.exit(1)
}

let source
try {
  source = await readFile(path, 'utf8')
} catch (error) {
  console.error(`Cannot read ${path}: ${error.message}`)
  console.error(USAGE)
  process.exit(1)
}

const texts = []
let skipped = 0
for (const line of source.split(/\r?\n/u)) {
  if (!line.trim()) continue
  try {
    const message = JSON.parse(line)
    const text = message ? (recordOf(message)?.original ?? message.mes) : undefined
    if (!message || message.is_user || message.is_system || typeof text !== 'string' || !text) {
      skipped++
      continue
    }
    texts.push(text)
  } catch {
    skipped++
  }
}

const snippet = (text) => {
  const flat = text.replace(/\s+/gu, ' ').trim()
  return flat.length > SNIPPET ? `${flat.slice(0, SNIPPET - 1)}…` : flat
}

/**
 * Open/close tag counts from the markup scanner: an open counts unless
 * void or self-closing; a close counts when it closed its tag, plus
 * stray closes matching no open tag. The old lab-local scanner counted
 * the same events; deriving them here keeps one tag scanner.
 * @param {string} text
 * @returns {{ open: number, close: number, balanced: boolean }}
 */
function tagBalance(text) {
  const { tags, strayCloses } = scanMarkup(text)
  const open = tags.filter((tag) => !tag.selfClosing).length
  const close = tags.filter((tag) => !tag.selfClosing && tag.closeEnd !== null).length + strayCloses
  return { open, close, balanced: open === close }
}

const counts = new Map()
let changed = 0
let unbalanced = 0

try {
  const score = await loadScorer(await import('@huggingface/transformers'))

  for (const [index, text] of texts.entries()) {
    const before = tagBalance(text)
    // biome-ignore lint/performance/noAwaitInLoops: messages score sequentially against one model and print in order
    const { text: after, cuts } = await redpen(text, score, DEFAULTS)
    const balance = tagBalance(after)
    if (after !== text) changed++
    if (!balance.balanced) unbalanced++

    const kinds = KINDS.map((kind) => [
      kind,
      cuts.filter((cut) => cut.kind === kind).length,
    ]).filter(([, count]) => count)
    for (const cut of cuts) counts.set(cut.kind, (counts.get(cut.kind) ?? 0) + 1)

    const detail =
      kinds.length > 0 ? ` (${kinds.map(([kind, count]) => `${kind} ${count}`).join(', ')})` : ''
    console.log(
      `\n#${index + 1}  ${cuts.length} cuts${detail}  tags ${before.open}/${before.close} -> ${balance.open}/${balance.close}`,
    )
    for (const cut of cuts) console.log(`  ${cut.kind}: ${snippet(cut.removed ?? '')}`)
  }
} catch (error) {
  console.error('Lab failed:', error)
  process.exit(1)
}

const total = [...counts.values()].reduce((sum, count) => sum + count, 0)
const detail = KINDS.map((kind) => [kind, counts.get(kind) ?? 0])
  .filter(([, count]) => count)
  .map(([kind, count]) => `${kind} ${count}`)
  .join(', ')

console.log(
  `\n${texts.length} assistant messages, ${changed} changed, ${total} cuts${detail ? ` (${detail})` : ''}, ${unbalanced} unbalanced after, ${skipped} lines skipped`,
)
