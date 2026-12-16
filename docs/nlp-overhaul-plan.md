# Redpen NLP Overhaul & Anti-Fragility Plan

> **Purpose:** Self-contained review + batch-by-batch execution spec for replacing brittle regexes, benchmaxxed fixtures, and duplicated slop rules with generic NLP built on Redpen's existing stack (`redpen-ud-electra-small-q8`, `redpen-slop-11m-q8`, `wink-nlp`, `english-top-3000-frequency.mjs`).
> **Execution mode:** Implement batch by batch across fresh sessions, preserving a real-RP baseline from Batch 0 for final before/after comparison.

---

## 0. Context, Premises & Repo Constraints

### Operating Premises (Override Older ADRs Where Conflicting)
1. **User never RPs legal, counting, bookkeeping, or adjacent domains.** Defensive protection of legal/counting nouns in dialogue or user vocabulary is unnecessary and actively hurts recall on lawyermaxxing slop.
2. **ADRs and existing doc rules are recommendations, not hard walls** (e.g., ADR 0001's ban on running the neural classifier in dialogue and broad dialogue protection can be revisited with safer mechanisms like two-key gating).
3. **Non-negotiable invariants that still hold (`AGENTS.md`):**
   - Tag safety first (raw-byte coordinate invariant; never break SillyTavern markup/macros/opaque tags).
   - Kill slop aggressively; small grammar blemishes are acceptable.
   - Never empty a reply fully.
   - Quality gates: `npm run check` (Biome + `ts-slopcop` + `tsc --noEmit`) and `npm test`.
   - File size cap: keep every JS file `<= 750` lines; split at seams, never suppress rules.
   - Comments: prose only in file header or directly above a function/method/arrow-const.
   - If settings markup/styles change, update `docs/design.md`.

### Existing NLP Assets Already Vendored (Zero New Heavy Deps Required)
- **`3rdparty/redpen-slop-11m-q8`**: 4-layer BERT-mini (256d, 11.1M params), token-level `clean`/`slop` probabilities, ~4,700 sent/s CPU, 128-token windows (`src/cut/model.js`). Currently **narration-only** (`LANES.model` masks quotes in `src/core/markup.js:26-35`).
- **`3rdparty/redpen-ud-electra-small-q8`**: 12-layer ELECTRA-small (256d), fine-tuned on UD English-EWT — 91.14% UAS / 89.06% LAS / 96.19% UPOS in JS (`src/scorch/ud.js`, `src/scorch/ud-arcs.js`). Computes `last_hidden_state` (`256d` per word) and decodes arcs/deprels/UPOS in pure JS. Currently used **only as a post-hoc veto** on regex/punctuation candidates.
- **`wink-nlp` + `wink-eng-lite-web-model`**: POS, typed lemmas (`N:`/`V:` in `src/scorch/pos-wink.js:144-151`), stopwords, sentence/token spans (`src/scorch/pos.js`, `src/scorch/pos-tags.js`). Currently **not imported by the model lane at all**.
- **`3rdparty/english-top-3000-frequency.mjs`**: baseline English frequency table (currently used only in `src/app/tic.js:22`).

---

## 1. Audit Summary: Benchmaxxing, Fragility & Duplication

### 1.1 Benchmaxxing & Circular Evaluation
- **`test/lists/harness.js:83`** asserts `rows.patterns.length === patterns.length` ("one fixture per pattern") and tests `matchersFor()` directly without POS, UD, or model paths. Every regex mirrors a single hand-written fixture.
- **Production regexes hardcoding individual test sentences:**
  - `in the car` baked into `src/cut/cut-rhetoric.js:36,46` and `src/lists/list-legal.js:607` for `test/lists/cases/legal.txt:7` (*"That's the law, I made it in the car."*).
  - `src/lists/list-counting.js:156-164` verbatim templates (`that was NUM. SUBJ waited for NUM`, `NUM—no, NUM`, `wait, make it NUM`, `escaped ... count`, `that wasn't NUM ..., it was NUM`, `SUBJ wasn't counting, except...`) matching `test/lists/cases/counting.txt:93-101`.
  - `src/cut/cut-commentary.js:15,27` hardcodes `^a big one$` and `^the truth (?:keeps|kept) arriving ahead of OBJECT$` for `test/cut/cut-commentary.test.js:28,55`.
  - `src/cut/cut-dialogue.js:19` hardcodes `, my (lawyer|attorney)..., (which is me, )? i'm the \1` for `test/cut/cut-dialogue-fallback.test.js:9`.
  - `src/cut/cut-rhetoric.js:42` hardcodes `locked(?: in(?: (?:in )?all (?:fifty|50) states)?)?` for `test/cut/cut-rhetoric.test.js:11`.
  - `src/cut/cut-auto-tics.js:62-69,222` hardcodes `run` as a synonym for `trace` specifically for `test/cut/cut-auto-tics.test.js:25-31`.
  - `src/cut/cut-speech-tics.js:65-157` whack-a-mole `LITERAL_WHOLE_NOUN` whitelist (`pizza`, `hour`, `chapter`, `doctor`, `chore list`) fails on `a whole sandwich` or `a whole episode`.
- **Circular lab scripts:** `scripts/lab-synthetic.js` hand-authors 6 tiny scenes mirroring built-in literals; `scripts/lab.js:153-200` checks self-consistency against prior runs rather than blind precision/recall on unseen paraphrases.
- **Uncalibrated magic thresholds:**
  - `SPAN_FLOOR = 0.5`, `STILL_SLOP = 0.7` (`src/cut/cut-model-candidates.js:10-11`).
  - `modifierFloor` clamps at `0.75` across thresholds `0.94–0.97` (`src/cut/cut-model-modifiers.js:70-71`) with arbitrary `0.13`/`0.05` discounts (`:83-101`).
  - `BUDGET_FLOOR = 75` (`src/cut/cut-model-budget.js:12,89`) lets a 120-char reply lose >60% despite `maxCutFraction = 0.25`.
  - `REQUIRED_PRIORS = 2` (`cut-rhythm.js:24`), `MIN_PRIORS = 3` (`cut-auto-tics.js:14`, `cut-auto-frames.js:41`), `48`-char sentence cap (`cut-rhythm.js:81`, `cut-rhythm-nlp.js:40`).

### 1.2 GLM Lawyermaxxing Slop Audit (Reference Archetypes)

| Archetype | Current Status | Root Cause / Paraphrase Breakage |
| --- | --- | --- |
| *"You can't just say..."* | **Missed / Protected** | `src/lists/list-quips.js:65` requires punctuation immediately after `just` AND is repeat-gated (`lists.js:189`). `src/cut/cut-dialogue.js:10` (`INTERRUPTION`) protects `you can't just…`! |
| *"You did X, in Y, at Z."* | **Partial** | `src/scorch/pos-tropes-locative.js:67-68,135-145` rejects declarative 2-locative `.` sentences, rejects `in a dark room` (`a/an` banned), and requires commas. |
| *"That's three times now. THREE. I counted"* | **Brittle literal** | `src/lists/list-counting.js:69-70` misses *"Three times now. THREE. I counted"* (no `"That's"`), numbers >20, named subjects (`Mara counted`). |
| *"That's a new rule. I just made it"* / *"There are rules!"* | **Brittle literal** | `src/lists/list-sequence.js:4` (`NEXT = [.!?][ \t]{1,2}`) breaks on newlines or `*emphasis*`. `cut-rhetoric.js:31-52,215` breaks on tense (`I didn't make the rules`, `This is now the law`), single-clause lines (`actCount < 2`), or narration. |
| *"Logged."* / *"Filed."* / *"Noted down."* | **Surface-only trap** | `src/scorch/pos-wink.js:154-168` disables lemma expansion for trap words while surface-matching literally; misses *"Recorded."*, *"Archived."*, *"Entered."*, *"Marked down."* |
| *"It's arithmetic."* / *"That's illegal!"* | **Bare word only** | Misses *"It's just math"*, *"That's unlawful/forbidden/against the rules"*. |
| *"For the record..."* / *"That goes in my ledger."* | **Suppressed in dialogue** | `src/cut/cut-dialogue.js:11-12,99` (`REQUIREMENT`) drops **all** legal/clerical/quip hits on any quote containing `privacy`, `consent`, `permission`, `i refuse`, `footage`, `cameras`, etc. |
| *"mouth opens, closes, opens again"* | **Narrow POS** | `src/scorch/pos-tropes.js:25-31` only matches `open/reopen/close` on `mouth/lips/jaw` within 10 terms; misses `parted/gaped/shut/snapped shut`. |
| *"knuckles turn white"* | **Regex list** | `src/lists/list-body.js:30-31,243-246` misses `fingers went white`, `knuckles blanched/chalky`, `its`/named possessors (`Mara's knuckles`). |

### 1.3 Systemic Duplication & Mechanical Bugs

1. **Duplicated detection silos:**
   - Legal/mock-authority in 4 places: `list-legal.js`, `cut-rhetoric.js`, `cut-dialogue.js`, `list-quips.js:22-24`.
   - Counting in 2 places: `list-counting.js` and `cut-rhetoric.js:57-63`.
   - Body/gestures in 5 places: `list-body.js`, `pos-tropes.js`, `cut-auto-tics.js`, `cut-auto-frames.js`, plus body-noun regexes in `cut-model-actions.js:13-15` and `cut-model-budget.js:14`.
   - Exact duplicate modifier regex: `cut-speech-tics.js:28-29` (`MODIFIER`) vs `cut-speech-stutter.js:30-31` (`FILLER_MODIFIER`).
   - 5 inconsistent `protectedSpan` / `touchesProtected` helpers across `cut-rhythm.js`, `cut-rhythm-nlp.js`, `cut-commentary.js`, `cut-auto-frames.js`, `cut-dialogue.js`.
   - 2 near-duplicate backward quote/tag scanners in `cut-capitalise.js:117-154` and `:267-302`, plus duplicated punctuation char classes in `cut-cleanup.js:23-36` and `cut-tidy.js:8-14`.
2. **Model lane blind to wink & underusing UD:**
   - `src/cut/cut-model-validate.js:25-175` hand-lists ~140 irregular verbs (`PAST_ONLY_VERBS`, `ED_BASE_VERBS`, `ING_BASE_VERBS`) and uses `endsWith('ed'/'ing')`.
   - `src/cut/cut-model-candidates.js:132-153` uses hardcoded `TAIL_FILLER` (missing `from`, `by`, `for`, `this`, `my`, `your`) instead of UD UPOS.
   - `src/cut/cut-model-candidates.js:192-370` discovers boundaries by punctuation/opener lists instead of walking UD constituent subtrees (`advcl`, `acl`, `obl`, `parataxis`, `conj`, `ccomp`).
   - `src/cut/cut-model-actions.js:8-39` classifies eventivity/beats via giant verb/noun regexes instead of UD predicate structure.
3. **Concrete mechanical bugs to fix early:**
   - `src/cut/cut-capitalise.js:84`: `bare.endsWith('ly')` misclassifies `Italy`, `July`, `Emily`, `family`, `early`, `only` as lowercase continuations.
   - `src/cut/cut-scorch-match.js:272`: `swipeCounts` skipped for all remaining keys if even 1 needed key matched priors (`gate.size < needed.size` check works only when unmet, wait: verify exact condition when `alternatives.length >= 2`, and ensure every unmet key checks swipe votes regardless of prior hits).
   - `src/cut/cut-scorch-quote.js:126-159`: `expandToQuote()` merges `[min, max]` across multiple separate quotes in one sentence, swallowing intervening narration.
   - `src/cut/cut-scorch-parenthetical.js:16-67`: one stray/odd em-dash disables all em-dash aside pairing in that entire segment.
   - `src/scorch/ud.js:182-243`: hidden size `256` hardcoded in `.subarray(at * maxLen * 256, ...)` instead of reading tensor dim; cross-chunk UD arcs fall out of slice and become root in `ud-arcs.js:18-26`.
   - `src/cut/cut-rhythm-nlp.js:335`: requires `paragraph.length >= 2`, blind to single-sentence RP paragraphs; `cut-rhythm.js:21-22` only checks `do/does/did` negatives (misses `couldn't`/`won't`).
   - `src/cut/cut-model-guards.js:93-97`: antecedent guard only vetoes when reference sentence is `kind === 'sentence'`, leaving partial cuts with dangling references.
   - `src/cut/cut-scorch-remnant.js:359-395`: `guardValuesFrom` can pair guard names from one contributor with counts from another.

---

## 2. Batch-by-Batch Implementation Plan

Each batch is designed to be **independently mergeable, green on `npm run check` and `npm test`, and measurable against the Batch 0 baseline**.

### Batch 0 — Real-RP Baseline & Anti-Benchmaxxing Eval Harness
**Goal:** Lock in a before-snapshot on real RP chats and establish a paraphrase-mutation benchmark so every subsequent batch proves real generalization (and never regresses clean prose).

- **Create / Modify:**
  - `scripts/lab-paraphrase.js` (new): independent evaluation harness with:
    1. **Slop Holdout Set (~80–120 sentences)** covering GLM lawyermaxxing, counting, bookkeeping, indictments, prohibitions (`You can't just say...`), body tics (mouth/knuckles/gestures), melodrama/commentary, in both narration and dialogue.
    2. **Clean Human Fiction / RP Negatives (~80–120 sentences)** containing realistic dialogue, emotional objections, numbers in normal scene prose (clock times, ages, distances), and physical actions that must NOT be cut.
    3. **Deterministic Paraphrase Mutator** applying transformations to slop cases:
       - Tense shifts (`don't` ↔ `didn't`, present ↔ past)
       - Pronoun ↔ proper name (`her knuckles` ↔ `Mara's knuckles`, `she counted` ↔ `Elena counted`)
       - Narration ↔ dialogue quote wrapping
       - Punctuation/markdown jitter (`,` ↔ `—` ↔ `.`, `*emphasis*`, double spaces/newlines)
       - Synonym swaps (`rule`↔`policy`/`statute`, `made`↔`invented`/`decreed`, `open/close`↔`part/shut`, `three`↔`twenty-seven`)
    4. Outputs structured JSON + Markdown table: `Base Recall`, `Paraphrase Recall`, `Dialogue Recall`, `Clean FP Rate`, `Tag Safety Violations`, `Empty-Reply Count`.
  - `scripts/lab-baseline.mjs` (new or flag on `scripts/lab.js`): saves a JSON snapshot of `lab.js` metrics on the user's real RP `.jsonl` export(s) + `lab-paraphrase.js` scores into `local://` or a gitignored `tmp/baseline-before.json` (never commit private chat logs).
  - Relax `test/lists/harness.js:83` so deleting redundant regexes in later batches does not fail an artificial `rows.patterns.length === patterns.length` mirror check (keep negative/trap assertions and behavioral coverage).
- **Acceptance:**
  - Baseline JSON recorded on both `lab-paraphrase.js` and real RP `.jsonl` (if provided).
  - `npm run check && npm test` green.

---

### Batch 1 — P0 Mechanical Fixes & "Never RP Legal/Counting" Policy Cutover
**Goal:** Fix verified low-level bugs and stop dialogue guards / vocabulary guards from shielding legal/counting slop.

- **Changes:**
  1. **Dialogue & vocabulary policy (`src/cut/cut-dialogue.js`, `src/cut/cut-vocabulary.js`, `src/cut/cut-scorch-match.js`):**
     - Scope `REQUIREMENT` protection in `cut-dialogue.js` to the **refusal/boundary clause itself** (or only protect genuine consent/safety objections from *non-legal* cuts), NEVER letting `privacy`/`consent`/`permission`/`i refuse` veto legal/clerical/counting hits elsewhere in the sentence.
     - Remove `INTERRUPTION` (`you can't just…`) from `protect` in `cut-dialogue.js:10` — that phrase is prime GLM slop, not a protected objection.
     - Add setting / default behavior for aggressive legal/counting posture (or disable `cut-vocabulary.js` legal/clerical noun protection by default since user never RPs legal/counting; keep optional toggle if needed and document in `docs/design.md` only if UI changes).
     - Fix `list-quips.js:65` (or handle immediately via prohibition rule) so `"You can't just say/do/decide..."` cuts on first hit.
  2. **Mechanical bug fixes:**
     - `src/cut/cut-capitalise.js:84`: replace `bare.endsWith('ly')` with wink POS `isAdverb` (or exclude proper nouns + known non-adverbs `only`, `early`, `family`, `Italy`, `July`, `Emily`, `friendly`, `likely`, etc.).
     - `src/cut/cut-scorch-quote.js:126-159`: fix `expandToQuote()` so multiple separate quotes in one sentence produce separate ranges instead of collapsing narration between them.
     - `src/cut/cut-scorch-parenthetical.js:16-67`: isolate odd em-dash handling locally instead of disabling all em-dash pairs in the segment.
     - `src/cut/cut-model-budget.js:89`: cap `budget` so `BUDGET_FLOOR` never exceeds e.g. `Math.min(BUDGET_FLOOR, size * 0.5)` on tiny replies.
     - `src/scorch/ud.js:182-243`: read hidden dim dynamically from `outputs.last_hidden_state.dims[2]` instead of hardcoded `256`.
     - `src/cut/cut-scorch-match.js:272`: ensure swipe-vote repeat evidence runs for all unmet keys even when some other keys already matched priors.
     - Unify duplicated `protectedSpan` into one shared helper in `src/core/markup.js` (or `src/cut/cut-text.js`) and share `MODIFIER` between `cut-speech-tics.js` and `cut-speech-stutter.js`.
- **Verification:** Add targeted unit tests for each fixed bug; run `npm run check`, `npm test`, and `lab-paraphrase.js` diff against Batch 0.

---

### Batch 2 — Unified UD Dependency-Frame Engine (`src/scorch/ud-frames.js`)
**Goal:** Replace ~1,000+ lines of brittle regexes across counting, legal rhetoric, clerical bookkeeping, indictments, and commentary with a single declarative UD + wink-lemma dependency-frame matcher.

- **Design (`src/scorch/ud-frames.js`):**
  - Input: UD tokens (`udParse`) + wink lemmas aligned by character span (`pos.js`).
  - Core primitives:
    - `lemmaOf(token)` (wink typed/bare lemma aligned to UD token offset)
    - `childrenOf(tokens, headIdx, deprel?)`, `subtreeSpan(tokens, rootIdx)`, `clauseSpan(tokens, rootIdx)`
    - Frame rule format returning `{ start, end, pack, family, tier, safeTrim }` in raw offsets.
  - **5 Generic Frame Families (work in BOTH narration and dialogue):**
    1. **Counting / Tallying** (replaces ~95 regexes in `src/lists/list-counting.js` + counting branch of `src/cut/cut-rhetoric.js`):
       - Any clause containing `NUM` + head/dependent lemma in `{count, tally, score, strike, time, occasion, mark, notch, point, infraction, warning, deflection, round, step}` (any number, any tense, any subject including names).
       - Copular/resultative count verdicts: `nsubj(that|this|it|we|you)` + `verb(be|make|hit|reach|put|bring|push)` + `NUM` (excluding clock times `at 3:00` / ages `she was ten` / durations `for three hours`).
       - Cross-sentence numeral echo: same `NUM` value repeated across adjacent clauses/sentences (`three ... THREE`, `twice ... twice`).
    2. **Rule-making / Lawyermaxxing / Prohibition** (replaces `src/cut/cut-rhetoric.js`, most of `src/lists/list-legal.js` patterns, and `MOCK_RULE`/`MOCK_COUNSEL`/`ASIDE` in `src/cut/cut-dialogue.js`):
       - Predicate-argument frame: `verb ∈ {make, invent, write, create, decide, enforce, witness, follow, break, add, declare, decree, issue}` + `obj/nsubj:pass ∈ {rule, law, policy, canon, statute, protocol, format, order, decree, precedent}` (any tense, modifier, negation, or word order; single-clause allowed—drop `actCount >= 2`!).
       - Copular/verdict frame: `cop` + predicate in `{rule, law, illegal, unlawful, binding, void, canon, official, arithmetic, math, settled, dismissed, overruled, sustained, guilty, innocent}`.
       - Prohibition frame: `nsubj(you)` + modal/negation (`can/could/do/be/get` + `not/n't`) + `just/simply/get/allow/decide/say/do` (catches `"You can't just say..."` and all paraphrases).
       - Slim `list-legal.js` & `list-clerical.js` down to **root domain lemmas only** (~80–120 clean roots leveraging wink lemmatization, deleting hundreds of manually enumerated inflections and redundant multi-word phrases like `'the ledger'` / `'mental ledger'` when `'ledger'` already matches).
    3. **Bookkeeping / Clerical** (replaces brittle `list-clerical.js` phrase regexes + trap workarounds):
       - `verb ∈ {file, log, note, record, enter, archive, chalk, catalog, audit, itemize, tally}` + `obl/obj ∈ {record, ledger, file, vault, tab, book, list, column, drawer, spreadsheet, margin}` **OR** standalone 1–3 word past-participle/adverbial sentence fragment (`"Filed."`, `"Logged."`, `"Noted down."`, `"Duly archived."`).
    4. **Indictment (`You did X, in Y, at Z`)** (replaces `src/scorch/pos-tropes-locative.js` & `src/scorch/pos-tropes-indictment.js`):
       - `nsubj(you)` + past-tense `VERB` + `>= 2` `obl` dependents with spatial/temporal/evidential `case` (`in`, `on`, `at`, `before`, `after`, `during`, `front`, `outside`, `inside`, `with`, `to`) — works with or without commas, with `a/an` (`in a dark room`), with plain `.` periods, and gathers immediately following rootless `obl` fragments (`"In my kitchen. At midnight."`).
    5. **Meta-Commentary & Contrast** (replaces `src/cut/cut-commentary.js` fixed endings and brittle `cut-rhythm-nlp.js` contrast regexes):
       - Evaluative trailing clause (`conj`/`parataxis`/`acl:relcl`): subject `that`/`which`/`it` + evaluative lemma (`problem`, `worse`, `part`, `scary`, `loud`, `cost`, `admit`, `matter`, `close`) or `and + PROPN/PRON + (know|mean|hate|care) + it/that`.
       - Contrast pairs: `advmod(not|never)` + parallel-UPOS `conj`/`parataxis` across `,`, `—`, or `.` (`Not a smirk, a grin.` / `Not anger—relief.` / `Never fear. Relief.`).
- **Performance note:** UD parsing currently runs only on Scorch-matched sentences (`cut-scorch-match.js`). For UD frames, run a **cheap wink-lemma / UPOS pre-filter** (e.g., sentence contains a `NUM`, a trigger lemma, `you + past`, `not/never`, or a trailing `which/and`) so ELECTRA UD only parses candidate sentences—keeping median reply latency fast.
- **Files:** Create `src/scorch/ud-frames.js` (+ split by family if nearing 750 lines), wire into `src/cut/cut-scorch-match.js`, delete/shrink `cut-rhetoric.js`, `cut-commentary.js`, `pos-tropes-locative.js`, `pos-tropes-indictment.js`, `list-counting.js`, `list-legal.js`, `list-clerical.js`.
- **Verification:** `npm run check`, `npm test`, verify all `$$IMG1$$` archetypes + paraphrased variants pass in `lab-paraphrase.js`.

---

### Batch 3 — Model Lane NLP Upgrade: UD Subtree Generation & Wink Lemmas
**Goal:** Stop using hand-maintained verb tables and punctuation heuristics in the model lane; let UD generate clause/modifier cut candidates directly.

- **Changes:**
  1. **Replace hand-coded morphology in `src/cut/cut-model-validate.js`:**
     - Delete `PAST_ONLY_VERBS` (~140 entries), `ED_BASE_VERBS`, `ING_BASE_VERBS`, and `endsWith('ed'/'ing')` heuristics.
     - Feed wink POS/tense/lemma annotations (`src/scorch/pos.js`) into model validation alongside UD tokens (`upos`, `deprel`, `aux`/`cop` children).
  2. **Replace `TAIL_FILLER` & `HEAD_OPENERS` (`src/cut/cut-model-candidates.js`):**
     - Replace `TAIL_FILLER` with UD UPOS set (`DET`, `ADP`, `PRON`, `CCONJ`, `SCONJ`, `PART`, `AUX`).
     - Flip candidate generation: for any sentence with `max(prob) >= floor`, run UD first and enumerate every detachable constituent subtree (`advcl`, `acl`, `obl`, `parataxis`, `conj`, `appos`, `ccomp`) in `src/cut/cut-model-subtrees.js`.
     - Score each subtree by span-local mean/peak probability (not whole-sentence max `state.candidates.top`, fixing priority tie-breaking in `cut-model-budget.js:95-100`).
     - Validate deletions directly through `arcRule()` (`src/scorch/ud-arcs.js`) instead of maintaining duplicate ad-hoc `tailDropsClause`/`independentPredicate` rules.
  3. **Fix model guards & thresholds:**
     - Fix `src/cut/cut-model-guards.js:93-97` so antecedent protection checks partial cuts too, not only `kind === 'sentence'`.
     - Replace `OBJECT_ACTION`/`BEAT` giant surface regexes in `src/cut/cut-model-actions.js` with lemma sets + UD transitivity (`obj` non-body concrete noun = scene event).
     - Calibrate `SPAN_FLOOR`, `STILL_SLOP`, and `modifierFloor` against `lab-paraphrase.js` and link them cleanly to `settings.threshold`.
- **Verification:** `npm run check`, `npm test`, `lab-paraphrase.js` + `scripts/lab.js` latency check.

---

### Batch 4 — Unified Body / Gesture / "Snowball Radar" Engine
**Goal:** Replace 4 overlapping body-tic engines (`list-body.js`, `pos-tropes.js`, `cut-auto-tics.js`, `cut-auto-frames.js`) with a single model-agnostic dependency-triple burstiness engine + unified anatomical frames.

- **Design:**
  1. **Unified Goldfish & Anatomical State Frames** (in `src/scorch/ud-frames.js` or `src/scorch/ud-body.js`):
     - Expanded anatomical lemma set (~45 nouns: `mouth, lips, jaw, knuckle, finger, hand, fist, thumb, palm, wrist, throat, neck, chest, shoulder, knee, thigh, brow, eye, eyelid, lash, gaze, breath, pulse, heart, tongue, teeth, spine, stomach, cheek`, etc.).
     - **Goldfish frame:** same mouth-area noun (`mouth/lips/jaw`) with opposite-polarity verbs (`{open, part, gape, drop, unhinge}` ↔ `{close, shut, press, snap, clamp, seal}`) within 2 clauses — works for any tense, any possessor (including proper names!), and punctuation.
     - **Color/tension frame:** `(knuckle|finger|hand|fist|lip)` + `(turn|go|grow|bleach|blanch|whiten|drain|tighten|clench)` + `(white|pale|ashen|chalky|bloodless|tight)` — catches `"Mara's fingers went chalky"` and `"knuckles turned white"`.
  2. **Dependency-Triple Snowball Radar (`src/scorch/snowball.js`):**
     - Extract normalized UD triples `(head_lemma, deprel, dep_lemma)` from current reply, recent prior replies, **and inactive swipes** (no proper-noun ban: normalize `PROPN` to `<CHAR>` so `Mara's thumb traced` and `Elena's thumb traced` share one triple!).
     - Weight each triple using inverse frequency from `3rdparty/english-top-3000-frequency.mjs`.
     - **Trigger conditions:**
       - Appears in **>= 2 inactive swipes** of the same turn (model prior consensus → cut on turn 1!).
       - OR burstiness score exceeds threshold over the rolling reply window (automatically catches novel tics from GLM-5/6, Claude, DeepSeek without editing any word list).
     - Also extend `cut-rhythm.js` / `cut-rhythm-nlp.js`: support all negative auxiliaries (`couldn't`, `wouldn't`, `won't`, `can't`), single-sentence paragraphs for ambient codas, and UD-based discourse opener detection instead of `Then|Meanwhile|Suddenly`.
  3. **Retire deadweight:** delete `cut-auto-tics.js`, `cut-auto-frames.js`, `pos-tropes.js` (goldfish), and collapse repeat-tier regexes in `list-body.js` (keeping only truly idiomatic first-hit phrases not covered by frames/snowball).
- **Verification:** `npm run check`, `npm test`, verify multi-reply & multi-swipe snowball catching in `lab-paraphrase.js` and `test/cut/`.

---

### Batch 5 — Two-Key Dialogue Scoring (Unlocking `redpen-slop-11m` in Dialogue)
**Goal:** Revisit ADR 0001 safely: bring neural generalization to spoken RP slop without the 0.99 standalone dialogue false-positive problem.

- **Design:**
  - Add a dialogue scoring mode in `src/cut/cut-model.js` (and pass `score` or dialogue scores into Scorch/fusion):
    - Run `redpen-slop-11m` on quoted dialogue sentences (batch alongside narration — at 4,700 sent/s, cost is <2 ms per reply).
    - **Two-Key Fusion Rule:** a dialogue clause is eligible for neural cut ONLY when **both** keys fire:
      1. **Key 1 (Neural):** token/clause slop probability `>= dialogueThreshold` (e.g., `0.85`–`0.90`, tuned on `lab-paraphrase.js`).
      2. **Key 2 (Structural / Semantic Prior):** clause contains *any* weak slop signal:
         - `NUM` token, OR
         - legal/clerical/rule/bookkeeping/meta-commentary root lemma, OR
         - accusation/prohibition UD frame (`you + past + obl`, `you + neg-modal`), OR
         - contrastive `Not X, Y` arc, OR
         - high snowball-radar score (repeats across swipes or recent replies), OR
         - (once Batch 6 lands) high prototype/4th-head similarity.
    - Cut at **UD subtree / clause boundary** (validated by `arcRule()`), preserving surrounding clean dialogue in the same quote!
- **Verification:** Measure Dialogue Recall vs Clean Dialogue FP Rate on `lab-paraphrase.js` (target: `< 1%` clean dialogue FP, huge jump in spoken paraphrase recall).

---

### Batch 6 — Crazy High-Leverage Bets (Choose & Sequence Based on Batch 5 Results)

#### Track 6A — 4th Tiny JS Head on Frozen ELECTRA-small (Highest Quality Ceiling)
- **Why:** `src/scorch/ud.js` already computes 12-layer ELECTRA `last_hidden_state` (`256d`) per word. Adding a 4th linear/2-layer MLP head in pure JS (~15–30 KB quantized weights in `3rdparty/redpen-ud-electra-small-q8/`) costs **0 extra RAM, 0 extra ONNX load, <0.2 ms inference**.
- **Labels (multi-label per clause via mean-pooled word hidden states):**
  `[lawyermaxxing, counting_bookkeeping, meta_commentary, body_tic, spoken_slop]`
- **Training recipe (offline Python script in `scripts/train-electra-head/`):**
  1. Freeze `redpen-ud-electra-small-q8` encoder; extract `256d` pooled clause embeddings on ~3k–10k labeled clauses (real RP logs + synthetic LLM paraphrases + clean human fiction negatives, with strict held-out split).
  2. Train L2-regularized logistic/MLP classifier in PyTorch/scikit-learn; export weights as int8/fp16 JSON/binary.
  3. Load in `src/scorch/ud.js` alongside arc/deprel/UPOS heads; expose clause domain probabilities to Scorch + Two-Key Dialogue fusion.

#### Track 6B — Prototype Bank + One-Click "Ban Vibe" (Static Embeddings / Model2Vec)
- **Why:** Lets users ban *semantic patterns* from a single surviving example without writing regexes.
- **Design:**
  - Either reuse mean-pooled ELECTRA clause embeddings (zero new files) or vendor a tiny quantized Model2Vec table (`~3–6 MB`, `<0.1 ms` pure JS).
  - Ship ~30–50 positive prototypes per pack + ~50 clean RP anchors; compute contrastive margin `max(sim_pos) - max(sim_neg)`.
  - Wire a **"Ban similar"** button in `src/app/survivor-review.js` / `src/app/tic-ui.js` (update `docs/design.md`) that appends the sentence's embedding vector to user settings (`customPrototypes`) and triggers recut.

#### Track 6C — SillyTavern Upstream "Vaccination" (Live Logit-Bias Feedback Loop)
- **Why:** Stop the LLM from burning 25% of its output tokens on slop that Redpen immediately deletes.
- **Design:**
  - Optional toggle in settings (`docs/design.md` + `index.js`).
  - Hook SillyTavern's `GENERATE_BEFORE_COMBINE_PROMPTS` / generation payload event to inject mild negative logit bias (`-1.5` to `-3.5`) on:
    1. Core lawyermaxxing/clerical tokens (`ledger`, `arithmetic`, `triplicate`, `canon`, `statute`, `indictment`, `knuckles`, `counted`) when Legal/Clerical/Counting packs are enabled.
    2. Top chat-local snowball lemmas from `src/app/tic.js` / `snowball.js` (capped at e.g. 20 tokens so fluency never degrades).

---

## 3. Final Before / After Real-RP Verification Protocol

Once all planned batches are implemented:

1. **Automated Suite:**
   - `npm run check` (Biome, `ts-slopcop`, `tsc --noEmit`) — zero warnings/errors.
   - `npm test` — 100% green.
2. **Paraphrase Holdout Comparison (`scripts/lab-paraphrase.js`):**
   - Compare Batch 0 snapshot vs final run on:
     - `Base Recall` (known slop)
     - `Paraphrase Recall` (tense/name/synonym/punctuation/dialogue mutations — **primary metric**)
     - `Dialogue Slop Recall`
     - `Clean Fiction FP Rate`
     - `Unbalanced Tags` (must remain `0`) & `Emptied Replies` (must remain `0`)
3. **Real RP Before/After Diff (`scripts/lab.js` on real `.jsonl` chat exports):**
   - Run baseline commit vs final branch on the **exact same real RP `.jsonl` chats** (`--originals`).
   - Produce side-by-side comparison report:
     - Total cuts & cut-character fraction
     - Newly caught real slop survivors (especially spoken lawyermaxxing, counting, paraphrased body tics)
     - Newly spared clean lines (reduced FPs)
     - Broken-join audit (`debug-review.js` checks)
     - Per-reply latency (p50 / p95 ms)
     - Total regex / list line count before vs after.
