/**
 * @typedef {{ includes: string[], excludes: string[] }} SlopcopFiles
 * @typedef {{ base: number, ratio: number }} SlopcopBudget
 * @typedef {{ fileHeaderTokens: number, functionHeaderTokens: number, commentBudget: SlopcopBudget, tagProseMinTokens: number, headerLines: number, commentRunLines: number, commentWidth: number }} SlopcopLimits
 * @typedef {{ directives: string[], namedTags: string[] }} SlopcopClassify
 * @typedef {{ pattern: string, flags?: string, level: string, message: string }} SlopcopPatternEntry
 * @typedef {{ files: SlopcopFiles, rules: Record<string, string>, limits: SlopcopLimits, classify: SlopcopClassify, patterns: Record<string, SlopcopPatternEntry>, overrides: unknown[] }} SlopcopConfig
 */

/** @type {SlopcopConfig} */
export const DEFAULT_CONFIG = {
  files: { includes: [], excludes: [] },
  rules: {
    placement: 'error',
    'file-header': 'error',
    'function-header': 'error',
    'missing-function-header': 'off',
    budget: 'error',
    'header-lines': 'off',
    'comment-run': 'off',
    'empty-jsdoc-tags': 'off',
    'comment-width': 'off',
  },
  limits: {
    fileHeaderTokens: 100,
    functionHeaderTokens: 75,
    commentBudget: { base: 200, ratio: 0.27 },
    tagProseMinTokens: 8,
    headerLines: 20,
    commentRunLines: 10,
    commentWidth: 80,
  },
  classify: {
    directives: ['^[\\s*]*(?:@ts-[a-z-]+|biome-ignore(?:-all)?)\\b'],
    namedTags: ['param', 'property', 'arg', 'argument', 'typedef'],
  },
  patterns: {
    'em-dash': {
      pattern: '\\u2014',
      flags: 'u',
      level: 'error',
      message: 'em-dash in comment; use a connective (because, so, which)',
    },
    todo: {
      pattern: '\\b(?:TODO|FIXME|XXX|HACK)\\b',
      flags: 'u',
      level: 'error',
      message: '{match} in comment; fix it or delete the note',
    },
    'file-path': {
      pattern:
        '(?<![\\w./-])(?:\\.{1,2}\\/|(?:[\\w.-]+\\/)+[\\w.-]+\\.(?:jsx|tsx|js|mjs|cjs|ts|mts|cts|md|json|css|html))',
      flags: 'u',
      level: 'error',
      message: 'file path "{match}" in comment; restate the rule instead',
    },
  },
  overrides: [],
}
