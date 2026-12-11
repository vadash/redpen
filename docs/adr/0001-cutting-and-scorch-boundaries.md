# Cutting and Scorch boundaries

**Cut raw byte spans, not a rendered DOM.** DOM round-trips strip SillyTavern macros, attribute order, whitespace, custom tags, and raw block contents.

**Model scores narration only.** Measured false positives at 0.99–0.995 deleted valid character voice in dialogue, so the neural pass stays out of dialogue and Scorch handles deterministic dialogue/prose slop.

**Two-tier Scorch gating.** Unambiguous slop (bookkeeping, legal, counting, structural tropes, explicit AI tics) cuts on first hit. Ordinary physical beats and comparatives are repeat-gated over a 5-reply window (read from pre-cut originals when valid) because gating everything leaves obvious slop in history, while cutting habit phrases unconditionally guts legitimate prose.

**UD dependency arcs over CoLA or tag heuristics.** Tag-walking strand rules broke on zero-derivation noun/verb homographs. A CoLA acceptability classifier was rejected because a whole-sentence score cannot identify which kept token a deletion strands and penalizes terse RP fragments. Scorch promotes partial prose cuts via UD arcs (`kept` hanging from `deleted`, deleted subject/copula/object, stranded particle) plus kept-word floors.

**Tag and container boundaries.**
- Only `div` tags carrying inline `style=` stay default-opaque (layout/HUD mocks); unstyled `div` and semantic prose containers (`section`, `article`, etc.) stay cuttable.
- Standalone unpaired unknown tags followed by whitespace or boundary punctuation self-close instead of turning opaque to EOF; content-hugging unclosed tags stay opaque.
- Cleanup prunes an emptied content tag only when a cut collapse point lands inside it and never inside an opaque ancestor, preserving pre-existing empty tags and HUD layout elements.
