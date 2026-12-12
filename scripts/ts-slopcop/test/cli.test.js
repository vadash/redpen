import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import process from 'node:process'

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', 'cli.mjs')
const PLACEMENT_MESSAGE =
  'prose comment not allowed here; move it to a file header or a function header'
const PARSE_LINE_RE = /^bad\.js:2:10 error \[parse\] unparseable file: /u
const MISSING_CONFIG_RE = /^ts-slopcop: cannot read config at /u
const INVALID_CONFIG_RE = /^ts-slopcop: invalid JSON in config at /u
const USAGE_RE = /^Usage: ts-slopcop \[options\] \[paths\.\.\.\]/u
const CONFIG_FLAG_RE = /--config <path>/u
const ALL_FLAG_RE = /--all/u
const STRICT_FLAG_RE = /--error-on-warnings/u
const READ_LINE_RE = /^data:1:1 error \[read\] /u

const makeDir = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'slopcop-cli-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

const write = (dir, name, text) => {
  const file = join(dir, name)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text)
  return file
}

const writeConfig = (dir, obj, name = 'ts-slopcop.json') => write(dir, name, JSON.stringify(obj))

const run = (dir, args) =>
  spawnSync(process.execPath, [CLI, ...args], { cwd: dir, encoding: 'utf8' })

const stdoutLines = (result) => result.stdout.split('\n').filter((line) => line !== '')

const strayNote = 'const x = 1\n// a stray note\nconst y = 2\n'

test('clean tree prints the pass line and exits 0', (t) => {
  const dir = makeDir(t)
  writeConfig(dir, { files: { includes: ['**/*.js'] } })
  write(dir, 'src/a.js', 'const x = 1\n')
  const result = run(dir, [])
  assert.equal(result.status, 0)
  assert.equal(result.stdout, 'ts-slopcop: passed (1 files)\n')
  assert.equal(result.stderr, '')
})

test('placement error prints the exact diagnostic line and exits 1', (t) => {
  const dir = makeDir(t)
  writeConfig(dir, { files: { includes: ['**/*.js'] } })
  const head = Array.from({ length: 11 }, (_, i) => `const v${i} = ${i}`).join('\n')
  write(dir, 'src/foo.js', `${head}\n    // a stray note\nconst tail = 1\n`)
  const result = run(dir, [])
  assert.equal(result.status, 1)
  assert.deepEqual(stdoutLines(result), [`src/foo.js:12:5 error [placement] ${PLACEMENT_MESSAGE}`])
  assert.equal(result.stderr, 'ts-slopcop: 1 error(s), 0 warning(s) in 1 file(s)\n')
})

test('warnings alone exit 0 and --error-on-warnings exits 1', (t) => {
  const dir = makeDir(t)
  writeConfig(dir, {
    files: { includes: ['**/*.js'] },
    rules: { placement: 'warn' },
  })
  write(dir, 'src/a.js', strayNote)
  const plain = run(dir, [])
  assert.equal(plain.status, 0)
  assert.deepEqual(stdoutLines(plain), [`src/a.js:2:1 warn [placement] ${PLACEMENT_MESSAGE}`])
  assert.equal(plain.stderr, 'ts-slopcop: 0 error(s), 1 warning(s) in 1 file(s)\n')
  const strict = run(dir, ['--error-on-warnings'])
  assert.equal(strict.status, 1)
  assert.deepEqual(stdoutLines(strict), stdoutLines(plain))
  assert.equal(
    strict.stderr,
    'ts-slopcop: 0 error(s), 1 warning(s) in 1 file(s) (warnings treated as errors)\n',
  )
})

const twelveNotes = () => {
  const dirLines = []
  for (let i = 0; i < 12; i++) dirLines.push(`const v${i} = ${i} // note ${i}`)
  return `${dirLines.join('\n')}\n`
}

test('default output caps at 10 per rule per file and names --all', (t) => {
  const dir = makeDir(t)
  writeConfig(dir, { files: { includes: ['**/*.js'] } })
  write(dir, 'src/a.js', twelveNotes())
  const result = run(dir, [])
  assert.equal(result.status, 1)
  const printed = stdoutLines(result)
  assert.equal(printed.length, 11)
  assert.equal(printed[10], '  ... 2 more [placement] in src/a.js; use --all')
  assert.equal(
    printed.every((line, i) => i === 10 || line.includes('[placement]')),
    true,
  )
  assert.equal(result.stderr, 'ts-slopcop: 12 error(s), 0 warning(s) in 1 file(s)\n')
})

test('--all prints every violation with no truncation line', (t) => {
  const dir = makeDir(t)
  writeConfig(dir, { files: { includes: ['**/*.js'] } })
  write(dir, 'src/a.js', twelveNotes())
  const result = run(dir, ['--all'])
  assert.equal(result.status, 1)
  const printed = stdoutLines(result)
  assert.equal(printed.length, 12)
  assert.equal(
    printed.every((line) => !line.includes('more [placement]')),
    true,
  )
  assert.equal(result.stderr, 'ts-slopcop: 12 error(s), 0 warning(s) in 1 file(s)\n')
})

test('parse error is one line and later files still run', (t) => {
  const dir = makeDir(t)
  writeConfig(dir, {
    files: { includes: ['**/*.js'] },
    rules: { placement: 'warn' },
  })
  write(dir, 'bad.js', 'const x = 1\nfunction (\n')
  write(dir, 'good.js', strayNote)
  const result = run(dir, [])
  assert.equal(result.status, 1)
  const printed = stdoutLines(result)
  assert.equal(printed.length, 2)
  assert.match(printed[0], PARSE_LINE_RE)
  assert.equal(printed[1], `good.js:2:1 warn [placement] ${PLACEMENT_MESSAGE}`)
  assert.equal(result.stderr, 'ts-slopcop: 1 error(s), 1 warning(s) in 2 file(s)\n')
})

test('missing config exits 2', (t) => {
  const dir = makeDir(t)
  const result = run(dir, [])
  assert.equal(result.status, 2)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, MISSING_CONFIG_RE)
})

test('invalid config exits 2', (t) => {
  const dir = makeDir(t)
  write(dir, 'ts-slopcop.json', '{oops\n')
  const result = run(dir, [])
  assert.equal(result.status, 2)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, INVALID_CONFIG_RE)
})

test('zero matched files exits 2', (t) => {
  const dir = makeDir(t)
  writeConfig(dir, { files: { includes: ['nothing/**/*.js'] } })
  write(dir, 'src/a.js', 'const x = 1\n')
  const result = run(dir, [])
  assert.equal(result.status, 2)
  assert.equal(result.stdout, '')
  assert.equal(result.stderr, 'ts-slopcop: no files matched\n')
})

test('explicit empty directory exits 2 with no files matched', (t) => {
  const dir = makeDir(t)
  writeConfig(dir, { files: { includes: ['**/*.js'] } })
  mkdirSync(join(dir, 'empty'))
  const result = run(dir, ['empty'])
  assert.equal(result.status, 2)
  assert.equal(result.stdout, '')
  assert.equal(result.stderr, 'ts-slopcop: no files matched\n')
})

test('missing explicit path exits 2', (t) => {
  const dir = makeDir(t)
  writeConfig(dir, { files: { includes: ['**/*.js'] } })
  const result = run(dir, ['nope.js'])
  assert.equal(result.status, 2)
  assert.equal(result.stdout, '')
  assert.equal(result.stderr, 'ts-slopcop: path not found: nope.js\n')
})

test('unsupported explicit file exits 2', (t) => {
  const dir = makeDir(t)
  writeConfig(dir, { files: { includes: ['**/*.js'] } })
  write(dir, 'note.txt', 'hello\n')
  const result = run(dir, ['note.txt'])
  assert.equal(result.status, 2)
  assert.equal(result.stdout, '')
  assert.equal(result.stderr, 'ts-slopcop: unsupported file: note.txt\n')
})

test('unknown flag exits 2', (t) => {
  const dir = makeDir(t)
  writeConfig(dir, { files: { includes: ['**/*.js'] } })
  const result = run(dir, ['--bogus'])
  assert.equal(result.status, 2)
  assert.equal(result.stdout, '')
  assert.equal(result.stderr, 'ts-slopcop: unknown flag: --bogus\n')
})

test('--help exits 0 without a config', (t) => {
  const dir = makeDir(t)
  const result = run(dir, ['--help'])
  assert.equal(result.status, 0)
  assert.equal(result.stderr, '')
  assert.match(result.stdout, USAGE_RE)
  assert.match(result.stdout, CONFIG_FLAG_RE)
  assert.match(result.stdout, ALL_FLAG_RE)
  assert.match(result.stdout, STRICT_FLAG_RE)
})

test('explicit file outside includes is still checked', (t) => {
  const dir = makeDir(t)
  writeConfig(dir, { files: { includes: ['src/**/*.js'] } })
  write(dir, 'other/out.js', strayNote)
  const relative = run(dir, ['other/out.js'])
  assert.equal(relative.status, 1)
  assert.deepEqual(stdoutLines(relative), [
    `other/out.js:2:1 error [placement] ${PLACEMENT_MESSAGE}`,
  ])
  const absolute = run(dir, [join(dir, 'other', 'out.js')])
  assert.equal(absolute.status, 1)
  assert.deepEqual(stdoutLines(absolute), stdoutLines(relative))
})

test('explicit directory applies config excludes', (t) => {
  const dir = makeDir(t)
  writeConfig(dir, { files: { includes: ['**/*.js'], excludes: ['skip/**'] } })
  write(dir, 'keep/a.js', strayNote)
  write(dir, 'skip/b.js', strayNote)
  const result = run(dir, ['.'])
  assert.equal(result.status, 1)
  assert.deepEqual(stdoutLines(result), [`keep/a.js:2:1 error [placement] ${PLACEMENT_MESSAGE}`])
  assert.equal(result.stderr, 'ts-slopcop: 1 error(s), 0 warning(s) in 1 file(s)\n')
})

test('explicit file applies config excludes and stays outside includes', (t) => {
  const dir = makeDir(t)
  writeConfig(dir, { files: { includes: ['src/**/*.js'], excludes: ['skip.js'] } })
  write(dir, 'skip.js', strayNote)
  write(dir, 'other/out.js', strayNote)
  const result = run(dir, ['skip.js', 'other/out.js'])
  assert.equal(result.status, 1)
  assert.deepEqual(stdoutLines(result), [`other/out.js:2:1 error [placement] ${PLACEMENT_MESSAGE}`])
  assert.equal(result.stderr, 'ts-slopcop: 1 error(s), 0 warning(s) in 1 file(s)\n')
})

test('all explicit files excluded exits 2 with no files matched', (t) => {
  const dir = makeDir(t)
  writeConfig(dir, { files: { includes: ['src/**/*.js'], excludes: ['skip.js'] } })
  write(dir, 'skip.js', strayNote)
  const result = run(dir, ['skip.js'])
  assert.equal(result.status, 2)
  assert.deepEqual(stdoutLines(result), [])
  assert.equal(result.stderr, 'ts-slopcop: no files matched\n')
})

test('--config accepts a relative path and paths stay root-relative', (t) => {
  const dir = makeDir(t)
  writeConfig(dir, { files: { includes: ['src/**/*.js'] } }, 'cfg/slop.json')
  write(dir, 'cfg/src/a.js', strayNote)
  const expected = [`src/a.js:2:1 error [placement] ${PLACEMENT_MESSAGE}`]
  const spaced = run(dir, ['--config', 'cfg/slop.json'])
  assert.equal(spaced.status, 1)
  assert.deepEqual(stdoutLines(spaced), expected)
  const joined = run(dir, ['--config=cfg/slop.json'])
  assert.equal(joined.status, 1)
  assert.deepEqual(stdoutLines(joined), expected)
})

test('no args checks includes and skips the rest', (t) => {
  const dir = makeDir(t)
  writeConfig(dir, { files: { includes: ['in/**/*.js'] } })
  write(dir, 'in/a.js', strayNote)
  write(dir, 'out.js', strayNote)
  const result = run(dir, [])
  assert.equal(result.status, 1)
  assert.deepEqual(stdoutLines(result), [`in/a.js:2:1 error [placement] ${PLACEMENT_MESSAGE}`])
  assert.equal(result.stderr, 'ts-slopcop: 1 error(s), 0 warning(s) in 1 file(s)\n')
})

test('unreadable selection reports a read diagnostic and exits 1', (t) => {
  const dir = makeDir(t)
  writeConfig(dir, { files: { includes: ['data'] } })
  write(dir, 'data/notes.txt', 'hello\n')
  const result = run(dir, [])
  assert.equal(result.status, 1)
  assert.equal(stdoutLines(result).length, 1)
  assert.match(stdoutLines(result)[0], READ_LINE_RE)
  assert.equal(result.stderr, 'ts-slopcop: 1 error(s), 0 warning(s) in 1 file(s)\n')
})

test('--config without a value exits 2', (t) => {
  const dir = makeDir(t)
  writeConfig(dir, { files: { includes: ['**/*.js'] } })
  const result = run(dir, ['--config'])
  assert.equal(result.status, 2)
  assert.equal(result.stdout, '')
  assert.equal(result.stderr, 'ts-slopcop: --config needs a value\n')
})

test('-- ends flag parsing so dash paths work', (t) => {
  const dir = makeDir(t)
  writeConfig(dir, { files: { includes: ['**/*.js'] } })
  write(dir, '-odd.js', strayNote)
  const flagged = run(dir, ['-odd.js'])
  assert.equal(flagged.status, 2)
  const dashed = run(dir, ['--', '-odd.js'])
  assert.equal(dashed.status, 1)
  assert.deepEqual(stdoutLines(dashed), [`-odd.js:2:1 error [placement] ${PLACEMENT_MESSAGE}`])
})
