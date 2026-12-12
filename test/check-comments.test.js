import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { classify } from '../scripts/check-comments-classify.mjs'
import { checkText } from '../scripts/check-comments.mjs'
import process from 'node:process'

const find = (text, path, kind) => checkText(text, path).find((v) => v.kind === kind)
const infoOf = (raw) => classify({ start: 0, end: raw.length }, raw)
const has = (text, path, kind) => find(text, path, kind) !== undefined
const body = (n) => Array.from({ length: n }, (_, i) => `f(${i})`).join('\n')
const fnText = (n) => `function f() {\n${body(n)}\n}\n`
const bigCode = (chars) => `const s='${'a'.repeat(chars - 9)}'\n`
const MISSING_FILE_RE = /does-not-exist\.js/u

test('worked example: codeChars 7000 allowance 2690, counted 2691 fails', () => {
  const v = find(`// ${'a'.repeat(2691)}\n${bigCode(7000)}`, 'src/x.js', 'total')
  assert.equal(v?.measured, 2691)
  assert.equal(v?.cap, 2690)
})

test('worked example: codeChars 3000 allowance 1610 passes at 1610, fails at 1611', () => {
  assert.equal(find(`// ${'a'.repeat(1610)}\n${bigCode(3000)}`, 'src/x.js', 'total'), undefined)
  const v = find(`// ${'a'.repeat(1611)}\n${bigCode(3000)}`, 'src/x.js', 'total')
  assert.equal(v?.measured, 1611)
  assert.equal(v?.cap, 1610)
})

test('prose inside a function body is a placement violation', () => {
  const v = find('function f() {\n// inside the body\nreturn 1\n}\n', 'src/x.js', 'placement')
  assert.equal(v?.line, 2)
})

test('prose immediately above a function declaration passes', () => {
  const text = 'const x = 1\n// explains f\nfunction f() {\nreturn 1\n}\n'
  assert.equal(has(text, 'src/x.js', 'placement'), false)
})

test('prose above a module const is a placement violation', () => {
  assert.equal(has('const x = 1\n// a note\nconst y = 2\n', 'src/x.js', 'placement'), true)
})

test('trailing prose is a placement violation', () => {
  assert.equal(has('const x = 1 // trailing note\n', 'src/x.js', 'placement'), true)
})

test('directive inside a function body passes placement', () => {
  const text = 'function f() {\n// biome-ignore lint/x: reason\nreturn 1\n}\n'
  assert.equal(has(text, 'src/x.js', 'placement'), false)
})

test('@ts-strict passes', () => {
  assert.deepEqual(checkText('// @ts-strict\nconst x = 1\n', 'src/x.js'), [])
})

test('pure-type above a const passes placement', () => {
  const text = 'const x = 1\n/** @type {number} */\nconst y = 2\n'
  assert.deepEqual(checkText(text, 'src/x.js'), [])
})

test('em-dash in a comment is a style violation', () => {
  const text = 'const x = 1\n// one \u2014 two\nfunction f() {\nreturn 1\n}\n'
  const v = find(text, 'src/x.js', 'style')
  assert.equal(v?.line, 2)
  assert.equal(String(v?.message).includes('em-dash'), true)
})

test('TODO in a comment is a style violation', () => {
  const text = 'const x = 1\n// TODO trim this\nfunction f() {\nreturn 1\n}\n'
  assert.equal(String(find(text, 'src/x.js', 'style')?.message).includes('TODO'), true)
})

test('file path in a comment is a style violation', () => {
  const text = 'const x = 1\n// see src/core/text.js for the rule\nfunction f() {\nreturn 1\n}\n'
  const message = String(find(text, 'src/x.js', 'style')?.message)
  assert.equal(message.includes('file path'), true)
  assert.equal(message.includes('src/core/text.js'), true)
})

test('unparseable file reports the parser error', () => {
  const v = find('export function (\n', 'src/x.js', 'parse')
  assert.equal(String(v?.message).startsWith('unparseable file:'), true)
})

test('library name and type import are not file paths', () => {
  const lib =
    'const x = 1\n// transformers.js resolves the local model path\nfunction f() {\nreturn 1\n}\n'
  assert.equal(has(lib, 'src/x.js', 'style'), false)
  const typed =
    'const x = 1\n/** @param {import("./x.js").Foo} [foo] */\nfunction f(foo) {\nreturn foo\n}\n'
  assert.equal(has(typed, 'src/x.js', 'style'), false)
})

test('regex literal notation is not a file path', () => {
  const text =
    'const x = 1\n// an entry wrapped in `/.../flags` is a regex\nfunction f() {\nreturn 1\n}\n'
  assert.equal(has(text, 'src/x.js', 'style'), false)
})

test('pure-type comment bills nothing toward the file total', () => {
  const text = `/** @type {${'a'.repeat(1300)}} */\nconst x = 1\n`
  assert.deepEqual(checkText(text, 'src/x.js'), [])
})

test('short tag description is free and pure-type', () => {
  const info = infoOf('/**\n * @param {string} name two words\n */')
  assert.equal(info.kind, 'pure-type')
  assert.equal(info.prose, 0)
})

test('tag description over 30 chars bills the whole entry', () => {
  const info = infoOf(`/**\n * @param {string} name ${'a'.repeat(31)}\n */`)
  assert.equal(info.kind, 'prose')
  assert.equal(info.prose, 31)
})

test('continuation prose joins its tag entry', () => {
  const info = infoOf(`/**\n * @param {{\n *   a: string,\n * }} o ${'a'.repeat(31)}\n */`)
  assert.equal(info.prose, 31)
})

test('function header prose 300 passes, 301 fails', () => {
  const at = (n) => `const x = 1\n// ${'a'.repeat(n)}\nfunction f() {\nreturn 1\n}\n`
  assert.equal(find(at(300), 'src/x.js', 'function-header'), undefined)
  const v = find(at(301), 'src/x.js', 'function-header')
  assert.equal(v?.measured, 301)
  assert.equal(v?.cap, 300)
})

test('file header prose 400 passes, 401 fails', () => {
  const at = (n) => `// ${'a'.repeat(n)}\nconst x = 1\n`
  assert.equal(find(at(400), 'src/x.js', 'file-header'), undefined)
  const v = find(at(401), 'src/x.js', 'file-header')
  assert.equal(v?.measured, 401)
  assert.equal(v?.cap, 400)
})

test('@param description in mixed JSDoc counts as function header prose', () => {
  const text = `const x = 1\n/**\n * @param {string} name ${'a'.repeat(301)}\n */\nfunction f() {\nreturn 1\n}\n`
  const v = find(text, 'src/x.js', 'function-header')
  assert.equal(v?.measured, 301)
  assert.equal(v?.cap, 300)
})

test('function of 100 lines passes, 101 fails', () => {
  assert.equal(find(fnText(100), 'src/x.js', 'lines-per-function'), undefined)
  const v = find(fnText(101), 'src/x.js', 'lines-per-function')
  assert.equal(v?.measured, 101)
  assert.equal(v?.cap, 100)
})

test('method of 100 lines passes, 101 fails', () => {
  const at = (n) => `class A {\nf() {\n${body(n)}\n}\n}\n`
  assert.equal(find(at(100), 'src/x.js', 'lines-per-function'), undefined)
  const v = find(at(101), 'src/x.js', 'lines-per-function')
  assert.equal(v?.measured, 101)
  assert.equal(v?.cap, 100)
})

test('arrow const of 100 lines passes, 101 fails', () => {
  const at = (n) => `const f = () => {\n${body(n)}\n}\n`
  assert.equal(find(at(100), 'src/x.js', 'lines-per-function'), undefined)
  const v = find(at(101), 'src/x.js', 'lines-per-function')
  assert.equal(v?.measured, 101)
  assert.equal(v?.cap, 100)
})

test('getter of 140 lines is exempt from the line rule', () => {
  const text = `const o = {\nget x() {\n${body(140)}\n},\n}\n`
  assert.equal(find(text, 'src/x.js', 'lines-per-function'), undefined)
})

test('nested function lines count in the outer function', () => {
  const text = `function outer() {\n${body(30)}\nfunction inner() {\n${Array.from({ length: 50 }, (_, i) => `g(${i})`).join('\n')}\n}\n${Array.from({ length: 30 }, (_, i) => `h(${i})`).join('\n')}\n}\n`
  const v = find(text, 'src/x.js', 'lines-per-function')
  assert.equal(v?.measured, 111)
  assert.equal(v?.cap, 100)
})

test('blank and comment-only lines are free in a function body', () => {
  const lines = [...body(90).split('\n'), '', ...Array(15).fill('// biome-ignore lint/x: y'), '']
  const text = `function f() {\n${lines.join('\n')}\n}\n`
  assert.equal(find(text, 'src/x.js', 'lines-per-function'), undefined)
})

test('a line with a trailing comment counts toward the function limit', () => {
  const text = `function f() {\n${body(100)}\nf(100) // tail\n}\n`
  const v = find(text, 'src/x.js', 'lines-per-function')
  assert.equal(v?.measured, 101)
})

test('expression-bodied arrow counts span lines excluding the final line', () => {
  const items = Array.from({ length: 100 }, (_, i) => `f(${i})`).join(',\n')
  const text = `const f = () => [\n${items},\n]\n`
  const v = find(text, 'src/x.js', 'lines-per-function')
  assert.equal(v?.measured, 101)
  assert.equal(v?.cap, 100)
})

test('naming directive above a function suppresses its line rule', () => {
  const suppressed = `const x = 1\n// biome-ignore lint/complexity/noExcessiveLinesPerFunction: one scanner\nfunction f() {\n${body(101)}\n}\n`
  assert.equal(find(suppressed, 'src/x.js', 'lines-per-function'), undefined)
  const plain = `const x = 1\nfunction f() {\n${body(101)}\n}\n`
  assert.equal(find(plain, 'src/x.js', 'lines-per-function')?.measured, 101)
})

test('biome-ignore-all above a function suppresses its line rule', () => {
  const text = `const x = 1\n// biome-ignore-all lint/x: reason\nfunction f() {\n${body(101)}\n}\n`
  assert.equal(find(text, 'src/x.js', 'lines-per-function'), undefined)
})

test('multiline block biome-ignore-all suppresses the function line rule', () => {
  const text = `const x = 1\n/**\n * biome-ignore-all lint/x: reason\n */\nfunction f() {\n${body(101)}\n}\n`
  assert.equal(find(text, 'src/x.js', 'lines-per-function'), undefined)
})

test('bracketed nameless-tag description counts as prose', () => {
  const bracket = `[${'a'.repeat(308)}]`
  const text = `const x = 1\n/**\n * @type {string} ${bracket}\n */\nfunction f() {\nreturn 1\n}\n`
  const v = find(text, 'src/x.js', 'function-header')
  assert.equal(v?.measured, 310)
  assert.equal(v?.cap, 300)
})

test('directive naming another rule does not suppress the line rule', () => {
  const text = `const x = 1\n// biome-ignore lint/other/rule: reason\nfunction f() {\n${body(101)}\n}\n`
  assert.equal(find(text, 'src/x.js', 'lines-per-function')?.measured, 101)
})

test('naming directive suppresses the file line rule', () => {
  const big = `${Array.from({ length: 1501 }, (_, i) => `const a${i} = ${i}`).join('\n')}\n`
  const head = '// biome-ignore-all noExcessiveLinesPerFile\n'
  assert.equal(find(head + big, 'src/big.js', 'lines-per-file'), undefined)
})

test('@returns description counts as function header prose', () => {
  const text = `const x = 1\n/**\n * @returns {string} ${'a'.repeat(301)}\n */\nfunction f() {\nreturn 1\n}\n`
  const v = find(text, 'src/x.js', 'function-header')
  assert.equal(v?.measured, 301)
  assert.equal(v?.cap, 300)
})

test('@returns with type only is pure-type', () => {
  const text = 'const x = 1\n/** @returns {string} */\nconst y = 2\n'
  assert.deepEqual(checkText(text, 'src/x.js'), [])
})

test('@template description counts as prose', () => {
  const text = `const x = 1\n/**\n * @template ${'a'.repeat(301)}\n */\nfunction f() {\nreturn 1\n}\n`
  const v = find(text, 'src/x.js', 'function-header')
  assert.equal(v?.measured, 301)
})

test('multiline signature: 3-line signature plus 98 body lines passes', () => {
  const text = `function f(\n  a,\n  b\n) {\n${body(98)}\n}\n`
  assert.equal(find(text, 'src/x.js', 'lines-per-function'), undefined)
})

test('multiline signature: 3-line signature plus 101 body lines fails', () => {
  const text = `function f(\n  a,\n  b\n) {\n${body(101)}\n}\n`
  const v = find(text, 'src/x.js', 'lines-per-function')
  assert.equal(v?.measured, 101)
  assert.equal(v?.cap, 100)
})

test('prose above static async generator method attaches', () => {
  const text = 'class A {\n// explains gen\nstatic async *gen() {\nreturn 1\n}\n}\n'
  assert.equal(has(text, 'src/x.js', 'placement'), false)
})

test('prose above object async method attaches', () => {
  const text = 'const o = {\n// explains m\nasync m() {\nreturn 1\n},\n}\n'
  assert.equal(has(text, 'src/x.js', 'placement'), false)
})

test('plain function nested in a getter is not exempt', () => {
  const text = `const o = {\nget x() {\nfunction inner() {\n${body(101)}\n}\nreturn inner\n},\n}\n`
  const v = find(text, 'src/x.js', 'lines-per-function')
  assert.equal(v?.measured, 101)
})

test('stacked header comments crossing 300 emit one violation', () => {
  const text = `const x = 1\n// ${'a'.repeat(200)}\n// ${'b'.repeat(200)}\n// ${'c'.repeat(200)}\nfunction f() {\nreturn 1\n}\n`
  const headers = checkText(text, 'src/x.js').filter((v) => v.kind === 'function-header')
  assert.equal(headers.length, 1)
  assert.equal(headers[0]?.measured, 600)
  assert.equal(headers[0]?.cap, 300)
})

test('CLI exits 1 for a missing listed file', () => {
  const result = spawnSync(
    process.execPath,
    ['scripts/check-comments.mjs', 'src/does-not-exist.js'],
    {
      encoding: 'utf8',
    },
  )
  assert.equal(result.status, 1)
  assert.match(result.stdout + result.stderr, MISSING_FILE_RE)
})

test('@type with trailing word is prose not pure-type', () => {
  const text = `const x = 1\n/** @type {string} ${'a'.repeat(310)} */\nconst y = 2\n`
  assert.equal(has(text, 'src/x.js', 'placement'), true)
  assert.equal(find(text, 'src/x.js', 'function-header'), undefined)
})

test('multiline param closing line trailing description trips header cap', () => {
  const text = `const x = 1\n/**\n * @param {string} {\n *   a: string,\n * } o ${'a'.repeat(310)}\n */\nfunction f() {\nreturn 1\n}\n`
  const v = find(text, 'src/x.js', 'function-header')
  assert.equal(v?.measured, 311)
  assert.equal(v?.cap, 300)
})

test('directive mention mid-comment does not exempt placement', () => {
  const text = 'function f() {\n// note: the @ts-strict directive\nreturn 1\n}\n'
  assert.equal(has(text, 'src/x.js', 'placement'), true)
})

test('directive mention does not suppress line rule', () => {
  const text = `// we removed the biome-ignore-all suppression\nfunction f() {\n${body(101)}\n}\n`
  assert.equal(find(text, 'src/x.js', 'lines-per-function')?.measured, 101)
})

test('template expression lines count toward function limit', () => {
  const items = Array.from({ length: 105 }, (_, i) => `f(${i})`).join(',\n')
  const text = `function f() {\nconst t = \`a\${[\n${items}\n]}b\`\n}\n`
  const v = find(text, 'src/x.js', 'lines-per-function')
  assert.notEqual(v, undefined)
  assert.equal(/** @type {number} */ (v?.measured) > 100, true)
})

test('plain template text lines are free in function', () => {
  const textLines2 = Array.from({ length: 120 }, (_, i) => `text${i}`).join('\n')
  const text = `function f() {\nconst t = \`a\n${textLines2}\n\`\n}\n`
  assert.equal(find(text, 'src/x.js', 'lines-per-function'), undefined)
})

test('prose above exported class is placement violation', () => {
  const text = 'const x = 1\n// explains class\nexport class C {\nm() {\nreturn 1\n}\n}\n'
  assert.equal(has(text, 'src/x.js', 'placement'), true)
})

test('prose above plain class is placement violation', () => {
  const text = 'const x = 1\n// explains class\nclass C {\nm() {\nreturn 1\n}\n}\n'
  assert.equal(has(text, 'src/x.js', 'placement'), true)
})

test('prose above method inside class attaches', () => {
  const text = 'class C {\n// explains m\nm() {\nreturn 1\n}\n}\n'
  assert.equal(has(text, 'src/x.js', 'placement'), false)
})

test('lists files are exempt from the file line rule only', () => {
  const big = `${Array.from({ length: 1501 }, (_, i) => `const a${i} = ${i}`).join('\n')}\n`
  assert.equal(find(big, 'src/lists/big.js', 'lines-per-file'), undefined)
  const v = find(big, 'src/big.js', 'lines-per-file')
  assert.equal(v?.measured, 1501)
  assert.equal(v?.cap, 1500)
  assert.equal(find(fnText(101), 'src/lists/big.js', 'lines-per-function')?.measured, 101)
})

test('test file function header prose 150 passes, 151 fails', () => {
  const at = (n) => `const x = 1\n// ${'a'.repeat(n)}\nfunction f() {\nreturn 1\n}\n`
  assert.equal(find(at(150), 'test/x.test.js', 'function-header'), undefined)
  const v = find(at(151), 'test/x.test.js', 'function-header')
  assert.equal(v?.measured, 151)
  assert.equal(v?.cap, 150)
})

test('test file header prose 400 passes, 401 fails', () => {
  const at = (n) => `// ${'a'.repeat(n)}\nconst x = 1\n`
  assert.equal(find(at(400), 'test/x.test.js', 'file-header'), undefined)
  const v = find(at(401), 'test/x.test.js', 'file-header')
  assert.equal(v?.cap, 400)
})

test('test file total cap is 400 plus 10 percent of code chars', () => {
  const at = (n) => `// ${'a'.repeat(n)}\n${bigCode(3000)}`
  assert.equal(find(at(700), 'test/x.test.js', 'total'), undefined)
  const v = find(at(701), 'test/x.test.js', 'total')
  assert.equal(v?.measured, 701)
  assert.equal(v?.cap, 700)
})

test('test paths use the test function cap even under a lists prefix', () => {
  const at = (n) => `const x = 1\n// ${'a'.repeat(n)}\nfunction f() {\nreturn 1\n}\n`
  assert.equal(find(at(151), 'src/lists/x.js', 'function-header'), undefined)
  assert.equal(find(at(151), 'test/lists/x.test.js', 'function-header')?.cap, 150)
})

test('test files are exempt from both line rules', () => {
  assert.equal(find(fnText(101), 'test/x.test.js', 'lines-per-function'), undefined)
  assert.equal(find(fnText(101), 'src/x.js', 'lines-per-function')?.measured, 101)
  const big = `${Array.from({ length: 1501 }, (_, i) => `const a${i} = ${i}`).join('\n')}\n`
  assert.equal(find(big, 'test/x.test.js', 'lines-per-file'), undefined)
})

test('prose inside a test body is a placement violation', () => {
  const text = "test('x', () => {\n// why the case exists\n})\n"
  assert.equal(has(text, 'test/x.test.js', 'placement'), true)
})
