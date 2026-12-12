const DIRECTIVE_RE = /^\s*\*?\s*(?:@ts-[a-z-]+|biome-ignore(?:-all)?\b)/u
const TAG_RE = /@[A-Za-z][\w-]*(?:\s|$)/u
const LEADING_STAR_RE = /^\s*\*\s?/u
const NAMED_TAGS = new Set(['param', 'property', 'arg', 'argument', 'typedef'])
const NAME_TOKEN_RE = /^(?:\[[^\]]*\]\s*|[A-Za-z_$][\w$-]*(?:\s+|$))/u
const TAG_FIND_RE = /@([\w-]+)/u
const TAG_PREFIX_RE = /^@[\w-]+\s*/u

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
 * @returns {{ tag: string, rest: string } | null}
 */
function parseTag(line) {
  const match = TAG_FIND_RE.exec(line)
  if (!match) return null
  return { tag: match[1] ?? '', rest: line.slice(match.index) }
}

/**
 * @param {string} s
 * @returns {string} remainder after a balanced {type} span
 */
function stripType(s) {
  if (!s.startsWith('{')) return s
  let depth = 0
  for (let i = 0; i < s.length; i++) {
    const ch = s[i] ?? ''
    if (ch === '{') depth++
    else if (ch === '}') {
      depth--
      if (depth === 0) return s.slice(i + 1)
    }
  }
  return s
}

/**
 * @param {string} rest
 * @param {string} tag
 * @returns {number}
 */
function tagProse(rest, tag) {
  const stripped = stripType(rest.replace(TAG_PREFIX_RE, '').trimStart())
  if (stripped === rest.replace(TAG_PREFIX_RE, '').trimStart() && stripped.startsWith('{')) return 0
  let s = stripped.trimStart()
  if (NAMED_TAGS.has(tag)) {
    s = s.replace(NAME_TOKEN_RE, '')
  } else if (s.startsWith('[')) {
    const close = s.indexOf(']')
    if (close >= 0) s = s.slice(close + 1)
  }
  return s.trim().length
}

/**
 * @param {string} line
 * @param {number} depthBefore
 * @returns {{ depth: number, rest: string }}
 */
function scanContinuation(line, depthBefore) {
  let depth = depthBefore
  let rest = line
  for (let i = 0; i < line.length; i++) {
    const ch = line[i] ?? ''
    if (ch === '{' || ch === '[' || ch === '(') depth++
    else if (ch === '}' || ch === ']' || ch === ')') {
      depth--
      if (depth === 0) {
        rest = line.slice(i + 1)
        break
      }
    }
  }
  return { depth, rest }
}

/**
 * @param {string} line
 * @param {number} depthBefore
 * @param {string} tag
 * @returns {{ prose: number, depth: number }}
 */
function continuationProse(line, depthBefore, tag) {
  const scanned = scanContinuation(line, depthBefore)
  let prose = 0
  if (scanned.depth === 0 && scanned.rest !== line) {
    const trimmed = scanned.rest.trim()
    if (trimmed) {
      const named = NAMED_TAGS.has(tag)
      const cleaned = named ? trimmed.replace(NAME_TOKEN_RE, '').trim() : trimmed
      if (cleaned) prose = cleaned.length
    }
  }
  return { prose, depth: scanned.depth }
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
  let currentTag = ''
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    if (depth > 0) {
      const handled = continuationProse(line, depth, currentTag)
      prose += handled.prose
      ;({ depth } = handled)
      if (depth === 0 && handled.prose > 0) pure = false
      continue
    }
    if (!TAG_RE.test(line)) {
      pure = false
      prose += trimmed.length
      continue
    }
    const parsed = parseTag(line)
    if (!parsed) {
      pure = false
      prose += trimmed.length
      continue
    }
    currentTag = parsed.tag
    prose += tagProse(parsed.rest, parsed.tag)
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
export function classify(comment, text) {
  const raw = text.slice(/** @type {number} */ (comment.start), /** @type {number} */ (comment.end))
  const chars = raw.length
  let body = raw
  if (raw.startsWith('//')) body = raw.slice(2)
  else if (raw.startsWith('/*')) body = raw.slice(2, raw.endsWith('*/') ? -2 : undefined)
  if (DIRECTIVE_RE.test(body)) return { kind: 'directive', prose: 0, chars }
  if (!raw.startsWith('/*')) return { kind: 'prose', prose: body.trim().length, chars }
  return classifyBlock(raw, chars)
}
