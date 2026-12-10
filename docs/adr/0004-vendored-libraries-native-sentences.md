# Vendored single-file libraries; native sentence segmentation

Redpen ships plain JavaScript with no build step (0002). Its sentence splitting and Dialogue ranges were hand-rolled, and POS-aware scorch matching needs a real tagger. Text libraries are therefore vendored as single files and sentences come from the browser, while Dialogue and tokenization stay hand-rolled where they carry load-bearing semantics.

**Vendor libraries in `3rdparty/`, loaded locally, never fetched at runtime.** compromise (the `three` tier — the only one with verb/noun selections) serves POS-normalized scorch now and later features by name; the English stopwords list ships as data and feeds scorch content-density counting. Builds are pinned by filename with upstream licenses retained; updating is a manual file swap. The compromise loading is lazy, only when the scorch list is non-empty, behind one wrapper module — the sole importer of the vendored build. The transformers library and model weights are the deliberate exception: they stay remote and browser-cached, because neither fits the single-file rule.

**`sentences()` is `Intl.Segmenter`, unguarded.** Fixed English locale, current trimmed-range contract. No abbreviation merge and no fallback engine: `Mr.` splits off as its own fragment, accepted. Old browsers without `Intl.Segmenter` fail per message through the existing error toast. The support floor and English-only boundary are stated in the README.

**`quoteRanges()` and `pieces()` stay; POS annotates, never re-tokenizes.** quoteRanges carries the multiline-reopen and unpaired-quote semantics 0001 rests on. `pieces()` is the scorer alignment contract in `loadScorer`. Scorch matches on the union of exact form and lemma (verb infinitive, noun singular, plain single-word entries only; `/regex/` and phrase entries stay exact), joined to pieces by exact span, so normalization can only add matches.

**`pos.js` stays the sole importer; tropes and guards consume its annotations (6.0).** The module split keeps the lazy loader, `termsOf`, lemma extraction, the slice caches, and `analyzeSentences` in `pos.js`; structural slop rules (indictment, white-knuckles, goldfish) live in `scorch-tropes.js` and locate candidates with compromise match views (`#Verb`, `#Copula`, `#Possessive`, …) before validating exact term spans — the indictment regex is gone, the compromise rule is its only owner. Remnant guards in `scorch-guards.js` read compromise tags on `pieces()`-aligned terms (copula fragments, determiner continuations, subject heads, contraction fragments kept whole), because camelized tags survive where surface regexes (`endsWith('s')`) misread. The slice cache is shared across structural and tic analysis (`s:` hits serve `p:` lookups).

## Considered Options

- Runtime CDN imports: network dependency, breaks the air-gapped rule the model download already stretches.
- npm dependencies plus a bundling step: generated output would have to be committed, against 0002.
- sentence-splitter for sentences: probed merges across quotes and blank-line paragraphs poison the per-sentence fallback math; output offsets are good, boundaries are not.
- compromise `.sentences()` / `.quotations()`: merges `U.S.` and ellipsis boundaries; quotations are length-capped and expose no character offsets.
- Tagify for the list editors: comma-delimited pills shred `/…/flags` regex entries.

## Consequences

- The repo carries roughly 350 KB of vendored JS; version bumps are manual swaps.
- Browsers without `Intl.Segmenter` are unsupported; the failure shows as a per-message error toast, not a silent no-op.
- The stopwords file is a live scorch dependency; density counting is English-only like sentence segmentation.
