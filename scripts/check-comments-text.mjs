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
 * @param {string} text
 * @param {Record<string, unknown>[]} comments
 * @returns {Uint8Array}
 */
function commentMaskOf(text, comments) {
  const mask = new Uint8Array(text.length)
  for (const c of comments) {
    const start = /** @type {number} */ (c.start)
    const end = /** @type {number} */ (c.end)
    for (let i = start; i < end; i++) mask[i] = 1
  }
  return mask
}

const SPACE_RE = /\s/u
const GAP_COMMENT_RE = /\/\*[\s\S]*?\*\//gu
const GAP_LINE_RE = /\/\/[^\n]*/gu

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
 * @param {string} text
 * @param {Record<string, unknown>} a
 * @param {Record<string, unknown>} b
 * @returns {boolean}
 */
function isAttached(text, a, b) {
  if (!a || !b) return false
  const gap = text.slice(
    /** @type {number} */ (a.end),
    /** @type {number} */ (/** @type {{ start?: unknown }} */ (b).start),
  )
  const rest = gap.replace(GAP_COMMENT_RE, '').replace(GAP_LINE_RE, '')
  return rest.trim() === ''
}

export { codeCharCount, codeOfLine, commentMaskOf, isAttached, lineAt, lineStarts, textLines }
