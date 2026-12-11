# ADR

- [0001](./0001-tag-aware-scorch-cut.md): raw-span tag-safe cutting; the model scores narration only; a deterministic scorch pass handles legal filler; built-in pack entries may be repeat-gated instead of cutting on first hit; UD arcs decide strand promotions.
- [0002](./0002-plain-js-quality-gate.md): quality gate on shipped plain JavaScript — Biome lint/format, tsc checkJs with JSDoc, zero-dependency committed hooks.
- [0003](./0003-retain-original-restore-on-demand.md): the full pre-cut reply is retained per swipe in the chat file; each cut records its span and reason at cut time; review and restore are on demand.
- [0004](./0004-vendored-libraries-native-sentences.md): text libraries are vendored as pinned single files in `3rdparty/` and loaded locally, as are the `redpen-slop-11m` weights in `3rdparty/redpen-slop-11m/` and the `transformers.js`/ORT WASM runtime in `3rdparty/transformers-4.3.2/`; sentences come from `Intl.Segmenter` with no fallback; a vendored asset that fails to load is fatal, never retried or fallen back; Dialogue ranges and `pieces()` stay hand-rolled.
- [0005](./0005-derived-tic-suggestions-per-chat.md): tic suggestions recomputed per chat at render; dismissal per chat in chat metadata, adoption into the global word list.
- [0006](./0006-debug-export-llm-feedback-document.md): debug export is a single uncapped Markdown LLM-feedback document with a wrong-only judge prompt, deduplicated per-reply context, a header pattern dictionary, and pack and guard values plumbed into the stored why at cut time.
