// Ported in part from Beautiful UI (beautifului.dev), MIT License, Copyright (c) 2026 Shane Levine.
package nl.bvdm.rukoo.ui.chat
import android.content.*
import android.content.ClipboardManager
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.*
import androidx.compose.foundation.interaction.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.selection.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.*
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.*
import androidx.compose.ui.platform.*
import androidx.compose.ui.res.*
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.*
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.*
import androidx.compose.ui.text.style.*
import androidx.compose.ui.unit.*
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import java.text.Collator
import java.time.*
import java.time.format.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import nl.bvdm.rukoo.R
import nl.bvdm.rukoo.core.recoverUnlessCancelled
import nl.bvdm.rukoo.ui.components.*
import nl.bvdm.rukoo.ui.icons.*
import nl.bvdm.rukoo.ui.mail.*
import nl.bvdm.rukoo.ui.root.*
import nl.bvdm.rukoo.ui.settings.*
import nl.bvdm.rukoo.ui.theme.*
import nl.bvdm.rukoo.workspaces.*
@Composable fun ChatCompactLayout(app: AppViewModel, nav: NavState, pane: ChatPane, modifier: Modifier = Modifier) =
    ChatInk { CompactLayout(app, nav, pane, modifier) }
@Composable private fun CompactLayout(app: AppViewModel, nav: NavState, pane: ChatPane, modifier: Modifier) {
    val chat by app.chatState.collectAsStateWithLifecycle()
    ChatOverlays(app)
    val gate = ChatListModel.gate(chat)
    if (gate != null) return ChatGateView(app, gate, chat, modifier)
    ChatPaneContent(app, nav, pane, modifier, twoPane = false)
}
@Composable fun ChatTwoPaneLayout(app: AppViewModel, nav: NavState, holder: SaveableStateHolder, backProgress: Float) =
    ChatInk { TwoPaneLayout(app, nav, holder, backProgress) }
@Composable private fun TwoPaneLayout(app: AppViewModel, nav: NavState, holder: SaveableStateHolder, backProgress: Float) {
    val chat by app.chatState.collectAsStateWithLifecycle()
    ChatOverlays(app)
    val gate = ChatListModel.gate(chat)
    if (gate != null) return ChatGateView(app, gate, chat, Modifier.fillMaxSize())
    val context = LocalContext.current; val prefs = remember { context.layoutPrefs() }
    var listWidth by remember { mutableFloatStateOf(prefs.getFloat(CHAT_LIST_WIDTH, PaneWidths.List.value)) }
    val layout = nav.chatTwoPanes()
    @Composable fun Pane(pane: ChatPane, modifier: Modifier) =
        holder.SaveableStateProvider(paneKey(pane)) { ChatPaneContent(app, nav, pane, modifier, twoPane = true) }
    BoxWithConstraints(Modifier.fillMaxSize().background(Rk.colors.panel)) {
        val window = maxWidth; val density = LocalDensity.current
        if (layout.right == ChatPane.THREAD) {
            // A draggable thread divider with its own width waits (§1.4); the room takes what the thread leaves.
            val thread = PaneWidths.clamp(PaneWidths.Chat.value, PaneWidths.ChatMin, PaneWidths.ChatMax, window).dp
            Row(Modifier.fillMaxSize()) {
                Pane(layout.left, Modifier.weight(1f).fillMaxHeight())
                Hairline(Modifier.fillMaxHeight(), vertical = true)
                Pane(layout.right, Modifier.width(thread).fillMaxHeight()
                    .graphicsLayer { translationX = backProgress * 48.dp.toPx(); alpha = 1f - backProgress * 0.5f })
            }
        } else {
            val list = PaneWidths.clamp(listWidth, PaneWidths.ListMin, PaneWidths.ListMax, window).dp
            Row(Modifier.fillMaxSize()) {
                Pane(layout.left, Modifier.width(list).fillMaxHeight())
                Hairline(Modifier.fillMaxHeight(), vertical = true)
                Pane(layout.right, Modifier.weight(1f).fillMaxHeight())
            }
            PaneDivider(x = list,
                onDrag = { dx -> listWidth = PaneWidths.clamp(listWidth + with(density) { dx.toDp().value }, PaneWidths.ListMin, PaneWidths.ListMax, window) },
                onDone = { prefs.edit().putFloat(CHAT_LIST_WIDTH, listWidth).apply() })
        }
    }
}
fun paneKey(pane: ChatPane): String = "chat:${pane.name}"
// Chat's own list width (android.md "Two panes"), apart from the mail list's.
private const val CHAT_LIST_WIDTH = "chat_list_width"
@Composable private fun ChatPaneContent(app: AppViewModel, nav: NavState, pane: ChatPane, modifier: Modifier, twoPane: Boolean) {
    val tracked = modifier.pointerInput(pane) {
        awaitEachGesture { awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial); app.chatInteracted(pane) }
    }.onFocusChanged { if (it.hasFocus) app.chatInteracted(pane) }
    val ws = nav.chat.workspaceId; val room = nav.chat.roomId
    val root = nav.chat.threadRoot
    when {
        pane == ChatPane.HOME -> ChatHomePane(app, tracked)
        ws == null || room == null -> RoomPick(tracked)
        pane == ChatPane.ROOM -> RoomPane(app, ws, room, tracked, twoPane = twoPane)
        root == null -> RoomPick(tracked)
        else -> ThreadPane(app, ws, room, root, tracked, twoPane = twoPane, at = nav.chat.threadAt)
    }
}
@Composable private fun RoomPick(modifier: Modifier) = Box(modifier.background(Rk.colors.panel), contentAlignment = Alignment.Center) {
    EmptyPlaceholder(stringResource(R.string.chat_room_pick), icon = ChatIcons.Bubble)
}
@Composable private fun ChatGateView(app: AppViewModel, gate: ChatGate, chat: ChatState, modifier: Modifier) {
    Box(modifier.background(Rk.colors.panel)) {
        if (gate == ChatGate.LOADING) ChatLoading(stringResource(R.string.chat_empty_loading), Modifier.fillMaxSize())
        else Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(bottom = 80.dp), horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center) {
            when (gate) {
                ChatGate.STORAGE -> EmptyPlaceholder(stringResource(R.string.chat_empty_storage_title), hint = stringResource(R.string.chat_empty_storage_body),
                    icon = ChatIcons.Bubble)
                ChatGate.SIGNED_OUT -> {
                    EmptyPlaceholder(stringResource(R.string.chat_empty_signed_out_title),
                        hint = stringResource(R.string.chat_empty_signed_out_body, chat.host), icon = ChatIcons.Bubble)
                    GateButtons(primary = stringResource(R.string.chat_empty_sign_up_action) to {
                        app.openSettings(listOf(SettingsRoutes.RUKOO, SettingsRoutes.RUKOO_SIGNUP))
                    }, secondary = stringResource(R.string.chat_empty_sign_in_action) to {
                        app.openSettings(listOf(SettingsRoutes.RUKOO, SettingsRoutes.RUKOO_SIGNIN))
                    })
                    RkLinkButton(stringResource(R.string.chat_workspace_join), onClick = app::openChatJoin,
                        modifier = Modifier.padding(horizontal = 24.dp, vertical = 10.dp), icon = RukooIcons.Link)
                }
                ChatGate.NO_WORKSPACE -> {
                    EmptyPlaceholder(stringResource(R.string.chat_empty_no_workspace_title), hint = stringResource(R.string.chat_empty_no_workspace_body),
                        icon = ChatIcons.Bubble)
                    GateButtons(primary = stringResource(R.string.chat_workspace_join) to { app.openChatSheet(ChatSheet.JOIN) },
                        secondary = stringResource(R.string.chat_workspace_make) to { app.openChatSheet(ChatSheet.CREATE_WORKSPACE) })
                }
                ChatGate.LOADING -> Unit
            }
        }
        CornerButton(onClick = app::openDrawer, modifier = Modifier.align(Alignment.BottomStart).padding(16.dp)) {
            RkIcon(RukooIcons.Menu, stringResource(R.string.chat_workspace_switch), size = 20.dp, tint = Rk.colors.text2)
        }
    }
}
@Composable private fun GateButtons(primary: Pair<String, () -> Unit>, secondary: Pair<String, () -> Unit>) = Row(Modifier.padding(horizontal = 24.dp),
    horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally), verticalAlignment = Alignment.CenterVertically) {
    RkButton(secondary.first, secondary.second, kind = RkButtonKind.SECONDARY)
    RkButton(primary.first, primary.second, kind = RkButtonKind.PRIMARY)
}
@OptIn(ExperimentalMaterial3Api::class) @Composable fun ChatHomePane(app: AppViewModel, modifier: Modifier = Modifier) {
    val nav by app.state.collectAsStateWithLifecycle(); val chat by app.chatState.collectAsStateWithLifecycle()
    val viewNow by app.chatView.collectAsStateWithLifecycle()
    val names = rememberChatNames(); val dates = rememberMailDates()
    val wsId = nav.chat.workspaceId
    val summary = chat.workspaces.firstOrNull { it.id == wsId }; val view = viewNow?.takeIf { it.ws.id == wsId }
    val compare = rememberCompare(); val members = remember(view) { view?.members.orEmpty().associateBy { it.id } }
    // Only two panes show a room beside the list; on one pane the room read last mustn't stay under Unread.
    val beside = nav.chatRoomBesideList(app.twoPane); val writable = summary?.status != WorkspaceStatus.UPGRADE
    val sections = remember(view, nav.chat.filter, beside, names, compare, writable) {
        view?.let { ChatListModel.sections(it.rooms, nav.chat.filter, it.me, members, names, open = beside, compare = compare, writable = writable) }
    }
    val listState = rememberLazyListState(); val scope = rememberCoroutineScope()
    val settings by app.services.settingsSnapshot.collectAsStateWithLifecycle()
    Box(modifier.background(Rk.colors.panel)) {
        Column(Modifier.fillMaxSize()) {
            HomeHeader(title = summary?.name ?: stringResource(R.string.chat_view_label),
                subtitle = if (chat.connection == Connection.OFFLINE) stringResource(R.string.chat_status_offline) else chat.host,
                onOpenWorkspaces = app::openDrawer)
            when (summary?.status) {
                WorkspaceStatus.QUARANTINED -> PausedBanner(summary.name, busy = app.chatUi.isBusy("reload:${summary.id}")) { app.chatUi.reload(summary.id) }
                WorkspaceStatus.UPGRADE -> UpgradeBanner(chat.host)
                else -> Unit
            }
            QuickFilterRow(filters = listOf(QuickFilter(ChatFilter.ALL.name, stringResource(R.string.chat_filter_all)),
                QuickFilter(ChatFilter.UNREAD.name, stringResource(R.string.chat_filter_unread), sections?.unreadCount ?: 0)),
                selectedKey = nav.chat.filter.name, onSelect = { app.setChatFilter(ChatFilter.valueOf(it)) })
            var pulled by remember { mutableStateOf(false) }
            RefreshableList(refreshing = pulled, onRefresh = {
                pulled = true
                scope.launch { app.chatUi.refresh(wsId)?.join(); pulled = false }
            }, modifier = Modifier.weight(1f).fillMaxWidth()) {
                if (view == null || sections == null || (summary?.status == WorkspaceStatus.LOADING && view.rooms.isEmpty())) {
                    ChatLoading(stringResource(R.string.chat_empty_loading), Modifier.fillMaxSize())
                } else RoomList(app = app, sections = sections, filter = nav.chat.filter, selected = beside, members = members, me = view.me, dates = dates,
                    state = listState, appsTip = settings.chatAppsTip == "show")
            }
        }
        val switchLabel = stringResource(R.string.chat_workspace_switch)
        val othersNews = remember(chat.workspaces, wsId) { ChatListModel.othersNews(chat.workspaces, wsId) }
        CornerButton(onClick = app::openDrawer, modifier = Modifier.align(Alignment.BottomStart).padding(16.dp), news = othersNews != null,
            newsTone = othersNews ?: NewsTone.UNREAD) {
            Monogram(summary?.name ?: "?", Modifier.clearAndSetSemantics { contentDescription = switchLabel }, size = 28.dp, hueKey = summary?.id)
        }
        if (sections?.canCreate == true) NewMessageButton(expanded = !listState.lastScrolledForward || !listState.canScrollBackward,
            onClick = { app.openChatSheet(ChatSheet.NEW) }, modifier = Modifier.align(Alignment.BottomEnd).padding(16.dp),
            label = stringResource(R.string.chat_sidebar_new_message))
    }
}
@Composable private fun HomeHeader(title: String, subtitle: String, onOpenWorkspaces: () -> Unit) {
    val c = Rk.colors; val label = stringResource(R.string.chat_workspace_switch)
    Column(Modifier.fillMaxWidth().background(c.panel).windowInsetsPadding(WindowInsets.statusBars)) {
        CenteredRow(Modifier.fillMaxWidth().heightIn(min = 64.dp).padding(start = 8.dp, end = 12.dp)) {
            Column(Modifier.rkClickable(Rk.shapes.control, onClickLabel = label, onClick = onOpenWorkspaces).padding(horizontal = 10.dp, vertical = 4.dp)) {
                CenteredRow(gap = 6.dp) {
                    EllipsizedText(title, Rk.type.pageTitle, c.text, Modifier.weight(1f, fill = false).semantics { heading() })
                    RkIcon(RukooIcons.ChevronDown, null, size = 16.dp, tint = c.text3)
                }
                EllipsizedText(subtitle, Rk.type.text12, c.text3)
            }
        }
    }
}
@Composable internal fun PausedBanner(workspace: String, busy: Boolean, onStartOver: () -> Unit) = StatusBanner(Rk.colors.orangeTint, 8.dp) {
    Text(stringResource(R.string.chat_banner_paused, workspace), style = Rk.type.text12_5, color = Rk.colors.text)
    RkButton(stringResource(R.string.chat_banner_start_over), onStartOver, kind = RkButtonKind.SECONDARY, size = RkButtonSize.SMALL, enabled = !busy)
}
@Composable internal fun UpgradeBanner(host: String) = StatusBanner(Rk.colors.field, 4.dp) {
    Text(stringResource(R.string.chat_empty_upgrade_title), style = Rk.type.text13.semibold, color = Rk.colors.text)
    Text(stringResource(R.string.chat_empty_upgrade_body, host), style = Rk.type.text12_5, color = Rk.colors.text2)
}
@Composable internal fun ChatLoading(label: String, modifier: Modifier = Modifier) =
    Box(modifier, contentAlignment = Alignment.Center) { CenteredRow(gap = 8.dp) { PixelLoader(); ShimmerText(label, style = Rk.type.text13.medium) } }
@Composable internal fun RoomList(app: AppViewModel, sections: ChatSections, appsTip: Boolean, filter: ChatFilter, selected: String?,
    members: Map<String, Member>, me: Member, dates: MailDates, state: LazyListState,
) {
    val all = filter == ChatFilter.ALL; var archivedOpen by rememberSaveable { mutableStateOf(false) }
    val now = remember(sections) { System.currentTimeMillis() }
    if (!all && sections.isEmpty) {
        EmptyPlaceholder(stringResource(R.string.chat_filter_none), icon = ChatIcons.Bubble, actionLabel = stringResource(R.string.mailbox_empty_show_all),
            onAction = { app.setChatFilter(ChatFilter.ALL) })
        return
    }
    val open: (String) -> Unit = { id -> app.chatInteracted(ChatPane.HOME); app.openRoom(id) }
    LazyColumn(state = state, modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(top = 2.dp, bottom = 88.dp)) {
        item(key = "head:channels") {
            SectionHead(stringResource(R.string.chat_sidebar_channels), stringResource(R.string.chat_sidebar_add_channel).takeIf { sections.canCreate },
                onAdd = { app.openChatSheet(ChatSheet.NEW_CHANNEL) })
        }
        items(sections.channels, key = { "c:${it.key}" }) { ChannelRow(it, selected, open) }
        if (all && sections.channels.isEmpty()) item(key = "none:channels") { EmptyLine(stringResource(R.string.chat_sidebar_no_channels)) }
        if (all && sections.canCreate) item(key = "browse") {
            val c = Rk.colors
            CenteredRow(Modifier.fillMaxWidth().padding(horizontal = 8.dp).heightIn(min = 48.dp)
                .rkClickable(Rk.shapes.control, onClick = { app.openChatSheet(ChatSheet.BROWSE) }).padding(horizontal = 12.dp), gap = 12.dp) {
                RkIcon(RukooIcons.Search, null, size = 16.dp, tint = c.text3)
                EllipsizedText(stringResource(R.string.chat_sidebar_browse), Rk.type.text13, c.text2)
            }
        }
        if (sections.showDms) {
            item(key = "head:dms") {
                SectionHead(stringResource(R.string.chat_sidebar_direct), stringResource(R.string.chat_sidebar_new_message).takeIf { sections.canCreate },
                    onAdd = { app.openChatSheet(ChatSheet.NEW_DM) })
            }
            items(sections.dms, key = { "d:${it.key}" }) { DmRow(it, members, me.id, dates, now, selected, open) }
            if (all && sections.dms.isEmpty()) item(key = "none:dms") { EmptyLine(stringResource(R.string.chat_sidebar_no_direct)) }
        }
        if (sections.archived.isNotEmpty()) {
            item(key = "head:archived") { ArchivedHead(sections.archived.size, archivedOpen) { archivedOpen = !archivedOpen } }
            if (archivedOpen) items(sections.archived, key = { "a:${it.key}" }) { ChannelRow(it, selected, open) }
        }
        if (all && appsTip) item(key = "apps") { AppsCard(onOpen = app::openDesktopApp, onHide = app::hideAppsTip) }
    }
}
@Composable private fun AppsCard(onOpen: () -> Unit, onHide: () -> Unit) {
    val c = Rk.colors
    Row(Modifier.padding(horizontal = 12.dp, vertical = 12.dp).fillMaxWidth().background(c.panel2, Rk.shapes.panel).border(1.dp, c.border, Rk.shapes.panel)
        .padding(start = 14.dp, top = 12.dp, bottom = 8.dp, end = 4.dp), horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalAlignment = Alignment.Top) {
        Box(Modifier.size(32.dp).background(c.chip, Rk.shapes.control), contentAlignment = Alignment.Center) {
            RkIcon(PanelIcons.Terminal, null, size = 18.dp, tint = c.text2)
        }
        SpacedColumn(2.dp, Modifier.weight(1f)) {
            Text(stringResource(R.string.chat_apps_title), style = Rk.type.text13_5.medium, color = c.text, modifier = Modifier.semantics { heading() })
            Text(stringResource(R.string.chat_apps_body), style = Rk.type.text12_5, color = c.text2)
            RkLinkButton(stringResource(R.string.chat_apps_open), onClick = onOpen, modifier = Modifier.offset(x = (-4).dp), icon = RukooIcons.PopOut)
        }
        RkIconButton(RukooIcons.Close, stringResource(R.string.chat_apps_hide), onClick = onHide, size = RkIconButtonSize.SMALL)
    }
}
@Composable private fun SectionHead(text: String, addLabel: String?, onAdd: () -> Unit) =
    CenteredRow(Modifier.fillMaxWidth().padding(start = 20.dp, end = 8.dp, top = 14.dp, bottom = 2.dp).heightIn(min = 32.dp)) {
        EllipsizedText(text, Rk.type.text11_5.semibold, Rk.colors.text3, Modifier.weight(1f).semantics { heading() })
        if (addLabel != null) RkIconButton(RukooIcons.Plus, addLabel, onClick = onAdd, size = RkIconButtonSize.SMALL)
    }
@Composable private fun EmptyLine(text: String) =
    Text(text, style = Rk.type.text12_5, color = Rk.colors.text3, modifier = Modifier.padding(horizontal = 20.dp, vertical = 8.dp))
@Composable private fun ArchivedHead(count: Int, open: Boolean, onToggle: () -> Unit) {
    val c = Rk.colors
    CenteredRow(Modifier.fillMaxWidth().padding(horizontal = 8.dp).padding(top = 10.dp).heightIn(min = 48.dp).rkClickable(Rk.shapes.control, onClick = onToggle)
        .padding(horizontal = 12.dp), gap = 8.dp) {
        Text(pluralStringResource(R.plurals.chat_channel_archived_section, count, count), style = Rk.type.text11_5.semibold, color = c.text3,
            modifier = Modifier.weight(1f))
        ExpandChevron(open, tint = c.text3)
    }
}
@Composable private fun rowDescription(row: RoomRow, title: String): String = when {
    row.room.muted -> stringResource(R.string.chat_sidebar_row_muted, title)
    row.closed -> stringResource(R.string.chat_sidebar_row_closed, title)
    row.room.kind == RoomKind.CHANNEL && row.room.mentions > 0 ->
        pluralStringResource(R.plurals.chat_sidebar_row_mentions, row.room.mentions, title, row.room.mentions)
    row.room.unread > 0 -> pluralStringResource(R.plurals.chat_sidebar_row_unread, row.room.unread, title, row.room.unread)
    else -> title
}
@Composable private fun RowFrame(selected: Boolean, description: String, onClick: () -> Unit, minHeight: Dp, content: @Composable () -> Unit) =
    Box(Modifier.fillMaxWidth().padding(horizontal = 8.dp).heightIn(min = minHeight)
        .background(if (selected) Rk.colors.active else Color.Transparent, Rk.shapes.control).rkClickable(Rk.shapes.control, onClick = onClick)
        .clearAndSetSemantics { contentDescription = description }.padding(horizontal = 12.dp, vertical = 6.dp), contentAlignment = Alignment.CenterStart) {
        content()
    }
@Composable private fun ChannelRow(row: RoomRow, open: String?, onOpen: (String) -> Unit) {
    val c = Rk.colors; val strong = row.badge.bold && !row.badge.dim
    val selected = row.room.id == open
    RowFrame(selected, rowDescription(row, "#${row.title}"), { onOpen(row.room.id) }, 48.dp) {
        CenteredRow(gap = 10.dp) {
            RkIcon(if (row.private) ChatIcons.Lock else ChatIcons.Hash, null, size = 16.dp, tint = c.text3)
            EllipsizedText(row.title, if (strong) Rk.type.text13.semibold else Rk.type.text13, if (strong) c.text else c.text2, Modifier.weight(1f))
            if (row.room.muted) RkIcon(RukooIcons.BellOff, null, size = 14.dp, tint = c.text3)
            RowBadgeView(row.badge, ring = if (selected) c.active else c.panel)
        }
    }
}
@Composable private fun DmRow(row: RoomRow, members: Map<String, Member>, me: String, dates: MailDates, now: Long, open: String?, onOpen: (String) -> Unit) {
    val c = Rk.colors; val strong = row.badge.bold && !row.badge.dim
    val selected = row.room.id == open; val others = row.room.participants.orEmpty().distinct().filter { it != me }.ifEmpty { listOf(me) }
    RowFrame(selected, rowDescription(row, row.title), { onOpen(row.room.id) }, 56.dp) {
        CenteredRow(gap = 10.dp) {
            DmAvatars(others, members)
            Column(Modifier.weight(1f)) {
                CenteredRow {
                    EllipsizedText(row.title, if (strong) Rk.type.text13.semibold else Rk.type.text13.medium, if (row.badge.dim) c.text2 else c.text,
                        Modifier.weight(1f))
                    row.room.lastAt?.let { at ->
                        Spacer(Modifier.width(8.dp))
                        Text(dates.listTime(at, now), style = Rk.type.text11_5.tabular, color = c.text3, maxLines = 1)
                    }
                }
                val preview = row.preview
                if (preview != null) {
                    val text = when {
                        preview.removed -> stringResource(R.string.chat_log_removed)
                        preview.mine -> stringResource(R.string.chat_list_you, preview.text.orEmpty())
                        preview.author != null -> stringResource(R.string.chat_notify_body, preview.author, preview.text.orEmpty())
                        else -> preview.text.orEmpty()
                    }
                    EllipsizedText(text, Rk.type.text12_5, if (strong) c.text2 else c.text3)
                }
            }
            if (row.room.muted) RkIcon(RukooIcons.BellOff, null, size = 14.dp, tint = c.text3)
            if (row.closed) Tag(stringResource(R.string.chat_sidebar_closed_tag)) else RowBadgeView(row.badge, ring = if (selected) c.active else c.panel)
        }
    }
}
@Composable private fun DmAvatars(others: List<String>, members: Map<String, Member>) {
    if (others.size <= 1) return others.firstOrNull().orEmpty().let { id -> Avatar(members[id]?.name, id, size = 32.dp) }
    val ring = Rk.colors.panel
    Box(Modifier.size(32.dp)) {
        Avatar(members[others[0]]?.name, others[0], size = 22.dp)
        Box(Modifier.align(Alignment.BottomEnd).offset(x = 1.dp, y = 1.dp).background(ring, CircleShape).padding(1.5.dp)) {
            Avatar(members[others[1]]?.name, others[1], size = 21.dp)
        }
    }
}
@Composable private fun RowBadgeView(badge: RowBadge, ring: Color) = when {
    badge.pill != null -> ChatCountPill(if (badge.pill > 99) "99+" else badge.pill.toString())
    badge.dot -> NewsDot(NewsTone.UNREAD, ring = ring)
    else -> Unit
}
@Composable fun WorkspaceDrawerContent(app: AppViewModel, modifier: Modifier = Modifier) {
    Column(modifier.background(Rk.colors.bg).windowInsetsPadding(WindowInsets.systemBars)) {
        WorkspaceList(app, Modifier.weight(1f).verticalScroll(rememberScrollState()), pick = app::selectWorkspace, act = { then -> app.closeDrawer(); then() })
        Hairline(); WorkspaceFooter(app)
    }
}
@Composable fun WorkspaceSheet(app: AppViewModel, onDismiss: () -> Unit) {
    DrawerSheet(onDismiss) { afterHide ->
        WorkspaceList(app, Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()), pick = { id -> afterHide { app.selectWorkspace(id) } },
            act = { then -> afterHide { app.closeDrawer(); then() } })
        Hairline(); WorkspaceFooter(app)
    }
}
@Composable private fun WorkspaceList(app: AppViewModel, modifier: Modifier, pick: (String) -> Unit, act: (() -> Unit) -> Unit) {
    val nav by app.state.collectAsStateWithLifecycle(); val chat by app.chatState.collectAsStateWithLifecycle()
    val viewNow by app.chatView.collectAsStateWithLifecycle(); val view = viewNow?.takeIf { it.ws.id == nav.chat.workspaceId }
    Column(modifier.padding(horizontal = 10.dp, vertical = 10.dp)) {
        AppModeSwitch(app, Modifier.padding(bottom = 12.dp))
        if (chat.workspaces.isNotEmpty()) Text(stringResource(R.string.chat_workspace_menu_heading), style = Rk.type.text11_5.semibold, color = Rk.colors.text3,
            maxLines = 1, modifier = Modifier.padding(start = 10.dp, end = 10.dp, top = 4.dp, bottom = 4.dp))
        for (w in chat.workspaces) WorkspaceRow(w, chat.host, selected = w.id == nav.chat.workspaceId, onClick = { pick(w.id) })
        if (chat.signedIn && chat.available) WorkspaceActions(app, view, act)
    }
}
@Composable private fun WorkspaceActions(app: AppViewModel, view: WorkspaceView?, act: (() -> Unit) -> Unit) {
    val ui = app.chatUi; val chat by app.chatState.collectAsStateWithLifecycle()
    @Composable fun Sheet(label: Int, icon: ImageVector, sheet: ChatSheet) = DrawerAction(stringResource(label), icon) { act { app.openChatSheet(sheet) } }
    Column {
        if (view != null) {
            val ws = view.ws.id
            // While the server asks for an update (426) the workspace is read-only: only Members, whose sheet offers no write then.
            val writable = chat.workspaces.firstOrNull { it.id == ws }?.status != WorkspaceStatus.UPGRADE
            Hairline(Modifier.padding(vertical = 8.dp))
            for (action in SheetRules.workspaceActions(view, writable, agents = chat.agents)) {
                when (action) {
                    WorkspaceAction.RENAME_ME -> DrawerAction(stringResource(R.string.chat_workspace_your_name), RukooIcons.Edit, hint = view.me.name) {
                        act { ui.askRenameMe(ws, view.me.name) }
                    }
                    WorkspaceAction.MEMBERS -> Sheet(R.string.chat_workspace_members, RukooIcons.People, ChatSheet.MEMBERS)
                    WorkspaceAction.INVITE -> Sheet(R.string.chat_workspace_invite, RukooIcons.Plus, ChatSheet.INVITE)
                    WorkspaceAction.AGENTS -> Sheet(R.string.chat_workspace_agents, RukooIcons.Sparkle, ChatSheet.AGENTS)
                    WorkspaceAction.BLOCKED -> Sheet(R.string.chat_block_list, RukooIcons.Ban, ChatSheet.BLOCKED)
                    // The only owner can't leave: the row opens the dialog that says how to. Alone, Delete workspace is the way out.
                    WorkspaceAction.LEAVE -> DrawerAction(stringResource(R.string.chat_workspace_leave), RukooIcons.Back, danger = true,
                        hint = if (SheetRules.ownerFirstHint(view)) stringResource(R.string.chat_leave_only_owner_hint) else null,
                    ) { act { ui.askLeaveWorkspace(ws, view) { app.openChatSheet(ChatSheet.MEMBERS) } } }
                    WorkspaceAction.DELETE -> {
                        val canDelete = SheetRules.canDelete(view)
                        DrawerAction(stringResource(R.string.chat_workspace_delete), RukooIcons.Trash, danger = true, enabled = canDelete,
                            hint = if (canDelete) null else stringResource(R.string.chat_delete_only_you)) { act { ui.askDeleteWorkspace(ws) } }
                    }
                }
            }
        }
        Hairline(Modifier.padding(vertical = 8.dp))
        Sheet(R.string.chat_workspace_join, RukooIcons.Link, ChatSheet.JOIN)
        Sheet(R.string.chat_workspace_make, RukooIcons.Plus, ChatSheet.CREATE_WORKSPACE)
    }
}
@Composable private fun DrawerAction(label: String, icon: ImageVector, danger: Boolean = false, enabled: Boolean = true, hint: String? = null,
    onClick: () -> Unit) {
    val c = Rk.colors
    CenteredRow(Modifier.fillMaxWidth().heightIn(min = 48.dp).alpha(if (enabled) 1f else 0.5f)
        .rkClickable(Rk.shapes.control, enabled = enabled, onClick = onClick).padding(horizontal = 10.dp, vertical = 6.dp), gap = 12.dp) {
        RkIcon(icon, null, size = 18.dp, tint = if (danger) c.danger else c.text2)
        Column(Modifier.weight(1f)) {
            EllipsizedText(label, Rk.type.text13, if (danger) c.danger else c.text)
            if (hint != null) EllipsizedText(hint, Rk.type.text11_5, c.text3, maxLines = 3)
        }
    }
}
@Composable private fun WorkspaceRow(w: WorkspaceSummary, host: String, selected: Boolean, onClick: () -> Unit) {
    val c = Rk.colors
    val badge = ChatBadge.of(w.attention, w.unread); val role = roleName(w.role)
    CenteredRow(Modifier.fillMaxWidth().heightIn(min = 52.dp).background(if (selected) c.active else Color.Transparent, Rk.shapes.control)
        .rkClickable(Rk.shapes.control, onClick = onClick).padding(horizontal = 10.dp, vertical = 6.dp), gap = 10.dp) {
        Box {
            Monogram(w.name, size = 30.dp, hueKey = w.id)
            if (w.status == WorkspaceStatus.QUARANTINED) Box(Modifier.align(Alignment.TopEnd).offset(x = 2.dp, y = (-2).dp).background(c.bg, Rk.shapes.pill)
                .padding(2.dp)) { StatusDot(DotTone.WARN, size = 7.dp) }
        }
        Column(Modifier.weight(1f)) {
            EllipsizedText(w.name, if (selected) Rk.type.text13.semibold else Rk.type.text13, c.text)
            EllipsizedText(stringResource(R.string.chat_workspace_sub, role, host), Rk.type.text11_5, c.text3)
        }
        ChatBadgeView(badge, ring = if (selected) c.active else c.bg)
    }
}
@Composable private fun ChatBadgeView(badge: ChatBadge?, ring: Color) = when {
    badge == null -> Unit
    badge.dot -> NewsDot(NewsTone.UNREAD, ring = ring)
    else -> ChatCountPill(badge.text)
}
private val ROLE_NAMES = mapOf("owner" to R.string.chat_roles_owner, "admin" to R.string.chat_roles_admin, "guest" to R.string.chat_roles_guest)
@Composable internal fun roleName(role: String): String = stringResource(ROLE_NAMES[role] ?: R.string.chat_roles_member)
@Composable private fun WorkspaceFooter(app: AppViewModel) {
    val c = Rk.colors; val nav by app.state.collectAsStateWithLifecycle()
    val chat by app.chatState.collectAsStateWithLifecycle()
    val status = ChatListModel.status(chat, chat.workspaces.firstOrNull { it.id == nav.chat.workspaceId })
    val (text, tone) = when (status) {
        ChatStatus.SIGNED_OUT -> stringResource(R.string.chat_status_signed_out) to DotTone.MUTED
        ChatStatus.CATCHING_UP -> stringResource(R.string.chat_status_catching_up) to DotTone.WARN
        ChatStatus.CONNECTED -> stringResource(R.string.chat_status_connected) to DotTone.OK
        ChatStatus.CONNECTING -> stringResource(R.string.chat_status_connecting) to DotTone.WARN
        ChatStatus.OFFLINE -> stringResource(R.string.chat_status_offline) to DotTone.DANGER
        ChatStatus.IDLE -> chat.host to DotTone.MUTED
    }
    val connectedTo = stringResource(R.string.chat_status_connected_title, chat.host)
    CenteredRow(Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(start = 20.dp, end = 8.dp), gap = 8.dp) {
        StatusDot(tone, pulsing = status == ChatStatus.CATCHING_UP || status == ChatStatus.CONNECTING)
        Column(Modifier.weight(1f).then(if (status == ChatStatus.CONNECTED) Modifier.semantics { contentDescription = connectedTo } else Modifier)) {
            EllipsizedText(text, Rk.type.text12, c.text3)
            if (status != ChatStatus.IDLE && chat.host.isNotEmpty()) EllipsizedText(chat.host, Rk.type.text11, c.text3)
        }
        if (chat.signedIn) RkIconButton(RukooIcons.Sync, stringResource(R.string.mailbox_actions_sync), onClick = { app.chatUi.refresh() })
        RkIconButton(RukooIcons.Settings, stringResource(R.string.mail_drawer_settings), onClick = { app.closeDrawer(); app.openSettings() })
    }
}
@Composable fun ModeSwitch(mode: AppMode, chatBadge: ChatBadge?, onSelect: (AppMode) -> Unit, modifier: Modifier = Modifier) {
    val c = Rk.colors; val track = Rk.shapes.pill
    val label = stringResource(R.string.chat_mode_switch)
    val position by animateFloatAsState(if (mode == AppMode.CHAT) 1f else 0f, Rk.motion.tween(RukooDurations.SEGMENTED, RukooEasing.OutStrong), label = "mode")
    BoxWithConstraints(modifier.fillMaxWidth().heightIn(min = 48.dp).background(c.border.copy(alpha = c.border.alpha * 0.7f), track).padding(2.dp)
        .semantics { contentDescription = label }) {
        val segment: Dp = maxWidth / 2
        // The thumb: raised with the small shadow in light, the active fill in dark (styles.css .seg-thumb).
        Box(Modifier.offset(x = segment * position).width(segment).height(44.dp)
            .then(if (c.isDark) Modifier else Modifier.rkShadow(Rk.elevation.shadowSm, track)).background(if (c.isDark) c.active else c.raised, track))
        Row(Modifier.fillMaxWidth().height(44.dp).selectableGroup()) {
            Segment(text = stringResource(R.string.chat_mode_mail), selected = mode == AppMode.MAIL, onClick = { onSelect(AppMode.MAIL) },
                modifier = Modifier.weight(1f))
            val badgeLabel = when {
                chatBadge == null -> null
                chatBadge.dot -> stringResource(R.string.chat_mode_badge_unread)
                else -> pluralStringResource(R.plurals.chat_mode_badge_count, chatBadge.count, chatBadge.count)
            }
            Segment(text = stringResource(R.string.chat_mode_label), selected = mode == AppMode.CHAT, onClick = { onSelect(AppMode.CHAT) },
                modifier = Modifier.weight(1f), description = badgeLabel) {
                ChatBadgeView(chatBadge, ring = if (mode == AppMode.CHAT) (if (c.isDark) c.active else c.raised) else c.bg)
            }
        }
    }
}
@Composable private fun Segment(text: String, selected: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier, description: String? = null,
    badge: @Composable () -> Unit = {}) = Row(modifier.fillMaxHeight().clip(Rk.shapes.pill).selectable(selected = selected, role = Role.Tab, onClick = onClick)
    .then(if (description != null) Modifier.semantics { contentDescription = description } else Modifier).padding(horizontal = 12.dp),
    horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally), verticalAlignment = Alignment.CenterVertically) {
    // With a description, which already names the segment ("Chat, unread messages"), the label isn't read twice.
    Text(text, style = Rk.type.text12_5.medium, color = if (selected) Rk.colors.text else Rk.colors.text2, maxLines = 1, overflow = TextOverflow.Ellipsis,
        modifier = Modifier.weight(1f, fill = false).then(if (description != null) Modifier.clearAndSetSemantics {} else Modifier))
    badge()
}
@Composable fun ChatCountPill(text: String, modifier: Modifier = Modifier) = Box(modifier.heightIn(min = 18.dp).widthIn(min = 18.dp)
    .background(Rk.colors.accent, CircleShape).padding(horizontal = 5.dp), contentAlignment = Alignment.Center) {
    Text(text, style = Rk.type.text11.semibold.tabular, color = Rk.colors.onCountPill, maxLines = 1)
}
@Composable fun AppModeSwitch(app: AppViewModel, modifier: Modifier = Modifier) {
    val chat by app.chatState.collectAsStateWithLifecycle()
    if (!chat.available) return
    val nav by app.state.collectAsStateWithLifecycle()
    ModeSwitch(mode = nav.mode, chatBadge = ChatBadge.of(chat.attention, chat.unread), onSelect = app::setMode, modifier = modifier)
}
// A fresh collector, composer and scroll state per thread: the last thread's value can't seed the next one's composer (§3.13).
@Composable fun ThreadPane(app: AppViewModel, ws: String, room: String, root: String, modifier: Modifier = Modifier, twoPane: Boolean = app.twoPane,
    at: Long? = null) = key(ws, room, root) { ThreadContent(app, ws, room, root, modifier, twoPane, at) }
internal data class KeyedThread(val ws: String, val room: String, val root: String, val timeline: ThreadTimeline) {
    fun of(ws: String, room: String, root: String): ThreadTimeline? = timeline.takeIf { this.ws == ws && this.room == room && this.root == root }
}
@Composable private fun ThreadContent(app: AppViewModel, ws: String, room: String, root: String, modifier: Modifier, twoPane: Boolean, at: Long?) {
    val c = Rk.colors; val workspaces = app.services.workspaces ?: return
    val viewNow by app.chatView.collectAsStateWithLifecycle(); val chat by app.chatState.collectAsStateWithLifecycle()
    val view = viewNow?.takeIf { it.ws.id == ws }
    val flow = remember(ws, room, root) { workspaces.thread(ws, room, root).map { KeyedThread(ws, room, root, it) }.catch { } }
    val collected by flow.collectAsStateWithLifecycle(initialValue = null); val thread = collected?.of(ws, room, root)
    val scope = rememberCoroutineScope(); var loadingEarlier by remember(ws, room, root) { mutableStateOf(false) }
    // The first message may be older than the cache: page back towards it, at most 10 pages (§3.7 "Threads").
    LaunchedEffect(ws, room, root) { runCatching { workspaces.loadThread(ws, room, root) } }
    val names = rememberChatNames(); val members = remember(view) { view?.members.orEmpty().associateBy { it.id } }
    val me = view?.me?.id; val roomModel = view?.rooms?.firstOrNull { it.id == room }
    val summary = chat.workspaces.firstOrNull { it.id == ws }
    val paused = summary?.status == WorkspaceStatus.QUARANTINED; val upgrade = summary?.status == WorkspaceStatus.UPGRADE
    val roomTitle = roomModel?.let { if (it.kind == RoomKind.DM) names.title(it, members, me) else "#${it.name.orEmpty()}" }.orEmpty()
    val where = when {
        roomModel == null -> null
        roomModel.kind == RoomKind.DM -> stringResource(R.string.chat_thread_in_direct, names.title(roomModel, members, me))
        else -> stringResource(R.string.chat_thread_in_channel, roomModel.name.orEmpty())
    }
    var actionsFor by remember(ws, room, root) { mutableStateOf<ChatTimeline.Message?>(null) }; val context = LocalContext.current
    Column(modifier.background(c.panel)) {
        RkTopBar(title = stringResource(R.string.chat_thread_label), subtitle = where, navigation = if (twoPane) null else {
            { RkIconButton(RukooIcons.Back, stringResource(R.string.chat_thread_back, roomTitle), onClick = { app.back() }) }
        }, actions = { if (twoPane) RkIconButton(RukooIcons.Close, stringResource(R.string.chat_thread_close), onClick = app::closeThread) })
        if (upgrade) UpgradeBanner(chat.host)
        else if (!paused && chat.connection == Connection.OFFLINE) OfflineBanner(chat.host, busy = app.chatUi.isBusy("refresh:$ws")) { app.chatUi.refresh(ws) }
        val t = thread
        if (t == null || roomModel == null || (t.loading && t.root == null && t.replies.isEmpty())) {
            ChatLoading(stringResource(R.string.chat_thread_loading), Modifier.weight(1f).fillMaxWidth())
            return@Column
        }
        val blocked = remember(view) { view?.blocks.orEmpty().mapTo(HashSet()) { it.member } }
        val rows = remember(t, me, blocked) { ChatTimeline.rows(listOfNotNull(t.root) + t.replies, t.pending, me, root = root, blocked = blocked) }
        // Bottom up, like the room: the newest reply is item 0, so the thread opens at its latest replies.
        val items = remember(rows) { rows.asReversed() }; val locale = LocalConfiguration.current.locales[0]
        val today = stringResource(R.string.common_dates_today); val yesterday = stringResource(R.string.common_dates_yesterday)
        val days = remember(locale, today, yesterday) { ChatDays(locale, today, yesterday) }
        val ctx = RowContext(members = members, me = me, names = names, dates = rememberMailDates(), days = days,
            now = remember(rows) { System.currentTimeMillis() }, room = roomModel, workspace = summary?.name.orEmpty(), host = chat.host,
            retentionDays = chat.retention?.contentDays ?: DEFAULT_RETENTION_DAYS, events = emptyList(), onOpenThread = null, onOpenUrl = app::openUrl,
            reasonText = { app.chatUi.reasonText(it, app.chatUi.context(ws)) }, onLongPress = { row ->
                val role = view?.me?.role
                if (MessageRules.hasActions(row, me, roomModel, inThread = true, role, members[row.actor], blocked, writable = !upgrade)) actionsFor = row
            },
            onPending = { row, action -> row.local?.let { local ->
                app.chatUi.pendingAction(ws, room, PendingRow(local, row.root, row.text.orEmpty(), row.mentions), action) { copyText(context, app, it) }
            } }, isBusy = app.chatUi::isBusy, writable = !upgrade)
        val listState = rememberLazyListState()
        // Opened at a reply, the thread first lays out at its newest replies and then moves there: until then nothing in view counts as seen.
        var settled by remember(ws, room, root) { mutableStateOf(at == null) }
        // The replies it shows in view are no longer new on this opening of the room (issue #376). View state only: no reads are reported.
        LaunchedEffect(listState, rows, settled) {
            snapshotFlow {
                val info = listState.layoutInfo
                val items = info.visibleItemsInfo.mapNotNull { i -> (i.key as? String)?.let { ChatTimeline.InView(it, i.offset, i.size) } }
                ChatTimeline.seenInThread(rows, root, items, info.viewportStartOffset, info.viewportEndOffset, settled)
            }.collect { seqs -> app.threadShown(ws, room, root, seqs) }
        }
        LazyColumn(state = listState, reverseLayout = true, modifier = Modifier.weight(1f).fillMaxWidth(),
            contentPadding = PaddingValues(top = 8.dp, bottom = 12.dp)) {
            items(items, key = { it.key }, contentType = { it::class }) { row -> TimelineRowView(row, ctx) }
            if (t.expired) item(key = "expired") {
                val d = ctx.retentionDays
                CenterNote(pluralStringResource(R.plurals.chat_thread_root_expired, d, d), Rk.type.text12_5.lineHeight(1.4f))
            } else if (!t.complete) item(key = "partial") {
                CenteredRow(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp), gap = 8.dp) {
                    Text(stringResource(R.string.chat_thread_partial), style = Rk.type.text12_5, color = c.text3, modifier = Modifier.weight(1f))
                    RkLinkButton(stringResource(R.string.chat_thread_load_earlier), enabled = !loadingEarlier && !t.loading, onClick = {
                        loadingEarlier = true
                        scope.launch {
                            try { workspaces.loadThread(ws, room, root) } catch (e: kotlin.coroutines.cancellation.CancellationException) { throw e }
                            catch (e: Exception) { app.chatUi.showError(e, app.chatUi.context(ws)) } finally { loadingEarlier = false }
                        }
                    })
                }
            }
        }
        val margin = with(LocalDensity.current) { 8.dp.roundToPx() }
        if (at != null) LaunchedEffect(items, at, t.loading) {
            if (t.loading) return@LaunchedEffect
            val target = ChatTimeline.openingTarget(items, at, complete = true)
            if (target != null) {
                try {
                    snapshotFlow { listState.layoutInfo.viewportSize.height }.first { it > 0 }
                    listState.scrollToItem(target)
                    val item = snapshotFlow { listState.layoutInfo.visibleItemsInfo.firstOrNull { it.index == target } }.first { it != null }!!
                    listState.scrollBy(ChatTimeline.openingScroll(item.offset, item.size, listState.layoutInfo.viewportEndOffset, margin))
                } catch (e: kotlin.coroutines.cancellation.CancellationException) {
                    // A drag took the scroll over: the thread has settled where the person put it. A cancelled effect throws again.
                    ensureActive()
                }
            }
            settled = true
            app.threadTargetShown(root)
        } else LaunchedEffect(Unit) { settled = true }
        val bottom = items.firstOrNull(); var lastBottom by remember(ws, room, root) { mutableStateOf(bottom?.key) }
        LaunchedEffect(bottom?.key) {
            if (bottom?.key == lastBottom) return@LaunchedEffect
            lastBottom = bottom?.key
            val own = bottom is ChatTimeline.Message && bottom.pending != null
            if (own || listState.firstVisibleItemIndex <= 1) listState.scrollToItem(0)
        }
        val rootRemoved = t.root != null && (t.root.redacted || t.root.text == null)
        val slot = ComposerSlots.of(roomModel, paused = paused, rootRemoved = rootRemoved, upgrade = upgrade)
        if (slot == ComposerSlot.Composer) ChatComposer(app = app, ws = ws, room = roomModel, root = root, draft = t.draft, members = members, me = me,
            recent = remember(rows, me) {
                rows.filterIsInstance<ChatTimeline.Message>().filter { it.pending == null }.asReversed().map { it.actor }.filter { it != me }.distinct()
            }, placeholder = stringResource(R.string.chat_input_placeholder_thread), pane = ChatPane.THREAD)
        else ComposerBar(app, ws, slot, roomModel, me, summary?.name.orEmpty(), inThread = true)
        actionsFor?.let { row ->
            MessageActionsSheet(app = app, ws = ws, room = roomModel, message = row, me = me, myRole = view?.me?.role, blocked = blocked, inThread = true,
                where = roomTitle, author = members[row.actor], names = names, replyCount = if (row.id == root) t.replies.count { it.isMessage } else 0,
                writable = !upgrade, onDismiss = { actionsFor = null })
        }
    }
}
@Composable internal fun TimelinePill(label: String, icon: ImageVector, modifier: Modifier, tint: Color = Rk.colors.text2, onClick: () -> Unit) {
    val shape = Rk.shapes.pill
    CenteredRow(modifier.rkShadow(Rk.elevation.shadow, shape).background(Rk.colors.raised, shape).rkClickable(shape, onClick = onClick).heightIn(min = 32.dp)
        .padding(horizontal = 12.dp), gap = 6.dp) {
        RkIcon(icon, null, size = 14.dp, tint = tint)
        Text(label, style = Rk.type.text12_5.medium, color = Rk.colors.text, maxLines = 1)
    }
}
@Composable internal fun OlderRow(failed: Boolean, onRetry: () -> Unit) {
    val c = Rk.colors
    Row(Modifier.fillMaxWidth().heightIn(min = 40.dp).padding(horizontal = 16.dp, vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally), verticalAlignment = Alignment.CenterVertically) {
        if (failed) {
            Text(stringResource(R.string.chat_log_older_failed), style = Rk.type.text12_5, color = c.text3)
            RkButton(stringResource(R.string.common_actions_retry), onRetry, kind = RkButtonKind.SECONDARY, size = RkButtonSize.SMALL)
        } else {
            Spinner(size = 14.dp)
            Text(stringResource(R.string.chat_log_loading_older), style = Rk.type.text12_5, color = c.text3)
        }
    }
}
@Composable internal fun TimelineRowView(row: ChatTimeline.Row, ctx: RowContext) = when (row) {
    ChatTimeline.Intro -> IntroRow(ctx)
    ChatTimeline.Floor -> CenterNote(pluralStringResource(R.plurals.chat_log_retention_floor, ctx.retentionDays, ctx.retentionDays))
    ChatTimeline.New -> NewDivider()
    is ChatTimeline.Day -> DayDivider(ctx.days.label(row.date, ctx.now))
    is ChatTimeline.Count -> DayDivider(pluralStringResource(R.plurals.chat_log_replies, row.count, row.count))
    is ChatTimeline.Sys -> CenterNote(sysText(row, ctx))
    is ChatTimeline.Message -> MessageRow(row, ctx)
    is ChatTimeline.Orphan -> OrphanRow(row, ctx)
}
@Composable private fun OrphanRow(row: ChatTimeline.Orphan, ctx: RowContext) =
    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 1.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Box(Modifier.width(32.dp).heightIn(min = 20.dp), contentAlignment = Alignment.Center) {
            RkIcon(if (row.gone) RukooIcons.Info else RukooIcons.Reply, null, size = 16.dp, tint = Rk.colors.text3)
        }
        Column(Modifier.weight(1f)) {
            Text(stringResource(if (row.gone) R.string.chat_log_root_gone else R.string.chat_log_root_earlier),
                style = Rk.type.text13_5.copy(fontStyle = FontStyle.Italic), color = Rk.colors.text2)
            ctx.onOpenThread?.let { open -> ReplySummaryRow(row.replies, ctx) { open(row.root) } }
        }
    }
@Composable private fun CenterNote(text: String, style: TextStyle = Rk.type.text12_5) = Text(text, style = style, color = Rk.colors.text3,
    textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 6.dp))
@Composable private fun DayDivider(label: String) = CenteredRow(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp)) {
    Hairline(Modifier.weight(1f))
    Text(label, style = Rk.type.text11_5.semibold, color = Rk.colors.text3, maxLines = 1, modifier = Modifier.padding(horizontal = 10.dp))
    Hairline(Modifier.weight(1f))
}
@Composable private fun NewDivider() {
    val label = stringResource(R.string.chat_log_new_label)
    CenteredRow(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 4.dp).clearAndSetSemantics { contentDescription = label }) {
        Hairline(Modifier.weight(1f), color = Rk.colors.accent)
        Text(stringResource(R.string.chat_log_new), style = Rk.type.text11_5.semibold, color = Rk.colors.accent, modifier = Modifier.padding(start = 8.dp))
    }
}
@Composable private fun sysText(row: ChatTimeline.Sys, ctx: RowContext): String {
    val actor = ctx.names.display(ctx.members[row.actor]); val member = row.member?.let { ctx.names.display(ctx.members[it]) }.orEmpty()
    return when (row.kind) {
        ChatTimeline.SysKind.CREATED -> stringResource(R.string.chat_sys_created, actor, row.name.orEmpty())
        ChatTimeline.SysKind.RENAMED -> stringResource(R.string.chat_sys_renamed, actor, row.name.orEmpty())
        ChatTimeline.SysKind.ARCHIVED -> stringResource(R.string.chat_sys_archived, actor)
        ChatTimeline.SysKind.JOINED -> stringResource(R.string.chat_sys_joined, actor)
        ChatTimeline.SysKind.ADDED -> stringResource(R.string.chat_sys_added, actor, member)
        ChatTimeline.SysKind.LEFT -> stringResource(R.string.chat_sys_left, actor)
        ChatTimeline.SysKind.REMOVED_BY -> stringResource(R.string.chat_sys_removed_by, actor, member)
        ChatTimeline.SysKind.DM_STARTED -> stringResource(R.string.chat_sys_dm_started, actor)
    }
}
@Composable private fun IntroRow(ctx: RowContext) {
    val c = Rk.colors; val room = ctx.room
    SpacedColumn(6.dp, Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 12.dp)) {
        if (room.kind == RoomKind.DM) {
            val others = room.participants.orEmpty().distinct().filter { it != ctx.me }
            Row(horizontalArrangement = Arrangement.spacedBy((-8).dp)) { for (id in others.take(3)) Avatar(ctx.members[id]?.name, id, size = 40.dp) }
            Text(stringResource(R.string.chat_log_start_direct, ctx.names.dmTitle(room.participants, ctx.members, ctx.me)), style = Rk.type.text16.title,
                color = c.text)
            Text(stringResource(R.string.chat_log_host_note, ctx.host), style = Rk.type.text12_5, color = c.text2)
        } else {
            Box(Modifier.size(40.dp).background(c.field, Rk.shapes.card), contentAlignment = Alignment.Center) {
                RkIcon(if (room.visibility == "private") ChatIcons.Lock else ChatIcons.Hash, null, size = 20.dp, tint = c.text2)
            }
            Text(stringResource(R.string.chat_log_start_channel, room.name.orEmpty()), style = Rk.type.text16.title, color = c.text)
            ctx.events.firstOrNull { it.kind == "channel.created" }?.let { made ->
                Text(stringResource(R.string.chat_log_start_channel_by, ctx.names.display(ctx.members[made.actor]), ctx.days.date(made.at)),
                    style = Rk.type.text12_5, color = c.text2)
            }
            // The host can read every room, private channels included, so their intro names it.
            Text(if (room.visibility == "private") stringResource(R.string.chat_log_start_private, ctx.hostName)
                else stringResource(R.string.chat_log_start_public, ctx.workspace), style = Rk.type.text12_5, color = c.text2)
        }
    }
}
@Composable private fun MessageRow(row: ChatTimeline.Message, ctx: RowContext) {
    val c = Rk.colors
    val author = ctx.members[row.actor]; val name = ctx.names.display(author)
    val accent = c.accent; val longPress = ctx.onLongPress?.takeIf { row.pending == null && row.id != null }
    Row(Modifier.fillMaxWidth().then(if (longPress != null) messageActions(stringResource(R.string.chat_msg_actions)) { longPress(row) } else Modifier)
        .then(if (row.mentionsMe) Modifier.drawBehind { drawLine(accent, Offset(1.dp.toPx(), 0f), Offset(1.dp.toPx(), size.height), 2.dp.toPx()) }
            else Modifier)
        .padding(start = 16.dp, end = 16.dp, top = if (row.head) 8.dp else 1.dp, bottom = 1.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Box(Modifier.width(32.dp)) {
            if (row.head) Avatar(if (author?.state == "deleted") "?" else author?.name, row.actor, size = 32.dp, agent = author?.isAgent == true)
        }
        Column(Modifier.weight(1f)) {
            if (row.head) CenteredRow(gap = 6.dp) {
                EllipsizedText(name, Rk.type.text13.semibold, c.text, Modifier.weight(1f, fill = false))
                memberTag(author)?.let { Tag(it) }
                Text(ctx.dates.time(row.at), style = Rk.type.text12.tabular, color = c.text3, maxLines = 1)
            }
            if (row.removed) CenteredRow(gap = 6.dp) {
                RkIcon(RukooIcons.Trash, null, size = 14.dp, tint = c.text2)
                Text(stringResource(R.string.chat_log_removed), style = Rk.type.text13_5.copy(fontStyle = FontStyle.Italic), color = c.text2)
            } else {
                val text = row.text.orEmpty()
                val annotated = remember(text, row.mentions, row.blocked, ctx.me, c) { messageText(text, row, ctx, c) }
                Text(annotated, style = Rk.type.text13_5.lineHeight(1.5f), color = if (row.pending != null) c.text2 else c.text)
            }
            row.replies?.let { r -> ctx.onOpenThread?.let { open -> ReplySummaryRow(r, ctx) { open(row.id!!) } } }
            row.pending?.let { PendingLine(row, it, ctx) }
        }
    }
}
private fun messageText(text: String, row: ChatTimeline.Message, ctx: RowContext, c: RukooColors): AnnotatedString = buildAnnotatedString {
    for (s in ChatText.segments(text, row.mentions, ctx.me, row.blocked)) {
        val part = text.substring(s.start, s.end)
        when (s.kind) {
            ChatText.Kind.TEXT -> append(part)
            ChatText.Kind.MENTION -> withStyle(SpanStyle(color = c.link, background = c.accentSoft, fontWeight = FontWeight(500))) { append(part) }
            ChatText.Kind.MENTION_ME ->
                withStyle(SpanStyle(color = c.text, background = c.accent.copy(alpha = 0.24f), fontWeight = FontWeight(500))) { append(part) }
            ChatText.Kind.LINK -> {
                val url = s.url ?: part
                val style = TextLinkStyles(SpanStyle(color = c.link, textDecoration = TextDecoration.Underline))
                withLink(LinkAnnotation.Url(url, style) { ctx.onOpenUrl(url) }) { append(part) }
            }
        }
    }
}
@Composable private fun memberTag(member: Member?): String? = when {
    member == null || member.state == "deleted" -> null
    member.state != "active" -> stringResource(R.string.chat_log_former_member)
    member.isAgent -> stringResource(R.string.chat_roles_agent)
    member.role == "guest" -> stringResource(R.string.chat_roles_guest)
    else -> null
}
@Composable private fun ReplySummaryRow(r: ChatTimeline.Replies, ctx: RowContext, onClick: () -> Unit) {
    val c = Rk.colors; val counted = when {
        r.count == 0 -> null
        r.hasNew -> pluralStringResource(R.plurals.chat_log_replies_unread, r.count, r.count)
        else -> pluralStringResource(R.plurals.chat_log_replies, r.count, r.count)
    }
    // Replies of the person's that wait or were refused (issue #376): they show in the thread, with Retry and Discard.
    val unsent = if (r.unsent > 0) pluralStringResource(R.plurals.chat_log_replies_unsent, r.unsent, r.unsent) else null
    val label = listOfNotNull(counted, unsent).joinToString(", ")
    CenteredRow(Modifier.padding(top = 4.dp).rkClickable(Rk.shapes.chip, onClickLabel = stringResource(R.string.chat_thread_label), onClick = onClick)
        .heightIn(min = 32.dp).padding(end = 6.dp).clearAndSetSemantics { contentDescription = label }, gap = 6.dp) {
        Row(horizontalArrangement = Arrangement.spacedBy((-4).dp)) {
            for (a in r.actors) {
                val m = ctx.members[a]; val agent = m?.isAgent == true
                Box(Modifier.background(c.panel, if (agent) AgentAvatarShape else CircleShape).padding(1.dp)) {
                    Avatar(m?.name, a, size = 16.dp, agent = agent)
                }
            }
        }
        if (r.hasNew) Box(Modifier.size(6.dp).background(c.accent, CircleShape))
        // The parts of the line, with a middle dot between them, as on the computer (chat-view.js repliesEl).
        val parts = ArrayList<@Composable () -> Unit>()
        if (r.count > 0) parts += {
            Text(pluralStringResource(R.plurals.chat_log_replies, r.count, r.count), style = Rk.type.text12_5.medium, color = c.link, maxLines = 1)
        }
        if (unsent != null) parts += {
            if (r.failed) RkIcon(RukooIcons.Info, null, size = 12.dp, tint = c.danger)
            Text(unsent, style = if (r.failed) Rk.type.text12_5.medium else Rk.type.text12_5, color = if (r.failed) c.danger else c.text2, maxLines = 1)
        }
        r.lastAt?.let { at ->
            parts += { EllipsizedText(stringResource(R.string.chat_log_last_reply, ctx.dates.listTime(at, ctx.now)), Rk.type.text12, c.text3) }
        }
        parts.forEachIndexed { i, part ->
            if (i > 0) Text("·", style = Rk.type.text12, color = c.text3, maxLines = 1)
            part()
        }
    }
}
@Composable private fun PendingLine(row: ChatTimeline.Message, state: PendingState, ctx: RowContext) {
    val c = Rk.colors; val reason = row.reason
    var slow by remember(state) { mutableStateOf(state != PendingState.SENDING) }
    if (state == PendingState.SENDING) LaunchedEffect(Unit) { delay(SENDING_QUIET_MS); slow = true }
    if (!slow) return
    val locale = LocalConfiguration.current.locales[0]; val text = when (state) {
        PendingState.SENDING -> stringResource(R.string.chat_msg_sending)
        PendingState.QUEUED -> {
            val next = row.nextAt?.takeIf { it > ctx.now }; val waiting = stringResource(R.string.chat_msg_waiting)
            if (next == null) waiting else {
                val time = remember(next, locale) {
                    DateTimeFormatter.ofLocalizedTime(FormatStyle.MEDIUM).withLocale(locale).format(Instant.ofEpochMilli(next).atZone(ZoneId.systemDefault()))
                }
                "$waiting · ${stringResource(R.string.chat_msg_retry_at, time)}"
            }
        }
        PendingState.WAITING -> stringResource(R.string.chat_msg_waiting_turn)
        PendingState.HELD -> stringResource(if (reason == "stale_grant") R.string.chat_msg_stale_grant else R.string.chat_msg_unknown)
        PendingState.FAILED -> stringResource(R.string.chat_msg_failed, ctx.reasonText(reason))
    }
    Row(Modifier.padding(top = 2.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.Top) {
        Box(Modifier.heightIn(min = 18.dp), contentAlignment = Alignment.Center) {
            when (state) {
                PendingState.SENDING -> Spinner(size = 12.dp)
                PendingState.QUEUED, PendingState.WAITING -> RkIcon(RukooIcons.Clock, null, size = 12.dp, tint = c.text3)
                else -> RkIcon(RukooIcons.Info, null, size = 12.dp, tint = c.danger)
            }
        }
        Text(text, style = Rk.type.text12.lineHeight(1.4f), color = if (state == PendingState.HELD || state == PendingState.FAILED) c.danger else c.text2)
    }
    val on = ctx.onPending ?: return; val actions = MessageRules.pendingActions(state, reason, ctx.writable)
    if (actions.isEmpty()) return
    val busy = row.local?.let { ctx.isBusy("pending:$it") } == true
    CenteredRow(Modifier.padding(start = 12.dp), gap = 4.dp) {
        for (action in actions) {
            RkLinkButton(stringResource(PENDING_LABELS.getValue(action)), onClick = { on(row, action) }, style = Rk.type.text12_5.medium, enabled = !busy)
        }
    }
}
private val PENDING_LABELS = mapOf(PendingAction.SEND to R.string.chat_msg_send, PendingAction.SEND_AGAIN to R.string.chat_msg_send_again,
    PendingAction.RETRY to R.string.chat_msg_retry, PendingAction.SEND_WITHOUT_MENTIONS to R.string.chat_msg_send_without_mentions,
    PendingAction.COPY to R.string.chat_msg_copy, PendingAction.DISCARD to R.string.chat_msg_discard)
// The reply line at the bottom of a message row: its 32dp row and the 1dp under it, and 1dp of the space above it.
internal val REPLY_LINE = 34.dp
@Composable internal fun messageActions(label: String, open: () -> Unit): Modifier {
    val source = remember { MutableInteractionSource() }; val haptics = LocalHapticFeedback.current
    val current by rememberUpdatedState(open)
    return Modifier.indication(source, Rk.indication(RectangleShape)).pointerInput(source) {
        detectTapGestures(onPress = { offset ->
            val press = PressInteraction.Press(offset); source.emit(press)
            source.emit(if (tryAwaitRelease()) PressInteraction.Release(press) else PressInteraction.Cancel(press))
        }, onLongPress = { haptics.performHapticFeedback(HapticFeedbackType.LongPress); current() })
    }.semantics(mergeDescendants = true) {
        onLongClick(label) { current(); true }
        customActions = listOf(CustomAccessibilityAction(label) { current(); true })
    }
}
enum class PendingAction { SEND, SEND_AGAIN, RETRY, SEND_WITHOUT_MENTIONS, COPY, DISCARD }
data class PendingRow(val local: String, val root: String?, val text: String, val mentions: List<Mention>)
object MessageRules {
    fun pendingActions(state: PendingState, reason: String?, writable: Boolean = true): List<PendingAction> = when (state) {
        PendingState.HELD -> listOf(if (reason == "stale_grant") PendingAction.SEND else PendingAction.SEND_AGAIN, PendingAction.DISCARD)
        PendingState.FAILED -> when (reason) {
            "quota" -> listOf(PendingAction.RETRY, PendingAction.DISCARD)
            "mentions" -> listOf(PendingAction.SEND_WITHOUT_MENTIONS, PendingAction.DISCARD)
            "conflict", "archived", "root_removed" -> listOf(PendingAction.COPY, PendingAction.DISCARD)
            else -> listOf(PendingAction.DISCARD)
        }
        PendingState.QUEUED, PendingState.SENDING, PendingState.WAITING -> emptyList()
    }.filter { writable || it == PendingAction.COPY || it == PendingAction.DISCARD }
    fun canRemove(message: ChatTimeline.Message, me: String?, room: Room, author: Member? = null): Boolean {
        if (message.removed || message.pending != null || message.id == null || me == null) return false
        if (author != null && author.isAgent && author.id == message.actor && author.agent?.sponsor == me) return true
        return message.actor == me || (room.kind == RoomKind.CHANNEL && room.role == "manager")
    }
    /** Outside a thread, also for a removed message under which a reply of the person's waits or was refused (issue #376). */
    fun canReply(message: ChatTimeline.Message, inThread: Boolean): Boolean = !inThread && message.pending == null && message.id != null &&
        (!message.removed || message.root != null || (message.replies?.count ?: 0) > 0 || (message.replies?.unsent ?: 0) > 0)
    fun canCopy(message: ChatTimeline.Message): Boolean = !message.removed && !message.text.isNullOrEmpty()
    fun canBlock(message: ChatTimeline.Message, me: String?, myRole: String?, author: Member?, blocked: Set<String>): Boolean =
        message.pending == null && message.id != null && me != null && message.actor != me && ChatListModel.isFullMember(myRole) &&
            author != null && author.state == "active" && !author.isAgent && ChatListModel.isFullMember(author.role) && message.actor !in blocked
    fun actions(message: ChatTimeline.Message, me: String?, room: Room, inThread: Boolean, myRole: String?, author: Member?, blocked: Set<String>,
        writable: Boolean = true): List<MessageAction> = buildList {
        if (canReply(message, inThread)) add(MessageAction.REPLY)
        if (canCopy(message)) add(MessageAction.COPY)
        if (writable && canBlock(message, me, myRole, author, blocked)) add(MessageAction.BLOCK)
        if (writable && canRemove(message, me, room, author)) add(MessageAction.REMOVE)
    }
    const val QUOTE_CHARS = 80
    fun firstLine(text: String?, max: Int = QUOTE_CHARS): String? {
        val line = text.orEmpty().lineSequence().map { it.replace(WHITE, " ").trim() }.firstOrNull { it.isNotEmpty() } ?: return null
        if (line.codePointCount(0, line.length) <= max) return line
        return line.substring(0, line.offsetByCodePoints(0, max)).trimEnd() + "…"
    }
    private val WHITE = Regex("\\s+")
    fun hasActions(message: ChatTimeline.Message, me: String?, room: Room, inThread: Boolean, myRole: String?, author: Member?, blocked: Set<String>,
        writable: Boolean = true): Boolean = actions(message, me, room, inThread, myRole, author, blocked, writable).isNotEmpty()
}
enum class MessageAction { REPLY, COPY, BLOCK, REMOVE }
/** Puts [text] on the clipboard, unmarked (android.md: the sensitive flag stays off), and says so. */
internal fun copyText(context: Context, app: AppViewModel, text: String) {
    context.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(ClipData.newPlainText(text.take(40), text))
    app.chatUi.toasts.showToast(app.chatUi.strings.get(R.string.chat_msg_copied))
}
@Composable internal fun MessageActionsSheet(app: AppViewModel, ws: String, room: Room, message: ChatTimeline.Message, me: String?,
    myRole: String?, blocked: Set<String>, inThread: Boolean, where: String, author: Member?, names: ChatNames,
    onDismiss: () -> Unit, replyCount: Int = message.replies?.count ?: 0, writable: Boolean = true,
) {
    val context = LocalContext.current
    app.chatUi.Covering()
    val actions = MessageRules.actions(message, me, room, inThread, myRole, author, blocked, writable)
    val line = if (message.removed) null else MessageRules.firstLine(message.text)
    val title = if (line != null) stringResource(R.string.chat_msg_actions_title, names.display(author), line) else stringResource(R.string.chat_msg_actions)
    RkBottomSheet(onDismissRequest = onDismiss, title = title) {
        val sheet = this
        if (MessageAction.REPLY in actions) SheetRow(stringResource(R.string.chat_msg_reply), icon = ChatIcons.Bubble, onClick = {
            sheet.dismiss(); app.openThread(message.root ?: message.id!!)
        })
        if (MessageAction.COPY in actions) SheetRow(stringResource(R.string.chat_msg_copy), icon = PanelIcons.named("copy"), onClick = {
            sheet.dismiss(); copyText(context, app, message.text.orEmpty())
        })
        if (MessageAction.BLOCK in actions) {
            if (MessageAction.REPLY in actions || MessageAction.COPY in actions) SheetDivider()
            val name = names.display(author)
            SheetRow(stringResource(R.string.chat_head_block, name), icon = RukooIcons.Ban, onClick = {
                sheet.dismiss(); app.chatUi.askBlock(ws, message.actor, name)
            })
        }
        if (MessageAction.REMOVE in actions) {
            if (actions.first() != MessageAction.REMOVE) SheetDivider()
            SheetRow(stringResource(R.string.chat_msg_remove), icon = RukooIcons.Trash, danger = true, onClick = {
                sheet.dismiss()
                val other = if (message.actor == me) null else names.display(author)
                app.chatUi.remove(ws, room.id, message.id!!, where, other, quote = line, replies = replyCount)
            })
        }
    }
}
/** Whom an agent answers, as a row says it (desktop's chat-model.js `agentAnswersText`). */
@Composable internal fun agentAnswersText(settings: AgentSettings?, members: Map<String, Member>): String? {
    if (settings == null) return null
    val names = rememberChatNames()
    val ids = AgentRules.answeredKnown(settings) { it in members } ?: return stringResource(R.string.chat_agents_answers_everyone)
    if (ids.isEmpty()) return stringResource(R.string.chat_agents_answers_sponsor_gone)
    val (shown, more) = AgentRules.named(ids); val display = shown.map { names.display(members[it]) }
    return if (more == 0) stringResource(R.string.chat_agents_answers_only, if (display.size == 1) display[0] else names.list(display))
    else pluralStringResource(R.plurals.chat_agents_answers_more, more, display.joinToString(", "), more)
}
/** The line under an agent, as desktop's chat-model.js `agentNote`; "Made by" is left out for a sponsor the directory doesn't list. */
@Composable internal fun agentNote(settings: AgentSettings?, members: Map<String, Member>): String? {
    if (settings == null) return null
    val names = rememberChatNames()
    val by = settings.sponsor?.let { members[it] }?.let { stringResource(R.string.chat_agents_made_by, names.display(it)) }
    val agents = if (settings.agents) stringResource(R.string.chat_agents_answers_agents) else null
    return listOfNotNull(by, agentAnswersText(settings, members), agents).joinToString(" · ")
}
private const val KEY_FORM = "sheet:agentForm"
private sealed interface AgentStep {
    data object Agents : AgentStep
    data class Form(val agent: Agent?) : AgentStep
    data class Key(val made: MadeAgent) : AgentStep
}
internal class AgentFormState(val agent: Agent?) {
    var name by mutableStateOf(agent?.name.orEmpty())
    var answers by mutableStateOf(agent?.answers?.takeIf { it in AgentRules.ANSWERS } ?: AgentRules.SPONSOR)
    var chosen by mutableStateOf(agent?.members.orEmpty().toSet()); var answersAgents by mutableStateOf(agent?.agents ?: false)
    var query by mutableStateOf(""); var error by mutableStateOf<String?>(null)
    fun picked(choosable: List<Member>): List<String> =
        if (answers == AgentRules.MEMBERS) chosen.filter { id -> choosable.any { it.id == id } } else emptyList()
    fun ready(choosable: List<Member>): Boolean = AgentRules.formReady(name, answers, picked(choosable))
}
@Composable internal fun AgentsSheet(app: AppViewModel, target: String?, twoPane: Boolean, onDismiss: () -> Unit) {
    val ui = app.chatUi; val workspaces = app.services.workspaces ?: return
    val view = selectedView(app) ?: return; val chat by app.chatState.collectAsStateWithLifecycle()
    val ws = view.ws.id; val me = view.me.id
    val compare = rememberCompare(); val members = remember(view) { view.members.associateBy { it.id } }
    // Where Workspace members sent the person, once: the key it holds is handed over a single time.
    val start: AgentStep = remember(target) {
        val opened = AgentRules.opened(target)
        when {
            opened == null -> AgentStep.Agents
            opened.key -> ui.takeAgentKey(ws, opened.agent)?.let { AgentStep.Key(it) } ?: AgentStep.Agents
            else -> members[opened.agent]?.takeIf { it.state == "active" && AgentRules.canManage(it.agent?.sponsor, me, view.me.role) }
                ?.let(AgentRules::agentOf)?.let { AgentStep.Form(it) } ?: AgentStep.Agents
        }
    }
    val fromMembers = start !is AgentStep.Agents; var step by remember { mutableStateOf(start) }
    var list by remember { mutableStateOf<List<Agent>?>(null) }; var listError by remember { mutableStateOf<String?>(null) }
    var reload by remember { mutableIntStateOf(0) }
    var copied by remember { mutableStateOf(false) }; var asking by remember { mutableStateOf(false) }
    LaunchedEffect(ws, reload) {
        recoverUnlessCancelled({ e -> listError = ui.errorText(e, ui.context(ws)) }) {
            list = workspaces.agents(ws).sortedWith { a, b -> compare.compare(a.name, b.name) }; listError = null
        }
    }
    val current = step; val form = remember(current) { (current as? AgentStep.Form)?.let { AgentFormState(it.agent) } }
    val sponsor = form?.agent?.sponsor ?: me
    val choosable = remember(view, sponsor, compare) { AgentRules.choosable(view.members, sponsor, compare) }
    val formBusy = ui.isBusy(KEY_FORM)
    // A key only this sheet can show stays until it was copied, and the sheet stays while one is being made.
    val holdClose: () -> Boolean = {
        val making = ui.isBusy(KEY_FORM) || list.orEmpty().any { ui.isBusy(ui.agentKeyKey(it.id)) }
        val key = step is AgentStep.Key && !copied
        if (!making && key) asking = true
        making || key
    }
    fun showKey(made: MadeAgent) {
        copied = false; step = AgentStep.Key(made)
        reload++
    }
    fun back() { if (fromMembers) app.openChatSheet(ChatSheet.MEMBERS) else step = AgentStep.Agents }
    fun submit(f: AgentFormState) {
        if (!f.ready(choosable)) return
        f.error = null
        val picked = f.picked(choosable); val agent = f.agent
        ui.attempt(KEY_FORM, failed = { e -> f.error = ui.errorText(e, ui.context(ws)) }) {
            if (agent == null) showKey(createAgent(ws, f.name, f.answers, picked, f.answersAgents)) else {
                updateAgent(ws, agent.id, f.name, f.answers, picked, f.answersAgents)
                reload++; back()
            }
        }
    }
    val title = when (current) {
        AgentStep.Agents -> stringResource(R.string.chat_agents_title, view.ws.name)
        is AgentStep.Form -> current.agent?.let { stringResource(R.string.chat_agents_edit_title, it.name) } ?: stringResource(R.string.chat_agents_add_title)
        is AgentStep.Key -> stringResource(R.string.chat_agents_key_title, current.made.agent.name)
    }
    SheetScaffold(twoPane, title, onDismiss, holdClose = holdClose, buttons = { close ->
        when (current) {
            AgentStep.Agents -> {
                // Close waits while a new key is made: the answer is the only place the key shows, and the old key stops then.
                val rotating = list.orEmpty().any { ui.isBusy(ui.agentKeyKey(it.id)) }
                Secondary(stringResource(R.string.common_actions_close), enabled = !rotating) { close() }
                Primary(stringResource(R.string.chat_agents_add), busy = false) { step = AgentStep.Form(null) }
            }
            is AgentStep.Form -> {
                Secondary(stringResource(R.string.common_actions_cancel), enabled = !formBusy) { back() }
                Primary(stringResource(if (current.agent == null) R.string.chat_agents_make else R.string.common_actions_save),
                    busy = formBusy, enabled = form?.ready(choosable) == true) { form?.let(::submit) }
            }
            is AgentStep.Key -> if (copied) Primary(stringResource(R.string.chat_invite_done), busy = false) { back() }
            else Secondary(stringResource(R.string.chat_invite_done)) { asking = true }
        }
    }) { close ->
        when (current) {
            AgentStep.Agents -> AgentList(app, ws, list, listError, members, me, view.me.role,
                onEdit = { step = AgentStep.Form(it) }, onKey = ::showKey, onRemoved = { reload++ })
            is AgentStep.Form -> form?.let { AgentFields(it, members, me, choosable, chat.agentDepth, formBusy) }
            is AgentStep.Key -> KeyFields(ui, current.made, server = chat.server, ws = ws, copied = copied, onCopied = { copied = true })
        }
        if (asking) ConfirmDialog(title = stringResource(R.string.chat_agents_close_title), text = stringResource(R.string.chat_agents_close_body),
            confirmLabel = stringResource(R.string.common_actions_close), dismissLabel = stringResource(R.string.chat_invite_go_back),
            onConfirm = {
                asking = false; copied = true
                close()
            }, onDismiss = { asking = false })
    }
}
@Composable internal fun AgentList(app: AppViewModel, ws: String, agents: List<Agent>?, error: String?, members: Map<String, Member>,
    me: String, myRole: String, onEdit: (Agent) -> Unit, onKey: (MadeAgent) -> Unit, onRemoved: () -> Unit,
) {
    Form { SheetText(stringResource(R.string.chat_agents_intro)) }
    Column {
        when {
            agents == null && error == null -> Box(Modifier.fillMaxWidth().padding(16.dp), contentAlignment = Alignment.Center) { Spinner(size = 16.dp) }
            agents != null && agents.isEmpty() -> Form { Help(stringResource(R.string.chat_agents_none)) }
        }
        error?.let { Form { ErrorLine(it) } }
        for (agent in agents.orEmpty()) AgentRow(app, ws, agent, members, me, myRole, onEdit = { onEdit(agent) }, onKey = onKey, onRemoved = onRemoved)
    }
}
@Composable private fun AgentRow(app: AppViewModel, ws: String, agent: Agent, members: Map<String, Member>, me: String, myRole: String,
    onEdit: () -> Unit, onKey: (MadeAgent) -> Unit, onRemoved: () -> Unit,
) {
    val ui = app.chatUi
    val seen = agent.lastSeen?.let { stringResource(R.string.chat_agents_last_active, dateTime(it)) } ?: stringResource(R.string.chat_agents_never_active)
    val note = listOfNotNull(agentNote(agent.settings, members), seen).joinToString(" · ")
    val member = members[agent.id] ?: Member(agent.id, Member.KIND_AGENT, agent.name, "member", "active", agent = agent.settings)
    val manage = AgentRules.canManage(agent.sponsor, me, myRole) && takesWrites(app, ws); val newKey = AgentRules.canNewKey(agent.sponsor, me)
    PersonRow(agent.id, member, agent.name, note = note, trailing = if (!manage) null else { {
        MemberMenu(stringResource(R.string.chat_members_more, agent.name)) {
            Item(stringResource(R.string.chat_agents_edit), icon = RukooIcons.Edit) { onEdit() }
            // Only its sponsor: a key reads the agent's channels, private ones too.
            if (newKey) Item(stringResource(R.string.chat_agents_new_key), icon = ChatIcons.Key, enabled = !ui.isBusy(ui.agentKeyKey(agent.id))) {
                ui.askNewAgentKey(ws, agent.id, agent.name, onKey)
            }
            MenuSeparator()
            Item(stringResource(R.string.chat_agents_remove), icon = RukooIcons.Trash, danger = true) {
                ui.askRemoveAgent(ws, agent.id, agent.name)?.invokeOnCompletion { onRemoved() }
            }
        }
    } })
}
@Composable internal fun AgentFields(f: AgentFormState, members: Map<String, Member>, me: String, choosable: List<Member>, depth: Int, busy: Boolean) {
    val names = rememberChatNames(); val sponsor = f.agent?.sponsor ?: me
    val sponsorName = names.display(members[sponsor]); val shown = SheetRules.pickerShown(choosable, f.query, null) { names.display(it) }
    Form {
        RkTextField(value = f.name, onValueChange = { f.name = it; f.error = null }, label = stringResource(R.string.chat_agents_name),
            placeholder = stringResource(R.string.chat_agents_name_placeholder), enabled = !busy)
        Text(stringResource(R.string.chat_agents_answers), style = Rk.type.text12_5, color = Rk.colors.text2)
    }
    Column(Modifier.selectableGroup()) {
        RadioRow(stringResource(R.string.chat_agents_answers_everyone_option), selected = f.answers == AgentRules.EVERYONE,
            onClick = { f.answers = AgentRules.EVERYONE }, hint = stringResource(R.string.chat_agents_answers_everyone_help))
        RadioRow(if (sponsor == me) stringResource(R.string.chat_agents_answers_me_option)
            else stringResource(R.string.chat_agents_answers_sponsor_option, sponsorName), selected = f.answers == AgentRules.SPONSOR,
            onClick = { f.answers = AgentRules.SPONSOR }, hint = stringResource(R.string.chat_agents_answers_only_help))
        RadioRow(stringResource(R.string.chat_agents_answers_chosen_option), selected = f.answers == AgentRules.MEMBERS,
            onClick = { f.answers = AgentRules.MEMBERS },
            hint = if (sponsor == me) stringResource(R.string.chat_agents_answers_chosen_help)
            else stringResource(R.string.chat_agents_answers_chosen_sponsor_help, sponsorName))
    }
    if (f.answers == AgentRules.MEMBERS) {
        if (SheetRules.successorSearch(choosable.size)) Form {
            RkSearchField(f.query, { f.query = it }, placeholder = stringResource(R.string.chat_members_search))
        }
        Column {
            when {
                choosable.isEmpty() -> Form { Help(stringResource(R.string.chat_agents_nobody_to_pick)) }
                shown.isEmpty() -> Form { Help(stringResource(R.string.chat_new_none)) }
            }
            val full = f.chosen.size >= AgentRules.MEMBERS_MAX
            for (m in shown) {
                val on = m.id in f.chosen
                CheckRow(names.display(m), checked = on, enabled = !busy && (on || !full),
                    tag = if (m.role == "guest") stringResource(R.string.chat_roles_guest) else null,
                    onChange = { now -> f.chosen = if (now) f.chosen + m.id else f.chosen - m.id }, leading = { Avatar(m.name, m.id, size = 24.dp) })
            }
        }
        if (choosable.isNotEmpty()) {
            val count = f.picked(choosable).size
            Form {
                if (count == 0) Help(stringResource(R.string.chat_agents_chosen_none), warn = true)
                else Help(pluralStringResource(R.plurals.chat_agents_chosen_count, count, count))
            }
        }
    }
    CheckRow(stringResource(R.string.chat_agents_answers_agents_option), checked = f.answersAgents, enabled = !busy,
        note = pluralStringResource(R.plurals.chat_agents_answers_agents_help, depth, depth), onChange = { f.answersAgents = it })
    if (f.agent == null) Form { Help(stringResource(R.string.chat_agents_runs_note)) }
    f.error?.let { Form { ErrorLine(it) } }
}
@Composable internal fun KeyFields(ui: ChatUi, made: MadeAgent, server: String, ws: String, copied: Boolean, onCopied: () -> Unit) {
    val context = LocalContext.current; var backend by remember(made) { mutableStateOf(AgentRules.BACKENDS.first()) }
    val config = remember(made, server, ws, backend) { AgentRules.runnerConfig(server, ws, made.key, backend) }
    val configCopied = stringResource(R.string.chat_agents_config_copied)
    val labels = mapOf(AgentRules.CLAUDE to "Claude Code", AgentRules.CODEX to "Codex", AgentRules.OWN_PROGRAM to stringResource(R.string.chat_agents_use_own))
    Form { Text(stringResource(R.string.chat_agents_use_mine), style = Rk.type.text12, color = Rk.colors.text2) }
    Column(Modifier.selectableGroup()) {
        for (choice in AgentRules.BACKENDS) RadioRow(labels.getValue(choice), selected = backend == choice, onClick = { backend = choice })
    }
    Form {
        if (backend == AgentRules.OWN_PROGRAM) Help(stringResource(R.string.chat_agents_own_help, AgentRules.CONFIG_COMMAND))
        RkTextField(value = config.trimEnd(), onValueChange = {}, label = stringResource(R.string.chat_agents_config), readOnly = true, singleLine = false,
            maxLines = 14, mono = true)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            RkButton(stringResource(R.string.chat_agents_copy_config), {
                copySensitive(context, config)
                onCopied(); ui.toasts.showToast(configCopied)
            }, kind = if (copied) RkButtonKind.SECONDARY else RkButtonKind.PRIMARY, size = RkButtonSize.SMALL, icon = PanelIcons.Copy)
        }
        Help(stringResource(R.string.chat_agents_key_once, made.agent.name))
        Text(stringResource(R.string.chat_agents_run_title), style = Rk.type.text12, color = Rk.colors.text2)
        Help(stringResource(R.string.chat_agents_config_run))
        Text(AgentRules.RUNNER_COMMAND, style = Rk.type.text12.copy(fontFamily = RukooMono, fontFeatureSettings = null), color = Rk.colors.text)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            RkButton(stringResource(R.string.chat_agents_get_runner), { openWebPage(context, AgentRules.RUNNER_URL) }, kind = RkButtonKind.GHOST,
                size = RkButtonSize.SMALL)
        }
    }
}
@Composable internal fun Form(content: @Composable ColumnScope.() -> Unit) =
    Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp), verticalArrangement = Arrangement.spacedBy(12.dp), content = content)
@Composable internal fun SheetText(text: String, modifier: Modifier = Modifier, color: Color = Rk.colors.text2) =
    Text(text, modifier, style = Rk.type.text13.lineHeight(1.5f), color = color)
@Composable internal fun Help(text: String, warn: Boolean = false) = Text(text, style = Rk.type.text12, color = if (warn) Rk.colors.warn else Rk.colors.text2)
@Composable internal fun Primary(label: String, busy: Boolean, enabled: Boolean = true, danger: Boolean = false, onClick: () -> Unit) {
    if (busy) Spinner(size = 14.dp)
    RkButton(label, onClick, kind = if (danger) RkButtonKind.DANGER else RkButtonKind.PRIMARY, enabled = enabled && !busy)
}
@Composable internal fun Secondary(label: String, enabled: Boolean = true, onClick: () -> Unit) =
    RkButton(label, onClick, kind = RkButtonKind.SECONDARY, enabled = enabled)
private val WHERE =
    mapOf("eu" to R.string.settings_rukoo_where_eu, "us" to R.string.settings_rukoo_where_us, "fedramp" to R.string.settings_rukoo_where_fedramp)
@Composable internal fun HostNote(chat: ChatState) {
    val operator = chat.operator?.name ?: chat.host; val where = WHERE[chat.jurisdiction]?.let { stringResource(it) }
    val lines = buildList {
        add(stringResource(R.string.chat_host_line_no_location, operator, chat.host) + if (where != null) " $where." else "")
        chat.retention?.contentDays?.takeIf { it > 0 }?.let { add(pluralStringResource(R.plurals.chat_host_retention, it, it)) }
        add(stringResource(R.string.chat_host_reads))
        // An agent passes on what it reads, to a runtime the host can't see.
        if (chat.agents) add(stringResource(R.string.chat_host_agents))
    }
    NoteBox(lines.joinToString(" "))
}
@Composable private fun RadioDot(selected: Boolean) =
    Box(Modifier.size(18.dp).border(1.5.dp, if (selected) Rk.colors.accent else Rk.colors.borderStrong, CircleShape), contentAlignment = Alignment.Center) {
        if (selected) Box(Modifier.size(8.dp).background(Rk.colors.accent, CircleShape))
    }
@Composable internal fun RadioRow(label: String, selected: Boolean, onClick: () -> Unit, hint: String? = null, icon: ImageVector? = null,
    leading: (@Composable () -> Unit)? = null) {
    val c = Rk.colors
    CenteredRow(Modifier.fillMaxWidth().heightIn(min = 48.dp)
        .selectable(selected, role = Role.RadioButton, interactionSource = null, indication = Rk.indication(Rk.shapes.control), onClick = onClick)
        .padding(horizontal = 20.dp, vertical = 6.dp), gap = 12.dp) {
        RadioDot(selected)
        leading?.invoke()
        if (icon != null) RkIcon(icon, null, size = 16.dp, tint = c.text2)
        Column(Modifier.weight(1f)) {
            EllipsizedText(label, Rk.type.text13, c.text, maxLines = 2)
            if (hint != null) Text(hint, style = Rk.type.text12, color = c.text2)
        }
    }
}
@Composable internal fun CheckRow(label: String, checked: Boolean, onChange: (Boolean) -> Unit, enabled: Boolean = true,
    note: String? = null, tag: String? = null, leading: (@Composable () -> Unit)? = null,
) {
    val c = Rk.colors
    CenteredRow(Modifier.fillMaxWidth().heightIn(min = 48.dp)
        .toggleable(checked, enabled = enabled, role = Role.Checkbox, interactionSource = null, indication = Rk.indication(Rk.shapes.control),
            onValueChange = onChange).alpha(if (enabled) 1f else 0.5f).padding(horizontal = 20.dp, vertical = 6.dp), gap = 12.dp) {
        MailCheckbox(checked)
        leading?.invoke()
        Column(Modifier.weight(1f)) {
            EllipsizedText(label, Rk.type.text13, c.text)
            if (note != null) Text(note, style = Rk.type.text12, color = c.text3)
        }
        if (tag != null) Tag(tag)
    }
}
@Composable internal fun Tag(text: String, accent: Boolean = false) =
    Text(text, style = Rk.type.text11.medium, color = if (accent) Rk.colors.accent else Rk.colors.text2, maxLines = 1,
        modifier = Modifier.background(if (accent) Rk.colors.accentSoft else Rk.colors.chip, Rk.shapes.chip).padding(horizontal = 6.dp, vertical = 1.dp))
@Composable internal fun <T> Segmented(options: List<Pair<T, String>>, selected: T, label: String, onSelect: (T) -> Unit) {
    val c = Rk.colors; val shape = Rk.shapes.pill
    Row(Modifier.fillMaxWidth().heightIn(min = 40.dp).background(c.chip, shape).padding(2.dp).selectableGroup().semantics { contentDescription = label }) {
        for ((value, text) in options) {
            val on = value == selected
            Box(Modifier.weight(1f).heightIn(min = 36.dp).then(if (on && !c.isDark) Modifier.rkShadow(Rk.elevation.shadowSm, shape) else Modifier)
                .background(if (on) (if (c.isDark) c.active else c.raised) else Color.Transparent, shape)
                // In dark the chosen fill sits close to the track, so a ring marks it too.
                .then(if (on && c.isDark) Modifier.border(1.dp, c.borderStrong, shape) else Modifier).clip(shape)
                .selectable(on, role = Role.Tab, onClick = { onSelect(value) }), contentAlignment = Alignment.Center,
            ) { EllipsizedText(text, Rk.type.text12_5.medium, if (on) c.text else c.text3) }
        }
    }
}
@Composable internal fun PersonRow(id: String, member: Member?, label: String, tags: List<String> = emptyList(),
    pill: String? = null, note: String? = null, trailing: (@Composable () -> Unit)? = null,
) {
    val c = Rk.colors
    CenteredRow(Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(start = 20.dp, end = 16.dp, top = 4.dp, bottom = 4.dp), gap = 10.dp) {
        Avatar(if (member?.state == "deleted") "?" else member?.name, id, size = 28.dp, agent = member?.isAgent == true)
        Column(Modifier.weight(1f)) {
            CenteredRow(gap = 6.dp) {
                EllipsizedText(label, Rk.type.text13, c.text, Modifier.weight(1f, fill = false))
                for (t in tags) Tag(t)
                if (pill != null) Tag(pill, accent = true)
            }
            if (note != null) EllipsizedText(note, Rk.type.text12, c.text3, maxLines = 2)
        }
        trailing?.invoke()
    }
}
@Composable internal fun memberTags(member: Member?): List<String> = buildList {
    if (member != null && member.state != "active" && member.state != "deleted") add(stringResource(R.string.chat_log_former_member))
    if (member?.role == "guest" && member.state == "active" && !member.isAgent) add(stringResource(R.string.chat_roles_guest))
    if (member?.isAgent == true && member.state == "active") add(stringResource(R.string.chat_roles_agent))
}
internal fun channelIcon(visibility: String): ImageVector = if (visibility == "private") ChatIcons.Lock else ChatIcons.Hash
@Composable internal fun rememberCompare(): Comparator<String> {
    val locale = LocalConfiguration.current.locales[0]
    return remember(locale) {
        val collator = Collator.getInstance(locale).apply { strength = Collator.PRIMARY }
        Comparator { a, b -> collator.compare(a, b) }
    }
}
@Composable internal fun selectedView(app: AppViewModel): WorkspaceView? {
    val nav by app.state.collectAsStateWithLifecycle(); val view by app.chatView.collectAsStateWithLifecycle()
    return view?.takeIf { it.ws.id == nav.chat.workspaceId }
}
/** Whether workspace [ws] takes writes: not while the server asks for an update (426, contract §3.15). */
@Composable internal fun takesWrites(app: AppViewModel, ws: String): Boolean {
    val chat by app.chatState.collectAsStateWithLifecycle()
    return chat.workspaces.firstOrNull { it.id == ws }?.status != WorkspaceStatus.UPGRADE
}
@Composable internal fun dateTime(ms: Long): String = LocalConfiguration.current.locales[0].let { "${formatDate(ms, it)} ${formatTime(ms, it)}" }
internal fun codeOf(e: Exception): String? = (e as? WorkspaceError)?.code
/** A 410 and a 404 on an invitation mean the same to the person. */
internal fun inviteGone(e: Exception): Boolean {
    val w = e as? WorkspaceError ?: return false
    return w.code == "invite_gone" || (w.code == "not_found" && w.scope != "conversation")
}
