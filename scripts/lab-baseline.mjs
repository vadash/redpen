// Real-RP + paraphrase baseline recorder and before/after comparator.

import { execFileSync } from 'node:child_process'
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import process from 'node:process'
import { buildDebugExport, exportableCutCounts } from '../src/app/debug-export.js'
import { recordOf, replyContext } from '../src/app/history.js'
import { scanMarkup } from '../src/core/markup-scan.js'
import { HAS_WORD, blankRanges } from '../src/core/text.js'
import { DEFAULTS, redpen } from '../src/cut/cut.js'
import { loadScorer } from '../src/cut/model.js'
import { PACKS, regexOf } from '../src/lists/lists.js'
import { formatMarkdownReport, runParaphraseEval } from './lab-paraphrase.js'

const USAGE =
  'Usage: node scripts/lab-baseline.mjs [chat.jsonl|dir ...] [--out=tmp/baseline-before.json] [--debug-out=path] [--compare=prior.json] [--scorch-opaque] [--clean-trackers] [--threshold=N] [--max-frac=N] [--fallback=N]'
const LINE_SPLIT = /\r?\n/u

/**
 * Collect `.jsonl` files from a file or directory argument.
 * @param {string} input
 * @returns {Promise<string[]>}
 */
async function filesOf(input) {
  const info = await stat(input)
  if (!info.isDirectory()) return [input]
  const names = (await readdir(input)).filter((name) => name.endsWith('.jsonl')).sort()
  return names.map((name) => join(input, name))
}

/**
 * Count open and close markup tags to verify tag safety.
 * @param {string} text
 * @returns {{ open: number, close: number, balanced: boolean, markupRanges: [number, number][] }}
 */
function tagState(text) {
  const { tags, strayCloses, markupRanges } = scanMarkup(text)
  const open = tags.filter((tag) => !tag.selfClosing).length
  const close = tags.filter((tag) => !tag.selfClosing && tag.closeEnd !== null).length + strayCloses
  return { open, close, balanced: open === close, markupRanges }
}

/**
 * Parse a `.jsonl` chat export and normalize legacy `extra.redpen_original` onto `mes` so every assistant reply and prior replays from raw uncut text.
 * @param {string} source
 */
function parseRawChat(source) {
  /** @type {import('../src/core/types.js').ChatMessage[]} */
  const parsed = []
  /** @type {string[]} */
  const texts = []
  /** @type {number[]} */
  const targets = []
  let skipped = 0

  for (const line of source.split(LINE_SPLIT)) {
    if (!line.trim()) continue
    /** @type {import('../src/core/types.js').ChatMessage} */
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
    const legacyOriginal =
      typeof message.extra?.redpen_original === 'string' ? message.extra.redpen_original : null
    const rawOriginal = recordOf(message)?.original ?? legacyOriginal ?? message.mes
    const normalized =
      legacyOriginal !== null && !recordOf(message) ? { ...message, mes: legacyOriginal } : message
    const parsedIndex = parsed.length
    parsed.push(normalized)
    if (parsedIndex === 0 || message.is_user || message.is_system || !rawOriginal.trim()) {
      skipped++
      continue
    }
    texts.push(rawOriginal)
    targets.push(parsedIndex)
  }

  return { parsed, texts, targets, skipped }
}

/**
 * Compute percentile from sorted numbers.
 * @param {number[]} sorted
 * @param {number} p
 * @returns {number}
 */
function percentile(sorted, p) {
  if (sorted.length === 0) return 0
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))
  return Math.round(sorted[idx] * 100) / 100
}

/**
 * Count list source lines and pattern entries for before/after deadweight tracking.
 */
async function collectListStats() {
  const dir = 'src/lists'
  const entries = (await readdir(dir)).filter((name) => name.endsWith('.js')).sort()
  let totalLines = 0
  /** @type {Record<string, number>} */
  const fileLines = {}
  for (const name of entries) {
    const content = await readFile(join(dir, name), 'utf8')
    const count = content.split(LINE_SPLIT).length
    fileLines[name] = count
    totalLines += count
  }
  let totalEntries = 0
  let totalRegexEntries = 0
  /** @type {Record<string, { entries: number, regexes: number }>} */
  const packs = {}
  for (const pack of PACKS) {
    const all = [...pack.first, ...pack.repeat]
    const regexes = all.filter((entry) => regexOf(entry)).length
    packs[pack.key] = { entries: all.length, regexes }
    totalEntries += all.length
    totalRegexEntries += regexes
  }
  return { totalLines, totalEntries, totalRegexEntries, fileLines, packs }
}

/**
 * Capture current git commit metadata without failing outside git.
 */
function gitMeta() {
  try {
    const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      encoding: 'utf8',
    }).trim()
    const branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      encoding: 'utf8',
    }).trim()
    const status = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim()
    return { commit, branch, dirty: status.length > 0 }
  } catch {
    return { commit: 'unknown', branch: 'unknown', dirty: false }
  }
}

/**
 * Tally per-cut kinds, verdicts, guards, and pack hits into replay state.
 * @param {import('../src/core/types.js').Cut[]} cuts
 * @param {{ totalCuts: number, whole: number, partial: number, byKind: Map<string, number>, byPack: Map<string, number>, byGuard: Map<string, number> }} state
 * @returns {number} scorch cut count in this reply
 */
function tallyCuts(cuts, state) {
  let msgScorch = 0
  for (const cut of cuts) {
    state.totalCuts++
    state.byKind.set(cut.kind, (state.byKind.get(cut.kind) ?? 0) + 1)
    if (cut.kind === 'scorch') msgScorch++
    if (cut.kind === 'sentence' || cut.why?.verdict === 'whole') state.whole++
    else state.partial++
    for (const guard of cut.why?.guards ?? []) {
      state.byGuard.set(guard, (state.byGuard.get(guard) ?? 0) + 1)
    }
    for (const hit of cut.why?.hits ?? []) {
      const pack = hit.pack ?? 'custom'
      state.byPack.set(pack, (state.byPack.get(pack) ?? 0) + 1)
    }
  }
  return msgScorch
}

/**
 * Replay one `.jsonl` chat file and append reply metrics into shared replay state.
 * @param {string} filePath
 * @param {import('../src/core/types.js').Score} score
 * @param {import('../src/core/types.js').Settings} settings
 * @param {string | null} debugOut
 * @param {any} state
 */
async function replayChatFile(filePath, score, settings, debugOut, state) {
  state.files++
  state.fileNames.push(basename(filePath))
  const { parsed, texts, targets, skipped } = parseRawChat(await readFile(filePath, 'utf8'))
  state.skippedTotal += skipped
  for (const [index, text] of texts.entries()) {
    state.messages++
    const before = tagState(text)
    const { options, priors } = replyContext(parsed, targets[index] ?? 0, settings)
    const started = performance.now()
    const { text: after, cuts, spans, failed } = await redpen(text, score, options, priors)
    const elapsed = performance.now() - started
    state.latencies.push(elapsed)
    if (failed) throw new Error(`Scoring failed on ${filePath} message #${index + 1}`)

    const afterState = tagState(after)
    const msgCutChars = Math.max(0, text.length - after.length)
    state.totalChars += text.length
    state.cutChars += msgCutChars
    if (after !== text) state.changed++
    if (!afterState.balanced) state.unbalanced++
    if (before.balanced && !afterState.balanced) state.newlyUnbalanced++
    if (!HAS_WORD.test(blankRanges(after, afterState.markupRanges))) state.emptyReplies++

    const msgScorch = tallyCuts(cuts, state)
    state.perMessage.push({
      index: state.messages - 1,
      origChars: text.length,
      cutChars: msgCutChars,
      cuts: cuts.length,
      modelCuts: cuts.length - msgScorch,
      scorchCuts: msgScorch,
      latencyMs: Math.round(elapsed * 100) / 100,
    })
    if (debugOut) {
      state.debugItems.push({
        messageIndex: state.messages - 1,
        swipeIndex: 0,
        priorText: text,
        record: { original: text, result: after, cuts, spans },
      })
    }
  }
}

/**
 * Replay real RP `.jsonl` exports and collect anonymized aggregate metrics.
 * @param {string[]} inputPaths
 * @param {import('../src/core/types.js').Score} score
 * @param {import('../src/core/types.js').Settings} settings
 * @param {string | null} debugOut
 */
async function runRealChatReplay(inputPaths, score, settings, debugOut) {
  const state = {
    files: 0,
    fileNames: /** @type {string[]} */ ([]),
    messages: 0,
    changed: 0,
    totalCuts: 0,
    whole: 0,
    partial: 0,
    totalChars: 0,
    cutChars: 0,
    unbalanced: 0,
    newlyUnbalanced: 0,
    emptyReplies: 0,
    skippedTotal: 0,
    byKind: /** @type {Map<string, number>} */ (new Map()),
    byPack: /** @type {Map<string, number>} */ (new Map()),
    byGuard: /** @type {Map<string, number>} */ (new Map()),
    latencies: /** @type {number[]} */ ([]),
    debugItems: /** @type {any[]} */ ([]),
    perMessage: /** @type {any[]} */ ([]),
  }

  for (const input of inputPaths) {
    for (const filePath of await filesOf(input)) {
      await replayChatFile(filePath, score, settings, debugOut, state)
    }
  }

  if (debugOut) {
    await mkdir(dirname(debugOut), { recursive: true })
    const out = buildDebugExport({ items: state.debugItems, settings, messages: state.messages })
    await writeFile(debugOut, out, 'utf8')
    const totals = exportableCutCounts(state.debugItems)
    console.log(`debug export: ${debugOut} (${totals.cuts} cuts in ${totals.cutMessages} messages)`)
  }

  const sortedLatencies = [...state.latencies].sort((a, b) => a - b)
  const totalLatency = state.latencies.reduce((sum, ms) => sum + ms, 0)
  const scorchCuts = state.byKind.get('scorch') ?? 0

  return {
    files: state.files,
    fileNames: state.fileNames,
    messages: state.messages,
    changed: state.changed,
    cutRate: state.messages > 0 ? Math.round((state.changed / state.messages) * 10000) / 100 : 0,
    totalCuts: state.totalCuts,
    modelCuts: state.totalCuts - scorchCuts,
    scorchCuts,
    whole: state.whole,
    partial: state.partial,
    totalChars: state.totalChars,
    cutChars: state.cutChars,
    cutCharFraction:
      state.totalChars > 0 ? Math.round((state.cutChars / state.totalChars) * 10000) / 100 : 0,
    unbalanced: state.unbalanced,
    newlyUnbalanced: state.newlyUnbalanced,
    emptyReplies: state.emptyReplies,
    skippedLines: state.skippedTotal,
    byKind: Object.fromEntries([...state.byKind.entries()].sort((a, b) => b[1] - a[1])),
    byPack: Object.fromEntries([...state.byPack.entries()].sort((a, b) => b[1] - a[1])),
    byGuard: Object.fromEntries([...state.byGuard.entries()].sort((a, b) => b[1] - a[1])),
    latencyMs: {
      p50: percentile(sortedLatencies, 0.5),
      p95: percentile(sortedLatencies, 0.95),
      mean:
        state.latencies.length > 0
          ? Math.round((totalLatency / state.latencies.length) * 100) / 100
          : 0,
      total: Math.round(totalLatency),
    },
    perMessage: state.perMessage,
  }
}

/**
 * Format signed numeric delta for comparison tables.
 * @param {number} before
 * @param {number} after
 * @param {string} [suffix]
 * @returns {string}
 */
function fmtDelta(before, after, suffix = '') {
  const diff = Math.round((after - before) * 100) / 100
  const sign = diff > 0 ? '+' : ''
  return `${before}${suffix} -> ${after}${suffix} (${sign}${diff}${suffix})`
}

/**
 * Render a Markdown comparison between a prior baseline JSON and the current snapshot.
 * @param {Record<string, any>} prior
 * @param {Record<string, any>} current
 */
function formatComparison(prior, current) {
  const ps = prior.paraphrase.summary
  const cs = current.paraphrase.summary
  const lines = [
    '',
    '## Delta vs Baseline',
    '',
    '| Metric | Baseline -> Current (Delta) |',
    '| --- | ---: |',
    `| Base Recall | ${fmtDelta(ps.baseRecall.rate, cs.baseRecall.rate, '%')} |`,
    `| Paraphrase Recall | ${fmtDelta(ps.paraphraseRecall.rate, cs.paraphraseRecall.rate, '%')} |`,
    `| Dialogue Recall (All) | ${fmtDelta(ps.dialogueRecall.rate, cs.dialogueRecall.rate, '%')} |`,
    `| Clean FP Rate (Cases) | ${fmtDelta(ps.cleanFpRate.rate, cs.cleanFpRate.rate, '%')} |`,
    `| Tag Safety Violations | ${fmtDelta(ps.tagSafetyViolations, cs.tagSafetyViolations)} |`,
    `| Empty-Reply Count | ${fmtDelta(ps.emptyReplyCount, cs.emptyReplyCount)} |`,
    `| List Source Lines | ${fmtDelta(prior.listStats.totalLines, current.listStats.totalLines)} |`,
    `| List Regex Entries | ${fmtDelta(prior.listStats.totalRegexEntries, current.listStats.totalRegexEntries)} |`,
  ]
  if (prior.realChat && current.realChat) {
    lines.push(
      `| Real RP Total Cuts | ${fmtDelta(prior.realChat.totalCuts, current.realChat.totalCuts)} |`,
      `| Real RP Cut Char % | ${fmtDelta(prior.realChat.cutCharFraction, current.realChat.cutCharFraction, '%')} |`,
      `| Real RP Latency p50 | ${fmtDelta(prior.realChat.latencyMs.p50, current.realChat.latencyMs.p50, 'ms')} |`,
      `| Real RP Latency p95 | ${fmtDelta(prior.realChat.latencyMs.p95, current.realChat.latencyMs.p95, 'ms')} |`,
      `| Real RP New Unbalanced | ${fmtDelta(prior.realChat.newlyUnbalanced, current.realChat.newlyUnbalanced)} |`,
    )
  }
  return lines.join('\n')
}

/**
 * Parse CLI arguments into settings and file paths.
 * @param {string[]} argv
 */
function parseArgs(argv) {
  const flags = argv.filter((arg) => arg.startsWith('--'))
  const inputs = argv.filter((arg) => !arg.startsWith('--'))
  const flagValue = (prefix) => {
    const hit = flags.find((flag) => flag.startsWith(prefix))
    return hit ? hit.slice(prefix.length) : null
  }
  const threshold = flagValue('--threshold=')
  const maxFrac = flagValue('--max-frac=')
  const fallback = flagValue('--fallback=')
  const outPath = flagValue('--out=') ?? 'tmp/baseline-before.json'
  const debugOut = flagValue('--debug-out=')
  const comparePath = flagValue('--compare=')
  const allowed = new Set(['--scorch-opaque', '--clean-trackers', '--erotica'])
  const unknown = flags.find(
    (flag) =>
      !allowed.has(flag) &&
      !flag.startsWith('--threshold=') &&
      !flag.startsWith('--max-frac=') &&
      !flag.startsWith('--fallback=') &&
      !flag.startsWith('--out=') &&
      !flag.startsWith('--debug-out=') &&
      !flag.startsWith('--compare='),
  )
  if (unknown) {
    console.error(`Unknown flag: ${unknown}\n${USAGE}`)
    process.exit(1)
  }
  const settings = {
    ...DEFAULTS,
    ...(threshold ? { threshold: Number(threshold) } : {}),
    ...(maxFrac ? { maxCutFraction: Number(maxFrac) } : {}),
    ...(fallback ? { scorchFallback: Number(fallback) } : {}),
    ...(flags.includes('--scorch-opaque') ? { scorchOpaque: true } : {}),
    ...(flags.includes('--clean-trackers') ? { cleanTrackers: true } : {}),
    ...(flags.includes('--erotica') ? { packErotica: true } : {}),
  }
  return { inputs, settings, outPath, debugOut, comparePath }
}

/**
 * Run paraphrase evaluation plus optional real-chat replay and persist JSON baseline.
 */
async function main() {
  const { inputs, settings, outPath, debugOut, comparePath } = parseArgs(process.argv.slice(2))
  const score = await loadScorer(await import('@huggingface/transformers'))
  const paraphrase = await runParaphraseEval(score, settings)
  const realChat =
    inputs.length > 0 ? await runRealChatReplay(inputs, score, settings, debugOut) : null
  const listStats = await collectListStats()

  const snapshot = {
    generatedAt: new Date().toISOString(),
    git: gitMeta(),
    settings,
    listStats,
    paraphrase,
    realChat,
  }

  await mkdir(dirname(outPath), { recursive: true })
  await writeFile(outPath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8')

  console.log(formatMarkdownReport(paraphrase))
  if (realChat) {
    console.log('\n## Real RP Baseline Summary\n')
    console.log('| Metric | Value |')
    console.log('| --- | ---: |')
    console.log(`| Files / Messages | ${realChat.files} / ${realChat.messages} |`)
    console.log(
      `| Changed Replies | ${realChat.changed}/${realChat.messages} (${realChat.cutRate}%) |`,
    )
    console.log(
      `| Total Cuts (Model / Scorch) | ${realChat.totalCuts} (${realChat.modelCuts} / ${realChat.scorchCuts}) |`,
    )
    console.log(
      `| Cut Char Fraction | ${realChat.cutChars}/${realChat.totalChars} (${realChat.cutCharFraction}%) |`,
    )
    console.log(
      `| Unbalanced / Newly Unbalanced | ${realChat.unbalanced} / ${realChat.newlyUnbalanced} |`,
    )
    console.log(`| Empty Replies | ${realChat.emptyReplies} |`)
    console.log(
      `| Latency (p50 / p95 / mean) | ${realChat.latencyMs.p50}ms / ${realChat.latencyMs.p95}ms / ${realChat.latencyMs.mean}ms |`,
    )
  }
  console.log(
    `\nList source stats: ${listStats.totalLines} lines, ${listStats.totalEntries} entries (${listStats.totalRegexEntries} regexes)`,
  )
  console.log(`Baseline written to: ${outPath}`)

  if (comparePath) {
    const prior = JSON.parse(await readFile(comparePath, 'utf8'))
    console.log(formatComparison(prior, snapshot))
  }
}

main().catch((error) => {
  console.error('Baseline failed:', error)
  process.exit(1)
})
