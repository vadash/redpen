import { parse } from '@babel/parser'
import { classify } from './classify.mjs'
import { DEFAULT_CONFIG } from './defaults.mjs'
import { countTokens } from './tokens.mjs'

const GAP_COMMENT_RE = /\/\*[\s\S]*?\*\//gu
const GAP_LINE_RE = /\/\/[^\n]*/gu
const LEADING_WS_RE = /^\s*/u
const SPACE_RE = /\s/u

/**
 * @typedef {{ file: string, line: number, column: number, level: string, id: string, message: string, offset: number }} Violation
 * @typedef {{ tag: string, line: number, offset: number, proseTokens: number, hasProse: boolean }} TagInfo
 * @typedef {{ start: number, end: number, declared: boolean, attachedOffset: number, headerTokens: number, headerOffset: number, headerLines: number, headerLineOffset: number }} Target
 * @typedef {{ start: number, end: number, info: { kind: string, proseTokens: number, tags: TagInfo[] } }} Classified
 * @typedef {{ rules: Record<string, unknown>, patterns: Record<string, unknown>, limits: Record<string, unknown>, classify: Record<string, unknown> }} ResolvedConfig
 * @typedef {{ file: string, starts: number[], resolved: ResolvedConfig, text: string, classified: Classified[], targets: Target[], comments: Array<{ start: number, end: number }>, firstStart: number, violations: Violation[] }} EngineContext
 */

/** @param {unknown} value @param {string} fallback @returns {string} */
function levelOf(value, fallback) {
  if (value === 'off' || value === 'error' || value === 'warn') return value
  return fallback
}

/** @param {unknown} patternsIn @returns {Record<string, unknown>} */
function resolvePatterns(patternsIn) {
  const defaults = /** @type {Record<string, unknown>} */ (
    /** @type {unknown} */ (DEFAULT_CONFIG.patterns)
  )
  const user =
    patternsIn && typeof patternsIn === 'object'
      ? /** @type {Record<string, unknown>} */ (patternsIn)
      : {}
  /** @type {Record<string, unknown>} */
  const out = { ...defaults }
  for (const [id, entry] of Object.entries(user)) {
    const base = defaults[id]
    out[id] =
      entry && typeof entry === 'object' && base && typeof base === 'object'
        ? {
            .../** @type {Record<string, unknown>} */ (base),
            .../** @type {Record<string, unknown>} */ (entry),
          }
        : entry
  }
  return out
}

/** @param {unknown} config @returns {ResolvedConfig} */
function resolveConfig(config) {
  const c = /** @type {Record<string, unknown>} */ (config ?? {})
  const limitsIn = /** @type {Record<string, unknown>} */ (c.limits ?? {})
  const budgetIn = /** @type {Record<string, unknown>} */ (limitsIn.commentBudget ?? {})
  const defaults = /** @type {Record<string, unknown>} */ (
    /** @type {unknown} */ (DEFAULT_CONFIG.limits)
  )
  const defaultBudget = /** @type {Record<string, unknown>} */ (defaults.commentBudget)
  return {
    rules: { ...DEFAULT_CONFIG.rules, .../** @type {Record<string, unknown>} */ (c.rules ?? {}) },
    patterns: resolvePatterns(c.patterns),
    classify: {
      .../** @type {Record<string, unknown>} */ (DEFAULT_CONFIG.classify),
      .../** @type {Record<string, unknown>} */ (c.classify ?? {}),
    },
    limits: {
      fileHeaderTokens: limitsIn.fileHeaderTokens ?? defaults.fileHeaderTokens,
      functionHeaderTokens: limitsIn.functionHeaderTokens ?? defaults.functionHeaderTokens,
      tagProseMinTokens: limitsIn.tagProseMinTokens ?? defaults.tagProseMinTokens,
      headerLines: limitsIn.headerLines ?? defaults.headerLines,
      commentRunLines: limitsIn.commentRunLines ?? defaults.commentRunLines,
      commentWidth: limitsIn.commentWidth ?? defaults.commentWidth,
      commentBudget: {
        base: budgetIn.base ?? defaultBudget.base,
        ratio: budgetIn.ratio ?? defaultBudget.ratio,
      },
    },
  }
}

/** @param {string} relPath @returns {import('@babel/parser').ParserPlugin[]} */
function pluginsForPath(relPath) {
  const lower = relPath.toLowerCase()
  if (lower.endsWith('.tsx')) return ['typescript', 'jsx']
  if (lower.endsWith('.ts') || lower.endsWith('.mts') || lower.endsWith('.cts'))
    return ['typescript']
  if (lower.endsWith('.jsx')) return ['jsx']
  return []
}

/** @param {string} text @returns {number[]} */
function lineStarts(text) {
  const starts = [0]
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1)
  return starts
}

/** @param {number[]} starts @param {number} offset @returns {number} */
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

/** @param {string} file @param {number[]} starts @param {number} offset @param {string} level @param {string} id @param {string} message @returns {Violation} */
function violationAt(file, starts, offset, level, id, message) {
  const line = lineAt(starts, offset)
  return {
    file,
    line,
    column: offset - (starts[line - 1] ?? 0) + 1,
    level,
    id,
    message,
    offset,
  }
}

/** @param {unknown} node @returns {boolean} */
function isFunctionNode(node) {
  if (!node || typeof node !== 'object') return false
  const { type } = /** @type {{ type?: unknown }} */ (node)
  return (
    type === 'FunctionDeclaration' ||
    type === 'FunctionExpression' ||
    type === 'ArrowFunctionExpression' ||
    type === 'ClassMethod' ||
    type === 'ObjectMethod' ||
    type === 'MethodDefinition'
  )
}

/** @param {Record<string, unknown>} node @returns {string} */
function nodeType(node) {
  return typeof node.type === 'string' ? node.type : ''
}

/** @param {Target[]} targets @param {number} start @param {number} end @param {boolean} declared @returns {void} */
function pushTarget(targets, start, end, declared) {
  targets.push({
    start,
    end,
    declared,
    attachedOffset: -1,
    headerTokens: 0,
    headerOffset: -1,
    headerLines: 0,
    headerLineOffset: -1,
  })
}

/** @param {unknown} fnNode @param {Target[]} targets @returns {void} */
function collectFromFunction(fnNode, targets) {
  if (!fnNode || typeof fnNode !== 'object') return
  const fn = /** @type {Record<string, unknown>} */ (fnNode)
  if (Array.isArray(fn.params)) for (const p of fn.params) collect(p, targets)
  if (fn.body) collect(fn.body, targets)
}

/** @param {Record<string, unknown>} holder @param {number} start @param {number} end @param {Target[]} targets @returns {void} */
function collectVarDecl(holder, start, end, targets) {
  const decls = /** @type {Array<Record<string, unknown>>} */ (holder.declarations ?? [])
  if (decls.some((dec) => isFunctionNode(dec.init))) pushTarget(targets, start, end, true)
  for (const dec of decls) {
    if (dec.id) collect(dec.id, targets)
    if (dec.init) collect(dec.init, targets)
  }
}

/** @param {Record<string, unknown>} classNode @param {Target[]} targets @returns {void} */
function collectClassBody(classNode, targets) {
  const body = /** @type {Record<string, unknown> | undefined} */ (classNode.body)
  const elements = /** @type {Array<Record<string, unknown>>} */ (body?.body ?? [])
  for (const el of elements) collect(el, targets)
}

/** @param {Record<string, unknown>} node @param {Target[]} targets @returns {void} */
function collectMethod(node, targets) {
  const start = /** @type {number} */ (node.start ?? 0)
  const valueNode = /** @type {Record<string, unknown> | undefined} */ (node.value)
  const rawEnd = node.end ?? valueNode?.end
  pushTarget(targets, start, /** @type {number} */ (rawEnd ?? start), true)
  const fn = nodeType(node) === 'MethodDefinition' ? node.value : node
  collectFromFunction(fn, targets)
}

/** @param {Record<string, unknown>} node @param {Target[]} targets @returns {void} */
function collectProperty(node, targets) {
  if (isFunctionNode(node.value)) {
    const declared = nodeType(node) === 'ClassProperty' || nodeType(node) === 'PropertyDefinition'
    pushTarget(
      targets,
      /** @type {number} */ (node.start ?? 0),
      /** @type {number} */ (node.end ?? 0),
      declared,
    )
  }
  if (node.key) collect(node.key, targets)
  if (node.value) collect(node.value, targets)
}

/** @param {Record<string, unknown>} node @param {Target[]} targets @returns {void} */
function collectExport(node, targets) {
  const decl = /** @type {Record<string, unknown> | undefined} */ (node.declaration)
  if (!decl) return
  const type = nodeType(decl)
  const start = /** @type {number} */ (node.start ?? decl.start ?? 0)
  const end = /** @type {number} */ (node.end ?? decl.end ?? start)
  if (type === 'FunctionDeclaration' || isFunctionNode(decl)) {
    pushTarget(targets, start, end, true)
    collectFromFunction(decl, targets)
  } else if (type === 'VariableDeclaration') {
    collectVarDecl(decl, start, end, targets)
  } else if (type === 'ClassDeclaration' || type === 'ClassExpression') {
    collectClassBody(decl, targets)
  } else {
    collect(decl, targets)
  }
}

/** @param {Record<string, unknown>} node @param {Target[]} targets @returns {void} */
function walkChildren(node, targets) {
  for (const [key, value] of Object.entries(node)) {
    if (key === 'loc' || key === 'range' || key.endsWith('Comments')) continue
    if (Array.isArray(value)) collect(value, targets)
    else if (value && typeof value === 'object' && 'type' in value) collect(value, targets)
  }
}

const EXPR_FUNCTION_TYPES = new Set(['FunctionExpression', 'ArrowFunctionExpression'])
const CLASS_TYPES = new Set(['ClassDeclaration', 'ClassExpression'])
const METHOD_TYPES = new Set(['ClassMethod', 'ObjectMethod', 'MethodDefinition'])
const PROPERTY_TYPES = new Set([
  'ClassProperty',
  'PropertyDefinition',
  'ObjectProperty',
  'Property',
])
const EXPORT_TYPES = new Set(['ExportNamedDeclaration', 'ExportDefaultDeclaration'])

/** @param {unknown} node @param {Target[]} targets @returns {void} */
function collect(node, targets) {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const item of node) collect(item, targets)
    return
  }
  const anyNode = /** @type {Record<string, unknown>} */ (node)
  const type = nodeType(anyNode)
  if (!type) return
  if (type === 'FunctionDeclaration') {
    pushTarget(
      targets,
      /** @type {number} */ (anyNode.start ?? 0),
      /** @type {number} */ (anyNode.end ?? 0),
      true,
    )
    collectFromFunction(anyNode, targets)
    return
  }
  if (EXPR_FUNCTION_TYPES.has(type)) {
    collectFromFunction(anyNode, targets)
    return
  }
  if (type === 'VariableDeclaration') {
    collectVarDecl(
      anyNode,
      /** @type {number} */ (anyNode.start ?? 0),
      /** @type {number} */ (anyNode.end ?? 0),
      targets,
    )
    return
  }
  if (CLASS_TYPES.has(type)) {
    collectClassBody(anyNode, targets)
    return
  }
  if (METHOD_TYPES.has(type)) {
    collectMethod(anyNode, targets)
    return
  }
  if (PROPERTY_TYPES.has(type)) {
    collectProperty(anyNode, targets)
    return
  }
  if (EXPORT_TYPES.has(type)) {
    collectExport(anyNode, targets)
    return
  }
  walkChildren(anyNode, targets)
}

/** @param {string} s @returns {string} */
function maskTypes(s) {
  let depth = 0
  let out = ''
  for (let i = 0; i < s.length; i++) {
    const ch = s[i] ?? ''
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

/** @param {string} text @param {{ end: number }} a @param {{ start: number }} b @returns {boolean} */
function isAttached(text, a, b) {
  const gap = text.slice(a.end, b.start)
  const rest = gap.replace(GAP_COMMENT_RE, '').replace(GAP_LINE_RE, '')
  return rest.trim() === ''
}

/** @param {string} text @param {Array<{ start: number, end: number }>} comments @returns {number} */
function codeTokensOf(text, comments) {
  let masked = ''
  let cursor = 0
  for (const c of comments) {
    masked += text.slice(cursor, c.start) + ' '.repeat(Math.max(0, c.end - c.start))
    cursor = c.end
  }
  masked += text.slice(cursor)
  return countTokens(masked)
}

/**
 * @param {string} text
 * @param {string} file
 * @returns {{ parsed: Record<string, unknown> } | { error: Violation }}
 */
function parseFile(text, file) {
  try {
    const parsed = parse(text, {
      sourceType: 'unambiguous',
      attachComment: true,
      plugins: pluginsForPath(file),
    })
    return { parsed: /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (parsed)) }
  } catch (err) {
    const e =
      /** @type {{ message?: unknown, loc?: { line?: number, column?: number, index?: number }, pos?: number }} */ (
        err
      )
    const [message] = String(e.message ?? err).split('\n')
    const offset = typeof e.pos === 'number' ? e.pos : (e.loc?.index ?? 0)
    return {
      error: {
        file,
        line: e.loc?.line ?? 1,
        column: (e.loc?.column ?? 0) + 1,
        level: 'error',
        id: 'parse',
        message: `unparseable file: ${message}`,
        offset,
      },
    }
  }
}

/**
 * @typedef {{ id: string, level: string, message: string, re: RegExp }} CompiledPattern
 * @param {Record<string, unknown>} patterns
 * @returns {CompiledPattern[]}
 */
function compilePatterns(patterns) {
  /** @type {CompiledPattern[]} */
  const defs = []
  for (const [id, rawEntry] of Object.entries(patterns)) {
    if (!rawEntry || typeof rawEntry !== 'object') continue
    const entry = /** @type {Record<string, unknown>} */ (rawEntry)
    const level = levelOf(entry.level, 'error')
    if (level === 'off') continue
    if (typeof entry.pattern !== 'string' || entry.pattern === '') continue
    defs.push({
      id,
      level,
      message: typeof entry.message === 'string' ? entry.message : '',
      re: new RegExp(entry.pattern, /** @type {string | undefined} */ (entry.flags)),
    })
  }
  return defs
}

/** @param {EngineContext} ctx @returns {void} */
function checkPatterns(ctx) {
  const defs = compilePatterns(ctx.resolved.patterns)
  for (const c of ctx.classified) {
    const searched = maskTypes(ctx.text.slice(c.start, c.end))
    for (const def of defs) {
      def.re.lastIndex = 0
      const match = def.re.exec(searched)
      if (!match) continue
      ctx.violations.push(
        violationAt(
          ctx.file,
          ctx.starts,
          c.start + match.index,
          def.level,
          `patterns.${def.id}`,
          def.message.replaceAll('{match}', match[0]),
        ),
      )
    }
  }
}

/** @param {EngineContext} ctx @param {Classified} c @returns {Target | undefined} */
function attachedTarget(ctx, c) {
  const next = ctx.targets.find((t) => t.start > c.end)
  return next !== undefined && isAttached(ctx.text, c, next) ? next : undefined
}

/** @param {EngineContext} ctx @returns {{ total: number, fileHeaderTokens: number, fileHeaderOffset: number }} */
function placeComments(ctx) {
  let total = 0
  let fileHeaderTokens = 0
  let fileHeaderOffset = -1
  const placementLevel = levelOf(ctx.resolved.rules.placement, 'error')
  for (const c of ctx.classified) {
    const target = attachedTarget(ctx, c)
    if (target && c.info.kind !== 'directive') target.attachedOffset = c.start
    if (c.info.kind !== 'prose') continue
    total += c.info.proseTokens
    if (c.start < ctx.firstStart) {
      if (fileHeaderOffset < 0) fileHeaderOffset = c.start
      fileHeaderTokens += c.info.proseTokens
      continue
    }
    if (target) {
      if (target.headerOffset < 0) target.headerOffset = c.start
      target.headerTokens += c.info.proseTokens
      continue
    }
    if (placementLevel !== 'off') {
      ctx.violations.push(
        violationAt(
          ctx.file,
          ctx.starts,
          c.start,
          placementLevel,
          'placement',
          'prose comment not allowed here; move it to a file header or a function header',
        ),
      )
    }
  }
  return { total, fileHeaderTokens, fileHeaderOffset }
}

/** @param {EngineContext} ctx @param {number} measured @param {number} offset @returns {void} */
function checkFileHeader(ctx, measured, offset) {
  const level = levelOf(ctx.resolved.rules['file-header'], 'error')
  const cap = /** @type {number} */ (ctx.resolved.limits.fileHeaderTokens)
  if (level === 'off' || measured <= cap) return
  ctx.violations.push(
    violationAt(
      ctx.file,
      ctx.starts,
      Math.max(offset, 0),
      level,
      'file-header',
      `file header prose ${measured} tokens exceeds ${cap}; shorten the header`,
    ),
  )
}

/** @param {EngineContext} ctx @returns {void} */
function checkFunctionHeaders(ctx) {
  const level = levelOf(ctx.resolved.rules['function-header'], 'error')
  const cap = /** @type {number} */ (ctx.resolved.limits.functionHeaderTokens)
  if (level === 'off') return
  for (const t of ctx.targets) {
    if (t.headerTokens <= cap) continue
    ctx.violations.push(
      violationAt(
        ctx.file,
        ctx.starts,
        t.headerOffset >= 0 ? t.headerOffset : t.start,
        level,
        'function-header',
        `function header prose ${t.headerTokens} tokens exceeds ${cap}; shorten or trim the description`,
      ),
    )
  }
}

/** @param {EngineContext} ctx @returns {void} */
function checkMissingFunctionHeaders(ctx) {
  const level = levelOf(ctx.resolved.rules['missing-function-header'], 'off')
  if (level === 'off') return
  for (const t of ctx.targets) {
    if (!t.declared || t.attachedOffset >= 0) continue
    ctx.violations.push(
      violationAt(
        ctx.file,
        ctx.starts,
        t.start,
        level,
        'missing-function-header',
        'function has no header; add a comment above it',
      ),
    )
  }
}

/**
 * @param {EngineContext} ctx @param {number} total @returns {void}
 */
function checkBudget(ctx, total) {
  const level = levelOf(ctx.resolved.rules.budget, 'error')
  if (level === 'off') return
  const budget = /** @type {{ base: number, ratio: number }} */ (ctx.resolved.limits.commentBudget)
  const codeTokens = codeTokensOf(ctx.text, ctx.comments)
  const cap = Math.floor(budget.base + budget.ratio * codeTokens)
  if (total <= cap) return
  ctx.violations.push({
    file: ctx.file,
    line: 1,
    column: 1,
    level,
    id: 'budget',
    message: `comment tokens ${total} exceeds ${cap}; trim comments or add code`,
    offset: 0,
  })
}

/** @param {string} line @returns {string} */
function blockContent(line) {
  const noLead = line.replace(LEADING_WS_RE, '')
  if (!noLead.startsWith('*')) return noLead
  const afterStar = noLead.slice(1)
  return afterStar.startsWith(' ') ? afterStar.slice(1) : afterStar
}

/**
 * @param {string} text
 * @param {{ start: number, end: number }} c
 * @returns {Array<{ content: string, offset: number }>}
 */
function contentLines(text, c) {
  const raw = text.slice(c.start, c.end)
  if (raw.startsWith('//')) {
    const body = raw.slice(2)
    const content = body.startsWith(' ') ? body.slice(1) : body
    return [{ content, offset: c.start }]
  }
  const bodyStart = c.start + 2
  const body = text.slice(bodyStart, raw.endsWith('*/') ? c.end - 2 : c.end)
  /** @type {Array<{ content: string, offset: number }>} */
  const lines = []
  let offset = bodyStart
  const parts = body.split('\n')
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i] ?? ''
    lines.push({ content: blockContent(part), offset: i === 0 ? c.start : offset })
    offset += part.length + 1
  }
  return lines
}

/** @param {string} text @param {{ start: number, end: number }} c @returns {number} */
function countedLines(text, c) {
  return contentLines(text, c).filter((line) => line.content.trim() !== '').length
}

/** @param {EngineContext} ctx @param {string} level @param {string} id @param {number} measured @param {number} cap @param {number} offset @param {string} message @returns {void} */
function emitOverCap(ctx, level, id, measured, cap, offset, message) {
  if (measured <= cap) return
  ctx.violations.push(violationAt(ctx.file, ctx.starts, offset, level, id, message))
}
/** @param {EngineContext} ctx @returns {void} */
function checkHeaderLines(ctx) {
  const level = levelOf(ctx.resolved.rules['header-lines'], 'off')
  if (level === 'off') return
  const cap = /** @type {number} */ (ctx.resolved.limits.headerLines)
  let fileLines = 0
  let fileOffset = -1
  for (const c of ctx.classified) {
    if (c.info.kind !== 'prose') continue
    const lines = countedLines(ctx.text, c)
    if (lines === 0) continue
    if (c.start < ctx.firstStart) {
      if (fileOffset < 0) fileOffset = c.start
      fileLines += lines
      continue
    }
    const target = ctx.targets.find((t) => t.start > c.end && isAttached(ctx.text, c, t))
    if (!target) continue
    if (target.headerLineOffset < 0) target.headerLineOffset = c.start
    target.headerLines += lines
  }
  const fileMessage = `header lines ${fileLines} exceeds cap ${cap}; shorten the header`
  emitOverCap(ctx, level, 'header-lines', fileLines, cap, Math.max(fileOffset, 0), fileMessage)
  for (const t of ctx.targets) {
    const offset = t.headerLineOffset >= 0 ? t.headerLineOffset : t.start
    const message = `header lines ${t.headerLines} exceeds cap ${cap}; shorten the header`
    emitOverCap(ctx, level, 'header-lines', t.headerLines, cap, offset, message)
  }
}

/**
 * @param {EngineContext} ctx
 * @param {number} lineStart
 * @param {number} lineEnd
 * @param {{ index: number }} state
 * @returns {{ hasComment: boolean, firstOffset: number }}
 */
function commentOnlyLine(ctx, lineStart, lineEnd, state) {
  while (state.index < ctx.comments.length && (ctx.comments[state.index]?.end ?? 0) <= lineStart)
    state.index++
  const covering = ctx.comments[state.index]
  const inside = covering !== undefined && covering.start <= lineStart && lineStart < covering.end
  let hasComment = false
  let firstOffset = lineStart
  for (let p = lineStart; p < lineEnd; p++) {
    const ch = ctx.text[p] ?? ''
    if (SPACE_RE.test(ch)) continue
    while (state.index < ctx.comments.length && (ctx.comments[state.index]?.end ?? 0) <= p)
      state.index++
    const comment = ctx.comments[state.index]
    if (!comment || comment.start > p) return { hasComment: false, firstOffset }
    if (!hasComment) {
      hasComment = true
      firstOffset = p
    }
  }
  return { hasComment: hasComment || inside, firstOffset }
}

/** @param {EngineContext} ctx @returns {void} */
function checkCommentRun(ctx) {
  const level = levelOf(ctx.resolved.rules['comment-run'], 'off')
  if (level === 'off') return
  const cap = /** @type {number} */ (ctx.resolved.limits.commentRunLines)
  let runLines = 0
  let runOffset = 0
  const state = { index: 0 }
  // Emit the current run when it exceeds the cap.
  const flush = () => {
    const message = `comment run lines ${runLines} exceeds cap ${cap}; break up the run`
    emitOverCap(ctx, level, 'comment-run', runLines, cap, runOffset, message)
  }
  for (let li = 0; li < ctx.starts.length; li++) {
    const lineStart = ctx.starts[li] ?? 0
    const nextStart = ctx.starts[li + 1]
    const lineEnd = nextStart === undefined ? ctx.text.length : Math.max(lineStart, nextStart - 1)
    const line = commentOnlyLine(ctx, lineStart, lineEnd, state)
    if (!line.hasComment) {
      flush()
      runLines = 0
      continue
    }
    if (runLines === 0) runOffset = line.firstOffset
    runLines++
  }
  flush()
}

/** @param {EngineContext} ctx @returns {void} */
function checkEmptyJsdocTags(ctx) {
  const level = levelOf(ctx.resolved.rules['empty-jsdoc-tags'], 'off')
  if (level === 'off') return
  for (const c of ctx.classified) {
    if (!ctx.text.startsWith('/*', c.start)) continue
    for (const tag of c.info.tags) {
      if (tag.proseTokens !== 0 || tag.hasProse) continue
      ctx.violations.push(
        violationAt(
          ctx.file,
          ctx.starts,
          tag.offset,
          level,
          'empty-jsdoc-tags',
          `empty JSDoc tag @${tag.tag}; add a description`,
        ),
      )
    }
  }
}

/** @param {EngineContext} ctx @returns {void} */
function checkCommentWidth(ctx) {
  const level = levelOf(ctx.resolved.rules['comment-width'], 'off')
  if (level === 'off') return
  const cap = /** @type {number} */ (ctx.resolved.limits.commentWidth)
  for (const c of ctx.classified) {
    for (const line of contentLines(ctx.text, c)) {
      if (line.content.trim() === '') continue
      const measured = line.content.length
      const message = `comment width ${measured} exceeds cap ${cap}; shorten the line`
      emitOverCap(ctx, level, 'comment-width', measured, cap, line.offset, message)
    }
  }
}
/**
 * @param {string} text
 * @param {string} relPath
 * @param {unknown} [config]
 * @returns {Violation[]}
 */
export function checkText(text, relPath, config) {
  const file = String(relPath ?? '')
    .split('\\')
    .join('/')
  const resolved = resolveConfig(config)
  const result = parseFile(text, file)
  if ('error' in result) return [result.error]
  const { parsed } = result
  const program = /** @type {Record<string, unknown>} */ (parsed.program)
  const body = /** @type {Array<Record<string, unknown>>} */ (program.body ?? [])
  const comments = [
    .../** @type {Array<{ start: number, end: number }>} */ (parsed.comments ?? []),
  ].sort((a, b) => a.start - b.start)
  const starts = lineStarts(text)
  /** @type {Target[]} */
  const targets = []
  collect(program, targets)
  targets.sort((a, b) => a.start - b.start || b.end - a.end)
  const firstStart = /** @type {number} */ (body[0]?.start ?? text.length)
  const classified = comments.map((c) => ({
    start: c.start,
    end: c.end,
    info: classify(c, text, resolved),
  }))
  /** @type {EngineContext} */
  const ctx = {
    file,
    starts,
    resolved,
    text,
    classified,
    targets,
    comments,
    firstStart,
    violations: [],
  }
  checkPatterns(ctx)
  const placed = placeComments(ctx)
  checkFileHeader(ctx, placed.fileHeaderTokens, placed.fileHeaderOffset)
  checkFunctionHeaders(ctx)
  checkMissingFunctionHeaders(ctx)
  checkBudget(ctx, placed.total)
  checkHeaderLines(ctx)
  checkCommentRun(ctx)
  checkEmptyJsdocTags(ctx)
  checkCommentWidth(ctx)
  ctx.violations.sort(
    (a, b) =>
      a.offset - b.offset || a.line - b.line || a.column - b.column || (a.id < b.id ? -1 : 1),
  )
  return ctx.violations
}
