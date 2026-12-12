// Shared runner for list-pack case tables. One tab-separated case per
// line, and the schema fixes the field count per section, so a malformed
// line fails at load instead of silently dropping a case.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { assertSpanInvariant } from '../scorer.js'

/**
 * @typedef {Object} CaseResult
 * @property {string} text
 * @property {Array<{ why?: { hits?: Array<{ source: string, text: string }> } }>} cuts
 * @typedef {Object} CaseRun
 * @property {string} text Full embedded text.
 * @property {CaseResult} result
 * @typedef {(sentence: string) => Promise<CaseRun>} SentenceRun
 */

/**
 * @param {string} name Case file base name.
 * @param {Record<string, number>} schema Section name to field count.
 * @returns {Record<string, string[][]>}
 */
export function readCaseRows(name, schema) {
  const lines = readFileSync(new URL(`./cases/${name}.txt`, import.meta.url), 'utf8').split('\n')
  /** @type {Record<string, string[][]>} */
  const rows = {}
  /** @type {string | null} */
  let section = null
  lines.forEach((raw, index) => {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    if (!line.trim() || line.startsWith('# ') || line === '#') return
    if (line.startsWith('## ')) {
      section = line.slice(3).trim()
      if (!(section in schema))
        throw new Error(`${name}.txt:${index + 1} unknown section ${section}`)
      rows[section] ??= []
      return
    }
    if (!section) throw new Error(`${name}.txt:${index + 1} case outside any section`)
    const fields = line.split('\t')
    if (fields.length !== schema[section]) {
      throw new Error(
        `${name}.txt:${index + 1} expected ${schema[section]} TAB fields, got ${fields.length}`,
      )
    }
    rows[section].push(fields)
  })
  return rows
}

/**
 * Pattern cases: carrier survives, anchor gone, regex hit present.
 * @param {string} pack
 * @param {string} carrier
 * @param {string[][]} rows [label, sentence, anchor].
 * @param {SentenceRun} runSentence
 * @param {string} [title]
 */
export function patternCases(pack, carrier, rows, runSentence, title = 'pattern cuts') {
  rows.forEach(([label, sentence, anchor], index) => {
    test(`${pack} ${title} #${index + 1}: ${label}`, async () => {
      const { text, result } = await runSentence(sentence)
      assert.notEqual(result.text, text)
      assert.ok(result.text.startsWith(carrier), result.text)
      assert.ok(
        !result.text.toLowerCase().includes(anchor.toLowerCase()),
        `slop span survived: ${anchor}`,
      )
      assert.ok(
        result.cuts.some((cut) =>
          (cut.why?.hits ?? []).some(
            (hit) =>
              hit.source === 'regex' && hit.text.toLowerCase().includes(anchor.toLowerCase()),
          ),
        ),
        `no regex hit carrying ${anchor}`,
      )
      assertSpanInvariant(text, result.cuts)
    })
  })
}

/**
 * Plain cases: entry gone with a word hit.
 * @param {string} pack
 * @param {string[][]} rows [entry, sentence] pairs.
 * @param {SentenceRun} runSentence
 * @param {string} [title]
 */
export function plainCases(pack, rows, runSentence, title = 'plain cuts') {
  rows.forEach(([entry, sentence], index) => {
    test(`${pack} ${title} #${index + 1}: ${entry}`, async () => {
      const { text, result } = await runSentence(sentence)
      assert.notEqual(result.text, text)
      assert.ok(
        !result.text.toLowerCase().includes(entry.toLowerCase()),
        `entry survived: ${entry}`,
      )
      assert.ok(
        result.cuts.some((cut) =>
          (cut.why?.hits ?? []).some(
            (hit) => hit.source === 'word' && hit.text.toLowerCase() === entry.toLowerCase(),
          ),
        ),
        `no word hit for ${entry}`,
      )
      assertSpanInvariant(text, result.cuts)
    })
  })
}

/**
 * Trap-exact cases: exact form cuts with no word-hit check.
 * @param {string} pack
 * @param {string[][]} rows [entry, sentence] pairs.
 * @param {SentenceRun} runSentence
 */
export function exactCases(pack, rows, runSentence) {
  rows.forEach(([entry, sentence], index) => {
    test(`${pack} trap exact cuts #${index + 1}: ${entry}`, async () => {
      const { text, result } = await runSentence(sentence)
      assert.notEqual(result.text, text)
      assert.ok(
        !result.text.toLowerCase().includes(entry.toLowerCase()),
        `entry survived: ${entry}`,
      )
      assertSpanInvariant(text, result.cuts)
    })
  })
}

/**
 * Unchanged cases: result equals untouched input.
 * @param {string} pack
 * @param {string[][]} rows [sentence] rows.
 * @param {SentenceRun} runSentence
 * @param {string} title
 */
export function unchangedCases(pack, rows, runSentence, title) {
  rows.forEach(([sentence], index) => {
    test(`${pack} ${title} #${index + 1}: ${sentence}`, async () => {
      const { text, result } = await runSentence(sentence)
      assert.deepEqual(result, { text, cuts: [], spans: [], failed: false })
    })
  })
}

/**
 * Wrapped cases: keepers alone remain, with a cut recorded.
 * @param {string} pack
 * @param {string[][]} rows [sentence] rows.
 * @param {(sentence: string) => Promise<{ actual: CaseResult, expected: string }>} runSentence
 * @param {string} [title]
 */
export function wrappedCases(pack, rows, runSentence, title = 'pattern cuts') {
  rows.forEach(([sentence], index) => {
    test(`${pack} ${title} #${index + 1}: ${sentence}`, async () => {
      const { actual, expected } = await runSentence(sentence)
      assert.equal(actual.text, expected, sentence)
      assert.ok(actual.cuts.length > 0, sentence)
    })
  })
}
