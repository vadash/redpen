import { DEFAULT_CONFIG } from './defaults.mjs'
import { countTokens } from './tokens.mjs'

const TAG_RE = /@[A-Za-z][\w-]*(?:\s|$)/u
const LEADING_STAR_RE = /^\s*\*\s?/u
const NAME_TOKEN_RE = /^(?:\[[^\]]*\]\s*|[A-Za-z_$][\w$-]*(?:\s+|$))/u
const TAG_FIND_RE = /@([\w-]+)/u
const TAG_PREFIX_RE = /^@[\w-]+\s*/u

/**
 * @typedef {{ tag: string, line: number, offset: number, proseTokens: number, hasProse: boolean }} TagInfo
 * @typedef {{ depth: number, pure: boolean, billed: number, tags: TagInfo[], entryText: string, entryTag: string | null, entryHasProse: boolean, entryLine: number, entryOffset: number, minTokens: number, baseLine: number, commentStart: number, namedTags: Set<string> }} BlockState
 * @typedef {{ minTokens: number, directiveRes: RegExp[], namedTags: Set<string> }} ClassifySettings
 * @typedef {{ kind: string, proseTokens: number, tags: TagInfo[] }} ClassifyInfo
 */

/** @param {unknown} options @returns {number} */
function minTokensOf(options) {
  if (typeof options === 'number') return options
  if (!options || typeof options !== 'object') return DEFAULT_CONFIG.limits.tagProseMinTokens
  const o = /** @type {Record<string, unknown>} */ (options)
  if (typeof o.tagProseMinTokens === 'number') return o.tagProseMinTokens
  const limits = /** @type {Record<string, unknown> | undefined} */ (o.limits)
  if (limits && typeof limits.tagProseMinTokens === 'number') return limits.tagProseMinTokens
  const classifyOpt = /** @type {Record<string, unknown> | undefined} */ (o.classify)
  if (classifyOpt && typeof classifyOpt.tagProseMinTokens === 'number')
    return classifyOpt.tagProseMinTokens
  return DEFAULT_CONFIG.limits.tagProseMinTokens
}

/** @param {unknown} value @param {string[]} fallback @returns {string[]} */
function stringArrayOf(value, fallback) {
  return Array.isArray(value) && value.every((v) => typeof v === 'string') ? value : fallback
}

/** @param {unknown} options @returns {ClassifySettings} */
function settingsOf(options) {
  const defaults = DEFAULT_CONFIG.classify
  const o =
    options && typeof options === 'object' ? /** @type {Record<string, unknown>} */ (options) : {}
  const classifyOpt =
    o.classify && typeof o.classify === 'object'
      ? /** @type {Record<string, unknown>} */ (o.classify)
      : {}
  const directiveSources = stringArrayOf(
    classifyOpt.directives ?? o.directives,
    defaults.directives,
  )
  const namedSources = stringArrayOf(classifyOpt.namedTags ?? o.namedTags, defaults.namedTags)
  return {
    minTokens: minTokensOf(options),
    directiveRes: directiveSources.map((source) => new RegExp(source, 'u')),
    namedTags: new Set(namedSources),
  }
}

/** @param {string} body @param {RegExp[]} directiveRes @returns {boolean} */
function isDirective(body, directiveRes) {
  return directiveRes.some((re) => re.test(body))
}

/** @param {string} trimmed @returns {number} */
function depthDelta(trimmed) {
  let delta = 0
  for (const ch of trimmed) {
    if (ch === '{' || ch === '[' || ch === '(') delta++
    else if (ch === '}' || ch === ']' || ch === ')') delta--
  }
  return delta
}

/** @param {string} line @returns {{ tag: string, rest: string } | null} */
function parseTag(line) {
  const match = TAG_FIND_RE.exec(line)
  if (!match) return null
  return { tag: match[1] ?? '', rest: line.slice(match.index) }
}

/** @param {string} s @returns {string} */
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

/** @param {string} rest @param {string} tag @param {Set<string>} namedTags @returns {string} */
function tagProseText(rest, tag, namedTags) {
  const afterPrefix = rest.replace(TAG_PREFIX_RE, '').trimStart()
  const stripped = stripType(afterPrefix)
  if (stripped === afterPrefix && stripped.startsWith('{')) return ''
  let s = stripped.trimStart()
  if (namedTags.has(tag)) s = s.replace(NAME_TOKEN_RE, '')
  return s.trim()
}

/** @param {string} line @param {number} depthBefore @returns {{ depth: number, rest: string }} */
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

/** @param {string} line @param {number} depthBefore @param {string} tag @param {Set<string>} namedTags @returns {{ text: string, depth: number }} */
function continuationText(line, depthBefore, tag, namedTags) {
  const scanned = scanContinuation(line, depthBefore)
  let text = ''
  if (scanned.depth === 0 && scanned.rest !== line) {
    const trimmed = scanned.rest.trim()
    if (trimmed) {
      const cleaned = namedTags.has(tag) ? trimmed.replace(NAME_TOKEN_RE, '').trim() : trimmed
      if (cleaned) text = cleaned
    }
  }
  return { text, depth: scanned.depth }
}

/** @param {string} text @param {number} offset @returns {number} */
function lineOf(text, offset) {
  let line = 1
  const upto = Math.min(offset, text.length)
  for (let i = 0; i < upto; i++) if (text[i] === '\n') line++
  return line
}

/** @param {BlockState} state @returns {void} */
function flushEntry(state) {
  if (state.entryTag !== null) {
    const tokens = countTokens(state.entryText.trim())
    state.tags.push({
      tag: state.entryTag,
      line: state.entryLine,
      offset: state.entryOffset,
      proseTokens: tokens,
      hasProse: state.entryHasProse,
    })
    if (tokens > state.minTokens) state.billed += tokens
  }
  state.entryText = ''
  state.entryTag = null
  state.entryHasProse = false
}

/** @param {BlockState} state @param {string} trimmed @returns {void} */
function billPlain(state, trimmed) {
  if (state.entryTag !== null) state.entryHasProse = true
  flushEntry(state)
  state.pure = false
  state.billed += countTokens(trimmed)
}

/** @param {BlockState} state @param {string} line @returns {void} */
function applyContinuation(state, line) {
  const handled = continuationText(line, state.depth, state.entryTag ?? '', state.namedTags)
  if (handled.text)
    state.entryText = state.entryText ? `${state.entryText} ${handled.text}` : handled.text
  ;({ depth: state.depth } = handled)
}

/**
 * @param {BlockState} state
 * @param {{ tag: string, rest: string }} parsed
 * @param {string} line
 * @param {string} trimmed
 * @param {number} lineIndex
 * @param {number} currentOffset
 * @returns {void}
 */
function startEntry(state, parsed, line, trimmed, lineIndex, currentOffset) {
  flushEntry(state)
  state.entryTag = parsed.tag
  state.entryLine = state.baseLine + lineIndex
  const at = line.indexOf(`@${parsed.tag}`)
  state.entryOffset = state.commentStart + 2 + currentOffset + Math.max(at, 0)
  state.entryText = tagProseText(parsed.rest, parsed.tag, state.namedTags)
  state.depth += depthDelta(trimmed)
}

/**
 * @param {BlockState} state
 * @param {string} line
 * @param {string} trimmed
 * @param {number} lineIndex
 * @param {number} currentOffset
 * @returns {void}
 */
function handleLine(state, line, trimmed, lineIndex, currentOffset) {
  if (trimmed === '') return
  if (state.depth > 0) {
    applyContinuation(state, line)
    return
  }
  if (!TAG_RE.test(line)) {
    billPlain(state, trimmed)
    return
  }
  const parsed = parseTag(line)
  if (!parsed) {
    billPlain(state, trimmed)
    return
  }
  startEntry(state, parsed, line, trimmed, lineIndex, currentOffset)
}

/**
 * @param {string} raw
 * @param {number} commentStart
 * @param {string} text
 * @param {ClassifySettings} settings
 * @returns {ClassifyInfo}
 */
function classifyBlock(raw, commentStart, text, settings) {
  const body = raw.slice(2, raw.endsWith('*/') ? -2 : undefined)
  if (isDirective(body, settings.directiveRes))
    return { kind: 'directive', proseTokens: 0, tags: [] }
  const lines = body.split('\n')
  /** @type {BlockState} */
  const state = {
    depth: 0,
    pure: true,
    billed: 0,
    tags: [],
    entryText: '',
    entryTag: null,
    entryHasProse: false,
    entryLine: lineOf(text, commentStart),
    entryOffset: commentStart,
    minTokens: settings.minTokens,
    baseLine: lineOf(text, commentStart),
    commentStart,
    namedTags: settings.namedTags,
  }
  let lineOffset = 0
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li] ?? ''
    const trimmed = line.replace(LEADING_STAR_RE, '').trim()
    const currentOffset = lineOffset
    lineOffset += line.length + 1
    handleLine(state, line, trimmed, li, currentOffset)
  }
  flushEntry(state)
  const isPure = state.pure && state.billed === 0
  return { kind: isPure ? 'pure-type' : 'prose', proseTokens: state.billed, tags: state.tags }
}

/**
 * @param {{ start: number, end: number }} comment
 * @param {string} text
 * @param {unknown} [options]
 * @returns {ClassifyInfo}
 */
export function classify(comment, text, options) {
  const settings = settingsOf(options)
  const raw = text.slice(comment.start, comment.end)
  let body = raw
  if (raw.startsWith('//')) body = raw.slice(2)
  else if (raw.startsWith('/*')) body = raw.slice(2, raw.endsWith('*/') ? -2 : undefined)
  if (isDirective(body, settings.directiveRes))
    return { kind: 'directive', proseTokens: 0, tags: [] }
  if (!raw.startsWith('/*'))
    return { kind: 'prose', proseTokens: countTokens(body.trim()), tags: [] }
  return classifyBlock(raw, comment.start, text, settings)
}
