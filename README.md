# Redpen

Redpen strips LLM slop from SillyTavern replies in place before it piles up in your chat history. It deletes bad sentences, clauses, and phrases directly from the reply - no rewriting, no second LLM call, no external API.

Once slop lines stay in chat history, models copy their own output and get worse with every reply. Redpen cuts them out automatically while keeping your HTML/HUD tags intact and storing the original text so you can undo anything.

## Install

1. In SillyTavern, open **Extensions → Install extension**.
2. Paste `https://github.com/vadash/redpen`.
3. Configure under **Extensions → Redpen**.

The [Redpen Slop 11M](https://huggingface.co/dempfi/redpen-slop-11m) weights (44 MB ONNX, CC-BY-NC-4.0) ship in `3rdparty/redpen-slop-11m/` and load from the local extension files on first use — no model download. The `@huggingface/transformers` runtime and its ONNX Runtime WASM likewise ship in `3rdparty/transformers-4.3.2/`, so loading the model makes no network requests beyond your SillyTavern server. Everything runs locally on your machine.

## Why two passes

One tool cannot handle both prose slop and dialogue cliches cleanly:

- A small neural classifier is good at spotting generic purple-prose narration (*Her breath hitches*, *jaw tight*), but running it on dialogue or tracker blocks causes false positives on intense character voice.
- Rule/word matching is terrible at general prose, but great at catching exact dialogue habits and "lawyermaxxing" slop (*ledger, noted down, arithmetic, "I counted", "There are rules"*) without touching normal speech.

So Redpen splits the job into two deterministic passes:

### Pass 1 — Local ML model (narration only)

Scores only prose outside quotation marks, bracketed status lines (`[Morning]`), and opaque/tracker tags (`<sola_hud>`, `<details>`, `<bond>`, etc.). Within a per-reply budget (default 30%), it removes:

- Whole slop sentences (*"Her breath hitches."*)
- Slop clauses at the start or end of an otherwise good sentence (*"She crosses the room, chest heaving."* → *"She crosses the room."*)

### Pass 2 — Scorch (words, regexes & POS rules)

Runs after the model across narration, dialogue, and (by default) inside opaque/tracker tags. Uses built-in packs, your custom word/regex list, and English POS lemmas/rules (`compromise` lib).

- **In normal prose/dialogue:** If deleting matched words leaves a broken fragment (e.g. a stranded `"It's ."` or `"that's a  I just invented"`) or exceeds the fallback threshold (default 35% of the sentence), Scorch removes the whole sentence or quote instead.
- **In tracker/HUD rows:** Deleting a slop word inside a labeled field, list item (`- `, `•`), or pipe-delimited row (`|`) caps to just the matched words so the row and its other values survive, even if the leftover text inside that field isn't pretty.

| Input | Pass | Result |
| --- | --- | --- |
| `She sets the cup down, jaw tight.` | Model | `She sets the cup down.` |
| `"That's arithmetic. Stay here."` | Scorch (fallback) | `"Stay here."` |
| `Mask: Showrunner billing it as protocol.` *(inside `<char_matrix>`)* | Scorch (HUD-capped) | `Mask: Showrunner  it as .` |

## Why English only

Every piece of the pipeline assumes English:

- `redpen-slop-11m` was trained exclusively on English fiction and roleplay prose.
- Sentence splitting uses `Intl.Segmenter('en')`, content-density floors use an English stopword list, and lemmatization/structural rules (`compromise`) only parse English grammar.

## Features & Settings

- **Confidence & budget:** Control how strict the ML pass is (`0.95` default; `0.94–0.97` recommended) and the max share of narration it may cut (`30%` default, with a small character floor so short replies can still cut one sentence).
- **Scorch packs:**
  - **Built-in legal/slop list** (on): bookkeeping, legalese, and common LLM clichés (*ledger, filed, canon, load-bearing, "you can't just"*, courtroom indictment patterns).
  - **Quote formulas** (on): contrastive quips and triple repeats (*"Most people would..."*, *"Okay. Okay okay"*).
  - **Body tics** (on): *breath hitches*, *white knuckles*, *mouth opens and closes*, *jaw worked*.
  - **Aggressive everyday legal** (off): common words with non-slop meanings (*court, rule, bill, fee, receipt, itinerary*).
  - **Erotica slop** (off): *ozone, velvet, husky, wrecked*, etc.
- **Custom words & patterns:** One per line or `|`-separated. Single words match by lemma as well as exact form; wrap an entry in `/.../flags` (e.g. `/strike one/iu`) for regex matching.
- **Repeated phrases (Tics):** Scans your last 10 assistant replies for phrases repeating across replies. **Add to list** puts the phrase (or an aligned regex covering its variations) into custom words; **Dismiss** hides it for the current chat only.
- **Opaque tags:** Tags listed here (pre-filled with common HTML layout and RP HUD tags) are hidden from the ML model and never pruned when empty. You can also turn off **Scorch inside opaque tags** to keep trackers untouched.
- **Safety & undo:** Greetings and user messages are never touched. The pre-cut text is saved per swipe in the chat file. Click the scissors icon (**Redpen cuts (N)**) on any reply to inspect deleted spans and why each was cut, or restore it, or use **Cut whole chat**, **Restore**, and **Export debug** in the settings panel.
