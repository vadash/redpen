import { readFile } from 'node:fs/promises'
import { DEFAULTS, redpen } from '../src/cut.js'
import { tagBalance } from '../src/markup.js'
import { loadScorer } from '../src/model.js'

const USAGE = 'Usage: node scripts/lab.js <chat.jsonl>'
const SNIPPET = 120
const KINDS = ['sentence', 'tail', 'scorch']

const path = process.argv[2]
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
for (const line of source.split(/\r?\n/)) {
  if (!line.trim()) continue
  try {
    const message = JSON.parse(line)
    const text = message?.extra?.redpen_original ?? message?.mes
    if (!message || message.is_user || message.is_system || typeof text !== 'string' || !text) {
      skipped++
      continue
    }
    texts.push(text)
  } catch {
    skipped++
  }
}

const snippet = text => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > SNIPPET ? `${flat.slice(0, SNIPPET - 1)}…` : flat
}

const counts = new Map()
let changed = 0
let unbalanced = 0

try {
  const score = await loadScorer(await import('@huggingface/transformers'))

  for (const [index, text] of texts.entries()) {
    const before = tagBalance(text)
    const { text: after, cuts } = await redpen(text, score, DEFAULTS)
    const balance = tagBalance(after)
    if (after !== text) changed++
    if (!balance.balanced) unbalanced++

    const kinds = KINDS
      .map(kind => [kind, cuts.filter(cut => cut.kind === kind).length])
      .filter(([, count]) => count)
    for (const cut of cuts) counts.set(cut.kind, (counts.get(cut.kind) ?? 0) + 1)

    const detail = kinds.length ? ` (${kinds.map(([kind, count]) => `${kind} ${count}`).join(', ')})` : ''
    console.log(`\n#${index + 1}  ${cuts.length} cuts${detail}  tags ${before.open}/${before.close} -> ${balance.open}/${balance.close}`)
    for (const cut of cuts) console.log(`  ${cut.kind}: ${snippet(cut.removed ?? '')}`)
  }
} catch (error) {
  console.error('Lab failed:', error)
  process.exit(1)
}

const total = [...counts.values()].reduce((sum, count) => sum + count, 0)
const detail = KINDS
  .map(kind => [kind, counts.get(kind) ?? 0])
  .filter(([, count]) => count)
  .map(([kind, count]) => `${kind} ${count}`)
  .join(', ')

console.log(`\n${texts.length} assistant messages, ${changed} changed, ${total} cuts${detail ? ` (${detail})` : ''}, ${unbalanced} unbalanced after, ${skipped} lines skipped`)
