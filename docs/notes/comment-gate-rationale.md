# Comment rationale moved out of src/core, src/lists, src/cut, src/scorch, src/app, and index.js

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

## src/cut/cut-cleanup.js

- `FRAGMENT_TRAILING_QUOTED_COMMA` — the space allowance covers a seam-joined pair (`hand, <cut>okay.</cut>"` leaves `hand, "`): the comma and its quote sit apart until spacing cleanup.
- `stripEmptyQuotes` — a spaced pair is a closing quote next to an opening one (`"I'm fine," "Wait …` after a cut), not an empty quote.
- `closeQuoteSpaces()` — smart closers always collapse (unless `smartClosers` is off, for the slice scrub that strips empty quotes first); a straight quote collapses only when its index, offset by `start`, is in `closingStraight`, so an opening ` "` keeps its separating space. `@param closingStraight` — indexes of straight closing quotes, in `fragment` coordinates plus `start`.
- `scrubFragmentText()` — seam spacing order: close straight quotes, strip empty quotes and opening-quote punctuation, then collapse comma runs and spaced punctuation. Live fragments collapse double spaces and trailing blanks before line feeds; slice text (already whitespace-collapsed with empty quotes stripped before smart closers collapse) passes both off. Inside: a deletion at a quote's start can leave `", ` behind, and a dot before a digit is a decimal (`".50 caliber"`), never that orphan; scrubbing a quote down to its punctuation can empty it (`"."` -> `""`); a trimmed clause after a quote can leave `,".` behind.
- `opaqueScrub()` — safe spacing inside opaque content: a cut there can leave double spaces and spaced punctuation (`she assumed  from`, `standing, , x`). Callers pass only non-token ranges (tags, raw blocks, and unclosed regions stay verbatim), and the collapse never touches indentation at a line start.
- `closingStraightOf()` — paired on token-masked text so a quote inside a tag attribute, comment, or raw block cannot flip quote parity for the whole reply.
- `windowParts()` — rendered sentence windows around the collapse points inside, verbatim everywhere else, so untouched sentences keep their bytes (spacing, quotes, comma placement).
- `clean()` `@param scorchOpaque` — scrub opaque spacing only when the scorch lane may cut inside opaque tags; otherwise HUD text stays verbatim. Token ranges stay verbatim: scrubbing them would rewrite nested markup and raw blocks inside an opaque element. `nextIsSentence` — past the skip it reaches a capital, a digit, an opening quote, or the end of the text; a lowercase letter is an attribution continuing the quote, so its comma stays. `nothingAfter` — a quoted comma there ends the reply, so it is orphaned even when the cut seam landed in an earlier fragment. `scrub()` — a cut seam between a quoted comma and what follows (normal dialogue `"Stop it," Alice snapped.` has no seam there, so its comma stays); terminal orphaned comma inside the closing quote (`"I'm fine,"`); a quoted comma at a fragment end just before a tag is orphaned the same way when a cut seam sits there, nothing follows at all, and what follows the tag starts a sentence (`<em>"I'm fine,"</em>` at the reply end). `scrubFragment` plus the reply-tail rule — a quoted comma at a fragment end with nothing after it is an orphan when any seam exists in the reply, even in an earlier fragment.
- `stripOrphanEmphasis()` — removes emphasis markers (`*`/`_`) a cut orphaned: a run with no partner in the remnant at a clause or sentence boundary (`She *let out a breath.*` cut whole leaves the closer behind, handed to the next sentence by the segmenter). Paired markers (including spans over several sentences) survive, as do lone asterisks in ordinary prose (`2 * 3`, footnote `word*`): only boundary-adjacent orphans go. Tags and raw ranges are masked out so an attribute marker cannot pair or orphan. `@param cutPoints` — only orphans inside a seam's sentence window drop, and the trailing double-space collapse stays inside those windows. A run followed by whitespace at a clause or sentence boundary can never open emphasis (a head cut left it behind: `**Heart …,** she walked` leaves `**** she walked`): single `*` runs stay out so list bullets (`* item`) survive; `_` has no bullet meaning.
- `cleanup()` — prune the tags the cuts emptied, scrub quotes and spacing, prune again in case scrubbing emptied a tag, then tidy line ends. Both lanes feed this sequence once, so neither lane leaves its own spacing behind. `cutPoints` are collapse points in `text` coordinates; each pass remaps them, so pre-existing empty tags outside the cuts survive.
- `GUARD_ORDER` (in `cut-scorch-remnant.js`, consumed here via `whyFor`) — guard names in why-report order; the one encoding every consumer filters.

## src/cut/cut-capitalise.js

- `uppercaseAt()` — some letters uppercase to more than one character (ß -> SS, ﬁ -> FI); splicing that in would grow `out` by a character and shift every later offset, breaking the coordinate invariant the span mapping relies on, so only a 1:1 uppercase is applied and the letter keeps its casing.
- `capitaliseAttributions()` — a removed quote can orphan its lowercase attribution (`"..." she`): capitalise that letter so the kept sentence still reads as a sentence. Emphasis markers and HTML tags may sit between the quote and the attribution, but a space or tab in the gap is still required. Inside: a conjunction or adverb after the quote continues the kept clause (`She whispered, and bolted.`), never a new sentence opener.
- `capitaliseHeads()` — a head cut after a quote (`"Wait," her jaw clenched, she walked.`) leaves a continuation of the opening sentence, not a new one: capitalising it would fake a sentence break at the seam.
- `capitaliseScorchHeads()` — a scorch cut at a sentence or quote opening can orphan its lowercase opener (`"No no no, you…"` keeps `"you…"` after cleanup strips the comma): capitalise that letter, as in `capitaliseHeads`. Mid-sentence cuts never qualify.
- `capitaliseSliceOpening()` — with `attribution`, a word that continues the kept clause stays lowercase. Slice text has markup stripped already, so its coordinates are the slice's own.
- `quoteOpensSentence()` — a mid-sentence quote (`She whispered, "...," and bolted.`) reaches a comma instead, and its following word continues the kept clause.
- `isSentenceOpening()` — other tags never qualify: HUD content after `<sola_hud>` keeps its casing.

## src/cut/cut-model.js

- `modelBody()` — a quote blanked at the sentence lead still counts as one kept word, so a short dialogue tag (`"..." she said,`) can carry a tail cut.
- `modelDecide()` — a meta sentence right after interrupted speech (`"I'm, I think —"`) is the speech's own tail, not a fresh slop sentence: cutting it orphans the dangling open quote before it.
- `extendSentenceOverFragment()` — tightly constrained: same line, a word-free gap, no guarded or token range between the cut end and the fragment end (never crosses quotes, statuses, or tags), the fragment is a single word ending in `.`, and no other planned cut already covers it (a fragment with its own planned cut is cut separately, so the extension can never charge or report the same characters twice). Mutates the cut range in place, so the caller's budget cost includes the extension.
- `BUDGET_FLOOR` — on a short reply the proportional budget is smaller than one typical slop sentence and would block every cut; the floor keeps the allowance at 75 counted characters (letters and digits only), about one typical slop sentence. It only binds while the percentage is below it.
- `modelCuts()` — a rejected cut must not keep its extension: later cuts judge fragment coverage against every planned range.

## src/cut/cut-model-candidates.js

- `COORDINATORS` — `with` bare-opens a tight prepositional modifier (`a house with nobody home`), not an independent clause, so it sits with the coordinators: a tail starting at `with` needs clause punctuation before it.
- `TEMPORAL_SUBORDINATORS` — may open a head remainder only when the cut passes the subordinator itself: keeping `as`/`while`/`when` leaves a fragment, and dropping causal or conditional subordinators inverts causality and conditions, so those never split.
- `HEAD_OPENERS` — first kept word of a head remainder must be able to open a sentence: pronoun, determiner, preposition, subordinator, or adverb. A bare verb continuation (`…, dropped to a low rasp.`) is a fragment, not a head cut. `don` stands for the `don't` piece split (`don`/`'`/`t`).
- `TAIL_FILLER` — filler words may score cold inside an otherwise hot tail; content words may not.
- `openerTailStart()` — a coordinator right before the opener belongs to the tail too: cutting at `when` would strand `…, and.` behind it, so the start walks back over the coordinator (and the punctuation before it, when there is one).
- `tailCandidates()` — a hot word early in a clean action clause can be context bleed from a slop tail; the later clause splits here let `readsClean` judge the isolated prefix instead of losing the whole sentence to the first hot index.
- `crossesClause()` — the head scan walks bare words and would otherwise jump over a comma into cold filler (`Heart hammering, the cold ...` reaching `the` past `,`); intra-word marks like the `'` in `didn't` are not boundaries.
- `opensSentence()` — a bare verb continuation is a fragment.
- `headOf()` — mirror of `tailOf` for a leading clause; the kept remainder still has to pass `readsClean` in `modelSentence`.
- `headBoundaryEnd()` — always -1 before a non-temporal subordinator or coordinator, whose remainder would be a dependent fragment.
- `headCandidates()` — boundaries are clause punctuation or a bare temporal subordinator cut past itself (`Her jaw clenched as she walked …` keeps `She walked …`); non-temporal subordinators never split. `modelHead` commits one only when the isolated remainder (or its core after a tail strip) reads clean.

## src/cut/cut-model-validate.js

- `ING_BASE_VERBS` — base verbs whose surface ends in `ing` without being a gerund (`Bring the cup.`): a bare `-ing` root rejects as a fragment, these accept.
- `PAST_ONLY_VERBS` — irregular past-only surfaces: a subjectless, aux-less root in one of these forms is a fragment (`finally sat down`), never an imperative.
- `rootHasVerb()` — a copular predicate root (`legal` in `It is legal`) accepts through its cop child; a verb or auxiliary root accepts when it carries an aux/cop child, its surface is a base `-ing` verb (`Bring …`), or its surface is not otherwise a bare `-ing` form (`dropping …` with no aux rejects); a subjectless past-tense root rejects as a fragment; a noun-phrase root (`her lips right under …`) rejects.
- `tokensHaveVerb()` — the MST may root several tokens; punctuation roots never count.
- `isClean()` — a cached score answers without another scorer call.
- `headCore()` — both-cut tail behind a hot head remainder: the tail the rescored remainder carries, remapped to body coordinates, plus the core text validating it.
- `modelHead()` — slop at both ends defeats either cut alone.
- `partialCuts()` — hot stats plus partial-cut candidates; spans stay empty unless the body is partially hot at or over threshold with tail cuts on; each candidate validates against its own isolated remainder. `@param udParse` — UD parser for head-remainder root checks and tail-strand checks; required whenever either candidate kind exists.

## src/cut/cut-scorch-fallen.js

- `fallenQuotes()` — the segmenter does not split a period inside a quote before a lowercase attribution (`"That is illegal." she said`), so the mixed sentence would score the quote's matches against the attribution's words and leave a partial quote behind. A falling quote is removed whole; the attribution stays for capitalisation. A quote covering the sentence keeps the sentence-wide decision. A second quote (`"that's illegal."` after the attribution) or a trailing quote is judged on its own words too; a word-final quote mid-sentence with no fallen quote yet keeps the sentence-wide decision.
- `fallenQuoteGuards()` — only the removed share, floors, and the arc check apply to a quote on its own words; the comma-trim check does not apply to this scope.
- `fallenQuoteDecision()` — each fallen quote goes whole under its own guards, matches outside it stay one partial decision with no guards, and a label overlapped by a quote goes with it. A quote covering the sentence end, or the sentence's only fallen quote when it trails the sentence, is judged on its own words too, and what remains must still pass the kept-word, content-word, and dangling floors, or the whole sentence goes instead of a fragment. Splitting keeps a quote's guards and whole verdict off the surviving partial cuts. The remainder carries only its floors and outside-token arcs; stored guard values use the remainder counts because the whole-sentence cut spans that scope. Mirror `scorchDecide`: a label inside an opaque block is a HUD field key, so the row and its other values survive instead of the whole fallback; the cut caps to the matched words (deleting the whole quote would empty the field value: `Mood: "That's arithmetic."` keeps `"That's ."`; broken grammar inside a tracker is acceptable where balanced tags and surviving keys are not). A capped quote whose only words are matched still goes whole when words outside it survive on the row (`Note: "Illegal." she said.` keeps `Note: She said.` — no husk remains); with nothing outside but the label key, going whole would leave an empty field value (`Mood:`), so the cut caps to the matched words.

## src/cut/cut-scorch-gates.js

- `lemmaTierInfo()` — custom lemmas win, then first-hit pack, then repeat-gated pack.
- `NO_GATE` — empty gate for annotation passes that resolve `repeatFrom` later.
- `annotateTier()` — identity is pack plus the authored entry key the match already carries: the exact regex string for regex hits, the normalized surface for plain word hits, the bare lemma word for lemma hits (so word and lemma hits on one single-word entry share an identity), and the trope name for structural hits, so variants inside one authored entry share an identity and distinct entries never do. An unclassified match keeps first-hit behaviour rather than being silently swallowed by the gate.
- `noteGateKey()` — lemma hits also register their surface form, so a prior inflection opens the gate for a current word hit on the authored surface (and the reverse through the caller's alias set); when `needed` is given, only identities the current reply actually hit are recorded.
- `gateKeysOfPrior()` — detection mirrors current matching minus the ignore list, minus structural spans: every trope in `TROPE_TIERS` is first-hit, so a structural hit could never open the repeat gate. Regex matchers outside `needed` and lemma parses with no needed lemma never run. Returns a fresh map so callers can parse priors concurrently and merge in priors order.
- `tierLemmaSets()` — one cached parse per entry subset, unioned for the current reply's lemma candidates; skipped only when the current reply holds no word pieces. Per-pack results apply in pack order because pack order decides identity winners.
- `initialMatches()` — tier groups register custom, then first-hit, then repeat-gated, so the higher tier wins a shared span and entry; ignored matches drop here so they cannot swallow an unignored lemma on their span. Repeat-gated matches keep their gate identity but stay unfiltered: the gate is resolved later, once the current reply's own repeat identities are known.
- `repeatGateKeys()` — detection mirrors current hit detection for word, regex, and lemma entries, minus the ignore list: an ignored entry still counts textually in priors. Structural tropes never gate (all are first-hit in `TROPE_TIERS`). One prior carrying the identity opens the gate for every pack. Priors parse concurrently; identities merge in priors order so each key keeps its first index, exactly as sequential reading did.

## src/cut/cut-scorch-match.js

- `decidingRanges()` — wordless sentences carry no tags, lemmas, or structural spans, and with no lemma/structural matches in play only sentences holding a regex match decide at all.
- `udForSentences()` — sentences without a match never parse, and with no match anywhere the parser stays optional. A match in a deciding sentence with no parser is fatal: silently skipping the arc guard would leave broken remnants. Token offsets rebase from slice text to full-text offsets.
- `resolveGate()` — appended lemma/structural candidates annotate and take the ignore check (`initialMatches` hits already did), needed gate identities collect from this reply (word hits also alias their tagged lemma), priors scan only for those, and `repeatFrom` lands on survivors.
- `scorchContext()` `@param priors` / `@param udParse` — priors are previous replies' texts, source-selected and windowed by the caller; absent means repeat-gated entries never fire. `udParse` is the UD parser for deciding sentences holding a match; required then, never called otherwise. Structural trope patterns are built-ins like `WORD_PATTERNS`, so they follow the structural pack settings; the piece tags guard every partial cut below. Lemmas, structural spans, and tags share one wink parse per sentence through the sentence cache.

## src/cut/cut-scorch-matchers.js

- `matchers()` — regex entries keep their own pattern first; every plain entry shares one combined pattern last, so registration order decides which source wins a span collision. Model output uses typographic apostrophes where the word lists use straight ones, and `\b` only sees ASCII word characters; Unicode lookarounds keep custom entries starting or ending with punctuation matchable too.
- `matchersFor()` cache — matchers repeat verbatim across replies under one settings shape, so the compiled lists are memoized by their joined entries and bounded like the entry-lemma cache. Prior-reply detection reuses the same compiled lists.
- `entryIsRegex()` — memoized because tier lookup classifies every entry on every reply.
- `TROPE_TIERS` — structural tropes by name: both structural tropes are first-hit.
- `singleWordEntries()` — phrases and regex entries keep their exact match.
- `tierMaps()` — registered custom first, then first-hit, then repeat-gated, so a duplicated entry string resolves to the higher tier and pack identity follows that winner. Regex entries key by the exact authored string; plain entries by normalized text.
- `addMatches()` — lemma candidates keep span precedence, because a lemma is one list entry reached by inflection and a surface hit on the same span already carries that entry. Other sources dedupe by span and entry, so distinct entries on one span both survive. A candidate `lemma` rides along on lemma matches; structural candidates carry their trope entry.
- `matcherHit()` — regex entries keep their authored pattern key, plain hits key by surface. Shared by current matching and prior gate detection so the two cannot drift.
- `structuralEntry()` — the trope key when the span names a trope, the surface word key otherwise. Shared by current matching and prior gate detection.
- `matchIgnored()` — candidate keys come from `hitCandidateKeys` — the same set recut selection uses — so a settings-typed word or phrase (`word:<surface>`) stops a hit whatever its source: word, lemma, regex surface, or structural surface. A pattern or trope key still stops every hit of that entry. A user-typed `pattern:` key that names no authored entry stops any hit whose surface its regex matches; authored pattern keys stay entry-scoped, so they do not drop same-span hits of other sources.

## src/cut/cut-scorch-quote.js

- `multiQuoteRanges()` / `expandToQuote()` — a multi-sentence quote keeps its marks for the surviving sentences: a sentence stopping at a mark shifts inside it, and a sentence crossing a mark out of the quote keeps that mark as a 1-char island between two ranges instead of truncating the cut at the quote. Expanding here would delete clean neighbouring dialogue over one condemned sentence. When the widening splits across a quote boundary, a sub-range holding no match is clean neighbouring text the segmenter fused into this sentence; only sub-ranges overlapping a match are removed.
- `expandToQuote()` first-sentence rule — a first-sentence cut also takes the separator after it (space, newline, indent), or the break stays stranded inside the quote.
- `wholeSpan()` — the quote goes with the cut when the cut falls inside one, otherwise the kept sentences of that quote inherit a dangling quote mark; then a trailing newline when the cut starts a line.

## src/cut/cut-scorch-remnant.js

- File header — partial-cut policy helpers shared by the remnant verdicts: guard-name order and piece/segment lookups over a context. Kept-word floors live in `src/core/text.js`, shared with the model lane. Grammar viability (whether a cut strands a subject/head/copula) now comes from UD arcs in the remnant module, not from tags here.
- `isCommaLed()` — a match nested inside a comma-led match counts too: the outer span already exempts the whole clause, so its sub-matches must not re-trigger the dangling guard from inside deleted text.
- `remnant()` — density counts merged word segments, not pieces, because contractions are one word.
- `closingQuoteComma()` — smart closing quotes qualify outright; a straight quote only when it ends a known quote range at `match.start` — never a `, "` opening dialogue (`she narrates, "canon shade"`).
- `trimsCommaClause()` — such a trim stays partial when only its share of the sentence passes the whole-sentence fallback fraction; the kept-word, content-word, and dangling floors still apply. Only words that survive the other matches in the sentence count: a first clause gutted by earlier cuts is not viable.
- `arcPromotes()` — a kept token in the slice hangs from a deleted token, a deleted subject leaves its head, or a deleted copula leaves its predicate subject. Tokens of comma-led matches never count as deleted in the main pass, so a comma-clause trim cannot promote from inside the clause it removes, even beside a non-comma match. A kept token trailing the match inside its own comma segment is judged separately with the comma tokens counted deleted: such a token belongs to the removed clause (`bites her lip with a giggle`, `bit her lip white`), while a token past the next comma opens a new segment that may reattach to the kept clause. `sliceExcludes` drops token ranges from the slice (fallen quotes leave the outside remainder judged on outside tokens only): excluded indices go to `arcRule` directly, so an excluded quote token can never promote the outside remainder, while outside tokens either side of the quote still judge arcs between themselves.
- `trailingArcPromotes()` — the slice starts at the match: kept tokens before it are the main clause the trim exists to preserve, and kept tokens past the next comma or semicolon open a new segment that may reattach to it.
- `partialVerdict()` — counted once for the sentence, quote, and remainder verdicts; every viability check reads this result instead of rescoring the remnant. Scopes slice UD tokens to their own span: quotes judge quote tokens, the outside remainder skips fallen-quote tokens given in `sliceExcludes`, and the sentence judges every token.
- `guardNames()` — the derived verdicts (`falls`, `remainderFails`, `whole`) are not guards. `@param capped` — HUD-capped: promotion guards are replaced by `hud-capped`.
- `guardValues()` — filled whenever counts exist even when no guard fired, because rendering decides from guard names.
- `guardValuesFrom()` — the promoting (whole) contributor's counts when one exists, else the first contributing decision carrying counts. The triple stays in one verdict scope instead of mixing scopes that cannot combine, and guard names unioned by `whyFor` read against the counts that actually promoted.
- `hudCapped()` — a field label overlapped by the cut, or a pipe-delimited / list-marked line (a `sola_board` row has no colon label). HUD rows keep their other values, so the cut caps to the matched words instead.
- `emptiesOpaque()` — an emptied SMS `<div>` bubble or a gutted tracker block: such a decision is skipped whole because cleanup prunes only empty `div`s, and a styled div bubble may be intentional, so deleting the last words would leave a husk. Decisions from different sentences are guarded again in `plan`, where all planned ranges are known.
- `wholeCutRanges()` — a label inside an opaque block is a HUD field key and stays protected even when overlapped: its row and other values survive.
- `quoteEndsPunctuation()` — only such a quote was merged with lowercase text after it; a word-final quote (`"legal" loudly`) is mid-sentence dialogue.

## src/cut/cut-scorch.js

- `scorchDecide()` — a label overlapped by the fallback range goes with it; keeping it would leave an empty `Evidence:` header behind. Inside an opaque block the label is a HUD field key instead: cap the cut to the matched words so the row and its other values survive. A partial match can run across blanked tag bytes (`[^.!?\n]*` over a masked tag); subtract token ranges so spans and `why` never record tag text the output keeps.
- `whyFor()` — matches overlapping a merged range dedupe by span and entry (first registration wins), read in span order, and guards union in report order. `@param surface` — hit-text slicer in original coordinates; the lane text can differ in casing after a head cut.
- `quoteAdditions()` — its marks can sit inside the first/last sentence spans, trimmed back by the multi-sentence quote rule.
- `extendOverNumericFragments()` — a backward extension takes a fragment that trails the sentence before it: only steal it when that sentence is itself whole-cut, never from a kept neighbour (`He knocked three times. Three.`). Measure the gap between the sentences themselves: the decision ranges may already have eaten the trailing newline (`wholeSpan`), which would hide a paragraph break between the two sentences.
- `completeQuotes()` — once a numeric fragment extends a whole cut to the last sentence of a quote, the marks and inter-sentence gaps of the quote go with it so no dangling quote marks survive around the removed sentences. Only marks and gaps merge, never the whole span: a sentence covered by its own decision stays removable on its own. Runs after the whole-reply guard in `plan`, so a sentence the guard spared blocks completion and both marks survive around it.
- `plan()` — keep the last sentence when removal would take every word, so redpen never reverts the whole reply. `emptiesOpaque` sees one decision at a time, so two condemned sentences inside one opaque element can jointly empty it: mirror the whole-reply guard per opaque element, clearing the last overlapping decision until a word survives inside each element. Clear whole decisions from the last one back until a word survives: one clear may not uncover anything when an earlier decision's ranges (quote-completion) span the cleared sentence too. Falls back to the last remaining decision so coverage always ends.

## src/cut/cut-span.js

- `restoreSpan()` — null when the span straddles the gap joint or starts before the gap ends, because either shape would swallow the gap itself.
- `blockedAt()` — masked text blanks guarded/markup ranges to spaces, so a whitespace walk that ignores them steps into another lane's territory: one byte into a blanked closing tag, or across a whole blanked quote.
- `coreSpan()` — lane-specific additions build on this range: the model lane eats its space runs around it, and the scorch lane takes the quote and trailing newline. An edge marker balancing an unmatched marker inside the core belongs to this cut (`She *let out a breath.*`): eating the core alone would strand it. An edge marker with no interior partner closes an emphasis span over neighbouring sentences and stays.

## src/cut/cut-text.js

- `tagTokenEnd()` — the markup scanner's attribute-aware end: a `>` inside a quoted attribute value does not close the tag. `openTagEnd` starts just after the tag name, so measure the name first.
- `optionalGapChar()` / `skipGap()` / `lowercaseAfter()` — a line feed counts as gap only under `newline`, a carriage return only under `carriageReturn`, separator punctuation (`, `;`, `:`) only under `punctuation` (for the clause separators a head cut leaves behind); `lowercaseAfter` also requires a space or tab in the gap under `spaced`, and a letter inside `ranges` is removed text, not kept text, so it never counts.

## src/cut/cut-tidy.js

- `sentenceWindow()` — a terminator only bounds when what follows it (past closing quotes) is whitespace or the range end, so a spaced or decimal dot inside the sentence never splits the seam's window. Cleanup only ever rewrites inside these windows, so untouched sentences stay byte-identical.
- `windowStart()` — extended over the sentence before it when the seam lands right after that sentence (only closing quotes and blanks between its end and the point): such a seam joins the two sentences, and artifacts like the spaced dot in `"hello ."` sit left of it inside the joined sentence.

## src/cut/cut.js

- `mapSpans()` — removal holds markup bytes in place even inside a dropped range, so kept segments follow the ranges actually dropped. Range ends map inclusively, so an end on a segment joint stays with the sentence it closes.
- `originalSurface()` — slices the original text, so casing a removal in the intermediate text cannot change the hit text.
- `cutOf()` — `removed` is the trimmed original slice, so `slice(span)` reconciles with `removed` up to surrounding whitespace.
- `reportCuts()` — model entries (a `both` cut reports head and tail separately) minus any a scorch span overlaps, then scorch entries mapped back through the model removal with `removed` recomputed from the original so casing the head pass changed cannot break `slice(span) === removed`. Scorch spans split at model-removal seams: a partial match in the intermediate text can join kept text on either side of a dropped model range, and `mapSpans` alone would wrap it across the gap, overlapping the model entry for the gap. A `whole` span promoted over the remainder splits the same way, so the enclosed model cut keeps its own entry instead of being subsumed into the scorch hit. A seam piece holding only tag bytes (`<em class="x">`) has no word outside markup, even though the tag letters pass a raw `HAS_WORD` test.
- `applyCuts()` — post-cut sequence: remove model ranges, capitalise what a head cut orphaned, plan scorch on the remainder, remove those, capitalise what a fallen quote orphaned, run cleanup, and map scorch spans back through the model removal. A remnant that empties the reply, loses every word, or changes nothing reverts to `text`. Scorch spans split at model-removal seams in the report, so a model cut enclosed by a scorch `whole` promotion keeps its own entry. Collapse points in `cutText` coordinates: where each dropped segment landed after both removals. Cleanup prunes only tags holding a point.
- `redpen()` — a UD asset failure aborts the operation: no fail-open parse exists.
- `fingerprintOf()` — fingerprint over every `DEFAULTS` field plus the derived effective opaque list, so a new setting joins clean-record rescans without a second list to update. String and array settings are lists; they fingerprint alike under different spellings and insertion orders (a clean record under the same ignore set in another order must not rescan).

## src/cut/model.js

- `MODEL` — vendored directory name under `3rdparty/`; q8 copy of upstream `dempfi/redpen-slop-11m`. A single segment keeps transformers.js treating it as a model id resolved against `env.localModelPath`.
- `windowSlice()` — zero-token pieces (emoji etc.) encode to nothing: skip forward instead of closing an empty window that respawns overlapping rows.
- `windowRows()` — sentences past `MAX_TOKENS` split into sliding windows with a 16-piece overlap so their tails still score; the caller merges per-piece probabilities with `Math.max` across windows.
- `batchRows()` — network calls over length-bucketed chunks, each chunk padded only to its own longest row (`pad` ids with a zero mask), logits sliced back per row. One reply-wide pad would stretch every short sentence to the longest window's length.
- `localModelPath()` — `3rdparty/` root transformers.js resolves `MODEL` against: a file-system path under Node (`file:` URLs are not readable by its file loader), or the URL path in the browser (extension files are served next to `index.js`). The path, not the full URL: its metadata probe treats an http(s) local path as a remote URL, skips the local check, and reports every file missing — the tokenizer file list then comes back empty and `AutoTokenizer` dies reading `tokenizer_class`.
- `loadScorer()` — vendored weights only: local models are off by default in browsers, and remote fallback would silently re-download from Hugging Face on a miss. Caches off: a cached load would hide a missing vendored file behind a stale copy. Vendored ONNX Runtime WASM (asyncify pair, the transformers.js default selection): without this the web build points wasmPaths at jsDelivr onnxruntime-web. Browser only: under Node the onnxruntime-node backend ignores it, but setting it there makes transformers.js fetch-preload `file://` URLs and dump stack noise on stderr. A missing WASM backend in the browser fails the load instead of falling back to CDN defaults. Atomic: the scorer returns only when the UD parser also loads, so a missing UD model fails here and not later inside a guard.

## src/core/types.js (S3 additions)

- `PartialVerdict` `@property` descriptions — `counts`: kept pieces, kept content, and removed share; `commaTrim`: whether the cut trims a comma-led clause that stays partial; `below`: whether the remnant drops below the kept-word or content-word floors; `dangling`: whether UD arcs strand a kept token on a deleted head; `falls`: quote verdict — the removed fraction, floor, or arc check fails on the quote alone; `remainderFails`: remainder verdict — the sentence remnant after fallen quotes is no sentence at all; `whole`: sentence verdict — the removed share passes the fallback fraction (a comma-clause trim exempted), or the remnant fails a floor or the arc check.
- `MarkerRun.before` — last non-whitespace char before the run, or `''`.

## src/scorch/pos-tags.js

- `isNoun()` — a noun wink tags `today` reads as a date only, and an ordinal noun reads as a value, so neither counts as a noun.
- `isNegative()` — a bare `t` fragment (the `n't` in `didn't`, split at the apostrophe) is a negation particle: the apostrophe sits in the gap between pieces.
- `uposOf()` — pieces carry the UPOS label only; context predicates take word pieces, not the full piece stream with spaces and punctuation.

## src/scorch/pos.js

- `annotationsOf()` — pieces at a different granularity (contraction fragments inside a term, or a segment-word span covering several terms) bind in `annotateInRange`.
- `analyzeSlice()` `@param structural` — `false` caches a plain entry under a separate key, so a later structural caller still computes the spans.
- `analyzeSentences()` — only the given ranges are parsed; `options.pieces` supplies caller-granularity pieces; pieces outside the parsed ranges keep empty tags and lemma.

## src/scorch/pos-wink.js

- `WINK_PATH` — variable specifier on purpose; a literal pulls the vendored build into tsc's program.
- `nlpFactory()` catch — asset failures carry one marker so callers abort instead of failing open on a missing parse, matching the UD loader.
- `typedLemmaOf()` — wink lemmas are already base forms (verbs) and singulars (nouns), so no transform pass runs; auxiliaries carry no lemma; null for unaligned terms and verbs that follow another verb in their phrase (complements, not heads).
- `TRAP_ENTRIES` — entry forms whose base is a common word of another meaning, or whose inflections are ordinary verbs in another reading: lemmatizing them reaches the base in the other part of speech, so they keep exact match only; listing the base form lemmatizes the base itself.
- `computeEntryLemmas()` — a bare zero-derived word (smell, claim) carries one reading alone, so the verb frame and noun frame together give both readings; an inflected form keeps the reading every frame agrees on (clauses stays a noun); the word list is settings, keyed on joined entries and cached so repeats are Map hits; a rejection stays cached; bounded like `sentenceCache`.

## src/scorch/pos-tropes.js

- `isVerbalForm()` — a bare adjective counts only predicatively (after a verb or the mouth term: fell open, mouth open, closed); a bare adjective elsewhere (a sound close to a sob) never counts.
- `nextGoldfishStage()` — only a verb piece advances, so an adjective close (a sound close to a sob) never completes a span; stage 2 already completes a span and a further open extends it.
- `startsNewSubject()` — except the relative `that` directly after the mouth term.
- `ppAdvance()` — a preposition piece opens a three-term object window; object pieces (not verbs or conjunctions) count down; a verb or conjunction closes the window.
- `goldfishRun()` — null when a new subject before stage 2 aborts: a subject pronoun, or a determiner/noun/pronoun phrase starting a new subject (the door closes after opens as); the relative `that` directly after the mouth term is exempt, as is a noun phrase governed by a preposition (opened in shock, closed); `as` reads as a conjunction, so `opens as the door closes` still aborts at `the`.
- `goldfishRange()` — the sentence must go open then close in order after the mouth term; the completing verb must land within a few terms of the mouth, and a new subject pronoun in between aborts, so a mouth that opens and a distant drawer that opens do not join into one span.
- `structuralInSentence()` — goldfish mouths by a mouth term with a following adverb/adjective/verb run, indictments by `you` with a following adverb/negative/verb run; spans index `text` directly.
- File header — goldfish mouths (body) and the courtroom indictment (legal, sole owner since the `you did …` regex left lists.js); white knuckles is a body regex pack entry.

## src/scorch/pos-tropes-locative.js

- `isLocative()` — following term is not a discourse phrase (in fact, at least) and not indefinite or possessive-led (in my arms, on a dare).
- `indictmentRange()` — adverbs and negations may sit between `you` and the verb phrase (You just stood there, ...); two locatives are ordinary 2nd-person placement (in my arms, before midnight) and never fire.
- `commaJoin()` — a comma alone before the possessive (down, her mouth …), or a comma before a coordinating `and` there (furious, and her mouth …), joins the span; a comma inside a closing quote (now," her mouth …) stays behind.
- `extendOverPossessive()` — without this the possessive is kept text heading a deleted phrase, which the dangling check promotes to a whole-sentence cut; a comma-led clause also takes a following prepositional phrase, kept it would strand on the preceding clause.

## src/scorch/ud.js

- `MODEL` — a single segment keeps transformers.js treating it as a model id resolved against `env.localModelPath`, set by the caller before load.
- `HEADS_SPEC` — variable specifier on purpose; a literal would pull the 2.8 MB heads file into tsc's program.
- `splitWords()` — contractions split so each part gets its own arcs, because a merged contraction breaks the parse.
- `wordPieces()` — a word whose pieces encode to nothing (bare symbol, variation selector) gets an empty span at the current offset so later spans never shift.
- `loadUdParser()` catch — asset and parse failures carry one marker so callers can abort instead of failing open on a missing parse.
- Chunk heads are 1-based inside the chunk; rebase past 0.

## src/scorch/ud-decode.js

- `UdHeads` / `DecodedToken` @property descriptions — field names moved to `src/core/types.js`; head 0 is root, any other head is a 1-based token id.
- File header — the contraction scheme follows the standard Chu-Liu/Edmonds formulation.

## src/scorch/ud-arcs.js

- `keptArcReason()` — a reattach-kind dependent with a surviving head never promotes unless a kept coordinator still points at it (the `cc` of a surviving conjunct strands when its first conjunct dies).
- `deletedObjectReason()` — signed contracts minus contracts leaves signed stranded; kept ledgers and journals minus ledgers and reattaches journals.
- `arcRule()` — a head outside the slice counts as root, so a quote fragment does not promote on a head the caller left out; `excluded` indices (fallen quotes) never judge as dependents and count as outside heads, while kept tokens either side of an excluded run still judge arcs between themselves.

## src/app/history.js

- `recordOf()` — the active swipe slot holds the record for swipeable messages and the top level mirrors it, because a swipe switch replaces the top level from the slot. A top level record still counts when no slot carries one (a record written before swipe slots existed). When another slot carries a record, an active slot without one is an unprocessed swipe: its top level still mirrors the previous swipe, so it must not count as recorded. The host also clones the top level into a fresh swipe's slot when saving it, so a slot holding another swipe's record while the message differs from that record's result is stale for the same reason. The clone lands in a later slot than the record's owner, so only an earlier carrier makes the active slot a clone; the first carrier whose swipe is hand-edited keeps its record (and its diverged state) even if a later clone exists.
- `priorTexts()` — a prior counts from its recorded original while its record is valid (displayed text still equals the recorded result); diverged, restored, unprocessed, and stale-clone messages count from displayed text instead.
- `recutTargets()` — the window counts the newest `limit` eligible messages carrying a record; inside it, messages whose text no longer equals the recorded result (a hand edit) are skipped. With `restored` (an ignore entry was removed) every unchanged recorded message in the window is a target: a message spared while the entry was ignored carries no hit for it, so hits cannot identify it, and the re-cut itself skips messages whose result does not change. A fingerprint mismatch alone never skips: an ignore edit changes the fingerprint by design, and the recorded original is the re-cut input. Indices in `pinned` (the message whose cuts popup carried the clicked Ignore button) are targets under the same recorded, unchanged, and hit rules even when they fall outside the window, so the clicked message re-cuts immediately instead of staying cut under a button that already reads Ignored.
- `processMessage()` — eligibility is decided before the recorded check, so an ineligible message is never counted as recorded. A scorer failure is reported without applying or recording anything. A `continue` or `append` receipt carries text appended to the recorded result; when the message still starts with that result, the whole reply is rebuilt from the recorded original plus the appended text and processed again, so a sentence or quote spanning the join is scored whole and restore returns the joined original. A hand-edited message does not start with the recorded result and stays recorded, keeping its diverged restore behaviour. A clean record (no cuts) written under different settings re-scans from its original on the next pass, so a later threshold or wordlist change can still cut it; a hand-edited clean message stays recorded. Cut records never re-scan implicitly: restore, then re-process. A swipe or edit that lands while scoring runs also stays recorded: the result is discarded rather than written over the new text or into the new swipe's slot. Inside `continued`: the recorded original may end in a blank line that tidy stripped from the result, while the appended text starts with a space, so joining verbatim leaves a stray blank line in the rebuilt reply.
- `restorableCounts()` — walk `stateOf` for every message, not the eligible-only `recordsOf`: `revertAll` restores any recorded message, so counts must match it.
- `PRIOR_WINDOW` — number of previous eligible replies the repeat gate counts. Fixed in code, not a setting.
- `HistoryRecord.fingerprint` @property — settings fingerprint the record was written under; absent on records written before fingerprints existed. `ProcessCounts.error` — asset failure that stopped the batch, present only when stopped for that reason. `RecordState.appended` — text appended past the recorded result; empty unless continued. Unused `WhyHit`/`ScorchWhy` typedef imports dropped.

## src/app/debug-export.js

- File header — caller-prepared active-swipe records in, a judge-ready document out. Stream rendering, remainder previews and why lines live in sibling modules; this file keeps the public seam (`buildDebugExport`/`exportableCutCounts`) and document assembly.
- `buildDebugExport()` priors window — the five eligible replies before this one, oldest first (`priorTexts`); items are that eligible list, so `repeatFrom` indexes this slice.
- `exportableCutCounts()` — callers need totals because the document is a string with no summary object to read counts from.

## src/app/debug-export-types.js

- `@property` descriptions — `ExportSourceRecord.result` is post-cut text never exported verbatim; `spans` are actual removed ranges (merged model+scorch spans), preferred for remainder omission since report cuts can miss seam punctuation. `ExportItem.record` is null on unrecorded messages and contributes nothing. `DebugExportInput.settings` allows partial settings (absent fields fall back to engine defaults) and `messages` is the scanned count printed as-is. `NumberedCut.num` is global C# in span order per reply, input order across replies; `hits` are deduped in stored order, empty on model cuts. `TagPiece.name` is lowercase; `opaque` marks lane-guarded content; `close` marks the closing tag. `HudTag.start`/`end` are content start/end (openEnd, closeStart or tag end when unclosed). `PreparedReply.found` offsets are original coordinates; `spans` are empty on legacy records without spans; `priorOriginals` are parallel to `priorMessages` with null where the prior carries no record. `Tally.dictionary` holds patterns used at least twice in first-use order; `packCounts` is distinct pack per cut; `whole`/`partial` count scorch verdicts; `repeatGated` counts cuts with a repeat-gated hit. `StreamGroup` — stream display group (start, text).

## src/app/debug-remainder.js

- File header — remainder preview shows what live cleanup leaves; slice-local rules (edge emphasis, opening capitalisation) stay here while shared primitives live in `src/cut/cut-capitalise.js` and `src/cut/cut-cleanup.js`.
- `scrubRemainder()` — seam scrub on slice text so spacing live cleanup removed does not show (`, ` after an opening quote, ` ,`, `, .`, space before a closing straight quote). Straight quotes pair over the slice alone; the slice is already whitespace-collapsed, so no double-space collapse runs.
- `stripUnpairedEmphasisEdges()` — a partner may sit outside the slice in kept text, so a trailing run goes only when no marker remains inside and it sits at a clause or sentence boundary; paired runs stay.
- `capitaliseRemainder()` — a cut starting inside the opening run (spaces, emphasis, opening quotes) still orphans the sentence opener, as a scorch head cut does.
- `remainderOf()` — omitting only the one cut would show text another cut on the same sentence removed as if it survived. `spans` win over report cuts: a scorch span split at a model seam drops its punctuation-only piece from the report, so the report alone leaves a lone `.` the live text does not have. The sentence end extends over a trailing emphasis run: the segmenter starts a new sentence at `*`, splitting a closer from its sentence. Reply-edge punctuation and a seam-orphaned quoted comma drop the way live cleanup drops them. `attribution` — only scorch removals orphan an attribution in the next sentence. Inside: the segmenter can give a cut quote its own sentence, leaving the attribution in the next one, so preview that sentence instead of nothing.
- `applyRemainderEdges()` — normal dialogue with no seam after its quote keeps the comma. Orphaned when the removal sits after the quote (attribution cut) or between the comma and the quote (cut sealing the quote). The segmenter can split at the removed span's own terminator, leaving the survivor ending at the comma where live cleanup drops it against the closing quote in the next sentence.

## src/app/debug-stream.js

- File header — tag pieces, the segment walker behind both the marked stream and the remainder survivor, and merged-span display.
- `BR_SENTINEL` — stands in for a `<br>` newline while remainder whitespace collapses, so only br newlines survive collapsing (original newlines do not).
- `pieceText()` — in the stream an opaque edge keeps its tag name so a HUD boundary is not mistaken for narration; inline tags vanish. In remainder mode a block edge is a plain space and a br is the sentinel.
- `sliceWalk()` — every cut and tag boundary inside the range is a breakpoint, so no segment straddles a marker edge or a tag edge. Inside: a piece split by a cut boundary emits its replacement once, at its first segment inside the range.
- `wordlessGap()` — a seam piece the report dropped (`reportCuts`).
- `joinLeadingGap()`/`joinTrailingGap()` — leading/trailing blanks stay outside the marker.
- `joinInternalGaps()` — span-ordered cuts inside one merged span.
- `displayCutsOf()` — report spans extended over wordless gaps inside a merged actual-removal span, so a seam piece the report dropped does not read as kept text. A leading gap joins the first cut, other gaps the preceding cut. Wordful gaps keep their text unmarked rather than attributing it to the wrong cut.
- `streamOf()` — a cut overlapping no sentence stands alone on its own line.

## src/app/debug-why.js

- File header — one why line per cut in C# order, each with its remainder preview where one survives.
- `priorSnippetOf()` — needles are `hit.text`, then the bare word/lemma entry; a `pattern:` entry falls back to its compiled regex, since the prior may word the same pattern differently. Empty when no prior original is available or neither needle appears, so a repeat attribution can be checked against its source instead of naming a message the document may not contain.
- `snippetWindow()` — word-snapped, about 24 characters of context each side, ellipsised where truncated.
- `hitText()` @param `dictionary` — pattern entry to its Pn label. `@param priorMessages` — message indexes of the priors window, oldest first; maps `repeatFrom` to a message. `@param priorOriginals` — recorded originals parallel to `priorMessages`; a repeat hit appends the source excerpt found there.
- `guardText()` @param `fallback` — resolved scorch fallback for the fraction comparison.
- `scorchLine()` @param `fallback` — resolved scorch fallback for guard rendering. `@param priorMessages` — priors window message indexes for repeat rendering. `@param hudTags` — opaque tag ranges for the hud-capped guard. `@param priorOriginals` — priors window originals for repeat source excerpts.
- `whyLinesOf()` — remainder line after a partial scorch or head/tail/both model cut always (even empty), and after a whole scorch or model sentence cut only when a word-bearing survivor remains. A lone quote a multi-sentence quote keeps for its surviving sentences is not prose and previews nothing. `@param fallback` — resolved scorch fallback for guard rendering.

## src/app/ignore-lifecycle.js

- File header — the global/chat replica pair, debounced saves, and the re-cut queue. The host entry owns `deps` and hands it over once at startup; this module owns every mutable lifecycle state beyond the replicas. Replica merge primitives stay in the core ignore store.
- `IgnoreLifecycleHost` @property `epoch` — shared chat-epoch holder (the deps object). `@property deps` — full deps, passed through to `finalize`.
- `recutRestored` — set when a queued edit removed an ignore entry: hits then cannot identify targets.
- `globalIgnoreMap()` — configure runs before every lifecycle call; the fallback only keeps the unconfigured probe path from throwing.
- `sameIgnoreMap()` — comparing `JSON.stringify` output would call converged replicas unequal whenever their stored key order differs, re-saving both stores on every chat switch for no change.
- `syncIgnoreReplicas()` — convergence writes in memory and debounces the global settings only; the chat replica persists on the next host save (an explicit `editIgnore` still saves the chat).
- `scheduleSave()` — rapid clicks on several ignore rows coalesce into one `saveChat()` instead of one concurrent POST per click.
- `editIgnore()` @param `messageIndex` — cuts-popup message to re-cut even outside the recent window.
- `pinnedMesid()` — or undefined when the button carries none (or a malformed one).
- `scheduleRecut()` @param `restored` — an entry was removed from the ignore list. `@param messageIndex` — cuts-popup message to pin for immediate re-cut.
- `clearRecutQueue()` — drops queued edits and their pending pass; they belong to the chat they were made in.
- `runSequentially()` — run `step` over `items` one at a time, in order, stopping when a step returns `'abort'`.
- `drainRecutQueue()` (in `recutRecent` header) — keys queued while a pass runs are picked up by the drain recursion, so no edit is lost to the busy guard. The snapshot batch is dropped, never requeued, when it fails or the chat changes under it: re-arming it would toast an error every second forever, and its keys belong to the previous chat. A failed batch is reported once; the next ignore edit schedules a fresh pass.
- `recutKeys()` — with `restored`, every unchanged recorded message in the window re-cuts, since a message spared while the entry was ignored has no hit for it. Pinned messages re-cut even outside the window. Inside: automatic re-cuts honor the master toggle, like `onMessage`; the explicit Cut whole chat / Restore buttons do not.
- `recutOne()` — re-cut through a scratch message, so a scorer failure or a mid-run edit or swipe discards the result instead of overwriting the live message. The live message and its record are replaced only when the re-cut text differs.
- `configureIgnoreLifecycle()` — hand the host wiring over once at startup, before any lifecycle call.

## src/app/message-pipeline.js

- File header — per-message hooks, popups, batch run, revert, and debug export. Host access and shared state arrive through the deps object the host entry owns.
- `sweepOne()` — a native button, not a div: keyboard focus plus Enter/Space come free and fire the same delegated click in index.js. Reset/focus styles for the button form live with `.redpen_cuts` in style.css.
- `finalize()` — callers keep only their differences: `save: false` when a chat change aborted the batch (nothing saved, status already carries that suffix).
- `onMessage()` — the chat may have changed while the model loaded or scored; the old message must not be rendered into, or saved over, the new chat. Same chat, but the slot may have been deleted or replaced while loading/scoring; never render or save the detached message. A clean pass leaves `mes` byte-identical (cleanup is seam-local), so re-rendering only flickers; the save still persists the clean record.
- `openCuts()` — a swipe swaps `mes` and `swipe_id` on the same object, so the reference check alone cannot tell the popup's target from the new swipe. The slot may have been deleted, replaced, or swiped while the popup was open (same chat, so the epoch alone cannot catch it); never restore into whichever swipe now sits at `id`.
- `openBuiltinList()` — one section per pack (the cuts-popup section classes): headings make the ~1,950-line list scannable, and find-in-page still searches the body text. No filter input: the generic popup offers no lifecycle hook to wire one reliably.
- `runBatch()` — ST splices the live chat array on chat load, so the run holds its own snapshot of the message references. One macrotask per message keeps scrolling smooth and the Cancel click handler running while the whole chat processes.

## src/app/settings-ui.js

- File header — panel fetch, input bindings, and button wiring. Host access and shared state arrive through the deps object the host entry owns.
- `bindSettingInputs()` — bind every `[data-redpen]` settings input to its settings key, with slider readouts and the tic refresh hook.
- `bindPackToggles()` — dim the pack toggles while the built-in list master switch is off.
- `bindSettingsTabs()` inner `activate` — `.active`/`aria-selected` on the buttons and panels, plus roving tabindex (active `0`, the rest `-1`) per the ARIA tabs pattern. The markup ships the same initial roving values.
- `mountSettings()` — no eager `refreshTics` at mount: the tic list renders only inside the drawer, and `bindSettingsTabs` already refreshes it on drawer-toggle (open). Loading wink at mount paid a 3.5MB parse before any chat was cut or the drawer opened; settings/chat-change/finalize paths still refresh while the drawer is in use.

## src/app/tic-skeleton.js

- `CAPITALISED_POSSESSIVE` — wink tags known names, but invented possessive character names get no proper-noun reading; a capitalised possessive is a name for skeleton purposes. Stopwords are filtered before this test, so `That's`/`It's` never reach it.
- Cache — analysis depends on which tags are opaque, so the tag list is part of the key; reusing an entry masked under other tags would leak hidden text. Bounded like the sentence cache in `pos.js`: a long single-chat session otherwise retains every intermediate swipe/edit `mes` string in memory.
- `splitAtQuotes()` — tokens either side of a quote are not contiguous prose, so no gram bridges the marks, while dialogue still counts on its own tokens.
- `isQuoteInitial()` — a capital there is dialogue casing, not a name, so it must not enter `properForms` and suppress the word across the reply.
- `fillSkeletonTokens()` — a piece keeps its lowercased form unless the shared sentence analysis carries a lemma for it. `@param masked` — masked message text the pieces index into. Inside: the first found piece of a range is its sentence head. It never counts as a name, because wink reads a capitalised common noun there as a proper noun and a capital alone proves nothing. `isProper` — a proper noun past its sentence head, so the predicate sees its index within its sentence pieces.
- `analyze()` header — retained skeleton tokens per sentence of one message. Masking blanks ranges without shrinking the text, so every offset still indexes the original message. Inside: tokens either side of a blanked opaque/status range are not contiguous prose: split the sentence there so no gram bridges it. Plain markup (`<em>`) is not guarded, so emphasis still joins. One wink parse per sentence feeds both tags and lemmas.
- `cachedAnalysis()` — LRU touch: re-insert as most-recently-used so eviction drops the stalest analysis, not the oldest-inserted live one.
- `gramsOf()` — a gram spanning the whole sentence marks `whole`, which spares short sentences from the bigram reply floor in `findTics`. Unigrams need `MIN_UNIGRAM_REPLIES` (see `findTics`): skeleton tokens are already non-stopword/non-name, but a single content word in a few replies is ordinary prose, not yet a habit.
- `collectOccurrences()` — visited in chat order so the stored surface form is that of the most recent reply. Inside: surface forms differing only by capitalisation are one variant.
- `Gram.whole` @property — whether the gram is the whole sentence.

## src/app/tic-ui.js

- File header — the busy flag, refresh timer, and refresh sequence are private to this module.
- `renderIgnoreRows()` — callers sync first (mount, chat change, editIgnore); rendering never persists, so it reads the effective keys sync/editIgnore just set.
- `addIgnoreFromInput()` — a `/…/flags` entry is a pattern ignore; anything else is a word or phrase ignore matching the hit surface whatever produced it. A wrapped entry that does not compile is rejected with feedback instead of silently stored as a literal word.
- `scheduleTicRefresh()` — debounced tic refresh for textarea settings: every keystroke would otherwise re-parse replies under new opaque tags and recompile the listed matchers. Discrete toggles refresh immediately.
- `refreshTics()` — only first-hit builtins listed: repeat-gated entries must not suppress suggestions for phrases scorch has not cut.

## src/app/tic.js

- `TicOptions.opaqueTags` @property — explicit effective list; wins verbatim when present (empty means none). Absent: `effectiveOpaqueTags(options)` (default HUD pack on unless `useDefaultOpaqueTags` is false, plus `customOpaqueTags`).
- `joinerFor()` — `\s+` where every form had whitespace, nothing where all were tight, `\s*` where forms disagreed. `@param at` — piece index being joined from the previous one.
- `variantsAt()` — distinct piece texts at one aligned position, in first-seen order, ignoring case: the adoption regex is `/i`, so a `Knuckles`/`knuckles` slot would be redundant.
- `alignedBody()` @param `lists` — equal-length piece lists.
- `listedMatchers()` — regex entries match a surface form directly; plain entries suppress by whole-word match inside a surface form (scorch already cuts them, so a containing phrase is not new) and share one alternation regex built once per call. `plainListed` also carries the plain entries themselves, so an inflected candidate (`audited`, key `V:audit`) suppresses against the listed base (`audit`) that scorch cuts by lemma.
- `rowsFrom()` — prune a candidate only when a surviving longer candidate covers every reply it occurs in and contains its key as a contiguous token slice. A shorter unrelated habit on the same replies survives, and a dismissed, adopted, or listed longer gram suppresses nothing.
- `findTics()` — no gram can reach `MIN_REPLIES` distinct replies below the floor, so skip the analysis entirely (and the wink load it triggers).
- `adoptionEntry()` — the plain phrase when every occurrence surfaced identically, else a `/.../iu` regex alternating the aligned pieces that varied (verb inflections, intervening possessives), so unseen combinations of seen variants still match. Pieces are words plus single punctuation marks. Forms with differing piece counts fall back to alternating the whole forms. Inside: a literal `|` would split into two entries in `customWords`; the regex form keeps it one entry (`splitList` never splits inside `/.../`).

## src/app/ui-helpers.js

- File header — host access (context(), saving) stays in index.js; these take plain objects.
- `applySettings()` — legacy single-field settings, migrated once: `words` became `customWords`, and the old effective `opaqueTags` list became `useDefaultOpaqueTags` + `customOpaqueTags`, preserving the effective opaque list exactly. Stored new fields win; the legacy keys are then dropped so the drawer controls govern again. A stored `undefined` must not override the initial value it shadows.
- `GUARD_LABELS` — human labels for scorch guard names in `why.guards`.
- `ignoreButton()` — pattern entries carry the full pattern as the title because the label stays short. `mesid` stamps the popup's message index on the button so an Ignore click can pin that message for re-cutting even outside the recent recut window.
- `entryIgnored()` — uses the same candidate keys as `matchIgnored`, so any ignore that stops this hit (its entry key, a raw pattern or trope, or a word key on the hit surface) disables it.
- `ignoreButtons()` — hits without an entry get no button.
- `cutWhy()` — model kind and percentage score, or the scorch verdict with its hits and guards.
- `cutEntries()` — display entries for `cutsBody`: record cuts in span order.
- `struckSpan()` — the span carries a `` #number reason `` title and the item quotes a truncated excerpt of what was removed, with Ignore buttons for scorch entries. Lane is the scorch predicate, so a cut colours scorch iff it carries `why`.
- `cutsBody()` @param `ignoredKeys` — effective ignore keys; matching entries render disabled. `@param mesid` — popup message index stamped on Ignore buttons for immediate re-cut.
- `VERSION` sync note — `VERSION` in debug-export stays synced with manifest.json by `scripts/bump.mjs`.
- Casts — inline object-literal `@type` casts classify as prose (trailing brace) and cannot sit mid-body; named typedefs (`CodedError`, `StreamGroup`, `CutListItem`, `TicLists`, `ChangedMessage`, `Sentence`) replace them as pure-type where the checker allows.
