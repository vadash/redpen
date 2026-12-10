# Retain the pre-cut reply; inspect and restore on demand

Redpen edits replies in place, so the pre-cut text would otherwise be destroyed at the moment of cutting. The pre-cut reply is therefore retained on the message itself and reviewed or undone from the message on demand, not broadcast.

**Store the full pre-cut reply per swipe, in the chat file.** The retention record lives on the message and its swipe slot, so it survives reload, swipe round-trips, and export. A cuts-only record was rejected: the cutting lanes mutate the result after deleting (whitespace, empty quotes, pruned tags), so anchors into the result go stale and reinsertion becomes guesswork. Storing nothing was rejected: it makes review and restore impossible — the previous toast-summary design.

**Review and restore are on demand, per message or per chat.** A cut reply shows its deleted spans from its own message menu, and restoring brings back the whole pre-cut reply. Whole-chat cutting and restoring are settings-panel actions over every assistant reply's active swipe. A toast listing removed text was rejected: it truncates, vanishes, and cannot be acted on.
**Store each cut's span and reason at cut time.** The retained record also carries where each cut sat in the pre-cut reply and why its lane cut it. Reconstructing that at export time was rejected: settings drift after the cut, and model scores exist only at cut time. Records written before this metadata existed still restore from the retained reply but export excluding those cuts; no migration rewrites old chats.

## Considered Options

- Cuts-only anchor record: anchors stale against post-cut mutation; reinsertion is guesswork.
- Session-only record: lost on reload; review and restore die when the chat is reopened.
- Store nothing, toast the cuts (previous design): review and restore impossible.
- Per-span restore: needs insertion into the result text — the anchor problem again.

## Consequences

- Chat files carry the pre-cut text of processed replies, including in exports.
- Processed replies cost roughly double text storage; replies are small, accepted.
- Decision metadata rides with the record, so debug export needs no stored context text; context windows derive from the retained reply at export.
