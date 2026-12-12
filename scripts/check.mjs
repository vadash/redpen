import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const biomeBin = join(root, 'node_modules', '@biomejs', 'biome', 'bin', 'biome')
const tscBin = join(root, 'node_modules', 'typescript', 'bin', 'tsc')
const checkerBin = join(root, 'scripts', 'ts-slopcop', 'cli.mjs')
const args = process.argv.slice(2)

/**
 * @param {string} bin
 * @param {string[]} binArgs
 * @returns {number}
 */
function runNode(bin, binArgs) {
  const result = spawnSync(process.execPath, [bin, ...binArgs], { cwd: root, stdio: 'inherit' })
  return result.status ?? 1
}

/**
 * @returns {never}
 */
function fail(code) {
  process.exit(code)
}

const SUMMARY_SHOWN = 5

/**
 * Print the first few Biome diagnostics and write the rest to a temp file.
 * The full report scrolls away, and its last line names no file or rule.
 * @returns {void}
 */
function summarizeBiome() {
  const result = spawnSync(
    process.execPath,
    [biomeBin, 'ci', '--error-on-warnings', '--reporter=json', '.'],
    { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  )
  const out = result.stdout || ''
  const jsonStart = out.indexOf('{')
  const jsonEnd = out.lastIndexOf('}')
  const json = jsonStart >= 0 && jsonEnd > jsonStart ? out.slice(jsonStart, jsonEnd + 1) : ''
  /**
   * @type {{ diagnostics?: Array<{
   *   severity?: string,
   *   message?: string,
   *   category?: string,
   *   location?: { path?: string, start?: { line?: number, column?: number } },
   * }> }}
   */
  const file = join(tmpdir(), 'redpen-check-biome.log')
  let report = {}
  try {
    report = JSON.parse(json)
  } catch {
    writeFileSync(file, `${out}\n${result.stderr || ''}`.trim())
    console.error(`biome: JSON report unreadable; full output in ${file}`)
    return
  }
  const diagnostics = report.diagnostics ?? []
  if (diagnostics.length === 0) {
    writeFileSync(file, `${out}\n${result.stderr || ''}`.trim())
    console.error(`biome: no diagnostics in the JSON report; full output in ${file}`)
    return
  }
  const lines = diagnostics.map((d) => {
    const loc = d.location ?? {}
    const start = loc.start ?? {}
    const where = loc.path ? relative(root, loc.path).split('\\').join('/') : '?'
    return `${where}:${start.line ?? 0}:${start.column ?? 0} ${d.category ?? '?'} ${d.severity ?? '?'} ${d.message ?? ''}`
  })
  console.error(`biome: ${lines.length} diagnostic(s)`)
  for (const line of lines.slice(0, SUMMARY_SHOWN)) console.error(`  ${line}`)
  writeFileSync(file, `${lines.join('\n')}\n`)
  if (lines.length > SUMMARY_SHOWN) {
    console.error(`  ... ${lines.length - SUMMARY_SHOWN} more in ${file}`)
  }
}

if (runNode(biomeBin, ['ci', '--error-on-warnings', '.']) !== 0) {
  summarizeBiome()
  fail(1)
}
if (runNode(checkerBin, args) !== 0) fail(1)
if (runNode(tscBin, ['--noEmit']) !== 0) fail(1)
console.log('redpen: check passed')
