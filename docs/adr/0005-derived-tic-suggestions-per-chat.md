# Tic suggestions derived per chat, never stored

A repeated-phrase detector invites stored state: a suggestion list, a dismissal list, a new skeleton-matching lane. Each was rejected for the same reason — the chat itself is the state, and stored copies go stale or leak across chats.

**Derived, never stored.** Suggestions are recomputed from the current window of replies whenever the drawer renders, so swipes, edits, and restores change the list on their own. A stored list would need patching on every host event and would still drift.

**Dismissal is per chat; adoption is global.** Dismissed and adopted skeleton keys live in the chat's own metadata and die with the chat. Approving a suggestion copies its verbatim surface phrase into the main word list, where existing exact phrase matching applies it to future replies. Rejected: a global dismissal list (one chat's place name silences every chat), and skeleton entries matched by a new lane (new matching machinery before variant volume proves it worth it).
