# Biome and tsc checkJs on plain JavaScript

Redpen ships as plain ES modules that SillyTavern loads directly in the browser, with no build or bundle step. Quality checks therefore run against the shipped source files in place using Biome, `tsc --noEmit`, Node's built-in test runner, and zero-dependency git hooks.

**Typecheck plain JS in place; no TypeScript build.** `tsconfig.json` runs `tsc --noEmit` with `allowJs`, `checkJs`, and `strictNullChecks: true` across `index.js`, `src/`, `test/`, and `scripts/`, backed by JSDoc contracts in `src/core/types.js` and host ambient declarations in `types/globals.d.ts`. Vendored `3rdparty/` libraries stay outside `tsc`'s program via non-literal dynamic import paths (`pos.js`). Compiling TypeScript was rejected because SillyTavern loads extension files as-is, which would force generated build output into the repo.

**Biome for lint and format.** Biome owns both formatting and linting (`biome ci .`), blocking CI and commits on `correctness` and `suspicious` rules while keeping `complexity`, `performance`, and `style` rules at warning level. An ESLint plus Prettier setup was rejected as unnecessary config and dependency weight for a repo this size. Size rules are the exception (next paragraph).

**Tiered file-size limits in two Biome passes.** Large files caused edit failures for LLM-assisted work, so size rules warn at a soft tier in the main pass and fail at a hard tier in a second `biome ci` pass with its own minimal config, run by `npm run check` and the pre-commit hook over `src/` and `index.js`; tests and scripts are exempt in both passes. Files split at module seams to stay under the warn tier; size rules are never suppressed to fit a file. One config cannot express a warn/error tier (one level and one limit per rule), so the second pass carries the hard tier.

**Zero-dependency test and lab tooling.** Tests run directly on Node's built-in runner (`node --test test/*.test.js`), and `scripts/lab.js` exercises the full pipeline against `.jsonl` chat exports to inspect cuts and verify tag balance without mocking a browser.

**Zero-dependency committed git hooks.** `scripts/setup-hooks.js` (invoked by `prepare`) installs committed hooks that auto-fix and restage staged files, abort on partially staged files, and run `npm run check`. The script exits cleanly when no `.git` directory exists so installing the extension by folder copy or archive never fails. `husky` plus `lint-staged` was rejected to avoid extra dependencies.

## Considered Options

- TypeScript migration with a build step: requires committing compiled JS for SillyTavern.
- ESLint + Prettier + tsc: three tools and configs where two suffice.
- `husky` + `lint-staged` + third-party test frameworks: unnecessary npm dependencies.
- Size rules at warn only: no hard gate; files drift past the soft tier with checks green.
- Size rules at error only: deletes the soft guidance tier.
- `--error-on-warnings`: every warning fails the check and the tolerance band between tiers disappears.
- Per-path overrides at the hard tier: applies by file path, so new oversized files escape until named.
- Custom line-count script: duplicates Biome's code-line counting and diverges from it.

## Consequences

- Type annotations live in JSDoc (`src/core/types.js` and module headers), which is slightly more verbose than `.ts` syntax in exchange for zero build tooling.
- `3rdparty/` is excluded from Biome and typechecking; library wrappers (`pos.js`, `text.js`) carry the boundary types.
- Pre-commit hooks enforce `npm run check` automatically in local clones while `npm install` stays safe in non-git installs.
- The band between size tiers is signal, not failure: checks and commits stay green there; the hard tier is the gate.
