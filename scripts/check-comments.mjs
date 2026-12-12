import { parse } from 'acorn'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { classify } from './check-comments-classify.mjs'
import { checkLineRules } from './check-comments-lines.mjs'
import {
  codeCharCount,
  commentMaskOf,
  isAttached,
  lineAt,
  lineStarts,
  textLines,
} from './check-comments-text.mjs'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const DEFAULT_DIRS = ['src', 'test']
const DEFAULT_FILES = ['index.js']
const STYLE_RULES = [
  {
    re: /\u2014/u,
    describe: () => 'em-dash in comment; use a connective (because, so, which)',
  },
  { re: /\bTODO\b/u, describe: () => 'TODO in comment; fix it or delete the note' },
  {
    re: /(?<![\w./-])(?:\.{1,2}\/|(?:[\w.-]+\/)+[\w.-]+\.(?:js|mjs|ts|md|json|css|html))/u,
    describe: (match) => `file path "${match}" in comment; restate the rule instead`,
  },
]
/**
 * @typedef {{
 *   fileHeader: number,
 *   functionHeader: number,
 *   total: { base: number, rate: number },
 *   linesPerFunction: boolean,
 *   linesPerFile: boolean,
 * }} GroupCaps
 */

/** @type {GroupCaps} */
const DEFAULT_GROUP = {
  fileHeader: 400,
  functionHeader: 300,
  total: { base: 800, rate: 0.27 },
  linesPerFunction: true,
  linesPerFile: true,
}

/**
 * Prefix rows override the default for their directory; test files carry less
 * comment room per function because the test name states the contract.
 * @type {Array<GroupCaps & { prefix: string }>}
 */
const GROUPS = [
  {
    prefix: 'test/',
    fileHeader: 400,
    functionHeader: 150,
    total: { base: 400, rate: 0.1 },
    linesPerFunction: false,
    linesPerFile: false,
  },
  {
    prefix: 'src/lists/',
    fileHeader: 400,
    functionHeader: 300,
    total: { base: 800, rate: 0.27 },
    linesPerFunction: true,
    linesPerFile: false,
  },
]

/**
 * @param {string} normalized
 * @returns {GroupCaps}
 */
function groupOf(normalized) {
  return GROUPS.find((group) => normalized.startsWith(group.prefix)) ?? DEFAULT_GROUP
}

/**
 * @param {unknown} node
 * @returns {boolean}
 */
function isFunctionNode(node) {
  if (!node || typeof node !== 'object') return false
  const { type } = /** @type {{ type?: unknown }} */ (node)
  return (
    type === 'FunctionDeclaration' ||
    type === 'FunctionExpression' ||
    type === 'ArrowFunctionExpression'
  )
}

/**
 * @param {Record<string, unknown>} anyNode
 * @param {Record<string, unknown>[]} targets
 * @returns {void}
 */
function collectExport(anyNode, targets) {
  const decl = anyNode.declaration
  if (!decl || typeof decl !== 'object') return
  const d = /** @type {Record<string, unknown>} */ (decl)
  const dType = typeof d.type === 'string' ? d.type : ''
  if (dType === 'FunctionDeclaration') {
    targets.push({
      start: anyNode.start,
      end: anyNode.end,
      fn: d,
    })
  } else if (dType === 'VariableDeclaration') {
    collectVarDecl(d, anyNode.start, anyNode.end, targets)
  } else {
    collectTargets(decl, targets)
  }
}

/**
 * @param {Record<string, unknown>} anyNode
 * @param {Record<string, unknown>[]} targets
 * @returns {void}
 */
function collectMethod(anyNode, targets) {
  const value = /** @type {Record<string, unknown>} */ (anyNode.value)
  const kind = typeof anyNode.kind === 'string' ? anyNode.kind : 'method'
  const isAccessor = kind === 'get' || kind === 'set'
  const start = /** @type {number} */ (anyNode.start ?? value.start)
  targets.push({ start, end: anyNode.end, fn: value, accessor: isAccessor })
}

/**
 * @param {Record<string, unknown>} holder
 * @param {unknown} start
 * @param {unknown} end
 * @param {Record<string, unknown>[]} targets
 * @returns {void}
 */
function collectVarDecl(holder, start, end, targets) {
  for (const dec of /** @type {Record<string, unknown>[]} */ (holder.declarations ?? [])) {
    if (isFunctionNode(dec.init)) targets.push({ start, end, fn: dec.init })
  }
}

/**
 * @param {Record<string, unknown>} anyNode
 * @param {Record<string, unknown>[]} targets
 * @returns {boolean} true when children handled directly
 */
function collectDirect(anyNode, targets) {
  const type = typeof anyNode.type === 'string' ? anyNode.type : ''
  if (type === 'FunctionDeclaration') {
    targets.push({ start: anyNode.start, end: anyNode.end, fn: anyNode })
    return false
  }
  if (type === 'MethodDefinition') {
    collectMethod(anyNode, targets)
    return false
  }
  if (type === 'Property' && isFunctionNode(anyNode.value)) {
    targets.push({ start: anyNode.start, end: anyNode.end, fn: anyNode.value })
    return false
  }
  if (type === 'ExportNamedDeclaration' || type === 'ExportDefaultDeclaration') {
    collectExport(anyNode, targets)
    return false
  }
  if (type === 'VariableDeclaration') {
    collectVarDecl(anyNode, anyNode.start, anyNode.end, targets)
    return false
  }
  if (type === 'ClassDeclaration' || type === 'ClassExpression') {
    const body = /** @type {Record<string, unknown>} */ (anyNode.body)
    for (const el of /** @type {Record<string, unknown>[]} */ (body.body ?? []))
      collectTargets(el, targets)
    return true
  }
  return false
}

/**
 * @param {unknown} node
 * @param {Record<string, unknown>[]} targets
 * @returns {void}
 */
function collectTargets(node, targets) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const item of node) collectTargets(item, targets)
    return
  }
  const anyNode = /** @type {Record<string, unknown>} */ (node)
  if (collectDirect(anyNode, targets)) return
  for (const value of Object.values(anyNode)) {
    if (Array.isArray(value)) {
      for (const item of value) collectTargets(item, targets)
    } else if (value && typeof value === 'object' && 'type' in value) {
      collectTargets(/** @type {Record<string, unknown>} */ (value), targets)
    }
  }
}

/**
 * @param {Record<string, unknown>[]} targets
 * @param {Record<string, unknown>} c
 * @returns {Record<string, unknown> | null}
 */
function nextTarget(targets, c) {
  const end = /** @type {number} */ (c.end)
  for (const t of targets) {
    if (/** @type {number} */ (t.start) > end) return t
  }
  return null
}

/**
 * @param {Record<string, unknown>[]} classified
 * @param {string} text
 * @returns {boolean}
 */
function fileLinesSuppressed(classified, text) {
  return classified.some((c) => {
    const info = /** @type {{ kind: string }} */ (c.info)
    if (info.kind !== 'directive') return false
    const raw = text.slice(/** @type {number} */ (c.start), /** @type {number} */ (c.end))
    return raw.includes('biome-ignore-all') || raw.includes('noExcessiveLinesPerFile')
  })
}

/**
 * @param {Record<string, unknown>} c
 * @param {number} firstStart
 * @param {number} line
 * @param {Record<string, unknown>[]} targets
 * @param {string} text
 * @param {Array<Record<string, unknown>>} violations
 * @returns {{ total: number, fileHeaderProse: number, fileHeaderLine: number, counted: boolean }}
 */
function placeComment(c, firstStart, line, targets, text, violations) {
  const info = /** @type {{ kind: string, prose: number }} */ (c.info)
  if (info.kind === 'directive')
    return { total: 0, fileHeaderProse: 0, fileHeaderLine: line, counted: false }
  if (info.kind === 'pure-type')
    return { total: 0, fileHeaderProse: 0, fileHeaderLine: line, counted: false }
  const start = /** @type {number} */ (c.start)
  if (start < firstStart) {
    return { total: info.prose, fileHeaderProse: info.prose, fileHeaderLine: line, counted: true }
  }
  const next = nextTarget(targets, c)
  if (next && isAttached(text, c, next)) {
    addHeaderProse(next, info.prose, line)
    return { total: info.prose, fileHeaderProse: 0, fileHeaderLine: line, counted: false }
  }
  violations.push({
    line,
    kind: 'placement',
    measured: info.prose,
    cap: 0,
    message: 'prose comment not allowed here; move it to a file header or a function header',
    offset: start,
  })
  return { total: info.prose, fileHeaderProse: 0, fileHeaderLine: line, counted: false }
}

/**
 * @param {Record<string, unknown>} next
 * @param {number} prose
 * @param {number} line
 * @returns {void}
 */
function addHeaderProse(next, prose, line) {
  next._header = /** @type {number} */ (next._header ?? 0) + prose
  next._headerLine = next._headerLine ?? line
}

/**
 * @param {Record<string, unknown>[]} classified
 * @param {number} firstStart
 * @param {number[]} starts
 * @param {Record<string, unknown>[]} targets
 * @param {string} text
 * @param {GroupCaps} group
 * @param {Array<Record<string, unknown>>} violations
 * @returns {{ total: number, fileHeaderProse: number, fileHeaderLine: number, counted: boolean }}
 */
function placeAll(classified, firstStart, starts, targets, text, group, violations) {
  let total = 0
  let fileHeaderProse = 0
  let fileHeaderLine = 1
  let counted = false
  for (const c of classified) {
    const line = lineAt(starts, /** @type {number} */ (c.start))
    const placed = placeComment(c, firstStart, line, targets, text, violations)
    total += placed.total
    fileHeaderProse += placed.fileHeaderProse
    if (placed.counted && !counted) {
      ;({ fileHeaderLine } = placed)
      counted = true
    }
  }
  for (const t of targets) {
    const sum = /** @type {number} */ (t._header ?? 0)
    if (sum > group.functionHeader) {
      violations.push({
        line: /** @type {number} */ (t._headerLine ?? 1),
        kind: 'function-header',
        measured: sum,
        cap: group.functionHeader,
        message: `function header prose ${sum} chars exceeds ${group.functionHeader}; shorten or trim the description`,
        offset: /** @type {number} */ (t.start ?? 0),
      })
    }
  }
  return { total, fileHeaderProse, fileHeaderLine, counted }
}

/**
 * @param {string} text
 * @returns {string}
 */
function maskTypes(text) {
  let depth = 0
  let out = ''
  for (let i = 0; i < text.length; i++) {
    const ch = text[i] ?? ''
    if (ch === '{') {
      depth++
      out += ' '
    } else if (ch === '}' && depth > 0) {
      depth--
      out += ' '
    } else {
      out += depth > 0 ? ' ' : ch
    }
  }
  return out
}

/**
 * @param {Record<string, unknown>[]} classified
 * @param {string} text
 * @param {number[]} starts
 * @param {Array<Record<string, unknown>>} violations
 * @returns {void}
 */
function checkStyle(classified, text, starts, violations) {
  for (const c of classified) {
    const start = /** @type {number} */ (c.start)
    const raw = maskTypes(text.slice(start, /** @type {number} */ (c.end)))
    for (const rule of STYLE_RULES) {
      const match = rule.re.exec(raw)
      if (!match) continue
      const offset = start + match.index
      violations.push({
        line: lineAt(starts, offset),
        kind: 'style',
        measured: match[0].length,
        cap: 0,
        message: rule.describe(match[0]),
        offset,
      })
    }
  }
}

/**
 * @param {number} total
 * @param {number} codeChars
 * @param {GroupCaps} group
 * @param {Array<Record<string, unknown>>} violations
 * @returns {void}
 */
function checkTotal(total, codeChars, group, violations) {
  const cap = Math.floor(group.total.base + group.total.rate * codeChars)
  if (total > cap) {
    violations.push({
      line: 1,
      kind: 'total',
      measured: total,
      cap,
      message: `comment chars ${total} exceeds ${cap} for ${codeChars} code chars; trim comments or add code`,
      offset: 0,
    })
  }
}

/**
 * @param {string} text
 * @param {string} relPath
 * @returns {Array<Record<string, unknown>>}
 */
function checkText(text, relPath) {
  const normalized = relPath.split(sep).join('/')
  /** @type {import('acorn').Comment[]} */
  const rawComments = []
  let ast
  try {
    ast = parse(text, {
      ecmaVersion: 'latest',
      sourceType: 'module',
      locations: true,
      ranges: true,
      onComment: rawComments,
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const { loc } = /** @type {{ loc?: { line?: number } }} */ (err)
    return [
      {
        line: loc?.line ?? 1,
        kind: 'parse',
        measured: 0,
        cap: 0,
        message: `unparseable file: ${message}`,
        offset: 0,
      },
    ]
  }
  const comments = /** @type {Record<string, unknown>[]} */ (/** @type {unknown} */ (rawComments))
  comments.sort(
    (a, b) => /** @type {number} */ (a.start ?? 0) - /** @type {number} */ (b.start ?? 0),
  )
  const starts = lineStarts(text)
  const lines = textLines(text)
  /** @type {Record<string, unknown>[]} */
  const targets = []
  collectTargets(/** @type {Record<string, unknown>} */ (ast), targets)
  targets.sort(
    (a, b) => /** @type {number} */ (a.start ?? 0) - /** @type {number} */ (b.start ?? 0),
  )
  const firstStatement = /** @type {Record<string, unknown>} */ (ast.body?.[0] ?? {})
  const firstStart = typeof firstStatement.start === 'number' ? firstStatement.start : text.length
  const classified = comments.map((c) => ({ ...c, info: classify(c, text) }))
  const suppressFileLines = fileLinesSuppressed(classified, text)
  const group = groupOf(normalized)
  /** @type {Array<Record<string, unknown>>} */
  const violations = []
  checkStyle(classified, text, starts, violations)
  const placedAll = placeAll(classified, firstStart, starts, targets, text, group, violations)
  const { total, fileHeaderProse, fileHeaderLine } = placedAll
  if (fileHeaderProse > group.fileHeader) {
    violations.push({
      line: fileHeaderLine,
      kind: 'file-header',
      measured: fileHeaderProse,
      cap: group.fileHeader,
      message: `file header prose ${fileHeaderProse} chars exceeds ${group.fileHeader}; shorten the header`,
      offset: 0,
    })
  }
  const mask = commentMaskOf(text, comments)
  checkTotal(total, codeCharCount(text, mask), group, violations)
  checkLineRules(
    ast,
    starts,
    text,
    mask,
    lines,
    group,
    suppressFileLines,
    violations,
    classified,
    targets,
  )
  violations.sort((a, b) => {
    const ao = /** @type {number} */ (a.offset ?? a.line ?? 0)
    const bo = /** @type {number} */ (b.offset ?? b.line ?? 0)
    if (ao !== bo) return ao - bo
    return /** @type {number} */ (a.line ?? 0) - /** @type {number} */ (b.line ?? 0)
  })
  return violations
}

/**
 * @param {string} dir
 * @returns {string[]}
 */
function walk(dir) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(full))
    else if (entry.isFile() && entry.name.endsWith('.js')) out.push(full)
  }
  return out
}

/**
 * @param {string[]} args
 * @returns {string[]}
 */
function resolveFiles(args) {
  const out = []
  /**
   * @param {string} dir
   * @returns {void}
   */
  const pushDir = (dir) => {
    for (const f of walk(dir)) out.push(relative(ROOT, f).split(sep).join('/'))
  }
  if (args.length === 0) {
    for (const f of DEFAULT_FILES) {
      if (existsSync(join(ROOT, f))) out.push(f)
    }
    for (const d of DEFAULT_DIRS) pushDir(join(ROOT, d))
    return out.sort()
  }
  for (const arg of args) {
    const full = resolve(ROOT, arg)
    let st
    try {
      st = statSync(full)
    } catch {
      out.push(arg.split(sep).join('/'))
      continue
    }
    if (st.isDirectory()) pushDir(full)
    else out.push(relative(ROOT, full).split(sep).join('/'))
  }
  return out.sort()
}

/**
 * @param {string} rel
 * @returns {{ line: number, kind: string, measured: number, cap: number, message: string, offset: number, file: string }}
 */
function readViolation(rel) {
  return {
    line: 1,
    kind: 'read',
    measured: 0,
    cap: 0,
    message: `cannot read ${rel}`,
    offset: 0,
    file: rel,
  }
}

/**
 * @returns {void}
 */
function main() {
  const args = process.argv.slice(2)
  const files = resolveFiles(args)
  /** @type {Array<Record<string, unknown>>} */
  const all = []
  let checked = 0
  for (const rel of files) {
    const full = join(ROOT, rel)
    let text
    try {
      text = readFileSync(full, 'utf8')
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      all.push({ ...readViolation(rel), message: `cannot read ${rel}: ${message}` })
      continue
    }
    checked++
    for (const v of checkText(text, rel)) all.push({ ...v, file: rel })
  }
  all.sort((a, b) => {
    const fa = String(a.file)
    const fb = String(b.file)
    if (fa !== fb) return fa < fb ? -1 : 1
    return /** @type {number} */ (a.offset ?? 0) - /** @type {number} */ (b.offset ?? 0)
  })
  if (all.length === 0) {
    console.log(`comment gate passed (${checked} files checked)`)
    return
  }
  for (const v of all) {
    console.log(`${v.file}:${v.line} ${v.kind} ${v.measured}>${v.cap} ${v.message ?? ''}`)
  }
  console.error(`comment gate failed: ${all.length} violation(s) in ${checked} files`)
  process.exit(1)
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href
if (isMain) main()

export { checkText }
