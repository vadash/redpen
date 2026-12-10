# Retain the pre-cut reply; inspect and restore on demand

Redpen edits replies in place, so the pre-cut text would otherwise be lost at the moment of cutting. The pre-cut reply is retained per swipe on the message itself and inspected or restored on demand, never broadcast as a toast summary.

**Store the full pre-cut reply and cut metadata per swipe in the chat file.** Each processed reply writes `{ original, result, cuts, spans, fingerprint }` (`HistoryRecord` in `history.js`) to `message.extra.redpen` and into its active slot in `message.swipe_info[swipe_id].extra.redpen`. Storing `original` survives reloads, swipe switching, and exports, whereas storing only cut anchors breaks as soon as post-cut cleanup mutates whitespace, empty quotes, and pruned tags. Keeping top-level `extra.redpen` in sync while also checking slot ownership (`first !== index` when `mes !== record.result`) prevents SillyTavern's swipe-cloning behavior from treating an untouched swipe as already processed.

**Detect settings drift and continuations without silently overwriting user edits or cut replies.** Every record stores `fingerprintOf(settings)` across all `DEFAULTS`. Clean records (`cuts.length === 0`) automatically re-scan from `original` when settings change as long as `mes === result`; cut records never re-scan implicitly (restore first, then re-cut). On `continue` or `append` receipts that extend `record.result`, Redpen rebuilds `record.original + suffix` and re-cuts from scratch so sentences or quotes spanning the join are judged whole. After async scoring, `processMessage` and `onMessage` verify `chatEpoch`, message identity, `mes`, and active `swipe_id` before mutating state so swipes, edits, or chat switches during inference never corrupt the wrong slot.

**Review, restore, and debug export are on demand.** Cut replies display a scissors button (`Redpen cuts (N)`) in `.extraMesButtons` to open a diff popup built from `record.cuts` (`cutsBody`: struck spans with per-cut reason titles and a numbered why list, falling back to `record.spans` on legacy records) with single-message restore; settings-panel buttons run batch **Cut whole chat**, **Restore**, and **Export debug**. Restoring checks `mes !== record.result` (`diverged`): single-message restore asks confirmation before discarding manual edits, while batch restore skips diverged replies and clears clean records. Debug export (`debug-export.js`) reads stored `span` and `why` fields (skipping legacy records without spans) and derives surrounding `before`/`target`/`after` context windows from `record.original` at export time.

## Considered Options

- Cuts-only anchor record: offsets go stale under post-cut tag pruning and whitespace cleanup.
- Toast summary of cuts: truncates, vanishes, and cannot restore text.
- Recomputing `why` or `context` at export time without retained spans: breaks when settings change and loses model confidence scores.
- Auto-re-cutting already cut replies on settings change: destroys manual edits and stacks cuts.

## Consequences

- Chat files retain pre-cut text for processed replies (roughly double text storage per processed reply).
- `continue`/`append` and clean-record rescans stay exact without manual user intervention.
- Legacy records lacking `span` metadata still restore safely, and are skipped cleanly by debug export.