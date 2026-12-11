// Regenerates the vendored wink-nlp bundle from the pinned devDependencies.
// Offline build-time only; the runtime loads the committed bundle lazily.
// Usage: node scripts/bundle-wink.mjs
import { copyFileSync, mkdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = new URL('../', import.meta.url)
const outDir = new URL('3rdparty/', root)
mkdirSync(outDir, { recursive: true })

// Only the pos stage runs at runtime: tokenization and the cache already
// carry lemma and stop-word data, so sbd/ner/sentiment/cer stay out.
const contents = [
  "import winkNLP from 'wink-nlp'",
  "import model from 'wink-eng-lite-web-model'",
  "export default winkNLP(model, ['pos'])",
  '',
].join('\n')

const outfile = new URL('wink-nlp-2.4.0.mjs', outDir)
await build({
  stdin: { contents, resolveDir: fileURLToPath(root), loader: 'js' },
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  minify: true,
  outfile: fileURLToPath(outfile),
  banner: {
    js: '// wink-nlp 2.4.0 + wink-eng-lite-web-model 1.8.1, bundled by scripts/bundle-wink.mjs (esbuild, pinned). Do not edit.',
  },
})

for (const [from, to] of [
  ['node_modules/wink-nlp/LICENSE', 'wink-nlp-2.4.0-LICENSE.txt'],
  ['node_modules/wink-eng-lite-web-model/LICENSE', 'wink-eng-lite-web-model-1.8.1-LICENSE.txt'],
]) {
  copyFileSync(new URL(from, root), new URL(to, outDir))
}

console.log(`wrote 3rdparty/wink-nlp-2.4.0.mjs (${statSync(outfile).size} bytes)`)
