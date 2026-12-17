# Architecture & Module Map

This file maps structure and seams only. Reasons live in `docs/adr/`; project rules in `AGENTS.md`; the settings drawer contract in `docs/design.md`.

## Shape

`index.js` is the host adapter. It owns SillyTavern event wiring, settings persistence, DOM handles, and the one-time scorer load. Runtime code other than the entry lives under `src/`; vendored code under `3rdparty/`.

| Area | Role |
| --- | --- |
| `src/app/` | Orchestration: message pipeline, per-swipe history, ignore lifecycle and re-cut queue, tics and ignore UI, settings drawer, Markdown debug export. |
| `src/cut/` | The cutting pipeline: lane planning, model decisions, Scorch decisions and guards, cleanup, span mapping. |
| `src/scorch/` | Language annotation: POS pieces and predicates, structural tropes, UD decode and arc rules. No cut orchestration. |
| `src/lists/` | Slop data. `PACKS` is the registry for all built-in packs. |
| `src/core/` | Shared primitives and contracts: text offsets and masking, markup scanning and lane views, ignore replica store, typedefs. |
| `3rdparty/` | Vendored runtime, models, and generated static data. |

Dependency rule: `index.js` and `src/app/` may import from the other areas; `cut`, `scorch`, `lists`, and `core` never import `app` or `index`. SillyTavern context, settings, saving, scoring, and status/error reporting reach app modules through `RedpenDeps`; app modules own their own DOM queries.

## Host seam

`RedpenDeps` (`src/core/types.js`) is the one shared object: host access, status and error channels, DOM handles, and batch/revert flags. `index.js` builds it once and passes it to the `createVibeUi`, `createTicUi`, `createMessagePipeline`, and `createIgnoreLifecycle` factories. Each factory keeps its own mutable state and receives the callbacks it needs from the composition root. Factory bodies stay composition-only: helpers remain top-level, and mutable state lives in one object per factory. Do not add another host accessor or make app modules construct their own deps.

## Pipeline

```mermaid
flowchart TD
  A["original reply"] --> B["markup scan: lane views"]
  B --> C["model lane: narration decisions (+ dialogue batch prefetch)"]
  C --> D["apply model cuts"]
  D --> E["scorch lane: lists, UD frames, Two-Key dialogue/semantic scoring, UD guards"]
  E --> F["finish: targeted recheck, capitalisation, cleanup"]
  F --> G["result text + cuts/spans"]
```


- `redpen(text, score, settings, priors, audit?)` in `src/cut/cut.js` is the pipeline seam. Callers provide the text, the scorer, effective settings, and recent eligible replies for repeat gates. It returns `{ text, cuts, spans, failed }`. Only the debug export supplies a `CutAudit` to collect rejected candidates during a read-only replay.
- `src/core/markup-trackers.js` identifies fields in the latest `internal_states` snapshot. With tracker cleaning on, `src/cut/cut-trackers.js` supplies Scorch decisions for those fields. Each speaker's thoughts use separate prior text. Generic Scorch and cleanup skip the snapshots.
- Built-in semantic cuts obey the enabled domain packs and the model's calibrated dialogue/narration thresholds. A spoken-register score cannot attribute a cut to an unrelated enabled pack.
- `src/app/message-pipeline.js` drives history's per-message and batch runs, and owns popups, sweep, revert, and debug export around them.
- `src/app/ignore-lifecycle.js` debounces ignore replicas and queues re-cuts. It drives history's `processMessage`; it does not own records.
- `src/scorch/tic-skeleton.js` shares masked sentence analysis between temporary Body pack matches, survivor counts and manual suggestions. `replyContext` supplies recent user wording for literal noun and gesture protection, and distinct inactive swipes for repeat gates. Only manual adoption feeds `customWords`.
- `src/app/debug-review.js` joins saved cuts with read-only replay by active message and swipe and flags possible broken joins. The drawer uses one-based IDs throughout. `debug-export.js` prepares cut provenance for the drawer and the lab. `survivor-review.js` groups remaining phrases by dialogue, narration, reaction and scene vocabulary. It uses user messages only for overlap counts. `tracker-review.js` compares each reply's latest snapshot with the next assistant reply's prose. The lab uses labeled synthetic replies for independent quality metrics.

## Seams

| Seam | Contract | Owner |
| --- | --- | --- |
| Deps | One host/state object, configured once at startup. | `src/core/types.js`, built by `index.js` |
| Markup lanes | One tag scan; tag balance, opaque, quote, status, label, and token ranges come from `parseMarkup(text).lane(LANES.*)`. Consumers do not scan tags themselves. | `src/core/markup*.js` |
| Score | `batch`/`prefetch` for scoring plus `udParse` for arc guards. Loaded once by the host entry; lanes receive it. | `src/cut/model.js`, owned by `index.js` |
| Packs | One `PACKS` row per built-in pack. Tiers, built-in word sections, structural gates, and export counts derive from it. `Settings`, the drawer markup, and `DEFAULTS` still spell pack keys, so a new pack touches all four. | `src/lists/lists.js` |
| Pipeline result | Cut decisions in, result text plus reportable spans out. Cut ordering, removal, and offset translation stay inside `cut.js`. | `src/cut/cut.js` |
| History record | Pre-cut `original` with result and provenance, one writer per swipe. | `src/app/history.js` |
| Ignore store | Last-write-wins replica merge in core; lifecycle and queueing in app. | `src/core/ignore-store.js`, `src/app/ignore-lifecycle.js` |
| Cleanup | Live cuts own capitalisation and seam cleanup. The drawer report shows displayed prose. The lab previews raw omissions. | `src/cut/cut-capitalise.js`, `src/cut/cut-cleanup.js`, `src/app/debug-remainder.js` |
| POS | Annotation returns pieces; predicate modules translate tags, surface, and lemma into consumer readings. Callers use predicates, not raw UPOS. | `src/scorch/pos*.js` |
| UD | Decoder produces tokens and arcs; `ud-arcs` applies the promotion rule. The cut verdict stays in `src/cut/`. | `src/scorch/ud*.js` |

## Coordinate invariant

Every span is a character offset into the text its stage received. Masking and lane views replace characters in place and preserve string length, so lane offsets stay aligned with that input. Model cuts shorten the text before Scorch runs; `cut.js` keeps the dropped ledger and maps Scorch spans back to original offsets. Do not add a coordinate system that needs translation outside `cut.js`.
