# Redpen

Redpen is a SillyTavern extension that strips LLM roleplay slop from replies in place.

## Why it exists

Modern RP models (GLM 5.x, Claude distills) fall into entrenched patterns: bookkeeping/legalese ("lawyermaxxing": *ledger, noted, arithmetic, "I counted", "You did X, in Y, at Z"*), repetitive body tics (*white knuckles, mouth opens/closes*), and purple prose. Once even a small share of this lands in chat history, models imitate their own previous replies and snowball.

Redpen removes slop deterministically on the client without rewriting prose or calling another LLM.

## Non-negotiable priorities

1. **Tag safety first:** Never parse/serialize via DOM. Operate on raw source offsets (`src/core/markup.js`). Content tags prune when emptied; opaque tags (HUDs, `<details>`, `<style>`, `<script>`, `<svg>`) and unclosed/malformed tags are never pruned or left unbalanced.
2. **Kill slop aggressively; only protect grammar outside trackers:**
   - **Inside opaque/tracker tags (`cappedRanges`):** Broken grammar after deleting a slop word is acceptable as long as tags stay balanced and HUD rows/keys survive (whole cuts cap to matched words).
   - **Outside trackers (narration & dialogue):** Leaving broken prose fragments (`"It's ."`, `"that's a  I just invented"`) poisons context just like slop. `src/scorch/scorch-guards.js` promotes broken remnants (dangling determiners/copulas/subjects/verbs or falling below kept-word floors) to full sentence or quote cuts.
   - **Never empty a reply:** If cuts would remove every word, keep the last condemned whole sentence.
3. **Model never cuts dialogue:** `redpen-slop-11m` scores narration only (`model.narration`). Dialogue slop is handled deterministically by Scorch.

## Architecture & Module Map

Shipped as plain browser ES modules (no build step). Entry point: `index.js` (SillyTavern wiring + DOM only; pure UI/settings logic lives in `src/app/ui-helpers.js`).

Pipeline order in `src/cut/cut.js` (`redpen()`):

1. **Markup scan (`src/core/markup.js`):** Single source of truth for tag balance, `opaqueRanges`, `rawRanges`, unclosed tags, `quoteRanges`, `statusRanges`, `labelRanges`, and `cappedRanges` (opaque HUD rows). Lane views come from one policy table (`LANES` rows via `parseMarkup(text).lane(policy)`).
   - **Coordinate invariant:** Masking (`blankRanges` in `src/core/text.js`) replaces masked characters with `' '` (preserving string length; `adjacentQuoteBreaks` turns `' '` → `'\n'` so `Intl.Segmenter` splits adjacent quotes). All spans stay in exact character offsets; translation between lane views lives in `src/core/spans.js`.
2. **Model lane (`src/cut/cut-model.js`, `src/cut/model.js`):** Scores `model.narration` via `redpen-slop-11m` (vendored in `3rdparty/redpen-slop-11m/`, loaded locally with remote models disabled; batched per sentence). `transformers.js` and its ONNX Runtime WASM are also vendored (`3rdparty/transformers-4.3.2/`, imported locally in `index.js`, `wasmPaths` set in `loadScorer`) — no CDN. Plans `sentence`, `tail`, `head`, and `both` cuts up to `maxCutFraction` (with `BUDGET_FLOOR`).
3. **Apply model cuts + head capitalisation (`src/cut/cut-finish.js`, `removeRanges`):** `removeRanges` keeps HTML tag bytes inside deleted spans so tags don't break; `dropped` records what was actually removed.
4. **Scorch lane (`src/scorch/scorch-match.js` → `src/cut/cut-scorch.js`):**
   - `src/lists/lists.js`: built-in packs, regex compiler (`regexOf`, `escapeLiteral`), list parser (`splitList`).
   - `src/scorch/pos.js`: lazy dynamic importer of vendored `3rdparty/compromise-14.21.0.mjs` (keep import path non-literal so `tsc` ignores it). Returns pieces annotated in place (`.tags`/`.lemma`: `V:`/`N:` minus `TRAP_ENTRIES`), and caches sentence slices (`s:` structural / `p:` plain; `!structural` reuses warm `s:` hits).
   - `src/scorch/scorch-tropes.js`: structural matchers using `compromise` (`knuckles`, `goldfish`, `indictment`).
   - `src/scorch/scorch-guards.js`: remnant viability guards (`remnant`, `leavesDangling`, `strandsCopula`, `strandsSubject`, `strandsVerb`, `trimsCommaClause`, `partialVerdict`).
   - `src/cut/cut-scorch.js`: `plan()` (per-sentence/quote verdicts, joint opaque-empty re-guard, whole-reply guard, why assembly), multi-sentence quote safety, and `hudCapped` clamping.
5. **Finish & history (`src/cut/cut-finish.js`, `src/core/spans.js`, `src/app/history.js`):** `capitaliseAttributions`, `cleanup` (prune empty tags → scrub spacing/empty quotes → prune again → tidy). `src/core/spans.js` owns coordinate translation (`mapSpans` maps scorch offsets back across `dropped` to original coordinates). `history.js` stores `original`, `result`, `cuts`, `spans`, and `fingerprint` per swipe.
6. **Tic detector (`src/app/tic.js`):** Stateless n-gram detector over the last 10 assistant replies; generates surface-aligned `/.../iu` regexes on adoption.

## Tooling & Constraints

- **Quality gate:** Biome for lint/format and `tsc --checkJs` via JSDoc (`// @ts-strict`, shared contracts in `src/core/types.js`, ST globals in `types/globals.d.ts`). Run `npm run check` and `npm test`.
- **Chat dump testing:** Run `node scripts/lab.js <chat.jsonl>` against real chat exports whenever changing lists, guards, or markup rules to verify cuts and confirm `0 unbalanced after`.
- **Terminology & decisions:** Follow `GLOSSARY.md` (`Scorch`, `Dialogue`, `Cut`, `Tic`). Architectural invariants live in `docs/adr/` — update them if you change lane contracts or tag/guard behavior.
- **Settings design:** `docs/design.md` is the drawer contract (Summaryception-series tokens, tabs, toggle rows, binding hooks) — update it with any settings markup or style change.
