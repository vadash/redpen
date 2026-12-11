import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const biomeBin = join(root, 'node_modules', '@biomejs', 'biome', 'bin', 'biome')
const tscBin = join(root, 'node_modules', 'typescript', 'bin', 'tsc')
const EXTENSIONS = ['.js', '.mjs', '.ts', '.json', '.css']

function git(args) {
  return spawnSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  })
}

function gitFiles(args) {
  const result = git(args)
  if (result.error || result.status !== 0 || typeof result.stdout !== 'string') {
    return null
  }
  return result.stdout.split('\0').filter(Boolean)
}

function runNode(bin, args) {
  const result = spawnSync(process.execPath, [bin, ...args], { cwd: root, stdio: 'inherit' })
  return result.status ?? 1
}

/** @returns {never} */
function fail(message) {
  console.error(message)
  process.exit(1)
}

const top = git(['rev-parse', '--show-toplevel'])
if (top.error || top.status !== 0) {
  fail('redpen: not a git checkout; aborting commit')
}

const staged = gitFiles(['diff', '--cached', '--name-only', '--diff-filter=ACMR', '-z'])
const unstaged = gitFiles(['diff', '--name-only', '-z'])
if (!(staged && unstaged)) {
  fail('redpen: git plumbing failed; aborting commit')
}

const partial = staged.filter((file) => unstaged.includes(file))
if (partial.length > 0) {
  console.error('redpen: partially staged files; stage or stash the unstaged changes first:')
  for (const file of partial) {
    console.error(`  ${file}`)
  }
  process.exit(1)
}

if (!(existsSync(biomeBin) && existsSync(tscBin))) {
  fail('redpen: node_modules binaries missing; run npm install')
}

const fixable = staged.filter(
  (file) =>
    // `3rdparty/` and `biome-hard/` are ignored by the main Biome config
    // (biome.json); passing only ignored paths makes `biome check` fail
    // with "No files were processed". `biome-hard/` gets its own pass below.
    !file.startsWith('3rdparty/') &&
    !file.startsWith('biome-hard/') &&
    file !== 'test/reference.json' &&
    EXTENSIONS.some((ext) => file.endsWith(ext)),
)
if (fixable.length > 0) {
  const status = runNode(biomeBin, ['check', '--write', ...fixable])
  const added = git(['add', '--', ...fixable])
  if (added.error || added.status !== 0) {
    fail('redpen: failed to stage autofixes')
  }
  if (status !== 0) {
    process.exit(1)
  }
}

if (runNode(biomeBin, ['ci', '.']) !== 0) {
  process.exit(1)
}
if (
  runNode(biomeBin, [
    'ci',
    '--config-path=biome-hard',
    '--diagnostic-level=error',
    'src',
    'index.js',
  ]) !== 0
) {
  process.exit(1)
}
if (runNode(tscBin, ['--noEmit']) !== 0) {
  process.exit(1)
}

console.log('redpen: check passed')
