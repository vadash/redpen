# Vendored single-file libraries; native sentence segmentation

Redpen ships plain ES modules with no build step (0002). Text libraries are therefore vendored as pinned single files in `3rdparty/`, while sentence and word boundaries come from the browser's `Intl.Segmenter`, and quote/piece scanners stay hand-rolled where lane offsets and tokenizer alignment require exact semantics.

**Vendor text libraries in `3rdparty/`, loaded locally.** `compromise` (`3rdparty/compromise-14.21.0.mjs`, `three` tier) provides POS tags, typed lemmas (`V:` infinitives and `N:` singulars), and match views; `3rdparty/stopwords-eng-3.1.5.js` supplies English stopwords (augmented in `text.js` with `she`, `hers`, `herself`, `its` and contraction handling for `won't`/`can't`/`shan't`/`ain't`). Updates are manual file swaps with upstream licenses kept. The `redpen-slop-11m` weights are likewise vendored (`3rdparty/redpen-slop-11m/`: `config.json`, `tokenizer.json`, `tokenizer_config.json`, `onnx/model.onnx`, plus the upstream `README.md` carrying the CC-BY-NC-4.0 license, from `dempfi/redpen-slop-11m` @ `6e272b5`) and loaded locally with remote models disabled. `@huggingface/transformers` 4.3.2 and its ONNX Runtime WASM are vendored too (`3rdparty/transformers-4.3.2/`: the standalone `transformers.js` bundle — the `web` builds keep bare `onnxruntime-web` imports — and `ort-wasm-simd-threaded.asyncify.{mjs,wasm}` from `onnxruntime-web` 1.31.0-dev, upstream licenses kept); `index.js` imports the bundle locally and `loadScorer` points `wasmPaths` at the vendored pair, so model load needs no CDN or HuggingFace.

**`sentences()` and `segmentWords()` use `Intl.Segmenter('en')`.** Sentence segmentation trims whitespace offsets without abbreviation-merging heuristics (`Mr.` splits as its own fragment, accepted). Word-density and Tic extraction use `Intl.Segmenter('en', { granularity: 'word' })` (`segmentWords`) so contractions (`That's`, `didn't`) count as one word, while `pieces()` splits punctuation and apostrophe tokens separately to match `model.js` token alignment and `adoptionEntry` piece alignment.

**`quoteRanges()` and `pieces()` keep custom semantics; POS annotates without shifting offsets.** `quoteRanges()` (`markup.js`) handles multiline paragraph-reopening quotes, inch marks (`6'2"`), and unclosed-quote EOF protection that `compromise` `.quotations()` lacks. Scorch binds POS annotations back onto `pieces()` spans by exact character offsets, so POS never shifts string indices. Single-word plain entries match on the union of exact surface form and typed lemma (`V:` vs `N:` prevents verb/noun cross-hits, and `TRAP_ENTRIES` excludes homographs like `fined`, `logged`, `noted`, `hearing`, `ruling`, and `permit` from lemmatizing onto common words); `/regex/` and multi-word entries stay exact.

**`pos.js` is the sole importer of `compromise`; structural tropes live inside it and guards consume its outputs.** Keeping the dynamic `import(COMPROMISE_PATH)` non-literal in `pos.js` loads `compromise` lazily on first Scorch or Tic need and keeps `tsc` from pulling the 350 KB bundle into its program. Sentence parses are memoized in a bounded 256-entry LRU keyed by `s:` (with structural tropes) or `p:` (plain tags/lemmas for `tic.js`, reusing warm `s:` cache hits when present). Structural tropes inside `pos.js` locate structural slop (`knuckles`, `goldfish`, `indictment`) via `compromise` match views and term validation; the Scorch decision module in `cut-scorch.js` uses `compromise` tags on `pieces()`-aligned spans to catch stranded copulas, determiners, subject heads, and verbs.

## Considered Options

- Runtime CDN imports for NLP/stopwords: adds network failure points for small static code.
- npm dependencies with a bundler: requires committing generated build output (against 0002).
- `sentence-splitter` library: merges across quotes and blank lines, breaking per-sentence fallback math.
- `compromise` `.sentences()` / `.quotations()`: merges `U.S.`/ellipsis boundaries and caps quotation length without raw character offsets.
- Tagify for list inputs: comma-delimited pills corrupt `/.../flags` regex entries.

## Consequences

- The repo carries ~350 KB of vendored JS, the 27 MB vendored transformers/ORT runtime, plus the 44 MB vendored model weights and requires `Intl.Segmenter` in the browser (documented in `README.md`).
- Density counting, lemmatization, and structural tropes are strictly English-only.
- Word-list lemmatization (`entryLemmaCache`) is memoized per unique list, and sentence parses (`sentenceCache`) stay bounded at 256 slices.