import { readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { glob } from 'node:fs/promises'
import { join } from 'node:path'
import { DEFAULTS, redpen } from '../src/cut/cut.js'
import { recordOf, replyContext } from '../src/app/history.js'
import { scanMarkup } from '../src/core/markup-scan.js'
import { buildDebugExport, exportableCutCounts } from '../src/app/debug-export.js'
import { loadScorer } from '../src/cut/model.js'
import process from 'node:process'
import { runSurvival } from './lab-survival.js'
const USAGE =
  'Usage: node scripts/lab.js (--survival | <chat.jsonl|dir|glob> [...] [--originals] [--debug-out=path]) [--threshold=N] [--max-frac=N] [--fallback=N] [--scorch-opaque] [--erotica] [--summary-only]'
const SNIPPET = 120
const KINDS = ['sentence', 'tail', 'head', 'middle', 'both', 'scorch']
const GLOB_CHARS = /[*?{[]/u
const LINE_SPLIT = /\r?\n/u
const WHITESPACE_RUN = /\s+/gu

const args = process.argv.slice(2)
const flags = args.filter((arg) => arg.startsWith('--'))
const inputs = args.filter((arg) => !arg.startsWith('--'))
const thresholdFlag = flags.find((flag) => flag.startsWith('--threshold='))
const maxFracFlag = flags.find((flag) => flag.startsWith('--max-frac='))
const fallbackFlag = flags.find((flag) => flag.startsWith('--fallback='))
const debugOutFlag = flags.find((flag) => flag.startsWith('--debug-out='))
const debugOut = debugOutFlag ? debugOutFlag.slice('--debug-out='.length) : null
const settings = {
  ...DEFAULTS,
  ...(thresholdFlag ? { threshold: Number(thresholdFlag.slice('--threshold='.length)) } : {}),
  ...(maxFracFlag ? { maxCutFraction: Number(maxFracFlag.slice('--max-frac='.length)) } : {}),
  ...(fallbackFlag ? { scorchFallback: Number(fallbackFlag.slice('--fallback='.length)) } : {}),
  ...(flags.includes('--scorch-opaque') ? { scorchOpaque: true } : {}),
  ...(flags.includes('--erotica') ? { packErotica: true } : {}),
}
const summaryOnly = flags.includes('--summary-only')
const originals = flags.includes('--originals')
const survival = flags.includes('--survival')

if (
  (survival ? inputs.length > 0 || originals || debugOutFlag : inputs.length === 0) ||
  flags.some(
    (flag) =>
      !flag.startsWith('--threshold=') &&
      !flag.startsWith('--max-frac=') &&
      !flag.startsWith('--fallback=') &&
      !flag.startsWith('--debug-out=') &&
      !['--scorch-opaque', '--erotica', '--summary-only', '--originals', '--survival'].includes(
        flag,
      ),
  )
) {
  console.error(USAGE)
  process.exit(1)
}
if (
  (thresholdFlag && !Number.isFinite(settings.threshold)) ||
  (maxFracFlag && !Number.isFinite(settings.maxCutFraction)) ||
  (fallbackFlag && !Number.isFinite(settings.scorchFallback))
) {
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

/** @typedef {import('../src/core/types.js').ChatMessage} ChatMessage */

/**
 * @param {string} source one `.jsonl` chat export
 * @param {boolean} [useOriginals] target `extra.redpen_original` instead of the recorded original or `mes`
 * @returns {{ texts: string[], parsed: ChatMessage[], targets: number[], expecteds: string[], storedCutCounts: number[], skipped: number }}
 */
function textsOf(source, useOriginals = false) {
  const texts = []
  /** @type {ChatMessage[]} */
  const parsed = []
  const targets = []
  /** @type {string[]} */
  const expecteds = []
  /** @type {number[]} */
  const storedCutCounts = []
  let skipped = 0
  for (const line of source.split(LINE_SPLIT)) {
    if (!line.trim()) continue
    /** @type {ChatMessage} */
    let message
    try {
      message = JSON.parse(line)
    } catch {
      skipped++
      continue
    }
    if (!message || typeof message !== 'object' || typeof message.mes !== 'string') {
      skipped++
      continue
    }
    const parsedIndex = parsed.length
    parsed.push(message)
    // Target text keeps the legacy replay selection unchanged. Priors are
    // computed later by the app's priorTexts over `parsed` (aligned by
    // `targets`), so eligibility and the valid-record source rule have
    // exactly one owner.
    const text = useOriginals
      ? message.extra?.redpen_original
      : (recordOf(message)?.original ?? message.mes)
    if (
      parsedIndex === 0 ||
      message.is_user ||
      message.is_system ||
      typeof text !== 'string' ||
      !text.trim()
    ) {
      skipped++
      continue
    }
    texts.push(text)
    targets.push(parsedIndex)
    expecteds.push(typeof message.mes === 'string' ? message.mes : '')
    const storedCuts = message.extra?.redpen_cuts
    storedCutCounts.push(Array.isArray(storedCuts) ? storedCuts.length : 0)
  }
  return { texts, parsed, targets, expecteds, storedCutCounts, skipped }
}

const byKind = new Map()
const guards = new Map()
let files = 0
let messages = 0
let changed = 0
let unbalanced = 0
let newlyUnbalanced = 0
/** @type {{ messageIndex: number, swipeIndex: number, priorText: string, record: { original: string, result: string, cuts: unknown[], spans: unknown[] } }[]} */
const debugItems = []
let skippedTotal = 0
let whole = 0
let partial = 0
let labelledMatches = 0
let labelledCutCountMatches = 0
let labelledStoredCuts = 0
let labelledActualCuts = 0

try {
  const score = await loadScorer(await import('@huggingface/transformers'))
  if (survival) await runSurvival(score, settings, summaryOnly)
  for (const input of inputs) {
    const paths = await filesOf(input)
    for (const path of paths) {
      files++
      const { texts, parsed, targets, expecteds, storedCutCounts, skipped } = textsOf(
        await readFile(path, 'utf8'),
        originals,
      )
      skippedTotal += skipped
      if (!summaryOnly && paths.length > 1) console.log(`\n== ${path} (${texts.length} messages)`)
      for (const [index, text] of texts.entries()) {
        messages++
        const before = tagBalance(text)
        const { options, priors } = replyContext(parsed, targets[index] ?? 0, settings)
        const { text: after, cuts } = await redpen(text, score, options, priors)
        const balance = tagBalance(after)
        if (after !== text) changed++
        if (originals) {
          if (after === (expecteds[index] ?? '')) labelledMatches++
          if (cuts.length === (storedCutCounts[index] ?? 0)) labelledCutCountMatches++
          labelledStoredCuts += storedCutCounts[index] ?? 0
          labelledActualCuts += cuts.length
        }
        if (!balance.balanced) unbalanced++
        if (before.balanced && !balance.balanced) newlyUnbalanced++
        if (debugOut) {
          debugItems.push({
            messageIndex: messages - 1,
            swipeIndex: 0,
            priorText: text,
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
        const labelledDetail = originals
          ? `  mes ${after === (expecteds[index] ?? '') ? 'match' : 'mismatch'} (stored cuts ${storedCutCounts[index] ?? 0})`
          : ''
        console.log(
          `\n#${index + 1}  ${cuts.length} cuts${detail}${labelledDetail}  tags ${before.open}/${before.close} -> ${balance.open}/${balance.close}`,
        )
        for (const cut of cuts) console.log(`  ${cut.kind}: ${snippet(cut.removed ?? '')}`)
      }
    }
  }
  if (debugOut) {
    const debugItemsTyped = /** @type {Parameters<typeof buildDebugExport>[0]['items']} */ (
      debugItems
    )
    const out = buildDebugExport({
      items: debugItemsTyped,
      settings,
      messages,
    })
    await writeFile(debugOut, out, 'utf8')
    const totals = exportableCutCounts(debugItemsTyped)
    console.log(
      `debug export: ${debugOut} (${totals.cuts} cuts in ${totals.cutMessages} messages, ${new Date().toISOString()})`,
    )
  }
} catch (error) {
  console.error('Lab failed:', error)
  process.exit(1)
}

if (!survival) {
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
  console.log(
    `  ${unbalanced} unbalanced after (${newlyUnbalanced} new), ${skippedTotal} lines skipped`,
  )
  if (originals) {
    const diff = labelledActualCuts - labelledStoredCuts
    console.log(
      `  labelled: ${labelledMatches}/${messages} match mes, cut-count match ${labelledCutCountMatches}/${messages}, cuts ${labelledActualCuts} vs stored ${labelledStoredCuts} (diff ${diff >= 0 ? '+' : ''}${diff})`,
    )
  }
}
