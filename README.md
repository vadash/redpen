# Redpen

Redpen cuts slop out of SillyTavern replies in place. It removes bad sentences and clauses. It does not rewrite your text, call a second LLM or send anything to an external API

Leave slop in the chat history and the model copies it. Reply after reply gets worse. Redpen cuts the bad parts as the reply arrives, keeps HTML and HUD tags balanced, and saves the original text for each swipe so you can undo a cut

## Install

1. In SillyTavern, open **Extensions -> Install extension**
2. Paste `https://github.com/vadash/redpen`
3. Configure under **Extensions > Redpen**

Everything runs locally from `3rdparty/`

## Why two passes

Neither half works alone. The model spots generic purple narration such as "Her breath hitches" or "jaw tight". Run it on dialogue or tracker blocks and it flags intense character voice. Scorch needs an exact word or pattern, so it misses general prose. But it catches dialogue habits and lawyermaxxing ("ledger", "noted down", "I counted") without needing a model

### Pass 1: model, narration only

Scores prose outside quotes, bracketed status lines such as `[Morning]`, and opaque tags such as `<sola_hud>`, `<details>`, and `<bond>`. By default it can cut at most 30% of the narration in a reply. It removes whole slop sentences, or a slop clause at the start or end of a good sentence. "She crosses the room, chest heaving." becomes "She crosses the room."

### Pass 2: Scorch

Runs after the model on narration and dialogue, and inside opaque tags unless you turn that off. It uses the built-in packs, your own words and regexes, and `compromise` for English POS rules

Deleting a matched word in prose or dialogue can leave junk behind, such as "It's ." or "that's a  I just invented". When that happens, or when matched words pass 35% of the sentence, Scorch cuts the whole sentence or quote instead

HUD rows work differently. A field, list item, or pipe-delimited row keeps everything except the matched words, even if the leftover text looks rough

| Input | Pass | Result |
| --- | --- | --- |
| `She sets the cup down, jaw tight.` | Model | `She sets the cup down.` |
| `"That's arithmetic. Stay here."` | Scorch (fallback) | `"Stay here."` |
| `Mask: Showrunner billing it as protocol.` *(inside `<char_matrix>`)* | Scorch (HUD-capped) | `Mask: Showrunner  it as .` |

## Why English only

The model was trained on English fiction and roleplay prose. Sentence splitting, stopword density floors, and `compromise` rules also assume English grammar. Non-English replies are ignored

## Features and settings

- Model confidence defaults to 0.95. Values from 0.94 to 0.97 work well. The model can cut at most 30% of narration by default, with a small floor so short replies can still lose one sentence.
- Scorch packs on by default: built-in legal and slop words, quote formulas such as "Most people would...", and body tics such as "breath hitches" and "white knuckles". Off by default: aggressive everyday legal words such as court, rule, bill, and fee, plus erotica slop such as ozone and velvet.
- Custom words go one per line or separated by `|`. A word matches by lemma as well as exact form. Wrap an entry in `/.../flags` for a regex, such as `/strike one/iu`.
- Repeated phrases checks your last 10 assistant replies. Add to list saves the phrase, or a regex covering its variants, to your custom words. Dismiss hides it for the current chat.
- Opaque tags stay hidden from the model and are never pruned when empty. Turn off Scorch inside opaque tags if trackers should stay untouched.
- Greetings and user messages never change. The original reply is saved per swipe. The scissors button (**Redpen cuts (N)**) shows what was cut and why, and can restore it. Settings also has Cut whole chat, Restore, and Export debug.
