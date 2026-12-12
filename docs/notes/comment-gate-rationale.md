# Comment rationale moved out of src/core, src/lists, index.js

Long rationale that did not fit the 300-char function-header or 400-char file-header caps after the comment gate. Code references are to the function or constant that carried the note before the move.

## index.js

- `settings()` — sentence and tail trimming have no drawer controls and are forced on, so a stored opt-out from the old toggles cannot strand the setting in a dead state with no UI to re-enable it.
- `loadedScorer()` — a rejected model load stays cached, so a broken model fails once and stays failed; callers toast the failure, so status text from the failed load must not outlive it.
- `init()` chat-change handler — queued ignore edits belong to the chat they were made in; a pass for the previous chat must not run against this chat's records. A pending debounced save survives the switch: `syncIgnoreReplicas` writes the merged replicas into the new chat and its fire persists them instead of saving the previous chat stale.
- Module tail — the host loads this module for side effects; a bare import has no host globals, so wiring runs only where the host is present.

## src/core/text.js

- `blankRanges` @param breaks — offsets whose blanked byte becomes a newline, so the sentence segmenter stops there.
- `inlineCodeSpan()` — the closer is the next run of the same length (neighbouring backticks make a run longer, never a closer) within the same paragraph; a blank line ends the search, as in Markdown block parsing, so two stray backticks paragraphs apart cannot guard everything between them. An unpaired run guards nothing and ends past the run.
- `fenceLines()` — fence lines are returned unpaired; pairing happens in the markup scan when it actually reaches a fence outside a comment or raw block, so a fence inside a comment, `<style>`, or `<pre>` cannot shift every later pairing. A single-line inline code span such as ```code``` is not a block fence opener.
- `STOPWORDS` / `isStopWord()` — content density counts only non-stopwords, so a remnant of pure function words (`That's a.`) is not a sentence. The base set is wink-derived. Irregular negative contractions whose n't-stripped stem is not a word (`wo`, `ca`, `sha`, `ai`, as in `won't`, `can't`, `shan't`, `ain't`) are stopwords because their bases are. `that's` reduces to `that`, `didn't` to `did`, for the contraction-base check.
- `MIN_WORDS_KEPT` / `MIN_CONTENT_WORDS_KEPT` — kept-word floors for partial cuts: a remainder below these is a fragment, shared by the model head/tail spans and the scorch remnant verdicts so both lanes apply the same floor.

## src/core/markup.js

- LANES table — the model lane reads no opaque content, while the scorch lane finds words inside it unless `scorchOpaque` is false. Both lanes hide an unclosed tag up to its known end: an ancestor's close, or EOF. Lane views build on first access, so a caller pays only for its lane.
- `parseMarkup()` — block-level and opaque tags end sentences in both masked views: without a break the segmenter runs the text on either side of the tag together and a whole cut can swallow the neighbouring block. The break sits at the tag's first byte, not its last: scorch regexes run on the whole masked text, so a trailing `[^.!?\n]*` would otherwise consume the blanked tag bytes up to the far edge (`frame</details` in a hit). Raw blocks (style/script/svg/pre/code, fenced code) also end sentences. Technical tags keep their content out of the scorch lane always.
- `removeRanges()` — markup bytes inside a removed range stay, so the dropped set is the ranges minus the markup ranges; coordinate remaps downstream shift by this set alone.
- `pruneEmptyTagsMapped()` — a tag inside an ancestor opaque tag never prunes: an empty HUD part (a progress-fill div, an icon) is layout, not a cut remnant. When `cuts` collapse points are supplied, only a tag whose interior holds a point may prune, so a pre-existing empty tag elsewhere survives an unrelated cut; returned points are remapped into the pruned text for the next pass.

## src/core/markup-labels.js

- `SMALL_LABEL_WORDS` — connectors allowed lowercase inside a Title-Case field name.
- `isFieldLabel()` — inside an opaque block any line-start colon shape is a HUD key; outside one only structural or HUD-shaped names count: a bullet, a bracket prefix, emphasis markers hugging the name, a single-word name, a possessive name, or a Title-Case name. `*` never occurs inside a label name and a `_` before the first letter is an emphasis opener; both mark a HUD-style label. A sentence-case opener is narration, so slop words before its colon stay scorchable.
- `labelRanges()` — the label starts at its first non-blank byte: leading blanks may be a blanked block tag, and a range starting there would fall outside the opaque range the HUD row belongs to.
- `cappedRangesFor()` — lines that start with `- `, `•` or `|`, or contain `|`, are HUD rows (a `sola_board` row has no colon label). A whole cut overlapping one caps to the matched words instead.
- `bareInch()` — no word between the quotes (`10"—"Wait!"`): the next quote opens the following utterance, so the digit quote closes this one.
- `quoteStep()` — an inch mark after a digit (`6'2" tall`) is not an opening quote; only skip it while no quote is open, so a closing quote after a digit inside dialogue still closes. A feet/inches measure inside dialogue (`5'10"`) ends digit-apostrophe-digit before the mark and is skipped even while a quote is open.
- `quoteRanges()` — quotes are scanned over the whole text because dialogue routinely spans paragraphs. A paragraph that reopens its quote closes the previous span at the reopening quote instead of carrying it. A blank line whose next paragraph does not reopen the quote closes the span there, so one unclosed quote cannot swallow following narration paragraphs, unless that paragraph carries the quote to a close attached to its last word. A quote left open at EOF names no range: a stray `"` (inch mark, missed close) would otherwise turn the whole narration tail into dialogue. `@param statuses` — a status line blanked to spaces reads as a space-filled blank line, but a quote spanning it stays open; restored in the `quoteRanges` header `@param` description.

## src/core/markup-scan.js

- `TECHNICAL_TAGS` — form controls are never prose: their content stays out of the scorch lane even when `scorchOpaque` unblanks ordinary opaque tags.
- `BLOCK_TAGS` — tags whose edges are sentence boundaries in masked views; inline tags stay plain spaces so emphasis inside a sentence does not split it.
- `KNOWN_TAGS` — unknown tags are trusted only when a matching close exists; unpaired unknown tags (`<sigh>`) must not blind the rest of the reply. An unpaired unknown tag self-closes only when whitespace, sentence punctuation, or end-of-text follows its open end, so a content-hugging unclosed custom tag stays opaque.
- `DIV_STYLE_ATTR` / `BOOLEAN_ATTRS` — a styled div is a layout/HUD mock while an unstyled div is a prose container. Boolean attributes carry no value; any other bare word in a tag open is prose, not markup.
- `tagAttrsRead()` — prose angle brackets (`<left and then she >`, comparisons and arrows whose `>` sits sentences later) otherwise open an unclosed tag that guards the rest of the reply from every cut. @param inner — text after the tag name, before `>`.
- `scanMarkup()` — inline code spans guard their contents like fences, so a markup example inside one never opens a tag over the rest of the reply; an unpaired backtick run stays ordinary text. An ancestor's close implicitly closes an unclosed tag here, so its unclosed span ends at the ancestor's close, not at EOF. Raw contents are never parsed, so a close tag inside style, script, or svg stays inert. A tag without its close stays opaque, so no lane cuts or prunes it.

## src/core/ignore-store.js

- `PATTERN_IGNORE_CACHE_LIMIT` — compiled `/.../flags` ignores by entry text, bounded like the matcher cache.
- `WORD_TOKENS` — letter/marks sequences with apostrophes kept inside a token; all other punctuation is dropped.
- `TROPE_PHRASES` — trope phrases keyed by a distinctive token or variant appearing in hit text or a trope id.
- `patternIgnoresSurface()` — a user-typed `/…/flags` ignore names no authored entry, so exact candidate keys alone leave it inert. Keys in `skip` (authored pattern keys) are excluded: those stay entry-scoped, so ignoring an authored pattern does not drop a same-span lemma hit on its surface.
- `mergeIgnore()` — per-key last-write-wins: higher stamp wins and `gone` wins a tie, so concurrent edits converge whatever order replicas merge in; entries are copied, so neither input is mutated or aliased. Shortened form now lives in the `mergeIgnore` header.
- `singularsOf()` — the pluralizer owns irregular pairs (`knives`/`knife`, `teeth`/`tooth`); singular inputs such as `glass` and `bus` come back unchanged, so they yield no singular candidate instead of a stripped stem.
- `pluralOf()` — an empty word yields `''`.
- `verbForms()` — the doubled spellings of an undoubled stem (and vice versa) are harmless extra candidates; irregular pasts are not derived.
- `chunkKeys()` — tokenizing splits `non-negotiable terms` into `non`/`negotiable`, so a saved `word:non-negotiable` key would never name a regex hit. Chunks are whitespace spans normalized with edge punctuation stripped, plus their contiguous 2–8 grams.
- `hitCandidateKeys()` — white knuckles moved from a structural trope to a regex entry; a stored `trope:knuckles` ignore still spares its hits. A multiword surface also contributes each of its tokens, so ignoring one word (`word:ledger`) spares a phrase hit containing it (`the ledger`). The tokenized full surface (punctuation dropped) contributes when it has multiple words.

## src/core/types.js

- `@property tags` on `AnnotatedPiece` — UPOS label only; older readings derive through the pos-tags predicates.
- Other `@property` descriptions on `Settings`, `Match`, `ScorchDecision`, `WhyHit`, `UdToken`, `LanePolicy`, `MarkupOptions`, `ParsedMarkup` — dropped as restatements or defaults already visible at call sites; absence/unset rules live with their consumers (`effectiveOpaqueTags`, `patternIgnoresSurface`, lane policies in `markup.js`).

## src/lists/lists.js

- `LITERAL_ESCAPE` — `/` is escaped too, so the fragment also survives inside a `/.../` entry.
- Inline JSDoc inside `tieredBuiltinWords`/`structuralPacks`/`builtinListSections`/`effectiveOpaqueTags` — shortened function headers in `src/lists/lists.js` state the rules: master switch `useDefaultWords: false` empties every pack and a pack leaves only on explicit `false` (`tieredBuiltinWords` header), and an unset switch counts as on to match `builtinWords` before the DEFAULTS merge (`structuralPacks` header).
- PACKS registry — every built-in pack in listing order; the one registry the tier split, structural gates, settings toggles, and export counts derive from. @property descriptions on `Pack` (key/settingKey/title/first/repeat/structural/note) moved to this note.

## src/lists/list-body.js

- `BODY_PATTERNS` opening comment — person variants (Slice 2 widening): patterns carrying both a subject and a possessive now also admit the coherent I/my and you/your pairs in the same alternations; possessive-only patterns stay as authored. Optional-subject widening: leading pronoun subjects in verb-initial patterns are now optional, so proper-name subjects (Elena bit her lip) and subjectless participle clauses (Running a hand down his face, ...) also match; mid-pattern pronouns stay unchanged.
- Fold-in comment in `BODY_PATTERNS` — KEEP-PHRASES folded in as person/subject variants (adjudicated preferred fold; not also listed as plain phrases below).
- `BODY_FIRST_PATTERNS` header — first-hit patterns carry an optional comma/possessive lead, so a comma clause trims cleanly without stranding its possessive; pinch-bridge and swallow-lump first entries narrow their repeat-gated patterns to slop forms only, ordinary rub/swallow forms stay gated. Shortened form now lives in the `list-body.js` file header.

## src/lists/list-counting.js

- `i counted` pattern — `i counted` bundles the subject with its verb, so a plain entry would delete the verb and strand the subject (`every penny ...` left behind); consuming the rest of the clause forces the whole-sentence decision.

## src/lists/list-erotica.js

- Audit note in `EROTICA_PLAIN_WORDS` — everyday bare words deleted in the Slice 2 audit (creamy, coppery, famished, the drenched and glisten families, sizzling, smoldering, molten, the cascade and climax families, husky, gravelly, the musk family, incandescent, sultry, lust, the bliss family, and peers) because repeated use still reads as ordinary prose, and erotic collocations stay covered by patterns below. Section markers (Part 1 KEEP, Part 2 KEEP-WORDS, Part 2 TRAP-CANDIDATES, converted literals, Part 3 KEEP-PHRASES, Part 1 KEEP-PATTERN, Part 2 PATTERNS, Part 3 KEEP-PATTERNS) and the "Existing Slice A entries (verbatim)" marker were section labels in the data file and were dropped as narration; the underlying wordlist adjudication files in `wordlist-input/` remain the record.
- `EROTICA_FIRST_PATTERNS` header — the unambiguous purple formulas below cut on first sight; every remaining erotica entry reads once as scene description, so only the repeated habit across replies is slop.
- Anchored fire verbs in `EROTICA_PATTERNS` — bare fire verbs anchor to erotic subjects (desire/passions/lust/heat/hunger + blaze/ignite/erupt/kindle) because bare forms cut literal campfires, volcanoes, torches, and melting metal. Shortened form now lives in the `list-erotica.js` file header.

## src/lists/list-melodrama.js

- Repeated-double pattern — natural spoken doubles (`Come on, come on`) cut only as a repeated habit.
- `MELODRAMA_FIRST_PATTERNS` header — the repeat shapes already repeat inside one utterance, and the stock formulas below are unambiguous AI teller slop on a single use, so a single occurrence is the habit, not a first use; ordinary beats stay in the repeat-gated patterns above.

## src/lists/list-quips.js

- `you have no say` pattern — the tight-contrast token class drops the adjudicated stray `[` (invalid nested class under `u`); word/apostrophe/hyphen semantics unchanged.
- `QUIPS_FIRST_PATTERNS` header — the contrastive formulas attested as first-use slop in the thread, plus the two whole-utterance quips; every other quips entry is a usable dialogue formula once, so the habit across replies is the slop.
