// List fixtures exercise lexical matching without loading POS or UD models.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { matchersFor } from '../../src/cut/cut-scorch-matchers.js'
import { PACKS, regexOf } from '../../src/lists/lists.js'

/**
 * @param {string} name
 * @param {Record<string, number>} schema
 * @returns {Record<string, string[][]>}
 */
function readCaseRows(name, schema) {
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
 * @param {import('../../src/core/types.js').Matcher[]} matchers
 * @param {string} sentence
 * @returns {Array<{ text: string, source: string, entry?: string }>}
 */
function hitsOf(matchers, sentence) {
  return matchers.flatMap((matcher) => {
    matcher.pattern.lastIndex = 0
    const hit = matcher.pattern.exec(sentence)
    return hit ? [{ text: hit[0], source: matcher.source, entry: matcher.entry }] : []
  })
}

/**
 * @param {import('../../src/core/types.js').Matcher[]} matchers
 * @param {string} section
 * @param {string[]} fields
 */
function checkRow(matchers, section, fields) {
  const sentence = fields.length === 1 ? fields[0] : fields[1]
  const anchor = fields.length === 3 ? fields[2] : fields[0]
  const hits = hitsOf(matchers, sentence)
  const matched = hits.some(
    (hit) =>
      (fields.length === 1 || hit.text.toLowerCase().includes(anchor.toLowerCase())) &&
      (section !== 'plain' || hit.source === 'word'),
  )
  return { hits, matched, sentence }
}

/**
 * @param {string} name
 * @param {Record<string, string[][]>} rows
 */
function packCases(name, rows) {
  test(`${name} fixtures match pack entries`, () => {
    const pack = PACKS.find((candidate) => candidate.key === name)
    assert.ok(pack, name)
    const entries = [...pack.first, ...pack.repeat]
    const patterns = entries.filter((entry) => regexOf(entry))
    const matchers = matchersFor(entries)
    const covered = new Set()
    assert.equal(rows.patterns.length, patterns.length, `${name}: one fixture per pattern`)
    for (const [section, cases] of Object.entries(rows)) {
      for (const fields of cases) {
        const { hits, matched, sentence } = checkRow(matchers, section, fields)
        assert.equal(matched, section !== 'negative', `${name} ${section}: ${sentence}`)
        if (section === 'patterns') {
          for (const hit of hits) covered.add(hit.entry)
        }
      }
    }
    for (const entry of patterns) assert.ok(covered.has(entry), `${name}: uncovered ${entry}`)
  })
}

export { packCases, readCaseRows }
