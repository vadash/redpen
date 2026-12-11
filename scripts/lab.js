import { readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { glob } from 'node:fs/promises'
import { join } from 'node:path'
import { DEFAULTS, redpen } from '../src/cut/cut.js'
import { recordOf } from '../src/app/history.js'
import { scanMarkup } from '../src/core/markup.js'
import { buildDebugExport } from '../src/app/debug-export.js'
import { loadScorer } from '../src/cut/model.js'
import process from 'node:process'
const USAGE =
  'Usage: node scripts/lab.js <chat.jsonl|dir|glob> [...] [--threshold=N] [--scorch-opaque] [--erotica] [--summary-only] [--debug-out=path]'
const SNIPPET = 120
const KINDS = ['sentence', 'tail', 'head', 'both', 'scorch']
const GLOB_CHARS = /[*?{[]/u
const LINE_SPLIT = /\r?\n/u
const WHITESPACE_RUN = /\s+/gu

const args = process.argv.slice(2)
const flags = args.filter((arg) => arg.startsWith('--'))
const inputs = args.filter((arg) => !arg.startsWith('--'))
const thresholdFlag = flags.find((flag) => flag.startsWith('--threshold='))
const debugOutFlag = flags.find((flag) => flag.startsWith('--debug-out='))
const debugOut = debugOutFlag ? debugOutFlag.slice('--debug-out='.length) : null
const settings = {
  ...DEFAULTS,
  ...(thresholdFlag ? { threshold: Number(thresholdFlag.slice('--threshold='.length)) } : {}),
  ...(flags.includes('--scorch-opaque') ? { scorchOpaque: true } : {}),
  ...(flags.includes('--erotica') ? { packErotica: true } : {}),
}
const summaryOnly = flags.includes('--summary-only')

if (
  inputs.length === 0 ||
  flags.some(
    (flag) =>
      !flag.startsWith('--threshold=') &&
      !flag.startsWith('--debug-out=') &&
      !['--scorch-opaque', '--erotica', '--summary-only'].includes(flag),
  )
) {
  console.error(USAGE)
  process.exit(1)
}
if (thresholdFlag && !Number.isFinite(settings.threshold)) {
  console.error(USAGE)
  process.exit(1)
}

/**
 * Files named by one input: a `.jsonl` file, a directory of them, or a glob.
 * @param {string} input
 * @returns {Promise<string[]>}
 */
async function filesOf(input) {
  if (GLOB_CHARS.test(input)) {
    const found = []
    for await (const path of glob(input)) found.push(path)
    return found.sort()
  }
  const info = await stat(input)
  if (!info.isDirectory()) return [input]
  const names = (await readdir(input)).filter((name) => name.endsWith('.jsonl')).sort()
  return names.map((name) => join(input, name))
}

const snippet = (text) => {
  const flat = text.replace(WHITESPACE_RUN, ' ').trim()
  return flat.length > SNIPPET ? `${flat.slice(0, SNIPPET - 1)}…` : flat
}

/**
 * Open/close tag counts from the markup scanner: an open counts unless
 * void or self-closing; a close counts when it closed its tag, plus
 * stray closes matching no open tag.
 * @param {string} text
 * @returns {{ open: number, close: number, balanced: boolean }}
 */
function tagBalance(text) {
  const { tags, strayCloses } = scanMarkup(text)
  const open = tags.filter((tag) => !tag.selfClosing).length
  const close = tags.filter((tag) => !tag.selfClosing && tag.closeEnd !== null).length + strayCloses
  return { open, close, balanced: open === close }
}

/**
 * @param {string} source one `.jsonl` chat export
 * @returns {{ texts: string[], priorTexts: string[], skipped: number }}
 */
function textsOf(source) {
  const texts = []
  const priorTexts = []
  let skipped = 0
  let ordinal = -1
  for (const line of source.split(LINE_SPLIT)) {
    if (!line.trim()) continue
    ordinal++
    try {
      const message = JSON.parse(line)
      const record = message ? recordOf(message) : null
      // Target text keeps the legacy replay selection unchanged. Prior
      // counting sources follow the valid-record rule instead: the recorded
      // original only while displayed text still equals the recorded result.
      const text = message ? (record?.original ?? message.mes) : undefined
      const prior =
        message && record && message.mes === record.result ? record.original : message?.mes
      // Eligible semantics mirror the app: the first message in a file is
      // the greeting, and user, system, and blank messages never count.
      if (
        !message ||
        ordinal === 0 ||
        message.is_user ||
        message.is_system ||
        typeof text !== 'string' ||
        !text.trim()
      ) {
        skipped++
        continue
      }
      texts.push(text)
      priorTexts.push(typeof prior === 'string' ? prior : text)
    } catch {
      skipped++
    }
  }
  return { texts, priorTexts, skipped }
}

const byKind = new Map()
const guards = new Map()
let files = 0
let messages = 0
let changed = 0
let unbalanced = 0
/** @type {{ messageIndex: number, swipeIndex: number, record: { original: string, result: string, cuts: unknown[], spans: unknown[] } }[]} */
const debugItems = []
let skippedTotal = 0
let whole = 0
let partial = 0

try {
  const score = await loadScorer(await import('@huggingface/transformers'))
  for (const input of inputs) {
    const paths = await filesOf(input)
    for (const path of paths) {
      files++
      const { texts, priorTexts: priorSources, skipped } = textsOf(await readFile(path, 'utf8'))
      skippedTotal += skipped
      if (!summaryOnly && paths.length > 1) console.log(`\n== ${path} (${texts.length} messages)`)
      for (const [index, text] of texts.entries()) {
        messages++
        const before = tagBalance(text)
        const { text: after, cuts } = await redpen(
          text,
          score,
          settings,
          priorSources.slice(Math.max(0, index - 5), index),
        )
        const balance = tagBalance(after)
        if (after !== text) changed++
        if (!balance.balanced) unbalanced++
        if (debugOut) {
          debugItems.push({
            messageIndex: messages - 1,
            swipeIndex: 0,
            record: { original: text, result: after, cuts, spans: [] },
          })
        }
        for (const cut of cuts) {
          byKind.set(cut.kind, (byKind.get(cut.kind) ?? 0) + 1)
          if (cut.kind === 'sentence' || cut.why?.verdict === 'whole') whole++
          else partial++
          for (const guard of cut.why?.guards ?? []) guards.set(guard, (guards.get(guard) ?? 0) + 1)
        }
        if (summaryOnly) continue
        const kinds = KINDS.map((kind) => [
          kind,
          cuts.filter((cut) => cut.kind === kind).length,
        ]).filter(([, count]) => count)
        const detail =
          kinds.length > 0
            ? ` (${kinds.map(([kind, count]) => `${kind} ${count}`).join(', ')})`
            : ''
        console.log(
          `\n#${index + 1}  ${cuts.length} cuts${detail}  tags ${before.open}/${before.close} -> ${balance.open}/${balance.close}`,
        )
        for (const cut of cuts) console.log(`  ${cut.kind}: ${snippet(cut.removed ?? '')}`)
      }
    }
  }
  if (debugOut) {
    const out = buildDebugExport({
      items: /** @type {Parameters<typeof buildDebugExport>[0]['items']} */ (debugItems),
      settings,
      messages,
      exportedAt: new Date().toISOString(),
    })
    // Token-lean for LLM import: compact JSON, and no builtinListText (the
    // multi-KB word-list dump the plugin export carries; each cut's why.hits
    // already name the matched entries).
    const lean = JSON.stringify(out, (key, value) =>
      key === 'builtinListText' ? undefined : value,
    )
    await writeFile(debugOut, `${lean}\n`, 'utf8')
    console.log(
      `debug export: ${debugOut} (${out.summary.cuts} cuts in ${out.summary.cutMessages} messages)`,
    )
  }
} catch (error) {
  console.error('Lab failed:', error)
  process.exit(1)
}

const bump = (/** @type {Map<string, number>} */ map) =>
  [...map.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([key, count]) => `${key} ${count}`)
    .join(', ')
const total = [...byKind.values()].reduce((sum, count) => sum + count, 0)
const modelCuts = total - (byKind.get('scorch') ?? 0)
const rate = messages > 0 ? `${Math.round((changed / messages) * 1000) / 10}%` : '0%'

console.log(
  `\n${files} files, ${messages} assistant messages, ${changed} changed (${rate} cut rate), ${total} cuts`,
)
console.log(
  `  kinds: ${bump(byKind) || 'none'} | model ${modelCuts} vs scorch ${byKind.get('scorch') ?? 0} | whole ${whole} vs partial ${partial}`,
)
console.log(`  ${unbalanced} unbalanced after, ${skippedTotal} lines skipped`)
