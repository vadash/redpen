// Raw probe output for a wink spike decision; sections print data only.
// Run: node scripts/spike-probes.mjs
import { readFileSync } from 'node:fs'
import { isStopWord, pieces, sentences } from '../src/core/text.js'
import { analyzeSentences, entryLemmas } from '../src/scorch/pos.js'

const KENNEDI = 'C:/projects/_rp/_presets/SLOP/Kennedi SLOP.jsonl'
const WORD_CHAR = /[A-Za-z]/u
const STOPDIFF_CAP = 40
const ALIGN_EXAMPLES = 5

// LOAD runs before any other parse so the bundle import and the first
// analyzeSentences call each get their own timing.
const loadStart = performance.now()
const wink = (await import('../3rdparty/wink-nlp-2.4.0.mjs')).default
const bundleMs = performance.now() - loadStart
const firstStart = performance.now()
await analyzeSentences('The sound has gone muffled.')
const firstMs = performance.now() - firstStart

console.log('LOAD')
console.log(`  bundle import: ${bundleMs.toFixed(1)} ms`)
console.log(`  first analyzeSentences: ${firstMs.toFixed(1)} ms`)

console.log('ENTRY')
const ENTRY_WORDS = [
  'smell',
  'clauses',
  'logged',
  'noted',
  'fined',
  'claim',
  'spark',
  'audit',
  'witness',
  'file',
  'hearing',
]
for (const word of ENTRY_WORDS) {
  const lemmas = [...(await entryLemmas([word]))].sort()
  console.log(`  ${word}: ${lemmas.join(' ') || '(none)'}`)
}

console.log('SENTENCE')
const SENTENCE_PROBES = [
  ['gone', 'The sound has gone muffled.'],
  ['stopped-smelling', 'He stopped smelling the ozone today now.'],
  ['im-billing', "He nods there. And I'm billing you for that session. She waits."],
  [
    'read-receipt',
    'He nods there. Read receipt deployed itself onto the desk today now. She waits there.',
  ],
  [
    'finishes-printing',
    'He nods there. Before the receipt finishes printing you grab her wrist and walk away quickly. She waits there.',
  ],
  [
    'her-knuckles',
    'He nods there. She set the mug down, her knuckles turning white. She sits down.',
  ],
  ['saw-her', 'She saw her.'],
]
for (const [label, text] of SENTENCE_PROBES) {
  const found = await analyzeSentences(text)
  const words = found.pieces
    .filter((piece) => piece.word)
    .map((piece) => `${piece.text}->${piece.lemma || '-'}[${piece.tags.join(',')}]`)
  console.log(`  ${label}: ${JSON.stringify(text)}`)
  console.log(`    ${words.join(' ')}`)
}

console.log('TROPES')
const TROPE_PROBES = [
  ['knuckles+', 'His knuckles turned white around the cup.'],
  ['knuckles-', 'His knuckles turned red around the cup.'],
  ['goldfish+', 'Her mouth opens and closes.'],
  ['goldfish-', 'She opens her mouth to speak.'],
  ['indictment+', 'You left the key, on the counter, before noon, at dawn.'],
  ['indictment-', 'You left the key on the counter at noon today.'],
]
for (const [label, text] of TROPE_PROBES) {
  const { structural } = await analyzeSentences(text)
  const spans = structural
    .map(
      (span) =>
        `${span.kind ?? '?'}/${span.trope ?? '?'} ${JSON.stringify(text.slice(span.start, span.end))}`,
    )
    .join('; ')
  console.log(
    `  ${label}: hit=${structural.length > 0 ? 'yes' : 'no'}${spans ? ` ${spans}` : ''} ${JSON.stringify(text)}`,
  )
}

/**
 * Assistant messages and stored originals of one chat export.
 * @returns {{ mes: string[], originals: string[], all: string[] }}
 */
function kennediTexts() {
  /** @type {string[]} */
  const mes = []
  /** @type {string[]} */
  const originals = []
  for (const line of readFileSync(KENNEDI, 'utf8').split('\n')) {
    if (!line.trim()) continue
    const message = JSON.parse(line)
    if (typeof message.mes === 'string' && !message.is_user && !message.is_system) {
      mes.push(message.mes)
    }
    if (typeof message.extra?.redpen_original === 'string') {
      originals.push(message.extra.redpen_original)
    }
  }
  return { mes, originals, all: [...mes, ...originals] }
}

const { mes, originals, all } = kennediTexts()

console.log('ALIGN')
let wordPieces = 0
let untagged = 0
/** @type {string[]} */
const alignExamples = []
for (const text of all) {
  const found = await analyzeSentences(text, sentences(text), {
    structural: false,
    pieces: pieces(text),
  })
  for (const piece of found.pieces) {
    if (!WORD_CHAR.test(piece.text)) continue
    wordPieces++
    if (piece.tags.length > 0) continue
    untagged++
    if (alignExamples.length < ALIGN_EXAMPLES) {
      const sniff = text
        .slice(Math.max(0, piece.start - 40), piece.end + 40)
        .replace(/\s+/gu, ' ')
        .trim()
      alignExamples.push(`${JSON.stringify(piece.text)} in ${JSON.stringify(sniff)}`)
    }
  }
}
const alignRate = wordPieces > 0 ? `${((untagged / wordPieces) * 100).toFixed(2)}%` : '0%'
console.log(
  `  texts=${all.length} mes=${mes.length} originals=${originals.length} wordPieces=${wordPieces} untagged=${untagged} rate=${alignRate}`,
)
for (const example of alignExamples) console.log(`  ${example}`)

console.log('STOPDIFF')
/** @type {Map<string, boolean>} */
const flags = new Map()
let flagConflicts = 0
for (const text of all) {
  const doc = wink.readDoc(text)
  const values = /** @type {string[]} */ (doc.tokens().out(wink.its.value))
  const stops = /** @type {boolean[]} */ (doc.tokens().out(wink.its.stopWordFlag))
  for (let at = 0; at < values.length; at++) {
    const value = values[at] ?? ''
    if (!WORD_CHAR.test(value)) continue
    const word = value.toLowerCase()
    const flag = Boolean(stops[at])
    if (flags.has(word)) {
      if (flags.get(word) !== flag) flagConflicts++
    } else {
      flags.set(word, flag)
    }
  }
}
/** @type {string[]} */
const winkOnly = []
/** @type {string[]} */
const redpenOnly = []
for (const [word, winkStop] of flags) {
  if (winkStop && !isStopWord(word)) winkOnly.push(word)
  else if (!winkStop && isStopWord(word)) redpenOnly.push(word)
}
winkOnly.sort()
redpenOnly.sort()
console.log(
  `  vocabulary=${flags.size} flagConflicts=${flagConflicts} winkStopOnly=${winkOnly.length} redpenStopOnly=${redpenOnly.length} (capped at ${STOPDIFF_CAP} each)`,
)
console.log(`  wink stop, redpen not: ${winkOnly.slice(0, STOPDIFF_CAP).join(' ') || '(none)'}`)
console.log(`  redpen stop, wink not: ${redpenOnly.slice(0, STOPDIFF_CAP).join(' ') || '(none)'}`)
