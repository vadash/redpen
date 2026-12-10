# Tic suggestions derived per chat, with surface-aligned regex adoption

A repeated-phrase detector invites stored suggestion lists and a separate fuzzy-matching lane. Both are avoided: chat history itself is the source of truth, and adopted suggestions compile straight into `customWords` using the existing exact or regex Scorch matcher.

**Derived on demand over the last 10 eligible replies, never persisted.** Whenever the drawer renders or settings/messages change, `findTics` (`tic.js`) scans the last 10 non-user, non-system, non-greeting replies, counting each candidate at most once per reply. An in-memory 256-entry Promise cache (`cachedAnalysis`, keyed by `[mes, opaqueTags]` and cleared on `CHAT_CHANGED`) avoids re-parsing unchanged messages during UI refreshes without writing derived suggestions into the chat file, so swipes, edits, and restores update suggestions automatically.

**Skeleton normalization with quote/markup isolation.** Replies are masked via `parseMarkup().tic` (hiding opaque/raw/unclosed tags and status lines), and sentences split at guarded spans and `quoteRanges` so n-grams never cross tags or quote marks. Tokens strip stopwords (`isStopWord`), `ProperNoun` tags, and capitalised possessives (`Zorblax's`), then normalize to typed `compromise` lemmas (`analyzeSentences` with `structural: false`). Candidate 2- to 4-token grams require `>= 3` replies (`>= 4` for sub-sentence bigrams) and prune shorter grams sharing the same reply set.

**Dismissal and adoption keys are per chat; adopted entries go into global `customWords`.** `chatMetadata.redpen` stores `{ dismissed, adopted }` skeleton keys per chat so dismissing a character habit or scene detail in one chat never silences another. Already-listed plain entries and matching regex patterns (via `regexOf(entry, false)`) are suppressed automatically. Approving a suggestion (`adoptionEntry`) writes a single plain phrase into `customWords` when every occurrence surfaced identically, or a whole-word `/.../iu` regex alternating the varying pieces (or whole forms if piece counts differ) so inflected variants match immediately through Scorch's standard regex pass.

## Considered Options

- Persisted suggestion lists per chat: drift stale on swipes, edits, and restores.
- Global dismissal list: character names or setting terms from one chat suppress suggestions in unrelated chats.
- Dedicated skeleton-matching lane at runtime: duplicates Scorch matching and adds unnecessary complexity when aligned `/.../iu` regexes handle observed variants directly.

## Consequences

- No stale suggestion cache exists in chat files; clearing per-chat `dismissed`/`adopted` keys immediately recomputes from live chat state.
- Adopting a multi-variant tic produces a readable regex in `customWords` that users can edit or delete like any other entry.