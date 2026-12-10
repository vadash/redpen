import { readFile } from 'node:fs/promises'
import { DEFAULTS, redpen } from '../src/cut.js'
import { recordOf } from '../src/history.js'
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

const VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])
const RAW_TAGS = new Set(['style', 'script', 'svg'])
const OPEN_TAG = /<([A-Za-z][A-Za-z0-9:_-]*)/uy
const CLOSE_TAG = /<\/([A-Za-z][A-Za-z0-9:_-]*)\s*>/uy

function tagEnd(text, from) {
  let quote = ''
  for (let at = from; at < text.length; at++) {
    const char = text[at]
    if (quote) {
      if (char === quote) quote = ''
    } else if (char === '"' || char === "'") {
      quote = char
    } else if (char === '>') {
      return at + 1
    } else if (char === '<') {
      return -1
    }
  }
  return -1
}

// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: a single-pass tag scanner mirroring the markup parser; splitting it scatters the scan state
function tagBalance(text) {
  let open = 0
  let close = 0
  let at = 0
  while (at < text.length) {
    const start = text.indexOf('<', at)
    if (start < 0) break
    if (text.startsWith('<!--', start)) {
      const end = text.indexOf('-->', start + 4)
      at = end < 0 ? text.length : end + 3
      continue
    }
    CLOSE_TAG.lastIndex = start
    if (CLOSE_TAG.exec(text)) {
      close++
      at = CLOSE_TAG.lastIndex
      continue
    }
    OPEN_TAG.lastIndex = start
    const match = OPEN_TAG.exec(text)
    if (!match) {
      at = start + 1
      continue
    }
    const end = tagEnd(text, start + match[0].length)
    if (end < 0) {
      at = start + 1
      continue
    }
    const name = match[1].toLowerCase()
    const selfClosing =
      VOID_TAGS.has(name) ||
      text
        .slice(start, end - 1)
        .trimEnd()
        .endsWith('/')
    if (!selfClosing) open++
    at = end
    if (RAW_TAGS.has(name) && !selfClosing) {
      const rawClose = new RegExp(`</${name}\\s*>`, 'giu')
      rawClose.lastIndex = end
      const found = rawClose.exec(text)
      if (!found) break
      close++
      at = found.index + found[0].length
    }
  }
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
