package nl.bvdm.rukoo.ui.root

import android.content.Context
import android.net.Uri
import androidx.activity.compose.PredictiveBackHandler
import androidx.compose.animation.*
import androidx.compose.animation.core.*
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.*
import androidx.compose.foundation.interaction.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.*
import androidx.compose.ui.platform.*
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.unit.*
import androidx.lifecycle.*
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.*
import nl.bvdm.rukoo.*
import nl.bvdm.rukoo.R
import nl.bvdm.rukoo.core.ResourceStrings
import nl.bvdm.rukoo.core.RukooJson
import nl.bvdm.rukoo.core.orNullUnlessCancelled
import nl.bvdm.rukoo.mail.MailException
import nl.bvdm.rukoo.mail.compose.toOutgoing
import nl.bvdm.rukoo.mail.model.*
import nl.bvdm.rukoo.mail.model.Address
import nl.bvdm.rukoo.mail.model.QuickFilter as ListFilter
import nl.bvdm.rukoo.ui.*
import nl.bvdm.rukoo.ui.agent.AgentToasts
import nl.bvdm.rukoo.ui.agent.ChatListSheet
import nl.bvdm.rukoo.ui.agent.ChatPane as AgentChatPane
import nl.bvdm.rukoo.ui.agent.DraftCards
import nl.bvdm.rukoo.ui.chat.*
import nl.bvdm.rukoo.ui.components.*
import nl.bvdm.rukoo.ui.composer.ComposerFiles
import nl.bvdm.rukoo.ui.composer.ComposerPane
import nl.bvdm.rukoo.ui.composer.Recipients
import nl.bvdm.rukoo.ui.mail.*
import nl.bvdm.rukoo.ui.onboarding.OnboardingScreen
import nl.bvdm.rukoo.ui.reader.*
import nl.bvdm.rukoo.ui.settings.NotificationPermission
import nl.bvdm.rukoo.ui.settings.SettingsRoutes
import nl.bvdm.rukoo.ui.settings.SettingsScreen
import nl.bvdm.rukoo.ui.theme.*
import nl.bvdm.rukoo.workspaces.*

/** Things the root does with a Context: open a link in a Custom Tab. */
sealed interface UiEffect { data class OpenUrl(val url: String) : UiEffect }
// To: the chat about the email, or null for a new chat about it; Missing: the email can't be read, so the chat stays as it is.
sealed interface ChatFollow { data class To(val conversationId: String?) : ChatFollow; data object Missing : ChatFollow }
/** Navigation state for both layouts, above the layout so folding keeps everything, and the panes' way to [services]. */
class AppViewModel(val services: AppServices, saved: SavedStateHandle = SavedStateHandle()) : ViewModel(), MailUiHost, ChatUiHost {
    private val navigation = SavedNavigation(saved)
    internal val roomVisits = RoomVisits(saved)
    private val _state = MutableStateFlow(navigation.restore(services.workspaces != null))
    val state: StateFlow<NavState> = _state.asStateFlow(); private val twoPaneFlow = MutableStateFlow(false)
    val twoPane: Boolean get() = twoPaneFlow.value
    var chatFocused: Boolean = false // set on focus by the agent chat's input, so folding keeps it in front
    var chatComposerFocused: ChatPane? = null
    val mailUi = MailUi(services.mail, viewModelScope, this, categories = services.categories)
    val chatState: StateFlow<ChatState> = services.workspaces?.state ?: MutableStateFlow(ChatState()).asStateFlow()
    val chatUi = ChatUi(services.workspaces, viewModelScope, this, mailUi.toasts) { chatState.value }
    @OptIn(ExperimentalCoroutinesApi::class) val chatView: StateFlow<WorkspaceView?> = run {
        val workspaces = services.workspaces ?: return@run MutableStateFlow<WorkspaceView?>(null).asStateFlow()
        _state.map { if (it.mode == AppMode.CHAT) it.chat.workspaceId else null }.distinctUntilChanged()
            .flatMapLatest { id -> (if (id == null) flowOf<WorkspaceView?>(null) else workspaces.view(id)).catch { emit(null) } }
            .stateIn(viewModelScope, SharingStarted.Eagerly, null)
    }
    private val _effects = MutableSharedFlow<UiEffect>(extraBufferCapacity = 8); val effects: SharedFlow<UiEffect> = _effects
    var sending by mutableStateOf(false)
        private set
    private val composerWork = Mutex() // saving, deleting and sending the open draft wait for each other
    private var shownIds: List<String> by mutableStateOf(emptyList()) // the list's rows in order, for Previous, Next and detach
    private val _chatEmails = MutableStateFlow<List<String>>(emptyList())
    val chatEmails: StateFlow<List<String>> = _chatEmails.asStateFlow()
    private var chatOnlyOpened = false // declared before init: its collectors run at once and read these
    private val _askChatNotifications = MutableStateFlow(false); private var chatNotificationsAsked = false
    val askChatNotifications: StateFlow<Boolean> = _askChatNotifications.asStateFlow()
    private val _carriedJoin = MutableStateFlow<InviteLink?>(null)
    val carriedJoin: StateFlow<InviteLink?> = _carriedJoin.asStateFlow()
    private var chatChanges = 0 // how often the user changed the chat on screen (opened, closed, started); see followOpened
    private data class ChatOnScreen(val ws: String?, val room: String?, val thread: String?)
    private var seenWorkspaces: Map<String, String> = emptyMap() // one that disappears while open, having been here, was taken away
    private var lastView: WorkspaceView? = null; private var chatWasAvailable = false
    private var chatWasSignedIn = false
    init {
        _state.map { it.overlay == Overlay.SETTINGS }.distinctUntilChanged().onEach { open -> if (!open) _carriedJoin.value = null }.launchIn(viewModelScope)
        combine(chatState, _state.map { it.overlay }.distinctUntilChanged()) { s, overlay -> s.pendingJoin && s.signedIn && s.available && overlay == null }
            .distinctUntilChanged().onEach { due -> if (due && _state.value.mode != AppMode.CHAT) setMode(AppMode.CHAT) }.launchIn(viewModelScope)
        combine(chatState, services.mail.accounts, services.mail.loaded) { s, accounts, loaded -> loaded && accounts.isEmpty() && s.available && s.signedIn }
            .distinctUntilChanged().onEach { chatOnly ->
                if (chatOnly && !chatOnlyOpened) { chatOnlyOpened = true; if (_state.value.mode != AppMode.CHAT) setMode(AppMode.CHAT) }
            }.launchIn(viewModelScope)
        combine(chatState, services.mail.accounts, services.mail.loaded) { s, accounts, loaded ->
            loaded && accounts.isEmpty() && s.available && s.signedIn && s.workspaces.isNotEmpty()
        }.distinctUntilChanged().onEach { if (it) askChatNotifications() }.launchIn(viewModelScope)
        services.composer.state.map { it != null }.distinctUntilChanged().onEach { open -> // an agent's write_draft opens it without the UI
            set { s -> if (open && !s.composerOpen) s.composerOpened(byUser = false) else if (!open && s.composerOpen) s.composerClosed() else s }
        }.launchIn(viewModelScope)
        val teamChat = chatState.map { it.available }.distinctUntilChanged()
        combine(state, services.composer.state, twoPaneFlow, teamChat) { nav, composer, two, available -> AgentScreen(nav, composer, two, available) }
            .onEach { (nav, composer, two, available) ->
                services.screen.update { it.copy(view = nav.view, openMessageId = nav.openMessageId, selectedIds = nav.checked, composer = composer,
                    chatConversationId = if (chatVisible(nav, two, available)) nav.chatConversationId else null) }
            }.launchIn(viewModelScope)
        combine(state, twoPaneFlow, services.screen.state.map { it.foreground }.distinctUntilChanged(), teamChat) { nav, two, foreground, available ->
            if (foreground && chatVisible(nav, two, available)) nav.chatConversationId else null
        }.distinctUntilChanged().onEach { services.agents.watch(it) }.launchIn(viewModelScope)
        services.workspaces?.let { workspaces ->
            viewModelScope.launch { chatState.collect(::onChatState) }
            viewModelScope.launch { chatView.collect(::onChatView) }
            val available = chatState.map { it.available }.distinctUntilChanged()
            combine(_state, twoPaneFlow, services.screen.state.map { it.foreground }.distinctUntilChanged(), available) { nav, two, foreground, on ->
                if (foreground && on) chatOnScreen(nav, two) else null
            }.distinctUntilChanged().onEach { s -> workspaces.onScreen(s?.ws, s?.room, s?.thread) }.launchIn(viewModelScope)
            viewModelScope.launch {
                combine(_state, twoPaneFlow, available) { nav, two, on -> if (on) roomSelected(nav) to roomShown(nav, two) else null to null }
                    .distinctUntilChanged().collect { (selected, shown) ->
                        if (roomVisits.selected != selected) roomVisits.close()
                        if (shown != null && roomVisits.selected == null) {
                            roomVisits.open(shown.first, shown.second)
                            launch { orNullUnlessCancelled { workspaces.open(shown.first, shown.second) } }
                        }
                    }
            }
        }
    }
    private data class AgentScreen(val nav: NavState, val composer: ComposerState?, val two: Boolean, val available: Boolean)
    private fun chatVisible(nav: NavState, two: Boolean, chatAvailable: Boolean): Boolean = nav.shown(chatAvailable).let { shown ->
        shown.mode == AppMode.MAIL && shown.chatOpen && shown.overlay == null && (if (two) shown.twoPanes().right == Pane.CHAT else shown.top == Pane.CHAT)
    }
    private fun set(transform: (NavState) -> NavState) {
        val before = _state.value; val after = transform(before)
        if (after != before) { _state.value = after; navigation.save(after) }
    }
    fun onLayout(twoPane: Boolean) { // the panes fold before the layout changes, so a room in front never looks closed (§3.18)
        if (twoPaneFlow.value && !twoPane)
            set { it.shown(chatState.value.available).folded(services.composer.current()?.dirty == true, chatFocused, chatComposerFocused) }
        twoPaneFlow.value = twoPane
    }
    fun interacted(pane: Pane) = set { it.interacted(pane) }
    fun selectView(view: MailView) {
        set { it.selectView(view) }
        view.accountId?.let { account -> view.folder?.let { folder -> viewModelScope.launch { runCatching { services.mail.openFolder(account, folder) } } } }
    }
    fun openMessage(id: String) { // and marks it read, as desktop's openMessage does (drafts stay as they are)
        set { it.openMessage(id) }
        viewModelScope.launch {
            val m = runCatching { services.mail.summary(id) }.getOrNull() ?: return@launch
            if (m.unread && m.role != FolderRole.DRAFTS) { set { it.keep(id) }; runCatching { services.mail.setFlags(listOf(id), unread = false) } }
        }
    }
    fun messageGone(id: String) = set { it.messageGone(id) }
    fun listShown(ids: List<String>) { shownIds = ids }
    fun listPosition(key: String) = navigation.position(key)
    fun keepListPosition(key: String, index: Int, offset: Int) = navigation.remember(key, index, offset)
    fun neighbour(id: String, step: Int): String? = shownIds.indexOf(id).takeIf { it >= 0 }?.let { shownIds.getOrNull(it + step) }
    fun setFilter(filter: ListFilter) = set { it.setFilter(filter) }
    fun openSearch() = set { it.openSearch() }
    fun setQuery(text: String) = set { it.setQuery(text) }
    fun setSearchAll(all: Boolean) = set { it.setSearchAll(all) }
    fun closeSearch() = set { it.closeSearch() }
    fun toggleChecked(id: String) = set { it.toggleChecked(id) }
    fun setChecked(ids: List<String>) = set { it.setChecked(ids) }
    fun clearChecked() = set { it.clearChecked() }
    fun toggleStack(key: String) = set { it.toggleStack(key) }
    fun setCategory(id: String?) = set { it.setCategory(id) }
    fun setSort(sort: SortOrder) { viewModelScope.launch { services.settings.update { it.copy(sort = sort) } } }
    fun setDensity(density: nl.bvdm.rukoo.settings.Density) { viewModelScope.launch { services.settings.update { it.copy(density = density) } } }
    override fun detach(ids: Collection<String>): Boolean {
        val nav = _state.value; val open = nav.openMessageId
        val wasOpen = open != null && open in ids
        set { it.copy(checked = it.checked - ids.toSet()) }
        if (wasOpen) ListModel.nextAfter(shownIds, open, ids)
            .let { next -> if (next != null && (twoPane || nav.top == Pane.READER)) openMessage(next) else messageGone(open!!) }
        shownIds = shownIds - ids.toSet(); return wasOpen
    }
    override fun reopen(id: String) = openMessage(id)
    override fun openUrl(url: String) { _effects.tryEmit(UiEffect.OpenUrl(url)) }
    override fun composeMailto(fields: MailtoFields) = newMessage(fields)
    override fun showFolder(accountId: String, path: String) = selectView(MailView.folder(accountId, path))
    fun openChat(conversationId: String? = null, emailId: String? = null, withoutEmail: Boolean = false) {
        val email = if (withoutEmail) null
            else emailId ?: if (conversationId != null) services.agents.get(conversationId)?.message?.id else _state.value.openMessageId
        chatChanges++
        set { it.openChat(conversationId, email) }
    }
    suspend fun followOpened(openId: String, lookup: suspend () -> ChatFollow): Boolean {
        val before = _state.value.chatConversationId; val began = chatChanges
        val found = lookup() as? ChatFollow.To ?: return false
        if (chatChanges != began) return false
        var followed = false
        set { now -> if (!now.chatOpen || now.openMessageId != openId || now.chatConversationId != before) now
            else now.followEmail(found.conversationId, openId).also { followed = true } }
        return followed
    }
    fun openRoute(route: NotificationRoute) {
        if (route !is NotificationRoute.Room && _state.value.mode != AppMode.MAIL) set { it.setMode(AppMode.MAIL) } // Mail's and the agent chat's routes
        when (route) {
            is NotificationRoute.Composer -> if (services.composer.isOpen) showComposer() else route.chat?.let(::openRoute)
            is NotificationRoute.Chat -> openChat(route.conversationId, route.messageId)
            is NotificationRoute.Message -> { openMessage(route.messageId); showCategoryOf(route.messageId) }
            is NotificationRoute.Inbox -> viewModelScope.launch {
                withTimeoutOrNull(LOAD_WAIT_MS) { services.mail.loaded.first { it } }
                val accounts = services.mail.accounts.value // with one account its inbox is All inboxes already
                selectView(MailView(ViewKind.INBOX, route.accountId.takeIf { id -> accounts.size > 1 && accounts.any { it.id == id } }))
            }
            is NotificationRoute.Room -> openChatRoute(route)
        }
    }
    private fun showCategoryOf(id: String) { // a notified email Inbox or its tab leaves out shows its own category (desktop's openMessage)
        val categories = services.categories ?: return
        viewModelScope.launch {
            val m = runCatching { services.mail.summary(id) }.getOrNull() ?: return@launch
            fun applies(nav: NavState) =
                nav.view.kind == ViewKind.INBOX && !nav.searching && nav.openMessageId == id && nav.view.accountId.let { it == null || it == m.accountId }
            val nav = _state.value
            if (!applies(nav)) return@launch
            val lookup = withContext(Dispatchers.Default) { categories.lookup(services.mail.accounts.value, listOf(m)) }
            val own = lookup[m] ?: return@launch
            val tab = nav.category?.takeIf { tab -> categories.state.value.categories.any { it.id == tab } }
            if (ListModel.categoryRows(listOf(m), lookup, tab, inbox = true).isNotEmpty()) return@launch
            set { now -> if (applies(now) && now.view == nav.view && now.category == nav.category) now.copy(category = own, checked = emptyList()) else now }
        }
    }
    fun addToChat(ids: List<String>) { // desktop addToChatItem: the open chat gets the emails, else a new chat about the first
        if (ids.isEmpty()) return else _chatEmails.value = ids.distinct()
        val nav = _state.value; set { it.clearChecked() }
        if (nav.chatOpen && nav.chatConversationId != null) openChat(nav.chatConversationId) else openChat(null, ids.first())
    }
    fun takeChatEmails(): List<String> = _chatEmails.value.also { _chatEmails.value = emptyList() }
    fun chatStarting() { chatChanges++ }
    fun chatCreated(conversationId: String) = set { it.chatCreated(conversationId) }
    fun closeChat() { chatChanges++; set { it.closeChat() } }
    fun showList() = set { it.showList(twoPane) }
    private fun chatOnScreen(nav: NavState, two: Boolean): ChatOnScreen? {
        val c = nav.chat; val ws = c.workspaceId?.takeIf { nav.mode == AppMode.CHAT } ?: return null
        if (nav.overlay != null) return ChatOnScreen(ws, null, null) // Settings over Chat hides the room, but the workspace stays live
        val room = c.roomId?.takeIf { two || c.top != ChatPane.HOME }
        return ChatOnScreen(ws, room, c.threadRoot?.takeIf { room != null && (two || c.top == ChatPane.THREAD) })
    }
    private fun roomShown(nav: NavState, two: Boolean): Pair<String, String>? = roomSelected(nav)?.takeIf { two || nav.chat.top != ChatPane.HOME }
    private fun roomSelected(nav: NavState): Pair<String, String>? =
        if (nav.mode != AppMode.CHAT) null else nav.chat.workspaceId?.let { ws -> nav.chat.roomId?.let { ws to it } }
    private fun onChatState(s: ChatState) { // only losing team chat sends a person in Chat to Mail (§3.1)
        if (chatWasAvailable && !s.available && _state.value.mode == AppMode.CHAT) set { it.setMode(AppMode.MAIL) }
        chatWasAvailable = s.available
        if (chatWasSignedIn && !s.signedIn) chatUi.forgetComposers() // the session's drafts went with the cache (§3.4)
        chatWasSignedIn = s.signedIn
        val ids = s.workspaces.associate { it.id to it.name }; val current = _state.value.chat.workspaceId
        if (current != null && current !in ids && s.available && s.signedIn && s.storage) {
            val name = seenWorkspaces[current]
            if (name != null && !chatUi.wasExpected(current)) mailUi.toasts.showToast(chatUi.strings.get(R.string.chat_gone_workspace_title, name))
            if (name != null || ids.isNotEmpty()) set { it.workspaceGone(current) }
        }
        seenWorkspaces = ids; pickWorkspace(s)
    }
    fun noticeLostUnsent() {
        val lost = services.workspaces?.takeLostUnsent() ?: 0
        if (lost > 0) mailUi.toasts.showError(chatUi.strings.plural(R.plurals.chat_lost_unsent, lost, lost))
    }
    private fun pickWorkspace(s: ChatState = chatState.value) {
        if (_state.value.chat.workspaceId != null || !s.signedIn || s.workspaces.isEmpty()) return
        val id = s.selected?.takeIf { id -> s.workspaces.any { it.id == id } } ?: s.workspaces.first().id
        set { now -> if (now.chat.workspaceId == null) now.copy(chat = ChatNav(workspaceId = id)) else now }
        val workspaces = services.workspaces ?: return; if (id != s.selected) viewModelScope.launch { orNullUnlessCancelled { workspaces.select(id) } }
    }
    private fun onChatView(v: WorkspaceView?) {
        val nav = _state.value; val before = lastView?.takeIf { v != null && it.ws.id == v.ws.id }
        if (v == null || v.ws.id != nav.chat.workspaceId) { lastView = null; return }
        lastView = v; if (before == null) return
        val ids = v.rooms.mapTo(HashSet()) { it.id }; val had = before.rooms.associateBy { it.id }
        val open = nav.chat.roomId
        if (open != null && open in had && open !in ids) { // evicted, deleted or left elsewhere while open: back to the list, saying so
            if (!chatUi.wasExpected(open)) {
                val room = had.getValue(open)
                val title = if (room.kind == RoomKind.DM) chatUi.names().dmTitle(room.participants, before.members.associateBy { it.id }, before.me.id)
                    else "#${room.name.orEmpty()}"
                mailUi.toasts.showToast(chatUi.strings.get(R.string.chat_gone_conversation_title, title))
            }
            set { it.roomGone(open) }
        }
        nav.chat.sheetTarget?.let { target -> if (target != open && target in had && target !in ids) set { it.roomGone(target) } }
    }
    fun setMode(mode: AppMode) {
        if (mode == AppMode.CHAT && !chatState.value.available) return
        set { it.setMode(mode).copy(drawerOpen = false) }
        if (mode == AppMode.CHAT) pickWorkspace()
    }
    override fun selectWorkspace(id: String?) {
        set { it.selectWorkspace(id) }; val workspaces = services.workspaces ?: return
        viewModelScope.launch { orNullUnlessCancelled { workspaces.select(id) } }
    }
    override fun openRoom(id: String, at: Long?) {
        val ws = _state.value.chat.workspaceId; val workspaces = services.workspaces
        if (at == null || ws == null || workspaces == null) return set { it.openRoom(id) }
        val count = roomVisits.open(ws, id, at); set { it.openRoom(id) }
        viewModelScope.launch {
            orNullUnlessCancelled { workspaces.open(ws, id, at) }
            val loaded = orNullUnlessCancelled { withTimeoutOrNull(LOAD_WAIT_MS) { workspaces.timeline(ws, id).firstOrNull() } }
            roomVisits.loaded(count, loaded); val root = loaded?.events?.firstOrNull { it.seq == at }?.root ?: return@launch
            set { now -> // a reply opens its thread only while this opening is current and the room on screen
                val current = roomVisits.state.value?.count == count && roomShown(now, twoPane) == (ws to id)
                if (current && now.chat.threadRoot == null) now.openThread(root, at) else now
            }
        }
    }
    private fun openChatRoute(route: NotificationRoute.Room) {
        if (services.workspaces == null) return
        viewModelScope.launch {
            withTimeoutOrNull(LOAD_WAIT_MS) { chatState.first { s -> s.available && s.signedIn && s.workspaces.any { it.id == route.workspaceId } } }
                ?: return@launch
            set { it.closeOverlay() }
            selectWorkspace(route.workspaceId) // first, so switching to Chat doesn't pick another one meanwhile
            setMode(AppMode.CHAT); openRoom(route.roomId, route.seq)
        }
    }
    fun openThread(root: String) = set { it.openThread(root) }
    override fun openThread(ws: String, room: String, root: String) {
        val now = _state.value.chat; if (now.workspaceId != ws) return
        if (now.roomId != room) openRoom(room)
        openThread(root)
    }
    fun closeThread() = set { it.closeThread() }
    fun threadTargetShown(root: String) = set { it.threadTargetShown(root) }
    private val _threadsSeen = MutableStateFlow(ThreadsSeen())
    val threadsSeen: StateFlow<ThreadsSeen> = _threadsSeen.asStateFlow()
    fun threadShown(ws: String, room: String, root: String, seqs: Set<Long>) {
        val opening = roomVisits.state.value?.takeIf { it.ws == ws && it.room == room }?.count?.takeIf { seqs.isNotEmpty() } ?: return
        _threadsSeen.update { it.with(ws, room, opening, root, seqs) }
    }
    fun openThreadAt(root: String, at: Long) = set { it.openThread(root, at) }
    fun openChatSheet(sheet: ChatSheet, target: String? = null) = set { it.openChatSheet(sheet, target) }
    fun closeChatSheet() = set { it.closeChatSheet() }
    fun setChatFilter(filter: ChatFilter) = set { it.setChatFilter(filter) }
    fun chatInteracted(pane: ChatPane) = set { it.chatInteracted(pane) }
    fun openSettings() = set { it.openOverlay(Overlay.SETTINGS) }
    private var settingsStart: List<String>? = null // the pages Settings opens on next, bottom first; taken once
    fun openSettings(pages: List<String>) { settingsStart = pages; openSettings() }
    fun takeSettingsStart(): List<String>? = settingsStart.also { settingsStart = null }
    fun openOnboarding() = set { it.openOverlay(Overlay.ONBOARDING) }
    fun dropCarriedJoin() { _carriedJoin.value = null }
    fun openAccountWithLink(page: String, link: InviteLink?) { _carriedJoin.value = link; openSettings(listOf(SettingsRoutes.RUKOO, page)) }
    private var onboardingStart: String? = null
    fun openChatJoin() { onboardingStart = ONBOARDING_CHAT; openOnboarding() }
    fun takeOnboardingStart(): String? = onboardingStart.also { onboardingStart = null }
    fun firstWorkspace() {
        viewModelScope.launch { runCatching { services.settings.update { if (it.chatAppsTip.isEmpty()) it.copy(chatAppsTip = "show") else it } } }
    }
    private fun askChatNotifications() { // once per install, kept in AppSettings.chatNotificationsAsked
        if (chatNotificationsAsked) return else chatNotificationsAsked = true
        viewModelScope.launch { if (!runCatching { services.settings.current().chatNotificationsAsked }.getOrDefault(true)) _askChatNotifications.value = true }
    }
    fun chatNotificationsAsked() {
        _askChatNotifications.value = false
        viewModelScope.launch { runCatching { services.settings.update { it.copy(chatNotificationsAsked = true) } } }
    }
    fun hideAppsTip() { viewModelScope.launch { runCatching { services.settings.update { it.copy(chatAppsTip = "done") } } } }
    fun openDesktopApp() { _effects.tryEmit(UiEffect.OpenUrl(DESKTOP_APP_URL)) }
    fun closeOverlay() = set { it.closeOverlay() }
    fun openDrawer() = set { it.copy(drawerOpen = true) }
    fun closeDrawer() = set { it.copy(drawerOpen = false) }
    fun openChatList() = set { it.copy(chatListOpen = true) }
    fun closeChatList() = set { it.copy(chatListOpen = false) }
    fun backAsks(): Boolean {
        val now = shownState(); val next = now.back(twoPane) ?: return false
        return now.composerOpen && !next.composerOpen && composerAsks()
    }
    private fun shownState(): NavState = _state.value.shown(chatState.value.available)
        .let { shown -> if (shown.mode == AppMode.CHAT && ChatListModel.gate(chatState.value) != null) shown.chatGated() else shown }
    fun back(): Boolean { // from a room to the list on one pane ends the room's opening (§3.18)
        val now = shownState(); val next = now.back(twoPane) ?: return false
        if (now.composerOpen && !next.composerOpen) return true.also { closeComposer() }
        if (now.mode == AppMode.CHAT && next.mode == AppMode.CHAT && now.chat.top != ChatPane.HOME && next.chat.top == ChatPane.HOME) roomVisits.close()
        set { next }; return true
    }
    private fun current(id: String) = services.composer.current()?.takeIf { it.id == id }
    private fun notify(resource: Int) = mailUi.toasts.showToast(mailUi.strings.get(resource))
    private fun errorText(resource: Int) = mailUi.toasts.showError(mailUi.strings.get(resource))
    private fun errorOf(e: Exception) = e.message ?: e.javaClass.simpleName
    private fun flushRecipients() = services.composer.update { s -> // desktop flushInputs
        if (s.typed.isEmpty()) return@update s
        fun merged(old: List<Address>, key: String) = Recipients.merge(old, Recipients.parse(s.typed[key].orEmpty()))
        s.copy(to = merged(s.to, "to"), cc = merged(s.cc, "cc"), bcc = merged(s.bcc, "bcc"), typed = emptyMap(),
            dirty = s.dirty || s.typed.values.any { it.isNotBlank() })
    }
    fun attachFiles(context: Context, uris: List<Uri>, composerId: String) {
        viewModelScope.launch {
            for (uri in uris) {
                val added = withContext(Dispatchers.IO) { runCatching { ComposerFiles.copyIn(context, uri, composerId) }.getOrNull() }
                if (added == null) mailUi.toasts.showError(mailUi.strings.get(R.string.composer_attachments_failed, uri.lastPathSegment.orEmpty()))
                else services.composer.update { if (it.id == composerId) it.copy(attachments = it.attachments + added, dirty = true) else it }
            }
        }
    }
    private fun hasWords(d: ComposerState): Boolean =
        d.body.isNotBlank() || d.subject.isNotBlank() || d.to.isNotEmpty() || d.cc.isNotEmpty() || d.bcc.isNotEmpty() || d.attachments.isNotEmpty()
    private fun hasUnsaved(d: ComposerState): Boolean = d.typed.values.any(String::isNotBlank) ||
        hasWords(d) && (d.dirty || (d.draftedBy != null || d.editedAgent != null) && services.drafts.get(d.id)?.content() != d.content())
    private suspend fun keep(input: ComposerState): ComposerState? {
        val d = settled(input) ?: return null // an earlier save's attachments are pointed at their copy first
        val stored = d.draftId; val accountId = sendAccount(d)
        val from = d.from ?: accountId?.let(::defaultFrom)
        if (stored != null && accountId != null && from != null) {
            try {
                val newId = services.mail.saveDraft(d.toOutgoing(accountId, from)) // null: the server didn't say where the new copy went
                val pending = newId?.let { PendingRebind(stored, it, d.attachments) }
                val rebound = if (pending == null) emptyMap() else rebound(pending)
                fun ComposerState.moved() = copy(draftId = newId ?: stored, attachments = attachments.map { a -> rebound?.get(a) ?: a },
                    rebind = if (rebound == null) pending else null)
                services.composer.update { if (it.id == d.id) it.moved() else it }
                if (newId != null) storedDraftReplaced(stored, newId)
                if (services.drafts.contains(d.id)) services.drafts.remove(d.id)
                return if (rebound == null) null.also { attachmentsUnsettled() } else d.moved()
            } catch (e: Exception) { mailUi.toasts.showError(mailUi.strings.get(R.string.composer_errors_save_server, errorOf(e))) }
        }
        return if (services.drafts.save(d)) d else null.also { errorText(R.string.composer_errors_save_local) }
    }
    private suspend fun rebound(p: PendingRebind): Map<OutgoingAttachment, OutgoingAttachment>? { // desktop's remapAttachments
        if (p.saved.none { it.sourceMessageId == p.from }) return emptyMap()
        val copy = runCatching { services.mail.fullMessage(p.to).attachments }.getOrNull() ?: return null
        if (copy.size < p.saved.size) return null
        return p.saved.withIndex().filter { (_, a) -> a.sourceMessageId == p.from }
            .associate { (i, a) -> a to a.copy(sourceMessageId = p.to, sourceIndex = copy[i].index) }
    }
    private suspend fun settled(d: ComposerState): ComposerState? {
        val p = d.rebind ?: return d; val rebound = rebound(p) ?: return null.also { attachmentsUnsettled() }
        fun ComposerState.bound() = copy(attachments = attachments.map { a -> rebound[a] ?: a }, rebind = null)
        services.composer.update { if (it.id == d.id) it.bound() else it }
        return d.bound()
    }
    private fun attachmentsUnsettled() = errorText(R.string.composer_errors_draft_attachments)
    private fun storedDraftReplaced(oldId: String, newId: String?) =
        set { s -> if (s.openMessageId != oldId) s else if (newId != null) s.copy(openMessageId = newId) else s.messageGone(oldId) }
    private suspend fun keepAndClose(id: String): Boolean { // closes only once what was kept is what the composer holds
        repeat(SAVE_TRIES) { attempt ->
            if (attempt == 0) flushRecipients()
            val kept = keep(current(id) ?: return false) ?: return false
            if ((current(id) ?: return false).content() == kept.content()) return true.also { closeComposerNow() }
        }
        return false
    }
    fun openComposer(draft: ComposerState = ComposerState()) {
        val open = services.composer.current()
        if (open?.id == draft.id) return showComposer() // the same draft open already is the newer copy
        if (!composerWork.isLocked && (open == null || !hasUnsaved(open))) return showNewComposer(draft)
        viewModelScope.launch {
            composerWork.withLock {
                repeat(SAVE_TRIES) { attempt ->
                    val parked = services.composer.current()
                    if (parked?.id == draft.id) return@withLock showComposer()
                    if (parked == null || !hasUnsaved(parked)) return@withLock showNewComposer(draft)
                    if (attempt == 0) flushRecipients()
                    val kept = keep(services.composer.current() ?: return@withLock showNewComposer(draft)) ?: return@withLock
                    val now = services.composer.current()
                    if (now == null || (now.id == kept.id && now.content() == kept.content())) {
                        notify(R.string.composer_status_saved_closed); return@withLock showNewComposer(draft)
                    }
                }
            }
        }
    }
    private fun showNewComposer(draft: ComposerState) { set { it.setMode(AppMode.MAIL).composerOpened(byUser = true) }; services.composer.open(draft) }
    private fun account(id: String?) = services.mail.accounts.value.let { list -> list.firstOrNull { it.id == id } ?: list.firstOrNull() }
    private fun defaultAccountId(): String? =
        state.value.view.accountId ?: validAccount(services.settingsSnapshot.value.defaultAccountId) ?: services.mail.accounts.value.firstOrNull()?.id
    fun defaultFrom(accountId: String): Address? {
        val ids = services.mail.identities(accountId); val preferred = account(accountId)?.defaultFrom
        val identity = ids.firstOrNull { preferred != null && it.address.equals(preferred, ignoreCase = true) } ?: ids.firstOrNull { it.primary }
        return (identity ?: ids.firstOrNull())?.let { Address(it.name, it.address) }
    }
    fun newMessage(fields: MailtoFields? = null) {
        if (services.mail.loaded.value) newMessageNow(fields) else viewModelScope.launch { services.mail.loaded.first { it }; newMessageNow(fields) }
    }
    private fun newMessageNow(fields: MailtoFields?) {
        val accountId = defaultAccountId() ?: return errorText(R.string.composer_errors_no_account)
        openComposer((fields?.toComposer() ?: ComposerState()).copy(accountId = accountId, from = defaultFrom(accountId)))
    }
    fun reply(messageId: String, kind: ReplyKind) {
        viewModelScope.launch {
            try { openComposer(services.mail.replyFields(messageId, kind).toComposerState()) } catch (e: Exception) { mailUi.toasts.showError(errorOf(e)) }
        }
    }
    fun editDraft(messageId: String) = reply(messageId, ReplyKind.DRAFT)
    fun openLocalDraft(id: String) {
        if (services.composer.current()?.id == id) return showComposer()
        openComposer((services.drafts.get(id) ?: return).copy(dirty = false))
    }
    fun showComposer() = set { it.showComposer() }
    fun composerAsks(): Boolean = services.composer.current()?.let(::hasUnsaved) == true
    fun closeComposer() { // unsaved words ask Save, Don't save or Cancel (composer.js:1046-1063)
        if (sending) return; val d = services.composer.current() ?: return set { it.composerClosed() }
        if (!composerAsks()) { if (services.drafts.contains(d.id)) notify(R.string.composer_status_kept); return closeComposerNow() }
        viewModelScope.launch {
            val s = mailUi.strings
            val answer = mailUi.ask(DialogRequest(title = s.get(R.string.composer_close_title), message = s.get(R.string.composer_close_help),
                confirmLabel = s.get(R.string.common_actions_save), cancelLabel = s.get(R.string.common_actions_cancel),
                otherLabel = s.get(R.string.composer_close_discard)))
            when (answer.choice) {
                DialogChoice.CONFIRM -> composerWork.withLock { if (keepAndClose(d.id)) mailUi.toasts.showToast(s.get(R.string.composer_status_saved_closed)) }
                DialogChoice.OTHER -> composerWork.withLock {
                    if (services.composer.current()?.id != d.id) return@withLock
                    if (services.drafts.contains(d.id)) {
                        if (!services.drafts.remove(d.id)) return@withLock deleteFailed()
                        mailUi.toasts.showToast(s.get(R.string.composer_status_deleted))
                    }
                    closeComposerNow()
                }
                DialogChoice.CANCEL -> Unit
            }
        }
    }
    private fun deleteFailed() = errorText(R.string.composer_errors_delete_local)
    private fun closeComposerNow() { set { it.composerClosed() }; services.composer.close() }
    fun discardDraft() {
        if (sending) return
        val d = services.composer.current() ?: return; val kept = services.drafts.contains(d.id) || d.draftId != null
        if (!kept && !hasWords(d) && d.typed.values.all { it.isBlank() }) return closeComposerNow()
        viewModelScope.launch {
            val s = mailUi.strings
            val help = if (kept) R.string.composer_discard_saved_help else R.string.composer_discard_unsaved_help
            if (!mailUi.confirm(s.get(R.string.composer_discard_title), s.get(help), s.get(R.string.common_actions_delete), danger = true)) return@launch
            composerWork.withLock {
                val current = current(d.id) ?: return@withLock
                current.draftId?.let { stored ->
                    try { services.mail.discardDraft(stored) } catch (e: MailException) { // gone from the server already is what the user asked for
                        if (e.code != "missing") return@withLock mailUi.toasts.showError(e.message ?: s.get(R.string.composer_errors_delete_local))
                    }
                    storedDraftReplaced(stored, null)
                }
                if (!services.drafts.remove(d.id)) return@withLock deleteFailed()
                closeComposerNow(); if (kept) mailUi.toasts.showToast(s.get(R.string.composer_status_deleted))
            }
        }
    }
    fun saveDraft() {
        if (sending) return; val id = services.composer.current()?.id ?: return
        viewModelScope.launch { composerWork.withLock { if (keepAndClose(id)) notify(R.string.composer_status_saved_to_drafts) } }
    }
    private fun sendProblem(d: ComposerState): String? {
        val s = mailUi.strings; val all = d.to + d.cc + d.bcc
        if (all.isEmpty()) return s.get(R.string.composer_errors_no_recipients)
        all.firstOrNull { !Recipients.isValid(it.address) }?.let { return s.get(R.string.common_errors_invalid_email_value, it.address) }
        val accountId = sendAccount(d) ?: return s.get(R.string.composer_errors_no_account)
        return if (d.from == null && defaultFrom(accountId) == null) s.get(R.string.composer_errors_no_account) else null
    }
    private fun validAccount(id: String?) = id?.takeIf { services.mail.accounts.value.any { a -> a.id == it } }
    private fun sendAccount(d: ComposerState) = validAccount(d.accountId) ?: defaultAccountId()
    private fun ComposerState.content() = copy(dirty = false, savedAt = 0, draftedBy = null, editedAgent = null, draftId = null)
    fun send() { // composer.js:976-985
        if (sending) return; flushRecipients()
        val d = services.composer.current() ?: return; val s = mailUi.strings
        sendProblem(d)?.let { return mailUi.toasts.showError(it) }
        viewModelScope.launch {
            if (d.subject.isBlank() && !mailUi.confirm(s.get(R.string.composer_send_no_subject_title), s.get(R.string.composer_send_no_subject_help),
                    s.get(R.string.composer_actions_send))) return@launch
            composerWork.withLock { // a save of this draft that is still writing finishes first; it can't close the composer under Send
                if (sending) return@withLock; flushRecipients()
                val open = current(d.id) ?: return@withLock
                if (open.rebind != null) { settled(open) ?: return@withLock; flushRecipients() }
                val current = services.composer.current()?.takeIf { it.id == d.id && it.rebind == null } ?: return@withLock
                sendProblem(current)?.let { return@withLock mailUi.toasts.showError(it) }
                val accountId = sendAccount(current) ?: return@withLock
                val from = current.from ?: defaultFrom(accountId) ?: return@withLock
                sending = true; mailUi.toasts.showToast(s.get(R.string.composer_status_sending))
                try {
                    try { services.mail.send(current.toOutgoing(accountId, from)) } catch (e: Exception) { // the engine builds the mail and removes the draft
                        return@withLock mailUi.toasts.showError(e.message?.let { s.get(R.string.composer_errors_send_reason, it) }
                            ?: s.get(R.string.composer_errors_send))
                    }
                    current.draftId?.let { storedDraftReplaced(it, null) }
                    val cleaned = services.drafts.remove(current.id); val after = services.composer.current()
                    if (after?.id == current.id && after.content() == current.content()) closeComposerNow()
                    if (cleaned) mailUi.toasts.showToast(s.get(R.string.composer_status_sent))
                    else mailUi.toasts.showError(s.get(R.string.composer_status_sent_draft_kept))
                } finally { sending = false }
            }
        }
    }
    fun undoAgentDraft() {
        val d = services.composer.current() ?: return
        val name = d.draftedBy ?: d.editedAgent ?: mailUi.strings.get(R.string.composer_agent_someone)
        viewModelScope.launch {
            val s = mailUi.strings // as on desktop, only edits the user made after the agent wrote are worth a question
            if (d.editedAgent != null && !mailUi.confirm(s.get(R.string.composer_agent_undo_title, name), s.get(R.string.composer_agent_undo_help),
                    s.get(R.string.composer_agent_undo))) return@launch
            val since = services.composer.undoAgentDraftSince() ?: return@launch; runCatching { DraftCards.markUndone(services.agents, d.id, since) }
        }
    }
    companion object {
        private const val LOAD_WAIT_MS = 5_000L
        private const val SAVE_TRIES = 3
        const val ONBOARDING_CHAT = "chat"
        const val DESKTOP_APP_URL = "https://rukoo.io"
        fun factory(services: AppServices): ViewModelProvider.Factory = viewModelFactory { initializer { AppViewModel(services, createSavedStateHandle()) } }
    }
}
@Serializable enum class Pane { LIST, READER, CHAT, COMPOSER }
@Serializable enum class AppMode { MAIL, CHAT }
@Serializable enum class ChatPane { HOME, ROOM, THREAD }
@Serializable enum class ChatSheet { NEW, JOIN, CREATE_WORKSPACE, NEW_CHANNEL, NEW_DM, BROWSE, DETAILS, MEMBERS, ADD_PEOPLE, INVITE, BLOCKED, AGENTS }
@Serializable data class ChatNav(val workspaceId: String? = null, val roomId: String? = null, val threadRoot: String? = null,
    val threadAt: Long? = null, val stack: List<ChatPane> = listOf(ChatPane.HOME), val lastInteracted: ChatPane = ChatPane.HOME,
    val sheet: ChatSheet? = null, val sheetTarget: String? = null, val filter: ChatFilter = ChatFilter.ALL) {
    val top: ChatPane get() = stack.last()
}
data class ChatLayout(val left: ChatPane, val right: ChatPane)
@Serializable enum class Overlay { SETTINGS, ONBOARDING }
data class PaneLayout(val left: Pane, val right: Pane)
/** Navigation for both layouts in one state, so folding and unfolding keep the open email, chat and composer. */
@Serializable data class NavState(val view: MailView = MailView.AllInboxes, val openMessageId: String? = null, val chatOpen: Boolean = false,
    val chatConversationId: String? = null, val chatEmailId: String? = null, val chatLeft: Pane = Pane.LIST,
    val composerOpen: Boolean = false, val stack: List<Pane> = listOf(Pane.LIST), val lastInteracted: Pane = Pane.LIST,
    val overlay: Overlay? = null, val drawerOpen: Boolean = false, val chatListOpen: Boolean = false,
    val filter: ListFilter = ListFilter.ALL, val searching: Boolean = false, val query: String = "", val searchAll: Boolean = true,
    val checked: List<String> = emptyList(), val openStacks: List<String> = emptyList(), val category: String? = null,
    val keptId: String? = null, val mode: AppMode = AppMode.MAIL, val chat: ChatNav = ChatNav()) { // keptId: desktop's keptId
    val top: Pane get() = stack.last(); val activeQuery: String get() = if (searching) query.trim() else ""
    fun twoPanes(): PaneLayout = when {
        chatOpen && composerOpen -> PaneLayout(Pane.COMPOSER, Pane.CHAT)
        chatOpen -> PaneLayout(if (chatLeft == Pane.READER && openMessageId != null) Pane.READER else Pane.LIST, Pane.CHAT)
        composerOpen -> PaneLayout(Pane.LIST, Pane.COMPOSER)
        else -> PaneLayout(Pane.LIST, Pane.READER)
    }
    private fun push(pane: Pane): NavState = if (pane == Pane.LIST) copy(stack = listOf(Pane.LIST)) else copy(stack = stack.filterNot { it == pane } + pane)
    private fun drop(pane: Pane): NavState = copy(stack = stack.filterNot { it == pane && it != Pane.LIST }.ifEmpty { listOf(Pane.LIST) })
    fun selectView(next: MailView): NavState = (chatOpen && chatEmailId != null && chatEmailId == openMessageId).let { keep ->
        copy(view = next, drawerOpen = false, lastInteracted = Pane.LIST, filter = ListFilter.ALL, searching = false, query = "", checked = emptyList(),
            openMessageId = if (keep) openMessageId else null, chatLeft = if (keep) chatLeft else Pane.LIST, keptId = null).push(Pane.LIST)
    }
    fun setFilter(next: ListFilter): NavState = copy(filter = next, lastInteracted = Pane.LIST)
    fun openSearch(): NavState = copy(searching = true, lastInteracted = Pane.LIST).push(Pane.LIST)
    fun setQuery(text: String): NavState = copy(query = text)
    fun setSearchAll(all: Boolean): NavState = copy(searchAll = all)
    fun closeSearch(): NavState = copy(searching = false, query = "", checked = emptyList())
    fun toggleChecked(id: String): NavState = copy(checked = if (id in checked) checked - id else checked + id, lastInteracted = Pane.LIST)
    fun setChecked(ids: List<String>): NavState = copy(checked = ids.distinct())
    fun clearChecked(): NavState = if (checked.isEmpty()) this else copy(checked = emptyList())
    fun setCategory(id: String?): NavState = copy(category = id, checked = emptyList(), lastInteracted = Pane.LIST)
    fun toggleStack(key: String): NavState = copy(openStacks = if (key in openStacks) openStacks - key else openStacks + key)
    fun openMessage(id: String): NavState = copy(openMessageId = id, keptId = keptId.takeIf { it == id }, chatLeft = Pane.READER,
        lastInteracted = Pane.READER, chatListOpen = false).push(Pane.READER)
    fun keep(id: String): NavState = if (openMessageId != id || keptId == id) this else copy(keptId = id)
    fun messageGone(id: String): NavState {
        val s = if (keptId == id) copy(keptId = null) else this
        return if (s.openMessageId != id) s else s.copy(openMessageId = null, chatLeft = Pane.LIST).drop(Pane.READER)
    }
    fun openChat(conversationId: String?, emailId: String?): NavState = setMode(AppMode.MAIL).copy(chatOpen = true, chatConversationId = conversationId,
        chatEmailId = emailId, openMessageId = emailId ?: openMessageId, keptId = keptId.takeIf { it == (emailId ?: openMessageId) },
        chatLeft = if (emailId != null) Pane.READER else Pane.LIST, chatListOpen = false, lastInteracted = Pane.CHAT).push(Pane.CHAT)
    fun followEmail(conversationId: String?, emailId: String?) = if (!chatOpen) this else copy(chatConversationId = conversationId, chatEmailId = emailId)
    fun chatCreated(conversationId: String): NavState = if (chatOpen) copy(chatConversationId = conversationId) else this
    fun closeChat(): NavState =
        copy(chatOpen = false, chatConversationId = null, chatEmailId = null, chatLeft = Pane.LIST, lastInteracted = Pane.LIST).drop(Pane.CHAT)
    fun showList(twoPane: Boolean) = if (twoPane) copy(chatLeft = Pane.LIST, lastInteracted = Pane.LIST) else copy(lastInteracted = Pane.LIST).push(Pane.LIST)
    fun composerOpened(byUser: Boolean): NavState =
        copy(composerOpen = true).let { if (byUser || top != Pane.CHAT) it.copy(lastInteracted = Pane.COMPOSER).push(Pane.COMPOSER) else it }
    fun showComposer(): NavState = if (composerOpen) copy(lastInteracted = Pane.COMPOSER).push(Pane.COMPOSER) else this
    fun composerClosed(): NavState =
        copy(composerOpen = false, lastInteracted = if (lastInteracted == Pane.COMPOSER) Pane.LIST else lastInteracted).drop(Pane.COMPOSER)
    fun interacted(pane: Pane): NavState = if (lastInteracted == pane) this else copy(lastInteracted = pane)
    fun openOverlay(overlay: Overlay) = copy(overlay = overlay, drawerOpen = false, chatListOpen = false, chat = chat.copy(sheet = null, sheetTarget = null))
    fun closeOverlay(): NavState = copy(overlay = null)
    private fun withChat(next: ChatNav): NavState = if (next == chat) this else copy(chat = next)
    fun setMode(next: AppMode): NavState = if (next == mode) this
        else copy(mode = next, drawerOpen = false, chatListOpen = false, chat = chat.copy(sheet = null, sheetTarget = null))
    fun shown(chatAvailable: Boolean): NavState = if (mode == AppMode.CHAT && !chatAvailable) copy(mode = AppMode.MAIL) else this
    fun chatGated(): NavState =
        withChat(chat.copy(roomId = null, threadRoot = null, threadAt = null, stack = listOf(ChatPane.HOME), lastInteracted = ChatPane.HOME))
    fun chatRoomBesideList(twoPane: Boolean): String? = chat.roomId.takeIf { twoPane }
    fun selectWorkspace(id: String?) = if (id == chat.workspaceId) copy(drawerOpen = false) else copy(drawerOpen = false, chat = ChatNav(workspaceId = id))
    fun openRoom(id: String): NavState = copy(drawerOpen = false, chat = chat.copy(roomId = id, threadRoot = null, threadAt = null,
        stack = listOf(ChatPane.HOME, ChatPane.ROOM), lastInteracted = ChatPane.ROOM, sheet = null, sheetTarget = null))
    fun openThread(root: String, at: Long? = null): NavState = if (chat.roomId == null) this else withChat(chat.copy(threadRoot = root, threadAt = at,
        stack = listOf(ChatPane.HOME, ChatPane.ROOM, ChatPane.THREAD), lastInteracted = ChatPane.THREAD, sheet = null, sheetTarget = null))
    fun closeThread(): NavState = if (chat.threadRoot == null && ChatPane.THREAD !in chat.stack) this
        else withChat(chat.copy(threadRoot = null, threadAt = null, stack = chat.stack.filterNot { it == ChatPane.THREAD }.ifEmpty { listOf(ChatPane.HOME) },
            lastInteracted = if (chat.roomId != null) ChatPane.ROOM else ChatPane.HOME))
    fun threadTargetShown(root: String): NavState = if (chat.threadRoot != root || chat.threadAt == null) this else withChat(chat.copy(threadAt = null))
    fun roomGone(id: String): NavState {
        val sheetGone = chat.sheetTarget == id
        val next = if (chat.roomId != id) chat
            else chat.copy(roomId = null, threadRoot = null, threadAt = null, stack = listOf(ChatPane.HOME), lastInteracted = ChatPane.HOME)
        return withChat(if (sheetGone) next.copy(sheet = null, sheetTarget = null) else next)
    }
    fun workspaceGone(id: String): NavState = if (chat.workspaceId != id) this else withChat(ChatNav())
    fun openChatSheet(sheet: ChatSheet, target: String? = null): NavState = withChat(chat.copy(sheet = sheet, sheetTarget = target))
    fun closeChatSheet(): NavState = withChat(chat.copy(sheet = null, sheetTarget = null))
    fun setChatFilter(filter: ChatFilter): NavState = withChat(chat.copy(filter = filter, lastInteracted = ChatPane.HOME))
    fun chatInteracted(pane: ChatPane): NavState = if (chat.lastInteracted == pane) this else withChat(chat.copy(lastInteracted = pane))
    fun chatTwoPanes(): ChatLayout =
        if (chat.threadRoot != null && chat.roomId != null) ChatLayout(ChatPane.ROOM, ChatPane.THREAD) else ChatLayout(ChatPane.HOME, ChatPane.ROOM)
    fun chatFolded(composer: ChatPane? = null): NavState {
        fun can(p: ChatPane) = when (p) {
            ChatPane.HOME -> true
            ChatPane.ROOM -> chat.roomId != null
            ChatPane.THREAD -> chat.roomId != null && chat.threadRoot != null
        }
        val front = when {
            composer != null && composer != ChatPane.HOME && can(composer) -> composer
            can(chat.lastInteracted) -> chat.lastInteracted
            else -> ChatPane.HOME
        }
        return withChat(chat.copy(stack = ChatPane.entries.take(front.ordinal + 1)))
    }
    private fun chatBack(twoPane: Boolean): NavState {
        if (chat.sheet != null) return closeChatSheet()
        if (drawerOpen) return copy(drawerOpen = false)
        if (overlay != null) return closeOverlay()
        if (twoPane) return if (chat.threadRoot != null) closeThread() else setMode(AppMode.MAIL)
        return when (chat.top) {
            ChatPane.THREAD -> closeThread()
            ChatPane.ROOM -> withChat(chat.copy(stack = listOf(ChatPane.HOME), lastInteracted = ChatPane.HOME))
            ChatPane.HOME -> setMode(AppMode.MAIL)
        }
    }
    fun back(twoPane: Boolean): NavState? {
        if (mode == AppMode.CHAT) return chatBack(twoPane)
        if (chatListOpen) return copy(chatListOpen = false)
        if (drawerOpen) return copy(drawerOpen = false)
        if (overlay != null) return closeOverlay()
        if ((twoPane || top == Pane.LIST) && checked.isNotEmpty()) return clearChecked()
        if (twoPane) return if (chatOpen) closeChat() else if (composerOpen) composerClosed() else if (searching) closeSearch() else null
        return when (top) {
            Pane.LIST -> if (searching) closeSearch() else null
            Pane.READER -> copy(lastInteracted = Pane.LIST).drop(Pane.READER)
            Pane.CHAT -> closeChat()
            Pane.COMPOSER -> composerClosed()
        }
    }
    fun folded(composerDirty: Boolean, chatFocused: Boolean, chatComposer: ChatPane? = null): NavState {
        if (mode == AppMode.CHAT) return chatFolded(chatComposer)
        val front = when {
            composerOpen && composerDirty -> Pane.COMPOSER
            chatOpen && chatFocused -> Pane.CHAT
            lastInteracted == Pane.CHAT && chatOpen -> Pane.CHAT
            lastInteracted == Pane.COMPOSER && composerOpen -> Pane.COMPOSER
            lastInteracted == Pane.READER && openMessageId != null -> Pane.READER
            openMessageId != null && twoPanes() == PaneLayout(Pane.LIST, Pane.READER) -> Pane.READER
            else -> Pane.LIST
        }
        if (front == Pane.LIST) return copy(stack = listOf(Pane.LIST))
        val canonical = listOfNotNull(Pane.LIST, Pane.READER.takeIf { openMessageId != null }, Pane.COMPOSER.takeIf { composerOpen },
            Pane.CHAT.takeIf { chatOpen })
        return copy(stack = canonical.filterNot { it == front } + front)
    }
}
data class RoomOpening(val ws: String, val room: String, val count: Long, val at: Long? = null, val reached: Boolean = true,
    val oldest: Long? = null, val complete: Boolean = true, val readAt: Long? = null, val resets: Long = 0) {
    fun reachedWith(loaded: RoomTimeline?) = copy(reached = true, oldest = loaded?.events?.minOfOrNull { it.seq }, complete = loaded?.complete ?: true)
    fun readPosition(t: RoomTimeline): Long = readAt?.takeIf { resets == t.resets } ?: t.readAtOpen
}
internal class RoomVisits(private val saved: SavedStateHandle) {
    private val current = MutableStateFlow<RoomOpening?>(null); val state = current.asStateFlow()
    val selected get() = current.value?.let { it.ws to it.room }; private var scroll: TimelineScroll? = null
    fun open(ws: String, room: String, at: Long? = null): Long {
        val count = (saved.get<Long>("room_openings") ?: 0L) + 1; saved["room_openings"] = count
        current.value = RoomOpening(ws, room, count, at, reached = at == null)
        return count
    }
    fun close() { current.value = null; scroll = null }
    private fun visit(count: Long) = current.value?.takeIf { it.count == count }
    fun loaded(count: Long, timeline: RoomTimeline?) { visit(count)?.let { current.value = it.reachedWith(timeline) } }
    fun placed(count: Long, readAt: Long, resets: Long = 0) {
        visit(count)?.takeIf { it.readAt == null || it.resets != resets }?.let { current.value = it.copy(readAt = readAt, resets = resets) }
    }
    fun position(count: Long) = scroll?.takeIf { it.opening == count && visit(count) != null }
    fun remember(position: TimelineScroll) { if (visit(position.opening) != null) scroll = position }
}
internal class SavedNavigation(private val saved: SavedStateHandle) {
    private val positionType = MapSerializer(String.serializer(), ListSerializer(Int.serializer()))
    private val positions = LinkedHashMap(read("list_positions", positionType).orEmpty())
    private fun <T> read(key: String, serializer: KSerializer<T>) =
        saved.get<String>(key)?.let { runCatching { RukooJson.decodeFromString(serializer, it) }.getOrNull() }
    fun restore(withChat: Boolean): NavState =
        (read("nav", NavState.serializer()) ?: NavState()).let { nav -> if (!withChat && nav.mode != AppMode.MAIL) nav.setMode(AppMode.MAIL) else nav }
    fun save(nav: NavState) { saved["nav"] = RukooJson.encodeToString(NavState.serializer(), nav) }
    fun position(key: String) = positions[key]?.takeIf { it.size == 2 }?.let { it[0] to it[1] }
    fun remember(key: String, index: Int, offset: Int) {
        positions.remove(key); positions[key] = listOf(index, offset)
        while (positions.size > 40) positions.remove(positions.keys.first())
        saved["list_positions"] = RukooJson.encodeToString(positionType, positions)
    }
}
/** Two columns from this window width: the Fold's inner screen is about 750dp. */
val TwoPaneMinWidth: Dp = 600.dp
internal object PaneWidths {
    val List = 340.dp; val ListMin = 300.dp
    val ListMax = 640.dp; val Chat = 360.dp
    val ChatMin = 320.dp; val ChatMax = 560.dp
    val OtherMin = 300.dp // the pane next to a sized one keeps at least this much
    fun clamp(width: Float, min: Dp, max: Dp, window: Dp): Float =
        width.coerceIn(min.value, minOf(max.value, window.value - OtherMin.value).coerceAtLeast(min.value))
}
private sealed interface Slot {
    data class OfPane(val pane: Pane) : Slot; data class OfChat(val pane: ChatPane) : Slot
    data class OfOverlay(val overlay: Overlay) : Slot
}
private fun NavState.compactSlot(chatAvailable: Boolean): Slot =
    when { overlay != null -> Slot.OfOverlay(overlay); mode == AppMode.CHAT && chatAvailable -> Slot.OfChat(chat.top); else -> Slot.OfPane(top) }
private fun Slot.key(): String = when (this) { is Slot.OfPane -> pane.name; is Slot.OfChat -> paneKey(pane); is Slot.OfOverlay -> overlay.name }
private fun depth(slot: Slot): Int = when (slot) { is Slot.OfOverlay -> 10; is Slot.OfPane -> slot.pane.ordinal; is Slot.OfChat -> slot.pane.ordinal }
/** The adaptive root: one pane below 600dp, two from 600dp, the folder drawer as a modal drawer, and predictive back. */
@Composable fun RukooRoot(app: AppViewModel, modifier: Modifier = Modifier) {
    val nav by app.state.collectAsStateWithLifecycle(); val accounts by app.services.mail.accounts.collectAsStateWithLifecycle()
    val loaded by app.services.mail.loaded.collectAsStateWithLifecycle()
    val chatState by app.chatState.collectAsStateWithLifecycle(); val holder = rememberSaveableStateHolder()
    val context = LocalContext.current; val resources = context.resources
    val strings = remember(resources) { ResourceStrings(resources) }
    SideEffect { app.mailUi.strings = strings; app.chatUi.strings = strings }
    val chatAvailable = chatState.available // a restored Chat mode shows Mail until the service says team chat is there (§3.1)
    val lostUnsent = chatState.lostUnsent > 0 // one toast, after the SideEffect above gave it its text (§3.4)
    LaunchedEffect(lostUnsent) { if (lostUnsent) app.noticeLostUnsent() }
    val chatMode = nav.mode == AppMode.CHAT && chatAvailable
    val locales = LocalConfiguration.current.locales // the presets' names follow the language until someone renames them
    LaunchedEffect(locales) { app.services.categories?.refresh() }
    val askChatNotifications by app.askChatNotifications.collectAsStateWithLifecycle()
    LaunchedEffect(askChatNotifications) { // not now (the activity is going away): the next composition asks, or the next start
        if (askChatNotifications && NotificationPermission.ask(context, wanted = app.services.settingsSnapshot.value.notifyChat)) app.chatNotificationsAsked()
    }
    LaunchedEffect(app) { app.effects.collect { effect -> when (effect) { is UiEffect.OpenUrl -> openInBrowser(context, Uri.parse(effect.url)) } } }
    CompositionLocalProvider(LocalRkToast provides app.mailUi.toasts) {
        AgentToasts(app)
        BoxWithConstraints(modifier.fillMaxSize()) {
            val twoPane = maxWidth >= TwoPaneMinWidth
            LaunchedEffect(twoPane) { app.onLayout(twoPane) }
            val drawerOpen = nav.drawerOpen && twoPane
            val drawerState = rememberDrawerState(if (drawerOpen) DrawerValue.Open else DrawerValue.Closed)
            LaunchedEffect(drawerOpen) {
                if (drawerOpen && !drawerState.isOpen) drawerState.open() else if (!drawerOpen && !drawerState.isClosed) drawerState.close()
            }
            val drawerShown by rememberUpdatedState(twoPane)
            LaunchedEffect(drawerState) { snapshotFlow { drawerState.currentValue }.collect { if (it == DrawerValue.Closed && drawerShown) app.closeDrawer() } }
            val setup = loaded && accounts.isEmpty() && nav.overlay != Overlay.SETTINGS && !chatMode // first run; onboarding is about mail
            val shown = nav.shown(chatAvailable).let { if (chatMode && ChatListModel.gate(chatState) != null) it.chatGated() else it }
            val canBack = shown.back(twoPane) != null && !setup; var backProgress by remember { mutableFloatStateOf(0f) }
            val scope = rememberCoroutineScope()
            val compactState = remember(twoPane) { SeekableTransitionState(nav.compactSlot(chatAvailable)) }
            val target = nav.compactSlot(chatAvailable)
            if (!twoPane) LaunchedEffect(target, compactState) { compactState.animateTo(target) }
            PredictiveBackHandler(enabled = canBack) { events ->
                val asks = app.backAsks() // Back that stops at "Save draft?" doesn't preview the pane behind the composer
                val previous = if (asks) null else shown.back(twoPane)?.compactSlot(chatAvailable)
                try {
                    events.collect { event ->
                        if (asks) return@collect
                        backProgress = event.progress
                        if (!twoPane && previous != null && previous != target) compactState.seekTo(event.progress, previous)
                    }
                    app.back()
                } catch (e: CancellationException) { // the gesture was abandoned: settle back on the pane that was showing
                    if (!twoPane) scope.launch { compactState.animateTo(target) }
                    throw e
                } finally { backProgress = 0f }
            }
            ModalNavigationDrawer(drawerState = drawerState, gesturesEnabled = drawerState.isOpen, scrimColor = Rk.colors.scrim, drawerContent = {
                ModalDrawerSheet(Modifier.widthIn(max = 300.dp), drawerShape = RoundedCornerShape(topEnd = 14.dp, bottomEnd = 14.dp),
                    drawerContainerColor = Rk.colors.bg, drawerContentColor = Rk.colors.text, drawerTonalElevation = 0.dp, windowInsets = WindowInsets(0),
                ) { if (chatMode) WorkspaceDrawerContent(app, Modifier.fillMaxSize()) else FolderDrawerContent(app, Modifier.fillMaxSize()) }
            }) {
                Box(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing)) {
                    when {
                        setup -> OnboardingScreen(app, Modifier.fillMaxSize())
                        twoPane -> TwoPaneLayout(app, nav, holder, backProgress, chatMode)
                        else -> CompactLayout(app, nav, holder, compactState)
                    }
                    if (!(chatMode && nav.chat.sheet != null)) RkToastHost(app.mailUi.toasts, Modifier.align(Alignment.BottomCenter).padding(bottom = 56.dp))
                }
            }
            if (nav.drawerOpen && !twoPane && !setup)
                if (chatMode) WorkspaceSheet(app, onDismiss = app::closeDrawer) else FolderSheet(app, onDismiss = app::closeDrawer)
            if (nav.chatListOpen && !chatMode) ChatListSheet(app, onDismiss = app::closeChatList)
            if (chatMode) nav.chat.sheet?.let { ChatSheetHost(app, it, nav.chat.sheetTarget, twoPane) }
            MoveSheet(app.mailUi); CategorySheet(app.mailUi)
            app.mailUi.dialog?.let { MailDialog(it) }; app.chatUi.dialog?.let { MailDialog(it) }
        }
    }
}
@Composable private fun CompactLayout(app: AppViewModel, nav: NavState, holder: SaveableStateHolder, state: SeekableTransitionState<Slot>) {
    val transition = rememberTransition(state, label = "compact"); val shift = with(LocalDensity.current) { 24.dp.roundToPx() }
    val reduced = Rk.motion.reduced
    transition.AnimatedContent(transitionSpec = { // 24dp from the right with a fade, 200ms on the app curve (spec 6 §5.5)
        val forward = depth(targetState) >= depth(initialState); val enterMs = if (reduced) 0 else 200
        val exitMs = if (reduced) 0 else 150
        val enter = slideInHorizontally(tween(enterMs, easing = RukooEasing.App)) { if (forward) shift else -shift } +
            fadeIn(tween(enterMs, easing = RukooEasing.App))
        val exit = slideOutHorizontally(tween(exitMs, easing = RukooEasing.App)) { if (forward) -shift else shift } + fadeOut(tween(exitMs))
        enter togetherWith exit
    }, contentKey = { it }) { slot ->
        holder.SaveableStateProvider(slot.key()) {
            when (slot) {
                is Slot.OfOverlay -> OverlayContent(app, slot.overlay)
                is Slot.OfPane -> PaneContent(app, nav, slot.pane, Modifier.fillMaxSize())
                is Slot.OfChat -> ChatCompactLayout(app, nav, slot.pane, Modifier.fillMaxSize())
            }
        }
    }
}
private const val LIST_WIDTH = "list_width"
private const val CHAT_WIDTH = "chat_width"
internal fun Context.layoutPrefs() = getSharedPreferences("rukoo_layout", Context.MODE_PRIVATE)
@Composable private fun TwoPaneLayout(app: AppViewModel, nav: NavState, holder: SaveableStateHolder, backProgress: Float, chatMode: Boolean) {
    nav.overlay?.let { return holder.SaveableStateProvider(Slot.OfOverlay(it).key()) { OverlayContent(app, it) } }
    if (chatMode) return ChatTwoPaneLayout(app, nav, holder, backProgress)
    val context = LocalContext.current; val prefs = remember { context.layoutPrefs() }
    var listWidth by remember { mutableFloatStateOf(prefs.getFloat(LIST_WIDTH, PaneWidths.List.value)) }
    var chatWidth by remember { mutableFloatStateOf(prefs.getFloat(CHAT_WIDTH, PaneWidths.Chat.value)) }
    val layout = nav.twoPanes()
    BoxWithConstraints(Modifier.fillMaxSize().background(Rk.colors.panel)) {
        val chatRight = layout.right == Pane.CHAT; val window = maxWidth
        val density = LocalDensity.current
        if (chatRight) {
            val chat = PaneWidths.clamp(chatWidth, PaneWidths.ChatMin, PaneWidths.ChatMax, window).dp
            Row(Modifier.fillMaxSize()) {
                holder.SaveableStateProvider(Slot.OfPane(layout.left).key()) { PaneContent(app, nav, layout.left, Modifier.weight(1f).fillMaxHeight()) }
                Hairline(Modifier.fillMaxHeight(), vertical = true)
                holder.SaveableStateProvider(Slot.OfPane(layout.right).key()) { // predictive back closes the chat column: it follows the gesture
                    PaneContent(app, nav, layout.right, Modifier.width(chat).fillMaxHeight().graphicsLayer {
                        translationX = backProgress * 48.dp.toPx(); alpha = 1f - backProgress * 0.5f })
                }
            }
            PaneDivider(x = window - chat,
                onDrag = { dx -> chatWidth = PaneWidths.clamp(chatWidth - with(density) { dx.toDp().value }, PaneWidths.ChatMin, PaneWidths.ChatMax, window) },
                onDone = { prefs.edit().putFloat(CHAT_WIDTH, chatWidth).apply() })
        } else {
            val list = PaneWidths.clamp(listWidth, PaneWidths.ListMin, PaneWidths.ListMax, window).dp
            Row(Modifier.fillMaxSize()) {
                holder.SaveableStateProvider(Slot.OfPane(layout.left).key()) { PaneContent(app, nav, layout.left, Modifier.width(list).fillMaxHeight()) }
                Hairline(Modifier.fillMaxHeight(), vertical = true)
                holder.SaveableStateProvider(Slot.OfPane(layout.right).key()) {
                    PaneContent(app, nav, layout.right, Modifier.weight(1f).fillMaxHeight().graphicsLayer {
                        if (layout.right == Pane.COMPOSER) alpha = 1f - backProgress * 0.5f })
                }
            }
            PaneDivider(x = list,
                onDrag = { dx -> listWidth = PaneWidths.clamp(listWidth + with(density) { dx.toDp().value }, PaneWidths.ListMin, PaneWidths.ListMax, window) },
                onDone = { prefs.edit().putFloat(LIST_WIDTH, listWidth).apply() })
        }
    }
}
@Composable internal fun PaneDivider(x: Dp, onDrag: (Float) -> Unit, onDone: () -> Unit) {
    val source = remember { MutableInteractionSource() }; val dragging by source.collectIsDraggedAsState()
    Box(Modifier.offset(x = x - 8.dp).width(16.dp).fillMaxHeight()
        .draggable(orientation = Orientation.Horizontal, state = rememberDraggableState(onDrag), interactionSource = source, onDragStopped = { onDone() }),
        contentAlignment = Alignment.Center,
    ) { if (dragging) Box(Modifier.size(width = 4.dp, height = 36.dp).background(Rk.colors.borderStrong, Rk.shapes.pill)) }
}
@Composable private fun PaneContent(app: AppViewModel, nav: NavState, pane: Pane, modifier: Modifier) { // the pane touched last stays on folding (spec 6 §5.6)
    val tracked = modifier.pointerInput(pane) {
        awaitEachGesture { awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial); app.interacted(pane) }
    }.onFocusChanged { if (it.hasFocus) app.interacted(pane) }
    when (pane) {
        Pane.LIST -> MailListPane(app, tracked)
        Pane.READER -> ReaderPane(app, nav.openMessageId, tracked)
        Pane.CHAT -> AgentChatPane(app, nav.chatConversationId, nav.chatEmailId, tracked)
        Pane.COMPOSER -> ComposerPane(app, tracked)
    }
}
@Composable private fun OverlayContent(app: AppViewModel, overlay: Overlay) =
    when (overlay) { Overlay.SETTINGS -> SettingsScreen(app, Modifier.fillMaxSize()); Overlay.ONBOARDING -> OnboardingScreen(app, Modifier.fillMaxSize()) }
