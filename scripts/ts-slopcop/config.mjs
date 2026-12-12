import { readFileSync } from 'node:fs'
import { dirname, matchesGlob, resolve } from 'node:path'
import { DEFAULT_CONFIG } from './defaults.mjs'
import process from 'node:process'

const TOP_KEYS = new Set(['files', 'rules', 'limits', 'classify', 'patterns', 'overrides'])
const FILES_KEYS = new Set(['includes', 'excludes'])
const LIMIT_KEYS = new Set([
  'fileHeaderTokens',
  'functionHeaderTokens',
  'commentBudget',
  'tagProseMinTokens',
  'headerLines',
  'commentRunLines',
  'commentWidth',
])
const BUDGET_KEYS = new Set(['base', 'ratio'])
const CLASSIFY_KEYS = new Set(['directives', 'namedTags'])
const PATTERN_KEYS = new Set(['pattern', 'flags', 'level', 'message'])
const OVERRIDE_KEYS = new Set(['includes', 'rules', 'limits', 'classify', 'patterns', 'reason'])
const RULE_IDS = new Set([
  'placement',
  'file-header',
  'function-header',
  'missing-function-header',
  'budget',
  'header-lines',
  'comment-run',
  'empty-jsdoc-tags',
  'comment-width',
])
const LEVELS = new Set(['off', 'warn', 'error'])
const PATTERN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u
const FLAGS_RE = /^[uims]*$/u

/** @template T @param {T} value @returns {T} */
function cloneValue(value) {
  return structuredClone(value)
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** @param {unknown} value @param {string} label @returns {Record<string, unknown>} */
function requireRecord(value, label) {
  if (!isRecord(value)) throw new ConfigError(`${label} must be an object`)
  return /** @type {Record<string, unknown>} */ (value)
}

/** @param {Record<string, unknown>} obj @param {Set<string>} allowed @param {string} label @returns {void} */
function rejectUnknownKeys(obj, allowed, label) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) throw new ConfigError(`${label}: unknown key "${key}"`)
  }
}

/** @param {unknown} value @param {string} label @returns {string[]} */
function requireStringArray(value, label) {
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string'))
    throw new ConfigError(`${label} must be an array of strings`)
  return /** @type {string[]} */ (value)
}

/** @param {unknown} value @param {string} label @returns {void} */
function requireLimit(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
    throw new ConfigError(`${label} must be a finite number >= 0`)
}

/** @param {unknown} value @param {string} label @returns {void} */
function requireLevel(value, label) {
  if (typeof value !== 'string' || !LEVELS.has(value))
    throw new ConfigError(`${label}: level must be off, warn, or error`)
}

/** @param {unknown} section @param {string} label @returns {void} */
function validateFilesSection(section, label) {
  if (section === undefined) return
  const obj = requireRecord(section, label)
  rejectUnknownKeys(obj, FILES_KEYS, label)
  if ('includes' in obj) requireStringArray(obj.includes, `${label}.includes`)
  if ('excludes' in obj) requireStringArray(obj.excludes, `${label}.excludes`)
}

/** @param {unknown} section @param {string} label @returns {void} */
function validateRulesSection(section, label) {
  if (section === undefined) return
  const obj = requireRecord(section, label)
  for (const [id, level] of Object.entries(obj)) {
    if (!RULE_IDS.has(id)) throw new ConfigError(`${label}: unknown rule "${id}"`)
    requireLevel(level, `${label}.${id}`)
  }
}

/** @param {unknown} section @param {string} label @returns {void} */
function validateLimitsSection(section, label) {
  if (section === undefined) return
  const obj = requireRecord(section, label)
  rejectUnknownKeys(obj, LIMIT_KEYS, label)
  for (const [key, value] of Object.entries(obj)) {
    if (key !== 'commentBudget') {
      requireLimit(value, `${label}.${key}`)
      continue
    }
    const budget = requireRecord(value, `${label}.commentBudget`)
    rejectUnknownKeys(budget, BUDGET_KEYS, `${label}.commentBudget`)
    for (const [budgetKey, budgetValue] of Object.entries(budget))
      requireLimit(budgetValue, `${label}.commentBudget.${budgetKey}`)
  }
}

/** @param {unknown} section @param {string} label @returns {void} */
function validateClassifySection(section, label) {
  if (section === undefined) return
  const obj = requireRecord(section, label)
  rejectUnknownKeys(obj, CLASSIFY_KEYS, label)
  if ('namedTags' in obj) requireStringArray(obj.namedTags, `${label}.namedTags`)
  if ('directives' in obj) {
    for (const directive of requireStringArray(obj.directives, `${label}.directives`)) {
      try {
        void new RegExp(directive, 'u')
      } catch {
        throw new ConfigError(`${label}.directives: bad directive regex "${directive}"`)
      }
    }
  }
}

/** @param {unknown} entry @param {string} label @returns {Record<string, unknown>} */
function validatePatternEntry(entry, label) {
  const obj = requireRecord(entry, label)
  rejectUnknownKeys(obj, PATTERN_KEYS, label)
  if ('pattern' in obj && (typeof obj.pattern !== 'string' || obj.pattern === ''))
    throw new ConfigError(`${label}.pattern must be a non-empty string`)
  if ('flags' in obj && (typeof obj.flags !== 'string' || !FLAGS_RE.test(obj.flags)))
    throw new ConfigError(`${label}.flags must match /^[uims]*$/`)
  if ('level' in obj) requireLevel(obj.level, label)
  if ('message' in obj && (typeof obj.message !== 'string' || obj.message === ''))
    throw new ConfigError(`${label}.message must be a non-empty string`)
  return obj
}

/** @param {unknown} section @param {Set<string>} existingIds @returns {void} */
function validatePatternsSection(section, existingIds) {
  if (section === undefined) return
  const obj = requireRecord(section, 'patterns')
  for (const [id, entry] of Object.entries(obj)) {
    if (!PATTERN_ID_RE.test(id)) throw new ConfigError(`patterns: bad pattern id "${id}"`)
    const validated = validatePatternEntry(entry, `patterns.${id}`)
    if (existingIds.has(id)) continue
    for (const required of ['pattern', 'level', 'message']) {
      if (!(required in validated))
        throw new ConfigError(`patterns.${id}: new pattern requires ${required}`)
    }
  }
}

/** @param {Record<string, unknown>} patterns @returns {void} */
function normalizePatternFlags(patterns) {
  for (const entry of Object.values(patterns)) {
    if (isRecord(entry) && entry.flags === undefined) entry.flags = 'u'
  }
}

/** @param {Record<string, unknown>} patterns @param {string} label @returns {void} */
function validateMergedPatterns(patterns, label) {
  for (const [id, rawEntry] of Object.entries(patterns)) {
    const entry = requireRecord(rawEntry, `${label}.${id}`)
    if (typeof entry.pattern !== 'string' || entry.pattern === '')
      throw new ConfigError(`${label}.${id}.pattern must be a non-empty string`)
    requireLevel(entry.level, `${label}.${id}`)
    if (typeof entry.message !== 'string' || entry.message === '')
      throw new ConfigError(`${label}.${id}.message must be a non-empty string`)
    const flags = entry.flags === undefined ? 'u' : entry.flags
    if (typeof flags !== 'string' || !FLAGS_RE.test(flags))
      throw new ConfigError(`${label}.${id}.flags must match /^[uims]*$/`)
    try {
      void new RegExp(entry.pattern, flags)
    } catch {
      throw new ConfigError(`${label}: bad pattern "${id}"`)
    }
  }
}

/** @param {Record<string, unknown>} target @param {Record<string, unknown>} source @returns {void} */
function mergeDeep(target, source) {
  for (const [key, value] of Object.entries(source)) {
    if (isRecord(value) && isRecord(target[key]))
      mergeDeep(/** @type {Record<string, unknown>} */ (target[key]), value)
    else target[key] = cloneValue(value)
  }
}

/**
 * @param {unknown} value
 * @param {string} label
 * @param {Set<string>} baseIds
 * @param {Record<string, unknown>} basePatterns
 * @returns {Record<string, unknown>}
 */
function validateOverride(value, label, baseIds, basePatterns) {
  const override = requireRecord(value, label)
  rejectUnknownKeys(override, OVERRIDE_KEYS, label)
  if (!('includes' in override)) throw new ConfigError(`${label}.includes is required`)
  const includes = requireStringArray(override.includes, `${label}.includes`)
  if (includes.length === 0)
    throw new ConfigError(`${label}.includes must be a non-empty array of strings`)
  if ('reason' in override && typeof override.reason !== 'string')
    throw new ConfigError(`${label}.reason must be a string`)
  validateRulesSection(override.rules, `${label}.rules`)
  validateLimitsSection(override.limits, `${label}.limits`)
  validateClassifySection(override.classify, `${label}.classify`)
  if (isRecord(override.patterns)) {
    for (const id of Object.keys(override.patterns)) {
      if (!baseIds.has(id))
        throw new ConfigError(
          `${label}.patterns: pattern "${id}" does not exist in the base config; add it to the root patterns section`,
        )
    }
  }
  validatePatternsSection(override.patterns, baseIds)
  if (isRecord(override.patterns)) {
    const merged = cloneValue(basePatterns)
    mergeDeep(merged, override.patterns)
    normalizePatternFlags(merged)
    validateMergedPatterns(merged, label)
  }
  return cloneValue(override)
}

/** @param {unknown} overridesIn @param {Record<string, unknown>} basePatterns @returns {unknown[]} */
function validateOverrides(overridesIn, basePatterns) {
  if (overridesIn === undefined) return []
  if (!Array.isArray(overridesIn)) throw new ConfigError('overrides must be an array')
  const baseIds = new Set(Object.keys(basePatterns))
  /** @type {unknown[]} */
  const out = []
  for (let i = 0; i < overridesIn.length; i++)
    out.push(validateOverride(overridesIn[i], `overrides[${i}]`, baseIds, basePatterns))
  return out
}

/** @param {unknown} parsed @param {string} configPath @returns {Record<string, unknown>} */
function buildConfig(parsed, configPath) {
  const user = requireRecord(parsed, `config at ${configPath}`)
  rejectUnknownKeys(user, TOP_KEYS, 'config')
  const config = /** @type {Record<string, unknown>} */ (
    /** @type {unknown} */ (cloneValue(DEFAULT_CONFIG))
  )
  validateFilesSection(user.files, 'files')
  if (isRecord(user.files))
    mergeDeep(/** @type {Record<string, unknown>} */ (config.files), user.files)
  validateRulesSection(user.rules, 'rules')
  if (isRecord(user.rules))
    mergeDeep(/** @type {Record<string, unknown>} */ (config.rules), user.rules)
  validateLimitsSection(user.limits, 'limits')
  if (isRecord(user.limits))
    mergeDeep(/** @type {Record<string, unknown>} */ (config.limits), user.limits)
  validateClassifySection(user.classify, 'classify')
  if (isRecord(user.classify))
    mergeDeep(/** @type {Record<string, unknown>} */ (config.classify), user.classify)
  validatePatternsSection(user.patterns, new Set(Object.keys(DEFAULT_CONFIG.patterns)))
  const patterns = /** @type {Record<string, unknown>} */ (config.patterns)
  if (isRecord(user.patterns)) mergeDeep(patterns, user.patterns)
  normalizePatternFlags(patterns)
  validateMergedPatterns(patterns, 'patterns')
  config.overrides = validateOverrides(user.overrides, patterns)
  return config
}

/** @param {Record<string, unknown>} resolved @param {Record<string, unknown>} override @returns {void} */
function applyOverride(resolved, override) {
  validateRulesSection(override.rules, 'override.rules')
  validateLimitsSection(override.limits, 'override.limits')
  validateClassifySection(override.classify, 'override.classify')
  const currentPatterns = isRecord(resolved.patterns) ? resolved.patterns : {}
  validatePatternsSection(override.patterns, new Set(Object.keys(currentPatterns)))
  for (const key of ['rules', 'limits', 'classify', 'patterns']) {
    const section = override[key]
    if (!isRecord(section)) continue
    if (!isRecord(resolved[key])) resolved[key] = {}
    mergeDeep(/** @type {Record<string, unknown>} */ (resolved[key]), section)
  }
  if (isRecord(resolved.patterns)) {
    const patterns = /** @type {Record<string, unknown>} */ (resolved.patterns)
    normalizePatternFlags(patterns)
    validateMergedPatterns(patterns, 'patterns')
  }
}

/** @param {string} relPath @param {string[]} patterns @returns {boolean} */
export function matchesAny(relPath, patterns) {
  return patterns.some((pattern) => {
    try {
      return matchesGlob(relPath, pattern)
    } catch {
      throw new ConfigError(`bad glob pattern "${pattern}"`)
    }
  })
}

export class ConfigError extends Error {
  /**
   * Thrown for every config problem: unreadable file, bad JSON, failed validation.
   * @param {string} message
   */
  constructor(message) {
    super(message)
    this.name = 'ConfigError'
  }
}

/**
 * @param {{ cwd?: string, configPath?: string }} [options]
 * @returns {{ config: typeof DEFAULT_CONFIG, root: string, configPath: string }}
 */
export function loadConfig(options = {}) {
  const opts = options ?? {}
  const baseDir = opts.cwd ?? process.cwd()
  const configPath = resolve(baseDir, opts.configPath ?? 'ts-slopcop.json')
  let text
  try {
    text = readFileSync(configPath, 'utf8')
  } catch {
    throw new ConfigError(`cannot read config at ${configPath}`)
  }
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new ConfigError(`invalid JSON in config at ${configPath}`)
  }
  const config = buildConfig(parsed, configPath)
  return {
    config: /** @type {typeof DEFAULT_CONFIG} */ (/** @type {unknown} */ (config)),
    root: dirname(configPath),
    configPath,
  }
}

/**
 * @param {typeof DEFAULT_CONFIG} config
 * @param {string} relPath
 * @returns {typeof DEFAULT_CONFIG}
 */
export function configForFile(config, relPath) {
  const resolved = /** @type {Record<string, unknown>} */ (
    /** @type {unknown} */ (cloneValue(config))
  )
  const overrides = Array.isArray(resolved.overrides) ? resolved.overrides : []
  const normalized = String(relPath).replace(/\\/gu, '/')
  for (const rawOverride of overrides) {
    const override = isRecord(rawOverride)
      ? /** @type {Record<string, unknown>} */ (rawOverride)
      : {}
    const includes = Array.isArray(override.includes)
      ? override.includes.filter((item) => typeof item === 'string')
      : []
    if (!matchesAny(normalized, includes)) continue
    applyOverride(resolved, override)
  }
  return /** @type {typeof DEFAULT_CONFIG} */ (/** @type {unknown} */ (resolved))
}
