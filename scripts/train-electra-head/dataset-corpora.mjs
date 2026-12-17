// Clean EPUB shards retain source chapters for grouped validation and anchor provenance.

import { readFileSync } from 'node:fs'

const LINE_SPLIT = /\r?\n/u
const EPUB_FILES = [
  'corpus-epub-death-after-death.jsonl',
  'corpus-epub-throne-of-time.jsonl',
  'corpus-epub-metaworld-hopecore.jsonl',
]

function loadJsonl(filename) {
  return readFileSync(new URL(`./${filename}`, import.meta.url), 'utf8')
    .split(LINE_SPLIT)
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line))
}

function loadEpubRows() {
  return EPUB_FILES.flatMap(loadJsonl)
}

export { loadEpubRows, loadJsonl }
