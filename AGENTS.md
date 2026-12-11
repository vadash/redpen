# Redpen

Redpen is a SillyTavern extension that strips LLM roleplay slop from replies in place.

## Why it exists

Modern RP models (GLM 5.x, Claude distills) fall into entrenched patterns: bookkeeping/legalese ("lawyermaxxing": *ledger, noted, arithmetic, "I counted", "You did X, in Y, at Z"*), repetitive body tics (*white knuckles, mouth opens/closes*), and purple prose. Once even a small share of this lands in chat history, models imitate their own previous replies and snowball.

Redpen removes slop deterministically on the client without rewriting prose or calling another LLM.

## Non-negotiable priorities

1. **Tag safety first:** Never parse/serialize via DOM. Operate on raw source offsets (`src/core/markup.js`). Content tags prune when emptied; opaque tags (HUDs, `<details>`, `<style>`, `<script>`, `<svg>`) and unclosed/malformed tags are never pruned or left unbalanced.
2. **Kill slop aggressively; only protect grammar outside trackers:**
   - **Inside opaque/tracker tags (`cappedRanges`):** Broken grammar after deleting a slop word is acceptable as long as tags stay balanced and HUD rows/keys survive (whole cuts cap to matched words).
   - **Outside trackers (narration & dialogue):** Leaving broken prose fragments (`"It's ."`, `"that's a  I just invented"`) poisons context just like slop. Remnant verdicts in `src/cut/cut-scorch-remnant.js` promote broken remnants (UD arcs stranding a kept token, or falling below kept-word floors) to full sentence or quote cuts.
   - **Never empty a reply:** If cuts would remove every word, keep the last condemned whole sentence.
3. **Model never cuts dialogue:** `redpen-slop-11m` scores narration only (`model.narration`). Dialogue slop is handled deterministically by Scorch.

## Architecture & Module Map
Pipeline order, lane contracts, per-module detail: `docs/architecture.md`.
Read the relevant section before touching `src/cut/`, `src/scorch/`, or `src/core/markup.js`.
Invariants in Non-negotiable priorities above bind regardless.

## Tooling & Constraints

- **Quality gate:** Biome for lint/format and `tsc --checkJs` via JSDoc (`// @ts-strict`, shared contracts in `src/core/types.js`, ST globals in `types/globals.d.ts`). Run `npm run check` and `npm test`.
- **File size:** keep files ≤500 lines; Biome warns at 750 and fails at 1000 code lines (blank/comment lines excluded) — split at seams, never suppress size rules.
- **Terminology & decisions:** Follow `GLOSSARY.md` (`Scorch`, `Dialogue`, `Cut`, `Tic`). Architectural invariants live in `docs/adr/` — update them if you change lane contracts or tag/guard behavior.
- **Settings design:** `docs/design.md` is the drawer contract (Summaryception-series tokens, tabs, toggle rows, binding hooks) — update it with any settings markup or style change.
