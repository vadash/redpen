# Swipe history and cut-time provenance

**Retain pre-cut `original` per swipe, not cuts-only anchors.** Post-cut whitespace, quote, and empty-tag cleanup shifts offsets so cuts-only anchors against the final text go stale. Each reply stores `{ original, result, cuts, spans, fingerprint }` per active swipe (`swipe_info` mirrored to `extra.redpen`).

**Slot ownership and rescan rules.**
- When `mes !== record.result` and an earlier swipe slot carries the same record, the active slot is a host-cloned stale copy and treats the swipe as unprocessed.
- Restoring or clearing the owner also clears its stale copies on later swipes. A copy whose swipe still displays the recorded result keeps its valid restore record.
- Unedited records rescan from `original` when settings or the rules revision change. The fingerprint includes both so a sweep can apply new rules with unchanged settings. Hand-edited cut results remain `diverged` and are never overwritten.
- `continue`/`append` receipts extending `record.result` rebuild `original + suffix` and re-cut whole so cross-boundary sentences/quotes stay intact.
- Async callers re-verify `chatEpoch`, slot identity, `mes`, and active `swipe_id` before committing writes.

**Plumb cut reasons at cut time for Markdown debug export.** `why` records `pack`, `repeatFrom`, and remnant guard numbers at cut time because later settings drift makes them unrecoverable. Debug export renders one uncapped Markdown document for an LLM judge rather than JSON (which duplicated ~65% shared context and exposed raw offsets without surrounding text). Repeat-source excerpts use the same prior text as repeat gates: a valid recorded original, otherwise the displayed reply.
