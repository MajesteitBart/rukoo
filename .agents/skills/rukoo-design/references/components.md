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

### The floating shell: nav card, section rail, sidebar and title bar

- While the window runs (`body.has-mode-rail`), the app is cards on the `--bg` canvas, 8px from the window's edges and 8px apart (`.shell` is a grid in `styles.css`). On the left the nav card (`.nav-shell`) runs the window's height; beside it the main column has the title bar's 36px strip, then the workspace card and, docked, the chat panel's card. Cards have 14px corners: the nav card on `--sidebar-bg` with `--nav-shell-ring`, the workspace and the chat panel on `--panel` with `--surface-ring`. `#app` lies over the title bar's layer and lets presses through its gaps (`pointer-events`), so a sidebar that peeks over the workspace also covers the bar. On Settings and setup the nav card is hidden (visibility, so nothing reflows under the page) and the bar is the plain 40px bar with the brand.
- `.mode-rail` is a 52px card with 10px corners at the nav card's 4px inset (`--rail-bg`, `--rail-ring`), built by `renderModeSwitch()` and `renderRailFoot()` in `app.js`. At its top `.mode-rail-brand` holds the brand icon (`rukoo-icon.svg` or `rukoo-icon-dark.svg`, 28px) in a 36px slot that drags the window. Then the sections as `.mode-tabs` (`role="tablist"`, vertical), but only while two sections or more show: Mail, Calendar, Meet and Chat. Each tab is a 40px icon button with 9px corners: `modeMail`, `modeCalendar`, `modeMeeting` and `modeChat` from `icons.js` at 19px and stroke 1.6, in `--text-3`, with `--nav-hover` and `--text` on hover. The name is a `.sr-only .mode-label`, with no `title`, so the popover is the only tooltip. The chosen section is one `.mode-thumb` tile that glides between the tabs (44px a tab) over 220ms: neutral `--rail-tile` with `--rail-tile-ring`, its icon in `--rail-ink`, the ink; the icons' `.mode-ic-fill` shapes stay clear. `.mode-badge` is a count pill on the tab's top-right corner, orange for booking requests and accent (`.is-mention`) for chat messages for you, with `--on-warn` and `--on-accent` digits; `.mode-dot` marks other unread chat. Both cut a 2px halo out of the icon in the colour behind them: `--rail-bg`, `--nav-hover` or `--rail-tile`. One Tab stop sits on the chosen section; the arrow keys, Home and End move between the tabs, Enter or Space opens one, and Ctrl+1 to 4 still work anywhere. Pressing the chosen section while the sidebar is folded brings the sidebar back.
- `.mode-rail-foot` is pushed to the rail's bottom and holds what belongs to the whole window, as 40 by 36px `.rail-btn` icons at 18px with 4px between them: `.rail-update` (accent on `--accent-soft`) while a newer version waits, Jev's `.sort-status` while it sorts, Expand (`data-action="collapse"`, `icons.panelLeft`) only while the sidebar is folded, the sync status as `icons.sync` with a 7px dot 7px from the top and 9px from the right (`--ok`, a pulsing `--warn` while busy, `--danger` on failure, none while there is nothing to say) whose text, from `footStatus()`, is `.sr-only` and in the popover, and Settings. Last, 10px under Settings, `.rail-avatar`: the account (`data-action="accounts"`) or, in Chat with a workspace, the workspace (`data-ch-side="workspaces"`), as a 36px tile with 9px corners, a soft tint of the account's colour and a faint inner ring of its ink. Its middle sits 30px above the nav card's foot, level with the sidebar's account row. It opens the same menu as that row, 8px to its right (`sideMenuPlace()` in `ui.js`).
- `.mode-rail-pop` is the popover beside every rail button (`showModePop()` in `app.js`), the meeting rail's `.mt-rail-pop` pattern: a `popover="manual"` with `role="tooltip"`, 8px right of the button and centred on it, kept inside the window, on `--raised` with `--shadow` and 9px corners. A tab shows the section's name (12.5px, weight 500) with its shortcut in a `kbd` from `shortcutLabel()`; when something waits there, `.mode-rail-pop-note` adds a line in `--text-3` with a dot in the badge's colour, such as "2 booking requests". A foot button shows its `data-pop` line and `data-pop-note` under it, up to 280px wide: "Updated just now" with the sync time, or the account's name and address. The pointer opens it after 60ms and it then follows from button to button at once; keyboard focus opens it at once; a press, Escape, leaving the rail or losing focus closes it. Touch never opens it.
- The sidebar (`body.has-mode-rail .sidebar`) is the nav card's second half. Its `.sidebar-body` keeps 236px (padding 8px, 8px, 6px, 12px) while its room glides between 0 and 236px over 320ms with `cubic-bezier(0.23, 1, 0.32, 1)` and the body fades over 200ms, so nothing in it reflows on the way; folded, it is hidden once the glide ends. `.sidebar-head` is a 36px strip that drags the window, with the section's name in 19px at weight 650 and -0.02em and Collapse (`data-action="collapse"`, 28px, 7px corners, `icons.panelLeft` at 17px) on its right. The section's primary action follows as `.compose-btn`: 34px, 9px corners, `--side-btn` with `--side-btn-ring`, its icon in the ink, its label on the left at weight 500 and, on the right, the shortcut the window really takes as a `.side-kbd` key (Mail's from `keyLabel('compose')`, which follows the key scheme; New event's and Chat's New message's Ctrl+N; Record has none and keeps its split menu). Then the section's content: the views and folders, the month and the calendars, the meetings, or the channels and direct messages. Its `.nav-item` rows are 32px with 8px corners, 2px apart, in `--text-2` with `--text-3` icons at 17px; hover is `--nav-hover`; the chosen row is a raised card (`--nav-active` with `--nav-active-ring`) in the ink at weight 500. A group's `.nav-section` heading is 12px at weight 500 in `--text-3`, 12px under the rows before it, with its 22px + always in sight. `.sidebar-account` is the 40px row at its foot (`renderSidebarFrame()`): the account's name in 13px at weight 500, its address or the workspace's role and host in 12px `--text-3`, and `icons.chevronUpDown` at 16px on the right; it opens the account or workspace menu above it. Below 1100px, or beside the docked chat panel under 1440px, the window can't give the sidebar room: Expand then opens it over the workspace as `.shell.peek`, the nav card growing by the sidebar while its margin gives the room back at the same pace, with the overlay's shadow, until a choice in it, a press outside it or Escape. The browser app keeps the older sidebar with its switcher on top, its foot and a 60px icon rail (`web-shell.js`, `web.css`).
- The title bar (`body.main-window .titlebar`) is three columns: the icon, the search centred in a column of up to 520px, and the actions. In the floating shell it is 52px tall with its content in the 36px strip from 8px down. It starts 16px after the nav card (`--nav-shell-w`) and follows the card while the sidebar glides (`body.nav-moving`), leaves its brand out because the rail has it, and keeps the actions clear of the window buttons on Windows and Linux with a margin from `env(titlebar-area-*)`, so the search stays centred over the main column. On the Mac, and with Linux's buttons on the left, the nav card starts 40px down and leaves the window buttons the corner. The search field is 32px with 9px corners on `--search-field` with `--search-field-ring` and a 16px icon, with the key scheme's Search shortcut (`keyLabel('search')`) as a `.search-kbd` key while it is empty.
- `.agent-track` on the right of the bar is a 30px pill on `--pill-btn` with `--pill-btn-ring`. It holds `.agent-chip`, the agent the chat panel shows as a 22px monogram coloured by `hue()` of the agent's id (the panel's header monogram uses the same) and its 13px name at weight 500, capped at 14 characters. Open, the chip takes `--rail-tile`. News is a `.mode-dot` or an orange `.mode-badge` count after the name, shown only while the panel is closed; working spins `.agent-ring`, a 1.6px `--warn` arc, with the seconds in `--text-3`. While Rukoo Voice records, `.rec-indicator` is a segment of the same pill before an `.agent-sep` hairline. Under 940px the chip folds to its monogram and the dot or count moves to its corner. `renderAgentChip()` in `app.js` draws it from what the panel reports.
- The chat panel (`.agentpane`) docks beside the workspace as a card of its own; the 8px gap between them (`.agent-divider`) is the resize handle and shows a short accent bar on hover, drag or focus. Under 1240px it floats over the workspace's right side under the bar's strip, with the overlay's shadow; under 860px it takes the workspace's place beside the nav card.
- `segmented()` in `ui.js` is for two to four views of one screen, such as the calendar's Day, Week, Month and Upcoming. The sections outgrew it at four and moved to the rail.
- `rsvpHtml()` in `invite.js` reuses the `.segmented` look for an answer instead of a view: Yes, Maybe and No after "Going?" on an invitation in the reader, in an .ics file's dialog and on the event card in the calendar. It's a radio group with one Tab stop; the arrow keys move the focus and Space or Enter sends the answer. The thumb stays hidden until there is an answer. `rsvpStatusHtml()` adds the status pill (`.rsvp-pill`) and the line that says where the answer went.

### Lists, avatars and pills

- `.avatar` is a 32px circle with initials. Its color comes from `--h`, set by `avatar()` in `ui.js` through `hue()`: one hue per address, with fixed saturation and lightness per theme. `.avatar.logo` puts a company's own icon on white, the background it was designed for. `.avatar.lg` is 38px. Folder dots (`.ic.fdot`) and the panel's monograms take their color from `--h` the same way. Generate a color for a new kind of item like this, never from a hand-picked palette.
- `.pill` is the small counter pill, such as "+3" on a folded stack. `.pill.vip` marks VIPs.
- `.default-badge` is an 18px neutral pill (`--chip` fill, `--text-2` text) after a title. Settings marks the default account and the default sender address with it.
- `.check` is the list checkbox. `.draft-tag` marks drafts.
- `.item` is a list row. `.item.selected` uses `--sel`, and `.unread-dot` uses `--accent`.
- `.filters` and `.filter` are the quick filters above the list. `.filter.active` is filled with `--primary`, and `.filter .n` is the count.
- `.group-head` is the sticky "Today" or "Yesterday" label.
- `.list-head` (`renderListHead()` in `app.js`) names the view in an 18px `h1` at weight 650 with its unread line under it, then Sync and More. While the sidebar is folded (`.shell.collapsed`) and nothing is searched, the name becomes `.list-title-btn` inside the `h1`: the name plus a 15px `icons.chevronDown` in `--text-3`, on a 7px-corner box that reaches 6px past the name on the left, so the name keeps the plain heading's place. Hover is `--hover`, pressed `--active`, and on a category's wash its own tint instead. It opens `viewMenu()`: the sidebar's views with the inbox's categories as coloured dots, the account's folders under a Folders heading and, with two accounts or more, the accounts under an Accounts heading, each with the sidebar's count as the hint and the current one marked. Folded, New message (`.list-compose-btn`) also stands before Sync, since the sidebar's button is gone.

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
| `SidebarNav`: rail collapse that keeps icons aligned, a gliding highlight | A highlight that glides between the rows of the section sidebar |
| `SearchList`: command search with live filtering and an empty state | A command palette or the search suggestions |
| `SelectionActions`: AI actions under selected text | The composer's formatting bar, with "Improve" or "Shorten" handed to the agent |
| `CodeBlock`: line numbers, unified diff, copy | Code or headers in agent answers |
| `AgentScreen`: a live view of the agent's screen | Skills that drive a browser, such as unsubscribing through a page |
| `DiffTable`: proposed edits shown row by row | Bulk changes the agent proposes, such as moving or labeling many emails |

Beautiful UI's `RecordsTable`, `FilterTable`, `Flowchart`, `InsightCards` and `FineTuneCard` have no place in Rukoo yet. One detail still applies: `RecordsTable` derives each tag's background, text and border from one base hue with `color-mix()` against the theme tokens. Use that if folders or labels ever need tinted pills instead of dots.
