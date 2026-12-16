# Redpen settings design

The contract for the Redpen drawer in SillyTavern (`settings.html`, `style.css`, the mount/bind code in `src/app/settings-ui.js`). It records what the UI borrows from the sibling extension and why, so a future edit does not drift back to the pre-redesign layout by accident.

## Source of truth: the Summaryception series

Redpen and Summaryception are separate extensions by the same desk, shown side by side in the same SillyTavern extensions drawer. The series look is therefore a constraint, not a preference: the two drawers must read as one family at a glance (same host-theme variables, same compact section cards, same accent-coloured Font Awesome icons, same sticky tab bar), while Redpen keeps its own prefix, its own settings, and its own binding code.

- Reference implementation: `Extension-Summaryception/settings.html` and `style.css` (read-only reference; no Summaryception code is imported or copied verbatim — class names, sizes, and rules below are Redpen's own `rp-` namespace re-derived from the same host variables).
- Borrowed from Summaryception: the token block derived from `SmartTheme*` variables, the `0.9em` root size, section cards at 7px padding, `0.76em` hints at 0.68 opacity, toggle-row cards (icon | copy | checkbox), slider rows with a value pill, the sticky opaque tab list, the 520px collapse breakpoint, and the drawer-header title pattern (accent icon + bold name).
- Not borrowed: Summaryception's Off/Easy/Advanced operation-mode system. Redpen has one on/off checkbox and a handful of settings; a complexity mode would be machinery with nothing to hide. Tabs carry the navigation instead (below).

## Mode and success

Operate mode. The visitor is tuning a cutting extension inside a cramped host drawer, often mid-chat. Success is: see the current state, change one setting, act (cut/restore/export) — without scrolling a two-page form or hunting for a control. Scanability and consistency with the neighbouring drawer outrank expression; brand lives in the icon and accent only.

## Density budget: fit the first screen

The old layout stacked every control full-width at host-default sizes, so the drawer ran past one page before the Scorch packs were even visible. Summaryception fits because most of its surface sits behind tabs and every row is compact. Redpen follows the same two mechanisms:

1. **Tabs own the paging.** Enable + actions + status stay pinned above the tab bar (the state and the three actions are never hidden behind a tab). Model cutting, Scorch, and Advanced are three tab panels; only the active panel renders. Target: header + primary section + tab bar + one full panel fits one drawer viewport at the shipped drawer width, with the next panel's section title at most peeking at the fold.
2. **Rows are compact everywhere else.** Section padding 7px, section margins 5px/7px, row margins 7–8px, toggle rows `min-height: 34px`, buttons `min-height: 26px`, hints two lines at most at drawer width. If a panel needs more than one viewport, shorten copy or grid the toggles — do not grow the spacing scale.

## Layout

- **Sections** (`.rp-section`): 1px `var(--rp-border)`, `var(--rp-radius)` (8px), `var(--rp-surface)` background, 7px padding. Sections are the only cards; toggle rows inside them are cards too because Summaryception's toggle rows are, and the pinned series brief wins over the generic no-nested-cards instinct.
- **Section header**: icon + bold `0.84em` title + optional gloss (`narration & gated dialogue`, `listed words & tropes`, `left alone`) in `0.76em` at 0.68 opacity. Right-aligned actions (View list) sit in `.rp-field-header`.
- **Grids**: toggle groups use `repeat(auto-fit, minmax(min(210px, 100%), 1fr))` with 5px gaps — two columns at drawer width, one when narrow. This is what makes the eight Scorch pack toggles (master plus seven family packs) cost four rows instead of eight.
- **Responsive**: at `max-width: 520px` (Summaryception's breakpoint) grids collapse to one column, tab buttons stack icon over label at `min-height: 30px` / `0.7em`, and the action row is allowed to wrap. No horizontal scrolling at any width; labels wrap, values do not clip.
- **Tabs**: sticky (`top: 0`, opaque `color-mix(--rp-field 88%, black)` background so content scrolls under it), `role=tablist/tab/tabpanel`, buttons native `<button>`s so Enter/Space and focus order come free. Panels toggle via the `.active` class (`display: none` when inactive, which also removes their controls from the tab order). `aria-selected` is kept in sync by the one activation helper in `bindSettingsTabs`. Keyboard follows the ARIA tabs pattern with automatic activation: `ArrowLeft`/`ArrowRight` wrap and move focus to the newly active tab, `Home`/`End` jump to the ends, and roving tabindex (active `0`, others `-1`) is set by the bind handler and initialised in the markup.

## Tokens

Defined once on `.redpen-settings`; components never hardcode a theme colour.

| Token | Value | Source |
|---|---|---|
| `--rp-border` | `var(--SmartThemeBorderColor, rgba(255,255,255,0.16))` | host border |
| `--rp-surface` | `rgba(255,255,255,0.045)` | neutral wash over host background |
| `--rp-surface-strong` | `rgba(255,255,255,0.075)` | active tab, checked toggle, value pill |
| `--rp-field` | `var(--SmartThemeBlurTintColor, rgba(18,18,24,0.86))` | textareas, tic rows, tab-bar backing |
| `--rp-accent` | `var(--SmartThemeQuoteColor, rgb(255,107,107))` | host quote colour; red fallback is the Redpen name |
| `--rp-radius` | `8px` | sections, textareas |

Body colour is `var(--SmartThemeBodyColor, rgb(221,221,221))`. The accent is the host's quote colour on purpose: both extensions recolour with the user's theme, so the series matches in every theme, light ones included. Fallbacks are `rgb()` because Biome's `noHexColors` rule rejects hex in this repo. One accent, used for icons, focus outlines, and the checked-toggle border only — no second hue anywhere (Restore is an undo and Cut whole chat is reversible, so neither earns a danger colour). Popup-only exception: the deleted-span and heading-swatch colours in the cuts popup are the fixed pair Model `rgb(56, 189, 248)` / Scorch `rgb(255, 159, 64)`; the drawer one-accent rule is unchanged for everything except the brand pen: both `fa-pen-nib` icons are fixed red `rgb(255, 45, 45)`.

## Iconography

Font Awesome solid (`fa-solid`) only, accent-coloured, `aria-hidden` — icons decorate text that already says the same thing, so a missing glyph never hides meaning. The drawer header icon is `fa-pen-nib`: the tool Redpen is named for, and the editorial mark a reader links to striking-out text. The per-message cuts button uses `fa-pen-nib` beside the host pencil edit button, which is accepted.

| Place | Icon |
|---|---|
| Drawer title | `fa-pen-nib`, fixed red `rgb(255, 45, 45)` |
| Per-message cuts button | `fa-pen-nib`, fixed red `rgb(255, 45, 45)`; glyph shared with drawer title; native `<button type="button">` (host `.mes_button` div styling reset in `.redpen_cuts`, `:focus-visible` outline kept) so keyboard focus and Enter/Space activation come free |
| Enable toggle | `fa-power-off` |
| Tabs | `fa-brain` (Model), `fa-fire` (Scorch), `fa-sliders` (Advanced) |
| Section titles | `fa-microchip`, `fa-fire`, `fa-tags` |
| Pack sub-header | `fa-list` |
| Ignore sub-header | `fa-eye-slash` |
| Banned vibes sub-header | `fa-wand-magic-sparkles` |
| Toggles | built-in `fa-book-open`, clerical `fa-file-lines`, legal `fa-gavel`, counting `fa-list-ol`, quips `fa-quote-left`, melodrama `fa-masks-theater`, body `fa-person`, erotica `fa-heart`, opaque tags `fa-shield-halved`, scorch-in-opaque `fa-fire`, tracker prose `fa-clipboard-list` |

Action buttons (Cut whole chat / Restore / Export debug) deliberately carry **no icons**: the app code rewrites their labels (`Restore (n)`, `Cancel` while a batch runs), so an icon span would be destroyed by `textContent` writes or stuck showing a bolt over "Cancel". Their compact text-only row still matches the series button metrics.

## Components

- **Toggle row** (`.rp-toggle-row`): grid `16px | copy | auto`, `min-height: 34px`, 4px/6px padding, 7px radius. Anatomy mirrors Summaryception: accent icon, copy block (title `0.88em`, hint `0.76em`), 16px checkbox at the right edge. The whole row is the `<label>`, so the hit target is the card, not the checkbox. `:has(input:checked)` lifts the border toward the accent and the background to `--rp-surface-strong`; `:has(input:disabled)` dims to 0.56 (the Scorch packs while the built-in list is off).
- **Slider row** (`.rp-slider-row`): label line, hint, then range (`flex: 1`) beside a 52px value pill (`.rp-val`, bold, tabular numerals). The pill replaces the old value-in-label chip; the `data-redpen-value` span keeps its name so `mountSettings` needs no change. Sliders save on `input` (host behaviour, unchanged).
- **Action row** (`.rp-action-row`): three buttons split `flex: 1 1 0`, `nowrap` + ellipsis above 520px, wrapping below it. Labels are the actions (see iconography note).
- **Export debug** in the pinned action row downloads one Markdown file with saved cuts, displayed reply prose (including uncut replies) and a local replay using current settings. Its title warns that the file may contain private text. All three buttons are disabled during review. Switching chats cancels the export.
- **Status bar** (`.rp-status`): the `data-redpen-status` line as a bordered surface strip at `0.82em`. `:empty` hides it, so an idle drawer shows no empty box while the model loads.
- **Textarea** (`.rp-textarea`): field background, monospace `0.8em`, `resize: vertical`. Custom words `rows=3`, opaque tags `rows=2` — the old `rows=4`/`rows=3` bought empty space, not usability.
- **Tic rows** (`.rp-tic-row`, built by `ticRowEl` in `src/app/tic-ui.js`): compact field-background cards inside the Scorch panel. Each row shows the phrase, reply count, a Context toggle, and Add/Dismiss. Context opens independently and groups every matching sentence by reply, oldest first, labelled with its 1-based chat message number (`Message N`). Sentences render in full from the masked analysis view, so no source text is shortened and literal ellipses stay; every detector span in the sentence is marked, including inflected surface variants and repeated matches in the same sentence. Quotes and opaque guards keep their analysis fragments, so context never bridges a guard or shows hidden text. Phrase rows rank by displayed word count, reply count, recency, then normalized key; five show initially and each Show more control adds five. Single-word candidates need six of the last ten replies and are dropped when their normalized lemma is in the bundled top-3,000 English frequency list. Survivors appear only in a collapsed `Repeated words (N)` disclosure at the bottom of the panel, with the same row, action, and paging contract. A scope line explains that Add writes the global custom list while Dismiss is chat-local. A failed save keeps the previous rows and their existing error feedback; a successful action refills the visible page. The rows refresh only while the drawer and Scorch tab are visible. Opening the drawer or activating Scorch refreshes from the current chat; chat-change, edit, and settings events do no tic analysis while that panel is hidden.
- **Ignore list** (`.rp-ignore-row`, built by `ignoreRowEl`/`renderIgnoreRows` in `src/app/tic-ui.js`): one field-background row per effective ignore key, sorted, label by key kind (quoted bare word, typed lemma, truncated pattern with the full entry as its title, `trope <id>`), with a × remove button. The add box beside the rows takes a typed word or phrase (normalized through `wordKey`) and stamps it globally like the popup Ignore buttons; the header count span updates on every render. The hint states the all-chat scope and shows `/knuckles?/i` for inflections in pattern cuts; plain word ignores do not stem pattern surfaces.
- **Banned vibes** (`.rp-ignore-row`, built by `vibeRowEl`/`renderVibeRows` in `src/app/vibe-ui.js`): reuses the compact ignore-row card layout inside Scorch. The add box embeds a pasted slop line with the frozen ELECTRA encoder, stores its quantized unit vector in `settings.customPrototypes`, and queues a chat recut; each repeated-phrase tic row also offers a `Ban similar` action using its first context sentence, and each saved vibe row carries a × remove button. While embedding runs, the drawer `Ban similar` button and tic-row action buttons stay disabled against concurrent clicks and the shared status line shows `Embedding…`.
- **Cuts popup sections** (`.redpen-cuts-section`, `.redpen-ignore-btn` in `style.css`, rendered by `cutsBody` in `src/app/ui-helpers.js`): Model cuts then Scorch cuts, both headers always with `None` for an empty section, then the annotated original. Span titles and list items share one global `#number` in original-text order. Scorch items carry one Ignore button per distinct entry (`data-redpen-ignore-entry`, plus `data-redpen-ignore-mesid` carrying the popup's message index); clicking stamps the entry ignored, pins that message for immediate re-cut even outside the recent recut window, and immediately renders affected word, lemma, pattern, and trope buttons disabled as `Ignored` using the same rules as the cut matcher, staying in the popup until the host Close button. The popup marks the pending edit on its `data-redpen-cuts-status` line (`Updating cuts…`) and re-renders its body from the message's fresh record once that re-cut drains, or shows `No cuts remain on this message.` when the record is gone. Deleted spans carry lane modifier classes (`.redpen-deleted--model` / `.redpen-deleted--scorch`) in the fixed popup colours, and each section heading carries a matching colour swatch (`.redpen-cuts-swatch--model` / `.redpen-cuts-swatch--scorch`). A record without cuts renders the plain original; there is no span-only legacy rendering.
- **Built-in list popup** (rendered by `openBuiltinList` in `src/app/message-pipeline.js` from `builtinListSections` in `src/lists/lists.js`): one `.redpen-cuts-section` per pack with a `.redpen-cuts-heading` title and the entries in a `.redpen-cuts-text` body, in the same order and content as the flat `builtinListText` (which stays the joined form of the sections). The ~1,950-line list is searched with find-in-page; there is no filter input, because the generic popup has no lifecycle hook to wire one reliably.
- **Focus**: one rule, `.redpen-settings :focus-visible`, 2px accent outline with 1px offset — tabs, sliders, checkboxes, buttons, textareas all inherit it. The per-message cuts button sits outside the drawer scope and carries its own `.redpen_cuts:focus-visible` rule with the same outline.

## Copy rules

Give each control a title and a short hint with the direction and default, such as `Higher cuts less. Default 0.95.` Section glosses (`narration & gated dialogue`, `listed words & tropes`) distinguish Model from Scorch. Pack titles name the pack and hints describe its contents so two toggles fit side by side. Sentence and tail trimming are always on.


The model cap and Scorch fallback sliders offer 25%, 30% and 35%. The model cap defaults to 25% and Scorch fallback defaults to 35%. Confidence ranges from 0.94 to 0.97 in steps of 0.01 and defaults to 0.95. Display confidence with two decimals. Round saved values to the nearest available step, keep valid preferences including a 25% Scorch fallback, and use the default for a missing or malformed value.

## Binding contract (do not rename)

`settings.html` is a fetched template; `mountSettings` in `src/app/settings-ui.js` binds by hook, and a rename silently unbinds a control:

- `data-redpen="<settings key>"` on every input (`enabled`, `threshold`, `maxCutFraction`, `scorchFallback`, `useDefaultWords`, `packClerical`, `packLegal`, `packCounting`, `packQuips`, `packMelodrama`, `packBody`, `packErotica`, `customWords`, `useDefaultOpaqueTags`, `customOpaqueTags`, `scorchOpaque`, `cleanTrackers`), with `data-unit="percent"` on the two percent sliders.
- **Clean tracker prose** in Advanced defaults off. It works independently of both opaque tag toggles. When enabled, only selected prose in the latest `internal_states` snapshot can change, even with **Scorch inside opaque tags** enabled. Other opaque tags still follow that switch.
- `data-redpen-value="<key>"` spans for slider readouts; ids `redpen_threshold`, `redpen_budget`, `redpen_scorch`, `redpen_words`, `redpen_opaque` for the `label for=` pairs.
- `data-redpen-process`, `data-redpen-restore`, `data-redpen-export`, `data-redpen-status`, `data-redpen-tics`, `data-redpen-viewlist`.
- Ignore hooks: `data-redpen-ignore-count`, `data-redpen-ignore-input` (id `redpen_ignore_input`), `data-redpen-ignore-add`, `data-redpen-ignore-rows`; rows carry `data-redpen-ignore-remove="<key>"`, popup buttons `data-redpen-ignore-entry="<key>"`.
- Banned-vibe hooks: `data-redpen-vibe-count`, `data-redpen-vibe-input` (id `redpen_vibe_input`), `data-redpen-vibe-add`, `data-redpen-vibe-rows`; rows carry `data-redpen-vibe-remove="<id>"`.
- `data-redpen-cuts-popup="<mesid>"` wraps the cuts popup body, with `data-redpen-cuts-status` on its pending line.
- Tabs: `data-rp-tab="<panel id>"` on tab buttons, `rp-panel-model|scorch|advanced` ids, `.active` as the visibility class.

Renaming any of these requires changing the binding code in `src/app/settings-ui.js` and `src/app/tic-ui.js` in the same edit.

## Non-goals

- No Easy/Advanced complexity split, no persisted tab state (the Model tab is active on every mount, matching the old always-expanded order).
- No change to cutting behaviour or tag safety. The per-message cuts popup (`.redpen-deleted`, `.redpen-cuts-*`, `.redpen-ignore-btn`) sits in the host popup, outside the `.redpen-settings` token scope, so its styles use host variables directly instead of `--rp-*` tokens; the drawer above is the token contract.
- No copied Summaryception CSS: values were re-derived into the `rp-` namespace so the two extensions can evolve independently while looking like a series.

## Verify

After any settings markup/style change: render the drawer in SillyTavern at drawer width and at ≤520px, confirm the first screen shows enable + actions + tabs + the Model panel, each tab fits its panel without growing the spacing scale, pack toggles dim when the built-in list is off, and focus outlines are visible on every control. In Scorch, confirm five phrase rows, a Show more control that adds five, an expanding context that groups all matching sentences by reply with every detector span marked and no truncation, a collapsed words disclosure when single words survive, and no horizontal scrolling. Then `npm run check` and `npm test`.
