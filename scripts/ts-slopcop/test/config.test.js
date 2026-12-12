import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ConfigError, configForFile, loadConfig } from '../config.mjs'

const makeDir = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'slopcop-config-'))
  t.after(() => {
    rmSync(dir, { recursive: true, force: true })
  })
  return dir
}

const writeRaw = (dir, text, name = 'ts-slopcop.json') => {
  const file = join(dir, name)
  writeFileSync(file, text)
  return file
}

const loadObj = (t, obj) => {
  const dir = makeDir(t)
  writeRaw(dir, JSON.stringify(obj))
  return loadConfig({ cwd: dir })
}

test('empty config fills all defaults', (t) => {
  const { config } = loadObj(t, {})
  assert.deepEqual(config.files, { includes: [], excludes: [] })
  assert.deepEqual(config.rules, {
    placement: 'error',
    'file-header': 'error',
    'function-header': 'error',
    budget: 'error',
    'header-lines': 'off',
    'comment-run': 'off',
    'empty-jsdoc-tags': 'off',
    'comment-width': 'off',
  })
  assert.deepEqual(config.limits, {
    fileHeaderTokens: 100,
    functionHeaderTokens: 75,
    commentBudget: { base: 200, ratio: 0.27 },
    tagProseMinTokens: 8,
    headerLines: 20,
    commentRunLines: 10,
    commentWidth: 80,
  })
  assert.deepEqual(config.overrides, [])
  assert.equal(config.patterns['em-dash'].level, 'error')
  assert.equal(config.classify.namedTags.includes('param'), true)
})

test('valid full config merges over defaults', (t) => {
  const { config } = loadObj(t, {
    files: { includes: ['src/**/*.js'], excludes: ['dist/**'] },
    rules: { budget: 'warn', 'comment-width': 'warn' },
    limits: { fileHeaderTokens: 42, commentBudget: { ratio: 0.5 } },
    classify: { directives: ['^// mine\\b'], namedTags: ['param'] },
    patterns: {
      'custom-pat': { pattern: 'zzz', level: 'warn', message: 'no zzz' },
    },
  })
  assert.deepEqual(config.files, { includes: ['src/**/*.js'], excludes: ['dist/**'] })
  assert.equal(config.rules.budget, 'warn')
  assert.equal(config.rules.placement, 'error')
  assert.equal(config.rules['comment-width'], 'warn')
  assert.equal(config.limits.fileHeaderTokens, 42)
  assert.equal(config.limits.functionHeaderTokens, 75)
  assert.deepEqual(config.limits.commentBudget, { base: 200, ratio: 0.5 })
  assert.deepEqual(config.classify.directives, ['^// mine\\b'])
  assert.deepEqual(config.classify.namedTags, ['param'])
  assert.deepEqual(config.patterns['custom-pat'], {
    pattern: 'zzz',
    flags: 'u',
    level: 'warn',
    message: 'no zzz',
  })
  assert.equal(config.patterns.todo.level, 'error')
})

test('default path is ts-slopcop.json in cwd and root is its directory', (t) => {
  const dir = makeDir(t)
  writeRaw(dir, '{}')
  const result = loadConfig({ cwd: dir })
  assert.equal(result.root, dir)
  assert.equal(result.configPath, join(dir, 'ts-slopcop.json'))
})

test('relative configPath resolves from cwd', (t) => {
  const dir = makeDir(t)
  writeRaw(dir, '{"rules":{"budget":"off"}}', 'custom.json')
  const result = loadConfig({ cwd: dir, configPath: 'custom.json' })
  assert.equal(result.config.rules.budget, 'off')
  assert.equal(result.root, dir)
  assert.equal(result.configPath, join(dir, 'custom.json'))
})

test('absolute configPath is used as given', (t) => {
  const dir = makeDir(t)
  const file = writeRaw(dir, '{}', 'elsewhere.json')
  const result = loadConfig({ cwd: join(dir, 'nope'), configPath: file })
  assert.equal(result.configPath, file)
  assert.equal(result.root, dir)
})

test('missing config file throws ConfigError naming the path', (t) => {
  const dir = makeDir(t)
  assert.throws(
    () => loadConfig({ cwd: dir }),
    (err) => err instanceof ConfigError && err.message.includes('ts-slopcop.json'),
  )
})

test('invalid JSON throws ConfigError naming the path', (t) => {
  const dir = makeDir(t)
  writeRaw(dir, '{nope')
  assert.throws(
    () => loadConfig({ cwd: dir }),
    (err) => err instanceof ConfigError && err.message.includes('ts-slopcop.json'),
  )
})

test('non-object top level throws ConfigError', (t) => {
  const dir = makeDir(t)
  writeRaw(dir, '[]')
  assert.throws(
    () => loadConfig({ cwd: dir }),
    (err) => err instanceof ConfigError && err.message.includes('object'),
  )
})

test('unknown top-level key throws', (t) => {
  assert.throws(
    () => loadObj(t, { bogus: 1 }),
    (err) => err instanceof ConfigError && err.message.includes('unknown key "bogus"'),
  )
})

test('unknown files key throws', (t) => {
  assert.throws(
    () => loadObj(t, { files: { bogus: [] } }),
    (err) => err instanceof ConfigError && err.message.includes('unknown key "bogus"'),
  )
})

test('unknown limits key throws', (t) => {
  assert.throws(
    () => loadObj(t, { limits: { bogus: 1 } }),
    (err) => err instanceof ConfigError && err.message.includes('unknown key "bogus"'),
  )
})

test('unknown budget key throws', (t) => {
  assert.throws(
    () => loadObj(t, { limits: { commentBudget: { bogus: 1 } } }),
    (err) => err instanceof ConfigError && err.message.includes('unknown key "bogus"'),
  )
})

test('unknown classify key throws', (t) => {
  assert.throws(
    () => loadObj(t, { classify: { bogus: [] } }),
    (err) => err instanceof ConfigError && err.message.includes('unknown key "bogus"'),
  )
})

test('unknown pattern entry key throws', (t) => {
  assert.throws(
    () => loadObj(t, { patterns: { 'em-dash': { bogus: 1 } } }),
    (err) => err instanceof ConfigError && err.message.includes('unknown key "bogus"'),
  )
})

test('unknown rule id throws', (t) => {
  assert.throws(
    () => loadObj(t, { rules: { bogus: 'error' } }),
    (err) => err instanceof ConfigError && err.message.includes('unknown rule "bogus"'),
  )
})

test('bad rule level throws', (t) => {
  assert.throws(
    () => loadObj(t, { rules: { budget: 'fatal' } }),
    (err) => err instanceof ConfigError && err.message.includes('level'),
  )
})

test('bad pattern level throws', (t) => {
  assert.throws(
    () => loadObj(t, { patterns: { 'em-dash': { level: 'fatal' } } }),
    (err) => err instanceof ConfigError && err.message.includes('level'),
  )
})

test('negative limit throws', (t) => {
  assert.throws(
    () => loadObj(t, { limits: { headerLines: -1 } }),
    (err) => err instanceof ConfigError && err.message.includes('headerLines'),
  )
})

test('non-number limit throws', (t) => {
  assert.throws(
    () => loadObj(t, { limits: { headerLines: 'many' } }),
    (err) => err instanceof ConfigError && err.message.includes('headerLines'),
  )
})

test('negative budget value throws', (t) => {
  assert.throws(
    () => loadObj(t, { limits: { commentBudget: { base: -1 } } }),
    (err) => err instanceof ConfigError && err.message.includes('commentBudget'),
  )
})

test('bad directive regex throws', (t) => {
  assert.throws(
    () => loadObj(t, { classify: { directives: ['('] } }),
    (err) => err instanceof ConfigError && err.message.includes('directive'),
  )
})

test('bad pattern id throws', (t) => {
  assert.throws(
    () =>
      loadObj(t, {
        patterns: { '-bad': { pattern: 'x', level: 'warn', message: 'm' } },
      }),
    (err) => err instanceof ConfigError && err.message.includes('pattern id "-bad"'),
  )
  assert.throws(
    () =>
      loadObj(t, {
        patterns: { 'bad id': { pattern: 'x', level: 'warn', message: 'm' } },
      }),
    (err) => err instanceof ConfigError && err.message.includes('pattern id "bad id"'),
  )
})

test('bad pattern regex throws', (t) => {
  assert.throws(
    () =>
      loadObj(t, {
        patterns: { 'my-pat': { pattern: '(', level: 'warn', message: 'm' } },
      }),
    (err) => err instanceof ConfigError && err.message.includes('pattern "my-pat"'),
  )
})

test('bad pattern flags throw', (t) => {
  assert.throws(
    () =>
      loadObj(t, {
        patterns: { 'my-pat': { pattern: 'x', flags: 'g', level: 'warn', message: 'm' } },
      }),
    (err) => err instanceof ConfigError && err.message.includes('flags'),
  )
  assert.throws(
    () =>
      loadObj(t, {
        patterns: { 'my-pat': { pattern: 'x', flags: 'uu', level: 'warn', message: 'm' } },
      }),
    (err) => err instanceof ConfigError && err.message.includes('pattern "my-pat"'),
  )
})

test('new pattern without pattern throws', (t) => {
  assert.throws(
    () => loadObj(t, { patterns: { 'new-pat': { level: 'warn', message: 'm' } } }),
    (err) => err instanceof ConfigError && err.message.includes('requires pattern'),
  )
})

test('new pattern without level throws', (t) => {
  assert.throws(
    () => loadObj(t, { patterns: { 'new-pat': { pattern: 'x', message: 'm' } } }),
    (err) => err instanceof ConfigError && err.message.includes('requires level'),
  )
})

test('new pattern without message throws', (t) => {
  assert.throws(
    () => loadObj(t, { patterns: { 'new-pat': { pattern: 'x', level: 'warn' } } }),
    (err) => err instanceof ConfigError && err.message.includes('requires message'),
  )
})

test('partial entry for nonexistent pattern id throws', (t) => {
  assert.throws(
    () => loadObj(t, { patterns: { ghost: { level: 'off' } } }),
    (err) => err instanceof ConfigError && err.message.includes('requires pattern'),
  )
})

test('partial default pattern entry disables em-dash only', (t) => {
  const { config } = loadObj(t, { patterns: { 'em-dash': { level: 'off' } } })
  assert.equal(config.patterns['em-dash'].level, 'off')
  assert.equal(config.patterns['em-dash'].pattern, '\\u2014')
  assert.equal(config.patterns['em-dash'].flags, 'u')
  assert.equal(config.patterns.todo.level, 'error')
})

test('empty pattern string throws', (t) => {
  assert.throws(
    () =>
      loadObj(t, {
        patterns: { 'my-pat': { pattern: '', level: 'warn', message: 'm' } },
      }),
    (err) => err instanceof ConfigError && err.message.includes('pattern'),
  )
})

test('empty pattern message throws', (t) => {
  assert.throws(
    () =>
      loadObj(t, {
        patterns: { 'my-pat': { pattern: 'x', level: 'warn', message: '' } },
      }),
    (err) => err instanceof ConfigError && err.message.includes('message'),
  )
})

test('files arrays replace rather than append', (t) => {
  const { config } = loadObj(t, { files: { includes: ['only.js'] } })
  assert.deepEqual(config.files.includes, ['only.js'])
  assert.deepEqual(config.files.excludes, [])
})

test('later override wins over earlier override and base', (t) => {
  const { config } = loadObj(t, {
    rules: { budget: 'error' },
    limits: { commentWidth: 80 },
    overrides: [
      {
        includes: ['src/**'],
        rules: { budget: 'warn' },
        limits: { commentWidth: 90 },
      },
      {
        includes: ['src/**'],
        rules: { budget: 'off' },
        limits: { commentWidth: 100 },
      },
    ],
  })
  const resolved = configForFile(config, 'src/x.js')
  assert.equal(resolved.rules.budget, 'off')
  assert.equal(resolved.limits.commentWidth, 100)
})

test('non-matching override leaves config unchanged', (t) => {
  const { config } = loadObj(t, {
    rules: { budget: 'error' },
    overrides: [{ includes: ['test/**'], rules: { budget: 'off' } }],
  })
  const resolved = configForFile(config, 'src/x.js')
  assert.equal(resolved.rules.budget, 'error')
})

test('override glob patterns match nested paths', (t) => {
  const { config } = loadObj(t, {
    overrides: [
      { includes: ['**/*.test.js'], rules: { budget: 'off' } },
      { includes: ['src/**'], limits: { commentWidth: 120 } },
    ],
  })
  assert.equal(configForFile(config, 'src/deep/x.test.js').rules.budget, 'off')
  assert.equal(configForFile(config, 'src/deep/x.test.js').limits.commentWidth, 120)
  assert.equal(configForFile(config, 'test/x.js').rules.budget, 'error')
})

test('configForFile normalizes backslashes in the path', (t) => {
  const { config } = loadObj(t, {
    overrides: [{ includes: ['src/**'], rules: { budget: 'off' } }],
  })
  assert.equal(configForFile(config, 'src\\deep\\x.js').rules.budget, 'off')
})

test('configForFile does not mutate the base config', (t) => {
  const { config } = loadObj(t, {
    rules: { budget: 'error' },
    limits: { commentBudget: { base: 200, ratio: 0.27 } },
    overrides: [
      {
        includes: ['src/**'],
        rules: { budget: 'off' },
        limits: { commentBudget: { base: 5 } },
        classify: { directives: ['^// x'] },
        patterns: { 'em-dash': { level: 'off' } },
      },
    ],
  })
  const before = JSON.stringify(config)
  const resolved = configForFile(config, 'src/x.js')
  assert.notEqual(resolved, config)
  assert.equal(resolved.rules.budget, 'off')
  assert.equal(JSON.stringify(config), before)
})

test('override deep-merges budget and replaces classify arrays', (t) => {
  const { config } = loadObj(t, {
    overrides: [
      {
        includes: ['src/**'],
        limits: { commentBudget: { base: 5 } },
        classify: { directives: ['^// only'] },
      },
    ],
  })
  const resolved = configForFile(config, 'src/x.js')
  assert.deepEqual(resolved.limits.commentBudget, { base: 5, ratio: 0.27 })
  assert.deepEqual(resolved.classify.directives, ['^// only'])
})

test('override reason is allowed and ignored', (t) => {
  const { config } = loadObj(t, {
    overrides: [{ includes: ['src/**'], reason: 'hand tuned', rules: { budget: 'off' } }],
  })
  const resolved = configForFile(config, 'src/x.js')
  assert.equal(resolved.rules.budget, 'off')
  assert.equal('reason' in resolved.rules, false)
  assert.equal('reason' in resolved, false)
})

test('unknown override key throws', (t) => {
  assert.throws(
    () => loadObj(t, { overrides: [{ includes: ['src/**'], bogus: 1 }] }),
    (err) => err instanceof ConfigError && err.message.includes('unknown key "bogus"'),
  )
})

test('files key inside an override throws', (t) => {
  assert.throws(
    () => loadObj(t, { overrides: [{ includes: ['src/**'], files: { includes: [] } }] }),
    (err) => err instanceof ConfigError && err.message.includes('unknown key "files"'),
  )
})

test('override without includes throws', (t) => {
  assert.throws(
    () => loadObj(t, { overrides: [{ rules: { budget: 'off' } }] }),
    (err) => err instanceof ConfigError && err.message.includes('includes'),
  )
})

test('override with empty includes throws', (t) => {
  assert.throws(
    () => loadObj(t, { overrides: [{ includes: [] }] }),
    (err) => err instanceof ConfigError && err.message.includes('includes'),
  )
})

test('override with non-string includes throws', (t) => {
  assert.throws(
    () => loadObj(t, { overrides: [{ includes: [7] }] }),
    (err) => err instanceof ConfigError && err.message.includes('includes'),
  )
})

test('override may partially change a pattern created by an earlier override', (t) => {
  const { config } = loadObj(t, {
    overrides: [
      {
        includes: ['src/**'],
        patterns: { 'my-pat': { pattern: 'zzz', level: 'warn', message: 'no zzz' } },
      },
      { includes: ['src/**'], patterns: { 'my-pat': { level: 'off' } } },
    ],
  })
  const resolved = configForFile(config, 'src/x.js')
  assert.equal(resolved.patterns['my-pat'].level, 'off')
  assert.equal(resolved.patterns['my-pat'].pattern, 'zzz')
})

test('bad partial pattern in an override fails at load time', (t) => {
  assert.throws(
    () =>
      loadObj(t, {
        overrides: [{ includes: ['nowhere/**'], patterns: { 'em-dash': { pattern: '(' } } }],
      }),
    (err) => err instanceof ConfigError && err.message.includes('pattern "em-dash"'),
  )
})

test('override creating a new pattern needs all required fields', (t) => {
  assert.throws(
    () =>
      loadObj(t, {
        overrides: [{ includes: ['src/**'], patterns: { 'new-pat': { level: 'off' } } }],
      }),
    (err) => err instanceof ConfigError && err.message.includes('requires pattern'),
  )
})

test('override rules and limits validate like the base', (t) => {
  assert.throws(
    () => loadObj(t, { overrides: [{ includes: ['src/**'], rules: { nope: 'off' } }] }),
    (err) => err instanceof ConfigError && err.message.includes('unknown rule "nope"'),
  )
  assert.throws(
    () => loadObj(t, { overrides: [{ includes: ['src/**'], limits: { commentWidth: -2 } }] }),
    (err) => err instanceof ConfigError && err.message.includes('commentWidth'),
  )
  assert.throws(
    () =>
      loadObj(t, {
        overrides: [{ includes: ['src/**'], classify: { directives: ['['] } }],
      }),
    (err) => err instanceof ConfigError && err.message.includes('directive'),
  )
})
