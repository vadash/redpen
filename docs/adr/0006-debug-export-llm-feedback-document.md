# Debug export is a Markdown LLM-feedback document

The debug export's real consumer is an LLM asked to judge list and logic mistakes across every cut in a chat, and the old JSON export served that reader badly: a typical file ran 51.9KB for 19 entries and 83 cuts, about 65% shared context, removed text duplicated on every cut, neighbours re-exported per cut, verbatim regexes repeated, 17-digit scores, spans uninterpretable without the full original, and a stored why with no pack or guard values to attribute a cut to. The export is therefore one uncapped Markdown feedback document, built by `buildDebugExport`, that shows each cut once in deduplicated context with its stored reason.

**One uncapped document with an embedded wrong-only judge prompt.** All replies carrying cuts are exported without a cap, however long the chat; items with no record or no cuts still contribute nothing. The document opens with a judge prompt that asks only for the wrong list first (`C#: <one-line reason>`), then `ok: <count>`, citing C# exactly and inventing no cuts. A summary header counts messages and cuts by kind, scorch verdicts, repeat-gated cuts, guards, and packs, with guards and packs ranked by count descending and every pack enumerated even at zero (a multi-pack cut counts once per pack). An export-time settings line always shows the numerics and lists deviations only, never the `customWords` text. Regexes used at least twice across the export, after per-cut hit deduplication, move into a header dictionary (`P1`.. in first-use order); single-use patterns stay inline.

**A deduplicated per-reply stream with global cut markers.** Each reply renders the sentences touched by any of its cuts plus one neighbour on each side, each sentence once, disjoint groups separated by a standalone `…` line and HTML tags stripped. Cuts are marked inline with global `⟦C#⟧` numbers in span order that never restart per reply; a span overlapping no sentence stands alone as a line holding just its marked removed text.

**A why block beneath each reply's stream.** The why lines follow in C# order: model cuts give kind and score to 2dp; scorch cuts give the verdict, hits deduplicated per cut with pack prefix and `/repeat` when repeat-gated, and guards showing stored fraction and kept values when present and a bare name otherwise. Partial scorch cuts and tail model cuts add a `→ "survivor"` line, with `→ ""` when nothing survives; whole cuts omit it.

**Pack and verdict values are plumbed at cut time into the stored why.** They were never stored before, so pack attribution and guard values cannot be derived at export time. `WhyHit.pack` and the `ScorchWhy` fraction and kept counts are additive optional fields, and `guards` stays a plain list of names. Records stored before this plumbing render degraded, with the pack prefix and guard values omitted, rather than failing.

## Considered Options

- Keep JSON: per-cut key and escape overhead, duplicated removed text and neighbours, and offsets a reader cannot use without the full original beside them.
- Compress with gzip/base64: the receiving LLM cannot read it.
- Per-cut ±2 context blocks: the measured duplication put shared context at about 65% of the file.
- Last-reply-only scope: cross-reply patterns and repeat gates stay invisible, and those are the exact mistakes this export exists to catch.
- Derive pack and guard values at export time: they were not stored, so this is impossible without cut-time plumbing.
- Dual JSON and Markdown exports: two formats to maintain for one consumer.

## Consequences

- The export grows uncapped with chat length, so the user owns the LLM context budget.
- Old JSON consumers break with no shim, and the debug-export tests that pinned identical per-cut context and result exclusion are reversed by design.
