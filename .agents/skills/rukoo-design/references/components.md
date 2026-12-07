# Rukoo components

Reuse these before you build something new. The class names and functions exist in the code today. Read the CSS and JS before you use one, because the details matter more than this summary.

## App chrome (`src/renderer/styles.css`, helpers in `src/renderer/ui.js`)

App code builds HTML in template strings. Every value in them goes through `esc()` from `ui.js`.

### Buttons

| Class | Size | Use |
| --- | --- | --- |
| `.icon-btn` | 32px, 18px icon at stroke 1.7 | Icon-only toolbar actions. `--text-2`, turning `--text` on hover. `.on` marks a toggled state. |
| `.icon-btn.sm` | 28px, 16px icon | Denser toolbars |
| `.icon-btn.xs` | 22px, 14px icon, 6px radius | Inside rows and chips |
| `.tbtn` | 32px, weight 500 | Toolbar button with a label, such as Reply. `.primary` fills it, `.danger` colors it red. |
| `.btn` | 32px, weight 600, `--chip` fill | Buttons in dialogs, pages and setup. `.primary` is the filled action, `.secondary` is a panel with `--shadow-sm`, `.sm` is 30px. |
| `.link-btn` | Inline | Actions that read as links, such as "Save all" above attachments |
| `.chip-btn` | 24px, 12px radius | Small pill actions, such as Unsubscribe next to the date in the reader |

### Title bar

- `.titlebar-modes` holds the modes as `.mode-tabs`: Mail, Calendar, Meet and Chat beside the icon, built by `renderModeSwitch()` in `app.js`. A 32px track with 10px corners holds 28px tabs with 8px corners, each a 12.5px label as wide as its text. The chosen tab is filled with `--primary` ink, like the list's active quick filter, and only it shows its icon: choosing another tab folds the old icon away and opens the new one while one `.mode-thumb` glides there. `placeModeThumb()` measures where the chosen tab settles on a hidden copy of the tabs, so the fill goes straight to its end while the tabs change width. The fill passes over the other tabs and under the chosen one. `.mode-badge` is a number after the label, like the quick filters' counts: orange for booking requests, accent for chat messages for you. `.mode-dot` marks other unread chat. Under 940px every tab shows its icon without a label, and the count becomes a pill on the icon's corner. The search sits in the middle column of the bar, so a count or a longer Dutch label doesn't move it. A new mode is another tab here, so the sidebar and its rail stay free for the mode's own content.
- `.agent-track` on the right of the bar is the mode tabs' twin: the same track holds `.agent-chip`, the agent the chat panel shows as an 18px monogram coloured by `hue()` of the agent's id (the panel's header monogram uses the same) and its 12.5px name, capped at 14 characters. Closed it has no fill; open it takes `--panel` with `--shadow-sm`, so the chosen mode tab stays the only ink fill in the bar. News reuses the tabs' `.mode-dot` and `.mode-badge`, shown only while the panel is closed; working spins `.agent-ring`, a 1.6px `--warn` arc, with the seconds in `--text-3`. While Rukoo Voice records, `.rec-indicator` is a segment of the same track before an `.agent-sep` hairline. Under 940px the chip folds to its monogram and the dot or count moves to the corner by the tabs' rule. `renderAgentChip()` in `app.js` draws it from what the panel reports.
- `segmented()` in `ui.js` is for two to four views of one screen, such as the calendar's Day, Week, Month and Upcoming. The modes outgrew it at four.
- `rsvpHtml()` in `invite.js` reuses the `.segmented` look for an answer instead of a view: Yes, Maybe and No after "Going?" on an invitation in the reader, in an .ics file's dialog and on the event card in the calendar. It's a radio group with one Tab stop; the arrow keys move the focus and Space or Enter sends the answer. The thumb stays hidden until there is an answer. `rsvpStatusHtml()` adds the status pill (`.rsvp-pill`) and the line that says where the answer went.

### Lists, avatars and pills

- `.avatar` is a 32px circle with initials. Its color comes from `--h`, set by `avatar()` in `ui.js` through `hue()`: one hue per address, with fixed saturation and lightness per theme. `.avatar.logo` puts a company's own icon on white, the background it was designed for. `.avatar.lg` is 38px. Folder dots (`.ic.fdot`) and the panel's monograms take their color from `--h` the same way. Generate a color for a new kind of item like this, never from a hand-picked palette.
- `.pill` is the small counter pill, such as "+3" on a folded stack. `.pill.vip` marks VIPs.
- `.default-badge` is an 18px neutral pill (`--chip` fill, `--text-2` text) after a title. Settings marks the default account and the default sender address with it.
- `.check` is the list checkbox. `.draft-tag` marks drafts.
- `.item` is a list row. `.item.selected` uses `--sel`, and `.unread-dot` uses `--accent`.
- `.filters` and `.filter` are the quick filters above the list. `.filter.active` is filled with `--primary`, and `.filter .n` is the count.
- `.group-head` is the sticky "Today" or "Yesterday" label.

### Menus, dialogs and notices

- `showMenu(anchor, items, opts)` in `ui.js` opens a `.menu`: 10px radius, 4px padding, 32px rows with 6px corners, `--raised` with `--shadow`, popping in over 120ms. `.menu-heading` and `.menu-sep` group the items. An item's `sub` adds a quieter second line in `--text-3`, as the account switcher does with each address under the account's name. A menu taller than the room it has is capped there and scrolls (`.menu.scrolls`). Escape and Tab return the focus to the anchor; when a redraw replaced the anchor while the menu was open, they go to the element with the same `id` or `data-*` attributes, so give a menu's button one that names what it does, such as `data-action="list-more"`.
- `dialog({ title, body, buttons, render })`, `confirmDialog()` and `choiceDialog()` in `ui.js` open a `.dialog` over a `.scrim`. `promptDialog()` in `settings.js` asks for text. Use these instead of building a new modal.
- `toast(message, { action, ms, countdown })` in `ui.js` shows the notice at the bottom, with an optional action such as Undo. It stays 2.6s, or 8s with an action. `countdown: { until, label }` adds the seconds left before the action stops working, in tabular figures and hidden from screen readers, as Undo send's "Email queued to send 9 s Undo" does. The toast is dark in both themes on purpose, like Beautiful UI's tooltips, so it uses literal colors.

### Pages and forms (Settings, setup)

- `.page`, `.page-bar`, `.page-inner` and `.page-scroll` are the full-window pages.
- The Settings overview is two panes: `.settings-rail` holds the page bar and a tab list of `.settings-tab` sections, and `.settings-panes` shows one `.settings-pane` at a time (the others are `hidden`). Below 820px the rail runs across the top and wraps. Pages under the overview keep the single centered column.
- `.row` is a settings row: a title with an optional description on the left, then at its end the value in `--text-2` (`.value`), and a `.row-chevron` when it opens a page or a choice. `row()` in `settings.js` draws it; a row that acts at once gets no chevron, or a `.row-cue` drawn like a small secondary button. This is Beautiful UI's text row.
- `.switch` (with `.on`) is the toggle, `.radio` and `.radio-row` are single choices, and `.field` and `.form` hold inputs.
- `editSignature()` in `signature.js` is the small rich editor for signatures: the composer's `formatButtons()` plus color, image and an HTML source toggle, in a `.sig-frame` inside a wide dialog. `signaturePreview()` shows a signature under its row. Both, and the signature in the composer, draw it as it will be sent: `.sig-render` uses the `--signature-*` tokens, which turn it dark in dark mode the way the reader turns mail dark.
- `.card`, `.note` and `.error` group content and messages on a page. `.provider` and `.provider-grid` are the account provider picker in setup.
- `.spinner` is the app's loading spinner.

### Meeting notes and frames

- `rich-editor.js` shares `formatButtons()` and `mountRichEditor()` between both mail composers and meeting notes. It handles selection, formatting commands, link dialogs and Ctrl+K. The composer also re-exports `formatButtons()` for the signature editor.
- Meeting notes use the same toolbar in `.mt-notes-toolbar`, with a heading action. `notes-markdown.js` converts the editor's supported structures to Markdown and sanitizes them on reopening. A wider side column keeps the transcript visible; the existing segmented control also offers a full-width Notes tab on desktop.
- `.mt-transcript-head` holds the remembered Screen toggle. Similar OCR frames fold into one row with a `.mt-frame-count` button that opens `.mt-frame-strip`; spoken passages keep their own positions.

### Icons

`icons.js` exports the app's icons: a 24px grid with 1.6px round strokes, drawn in `currentColor`. `icon(name)` in `ui.js` returns one as markup. Toolbar buttons draw them at 17 or 18px with stroke 1.7.

## Agent panel (`src/renderer/agent/bui.js`, `src/renderer/agent.css`)

`bui.js` builds the DOM with `h(tag, props, ...children)`. Strings become text nodes, and the `text` prop sets `textContent`. Every label is a parameter; `panel.js` passes the translated strings. The panel's own layout lives in `panel.js` and in `styles.css` under "chat panel".

| Function | Beautiful UI original | What it is |
| --- | --- | --- |
| `icon(name, size, stroke)` | Its icon set | Panel icons on a 24px grid. Unknown names fall back to the wrench. `'spinner'` returns `.bui-spin`. |
| `gauge(level)` | Not in Beautiful UI | The effort dial: the needle runs from 0 on the left to 1 on the right |
| `monogram({ label, hue, src, agent })` | `Monogram` | A 16px disc with an initial or a logo |
| `button({ label, kind, size, icon })` | `Button` | Pill button. Kinds: `primary`, `secondary`, `ghost`, `accent`, `quiet`, plus Rukoo's `danger` and `link`. Sizes: `xs` (28px), `sm` (27px), `md`. |
| `entityChip({ label, sub, monogram, onRemove })` | `EntityChip` | A monogram and a name in a field pill, for people, emails and agents. With `onRemove` it gets an ×. |
| `addChip({ label, onClick })` | Not in Beautiful UI | A dashed entity chip that puts something back, such as "Add this email" |
| `shimmer(text)` | `Shimmer` | The label that shows work in progress |
| `loadingState({ label })` | `LoadingState` | The pixel-grid loader with elapsed time |
| `streamText({ interim })` | `StreamText`, `StreamingText` | Streamed markdown answer with the caret |
| `thinking({ labels, startedAt })` | `ThinkingState` | The collapsible trace: "Thinking" with seconds, then a summary |
| `toolChip(item)`, `toolGroup()` | `ToolChips` | One tool call per row. Repeated calls fold into one chip ("Read a skill ×4"). |
| `userBubble({ text, action })` | `ChatComposer` bubble | The user's message, right-aligned on a soft block |
| `noticeLine(item, { onUndo })` | Not in Beautiful UI | A quiet line in the transcript for what happened, such as a mail action, with Undo. `item.icon` replaces the tone's mark, as on the line New chat leaves above the input with Put back |
| `approvalCard(item, { labels, onChoose })` | `ApprovalCard` | The approval for a proposal, a mail action or the agent's own permission request. Fields are label and value rows. It collapses into `.bui-donepill` after the decision. |
| `taskRows(item, { labels, onOpen })` | `TaskRows` | The plan. Each row shows a numbered ring, which spins while the step runs, or a check, cross or minus badge once it ends, plus a status pill (done, failed, proposed, skipped). Rows expand to their details. |
| `contextCards(item, { onOpen })` | `ContextCards` | Sources: a title, a short excerpt and the email or file it came from |
| `recommendationCard({ eyebrow, title, body, actions })` | `RecommendationCard` | The empty chat: what the agent can do for the open email, or how to set it up with Set up on the card. The panel passes no eyebrow, as its header names the agent |
| `draftCard(item, { onAction })` | Not in Beautiful UI | The reply the agent wrote into the composer, with Undo while the composer still holds it |
| `suggestionChips(list, onPick)` | `StreamingText` follow-ups | The quick actions under the empty chat, such as "Draft a reply" |
| `offerRow({ label, sub, monogram, onClick })` | Not in Beautiful UI | A quiet row offering one thing, such as continuing an earlier chat |
| `glideMenu({ items, anchor, onPick, align })` | `GlideMenu` | A menu on `body` with one highlight that glides between rows |
| `chatComposer(opts, handlers)` | `PromptBar`, `ChatComposer` | The input with the email chip, `/` commands, and the agent, model and effort pickers |

Status in the panel uses `.bui-dot` (6px; `--ready` green, `--busy` orange, `--offline` red), `.bui-badge` (`--green`, `--red`, `--grey`) and `.bui-task__pill` (`--done`, `--failed`, `--proposed`, `--skipped`).

`src/renderer/agent-gallery.html` shows every component in every state, side by side in panel-wide columns. `node scripts/agent-gallery.js <outDir>` screenshots it in both themes, and `--check` runs its behavior checks.

## Beautiful UI patterns Rukoo hasn't ported

These exist in Beautiful UI and fit places where Rukoo may need them. Port one when a feature calls for it, following [beautiful-ui.md](beautiful-ui.md), and add it to the table above.

| Pattern | Where it could fit in Rukoo |
| --- | --- |
| `StatusPill`: a 24px pill with a 6px dot | Account or agent status in Settings, sync state |
| `ValuePill`: a tinted inline value | Dates, counts and amounts inside agent text and approval cards |
| `Chip`: a mono token | Message-IDs, header names, file names in agent text |
| `SegmentedControl`: equal segments with a sliding thumb | Two to four exclusive options in Settings, such as theme or density |
| `ProgressRing`: a 2px ring that fills from 0 to 100% around its content | Sync or download progress. The task rows already have a numbered ring, but it doesn't fill. |
| `SidebarNav`: rail collapse that keeps icons aligned, a gliding highlight | The folder sidebar and its icon rail |
| `SearchList`: command search with live filtering and an empty state | A command palette or the search suggestions |
| `SelectionActions`: AI actions under selected text | The composer's formatting bar, with "Improve" or "Shorten" handed to the agent |
| `CodeBlock`: line numbers, unified diff, copy | Code or headers in agent answers |
| `AgentScreen`: a live view of the agent's screen | Skills that drive a browser, such as unsubscribing through a page |
| `DiffTable`: proposed edits shown row by row | Bulk changes the agent proposes, such as moving or labeling many emails |

Beautiful UI's `RecordsTable`, `FilterTable`, `Flowchart`, `InsightCards` and `FineTuneCard` have no place in Rukoo yet. One detail still applies: `RecordsTable` derives each tag's background, text and border from one base hue with `color-mix()` against the theme tokens. Use that if folders or labels ever need tinted pills instead of dots.
