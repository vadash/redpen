const DIRECTIVE_RE = /@ts-[a-z-]+|biome-ignore(?:-all)?\b/u
const TAG_RE = /@[A-Za-z][\w-]*(?:\s|$)/u
const LEADING_STAR_RE = /^\s*\*\s?/u
const TAG_DESC_RE =
  /^@[\w-]+\s*(?:\{[^}]*\}\s*)?(?:\[(?:[^\]]|\][^\s])*\]\s*)?(?:[A-Za-z_$][\w$-]*\s+)?/u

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
function tagProse(line) {
  const at = line.indexOf('@')
  if (at < 0) return 0
  const desc = line.slice(at).replace(TAG_DESC_RE, '').trim()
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
    prose += tagProse(line)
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
