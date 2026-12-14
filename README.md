# Redpen

Redpen cuts slop out of SillyTavern replies in place. You know the reply I mean: the scene is fine, then "ledger", "noted down", "I counted", jaw tight, breath hitching, for no reason. Leave that in the chat history and the model works out that this is how people talk here. The next reply is worse

Redpen deletes the bad sentences and clauses as the reply arrives. It does not rewrite your text, it does not send your chat to a second LLM, and there is no API key to set up. The model and the word lists ship inside the extension (`3rdparty/`) and run in your browser

Every cut can be undone. The pen-nib button on a cut message (**Redpen cuts (N)**) shows what was removed and why, and the original reply is saved per swipe. Restore puts the pre-cut text back

## Install

1. In SillyTavern, open **Extensions -> Install extension**
2. Paste `https://github.com/vadash/redpen`
3. Configure under **Extensions > Redpen**

Leave the defaults on for your first chat. The first reply loads the local model, and the status line in the Redpen settings shows the progress. After that, cuts happen as replies arrive. Updates come through SillyTavern's normal extension update

Redpen is for English replies, and greetings and your own messages never change

## Why two passes

Neither half covers a whole reply on its own. The model spots generic purple narration such as "her breath hitches" or "jaw tight". Run it on dialogue or tracker blocks and it starts treating intense character voice as slop. Scorch needs an exact word or pattern, so it misses general prose. But it catches dialogue habits and lawyermaxxing ("ledger", "noted down", "I counted") without needing the model at all

### Pass 1: model, narration only

The model scores prose outside quotes. It skips bracketed status lines such as `[Morning]` and opaque tags such as `<sola_hud>`, `<details>`, and `<bond>`. By default it may remove at most 25% of the narration in a reply, with a small floor so a short reply can still lose one bad sentence. It can cut whole sentences, opening or closing clauses, and asides between commas, parentheses or em dashes. "He reaches over, a ghost of a smile playing on his lips, and turns off the radio." can become "He reaches over and turns off the radio."

Redpen scores the remaining text before it accepts a partial cut. A familiar body tic or a phrase repeated in recent narration can qualify below your confidence setting if the remainder scores much lower and passes the grammar checks. Whole sentences still need full confidence. When cuts compete for space, Redpen favors partial cuts, then repeated gestures and filler over scene actions

### Pass 2: Scorch

Scorch runs after the model, on narration and dialogue. It matches the built-in word packs, your custom words and regexes, and uses `wink-nlp` grammar rules plus the bundled UD parser (`redpen-ud-electra-small-q8`). Opaque tags stay untouched unless you turn on **Scorch inside opaque tags** under Advanced. That setting is off by default

Scorch gives ordinary body tics one use. If a related beat appears earlier in the reply or in the previous five replies, Scorch can cut it. For example, "His breath hitched" counts toward "Her breath caught." Scorch checks the originals of earlier replies, even if Redpen already cut the first beat. The model can still cut a first use in narration

With the Body pack on, Scorch also picks up recurring gestures such as "His thumb traces idle circles." If a gesture occurs in three of the previous five replies, Scorch can cut a new variation in narration. It skips this rule if you used the gesture recently. The rule expires when the repeats leave that window. It never adds anything to your custom words

Scorch also checks up to five distinct alternate swipes on the same reply. A habit in two alternatives can trigger a repeat cut in the active swipe. The other swipes stay unchanged. The cut reason shows how many alternatives matched

Melodrama keeps the first beat of narration such as "He laughs. Actually laughs." and "Slowly. Carefully. Deliberately." It checks earlier replies for shorter patterns. Recent user messages also help Scorch recognize literal words like *ledger* or *contract*. If you introduce a ledger, the clerk can open it. Explicit phrases like *mental ledger* and your custom words still apply

Legal and Counting also recognize short sequences. With "That's three times now. THREE. I counted. Stay here.", Scorch keeps "Stay here." The same rule leaves an unrelated number alone. Legal also catches invented rules and accusations split into fragments such as "You. In my kitchen. At three in the morning."

Deleting one matched word in prose or dialogue can leave junk behind, such as "It's ." or "that's a  I just invented". When that happens, or when matched words pass 25% of the sentence (the Scorch fallback setting), Scorch cuts the whole sentence or quote instead

A comma-led cut takes trailing modifiers up to the next comma or semicolon. A coordinated clause with its own finite verb blocks this widening, so Scorch does not absorb a separate action into the matched clause

HUD rows work differently, and only with Scorch inside opaque tags on. A field, list item, or pipe-delimited row keeps everything except the matched words, even if the leftover text looks rough. Keys and rows survive; the wording inside them may not read well

| Input | Pass | Result |
| --- | --- | --- |
| `She sets the cup down, jaw tight.` | Model | `She sets the cup down.` |
| `"That's arithmetic. Stay here."` | Scorch (fallback) | `"Stay here."` |
| `Mask: Showrunner billing it as protocol.` *(inside `<char_matrix>`)* | Scorch (HUD-capped) | `Mask: Showrunner  it as .` |

## Why English only

The model was trained on English fiction and roleplay prose. Sentence splitting, stopword density floors, and `wink-nlp` grammar rules also assume English grammar. Non-English replies are ignored, so run Redpen on English chats

## Features and settings

- The confidence slider defaults to 0.95, and 0.94 to 0.97 is the sane range. Higher cuts less. At 0.95, 92% of what the model flags is slop; at 0.99, 97% is. Below 0.92 it starts eating real action and sensory detail, so if you want more cuts, turn on a Scorch pack or adopt a repeated phrase instead of dropping the confidence
- The model may remove at most 25% of the narration in a reply by default, with a small floor so short replies can still lose one sentence. Sentence removal and tail trimming are always on; there are no toggles for them
- All seven built-in packs are on by default: Clerical, Legal, Counting, Quips, Melodrama, Body tics, and Erotica. Clerical covers ledger and filing talk, Legal covers courtroom language, Counting covers "strike one" and "point one", Quips covers formulas like "most people would", Body tics covers "breath hitches" and "white knuckles", Erotica covers phrases like "velvet-wrapped steel" and "furnace of his chest", and Melodrama covers triple repeats like "wait, wait, wait". Use **View list** to read the actual words before you blame a pack. Turn off the master **Built-in word packs** switch and every pack goes with it
- Custom words go one per line or separated by `|`. Matching is case-insensitive and whole-word, and a word also matches by lemma, so "ledgers" still hits a "ledger" entry. Wrap an entry in `/.../flags` to match it as a regex instead, such as `/strike one/iu`
- The ignore list is your escape hatch. Add a word or phrase there and Redpen never cuts it, in this chat or any other. If it keeps deleting a word your character actually uses, put the word here rather than disabling a pack
- Repeated phrases checks your last 10 assistant replies for habits the model keeps reaching for. Add to list saves the phrase, or a regex covering its variants, to your custom words. Dismiss hides it for the current chat only
- Opaque tags stay hidden from the model and are never pruned when empty, so an empty HUD block stays in the reply. The built-in list covers common HUD and status tags. Add your own under Advanced, one per line or separated by `|`, for example `sola_hud | scene_header`. Empty div bubbles are still pruned. If a tracker changed and you did not want that, check that **Scorch inside opaque tags** is off, and add the tag to the custom list if it is not already covered
- The settings drawer has three buttons under the main toggle. **Cut whole chat** re-runs the current settings over existing replies, and the button turns into Cancel while it runs. **Restore (N)** puts cut messages back to their pre-Redpen text; messages you edited after the cut are skipped instead of overwritten. **Export debug** downloads a Markdown report of the cuts, which is the file to attach when you report a bad cut

Use **Cut whole chat** after updating to apply the new rules to earlier replies. Redpen starts from the saved original and skips replies you have edited

### Finding missed slop

Open **Advanced** and select **Export missed** to download a Markdown report of what survived, including replies with no cuts. Redpen rechecks the displayed replies locally with your current settings. It lists repeated phrases and shows candidates held back by confidence, grammar, the cut budget or the repeat rule. The check leaves your chat unchanged. Review the file before sharing it because it contains reply text

The report shows the cleaned result when replay would make another cut. It counts frequent phrases across all replay results. The frozen model also compares surviving narration with example clichés. A cosine score of 0.900 or higher puts the closest match in the report for manual review. Similarity alone never removes text

### Measuring removal quality

Run `npm run lab -- --survival` to see the original and cleaned replies in a small set of hand-labeled synthetic chats. Add `--summary-only` for totals. You can compare settings with `--threshold=0.97` or `--max-frac=0.20`

Recall counts labeled slop spans fully removed. Precision counts cut words inside labeled slop. The lab also checks preserved actions, damaged dialogue, surviving repeated habits, changed markup and empty replies. Broken remainder checks cover only the listed fragments. The results describe these fixtures and do not estimate accuracy on your chats

## If something looks wrong

Click ... on last bot message -> pen icon -> you will see detailed breakdown what was deleted and why
