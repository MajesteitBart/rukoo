package nl.bvdm.rukoo.ui.mail
import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.*
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.*
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.*
import androidx.compose.ui.res.*
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.*
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.*
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlin.math.roundToInt
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import nl.bvdm.rukoo.R
import nl.bvdm.rukoo.categories.*
import nl.bvdm.rukoo.mail.model.*
import nl.bvdm.rukoo.ui.chat.AppModeSwitch
import nl.bvdm.rukoo.ui.components.*
import nl.bvdm.rukoo.ui.icons.RukooIcons
import nl.bvdm.rukoo.ui.root.AppViewModel
import nl.bvdm.rukoo.ui.settings.CategoryDot
import nl.bvdm.rukoo.ui.settings.SettingsRoutes
import nl.bvdm.rukoo.ui.theme.*
@Composable fun FolderDrawerContent(app: AppViewModel, modifier: Modifier = Modifier) {
    Column(modifier.background(Rk.colors.bg).windowInsetsPadding(WindowInsets.systemBars)) {
        Folders(app, Modifier.weight(1f).verticalScroll(rememberScrollState()), pick = app::selectView,
            pickCategory = { view, id -> app.selectView(view); app.setCategory(id) })
        SortStatusLine(app); Hairline()
        Footer(app)
    }
}
@Composable fun FolderSheet(app: AppViewModel, onDismiss: () -> Unit) {
    DrawerSheet(onDismiss) { afterHide ->
        Folders(app, Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()), pick = { view -> afterHide { app.selectView(view) } },
            pickCategory = { view, id -> afterHide { app.selectView(view); app.setCategory(id) } })
        SortStatusLine(app); Hairline()
        Footer(app)
    }
}
@Composable private fun Folders(app: AppViewModel, modifier: Modifier, pick: (MailView) -> Unit, pickCategory: (MailView, String?) -> Unit) {
    val c = Rk.colors; val mail = app.services.mail
    val nav by app.state.collectAsStateWithLifecycle(); val accounts by mail.accounts.collectAsStateWithLifecycle()
    val folders by mail.folders.collectAsStateWithLifecycle(); val localDrafts by app.services.drafts.drafts.collectAsStateWithLifecycle()
    val scope = nav.view.accountId?.takeIf { id -> accounts.any { it.id == id } }
    val countsFlow = remember(scope) { runCatching { mail.counts(scope) }.getOrElse { flowOf(MailCounts()) } }
    val counts by countsFlow.collectAsStateWithLifecycle(MailCounts())
    val scoped = if (scope == null) accounts else accounts.filter { it.id == scope }
    var switching by remember { mutableStateOf(false) }; val categories = app.services.categories
    val noCategories = remember { MutableStateFlow(CategoriesState()) }
    val catState by (categories?.state ?: noCategories).collectAsStateWithLifecycle()
    val subs = if (categories != null && catState.enabled) catState.categories else emptyList()
    // Inbox's count leaves out the unread mail of categories it doesn't show (desktop's inboxUnread), plus the older unread mail.
    val hiding = subs.any { !it.inbox }; val noVersion = remember { MutableStateFlow(0L) }
    val recordsVersion by (app.services.account?.version ?: noVersion).collectAsStateWithLifecycle()
    val unreadFlow = remember(scope, hiding) { if (hiding) mail.messages(MailView(ViewKind.UNREAD, scope)) else flowOf(emptyList()) }
    val unread by unreadFlow.collectAsStateWithLifecycle(emptyList())
    val inboxUnread by produceState<Int?>(null, unread, catState, recordsVersion, hiding, accounts) {
        value = if (!hiding || categories == null) null
        else withContext(Dispatchers.Default) { ListModel.inboxUnread(unread, categories.lookup(accounts, unread)) }
    }
    Column(modifier.padding(horizontal = 10.dp, vertical = 10.dp)) {
        AppModeSwitch(app, Modifier.padding(bottom = 12.dp)) // Mail or Chat while the server has team chat (contract §3.1).
        val account = scope?.let { id -> accounts.firstOrNull { it.id == id } } ?: accounts.singleOrNull()
        CenteredRow(Modifier.fillMaxWidth().heightIn(min = 52.dp).rkClickable(Rk.shapes.card, enabled = accounts.size > 1) { switching = true }
            .padding(horizontal = 8.dp, vertical = 6.dp), gap = 10.dp) { // The account switch (styles.css:655-694).
            AccountAvatar(account?.name?.ifBlank { account.email } ?: "∗", account?.let { AccountColors.parse(it.color) })
            Column(Modifier.weight(1f)) {
                EllipsizedText(account?.name?.ifBlank { account.email } ?: stringResource(R.string.mailbox_search_all_accounts), Rk.type.text13.semibold,
                    c.text)
                EllipsizedText(account?.email ?: pluralStringResource(R.plurals.mailbox_sidebar_account_count, accounts.size, accounts.size),
                    Rk.type.text11_5, c.text3)
            }
            if (accounts.size > 1) RkIcon(RukooIcons.ChevronUpDown, null, size = 16.dp, tint = c.text3)
        }
        Spacer(Modifier.size(8.dp)); val hasArchive = scoped.any { mail.archiveFolder(it.id) != null }
        val hasJunk = scoped.any { a -> folders[a.id].orEmpty().any { it.role == FolderRole.JUNK } }
        val localCount = localDrafts.count { scope == null || it.accountId == scope }
        for (kind in VIEWS) {
            if ((kind == ViewKind.ARCHIVE && !hasArchive) || (kind == ViewKind.JUNK && !hasJunk)) continue
            val view = MailView(kind, scope)
            val n = (inboxUnread?.takeIf { kind == ViewKind.INBOX }?.plus(counts.olderUnread) ?: counts.views[kind] ?: 0) +
                if (kind == ViewKind.DRAFTS) localCount else 0
            val inbox = kind == ViewKind.INBOX && subs.isNotEmpty()
            NavItem(label = viewTitle(view, folders), icon = viewIcon(kind), selected = nav.view == view && !(inbox && nav.category != null),
                count = n.takeIf { it > 0 && kind in COUNTED }, strong = kind == ViewKind.INBOX,
                onClick = { if (inbox) pickCategory(view, null) else pick(view) })
            if (inbox) for (cat in subs) NavItem(label = cat.name, category = cat.color, selected = nav.view == view && nav.category == cat.id,
                onClick = { pickCategory(view, cat.id) }, hidden = !cat.inbox)
        }
        for (a in scoped) {
            val own = folders[a.id].orEmpty().filter { it.role == FolderRole.NONE }.sortedBy { it.name.lowercase() }
            CenteredRow(Modifier.fillMaxWidth().padding(start = 10.dp, end = 0.dp, top = 14.dp, bottom = 2.dp)) {
                EllipsizedText(if (scoped.size > 1) a.email else stringResource(R.string.mailbox_layout_folders), Rk.type.text11_5.semibold, c.text3,
                    Modifier.weight(1f))
                // Desktop reveals the + on hover; touch shows it always (spec 6 §5.7).
                RkIconButton(RukooIcons.Plus, stringResource(R.string.mailbox_folders_new), onClick = { app.mailUi.newFolder(a.id) },
                    size = RkIconButtonSize.SMALL)
            }
            for (f in own) MailView.folder(a.id, f.path).let { view ->
                NavItem(label = f.name, dot = f.name, selected = nav.view == view, count = f.unread.takeIf { it > 0 }, onClick = { pick(view) })
            }
        }
    }
    if (switching) RkBottomSheet(onDismissRequest = { switching = false }, title = stringResource(R.string.mail_drawer_accounts)) {
        SheetRow(stringResource(R.string.mailbox_search_all_accounts), checked = scope == null, onClick = {
            app.selectView(nav.view.copy(accountId = null, folder = null,
                kind = if (nav.view.kind == ViewKind.FOLDER) ViewKind.INBOX else nav.view.kind)); dismiss()
        })
        for (a in accounts) SheetRow(a.name.ifBlank { a.email }, hint = a.email, checked = scope == a.id, onClick = {
            app.selectView(if (nav.view.kind == ViewKind.FOLDER) MailView(ViewKind.INBOX, a.id) else nav.view.copy(accountId = a.id)); dismiss()
        })
    }
}
// Desktop's sidebar order (app.js:41-51), with Unread; Saved emails don't exist on the phone. Counted: inbox strong, the rest muted.
private val VIEWS = listOf(ViewKind.INBOX, ViewKind.UNREAD, ViewKind.VIP, ViewKind.STARRED, ViewKind.DRAFTS, ViewKind.SENT, ViewKind.ARCHIVE,
    ViewKind.JUNK, ViewKind.TRASH)
private val COUNTED = setOf(ViewKind.INBOX, ViewKind.UNREAD, ViewKind.VIP, ViewKind.DRAFTS, ViewKind.JUNK)
@Composable private fun NavItem(label: String, selected: Boolean, onClick: () -> Unit, icon: ImageVector? = null, dot: String? = null, count: Int? = null,
    strong: Boolean = false, category: String? = null, hidden: Boolean = false) {
    val c = Rk.colors
    CenteredRow(Modifier.fillMaxWidth().heightIn(min = if (category != null) 40.dp else 44.dp)
        .background(if (selected) c.active else Color.Transparent, Rk.shapes.control)
        .rkClickable(Rk.shapes.control, onClick = onClick).padding(start = if (category != null) 20.dp else 10.dp, end = 10.dp), gap = 12.dp) {
        Box(Modifier.size(20.dp), contentAlignment = Alignment.Center) {
            when {
                icon != null -> RkIcon(icon, null, size = 18.dp, tint = if (selected) c.text2 else c.text3)
                dot != null -> FolderDot(dot)
                category != null -> CategoryDot(category, size = 8.dp)
            }
        }
        CenteredRow(Modifier.weight(1f)) {
            EllipsizedText(label, if (selected) Rk.type.text13.semibold else Rk.type.text13, if (selected) c.text else c.text2,
                Modifier.weight(1f, fill = false))
            if (hidden) {
                Spacer(Modifier.size(6.dp)); RkIcon(RukooIcons.EyeOff, stringResource(R.string.mailbox_categories_hidden), size = 14.dp, tint = c.text3)
            }
        }
        if (count != null) Text(count.toString(), style = if (strong) Rk.type.text12.weight(650).tabular else Rk.type.text12.medium.tabular,
            color = if (strong) c.text else c.text3)
    }
}
@Composable private fun Footer(app: AppViewModel) {
    val nav by app.state.collectAsStateWithLifecycle(); val accounts by app.services.mail.accounts.collectAsStateWithLifecycle()
    val sync: SyncStatus by app.services.mail.sync.collectAsStateWithLifecycle()
    val accountIds = nav.view.accountId?.takeIf { id -> accounts.any { it.id == id } }?.let(::listOf) ?: accounts.map { it.id }
    val dates = rememberMailDates(); var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) { while (true) { delay(30_000); now = System.currentTimeMillis() } }
    val running = accountIds.any { it in sync.running }; val failed = accountIds.any { it in sync.errors }
    val last = accountIds.mapNotNull { sync.lastSync[it] }.maxOrNull()
    val text = when {
        running -> stringResource(R.string.mailbox_sync_syncing)
        failed -> stringResource(R.string.mailbox_sync_failed)
        last == null -> stringResource(R.string.mailbox_sync_never)
        now - last < 60_000 -> stringResource(R.string.mailbox_sync_just_now)
        now - last < 3_600_000 -> ((now - last) / 60_000).toInt().let { pluralStringResource(R.plurals.mailbox_sync_minutes_ago, it, it) }
        dates.sameDay(last, now) -> stringResource(R.string.mailbox_sync_time, dates.time(last))
        else -> stringResource(R.string.mailbox_sync_date, dates.numericDate(last))
    }
    CenteredRow(Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(start = 20.dp, end = 8.dp), gap = 8.dp) {
        StatusDot(if (running) DotTone.WARN else if (failed) DotTone.DANGER else DotTone.OK, pulsing = running)
        EllipsizedText(text, Rk.type.text12, Rk.colors.text3, Modifier.weight(1f))
        RkIconButton(RukooIcons.Sync, stringResource(R.string.mailbox_actions_sync), onClick = { app.mailUi.refresh() })
        RkIconButton(RukooIcons.Settings, stringResource(R.string.mail_drawer_settings), onClick = { app.closeDrawer(); app.openSettings() })
    }
}
// Desktop's sort-activity.js: "Sorted" stays 6s after an asked-for sort; an unasked one shows after 1.5s, so a quick one doesn't flash.
private const val DONE_SHOWS = 6_000L
private const val QUIET_FOR = 1_500L
enum class SortStatus { SORTING, DONE, WAITING, KEY }
fun sortStatus(a: SortActivity, enabled: Boolean, now: Long): SortStatus? = when {
    !enabled -> null
    a.running && (a.user || now - a.startedAt >= QUIET_FOR) -> SortStatus.SORTING
    a.error == "key" -> SortStatus.KEY
    a.error != null && a.waiting > 0 -> SortStatus.WAITING
    !a.running && a.user && a.finishedAt > 0 && now - a.finishedAt < DONE_SHOWS -> SortStatus.DONE
    else -> null
}
private fun nextChange(a: SortActivity): Long = when { // When the line changes by itself; 0 for never.
    a.running && !a.user -> a.startedAt + QUIET_FOR
    !a.running && a.user && a.finishedAt > 0 -> a.finishedAt + DONE_SHOWS
    else -> 0
}
private fun SortActivity.fraction(): Float = if (total > 0) (done.toFloat() / total).coerceIn(0f, 1f) else 0f
private fun SortActivity.starting(): Boolean = running && asked > 0 && answered == 0 // The ring turns before Jev's first answer.
@Composable private fun sortedText(a: SortActivity) =
    if (a.sorted > 0) pluralStringResource(R.plurals.categories_activity_sorted, a.sorted, a.sorted) else stringResource(R.string.categories_activity_nothing)
@Composable fun SortStatusLine(app: AppViewModel) {
    val categories = app.services.categories ?: return
    val activity by categories.activity.collectAsStateWithLifecycle(); val state by categories.state.collectAsStateWithLifecycle()
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(activity) {
        now = System.currentTimeMillis(); val at = nextChange(activity)
        if (at > now) { delay(at - now + 20); now = System.currentTimeMillis() }
    }
    var open by rememberSaveable { mutableStateOf(false) }
    if (open) SortActivitySheet(app, onDismiss = { open = false })
    val status = sortStatus(activity, state.enabled, now) ?: return
    val c = Rk.colors; val dates = rememberMailDates()
    val text = when (status) {
        SortStatus.SORTING -> stringResource(if (activity.asked > 0) R.string.categories_activity_sorting_jev else R.string.categories_activity_sorting)
        SortStatus.DONE -> sortedText(activity)
        SortStatus.WAITING -> if (activity.retryAt > 0) stringResource(R.string.categories_activity_waiting_until, dates.time(activity.retryAt))
            else stringResource(R.string.categories_activity_waiting_title)
        SortStatus.KEY -> stringResource(R.string.categories_activity_key_refused)
    }
    val count = when (status) { SortStatus.SORTING -> "${activity.done}/${activity.total}"; SortStatus.WAITING -> activity.waiting.toString(); else -> "" }
    CenteredRow(Modifier.fillMaxWidth().padding(horizontal = 10.dp, vertical = 4.dp).heightIn(min = 40.dp)
        .rkClickable(Rk.shapes.control, onClickLabel = stringResource(R.string.categories_activity_show)) { open = true }.padding(horizontal = 10.dp),
            gap = 12.dp) {
        Box(Modifier.size(20.dp), contentAlignment = Alignment.Center) {
            when (status) {
                SortStatus.SORTING -> SortRing(activity.fraction(), activity.starting())
                SortStatus.DONE -> RkIcon(RukooIcons.Check, null, size = 18.dp, tint = c.ok)
                SortStatus.WAITING -> RkIcon(RukooIcons.Clock, null, size = 18.dp, tint = c.warn)
                SortStatus.KEY -> RkIcon(RukooIcons.Info, null, size = 18.dp, tint = c.danger)
            }
        }
        EllipsizedText(text, Rk.type.text13, if (status == SortStatus.KEY) c.danger else c.text2, Modifier.weight(1f))
        if (count.isNotEmpty()) Text(count, style = Rk.type.text12.tabular, color = c.text3)
    }
}
@Composable private fun SortRing(fraction: Float, starting: Boolean) {
    val c = Rk.colors; val shown by animateFloatAsState(fraction, tween(400), label = "sort-ring")
    val turn = if (starting) {
        rememberInfiniteTransition(label = "sort-turn").animateFloat(0f, 360f, infiniteRepeatable(tween(1000, easing = LinearEasing), RepeatMode.Restart),
            label = "turn").value
    } else 0f
    Canvas(Modifier.size(16.dp)) {
        val w = 2.dp.toPx(); val r = (size.minDimension - w) / 2
        drawCircle(c.borderStrong, r, style = Stroke(w))
        rotate(turn) {
            drawArc(c.accent, -90f, if (starting) 90f else 360f * shown, false, Offset(center.x - r, center.y - r), Size(2 * r, 2 * r),
                style = Stroke(w, cap = StrokeCap.Round))
        }
    }
}
@Composable private fun SortActivitySheet(app: AppViewModel, onDismiss: () -> Unit) {
    val categories = app.services.categories ?: return
    val a by categories.activity.collectAsStateWithLifecycle(); val state by categories.state.collectAsStateWithLifecycle()
    val c = Rk.colors; val dates = rememberMailDates()
    val res = LocalContext.current.resources; val now = System.currentTimeMillis()
    val status = sortStatus(a, state.enabled, now); val byId = state.categories.associateBy { it.id }
    RkBottomSheet(onDismissRequest = onDismiss) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 20.dp).padding(top = 4.dp, bottom = 12.dp)) {
            val title = when (status) {
                SortStatus.SORTING -> stringResource(if (a.asked > 0) R.string.categories_activity_title_jev else R.string.categories_activity_title_sorting)
                SortStatus.WAITING -> stringResource(R.string.categories_activity_waiting_title)
                SortStatus.KEY -> stringResource(R.string.categories_activity_key_refused)
                else -> stringResource(R.string.categories_activity_title_done)
            }
            Text(title, style = Rk.type.text14.semibold, color = c.text)
            val lines = when (status) {
                SortStatus.SORTING -> listOf(listOfNotNull(stringResource(R.string.categories_activity_progress, a.done, a.total),
                    minutesLeft(a, now, res)).joinToString(" · "))
                SortStatus.WAITING, SortStatus.KEY -> listOfNotNull(
                    if (status == SortStatus.KEY) stringResource(R.string.categories_activity_key_text) else listOfNotNull(
                        stringResource(if (a.error == "busy") R.string.categories_activity_busy else R.string.categories_activity_network),
                        if (a.retryAt > 0) stringResource(R.string.categories_activity_retry_at, dates.time(a.retryAt)) else null).joinToString(" "),
                    if (a.waiting > 0) pluralStringResource(R.plurals.categories_activity_waiting_count, a.waiting, a.waiting) else null)
                else -> listOf(listOfNotNull(if (a.user && a.finishedAt > 0) sortedText(a) + "." else null,
                    stringResource(if (a.jev) R.string.categories_activity_new_mail_jev else R.string.categories_activity_new_mail)).joinToString(" "))
            }
            for (line in lines) Text(line, style = Rk.type.text12_5, color = c.text2, modifier = Modifier.padding(top = 4.dp))
            if (status == SortStatus.SORTING) {
                val shown by animateFloatAsState(a.fraction(), tween(400), label = "sort-bar")
                Box(Modifier.padding(top = 12.dp).fillMaxWidth().height(4.dp).background(c.hover, Rk.shapes.pill)) {
                    Box(Modifier.fillMaxWidth(shown).fillMaxHeight().background(c.accent, Rk.shapes.pill))
                }
            }
        }
        if (a.recent.isNotEmpty()) {
            Text(stringResource(R.string.categories_activity_recent), style = Rk.type.text12.semibold, color = c.text3,
                modifier = Modifier.padding(start = 20.dp, top = 2.dp, bottom = 4.dp))
            LazyColumn(Modifier.weight(1f, fill = false)) {
                items(a.recent, key = { "${it.id}|${it.at}" }) { d -> DecisionRow(d, byId,
                    Modifier.animateItem()) { this@RkBottomSheet.dismiss(); openSorted(app, d) } }
            }
        }
        CenteredRow(Modifier.fillMaxWidth().padding(start = 20.dp, end = 12.dp, top = 8.dp, bottom = 4.dp), gap = 12.dp) {
            if (status == SortStatus.SORTING || status == SortStatus.WAITING || status == SortStatus.KEY) {
                Text(stringResource(R.string.categories_activity_meanwhile), style = Rk.type.text12, color = c.text3, modifier = Modifier.weight(1f))
            } else Spacer(Modifier.weight(1f))
            RkButton(stringResource(if (status == SortStatus.KEY) R.string.categories_activity_check_key else R.string.categories_activity_settings),
                onClick = {
                this@RkBottomSheet.dismiss(); app.closeDrawer()
                app.openSettings(listOf(SettingsRoutes.CATEGORIES))
            }, kind = RkButtonKind.GHOST, size = RkButtonSize.SMALL)
        }
    }
}
private fun minutesLeft(a: SortActivity, now: Long, res: android.content.res.Resources): String? {
    if (!a.running || a.answered < 6 || now - a.startedAt < 5_000) return null
    val seconds = (a.asked - a.answered) * ((now - a.startedAt).toDouble() / a.answered) / 1000
    if (seconds < 60) return res.getString(R.string.categories_activity_less_than_minute)
    val minutes = (seconds / 60).roundToInt()
    return res.getQuantityString(R.plurals.categories_activity_minutes_left, minutes, minutes)
}
@Composable private fun DecisionRow(d: SortDecision, byId: Map<String, Category>, modifier: Modifier, onClick: () -> Unit) {
    val c = Rk.colors; val went = byId[d.category]
    val percent = (d.confidence * 100).roundToInt()
    val how = if (d.sure) stringResource(R.string.categories_activity_sure, percent) else stringResource(R.string.categories_activity_unsure,
        byId[d.chose]?.name.orEmpty(), percent)
    Column(modifier.fillMaxWidth().padding(horizontal = 8.dp).rkClickable(Rk.shapes.control, onClick = onClick).padding(horizontal = 12.dp, vertical = 8.dp)
        .semantics(mergeDescendants = true) {}) {
        CenteredRow(gap = 12.dp) {
            EllipsizedText(d.subject.ifEmpty { stringResource(R.string.mailbox_message_no_subject) }, Rk.type.text13, c.text, Modifier.weight(1f))
            if (went != null) CenteredRow(gap = 6.dp) {
                CategoryDot(went.color, size = 7.dp); Text(went.name, style = Rk.type.text12, color = c.text2, maxLines = 1)
            }
        }
        EllipsizedText(listOf(d.from, how).filter { it.isNotEmpty() }.joinToString(" · "), Rk.type.text12, c.text3, Modifier.padding(top = 1.dp))
    }
}
private fun openSorted(app: AppViewModel, d: SortDecision) {
    val scoped = app.state.value.view.accountId
    app.closeDrawer(); app.selectView(MailView(ViewKind.INBOX, if (scoped == d.accountId) scoped else null))
    app.setCategory(d.category); app.openMessage(d.id)
}
@Composable fun rememberMailDates(): MailDates {
    val locale = LocalConfiguration.current.locales[0]
    val today = stringResource(R.string.common_dates_today); val yesterday = stringResource(R.string.common_dates_yesterday)
    return remember(locale, today, yesterday) { MailDates(locale, today = today, yesterday = yesterday) }
}
private val ROLE_TITLES = mapOf(FolderRole.INBOX to R.string.mailbox_folders_inbox, FolderRole.SENT to R.string.mailbox_folders_sent,
    FolderRole.DRAFTS to R.string.mailbox_folders_drafts, FolderRole.TRASH to R.string.mailbox_folders_trash,
    FolderRole.JUNK to R.string.mailbox_folders_junk, FolderRole.ARCHIVE to R.string.mailbox_folders_archive,
    FolderRole.ALL to R.string.mailbox_folders_archive, FolderRole.FLAGGED to R.string.mailbox_folders_starred)
private val VIEW_TITLES = mapOf(ViewKind.INBOX to R.string.mailbox_folders_inbox, ViewKind.UNREAD to R.string.mailbox_filters_unread,
    ViewKind.VIP to R.string.mailbox_folders_vip, ViewKind.STARRED to R.string.mailbox_folders_starred, ViewKind.DRAFTS to R.string.mailbox_folders_drafts,
    ViewKind.SENT to R.string.mailbox_folders_sent, ViewKind.ARCHIVE to R.string.mailbox_folders_archive, ViewKind.JUNK to R.string.mailbox_folders_junk,
    ViewKind.TRASH to R.string.mailbox_folders_trash, ViewKind.EVERYTHING to R.string.mailbox_folders_everything)
internal fun folderRoleStringRes(role: FolderRole): Int? = ROLE_TITLES[role] // Null for a user folder (Important and None).
@Composable fun roleName(role: FolderRole): String? = folderRoleStringRes(role)?.let { stringResource(it) }
@Composable fun folderName(folder: Folder): String = roleName(folder.role) ?: folder.name
@Composable fun viewTitle(view: MailView, folders: Map<String, List<Folder>> = emptyMap()): String =
    if (view.kind != ViewKind.FOLDER) stringResource(VIEW_TITLES.getValue(view.kind))
    else folders[view.accountId]?.firstOrNull { it.path == view.folder }?.let { folderName(it) } ?: view.folder.orEmpty()
fun viewIcon(kind: ViewKind): ImageVector = when (kind) {
    ViewKind.INBOX -> RukooIcons.Inbox; ViewKind.UNREAD -> RukooIcons.Unread; ViewKind.VIP -> RukooIcons.Vip; ViewKind.STARRED -> RukooIcons.Star
    ViewKind.DRAFTS -> RukooIcons.Drafts; ViewKind.SENT -> RukooIcons.Sent; ViewKind.ARCHIVE -> RukooIcons.Archive; ViewKind.JUNK -> RukooIcons.Junk
    ViewKind.TRASH -> RukooIcons.Trash; ViewKind.EVERYTHING, ViewKind.FOLDER -> RukooIcons.Folder
}
fun roleIcon(role: FolderRole?): ImageVector = when (role) {
    FolderRole.INBOX -> RukooIcons.Inbox; FolderRole.SENT -> RukooIcons.Sent; FolderRole.DRAFTS -> RukooIcons.Drafts; FolderRole.TRASH -> RukooIcons.Trash
    FolderRole.JUNK -> RukooIcons.Junk; FolderRole.ARCHIVE, FolderRole.ALL -> RukooIcons.Archive; FolderRole.FLAGGED -> RukooIcons.Star
    else -> RukooIcons.Folder
}
@Composable
fun FolderDot(name: String, modifier: Modifier = Modifier) = Box(modifier.size(8.dp).background(Rk.colors.folderDot(rukooHue(name)), RoundedCornerShape(3.dp)))
@Composable fun MailCheckbox(checked: Boolean, modifier: Modifier = Modifier, partial: Boolean = false, description: String? = null) {
    val c = Rk.colors; val shape = RoundedCornerShape(5.dp)
    val on = checked || partial
    Box(modifier.size(18.dp).background(if (on) c.accent else c.panel, shape).then(if (on) Modifier else Modifier.border(1.5.dp, c.borderStrong, shape))
        .semantics { role = Role.Checkbox; if (description != null) stateDescription = description }, contentAlignment = Alignment.Center) {
        when {
            checked -> RkIcon(RukooIcons.named("check", 2.6f), null, size = 13.dp, tint = Color.White)
            partial -> Box(Modifier.size(8.dp, 2.dp).background(Color.White, RoundedCornerShape(1.dp)))
        }
    }
}
@OptIn(ExperimentalLayoutApi::class) @Composable fun MailDialog(request: DialogRequest) {
    val c = Rk.colors
    val input = request.input.orEmpty()
    var field by remember(request) { mutableStateOf(TextFieldValue(input, if (request.selectInput) TextRange(0, input.length) else TextRange.Zero)) }
    val text = field.text; val focus = remember(request) { FocusRequester() }
    Dialog(onDismissRequest = { request.answer(DialogChoice.CANCEL) }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        SpacedColumn(10.dp, Modifier.padding(20.dp).widthIn(max = 420.dp).fillMaxWidth().popIn(RukooDurations.DIALOG, fromScale = 0.97f)
            .rkSurface(Rk.elevation.shadow, Rk.shapes.window, c.raised).border(1.dp, c.border, Rk.shapes.window).padding(start = 20.dp, end = 20.dp,
                top = 20.dp, bottom = 16.dp)) {
            Text(request.title, style = Rk.type.dialogTitle, color = c.text)
            if (request.message != null) {
                Text(request.message, style = Rk.type.text13.lineHeight(1.5f), color = c.text2,
                    modifier = Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()))
            }
            if (request.input != null) {
                RkTextField(value = field, onValueChange = { if (it.text != field.text) request.error = null; field = it },
                    placeholder = request.inputPlaceholder, error = request.error, enabled = !request.busy, focusRequester = focus,
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done), keyboardActions = KeyboardActions(onDone = { request.confirm(text) }))
                LaunchedEffect(request) { runCatching { focus.requestFocus() } }
            }
            Spacer(Modifier.height(4.dp))
            ActionRow { // Right-aligned, wrapping onto a second line when Dutch labels don't fit next to each other.
                if (request.otherLabel != null) RkButton(request.otherLabel, { request.answer(DialogChoice.OTHER, text) }, kind = RkButtonKind.SECONDARY)
                RkButton(request.cancelLabel, { request.answer(DialogChoice.CANCEL) }, kind = RkButtonKind.SECONDARY)
                if (request.busy) Spinner(size = 14.dp)
                RkButton(request.confirmLabel, { request.confirm(text) }, kind = if (request.danger) RkButtonKind.DANGER else RkButtonKind.PRIMARY,
                    enabled = !request.busy)
            }
        }
    }
}
@Composable fun MoveSheet(mailUi: MailUi) {
    val list = mailUi.moving ?: return
    val targets = remember(list) { mailUi.moveTargets(list) }
    RkBottomSheet(onDismissRequest = mailUi::closePicker,
        title = if (list.size == 1) stringResource(R.string.mailbox_move_title) else pluralStringResource(R.plurals.mailbox_move_count_title, list.size,
        list.size)) {
        Column(Modifier.verticalScroll(rememberScrollState())) { for (t in targets) SheetRow(label = t.label, icon = roleIcon(t.role),
            onClick = { mailUi.pick(t) }) }
    }
}
@Composable fun CategorySheet(mailUi: MailUi) {
    val (_, current) = mailUi.categorizing ?: return
    val state = mailUi.categories?.state?.value ?: return
    RkBottomSheet(onDismissRequest = mailUi::closeCategoryPicker, title = stringResource(R.string.mailbox_categories_pick)) {
        Column(Modifier.verticalScroll(rememberScrollState())) {
            for (c in state.categories) SheetRow(label = c.name,
                leading = { Box(Modifier.size(20.dp), contentAlignment = Alignment.Center) { CategoryDot(c.color) } }, checked = c.id == current,
                onClick = { this@RkBottomSheet.dismiss(); mailUi.moveToCategory(c.id) })
        }
    }
}
