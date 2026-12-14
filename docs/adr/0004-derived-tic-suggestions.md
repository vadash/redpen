# Derived tic suggestions

**Recompute on demand; never persist suggestions.** Tics derive statelessly from the last 10 eligible replies (bounded in-memory cache cleared on chat change) so swipes, edits, and restores cannot leave stale suggestion lists in chat files. Refresh only while the drawer's Scorch panel is visible; opening it refreshes from the current chat. The active listed matcher set is cached by its entries. Only plain single words need lemma frames; regexes and phrases keep surface matching.

**Suppress per chat; adopt globally.** Dismissed and adopted keys live per chat in `chatMetadata` so a character habit in one chat does not silence another, while approved tics append to global `customWords`. Suppression checks only first-hit builtins and `customWords` so repeat-gated phrases still surface.

**Use Scorch's active typed lemmas for listed-word suppression.** A noun-only builtin must not hide a repeated verb that Scorch deliberately leaves alone. Exact entries and regexes still suppress matching surface forms; inflections suppress only when Scorch emits the same noun or verb lemma.

**Compile adopted variants to regex.** Multi-variant tics compile into surface-aligned `/.../iu` regexes inside `customWords`, letting Scorch match inflections and minor variations directly.

**Automatic tics expire with the repeat window.** Only self-contained gestures in narration qualify. The Body pack requires three distinct prior replies with the same gesture. A recent user mention protects the gesture from this rule. Derive matches for the current reply without changing settings or storing user text in the cut record.