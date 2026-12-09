<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/banner-dark.png">
  <img src="assets/banner-light.png" alt="Redpen, a linter for LLM prose. The sentence “He lets out a breath he didn't know he was holding.” is underlined in red and scored SLOP 1.00.">
</picture>

# Redpen

Redpen reads every reply your model writes and cuts the slop out of it before you see it. It is a SillyTavern extension. *Her breath hitches.* is gone. *He sets the cup down, jaw tight.* becomes *He sets the cup down.*

It only cuts. It never rewrites a word, never calls a second LLM, and never touches your own messages.

<img src="assets/demo.gif" width="640" alt="A SillyTavern chat showing the same reply twice. With Redpen off it reads “Her breath hitches. She crosses the room and stays there, chest heaving.” With Redpen on it reads “She crosses the room.” and the ⋯ menu on that reply offers Redpen cuts (2) to see or restore them.">

The model behind it is [Redpen Slop 11M](https://huggingface.co/dempfi/redpen-slop-11m), an 11M-parameter token classifier. It runs on your own machine, in the browser or on your SillyTavern server, so nothing you write goes to a third party.

## SillyTavern

1. In SillyTavern, open **Extensions** and choose **Install extension**.
2. Paste `https://github.com/dempfi/redpen` and install.
3. Open **Extensions → Redpen** to change the settings.

The model (44 MB) downloads once, on the first reply after install, and is cached by the browser.

### Run the model on the server

By default each browser runs the model itself. To run it once on your SillyTavern server, so phones and tablets do no model work and download nothing, install Redpen as a server plugin too:

1. Set `enableServerPlugins: true` in SillyTavern's `config.yaml`.
2. Clone this repo into SillyTavern's `plugins` folder and install it:

   ```sh
   cd SillyTavern/plugins
   git clone https://github.com/dempfi/redpen
   cd redpen && npm install --omit=dev
   ```

3. Restart SillyTavern.

The extension finds the plugin by itself and uses it. **Extensions → Redpen** shows where the model is running. Without the plugin, nothing changes: the extension keeps running the model in the browser.

## What it cuts

Redpen runs two lanes. Each is deterministic and local.

**The model cuts narration only.** It scores the prose outside quotation marks, status lines, and opaque tags, then removes a sentence that is mostly slop or trims a slop tail that starts a new clause. It never cuts inside quotation marks, and it stays within a per-reply budget.

| Cut | Before | After |
| --- | --- | --- |
| A sentence that is mostly slop | He takes the chair by the window. Her breath hitches. He opens the book. | He takes the chair by the window. He opens the book. |
| A slop tail that starts a new clause, after a comma or a word like “and”, “as” or “while” | She crosses the room and stays there, chest heaving. | She crosses the room. |

**Scorch deletes the listed words and phrases.** It runs after the model, over every text node the tags allow, including dialogue and the values inside opaque tags. When deleting a word would take the fallback share of a sentence or leave fewer than three words, scorch removes the whole sentence or quote instead. It ignores the model's budget, so keep its list short.

| Before | List | After |
| --- | --- | --- |
| like a legal gray area | legal | like a gray area |
| That goes in my ledger. | ledger | *(sentence removed)* |
| Evidence: filed as proof. | filed | Evidence: as proof. |

## Tag safety

Redpen cuts raw source spans, never a rendered DOM. A tag parser scans the stored reply, and every byte outside an accepted cut survives: tag names, attributes, comments, `<style>`, `<script>`, and `<svg>` contents.

- Content tags allow cuts in their inner text, and an empty content tag is removed.
- Opaque tags are never cut and never removed. The model ignores their contents, but scorch still deletes listed words inside them. The default list covers common preset HUDs; add your own in settings.
- A malformed or unclosed tag is treated as opaque.
- Lines that are just a bracketed status, such as `[🕰️ Morning]`, are protected.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| Cut slop from model replies | On | The master switch. |
| Confidence needed to cut | 0.95 | How sure the model must be. Raise it to cut less. |
| Most narration the model may remove | 30% | A cap on the model lane. Scorch is not counted against it. |
| Remove a sentence when most of it is slop | On | The first kind of model cut. |
| Trim a slop tail that starts a new clause | On | The second kind of model cut. |
| Scorch fallback | 35% | When deleting the listed words would take this share of a sentence, remove the whole sentence or quote instead. |
| Words and phrases scorch removes | A built-in legal and financial list | One per line, or separated by `\|`. Case-insensitive, whole-word. |
| Opaque tags | A built-in preset HUD list | One per line, or separated by `\|`. The model ignores their contents; scorch still removes listed words there. Empty ones are never pruned. |
| Cut slop in this whole chat | — | A button that cuts every reply in the active chat at once, with a Cancel button while it runs. |
| Restore all | — | A button that restores every cut reply to its pre-Redpen text. Messages edited by hand are skipped. |

Greetings and your own messages are never changed. A cut reply keeps its pre-Redpen text in the chat file: open the ⋯ menu on the reply and choose Redpen cuts (N) to see what was removed or restore it, or use Restore all in the settings panel.

## Limits

- English only.
- Trained on fiction and roleplay prose.
- The model trims; it does not improve.
- Scorch can leave broken grammar below the fallback, because it deletes words rather than rewriting around them.
- Redpen never empties a message.

## Development

```sh
npm install
npm run check
npm run fix
npm test
npm run repomix
```

`npm install` runs `prepare`, which installs the pre-commit hook when git and a repository are available. The hook auto-fixes staged files and restages the fixes, aborts on partially staged files, then blocks the commit if the full check finds errors. Use `git commit --no-verify` only in an emergency: it bypasses the hook, but CI still runs the same check.

`REDPEN_MODELS=/path/to/models npm test` runs the scorer tests offline against a local copy of the model.

To watch the two lanes on real replies, pass a SillyTavern chat export (JSONL) to the lab:

```sh
npm run lab -- chat.jsonl
```

It prints every cut, its kind, and the tag balance before and after each message. It writes nothing.

`npm run repomix` packs the source, server, types, UI, and selected docs into `repomix-output.md` for AI tools. Tests are compressed to signatures only. The output file is git-ignored. See `repomix.config.json` for the exact file list.

The tests cover the tag parser, the cutting rules, scorch, and the server plugin's routes, and check the scoring against the PyTorch checkpoint.

## License

The extension is AGPL-3.0, like SillyTavern. The model weights are CC BY-NC 4.0.
