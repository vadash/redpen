import assert from 'node:assert/strict'
import { test } from 'node:test'
import { estimateTokenCount } from 'tokenx'
import { DEFAULT_CONFIG } from '../defaults.mjs'
import { checkText } from '../engine.mjs'

const tok = (s) => estimateTokenCount(s)
const words = (n) => Array.from({ length: n }, () => 'alpha').join(' ')
const cfg = (mutate) => {
  const c = structuredClone(DEFAULT_CONFIG)
  if (mutate) mutate(c)
  return c
}
const find = (text, id, config, path = 'src/x.js') =>
  checkText(text, path, config).find((v) => v.id === id)
const has = (text, id, config, path) => find(text, id, config, path) !== undefined
const proseWithTokens = (target) => {
  let n = target
  while (tok(words(n)) < target) n++
  while (n > 0 && tok(words(n - 1)) >= target) n--
  return words(n)
}

test('defaults carry only the four core rules on', () => {
  assert.deepEqual(DEFAULT_CONFIG.rules, {
    placement: 'error',
    'file-header': 'error',
    'function-header': 'error',
    'missing-function-header': 'off',
    budget: 'error',
    'header-lines': 'off',
    'comment-run': 'off',
    'empty-jsdoc-tags': 'off',
    'comment-width': 'off',
  })
  assert.equal(DEFAULT_CONFIG.patterns['em-dash'].level, 'error')
  assert.equal(DEFAULT_CONFIG.patterns['em-dash'].pattern, '\\u2014')
  assert.equal(DEFAULT_CONFIG.patterns['em-dash'].flags, 'u')
  assert.equal(typeof DEFAULT_CONFIG.patterns['em-dash'].message, 'string')
  assert.equal(DEFAULT_CONFIG.patterns.todo.level, 'error')
  assert.equal(DEFAULT_CONFIG.patterns['file-path'].level, 'error')
  assert.deepEqual(DEFAULT_CONFIG.classify.namedTags, [
    'param',
    'property',
    'arg',
    'argument',
    'typedef',
  ])
  assert.deepEqual(DEFAULT_CONFIG.classify.directives, [
    '^[\\s*]*(?:@ts-[a-z-]+|biome-ignore(?:-all)?)\\b',
  ])

  assert.equal(typeof DEFAULT_CONFIG.limits.fileHeaderTokens, 'number')
  assert.equal(typeof DEFAULT_CONFIG.limits.functionHeaderTokens, 'number')
  assert.equal(typeof DEFAULT_CONFIG.limits.tagProseMinTokens, 'number')
  assert.equal(typeof DEFAULT_CONFIG.limits.commentBudget.base, 'number')
  assert.equal(typeof DEFAULT_CONFIG.limits.commentBudget.ratio, 'number')
  assert.ok('files' in DEFAULT_CONFIG)
  assert.ok('overrides' in DEFAULT_CONFIG)
})

test('budget passes at cap and fails at cap plus one token', () => {
  const code = `${Array.from({ length: 20 }, (_, i) => `const v${i} = ${i}`).join('\n')}\n`
  const maskedTokens = (prose) => tok(`${' '.repeat(prose.length + 3)}\n${code}`)
  const budgetCfg = (base, ratio) =>
    cfg((c) => {
      c.limits.commentBudget = { base, ratio }
      c.limits.fileHeaderTokens = 100000
    })
  let cap = 10 + 2 * maskedTokens(proseWithTokens(1))
  let passProse = proseWithTokens(cap)
  cap = 10 + 2 * maskedTokens(passProse)
  passProse = proseWithTokens(cap)
  const passText = `// ${passProse}\n${code}`
  assert.equal(find(passText, 'budget', budgetCfg(10, 2)), undefined)
  const failProse = proseWithTokens(cap + 1)
  const v = find(`// ${failProse}\n${code}`, 'budget', budgetCfg(10, 2))
  assert.equal(v?.line, 1)
  assert.equal(v?.column, 1)
  assert.equal(v?.level, 'error')
  assert.equal(String(v?.message).includes(`${cap + 1} exceeds ${cap};`), true)
})

test('prose inside a function body is a placement violation', () => {
  const v = find('function f() {\n// inside the body\nreturn 1\n}\n', 'placement')
  assert.equal(v?.line, 2)
  assert.equal(v?.column, 1)
  assert.equal(v?.level, 'error')
  assert.equal(v?.file, 'src/x.js')
})

test('prose immediately above a function declaration passes', () => {
  const text = 'const x = 1\n// explains f\nfunction f() {\nreturn 1\n}\n'
  assert.deepEqual(checkText(text, 'src/x.js'), [])
})

test('blank lines do not break attachment to a function', () => {
  const text = 'const x = 1\n// explains f\n\n\nfunction f() {\nreturn 1\n}\n'
  assert.equal(has(text, 'placement'), false)
})

test('prose above a module const is a placement violation', () => {
  assert.equal(has('const x = 1\n// a note\nconst y = 2\n', 'placement'), true)
})

test('trailing prose is a placement violation', () => {
  assert.equal(has('const x = 1 // trailing note\n', 'placement'), true)
})

test('directive inside a function body passes placement', () => {
  const text = 'function f() {\n// biome-ignore lint/x: reason\nreturn 1\n}\n'
  assert.deepEqual(checkText(text, 'src/x.js'), [])
})

test('@ts-strict passes', () => {
  assert.deepEqual(checkText('// @ts-strict\nconst x = 1\n', 'src/x.js'), [])
})

test('pure-type above a const passes placement', () => {
  const text = 'const x = 1\n/** @type {number} */\nconst y = 2\n'
  assert.deepEqual(checkText(text, 'src/x.js'), [])
})

test('em-dash pattern reports at the match line and column', () => {
  const text = 'const x = 1\n// one \u2014 two\nfunction f() {\nreturn 1\n}\n'
  const v = find(text, 'patterns.em-dash')
  assert.equal(v?.line, 2)
  assert.equal(v?.column, 8)
  assert.equal(v?.level, 'error')
  assert.equal(String(v?.message).includes('em-dash'), true)
})

test('TODO pattern covers TODO FIXME XXX and HACK', () => {
  for (const mark of ['TODO', 'FIXME', 'XXX', 'HACK']) {
    const text = `const x = 1\n// ${mark} trim this\nfunction f() {\nreturn 1\n}\n`
    assert.equal(find(text, 'patterns.todo')?.level, 'error')
  }
})

test('file path pattern reports the matched path', () => {
  const text = 'const x = 1\n// see src/core/text.js for the rule\nfunction f() {\nreturn 1\n}\n'
  const v = find(text, 'patterns.file-path')
  assert.equal(v?.line, 2)
  assert.equal(String(v?.message).includes('src/core/text.js'), true)
})

test('jsx and tsx paths report the full extension', () => {
  const jsx = 'const x = 1\n// see src/App.jsx here\nfunction f() {\nreturn 1\n}\n'
  const tsx = 'const x = 1\n// see src/View.tsx here\nfunction f() {\nreturn 1\n}\n'
  assert.equal(String(find(jsx, 'patterns.file-path')?.message).includes('src/App.jsx'), true)
  assert.equal(String(find(tsx, 'patterns.file-path')?.message).includes('src/View.tsx'), true)
})

test('library name and type import are not file paths', () => {
  const lib =
    'const x = 1\n// transformers.js resolves the local model path\nfunction f() {\nreturn 1\n}\n'
  assert.equal(has(lib, 'patterns.file-path'), false)
  const typed =
    'const x = 1\n/** @param {import("./x.js").Foo} [foo] */\nfunction f(foo) {\nreturn foo\n}\n'
  assert.equal(has(typed, 'patterns.file-path'), false)
})

test('regex literal notation is not a file path', () => {
  const text =
    'const x = 1\n// an entry wrapped in `/.../flags` is a regex\nfunction f() {\nreturn 1\n}\n'
  assert.equal(has(text, 'patterns.file-path'), false)
})

test('pure-type comment bills nothing toward the file total', () => {
  const text = `/** @type {${words(500)}} */\nconst x = 1\n`
  assert.deepEqual(checkText(text, 'src/x.js'), [])
})

test('function header passes at cap and fails above cap', () => {
  const prose = words(40)
  const n = tok(prose)
  const at = (cap) =>
    cfg((c) => {
      c.limits.functionHeaderTokens = cap
    })
  const text = `const x = 1\n// ${prose}\nfunction f() {\nreturn 1\n}\n`
  assert.equal(find(text, 'function-header', at(n)), undefined)
  const v = find(text, 'function-header', at(n - 1))
  assert.equal(v?.line, 2)
  assert.equal(String(v?.message).includes(`${n} tokens`), true)
  assert.equal(String(v?.message).includes(`exceeds ${n - 1};`), true)
})

test('file header passes at cap and fails above cap', () => {
  const prose = words(40)
  const n = tok(prose)
  const at = (cap) =>
    cfg((c) => {
      c.limits.fileHeaderTokens = cap
    })
  const text = `// ${prose}\nconst x = 1\n`
  assert.equal(find(text, 'file-header', at(n)), undefined)
  const v = find(text, 'file-header', at(n - 1))
  assert.equal(v?.line, 1)
  assert.equal(String(v?.message).includes(`${n} tokens`), true)
})

test('file with no statements treats all comments as file header', () => {
  const text = `// ${words(40)}\n`
  const v = find(
    text,
    'file-header',
    cfg((c) => {
      c.limits.fileHeaderTokens = 5
    }),
  )
  assert.notEqual(v, undefined)
})

test('@param description in mixed JSDoc counts as function header prose', () => {
  const n = tok(words(40))
  const text = `const x = 1\n/**\n * @param {string} name ${words(40)}\n */\nfunction f() {\nreturn 1\n}\n`
  const v = find(
    text,
    'function-header',
    cfg((c) => {
      c.limits.functionHeaderTokens = n - 1
    }),
  )
  assert.equal(String(v?.message).includes(`${n} tokens`), true)
})

test('bracketed nameless-tag description counts as function header prose', () => {
  const entry = `[${words(40)}]`
  const n = tok(entry)
  const text = `const x = 1\n/**\n * @type {string} ${entry}\n */\nfunction f() {\nreturn 1\n}\n`
  const v = find(
    text,
    'function-header',
    cfg((c) => {
      c.limits.functionHeaderTokens = n - 1
    }),
  )
  assert.equal(String(v?.message).includes(`${n} tokens`), true)
})

test('@returns description counts as function header prose', () => {
  const n = tok(words(40))
  const text = `const x = 1\n/**\n * @returns {string} ${words(40)}\n */\nfunction f() {\nreturn 1\n}\n`
  const v = find(
    text,
    'function-header',
    cfg((c) => {
      c.limits.functionHeaderTokens = n - 1
    }),
  )
  assert.equal(String(v?.message).includes(`${n} tokens`), true)
})

test('@template description counts as function header prose', () => {
  const n = tok(words(40))
  const text = `const x = 1\n/**\n * @template ${words(40)}\n */\nfunction f() {\nreturn 1\n}\n`
  const v = find(
    text,
    'function-header',
    cfg((c) => {
      c.limits.functionHeaderTokens = n - 1
    }),
  )
  assert.equal(String(v?.message).includes(`${n} tokens`), true)
})

test('multiline param closing line trailing description trips header cap', () => {
  const n = tok(`{ ${words(40)}`)
  const text = `const x = 1\n/**\n * @param {string} {\n *   a: string,\n * } o ${words(40)}\n */\nfunction f() {\nreturn 1\n}\n`
  const v = find(
    text,
    'function-header',
    cfg((c) => {
      c.limits.functionHeaderTokens = n - 1
    }),
  )
  assert.equal(String(v?.message).includes(`${n} tokens`), true)
})

test('@type with trailing words above a const is a placement violation', () => {
  const text = `const x = 1\n/** @type {string} ${words(20)} */\nconst y = 2\n`
  assert.equal(has(text, 'placement'), true)
  assert.equal(find(text, 'function-header'), undefined)
})

test('directive mention mid-comment does not exempt placement', () => {
  const text = 'function f() {\n// note: the @ts-strict directive\nreturn 1\n}\n'
  assert.equal(has(text, 'placement'), true)
})

test('prose above a static async generator method attaches', () => {
  const text = 'class A {\n// explains gen\nstatic async *gen() {\nreturn 1\n}\n}\n'
  assert.equal(has(text, 'placement'), false)
})

test('prose above an object async method attaches', () => {
  const text = 'const o = {\n// explains m\nasync m() {\nreturn 1\n},\n}\n'
  assert.equal(has(text, 'placement'), false)
})

test('prose above an exported function attaches', () => {
  const text = 'const x = 1\n// explains f\nexport function f() {\nreturn 1\n}\n'
  assert.equal(has(text, 'placement'), false)
})

test('prose above an arrow const attaches and bills its header', () => {
  const text = `const x = 1\n// ${words(30)}\nconst f = () => {\nreturn 1\n}\n`
  assert.equal(has(text, 'placement'), false)
  const v = find(
    text,
    'function-header',
    cfg((c) => {
      c.limits.functionHeaderTokens = 5
    }),
  )
  assert.equal(String(v?.message).includes('30 tokens'), true)
})

test('prose above an object property arrow attaches', () => {
  const text = 'const o = {\n// explains g\ng: () => {\nreturn 1\n},\n}\n'
  assert.equal(has(text, 'placement'), false)
})

test('prose above a class property arrow attaches', () => {
  const text = 'class A {\n// explains m\nm = () => {\nreturn 1\n};\n}\n'
  assert.equal(has(text, 'placement'), false)
})

test('prose above an exported arrow const attaches', () => {
  const text = 'const x = 1\n// explains f\nexport const f = () => {\nreturn 1\n}\n'
  assert.equal(has(text, 'placement'), false)
})

test('stacked header comments crossing the cap emit one violation', () => {
  const text = `const x = 1\n// ${words(20)}\n// ${words(20)}\n// ${words(20)}\nfunction f() {\nreturn 1\n}\n`
  const headers = checkText(
    text,
    'src/x.js',
    cfg((c) => {
      c.limits.functionHeaderTokens = 50
    }),
  ).filter((v) => v.id === 'function-header')
  assert.equal(headers.length, 1)
  assert.equal(String(headers[0]?.message).includes('60 tokens'), true)
})

test('multiple declarators do not duplicate header billing', () => {
  const text = `const x = 1\n// ${words(30)}\nconst a = () => 1, b = () => 2\n`
  const headers = checkText(
    text,
    'src/x.js',
    cfg((c) => {
      c.limits.functionHeaderTokens = 10
    }),
  ).filter((v) => v.id === 'function-header')
  assert.equal(headers.length, 1)
  assert.equal(String(headers[0]?.message).includes('30 tokens'), true)
})

test('prose above an exported class is a placement violation', () => {
  const text = 'const x = 1\n// explains class\nexport class C {\nm() {\nreturn 1\n}\n}\n'
  assert.equal(has(text, 'placement'), true)
})

test('prose above a plain class is a placement violation', () => {
  const text = 'const x = 1\n// explains class\nclass C {\nm() {\nreturn 1\n}\n}\n'
  assert.equal(has(text, 'placement'), true)
})

test('prose above a method inside a class attaches', () => {
  const text = 'class C {\n// explains m\nm() {\nreturn 1\n}\n}\n'
  assert.equal(has(text, 'placement'), false)
})

test('prose inside a bare callback body is a placement violation', () => {
  const text = "test('x', () => {\n// why the case exists\n})\n"
  assert.equal(has(text, 'placement', undefined, 'test/x.test.js'), true)
})

test('unparseable file reports parse line and column', () => {
  const v = find('const x = 1\nfunction (\n', 'parse')
  assert.equal(v?.line, 2)
  assert.equal(v?.column, 10)
  assert.equal(v?.offset, 21)
  assert.equal(v?.level, 'error')
  assert.equal(String(v?.message).startsWith('unparseable file:'), true)
})

test('biome-ignore does not suppress a function header violation', () => {
  const text = `const x = 1\n// biome-ignore lint/x: reason\n// ${words(30)}\nfunction f() {\nreturn 1\n}\n`
  const v = find(
    text,
    'function-header',
    cfg((c) => {
      c.limits.functionHeaderTokens = 5
    }),
  )
  assert.notEqual(v, undefined)
})

test('biome-ignore does not suppress a pattern violation in its own comment', () => {
  const text = '// biome-ignore lint/x: a \u2014 b\nconst x = 1\n'
  assert.equal(find(text, 'patterns.em-dash')?.level, 'error')
})

test('warn level and off level come from the resolved config', () => {
  const text = 'function f() {\n// inside the body\nreturn 1\n}\n'
  const warned = find(
    text,
    'placement',
    cfg((c) => {
      c.rules.placement = 'warn'
    }),
  )
  assert.equal(warned?.level, 'warn')
  const off = find(
    text,
    'placement',
    cfg((c) => {
      c.rules.placement = 'off'
    }),
  )
  assert.equal(off, undefined)
})

test('pattern off level disables that pattern', () => {
  const text = 'const x = 1\n// one \u2014 two\nfunction f() {\nreturn 1\n}\n'
  const v = find(
    text,
    'patterns.em-dash',
    cfg((c) => {
      c.patterns['em-dash'].level = 'off'
    }),
  )
  assert.equal(v, undefined)
})

test('config-added custom pattern triggers with its own message and level', () => {
  const text = 'const x = 1\n// a ZXQMARKER note\nfunction f() {\nreturn 1\n}\n'
  const v = find(
    text,
    'patterns.custom-marker',
    cfg((c) => {
      c.patterns['custom-marker'] = {
        pattern: 'ZXQMARKER',
        flags: 'u',
        level: 'warn',
        message: 'custom marker found',
      }
    }),
  )
  assert.equal(v?.level, 'warn')
  assert.equal(v?.message, 'custom marker found')
  assert.equal(v?.line, 2)
})

test('off disables a custom pattern', () => {
  const text = 'const x = 1\n// a ZXQMARKER note\nfunction f() {\nreturn 1\n}\n'
  const v = find(
    text,
    'patterns.custom-marker',
    cfg((c) => {
      c.patterns['custom-marker'] = {
        pattern: 'ZXQMARKER',
        flags: 'u',
        level: 'off',
        message: 'custom marker found',
      }
    }),
  )
  assert.equal(v, undefined)
})

test('custom directive pattern makes a comment free', () => {
  const text = 'function f() {\n// custom-marker reason\nreturn 1\n}\n'
  assert.equal(has(text, 'placement'), true)
  const withCustom = cfg((c) => {
    c.classify.directives = ['^\\s*custom-marker\\b']
  })
  assert.deepEqual(checkText(text, 'src/x.js', withCustom), [])
})

test('tsx and typescript sources parse with their plugins', () => {
  const tsx = 'const x = 1\n// explains f\nfunction f(): number {\nreturn 1\n}\n'
  assert.equal(has(tsx, 'placement', undefined, 'src/x.tsx'), false)
  assert.equal(has(tsx, 'parse', undefined, 'src/x.tsx'), false)
})
