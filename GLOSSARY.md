# Redpen

Redpen cuts slop from model-written roleplay prose without rewriting it.

## Language

**Scorch**:
The deterministic pass that deletes listed words and phrases from a reply, then removes the containing sentence or quote when the deletion would leave a fragment.
_Avoid_: word filter, second bot, second pass

**Dialogue**:
Text between quotation marks; narration is the text outside them. The standalone model pass cuts narration only; scorch may cut both, including neural-scored dialogue clauses gated by an independent prior.
_Avoid_: speech, quotes


**Cut**:
One span deleted from a reply. A reply can carry many cuts; restoring it brings back the pre-cut text whole.
_Avoid_: deletion, trim

**Tic**:
A phrase repeated across one chat's replies until it reads as the model's habit, not as scene content.
_Avoid_: catchphrase

**Reply**:
One assistant message in a chat; user messages are not replies.
_Avoid_: turn, bot message
