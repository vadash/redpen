// Raw probe output for a wink spike decision; sections print data only.
// Run: node scripts/spike-probes.mjs
import { readFileSync } from 'node:fs'
import { isStopWord, pieces, sentences } from '../src/core/text.js'
import { analyzeSentences, entryLemmas } from '../src/scorch/pos.js'
import { winkStopwords } from '../3rdparty/wink-stopwords.mjs'

const KENNEDI = 'C:/projects/_rp/_presets/SLOP/Kennedi SLOP.jsonl'
const WORD_CHAR = /[A-Za-z]/u
const STOPDIFF_CAP = 40
const LISTDIFF_CAP = 60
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

console.log('SOURCE')
// The bundle instance exposes no enumeration (cache stays private inside
// wink-nlp), and its.stopWordFlag reads cache.property(normal, 'isStopWord').
// The closed list therefore comes from the lite model core lexicon, loaded
// the same way scripts/bundle-wink.mjs loads it in Node.
const winkModel = (await import('wink-eng-lite-web-model')).default
const core = winkModel.core()
const lexemes = /** @type {string[]} */ (core.features.lexeme.list)
const lexicon = /** @type {Uint32Array} */ (core.lexicon)
const { layout, size: packSize } = core.packing
/**
 * One packed lexicon field of lexeme `at`, mirroring cache.property().
 * @param {number} at
 * @param {number[]} field layout entry [word, mask, shift]
 * @returns {number}
 */
// biome-ignore lint/suspicious/noBitwiseOperators: packed lexicon fields are bit-packed by construction
const fieldOf = (at, field) => (lexicon[field[0] + at * packSize] & field[1]) >>> field[2]
/**
 * cache.normal() for an intrinsic lexeme: the relative normal offset from
 * the lexeme itself, or the lemma pointer when the spelling is mapped.
 * @param {number} at
 * @returns {number}
 */
const normalIndexOf = (at) =>
  fieldOf(at, layout.isSpellingMapped) ? fieldOf(at, layout.lemma) : fieldOf(at, layout.normal) + at
/** @type {Set<string>} */
const winkStored = new Set()
/** @type {Set<string>} */
const winkRuntime = new Set()
for (let at = 0; at < lexemes.length; at++) {
  const word = /** @type {string} */ (lexemes[at])
  if (fieldOf(at, layout.isStopWord)) winkStored.add(word)
  if (fieldOf(normalIndexOf(at), layout.isStopWord)) winkRuntime.add(word.toLowerCase())
}
const normalExtras = [...winkRuntime].filter((word) => !winkStored.has(word)).sort()
console.log(`  bundle keys: ${Object.keys(wink).join(' ')} (no cache, no enumeration)`)
console.log(
  `  source: wink-eng-lite-web-model core() -> eng-core-web-model.json lexicon=${lexicon.length} packing.size=${packSize} layout.isStopWord=${JSON.stringify(layout.isStopWord)}`,
)
console.log(
  `  lexemes=${lexemes.length} storedStopSet=${winkStored.size} normalResolvedLowerSet=${winkRuntime.size} extractable=${core.packing.efList.join(',')} (isStopWord absent, so OOV flags 0)`,
)
console.log(
  `  normal-resolved extras (${normalExtras.length}): ${normalExtras.join(' ') || '(none)'}`,
)

console.log('LISTDIFF')
// Base sets only. isStopWord() contraction handling (n't strip, apostrophe
// base, irregular list) sits on top of whichever base set W2 picks, and the
// stored wink set carries no apostrophe forms at all (see PATCHES).
// W2 swapped the base set to the wink-generated list; diff now reads
// generated-vs-stored instead of eng-vs-wink.
/** @type {Set<string>} current redpen base set: wink-generated list */
const current = new Set(winkStopwords)
/** @type {string[]} */
const closedWinkOnly = [...winkStored].filter((word) => !current.has(word)).sort()
/** @type {string[]} */
const closedRedpenOnly = [...current].filter((word) => !winkStored.has(word)).sort()
console.log(
  `  current=${current.size} winkStored=${winkStored.size} common=${winkStored.size - closedWinkOnly.length} winkStopOnly=${closedWinkOnly.length} redpenStopOnly=${closedRedpenOnly.length} (capped at ${LISTDIFF_CAP} each)`,
)
console.log(
  `  wink stop, redpen not: ${closedWinkOnly.slice(0, LISTDIFF_CAP).join(' ') || '(none)'}`,
)
console.log(
  `  redpen stop, wink not: ${closedRedpenOnly.slice(0, LISTDIFF_CAP).join(' ') || '(none)'}`,
)
console.log(
  `  normal-resolved winkStopOnly=${winkRuntime.size - [...current].filter((word) => winkRuntime.has(word)).length} redpenStopOnly=${[...current].filter((word) => !winkRuntime.has(word)).length} (extras listed under SOURCE)`,
)

console.log('PATCHES')
const lexemeHash = core.features.lexeme.hash
for (const word of ['she', 'hers', 'herself', 'its']) {
  const at = lexemeHash[word]
  console.log(
    `  ${word} base=${winkStopwords.includes(word)} winkStored=${winkStored.has(word)} winkNormal=${at === undefined ? '(absent)' : lexemes[normalIndexOf(at)]} winkRuntime=${winkRuntime.has(word)}`,
  )
}
for (const word of ["won't", "can't", "shan't", "ain't", 'wont', 'cant', 'shant', 'aint']) {
  const at = lexemeHash[word]
  console.log(
    `  ${word} winkStored=${winkStored.has(word)} isContraction=${at === undefined ? '?' : fieldOf(at, layout.isContraction)}`,
  )
}
{
  const text = "can't won't shan't ain't"
  const doc = wink.readDoc(text)
  const values = /** @type {string[]} */ (doc.tokens().out(wink.its.value))
  const normals = /** @type {string[]} */ (doc.tokens().out(wink.its.normal))
  const stops = /** @type {boolean[]} */ (doc.tokens().out(wink.its.stopWordFlag))
  const fragments = values.map((value, at) => `${value}/${normals[at]}/${Boolean(stops[at])}`)
  console.log(`  runtime fragments ${JSON.stringify(text)}: ${fragments.join(' ')}`)
}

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
