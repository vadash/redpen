/**
 * @typedef {{ file: string, line: number, column: number, level: string, id: string, message: string, offset: number }} Diagnostic
 * @typedef {{ configPath: string | undefined, all: boolean, errorOnWarnings: boolean, help: boolean, paths: string[] }} CliOptions
 */
import { globSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { extname, join, matchesGlob, relative, resolve, sep } from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { ConfigError, configForFile, loadConfig } from './config.mjs'
import { checkText } from './engine.mjs'

const SUPPORTED = new Set(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx'])
const CAP = 10
const USAGE = `Usage: ts-slopcop [options] [paths...]

Check code comments against the project config.

Options:
  --config <path>       read config from <path> instead of ./ts-slopcop.json
  --all                 print every violation, not the first 10 per rule per file
  --error-on-warnings   exit 1 when warnings are present
  --help                print this help and exit`

/** @param {unknown} err @returns {string} */
function messageOf(err) {
  return err instanceof Error ? err.message : String(err)
}

/** @param {unknown} err @returns {string} */
function stackOf(err) {
  return err instanceof Error ? (err.stack ?? String(err)) : String(err)
}

class UsageError extends Error {
  /** @param {string} message */
  constructor(message) {
    super(message)
    this.name = 'UsageError'
  }
}

/** @param {string} arg @returns {boolean} */
function isFlag(arg) {
  return arg.startsWith('-') && arg !== '-'
}

/** @param {string[]} argv @param {number} i @param {CliOptions} opts @returns {number} */
function parseFlag(argv, i, opts) {
  const arg = argv[i]
  if (arg === '--all') opts.all = true
  else if (arg === '--error-on-warnings') opts.errorOnWarnings = true
  else if (arg === '--help') opts.help = true
  else if (arg === '--config') {
    const value = argv[i + 1]
    if (value === undefined || value === '') throw new UsageError('--config needs a value')
    opts.configPath = value
    return i + 1
  } else if (arg.startsWith('--config=')) {
    const value = arg.slice('--config='.length)
    if (value === '') throw new UsageError('--config needs a value')
    opts.configPath = value
  } else throw new UsageError(`unknown flag: ${arg}`)
  return i
}

/** @param {string[]} argv @returns {CliOptions} */
function parseArgs(argv) {
  const opts = { configPath: undefined, all: false, errorOnWarnings: false, help: false, paths: [] }
  let flagsDone = false
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (!flagsDone && arg === '--') {
      flagsDone = true
      continue
    }
    if (flagsDone || !isFlag(arg)) {
      opts.paths.push(arg)
      continue
    }
    i = parseFlag(argv, i, opts)
  }
  return opts
}

/** @param {string} root @param {string} abs @returns {string} */
function toRel(root, abs) {
  return relative(root, abs).split(sep).join('/')
}

/** @param {string} rel @param {string[]} patterns @returns {boolean} */
function excludedBy(rel, patterns) {
  return patterns.some((pattern) => {
    try {
      return matchesGlob(rel, pattern)
    } catch {
      throw new ConfigError(`bad glob pattern "${pattern}"`)
    }
  })
}

/** @param {string} abs @param {string} root @param {string[]} excludes @returns {{ files: string[], error: string | undefined }} */
function collectDir(abs, root, excludes) {
  let entries
  try {
    entries = readdirSync(abs, { recursive: true, withFileTypes: true })
  } catch (err) {
    return { files: [], error: messageOf(err) }
  }
  const files = []
  for (const entry of entries) {
    if (!entry.isFile()) continue
    if (!SUPPORTED.has(extname(entry.name).toLowerCase())) continue
    const full = join(entry.parentPath, entry.name)
    if (excludedBy(toRel(root, full), excludes)) continue
    files.push(full)
  }
  return { files, error: undefined }
}

/** @param {string[]} paths @param {{ files: { includes: string[], excludes: string[] } }} config @param {string} root @param {string} cwd @returns {{ files: string[], dirErrors: Array<{ rel: string, message: string }> }} */
function selectFiles(paths, config, root, cwd) {
  if (paths.length === 0) {
    const found = globSync(config.files.includes, {
      cwd: root,
      exclude: [...config.files.excludes, '.git/**', 'node_modules/**'],
    })
    return { files: found.map((p) => resolve(root, p)), dirErrors: [] }
  }
  const files = []
  const dirErrors = []
  for (const given of paths) {
    const abs = resolve(cwd, given)
    let stat
    try {
      stat = statSync(abs)
    } catch {
      throw new UsageError(`path not found: ${given}`)
    }
    if (!stat.isDirectory()) {
      if (!SUPPORTED.has(extname(abs).toLowerCase())) {
        throw new UsageError(`unsupported file: ${given}`)
      }
      files.push(abs)
      continue
    }
    const collected = collectDir(abs, root, config.files.excludes)
    if (collected.error !== undefined) {
      dirErrors.push({ rel: toRel(root, abs), message: collected.error })
    }
    files.push(...collected.files)
  }
  return { files, dirErrors }
}

/** @param {unknown} err @returns {void} */
function reportInternal(err) {
  const logPath = join(tmpdir(), `ts-slopcop-${process.pid}.log`)
  try {
    writeFileSync(logPath, stackOf(err))
  } catch {
    console.error(stackOf(err))
    return
  }
  console.error(`  full log: ${logPath}`)
}

/** @param {string} rel @param {string} id @param {string} message @returns {Diagnostic} */
function fileDiagnostic(rel, id, message) {
  return { file: rel, line: 1, column: 1, level: 'error', id, message, offset: 0 }
}

/** @param {string} abs @param {string} rel @param {object} config @returns {Diagnostic[]} */
function diagnoseFile(abs, rel, config) {
  let text
  try {
    text = readFileSync(abs, 'utf8')
  } catch (err) {
    return [fileDiagnostic(rel, 'read', messageOf(err))]
  }
  try {
    return checkText(text, rel, configForFile(config, rel))
  } catch (err) {
    if (err instanceof ConfigError) throw err
    reportInternal(err)
    return [fileDiagnostic(rel, 'internal', messageOf(err))]
  }
}

/** @param {Diagnostic} v @returns {string} */
function formatDiagnostic(v) {
  return `${v.file}:${v.line}:${v.column} ${v.level} [${v.id}] ${v.message}`
}

/** @param {Diagnostic} a @param {Diagnostic} b @returns {number} */
function compareDiagnostics(a, b) {
  if (a.file !== b.file) return a.file < b.file ? -1 : 1
  if (a.offset !== b.offset) return a.offset - b.offset
  if (a.line !== b.line) return a.line - b.line
  if (a.column !== b.column) return a.column - b.column
  if (a.id !== b.id) return a.id < b.id ? -1 : 1
  return 0
}

/** @param {Diagnostic[]} diagnostics @param {boolean} showAll @returns {void} */
function printDiagnostics(diagnostics, showAll) {
  const totals = new Map()
  for (const v of diagnostics) {
    const key = `${v.file} ${v.id}`
    totals.set(key, (totals.get(key) ?? 0) + 1)
  }
  const printed = new Map()
  for (const v of diagnostics) {
    const key = `${v.file} ${v.id}`
    const count = (printed.get(key) ?? 0) + 1
    printed.set(key, count)
    if (count > CAP && !showAll) continue
    console.log(formatDiagnostic(v))
    const total = totals.get(key) ?? 0
    if (!showAll && count === CAP && total > CAP) {
      console.log(`  ... ${total - CAP} more [${v.id}] in ${v.file}; use --all`)
    }
  }
}

/** @param {string[]} argv @returns {number} */
function main(argv) {
  let opts
  try {
    opts = parseArgs(argv)
  } catch (err) {
    console.error(`ts-slopcop: ${messageOf(err)}`)
    return 2
  }
  if (opts.help) {
    console.log(USAGE)
    return 0
  }
  const cwd = process.cwd()
  let loaded
  try {
    loaded = loadConfig({ cwd, configPath: opts.configPath })
  } catch (err) {
    console.error(`ts-slopcop: ${messageOf(err)}`)
    return 2
  }
  const { config, root } = loaded
  let selected
  try {
    selected = selectFiles(opts.paths, config, root, cwd)
  } catch (err) {
    console.error(`ts-slopcop: ${messageOf(err)}`)
    return 2
  }
  const files = [...new Set(selected.files)].sort()
  const diagnostics = selected.dirErrors.map((failed) =>
    fileDiagnostic(failed.rel, 'read', failed.message),
  )
  if (files.length === 0 && diagnostics.length === 0) {
    console.error('ts-slopcop: no files matched')
    return 2
  }
  for (const abs of files) {
    try {
      diagnostics.push(...diagnoseFile(abs, toRel(root, abs), config))
    } catch (err) {
      diagnostics.sort(compareDiagnostics)
      printDiagnostics(diagnostics, opts.all)
      console.error(`ts-slopcop: ${messageOf(err)}`)
      return 2
    }
  }
  diagnostics.sort(compareDiagnostics)
  printDiagnostics(diagnostics, opts.all)
  const errors = diagnostics.filter((v) => v.level === 'error').length
  const warnings = diagnostics.filter((v) => v.level === 'warn').length
  if (diagnostics.length === 0) {
    console.log(`ts-slopcop: passed (${files.length} files)`)
    return 0
  }
  const summary = `ts-slopcop: ${errors} error(s), ${warnings} warning(s) in ${files.length} file(s)`
  if (errors > 0) {
    console.error(summary)
    return 1
  }
  if (opts.errorOnWarnings && warnings > 0) {
    console.error(`${summary} (warnings treated as errors)`)
    return 1
  }
  console.error(summary)
  return 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  process.exitCode = main(process.argv.slice(2))
}

export { main }
