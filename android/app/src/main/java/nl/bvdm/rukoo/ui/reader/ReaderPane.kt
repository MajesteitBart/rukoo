package nl.bvdm.rukoo.ui.reader

import android.annotation.SuppressLint
import android.content.*
import android.content.ClipboardManager
import android.graphics.Color as AndroidColor
import android.net.Uri
import android.os.Build
import android.webkit.*
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.*
import androidx.compose.ui.draw.*
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.*
import androidx.compose.ui.platform.*
import androidx.compose.ui.res.*
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.FileProvider
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.*
import nl.bvdm.rukoo.R
import nl.bvdm.rukoo.agents.model.*
import nl.bvdm.rukoo.mail.MailEngine
import nl.bvdm.rukoo.mail.model.*
import nl.bvdm.rukoo.mail.model.Address
import nl.bvdm.rukoo.ui.ComposerState
import nl.bvdm.rukoo.ui.Mailto
import nl.bvdm.rukoo.ui.components.*
import nl.bvdm.rukoo.ui.icons.RukooIcons
import nl.bvdm.rukoo.ui.mail.*
import nl.bvdm.rukoo.ui.root.*
import nl.bvdm.rukoo.ui.theme.*
import org.jsoup.Jsoup
import org.jsoup.nodes.Document
import org.jsoup.nodes.Element

private sealed interface Load {
    data object Loading : Load; data class Ready(val message: FullMessage) : Load
    data class Failed(val error: String, val gone: Boolean = false) : Load // gone: deleted, moved, or a draft replaced by its new copy
}
/** The reader: top bar with the message actions, the header, attachments, the body in a script-free WebView, and the bottom bar. */
@Composable fun ReaderPane(app: AppViewModel, messageId: String?, modifier: Modifier = Modifier) {
    val nav by app.state.collectAsStateWithLifecycle()
    Box(modifier.background(Rk.colors.panel)) {
        when {
            app.twoPane && nav.checked.size > 1 -> MultiSummary(app, nav.checked)
            messageId == null -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                EmptyPlaceholder(stringResource(R.string.reader_empty_title), icon = RukooIcons.MailOpen, modifier = Modifier.alpha(0.85f))
            }
            else -> key(messageId) { Reader(app, messageId) }
        }
    }
}
@Composable private fun Reader(app: AppViewModel, id: String) {
    val c = Rk.colors; val mail = app.services.mail
    val ui = app.mailUi; val context = LocalContext.current
    val density = LocalDensity.current; val settings by app.services.settingsSnapshot.collectAsStateWithLifecycle()
    val load by produceState<Load>(Load.Loading, id) {
        value = try { Load.Ready(mail.fullMessage(id)) } catch (e: Exception) {
            Load.Failed(e.message ?: e.javaClass.simpleName, gone = (e as? nl.bvdm.rukoo.mail.MailException)?.code == "missing")
        }
    }
    LaunchedEffect(load) { if ((load as? Load.Failed)?.gone == true) app.messageGone(id) }
    var seen by remember { mutableStateOf(false) }
    val live by produceState<MessageSummary?>(null, id) {
        val key = MessageIds.decode(id) ?: return@produceState
        mail.messages(MailView.folder(key.accountId, key.folder)).collect { list -> value = list.firstOrNull { it.id == id }; if (value != null) seen = true }
    }
    LaunchedEffect(seen, live) { if (seen && live == null) app.messageGone(id) }
    val full = (load as? Load.Ready)?.message; val m: MessageSummary? = live ?: full?.summary
    val scroll = rememberSaveable(id, saver = ScrollState.Saver) { ScrollState(0) }
    val scrolled by remember { derivedStateOf { scroll.value > with(density) { 56.dp.toPx() } } }
    var more by remember { mutableStateOf(false) }; var source by remember { mutableStateOf(false) }
    var person by remember { mutableStateOf<Address?>(null) }; val draft = m?.role == FolderRole.DRAFTS
    val canArchive = m != null && !draft && m.role != FolderRole.ARCHIVE && m.role != FolderRole.ALL && mail.archiveFolder(m.accountId) != null
    Column(Modifier.fillMaxSize()) {
        CenteredRow(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 4.dp)) { // readerBar, app.js:1876-1904
            if (!app.twoPane) RkIconButton(RukooIcons.Back, stringResource(R.string.reader_navigation_back), onClick = { app.back() })
            val subjectAlpha by animateFloatAsState(if (scrolled) 1f else 0f, Rk.motion.tween(140, RukooEasing.Css), label = "subject")
            EllipsizedText(m?.subject.orEmpty(), Rk.type.text14.semibold, c.text,
                Modifier.weight(1f).padding(horizontal = 8.dp).graphicsLayer { alpha = subjectAlpha; translationY = (1f - subjectAlpha) * 4.dp.toPx() })
            if (m != null) {
                if (draft) {
                    RkToolbarButton(stringResource(R.string.reader_actions_edit), RukooIcons.Edit, primary = true, onClick = { app.editDraft(m.id) })
                    RkIconButton(RukooIcons.Trash, stringResource(R.string.common_actions_delete), onClick = { ui.delete(listOf(m)) })
                } else {
                    if (canArchive) RkIconButton(RukooIcons.Archive, stringResource(R.string.common_actions_archive), onClick = { ui.archive(listOf(m)) })
                    RkIconButton(RukooIcons.Trash, stringResource(R.string.common_actions_delete), onClick = { ui.delete(listOf(m)) })
                    RkIconButton(RukooIcons.Move, stringResource(R.string.common_actions_move), onClick = { ui.pickFolder(listOf(m)) })
                    RkIconButton(RukooIcons.MarkUnread, stringResource(R.string.mailbox_actions_unread),
                        onClick = { ui.setUnread(listOf(m), true); if (!app.twoPane) app.back() }) // one pane goes back to the list, as on desktop
                }
                RkIconButton(RukooIcons.More, stringResource(R.string.reader_actions_more), onClick = { more = true })
            }
        }
        Hairline()
        Box(Modifier.weight(1f).fillMaxWidth()) {
            when (val l = load) {
                Load.Loading -> LoadingBar()
                is Load.Failed -> Text(l.error, style = Rk.type.text13, color = c.danger, modifier = Modifier.padding(20.dp))
                is Load.Ready -> Column(Modifier.fillMaxSize().verticalScroll(scroll).padding(start = 16.dp, end = 16.dp, top = 16.dp, bottom = 32.dp)) {
                    Header(app, l.message, m ?: l.message.summary, onPerson = { person = it })
                    if (l.message.attachments.isNotEmpty()) ReaderAttachments(mail, id, l.message.attachments, ui.toasts, Modifier.padding(top = 14.dp))
                    Spacer(Modifier.height(16.dp))
                    MailBody(l.message.html, l.message.isHtml, !c.isDark, settings.darkEmails, stringResource(R.string.reader_content_label),
                        onLink = { uri -> openMailLink(context, uri) { url -> app.newMessage(Mailto.parse(url)) } })
                }
            }
        }
        if (m != null && !draft) { Hairline(); BottomBar(app, m) }
    }
    if (more && m != null) RkBottomSheet(onDismissRequest = { more = false }) {
        if (!draft) {
            SheetRow(stringResource(if (m.starred) R.string.mailbox_actions_unstar else R.string.mailbox_actions_add_star),
                icon = if (m.starred) RukooIcons.StarFilled else RukooIcons.Star, onClick = { ui.setStarred(listOf(m), !m.starred); dismiss() })
            SheetRow(stringResource(R.string.mail_agent_add_to_chat), icon = RukooIcons.Sparkle, onClick = { dismiss(); app.addToChat(listOf(id)) })
            if (remember(m) { ui.categoriesOf(listOf(m)).isNotEmpty() })
                SheetRow(stringResource(R.string.mailbox_categories_move), icon = RukooIcons.Inbox, onClick = { dismiss(); ui.pickCategory(listOf(m)) })
        } else { // a draft has no bottom bar, so its Previous and Next stay here
            val prev = app.neighbour(id, -1); val next = app.neighbour(id, 1)
            SheetRow(stringResource(R.string.reader_navigation_previous), icon = RukooIcons.Up, enabled = prev != null,
                onClick = { dismiss(); prev?.let(app::openMessage) })
            SheetRow(stringResource(R.string.reader_navigation_next), icon = RukooIcons.Down, enabled = next != null,
                onClick = { dismiss(); next?.let(app::openMessage) })
        }
        SheetRow(stringResource(R.string.reader_source_show), icon = RukooIcons.Code, onClick = { dismiss(); source = true })
        SheetDivider()
        SheetRow(stringResource(R.string.common_actions_delete), icon = RukooIcons.Trash, danger = true, onClick = { dismiss(); ui.delete(listOf(m)) })
    }
    if (source) SourceSheet(app, id) { source = false }
    person?.let { who ->
        RkBottomSheet(onDismissRequest = { person = null }, title = who.display()) {
            SheetRow(stringResource(R.string.composer_titles_new), icon = RukooIcons.Compose, onClick = {
                dismiss(); val accountId = m?.accountId
                app.openComposer(ComposerState(accountId = accountId, from = accountId?.let(app::defaultFrom), to = listOf(who)))
            })
            SheetRow(stringResource(R.string.reader_address_copy), icon = RukooIcons.Link, onClick = {
                context.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(ClipData.newPlainText(who.address, who.address))
                ui.toasts.showToast(context.getString(R.string.reader_address_copied)); dismiss()
            })
        }
    }
}
@Composable internal fun Header(app: AppViewModel, full: FullMessage, m: MessageSummary, onPerson: (Address) -> Unit) { // renderReader
    val c = Rk.colors; val dates = rememberMailDates()
    val now = remember { System.currentTimeMillis() }; var details by rememberSaveable(full.id) { mutableStateOf(false) }
    val draft = m.role == FolderRole.DRAFTS; val accounts by app.services.mail.accounts.collectAsStateWithLifecycle()
    val own = remember(accounts) {
        accounts.flatMap { a -> listOf(a.email) + app.services.mail.identities(a.id).map { it.address } }.map { it.lowercase() }.toSet() }
    Column {
        Row(verticalAlignment = Alignment.Top) {
            SelectionContainer(Modifier.weight(1f)) {
                Text(full.subject.ifBlank { stringResource(R.string.mailbox_message_no_subject) }, style = Rk.type.readerSubject, color = c.text)
            }
            if (!draft) RkIconButton(if (m.starred) RukooIcons.StarFilled else RukooIcons.Star,
                stringResource(if (m.starred) R.string.mailbox_actions_unstar else R.string.mailbox_actions_add_star),
                onClick = { app.mailUi.setStarred(listOf(m), !m.starred) }, tint = if (m.starred) c.star else null,
                modifier = Modifier.offset(x = 8.dp, y = (-6).dp))
        }
        Row(Modifier.padding(top = 14.dp), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.Top) {
            val who = if (draft) full.to.firstOrNull() ?: full.from else full.from
            Avatar(who.name, who.address, size = AvatarSize.Large)
            Column(Modifier.weight(1f)) {
                CenteredRow {
                    CenteredRow(Modifier.weight(1f)) {
                        if (draft) Text(stringResource(R.string.composer_titles_draft), style = Rk.type.text13.semibold, color = c.danger) else {
                            EllipsizedText(ListModel.person(full.from).ifEmpty { stringResource(R.string.mailbox_message_unknown_sender) },
                                Rk.type.text13_5.title, c.text, Modifier.weight(1f, fill = false).rkClickable(Rk.shapes.chip) { onPerson(full.from) })
                            if (m.vip) {
                                Spacer(Modifier.width(6.dp))
                                Text(stringResource(R.string.mailbox_message_vip), style = Rk.type.text11.weight(650), color = c.accent,
                                    modifier = Modifier.background(c.accentSoft, RoundedCornerShape(5.dp)).padding(horizontal = 6.dp, vertical = 1.dp))
                            }
                        }
                    }
                    Text(dates.readerDate(full.date, now), style = Rk.type.text12, color = c.text3, maxLines = 1, modifier = Modifier.padding(start = 8.dp))
                }
                RecipientSummary(full, own, details) { details = !details }
            }
        }
        if (full.unsubscribe != null && !draft) RkChipButton(stringResource(R.string.reader_unsubscribe_action), icon = RukooIcons.Unsubscribe,
            onClick = { app.mailUi.unsubscribe(m, full.unsubscribe.oneClick || full.unsubscribe.url != null) },
            modifier = Modifier.padding(start = 52.dp, top = 8.dp))
        if (details) Details(full, dates, onPerson, Modifier.padding(top = 10.dp))
        Spacer(Modifier.height(14.dp)); Hairline()
    }
}
@Composable private fun RecipientSummary(full: FullMessage, own: Set<String>, open: Boolean, onToggle: () -> Unit) { // app.js recipientsHtml
    val c = Rk.colors; val me = stringResource(R.string.reader_recipients_me)
    val all = full.to + full.cc + full.bcc
    val names = all.map { if (it.address.lowercase() in own) me else ListModel.person(it) }.distinct()
    val others = if (names.size > 3) pluralStringResource(R.plurals.reader_recipients_others, names.size - 3, names.size - 3) else ""
    val text = if (all.isEmpty()) stringResource(R.string.reader_recipients_unknown)
        else stringResource(R.string.reader_recipients_summary, names.take(3).joinToString(", ") + others)
    val rotation by animateFloatAsState(if (open) 180f else 0f, Rk.motion.tween(300, RukooEasing.Default), label = "chevron")
    CenteredRow(Modifier.heightIn(min = 32.dp).rkClickable(Rk.shapes.chip,
        onClickLabel = stringResource(if (open) R.string.reader_details_hide else R.string.reader_details_show), onClick = onToggle).padding(end = 4.dp),
        gap = 4.dp) {
        EllipsizedText(text, Rk.type.text12_5, c.text2, Modifier.weight(1f, fill = false))
        RkIcon(RukooIcons.ChevronDown, null, Modifier.rotate(rotation), size = 14.dp, tint = c.text3)
    }
}
@Composable private fun Details(full: FullMessage, dates: MailDates, onPerson: (Address) -> Unit, modifier: Modifier) { // app.js detailsHtml
    val c = Rk.colors; val replyTo = full.replyTo.filter { !it.address.equals(full.from.address, ignoreCase = true) }
    val rows = buildList {
        add(stringResource(R.string.reader_headers_from) to listOf(full.from))
        if (full.to.isNotEmpty()) add(stringResource(R.string.reader_headers_to) to full.to)
        if (full.cc.isNotEmpty()) add(stringResource(R.string.reader_headers_cc) to full.cc)
        if (full.bcc.isNotEmpty()) add(stringResource(R.string.reader_headers_bcc) to full.bcc)
        if (replyTo.isNotEmpty()) add(stringResource(R.string.reader_headers_reply_to) to replyTo)
    }
    SpacedColumn(6.dp, modifier.fillMaxWidth().background(c.panel2, Rk.shapes.card).padding(horizontal = 12.dp, vertical = 10.dp)) {
        for ((label, people) in rows) DetailRow(label) {
            Column { for (a in people) Text(a.display(), style = Rk.type.text12_5, color = c.text,
                modifier = Modifier.rkClickable(Rk.shapes.chip) { onPerson(a) }) }
        }
        DetailRow(stringResource(R.string.reader_headers_date)) {
            SelectionContainer { Text(dates.longDate(full.date), style = Rk.type.text12_5, color = c.text) } }
    }
}
@Composable private fun DetailRow(label: String, value: @Composable () -> Unit) {
    Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        EllipsizedText(label, Rk.type.text12_5, Rk.colors.text3, Modifier.width(72.dp))
        Box(Modifier.weight(1f)) { value() }
    }
}
@Composable internal fun BottomBar(app: AppViewModel, m: MessageSummary) {
    val c = Rk.colors; val hub = app.services.agents
    val agents by hub.agents.collectAsStateWithLifecycle(); val agentSettings by app.services.agentSettings.settings.collectAsStateWithLifecycle()
    val rows by hub.conversations.collectAsStateWithLifecycle()
    val ref = remember(m.id) { MessageRef(m.id, m.messageId, m.accountId, m.subject, m.from, m.date, inReplyTo = m.inReplyTo) }
    val existing by produceState<Conversation?>(null, m.id, rows) { value = runCatching { hub.findFor(ref) }.getOrNull() }
    val agentId = existing?.agent ?: agentSettings.defaultAgent
    val name = agents.firstOrNull { it.id == agentId }?.name?.ifBlank { null } ?: runCatching { hub.agentName(agentId) }.getOrDefault(agentId)
    val chatAbout = stringResource(R.string.mail_agent_chat_about, name); val row = existing?.let { e -> rows.firstOrNull { it.id == e.id } }
    val news = if (row == null) null else if (row.waiting) NewsTone.WAITING else if (row.unread != Unread.NONE) NewsTone.UNREAD else null
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val pillMax = (maxWidth - BottomBarReserved).coerceIn(56.dp, 180.dp)
        CenteredRow(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(start = 6.dp, end = 10.dp)) {
            CenteredRow(Modifier.weight(1f)) {
                RkToolbarButton(stringResource(R.string.composer_titles_reply), RukooIcons.Reply,
                    onClick = { app.interacted(Pane.READER); app.reply(m.id, ReplyKind.REPLY) },
                    modifier = Modifier.weight(1f, fill = false), collapsible = true)
                RkIconButton(RukooIcons.ReplyAll, stringResource(R.string.composer_titles_reply_all), onClick = { app.reply(m.id, ReplyKind.REPLY_ALL) })
                RkIconButton(RukooIcons.Forward, stringResource(R.string.composer_titles_forward), onClick = { app.reply(m.id, ReplyKind.FORWARD) })
            }
            val prev = app.neighbour(m.id, -1); val next = app.neighbour(m.id, 1) // in the thumb's corner, the way the list runs: up is newer
            RkIconButton(RukooIcons.Up, stringResource(R.string.reader_navigation_previous), enabled = prev != null, onClick = { prev?.let(app::openMessage) })
            RkIconButton(RukooIcons.Down, stringResource(R.string.reader_navigation_next), enabled = next != null, onClick = { next?.let(app::openMessage) })
            Spacer(Modifier.width(8.dp))
            Box {
                RkPillButton(name, onClick = { app.openChat(existing?.id, m.id) }, kind = RkPillKind.SECONDARY, icon = RukooIcons.Sparkle,
                    modifier = Modifier.widthIn(max = pillMax).semantics { contentDescription = chatAbout })
                if (news != null) NewsDot(news, ring = c.panel, modifier = Modifier.align(Alignment.TopEnd).offset(x = (-6).dp, y = 6.dp))
            }
        }
    }
}
private val BottomBarReserved = 6.dp + 10.dp + 48.dp * 5 + 8.dp // the bar's padding, five 48dp buttons and the gap before the pill
@Composable internal fun SourceSheet(app: AppViewModel, id: String, onDismiss: () -> Unit) { // the headers, instead of desktop's Export as .eml
    val c = Rk.colors
    val text by produceState<String?>(null, id) {
        value = runCatching {
            val raw = app.services.mail.rawSource(id)
            withContext(Dispatchers.Default) {
                val all = String(raw, Charsets.ISO_8859_1)
                val end = all.indexOf("\r\n\r\n").takeIf { it >= 0 } ?: all.indexOf("\n\n").takeIf { it >= 0 } ?: all.length
                all.substring(0, end).take(40_000)
            }
        }.getOrElse { it.message ?: it.javaClass.simpleName }
    }
    RkBottomSheet(onDismissRequest = onDismiss, title = stringResource(R.string.reader_source_show)) {
        Box(Modifier.fillMaxWidth().heightIn(min = 120.dp, max = 520.dp).padding(horizontal = 16.dp, vertical = 8.dp)) {
            val t = text
            if (t == null) LoadingBar()
            else SelectionContainer(Modifier.verticalScroll(rememberScrollState())) { Text(t, style = Rk.type.mono.lineHeight(1.5f), color = c.text2) }
        }
    }
}
@Composable internal fun MultiSummary(app: AppViewModel, checked: List<String>) { // app.js:1910-1924
    val c = Rk.colors; val mail = app.services.mail
    val list by produceState(emptyList<MessageSummary>(), checked) { value = checked.mapNotNull { runCatching { mail.summary(it) }.getOrNull() } }
    val ui = app.mailUi; val anyUnread = list.any { it.unread }
    val canArchive = list.any { mail.archiveFolder(it.accountId) != null && it.role != FolderRole.ARCHIVE && it.role != FolderRole.ALL }
    Column(Modifier.fillMaxSize().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        Box(Modifier.size(width = 72.dp, height = 60.dp)) {
            for (i in 2 downTo 0) Box(Modifier.align(Alignment.Center).offset(x = (i * 6).dp, y = (-i * 6).dp).size(width = 56.dp, height = 40.dp)
                .alpha(1f - i * 0.25f).background(c.panel2, Rk.shapes.card).border(1.dp, c.border, Rk.shapes.card))
        }
        Spacer(Modifier.height(14.dp))
        Text(pluralStringResource(R.plurals.mailbox_selection_summary, checked.size, checked.size), style = Rk.type.text14.semibold, color = c.text2)
        Spacer(Modifier.height(14.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            RkToolbarButton(stringResource(if (anyUnread) R.string.mailbox_message_read else R.string.mailbox_filters_unread),
                if (anyUnread) RukooIcons.MailOpen else RukooIcons.MarkUnread, onClick = { ui.setUnread(list, !anyUnread) })
            RkToolbarButton(stringResource(R.string.common_actions_move), RukooIcons.Move, onClick = { ui.pickFolder(list) })
            if (canArchive) RkToolbarButton(stringResource(R.string.common_actions_archive), RukooIcons.Archive, onClick = { ui.archive(list) })
            RkToolbarButton(stringResource(R.string.common_actions_delete), RukooIcons.Trash, danger = true, onClick = { ui.delete(list) })
        }
        Spacer(Modifier.height(8.dp)); RkLinkButton(stringResource(R.string.mailbox_selection_clear), onClick = app::clearChecked)
    }
}
@Composable fun ReaderAttachments(mail: MailEngine, messageId: String, list: List<AttachmentInfo>, toasts: RkToastState, modifier: Modifier = Modifier) {
    if (list.isEmpty()) return
    val c = Rk.colors; val context = LocalContext.current
    val locale = LocalConfiguration.current.locales[0]; val scope = rememberCoroutineScope()
    var open by rememberSaveable(messageId) { mutableStateOf(true) }
    val noApp = stringResource(R.string.reader_attachments_no_app); val risky = stringResource(R.string.reader_attachments_risky)
    fun withFile(a: AttachmentInfo, use: (Uri) -> Unit) = scope.launch {
        try { val file = mail.attachmentFile(messageId, a.index); use(FileProvider.getUriForFile(context, "${context.packageName}.files", file)) }
        catch (e: Exception) { toasts.showError(e.message ?: e.javaClass.simpleName) }
    }
    val share: (AttachmentInfo) -> Unit = { a -> withFile(a) { uri -> shareFile(context, uri, a) } }
    val view: (AttachmentInfo) -> Unit = { a ->
        if (Attachments.isRisky(a.filename)) toasts.showError(risky) else withFile(a) { uri -> if (!viewFile(context, uri, a)) toasts.showError(noApp) }
    }
    SpacedColumn(8.dp, modifier) {
        if (list.size > 1) CenteredRow(Modifier.heightIn(min = 40.dp).rkClickable(Rk.shapes.control) { open = !open }.padding(end = 8.dp), gap = 6.dp) {
            ExpandChevron(open, size = 14.dp, tint = c.text3)
            Text(pluralStringResource(R.plurals.reader_attachments_count, list.size, list.size), style = Rk.type.text12_5.semibold, color = c.text2)
            Text(MailDates.fileSize(list.sumOf { it.size }, locale), style = Rk.type.text12_5.tabular, color = c.text3)
        }
        if (open || list.size == 1) BoxWithConstraints(Modifier.fillMaxWidth()) {
            val columns = (maxWidth / 230.dp).toInt().coerceIn(1, 3) // columns of at least 230dp (styles.css:1816-1951)
            SpacedColumn(8.dp) {
                for (rowItems in list.chunked(columns)) Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    for (a in rowItems) AttachmentCard(a, locale, onOpen = { view(a) }, onShare = { share(a) }, modifier = Modifier.weight(1f))
                    repeat(columns - rowItems.size) { Box(Modifier.weight(1f)) }
                }
            }
        }
    }
}
@Composable private fun AttachmentCard(a: AttachmentInfo, locale: java.util.Locale, onOpen: () -> Unit, onShare: () -> Unit, modifier: Modifier) {
    val c = Rk.colors; val shape = Rk.shapes.card
    val kind = Attachments.kindOf(a.filename)
    CenteredRow(modifier.background(c.panel2, shape).border(1.dp, c.border, shape)
        .rkClickable(shape, onClickLabel = stringResource(R.string.reader_attachments_open, a.filename), onClick = onOpen)
        .padding(start = 7.dp, top = 6.dp, bottom = 6.dp, end = 2.dp), gap = 10.dp) {
        Box(Modifier.size(34.dp).background(TILE_COLORS[kind.kind] ?: FileTileColors.default, RoundedCornerShape(7.dp)), contentAlignment = Alignment.Center) {
            Text(kind.label, style = Rk.type.text11.weight(750).copy(fontSize = Rk.type.text11.fontSize * 0.86f), color = Color.White, maxLines = 1)
        }
        Column(Modifier.weight(1f)) {
            EllipsizedText(a.filename, Rk.type.text12_5.medium, c.text, maxLines = 2)
            Text(MailDates.fileSize(a.size, locale), style = Rk.type.text11_5.tabular, color = c.text3, maxLines = 1)
        }
        RkIconButton(RukooIcons.Export, stringResource(R.string.reader_attachments_share, a.filename), onClick = onShare, size = RkIconButtonSize.SMALL)
    }
}
private val TILE_COLORS = mapOf("pdf" to FileTileColors.pdf, "doc" to FileTileColors.doc, "sheet" to FileTileColors.sheet, "slides" to FileTileColors.slides,
    "image" to FileTileColors.image, "archive" to FileTileColors.archive, "cal" to FileTileColors.calendar, "mail" to FileTileColors.mail)
private fun viewFile(context: Context, uri: Uri, a: AttachmentInfo): Boolean {
    val intent = Intent(Intent.ACTION_VIEW).setDataAndType(uri, Attachments.viewType(a.filename, a.contentType)).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    return try { context.startActivity(Intent.createChooser(intent, a.filename).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)); true }
    catch (_: ActivityNotFoundException) { false }
}
private fun shareFile(context: Context, uri: Uri, a: AttachmentInfo) {
    val intent = Intent(Intent.ACTION_SEND).setType(Attachments.viewType(a.filename, a.contentType)).putExtra(Intent.EXTRA_STREAM, uri)
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    intent.clipData = ClipData.newRawUri(a.filename, uri)
    runCatching { context.startActivity(Intent.createChooser(intent, a.filename)) }
}
@SuppressLint("SetJavaScriptEnabled") @Composable
fun MailBody(html: String, isHtml: Boolean, light: Boolean, darkEmails: Boolean, label: String, onLink: (Uri) -> Unit, modifier: Modifier = Modifier) {
    val doc by produceState(MailFrame.cached(html, isHtml, light, darkEmails), html, isHtml, light, darkEmails) {
        value = MailFrame.cached(html, isHtml, light, darkEmails) ?: withContext(Dispatchers.Default) {
            runCatching { MailFrame.documentCached(html, isHtml, light, darkEmails) }.getOrElse { MailFrame.unprocessed(html, light) }
        }
    }
    val fontScale = LocalDensity.current.fontScale; val current = doc ?: return LoadingBar(modifier)
    AndroidView(modifier = modifier.fillMaxWidth().semantics { contentDescription = label }, factory = { context -> mailWebView(context) },
        update = { view ->
            view.settings.textZoom = (fontScale * 100).toInt()
            view.webViewClient = LinkClient(onLink)
            if (view.tag != current) { view.tag = current; view.loadDataWithBaseURL(null, current, "text/html", "utf-8", null) }
        }, onRelease = { it.destroy() })
}
private fun mailWebView(context: Context): WebView = WebView(context).apply {
    setBackgroundColor(AndroidColor.TRANSPARENT)
    isVerticalScrollBarEnabled = false; isHorizontalScrollBarEnabled = false
    settings.apply {
        javaScriptEnabled = false; allowFileAccess = false
        allowContentAccess = false; domStorageEnabled = false
        setGeolocationEnabled(false); setSupportMultipleWindows(false)
        javaScriptCanOpenWindowsAutomatically = false; mediaPlaybackRequiresUserGesture = true
        cacheMode = WebSettings.LOAD_DEFAULT
        useWideViewPort = true; loadWithOverviewMode = true // fit wide mail to the phone; mail that fits keeps its size
        setSupportZoom(false); builtInZoomControls = false
        displayZoomControls = false
        if (Build.VERSION.SDK_INT >= 33) isAlgorithmicDarkeningAllowed = false // Rukoo recolors mail for dark mode itself (MailFrame)
    }
}
private class LinkClient(private val onLink: (Uri) -> Unit) : WebViewClient() {
    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        val url = request.url
        if (url.scheme == "about" || (url.scheme == null && url.fragment != null)) return true // in-page anchors; the document is about:blank
        if (request.hasGesture() || request.isForMainFrame) onLink(url)
        return true
    }
}
fun openMailLink(context: Context, uri: Uri, compose: (String) -> Unit) {
    when (uri.scheme?.lowercase()) {
        "mailto" -> compose(uri.toString())
        "http", "https" -> openInBrowser(context, uri)
    }
}
fun openInBrowser(context: Context, uri: Uri) {
    try { CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(context, uri) }
    catch (_: ActivityNotFoundException) { runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } }
}
@Composable fun LoadingBar(modifier: Modifier = Modifier) { // styles.css:1961-1975
    val accent = Rk.colors.accent; val reduced = Rk.motion.reduced
    val sweep by rememberInfiniteTransition(label = "loading").animateFloat(initialValue = -0.4f, targetValue = 1.4f,
        animationSpec = infiniteRepeatable(tween(1000, easing = LinearEasing), RepeatMode.Restart), label = "sweep")
    Box(modifier.fillMaxWidth().height(2.dp).background(accent.copy(alpha = 0.15f)).drawBehind {
        if (reduced) drawRect(accent.copy(alpha = 0.6f)) else {
            val x = size.width * sweep
            drawRect(Brush.horizontalGradient(listOf(Color.Transparent, accent, Color.Transparent), startX = x - size.width * 0.3f,
                endX = x + size.width * 0.3f), topLeft = Offset.Zero)
        }
    })
}
/** The document the reader's WebView shows, ported from desktop's mailframe.js (frameDoc and clearCanvas). */
object MailFrame {
    private data class Key(val html: String, val isHtml: Boolean, val light: Boolean, val darkEmails: Boolean)
    private val recent = object : LinkedHashMap<Key, String>(16, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<Key, String>?) = size > 6 // the reader comes back with a new WebView
    }
    fun cached(html: String, isHtml: Boolean, light: Boolean, darkEmails: Boolean): String? =
        synchronized(recent) { recent[Key(html, isHtml, light, darkEmails)] }
    fun documentCached(html: String, isHtml: Boolean, light: Boolean, darkEmails: Boolean): String = cached(html, isHtml, light, darkEmails)
        ?: document(html, isHtml, light, darkEmails).also { doc -> synchronized(recent) { recent[Key(html, isHtml, light, darkEmails)] = doc } }
    fun document(html: String, isHtml: Boolean, light: Boolean, darkEmails: Boolean): String {
        val invert = !light && darkEmails && isHtml; val textColor = if (light || invert) "#15171c" else "#e6e8ee"
        val link = if (invert) "#1a5fd0" else if (light) "#2f63c8" else "#8ab0ff"; val scheme = if (light || invert) "light" else "dark"
        val invertCss = if (!invert) "" else "[data-rukoo-mail]{filter:invert(1) hue-rotate(180deg);background:#e2e3e8}\n" +
            "img,picture,video,svg,[style*=\"background-image\"]:not([data-rukoo-canvas]),[background]{filter:invert(1) hue-rotate(180deg)}"
        val doc = """<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<style>
html,body{background:transparent}
html{color-scheme:$scheme}
body{margin:0;padding:0 2px 8px;font:14.5px/1.6 'Segoe UI',system-ui,sans-serif;overflow-wrap:anywhere}
[data-rukoo-mail]{color:$textColor}
a{color:$link}
img{max-width:100%;height:auto}
pre{white-space:pre-wrap}
blockquote{border-left:3px solid rgba(128,128,128,.45);margin:0 0 0 2px;padding-left:12px}
$invertCss
</style></head><body><div data-rukoo-mail>$html</div></body></html>"""
        val parsed = Jsoup.parse(doc); val wrapper = parsed.selectFirst("[data-rukoo-mail]") ?: parsed.body()
        liftBody(parsed.body(), wrapper); defuse(parsed)
        if (isHtml) runCatching { clearCanvas(wrapper) } // cosmetic; mail it can't make sense of keeps its own colours
        parsed.outputSettings().prettyPrint(false) // pretty printing collapses the lines of white-space:pre-wrap text, which plain-text mail is
        return parsed.outerHtml()
    }
    fun unprocessed(html: String, light: Boolean): String =
        "<!doctype html><html><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width\">" +
            "<style>html,body{background:transparent}body{margin:0;padding:0 2px 8px;color:${if (light) "#15171c" else "#e6e8ee"};" +
            "font:14.5px/1.6 system-ui,sans-serif;white-space:pre-wrap;overflow-wrap:anywhere}</style></head><body>" + escapeText(html) + "</body></html>"
    private fun escapeText(text: String): String = text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;")
    private fun liftBody(body: Element, wrapper: Element) {
        val css = StringBuilder()
        body.attr("bgcolor").takeIf { it.isNotBlank() }?.let { css.append("background-color:").append(it.trim()).append(';') }
        body.attr("text").takeIf { it.isNotBlank() }?.let { css.append("color:").append(it.trim()).append(';') }
        body.attr("background").takeIf { it.isNotBlank() && !it.contains('"') }?.let { css.append("background-image:url(\"").append(it.trim()).append("\");") }
        body.attr("style").takeIf { it.isNotBlank() }?.let { css.append(it.trim().trimEnd(';')).append(';') }
        if (css.isNotEmpty()) wrapper.attr("style", css.toString())
        for (key in body.attributes().asList().map { it.key }) body.removeAttr(key)
    }
    // JavaScript is off in the WebView; this keeps forms, frames and refreshes out too (desktop's sanitizeHtml, mailutil.js:184-192).
    private fun defuse(doc: Document) {
        doc.select("script, iframe, object, embed, frame, frameset, applet, base, meta[http-equiv]").remove(); doc.select("form").unwrap()
        for (el in doc.getAllElements()) for (name in el.attributes().asList().map { it.key }) {
            val lower = name.lowercase()
            if (lower.startsWith("on")) el.removeAttr(name)
            if ((lower == "href" || lower == "src" || lower == "action") &&
                el.attr(name).trim().lowercase().let { it.startsWith("javascript:") || it.startsWith("vbscript:") }) el.attr(name, "#")
        }
    }
    private val SKIP = setOf("style", "script", "meta", "link", "title")
    fun clearCanvas(root: Element) {
        val chain = mutableListOf(root); var el: Element = root
        for (depth in 0 until 5) {
            val kids = el.children().filter { it.tagName().lowercase() !in SKIP }
            if (kids.size != 1 || !spans(kids[0])) break
            el = kids[0]; chain.add(el)
        }
        for (node in chain) {
            if (!neutral(backgroundOf(node) ?: continue)) continue
            val style = node.attr("style") // a canvas with a real image stays under the rule that turns images back in dark mode
            if (!style.contains("url(", ignoreCase = true) && !node.hasAttr("background")) node.attr("data-rukoo-canvas", "")
            node.attr("style", (if (style.isBlank()) "" else style.trimEnd().trimEnd(';') + ";") + "background-color:transparent !important")
            node.removeAttr("bgcolor")
        }
    }
    private val WIDTH_STYLE = Regex("(?:^|;)\\s*width\\s*:\\s*([^;]+)", RegexOption.IGNORE_CASE)
    private fun spans(el: Element): Boolean {
        val width = (WIDTH_STYLE.find(el.attr("style"))?.groupValues?.get(1) ?: el.attr("width")).trim()
        return if (width.isNotEmpty()) width.replace(" ", "").startsWith("100%") else el.tagName().lowercase() != "table"
    }
    private val BG_STYLE = Regex("(?:^|;)\\s*background(?:-color)?\\s*:\\s*([^;]+)", RegexOption.IGNORE_CASE)
    private fun backgroundOf(el: Element): IntArray? = BG_STYLE.findAll(el.attr("style")).lastOrNull()?.groupValues?.get(1)?.let(::parseColor)
        ?: el.attr("bgcolor").takeIf { it.isNotBlank() }?.let(::parseColor)
    private val HEX = Regex("#([0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\\b")
    private val RGB = Regex("rgba?\\(\\s*(\\d+)\\s*,\\s*(\\d+)\\s*,\\s*(\\d+)\\s*(?:,\\s*([\\d.]+)\\s*)?\\)", RegexOption.IGNORE_CASE)
    private val NAMED = mapOf("white" to intArrayOf(255, 255, 255, 255), "whitesmoke" to intArrayOf(245, 245, 245, 255),
        "snow" to intArrayOf(255, 250, 250, 255), "ghostwhite" to intArrayOf(248, 248, 255, 255))
    private val NAME = Regex("\\b(whitesmoke|ghostwhite|white|snow)\\b", RegexOption.IGNORE_CASE)
    internal fun parseColor(value: String): IntArray? {
        HEX.find(value)?.let { m ->
            val h = m.groupValues[1]; val full = if (h.length <= 4) h.map { "$it$it" }.joinToString("") else h
            val alpha = if (full.length == 8) full.substring(6, 8).toInt(16) else 255
            return intArrayOf(full.substring(0, 2).toInt(16), full.substring(2, 4).toInt(16), full.substring(4, 6).toInt(16), alpha)
        }
        RGB.find(value)?.let { m ->
            fun channel(s: String) = s.toIntOrNull()?.takeIf { it in 0..255 }
            val r = channel(m.groupValues[1]) ?: return null; val g = channel(m.groupValues[2]) ?: return null
            val b = channel(m.groupValues[3]) ?: return null
            val alpha = if (m.groupValues[4].isEmpty()) 255 else m.groupValues[4].toFloatOrNull()?.coerceIn(0f, 1f)?.let { (it * 255).toInt() } ?: return null
            return intArrayOf(r, g, b, alpha)
        }
        return NAME.find(value)?.let { NAMED[it.value.lowercase()] }
    }
    internal fun neutral(c: IntArray): Boolean = c[3] != 0 && minOf(c[0], c[1], c[2]).let { min -> min >= 225 && maxOf(c[0], c[1], c[2]) - min <= 14 }
}
data class AttachmentKind(val label: String, val kind: String)
object Attachments {
    private val KINDS = mapOf("pdf" to "pdf", "doc" to "doc", "docx" to "doc", "odt" to "doc", "rtf" to "doc", "txt" to "doc",
        "xls" to "sheet", "xlsx" to "sheet", "csv" to "sheet", "ods" to "sheet", "ppt" to "slides", "pptx" to "slides", "key" to "slides",
        "png" to "image", "jpg" to "image", "jpeg" to "image", "gif" to "image", "webp" to "image", "heic" to "image", "svg" to "image",
        "zip" to "archive", "rar" to "archive", "7z" to "archive", "gz" to "archive", "ics" to "cal", "eml" to "mail", "msg" to "mail")
    fun kindOf(name: String): AttachmentKind {
        val ext = Regex("\\.([a-z0-9]{1,5})$", RegexOption.IGNORE_CASE).find(name)?.groupValues?.get(1)?.lowercase().orEmpty()
        return AttachmentKind(if (ext.isEmpty()) "FILE" else ext.uppercase().take(4), KINDS[ext] ?: "other")
    }
    // Desktop's RISKY list (files.js:7) plus Android's own installers: these are shared, never opened from mail.
    private val RISKY = Regex(
        "\\.(apk|apks|xapk|aab|dex|dmg|pkg|mpkg|command|tool|terminal|scpt|scptd|applescript|workflow|app|prefpane|fileloc|inetloc|webloc|" +
            "exe|bat|cmd|com|scr|pif|lnk|url|hta|js|jse|vbs|vbe|wsf|wsh|ps1|psm1|psd1|msi|msp|mst|reg|cpl|jar|appref-ms|application|gadget|" +
            "inf|scf|sct|chm|iso|img|vhd|vhdx|msc|xll|library-ms|settingcontent-ms|sh|bash|zsh|fish|ksh|csh|desktop|appimage|run)$", RegexOption.IGNORE_CASE)
    fun isRisky(name: String): Boolean = RISKY.containsMatchIn(name.trim())
    private val MIME = mapOf("pdf" to "application/pdf", "png" to "image/png", "jpg" to "image/jpeg", "jpeg" to "image/jpeg", "gif" to "image/gif",
        "webp" to "image/webp", "txt" to "text/plain", "csv" to "text/csv", "ics" to "text/calendar", "doc" to "application/msword",
        "docx" to "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "xls" to "application/vnd.ms-excel",
        "xlsx" to "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "ppt" to "application/vnd.ms-powerpoint",
        "pptx" to "application/vnd.openxmlformats-officedocument.presentationml.presentation", "zip" to "application/zip", "eml" to "message/rfc822")
    fun viewType(name: String, contentType: String): String = contentType.substringBefore(';').trim().lowercase()
        .takeIf { it.isNotEmpty() && it != "application/octet-stream" } ?: MIME[kindOf(name).label.lowercase()] ?: "application/octet-stream"
}
