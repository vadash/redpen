import { parse } from 'acorn'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))
const DEFAULT_DIRS = ['src']
const DEFAULT_FILES = ['index.js']
const TOTAL_EXEMPT = new Set(['src/core/types.js', 'src/app/debug-export-types.js'])
const DIRECTIVE_RE = /@ts-[a-z-]+|biome-ignore(?:-all)?\b/u
const TAG_RE = /@[A-Za-z][\w-]*(?:\s|$)/u
const PARAM_RE = /@(?:param|property|arg|argument)\b/u
const LEADING_STAR_RE = /^\s*\*\s?/u
const PARAM_DESC_RE = /^@(?:param|property|arg|argument)\b\s*(?:\{[^}]*\}\s*)?(?:\[[^\]]*\]\s*)?/u
const SPACE_RE = /\s/u
const GAP_COMMENT_RE = /\/\*[\s\S]*?\*\//gu
const GAP_LINE_RE = /\/\/[^\n]*/gu

/**
 * @param {string} text
 * @returns {{ line: number, value: string }[]}
 */
function textLines(text) {
  const out = []
  const parts = text.split('\n')
  for (let i = 0; i < parts.length; i++) out.push({ line: i + 1, value: parts[i] ?? '' })
  return out
}

/**
 * @param {string} text
 * @returns {number[]}
 */
function lineStarts(text) {
  const starts = [0]
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') starts.push(i + 1)
  }
  return starts
}

/**
 * @param {number[]} starts
 * @param {number} offset
 * @returns {number}
 */
function lineAt(starts, offset) {
  let lo = 0
  let hi = starts.length - 1
  while (lo < hi) {
    const mid = Math.floor((lo + hi + 1) / 2)
    if ((starts[mid] ?? 0) <= offset) lo = mid
    else hi = mid - 1
  }
  return lo + 1
}

/**
 * @param {string} trimmed
 * @returns {number} net bracket depth change
 */
function depthDelta(trimmed) {
  let delta = 0
  for (const ch of trimmed) {
    if (ch === '{' || ch === '[' || ch === '(') delta++
    else if (ch === '}' || ch === ']' || ch === ')') delta--
  }
  return delta
}

/**
 * @param {string} line
 * @returns {number}
 */
function paramProse(line) {
  const at = line.search(PARAM_RE)
  if (at < 0) return 0
  const desc = line.slice(at).replace(PARAM_DESC_RE, '').trim()
  return desc.length
}

/**
 * @param {string} raw
 * @param {number} chars
 * @returns {{ kind: 'directive' | 'pure-type' | 'prose', prose: number, chars: number }}
 */
function classifyBlock(raw, chars) {
  const body = raw.slice(2, raw.endsWith('*/') ? -2 : undefined)
  if (DIRECTIVE_RE.test(body)) return { kind: 'directive', prose: 0, chars }
  const lines = body.split('\n').map((l) => l.replace(LEADING_STAR_RE, ''))
  let depth = 0
  let pure = true
  let prose = 0
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    if (depth > 0) {
      depth += depthDelta(trimmed)
      continue
    }
    if (!TAG_RE.test(line)) {
      pure = false
      prose += trimmed.length
      continue
    }
    prose += paramProse(line)
    depth += depthDelta(trimmed)
  }
  const isPure = pure && prose === 0
  return { kind: isPure ? 'pure-type' : 'prose', prose: isPure ? 0 : prose, chars }
}

/**
 * @param {Record<string, unknown>} comment
 * @param {string} text
 * @returns {{ kind: 'directive' | 'pure-type' | 'prose', prose: number, chars: number }}
 */
function classify(comment, text) {
  const raw = text.slice(comment.start, comment.end)
  const chars = raw.length
  let body = raw
  if (raw.startsWith('//')) body = raw.slice(2)
  else if (raw.startsWith('/*')) body = raw.slice(2, raw.endsWith('*/') ? -2 : undefined)
  if (DIRECTIVE_RE.test(body)) return { kind: 'directive', prose: 0, chars }
  if (!raw.startsWith('/*')) return { kind: 'prose', prose: body.trim().length, chars }
  return classifyBlock(raw, chars)
}

/**
 * @param {unknown} node
 * @returns {boolean}
 */
function isFunctionNode(node) {
  return (
    typeof node === 'object' &&
    node !== null &&
    /** @type {{ type?: string }} */ (
      node.type === 'FunctionDeclaration' ||
        /** @type {{ type?: string }} */ (node).type === 'FunctionExpression' ||
        /** @type {{ type?: string }} */ (node).type === 'ArrowFunctionExpression'
    )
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
  if (dType === 'FunctionDeclaration' || dType === 'ClassDeclaration') {
    targets.push({
      start: anyNode.start,
      end: anyNode.end,
      fn: dType === 'FunctionDeclaration' ? d : null,
    })
  } else if (dType === 'VariableDeclaration') {
    for (const dec of /** @type {Record<string, unknown>[]} */ (d.declarations ?? [])) {
      if (isFunctionNode(dec.init))
        targets.push({ start: anyNode.start, end: anyNode.end, fn: dec.init })
    }
  } else {
    collectTargets(decl, targets)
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
 * @param {Record<string, unknown>} anyNode
 * @param {Record<string, unknown>[]} targets
 * @returns {void}
 */
function collectMethod(anyNode, targets) {
  const value = /** @type {Record<string, unknown>} */ (anyNode.value)
  const key = /** @type {Record<string, unknown>} */ (anyNode.key)
  const kind = typeof anyNode.kind === 'string' ? anyNode.kind : 'method'
  const isAccessor = kind === 'get' || kind === 'set'
  const start = isAccessor ? (anyNode.start ?? value.start) : (key.start ?? anyNode.start)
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
 * @param {unknown} node
 * @param {Record<string, unknown>[]} targets
 * @returns {void}
 */
function collectTargets(node, targets) {
  if (!node || typeof node !== 'object') return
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
 * @param {string} text
 * @param {Record<string, unknown>} a
 * @param {Record<string, unknown>} b
 * @returns {boolean}
 */
function isAttached(text, a, b) {
  if (!a || !b) return false
  const gap = text.slice(/** @type {number} */ (a.end), /** @type {number} */ (b.start))
  const rest = gap.replace(GAP_COMMENT_RE, '').replace(GAP_LINE_RE, '')
  return rest.trim() === ''
}

/**
 * @param {Record<string, unknown>[]} targets
 * @param {Record<string, unknown>} c
 * @returns {Record<string, unknown> | null}
 */
function nextTarget(targets, c) {
  for (const t of targets) {
    if (/** @type {number} */ (t.start) > /** @type {number} */ (c.end)) return t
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
  const info = /** @type {{ kind: string, prose: number, chars: number }} */ (c.info)
  if (info.kind === 'directive')
    return { total: 0, fileHeaderProse: 0, fileHeaderLine: line, counted: false }
  if (info.kind === 'pure-type')
    return { total: info.chars, fileHeaderProse: 0, fileHeaderLine: line, counted: false }
  const start = /** @type {number} */ (c.start)
  if (start < firstStart) {
    return { total: info.prose, fileHeaderProse: info.prose, fileHeaderLine: line, counted: true }
  }
  const next = nextTarget(targets, c)
  if (next && isAttached(text, c, next)) {
    addHeaderProse(next, info.prose, line, start, violations)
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
 * @param {number} offset
 * @param {Array<Record<string, unknown>>} violations
 * @returns {void}
 */
function addHeaderProse(next, prose, line, offset, violations) {
  const sum = /** @type {number} */ (next._header ?? 0) + prose
  next._header = sum
  next._headerLine = next._headerLine ?? line
  if (sum > 300) {
    violations.push({
      line: /** @type {number} */ (next._headerLine),
      kind: 'function-header',
      measured: sum,
      cap: 300,
      message: `function header prose ${sum} chars exceeds 300; shorten or trim the description`,
      offset,
    })
  }
}

/**
 * @param {Record<string, unknown>[]} comments
 * @param {number[]} starts
 * @param {string} text
 * @returns {Uint8Array}
 */
function commentMaskOf(comments, starts, text) {
  void starts
  const mask = new Uint8Array(text.length)
  for (const c of comments) {
    for (let i = /** @type {number} */ (c.start); i < /** @type {number} */ (c.end); i++)
      mask[i] = 1
  }
  return mask
}

/**
 * @param {string} text
 * @param {Uint8Array} mask
 * @returns {number}
 */
function codeCharCount(text, mask) {
  let count = 0
  for (let i = 0; i < text.length; i++) {
    if (mask[i]) continue
    if (!SPACE_RE.test(text[i] ?? '')) count++
  }
  return count
}

/**
 * @param {number} ln
 * @param {number[]} starts
 * @param {string} text
 * @param {Uint8Array} mask
 * @returns {string}
 */
function codeOfLine(ln, starts, text, mask) {
  let out = ''
  const from = starts[ln - 1] ?? 0
  const to = (starts[ln] ?? text.length + 1) - 1
  for (let i = from; i < to && i < text.length; i++) {
    if (!mask[i]) out += text[i]
  }
  return out
}

/**
 * @param {unknown} node
 * @param {number[]} starts
 * @param {string} text
 * @param {Uint8Array} mask
 * @param {Set<number>} firstBraceOnly
 * @param {Set<number>} lastBraceStart
 * @param {Set<number>} templateCont
 * @returns {void}
 */
function walkBracesInto(node, starts, text, mask, firstBraceOnly, lastBraceStart, templateCont) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const item of node)
      walkBracesInto(item, starts, text, mask, firstBraceOnly, lastBraceStart, templateCont)
    return
  }
  const anyNode = /** @type {Record<string, unknown>} */ (node)
  const type = typeof anyNode.type === 'string' ? anyNode.type : ''
  const loc = /** @type {{ start: { line: number }, end: { line: number } } | undefined} */ (
    anyNode.loc
  )
  if (
    loc &&
    (type === 'BlockStatement' ||
      type === 'ObjectExpression' ||
      type === 'ClassBody' ||
      type === 'SwitchStatement')
  ) {
    if (codeOfLine(loc.start.line, starts, text, mask).trim() === '{')
      firstBraceOnly.add(loc.start.line)
    if (codeOfLine(loc.end.line, starts, text, mask).trim().startsWith('}'))
      lastBraceStart.add(loc.end.line)
  }
  if (loc && type === 'TemplateLiteral') {
    for (let ln = loc.start.line + 1; ln <= loc.end.line; ln++) templateCont.add(ln)
  }
  for (const value of Object.values(anyNode)) {
    walkBracesInto(value, starts, text, mask, firstBraceOnly, lastBraceStart, templateCont)
  }
}

/**
 * @param {number} ln
 * @param {{ line: number, value: string }[]} lines
 * @param {number[]} starts
 * @param {string} text
 * @param {Uint8Array} mask
 * @param {Set<number>} firstBraceOnly
 * @param {Set<number>} lastBraceStart
 * @param {Set<number>} templateCont
 * @returns {boolean}
 */
function isFreeLine(ln, lines, starts, text, mask, firstBraceOnly, lastBraceStart, templateCont) {
  const raw = lines[ln - 1]?.value ?? ''
  if (raw.trim() === '') return true
  if (codeOfLine(ln, starts, text, mask).trim() === '') return true
  if (firstBraceOnly.has(ln) || lastBraceStart.has(ln) || templateCont.has(ln)) return true
  return false
}

/**
 * @param {unknown} node
 * @param {boolean} accessor
 * @param {Array<Record<string, unknown>>} functions
 * @returns {void}
 */
function gatherInto(node, accessor, functions) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const item of node) gatherInto(item, accessor, functions)
    return
  }
  const anyNode = /** @type {Record<string, unknown>} */ (node)
  const type = typeof anyNode.type === 'string' ? anyNode.type : ''
  const isFn =
    type === 'FunctionDeclaration' ||
    type === 'FunctionExpression' ||
    type === 'ArrowFunctionExpression'
  let nextAccessor = accessor
  if (type === 'MethodDefinition' || type === 'Property') {
    const kind = typeof anyNode.kind === 'string' ? anyNode.kind : ''
    nextAccessor = kind === 'get' || kind === 'set'
  }
  if (isFn && !nextAccessor) functions.push(anyNode)
  for (const value of Object.values(anyNode)) gatherInto(value, nextAccessor, functions)
}

/**
 * @param {Record<string, unknown>} fn
 * @param {Record<string, unknown>[]} classified
 * @param {string} text
 * @param {Record<string, unknown>[]} targets
 * @returns {boolean}
 */
function fnSuppressed(fn, classified, text, targets) {
  for (const c of classified) {
    const info = /** @type {{ kind: string }} */ (c.info)
    if (info.kind !== 'directive') continue
    const raw = text.slice(/** @type {number} */ (c.start), /** @type {number} */ (c.end))
    if (!raw.includes('biome-ignore-all') && !raw.includes('noExcessiveLinesPerFunction')) continue
    const hit = nextTarget(targets, c)
    if (!hit || !isAttached(text, c, hit)) continue
    if (suppressionHits(hit, fn)) return true
  }
  return false
}

/**
 * @param {Record<string, unknown>} hit
 * @param {Record<string, unknown>} fn
 * @returns {boolean}
 */
function suppressionHits(hit, fn) {
  if (hit.fn === fn) return true
  const fnStart = /** @type {number} */ (fn.start ?? 0)
  const fnEnd = /** @type {number} */ (fn.end ?? 0)
  if (/** @type {number} */ (hit.start) <= fnStart && fnEnd <= /** @type {number} */ (hit.end))
    return true
  if (hit.fn && typeof hit.fn === 'object') {
    const hf = /** @type {Record<string, unknown>} */ (hit.fn)
    if ((hf.start ?? 0) <= fnStart && fnEnd <= (hf.end ?? 0)) return true
  }
  return false
}

/**
 * @param {Record<string, unknown>} fn
 * @param {number[]} starts
 * @param {string} text
 * @param {Uint8Array} mask
 * @param {{ line: number, value: string }[]} lines
 * @param {Set<number>} firstBraceOnly
 * @param {Set<number>} lastBraceStart
 * @param {Set<number>} templateCont
 * @returns {{ count: number, first: number } | null}
 */
function countFnLines(fn, starts, text, mask, lines, firstBraceOnly, lastBraceStart, templateCont) {
  const body = /** @type {Record<string, unknown>} */ (fn.body)
  if (!body) return null
  const bodyType = typeof body.type === 'string' ? body.type : ''
  const loc = /** @type {{ start: { line: number }, end: { line: number } } | undefined} */ (fn.loc)
  const bodyLoc = /** @type {{ start: { line: number }, end: { line: number } } | undefined} */ (
    body.loc
  )
  if (!loc || !bodyLoc) return null
  let count = 0
  let first = loc.start.line
  if (bodyType === 'BlockStatement') {
    for (let ln = loc.start.line + 1; ln < bodyLoc.end.line; ln++) {
      if (!isFreeLine(ln, lines, starts, text, mask, firstBraceOnly, lastBraceStart, templateCont))
        count++
    }
    first = loc.start.line
  } else {
    for (let ln = bodyLoc.start.line; ln < bodyLoc.end.line; ln++) {
      if (!isFreeLine(ln, lines, starts, text, mask, firstBraceOnly, lastBraceStart, templateCont))
        count++
    }
    first = bodyLoc.start.line
  }
  return { count, first }
}

/**
 * @param {Record<string, unknown>[]} classified
 * @param {number} firstStart
 * @param {number[]} starts
 * @param {Record<string, unknown>[]} targets
 * @param {string} text
 * @param {Array<Record<string, unknown>>} violations
 * @returns {{ total: number, fileHeaderProse: number, fileHeaderLine: number, counted: boolean }}
 */
function placeAll(classified, firstStart, starts, targets, text, violations) {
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
  return { total, fileHeaderProse, fileHeaderLine, counted }
}

/**
 * @param {string} normalized
 * @param {number} total
 * @param {number} codeChars
 * @param {Array<Record<string, unknown>>} violations
 * @returns {void}
 */
function checkTotal(normalized, total, codeChars, violations) {
  if (TOTAL_EXEMPT.has(normalized)) return
  const cap = Math.floor(1200 + 0.15 * codeChars)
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
 * @param {Record<string, unknown>} fn
 * @param {number[]} starts
 * @param {string} text
 * @param {Uint8Array} mask
 * @param {{ line: number, value: string }[]} lines
 * @param {Set<number>} firstBraceOnly
 * @param {Set<number>} lastBraceStart
 * @param {Set<number>} templateCont
 * @param {Record<string, unknown>[]} classified
 * @param {Record<string, unknown>[]} targets
 * @param {Array<Record<string, unknown>>} violations
 * @returns {void}
 */
function checkOneFunction(
  fn,
  starts,
  text,
  mask,
  lines,
  firstBraceOnly,
  lastBraceStart,
  templateCont,
  classified,
  targets,
  violations,
) {
  const countedFn = countFnLines(
    fn,
    starts,
    text,
    mask,
    lines,
    firstBraceOnly,
    lastBraceStart,
    templateCont,
  )
  if (!countedFn) return
  if (countedFn.count > 100 && !fnSuppressed(fn, classified, text, targets)) {
    violations.push({
      line: countedFn.first,
      kind: 'lines-per-function',
      measured: countedFn.count,
      cap: 100,
      message: `function has ${countedFn.count} counted lines exceeding 100; split the function`,
      offset: /** @type {number} */ (fn.start ?? 0),
    })
  }
}

/**
 * @param {string} text
 * @param {string} relPath
 * @returns {Array<Record<string, unknown>>}
 */
function checkTextImpl(text, relPath) {
  const normalized = relPath.split(sep).join('/')
  /** @type {Record<string, unknown>[]} */
  const comments = []
  let ast
  try {
    ast = parse(text, {
      ecmaVersion: 'latest',
      sourceType: 'module',
      locations: true,
      ranges: true,
      onComment: comments,
    })
  } catch {
    return [
      { line: 1, kind: 'placement', measured: 0, cap: 0, message: 'unparseable file', offset: 0 },
    ]
  }
  comments.sort((a, b) => (a.start ?? 0) - (b.start ?? 0))
  const starts = lineStarts(text)
  const lines = textLines(text)
  /** @type {Record<string, unknown>[]} */
  const targets = []
  collectTargets(/** @type {Record<string, unknown>} */ (ast), targets)
  targets.sort((a, b) => (a.start ?? 0) - (b.start ?? 0))
  const firstStatement = /** @type {Record<string, unknown>} */ (ast.body?.[0] ?? {})
  const firstStart = typeof firstStatement.start === 'number' ? firstStatement.start : text.length
  const classified = comments.map((c) => ({ ...c, info: classify(c, text) }))
  const suppressFileLines = fileLinesSuppressed(classified, text)
  /** @type {Array<Record<string, unknown>>} */
  const violations = []
  const placedAll = placeAll(classified, firstStart, starts, targets, text, violations)
  const { total, fileHeaderProse, fileHeaderLine } = placedAll
  if (fileHeaderProse > 400) {
    violations.push({
      line: fileHeaderLine,
      kind: 'file-header',
      measured: fileHeaderProse,
      cap: 400,
      message: `file header prose ${fileHeaderProse} chars exceeds 400; shorten the header`,
      offset: 0,
    })
  }
  const mask = commentMaskOf(comments, starts, text)
  checkTotal(normalized, total, codeCharCount(text, mask), violations)
  const firstBraceOnly = new Set()
  const lastBraceStart = new Set()
  const templateCont = new Set()
  walkBracesInto(ast, starts, text, mask, firstBraceOnly, lastBraceStart, templateCont)
  /** @type {Array<Record<string, unknown>>} */
  const functions = []
  gatherInto(ast, false, functions)
  for (const fn of functions) {
    checkOneFunction(
      fn,
      starts,
      text,
      mask,
      lines,
      firstBraceOnly,
      lastBraceStart,
      templateCont,
      classified,
      targets,
      violations,
    )
  }
  const isLists = normalized.startsWith('src/lists/')
  if (!isLists) {
    let count = 0
    for (const { line } of lines) {
      if (isFreeLine(line, lines, starts, text, mask, firstBraceOnly, lastBraceStart, templateCont))
        continue
      count++
    }
    if (count > 1500 && !suppressFileLines) {
      violations.push({
        line: 1,
        kind: 'lines-per-file',
        measured: count,
        cap: 1500,
        message: `file has ${count} counted lines exceeding 1500; split the file`,
        offset: 0,
      })
    }
  }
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
      out.push(arg)
      continue
    }
    if (st.isDirectory()) pushDir(full)
    else out.push(relative(ROOT, full).split(sep).join('/'))
  }
  return out.sort()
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
    } catch {
      continue
    }
    checked++
    for (const v of checkTextImpl(text, rel)) all.push({ ...v, file: rel })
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

/** @param {string} _text @param {string} _relPath @returns {Array<Record<string, unknown>>} */
export function checkText(_text, _relPath) {
  return checkTextImpl(_text, _relPath)
}
