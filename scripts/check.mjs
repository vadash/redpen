import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const biomeBin = join(root, 'node_modules', '@biomejs', 'biome', 'bin', 'biome')
const tscBin = join(root, 'node_modules', 'typescript', 'bin', 'tsc')
const checkerBin = join(root, 'scripts', 'check-comments.mjs')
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

if (runNode(biomeBin, ['ci', '--error-on-warnings', '.']) !== 0) fail(1)
if (runNode(checkerBin, args) !== 0) fail(1)
if (runNode(tscBin, ['--noEmit']) !== 0) fail(1)
console.log('redpen: check passed')
