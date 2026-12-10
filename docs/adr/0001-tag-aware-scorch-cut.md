# Tag-aware cutting with model narration and deterministic scorch

Redpen strips slop from model-written SillyTavern replies in place without rewriting them or calling another LLM. Replies mix narration, dialogue, HTML formatting, and preset-specific tracker/HUD tags, and even a small amount of slop left in chat history causes the model to repeat and amplify those patterns on later turns.

**Cut raw source spans, never a rendered DOM.** A single tag scanner (`markup.js`) parses tags, comments, and raw blocks (`<style>`, `<script>`, `<svg>`) so every byte outside an accepted cut stays untouched. Content tags allow cuts inside their text and prune when emptied. Opaque tags, raw blocks, and unclosed or malformed tags are never pruned and are hidden from the model. A DOM/WYSIWYG round-trip was rejected because it loses custom tags, attribute order, whitespace, raw block contents, and SillyTavern macros.

**The slop model scores narration only.** `redpen-slop-11m` sees masked narration outside quotation marks, bracketed status lines, and opaque/raw/unclosed tags. Within a per-reply budget (`maxCutFraction`, with a small-reply floor), it removes whole slop sentences, leading or trailing slop clauses (`head`, `tail`, `both`), and trailing one-word verb fragments orphaned by a condemned sentence (`Her mouth opens. Closes.`). Measured false positives at 0.99 and 0.995 deleted valid voice lines, so a dialogue confidence threshold was rejected.

**A deterministic scorch pass runs after the model.** Scorch ignores the model budget and cuts across narration, dialogue, and—unless `scorchOpaque` is off—inside opaque tags, while skipping markup, comments, raw/unclosed tags, status lines, and field labels. It combines built-in packs (legal/bookkeeping words and patterns, quote formulas, body tics, plus opt-in aggressive and erotica packs), custom words and `/regex/flags`, POS-lemmatized words, and structural tropes (`scorch-tropes.js`: courtroom indictment under `useDefaultWords`; white-knuckles and goldfish mouth under `packBody`). Word-only deletion was rejected because it leaves fragments; sentence-only deletion was rejected because one word would drop an entire line. Contrastive formulas (`it's not X, it's Y`, `say that again`) were tested against real chat dumps and left unlisted because normal dialogue uses them legitimately.

**Prose promotes broken remnants; opaque trackers cap to words.** Outside opaque tags, eliminating slop and broken fragments outranks preserving partial sentences: a word cut promotes to its whole sentence or quote (preserving attribution outside a fallen quote when viable, and avoiding neighboring sentences inside multi-sentence quotes) when it reaches the fallback fraction (comma-led clause trims exempted), drops below the kept-word or content-word floors, strands a determiner/possessive/preposition before a non-noun-phrase continuation, strands a copula predicate (`It's canon.`), deletes a sentence-initial subject's head noun (`Fanum tax applies…`), or strands a verb between subject and object. Inside opaque tags, tag balance and tracker row survival flip the priority: a whole cut overlapping a HUD row (`cappedRanges` in `markup.js`: opaque field labels, list-marked lines, or pipe-delimited rows) caps to the matched words and records `hud-capped` instead of promotion guards, accepting broken grammar inside the field. Redpen never empties a reply; if scorch would remove every word, the last condemned whole cut is skipped.

## Considered Options

- DOM/WYSIWYG round-trip: loses raw bytes, macros, and custom tags.
- Model cuts inside dialogue: false positives on strong character voice.
- Word-only deletion: leaves broken fragments in prose history.
- Sentence-only filter: deletes valid sentences for a single listed word.

## Consequences

- Opaque HUD rows may retain broken grammar inside a field value so tags and sibling values survive; prose cuts favor whole-sentence/quote removal over leaving fragments.
- Opaque tags are the preset-specific boundary knob; custom HUD presets add their tag names in settings.
- Everything runs locally with no second LLM call: ONNX token classification on narration plus regex/POS scorch (`0004`).
