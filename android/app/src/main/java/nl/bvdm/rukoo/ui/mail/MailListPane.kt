package nl.bvdm.rukoo.ui.mail
import nl.bvdm.rukoo.mail.model.QuickFilter as ListFilter
import androidx.compose.animation.*
import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.*
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.*
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.*
import androidx.compose.ui.draw.*
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.Layout
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.*
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.*
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlin.math.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import nl.bvdm.rukoo.R
import nl.bvdm.rukoo.categories.*
import nl.bvdm.rukoo.mail.model.*
import nl.bvdm.rukoo.settings.Density
import nl.bvdm.rukoo.settings.SwipeAction
import nl.bvdm.rukoo.ui.ComposerState
import nl.bvdm.rukoo.ui.agent.AgentEntryButton
import nl.bvdm.rukoo.ui.agent.rememberAgentNews
import nl.bvdm.rukoo.ui.components.*
import nl.bvdm.rukoo.ui.icons.RukooIcons
import nl.bvdm.rukoo.ui.root.AppViewModel
import nl.bvdm.rukoo.ui.root.Pane
import nl.bvdm.rukoo.ui.settings.categoryColor
import nl.bvdm.rukoo.ui.theme.*
import java.text.NumberFormat
import java.time.*
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.Locale
import nl.bvdm.rukoo.mail.MailEngine
import nl.bvdm.rukoo.ui.Mailto
@OptIn(ExperimentalMaterial3Api::class) @Composable fun MailListPane(app: AppViewModel, modifier: Modifier = Modifier) {
    val c = Rk.colors; val mail = app.services.mail
    val nav by app.state.collectAsStateWithLifecycle(); val settings by app.services.settingsSnapshot.collectAsStateWithLifecycle()
    val accounts by mail.accounts.collectAsStateWithLifecycle(); val folders by mail.folders.collectAsStateWithLifecycle()
    val sync by mail.sync.collectAsStateWithLifecycle(); val localDrafts by app.services.drafts.drafts.collectAsStateWithLifecycle()
    val dates = rememberMailDates()
    val query by produceState(nav.activeQuery, nav.activeQuery) { // The query settles for 200ms before it searches.
        if (nav.activeQuery.isNotEmpty() && value.isNotEmpty()) delay(200)
        value = nav.activeQuery
    }
    val searching = nav.searching && query.isNotEmpty()
    val listView = if (searching && nav.searchAll) MailView(ViewKind.EVERYTHING) else nav.view
    val flow = remember(listView, query, settings.sort) { mail.messages(listView, query, settings.sort) }
    val loaded by flow.collectAsStateWithLifecycle(initialValue = null)
    val all = loaded.orEmpty(); val filter = if (nav.searching) ListFilter.ALL else nav.filter
    // Inbox shows the drawer's category while categories are on (app.js categoriesOn); each email's category is worked out off the main thread.
    val categories = app.services.categories; val noCategories = remember { MutableStateFlow(CategoriesState()) }
    val catState by (categories?.state ?: noCategories).collectAsStateWithLifecycle()
    val noVersion = remember { MutableStateFlow(0L) }
    val recordsVersion by (app.services.account?.version ?: noVersion).collectAsStateWithLifecycle()
    val categoriesOn = categories != null && catState.enabled && catState.categories.isNotEmpty()
    val tabsOn = categoriesOn && nav.view.kind == ViewKind.INBOX && !nav.searching
    val lookup by produceState(CategoryLookup.NONE, all, catState, recordsVersion, categoriesOn, accounts) {
        value = if (categoriesOn && categories != null) withContext(Dispatchers.Default) { categories.lookup(accounts, all) } else CategoryLookup.NONE
    }
    val byId = remember(catState) { catState.categories.associateBy { it.id } }
    val tab = nav.category?.takeIf { id -> tabsOn && id in byId }
    val inTab = remember(all, tab, lookup, tabsOn) { ListModel.categoryRows(all, lookup, tab, inbox = tabsOn) }
    // Unread keeps the email opened while unread (nav.keptId) until another opens; then its row leaves (rowMotion).
    val messages = remember(inTab, filter, nav.keptId) { ListModel.applyFilter(inTab, filter, nav.keptId) }
    val byDate = settings.sort == SortOrder.DATE_DESC || settings.sort == SortOrder.DATE_ASC
    val now = remember(all) { System.currentTimeMillis() }
    val rows = remember(messages, byDate, searching, nav.openStacks, nav.openMessageId, nav.checked, dates, now) {
        ListModel.rows(messages, byDate, searching, nav.openStacks, nav.openMessageId, nav.checked) { dates.groupLabel(it, now) }
    }
    val drafts = if (nav.view.kind == ViewKind.DRAFTS && !nav.searching) localDrafts.filter { nav.view.accountId == null || it.accountId == nav.view.accountId }
        else emptyList()
    LaunchedEffect(rows) { app.listShown(ListModel.visibleIds(rows)) }
    val multi = accounts.size > 1 && (nav.view.accountId == null || (searching && nav.searchAll))
    val labels = remember(accounts) { ListModel.accountLabels(accounts) }
    val showFolder = (searching && nav.searchAll) || nav.view.kind == ViewKind.STARRED
    val checked = nav.checked.toSet(); val selecting = checked.isNotEmpty()
    // Unread inbox mail older than the list, which the drawer's Inbox count adds: Inbox names it in its header and under its last row.
    val olderShown = nav.view.kind == ViewKind.INBOX && tab == null && !nav.searching
    val countsFlow = remember(mail, nav.view.accountId, olderShown) {
        if (olderShown) runCatching { mail.counts(nav.view.accountId) }.getOrElse { flowOf(MailCounts()) } else flowOf(MailCounts())
    }
    val counts by countsFlow.collectAsStateWithLifecycle(MailCounts()); val older = if (olderShown) counts.olderUnread else 0
    val olderHint = if (older > 0) pluralStringResource(R.plurals.mailbox_list_older_unread_hint, older, counts.inboxLimit, older) else null
    val listKey = "${listView.kind}|${listView.accountId}|${listView.folder}|$searching" // One scroll position per list.
    val listState = rememberSaveable(listKey, saver = LazyListState.Saver) {
        app.listPosition(listKey)?.let { (index, offset) -> LazyListState(index, offset) } ?: LazyListState()
    }
    DisposableEffect(listKey, listState) { onDispose { app.keepListPosition(listKey, listState.firstVisibleItemIndex,
        listState.firstVisibleItemScrollOffset) } }
    LaunchedEffect(messages, loaded != null, nav.checked) { // Checked emails that left the list leave the selection too.
        if (loaded == null || nav.checked.isEmpty()) return@LaunchedEffect
        val here = messages.mapTo(HashSet()) { it.id }; val keep = nav.checked.filter { it in here }
        if (keep.size != nav.checked.size) app.setChecked(keep)
    }
    Box(modifier.background(c.panel)) {
        Column(Modifier.fillMaxSize()) {
            when {
                selecting -> SelectionBar(app, messages.filter { it.id in checked }, messages)
                nav.searching -> SearchBar(app, nav.query, nav.view, folders)
                else -> ListHeader(app, nav.view, inTab, accounts.map { it.id to it.email }, folders, category = tab?.let(byId::get), older = older)
            }
            if (selecting) Hairline()
            else if (nav.searching) {
                QuickFilterRow(filters = listOf(QuickFilter("all", stringResource(R.string.mailbox_search_all_folders)),
                    QuickFilter("view", stringResource(R.string.mailbox_search_folder_named, viewTitle(nav.view, folders)))),
                    selectedKey = if (nav.searchAll) "all" else "view", onSelect = { app.setSearchAll(it == "all") })
                if (searching && loaded != null) {
                    val scope = if (nav.searchAll) stringResource(R.string.mailbox_search_all_accounts).lowercase(dates.locale) else viewTitle(nav.view,
                        folders)
                    EllipsizedText(pluralStringResource(R.plurals.mailbox_search_summary, all.size, all.size, query, scope), Rk.type.text12, c.text3,
                        Modifier.padding(start = 18.dp, end = 12.dp, top = 6.dp, bottom = 2.dp))
                }
            } else {
                @Composable fun counted(f: ListFilter, label: Int) = QuickFilter(f.name, stringResource(label), ListModel.filterCount(inTab, f))
                QuickFilterRow(filters = listOf(QuickFilter(ListFilter.ALL.name, stringResource(R.string.mailbox_filters_all)),
                    counted(ListFilter.UNREAD, R.string.mailbox_filters_unread), counted(ListFilter.STARRED, R.string.mailbox_filters_starred),
                    counted(ListFilter.ATTACHMENTS, R.string.mailbox_filters_attachments)), selectedKey = nav.filter.name,
                    onSelect = { key -> app.setFilter(ListFilter.valueOf(key)) })
            }
            var pulled by remember { mutableStateOf(false) }
            LaunchedEffect(pulled, sync.syncing) { if (pulled && !sync.syncing) { delay(500); pulled = false } }
            RefreshableList(refreshing = pulled, onRefresh = { pulled = true; app.mailUi.refresh(nav.view.accountId) },
                modifier = Modifier.weight(1f).fillMaxWidth()) {
                when {
                    loaded == null -> Box(Modifier.fillMaxSize())
                    rows.isEmpty() && drafts.isEmpty() -> EmptyList(app, searching, nav.searchAll, filter, sync.syncing, sync.errors,
                        accounts.associate { it.id to it.email }, emptyTab = tab?.let { byId[it]?.name })
                    else -> MessageList(app, rows, drafts, listState, dates, now, settings.density == Density.COMPACT, selecting, checked, nav.openMessageId,
                        multi, labels, showFolder, folders, swipeRight = settings.swipeRight.takeIf { settings.swipeActions && it != SwipeAction.NONE },
                        swipeLeft = settings.swipeLeft.takeIf { settings.swipeActions && it != SwipeAction.NONE },
                        categoryOf = { m -> ListModel.rowCategory(m, lookup, tab, byId) }, footer = olderHint)
                }
            }
        }
        if (!selecting && !nav.searching) {
            val chat by app.chatState.collectAsStateWithLifecycle() // Team chat waiting for the person shows on the folders button (contract §3.10).
            FoldersButton(onClick = app::openDrawer, modifier = Modifier.align(Alignment.BottomStart).padding(16.dp),
                news = chat.available && chat.attention > 0)
            NewMessageButton(expanded = !listState.lastScrolledForward || !listState.canScrollBackward, onClick = { app.newMessage() },
                modifier = Modifier.align(Alignment.BottomEnd).padding(16.dp))
        }
    }
}
@OptIn(ExperimentalFoundationApi::class)
@Composable private fun MessageList(app: AppViewModel, rows: List<ListRow>, drafts: List<ComposerState>, state: LazyListState, dates: MailDates, now: Long,
    compact: Boolean, selecting: Boolean, checked: Set<String>, openId: String?, multi: Boolean, labels: Map<String, String>, showFolder: Boolean,
    folders: Map<String, List<Folder>>, swipeRight: SwipeAction?, swipeLeft: SwipeAction?, categoryOf: (MessageSummary) -> Category?, footer: String? = null) {
    val ui = app.mailUi; val sentTo = stringResource(R.string.mailbox_list_sent_to, "%s")
    val noRecipient = stringResource(R.string.mailbox_message_no_recipient); val unknown = stringResource(R.string.mailbox_message_unknown_sender)
    val folderNames = folders.mapValues { (_, list) -> list.associate { it.path to folderName(it) } }
    val reduced = Rk.motion.reduced
    // The heading stuck at the top doesn't animate, so it neither lags behind a scroll nor slides when a row under it leaves.
    val heads by rememberUpdatedState(ListModel.headIndexes(rows, drafts.size))
    val stuck by remember(state) { derivedStateOf { ListModel.stuckHead(heads, state.firstVisibleItemIndex, state.firstVisibleItemScrollOffset) } }
    val rowsStart = if (drafts.isNotEmpty()) drafts.size + 1 else 0
    LazyColumn(state = state, modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(top = 2.dp, bottom = 88.dp)) { // Room for New message.
        if (drafts.isNotEmpty()) {
            stickyHeader(key = "head:local") { GroupHead(stringResource(R.string.mail_drafts_local), headMotion(reduced, stuck = stuck == 0)) }
            items(drafts, key = { "draft:${it.id}" }) { d ->
                val names = d.to.map { ListModel.person(it) }.filter { it.isNotEmpty() }
                LocalDraftRow(d, if (names.isEmpty()) noRecipient else sentTo.replace("%s", names.joinToString(", ")),
                    if (d.savedAt > 0) dates.listTime(d.savedAt, now) else "", onOpen = { app.openLocalDraft(d.id) }, modifier = rowMotion(reduced))
            }
        }
        rows.forEachIndexed { i, row ->
            when (row) {
                is ListRow.Head -> stickyHeader(key = row.key) { GroupHead(row.label, headMotion(reduced, stuck = stuck == rowsStart + i)) }
                is ListRow.Mail -> item(key = row.key) {
                    val m = row.message
                    MessageRow(m = m, line = ListModel.senderLine(m, { sentTo.replace("%s", it) }, noRecipient, unknown), time = dates.listTime(m.date, now),
                        look = RowLook(compact = compact, selecting = selecting, open = m.id == openId, checked = m.id in checked,
                            accountLabel = if (multi) labels[m.accountId] else null, accountColor = m.accountColor,
                            folderLabel = if (showFolder) folderNames[m.accountId]?.get(m.folder) ?: m.folder else null, category = categoryOf(m)),
                        actions = RowActions(open = { app.interacted(Pane.LIST); app.openMessage(m.id) }, toggleChecked = { app.toggleChecked(m.id) },
                            right = swipeRight?.let { rowSwipe(ui, it, m) }, left = swipeLeft?.let { rowSwipe(ui, it, m) },
                            toggleStack = row.stack?.let { s -> { app.toggleStack(s.key) } }),
                        stack = row.stack, stacked = row.stacked, modifier = rowMotion(reduced))
                }
            }
        }
        if (footer != null) item(key = "footer") {
            Text(footer, style = Rk.type.text12, color = Rk.colors.text3,
                modifier = Modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, top = 16.dp, bottom = 8.dp))
        }
    }
}
// A leaving row fades over 110ms (app.js letGo's first step); a stuck heading has no item animation, which also ends a glide it began.
private fun LazyItemScope.rowMotion(reduced: Boolean): Modifier = if (reduced) Modifier.animateItem(fadeInSpec = null, placementSpec = null, fadeOutSpec = null)
    else Modifier.animateItem(fadeOutSpec = tween(110, easing = RukooEasing.Out))
private fun LazyItemScope.headMotion(reduced: Boolean, stuck: Boolean): Modifier = if (stuck) Modifier else rowMotion(reduced)
private fun rowSwipe(ui: MailUi, action: SwipeAction, m: MessageSummary): RowSwipe? {
    val one = listOf(m)
    if (m.role == FolderRole.DRAFTS && action != SwipeAction.DELETE && action != SwipeAction.STAR) return null
    val run: () -> Unit = when (action) {
        SwipeAction.NONE -> return null; SwipeAction.DELETE -> ({ ui.delete(one) })
        SwipeAction.READ -> ({ ui.setUnread(one, !m.unread) })
        SwipeAction.ARCHIVE -> if (m.role == FolderRole.ARCHIVE) return null else ({ ui.archive(one) })
        SwipeAction.STAR -> ({ ui.setStarred(one, !m.starred) }); SwipeAction.MOVE -> ({ ui.pickFolder(one) })
        SwipeAction.CATEGORY -> if (m.id !in ui.categoriesOf(one)) return null else ({ ui.pickCategory(one) })
    }
    return RowSwipe(action, run)
}
@Composable private fun GroupHead(label: String, modifier: Modifier = Modifier) = Text(label, style = Rk.type.text11_5.semibold, color = Rk.colors.text3,
    maxLines = 1, modifier = modifier.fillMaxWidth().background(Rk.colors.panel).padding(start = 20.dp, end = 12.dp, top = 12.dp, bottom = 4.dp))
@Composable internal fun ListHeader(app: AppViewModel, view: MailView, list: List<MessageSummary>, accounts: List<Pair<String, String>>,
    folders: Map<String, List<Folder>>, category: Category? = null, older: Int = 0) {
    val where = view.accountId?.let { id -> accounts.firstOrNull { it.first == id }?.second } ?: accounts.singleOrNull()?.second
        ?: stringResource(R.string.mailbox_search_all_accounts)
    val counts = view.kind in setOf(ViewKind.INBOX, ViewKind.FOLDER, ViewKind.VIP, ViewKind.JUNK, ViewKind.ARCHIVE, ViewKind.UNREAD)
    val unread = if (counts) list.count { it.unread } else 0
    val sub = when {
        older > 0 && unread > 0 -> stringResource(R.string.mailbox_list_unread_summary_older, unread, older, where)
        older > 0 -> stringResource(R.string.mailbox_list_older_unread_summary, older, where)
        unread > 0 -> stringResource(R.string.mailbox_list_unread_summary, unread, where)
        else -> where
    }
    var menu by remember { mutableStateOf(false) }; var sort by remember { mutableStateOf(false) }
    val settings by app.services.settingsSnapshot.collectAsStateWithLifecycle(); val news = rememberAgentNews(app)
    RkTopBar(title = category?.name ?: viewTitle(view, folders), subtitle = sub, subtitleMaxLines = 2, titleStyle = Rk.type.pageTitle, height = 64.dp,
        hairline = false, tint = category?.let { categoryColor(it.color) }, actions = {
            RkIconButton(RukooIcons.Search, stringResource(R.string.mailbox_search_label), onClick = app::openSearch)
            AgentEntryButton(app, emailId = null)
            Box {
                RkIconButton(RukooIcons.More, stringResource(R.string.common_actions_more_options), onClick = { menu = true })
                RkDropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                    RkMenuItem(stringResource(R.string.mailbox_actions_read_all), icon = RukooIcons.MailOpen,
                        onClick = { menu = false; app.mailUi.markAllRead(view, category?.id) })
                    RkMenuItem(stringResource(R.string.mailbox_actions_sync), icon = RukooIcons.Sync,
                        onClick = { menu = false; app.mailUi.refresh(view.accountId) })
                    RkMenuItem(stringResource(R.string.mailbox_actions_compact), icon = RukooIcons.Ul, checked = settings.density == Density.COMPACT,
                        onClick = { menu = false; app.setDensity(if (settings.density == Density.COMPACT) Density.STANDARD else Density.COMPACT) })
                    RkMenuItem(stringResource(R.string.mailbox_sort_menu), icon = RukooIcons.ChevronUpDown, onClick = { menu = false; sort = true })
                    RkMenuItem(stringResource(R.string.mail_agent_history), icon = RukooIcons.Bell, tag = news.count.takeIf { it > 0 }?.toString(),
                        onClick = { menu = false; app.openChatList() })
                    RkMenuItem(stringResource(R.string.mail_drawer_settings), icon = RukooIcons.Settings, onClick = { menu = false; app.openSettings() })
                }
            }
        })
    if (sort) RkBottomSheet(onDismissRequest = { sort = false }, title = stringResource(R.string.mailbox_sort_title)) {
        for ((order, label) in listOf(SortOrder.DATE_DESC to R.string.mailbox_sort_newest, SortOrder.DATE_ASC to R.string.mailbox_sort_oldest,
            SortOrder.UNREAD to R.string.mailbox_sort_unread, SortOrder.SENDER to R.string.mailbox_sort_sender)) {
            SheetRow(stringResource(label), checked = settings.sort == order, onClick = { app.setSort(order); dismiss() })
        }
    }
}
@Composable internal fun SearchBar(app: AppViewModel, query: String, view: MailView, folders: Map<String, List<Folder>>) {
    val focus = remember { FocusRequester() }
    CenteredRow(Modifier.fillMaxWidth().heightIn(min = 64.dp).background(Rk.colors.panel).padding(start = 4.dp, end = 12.dp)) {
        RkIconButton(RukooIcons.Back, stringResource(R.string.common_actions_back), onClick = app::closeSearch)
        Spacer(Modifier.width(4.dp))
        Box(Modifier.weight(1f)) {
            RkSearchField(value = query, onValueChange = app::setQuery,
                placeholder = stringResource(R.string.mailbox_search_placeholder, viewTitle(view, folders)), focusRequester = focus)
        }
    }
    LaunchedEffect(Unit) { if (query.isEmpty()) runCatching { focus.requestFocus() } }
}
@Composable internal fun SelectionBar(app: AppViewModel, picked: List<MessageSummary>, visible: List<MessageSummary>) {
    val c = Rk.colors; val ui = app.mailUi
    val all = visible.isNotEmpty() && visible.all { m -> picked.any { it.id == m.id } }
    val anyUnread = picked.any { it.unread }; var more by remember { mutableStateOf(false) }
    CenteredRow(Modifier.fillMaxWidth().heightIn(min = 64.dp).background(c.accentSoft).padding(start = 8.dp, end = 4.dp)) {
        Box(Modifier.heightIn(min = 48.dp).width(48.dp)
            .rkClickable(Rk.shapes.control, onClickLabel = stringResource(if (all) R.string.mailbox_selection_none else R.string.mailbox_selection_all)) {
                if (all) app.clearChecked() else app.setChecked(visible.map { it.id })
            }, contentAlignment = Alignment.Center) { MailCheckbox(all, partial = !all) }
        Text(stringResource(R.string.mailbox_selection_count, picked.size), style = Rk.type.text14.semibold, color = c.text, maxLines = 1,
            modifier = Modifier.weight(1f).padding(start = 4.dp))
        RkIconButton(if (anyUnread) RukooIcons.MailOpen else RukooIcons.MarkUnread,
            stringResource(if (anyUnread) R.string.mailbox_actions_read else R.string.mailbox_actions_unread), onClick = { ui.setUnread(picked, !anyUnread) })
        RkIconButton(RukooIcons.Trash, stringResource(R.string.common_actions_delete), onClick = { ui.delete(picked) })
        RkIconButton(RukooIcons.More, stringResource(R.string.reader_actions_more), onClick = { more = true })
        RkIconButton(RukooIcons.Close, stringResource(R.string.mailbox_selection_clear), onClick = app::clearChecked)
    }
    if (!more) return
    val canArchive = picked.any { app.services.mail.archiveFolder(it.accountId) != null && it.role != FolderRole.ARCHIVE && it.role != FolderRole.ALL }
    val starred = picked.isNotEmpty() && picked.all { it.starred }
    val inCategories = remember(picked) { ui.categoriesOf(picked).isNotEmpty() } // Desktop shows Move to category when one has a category.
    RkBottomSheet(onDismissRequest = { more = false }, title = pluralStringResource(R.plurals.mailbox_selection_summary, picked.size, picked.size)) {
        SheetRow(stringResource(if (starred) R.string.mailbox_actions_unstar else R.string.mailbox_actions_add_star),
            icon = if (starred) RukooIcons.StarFilled else RukooIcons.Star, onClick = { ui.setStarred(picked, !starred); dismiss() })
        SheetRow(stringResource(R.string.mail_agent_add_to_chat), icon = RukooIcons.Sparkle, onClick = { dismiss(); app.addToChat(picked.map { it.id }) })
        SheetRow(stringResource(R.string.mailbox_actions_move_menu), icon = RukooIcons.Move, onClick = { dismiss(); ui.pickFolder(picked) })
        if (inCategories) SheetRow(stringResource(R.string.mailbox_categories_move), icon = RukooIcons.Inbox, onClick = { dismiss(); ui.pickCategory(picked) })
        if (canArchive) SheetRow(stringResource(R.string.common_actions_archive), icon = RukooIcons.Archive, onClick = { dismiss(); ui.archive(picked) })
        SheetRow(pluralStringResource(R.plurals.mailbox_delete_count_action, picked.size, picked.size), icon = RukooIcons.Trash, danger = true,
            onClick = { dismiss(); ui.delete(picked) })
    }
}
@Composable internal fun EmptyList(app: AppViewModel, searching: Boolean, searchAll: Boolean, filter: ListFilter, syncing: Boolean,
    errors: Map<String, String>, emails: Map<String, String>, emptyTab: String? = null) {
    LazyColumn(Modifier.fillMaxSize()) {
        item {
            Column(Modifier.fillMaxWidth().padding(top = 22.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                when {
                    searching -> {
                        EmptyPlaceholder(stringResource(R.string.mailbox_empty_search),
                            hint = stringResource(if (searchAll) R.string.mailbox_empty_search_other else R.string.mailbox_empty_search_all),
                            icon = RukooIcons.Search)
                        if (!searchAll) RkButton(stringResource(R.string.mailbox_empty_search_all_action), { app.setSearchAll(true) },
                            kind = RkButtonKind.SECONDARY, size = RkButtonSize.SMALL)
                    }
                    filter == ListFilter.ALL && emptyTab != null -> EmptyPlaceholder(stringResource(R.string.mailbox_categories_empty, emptyTab))
                    filter != ListFilter.ALL -> EmptyPlaceholder(stringResource(R.string.mailbox_empty_filter),
                        actionLabel = stringResource(R.string.mailbox_empty_show_all), onAction = { app.setFilter(ListFilter.ALL) })
                    syncing -> EmptyPlaceholder(stringResource(R.string.mailbox_empty_syncing))
                    else -> EmptyPlaceholder(stringResource(R.string.mailbox_empty_folder))
                }
                if (!syncing) errors.entries.firstOrNull()?.let { (id, message) ->
                    Text("${emails[id] ?: id}: $message", style = Rk.type.text13, color = Rk.colors.danger,
                        modifier = Modifier.padding(horizontal = 24.dp, vertical = 8.dp))
                }
            }
        }
    }
}
@Composable internal fun FoldersButton(onClick: () -> Unit, modifier: Modifier = Modifier, news: Boolean = false) =
    CornerButton(onClick = onClick, modifier = modifier, news = news) {
    RkIcon(RukooIcons.Menu, stringResource(R.string.mailbox_layout_folders), size = 20.dp, tint = Rk.colors.text2)
}
@Composable internal fun CornerButton(onClick: () -> Unit, modifier: Modifier = Modifier, news: Boolean = false, newsTone: NewsTone = NewsTone.UNREAD,
    content: @Composable () -> Unit) {
    val c = Rk.colors; val shape = Rk.shapes.panel
    val source = remember { MutableInteractionSource() }
    Box(modifier) {
        Box(Modifier.pressScale(source, 0.96f).rkShadow(Rk.elevation.raised, shape).background(c.raised, shape)
            .rkClickable(shape, interactionSource = source, onClick = onClick).size(48.dp), contentAlignment = Alignment.Center) { content() }
        if (news) NewsDot(newsTone, ring = c.raised, modifier = Modifier.align(Alignment.TopEnd).offset(x = 2.dp, y = (-2).dp))
    }
}
@Composable internal fun NewMessageButton(expanded: Boolean, onClick: () -> Unit, modifier: Modifier = Modifier,
    label: String = stringResource(R.string.composer_titles_new)) {
    val c = Rk.colors; val shape = Rk.shapes.panel
    val source = remember { MutableInteractionSource() }
    CenteredRow(modifier.pressScale(source, 0.96f).rkShadow(Rk.elevation.raised, shape).background(c.raised, shape)
        .rkClickable(shape, interactionSource = source, onClick = onClick).heightIn(min = 48.dp).padding(horizontal = 14.dp)) {
        RkIcon(RukooIcons.Compose, label.takeIf { !expanded }, size = 20.dp, tint = c.accent)
        AnimatedVisibility(expanded, enter = fadeIn() + expandHorizontally(), exit = fadeOut() + shrinkHorizontally()) {
            Row {
                Spacer(Modifier.width(10.dp)); Text(label, style = Rk.type.text13.semibold, color = c.text, maxLines = 1)
                Spacer(Modifier.width(2.dp))
            }
        }
    }
}
data class RowLook(val compact: Boolean, val selecting: Boolean, val open: Boolean, val checked: Boolean, val accountLabel: String? = null,
    val accountColor: String? = null, val folderLabel: String? = null, val category: Category? = null)
class RowSwipe(val action: SwipeAction, val run: () -> Unit) { val flies: Boolean get() = action == SwipeAction.ARCHIVE || action == SwipeAction.DELETE }
class RowActions(val open: () -> Unit, val toggleChecked: () -> Unit, val right: RowSwipe?, val left: RowSwipe?, val toggleStack: (() -> Unit)? = null)
private val SwipeTrigger = 110.dp // Desktop's SWIPE_TRIGGER (app.js:1291).
private val SwipeSpec = tween<Float>(200, easing = RukooEasing.App) // Springs back or flies out with the app curve (app.js:1336-1340).
@Composable fun MessageRow(m: MessageSummary, line: String, time: String, look: RowLook, actions: RowActions, modifier: Modifier = Modifier,
    stack: StackInfo? = null, stacked: Boolean = false) {
    val c = Rk.colors; val density = LocalDensity.current
    val trigger = with(density) { SwipeTrigger.toPx() }; var dx by remember(m.id) { mutableFloatStateOf(0f) }
    val scope = rememberCoroutineScope(); val swipe = (actions.right != null || actions.left != null) && !look.selecting
    val shape = RoundedCornerShape(8.dp)
    suspend fun glide(to: Float) = animate(dx, to, animationSpec = SwipeSpec) { v, _ -> dx = v }
    fun gutter(x: Dp) = Modifier.offset { IntOffset((dx + with(density) { x.toPx() }).roundToInt(), 0) }
    var flown by remember(m.id) { mutableStateOf(false) } // Flew out but still here (the delete was cancelled or failed): it comes back.
    LaunchedEffect(m.id, flown) {
        if (!flown) return@LaunchedEffect
        delay(1500); glide(0f)
        flown = false
    }
    BoxWithConstraints(modifier.fillMaxWidth().padding(horizontal = 6.dp)) {
        val width = with(density) { maxWidth.toPx() }
        Column {
            Box(Modifier.fillMaxWidth().clip(shape)) {
                val shown = if (dx > 0) actions.right else if (dx < 0) actions.left else null
                if (shown != null) SwipeBackground(right = dx > 0, action = shown.action, m = m, alpha = min(1f, abs(dx) / trigger),
                    modifier = Modifier.matchParentSize())
                val fill = when { look.checked -> c.accentSoft; look.open -> c.sel; else -> c.panel }
                Row(Modifier.offset { IntOffset(dx.roundToInt(), 0) }.fillMaxWidth().heightIn(min = if (look.compact) 52.dp else 76.dp).background(fill, shape)
                    .draggable(orientation = Orientation.Horizontal, enabled = swipe, state = rememberDraggableState { delta ->
                        val next = dx + delta // Only the directions that do something move the row.
                        dx = if ((next > 0 && actions.right == null) || (next < 0 && actions.left == null)) 0f else next
                    }, onDragStopped = {
                        scope.launch {
                            val done = when { dx >= trigger -> actions.right; dx <= -trigger -> actions.left; else -> null }
                            when {
                                done == null -> glide(0f)
                                done.flies -> {
                                    glide((if (dx > 0) 1 else -1) * width * 1.1f); delay(160)
                                    done.run(); flown = true
                                }
                                else -> { done.run(); glide(0f) }
                            }
                        }
                    })
                    .rkClickable(shape, onLongClick = actions.toggleChecked, onClick = if (look.selecting) actions.toggleChecked else actions.open)
                    .padding(start = if (stacked) 50.dp else if (look.compact) 18.dp else 20.dp, end = 12.dp, top = if (look.compact) 7.dp else 10.dp,
                        bottom = if (look.compact) 7.dp else 10.dp),
                    horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = if (look.compact) Alignment.CenterVertically else Alignment.Top) {
                    Lead(m, look, stacked, actions, ring = fill); Body(m, line, time, look, stack, stacked, actions)
                }
                if (m.unread) Box(gutter(if (stacked) 36.dp else 7.dp)
                    .then(if (look.compact) Modifier.align(Alignment.CenterStart) else Modifier.padding(top = 26.dp))
                    .size(7.dp).background(c.accent, CircleShape)) // The unread dot in its own gutter (styles.css:1285).
                // A stack's other emails have no picture: with several accounts, the account dot stands alone in the gutter.
                look.accountLabel?.takeIf { stacked && !look.selecting }?.let { label ->
                    AccountDot(label, look.accountColor, fill,
                        gutter(18.dp).then(if (look.compact) Modifier.align(Alignment.CenterStart) else Modifier.padding(top = 12.dp)))
                }
            }
            if (stack != null && !stack.open) PaperEdge()
        }
    }
}
@Composable private fun Lead(m: MessageSummary, look: RowLook, stacked: Boolean, actions: RowActions, ring: Color) {
    if (stacked) return
    val selectLabel = stringResource(R.string.mailbox_message_select); val account = look.accountLabel?.takeIf { !look.selecting }
    if (look.compact) {
        when { // Compact rows have no picture (desktop's 18px lead without its avatar): the dot stands alone.
            look.selecting -> MailCheckbox(look.checked, Modifier.rkClickable(RoundedCornerShape(5.dp), onClick = actions.toggleChecked),
                description = selectLabel)
            account != null -> Box(Modifier.size(18.dp), contentAlignment = Alignment.Center) { AccountDot(account, look.accountColor, ring) }
        }
        return
    }
    Box(Modifier.size(AvatarSize.Large)) { // Not clipped itself, so the account dot can sit over the picture's edge.
        Box(Modifier.matchParentSize().rkClickable(CircleShape, onClickLabel = selectLabel, onClick = actions.toggleChecked),
            contentAlignment = Alignment.Center) {
            if (look.selecting) MailCheckbox(look.checked, description = selectLabel)
            else ListModel.avatarOf(m).let { Avatar(it.name, it.address, size = AvatarSize.Large) }
        }
        // 2dp past the picture's corner, as desktop's right: -2px; bottom: -2px, plus the 2dp ring.
        if (account != null) AccountDot(account, look.accountColor, ring, Modifier.align(Alignment.BottomEnd).offset(4.dp, 4.dp))
    }
}
@Composable private fun AccountDot(label: String, color: String?, ring: Color, modifier: Modifier = Modifier) {
    val description = stringResource(R.string.mailbox_message_account, label)
    Box(modifier.size(15.dp).background(ring, CircleShape).padding(2.dp).background(AccountColors.parse(color), CircleShape)
        .semantics { contentDescription = description })
}
@Composable private fun RowScope.Body(m: MessageSummary, line: String, time: String, look: RowLook, stack: StackInfo?, stacked: Boolean, actions: RowActions) {
    val c = Rk.colors; val unread = m.unread
    Column(Modifier.weight(1f)) {
        CenteredRow {
            if (m.role == FolderRole.DRAFTS) DraftTag()
            val senderStyle = when {
                stacked -> if (unread) Rk.type.text13.semibold else Rk.type.text13.medium; unread -> Rk.type.text13.bold; else -> Rk.type.text13.medium
            }
            CenteredRow(Modifier.weight(1f)) { // The sender takes what it needs and the stack button follows it; the meta keeps to the right.
                EllipsizedText(line, senderStyle, if (stacked) (if (unread) c.text2 else c.text3) else c.text, Modifier.weight(1f, fill = false))
                if (stack != null && !(stack.open && stack.forced)) { Spacer(Modifier.width(6.dp)); StackButton(stack, line, actions.toggleStack) }
            }
            Spacer(Modifier.width(8.dp))
            CenteredRow(gap = 5.dp) {
                if (m.answered) RkIcon(RukooIcons.Replied, stringResource(R.string.mailbox_message_replied), size = 13.dp, tint = c.text3)
                if (m.hasAttachments) RkIcon(RukooIcons.Clip, stringResource(R.string.mailbox_message_attachment), size = 13.dp, tint = c.text3)
                Text(time, style = Rk.type.meta, color = c.text3, maxLines = 1)
            }
        }
        SubjectLine(m, look)
        if (!look.compact) EllipsizedText(ListModel.cleanPreview(m.preview), Rk.type.text12_5, c.text3, Modifier.padding(top = 1.dp))
    }
}
@Composable private fun DraftTag() {
    Text(stringResource(R.string.composer_titles_draft), style = Rk.type.text13.semibold, color = Rk.colors.danger, maxLines = 1)
    Spacer(Modifier.width(6.dp))
}
@Composable private fun SubjectLine(m: MessageSummary, look: RowLook) {
    val c = Rk.colors; val unread = m.unread
    val pills = buildList<@Composable () -> Unit> {
        if (m.vip) add { Pill(stringResource(R.string.mailbox_message_vip), background = c.accentSoft, color = c.accent, strong = true) }
        look.folderLabel?.let { add { Pill(it) } }
        look.category?.let { cat ->
            add {
                val color = categoryColor(cat.color) // The wash is lighter on dark, so the name keeps 4.5:1 (styles.css --cat-tint).
                Pill(cat.name, background = mix(c.chip, color, if (c.isDark) 0.11f else 0.16f), dot = color)
            }
        }
    }
    Layout(contents = listOf({
        EllipsizedText(m.subject.ifBlank { stringResource(R.string.mailbox_message_no_subject) }, if (unread) Rk.type.text13.semibold else Rk.type.text13,
            if (unread) c.text else c.text2)
    }, { pills.forEach { it() } },
        { if (m.starred) RkIcon(RukooIcons.StarFilled, stringResource(R.string.mailbox_filters_starred), Modifier.padding(start = 2.dp), size = 15.dp,
            tint = c.star) },
    )) { (subjectPart, pillParts, starPart), constraints ->
        val line = constraints.maxWidth; val gap = 4.dp.roundToPx()
        val star = starPart.firstOrNull()?.measure(Constraints()); val flags = pillParts.size + (if (star != null) 1 else 0)
        val gaps = gap * (flags - 1).coerceAtLeast(0)
        val room = if (constraints.hasBoundedWidth) (line * 0.6f).toInt() - gaps - (star?.width ?: 0) else Constraints.Infinity
        val widths = ListModel.pillWidths(pillParts.map { it.maxIntrinsicWidth(constraints.maxHeight) }, room.coerceAtLeast(0))
        val placed = pillParts.mapIndexed { i, p -> p.measure(Constraints(maxWidth = widths[i])) }
        val flagsWidth = placed.sumOf { it.width } + (star?.width ?: 0) + gaps
        val subject = subjectPart.first().measure(Constraints.fixedWidth((line - flagsWidth - if (flags > 0) 6.dp.roundToPx() else 0).coerceAtLeast(0)))
        val height = maxOf(subject.height, placed.maxOfOrNull { it.height } ?: 0, star?.height ?: 0)
        layout(line, height) {
            subject.placeRelative(0, (height - subject.height) / 2); var x = line - flagsWidth
            for (p in placed) { p.placeRelative(x, (height - p.height) / 2); x += p.width + gap }
            star?.placeRelative(x, (height - star.height) / 2)
        }
    }
}
private fun mix(base: Color, over: Color, amount: Float): Color = Color(red = base.red + (over.red - base.red) * amount,
    green = base.green + (over.green - base.green) * amount, blue = base.blue + (over.blue - base.blue) * amount,
    alpha = base.alpha + (over.alpha - base.alpha) * amount)
@Composable private fun Pill(text: String, background: Color = Rk.colors.chip, color: Color = Rk.colors.text2, strong: Boolean = false, dot: Color? = null) {
    CenteredRow(Modifier.background(background, RoundedCornerShape(5.dp)).padding(horizontal = 6.dp, vertical = 1.dp).widthIn(max = 110.dp), gap = 4.dp) {
        if (dot != null) Box(Modifier.size(6.dp).background(dot, CircleShape))
        EllipsizedText(text, if (strong) Rk.type.text11.weight(650) else Rk.type.text11.medium, color)
    }
}
@Composable private fun StackButton(stack: StackInfo, sender: String, onClick: (() -> Unit)?) {
    val c = Rk.colors; val shape = RoundedCornerShape(9.dp)
    val label = if (stack.open) stringResource(R.string.mailbox_message_collapse) else pluralStringResource(R.plurals.mailbox_message_stack,
        stack.count - 1, stack.count - 1, sender)
    Box(Modifier.heightIn(min = 20.dp).widthIn(min = 28.dp).background(if (stack.unread && !stack.open) c.accentSoft else c.chip, shape)
        .rkClickable(shape, onClick = { onClick?.invoke() }).semantics { contentDescription = label }
        .padding(start = if (stack.open) 6.dp else 5.dp, end = 6.dp), contentAlignment = Alignment.Center) {
        if (stack.open) RkIcon(RukooIcons.Up, null, size = 13.dp, tint = c.text2) else {
            val tint = if (stack.unread) c.accent else c.text2
            CenteredRow(gap = 3.dp) {
                RkIcon(RukooIcons.Stack, null, size = 13.dp, tint = tint)
                Text("+${stack.count - 1}", style = Rk.type.text11.weight(650).tabular, color = tint, maxLines = 1)
            }
        }
    }
}
@Composable private fun PaperEdge() {
    val line = Rk.colors.border
    Box(Modifier.fillMaxWidth().offset(y = (-1).dp).padding(horizontal = 22.dp).height(4.dp).drawBehind {
        val s = 1.dp.toPx(); val r = 6.dp.toPx()
        val h = size.height; val w = size.width
        drawPath(Path().apply {
            moveTo(s / 2, 0f); lineTo(s / 2, h - r)
            quadraticTo(s / 2, h - s / 2, r, h - s / 2); lineTo(w - r, h - s / 2)
            quadraticTo(w - s / 2, h - s / 2, w - s / 2, h - r); lineTo(w - s / 2, 0f)
        }, line, style = Stroke(s))
    })
}
@Composable private fun SwipeBackground(right: Boolean, action: SwipeAction, m: MessageSummary, alpha: Float, modifier: Modifier) {
    val c = Rk.colors
    val (color, icon, label) = when (action) {
        SwipeAction.READ -> Triple(c.swipeRead, if (m.unread) RukooIcons.MailOpen else RukooIcons.MarkUnread,
            if (m.unread) R.string.mailbox_message_read else R.string.mailbox_filters_unread)
        SwipeAction.ARCHIVE -> Triple(c.swipeArchive, RukooIcons.Archive, R.string.common_actions_archive)
        SwipeAction.DELETE -> Triple(c.swipeDelete, RukooIcons.Trash, R.string.common_actions_delete)
        SwipeAction.STAR -> Triple(c.swipeStar, if (m.starred) RukooIcons.StarFilled else RukooIcons.Star,
            if (m.starred) R.string.mailbox_actions_unstar else R.string.mailbox_actions_star)
        SwipeAction.MOVE -> Triple(c.swipeMove, RukooIcons.Move, R.string.common_actions_move)
        SwipeAction.CATEGORY, SwipeAction.NONE -> Triple(c.swipeCategory, RukooIcons.Inbox, R.string.mailbox_categories_move)
    }
    Row(modifier.alpha(alpha).background(color).padding(horizontal = 22.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp, if (right) Alignment.Start else Alignment.End), verticalAlignment = Alignment.CenterVertically) {
        if (right) RkIcon(icon, null, size = 20.dp, tint = Color.White)
        Text(stringResource(label), style = Rk.type.text13.semibold, color = Color.White)
        if (!right) RkIcon(icon, null, size = 20.dp, tint = Color.White)
    }
}
@Composable fun LocalDraftRow(draft: ComposerState, line: String, time: String, onOpen: () -> Unit, modifier: Modifier = Modifier) {
    val c = Rk.colors; val shape = RoundedCornerShape(8.dp)
    Row(modifier.fillMaxWidth().padding(horizontal = 6.dp).heightIn(min = 76.dp).background(c.panel, shape).rkClickable(shape, onClick = onOpen)
        .padding(start = 20.dp, end = 12.dp, top = 10.dp, bottom = 10.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        val who = draft.to.firstOrNull(); Avatar(who?.name, who?.address, size = AvatarSize.Large)
        Column(Modifier.weight(1f)) {
            CenteredRow {
                DraftTag(); EllipsizedText(line, Rk.type.text13.medium, c.text, Modifier.weight(1f))
                Text(time, style = Rk.type.meta, color = c.text3, maxLines = 1)
            }
            EllipsizedText(draft.subject.ifBlank { stringResource(R.string.mailbox_message_no_subject) }, Rk.type.text13, c.text2)
            EllipsizedText(draft.body.replace(Regex("\\s+"), " ").trim(), Rk.type.text12_5, c.text3, Modifier.padding(top = 1.dp))
        }
    }
}
typealias UiStrings = nl.bvdm.rukoo.core.AppStrings
enum class DialogChoice { CONFIRM, CANCEL, OTHER }
data class DialogAnswer(val choice: DialogChoice, val text: String = "")
class DialogRequest(val title: String, val message: String?, val confirmLabel: String, val cancelLabel: String, val danger: Boolean = false,
    val otherLabel: String? = null, val input: String? = null, val inputPlaceholder: String? = null, val selectInput: Boolean = false,
    val submit: ((String) -> Unit)? = null,
) {
    internal val answer = CompletableDeferred<DialogAnswer>(); var busy: Boolean by mutableStateOf(false)
    var error: String? by mutableStateOf(null)
    fun confirm(text: String) { val s = submit; if (s == null) answer(DialogChoice.CONFIRM, text) else if (!busy) s(text) }
    fun answer(choice: DialogChoice, text: String = "") { answer.complete(DialogAnswer(choice, text)) }
}
interface MailUiHost {
    fun detach(ids: Collection<String>): Boolean; fun reopen(id: String)
    fun openUrl(url: String); fun composeMailto(fields: nl.bvdm.rukoo.ui.MailtoFields)
    fun showFolder(accountId: String, path: String)
}
abstract class DialogHost {
    var strings: UiStrings = object : UiStrings {
        override fun get(id: Int, vararg args: Any) = ""; override fun plural(id: Int, count: Int, vararg args: Any) = ""
    }
    var dialog: DialogRequest? by mutableStateOf(null)
        private set
    suspend fun ask(request: DialogRequest): DialogAnswer {
        dialog?.answer(DialogChoice.CANCEL); dialog = request
        return try { request.answer.await() } finally { if (dialog === request) dialog = null }
    }
    suspend fun confirm(title: String, message: String?, label: String, danger: Boolean = false): Boolean =
        ask(DialogRequest(title, message, label, strings.get(R.string.common_actions_cancel), danger)).choice == DialogChoice.CONFIRM
}
class MailUi(private val mail: MailEngine, private val scope: CoroutineScope, private val host: MailUiHost, val toasts: RkToastState = RkToastState(),
    val categories: Categories? = null) : DialogHost() {
    var moving: List<MessageSummary>? by mutableStateOf(null)
        private set
    // Engine failures carry a message meant for the user (MailException); anything else at least says what broke.
    private fun mailAction(block: suspend () -> Unit) { scope.launch { try { block() } catch (e: Exception) { error(e) } } }
    private fun error(e: Throwable) = toasts.showError(reason(e))
    private fun reason(e: Throwable) = e.message?.takeIf { it.isNotBlank() } ?: e.javaClass.simpleName
    private fun counted(n: Int, one: Int, many: Int, vararg extra: Any) = if (n == 1) strings.get(one, *extra) else strings.plural(many, n, n, *extra)
    private suspend fun confirmDelete(message: String) =
        confirm(strings.get(R.string.mailbox_delete_title), message, strings.get(R.string.common_actions_delete), danger = true)
    fun folderLabel(folder: Folder?, path: String): String = folder?.let { roleLabel(it.role) ?: it.name } ?: path
    fun roleLabel(role: FolderRole): String? = folderRoleStringRes(role)?.let { strings.get(it) }
    fun setUnread(list: List<MessageSummary>, unread: Boolean) {
        val changed = list.filter { it.unread != unread }.map { it.id }.distinct()
        if (changed.isNotEmpty()) mailAction { mail.setFlags(changed, unread = unread); offerFlagUndo(changed, unread) }
    }
    private fun offerFlagUndo(ids: List<String>, unread: Boolean) {
        val message = if (unread) strings.get(R.string.mailbox_actions_marked_unread)
            else strings.plural(R.plurals.mailbox_actions_read_count, ids.size, ids.size)
        toasts.showToast(message, strings.get(R.string.common_actions_undo)) { mailAction { mail.setFlags(ids, unread = !unread) } }
    }
    fun setStarred(list: List<MessageSummary>, starred: Boolean) { if (list.isNotEmpty()) mailAction { mail.setFlags(list.map { it.id }, starred = starred) } }
    // By id rather than through the engine's markAllRead, so a sync landing in between can't make Undo mark another set unread.
    fun markAllRead(view: MailView, tab: String? = null) = mailAction {
        val all = mail.listMessages(view).filter { it.unread }
        val listed = categories?.takeIf { view.kind == ViewKind.INBOX }
            ?.let { ListModel.categoryRows(all, it.lookup(mail.accounts.value, all), tab, inbox = true) } ?: all
        val unread = listed.map { it.id }
        if (unread.isEmpty()) return@mailAction toasts.showToast(strings.get(R.string.mailbox_actions_already_read))
        mail.setFlags(unread, unread = false); offerFlagUndo(unread, unread = false)
    }
    fun refresh(accountId: String? = null) = mailAction { mail.refresh(accountId) }
    private suspend fun offerUndo(moved: List<Moved>, message: String, reopen: Boolean, failure: String? = null) {
        val undoable = moved.filter { it.undoable && mail.canUndo(it.oldId) }.map { it.oldId }
        if (undoable.isNotEmpty()) toasts.showToast(failure ?: message, strings.get(R.string.common_actions_undo)) { undo(undoable, reopen) }
        else if (failure != null) toasts.showError(failure) else toasts.showToast(message)
    }
    fun undo(oldIds: List<String>, reopen: Boolean) = mailAction {
        val result = mail.undoMove(oldIds)
        result.failed.firstOrNull()?.let { toasts.showError(it.error.ifEmpty { strings.get(R.string.errors_undo_expired) }) }
        val back = result.restored
        if (reopen && back.size == 1) host.reopen(back[0])
        if (back.isNotEmpty()) toasts.showToast(counted(back.size, R.string.mailbox_undo_restored, R.plurals.mailbox_undo_restored_count))
    }
    fun delete(input: List<MessageSummary>) {
        val list = input.distinctBy { it.id }
        if (list.isEmpty()) return
        scope.launch {
            val permanent = list.filter { it.role == FolderRole.TRASH }
            if (permanent.isNotEmpty() &&
                !confirmDelete(counted(permanent.size, R.string.mailbox_delete_one, R.plurals.mailbox_delete_permanent_count))) return@launch
            val reopen = host.detach(list.map { it.id }); val moved = mutableListOf<Moved>()
            var deleted = 0; var failed: String? = null
            // Moved to Trash can be undone, refused ones are back in the list (the engine puts them back), the rest are gone for good.
            fun count(ids: List<String>, result: DeleteResult) {
                moved += result.move.moved
                val notGone = result.move.moved.map { it.oldId }.toSet() + result.move.failed.map { it.id }
                deleted += ids.count { it !in notGone }
                if (failed == null) failed = result.move.failed.firstOrNull()?.error
            }
            try {
                if (permanent.isNotEmpty()) permanent.map { it.id }.let { ids -> count(ids, mail.delete(ids, force = true)) }
                val rest = list.filter { it.role != FolderRole.TRASH }
                if (rest.isNotEmpty()) {
                    val ids = rest.map { it.id }; val result = mail.delete(ids)
                    when (result.outcome) {
                        DeleteOutcome.TRASHED, DeleteOutcome.DELETED -> count(ids, result)
                        DeleteOutcome.NEEDS_CONFIRM -> { // Only the ones that would go for good are counted (desktop asks per message).
                            val n = rest.filter { mail.folders.value[it.accountId]?.none { f -> f.role == FolderRole.TRASH } != false }.size.coerceAtLeast(1)
                            if (confirmDelete(counted(n, R.string.mailbox_delete_no_trash, R.plurals.mailbox_delete_no_trash_count))) {
                                count(ids, mail.delete(ids, force = true))
                            }
                        }
                    }
                }
            } catch (e: Exception) { if (failed == null) failed = reason(e) }
            val failure = failed // One toast at a time: a failure wins over "Deleted", and keeps the Undo of what went to Trash.
            when {
                moved.isNotEmpty() ->
                    offerUndo(moved, counted(moved.size, R.string.mailbox_delete_moved_one, R.plurals.mailbox_delete_moved_count), reopen, failure)
                failure != null -> toasts.showError(failure)
                deleted > 0 -> toasts.showToast(counted(deleted, R.string.mailbox_delete_deleted_one, R.plurals.mailbox_delete_deleted_count))
            }
        }
    }
    private fun destination(m: MessageSummary, role: FolderRole): String? =
        if (role == FolderRole.ARCHIVE) mail.archiveFolder(m.accountId) else mail.folders.value[m.accountId]?.firstOrNull { it.role == role }?.path
    fun archive(list: List<MessageSummary>) =
        moveTo(list, label = strings.get(R.string.mailbox_folders_archive), archive = true) { destination(it, FolderRole.ARCHIVE) }
    fun move(list: List<MessageSummary>, target: MoveTarget) {
        if (target.role == FolderRole.TRASH) return delete(list)
        val byRole = target.path == null
        moveTo(list, target.label, archive = byRole && target.role == FolderRole.ARCHIVE) { m ->
            if (byRole) target.role?.let { destination(m, it) } else target.path.takeIf { m.accountId == target.accountId }
        }
    }
    private fun moveTo(input: List<MessageSummary>, label: String, archive: Boolean, where: (MessageSummary) -> String?) {
        val plan = input.distinctBy { it.id }.mapNotNull { m -> where(m)?.takeIf { it != m.folder }?.let { m to it } }
        if (plan.isEmpty()) return toasts.showToast(strings.get(if (archive) R.string.mailbox_move_no_archive else R.string.mailbox_move_already_there))
        scope.launch {
            val reopen = host.detach(plan.map { it.first.id }); val moved = mutableListOf<Moved>()
            var failure: String? = null
            for ((path, group) in plan.groupBy({ it.second }, { it.first })) {
                try {
                    val result = if (archive) mail.archive(group.map { it.id }) else mail.move(group.map { it.id }, path)
                    moved += result.moved
                    if (failure == null) failure = result.failed.firstOrNull()?.error
                } catch (e: Exception) { if (failure == null) failure = reason(e) }
            }
            when {
                moved.isNotEmpty() -> offerUndo(moved, counted(moved.size, R.string.mailbox_move_one, R.plurals.mailbox_move_count, label), reopen, failure)
                failure != null -> toasts.showError(failure!!)
            }
        }
    }
    var categorizing: Pair<List<MessageSummary>, String?>? by mutableStateOf(null)
        private set
    fun categoriesOf(list: List<MessageSummary>): Map<String, String> = categories?.of(mail.accounts.value, list).orEmpty()
    fun pickCategory(input: List<MessageSummary>) {
        val of = categoriesOf(input); val list = input.distinctBy { it.id }.filter { it.id in of }
        if (list.isNotEmpty()) categorizing = list to list.map { of[it.id] }.distinct().singleOrNull()
    }
    fun closeCategoryPicker() { categorizing = null }
    fun moveToCategory(id: String) {
        val cats = categories ?: return
        val list = categorizing?.first ?: return
        categorizing = null
        try { cats.move(list, id) } catch (e: Exception) { return toasts.showError(strings.get(R.string.settings_error_generic)) }
        val name = cats.state.value.categories.firstOrNull { it.id == id }?.name.orEmpty()
        val senders = list.map { it.from.address.lowercase() }.filter { it.isNotEmpty() }.toSet()
        toasts.showToast(strings.get(R.string.mailbox_categories_moved, name), strings.get(R.string.mailbox_categories_always)) {
            try { cats.move(list, id, sender = true) } catch (e: Exception) { return@showToast toasts.showError(strings.get(R.string.settings_error_generic)) }
            toasts.showToast(if (senders.size == 1) strings.get(R.string.mailbox_categories_always_done, ListModel.person(list[0].from), name)
                else strings.get(R.string.mailbox_categories_always_done_many, senders.size, name))
        }
    }
    fun pickFolder(list: List<MessageSummary>) { moving = list.distinctBy { it.id }.takeIf { it.isNotEmpty() } }
    fun closePicker() { moving = null }
    fun moveTargets(list: List<MessageSummary>): List<MoveTarget> {
        val accounts = list.map { it.accountId }.distinct(); val here = list.map { it.folder }.toSet()
        if (accounts.size != 1) {
            return listOf(FolderRole.INBOX, FolderRole.ARCHIVE, FolderRole.JUNK, FolderRole.TRASH).map { MoveTarget(roleLabel(it)!!, role = it) }
        }
        return mail.folders.value[accounts[0]].orEmpty().filter { it.role !in HIDDEN && !(here.size == 1 && it.path in here) }
            .sortedWith(compareBy({ ROLE_ORDER.indexOf(it.role).let { i -> if (i < 0) ROLE_ORDER.size else i } }, { it.name.lowercase() }))
            .map { f -> MoveTarget(folderLabel(f, f.path), role = f.role.takeIf { it != FolderRole.NONE }, path = f.path, accountId = f.accountId) }
    }
    fun pick(target: MoveTarget) {
        val list = moving ?: return
        moving = null; move(list, target)
    }
    fun unsubscribe(m: MessageSummary, oneClickOrLink: Boolean) {
        scope.launch {
            val sender = ListModel.person(m.from).ifEmpty { strings.get(R.string.reader_unsubscribe_unknown_sender) }
            if (!confirm(strings.get(R.string.reader_unsubscribe_title, sender), strings.get(if (oneClickOrLink) R.string.reader_unsubscribe_link_help
                    else R.string.reader_unsubscribe_mail_help), strings.get(R.string.reader_unsubscribe_action))) return@launch
            try {
                when (val result = mail.unsubscribe(m.id)) {
                    UnsubscribeResult.Done -> toasts.showToast(strings.get(R.string.reader_unsubscribe_done, sender))
                    is UnsubscribeResult.OpenPage -> { host.openUrl(result.url); toasts.showToast(strings.get(R.string.reader_unsubscribe_opened)) }
                    is UnsubscribeResult.SendEmail -> {
                        val fields = Mailto.parse(if (Mailto.isMailto(result.to)) result.to else "mailto:${result.to}")
                        host.composeMailto(fields.copy(
                            subject = result.subject.ifEmpty { fields.subject.ifEmpty { strings.get(R.string.reader_unsubscribe_subject) } },
                            body = result.body.ifEmpty { fields.body }))
                    }
                    UnsubscribeResult.Unavailable -> toasts.showError(strings.get(R.string.errors_unsubscribe_missing))
                }
            } catch (e: Exception) { error(e) }
        }
    }
    fun newFolder(accountId: String) {
        scope.launch {
            val answer = ask(DialogRequest(title = strings.get(R.string.mailbox_folders_new), message = null,
                confirmLabel = strings.get(R.string.common_actions_add), cancelLabel = strings.get(R.string.common_actions_cancel), input = "",
                inputPlaceholder = strings.get(R.string.mailbox_folders_name)))
            val name = answer.text.trim()
            if (answer.choice != DialogChoice.CONFIRM || name.isEmpty()) return@launch
            try {
                val path = mail.createFolder(accountId, name)
                toasts.showToast(strings.get(R.string.mailbox_folders_created, name)); host.showFolder(accountId, path)
            } catch (e: Exception) { error(e) }
        }
    }
}
// Gmail's Starred and Important are labels Rukoo hides; they are no place to move mail to.
private val HIDDEN = setOf(FolderRole.DRAFTS, FolderRole.SENT, FolderRole.FLAGGED, FolderRole.IMPORTANT)
private val ROLE_ORDER = listOf(FolderRole.INBOX, FolderRole.ARCHIVE, FolderRole.ALL, FolderRole.JUNK, FolderRole.TRASH)
data class MoveTarget(val label: String, val role: FolderRole? = null, val path: String? = null, val accountId: String? = null)
data class StackInfo(val key: String, val count: Int, val open: Boolean, val forced: Boolean, val unread: Boolean)
sealed interface ListRow {
    val key: String
    data class Head(val label: String) : ListRow { override val key: String get() = "head:$label" }
    data class Mail(val message: MessageSummary, val stack: StackInfo? = null, val stacked: Boolean = false) : ListRow {
        override val key: String get() = message.id
    }
}
object ListModel {
    // Newsletters open with "view in browser" lines and mail with a greeting; neither says what it is about (ui.js:97-104).
    private val PREVIEW_NOISE = listOf(
        Regex("^(bekijk|lees|open|view|read)( (deze|de|het|this|the|onze|our))?( (e-?mail|mail|nieuwsbrief|newsletter|bericht|message))?" +
            "( (in|online|op|on))?( (je|jouw|uw|de|een|your|a|the))? ?(web)?(browser|versie|version|site|website)\\b[.!:]?\\s*", RegexOption.IGNORE_CASE),
        Regex("^(web ?versie|online versie|web version|view online|online bekijken)\\b[.!:]?\\s*", RegexOption.IGNORE_CASE),
        Regex("^(problemen met (het )?(weergeven|bekijken|lezen)[^.?!]*[.?!]|(wordt|is) deze (e-?mail|nieuwsbrief) niet goed " +
            "(weergegeven|leesbaar|zichtbaar)[^.?!]*[.?!]?|having trouble (viewing|reading)[^.?!]*[.?!]?|" +
            "can'?t see (this|the) (e-?mail|images)[^.?!]*[.?!]?)\\s*", RegexOption.IGNORE_CASE),
        Regex("^(beste|hoi|hallo|hi|hey|hello|dear|geachte|goedemorgen|goedemiddag|goedenavond)\\b[^,!\\n]{0,40}[,!]\\s*", RegexOption.IGNORE_CASE),
    )
    // Unicode spaces too (newsletters are full of NBSP). Android's ICU regex has no (?U) flag, so they are listed.
    private val SPACES = Regex("[\\s\\u00A0\\u1680\\u2000-\\u200B\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF]+")
    fun cleanPreview(text: String): String {
        var out = SPACES.replace(text, " ").trim()
        repeat(4) {
            val before = out
            for (re in PREVIEW_NOISE) out = re.replaceFirst(out, "")
            if (out == before) return out.ifEmpty { text.trim() }
        }
        return out.ifEmpty { text.trim() }
    }
    fun applyFilter(list: List<MessageSummary>, filter: ListFilter, keptId: String? = null): List<MessageSummary> = when (filter) {
        ListFilter.ALL -> list; ListFilter.UNREAD -> list.filter { it.unread || it.id == keptId }
        ListFilter.STARRED -> list.filter { it.starred }; ListFilter.ATTACHMENTS -> list.filter { it.hasAttachments }
    }
    fun filterCount(list: List<MessageSummary>, filter: ListFilter): Int = if (filter == ListFilter.ALL) 0 else applyFilter(list, filter).size
    fun categoryRows(list: List<MessageSummary>, lookup: CategoryLookup, tab: String?, inbox: Boolean = false): List<MessageSummary> = when {
        tab != null -> list.filter { lookup[it] == tab }
        inbox && lookup.hiddenCategories.isNotEmpty() -> list.filterNot(lookup::hidden)
        else -> list
    }
    fun inboxUnread(unread: List<MessageSummary>, lookup: CategoryLookup): Int = unread.count { !lookup.hidden(it) }
    fun rowCategory(m: MessageSummary, lookup: CategoryLookup, tab: String?, categories: Map<String, Category>): Category? =
        if (tab != null) null else lookup[m]?.let(categories::get)
    fun pillWidths(basis: List<Int>, room: Int): List<Int> {
        val total = basis.sum()
        if (total <= room) return basis
        if (total == 0 || room <= 0) return basis.map { 0 }
        return basis.map { (it.toLong() * room / total).toInt() }
    }
    private fun outgoing(m: MessageSummary) = m.role == FolderRole.SENT || m.role == FolderRole.DRAFTS
    fun stackKey(m: MessageSummary): String? = if (outgoing(m)) null else m.from.address.lowercase().ifEmpty { null }
    fun rows(list: List<MessageSummary>, byDate: Boolean, searching: Boolean, openStacks: Collection<String>, openId: String?, checked: Collection<String>,
        dayLabel: (Long) -> String): List<ListRow> {
        val heads = HashMap<String, StackInfo>()
        val hidden = HashSet<String>(); val members = HashSet<String>()
        val labels = list.map { if (byDate) dayLabel(it.date) else "" }
        if (byDate && !searching) {
            var i = 0
            while (i < list.size) {
                val key = stackKey(list[i]); var j = i + 1
                if (key != null) while (j < list.size && stackKey(list[j]) == key && labels[j] == labels[i]) j++
                val rest = list.subList(i + 1, j)
                if (key != null && rest.size >= 2) {
                    val id = "${labels[i]}|$key"; val forced = rest.any { it.id == openId || it.id in checked }
                    val open = forced || id in openStacks
                    heads[list[i].id] = StackInfo(id, rest.size + 1, open, forced, rest.any { it.unread })
                    for (m in rest) (if (open) members else hidden) += m.id
                }
                i = j
            }
        }
        val out = ArrayList<ListRow>(list.size + 8); var label: String? = null
        list.forEachIndexed { index, m ->
            if (m.id in hidden) return@forEachIndexed
            if (byDate && labels[index] != label) { label = labels[index]; out += ListRow.Head(labels[index]) }
            out += ListRow.Mail(m, heads[m.id], m.id in members)
        }
        return out
    }
    fun visibleIds(rows: List<ListRow>): List<String> = rows.mapNotNull { (it as? ListRow.Mail)?.message?.id }
    fun headIndexes(rows: List<ListRow>, drafts: Int): List<Int> = buildList {
        if (drafts > 0) add(0)
        val start = if (drafts > 0) drafts + 1 else 0; rows.forEachIndexed { i, row -> if (row is ListRow.Head) add(start + i) }
    }
    fun stuckHead(heads: List<Int>, firstVisible: Int, offset: Int): Int? = heads.lastOrNull { it <= firstVisible }?.takeIf { it < firstVisible || offset > 0 }
    fun nextAfter(visible: List<String>, open: String?, gone: Collection<String>): String? {
        if (open == null || open !in gone) return null
        val i = visible.indexOf(open)
        if (i < 0) return null
        return visible.drop(i + 1).firstOrNull { it !in gone } ?: visible.take(i).reversed().firstOrNull { it !in gone }
    }
    fun person(a: Address?): String = a?.let { it.name.trim().ifEmpty { it.address } }.orEmpty()
    fun senderLine(m: MessageSummary, sentTo: (String) -> String, noRecipient: String, unknown: String): String {
        if (!outgoing(m)) return person(m.from).ifEmpty { unknown }
        val names = m.to.map(::person).filter { it.isNotEmpty() }
        return if (names.isNotEmpty()) sentTo(names.joinToString(", ")) else noRecipient
    }
    fun avatarOf(m: MessageSummary): Address = if (outgoing(m)) m.to.firstOrNull() ?: m.from else m.from
    fun accountLabels(accounts: List<Account>): Map<String, String> {
        fun domain(a: Account) = a.email.substringAfter('@', a.email)
        val candidates = listOf(accounts.map { domain(it).replace(Regex("\\.[^.]+$"), "") }, accounts.map { domain(it) },
            accounts.map { it.email.substringBefore('@') }, accounts.map { it.email })
        val pick = candidates.firstOrNull { list -> list.map { it.lowercase() }.toSet().size == list.size } ?: candidates[3]
        return accounts.mapIndexed { i, a -> a.id to pick[i] }.toMap()
    }
}
class MailDates(val locale: Locale, private val zone: ZoneId = ZoneId.systemDefault(), private val today: String = "Today",
    private val yesterday: String = "Yesterday") {
    private fun pattern(p: String) = DateTimeFormatter.ofPattern(p, locale)
    private val hhmm = pattern("HH:mm"); private val dayMonth = pattern("d MMM")
    private val dayMonthLong = pattern("d MMMM"); private val monthYear = pattern("LLLL yyyy")
    private val weekday = pattern("EEEE"); private val readerLong = pattern("EEE d MMM yyyy")
    private val long = pattern("d MMMM yyyy")
    // Intl's {day: '2-digit', month: '2-digit', year: 'numeric'}: "08-10-2026" in Dutch, "08/10/2026" in British English.
    private val numeric = pattern(if (locale.language == "nl") "dd-MM-yyyy" else "dd/MM/yyyy")
    private fun at(ts: Long): ZonedDateTime = Instant.ofEpochMilli(ts).atZone(zone)
    private fun days(ts: Long, now: Long): Long = ChronoUnit.DAYS.between(at(ts).toLocalDate(), at(now).toLocalDate())
    private fun capitalized(text: String) = text.replaceFirstChar { if (it.isLowerCase()) it.titlecase(locale) else it.toString() }
    fun time(ts: Long): String = hhmm.format(at(ts))
    fun listTime(ts: Long, now: Long): String = at(ts).let { d ->
        when { d.toLocalDate() == at(now).toLocalDate() -> hhmm.format(d); d.year == at(now).year -> dayMonth.format(d); else -> numeric.format(d) }
    }
    fun groupLabel(ts: Long, now: Long): String {
        val diff = days(ts, now); val d = at(ts)
        return when {
            diff <= 0 -> today; diff == 1L -> yesterday
            diff < 7 -> capitalized(weekday.format(d)); d.year == at(now).year -> dayMonthLong.format(d)
            else -> capitalized(monthYear.format(d))
        }
    }
    fun readerDate(ts: Long, now: Long): String =
        when (days(ts, now)) { 0L -> "$today ${time(ts)}"; 1L -> "$yesterday ${time(ts)}"; else -> "${readerLong.format(at(ts))}, ${time(ts)}" }
    fun longDate(ts: Long): String = "${long.format(at(ts))}  ${time(ts)}" // Two spaces, as on desktop.
    fun numericDate(ts: Long): String = numeric.format(at(ts))
    fun sameDay(a: Long, b: Long): Boolean = at(a).toLocalDate() == at(b).toLocalDate()
    companion object {
        fun fileSize(bytes: Long, locale: Locale): String = when {
            bytes < 0 -> ""
            bytes < 1024 -> "$bytes B"
            bytes < 1024 * 1024 -> "${NumberFormat.getNumberInstance(locale).apply { maximumFractionDigits = 0 }.format(bytes / 1024.0)} kB"
            else -> NumberFormat.getNumberInstance(locale).apply { minimumFractionDigits = 1; maximumFractionDigits = 1 }
                .format(bytes / 1024.0 / 1024.0) + " MB"
        }
    }
}
