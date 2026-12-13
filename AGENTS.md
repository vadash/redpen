# Redpen

Redpen is a SillyTavern extension that strips LLM roleplay slop from replies in place.

## Why it exists

Modern RP models (GLM 5.x, Claude distills) fall into entrenched patterns: bookkeeping/legalese ("lawyermaxxing": *ledger, noted, arithmetic, "I counted", "You did X, in Y, at Z"*), repetitive body tics (*white knuckles, mouth opens/closes*), and purple prose. Once even a small share of this lands in chat history, models imitate their own previous replies and snowball.

Redpen removes slop deterministically on the client without rewriting prose or calling another LLM.

## Non-negotiable priorities

- Tag safety first
- Kill slop aggressively; small grammar bugs are fine
- Never empty a reply fully
- Model never cuts dialogue

## Architecture & Module Map
Pipeline order, lane contracts, app wiring, per-module detail: `docs/architecture.md`. Read the relevant section before changing pipeline, lane, cut, or `src/app/` wiring. Invariants in Non-negotiable priorities above bind regardless.

## Tooling & Constraints

- **Quality gate:** Biome. Run `npm run check` and `npm test`
- **File size:** keep files ≤750 lines; split at seams, never suppress size rules
- **Settings design:** `docs/design.md` is the drawer contract - update it with any settings markup or style change
- **Comments:** prose only in file header or directly above a function/method/arrow-const
