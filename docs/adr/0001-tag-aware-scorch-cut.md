# Tag-aware cutting with model narration and deterministic scorch

Redpen cuts slop from model-written roleplay replies without rewriting them. Replies carry HTML and preset-specific markup, local slop models misread intense dialogue as slop, and legalistic filler repeats back into the model's history.

**Cut raw source spans, never a rendered DOM.** A tag tree parsed from the stored reply keeps every tag, attribute, comment, and byte outside the cut. Content tags allow cuts inside their text; empty content tags prune; opaque tags are never cut or pruned. A DOM/WYSIWYG round-trip was rejected because it loses custom tags, attribute order, whitespace, SVG/style contents, and SillyTavern macros.

**The slop model scores narration only.** Dialogue inside quotation marks is never cut by the model. Measured false positives at 0.99 and 0.995 removed good voice lines, so a dialogue confidence threshold was rejected.

**A deterministic scorch pass runs after the model.** It deletes listed legal words and phrases from every text node, skips markup, comments, and field labels, and removes the containing sentence or quote when the deletion reaches the fallback fraction or leaves fewer than three words. It ignores the per-lane cut budget but keeps the three-word floor. Word-only deletion was rejected because it leaves fragments such as "The says"; sentence-only deletion was rejected because one word would remove a whole line.

**Partial cuts must leave a readable remnant (6.0).** Outside opaque/tracker tags, slop removal outranks preserving prose grammar: a word cut promotes to its whole sentence or quote when the remnant would strand a determiner/possessive before a non-noun-phrase continuation (`that's a rule I just invented`), strand a copula predicate (`It's canon.`), delete the head noun of a sentence-initial subject before its finite verb (`Fanum tax applies …`), strand a verb between subject and object, or drop below the word/content floors. Inside opaque tags the priority flips: broken grammar is acceptable, but tags stay balanced and HUD rows survive — a whole cut overlapping a HUD row (label, list-marked, or pipe-delimited line, computed once in markup as `cappedRanges`) caps to the matched words and reports a `hud-capped` guard instead of promotion guards. Structural tropes split by pack: the courtroom indictment is legal slop (`useDefaultWords`), white-knuckles/goldfish are body tics (`packBody` too). Contrastive formulas (`it's not X, it's Y`, `say that again`) were measured on the RP dump and left unlisted: dialogue uses them legitimately.

## Considered Options

- DOM/WYSIWYG round-trip: loses raw bytes and custom tags.
- Model cuts inside dialogue: false positives on good voice lines.
- Word-only deletion: fragments, no fallback.
- Sentence-only lawyer filter: deletes whole lines for one word.

## Consequences

- Scorched replies may contain broken grammar below the fallback.
- Opaque tags are the preset-specific knob; another preset adds its state tags.
- No second LLM call; the scorer is local and the scorch matcher is regex plus compromise POS (lemmas and structural tropes, 0004).
