# Cutting and Scorch boundaries

**Cut raw byte spans, not a rendered DOM.** DOM round-trips strip SillyTavern macros, attribute order, whitespace, custom tags, and raw block contents.

**Pass 1 model cuts narration only; dialogue uses Two-Key gating.** Measured false positives at 0.99–0.995 deleted valid character voice when the token classifier cut dialogue on score alone. Pass 1 therefore stays narration-only, while Pass 2 Two-Key Dialogue Scoring (`src/cut/cut-dialogue-fusion.js`) unlocks BERT-mini inside quoted dialogue only when a high neural score (`dialogueThreshold`, linked to `settings.threshold`) coincides with an independent Key-2 prior (UD frame, snowball consensus, 4th ELECTRA slop head, prototype bank, or user-saved custom vibe) and trims at UD-verified clause boundaries without violating consent/refusal guards.


**Guarded ranges split model runs.** Quotes, opaque content, and status lines separate narration before scoring and candidate selection. Words on opposite sides never form one head or tail, and a rejected crossing candidate cannot suppress a safe whole-run fallback.

**Model whole cuts need sentence-level evidence.** A grammar-rejected partial cut does not justify deleting the clean clause it would break: whole fallback then needs at least two-thirds hot words. Sentences longer than 14 words need at least three-fifths hot words, so one hot simile cannot condemn a long action beat. Short sentences retain the aggressive fallback.

**Model partial cuts keep coordinated finite clauses.** Tail cuts and combined head-and-tail cuts apply the same clause guard. Copular predicates count through their copula child, including adjective and noun predicates; bare participial modifiers remain cuttable.

**Model modifiers need a clean remainder.** Paired punctuation can isolate a modifier inside a sentence. Check the dependencies of the original and the verb of the remainder before scoring the omission. A body tic or repeated narration can lower the threshold for a partial cut only when the remainder loses at least half a point of peak probability. Quotes and opaque regions split prior evidence just as they split scoring runs.

**Model budgets prefer validated partial cuts.** A checked remainder preserves action, so partial cuts consume the budget before whole sentences. Within each group, favor generic physical reactions and repeated filler, then confidence and source order.

**Two-tier Scorch gating.** Unambiguous bookkeeping, legal, counting and structural tropes cut on first hit. Ordinary physical beats and comparatives can carry scene detail, so Scorch requires an earlier occurrence in the same reply or in the previous five eligible replies (pre-cut originals when valid). Related entries such as a breath catching and a breath hitching share a gate. Overlapping matches describe one occurrence. `audit` stays repeat-gated because narration uses it figuratively in similes.

**Alternate swipes and scene vocabulary.** Two distinct inactive generations with the same gate identity supply repeat evidence. Only a count enters cut provenance. A recent user mention can protect a literal Clerical or Legal noun, while longer rhetorical matches and custom entries keep their own verdicts. The settings fingerprint includes a digest of this context so a changed swipe or user message can trigger a rescan without storing its text.

**Writing rhythm.** Melodrama preserves the anchor of an emphatic echo or a sequence of short fragments. An ambiguous pair needs the same cadence in two earlier replies. Quotes, markup and protected ranges break a sequence.

**Preserve scene changes and conditions.** A high score can also cover an object transfer, device state change or the antecedent of the next sentence. Check those before whole removal. An internal omission must keep the punctuation needed by the following clause. Scorch can widen a hit to a detachable comparison or reaction before escalating to a whole sentence.

**Keep objections intact.** A repeated refusal still has meaning. A validated `safeTrim` removes only duplicate words or a detachable formula. Escalating the cut to the surrounding quote could reverse its meaning. Simulated chat blocks also keep speaker boundaries and stay out of model scoring.

**UD dependency arcs over CoLA or tag heuristics.** Tag-walking strand rules broke on zero-derivation noun/verb homographs. A CoLA acceptability classifier was rejected because a whole-sentence score cannot identify which kept token a deletion strands and penalizes terse RP fragments. Scorch promotes partial prose cuts via UD arcs (`kept` hanging from `deleted`, deleted subject/copula/object, stranded particle) plus kept-word floors.

**Complete comma tails trim before whole fallback.** A comma-led match takes trailing modifiers up to the next comma or semicolon before remnant guards run, unless the extension contains a coordinated finite clause. A match that consumes the rest of a comma clause takes its leading comma when the surviving prefix meets the kept-word and content-word floors. A match spanning later sentences leaves the kept sentence's terminal punctuation. The same check applies inside dialogue before quote promotion. The fallback fraction excludes complete trims and still applies to unrelated matches in the remaining text, but a complete leading comma clause can trim without a prefix.

**Deleted conjuncts take their adjacent coordinator.** When UD attaches `and` to a matched second conjunct, Scorch removes both instead of promoting the sentence because `and` lost its head. Other dependents and kept-word floors still judge the remainder.

**Paired asides trim as a unit.** A Scorch hit inside paired em dashes or balanced parentheses removes the aside, not the surrounding actions. Pairing stops at dialogue boundaries. An unspaced em-dash aside leaves one dash when its removal would join adjacent words. An odd number of em dashes in one dialogue or narration segment is ambiguous, so it does not widen dash asides. Kept-word floors and ordinary sentence guards still apply.

**Tag and container boundaries.**
- `div` tags stay default-opaque because they are layout or HUD mocks; semantic prose containers (`section`, `article`, etc.) stay cuttable.
- Unpaired unknown tags resolved after matched pairs close self-close at whitespace, boundary punctuation, or when a closed same-tag inline peer exists in the reply; other unclosed inline tags cap at the first blank line or structural tag so formatting typos cannot blind later prose, while unclosed container/opaque/raw tags stay opaque to EOF.
- Cleanup prunes an emptied content tag only when a cut collapse point lands inside it and never inside an opaque ancestor, preserving pre-existing empty tags and HUD layout elements.
