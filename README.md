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

Neither half covers a whole reply on its own. The model spots generic purple narration such as "her breath hitches" or "jaw tight". Letting it cut dialogue or tracker blocks on score alone treats intense character voice as slop. Scorch handles deterministic packs, UD dependency frames, and Two-Key gated dialogue/semantic cuts—catching dialogue habits and lawyermaxxing ("ledger", "noted down", "I counted") without letting the model cut clean dialogue unilaterally

### Pass 1: model, narration only

Pass 1 cuts prose outside quotes. It skips bracketed status lines such as `[Morning]` and opaque tags such as `<sola_hud>`, `<details>`, and `<bond>`. By default it may remove at most 25% of the narration in a reply, with a small floor so a short reply can still lose one bad sentence. It can cut whole sentences, opening or closing clauses, and asides between commas, parentheses or em dashes. "He reaches over, a ghost of a smile playing on his lips, and turns off the radio." can become "He reaches over and turns off the radio."

Redpen scores the remaining text before it accepts a partial cut. A familiar body tic or a phrase repeated in recent narration can qualify below your confidence setting if the remainder scores much lower and passes the grammar checks. Whole sentences still need full confidence. When cuts compete for space, Redpen favors partial cuts, then repeated gestures and filler over scene actions

### Pass 2: Scorch

Scorch runs after the model, on narration and dialogue. It matches the built-in word packs, your custom words and regexes, and uses `wink-nlp` grammar rules plus the bundled UD parser (`redpen-ud-electra-small-q8`). Inside quoted dialogue, Two-Key Dialogue Scoring pairs high neural slop scores (linked to your confidence slider) with an independent structural, snowball, or ELECTRA semantic prior before trimming clauses, while protecting consent and refusal boundaries. Opaque content stays untouched by default. Advanced has separate switches for tracker prose and broad cuts inside opaque tags

Scorch gives ordinary body tics one use. If a related beat appears earlier in the reply or in the previous five replies, Scorch can cut it. For example, "His breath hitched" counts toward "Her breath caught." Scorch checks the originals of earlier replies, even if Redpen already cut the first beat. The model can still cut a first use in narration

With the Body pack on, Scorch also picks up recurring gestures such as "His thumb traces idle circles." If a gesture occurs in three of the previous five replies, Scorch can cut a new variation in narration. It skips this rule if you used the gesture recently. The rule expires when the repeats leave that window. It never adds anything to your custom words

Scorch also checks up to five distinct alternate swipes on the same reply. A habit in two alternatives can trigger a repeat cut in the active swipe. The other swipes stay unchanged. The cut reason shows how many alternatives matched

Melodrama keeps the first beat of narration such as "He laughs. Actually laughs." and "Slowly. Carefully. Deliberately." It checks earlier replies for shorter patterns. Recent user messages also help Scorch recognize literal words like *ledger* or *contract*. If you introduce a ledger, the clerk can open it. Explicit phrases like *mental ledger* and your custom words still apply

Melodrama also trims repeated endings such as "and she knows it" and repeated commentary such as "That's the scary part." Two adjacent stock reactions can qualify together. Scorch compares emphatic recaps with your latest message in narration and dialogue. It can remove repeated actions while keeping the question that follows. A different object, quantity or destination can change the meaning and keeps the recap intact

Legal and Counting also recognize short sequences. With "That's three times now. THREE. I counted. Stay here.", Scorch keeps "Stay here." The same rule leaves an unrelated number alone. Legal also catches invented rules and accusations split into fragments such as "You. In my kitchen. At three in the morning."

Scorch trims repeated objections such as "No no no, wait!" to "No, wait!" and protects instructions about permission and recording. It also watches for invented rules, repeated declarations like "That's canon", vague facial reactions and descriptions of sounds that repeat what the dialogue already says

Legal removes connected jokes about invented rules while keeping the instruction before the joke. Counting recognizes repeated numbers in dialogue. Melodrama trims abandoned starts such as "I was. I was going to tell you." to "I was going to tell you." Scorch keeps meaningful decisions and conditions when a joke can be removed separately

Quips limits repeated filler such as *literally* across dialogue in one reply. If the word appeared in two of the previous five replies, two uses can stay. After three or more replies, one can stay. When four of the previous five replies used it, none can stay. Identified speakers have separate allowances. Unattributed quotes share an allowance. Scorch leaves the wording alone when the modifier carries meaning

Scorch tries to keep the action when a cliché is part of a sentence. "She picks it up with two fingers like evidence." can become "She picks it up with two fingers." If a deletion would leave a fragment or matched words reach the Scorch fallback share (35% by default), Scorch can remove the whole sentence or quote

Redpen recognizes simulated conversations with at least three consecutive chat lines and two distinct speakers. This keeps those messages out of neural scoring. Built-in Scorch rules can trim each message but leave at least one word. Your custom rules can remove the entire message body

A comma-led cut takes trailing modifiers up to the next comma or semicolon. A coordinated clause with its own finite verb blocks this widening, so Scorch does not absorb a separate action into the matched clause

**Clean tracker prose** processes only the last `<internal_states>` snapshot in each reply. It takes priority over **Scorch inside opaque tags** for these snapshots. Internal Thoughts use dialogue rules with separate repetition history for each speaker. The model never scores tracker text

The Clerical pack can trim a redundant *now on file* from `[T]` notebook entries, quest descriptions and NPC agendas when the wording already says the item was recorded. It keeps *Permits now on file*. Labels, progress, numbers, `[R]` and `[D]` notes, and unknown sections stay intact

With **Scorch inside opaque tags** on, other HUD fields, list items and pipe-delimited rows lose only the matched words. Keys and rows survive even when the remaining text reads poorly

| Input | Pass | Result |
| --- | --- | --- |
| `She sets the cup down, jaw tight.` | Model | `She sets the cup down.` |
| `"That's arithmetic. Stay here."` | Scorch (fallback) | `"Stay here."` |
| `Mask: Showrunner billing it as protocol.` *(inside `<char_matrix>`)* | Scorch (HUD-capped) | `Mask: Showrunner  it as .` |

## Why English only

The model was trained on English fiction and roleplay prose. Sentence splitting, stopword density floors, and `wink-nlp` grammar rules also assume English grammar. Non-English replies are ignored, so run Redpen on English chats

## Features and settings

- Model confidence ranges from 0.94 to 0.97 and defaults to 0.95. Higher cuts less. The narration budget and Scorch fallback each offer 25%, 30% and 35%. The defaults are 25% for narration and 35% for Scorch. Redpen keeps valid saved values, including an earlier 25% fallback. Older values outside these ranges move to the nearest available step
- The model may remove at most 25% of the narration in a reply by default, with a small floor so short replies can still lose one sentence. Sentence removal and tail trimming are always on; there are no toggles for them
- All seven built-in packs are on by default: Clerical, Legal, Counting, Quips, Melodrama, Body tics, and Erotica. Clerical covers ledger and filing talk, Legal covers courtroom language, Counting covers "strike one" and "point one", Quips covers formulas like "most people would", Body tics covers "breath hitches" and "white knuckles", Erotica covers phrases like "velvet-wrapped steel" and "furnace of his chest", and Melodrama covers triple repeats like "wait, wait, wait". Use **View list** to read the actual words before you blame a pack. Turn off the master **Built-in word packs** switch and every pack goes with it
- Custom words go one per line or separated by `|`. Matching is case-insensitive and whole-word, and a word also matches by lemma, so "ledgers" still hits a "ledger" entry. Wrap an entry in `/.../flags` to match it as a regex instead, such as `/strike one/iu`
- The ignore list is your escape hatch. Add a word or phrase there and Redpen never cuts it, in this chat or any other. If it keeps deleting a word your character actually uses, put the word here rather than disabling a pack
- Banned vibes (**Ban similar**) embeds an example slop line with the local ELECTRA encoder and cuts semantically similar phrasings across narration and dialogue in every chat
- Repeated phrases checks your last 10 assistant replies for habits the model keeps reaching for. Add to list saves the phrase, or a regex covering its variants, to your custom words. Ban similar saves its phrasing as a semantic vibe ban. Dismiss hides it for the current chat only

- Opaque tags stay hidden from the model and are never pruned when empty, so an empty HUD block stays in the reply. The built-in list covers common HUD and status tags. Add your own under Advanced, one per line or separated by `|`, for example `sola_hud | scene_header`. Empty div bubbles are still pruned. To protect all tracker text, turn off both **Clean tracker prose** and **Scorch inside opaque tags** and make sure the tracker tag is on the opaque list
- The settings drawer has three buttons under the main toggle. **Cut whole chat** re-runs the current settings over existing replies, and the button turns into Cancel while it runs. **Restore (N)** puts cut messages back to their pre-Redpen text and skips messages you edited after the cut. **Export debug** downloads one Markdown report for reviewing bad cuts and missed slop

Use **Cut whole chat** after updating to apply the new rules to earlier replies. Redpen starts from the saved original and skips replies you have edited

### Reviewing cuts and missed slop

Select **Export debug** under the main toggle. Redpen combines saved cuts with a local replay of the displayed replies using your current settings. The replay leaves your chat unchanged and works even if Redpen has never cut a reply. Switching chats cancels the export

**Review the file before sharing it.** It contains text Redpen removed, displayed prose from every eligible reply and short repeated phrases from tracker descriptions and thoughts. Redpen omits full tracker snapshots, status lines, raw blocks and your own messages. Replies may still contain private details

The report groups repeated phrases by narration, dialogue, physical reactions and scene vocabulary. It shows how often you used the same wording and highlights candidates held back by confidence, grammar, the cut budget or the repeat rule. These suggestions have no effect on live cuts

- **Second-pass damage review** lists extra cuts in replies that already have saved cuts. Check the flagged joins where a cut may have removed the punctuation between two sentences
- **Dialogue habits** counts all uses, replies with multiple uses, the peak per reply, the longest run of consecutive replies and your own uses. The removable count checks filler syntax before frequency and ignore rules
- **Surviving rhetorical sequences** groups remaining dialogue about invented authority and counting by message ID
- **Tracker review** groups repeated expressions and possible suffix cuts by section. *Next prose* counts snapshots whose wording appears in the next assistant reply, divided by snapshots with a following reply. Protected state matches list only the pack and message IDs. This review works even when **Clean tracker prose** is off

### Measuring removal quality

Run `npm run lab -- --survival` to see the original and cleaned replies in a small set of hand-labeled synthetic chats. Add `--summary-only` for totals. You can compare settings with `--threshold=0.97` or `--max-frac=0.20`

Recall counts labeled slop spans fully removed. Precision counts cut words inside labeled slop. The lab also checks preserved actions, damaged dialogue, surviving repeated habits, changed markup and empty replies. Broken remainder checks cover only the listed fragments. The results describe these fixtures and do not estimate accuracy on your chats

## If something looks wrong

Click ... on last bot message -> pen icon -> you will see detailed breakdown what was deleted and why
