# Biome and tsc checkJs on plain JavaScript

Redpen ships as plain JavaScript that SillyTavern loads in the browser and Node imports on the server, with no build step. The quality gate therefore runs on the shipped files in place: Biome for lint and format, `tsc --checkJs` for types, and committed git hooks with no extra dependencies.

**Typecheck in place; no TypeScript migration.** Type safety comes from `tsc --checkJs`, JSDoc types, and ambient declarations for host globals, with strictness ratcheted per file. Migrating to TypeScript was rejected because the shipped files are loaded as-is by SillyTavern and Node; a build step would force committed build output into a drop-in extension.

**Biome for lint and format, tsc for types.** One tool owns lint and format, with only correctness-class rules blocking. The ESLint plus Prettier plus tsc trio was rejected as dependency and config weight a repo this size does not need; it remains the fallback if a rule Biome lacks becomes necessary.

**Zero-dependency committed hooks.** A committed hooks directory, installed by a fail-safe `prepare` script, auto-fixes and restages staged files, aborts on partially staged files, then runs the full check. husky plus lint-staged was rejected as extra dependencies. The `prepare` script must never break installation from a copied extension folder without a `.git` directory.

## Considered Options

- TypeScript migration with build: shipped JS is loaded directly; output would have to be committed.
- ESLint plus Prettier plus tsc: standard, but three tools and configs where two suffice.
- husky plus lint-staged: standard hook tooling, more dependencies than this gate needs.
