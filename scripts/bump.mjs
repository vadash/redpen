// Bump every version site in one shot: package.json, manifest.json,
// both package-lock.json root entries, the debug-export literal,
// and the report assertions that include the version.
// Manual per-file edits are how a site gets missed (7.0.0 shipped with
// debug-export still at 6.0.0; 13.0.0 needed hand-fixes in the test);
// the version-sync test is the tripwire, this script is the prevention.
// All sites are validated before any file is written, so a missing
// site fails without leaving a half-bumped tree.
// Usage: node scripts/bump.mjs <X.Y.Z>   (or: npm run bump -- <X.Y.Z>)
import { readFileSync, writeFileSync } from 'node:fs'
import process from 'node:process'

const [, , version] = process.argv
if (!version || !/^\d+\.\d+\.\d+$/u.test(version)) {
  console.error('usage: node scripts/bump.mjs <X.Y.Z>')
  process.exit(1)
}
const root = new URL('../', import.meta.url)
const read = (name) => readFileSync(new URL(name, root), 'utf8')
/**
 * @param {string} name file label for errors
 * @param {string} text file content
 * @param {RegExp} pattern site pattern with one capture group around the version
 * @param {number} count expected matches
 * @returns {string} content with every match set to `version`
 */
function bumped(name, text, pattern, count) {
  const global = new RegExp(pattern.source, 'gmu')
  const found = text.match(global) ?? []
  if (found.length !== count) {
    throw new Error(
      `${name}: expected ${count} version site(s) for ${pattern}, found ${found.length}`,
    )
  }
  return text.replace(global, `$1${version}$2`)
}
/** @type {[string, string][]} */
const writes = []
for (const name of ['package.json', 'manifest.json']) {
  writes.push([name, bumped(name, read(name), /^(\s*"version": ")[^"]+(")/u, 1)])
}
const lock = 'package-lock.json'
let lockText = bumped(
  lock,
  read(lock),
  /^(\{\n {2}"name": "[^"\n]+",\n {2}"version": ")[^"]+(")/u,
  1,
)
lockText = bumped(
  lock,
  lockText,
  /^(\s*"": \{\n\s*"name": "[^"\n]+",\n\s*"version": ")[^"]+(")/u,
  1,
)
writes.push([lock, lockText])
const exporter = 'src/app/debug-export.js'
writes.push([exporter, bumped(exporter, read(exporter), /(VERSION = ')[^']+(')/u, 1)])
const reportTest = 'test/app/debug-export-report.test.js'
writes.push([reportTest, bumped(reportTest, read(reportTest), /(redpen v)\d+\.\d+\.\d+( ·)/u, 2)])
for (const [name, text] of writes) writeFileSync(new URL(name, root), text)
console.log(`bumped to ${version}: ${writes.map(([name]) => name).join(', ')}`)
