// Ported in part from Beautiful UI (beautifului.dev), MIT License, Copyright (c) 2026 Shane Levine, through
// Rukoo's desktop src/renderer/agent/bui.js and agent.css.
// Ported in part from Beautiful UI (beautifului.dev), MIT License, Copyright (c) 2026 Shane Levine, through
// Rukoo's desktop src/renderer/agent/bui.js (chatComposer) and agent.css.
// Ported in part from Beautiful UI (beautifului.dev), MIT License, Copyright (c) 2026 Shane Levine, through
// Rukoo's desktop src/renderer/agent/bui.js (attachmentChip) and agent.css (.bui-entity__badge--file).
// Ported from dudan's ui/components/Markdown.kt (MIT, same author), without OpenUI, in Rukoo's style and with
// desktop bui.js's rules: links only for http, https and mailto, headings as bold lines, single line breaks kept.
@file:OptIn(ExperimentalLayoutApi::class)
package nl.bvdm.rukoo.ui.agent

import org.commonmark.node.Text as MdText
import android.util.LruCache
import androidx.activity.compose.*
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.shape.*
import androidx.compose.foundation.text.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.*
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.*
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.key.*
import androidx.compose.ui.layout.*
import androidx.compose.ui.platform.*
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.input.*
import androidx.compose.ui.text.style.*
import androidx.compose.ui.unit.*
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import java.io.File
import java.text.NumberFormat
import java.util.EnumSet
import kotlin.math.max
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.flowOf
import nl.bvdm.rukoo.R
import nl.bvdm.rukoo.agents.*
import nl.bvdm.rukoo.agents.model.*
import nl.bvdm.rukoo.core.*
import nl.bvdm.rukoo.mail.MailEngine
import nl.bvdm.rukoo.ui.ComposerState
import nl.bvdm.rukoo.ui.components.*
import nl.bvdm.rukoo.ui.icons.*
import nl.bvdm.rukoo.ui.mail.MailDates
import nl.bvdm.rukoo.ui.root.*
import nl.bvdm.rukoo.ui.settings.SettingsRoutes
import nl.bvdm.rukoo.ui.theme.*
import org.commonmark.ext.gfm.strikethrough.*
import org.commonmark.ext.gfm.tables.*
import org.commonmark.node.*
import org.commonmark.node.Paragraph
import org.commonmark.parser.*
import org.nibor.autolink.*

private fun localStateSaver(chatOpen: () -> Boolean) = Saver<MutableState<ChatLocal>, String>(
    save = { RukooJson.encodeToString(ChatLocal.serializer(), if (chatOpen()) it.value else it.value.copy(lookedUpFor = null, keepFor = null)) },
    restore = { mutableStateOf(runCatching { RukooJson.decodeFromString(ChatLocal.serializer(), it) }.getOrDefault(ChatLocal())) })
private suspend fun loadRef(mail: MailEngine, id: String, full: Boolean): MessageRef? {
    val s = orNullUnlessCancelled { mail.summary(id) } ?: return null
    val ref = MessageRef(s.id, s.messageId, s.accountId, s.subject, s.from, s.date.takeIf { it > 0 }, inReplyTo = s.inReplyTo)
    if (!full) return ref
    val message = orNullUnlessCancelled { mail.fullMessage(id) } ?: return ref
    return ref.copy(unsubscribe = message.unsubscribe != null, references = message.references.takeLast(50).ifEmpty { null })
}
private suspend fun <T> quietly(block: suspend () -> T): T? = try { block() } catch (e: CancellationException) { throw e } catch (_: Exception) { null }
/** The agent chat (desktop panel.js): a header with the agent and the chat's title, the transcript or the empty chat, and the input. */
@Composable fun ChatPane(app: AppViewModel, conversationId: String?, emailId: String?, modifier: Modifier = Modifier) {
    val services = app.services; val hub = services.agents
    val c = Rk.colors; val nav by app.state.collectAsStateWithLifecycle()
    val flow = remember(conversationId) { conversationId?.let { hub.conversation(it) } ?: flowOf(null) }
    // Whether the chat has answered yet: a chat that takes a moment shows the loader instead of the empty chat.
    val (loaded, conversation) = produceState<Pair<Boolean, Conversation?>>(false to null, flow) { flow.collect { value = true to it } }.value
    val agents by hub.agents.collectAsStateWithLifecycle(); val rows by hub.conversations.collectAsStateWithLifecycle()
    val agentSettings by services.agentSettings.settings.collectAsStateWithLifecycle()
    val composer by services.composer.state.collectAsStateWithLifecycle(); val saver = remember(app) { localStateSaver { app.state.value.chatOpen } }
    val local = rememberSaveable(saver = saver) { mutableStateOf(ChatLocal()) }
    val input = rememberSaveable(stateSaver = TextFieldValue.Saver) { mutableStateOf(TextFieldValue()) }
    val email by produceState<MessageRef?>(null, emailId) {
        value = null; if (emailId == null) return@produceState
        value = loadRef(services.mail, emailId, full = false); loadRef(services.mail, emailId, full = true)?.let { value = it }
    }
    val defaultAgent = agentSettings.defaultAgent.takeIf { id -> agents.any { it.id == id } }
        ?: agents.firstOrNull { it.enabled }?.id ?: agentSettings.defaultAgent
    val agentId = conversation?.agent ?: local.value.agent?.takeIf { id -> agents.any { it.id == id } } ?: defaultAgent
    val descriptor = agents.firstOrNull { it.id == agentId }; val agentName = descriptor?.name ?: hub.agentName(agentId)
    val agentState = descriptor?.effectiveState() ?: AgentState.UNKNOWN; val blocked = AgentText.blocked(agentState)
    val nameOf: (String?) -> String = { id -> agents.firstOrNull { it.id == id }?.name ?: id?.let(hub::agentName) ?: agentName }
    var modelsTick by remember { mutableIntStateOf(0) }
    val models by produceState<Pair<String, ModelOptions?>>("" to null, agentId, modelsTick, blocked) {
        value = agentId to null; if (!blocked) value = agentId to quietly { hub.models(agentId, refresh = modelsTick > 0) }
    }
    var skillsTick by remember { mutableIntStateOf(0) }
    val ownSkills by produceState<Pair<String, OwnSkills?>>("" to null, agentId, skillsTick, blocked) {
        if (value.first != agentId) value = agentId to null
        if (!blocked) value = agentId to quietly { hub.ownSkills(agentId, refresh = skillsTick > 0) }
    }
    val modelList = models.second?.takeIf { models.first == agentId }; val skillList = ownSkills.second?.takeIf { ownSkills.first == agentId }
    val related by produceState<RelatedChat?>(null, conversationId, email) {
        val ref = email; value = if (conversationId == null && ref != null) quietly { hub.relatedFor(ref) } else null
    }
    val scope = rememberCoroutineScope(); val toast = LocalRkToast.current
    val context = LocalContext.current; val uri = LocalUriHandler.current
    // Files on their way in belong to the activity, so a copy under way when this pane goes still reaches the input.
    val staging: ChatStaging = viewModel { ChatStaging(hub = { app.services.agents }) }
    val controller = remember(app) {
        ChatController(app, scope, toast, { context.resources }, local, input, ChatFileAccess { context }, staging) { url -> runCatching { uri.openUri(url) } }
    }
    controller.snapshot = ChatSnapshot(conversation, emailId, email, agentId, agentName, blocked, modelList, nav.openMessageId)
    // An email that has its own chat opens that chat (desktop sync()); New chat and agent switches mark it as looked up.
    LaunchedEffect(conversationId, emailId, email?.id) {
        val ref = email ?: return@LaunchedEffect
        if (conversationId != null || ref.id != emailId || local.value.lookedUpFor == emailId) return@LaunchedEffect
        local.value = local.value.copy(lookedUpFor = emailId); val found = quietly { hub.findFor(ref) }
        if (found != null && app.state.value.chatOpen && app.state.value.chatConversationId == null) app.openChat(found.id, emailId)
    }
    // "Add to chat", taken after the composition that shows the chat they were added for, so its own email isn't added again.
    val offered by app.chatEmails.collectAsStateWithLifecycle()
    LaunchedEffect(offered) {
        if (offered.isEmpty()) return@LaunchedEffect; val ids = app.takeChatEmails()
        // Added to a started chat, the emails go to that chat: the reader showing the first of them is no reason to follow it.
        if (conversationId != null && ids.firstOrNull() == app.state.value.openMessageId) local.value = local.value.copy(keepFor = ids.first())
        controller.attachments.addEmails(ids)
    }
    val staged by staging.results.collectAsStateWithLifecycle()
    LaunchedEffect(staged) { if (staged.isNotEmpty()) controller.attachments.takeFiles(staging.take()) }
    val adding by staging.adding.collectAsStateWithLifecycle(); val picking by staging.picking.collectAsStateWithLifecycle()
    LaunchedEffect(conversation?.id, conversation?.continued?.size, emailId, email?.id) { controller.attachments.dropEmailsInChat() }
    // Two panes: the chat follows the email in the reader beside it, unless the chat opened that email itself.
    val openId = nav.openMessageId; val seenOpen = remember { mutableStateOf(openId) }
    LaunchedEffect(openId) {
        val before = seenOpen.value; seenOpen.value = openId
        if (!app.twoPane || openId == null || openId == before) return@LaunchedEffect
        val keep = local.value.keepFor; if (openId == keep) return@LaunchedEffect
        if (keep != null) local.value = local.value.copy(keepFor = null)
        val current = controller.snapshot.conversation; val own = current?.message?.id ?: emailId
        if (openId == own || current?.continued?.any { it.id == openId } == true) return@LaunchedEffect
        val followed = app.followOpened(openId) {
            val ref = loadRef(services.mail, openId, full = false) ?: return@followOpened ChatFollow.Missing
            ChatFollow.To(quietly { hub.findFor(ref) }?.id)
        }
        if (followed) local.value = local.value.copy(lookedUpFor = openId, detachedFor = null, model = null, effort = null)
    }
    // From the window itself, as RukooRoot decides the layout: the view model hears about a fold a frame later.
    val twoPane = with(LocalDensity.current) { LocalWindowInfo.current.containerSize.width.toDp() } >= TwoPaneMinWidth
    val news = agentNews(rows, conversationId)
    val subtitle = if (conversation != null) conversation.title.ifBlank { stringResource(R.string.agentui_panel_new_chat) }
        else AgentText.status(agentState).text()
    var follow by remember { mutableIntStateOf(0) }; controller.onSent = { follow++ }
    Column(modifier.fillMaxSize().background(c.bg)) {
        ChatHeader(agentName, agentState, subtitle, twoPane, showList = twoPane && nav.chatOpen && nav.twoPanes().left == Pane.READER, news = news,
            onBack = { app.back() }, onClose = app::closeChat, onNew = controller::newChat, onBell = app::openChatList, onShowList = app::showList)
        Box(Modifier.weight(1f).fillMaxWidth()) {
            var showLoader by remember(conversationId) { mutableStateOf(false) }
            LaunchedEffect(conversationId) { delay(150); showLoader = true }
            when {
                conversationId != null && !loaded ->
                    if (showLoader) LoadingState(stringResource(R.string.agentui_panel_loading), Modifier.align(Alignment.Center))
                conversation == null -> EmptyChat(controller, agentName, blocked, email = controller.contextEmail(),
                    leftOut = controller.detached() && email != null, related = related, relatedName = related?.let { nameOf(it.agent) },
                    onEditShortcuts = { app.openSettings(listOf(SettingsRoutes.AGENTS, SettingsRoutes.SHORTCUTS)) })
                else -> key(conversation.id) { Transcript(conversation, controller, nameOf, composer, skillList?.skills.orEmpty(), follow) }
            }
        }
        val contextChip: ContextChip? = when {
            conversation != null -> conversation.message?.let { ContextChip.Email(it, removable = false) }
            controller.detached() && email != null -> ContextChip.Add
            else -> email?.let { ContextChip.Email(it, removable = true) }
        }
        val openRef by produceState<MessageRef?>(null, openId) { value = openId?.let { loadRef(services.mail, it, full = false) } }
        val emailOffer = if (contextChip is ContextChip.Add && email != null) EmailOffer(email!!, putBack = true) else openRef?.takeIf { ref ->
            !ChatAttachments.inChat(PendingEmail(ref.id, ref.messageId), conversation, emailId, email, controller.detached()) &&
                local.value.emails.none { ChatAttachments.same(it, ref.id, ref.messageId) }
        }?.let { EmailOffer(it, putBack = false) }
        val newer = if (conversation == null || openId == null || conversation.message?.id == openId) null
            else conversation.continued.firstOrNull { it.id == openId }?.let { NewerChip(it.ref(), it.pending) }
        ChatInput(controller, InputModel(agentName = agentName, agentId = agentId, agents = agents,
            computers = agentSettings.computers.associate { it.pairingId to it.name }, context = contextChip, newer = newer,
            emails = local.value.emails, files = local.value.files, adding = adding, holding = adding.isNotEmpty() || picking > 0 || staged.isNotEmpty(),
            emailOffer = emailOffer, running = conversation?.status == ConversationStatus.RUNNING, blockedNote = AgentText.setup(agentState, agentName),
            models = modelList, modelsLoading = !blocked && modelList == null, model = if (conversation != null) conversation.model else local.value.model,
            effort = if (conversation != null) conversation.effort else local.value.effort, ownSkills = skillList,
            ownSkillsLoading = !blocked && skillList == null), InputActions(app::openSettings, { modelsTick++ }, { skillsTick++ }, { app.chatFocused = it }),
            stringResource(if (controller.contextEmail() != null) R.string.agentui_panel_placeholder_email else R.string.agentui_panel_placeholder, agentName))
    }
}
@Composable private fun ChatHeader(agentName: String, state: AgentState, subtitle: String, twoPane: Boolean, showList: Boolean, news: AgentNews,
    onBack: () -> Unit, onClose: () -> Unit, onNew: () -> Unit, onBell: () -> Unit, onShowList: () -> Unit) {
    val c = Rk.colors; val status = AgentText.status(state).text()
    CenteredRow(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(start = if (twoPane) 14.dp else 4.dp, end = 4.dp)) {
        if (!twoPane) RkIconButton(RukooIcons.Back, stringResource(R.string.common_actions_back), onBack)
        Monogram(agentName.firstOrNull()?.toString() ?: "?", size = 24.dp, agent = true); Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f).semantics(mergeDescendants = true) {}) {
            CenteredRow {
                EllipsizedText(agentName, Rk.type.text13.semibold, c.text, Modifier.weight(1f, fill = false))
                Spacer(Modifier.width(6.dp))
                val tone = when (state) { AgentState.READY -> DotTone.OK; AgentState.OFFLINE, AgentState.UNAUTHORIZED -> DotTone.DANGER; else -> DotTone.MUTED }
                StatusDot(tone, Modifier.semantics { contentDescription = status }, pulsing = state == AgentState.CHECKING)
            }
            EllipsizedText(subtitle, Rk.type.text12, c.text3)
        }
        if (showList) RkIconButton(RukooIcons.Inbox, stringResource(R.string.agentui_panel_show_list), onShowList, size = RkIconButtonSize.SMALL)
        BellButton(news.count, news.tone, onBell)
        RkIconButton(RukooIcons.Plus, stringResource(R.string.agentui_panel_new_chat), onNew, size = RkIconButtonSize.SMALL)
        if (twoPane) RkIconButton(RukooIcons.Close, stringResource(R.string.agentui_panel_close), onClose, size = RkIconButtonSize.SMALL)
    }
}
@Composable private fun BellButton(count: Int, tone: NewsTone?, onClick: () -> Unit) {
    val c = Rk.colors
    val label = if (count > 0) stringResource(R.string.agentui_panel_history_news, count) else stringResource(R.string.agentui_panel_history)
    if (count == 0 || tone == null) return RkIconButton(RukooIcons.Bell, label, onClick, size = RkIconButtonSize.SMALL)
    val (background, content) = if (tone == NewsTone.WAITING) c.orangeTint to c.orange else c.accentTint to c.accentInk
    Box(Modifier.minimumInteractiveComponentSize(), contentAlignment = Alignment.Center) {
        CenteredRow(Modifier.popIn(140).heightIn(min = 28.dp).background(background, Rk.shapes.pill).rkClickable(Rk.shapes.pill, onClick = onClick)
            .clearAndSetSemantics { contentDescription = label }.padding(start = 6.dp, end = 8.dp), gap = 4.dp) {
            RkIcon(RukooIcons.Bell, null, size = 16.dp, tint = content)
            Text(if (count > 99) "99+" else count.toString(), style = Rk.type.text12.medium.tabular, color = content, maxLines = 1)
        }
    }
}
/** Chats with an unseen answer or a waiting approval that aren't on screen (panel.js news()); [tone] is WAITING when any chat waits. */
data class AgentNews(val count: Int, val tone: NewsTone?)
private fun agentNews(rows: List<ConversationRow>, onScreen: String?): AgentNews {
    val news = rows.filter { (it.unread != Unread.NONE || it.waiting) && it.id != onScreen }
    return AgentNews(news.size, if (news.isEmpty()) null else if (news.any { it.waiting }) NewsTone.WAITING else NewsTone.UNREAD)
}
@Composable fun rememberAgentNews(app: AppViewModel): AgentNews {
    val rows by app.services.agents.conversations.collectAsStateWithLifecycle(); val screen by app.services.screen.state.collectAsStateWithLifecycle()
    return agentNews(rows, screen.chatConversationId)
}
@Composable fun AgentEntryButton(app: AppViewModel, emailId: String?, modifier: Modifier = Modifier, ring: Color = Rk.colors.panel) {
    val news = rememberAgentNews(app)
    RkIconButton(RukooIcons.Sparkle, stringResource(R.string.agentui_panel_entry), onClick = { app.openChat(emailId = emailId) }, modifier = modifier,
        news = news.tone, newsRing = ring)
}
// In-app notice for agents working off screen (panel.js onItem).
@Composable fun AgentToasts(app: AppViewModel) {
    val toast = LocalRkToast.current; val context = LocalContext.current
    LaunchedEffect(app) { app.services.agents.events.collect { event ->
            if (event !is HubEvent.ApprovalWaiting) return@collect
            // Only in the foreground (the notification covers the background, spec 6 §5.4), and not for the chat on screen.
            val screen = app.services.screen.state.value
            if (!(screen.foreground && screen.chatConversationId != event.conversationId)) return@collect
            toast.showToast(context.getString(R.string.agentui_panel_needs_you),
                context.getString(R.string.agentui_panel_show)) { app.openChat(event.conversationId) }
    } }
}
private enum class ChatState { WAITING, RUNNING, ERROR, UNREAD, NONE }
@Composable fun ChatListSheet(app: AppViewModel, onDismiss: () -> Unit, modifier: Modifier = Modifier) {
    val hub = app.services.agents; val rows by hub.conversations.collectAsStateWithLifecycle()
    val agents by hub.agents.collectAsStateWithLifecycle(); val nav by app.state.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope(); val toast = LocalRkToast.current
    val context = LocalContext.current; val locale = LocalConfiguration.current.locales[0]
    RkBottomSheet(onDismissRequest = onDismiss, modifier = modifier, title = stringResource(R.string.agentui_panel_history)) {
        if (rows.isEmpty()) SheetRow(stringResource(R.string.agentui_panel_no_history), onClick = {}, enabled = false) else {
            val now = System.currentTimeMillis()
            LazyColumn(Modifier.fillMaxWidth().heightIn(max = 560.dp)) { items(rows, key = { it.id }) { row ->
                val agent = agents.firstOrNull { it.id == row.agent }?.name ?: hub.agentName(row.agent)
                ChatRow(row, agent, ChatFormat.listTime(row.lastAt.takeIf { it > 0 } ?: row.updatedAt, now, locale),
                    checked = nav.chatOpen && nav.chatConversationId == row.id) {
                    scope.launch {
                        val email = newestEmail(app, row.id)
                        if (email == null && hub.get(row.id)?.message != null) toast.showToast(context.getString(R.string.agentui_panel_source_gone))
                        app.openChat(row.id, email)
                    }
                }
            } }
        }
    }
}
private suspend fun newestEmail(app: AppViewModel, conversationId: String): String? {
    val conversation = app.services.agents.get(conversationId) ?: return null
    for (ref in conversation.continued.reversed().map { it.ref() } + listOfNotNull(conversation.message)) {
        val mail = app.services.mail
        quietly { mail.summary(ref.id)?.id ?: ref.messageId?.takeIf { it.isNotBlank() }?.let { mail.findByMessageId(it, ref.accountId).firstOrNull()?.id } }
            ?.let { return it }
    }
    return null
}
@Composable private fun ChatRow(row: ConversationRow, agent: String, time: String, checked: Boolean, onClick: () -> Unit) {
    val c = Rk.colors
    val state = when {
        row.waiting -> ChatState.WAITING; row.status == ConversationStatus.RUNNING -> ChatState.RUNNING
        row.unread == Unread.ERROR -> ChatState.ERROR; row.unread == Unread.REPLY -> ChatState.UNREAD
        else -> ChatState.NONE
    }
    val what = when (state) {
        ChatState.WAITING -> stringResource(R.string.agentui_items_waiting); ChatState.RUNNING -> stringResource(R.string.agentui_panel_chat_working)
        ChatState.UNREAD -> stringResource(R.string.agentui_panel_chat_ready); ChatState.ERROR -> stringResource(R.string.agentui_panel_chat_failed)
        ChatState.NONE -> ChatFormat.plainPreview(row.preview)
    }
    CenteredRow(Modifier.fillMaxWidth().heightIn(min = 56.dp).rkClickable(RectangleShape, onClick = onClick).semantics { selected = checked }
        .padding(start = 16.dp, end = 16.dp, top = 8.dp, bottom = 8.dp), gap = 12.dp) {
        Box(Modifier.size(12.dp), contentAlignment = Alignment.Center) {
            when (state) {
                ChatState.RUNNING -> Spinner(size = 12.dp); ChatState.WAITING -> StatusDot(DotTone.BUSY, size = 7.dp)
                ChatState.ERROR -> StatusDot(DotTone.OFFLINE, size = 7.dp); ChatState.UNREAD -> StatusDot(DotTone.UNREAD, size = 7.dp)
                ChatState.NONE -> StatusDot(DotTone.NONE, size = 7.dp)
            }
        }
        Column(Modifier.weight(1f)) {
            CenteredRow(gap = 8.dp) {
                EllipsizedText(row.title.ifBlank { stringResource(R.string.agentui_panel_new_chat) }, Rk.type.text13.medium, c.text, Modifier.weight(1f))
                Text(time, style = Rk.type.text11.tabular, color = c.text3, maxLines = 1)
            }
            EllipsizedText(if (what.isBlank()) agent else "$agent · $what", Rk.type.text11_5, c.text3, Modifier.padding(top = 1.dp))
        }
        if (checked) RkIcon(RukooIcons.Check, null, size = 16.dp, tint = c.text2)
    }
}
@Composable private fun Transcript(conversation: Conversation, controller: ChatController, nameOf: (String?) -> String, composer: ComposerState?,
    skills: List<OwnSkill>, sent: Int) {
    val running = conversation.status == ConversationStatus.RUNNING; val email = conversation.message != null
    val rows = remember(conversation.items, running, email) { TranscriptModel.rows(conversation.items, running, email) }
    val listState = rememberLazyListState(); val scope = rememberCoroutineScope()
    // Follows new text unless the user scrolled up to read; then a small arrow takes them back down.
    var follow by rememberSaveable { mutableStateOf(true) }
    // Items that come in while the chat is on screen play their entry once; the rest are already there.
    val openedAt = remember { System.currentTimeMillis() - 500 }; val last = rows.size
    val agentName = nameOf(conversation.agent); LaunchedEffect(Unit) { if (follow) listState.scrollToItem(last) }
    LaunchedEffect(listState.isScrollInProgress) { if (!listState.isScrollInProgress) follow = !listState.canScrollForward }
    LaunchedEffect(sent) { if (sent > 0) { follow = true; listState.animateScrollToItem(rows.size) } }
    LaunchedEffect(listState) { snapshotFlow { listState.canScrollForward }.collect { more ->
        if (more && follow && !listState.isScrollInProgress) listState.scrollToItem(listState.layoutInfo.totalItemsCount - 1)
    } }
    LaunchedEffect(rows.size) { if (follow) listState.scrollToItem(rows.size) }
    Box(Modifier.fillMaxSize()) {
        LazyColumn(state = listState, contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 20.dp),
            verticalArrangement = Arrangement.spacedBy(Rk.spacing.transcriptGap), modifier = Modifier.fillMaxSize()) {
            items(rows, key = { it.key }, contentType = { it::class }) { row ->
                TranscriptRowView(row, conversation, controller, nameOf, agentName, composer, skills, openedAt)
            }
            item(key = "bottom") { Spacer(Modifier.height(1.dp)) }
        }
        if (!follow && listState.canScrollForward) JumpButton({ follow = true; scope.launch { listState.animateScrollToItem(rows.size) } },
            Modifier.align(Alignment.BottomCenter).padding(bottom = 10.dp))
    }
}
@Composable private fun TranscriptRowView(row: TranscriptRow, conversation: Conversation, controller: ChatController, nameOf: (String?) -> String,
    agentName: String, composer: ComposerState?, skills: List<OwnSkill>, openedAt: Long) {
    when (row) {
        is TranscriptRow.Working -> WorkingLabel(agentName, row.since)
        is TranscriptRow.Tools -> ToolRow(row, animate = (conversation.items.firstOrNull { "tools:${it.id}" == row.key }?.at ?: 0) >= openedAt)
        is TranscriptRow.Single -> {
            val item = row.item; val animate = item.at >= openedAt
            when (item) {
                is Item.User -> UserMessage(item, if (item.action == "skill") emptyList() else skills, animate,
                    sentFile = { f -> controller.attachments.sentFile(conversation.id, f.id) },
                    onOpenFile = { f -> controller.attachments.openFile(conversation.id, f) }, conversationId = conversation.id)
                is Item.Assistant -> AssistantMessage(item, controller::openLink)
                is Item.Thinking -> ThinkingBlock(item)
                is Item.Approval -> ApprovalCard(item, nameOf(item.source.takeIf { it != "rukoo" } ?: conversation.agent),
                    onChoose = { choice, failed -> controller.decide(item.id, choice, failed) }, animate = animate)
                is Item.Notice -> NoticeLine(item, agentName, if (item.undo != null) ({ failed -> controller.undoNotice(item.id, failed) }) else null, animate)
                is Item.Draft -> DraftCard(item, canUndo = DraftCards.canUndo(item, composer), onShow = { controller.showDraft(item) },
                    onUndo = { controller.undoDraft(item) }, animate = animate)
                is Item.Plan -> PlanBlock(item, controller::openLink, animate)
                is Item.Sources -> SourcesBlock(item, controller::openSource, animate)
                is Item.Tool -> Unit
            }
        }
    }
}
/** A chat that hasn't started (panel.js renderEmpty): what the agent can do, the quick actions as chips, and an offer to continue a chat. */
@Composable private fun EmptyChat(controller: ChatController, agentName: String, blocked: Boolean, email: MessageRef?, leftOut: Boolean,
    related: RelatedChat?, relatedName: String?, onEditShortcuts: () -> Unit) {
    val c = Rk.colors
    SpacedColumn(12.dp, Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 16.dp)) {
        PanelCard {
            CenteredRow(gap = 5.dp) {
                RkIcon(PanelIcons.Sparkle, null, size = 11.dp, tint = c.ink3); EllipsizedText(agentName, Rk.type.text11.medium.panel, c.ink3)
            }
            Spacer(Modifier.height(6.dp))
            val title = when {
                blocked -> stringResource(R.string.agentui_empty_setup_title, agentName)
                email != null -> stringResource(R.string.agentui_empty_title, agentName)
                else -> stringResource(R.string.agentui_empty_title_no_email, agentName)
            }
            Text(title, style = Rk.type.text14.medium.panel.lineHeight(1.4f), color = c.ink)
            val body = when {
                blocked -> stringResource(R.string.agentui_empty_setup_body, agentName)
                email != null -> stringResource(R.string.agentui_empty_body); leftOut -> stringResource(R.string.agentui_empty_body_left_out)
                else -> stringResource(R.string.agentui_empty_body_no_email)
            }
            Spacer(Modifier.height(4.dp)); Text(body, style = Rk.type.panelProse, color = c.ink2)
        }
        if (!blocked) {
            val actions = QuickActions.chips(controller.quickActions(), emailOpen = email != null, unsubscribe = email?.unsubscribe == true)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                actions.forEachIndexed { i, action ->
                    SuggestionChip(AgentText.actionLabel(action).text(), onClick = { controller.runAction(action) }, icon = PanelIcons.named(action.icon),
                        delayMs = i * 40)
                }
                EditShortcutsChip(onEditShortcuts, actions.size * 40)
            }
        }
        if (related != null && relatedName != null) {
            val locale = LocalConfiguration.current.locales[0]
            OfferRow(stringResource(R.string.agentui_panel_continue_chat), onClick = { controller.continueChat(related) },
                sub = "$relatedName · ${ChatFormat.listTime(related.updatedAt, System.currentTimeMillis(), locale)}",
                leading = { Monogram(relatedName.firstOrNull()?.toString() ?: "?", size = 20.dp, agent = true) })
        }
    }
}
@Composable private fun EditShortcutsChip(onClick: () -> Unit, delayMs: Int) {
    val c = Rk.colors; val label = stringResource(R.string.agentui_panel_edit_shortcuts)
    Box(Modifier.popIn(200, delayMs).size(32.dp).border(1.dp, c.line, CircleShape).rkClickable(CircleShape, onClick = onClick)
        .semantics { contentDescription = label }, contentAlignment = Alignment.Center) { RkIcon(PanelIcons.Sliders, null, size = 13.dp, tint = c.ink3) }
}
@Immutable sealed interface ContextChip { data class Email(val ref: MessageRef, val removable: Boolean) : ContextChip; data object Add : ContextChip }
@Immutable data class NewerChip(val ref: MessageRef, val pending: Boolean)
@Immutable data class EmailOffer(val ref: MessageRef, val putBack: Boolean)
@Immutable data class InputModel(val agentName: String, val agentId: String, val agents: List<AgentDescriptor>, val computers: Map<String, String>,
    val context: ContextChip?, val newer: NewerChip?, val emails: List<PendingEmail> = emptyList(), val files: List<PendingFile> = emptyList(),
    val adding: List<AddingFile> = emptyList(), val holding: Boolean = false, val emailOffer: EmailOffer? = null, val running: Boolean,
    val blockedNote: Txt?, val models: ModelOptions?, val modelsLoading: Boolean, val model: String?, val effort: String?,
    val ownSkills: OwnSkills?, val ownSkillsLoading: Boolean)
class InputActions(val onSetUp: () -> Unit, val onModelsOpened: () -> Unit, val onOwnSkillsOpened: () -> Unit, val onFocus: (Boolean) -> Unit)
private fun menuTone(state: AgentState): DotTone =
    when (state) { AgentState.READY -> DotTone.READY; AgentState.OFFLINE, AgentState.UNAUTHORIZED -> DotTone.OFFLINE; else -> DotTone.MUTED }
private fun AgentDescriptor.effectiveState(): AgentState = if (!enabled) AgentState.DISABLED else status.state
private class SkillStyling(private val skills: List<OwnSkill>, private val style: SpanStyle) : VisualTransformation {
    override fun filter(text: AnnotatedString): TransformedText {
        val ranges = ChatInputLogic.skillRanges(text.text, skills); if (ranges.isEmpty()) return TransformedText(text, OffsetMapping.Identity)
        return TransformedText(buildAnnotatedString { append(text); ranges.forEach { addStyle(style, it.first, it.last + 1) } }, OffsetMapping.Identity)
    }
    override fun equals(other: Any?) = other is SkillStyling && other.skills == skills && other.style == style
    override fun hashCode() = skills.hashCode() * 31 + style.hashCode()
}
/** The chat input (bui.js `chatComposer`): chips, a growing text field, `/` and `$` menus above it, and the pickers with Send (Stop). */
@Composable fun ChatInput(controller: ChatController, model: InputModel, actions: InputActions, placeholder: String, modifier: Modifier = Modifier) {
    val c = Rk.colors
    // Registered here, not in the sheet: the sheet is gone by the time the picker answers.
    val pickFiles = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { controller.attachments.addPicked(it) }
    val pickPhotos = rememberLauncherForActivityResult(ActivityResultContracts.PickMultipleVisualMedia(ChatFiles.MAX_FILES)) {
        controller.attachments.addPicked(it)
    }
    val attach = AttachActions(files = { pickFiles.launch(arrayOf("*/*")) },
        photos = { pickPhotos.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) })
    val value = controller.input.value; var focused by remember { mutableStateOf(false) }
    var dismissed by remember { mutableStateOf(false) }; var lastText by remember { mutableStateOf(value.text) }
    if (value.text != lastText) { lastText = value.text; dismissed = false }
    val blocked = model.blockedNote != null
    val token = if (blocked || dismissed || !value.selection.collapsed) null else ChatInputLogic.token(value.text, value.selection.start)
    val skills = model.ownSkills?.skills.orEmpty(); LaunchedEffect(token?.sigil) { if (token?.sigil == '$') actions.onOwnSkillsOpened() }
    if (token != null) BackHandler { dismissed = true }
    fun replaceToken(with: String) {
        val t = token ?: return
        controller.input.value = TextFieldValue(value.text.substring(0, t.start) + with + value.text.substring(t.end), TextRange(t.start + with.length))
    }
    Column(modifier.fillMaxWidth().padding(start = 10.dp, end = 10.dp, bottom = 10.dp)) {
        if (token != null) {
            CommandMenu(token, controller, model, skills, onPickCommand = { cmd -> if (controller.runCommand(cmd)) replaceToken("") },
                onPickSkill = { skill -> replaceToken("$" + skill.name + if (value.text.substring(token.end).startsWith(" ")) "" else " ") })
            Spacer(Modifier.size(6.dp))
        }
        val shape = RoundedCornerShape(14.dp)
        SpacedColumn(6.dp, Modifier.fillMaxWidth().rkShadow(Rk.elevation.card, shape).background(if (blocked) c.inset else c.surface, shape)
            .border(1.dp, if (focused) c.lineStrong else c.line, shape).padding(6.dp)) {
            ContextChips(controller, model)
            if (blocked) BlockedNote(model, actions.onSetUp) else {
                val skillStyle = SpanStyle(color = lerp(c.ink, c.skill, 0.22f), background = c.skill.copy(alpha = 0.11f), fontWeight = RukooWeights.Medium)
                val transformation = remember(skills, skillStyle) { SkillStyling(skills, skillStyle) }
                BasicTextField(value = value, onValueChange = { controller.input.value = it },
                    textStyle = Rk.type.panelBody.lineHeight(1.38f).copy(color = c.ink), cursorBrush = SolidColor(c.ink), visualTransformation = transformation,
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                    modifier = Modifier.fillMaxWidth().heightIn(min = 28.dp, max = 120.dp).padding(horizontal = 4.dp, vertical = 5.dp)
                        .onFocusChanged { focused = it.isFocused; actions.onFocus(it.isFocused) }.onPreviewKeyEvent { e ->
                            val enter = e.key == Key.Enter || e.key == Key.NumPadEnter
                            if (e.type != KeyEventType.KeyDown || !enter || e.isShiftPressed) return@onPreviewKeyEvent false
                            controller.submit(); true
                        }.semantics { contentDescription = placeholder },
                    decorationBox = { inner -> Box {
                        if (value.text.isEmpty()) EllipsizedText(placeholder, Rk.type.panelBody, c.ink3)
                        inner()
                    } })
            }
            BottomRow(controller, model, actions, attach, blocked, value.text.isNotBlank() || model.emails.isNotEmpty() || model.files.isNotEmpty())
        }
    }
}
@Composable private fun ContextChips(controller: ChatController, model: InputModel) {
    val context = model.context
    if (context == null && model.newer == null && model.emails.isEmpty() && model.files.isEmpty() && model.adding.isEmpty()) return
    val noSubject = stringResource(R.string.agentui_no_subject)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        when (context) {
            is ContextChip.Add -> AddChip(stringResource(R.string.agentui_panel_add_context), controller::attach)
            is ContextChip.Email -> {
                val from = ChatFormat.person(context.ref.from)
                EntityChip(context.ref.subject.ifBlank { noSubject }, sub = from.takeIf { it.isNotEmpty() }, monogram = from.ifEmpty { "?" },
                    monogramHueKey = context.ref.from?.address?.takeIf { it.isNotBlank() } ?: from,
                    onRemove = if (context.removable) controller::detach else null, removeLabel = stringResource(R.string.agentui_panel_remove_context))
            }
            null -> Unit
        }
        // The files, then the ones on their way, then the emails, as on desktop. Keyed, so a removed chip's thumbnail never moves on.
        model.files.forEach { f -> key(f.id) {
            FileChip(f.name, f.size, f.kind, "s:${f.id}", load = { controller.attachments.stagedFile(f.id) },
                onRemove = { controller.attachments.removeFile(f.id) })
        } }
        model.adding.forEach { PendingFileChip(it) }
        // A mail badge rather than the sender's monogram, so an added email reads as an attachment next to the chat's own.
        model.emails.forEach { m ->
            val subject = m.subject.ifBlank { noSubject }; val from = ChatFormat.person(m.from)
            EntityChip(subject, sub = from.takeIf { it.isNotEmpty() }, monogram = null,
                leading = { SourceBadge("", email = true, emailIcon = PanelIcons.Mail, size = 18.dp) }, onRemove = { controller.attachments.removeEmail(m.id) },
                removeLabel = stringResource(R.string.agentui_panel_remove_attachment, subject))
        }
        val newer = model.newer
        if (newer != null) {
            val note = stringResource(if (newer.pending) R.string.agentui_panel_newer_pending else R.string.agentui_panel_newer_sent, model.agentName)
            EntityChip(newer.ref.subject.ifBlank { noSubject }, Modifier.semantics { contentDescription = note },
                sub = stringResource(R.string.agentui_panel_newer_message), monogram = null,
                leading = { SourceBadge("", email = true, emailIcon = PanelIcons.Mail, size = 18.dp) })
        }
    }
}
@Composable private fun BlockedNote(model: InputModel, onSetUp: () -> Unit) {
    val c = Rk.colors
    FlowRow(Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 5.dp), horizontalArrangement = Arrangement.spacedBy(6.dp),
        itemVerticalAlignment = Alignment.CenterVertically) {
        Text(model.blockedNote?.text().orEmpty(), style = Rk.type.text12_5.panel, color = c.ink3)
        Text(stringResource(R.string.agentui_panel_set_up, model.agentName), style = Rk.type.text12_5.medium.panel, color = c.link,
            modifier = Modifier.rkClickable(RoundedCornerShape(4.dp), onClick = onSetUp).padding(horizontal = 2.dp))
    }
}
@Composable private fun BottomRow(controller: ChatController, model: InputModel, actions: InputActions, attach: AttachActions, blocked: Boolean,
    hasText: Boolean) {
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val narrow = maxWidth < 300.dp; val agentMax = maxWidth * 0.7f
        CenteredRow(Modifier.fillMaxWidth()) {
            CenteredRow(Modifier.weight(1f), gap = 4.dp) {
                if (!blocked) AttachButton(controller, model, attach)
                AgentPicker(controller, model, Modifier.widthIn(max = agentMax), narrow)
                if (!blocked) { ModelPicker(controller, model, actions, Modifier.weight(1f, fill = false), narrow); EffortPicker(controller, model, narrow) }
            }
            SendButton(controller, model.running, enabled = !blocked && hasText && !model.holding)
        }
    }
}
@Composable private fun SquareButton(label: String, shape: Shape, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true,
    content: @Composable BoxScope.() -> Unit) {
    val source = remember { MutableInteractionSource() }
    Box(Modifier.minimumInteractiveComponentSize(), contentAlignment = Alignment.Center) {
        Box(Modifier.pressScale(source, 0.94f).size(32.dp).then(modifier).rkClickable(shape, enabled = enabled, interactionSource = source, onClick = onClick)
            .semantics { contentDescription = label }, contentAlignment = Alignment.Center, content = content)
    }
}
@Composable private fun SendButton(controller: ChatController, running: Boolean, enabled: Boolean) {
    val c = Rk.colors; val shape = Rk.shapes.control
    val on = running || enabled
    SquareButton(stringResource(if (running) R.string.agentui_panel_stop else R.string.agentui_panel_send), shape,
        { if (running) controller.stop() else controller.submit() }, Modifier.background(if (on) c.ink else c.lineStrong, shape), enabled = on) {
        RkIcon(if (running) PanelIcons.Stop else PanelIcons.named("send", 2.4f), null, size = 16.dp, tint = if (on) c.surface else c.ink2)
    }
}
private class AttachActions(val files: () -> Unit, val photos: () -> Unit)
@Composable private fun AttachButton(controller: ChatController, model: InputModel, attach: AttachActions) {
    var open by remember { mutableStateOf(false) }; val label = stringResource(R.string.agentui_files_attach)
    SquareButton(label, CircleShape, { open = true }) { RkIcon(PanelIcons.named("plus", 2.2f), null, size = 17.dp, tint = Rk.colors.ink2) }
    if (!open) return
    RkBottomSheet(onDismissRequest = { open = false }, title = label) {
        val sheet = this
        SheetRow(stringResource(R.string.agentui_files_pick_files), onClick = { sheet.dismiss(); attach.files() }, icon = PanelIcons.File,
            hint = stringResource(R.string.agentui_files_pick_files_hint))
        SheetRow(stringResource(R.string.agentui_files_pick_photos), onClick = { sheet.dismiss(); attach.photos() }, icon = PanelIcons.Image,
            hint = stringResource(R.string.agentui_files_pick_photos_hint))
        val offer = model.emailOffer
        if (offer != null) {
            SheetDivider()
            SheetRow(stringResource(R.string.agentui_panel_add_context),
                onClick = { sheet.dismiss(); if (offer.putBack) controller.attach() else controller.attachments.addEmails(listOf(offer.ref.id)) },
                icon = PanelIcons.Mail, hint = offer.ref.subject.ifBlank { stringResource(R.string.agentui_no_subject) })
        }
    }
}
@Composable private fun PickerButton(label: String, onClick: () -> Unit, modifier: Modifier = Modifier, strong: Boolean = false, chevron: Boolean = true,
    content: @Composable RowScope.() -> Unit) {
    val c = Rk.colors; val shape = Rk.shapes.control
    CenteredRow(modifier.heightIn(min = 32.dp).rkClickable(shape, onClick = onClick).clearAndSetSemantics { contentDescription = label }
        .padding(horizontal = 6.dp), gap = 5.dp) {
        CompositionLocalProvider(LocalContentColor provides if (strong) c.ink2 else c.ink3) {
            content()
            if (chevron) RkIcon(PanelIcons.named("chevron", 2.4f), null, size = 11.dp)
        }
    }
}
@Composable private fun AgentPicker(controller: ChatController, model: InputModel, modifier: Modifier, narrow: Boolean) {
    var open by remember { mutableStateOf(false) }; val current = model.agents.firstOrNull { it.id == model.agentId }
    Box(modifier) {
        PickerButton(stringResource(R.string.agentui_panel_pick_agent) + ": " + model.agentName, { open = true }, strong = true, chevron = !narrow) {
            StatusDot(menuTone(current?.effectiveState() ?: AgentState.UNKNOWN))
            EllipsizedText(model.agentName, Rk.type.text12.medium.panel, Rk.colors.ink2, Modifier.weight(1f, fill = false))
        }
        RkDropdownMenu(open, { open = false }) { model.agents.forEach { agent ->
            RkMenuItem(agent.name, onClick = { open = false; controller.pickAgent(agent.id) }, leading = { StatusDot(menuTone(agent.effectiveState())) },
                tag = agentTag(agent, model.computers), checked = agent.id == model.agentId)
        } }
    }
}
@Composable private fun agentTag(agent: AgentDescriptor, computers: Map<String, String>): String? {
    val product = AgentText.product(agent.kind).takeIf { !it.equals(agent.name, ignoreCase = true) }
    val where = AgentText.place(agent, computers)?.text()
    return listOfNotNull(product, where).joinToString(" · ").ifEmpty { null }
}
@Composable private fun ModelPicker(controller: ChatController, model: InputModel, actions: InputActions, modifier: Modifier, narrow: Boolean) {
    var open by remember { mutableStateOf(false) }; val list = model.models
    val text = ModelMenus.shownModel(list, model.model)?.let { ModelMenus.modelName(list, it) } ?: stringResource(R.string.agentui_model_default_button)
    PickerButton(stringResource(R.string.agentui_model_button, text), { open = true; actions.onModelsOpened() }, modifier,
        chevron = !narrow) { EllipsizedText(text, Rk.type.text12.medium.panel, Rk.colors.ink3, Modifier.weight(1f, fill = false)) }
    if (!open) return
    RkBottomSheet(onDismissRequest = { open = false }, title = stringResource(R.string.agentui_model_title)) {
        val sheet = this; val fallback = list?.defaultModel?.takeIf { it.isNotBlank() } ?: list?.models?.firstOrNull { it.isDefault }?.id
        SheetRow(stringResource(R.string.agentui_model_default), onClick = { sheet.dismiss(); controller.pickChoice(Change(null), null) },
            tag = fallback?.let { ModelMenus.modelName(list, it) }, checked = model.model == null)
        val rows = list?.models.orEmpty().toMutableList()
        // The chat's model stays in the menu when the list no longer has it (or couldn't load).
        if (model.model != null && rows.none { it.id == model.model }) rows += ModelOption(model.model, ModelMenus.modelName(list, model.model))
        val routes = stringResource(R.string.agentui_model_routes); var group: String? = null
        Column(Modifier.heightIn(max = 520.dp).verticalScroll(rememberScrollState())) {
            rows.forEach { m ->
                val name = if (m.route) routes else m.group.orEmpty()
                if (name != group) { if (name.isNotEmpty()) SheetHeading(name) else SheetDivider(); group = name }
                SheetRow(m.label, onClick = { sheet.dismiss(); controller.pickChoice(Change(m.id), null) }, tag = m.tag, checked = m.id == model.model)
            }
            when {
                list == null && model.modelsLoading -> SheetRow(stringResource(R.string.agentui_model_loading), onClick = {}, enabled = false)
                list?.error != null -> { SheetDivider(); SheetRow(stringResource(R.string.agentui_model_failed), onClick = {}, enabled = false) }
            }
        }
    }
}
@Composable private fun EffortPicker(controller: ChatController, model: InputModel, narrow: Boolean) {
    val c = Rk.colors; val list = model.models
    val levels = ModelMenus.effortsOf(list, model.model).toMutableList()
    if (model.effort != null && model.effort !in levels) levels += model.effort
    if (model.effort == null && levels.isEmpty()) return // no effort button for a model without effort levels
    var open by remember { mutableStateOf(false) }; val name = model.effort?.let { AgentText.effort(it).text() }
    val label = stringResource(R.string.agentui_effort_button, name ?: stringResource(R.string.agentui_effort_default))
    Box {
        PickerButton(label, { open = true }, chevron = !narrow) {
            Gauge(EffortLevels.levelOf(model.effort), color = c.ink3)
            if (name != null && !narrow) Text(name, style = Rk.type.text12.medium.panel, color = c.ink3, maxLines = 1)
        }
        RkDropdownMenu(open, { open = false }) {
            Text(stringResource(R.string.agentui_effort_title), style = Rk.type.text12.medium.panel, color = Rk.colors.ink3, maxLines = 1,
                modifier = Modifier.padding(start = 12.dp, end = 12.dp, top = 6.dp, bottom = 4.dp))
            val own = ModelMenus.defaultEffort(list, model.model)
            RkMenuItem(stringResource(R.string.agentui_effort_default), onClick = { open = false; controller.pickChoice(null, Change(null)) },
                tag = own?.let { AgentText.effort(it).text() }, checked = model.effort == null)
            if (levels.isNotEmpty()) Hairline(Modifier.padding(vertical = 4.dp), color = c.line)
            levels.forEach { e ->
                RkMenuItem(AgentText.effort(e).text(), onClick = { open = false; controller.pickChoice(null, Change(e)) },
                    leading = { Gauge(EffortLevels.levelOf(e), size = 16.dp, color = c.ink2) }, checked = e == model.effort)
            }
        }
    }
}
@Composable private fun CommandMenu(token: InputToken, controller: ChatController, model: InputModel, skills: List<OwnSkill>,
    onPickCommand: (SlashCommand) -> Unit, onPickSkill: (OwnSkill) -> Unit) {
    val c = Rk.colors
    Column(Modifier.popIn().fillMaxWidth().heightIn(max = 300.dp).rkSurface(Rk.elevation.raised, Rk.shapes.card, c.surface).padding(4.dp)) {
        if (token.sigil == '$') {
            Text(stringResource(R.string.agentui_panel_skills_of, model.agentName), style = Rk.type.text11_5.medium.panel, color = c.ink3,
                modifier = Modifier.padding(start = 8.dp, end = 8.dp, top = 4.dp, bottom = 4.dp))
            val matches = ChatInputLogic.skillMatches(skills, token.query); val error = model.ownSkills?.error
            when {
                matches.isNotEmpty() -> LazyColumn { itemsIndexed(matches, key = { _, k -> k.name }) { _, skill ->
                    CommandRow("$" + skill.name, skill.description, skill.scope, PanelIcons.Skill) { onPickSkill(skill) }
                } }
                model.ownSkillsLoading && skills.isEmpty() -> MenuEmpty(stringResource(R.string.agentui_panel_skills_loading), busy = true)
                error != null && skills.isEmpty() -> MenuEmpty(
                    if (AgentText.isErrorCode(error.code) && error.code != "unknown") AgentText.error(error.code, model.agentName).text()
                    else stringResource(R.string.agentui_panel_skills_failed, model.agentName))
                skills.isEmpty() -> MenuEmpty(stringResource(R.string.agentui_panel_no_skills))
                else -> MenuEmpty(stringResource(R.string.agentui_panel_no_matches))
            }
        } else {
            val matches = ChatInputLogic.matching(controller.commands(), token.query)
            if (matches.isEmpty()) MenuEmpty(stringResource(R.string.agentui_panel_no_matches)) else LazyColumn {
                itemsIndexed(matches, key = { _, cmd -> cmd.name }) { _, cmd ->
                    // Desktop keeps the description in a hover title; touch has no hover, so the row shows it (the label is on the chip).
                    val description = cmd.action?.let { AgentText.actionDescription(it).text() } ?: cmd.description
                    CommandRow("/" + cmd.name, description, null, PanelIcons.named(cmd.icon)) { onPickCommand(cmd) }
                }
            }
        }
    }
}
@Composable private fun CommandRow(name: String, description: String, tag: String?, icon: ImageVector, onClick: () -> Unit) {
    val c = Rk.colors
    CenteredRow(Modifier.fillMaxWidth().heightIn(min = 44.dp).rkClickable(Rk.shapes.chip, onClick = onClick).padding(horizontal = 8.dp), gap = 10.dp) {
        Box(Modifier.size(22.dp), contentAlignment = Alignment.Center) { RkIcon(icon, null, size = 15.dp, tint = c.ink2) }
        Text(name, style = Rk.type.text12_5.medium.panel, color = c.ink, maxLines = 1)
        EllipsizedText(description, Rk.type.text12.panel, c.ink3, Modifier.weight(1f))
        if (!tag.isNullOrBlank()) Text(tag, style = Rk.type.text11.panel.tabular, color = c.ink3, maxLines = 1)
    }
}
@Composable private fun MenuEmpty(text: String, busy: Boolean = false) {
    CenteredRow(Modifier.fillMaxWidth().heightIn(min = 40.dp).padding(horizontal = 8.dp), gap = 8.dp) {
        if (busy) Spinner()
        Text(text, style = Rk.type.text12_5.panel, color = Rk.colors.ink3)
    }
}
private val FILE_ICONS = mapOf("pdf" to "file-text", "text" to "file-text", "image" to "image", "file" to "file") // panel.js FILE_ICONS
// Thumbnails already made, so a chip that scrolls back into view doesn't decode its image again; each is small, together within 8 MB.
private val thumbnails = object : LruCache<String, ImageBitmap>(8 * 1024 * 1024) {
    override fun sizeOf(key: String, value: ImageBitmap): Int = value.asAndroidBitmap().byteCount
}
@Composable private fun FileBadge(kind: String, thumb: ImageBitmap?, size: Dp = 18.dp) {
    val c = Rk.colors; val shape = RoundedCornerShape(5.dp)
    if (thumb != null) return Image(thumb, null, Modifier.size(size).clip(shape), contentScale = ContentScale.Crop)
    Box(Modifier.size(size).background(c.ink3.copy(alpha = 0.18f), shape),
        contentAlignment = Alignment.Center) { RkIcon(PanelIcons.named(FILE_ICONS[kind] ?: "file", 2.2f), null, size = size * 0.62f, tint = c.ink2) }
}
@Composable private fun rememberThumbnail(key: String, kind: String, size: Dp, load: suspend () -> File?): ImageBitmap? {
    if (kind != "image") return null
    val px = with(LocalDensity.current) { (size * 2).roundToPx() }
    // Per key: a chip that now shows another file never keeps the picture of the one before.
    val thumb = remember(key) { mutableStateOf(thumbnails.get(key)) }
    LaunchedEffect(key) {
        if (thumb.value != null) return@LaunchedEffect
        thumb.value = withContext(Dispatchers.IO) { load()?.let { ChatFileAccess.thumbnail(it, px) }?.also { thumbnails.put(key, it) } }
    }
    return thumb.value
}
@Composable private fun FileChip(name: String, size: Long, kind: String, thumbKey: String, load: suspend () -> File?, onRemove: (() -> Unit)? = null,
    onClick: (() -> Unit)? = null, animateEntry: Boolean = true) {
    val locale = LocalConfiguration.current.locales[0]; val thumb = rememberThumbnail(thumbKey, kind, 18.dp, load)
    EntityChip(name, sub = MailDates.fileSize(size, locale), monogram = null, leading = { FileBadge(kind, thumb) }, onClick = onClick,
        onClickLabel = if (onClick != null) stringResource(R.string.agentui_files_open, name) else null, onRemove = onRemove,
        removeLabel = stringResource(R.string.agentui_panel_remove_attachment, name), animateEntry = animateEntry)
}
@Composable private fun PendingFileChip(file: AddingFile) {
    val locale = LocalConfiguration.current.locales[0]; val busy = stringResource(R.string.agentui_files_adding, file.name)
    EntityChip(file.name, Modifier.semantics { contentDescription = busy }, sub = file.size?.let { MailDates.fileSize(it, locale) }, monogram = null,
        leading = { FileBadge("file", null) }, pending = true)
}
/** Lets a row reach [horizontal] past its slot on both sides, so a pressed fill has room while its content stays in line. */
private fun Modifier.outset(horizontal: Dp): Modifier = layout { measurable, constraints ->
    val extra = horizontal.roundToPx() * 2
    val wide = if (constraints.hasBoundedWidth) constraints.copy(maxWidth = constraints.maxWidth + extra, minWidth = constraints.minWidth + extra)
        else constraints
    val p = measurable.measure(wide); layout(max(0, p.width - extra), p.height) { p.place(-extra / 2, 0) }
}
/** The ticking clock of live work; with no work running it stays still, so idle items don't wake up. */
@Composable private fun rememberNow(running: Boolean, everyMs: Long): Long {
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(running, everyMs) {
        now = System.currentTimeMillis()
        while (running) { delay(everyMs); now = System.currentTimeMillis() }
    }
    return now
}
@Composable private fun UserMessage(item: Item.User, skills: List<OwnSkill>, animate: Boolean, sentFile: (ShownFile) -> File?,
    onOpenFile: ((ShownFile) -> Unit)?, conversationId: String) {
    val c = Rk.colors; if (item.action == "approved" || item.action == "declined") return DecisionLine(item, animate)
    Column(Modifier.fillMaxWidth().padding(start = 56.dp).then(if (animate) Modifier.fadeUp(RukooDurations.FADE_UP) else Modifier),
        horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(6.dp)) {
        val emails = item.emails.orEmpty(); val files = item.files.orEmpty()
        if (emails.isNotEmpty() || files.isNotEmpty()) FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.End),
            verticalArrangement = Arrangement.spacedBy(6.dp)) {
            val noSubject = stringResource(R.string.agentui_no_subject)
            // The files first, then the emails, as on desktop (panel.js renderItem).
            files.forEach { f -> key(f.id) {
                FileChip(f.name, f.size, f.kind, "c:$conversationId/${f.id}", load = { sentFile(f) }, onClick = onOpenFile?.let { open -> { open(f) } },
                    animateEntry = false)
            } }
            emails.forEach { m ->
                EntityChip(m.subject.ifBlank { noSubject }, sub = ChatFormat.person(m.from).takeIf { it.isNotEmpty() },
                    leading = { SourceBadge("", email = true, emailIcon = PanelIcons.Mail, size = 16.dp) }, animateEntry = false)
            }
        }
        if (item.text.isNotEmpty() || (emails.isEmpty() && files.isEmpty())) {
            val shape = RoundedCornerShape(12.dp)
            SelectionContainer {
                TextWithSkills(item.text, skills, Rk.type.panelBody.lineHeight(1.4f), c.ink,
                    Modifier.background(c.raised, shape).border(1.dp, c.line, shape).padding(horizontal = 12.dp, vertical = 6.dp))
            }
        }
    }
}
@Composable private fun DecisionLine(item: Item.User, animate: Boolean) {
    val c = Rk.colors; val approved = item.action == "approved"
    Row(Modifier.fillMaxWidth().then(if (animate) Modifier.fadeUp(RukooDurations.FADE_UP) else Modifier).padding(horizontal = 12.dp),
        horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(14.dp).background(if (approved) c.green else c.red, CircleShape),
            contentAlignment = Alignment.Center) { RkIcon(PanelIcons.named(if (approved) "check" else "x", 3.5f), null, size = 9.dp, tint = Color.White) }
        Text(stringResource(if (approved) R.string.agentui_items_you_approved else R.string.agentui_items_you_declined), style = Rk.type.text12.panel,
            color = c.ink3, maxLines = 1)
        EllipsizedText(Unsafe.untag(item.text), Rk.type.text12.medium.panel, c.ink2, Modifier.weight(1f, fill = false))
    }
}
@Composable private fun TextWithSkills(text: String, skills: List<OwnSkill>, style: TextStyle, color: Color, modifier: Modifier) {
    val parts = remember(text, skills) { ChatInputLogic.skillParts(text, skills) }
    if (parts.none { it is SkillPart.Skill }) return Text(text, modifier, style = style, color = color)
    val measurer = rememberTextMeasurer(); val density = LocalDensity.current
    val chipStyle = style.copy(fontSize = style.fontSize * 0.86f, fontWeight = RukooWeights.Medium, lineHeight = 1.em)
    val annotated = buildAnnotatedString { parts.forEachIndexed { i, p ->
        when (p) { is SkillPart.Text -> append(p.text); is SkillPart.Skill -> appendInlineContent("skill$i", "$${p.skill.name}") }
    } }
    val inline = parts.mapIndexedNotNull { i, p ->
        val skill = (p as? SkillPart.Skill)?.skill ?: return@mapIndexedNotNull null; val label = ChatInputLogic.skillLabel(skill.name)
        val labelPx = measurer.measure(AnnotatedString(label), chipStyle).size.width; val em = with(density) { chipStyle.fontSize.toPx() }
        // bui-skill: padding 0.5em, an icon of 1.17em and a 0.33em gap, in the chip's own 0.86em size.
        val widthPx = labelPx + em * (1.17f + 0.33f + 1f) + 2f
        "skill$i" to InlineTextContent(Placeholder(with(density) { widthPx.toSp() }, 1.41.em, PlaceholderVerticalAlign.TextCenter)) {
            val description = stringResource(R.string.agentui_panel_skill_chip, label)
            SkillChip(label, chipStyle, Modifier.semantics { contentDescription = description })
        }
    }.toMap()
    Text(annotated, modifier, style = style, color = color, inlineContent = inline)
}
@Composable private fun SkillChip(label: String, style: TextStyle, modifier: Modifier) {
    val c = Rk.colors; val shape = RoundedCornerShape(6.dp)
    Row(modifier.fillMaxSize().background(c.skill.copy(alpha = 0.11f), shape).border(1.dp, lerp(c.lineStrong, c.skill, 0.34f), shape)
        .padding(horizontal = 4.dp), horizontalArrangement = Arrangement.spacedBy(3.dp, Alignment.CenterHorizontally),
        verticalAlignment = Alignment.CenterVertically) {
        val ink = lerp(c.ink, c.skill, 0.22f)
        RkIcon(PanelIcons.Skill, null, size = 12.dp, tint = ink); Text(label, style = style, color = ink, maxLines = 1, softWrap = false)
    }
}
/** How much of a streaming answer shows: two characters per 9ms tick, faster after a big chunk (bui.js streamText), redrawn every 80ms. */
@Composable private fun rememberRevealed(id: String, text: String, streaming: Boolean): Int {
    val animated = streaming && !Rk.motion.reduced; var count by rememberSaveable(id) { mutableIntStateOf(if (animated) 0 else text.length) }
    val latest = rememberUpdatedState(text); val live = rememberUpdatedState(animated)
    LaunchedEffect(id) {
        var seen = ""
        snapshotFlow { latest.value to live.value }.collect { (t, s) ->
            if (!t.startsWith(seen.take(count))) count = 0 // a text that was replaced rather than extended starts over
            seen = t
            if (!s) { count = t.length; return@collect }
            while (count < latest.value.length && live.value) {
                val now = latest.value; var next = count
                repeat(9) { next = ChatFormat.revealStep(now, next) }; count = next
                delay(80)
            }
        }
    }
    return if (animated) count.coerceAtMost(text.length) else text.length
}
@Composable private fun AssistantMessage(item: Item.Assistant, onLink: (String) -> Unit) {
    val c = Rk.colors; val streaming = item.status == AssistantStatus.STREAMING
    val count = rememberRevealed(item.id, item.text, streaming)
    val style = if (item.interim) Rk.type.text12_5.panel.lineHeight(1.625f) else Rk.type.panelProse; val color = if (item.interim) c.ink2 else c.ink
    val live = streaming || count < item.text.length
    SelectionContainer(Modifier.fillMaxWidth().alpha(if (item.status == AssistantStatus.STOPPED) 0.75f else 1f)) {
        if (!live) { val doc = remember(item.text) { parseMarkdown(item.text) }; AgentMarkdown(doc, style = style, color = color, onLink = onLink) } else {
            val shown = item.text.substring(0, count); val cut = ChatFormat.settleCut(shown, 0)
            val settledText = shown.substring(0, cut); val settled = remember(settledText) { parseMarkdown(settledText) }
            val tail = shown.substring(cut); val growing = remember(tail) { parseMarkdown(ChatFormat.closeOpen(tail)) }
            SpacedColumn(8.dp) {
                if (cut > 0) AgentMarkdown(settled, style = style, color = color, onLink = onLink)
                AgentMarkdown(growing, style = style, color = color, caret = true, onLink = onLink)
            }
        }
    }
}
@Composable private fun ThinkingBlock(item: Item.Thinking) {
    val c = Rk.colors; val running = item.status == ThinkingStatus.RUNNING
    val hasText = item.text.isNotEmpty(); var manual by rememberSaveable(item.id) { mutableStateOf<Boolean?>(null) }
    val open = hasText && (manual ?: running); val now = rememberNow(running, 500)
    val seconds = ChatFormat.seconds(item.startedAt, item.endedAt ?: if (running) now else item.startedAt)
    val expanded = stringResource(R.string.agentui_a11y_expanded); val collapsed = stringResource(R.string.agentui_a11y_collapsed)
    Column(Modifier.fillMaxWidth()) {
        CenteredRow(Modifier.outset(6.dp).heightIn(min = 32.dp).rkClickable(Rk.shapes.control, enabled = hasText) { manual = !open }
            .semantics { if (hasText) stateDescription = if (open) expanded else collapsed }.padding(horizontal = 6.dp, vertical = 4.dp), gap = 8.dp) {
            RkIcon(PanelIcons.Sparkle, null, size = 16.dp, tint = if (running) c.ink2 else c.ink3)
            if (running) {
                ShimmerText(stringResource(R.string.agentui_items_thinking), style = Rk.type.panelBody.medium, periodMs = RukooDurations.SHIMMER_THINKING)
                Text("${seconds}s", style = Rk.type.mono.tabular, color = c.ink3, maxLines = 1)
            } else {
                // "Thought for 4s" fades in when the thinking ends on screen; an older one is simply there.
                val fade = remember(item.id) { Animatable(if (item.endedAt != null && System.currentTimeMillis() - item.endedAt > 1000) 1f else 0f) }
                val spec = Rk.motion.tween<Float>(350, RukooEasing.Out); LaunchedEffect(item.id) { fade.animateTo(1f, spec) }
                Text(stringResource(R.string.agentui_items_thought_for, seconds.toInt()), style = Rk.type.panelBody.medium, color = c.ink2, maxLines = 1,
                    modifier = Modifier.graphicsLayer { alpha = fade.value })
            }
            if (hasText) ExpandChevron(open)
        }
        RkExpandable(open) {
            val line = c.line
            SelectionContainer {
                Text(item.text, style = Rk.type.text12_5.panel.lineHeight(1.625f), color = c.ink2, modifier = Modifier.fillMaxWidth()
                    .drawBehind { drawLine(line, Offset(7.5.dp.toPx(), 0f), Offset(7.5.dp.toPx(), size.height), 1.dp.toPx()) }
                    .padding(start = 21.dp, top = 2.dp, bottom = 4.dp))
            }
        }
    }
}
@Composable private fun ToolRow(row: TranscriptRow.Tools, animate: Boolean) {
    var open by rememberSaveable(row.key) { mutableStateOf<String?>(null) }
    Column(Modifier.fillMaxWidth()) {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            row.chips.forEach { chip -> ToolChip(chip, open == chip.key, animate) { open = if (open == chip.key) null else chip.key } }
        }
        row.chips.forEach { chip ->
            if (chip.detail.isNotEmpty()) CollapsibleRail(open == chip.key) { RailText(chip.detail, mono = chip.kind == ToolChipKind.COMMAND) }
        }
    }
}
@Composable private fun ToolChip(chip: ToolChipModel, open: Boolean, animate: Boolean, onToggle: () -> Unit) {
    val c = Rk.colors; val shape = Rk.shapes.chip
    val label = AgentText.tool(chip.label).text()
    val status = stringResource(when (chip.status) {
        ToolStatus.RUNNING -> R.string.agentui_plan_running; ToolStatus.DONE -> R.string.agentui_plan_done; ToolStatus.ERROR -> R.string.agentui_plan_failed
    })
    val hasDetail = chip.detail.isNotEmpty(); val expanded = stringResource(R.string.agentui_a11y_expanded)
    val collapsed = stringResource(R.string.agentui_a11y_collapsed)
    var m = Modifier.then(if (animate) Modifier.popIn(250) else Modifier).heightIn(min = 30.dp)
        .rkSurface(Rk.elevation.btn, shape, if (open) c.hover2 else c.surface)
    if (hasDetail) m = m.rkClickable(shape, onClick = onToggle)
    // One description for the whole chip, so TalkBack doesn't read the label twice.
    Row(m.clearAndSetSemantics {
        contentDescription = if (chip.count > 1) "$label ×${chip.count}, $status" else "$label, $status"
        if (hasDetail) stateDescription = if (open) expanded else collapsed
    }.padding(start = 7.dp, end = 8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
        RkIcon(PanelIcons.named(chip.kind.icon), null, size = 14.dp, tint = if (chip.rukoo) c.accentInk else c.ink3)
        EllipsizedText(label, Rk.type.text12.medium.panel, if (chip.status == ToolStatus.RUNNING) c.ink2 else c.ink, Modifier.weight(1f, fill = false))
        if (chip.count > 1) Text("×${chip.count}", style = Rk.type.text12.medium.panel.tabular, color = c.ink3, maxLines = 1)
        when (chip.status) {
            ToolStatus.RUNNING -> Spinner(size = 12.dp); ToolStatus.DONE -> RkIcon(PanelIcons.named("check", 3f), null, size = 11.dp, tint = c.green)
            ToolStatus.ERROR -> RkIcon(PanelIcons.named("x", 3f), null, size = 11.dp, tint = c.red)
        }
    }
}
@Composable private fun NoticeLine(item: Item.Notice, agentName: String, onUndo: ((failed: () -> Unit) -> Unit)?, animate: Boolean) {
    val c = Rk.colors; val text = AgentText.notice(item, agentName).text()
    var undoing by remember(item.id, item.undo) { mutableStateOf(false) }
    Column(Modifier.fillMaxWidth().then(if (animate) Modifier.fadeUp(200) else Modifier)) {
        Row(Modifier.padding(vertical = 2.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            val (background, mark) = when (item.tone) {
                Tone.SUCCESS -> c.green to PanelIcons.named("check", 3.5f); Tone.ERROR -> c.red to PanelIcons.named("x", 3.5f)
                Tone.INFO -> c.lineStrong to PanelIcons.named("minus", 3f)
            }
            Box(Modifier.padding(top = 2.dp).size(16.dp).background(background, CircleShape),
                contentAlignment = Alignment.Center) { RkIcon(mark, null, size = 9.dp, tint = if (item.tone == Tone.INFO) c.ink2 else Color.White) }
            SelectionContainer(Modifier.weight(1f)) { Text(text, style = Rk.type.text12_5.panel, color = if (item.tone == Tone.ERROR) c.ink else c.ink2) }
            if (item.undo != null && onUndo != null) {
                Text(stringResource(R.string.common_actions_undo), style = Rk.type.text12.medium.panel, color = c.accentInk, maxLines = 1,
                    modifier = Modifier.alpha(if (undoing) 0.5f else 1f).rkClickable(RoundedCornerShape(3.dp), enabled = !undoing) {
                        undoing = true; onUndo { undoing = false }
                    }.padding(horizontal = 2.dp, vertical = 1.dp))
            }
        }
        val detail = item.detail
        if (item.tone == Tone.ERROR && !detail.isNullOrBlank()) SelectionContainer {
            Text(detail, style = Rk.type.mono.copy(fontSize = Rk.type.text11.fontSize), color = c.text3, modifier = Modifier.padding(start = 24.dp, top = 2.dp))
        }
    }
}
@Composable private fun WorkingLabel(agentName: String, since: Long) {
    val now = rememberNow(true, 500); val seconds = if (since > 0) max(0L, (now - since) / 1000) else 0L
    CenteredRow(Modifier, gap = 8.dp) {
        ShimmerText(stringResource(R.string.agentui_items_working, agentName), style = Rk.type.panelBody.medium, modifier = Modifier.weight(1f, fill = false))
        Text("${seconds}s", style = Rk.type.mono.tabular, color = Rk.colors.ink3, maxLines = 1)
    }
}
@Composable private fun LoadingState(label: String, modifier: Modifier) {
    val started = remember { System.currentTimeMillis() }; val now = rememberNow(true, 100)
    CenteredRow(modifier, gap = 8.dp) {
        PixelLoader()
        ShimmerText(label, style = Rk.type.panelBody.medium, periodMs = RukooDurations.SHIMMER_THINKING)
        Text(ChatFormat.elapsed(now - started), style = Rk.type.text12.copy(fontFamily = RukooMono).tabular, color = Rk.colors.ink3, maxLines = 1)
    }
}
@Composable private fun JumpButton(onClick: () -> Unit, modifier: Modifier) {
    val c = Rk.colors; val label = stringResource(R.string.agentui_panel_jump)
    Box(modifier.popIn(RukooDurations.POPOVER).size(32.dp).rkShadow(Rk.elevation.shadowSm, CircleShape).background(c.raised, CircleShape)
        .border(1.dp, c.line, CircleShape).rkClickable(CircleShape, onClick = onClick).semantics { contentDescription = label },
        contentAlignment = Alignment.Center) { RkIcon(PanelIcons.Chevron, null, size = 15.dp, tint = c.ink2) }
}
@Composable private fun PlanBlock(item: Item.Plan, onOpenUrl: (String) -> Unit, animate: Boolean) {
    val c = Rk.colors
    SpacedColumn(8.dp, Modifier.fillMaxWidth()) {
        PanelHeading(Unsafe.untag(item.title).ifBlank { stringResource(R.string.agentui_items_plan) }, count = item.tasks.size)
        if (item.tasks.isNotEmpty()) Column(Modifier.fillMaxWidth().rkSurface(Rk.elevation.card, Rk.shapes.card, c.surface)) {
            item.tasks.forEachIndexed { i, task ->
                if (i > 0) Hairline(color = c.line)
                TaskRow(task, i, onOpenUrl, animate)
            }
        }
    }
}
@Composable private fun TaskRow(task: PlanTask, index: Int, onOpenUrl: (String) -> Unit, animate: Boolean) {
    val c = Rk.colors
    val title = Unsafe.untag(task.title); val detail = Unsafe.untag(task.detail)
    val system = Unsafe.untag(task.system); val owner = Unsafe.untag(task.owner)
    val due = Unsafe.untag(task.due); val url = task.url?.takeIf { ChatFormat.openableLink(it) }
    val hasDetail = detail.isNotEmpty() || owner.isNotEmpty() || due.isNotEmpty() || url != null
    var open by rememberSaveable(task.id) { mutableStateOf(false) }; val expanded = stringResource(R.string.agentui_a11y_expanded)
    val collapsed = stringResource(R.string.agentui_a11y_collapsed)
    Column(Modifier.fillMaxWidth().then(if (animate) Modifier.fadeUp(450, index * RukooDurations.STAGGER) else Modifier)) {
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            val systemMax = maxWidth * 0.3f
            CenteredRow(Modifier.fillMaxWidth().heightIn(min = 44.dp).rkClickable(Rk.shapes.chip, enabled = hasDetail) { open = !open }
                .semantics { if (hasDetail) stateDescription = if (open) expanded else collapsed }.padding(horizontal = 10.dp, vertical = 8.dp), gap = 10.dp) {
                TaskSlot(task.status, index + 1)
                val skipped = task.status == TaskStatus.SKIPPED
                EllipsizedText(title, Rk.type.text13.medium.panel.copy(textDecoration = if (skipped) TextDecoration.LineThrough else null),
                    if (skipped) c.ink3 else c.ink, Modifier.weight(1f), maxLines = 2)
                if (system.isNotEmpty()) EllipsizedText(system, Rk.type.text12_5.panel, c.ink2, Modifier.widthIn(max = systemMax))
                val pill = when (task.status) {
                    TaskStatus.DONE -> RkStatus.DONE; TaskStatus.FAILED -> RkStatus.FAILED
                    TaskStatus.PROPOSED -> RkStatus.PROPOSED; TaskStatus.SKIPPED -> RkStatus.NEUTRAL
                    else -> null
                }
                if (pill != null) StatusPill(AgentText.plan(task.status).text(), pill)
                if (hasDetail) Box(Modifier.size(28.dp), contentAlignment = Alignment.Center) { ExpandChevron(open, size = 15.dp) }
            }
        }
        if (hasDetail) RkExpandable(open) {
            Row(Modifier.fillMaxWidth().padding(start = 10.dp, end = 10.dp, bottom = 10.dp)) {
                Box(Modifier.width(24.dp).heightIn(min = 16.dp)) { Box(Modifier.align(Alignment.TopCenter).width(1.dp).fillMaxHeight().background(c.line)) }
                SpacedColumn(6.dp, Modifier.weight(1f).padding(start = 10.dp)) {
                    if (detail.isNotEmpty()) SelectionContainer { Text(detail, style = Rk.type.text12_5.panel, color = c.ink2) }
                    if (owner.isNotEmpty()) TaskStep(PanelIcons.Person, owner)
                    if (due.isNotEmpty()) TaskStep(PanelIcons.Calendar, due)
                    if (url != null) CenteredRow(Modifier.rkClickable(RoundedCornerShape(4.dp)) { onOpenUrl(url) }, gap = 4.dp) {
                        Text(ChatFormat.hostOf(url), style = Rk.type.text12.medium.panel, color = c.accentInk, maxLines = 1)
                        RkIcon(PanelIcons.named("arrow-out", 2.5f), null, size = 10.dp, tint = c.accentInk)
                    }
                }
            }
        }
    }
}
@Composable private fun TaskStep(icon: ImageVector, text: String) {
    val c = Rk.colors
    CenteredRow(gap = 6.dp) { RkIcon(icon, null, size = 12.dp, tint = c.ink3); Text(text, style = Rk.type.text12.panel, color = c.ink2) }
}
@Composable private fun TaskSlot(status: TaskStatus, number: Int) {
    val c = Rk.colors
    Box(Modifier.size(24.dp), contentAlignment = Alignment.Center) {
        val badge = when (status) {
            TaskStatus.DONE -> Triple(c.green, PanelIcons.named("check", 3.5f), 13.dp); TaskStatus.FAILED -> Triple(c.red, PanelIcons.named("x", 3.5f), 12.dp)
            TaskStatus.SKIPPED -> Triple(c.lineStrong, PanelIcons.named("minus", 3f), 12.dp)
            else -> null
        }
        if (badge != null) Box(Modifier.popIn(300).size(22.dp).background(badge.first, CircleShape), contentAlignment = Alignment.Center) {
            RkIcon(badge.second, null, size = badge.third, tint = if (status == TaskStatus.SKIPPED) c.ink2 else Color.White)
        } else {
            val running = status == TaskStatus.RUNNING
            val turn = if (running && !Rk.motion.reduced) {
                rememberInfiniteTransition(label = "ring").animateFloat(0f, 360f, infiniteRepeatable(tween(1100, easing = LinearEasing)), label = "ring").value
            } else 0f
            val track = c.line; val arc = c.ink3
            Canvas(Modifier.size(24.dp)) {
                val w = 2.dp.toPx(); val r = 11.dp.toPx()
                drawCircle(track, r, style = Stroke(w))
                // CSS: a 19.352 dash on a circle of 69.1, about 101° of arc.
                if (running) rotate(turn) {
                    drawArc(arc, -90f, 100.8f, false, Offset(center.x - r, center.y - r), Size(2 * r, 2 * r), style = Stroke(w, cap = StrokeCap.Round))
                }
            }
            Text(number.toString(), style = Rk.type.text11.copy(fontSize = Rk.type.text11.fontSize * 0.88f, fontWeight = RukooWeights.Semibold,
                lineHeight = 1.em), color = if (status == TaskStatus.PROPOSED) c.ink3 else c.ink, textAlign = TextAlign.Center)
        }
    }
}
@Composable private fun SourcesBlock(item: Item.Sources, onOpen: (SourceRef) -> Unit, animate: Boolean) =
    SpacedColumn(8.dp, Modifier.fillMaxWidth()) {
        PanelHeading(Unsafe.untag(item.title).ifBlank { stringResource(R.string.agentui_items_sources) }, count = item.sources.size)
        val email = stringResource(R.string.agentui_items_email_source)
        item.sources.forEachIndexed { i, source ->
            val isMail = source.messageId != null; val url = source.url?.takeIf { ChatFormat.openableLink(it) }
            val host = url?.let { ChatFormat.hostOf(it) }
            ContextCard(Unsafe.untag(source.title).ifBlank { source.source.ifBlank { host.orEmpty() } },
                kind = if (isMail) SourceKind.EMAIL else if (url != null) SourceKind.WEB else SourceKind.OTHER, host = host,
                excerpt = Unsafe.untag(source.snippet).takeIf { it.isNotBlank() },
                sourceLabel = source.source.ifBlank { if (isMail) email else host.orEmpty() }.takeIf { it.isNotBlank() },
                onOpen = if (isMail || url != null) ({ onOpen(source) }) else null, delayMs = i * 100, animateEntry = animate)
        }
    }
@Composable private fun DraftCard(item: Item.Draft, canUndo: Boolean, onShow: () -> Unit, onUndo: () -> Unit, animate: Boolean) {
    val c = Rk.colors; val undone = item.undone
    PanelCard(if (animate) Modifier.fadeUp(RukooDurations.CARD) else Modifier, padding = 0.dp) {
        CenteredRow(Modifier.fillMaxWidth().padding(start = 12.dp, top = 8.dp, end = 8.dp), gap = 8.dp) {
            Box(Modifier.size(22.dp).background(if (undone) c.field else c.accentTint, RoundedCornerShape(6.dp)),
                contentAlignment = Alignment.Center) { RkIcon(PanelIcons.named("pen", 2f), null, size = 12.dp, tint = if (undone) c.ink3 else c.accentInk) }
            // Two lines: on the cover screen Dutch's "Ongedaan maken" leaves the title little room.
            EllipsizedText(AgentText.draft(item.mode).text(), Rk.type.text13.medium.panel, if (undone) c.ink3 else c.ink, Modifier.weight(1f), maxLines = 2)
            RkPillButton(stringResource(R.string.agentui_draft_show), onShow, kind = RkPillKind.SECONDARY, size = RkPillSize.XS)
            if (undone) StatusPill(stringResource(R.string.agentui_draft_undone), RkStatus.NEUTRAL) else {
                val cannot = stringResource(R.string.agentui_draft_cannot_undo)
                RkPillButton(stringResource(R.string.common_actions_undo), onUndo, Modifier.semantics { if (!canUndo) stateDescription = cannot },
                    kind = RkPillKind.QUIET, size = RkPillSize.XS, enabled = canUndo)
            }
        }
        val meta = listOf(ChatFormat.people(item.to), item.subject).filter { it.isNotBlank() }.joinToString(" · ")
        if (meta.isNotEmpty()) EllipsizedText(meta, Rk.type.text12.panel, c.ink3, Modifier.padding(horizontal = 12.dp))
        if (item.summary.isNotBlank()) SelectionContainer {
            EllipsizedText(item.summary, Rk.type.text12_5.panel, if (undone) c.ink3 else c.ink2,
                Modifier.padding(start = 12.dp, end = 12.dp, top = 4.dp, bottom = 10.dp), maxLines = 2)
        } else Spacer(Modifier.height(10.dp))
    }
}
// Commands, paths and file contents: monospaced, in a box across the card.
private val CODE_FIELDS = setOf("command", "path", "file", "folder", "pattern", "diff", "content", "before", "after")
private const val LONG_CHARS = 400
private const val LONG_LINES = 6
@Composable private fun ApprovalCard(item: Item.Approval, agentName: String, onChoose: (choiceId: String, failed: () -> Unit) -> Unit, animate: Boolean) {
    val c = Rk.colors; val shown = remember(item, agentName) { AgentText.approval(item, agentName) }
    val pending = item.status == ApprovalStatus.PENDING; var choosing by remember(item.id, item.status) { mutableStateOf(false) }
    PanelCard(if (animate) Modifier.fadeUp(RukooDurations.CARD) else Modifier, padding = 0.dp) {
        Column(Modifier.fillMaxWidth().padding(12.dp)) {
            Text(shown.title.text(), style = if (pending) Rk.type.text14.medium.panel.lineHeight(1.4f) else Rk.type.text13.medium.panel,
                color = if (item.status == ApprovalStatus.EXPIRED) c.ink3 else c.ink)
            if (pending && shown.detail.isNotBlank()) SelectionContainer {
                Text(shown.detail, style = Rk.type.text12_5.panel.lineHeight(1.625f), color = c.ink2, modifier = Modifier.padding(top = 6.dp))
            }
            if (pending && shown.fields.isNotEmpty()) ApprovalFields(shown.fields, Modifier.padding(top = 10.dp))
        }
        val sorted = shown.choices.sortedBy { when (it.kind) { ChoiceKind.DANGER -> 0; ChoiceKind.DEFAULT -> 1; ChoiceKind.PRIMARY -> 2 } }
        val choose: (ShownChoice) -> Unit = { choice -> choosing = true; onChoose(choice.id) { choosing = false } }
        BoxWithConstraints(Modifier.fillMaxWidth().padding(start = 12.dp, end = 10.dp, bottom = 10.dp)) {
            val narrow = maxWidth <= 300.dp
            if (!pending) DecidedState(item, shown) else if (sorted.size > 3) SpacedColumn(8.dp) {
                ShimmerText(stringResource(R.string.agentui_items_waiting), style = Rk.type.text12.medium.panel)
                // Four choices (Hermes) don't fit on one row: two by two, so the primary never ends up alone.
                sorted.chunked(if (narrow) 1 else 2).forEach { pair ->
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        pair.forEach { choice -> ChoiceButton(choice, !choosing, Modifier.weight(1f)) { choose(choice) } }
                        if (pair.size == 1 && !narrow) Spacer(Modifier.weight(1f))
                    }
                }
            } else FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp),
                itemVerticalAlignment = Alignment.CenterVertically) {
                ShimmerText(stringResource(R.string.agentui_items_waiting), style = Rk.type.text12.medium.panel, modifier = Modifier.padding(vertical = 6.dp))
                Row(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.End)) {
                    sorted.forEach { choice -> ChoiceButton(choice, !choosing) { choose(choice) } }
                }
            }
        }
    }
}
@Composable private fun ChoiceButton(choice: ShownChoice, enabled: Boolean, modifier: Modifier = Modifier, onClick: () -> Unit) {
    RkPillButton(choice.label.text(), onClick, modifier, kind = when (choice.kind) {
        ChoiceKind.PRIMARY -> RkPillKind.PRIMARY; ChoiceKind.DANGER -> RkPillKind.DANGER; ChoiceKind.DEFAULT -> RkPillKind.SECONDARY
    }, size = RkPillSize.SM, enabled = enabled)
}
@Composable private fun DecidedState(item: Item.Approval, shown: ShownApproval) {
    val (label, tone) = when (item.status) {
        ApprovalStatus.APPROVED -> R.string.agentui_items_approved to DoneTone.APPROVED
        ApprovalStatus.DENIED -> R.string.agentui_items_denied to DoneTone.DECLINED
        else -> R.string.agentui_items_expired to DoneTone.EXPIRED
    }
    val doneLabel = stringResource(label)
    CenteredRow(gap = 8.dp) {
        DonePill(doneLabel, tone)
        // The chosen option is named only when there were several to choose from ("Approved  Allow for this turn").
        val chosen = if (shown.choices.size > 2) shown.choices.firstOrNull { it.id == item.decision }?.label?.text() else null
        if (chosen != null && chosen != doneLabel) EllipsizedText(chosen, Rk.type.text12_5.panel, Rk.colors.ink2)
    }
}
@Composable private fun ApprovalFields(fields: List<ShownField>, modifier: Modifier) = SpacedColumn(4.dp, modifier.fillMaxWidth()) {
    var i = 0
    while (i < fields.size) {
        if (fields[i].key in CODE_FIELDS) { CodeField(fields[i]); i++ } else {
            val start = i
            while (i < fields.size && fields[i].key !in CODE_FIELDS) i++
            FieldGrid(fields.subList(start, i))
        }
    }
}
@Composable private fun FieldGrid(fields: List<ShownField>) {
    val c = Rk.colors; val style = Rk.type.text12_5.panel
    Layout(content = {
        fields.forEach { f -> Text(f.label.text(), style = style, color = c.ink3); Column { FoldableValue(f, style, c.ink) } }
    }) { measurables, constraints ->
        val gap = 12.dp.roundToPx(); val rowGap = 4.dp.roundToPx()
        val labels = measurables.filterIndexed { i, _ -> i % 2 == 0 }; val values = measurables.filterIndexed { i, _ -> i % 2 == 1 }
        val labelWidth = labels.maxOfOrNull { it.maxIntrinsicWidth(Constraints.Infinity) }?.coerceAtMost((constraints.maxWidth * 0.4f).toInt()) ?: 0
        val valueWidth = (constraints.maxWidth - labelWidth - gap).coerceAtLeast(0)
        val placedLabels = labels.map { it.measure(Constraints(maxWidth = labelWidth)) }
        val placedValues = values.map { it.measure(Constraints(maxWidth = valueWidth)) }
        val heights = placedLabels.indices.map { max(placedLabels[it].height, placedValues[it].height) }
        layout(constraints.maxWidth, heights.sum() + rowGap * (heights.size - 1).coerceAtLeast(0)) {
            var y = 0
            heights.forEachIndexed { r, h ->
                placedLabels[r].placeRelative(0, y)
                placedValues[r].placeRelative(labelWidth + gap, y)
                y += h + rowGap
            }
        }
    }
}
@Composable private fun CodeField(f: ShownField) {
    val c = Rk.colors; val shape = RoundedCornerShape(6.dp)
    SpacedColumn(4.dp, Modifier.fillMaxWidth().padding(vertical = 2.dp)) {
        Text(f.label.text(), style = Rk.type.text12_5.panel, color = c.ink3)
        Column(Modifier.fillMaxWidth().background(c.inset, shape).border(1.dp, c.lineSoft, shape).padding(horizontal = 8.dp, vertical = 6.dp)) {
            FoldableValue(f, Rk.type.mono, c.ink)
        }
    }
}
@Composable private fun FoldableValue(f: ShownField, style: TextStyle, color: Color) {
    val c = Rk.colors; val value = f.value.text()
    val long = value.length > LONG_CHARS || value.lines().size > LONG_LINES
    var unfolded by rememberSaveable(f.label, value) { mutableStateOf(false) }; val folded = long && !unfolded
    SelectionContainer {
        Text(value, style = style, color = color, maxLines = if (folded) LONG_LINES else Int.MAX_VALUE, overflow = TextOverflow.Clip,
            modifier = if (folded) Modifier.graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen).drawWithContent {
                drawContent()
                drawRect(Brush.verticalGradient(0.55f to Color.Black, 1f to Color.Transparent), blendMode = BlendMode.DstIn)
            } else Modifier)
    }
    if (long) Text(stringResource(if (unfolded) R.string.agentui_approval_show_less else R.string.agentui_approval_show_all),
        style = Rk.type.text12.medium.panel, color = c.accentInk,
        modifier = Modifier.padding(top = 4.dp).rkClickable(RoundedCornerShape(3.dp)) { unfolded = !unfolded })
    if (f.truncated > 0) {
        val shown = NumberFormat.getIntegerInstance().format(f.truncated)
        Text(Txt.Plural(R.plurals.agentui_approval_truncated, f.truncated, listOf(shown)).text(), style = Rk.type.text12.panel, color = c.ink3,
            modifier = Modifier.padding(top = 4.dp))
    }
}
private val parser: Parser = Parser.builder().extensions(listOf(TablesExtension.create(), StrikethroughExtension.create())).postProcessor(Autolinks).build()
// HTML stays text. commonmark's inline parser recurses per level of emphasis, link or image: too deep shows as plain text, not a crash.
fun parseMarkdown(text: String): Document = try {
    parser.parse(text) as Document
} catch (_: StackOverflowError) { Document().apply { appendChild(Paragraph().apply { appendChild(MdText(text)) }) } }
private object Autolinks : PostProcessor {
    private val extractor = LinkExtractor.builder().linkTypes(EnumSet.of(LinkType.URL, LinkType.EMAIL)).build()
    override fun process(node: Node): Node {
        val texts = ArrayList<MdText>(); val stack = ArrayDeque<Node>()
        stack.addLast(node)
        while (stack.isNotEmpty()) {
            when (val n = stack.removeLast()) {
                is Link -> Unit // the text of a link is a link already
                is MdText -> texts += n
                else -> n.children().forEach(stack::addLast)
            }
        }
        texts.forEach(::linkify)
        return node
    }
    private fun linkify(original: MdText) {
        val literal = original.literal; val spans = extractor.extractSpans(literal).toList()
        if (spans.none { it is LinkSpan }) return
        var last: Node = original
        for (span in spans) {
            val text = MdText(literal.substring(span.beginIndex, span.endIndex))
            val next = if (span is LinkSpan) {
                Link(if (span.type == LinkType.EMAIL) "mailto:${text.literal}" else text.literal, null).apply { appendChild(text) }
            } else text
            last.insertAfter(next); last = next
        }
        original.unlink()
    }
}
private fun Node.children(): List<Node> = generateSequence(firstChild) { it.next }.toList()
private const val CARET = "caret"
// A prompt-injected answer can nest quotes, lists or emphasis thousands deep; the renderer recurses, so past these a node shows as plain text.
private const val MAX_BLOCK_NESTING = 12
private const val MAX_INLINE_NESTING = 32
private fun flatText(node: Node): String {
    val out = StringBuilder()
    val stack = ArrayDeque<Node?>() // a null entry stands for a line break after a block
    stack.addLast(node)
    while (stack.isNotEmpty()) {
        when (val n = stack.removeLast()) {
            null -> out.append('\n')
            is MdText -> out.append(n.literal); is Code -> out.append(n.literal)
            is FencedCodeBlock -> out.append(n.literal); is IndentedCodeBlock -> out.append(n.literal)
            is HtmlInline -> out.append(n.literal); is HtmlBlock -> out.append(n.literal)
            is SoftLineBreak, is HardLineBreak -> out.append('\n')
            else -> {
                if (n is Paragraph || n is Heading) stack.addLast(null)
                var child = n.lastChild // last first, so they come off in document order
                while (child != null) { stack.addLast(child); child = child.previous }
            }
        }
    }
    return out.toString().trimEnd()
}
@Immutable private class MdStyle(val text: TextStyle, val color: Color, val colors: RukooColors, val onLink: (String) -> Unit)
@Composable fun AgentMarkdown(document: Document, modifier: Modifier = Modifier, style: TextStyle = Rk.type.panelProse, color: Color = Rk.colors.ink,
    caret: Boolean = false, onLink: (String) -> Unit,
) {
    val c = Rk.colors; val md = remember(style, color, c, onLink) { MdStyle(style, color, c, onLink) }
    val blocks = document.children()
    SpacedColumn(8.dp, modifier) {
        if (blocks.isEmpty() && caret) InlineBlock(AnnotatedString(""), md, caret = true)
        blocks.forEachIndexed { i, node -> Block(node, md, caret && i == blocks.lastIndex, depth = 0, nesting = 0) }
    }
}
@Composable private fun Block(node: Node, md: MdStyle, caret: Boolean, depth: Int, nesting: Int) {
    val c = md.colors
    if (nesting >= MAX_BLOCK_NESTING) return InlineBlock(AnnotatedString(flatText(node)), md, caret)
    when (node) {
        is Paragraph -> InlineBlock(inline(node, md), md, caret)
        // Desktop shows headings as bold lines, not as large titles: a chat answer stays a chat answer.
        is Heading -> InlineBlock(inline(node, md), md, caret, md.text.copy(fontWeight = RukooWeights.Semibold))
        is BulletList -> ListBlock(node, ordered = false, start = 1, md, caret, depth, nesting + 1)
        is OrderedList -> ListBlock(node, ordered = true, start = node.markerStartNumber ?: 1, md, caret, depth, nesting + 1)
        is FencedCodeBlock -> CodeBlock(node.literal.trimEnd('\n'), md, caret); is IndentedCodeBlock -> CodeBlock(node.literal.trimEnd('\n'), md, caret)
        is BlockQuote -> Row(Modifier.height(IntrinsicSize.Min)) {
            Box(Modifier.width(2.dp).fillMaxHeight().background(c.lineStrong))
            val inner = node.children(); val quoted = MdStyle(md.text, c.ink2, c, md.onLink)
            SpacedColumn(8.dp, Modifier.padding(start = 10.dp)) {
                inner.forEachIndexed { i, child -> Block(child, quoted, caret && i == inner.lastIndex, depth, nesting + 1) }
            }
        }
        is ThematicBreak -> Box(Modifier.fillMaxWidth().padding(vertical = 4.dp).height(1.dp).background(c.line))
        is TableBlock -> TableView(node, md)
        is HtmlBlock -> InlineBlock(AnnotatedString(node.literal.trimEnd()), md, caret)
        else -> { val inner = node.children(); inner.forEachIndexed { i, child -> Block(child, md, caret && i == inner.lastIndex, depth, nesting + 1) } }
    }
}
@Composable private fun InlineBlock(text: AnnotatedString, md: MdStyle, caret: Boolean, style: TextStyle = md.text) {
    if (!caret) return Text(text, style = style, color = md.color)
    val withCaret = buildAnnotatedString { append(text); appendInlineContent(CARET, "​") }
    val content = remember(md.colors.ink) {
        // A solid 2dp bar while text arrives; it goes away when the answer is complete (SKILL.md).
        mapOf(CARET to InlineTextContent(Placeholder(0.16.em, 1.05.em, PlaceholderVerticalAlign.TextCenter)) {
            Box(Modifier.width(2.dp).fillMaxHeight().background(md.colors.ink))
        })
    }
    Text(withCaret, style = style, color = md.color, inlineContent = content)
}
@Composable private fun ListBlock(node: Node, ordered: Boolean, start: Int, md: MdStyle, caret: Boolean, depth: Int, nesting: Int) {
    val items = node.children().filterIsInstance<ListItem>()
    SpacedColumn(3.dp) { items.forEachIndexed { index, item ->
        Row {
            val marker = when { ordered -> "${start + index}."; depth == 0 -> "•"; else -> "◦" }
            Text(marker, style = md.text, color = md.colors.ink3, modifier = Modifier.widthIn(min = 20.dp).padding(end = 4.dp))
            val inner = item.children()
            SpacedColumn(8.dp, Modifier.weight(1f)) {
                inner.forEachIndexed { i, child -> Block(child, md, caret && index == items.lastIndex && i == inner.lastIndex, depth + 1, nesting) }
            }
        }
    } }
}
@Composable private fun CodeBlock(code: String, md: MdStyle, caret: Boolean) {
    val c = md.colors; val shape = RoundedCornerShape(8.dp)
    Box(Modifier.fillMaxWidth().background(c.raised, shape).border(1.dp, c.line, shape).horizontalScroll(rememberScrollState())
        .padding(horizontal = 10.dp, vertical = 8.dp)) {
        val style = Rk.type.mono.lineHeight(1.55f)
        InlineBlock(AnnotatedString(code), MdStyle(style, c.ink, c, md.onLink), caret, style)
    }
}
private fun inline(node: Node, md: MdStyle): AnnotatedString = buildAnnotatedString { appendChildren(node, md, 0) }
private fun AnnotatedString.Builder.appendChildren(parent: Node, md: MdStyle, level: Int) {
    var child = parent.firstChild
    while (child != null) { appendInline(child, md, level + 1); child = child.next }
}
private fun AnnotatedString.Builder.appendLink(url: String, node: Node, md: MdStyle, level: Int) {
    val body: AnnotatedString.Builder.() -> Unit = { if (node.firstChild != null) appendChildren(node, md, level) else append(url) }
    if (!ChatFormat.safeLink(url)) return body()
    val styles = TextLinkStyles(SpanStyle(color = md.colors.accentInk, textDecoration = TextDecoration.Underline))
    withLink(LinkAnnotation.Url(url, styles) { md.onLink(url) }) { body() }
}
private fun AnnotatedString.Builder.appendInline(node: Node, md: MdStyle, level: Int) {
    if (level >= MAX_INLINE_NESTING) return append(flatText(node))
    when (node) {
        is MdText -> append(node.literal)
        is Emphasis -> withStyle(SpanStyle(fontStyle = FontStyle.Italic)) { appendChildren(node, md, level) }
        is StrongEmphasis -> withStyle(SpanStyle(fontWeight = RukooWeights.Semibold)) { appendChildren(node, md, level) }
        is Strikethrough -> withStyle(SpanStyle(textDecoration = TextDecoration.LineThrough)) { appendChildren(node, md, level) }
        is Code -> withStyle(SpanStyle(fontFamily = RukooMono, fontSize = 0.88.em, background = md.colors.raised)) { append(node.literal) }
        is Link -> appendLink(node.destination, node, md, level)
        // Rukoo never loads images from agent text: the alt text stands in, as a link when it is a safe one.
        is Image -> appendLink(node.destination, node, md, level)
        // Desktop keeps a single line break as a line break: agents write lists of lines that way.
        is SoftLineBreak, is HardLineBreak -> append("\n")
        is HtmlInline -> append(node.literal); else -> appendChildren(node, md, level)
    }
}
private class TableRowData(val header: Boolean, val cells: List<AnnotatedString>)
@Composable private fun TableView(node: TableBlock, md: MdStyle) {
    val c = md.colors
    val rows = remember(node, md) { node.children().flatMap { section ->
        section.children().map { row -> TableRowData(section is TableHead, row.children().filterIsInstance<TableCell>().map { inline(it, md) }) }
    } }
    val columns = rows.maxOfOrNull { it.cells.size } ?: 0
    if (rows.isEmpty() || columns == 0) return
    val cellStyle = Rk.type.text12_5.lineHeight(1.5f); val shape = RoundedCornerShape(8.dp)
    val rowBottoms = remember(rows.size) { IntArray(rows.size) }; val line = c.line
    Box(Modifier.horizontalScroll(rememberScrollState()).border(1.dp, line, shape).background(Color.Transparent, shape)) {
        Layout(content = {
            rows.forEach { row ->
                repeat(columns) { col ->
                    Box(propagateMinConstraints = true) {
                        Text(row.cells.getOrElse(col) { AnnotatedString("") },
                            style = if (row.header) cellStyle.copy(fontWeight = RukooWeights.Semibold) else cellStyle,
                            color = md.color, modifier = Modifier.fillMaxSize().background(if (row.header) c.inset else Color.Transparent)
                                .padding(horizontal = 10.dp, vertical = 6.dp))
                    }
                }
            }
        }, modifier = Modifier.drawWithContent {
            drawContent()
            val stroke = 1.dp.toPx()
            rowBottoms.dropLast(1).forEach { y -> drawLine(line, Offset(0f, y.toFloat()), Offset(size.width, y.toFloat()), stroke) }
        }) { measurables, _ ->
            // Columns as wide as their widest cell (56 to 240dp); each cell gets its column's width and row's height, so header fills cover it.
            val maxCell = 240.dp.roundToPx(); val minCell = 56.dp.roundToPx()
            val widths = IntArray(columns) { col ->
                rows.indices.maxOf { r -> measurables[r * columns + col].maxIntrinsicWidth(Constraints.Infinity) }.coerceIn(minCell, maxCell)
            }
            val heights = IntArray(rows.size) { r -> (0 until columns).maxOf { col -> measurables[r * columns + col].minIntrinsicHeight(widths[col]) } }
            val placeables = measurables.mapIndexed { i, m -> m.measure(Constraints.fixed(widths[i % columns], heights[i / columns])) }; var y = 0
            heights.forEachIndexed { r, h -> y += h; rowBottoms[r] = y }
            layout(widths.sum(), heights.sum()) {
                var top = 0
                rows.indices.forEach { r ->
                    var left = 0
                    repeat(columns) { col -> placeables[r * columns + col].placeRelative(left, top); left += widths[col] }
                    top += heights[r]
                }
            }
        }
    }
}
