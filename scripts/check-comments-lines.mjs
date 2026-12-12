import { codeOfLine, isAttached } from './check-comments-text.mjs'

const BRACE_TYPES = new Set(['BlockStatement', 'ObjectExpression', 'ClassBody', 'SwitchStatement'])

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
  if (loc && BRACE_TYPES.has(type))
    markBraceLines(loc, starts, text, mask, firstBraceOnly, lastBraceStart)
  if (loc && type === 'TemplateLiteral') markTemplateLines(anyNode, templateCont)
  for (const value of Object.values(anyNode)) {
    walkBracesInto(value, starts, text, mask, firstBraceOnly, lastBraceStart, templateCont)
  }
}

/**
 * @param {{ start: { line: number }, end: { line: number } }} loc
 * @param {number[]} starts
 * @param {string} text
 * @param {Uint8Array} mask
 * @param {Set<number>} firstBraceOnly
 * @param {Set<number>} lastBraceStart
 * @returns {void}
 */
function markBraceLines(loc, starts, text, mask, firstBraceOnly, lastBraceStart) {
  if (codeOfLine(loc.start.line, starts, text, mask).trim() === '{')
    firstBraceOnly.add(loc.start.line)
  if (codeOfLine(loc.end.line, starts, text, mask).trim().startsWith('}'))
    lastBraceStart.add(loc.end.line)
}

/**
 * @param {Record<string, unknown>} anyNode
 * @param {Set<number>} templateCont
 * @returns {void}
 */
function markTemplateLines(anyNode, templateCont) {
  const quasis = /** @type {Array<Record<string, unknown>>} */ (anyNode.quasis ?? [])
  for (const q of quasis) {
    const qloc = /** @type {{ start: { line: number }, end: { line: number } } | undefined} */ (
      q.loc
    )
    if (!qloc) continue
    for (let ln = qloc.start.line + 1; ln <= qloc.end.line; ln++) templateCont.add(ln)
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
  let selfAccessor = accessor
  if (type === 'MethodDefinition' || type === 'Property') {
    const kind = typeof anyNode.kind === 'string' ? anyNode.kind : ''
    selfAccessor = kind === 'get' || kind === 'set'
  }
  if (isFn && !selfAccessor) functions.push(anyNode)
  for (const [key, value] of Object.entries(anyNode)) {
    const childAccessor = selfAccessor && key === 'value'
    gatherInto(value, childAccessor, functions)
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
    for (let ln = bodyLoc.start.line + 1; ln < bodyLoc.end.line; ln++) {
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
 * @param {unknown} ast
 * @param {number[]} starts
 * @param {string} text
 * @param {Uint8Array} mask
 * @param {{ line: number, value: string }[]} lines
 * @param {{ linesPerFunction: boolean, linesPerFile: boolean }} group
 * @param {boolean} suppressFileLines
 * @param {Array<Record<string, unknown>>} violations
 * @param {Record<string, unknown>[]} classified
 * @param {Record<string, unknown>[]} targets
 * @returns {void}
 */
function checkLineRules(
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
) {
  const firstBraceOnly = new Set()
  const lastBraceStart = new Set()
  const templateCont = new Set()
  walkBracesInto(ast, starts, text, mask, firstBraceOnly, lastBraceStart, templateCont)
  /** @type {Array<Record<string, unknown>>} */
  const functions = []
  gatherInto(ast, false, functions)
  for (const fn of functions) {
    const counted = countFnLines(
      fn,
      starts,
      text,
      mask,
      lines,
      firstBraceOnly,
      lastBraceStart,
      templateCont,
    )
    if (!counted) continue
    if (
      group.linesPerFunction &&
      counted.count > 100 &&
      !fnSuppressed(fn, classified, text, targets)
    ) {
      violations.push({
        line: counted.first,
        kind: 'lines-per-function',
        measured: counted.count,
        cap: 100,
        message: `function has ${counted.count} counted lines exceeding 100; split the function`,
        offset: /** @type {number} */ (fn.start ?? 0),
      })
    }
  }
  if (!group.linesPerFile) return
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
    /** @type {Record<string, unknown> | null} */
    let hit = null
    for (const t of targets) {
      if (/** @type {number} */ (t.start) > /** @type {number} */ (c.end)) {
        hit = t
        break
      }
    }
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
  const hitStart = /** @type {number} */ (hit.start)
  const hitEnd = /** @type {number} */ (hit.end)
  if (hitStart <= fnStart && fnEnd <= hitEnd) return true
  if (hit.fn && typeof hit.fn === 'object') {
    const hf = /** @type {Record<string, unknown>} */ (hit.fn)
    if (
      /** @type {number} */ (hf.start ?? 0) <= fnStart &&
      fnEnd <= /** @type {number} */ (hf.end ?? 0)
    )
      return true
  }
  return false
}

export { checkLineRules, countFnLines }
