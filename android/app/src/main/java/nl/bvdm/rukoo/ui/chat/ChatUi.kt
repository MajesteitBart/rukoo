package nl.bvdm.rukoo.ui.chat
import android.content.*
import android.content.ClipboardManager
import android.os.*
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.*
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.*
import androidx.compose.foundation.text.*
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.*
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.key.*
import androidx.compose.ui.platform.*
import androidx.compose.ui.res.*
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.*
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import nl.bvdm.rukoo.BuildConfig
import nl.bvdm.rukoo.R
import nl.bvdm.rukoo.core.*
import nl.bvdm.rukoo.ui.components.*
import nl.bvdm.rukoo.ui.icons.*
import nl.bvdm.rukoo.ui.mail.*
import nl.bvdm.rukoo.ui.root.*
import nl.bvdm.rukoo.ui.settings.*
import nl.bvdm.rukoo.ui.theme.*
import nl.bvdm.rukoo.workspaces.*
@Composable @ReadOnlyComposable private fun str(id: Int) = stringResource(id)
@Composable @ReadOnlyComposable private fun str(id: Int, vararg args: Any) = stringResource(id, *args)
@Composable @ReadOnlyComposable private fun plural(id: Int, count: Int, vararg args: Any) = pluralStringResource(id, count, *args)
@Composable private fun Loading(pad: Int = 16) = Box(Modifier.fillMaxWidth().padding(pad.dp), contentAlignment = Alignment.Center) { Spinner(size = 16.dp) }
interface ChatUiHost {
    fun openRoom(id: String, at: Long? = null)
    fun selectWorkspace(id: String?)
    fun openThread(ws: String, room: String, root: String) {}
}
class ChatUi(val workspaces: Workspaces?, private val scope: CoroutineScope, private val host: ChatUiHost,
    val toasts: RkToastState = RkToastState(), private val state: () -> ChatState = { ChatState() },
) : DialogHost() {
    private var covers by mutableIntStateOf(0)
    val covered: Boolean get() = covers > 0 || dialog != null
    @Composable fun Covering() = DisposableEffect(this) { covers++; onDispose { covers-- } }
    var busy: Set<String> by mutableStateOf(emptySet()); private set
    fun isBusy(key: String): Boolean = key in busy
    private val leaving = HashSet<String>()
    fun expectGone(id: String) { leaving += id }
    fun wasExpected(id: String): Boolean = leaving.remove(id)
    fun context(ws: String? = null, member: String? = null, linkHost: String? = null): ErrorContext = state().let { s ->
        ErrorContext(host = s.host, workspace = s.workspaces.firstOrNull { it.id == (ws ?: s.selected) }?.name.orEmpty(), member = member, linkHost = linkHost)
    }
    fun errorText(e: Throwable, ctx: ErrorContext = context()): String = ChatErrors.text(e, strings, ctx)
    fun reasonText(reason: String?, ctx: ErrorContext = context()): String = ChatErrors.reasonText(reason, strings, ctx)
    fun showError(e: Throwable, ctx: ErrorContext = context()) = toasts.showError(errorText(e, ctx))
    private fun str(id: Int, vararg args: Any) = strings.get(id, *args)
    private suspend fun confirmDanger(title: String, body: String, label: Int) = confirm(title, body, str(label), danger = true)
    fun launch(key: String? = null, ctx: ErrorContext? = null, block: suspend Workspaces.() -> Unit): Job? = start(key, block) { w, e ->
        val named = named(w, e, ctx ?: context()); val member = (e as? WorkspaceError)?.takeIf { it.code == "blocked" }?.member
        val ws = state().selected
        // §3.12: `blocked` offers Unblock, also where the refusal came from outside a sheet (a closed DM's Start a new conversation).
        if (member != null && ws != null) {
            val name = named.member.orEmpty()
            toasts.showToast(errorText(e, named), str(R.string.chat_block_unblock)) { unblockMember(ws, member, name) }
        } else showError(e, named)
    }
    fun attempt(key: String, failed: (Exception) -> Unit, block: suspend Workspaces.() -> Unit): Job? = start(key, block) { _, e -> failed(e) }
    private fun start(key: String?, block: suspend Workspaces.() -> Unit, failed: suspend (Workspaces, Exception) -> Unit): Job? {
        val w = workspaces ?: return null
        if (key != null && key in busy) return null
        if (key != null) busy = busy + key
        return scope.launch {
            try { w.block() } catch (e: CancellationException) { throw e } catch (e: Exception) { failed(w, e) } finally { if (key != null) busy = busy - key }
        }
    }
    private suspend fun named(w: Workspaces, e: Exception, ctx: ErrorContext): ErrorContext {
        val member = (e as? WorkspaceError)?.member ?: return ctx
        if (ctx.member != null) return ctx
        val ws = state().selected ?: return ctx; val view = orNullUnlessCancelled { withTimeoutOrNull(NAME_WAIT_MS) { w.view(ws).firstOrNull() } }
        return ctx.copy(member = names().display(view?.members?.firstOrNull { it.id == member }))
    }
    fun refresh(ws: String? = null) = launch("refresh:${ws.orEmpty()}") { refresh(ws) }
    fun reload(ws: String) = launch("reload:$ws", context(ws)) { reload(ws) }
    fun select(ws: String?) = host.selectWorkspace(ws)
    fun joinKey(channel: String) = "join:$channel"
    fun join(ws: String, channel: String) = launch(joinKey(channel), context(ws)) { joinChannel(ws, channel); open(ws, channel) }
    fun names(): ChatNames = chatNames(strings)
    private val composers = HashMap<String, MutableState<ComposerValue>>()
    private val draftSaves = HashMap<String, Job>()
    private fun composerKey(ws: String, room: String, root: String?) = "$ws/$room/${root.orEmpty()}"
    fun sendKey(ws: String, room: String, root: String?) = "send:" + composerKey(ws, room, root)
    fun composer(ws: String, room: String, root: String?, initial: () -> ComposerValue): MutableState<ComposerValue> =
        composers.getOrPut(composerKey(ws, room, root)) { mutableStateOf(initial()) }
    fun composerChanged(ws: String, room: String, root: String?, value: ComposerValue) { // Saved 500 ms later, in the view model's scope.
        val key = composerKey(ws, room, root); composers.getOrPut(key) { mutableStateOf(value) }.value = value
        draftSaves.remove(key)?.cancel(); val w = workspaces ?: return
        draftSaves[key] = scope.launch { delay(DRAFT_SAVE_DELAY_MS); quietly { w.saveDraft(ws, room, root, MentionEditing.toDraft(value)) } }
    }
    fun send(ws: String, room: String, root: String?) {
        val key = composerKey(ws, room, root); val state = composers[key] ?: return
        val value = state.value; val wire = MentionEditing.wire(value)
        if (!wire.canSend) return
        launch(sendKey(ws, room, root), context(ws)) {
            send(ws, room, root, wire.text, wire.mentions); draftSaves.remove(key)?.cancel()
            if (state.value.text == value.text) state.value = ComposerValue()
            quietly { saveDraft(ws, room, root, null) }
        }
    }
    fun forgetComposers() {
        draftSaves.values.forEach { it.cancel() }; draftSaves.clear()
        composers.clear(); mentionIds.clear()
    }
    private val mentionIds = HashMap<String, Pair<MentionRoster, List<String>>>()
    suspend fun mentionMembers(ws: String, room: Room, fresh: Boolean = false): List<String>? {
        if (room.kind == RoomKind.DM) return room.participants.orEmpty()
        val key = "$ws/${room.id}"; val kept = mentionIds[key]
        val roster = MentionRoster.of(room)
        if (!fresh && kept != null && kept.first == roster) return kept.second
        val w = workspaces ?: return kept?.second
        return recoverUnlessCancelled({ kept?.second }) { w.roomMembers(ws, room.id).map { it.member }.also { mentionIds[key] = roster to it } }
    }
    fun pendingAction(ws: String, room: String, row: PendingRow, action: PendingAction, copy: (String) -> Unit) {
        if (action == PendingAction.COPY) return copy(row.text)
        launch("pending:${row.local}", context(ws)) {
            when (action) {
                PendingAction.COPY -> Unit; PendingAction.SEND -> resend(row.local, ResendMode.SEND)
                PendingAction.RETRY -> resend(row.local, ResendMode.RETRY)
                PendingAction.SEND_WITHOUT_MENTIONS -> resend(row.local, ResendMode.WITHOUT_MENTIONS)
                PendingAction.SEND_AGAIN -> if (confirm(str(R.string.chat_msg_send_again_title), str(R.string.chat_msg_send_again_body),
                        str(R.string.chat_msg_send_again))) resend(row.local, ResendMode.SEND)
                PendingAction.DISCARD -> {
                    discard(row.local)
                    toasts.showToast(str(R.string.chat_msg_discarded), str(R.string.common_actions_undo)) { restore(ws, room, row) }
                }
            }
        }
    }
    private fun restore(ws: String, room: String, row: PendingRow) { // Undo of Discard; a thread reply opens its thread with the text.
        val key = composerKey(ws, room, row.root); val root = row.root
        fun append(value: ComposerValue) = composerChanged(ws, room, root, MentionEditing.append(value, row.text, row.mentions))
        val state = composers[key]
        if (state != null) {
            append(state.value)
            if (root != null) host.openThread(ws, room, root)
            return
        }
        launch(ctx = context(ws)) {
            val kept = withTimeoutOrNull(DRAFT_READ_MS) {
                if (root == null) timeline(ws, room).firstOrNull()?.draft else thread(ws, room, root).firstOrNull()?.draft }
            val now = composers[key]
            when {
                now != null -> append(now.value)
                root != null -> append(MentionEditing.fromDraft(kept))
                else -> saveDraft(ws, room, root, MentionEditing.appendToDraft(kept, row.text, row.mentions))
            }
            if (root != null) host.openThread(ws, room, root)
        }
    }
    fun remove(ws: String, room: String, message: String, where: String, author: String?, quote: String? = null, replies: Int = 0) {
        launch("remove:$message", context(ws)) {
            if (confirmDanger(str(R.string.chat_remove_title), removeBody(where, author, quote, replies), R.string.chat_remove_confirm))
                redact(ws, room, message)
        }
    }
    internal fun removeBody(where: String, author: String?, quote: String?, replies: Int): String {
        val body = if (author == null) str(R.string.chat_remove_body, where) else str(R.string.chat_remove_body_other, where, author)
        val withReplies = if (replies > 0) body + " " + str(R.string.chat_remove_replies) else body
        return if (quote.isNullOrEmpty()) withReplies else str(R.string.chat_remove_quote, quote) + "\n\n" + withReplies
    }
    private suspend fun quietly(block: suspend () -> Unit) { try { block() } catch (e: CancellationException) { throw e } catch (_: Exception) {} }
    private fun wsName(ws: String): String = state().workspaces.firstOrNull { it.id == ws }?.name.orEmpty()
    fun collator(): Comparator<String> =
        java.text.Collator.getInstance(strings.locale).apply { strength = java.text.Collator.PRIMARY }.let { c -> Comparator { a, b -> c.compare(a, b) } }
    internal suspend fun cachedView(w: Workspaces, ws: String) = withTimeoutOrNull(VIEW_WAIT_MS) { w.view(ws).firstOrNull() }
    suspend fun arrive(ws: String) {
        val view = workspaces?.let { cachedView(it, ws) }; host.selectWorkspace(ws)
        SheetRules.firstChannel(view?.rooms.orEmpty(), collator())?.let { host.openRoom(it.id) }
    }
    fun message(ws: String, member: String, rooms: List<Room>, me: String?) = launch("message:$member", context(ws)) {
        host.openRoom(SheetRules.openDmFor(rooms, me, listOf(member))?.id ?: startDm(ws, listOf(member)))
    }
    fun mute(ws: String, room: String, title: String, muted: Boolean) = launch("mute:$room", context(ws)) {
        setMuted(ws, room, muted) // Mentions go quiet too, so the toast stays long enough to read (desktop).
        if (muted) toasts.showToast(str(R.string.chat_mute_done, title), durationMs = 5000L) else toasts.showToast(str(R.string.chat_mute_undone, title))
    }
    fun markRead(ws: String, room: String) = launch("markRead:$room", context(ws)) { markAllRead(ws, room) }
    private suspend fun Workspaces.askName(title: String, hint: String?, current: String, placeholder: String, ws: String,
        save: suspend Workspaces.(String) -> Unit) {
        val w = this; lateinit var request: DialogRequest
        request = DialogRequest(title, hint, str(R.string.common_actions_save), str(R.string.common_actions_cancel), input = current,
            inputPlaceholder = placeholder, selectInput = true, submit = submit@{ text ->
                val name = text.trim()
                if (!SheetRules.nameOk(name)) { request.error = str(R.string.chat_errors_invalid_name); return@submit }
                if (name == current.trim()) return@submit request.answer(DialogChoice.CONFIRM, text)
                request.error = null; request.busy = true
                scope.launch {
                    try { w.save(name); request.answer(DialogChoice.CONFIRM, text) } catch (e: CancellationException) { throw e } catch (e: Exception) {
                        if (request.answer.isCompleted) showError(e, context(ws)) else request.error = errorText(e, context(ws)) // Cancelled: toast.
                    } finally { request.busy = false }
                }
            })
        ask(request)
    }
    fun askRenameMe(ws: String, current: String) = launch("renameMe:$ws", context(ws)) {
        askName(str(R.string.chat_name_title, wsName(ws)), str(R.string.chat_name_hint), current, str(R.string.chat_make_your_name), ws) { renameMe(ws, it) }
    }
    fun askRenameChannel(ws: String, room: Room) = launch("rename:${room.id}", context(ws)) {
        val name = room.name.orEmpty()
        askName(str(R.string.chat_channel_rename_title, name), null, name, str(R.string.chat_channel_name), ws) { renameChannel(ws, room.id, it) }
    }
    fun askArchive(ws: String, room: Room) = launch("archive:${room.id}", context(ws)) {
        val name = room.name.orEmpty()
        val ok = confirmDanger(str(R.string.chat_channel_archive_title, name), str(R.string.chat_channel_archive_body), R.string.chat_channel_archive)
        if (ok) archiveChannel(ws, room.id)
    }
    var prompt: ChatPrompt? by mutableStateOf(null); private set
    var promptError: String? by mutableStateOf(null); private set
    private fun show(next: ChatPrompt?) { promptError = null; prompt = next }
    private fun finish(current: ChatPrompt) { if (prompt === current) show(null) }
    fun dismissPrompt() {
        val p = prompt; show(null)
        if (p is ChatPrompt.Successor) wasExpected(p.room.id) // The channel stays, so its going would be news again.
    }
    private val overlays = mutableStateListOf<Any>()
    fun drawsOverlay(owner: Any): Boolean = overlays.firstOrNull() === owner
    fun claimOverlay(owner: Any) { if (owner !in overlays) overlays += owner }
    fun releaseOverlay(owner: Any) { overlays -= owner }
    fun askLeaveChannel(ws: String, room: Room, members: Map<String, Member>, me: String?) = launch("leave:${room.id}", context(ws)) {
        val managed = SheetRules.sharedManaged(listOf(room)).isNotEmpty(); var inside: List<RoomMember>? = null
        if (managed || SheetRules.mayTakeAgents(room, members, me)) {
            inside = membersOrNull(ws, room.id)
            if (managed && inside != null && SheetRules.soleManager(inside, me, agentIds(members))) {
                expectGone(room.id)
                show(ChatPrompt.Successor(ws, room, SheetRules.successors(inside.map { it.member }, members, me, collator()),
                    leavingAgentsLine(room, inside, members, me, others = true)))
                return@launch
            }
        }
        val name = room.name.orEmpty()
        val body = when (SheetRules.leaveBody(room)) {
            LeaveBody.LAST -> str(R.string.chat_channel_leave_body_last, name)
            LeaveBody.PRIVATE -> str(R.string.chat_channel_leave_body_private)
            LeaveBody.PUBLIC -> str(R.string.chat_channel_leave_body_public)
        }
        val text = listOfNotNull(body, leavingAgentsLine(room, inside, members, me)).joinToString("\n\n")
        if (!confirmDanger(str(R.string.chat_channel_leave_title, name), text, R.string.chat_channel_leave)) return@launch
        expectGone(room.id)
        try { leaveChannel(ws, room.id, null) } catch (e: WorkspaceError) {
            if (e.code != "last_manager") { wasExpected(room.id); throw e }
            val asking = ChatPrompt.Successor(ws, room, null); show(asking)
            try {
                val loaded = roomMembers(ws, room.id)
                if (prompt === asking) prompt = asking.copy(people = SheetRules.successors(loaded.map { it.member }, members, me, collator()),
                    agents = leavingAgentsLine(room, loaded, members, me, others = true))
            } catch (e2: CancellationException) { throw e2 } catch (e2: Exception) {
                if (prompt === asking) {
                    prompt = asking.copy(people = emptyList(), agents = leavingAgentsLine(room, null, members, me, others = true))
                    promptError = errorText(e2, context(ws))
                }
            }
        }
    }
    // Desktop chat-dialogs.js `leavingAgentsLine`.
    private fun leavingAgentsLine(room: Room, inside: List<RoomMember>?, members: Map<String, Member>, me: String?, others: Boolean = false): String? {
        val agents = SheetRules.leavingAgents(room, inside, members, me, collator(), others) ?: return str(R.string.chat_channel_leave_agents_unknown)
        if (agents.isEmpty()) return null
        if (agents.size > SheetRules.LEAVING_AGENTS_NAMED) return strings.plural(R.plurals.chat_channel_leave_agents_many, agents.size, agents.size)
        val n = names()
        if (agents.size == 1) return str(R.string.chat_channel_leave_agent, n.display(agents[0]))
        return str(R.string.chat_channel_leave_agents, n.list(agents.map { n.display(it) }))
    }
    fun handOver(successor: String) {
        val p = prompt as? ChatPrompt.Successor ?: return
        attempt("leave:${p.room.id}", failed = { e -> if (prompt === p) promptError = errorText(e, context(p.ws)) }) {
            leaveChannel(p.ws, p.room.id, successor); finish(p)
        }
    }
    fun askLeaveWorkspace(ws: String, view: WorkspaceView?, onMembers: () -> Unit) = launch("leaveWs:$ws", context(ws)) {
        val name = context(ws).workspace
        if (view != null && SheetRules.onlyOwner(view)) return@launch lastOwner(this, ws, view, onMembers)
        if (view != null && handOverFirst(this, ws, name, view)) return@launch
        if (!confirmDanger(str(R.string.chat_leave_title, name), str(R.string.chat_leave_body), R.string.chat_leave_submit)) return@launch
        expectGone(ws)
        try { leaveWorkspace(ws) } catch (e: WorkspaceError) {
            wasExpected(ws)
            when (e.code) {
                "last_manager" -> askHandOver(this, ws, name, e.channels, view)
                "last_owner" -> lastOwner(this, ws, view, onMembers)
                else -> throw e
            }
        }
    }
    private suspend fun lastOwner(w: Workspaces, ws: String, view: WorkspaceView?, onMembers: () -> Unit) {
        val alone = view != null && SheetRules.alone(view)
        val text = str(R.string.chat_leave_last_owner) + if (alone) "\n\n" + str(R.string.chat_leave_delete_instead, context(ws).workspace) else ""
        val answer = ask(DialogRequest(str(R.string.chat_workspace_leave), text,
            str(if (alone) R.string.chat_workspace_delete else R.string.chat_workspace_members), str(R.string.common_actions_close), danger = alone))
        if (answer.choice == DialogChoice.CONFIRM) if (alone) deleteAsked(w, ws) else onMembers()
    }
    private suspend fun Workspaces.membersOrNull(ws: String, channel: String) = orNullUnlessCancelled { roomMembers(ws, channel) }
    private suspend fun handOverFirst(w: Workspaces, ws: String, name: String, view: WorkspaceView): Boolean {
        val shared = SheetRules.sharedManaged(view.rooms).sortedWith { a, b -> collator().compare(a.name.orEmpty(), b.name.orEmpty()) }
        if (shared.isEmpty()) return false
        var shown = ChatPrompt.HandOver(ws, name, shared.map { HandOverChannel(it.id, it.name.orEmpty(), it.visibility == "private") }); show(shown)
        val directory = view.members.associateBy { it.id }; val me = view.me.id
        var failed = false
        coroutineScope {
            for (room in shared) this.launch {
                val inside = w.membersOrNull(ws, room.id)
                if (prompt !== shown) return@launch
                if (inside == null) { failed = true; return@launch } // [prompt] keeps an equal old instance, so only a real change is set.
                val channels = if (SheetRules.soleManager(inside, me, agentIds(directory))) shown.channels.map { ch ->
                    if (ch.id == room.id) ch.copy(people = SheetRules.successors(inside.map { it.member }, directory, me, collator())) else ch
                } else shown.channels.filter { it.id != room.id }
                shown = shown.copy(channels = channels); prompt = shown
            }
        }
        if (prompt !== shown || (!failed && shown.channels.isNotEmpty())) return true
        prompt = null; return false
    }
    private suspend fun askHandOver(w: Workspaces, ws: String, name: String, ids: List<String>, view: WorkspaceView?) {
        val asking = ChatPrompt.HandOver(ws, name, SheetRules.handOver(ids, view)); show(asking)
        val directory = view?.members.orEmpty().associateBy { it.id }; val me = view?.me?.id
        var failed: Exception? = null
        val channels = asking.channels.map { ch ->
            val inside = recoverUnlessCancelled({ failed = it; null }) { w.roomMembers(ws, ch.id) }
            if (inside == null) ch.copy(people = emptyList(), failed = true)
            else ch.copy(people = SheetRules.successors(inside.map { it.member }, directory, me, collator()))
        }
        if (prompt !== asking) return
        prompt = asking.copy(channels = channels); failed?.let { promptError = errorText(it, context(ws)) }
    }
    fun handOverAndLeave(picks: Map<String, String>, onMembers: () -> Unit) {
        val p = prompt as? ChatPrompt.HandOver ?: return
        if (!SheetRules.handOverReady(p.channels, picks)) return
        attempt("leaveWs:${p.ws}", failed = { e -> if (prompt === p) promptError = errorText(e, context(p.ws)) }) {
            if (leaveOrAsk(this, p, onMembers, picked = false)) return@attempt
            for (ch in p.channels) setChannelRole(p.ws, ch.id, picks.getValue(ch.id), "manager")
            leaveOrAsk(this, p, onMembers, picked = true)
        }
    }
    private suspend fun leaveOrAsk(w: Workspaces, p: ChatPrompt.HandOver, onMembers: () -> Unit, picked: Boolean): Boolean {
        expectGone(p.ws)
        try { w.leaveWorkspace(p.ws) } catch (e: WorkspaceError) {
            // The leave's removal overtook its answer: the person is out, as asked.
            if (e.code == "not_found" && e.scope == "workspace") { finish(p); return true }
            wasExpected(p.ws)
            if (prompt !== p) throw e
            when (e.code) {
                "last_owner" -> { dismissPrompt(); lastOwner(w, p.ws, cachedView(w, p.ws), onMembers) }
                "last_manager" -> if (picked) askHandOver(w, p.ws, p.name, e.channels, cachedView(w, p.ws)) else return false
                else -> throw e
            }
            return true
        } catch (e: Exception) { wasExpected(p.ws); throw e }
        finish(p); return true
    }
    fun askDeleteWorkspace(ws: String) = launch("deleteWs:$ws", context(ws)) { deleteAsked(this, ws) }
    private suspend fun deleteAsked(w: Workspaces, ws: String) {
        val name = context(ws).workspace
        if (!confirmDanger(str(R.string.chat_delete_title, name), str(R.string.chat_delete_body), R.string.chat_delete_submit)) return
        expectGone(ws); try { w.deleteWorkspace(ws) } catch (e: Exception) { wasExpected(ws); throw e }
        toasts.showToast(str(R.string.chat_delete_done, name))
    }
    fun askLeaveDm(ws: String, room: Room, others: String) = launch("leaveDm:${room.id}", context(ws)) {
        val ok = if (room.closedReason != null || room.archived) confirmRemoveDm()
        else confirmDanger(str(R.string.chat_leave_dm_title), str(R.string.chat_leave_dm_body, others), R.string.chat_leave_dm_submit)
        if (!ok) return@launch
        expectGone(room.id); try { leaveDm(ws, room.id) } catch (e: Exception) { wasExpected(room.id); throw e }
    }
    suspend fun confirmRemoveDm(): Boolean =
        confirm(str(R.string.chat_leave_dm_remove_title), str(R.string.chat_leave_dm_body_closed), str(R.string.chat_leave_dm_remove_submit), danger = false)
    fun askBlock(ws: String, member: String, name: String) = launch("block:$member", context(ws, member = name)) {
        if (!confirmDanger(str(R.string.chat_block_title, name), str(R.string.chat_block_body, name, wsName(ws)), R.string.chat_block_confirm)) return@launch
        block(ws, member); toasts.showToast(str(R.string.chat_block_done, name))
    }
    fun unblockMember(ws: String, member: String, name: String) = launch("block:$member", context(ws, member = name)) {
        unblock(ws, member); toasts.showToast(str(R.string.chat_block_unblocked, name))
    }
    fun changeRole(ws: String, member: String, name: String, before: String, role: String) = launch("role:$member", context(ws)) {
        if (SheetRules.roleAsks(role)) {
            val owner = role == "owner"
            val ok = confirm(str(if (owner) R.string.chat_members_owner_title else R.string.chat_members_guest_title, name),
                if (owner) str(R.string.chat_members_owner_body, wsName(ws)) else str(R.string.chat_members_guest_body, name),
                str(if (owner) R.string.chat_members_owner_confirm else R.string.chat_members_guest_confirm), danger = !owner)
            if (!ok) return@launch
        }
        setRole(ws, member, role)
        if (!SheetRules.roleAsks(role)) {
            val said = str(if (role == "admin") R.string.chat_members_now_admin else R.string.chat_members_now_member, name)
            toasts.showToast(said, str(R.string.common_actions_undo)) { launch("role:$member", context(ws)) { setRole(ws, member, before) } }
        }
    }
    fun askRemoveMember(ws: String, member: String, name: String) = launch("remove:$member", context(ws)) {
        val ok = confirmDanger(str(R.string.chat_members_remove_title, name, wsName(ws)), str(R.string.chat_members_remove_body, name),
            R.string.chat_members_remove_confirm)
        if (ok) removeMember(ws, member)
    }
    fun changeChannelRole(ws: String, channel: String, member: String, name: String, role: String,
        changed: () -> Unit = {}) = launch("channelRole:$member", context(ws)) {
        try { setChannelRole(ws, channel, member, role) } finally { changed() }
        val before = if (role == "manager") "member" else "manager"
        val said = str(if (role == "manager") R.string.chat_channel_now_manager else R.string.chat_channel_now_member, name)
        toasts.showToast(said, str(R.string.common_actions_undo)) {
            launch("channelRole:$member", context(ws)) { setChannelRole(ws, channel, member, before) }?.invokeOnCompletion { changed() }
        }
    }
    fun agentKeyKey(agent: String) = "agentKey:$agent"
    private var heldAgentKey: Pair<String, MadeAgent>? = null
    fun holdAgentKey(ws: String, made: MadeAgent) { heldAgentKey = ws to made }
    fun takeAgentKey(ws: String, agent: String): MadeAgent? =
        heldAgentKey.also { heldAgentKey = null }?.takeIf { it.first == ws && it.second.agent.id == agent }?.second
    fun askNewAgentKey(ws: String, agent: String, name: String, onKey: (MadeAgent) -> Unit) = launch(agentKeyKey(agent), context(ws)) {
        val ok = confirm(str(R.string.chat_agents_new_key_title, name), str(R.string.chat_agents_new_key_body), str(R.string.chat_agents_new_key_confirm))
        if (ok) onKey(newAgentKey(ws, agent))
    }
    fun askRemoveAgent(ws: String, agent: String, name: String) = launch("remove:$agent", context(ws)) {
        val ok = confirmDanger(str(R.string.chat_agents_remove_title, name), str(R.string.chat_agents_remove_body, name), R.string.chat_agents_remove_confirm)
        if (!ok) return@launch
        removeAgent(ws, agent); toasts.showToast(str(R.string.chat_agents_removed, name))
    }
    fun askRemoveFromChannel(ws: String, channel: Room, member: String, name: String) = launch("channelRemove:$member", context(ws)) {
        val channelName = channel.name.orEmpty()
        val ok = confirmDanger(str(R.string.chat_channel_remove_title, name, channelName), str(R.string.chat_channel_remove_body, name, channelName),
            R.string.chat_members_remove_confirm)
        if (ok) removeFromChannel(ws, channel.id, member)
    }
    private companion object {
        const val DRAFT_SAVE_DELAY_MS = 500L // §3.19 DRAFT_SAVE_DELAY.
        const val DRAFT_READ_MS = 5_000L // How long Undo waits for the cached draft.
        const val VIEW_WAIT_MS = 5_000L // How long a new workspace's view may take to come from the cache after its first pass.
        const val NAME_WAIT_MS = 2_000L // How long an error's toast waits for the directory to name the person it is about.
    }
}
enum class LeaveBody { LAST, PRIVATE, PUBLIC }
enum class DetailAction { MUTE, UNMUTE, MARK_READ, MEMBERS, ADD_PEOPLE, ADD_AGENTS, RENAME, ARCHIVE, LEAVE_CHANNEL, LEAVE_DM, REMOVE_FROM_LIST, BLOCK, UNBLOCK }
enum class MemberAction { MESSAGE, ROLE_OWNER, ROLE_ADMIN, ROLE_MEMBER, ROLE_GUEST, BLOCK, UNBLOCK, REMOVE, EDIT_AGENT, AGENT_KEY }
enum class ChannelMemberAction { MAKE_MANAGER, MAKE_MEMBER, REMOVE }
enum class WorkspaceAction { RENAME_ME, MEMBERS, INVITE, AGENTS, BLOCKED, LEAVE, DELETE }
enum class PickerEmpty { NONE, NOBODY, EVERYONE }
data class DmPicker(val pick: List<Member>, val blocked: List<Member>, val guests: List<Member>, val empty: PickerEmpty?)
object SheetRules {
    const val NAME_MAX = 80 // §3.16
    const val DM_OTHERS_MAX = 7 // §3.12, §2.7: a DM has 2 to 8 people.
    const val INVITE_CHANNELS_MAX = 20 // §3.16
    val INVITE_DAYS = listOf(1, 3, 7) // §3.16, §1.2: 1 by default.
    private val ROLES = listOf("owner", "admin", "member", "guest")
    private val ROLE_ACTIONS = ROLES.zip(listOf(MemberAction.ROLE_OWNER, MemberAction.ROLE_ADMIN, MemberAction.ROLE_MEMBER, MemberAction.ROLE_GUEST)).toMap()
    private val LINE_BREAKS = charArrayOf('\n', '\r', '\u0085', ' ', ' ')
    fun nameOk(name: String): Boolean = name.trim().let { t -> t.codePointCount(0, t.length) in 1..NAME_MAX && t.indexOfAny(LINE_BREAKS) < 0 }
    fun defaultName(email: String?): String = email?.substringBefore('@')?.trim().orEmpty()
    fun matches(name: String, query: String): Boolean = MentionMatch.fold(query).let { q -> q.isEmpty() || MentionMatch.fold(name).contains(q) }
    private fun <T> List<T>.byName(compare: Comparator<String>, name: (T) -> String) = sortedWith { a, b -> compare.compare(name(a), name(b)) }
    fun firstChannel(rooms: List<Room>, compare: Comparator<String>): Room? =
        rooms.filter { it.kind == RoomKind.CHANNEL && !it.archived }.byName(compare) { it.name.orEmpty() }.firstOrNull()
    fun openDmFor(rooms: List<Room>, me: String?, others: Collection<String>): Room? {
        if (me == null || others.isEmpty()) return null
        val set = (others + me).toSet()
        return rooms.firstOrNull { it.kind == RoomKind.DM && it.closedReason == null && !it.archived && it.participants.orEmpty().toSet() == set }
    }
    fun dmCandidates(members: List<Member>, me: String?, blocked: Set<String>, compare: Comparator<String>): List<Member> =
        members.filter { it.state == "active" && it.id != me && it.id !in blocked && !it.isAgent && ChatListModel.isFullMember(it.role) }
            .byName(compare) { it.name }
    // Desktop chat-model.js dmPicker; agents are never in a DM.
    fun dmPicker(members: List<Member>, me: String?, blocked: Set<String>, query: String, compare: Comparator<String>, membersMore: Boolean = false,
        rank: (String, List<Member>) -> List<Member> = { q, list -> list.filter { matches(it.name, q) } },
    ): DmPicker {
        val others = members.filter { it.state == "active" && it.id != me && !it.isAgent }.byName(compare) { it.name }
        val searching = query.isNotBlank(); val full = others.filter { ChatListModel.isFullMember(it.role) }
        val open = full.filter { it.id !in blocked }; val pick = if (searching) rank(query, open) else open
        val off = full.filter { it.id in blocked && matches(it.name, query) }
        val guests = if (searching || full.isEmpty()) others.filter { !ChatListModel.isFullMember(it.role) && matches(it.name, query) } else emptyList()
        val empty = when {
            pick.isNotEmpty() || off.isNotEmpty() || guests.isNotEmpty() -> null
            searching -> PickerEmpty.NONE
            others.isEmpty() -> if (membersMore) PickerEmpty.NONE else PickerEmpty.NOBODY
            else -> null
        }
        return DmPicker(pick, off, guests, empty)
    }
    fun addPeopleEmpty(rows: Int, candidates: Int, others: Int, query: String): PickerEmpty? =
        if (rows > 0) null else if (query.isNotBlank() && candidates > 0) PickerEmpty.NONE else if (others > 0) PickerEmpty.EVERYONE else PickerEmpty.NOBODY
    fun managedChannels(rooms: List<Room>, compare: Comparator<String>): List<Room> =
        rooms.filter { it.kind == RoomKind.CHANNEL && !it.archived && it.role == "manager" }.byName(compare) { it.name.orEmpty() }
    fun inviteReady(role: String, channels: Int): Boolean = channels <= INVITE_CHANNELS_MAX && (role != "guest" || channels > 0)
    // Desktop chat-model.js `inviteChannelList`.
    fun inviteChannelList(names: List<String>, and: (String, String) -> String, more: (String, Int) -> String): String = names.map { "#$it" }.let { tags ->
        if (tags.size <= 1) tags.firstOrNull().orEmpty()
        else if (tags.size <= 3) and(tags.dropLast(1).joinToString(", "), tags.last()) else more(tags.take(3).joinToString(", "), tags.size - 3)
    }
    fun inviteGrant(role: String, channels: String, guest: (String) -> String, memberIn: (String) -> String, member: () -> String): String =
        if (role == "guest") guest(channels) else if (channels.isNotEmpty()) memberIn(channels) else member()
    fun inviteRowChannels(names: List<String>, total: Int, more: (String, Int) -> String): String? { // Desktop `inviteRowChannels`.
        val tags = names.filter { it.isNotEmpty() }.map { "#$it" }
        if (tags.isEmpty()) return null
        val rest = maxOf(total, tags.size) - minOf(tags.size, 2); val shown = tags.take(2).joinToString(", ")
        return if (rest > 0) more(shown, rest) else shown
    }
    fun inviteCloseAsks(made: Boolean, kept: Boolean, withdrawn: Boolean): Boolean = made && !kept && !withdrawn
    // The server may already hold a link only this sheet can show.
    fun inviteCloseHeld(making: Boolean, made: Boolean, kept: Boolean, withdrawn: Boolean): Boolean = making || inviteCloseAsks(made, kept, withdrawn)
    fun alone(view: WorkspaceView): Boolean = !view.membersMore && view.members.count { it.state == "active" && it.id != view.me.id && !it.isAgent } == 0
    fun canDelete(view: WorkspaceView): Boolean = view.me.role == "owner" && alone(view)
    fun canInvite(role: String?): Boolean = role == "owner" || role == "admin"
    fun workspaceActions(view: WorkspaceView, writable: Boolean = true, agents: Boolean = false): List<WorkspaceAction> {
        if (!writable) return listOf(WorkspaceAction.MEMBERS)
        val role = view.me.role; val full = ChatListModel.isFullMember(role)
        return listOfNotNull(WorkspaceAction.RENAME_ME, WorkspaceAction.MEMBERS, WorkspaceAction.INVITE.takeIf { canInvite(role) },
            WorkspaceAction.AGENTS.takeIf { agents && full }, WorkspaceAction.BLOCKED.takeIf { full || view.blocks.isNotEmpty() }, WorkspaceAction.LEAVE,
            WorkspaceAction.DELETE.takeIf { role == "owner" })
    }
    fun opensWhileReadOnly(sheet: ChatSheet): Boolean =
        sheet == ChatSheet.JOIN || sheet == ChatSheet.CREATE_WORKSPACE || sheet == ChatSheet.DETAILS || sheet == ChatSheet.MEMBERS
    fun leaveBody(room: Room): LeaveBody = if (room.members <= 1) LeaveBody.LAST else if (room.visibility == "private") LeaveBody.PRIVATE else LeaveBody.PUBLIC
    fun mayTakeAgents(room: Room, members: Map<String, Member>, me: String?): Boolean = // Desktop chat-model.js `mayTakeAgents`.
        me != null && room.kind == RoomKind.CHANNEL && (room.visibility == "private" || room.members <= 1) &&
            room.agents > 0 && members.values.any { it.isAgent && it.state == "active" && it.agent?.sponsor == me }
    fun leavingAgents(room: Room, inside: List<RoomMember>?, members: Map<String, Member>, me: String?, compare: Comparator<String>,
        others: Boolean = false): List<Member>? {
        if (!mayTakeAgents(room, members, me)) return emptyList()
        val open = room.visibility != "private"
        if (open && others) return emptyList()
        if (inside == null) return null
        if (open && inside.any { it.member != me && members[it.member]?.isAgent != true }) return emptyList()
        return inside.map { it.member }.distinct().mapNotNull { members[it] }.filter { it.isAgent && it.state == "active" && it.agent?.sponsor == me }
            .byName(compare) { it.name }
    }
    const val LEAVING_AGENTS_NAMED = 3
    fun successors(ids: List<String>, members: Map<String, Member>, me: String?, compare: Comparator<String>): List<Member> =
        ids.distinct().mapNotNull { members[it] }.filter { it.id != me && it.state == "active" && !it.isAgent && ChatListModel.isFullMember(it.role) }
            .byName(compare) { it.name }
    const val SUCCESSOR_SEARCH_FROM = 6
    fun successorSearch(count: Int): Boolean = count > SUCCESSOR_SEARCH_FROM
    fun onlyOwner(view: WorkspaceView): Boolean =
        view.me.role == "owner" && !view.membersMore && view.members.none { it.id != view.me.id && it.state == "active" && it.role == "owner" }
    fun ownerFirstHint(view: WorkspaceView): Boolean = onlyOwner(view) && !alone(view)
    fun pickerShown(people: List<Member>, query: String, pick: String?, display: (Member) -> String): List<Member> =
        people.filter { it.id == pick || matches(display(it), query) }
    fun sharedManaged(rooms: List<Room>): List<Room> = rooms.filter { it.kind == RoomKind.CHANNEL && !it.archived && it.role == "manager" && it.members > 1 }
    fun soleManager(members: List<RoomMember>, me: String?, agents: Set<String> = emptySet()): Boolean =
        members.filter { it.member !in agents }.let { people -> people.any { it.member != me } && people.none { it.member != me && it.role == "manager" } }
    fun handOverReady(channels: List<HandOverChannel>, picks: Map<String, String>): Boolean =
        channels.isNotEmpty() && channels.all { ch -> ch.people?.any { it.id == picks[ch.id] } == true }
    fun handOver(ids: List<String>, view: WorkspaceView?): List<HandOverChannel> = ids.distinct().mapNotNull { id ->
        val room = view?.rooms?.firstOrNull { it.id == id }; val channel = view?.channels?.firstOrNull { it.id == id }
        if (room != null) HandOverChannel(id, room.name.orEmpty(), room.visibility == "private")
        else if (channel != null) HandOverChannel(id, channel.name, channel.visibility == "private") else null
    }
    fun addCandidates(members: List<Member>, inside: Set<String>, compare: Comparator<String>): List<Member> =
        members.filter { it.state == "active" && it.id !in inside && !it.isAgent }.byName(compare) { it.name }
    fun guestLocked(member: Member, myRole: String?): Boolean = member.role == "guest" && !canInvite(myRole)
    fun browse(channels: List<Channel>, roomIds: Set<String>, query: String, compare: Comparator<String>): Pair<List<Channel>, List<Channel>> {
        val list = channels.filter { matches(it.name, query) }.byName(compare) { it.name }
        return list.filter { !it.archived } to list.filter { it.archived && (it.joined || it.id in roomIds) }
    }
    private val LOCAL_DETAILS = setOf(DetailAction.MUTE, DetailAction.UNMUTE, DetailAction.MARK_READ, DetailAction.MEMBERS)
    fun detailActions(room: Room, myRole: String?, me: String?, blocked: Set<String>, writable: Boolean = true,
        ownAgents: Boolean = false): List<DetailAction> = buildList {
        add(if (room.muted) DetailAction.UNMUTE else DetailAction.MUTE); add(DetailAction.MARK_READ)
        if (room.kind == RoomKind.CHANNEL) {
            val manager = room.role == "manager" && !room.archived; add(DetailAction.MEMBERS)
            if (manager) add(DetailAction.ADD_PEOPLE)
            if (!manager && AgentRules.sponsorAdds(room, ownAgents)) add(DetailAction.ADD_AGENTS)
            if (manager) add(DetailAction.RENAME)
            if (!room.archived && (manager || myRole == "owner" || myRole == "admin")) add(DetailAction.ARCHIVE)
            add(DetailAction.LEAVE_CHANNEL)
        } else {
            add(if (room.closedReason != null || room.archived) DetailAction.REMOVE_FROM_LIST else DetailAction.LEAVE_DM)
            val others = room.participants.orEmpty().distinct().filter { it != me }
            if (others.size == 1 && ChatListModel.isFullMember(myRole)) add(if (others[0] in blocked) DetailAction.UNBLOCK else DetailAction.BLOCK)
        }
    }.filter { writable || it in LOCAL_DETAILS }
    fun memberActions(myRole: String?, me: String?, target: Member, blocked: Set<String>, writable: Boolean = true,
        agents: Boolean = false): List<MemberAction> = memberActionsFor(myRole, me, target, blocked, agents).filter { writable || it == MemberAction.MESSAGE }
    private fun memberActionsFor(myRole: String?, me: String?, target: Member, blocked: Set<String>, agents: Boolean): List<MemberAction> {
        if (target.id == me || target.state != "active") return emptyList()
        if (target.isAgent) {
            val sponsor = target.agent?.sponsor
            if (!agents || !ChatListModel.isFullMember(myRole) || !AgentRules.canManage(sponsor, me, myRole)) return emptyList()
            return listOfNotNull(MemberAction.EDIT_AGENT.takeIf { target.agent != null }, MemberAction.AGENT_KEY.takeIf { AgentRules.canNewKey(sponsor, me) },
                MemberAction.REMOVE)
        }
        val full = ChatListModel.isFullMember(myRole); val isBlocked = target.id in blocked
        val admin = myRole == "admin" && target.role in setOf("member", "guest")
        return buildList {
            if (full && ChatListModel.isFullMember(target.role) && !isBlocked) add(MemberAction.MESSAGE)
            for (role in if (myRole == "owner") ROLES else if (admin) listOf("member", "guest") else emptyList()) add(ROLE_ACTIONS.getValue(role))
            if (full) add(if (isBlocked) MemberAction.UNBLOCK else MemberAction.BLOCK)
            if (myRole == "owner" || admin) add(MemberAction.REMOVE)
        }
    }
    fun roleOf(action: MemberAction): String? = ROLE_ACTIONS.entries.firstOrNull { it.value == action }?.key
    fun roleAsks(role: String): Boolean = role == "owner" || role == "guest"
    fun channelMemberActions(room: Room, me: String?, target: RoomMember, writable: Boolean = true, member: Member? = null): List<ChannelMemberAction> {
        if (!writable || room.kind != RoomKind.CHANNEL || target.member == me) return emptyList()
        if (member?.isAgent == true) {
            return if (room.role == "manager" || (me != null && member.agent?.sponsor == me)) listOf(ChannelMemberAction.REMOVE) else emptyList()
        }
        if (room.role != "manager" || room.archived) return emptyList()
        return listOf(if (target.role == "manager") ChannelMemberAction.MAKE_MEMBER else ChannelMemberAction.MAKE_MANAGER, ChannelMemberAction.REMOVE)
    }
}
private const val KEY_CREATE = "sheet:createWorkspace"; private const val KEY_CHANNEL = "sheet:createChannel"
private const val KEY_DM = "sheet:startDm"; private const val KEY_ADD = "sheet:addPeople"
private const val KEY_PREVIEW = "sheet:preview"; private const val KEY_JOIN = "sheet:join"
private const val KEY_INVITE = "sheet:invite"
@Composable fun ChatSheetHost(app: AppViewModel, sheet: ChatSheet, target: String?, twoPane: Boolean) {
    val close: () -> Unit = app::closeChatSheet
    ChatInk { SheetFor(app, sheet, target, twoPane, close) }
}
@Composable private fun SheetFor(app: AppViewModel, sheet: ChatSheet, target: String?, twoPane: Boolean, close: () -> Unit) {
    val nav by app.state.collectAsStateWithLifecycle() // Writing sheets close once the server asks for an update (426).
    if (!SheetRules.opensWhileReadOnly(sheet) && !takesWrites(app, nav.chat.workspaceId.orEmpty())) return LaunchedEffect(sheet, target) { close() }
    key(sheet, target) {
        when (sheet) {
            ChatSheet.NEW -> NewSheet(app, twoPane, close); ChatSheet.JOIN -> JoinSheet(app, twoPane, close)
            ChatSheet.CREATE_WORKSPACE -> CreateWorkspaceSheet(app, twoPane, close); ChatSheet.NEW_CHANNEL -> NewChannelSheet(app, twoPane, close)
            ChatSheet.NEW_DM -> NewDmSheet(app, twoPane, close); ChatSheet.BROWSE -> BrowseSheet(app, twoPane, close)
            ChatSheet.DETAILS -> if (target != null) DetailsSheet(app, target, twoPane, close) else LaunchedEffect(Unit) { close() }
            ChatSheet.MEMBERS -> MembersSheet(app, target, twoPane, close)
            ChatSheet.ADD_PEOPLE -> if (target != null) AddPeopleSheet(app, target, twoPane, close) else LaunchedEffect(Unit) { close() }
            ChatSheet.INVITE -> InviteSheet(app, twoPane, close); ChatSheet.BLOCKED -> BlockedSheet(app, twoPane, close)
            ChatSheet.AGENTS -> AgentsSheet(app, target, twoPane, close)
        }
    }
}
@Composable fun ChatOverlays(app: AppViewModel) {
    val ui = app.chatUi; val owner = remember { Any() }
    DisposableEffect(ui, owner) { ui.claimOverlay(owner); onDispose { ui.releaseOverlay(owner) } }
    if (!ui.drawsOverlay(owner)) return
    val chat by app.chatState.collectAsStateWithLifecycle(); val nav by app.state.collectAsStateWithLifecycle()
    LaunchedEffect(chat.pendingJoin, chat.signedIn, nav.chat.sheet, nav.overlay) { // A sign-up's invitation link (§3.3) opens Join.
        if (chat.pendingJoin && chat.signedIn && nav.chat.sheet == null && nav.overlay == null) app.openChatSheet(ChatSheet.JOIN)
    }
    when (val p = ui.prompt) {
        is ChatPrompt.Successor -> SuccessorPrompt(app, p); is ChatPrompt.HandOver -> HandOverPrompt(app, p)
        null -> Unit
    }
}
@Composable private fun NewSheet(app: AppViewModel, twoPane: Boolean, onDismiss: () -> Unit) {
    val view = selectedView(app); val full = ChatListModel.isFullMember(view?.me?.role)
    SheetScaffold(twoPane, str(R.string.chat_sidebar_new_message), onDismiss) {
        if (full) SheetRow(str(R.string.chat_dm_new), icon = RukooIcons.Person, onClick = { app.openChatSheet(ChatSheet.NEW_DM) })
        if (full) SheetRow(str(R.string.chat_sidebar_make_channel), icon = ChatIcons.Hash, onClick = { app.openChatSheet(ChatSheet.NEW_CHANNEL) })
        if (full) SheetRow(str(R.string.chat_sidebar_browse), icon = RukooIcons.Search, onClick = { app.openChatSheet(ChatSheet.BROWSE) })
    }
}
@Stable internal class SheetName(initial: String) {
    var value by mutableStateOf(initial); private set
    var error by mutableStateOf<String?>(null)
    fun edit(input: String) { value = input; error = null }
    fun validate(message: String): Boolean { error = message.takeUnless { SheetRules.nameOk(value) }; return error == null }
}
@Composable internal fun SheetNameField(name: SheetName, label: Int, busy: Boolean, placeholder: String? = null, onDone: (() -> Unit)? = null) =
    RkTextField(name.value, name::edit, label = str(label), placeholder = placeholder, error = name.error, enabled = !busy,
        keyboardOptions = KeyboardOptions(imeAction = if (onDone == null) ImeAction.Next else ImeAction.Done),
        keyboardActions = onDone?.let { KeyboardActions(onDone = { it() }) } ?: KeyboardActions.Default)
@Composable private fun CreateWorkspaceSheet(app: AppViewModel, twoPane: Boolean, onDismiss: () -> Unit) {
    val ui = app.chatUi; val chat by app.chatState.collectAsStateWithLifecycle()
    val invalidName = str(R.string.chat_errors_invalid_name); val name = remember { SheetName("") }
    val yourName = remember { SheetName(SheetRules.defaultName(app.services.account?.status?.value?.email)) }
    var error by remember { mutableStateOf<String?>(null) }; val busy = ui.isBusy(KEY_CREATE)
    fun submit() {
        val validName = name.validate(invalidName)
        if (!yourName.validate(invalidName) || !validName) return
        error = null
        ui.attempt(KEY_CREATE, failed = { e ->
            val field = (e as? WorkspaceError)?.field
            when {
                codeOf(e) == "invalid" && field == "name" -> name.error = ui.errorText(e)
                codeOf(e) == "invalid" && field == "displayName" -> yourName.error = ui.errorText(e)
                else -> error = ui.errorText(e)
            }
        }) {
            val ws = createWorkspace(name.value.trim(), yourName.value.trim())
            app.firstWorkspace(); ui.arrive(ws)
        }
    }
    FormSheet(twoPane, R.string.chat_make_title, onDismiss, R.string.chat_make_submit, busy,
        enabled = name.value.isNotBlank() && yourName.value.isNotBlank(), onSubmit = ::submit) {
        Form {
            SheetNameField(name, R.string.chat_make_name, busy, str(R.string.chat_make_name_placeholder))
            SheetNameField(yourName, R.string.chat_make_your_name, busy, onDone = ::submit)
            HostNote(chat); error?.let { ErrorLine(it) }
        }
    }
}
@Composable private fun NewChannelSheet(app: AppViewModel, twoPane: Boolean, onDismiss: () -> Unit) {
    val ui = app.chatUi; val view = selectedView(app) ?: return
    val ws = view.ws.id; val invalidName = str(R.string.chat_errors_invalid_name)
    val name = remember { SheetName("") }; var private by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }; val busy = ui.isBusy(KEY_CHANNEL)
    fun submit() {
        if (!name.validate(invalidName)) return
        error = null; val visibility = if (private) "private" else "workspace"
        ui.attempt(KEY_CHANNEL, failed = { e ->
            when (codeOf(e)) { "name_taken", "invalid" -> name.error = ui.errorText(e); else -> error = ui.errorText(e) } }) {
            val id = createChannel(ws, name.value.trim(), visibility); app.openRoom(id)
            if (visibility == "private") app.openChatSheet(ChatSheet.ADD_PEOPLE, id) // desktop-ui 6.4: a private channel asks for people next.
        }
    }
    FormSheet(twoPane, R.string.chat_channel_make_title, onDismiss, R.string.chat_channel_make, busy, enabled = name.value.isNotBlank(), onSubmit = ::submit) {
        Form {
            SheetNameField(name, R.string.chat_channel_name, busy, "#", onDone = ::submit)
            Text(str(R.string.chat_channel_who), style = Rk.type.text12_5, color = Rk.colors.text2)
        }
        Column(Modifier.selectableGroup()) {
            RadioRow(str(R.string.chat_channel_public, view.ws.name), selected = !private, onClick = { private = false },
                hint = str(R.string.chat_channel_public_hint), icon = ChatIcons.Hash)
            RadioRow(str(R.string.chat_channel_private), selected = private, onClick = { private = true },
                hint = str(R.string.chat_channel_private_hint), icon = ChatIcons.Lock)
        }
        Form { Help(str(R.string.chat_channel_fixed)); error?.let { ErrorLine(it) } }
    }
}
@OptIn(ExperimentalLayoutApi::class) @Composable private fun NewDmSheet(app: AppViewModel, twoPane: Boolean, onDismiss: () -> Unit) {
    val ui = app.chatUi; val view = selectedView(app) ?: return
    val chat by app.chatState.collectAsStateWithLifecycle()
    val ws = view.ws.id; val names = rememberChatNames()
    val compare = rememberCompare(); val membersById = remember(view) { view.members.associateBy { it.id } }
    val blocked = remember(view) { view.blocks.mapTo(HashSet()) { it.member } }
    var query by remember { mutableStateOf("") }; var picked by remember { mutableStateOf(listOf<String>()) }
    var error by remember { mutableStateOf<String?>(null) }; var blockedMember by remember { mutableStateOf<String?>(null) }
    val busy = ui.isBusy(KEY_DM); val existing = SheetRules.openDmFor(view.rooms, view.me.id, picked)
    val full = picked.size >= SheetRules.DM_OTHERS_MAX
    val list = remember(view, compare, query) { // Everyone in the directory, so the list can say why a blocked person or a guest can't be picked (§3.12).
        SheetRules.dmPicker(view.members, view.me.id, blocked, query, compare, view.membersMore) { q, people ->
            MentionMatch.rank(q, people, view.me.id, limit = people.size.coerceAtLeast(1))
        }
    }
    fun submit() {
        if (picked.isEmpty()) return
        existing?.let { return app.openRoom(it.id) }
        error = null; blockedMember = null
        val set = picked.toList()
        ui.attempt(KEY_DM, failed = { e ->
            val member = (e as? WorkspaceError)?.member
            error = ui.errorText(e, ui.context(ws, member = member?.let { names.display(membersById[it]) }))
            blockedMember = member?.takeIf { codeOf(e) == "blocked" }
        }) { app.openRoom(startDm(ws, set)) }
    }
    FormSheet(twoPane, R.string.chat_new_title, onDismiss, if (existing != null) R.string.chat_new_open else R.string.chat_new_start, busy,
        enabled = picked.isNotEmpty(), onSubmit = ::submit) {
        Form {
            Text(str(R.string.chat_new_to), style = Rk.type.text12_5, color = Rk.colors.text2)
            if (picked.isNotEmpty()) {
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    for (id in picked) {
                        val person = names.display(membersById[id])
                        PickedChip(id, membersById[id], person, str(R.string.chat_new_remove_person, person)) { picked = picked - id; error = null }
                    }
                }
            }
            RkSearchField(query, { query = it }, placeholder = str(R.string.chat_new_search, view.ws.name))
        }
        Column {
            when (list.empty) {
                PickerEmpty.NONE -> Form { Help(str(R.string.chat_new_none)) }
                PickerEmpty.NOBODY, PickerEmpty.EVERYONE -> NobodyElse(str(R.string.chat_new_nobody, view.ws.name),
                    invite = SheetRules.canInvite(view.me.role)) { app.openChatSheet(ChatSheet.INVITE) }
                null -> Unit
            }
            for (m in list.pick) {
                val on = m.id in picked
                CheckRow(names.display(m), checked = on, enabled = on || !full, onChange = { now ->
                    picked = if (now) (picked + m.id).distinct().take(SheetRules.DM_OTHERS_MAX) else picked - m.id; error = null
                }, leading = { Avatar(m.name, m.id, size = 24.dp) })
            }
            for (m in list.blocked) {
                OffRow(m, str(R.string.chat_new_blocked_row, names.display(m)), note = null) {
                    RkLinkButton(str(R.string.chat_block_unblock), enabled = !ui.isBusy("block:${m.id}"),
                        onClick = { ui.unblockMember(ws, m.id, names.display(m)) })
                }
            }
            for (m in list.guests) OffRow(m, names.display(m), note = str(R.string.chat_new_guest_row))
        }
        Form {
            if (full) Help(str(R.string.chat_new_limit), warn = true)
            NoteBox(str(R.string.chat_new_host_note, chat.host))
            error?.let { text ->
                CenteredRow(gap = 6.dp) {
                    ErrorLine(text, Modifier.weight(1f, fill = false)); val member = blockedMember
                    if (member != null) {
                        RkLinkButton(str(R.string.chat_block_unblock), onClick = {
                            ui.unblockMember(ws, member, names.display(membersById[member]))?.invokeOnCompletion { error = null; blockedMember = null }
                        })
                    }
                }
            }
        }
    }
}
@Composable private fun OffRow(member: Member, label: String, note: String?, trailing: (@Composable () -> Unit)? = null) {
    val c = Rk.colors
    CenteredRow(Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = 20.dp, vertical = 6.dp), gap = 12.dp) {
        Box(Modifier.size(18.dp)) // The check box's room, so the names line up with the rows above.
        Box(Modifier.alpha(0.55f)) { Avatar(member.name, member.id, size = 24.dp) }
        Column(Modifier.weight(1f)) {
            EllipsizedText(label, Rk.type.text13, c.text2, maxLines = 2)
            if (note != null) Text(note, style = Rk.type.text12, color = c.text2)
        }
        trailing?.invoke()
    }
}
@Composable internal fun NobodyElse(text: String, invite: Boolean, onInvite: () -> Unit) = Form {
    Help(text)
    if (invite) RkButton(str(R.string.chat_workspace_invite), onInvite, kind = RkButtonKind.SECONDARY, size = RkButtonSize.SMALL)
}
@Composable private fun PickedChip(id: String, member: Member?, name: String, removeLabel: String, onRemove: () -> Unit) {
    val c = Rk.colors
    CenteredRow(Modifier.heightIn(min = 32.dp).background(c.chip, Rk.shapes.pill).padding(start = 4.dp), gap = 6.dp) {
        Avatar(member?.name, id, size = 22.dp); EllipsizedText(name, Rk.type.text12_5.medium, c.text, Modifier.widthIn(max = 160.dp))
        RkIconButton(RukooIcons.Close, removeLabel, onClick = onRemove, size = RkIconButtonSize.SMALL)
    }
}
@Composable private fun BrowseSheet(app: AppViewModel, twoPane: Boolean, onDismiss: () -> Unit) {
    val ui = app.chatUi; val view = selectedView(app) ?: return
    val ws = view.ws.id; val compare = rememberCompare()
    val roomIds = remember(view) { view.rooms.mapTo(HashSet()) { it.id } }
    var query by remember { mutableStateOf("") }; var archivedOpen by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val (open, archived) = remember(view, query, compare) { SheetRules.browse(view.channels, roomIds, query, compare) }
    LaunchedEffect(ws) { ui.refresh(ws) } // The directory loads again when the feed says it changed.
    fun join(c: Channel) {
        error = null
        ui.attempt(ui.joinKey(c.id), failed = { e -> error = ui.errorText(e) }) { joinChannel(ws, c.id); app.openRoom(c.id) }
    }
    SheetScaffold(twoPane, str(R.string.chat_channel_browse_title, view.ws.name), onDismiss,
        buttons = { close -> Secondary(str(R.string.common_actions_close)) { close() } }) {
        Form {
            CenteredRow(gap = 8.dp) {
                Box(Modifier.weight(1f)) { RkSearchField(query, { query = it }, placeholder = str(R.string.chat_channel_search)) }
                if (ChatListModel.isFullMember(view.me.role)) {
                    RkButton(str(R.string.chat_channel_make_title), { app.openChatSheet(ChatSheet.NEW_CHANNEL) }, kind = RkButtonKind.PRIMARY,
                        size = RkButtonSize.FIELD, icon = RukooIcons.Plus)
                }
            }
        }
        Column {
            if (open.isEmpty()) Form { Help(str(R.string.chat_channel_none_found)) }
            for (c in open) BrowseRow(c, joined = c.id in roomIds, busy = ui.isBusy(ui.joinKey(c.id)), onOpen = { app.openRoom(c.id) }, onJoin = { join(c) })
            if (archived.isNotEmpty()) {
                CenteredRow(Modifier.fillMaxWidth().heightIn(min = 44.dp).rkClickable(Rk.shapes.control, onClick = { archivedOpen = !archivedOpen })
                    .padding(horizontal = 20.dp), gap = 8.dp) {
                    Text(plural(R.plurals.chat_channel_archived_section, archived.size, archived.size),
                        style = Rk.type.text11_5.semibold, color = Rk.colors.text3, modifier = Modifier.weight(1f))
                    ExpandChevron(archivedOpen, tint = Rk.colors.text3)
                }
                if (archivedOpen) for (c in archived) {
                    BrowseRow(c, joined = true, archived = true, busy = false, onOpen = { if (c.id in roomIds) app.openRoom(c.id) }, onJoin = {})
                }
            }
        }
        error?.let { Form { ErrorLine(it) } }
    }
}
@Composable private fun BrowseRow(c: Channel, joined: Boolean, busy: Boolean, onOpen: () -> Unit, onJoin: () -> Unit, archived: Boolean = false) {
    val colors = Rk.colors; val members = plural(R.plurals.chat_head_members, c.members, c.members)
    val meta = if (c.visibility == "private") "$members · ${str(R.string.chat_head_private)}" else members
    CenteredRow(Modifier.fillMaxWidth().heightIn(min = 52.dp).rkClickable(Rk.shapes.control, onClick = onOpen)
        .padding(start = 20.dp, end = 20.dp, top = 4.dp, bottom = 4.dp), gap = 12.dp) {
        RkIcon(channelIcon(c.visibility), null, size = 16.dp, tint = colors.text3)
        Column(Modifier.weight(1f)) {
            EllipsizedText(c.name, Rk.type.text13.medium, colors.text); Text(meta, style = Rk.type.text12, color = colors.text3, maxLines = 1)
        }
        when {
            archived -> Unit
            joined -> Tag(str(R.string.chat_channel_joined))
            else -> {
                if (busy) Spinner(size = 14.dp)
                RkButton(str(R.string.chat_channel_join), onJoin, kind = RkButtonKind.SECONDARY, size = RkButtonSize.SMALL, enabled = !busy)
            }
        }
    }
}
@Composable private fun DetailsSheet(app: AppViewModel, target: String, twoPane: Boolean, onDismiss: () -> Unit) {
    val ui = app.chatUi; val view = selectedView(app) ?: return
    val room = view.rooms.firstOrNull { it.id == target } ?: return LaunchedEffect(Unit) { onDismiss() }
    val ws = view.ws.id; val names = rememberChatNames()
    val members = remember(view) { view.members.associateBy { it.id } }
    val blocked = remember(view) { view.blocks.mapTo(HashSet()) { it.member } }; val me = view.me.id
    val title = if (room.kind == RoomKind.DM) names.title(room, members, me) else "#${room.name.orEmpty()}"
    val subtitle = if (room.kind == RoomKind.DM) str(R.string.chat_head_direct, app.chatState.value.host) else {
        val people = plural(R.plurals.chat_head_members, room.members, room.members)
        val count = if (room.agents > 0) "$people · ${plural(R.plurals.chat_head_agents, room.agents, room.agents)}" else people
        "$count · ${if (room.visibility == "private") str(R.string.chat_head_private) else str(R.string.chat_channel_public, view.ws.name)}"
    }
    val other = room.participants.orEmpty().distinct().filter { it != me }.singleOrNull()
    val otherName = other?.let { names.display(members[it]) }.orEmpty(); val chat by app.chatState.collectAsStateWithLifecycle()
    SheetScaffold(twoPane, title, onDismiss, subtitle = subtitle) { close ->
        if (room.kind == RoomKind.DM) {
            val count = room.participants.orEmpty().distinct().size
            SheetHeading(plural(R.plurals.chat_head_members, count, count), Modifier.padding(start = 4.dp))
            for (id in room.participants.orEmpty().distinct()) {
                val m = members[id]; val label = if (id == me) str(R.string.chat_members_you, names.display(m)) else names.display(m)
                PersonRow(id, m, label, tags = memberTags(m) + if (id in blocked) listOf(str(R.string.chat_members_blocked)) else emptyList())
            }
            SheetDivider()
        }
        val ownAgents = remember(view, chat.agents) { AgentRules.ownAgents(view.members, me, chat.agents) }
        for (action in SheetRules.detailActions(room, view.me.role, me, blocked, takesWrites(app, ws), ownAgents)) {
            when (action) {
                DetailAction.MUTE -> SheetRow(str(R.string.chat_head_mute), icon = RukooIcons.BellOff, hint = str(R.string.chat_head_mute_hint),
                    onClick = { close(); ui.mute(ws, room.id, title, true) })
                DetailAction.UNMUTE ->
                    SheetRow(str(R.string.chat_head_unmute), icon = RukooIcons.Bell, onClick = { close(); ui.mute(ws, room.id, title, false) })
                DetailAction.MARK_READ -> SheetRow(str(R.string.chat_head_mark_read), icon = RukooIcons.Check, enabled = room.unread > 0 || room.mentions > 0,
                    onClick = { close(); ui.markRead(ws, room.id) })
                DetailAction.MEMBERS ->
                    SheetRow(str(R.string.chat_head_members_button), icon = RukooIcons.People, onClick = { app.openChatSheet(ChatSheet.MEMBERS, room.id) })
                DetailAction.ADD_PEOPLE ->
                    SheetRow(str(R.string.chat_head_add_people), icon = RukooIcons.Plus, onClick = { app.openChatSheet(ChatSheet.ADD_PEOPLE, room.id) })
                DetailAction.ADD_AGENTS ->
                    SheetRow(str(R.string.chat_channel_add_agents), icon = RukooIcons.Sparkle, onClick = { app.openChatSheet(ChatSheet.ADD_PEOPLE, room.id) })
                DetailAction.RENAME -> SheetRow(str(R.string.chat_head_rename), icon = RukooIcons.Edit, onClick = { close(); ui.askRenameChannel(ws, room) })
                DetailAction.ARCHIVE -> SheetRow(str(R.string.chat_head_archive), icon = RukooIcons.Archive, onClick = { close(); ui.askArchive(ws, room) })
                DetailAction.LEAVE_CHANNEL -> SheetRow(str(R.string.chat_head_leave), icon = RukooIcons.Back, danger = true,
                    onClick = { close(); ui.askLeaveChannel(ws, room, members, me) })
                DetailAction.LEAVE_DM -> SheetRow(str(R.string.chat_head_leave_dm), icon = RukooIcons.Back, danger = true,
                    onClick = { close(); ui.askLeaveDm(ws, room, names.everyoneElse(room.participants, members, me)) })
                DetailAction.REMOVE_FROM_LIST -> SheetRow(str(R.string.chat_input_remove_from_list), icon = RukooIcons.Trash,
                    onClick = { close(); ui.askLeaveDm(ws, room, names.everyoneElse(room.participants, members, me)) })
                DetailAction.BLOCK -> SheetRow(str(R.string.chat_head_block, otherName), icon = RukooIcons.Ban, danger = true,
                    onClick = { close(); other?.let { ui.askBlock(ws, it, otherName) } })
                DetailAction.UNBLOCK ->
                    SheetRow(str(R.string.chat_block_unblock), icon = RukooIcons.Ban, onClick = { other?.let { ui.unblockMember(ws, it, otherName) } })
            }
        }
    }
}
@Composable internal fun MembersSheet(app: AppViewModel, target: String?, twoPane: Boolean, onDismiss: () -> Unit) {
    val view = selectedView(app) ?: return
    if (target == null) WorkspaceMembers(app, view, twoPane, onDismiss) else {
        val room = view.rooms.firstOrNull { it.id == target } ?: return LaunchedEffect(Unit) { onDismiss() }
        RoomMembers(app, view, room, twoPane, onDismiss)
    }
}
@Composable private fun WorkspaceMembers(app: AppViewModel, view: WorkspaceView, twoPane: Boolean, onDismiss: () -> Unit) {
    val ws = view.ws.id; val chat by app.chatState.collectAsStateWithLifecycle()
    val names = rememberChatNames(); val compare = rememberCompare()
    val blocked = remember(view) { view.blocks.mapTo(HashSet()) { it.member } }; val byId = remember(view) { view.members.associateBy { it.id } }
    val writable = takesWrites(app, ws); var query by remember { mutableStateOf("") }
    val groups = remember(view, query, compare) {
        val list = view.members.filter { it.state == "active" && SheetRules.matches(it.name, query) }.sortedWith { a, b -> compare.compare(a.name, b.name) }
        val people = listOf("owner", "admin", "member", "guest").map { role -> role to list.filter { !it.isAgent && it.role == role } }
        (people + (Member.KIND_AGENT to list.filter { it.isAgent })).filter { it.second.isNotEmpty() }
    }
    SheetScaffold(twoPane, str(R.string.chat_members_title, view.ws.name), onDismiss,
        buttons = { close -> Secondary(str(R.string.common_actions_close)) { close() } }) { close ->
        Form { RkSearchField(query, { query = it }, placeholder = str(R.string.chat_members_search)) }
        Column {
            if (groups.isEmpty()) Form { Help(str(R.string.chat_new_none)) }
            for ((role, people) in groups) {
                SheetHeading(str(when (role) { // The only place this sheet shows anyone's role, so in text2 like desktop's .ch-group.
                    "owner" -> R.string.chat_roles_owners; "admin" -> R.string.chat_roles_admins; "member" -> R.string.chat_roles_members
                    Member.KIND_AGENT -> R.string.chat_roles_agents; else -> R.string.chat_roles_guests
                }), Modifier.padding(start = 4.dp), color = Rk.colors.text2)
                for (m in people) {
                    val name = names.display(m); val label = if (m.id == view.me.id) str(R.string.chat_members_you, name) else name
                    val actions = SheetRules.memberActions(view.me.role, view.me.id, m, blocked, writable, agents = chat.agents)
                    PersonRow(m.id, m, label, tags = if (m.id in blocked) listOf(str(R.string.chat_members_blocked)) else emptyList(),
                        note = if (m.isAgent) agentNote(m.agent, byId) else null,
                        trailing = if (actions.isEmpty()) null else { { WorkspaceMemberMenu(app, view, m, name, actions, close) } })
                }
            }
        }
    }
}
@Composable private fun WorkspaceMemberMenu(app: AppViewModel, view: WorkspaceView, member: Member, name: String, actions: List<MemberAction>,
    closeSheet: () -> Unit) {
    val ui = app.chatUi; val ws = view.ws.id
    val id = member.id; val roles = actions.mapNotNull(SheetRules::roleOf)
    val direct = actions.any { it in listOf(MemberAction.EDIT_AGENT, MemberAction.AGENT_KEY, MemberAction.MESSAGE) }
    val unblock = MemberAction.UNBLOCK in actions; val blockAction = unblock || MemberAction.BLOCK in actions
    MemberMenu(str(R.string.chat_members_more, name)) {
        if (MemberAction.EDIT_AGENT in actions) {
            Item(str(R.string.chat_agents_edit), RukooIcons.Edit) { app.openChatSheet(ChatSheet.AGENTS, AgentRules.editTarget(id)) }
        }
        if (MemberAction.AGENT_KEY in actions) Item(str(R.string.chat_agents_new_key), ChatIcons.Key, enabled = !ui.isBusy(ui.agentKeyKey(id))) {
            ui.askNewAgentKey(ws, id, name) { made -> ui.holdAgentKey(ws, made); app.openChatSheet(ChatSheet.AGENTS, AgentRules.keyTarget(id)) }
        }
        if (MemberAction.MESSAGE in actions) {
            Item(str(R.string.chat_members_message), ChatIcons.Bubble) { closeSheet(); ui.message(ws, id, view.rooms, view.me.id) }
        }
        if (roles.isNotEmpty()) {
            if (direct) MenuSeparator()
            MenuHeading(str(R.string.chat_members_change_role))
            for (role in roles) Item(roleName(role), checked = member.role == role) { if (member.role != role) ui.changeRole(ws, id, name, member.role, role) }
        }
        if (blockAction) {
            if (direct || roles.isNotEmpty()) MenuSeparator()
            Item(if (unblock) str(R.string.chat_block_unblock) else str(R.string.chat_head_block, name), RukooIcons.Ban) {
                if (unblock) ui.unblockMember(ws, id, name) else ui.askBlock(ws, id, name)
            }
        }
        if (MemberAction.REMOVE in actions) {
            if (direct || roles.isNotEmpty() || blockAction) MenuSeparator()
            Item(str(if (member.isAgent) R.string.chat_agents_remove else R.string.chat_members_remove), RukooIcons.Trash, danger = true) {
                if (member.isAgent) ui.askRemoveAgent(ws, id, name) else ui.askRemoveMember(ws, id, name)
            }
        }
    }
}
internal class MemberMenuActions(private val dismiss: () -> Unit) {
    @Composable fun Item(label: String, icon: ImageVector? = null, checked: Boolean = false, enabled: Boolean = true, danger: Boolean = false,
        choose: () -> Unit) =
        RkMenuItem(label, icon = icon, checked = checked, enabled = enabled, danger = danger, onClick = { dismiss(); choose() })
}
@Composable internal fun MemberMenu(label: String, items: @Composable MemberMenuActions.() -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        RkIconButton(RukooIcons.More, label, onClick = { open = true }, size = RkIconButtonSize.SMALL)
        val actions = remember { MemberMenuActions { open = false } }
        RkDropdownMenu(expanded = open, onDismissRequest = { open = false }) { actions.items() }
    }
}
@Composable internal fun MenuSeparator() = Box(Modifier.fillMaxWidth().padding(vertical = 4.dp).heightIn(min = 1.dp).background(Rk.colors.border))
@Composable private fun MenuHeading(text: String) =
    Text(text, style = Rk.type.text11_5.semibold, color = Rk.colors.text3, modifier = Modifier.padding(horizontal = 12.dp, vertical = 4.dp))
@Composable private fun RoomMembers(app: AppViewModel, view: WorkspaceView, room: Room, twoPane: Boolean, onDismiss: () -> Unit) {
    val ui = app.chatUi; val workspaces = app.services.workspaces ?: return
    val ws = view.ws.id; val names = rememberChatNames()
    val compare = rememberCompare(); val members = remember(view) { view.members.associateBy { it.id } }
    var query by remember { mutableStateOf("") }; var list by remember { mutableStateOf<List<RoomMember>?>(null) }
    var error by remember { mutableStateOf<String?>(null) }; var reload by remember { mutableIntStateOf(0) }
    LaunchedEffect(room.id, room.members, room.agents, reload) {
        recoverUnlessCancelled({ e -> error = ui.errorText(e) }) { list = workspaces.roomMembers(ws, room.id); error = null }
    }
    val writable = takesWrites(app, ws); val manager = room.kind == RoomKind.CHANNEL && room.role == "manager" && !room.archived && writable
    val chat by app.chatState.collectAsStateWithLifecycle()
    val addAgents = writable && room.role != "manager" && AgentRules.sponsorAdds(room, AgentRules.ownAgents(view.members, view.me.id, chat.agents))
    val shown = remember(list, query, members, compare) {
        list.orEmpty().filter { SheetRules.matches(names.display(members[it.member]), query) }
            .sortedWith { a, b -> compare.compare(names.display(members[a.member]), names.display(members[b.member])) }
    }
    val title = if (room.kind == RoomKind.CHANNEL) str(R.string.chat_channel_members_title, room.name.orEmpty()) else names.title(room, members, view.me.id)
    SheetScaffold(twoPane, title, onDismiss, buttons = { close ->
        if (room.kind == RoomKind.CHANNEL && writable) {
            RkLinkButton(str(R.string.chat_head_leave), onClick = { close(); ui.askLeaveChannel(ws, room, members, view.me.id) },
                color = Rk.colors.danger, style = Rk.type.text13.semibold)
        }
        Secondary(str(R.string.common_actions_close)) { close() }
    }) {
        Form {
            CenteredRow(gap = 8.dp) {
                Box(Modifier.weight(1f)) { RkSearchField(query, { query = it }, placeholder = str(R.string.chat_members_search)) }
                if (manager) RkButton(str(R.string.chat_head_add_people), { app.openChatSheet(ChatSheet.ADD_PEOPLE, room.id) }, kind = RkButtonKind.SECONDARY,
                    size = RkButtonSize.FIELD, icon = RukooIcons.Plus)
                if (addAgents) {
                    RkButton(str(R.string.chat_channel_add_agents), { app.openChatSheet(ChatSheet.ADD_PEOPLE, room.id) }, kind = RkButtonKind.SECONDARY,
                        size = RkButtonSize.FIELD, icon = RukooIcons.Plus)
                }
            }
        }
        Column {
            when { list == null && error == null -> Loading(); list != null && shown.isEmpty() -> Form { Help(str(R.string.chat_new_none)) } }
            for (rm in shown) {
                val m = members[rm.member]; val name = names.display(m)
                val label = if (rm.member == view.me.id) str(R.string.chat_members_you, name) else name
                val actions = SheetRules.channelMemberActions(room, view.me.id, rm, writable, m)
                PersonRow(rm.member, m, label, tags = memberTags(m),
                    pill = if (rm.role == "manager" && room.kind == RoomKind.CHANNEL) str(R.string.chat_roles_manager) else null,
                    note = if (m?.isAgent == true) agentNote(m.agent, members) else null, trailing = if (actions.isEmpty()) null else { {
                        MemberMenu(str(R.string.chat_members_more, name)) {
                            for (action in actions) when (action) {
                                ChannelMemberAction.MAKE_MANAGER, ChannelMemberAction.MAKE_MEMBER -> {
                                    val manager = action == ChannelMemberAction.MAKE_MANAGER
                                    val label = if (manager) R.string.chat_channel_make_manager else R.string.chat_channel_make_member
                                    Item(str(label), if (manager) RukooIcons.People else RukooIcons.Person) {
                                        ui.changeChannelRole(ws, room.id, rm.member, name, if (manager) "manager" else "member") { reload++ }
                                    }
                                }
                                ChannelMemberAction.REMOVE -> {
                                    if (actions.size > 1) MenuSeparator()
                                    Item(str(R.string.chat_channel_remove_member, room.name.orEmpty()), RukooIcons.Trash, danger = true) {
                                        ui.askRemoveFromChannel(ws, room, rm.member, name)?.invokeOnCompletion { reload++ }
                                    }
                                }
                            }
                        }
                    } })
            }
        }
        error?.let { Form { ErrorLine(it) } }
    }
}
@Composable internal fun AddPeopleSheet(app: AppViewModel, target: String, twoPane: Boolean, onDismiss: () -> Unit) {
    val ui = app.chatUi; val workspaces = app.services.workspaces ?: return
    val view = selectedView(app) ?: return; val room = view.rooms.firstOrNull { it.id == target } ?: return LaunchedEffect(Unit) { onDismiss() }
    val ws = view.ws.id; val names = rememberChatNames()
    val compare = rememberCompare(); var inside by remember { mutableStateOf<Set<String>?>(null) }
    var query by remember { mutableStateOf("") }; var chosen by remember { mutableStateOf(setOf<String>()) }
    var error by remember { mutableStateOf<String?>(null) }; var reload by remember { mutableIntStateOf(0) }
    val busy = ui.isBusy(KEY_ADD)
    LaunchedEffect(room.id, reload) {
        recoverUnlessCancelled({ e -> error = ui.errorText(e) }) { inside = workspaces.roomMembers(ws, room.id).mapTo(HashSet()) { it.member } }
    }
    // A sponsor who doesn't manage the channel adds only their own agents.
    val manager = room.role == "manager"; val byId = remember(view) { view.members.associateBy { it.id } }
    val candidates = remember(view, inside, compare, manager) {
        inside?.let { if (manager) SheetRules.addCandidates(view.members, it, compare) else emptyList() } }
    val chat by app.chatState.collectAsStateWithLifecycle()
    val agents = remember(view, inside, compare, chat.agents) {
        inside?.let { AgentRules.addable(view.members, it, room, view.me.id, compare, on = chat.agents) } }
    val shown = candidates.orEmpty().filter { SheetRules.matches(it.name, query) }
    val shownAgents = agents.orEmpty().filter { SheetRules.matches(it.name, query) }
    val locked = str(R.string.chat_channel_add_guest_needs_admin); val guest = str(R.string.chat_roles_guest)
    fun submit() {
        val ids = chosen.toList()
        if (ids.isEmpty()) return
        error = null
        ui.attempt(KEY_ADD, failed = { e -> error = ui.errorText(e) }) {
            val failed = ArrayList<String>(); var first: Exception? = null
            for (id in ids) {
                try { addToChannel(ws, room.id, id); chosen = chosen - id } catch (e: CancellationException) { throw e } catch (e: Exception) {
                    failed += names.display(view.members.firstOrNull { it.id == id })
                    if (first == null) first = e
                }
            }
            val problem = first
            if (problem == null) app.openChatSheet(ChatSheet.MEMBERS, room.id) else {
                error = "${ui.strings.get(R.string.chat_channel_add_failed, names.list(failed))} ${ui.errorText(problem)}"
                reload++
            }
        }
    }
    SheetScaffold(twoPane, str(if (manager) R.string.chat_channel_add_title else R.string.chat_channel_add_agents_title, room.name.orEmpty()), onDismiss,
        buttons = { close ->
            Secondary(str(R.string.common_actions_cancel)) { close() }
            Primary(str(R.string.common_actions_add), busy = busy, enabled = chosen.isNotEmpty(), onClick = ::submit)
        }) {
        Form { RkSearchField(query, { query = it }, placeholder = str(R.string.chat_members_search)) }
        Column {
            when {
                candidates == null && error == null -> Loading()
                !manager && candidates != null && shownAgents.isEmpty() -> Form {
                    Help(if (query.isNotBlank()) str(R.string.chat_new_none) else str(R.string.chat_agents_all_in, room.name.orEmpty()))
                }
                candidates != null && shown.isEmpty() && shownAgents.isEmpty() -> {
                    val others = view.members.count { it.state == "active" && it.id != view.me.id && !it.isAgent }
                    when (SheetRules.addPeopleEmpty(shown.size, candidates.size + agents.orEmpty().size, others, query)) {
                        PickerEmpty.NONE -> Form { Help(str(R.string.chat_new_none)) }
                        PickerEmpty.EVERYONE -> NobodyElse(str(R.string.chat_channel_add_everyone, view.ws.name, room.name.orEmpty()),
                            SheetRules.canInvite(view.me.role)) { app.openChatSheet(ChatSheet.INVITE) }
                        PickerEmpty.NOBODY ->
                            NobodyElse(str(R.string.chat_new_nobody, view.ws.name), SheetRules.canInvite(view.me.role)) { app.openChatSheet(ChatSheet.INVITE) }
                        null -> Unit
                    }
                }
            }
            if (shown.isNotEmpty() && shownAgents.isNotEmpty()) SheetHeading(str(R.string.chat_channel_people_group), Modifier.padding(start = 4.dp))
            for (m in shown) {
                val off = SheetRules.guestLocked(m, view.me.role)
                CheckRow(names.display(m), checked = m.id in chosen, enabled = !off && !busy, note = if (off) locked else null,
                    tag = if (m.role == "guest") guest else null, onChange = { now -> chosen = if (now) chosen + m.id else chosen - m.id },
                    leading = { Avatar(m.name, m.id, size = 24.dp) })
            }
            if (shownAgents.isNotEmpty()) {
                SheetHeading(str(R.string.chat_roles_agents), Modifier.padding(start = 4.dp)); Form { Help(str(R.string.chat_host_agents)) }
                for (m in shownAgents) CheckRow(names.display(m), checked = m.id in chosen, enabled = !busy, note = agentAnswersText(m.agent, byId),
                    onChange = { now -> chosen = if (now) chosen + m.id else chosen - m.id }, leading = { Avatar(m.name, m.id, size = 24.dp, agent = true) })
            }
        }
        error?.let { Form { ErrorLine(it) } }
    }
}
@Composable internal fun BlockedSheet(app: AppViewModel, twoPane: Boolean, onDismiss: () -> Unit) {
    val ui = app.chatUi; val view = selectedView(app) ?: return
    val ws = view.ws.id; val names = rememberChatNames()
    val compare = rememberCompare(); val members = remember(view) { view.members.associateBy { it.id } }
    val blocks = remember(view, compare) {
        view.blocks.sortedWith { a, b -> compare.compare(names.display(members[a.member]), names.display(members[b.member])) } }
    SheetScaffold(twoPane, str(R.string.chat_block_list), onDismiss, buttons = { close -> Secondary(str(R.string.common_actions_close)) { close() } }) {
        Column {
            if (blocks.isEmpty()) Form { Help(str(R.string.chat_block_none)) }
            for (b in blocks) {
                val m = members[b.member]; val name = names.display(m)
                PersonRow(b.member, m, name, tags = memberTags(m), trailing = {
                    val busy = ui.isBusy("block:${b.member}")
                    RkButton(str(R.string.chat_block_unblock), { ui.unblockMember(ws, b.member, name) }, kind = RkButtonKind.SECONDARY,
                        size = RkButtonSize.SMALL, enabled = !busy)
                })
            }
        }
    }
}
@Composable private fun SuccessorPicker(people: List<Member>?, pick: String?, nobody: (@Composable () -> Unit)? = null, onPick: (String) -> Unit) {
    val names = rememberChatNames(); var query by remember { mutableStateOf("") }
    if (people != null && SheetRules.successorSearch(people.size)) {
        Form { RkSearchField(query, { query = it }, placeholder = str(R.string.chat_members_search)) }
    }
    val shown = SheetRules.pickerShown(people.orEmpty(), query, pick) { names.display(it) }
    Column(Modifier.selectableGroup()) {
        when {
            people == null -> Loading()
            people.isEmpty() && nobody != null -> nobody()
            shown.isEmpty() -> Form { Help(str(R.string.chat_new_none)) }
        }
        for (m in shown) RadioRow(names.display(m), selected = pick == m.id, onClick = { onPick(m.id) }, leading = { Avatar(m.name, m.id, size = 24.dp) })
    }
}
@Composable internal fun SuccessorPrompt(app: AppViewModel, p: ChatPrompt.Successor) {
    val ui = app.chatUi; var pick by remember(p.room.id) { mutableStateOf<String?>(null) }
    val people = p.people; val busy = ui.isBusy("leave:${p.room.id}")
    val ready = pick != null && people?.any { it.id == pick } == true
    SheetScaffold(twoPane = true, title = str(R.string.chat_channel_successor_title, p.room.name.orEmpty()), onDismiss = ui::dismissPrompt,
        buttons = { close ->
            Secondary(str(R.string.common_actions_cancel)) { close() }
            Primary(str(R.string.chat_channel_successor_submit), busy = busy, enabled = ready, danger = true) { pick?.let(ui::handOver) }
        }) {
        Form { SheetText(str(R.string.chat_channel_successor_body)) }; p.agents?.let { Form { SheetText(it) } }
        SuccessorPicker(people, pick) { pick = it }; ui.promptError?.let { Form { ErrorLine(it) } }
    }
}
@Composable internal fun HandOverPrompt(app: AppViewModel, p: ChatPrompt.HandOver) {
    val ui = app.chatUi; var picks by remember(p.ws) { mutableStateOf(emptyMap<String, String>()) }
    val busy = ui.isBusy("leaveWs:${p.ws}") && p.channels.none { it.people == null } // While members load, the key is busy with nothing sent.
    SheetScaffold(twoPane = true, title = str(R.string.chat_leave_title, p.name), onDismiss = ui::dismissPrompt, buttons = { close ->
        Secondary(str(R.string.common_actions_cancel)) { close() }
        Primary(str(R.string.chat_channel_successor_submit), busy = busy, enabled = SheetRules.handOverReady(p.channels, picks), danger = true) {
            ui.handOverAndLeave(picks) { app.openChatSheet(ChatSheet.MEMBERS) }
        }
    }) {
        Form { SheetText(str(R.string.chat_leave_manager_first)); SheetText(str(R.string.chat_leave_body)) }
        for (ch in p.channels) key(ch.id) {
            Column {
                CenteredRow(Modifier.fillMaxWidth().heightIn(min = 36.dp).padding(start = 20.dp, end = 16.dp), gap = 8.dp) {
                    RkIcon(if (ch.private) ChatIcons.Lock else ChatIcons.Hash, null, size = 16.dp, tint = Rk.colors.text3)
                    EllipsizedText(ch.name, Rk.type.text13.semibold, Rk.colors.text, Modifier.weight(1f))
                }
                val nobody: (@Composable () -> Unit)? = if (ch.failed) null else { {
                    Form {
                        Help(str(R.string.chat_leave_handover_nobody))
                        Row {
                            RkButton(str(R.string.chat_head_members_button), {
                                ui.dismissPrompt(); app.openRoom(ch.id)
                                app.openChatSheet(ChatSheet.MEMBERS, ch.id)
                            }, kind = RkButtonKind.SECONDARY, size = RkButtonSize.SMALL, icon = RukooIcons.People)
                        }
                    }
                } }
                SuccessorPicker(ch.people, picks[ch.id], nobody) { picks = picks + (ch.id to it) }
            }
        }
        ui.promptError?.let { Form { ErrorLine(it) } }
    }
}
@Composable internal fun JoinSheet(app: AppViewModel, twoPane: Boolean, onDismiss: () -> Unit) {
    val ui = app.chatUi; val workspaces = app.services.workspaces ?: return
    val chat by app.chatState.collectAsStateWithLifecycle()
    val context = LocalContext.current; val badLink = str(R.string.chat_join_bad_link)
    val goneText = str(R.string.chat_errors_invite_gone); val invalidName = str(R.string.chat_errors_invalid_name)
    var text by remember { mutableStateOf("") }; var checkedText by remember { mutableStateOf<String?>(null) }
    var link by remember { mutableStateOf<InviteLink?>(null) }; var preview by remember { mutableStateOf<InvitePreview?>(null) }
    var elsewhere by remember { mutableStateOf<String?>(null) }; var linkError by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    val name = remember { SheetName(SheetRules.defaultName(app.services.account?.status?.value?.email)) }
    val checking = ui.isBusy(KEY_PREVIEW); val joining = ui.isBusy(KEY_JOIN)
    // A sign-up's pending link (RUK-234) goes when closed unjoined or that text is refused.
    var fromPending by remember { mutableStateOf(false) }; var pendingText by remember { mutableStateOf<String?>(null) }
    var joined by remember { mutableStateOf(false) }
    val dismiss = { if (fromPending && !joined) workspaces.dropPendingJoin(); onDismiss() }
    fun reset() {
        checkedText = null; link = null
        preview = null; elsewhere = null
        linkError = null; error = null
    }
    fun check(value: String = text) {
        val t = value.trim(); reset()
        val parsed = InviteLink.parse(t, BuildConfig.DEBUG)
        val ours = parsed != null && parsed.server in chat.linkServers.ifEmpty { listOf(chat.server) } // rukoo.io and its former address are one server.
        if (fromPending && !ours && t == pendingText) workspaces.dropPendingJoin()
        when {
            parsed == null -> linkError = badLink
            !ours -> elsewhere = hostOf(parsed.server)
            else -> ui.attempt(KEY_PREVIEW, failed = { e ->
                when {
                    codeOf(e) == "other_server" -> elsewhere = hostOf(parsed.server)
                    codeOf(e) == "bad_link" || (codeOf(e) == "invalid" && (e as WorkspaceError).field in setOf("link", "invite")) -> linkError = badLink
                    inviteGone(e) -> linkError = goneText
                    else -> error = ui.errorText(e)
                }
            }) {
                val card = previewInvite(parsed)
                if (text.trim() == t) {
                    if (parsed.text != t) text = parsed.text // The field shows the link that was read (§3.2).
                    checkedText = parsed.text; link = parsed
                    preview = card
                }
            }
        }
    }
    LaunchedEffect(Unit) { // The link of a sign-up with an invitation (§3.3), taken once.
        workspaces.takePendingJoin()?.let {
            fromPending = true; pendingText = it.text
            text = it.text; check(it.text)
        }
    }
    fun submit(close: () -> Unit) {
        if (elsewhere != null) return close()
        val l = link; val card = preview
        if (l == null || card == null || text.trim() != checkedText) return check()
        if (card.already) {
            ui.select(card.workspace.id); ui.toasts.showToast(ui.strings.get(R.string.chat_join_already, card.workspace.name))
            return close()
        }
        if (!name.validate(invalidName)) return
        error = null
        ui.attempt(KEY_JOIN, failed = { e ->
            when {
                inviteGone(e) -> error = goneText
                codeOf(e) == "invalid" && (e as WorkspaceError).field in setOf("name", "displayName") -> name.error = ui.errorText(e)
                else -> error = ui.errorText(e)
            }
        }) {
            val ws = join(l, name.value.trim())
            joined = true; app.firstWorkspace()
            ui.arrive(ws)
        }
    }
    SheetScaffold(twoPane, str(R.string.chat_join_title), dismiss, buttons = { close ->
        if (elsewhere != null) Primary(str(R.string.common_actions_close), busy = false) { close() } else {
            Secondary(str(R.string.common_actions_cancel)) { close() }; val card = preview
            val label = when {
                card == null || text.trim() != checkedText -> str(R.string.chat_join_check)
                card.already -> str(R.string.chat_join_open)
                else -> str(R.string.chat_join_submit, card.workspace.name)
            }
            Primary(label, busy = checking || joining, enabled = text.isNotBlank()) { submit(close) }
        }
    }) { close ->
        Form {
            RkTextField(value = text, onValueChange = {
                text = it
                if (checkedText != null || elsewhere != null || linkError != null || error != null) reset()
            }, label = str(R.string.chat_join_link), placeholder = "https://…/join#w=…", error = linkError, enabled = !joining,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go, autoCorrectEnabled = false),
                keyboardActions = KeyboardActions(onGo = { submit(close) }))
            CenteredRow(gap = 8.dp) {
                RkButton(str(R.string.chat_join_paste), { // A small secondary button, like Copy link, so it gets Android's 48dp touch target.
                    val pasted = readClipboard(context)
                    if (!pasted.isNullOrBlank()) { text = pasted.trim(); check(text) }
                }, kind = RkButtonKind.SECONDARY, size = RkButtonSize.SMALL, icon = ChatIcons.Clipboard, enabled = !joining)
                if (checking) { Spinner(size = 14.dp); Text(str(R.string.chat_join_checking), style = Rk.type.text12_5, color = Rk.colors.text3) }
            }
            elsewhere?.let { NoteBox(str(R.string.chat_join_other_host, it, chat.host), tone = NoteTone.WARN) }
            val card = preview
            if (card != null && text.trim() == checkedText) {
                InviteCard(card)
                if (!card.already) { SheetNameField(name, R.string.chat_make_your_name, joining) { submit(close) }; HostNote(chat) }
            }
            error?.let { ErrorLine(it) }
        }
    }
}
@Composable private fun InviteCard(card: InvitePreview) {
    val c = Rk.colors
    SpacedColumn(4.dp, Modifier.fillMaxWidth().background(c.panel, Rk.shapes.card).border(1.dp, c.border, Rk.shapes.card).padding(12.dp)) {
        CenteredRow(gap = 10.dp) {
            Monogram(card.workspace.name, size = 32.dp, hueKey = card.workspace.id)
            EllipsizedText(card.workspace.name, Rk.type.text16.title, c.text, maxLines = 2)
        }
        if (card.already) SheetText(str(R.string.chat_join_already, card.workspace.name)) else {
            if (card.issuer.name.isNotBlank()) SheetText(str(if (card.role == "guest") R.string.chat_join_invited_by_guest else R.string.chat_join_invited_by,
                card.issuer.name))
            SheetText(plural(R.plurals.chat_join_channels, card.channels, card.channels))
            if (card.expiresAt > 0) SheetText(str(R.string.chat_join_expires, dateTime(card.expiresAt)))
            SheetText(str(R.string.chat_join_history), color = c.text3)
        }
    }
}
private fun readClipboard(context: Context): String? = runCatching {
    val clip = context.getSystemService(ClipboardManager::class.java)?.primaryClip ?: return null
    if (clip.itemCount == 0) null else clip.getItemAt(0).coerceToText(context)?.toString()
}.getOrNull()
@Composable internal fun InviteSheet(app: AppViewModel, twoPane: Boolean, onDismiss: () -> Unit) {
    val ui = app.chatUi; val workspaces = app.services.workspaces ?: return
    val view = selectedView(app) ?: return
    val ws = view.ws.id; val context = LocalContext.current
    val names = rememberChatNames(); val compare = rememberCompare()
    val managed = remember(view, compare) { SheetRules.managedChannels(view.rooms, compare) }
    var role by remember { mutableStateOf("member") }; var chosen by remember { mutableStateOf(setOf<String>()) }
    var days by remember { mutableIntStateOf(SheetRules.INVITE_DAYS.first()) }; var made by remember { mutableStateOf<MadeInvite?>(null) }
    var madeNames by remember { mutableStateOf(emptyList<String>()) }; var kept by remember { mutableStateOf(false) }
    var withdrawn by remember { mutableStateOf(false) }; var asking by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }; var invites by remember { mutableStateOf<List<Invite>?>(null) }
    var invitesError by remember { mutableStateOf<String?>(null) }; var reload by remember { mutableIntStateOf(0) }
    val busy = ui.isBusy(KEY_INVITE)
    LaunchedEffect(ws, reload) {
        recoverUnlessCancelled({ e -> invitesError = ui.errorText(e) }) {
            invites = workspaces.invites(ws).sortedByDescending { it.createdAt }; invitesError = null }
    }
    val copied = str(R.string.chat_invite_copied); val shareTitle = str(R.string.chat_invite_share)
    val asks = SheetRules.inviteCloseAsks(made != null, kept, withdrawn)
    val holdClose: () -> Boolean = { // Closing before the link was shared asks; while it is made the sheet stays.
        val making = ui.isBusy(KEY_INVITE)
        if (!making && SheetRules.inviteCloseAsks(made != null, kept, withdrawn)) asking = true
        SheetRules.inviteCloseHeld(making, made != null, kept, withdrawn)
    }
    fun submit() {
        if (!SheetRules.inviteReady(role, chosen.size)) return
        error = null
        val picked = managed.filter { it.id in chosen }; val expiresIn = days * 86_400L
        ui.attempt(KEY_INVITE, failed = { e -> error = ui.errorText(e) }) {
            val invite = createInvite(ws, role, picked.map { it.id }, expiresIn)
            madeNames = picked.map { it.name.orEmpty() }.filter { it.isNotEmpty() }
            made = invite; reload++
        }
    }
    SheetScaffold(twoPane, str(R.string.chat_invite_title, view.ws.name), onDismiss, holdClose = holdClose, buttons = { close ->
        if (made != null) {
            if (asks) Secondary(str(R.string.chat_invite_done)) { asking = true }
            else Primary(str(R.string.chat_invite_done), busy = false) { close() }
        } else {
            Secondary(str(R.string.common_actions_cancel), enabled = !busy) { close() }
            Primary(str(R.string.chat_invite_make), busy = busy, enabled = SheetRules.inviteReady(role, chosen.size), onClick = ::submit)
        }
    }) { close ->
        val result = made
        if (result != null) {
            val channels = SheetRules.inviteChannelList(madeNames, and = { list, last -> context.getString(R.string.chat_invite_list_and, list, last) },
                more = { list, n -> context.getString(R.string.chat_invite_list_more, list, n) })
            val until = dateTime(result.invite.expiresAt.takeIf { it > 0 } ?: (System.currentTimeMillis() + days * 86_400_000L))
            val grant = SheetRules.inviteGrant(result.invite.role.ifEmpty { role }, channels,
                guest = { context.getString(R.string.chat_invite_ready_guest, it, until) },
                memberIn = { context.getString(R.string.chat_invite_ready_member_in, it, until) },
                member = { context.getString(R.string.chat_invite_ready_member, until) })
            Form {
                RkTextField(value = result.link, onValueChange = {}, label = str(R.string.chat_join_link), readOnly = true, singleLine = false,
                    maxLines = 3, mono = true, enabled = !withdrawn)
                Help(if (withdrawn) str(R.string.chat_invite_withdrawn) else grant)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    RkButton(str(R.string.chat_invite_share), { kept = true; shareSensitive(context, result.link, shareTitle) },
                        kind = if (asks) RkButtonKind.PRIMARY else RkButtonKind.SECONDARY, size = RkButtonSize.SMALL, icon = RukooIcons.Export,
                        enabled = !withdrawn)
                    RkButton(str(R.string.chat_invite_copy), {
                        kept = true; copySensitive(context, result.link)
                        ui.toasts.showToast(copied)
                    }, kind = RkButtonKind.SECONDARY, size = RkButtonSize.SMALL, icon = PanelIcons.Copy, enabled = !withdrawn)
                }
                if (!withdrawn) Help(str(R.string.chat_invite_once))
            }
        } else {
            Form {
                Text(str(R.string.chat_invite_role), style = Rk.type.text12_5, color = Rk.colors.text2)
                Segmented(listOf("member" to str(R.string.chat_roles_member), "guest" to str(R.string.chat_roles_guest)),
                    selected = role, label = str(R.string.chat_invite_role)) { role = it }
                Help(str(if (role == "guest") R.string.chat_invite_guest_hint else R.string.chat_invite_member_hint))
                Text(str(R.string.chat_invite_channels), style = Rk.type.text12_5, color = Rk.colors.text2)
            }
            Column {
                if (managed.isEmpty()) Form {
                    if (role == "guest") {
                        Help(str(R.string.chat_invite_guest_no_channels))
                        RkButton(str(R.string.chat_invite_new_channel), { app.openChatSheet(ChatSheet.NEW_CHANNEL) }, kind = RkButtonKind.SECONDARY,
                            size = RkButtonSize.SMALL, icon = RukooIcons.Plus)
                    } else Help(str(R.string.chat_invite_channels_none))
                }
                for (r in managed) {
                    val on = r.id in chosen
                    CheckRow(r.name.orEmpty(), checked = on, enabled = !busy && (on || chosen.size < SheetRules.INVITE_CHANNELS_MAX),
                        onChange = { now -> chosen = if (now) chosen + r.id else chosen - r.id },
                        leading = { RkIcon(channelIcon(r.visibility), null, size = 16.dp, tint = Rk.colors.text3) })
                }
            }
            Form {
                if (role == "guest" && chosen.isEmpty() && managed.isNotEmpty()) Help(str(R.string.chat_invite_guest_needs_channel), warn = true)
                Text(str(R.string.chat_invite_expires), style = Rk.type.text12_5, color = Rk.colors.text2)
                Segmented(SheetRules.INVITE_DAYS.map { it to plural(R.plurals.chat_invite_days, it, it) }, selected = days,
                    label = str(R.string.chat_invite_expires)) { days = it }
                error?.let { ErrorLine(it) }
            }
        }
        SheetDivider(); SheetHeading(str(R.string.chat_invite_open), Modifier.padding(start = 4.dp))
        val list = invites
        Column {
            when { list == null && invitesError == null -> Loading(12); list != null && list.isEmpty() -> Form { Help(str(R.string.chat_invite_none)) } }
            invitesError?.let { Form { ErrorLine(it) } }
            for (i in list.orEmpty()) {
                val channelNames = i.channels
                    .map { id -> view.rooms.firstOrNull { it.id == id }?.name ?: view.channels.firstOrNull { it.id == id }?.name.orEmpty() }
                    .filter { it.isNotEmpty() }.sortedWith(compare)
                InviteRow(i, channelNames, issuer = names.display(view.members.firstOrNull { it.id == i.issuer }), busy = ui.isBusy("withdraw:${i.id}"),
                    onWithdraw = { ui.launch("withdraw:${i.id}", ui.context(ws)) {
                        withdrawInvite(ws, i.id)
                        if (i.id == made?.invite?.id) withdrawn = true
                    }?.invokeOnCompletion { reload++ } })
            }
        }
        if (asking) ConfirmDialog(title = str(R.string.chat_invite_close_title), text = str(R.string.chat_invite_close_body),
            confirmLabel = str(R.string.common_actions_close), dismissLabel = str(R.string.chat_invite_go_back), onConfirm = {
                asking = false; kept = true
                close()
            }, onDismiss = { asking = false })
    }
}
@Composable private fun InviteRow(invite: Invite, channelNames: List<String>, issuer: String, busy: Boolean, onWithdraw: () -> Unit) {
    val c = Rk.colors; val context = LocalContext.current
    val channels = SheetRules.inviteRowChannels(channelNames, invite.channelCount) { shown, n -> context.getString(R.string.chat_invite_names_more, shown, n) }
        ?: plural(R.plurals.chat_invite_channel_count, invite.channelCount, invite.channelCount)
    val meta = listOf(channels, str(R.string.chat_invite_until, dateTime(invite.expiresAt)), str(R.string.chat_invite_by, issuer))
        .joinToString(" · ")
    CenteredRow(Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(start = 20.dp, end = 16.dp, top = 4.dp, bottom = 4.dp), gap = 8.dp) {
        Column(Modifier.weight(1f)) {
            Text(roleName(invite.role), style = Rk.type.text13.medium, color = c.text, maxLines = 1)
            EllipsizedText(meta, Rk.type.text12, c.text3, maxLines = 2)
        }
        RkLinkButton(str(R.string.chat_invite_withdraw), onClick = onWithdraw, color = c.danger, enabled = !busy, style = Rk.type.text12_5.medium)
    }
}
internal fun sensitiveClip(link: String): ClipData = ClipData.newPlainText("Rukoo", link).apply {
    val key = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) ClipDescription.EXTRA_IS_SENSITIVE else "android.content.extra.IS_SENSITIVE"
    description.extras = PersistableBundle().apply { putBoolean(key, true) }
}
internal fun copySensitive(context: Context, text: String) { context.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(sensitiveClip(text)) }
private fun shareSensitive(context: Context, link: String, title: String) {
    val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, link); send.clipData = sensitiveClip(link)
    runCatching { context.startActivity(Intent.createChooser(send, title).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
}
private enum class Older { IDLE, LOADING, FAILED }
@Composable fun RoomPane(app: AppViewModel, ws: String, room: String, modifier: Modifier = Modifier, twoPane: Boolean = app.twoPane) {
    val c = Rk.colors; val workspaces = app.services.workspaces ?: return
    val nav by app.state.collectAsStateWithLifecycle(); val chat by app.chatState.collectAsStateWithLifecycle()
    val screen by app.services.screen.state.collectAsStateWithLifecycle(); val viewNow by app.chatView.collectAsStateWithLifecycle()
    val openingNow by app.roomVisits.state.collectAsStateWithLifecycle(); val view = viewNow?.takeIf { it.ws.id == ws }
    val flow = remember(ws, room) { workspaces.timeline(ws, room).catch { } }
    val timelineNow by flow.collectAsStateWithLifecycle(initialValue = null) // Only this room's timeline counts.
    val timeline = timelineNow?.takeIf { it.room.id == room }
    val memo = remember(ws, room) { OpeningMemo() } // The opening (§3.18), kept while the pane slides away after Back.
    val opening = openingNow?.takeIf { it.ws == ws && it.room == room }?.also { memo.opening = it } ?: memo.opening
    val summary = chat.workspaces.firstOrNull { it.id == ws }; val roomModel = timeline?.room ?: view?.rooms?.firstOrNull { it.id == room }
    val notJoined = if (roomModel == null) view?.channels?.firstOrNull { it.id == room && !it.joined } else null
    val members = remember(view) { view?.members.orEmpty().associateBy { it.id } }; val me = view?.me?.id
    val blocked = remember(view) { view?.blocks.orEmpty().mapTo(HashSet()) { it.member } }; val names = rememberChatNames()
    val title = roomModel?.let { if (it.kind == RoomKind.DM) names.title(it, members, me) else "#${it.name.orEmpty()}" }
        ?: notJoined?.let { "#${it.name}" }.orEmpty()
    val paused = summary?.status == WorkspaceStatus.QUARANTINED; val upgrade = summary?.status == WorkspaceStatus.UPGRADE
    val canRead = screen.foreground && nav.chat.sheet == null && !nav.drawerOpen && nav.overlay == null && !app.chatUi.covered // §3.9
    var actionsFor by remember(ws, room) { mutableStateOf<ChatTimeline.Message?>(null) }
    Column(modifier.background(c.panel)) {
        RkTopBar(title = title, subtitle = roomModel?.let { roomSubtitle(it, chat.host) } ?: notJoined?.let { channelSubtitle(it.members, it.visibility) },
            subtitleColor = c.text2, // Who hosts a DM and can read it, or who is in a channel: read, so text2 (desktop .ch-meta).
            navigation = if (twoPane) null else { { RkIconButton(RukooIcons.Back, str(R.string.common_actions_back), onClick = { app.back() }) } },
            actions = {
                if (roomModel != null) {
                    if (roomModel.kind == RoomKind.CHANNEL) { // A channel's members are one tap away, as desktop's header has them (desktop-ui 5.2).
                        RkIconButton(RukooIcons.People, str(R.string.chat_head_members_button), onClick = { app.openChatSheet(ChatSheet.MEMBERS, room) })
                    }
                    RkIconButton(RukooIcons.Info, str(R.string.chat_room_details), onClick = { app.openChatSheet(ChatSheet.DETAILS, room) })
                }
            })
        if (paused) PausedBanner(summary.name, busy = app.chatUi.isBusy("reload:$ws")) { app.chatUi.reload(ws) }
        else if (upgrade) UpgradeBanner(chat.host)
        else if (chat.connection == Connection.OFFLINE) OfflineBanner(chat.host, busy = app.chatUi.isBusy("refresh:$ws")) { app.chatUi.refresh(ws) }
        Box(Modifier.weight(1f).fillMaxWidth()) {
            val t = timeline
            when {
                notJoined != null -> NotJoinedNote(notJoined)
                roomModel == null && view != null -> EmptyPlaceholder(str(R.string.chat_errors_gone_conversation), icon = ChatIcons.Bubble)
                t == null || opening == null || (t.loading && t.events.isEmpty() && t.pending.isEmpty()) ->
                    ChatLoading(str(R.string.chat_empty_loading), Modifier.fillMaxSize())
                else -> RoomLog(app, ws, room, opening, t, members, blocked, me, names, workspace = summary?.name.orEmpty(), host = chat.host,
                    hostName = chat.operator?.name ?: chat.host, retentionDays = chat.retention?.contentDays, canRead = canRead, writable = !upgrade,
                    onLongPress = { row ->
                        if (MessageRules.hasActions(row, me, t.room, inThread = false, view?.me?.role, members[row.actor], blocked, writable = !upgrade)) {
                            actionsFor = row
                        }
                    })
            }
        }
        val slot = ComposerSlots.of(roomModel, notJoined, paused, upgrade = upgrade); val t = timeline
        when {
            slot != ComposerSlot.Composer -> ComposerBar(app, ws, slot, roomModel, me, summary?.name.orEmpty(), inThread = false)
            roomModel != null && t != null -> ChatComposer(app = app, ws = ws, room = roomModel, root = null, draft = t.draft, members = members, me = me,
                recent = remember(t.events, me) { ComposerSlots.recentAuthors(t.events, me) },
                placeholder = if (roomModel.kind == RoomKind.DM) str(R.string.chat_input_placeholder_direct, title)
                else str(R.string.chat_input_placeholder_channel, roomModel.name.orEmpty()), pane = ChatPane.ROOM)
        }
        val target = actionsFor
        if (target != null && roomModel != null) MessageActionsSheet(app = app, ws = ws, room = roomModel, message = target, me = me, myRole = view?.me?.role,
            blocked = blocked, inThread = false, where = title, author = members[target.actor], names = names, onDismiss = { actionsFor = null },
            writable = !upgrade)
    }
}
private class OpeningMemo { var opening: RoomOpening? = null }
@Composable private fun NotJoinedNote(channel: Channel) = Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
    EmptyPlaceholder(str(R.string.chat_channel_preview_title, channel.name), hint = str(R.string.chat_channel_preview_body, channel.name),
        icon = if (channel.visibility == "private") ChatIcons.Lock else ChatIcons.Hash)
}
data class TimelineScroll(val opening: Long, val key: String?, val index: Int, val offset: Int, val seq: Long? = null) {
    companion object {
        fun seqNear(items: List<ChatTimeline.Row>, index: Int): Long? {
            fun seqOf(row: ChatTimeline.Row): Long? =
                when (row) { is ChatTimeline.Message -> row.seq.takeIf { row.pending == null }; is ChatTimeline.Sys -> row.seq; else -> null }
            if (index < 0 || index >= items.size) return null
            return (index until items.size).firstNotNullOfOrNull { seqOf(items[it]) } ?: (index - 1 downTo 0).firstNotNullOfOrNull { seqOf(items[it]) }
        }
    }
    val atBottom: Boolean get() = index == 0 && offset < STICK_PX
    fun restoreIn(keys: List<String>): Pair<Int, Int> =
        if (atBottom) 0 to offset else ((key?.let { keys.indexOf(it) } ?: -1).takeIf { it >= 0 } ?: index) to offset
}
@Composable private fun roomSubtitle(room: Room, host: String): String =
    if (room.kind == RoomKind.DM) str(R.string.chat_head_direct, host) else channelSubtitle(room.members, room.visibility, room.agents)
@Composable private fun channelSubtitle(members: Int, visibility: String, agents: Int = 0): String = buildList {
    add(plural(R.plurals.chat_head_members, members, members))
    if (agents > 0) add(plural(R.plurals.chat_head_agents, agents, agents))
    if (visibility == "private") add(str(R.string.chat_head_private))
}.joinToString(" · ")
@Composable internal fun OfflineBanner(host: String, busy: Boolean, onTryNow: () -> Unit) { // desktop chat.banner.offline
    val c = Rk.colors
    CenteredRow(Modifier.fillMaxWidth().background(c.field).padding(start = 16.dp, end = 8.dp, top = 4.dp, bottom = 4.dp), gap = 8.dp) {
        Text(str(R.string.chat_banner_offline, host), style = Rk.type.text12_5, color = c.text2, modifier = Modifier.weight(1f).padding(vertical = 4.dp))
        RkLinkButton(str(R.string.chat_banner_try_now), onClick = onTryNow, enabled = !busy)
    }
}
internal class RowContext(val members: Map<String, Member>, val me: String?, val names: ChatNames, val dates: MailDates, val days: ChatDays, val now: Long,
    val room: Room, val workspace: String, val host: String, val retentionDays: Int, val events: List<Event>, val onOpenThread: ((String) -> Unit)?,
    val onOpenUrl: (String) -> Unit, val reasonText: (String?) -> String, val onLongPress: ((ChatTimeline.Message) -> Unit)? = null,
    val onPending: ((ChatTimeline.Message, PendingAction) -> Unit)? = null, val isBusy: (String) -> Boolean = { false },
    val hostName: String = host, // Who hosts the workspace as people know it: the operator's name, else the host name.
    val writable: Boolean = true, // False while the server asks for an update (426): unsent rows offer only Copy text and Discard.
)
@Composable private fun RoomLog(app: AppViewModel, ws: String, room: String, opening: RoomOpening, t: RoomTimeline, members: Map<String, Member>,
    blocked: Set<String>, me: String?, names: ChatNames, workspace: String, host: String, hostName: String, retentionDays: Int?, canRead: Boolean,
    writable: Boolean, onLongPress: (ChatTimeline.Message) -> Unit) {
    val workspaces = app.services.workspaces ?: return; val context = LocalContext.current
    val at = opening.at; val reached = opening.reached // [at]/[reached]: a notification's message; [readAt]: the New divider's read position.
    val readAt = opening.readPosition(t)
    val threadsSeen by app.threadsSeen.collectAsStateWithLifecycle(); val seenHere = threadsSeen.of(ws, room, opening.count) // issue #376
    val rows = remember(t, me, blocked, readAt, seenHere) {
        ChatTimeline.rows(t.events, t.pending, me, readAt, floor = t.room.floor, hasOlder = t.hasOlder, blocked = blocked, replies = t.replies, seen = seenHere)
    }
    val newThreads = remember(t, me, readAt, seenHere) { ChatTimeline.newReplies(t.events, me, readAt, seenHere) }
    val items = remember(rows) { rows.asReversed() } // Bottom up: the newest row is item 0.
    val count = opening.count; val keys = remember(items) { items.map { it.key } }
    val restored = remember(count) { app.roomVisits.position(count) }
    val listState = remember(count) { val (index, offset) = restored?.restoreIn(keys) ?: (0 to 0); LazyListState(index, offset) }
    val anchor = remember(count) { ScrollAnchor(restored).also { it.start(keys) } } // A saved row older than the cache waits for a load back to it.
    var anchorCheck by remember(count) { mutableIntStateOf(0) }; var placed by remember(count) { mutableStateOf(if (opening.readAt != null) count else null) }
    val positioned = placed == count; val scope = rememberCoroutineScope()
    var older by remember(ws, room) { mutableStateOf(Older.IDLE) }; val reports = remember(ws, room) { ReadReports() }
    var seen by rememberSaveable(count) { mutableLongStateOf(readAt) } // The newest message seen in this opening, for the Latest pill.
    var pinned by remember(listState) { mutableStateOf(listState.firstVisibleItemIndex == 0 && listState.firstVisibleItemScrollOffset < STICK_PX) }
    var viewport by remember(listState) { mutableStateOf(0) }
    val locale = LocalConfiguration.current.locales[0]; val dates = rememberMailDates()
    val today = str(R.string.common_dates_today); val yesterday = str(R.string.common_dates_yesterday)
    val days = remember(locale, today, yesterday) { ChatDays(locale, today, yesterday) }; val now = remember(rows) { System.currentTimeMillis() }
    val ctx = RowContext(members, me, names, dates, days, now, t.room, workspace, host, retentionDays ?: DEFAULT_RETENTION_DAYS, t.events,
        onOpenThread = { root -> app.openThread(root) }, onOpenUrl = app::openUrl, reasonText = { app.chatUi.reasonText(it, app.chatUi.context(ws)) },
        onLongPress = onLongPress, onPending = { row, action ->
            row.local?.let { local ->
                app.chatUi.pendingAction(ws, room, PendingRow(local, row.root, row.text.orEmpty(), row.mentions), action) { copyText(context, app, it) }
            }
        }, isBusy = app.chatUi::isBusy, hostName = hostName, writable = writable)
    fun loadOlder() {
        if (older == Older.LOADING) return
        older = Older.LOADING
        scope.launch { older = recoverUnlessCancelled({ Older.FAILED }) { workspaces.loadOlder(ws, room); Older.IDLE } }
    }
    Box(Modifier.fillMaxSize()) {
        LazyColumn(state = listState, reverseLayout = true, modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(top = 8.dp, bottom = 12.dp)) {
            items(items, key = { it.key }, contentType = { it::class }) { row -> TimelineRowView(row, ctx) }
            if (t.hasOlder && older != Older.IDLE) item(key = "older") { OlderRow(older == Older.FAILED, onRetry = ::loadOlder) }
        }
        val newIndex = items.indexOfFirst { it is ChatTimeline.New }
        val lastVisible by remember { derivedStateOf { listState.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0 } }
        val linePx = with(LocalDensity.current) { REPLY_LINE.roundToPx() } // issue #376: threads with new replies whose reply line is out of view.
        val linesShown by remember(linePx) {
            derivedStateOf {
                val info = listState.layoutInfo
                info.visibleItemsInfo.filter { ChatTimeline.replyLineShown(it.offset, it.size, info.viewportStartOffset, info.viewportEndOffset, linePx) }
                    .mapNotNullTo(HashSet()) { (it.key as? String)?.let(ChatTimeline::replyLineRoot) }
            }
        }
        val pillThreads = newThreads.filter { it.root !in linesShown }
        if (pillThreads.isNotEmpty()) {
            val replies = pillThreads.sumOf { it.count }
            val label = if (pillThreads.size == 1) plural(R.plurals.chat_log_thread_new, replies, replies)
            else plural(R.plurals.chat_log_threads_new, replies, replies, pillThreads.size)
            TimelinePill(label, RukooIcons.Reply, Modifier.align(Alignment.TopCenter).padding(top = 8.dp), tint = Rk.colors.accent) {
                pillThreads.first().let { app.openThreadAt(it.root, it.oldest) }
            }
        }
        if (newIndex > 0 && newIndex > lastVisible) {
            val unread = items.subList(0, newIndex).count { it is ChatTimeline.Message && it.pending == null && it.actor != me }
            TimelinePill(plural(R.plurals.chat_log_jump_unread, unread, unread), icon = RukooIcons.Up,
                modifier = Modifier.align(Alignment.TopCenter).padding(top = if (pillThreads.isNotEmpty()) 48.dp else 8.dp),
            ) { scope.launch { showDivider(listState, newIndex, viewport) } }
        }
        if (!pinned) {
            val fresh = ChatTimeline.newSince(rows, seen, me)
            TimelinePill(if (fresh > 0) plural(R.plurals.chat_log_latest_count, fresh, fresh) else str(R.string.chat_log_latest),
                icon = RukooIcons.Down, modifier = Modifier.align(Alignment.BottomCenter).padding(bottom = 8.dp)) {
                scope.launch { listState.animateScrollToItem(0); pinned = true }
            }
        }
    }
    LaunchedEffect(listState) { snapshotFlow { listState.layoutInfo.viewportSize.height }.collect { viewport = it } }
    LaunchedEffect(rows, viewport, listState, reached) { // Once per opening: the New divider, or a notification's message once loaded (§3.7).
        if (placed == count || viewport == 0 || rows.isEmpty()) return@LaunchedEffect
        if (at != null) {
            if (!reached || !ChatTimeline.holds(t.events, opening.oldest)) return@LaunchedEffect
            // A reply shows only in its thread (issue #376): the room goes to its first message.
            val target = ChatTimeline.openingTarget(items, ChatTimeline.openingSeq(t.events, at), opening.complete)
            if (target != null && target > 0) { showDivider(listState, target, viewport, animate = false); pinned = false }
        } else {
            val i = items.indexOfFirst { it is ChatTimeline.New }
            if (i > 0 && i > (listState.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0)) showDivider(listState, i, viewport, animate = false)
        }
        placed = count; app.roomVisits.placed(count, readAt, t.resets)
    }
    LaunchedEffect(t.resets, positioned) { // §3.18: after a sync reset, follow the new read position.
        if (positioned && opening.readAt != null && opening.resets != t.resets) app.roomVisits.placed(count, t.readAtOpen, t.resets)
    }
    LaunchedEffect(keys, t.loading, anchorCheck) {
        when (val step = anchor.onTimeline(keys, t.events, t.loading)) {
            // Reading waits for the row, also when a newer timeline cancels this scroll.
            is ScrollAnchor.Step.ScrollTo -> try { listState.scrollToItem(step.index, step.offset); pinned = false } finally { anchor.scrolled() }
            is ScrollAnchor.Step.Reach -> scope.launch {
                try { workspaces.open(ws, room, step.seq) } catch (e: CancellationException) { throw e } catch (_: Exception) {}
                // Holds every page the load brought; the timeline on screen may lag.
                val loaded = orNullUnlessCancelled { withTimeoutOrNull(ANCHOR_WAIT_MS) { workspaces.timeline(ws, room).first() } }
                anchor.reached(loaded?.events?.minOfOrNull { it.seq }); anchorCheck += 1
            }
            else -> Unit
        }
    }
    val currentItems by rememberUpdatedState(items); val currentKeys by rememberUpdatedState(keys) // The position, for the view model.
    LaunchedEffect(listState) {
        snapshotFlow {
            val index = listState.firstVisibleItemIndex
            val key = listState.layoutInfo.visibleItemsInfo.firstOrNull { it.index == index }?.key as? String
            TimelineScroll(count, key, index, listState.firstVisibleItemScrollOffset, TimelineScroll.seqNear(currentItems, index))
        }.distinctUntilChanged().collect { now ->
            val waited = anchor.waiting != null
            if (anchor.onScrolled(now, currentKeys, listState.isScrollInProgress)) app.roomVisits.remember(now) else if (!waited) anchorCheck += 1
        }
    }
    LaunchedEffect(listState) {
        snapshotFlow { Triple(listState.firstVisibleItemIndex, listState.firstVisibleItemScrollOffset, listState.isScrollInProgress) }
            .collect { (index, offset, scrolling) -> if (scrolling) {
                pinned = index == 0 && offset < STICK_PX
                if (anchor.waiting != null) { anchor.cancel(); anchorCheck += 1 }
            } }
    }
    val bottom = items.firstOrNull(); var lastBottom by remember(ws, room) { mutableStateOf(bottom?.key) } // Follow it while pinned, or your own.
    LaunchedEffect(bottom?.key) {
        if (bottom?.key == lastBottom) return@LaunchedEffect
        lastBottom = bottom?.key; val own = bottom is ChatTimeline.Message && bottom.pending != null
        if (pinned || own) { listState.scrollToItem(0); pinned = true }
    }
    LaunchedEffect(listState, t.hasOlder, items.size, older) { // Older messages load within 10 rows of the top (android.md "Conversation").
        if (!t.hasOlder) return@LaunchedEffect
        snapshotFlow { (listState.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: 0) >= listState.layoutInfo.totalItemsCount - OLDER_AHEAD }
            .distinctUntilChanged().collect { near -> if (near && older == Older.IDLE) loadOlder() }
    }
    LaunchedEffect(t.room.read) { if (reports.follow(t.room.read)) seen = t.room.read } // A read position that moved back (restore): start over from it.
    val newestEvent by rememberUpdatedState(t.events.maxOfOrNull { it.seq }); val holding = anchor.holding
    val currentRead by rememberUpdatedState(t.room.read)
    LaunchedEffect(listState, rows, canRead, positioned, holding) { // Reading (§3.9): the newest fully visible message, also over its replies.
        if (!canRead || !positioned || holding) return@LaunchedEffect
        snapshotFlow {
            val info = listState.layoutInfo
            info.visibleItemsInfo.filter { it.offset >= info.viewportStartOffset && it.offset + it.size <= info.viewportEndOffset }
                .mapNotNull { it.key as? String } to newestEvent
        }.collectLatest { (keys, newest) ->
            val seq = ChatTimeline.readableSeq(rows, keys, newest) ?: return@collectLatest
            seen = RoomReading.seen(seen, seq, anchor); delay(READ_REPORT_DELAY_MS)
            RoomReading.report(seq, currentRead, anchor, reports)?.let { workspaces.markRead(ws, room, it) }
        }
    }
}
private suspend fun showDivider(state: LazyListState, index: Int, viewport: Int, animate: Boolean = true) {
    state.scrollToItem(index); val back = -(viewport * 0.66f)
    if (animate) state.animateScrollBy(back) else state.scrollBy(back)
}
private const val STICK_PX = 80 // How far from the bottom, in pixels, the timeline still counts as at the bottom.
private const val OLDER_AHEAD = 10
private const val READ_REPORT_DELAY_MS = 1_000L // §3.19 READ_REPORT_DELAY.
private const val ANCHOR_WAIT_MS = 5_000L // How long a saved position's load waits for the timeline it loaded, as an opening at a seq does.
internal const val SENDING_QUIET_MS = 1_000L // A quick send shows nothing, so it doesn't flicker (desktop-ui 5.3).
internal const val DEFAULT_RETENTION_DAYS = 90 // The server's default retention, while the workspace's own isn't known yet.
sealed interface ComposerSlot { // What sits where the composer goes: the composer, or a bar saying why nothing can be sent.
    data object Composer : ComposerSlot
    data class NotJoined(val channel: Channel) : ComposerSlot // A channel the person isn't in yet, opened before joining.
    data object Archived : ComposerSlot
    data class Closed(val reason: String?) : ComposerSlot // A closed DM, with its reason (`left`, `ineligible` or `closed`).
    data object Paused : ComposerSlot // The workspace stopped syncing (quarantine); its banner has Start over.
    data object Upgrade : ComposerSlot // The server needs a newer Rukoo (426, §3.6): the history stays readable, nothing can be written.
    data object RootRemoved : ComposerSlot // A thread whose first message was removed.
}
enum class ClosedText { YOU_BLOCKED, LEFT, INELIGIBLE, CLOSED }
data class ClosedBar(val text: ClosedText, val blocked: String?, val startNew: Boolean)
object ComposerSlots {
    fun of(room: Room?, notJoined: Channel? = null, paused: Boolean = false, rootRemoved: Boolean = false, upgrade: Boolean = false): ComposerSlot = when {
        upgrade -> ComposerSlot.Upgrade; paused -> ComposerSlot.Paused
        room == null && notJoined != null -> ComposerSlot.NotJoined(notJoined); room == null -> ComposerSlot.Composer
        room.kind == RoomKind.CHANNEL && room.archived -> ComposerSlot.Archived
        room.kind == RoomKind.DM && (room.closedReason != null || room.archived) -> ComposerSlot.Closed(room.closedReason)
        rootRemoved -> ComposerSlot.RootRemoved; else -> ComposerSlot.Composer
    }
    fun closedBar(room: Room, me: String?, members: Map<String, Member>, blocked: Set<String>, full: Boolean,
        compare: Comparator<String> = compareBy { it.lowercase() }): ClosedBar {
        val others = room.participants.orEmpty().distinct().filter { it != me }
        val mine = others.filter { it in blocked }.sortedWith { a, b -> compare.compare(members[a]?.name.orEmpty(), members[b]?.name.orEmpty()) }.firstOrNull()
        val text = if (mine != null) ClosedText.YOU_BLOCKED
        else when (room.closedReason) { "left" -> ClosedText.LEFT; "ineligible" -> ClosedText.INELIGIBLE; else -> ClosedText.CLOSED }
        val startNew = full && others.isNotEmpty() &&
            others.all { id -> members[id].let { m -> m != null && m.state == "active" && ChatListModel.isFullMember(m.role) && id !in blocked } }
        return ClosedBar(text, mine, startNew)
    }
    fun recentAuthors(events: List<Event>, me: String?, messages: Int = RECENT_MESSAGES): List<String> =
        events.asSequence().filter { it.isMessage }.toList().takeLast(messages).asReversed().map { it.actor }.filter { it != me }.distinct()
    private const val RECENT_MESSAGES = 50 // How many of the latest loaded messages count for that order (desktop chat-view.js RECENT_MESSAGES).
}
private class MentionStyling(private val spans: List<MentionSpan>, private val style: SpanStyle) : VisualTransformation {
    override fun filter(text: AnnotatedString) = TransformedText(if (spans.isEmpty()) text
        else buildAnnotatedString { append(text); for (s in spans) if (s.end <= text.length) addStyle(style, s.start, s.end) }, OffsetMapping.Identity)
    override fun equals(other: Any?) = other is MentionStyling && other.spans == spans && other.style == style
    override fun hashCode() = spans.hashCode() * 31 + style.hashCode()
}
@Composable fun ChatComposer(app: AppViewModel, ws: String, room: Room, root: String?, draft: Draft?, members: Map<String, Member>, me: String?,
    recent: List<String>, placeholder: String, pane: ChatPane, modifier: Modifier = Modifier) {
    val c = Rk.colors; val ui = app.chatUi
    val state = remember(ws, room.id, root) { ui.composer(ws, room.id, root) { MentionEditing.fromDraft(draft) } }
    val current = state.value; val sending = ui.isBusy(ui.sendKey(ws, room.id, root))
    var focused by remember { mutableStateOf(false) }
    var dismissed by remember(ws, room.id, root) { mutableStateOf<Int?>(null) }; val selection = current.field.selection // mentions.js `dismissed`
    val token = if (focused && selection.collapsed) MentionEditing.token(current.text, selection.start, current.spans) else null
    LaunchedEffect(token == null) { if (token == null) dismissed = null }
    val picking = token?.takeIf { it.start != dismissed }; val open = picking != null
    val ids by produceState<List<String>?>(null, ws, room.id, MentionRoster.of(room), room.participants, open) {
        value = ui.mentionMembers(ws, room, fresh = open) }
    val people = remember(ids, members, recent) { (ids ?: recent).distinct().mapNotNull { members[it] } } // Offline, the people who wrote here stand in.
    val query = picking?.query
    val matches = remember(query, people, recent, me) { if (query == null) emptyList() else MentionMatch.rank(query, people, me, recent) }
    var active by remember(picking) { mutableIntStateOf(0) }; val wire = remember(current.text, current.spans) { MentionEditing.wire(current) }
    fun change(next: ComposerValue) { // Always from the state as it is now: two edits can come in before the next composition.
        val now = state.value
        if (next.text != now.text || next.spans != now.spans) ui.composerChanged(ws, room.id, root, next) else state.value = next
    }
    fun pick(member: Member) {
        val now = state.value; val selection = now.field.selection
        val t = (if (selection.collapsed) MentionEditing.token(now.text, selection.start, now.spans) else null) ?: return
        change(MentionEditing.insert(now, t, member))
    }
    var askKey by remember(ws, room.id, root) { mutableStateOf(false) } // desktop chat-input.js askAboutKey
    fun send(keyChecked: Boolean = false) {
        if (sending || !MentionEditing.wire(state.value).canSend) return
        if (!keyChecked && AgentKeys.has(state.value.text)) { askKey = true; return }
        dismissed = null; ui.send(ws, room.id, root)
    }
    if (askKey) {
        ConfirmDialog(title = str(R.string.chat_input_key_title), text = str(R.string.chat_input_key_in_text) + "\n\n" + str(R.string.chat_input_key_body),
            confirmLabel = str(R.string.chat_input_key_remove), onConfirm = {
                askKey = false; change(AgentKeys.removed(state.value))
                send(keyChecked = true)
            }, onDismiss = { askKey = false }, extraLabel = str(R.string.chat_input_key_send_anyway), onExtra = { askKey = false; send(keyChecked = true) })
    }
    if (picking != null) BackHandler { dismissed = picking.start }
    Column(modifier.fillMaxWidth().padding(start = 12.dp, end = 12.dp, top = 4.dp, bottom = 12.dp)) {
        if (open) { MentionPicker(matches, active, members, me, onPick = ::pick); Spacer(Modifier.size(6.dp)) }
        val left = wire.bytesLeft
        if (wire.tooLong || wire.tooManyMentions) Text(str(if (wire.tooLong) R.string.chat_input_too_long else R.string.chat_input_too_many_mentions),
            style = Rk.type.text12, color = c.danger, modifier = Modifier.padding(start = 4.dp, bottom = 6.dp))
        else if (left != null) Text(plural(R.plurals.chat_input_bytes_left, left, left), style = Rk.type.text12.tabular, color = c.text3,
            modifier = Modifier.padding(start = 4.dp, bottom = 6.dp))
        val shape = RoundedCornerShape(14.dp)
        Row(Modifier.fillMaxWidth().background(c.surface, shape).border(1.dp, if (focused) c.lineStrong else c.line, shape)
            .padding(start = 12.dp, end = 4.dp, top = 4.dp, bottom = 4.dp), verticalAlignment = Alignment.Bottom) {
            val chip = SpanStyle(color = c.link, background = c.accentSoft, fontWeight = FontWeight(500))
            val transformation = remember(current.spans, chip) { MentionStyling(current.spans, chip) }
            BasicTextField(value = current.field, onValueChange = { change(MentionEditing.edited(state.value, it)) }, readOnly = sending,
                textStyle = Rk.type.text13_5.lineHeight(1.5f).copy(color = c.text), cursorBrush = SolidColor(c.text), visualTransformation = transformation,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences), minLines = 1, maxLines = 6,
                modifier = Modifier.weight(1f).heightIn(min = 40.dp).padding(vertical = 9.dp).onFocusChanged {
                    focused = it.isFocused
                    app.chatComposerFocused = if (it.isFocused) pane else app.chatComposerFocused.takeIf { p -> p != pane }
                }.onPreviewKeyEvent { e ->
                    if (e.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                    val listed = open && matches.isNotEmpty()
                    fun pickActive() = pick(matches[active.coerceIn(0, matches.lastIndex)])
                    when (e.key) {
                        Key.Enter, Key.NumPadEnter -> if (e.isShiftPressed) false else { if (listed) pickActive() else send(); true }
                        Key.Tab -> if (listed) { pickActive(); true } else false
                        Key.DirectionDown -> if (listed) { active = (active + 1) % matches.size; true } else false
                        Key.DirectionUp -> if (listed) { active = (active - 1 + matches.size) % matches.size; true } else false
                        Key.Escape -> if (picking != null) { dismissed = picking.start; true } else false
                        else -> false
                    }
                }.semantics { contentDescription = placeholder }, decorationBox = { inner ->
                    Box { if (current.text.isEmpty()) EllipsizedText(placeholder, Rk.type.text13_5, c.text3); inner() }
                })
            SendButton(enabled = wire.canSend && !sending, onClick = { send() })
        }
    }
}
@Composable private fun SendButton(enabled: Boolean, onClick: () -> Unit) {
    val c = Rk.colors; val source = remember { MutableInteractionSource() }
    val label = str(R.string.chat_input_send)
    Box(Modifier.minimumInteractiveComponentSize(), contentAlignment = Alignment.Center) {
        Box(Modifier.pressScale(source, 0.94f).size(36.dp).background(if (enabled) c.primary else c.chip, CircleShape)
            .rkClickable(CircleShape, enabled = enabled, interactionSource = source, onClick = onClick).semantics { contentDescription = label },
            contentAlignment = Alignment.Center) { RkIcon(PanelIcons.named("send", 2.4f), null, size = 17.dp, tint = if (enabled) c.onPrimary else c.text3) }
    }
}
@Composable private fun MentionPicker(matches: List<Member>, active: Int, members: Map<String, Member>, me: String?, onPick: (Member) -> Unit) {
    val c = Rk.colors; val label = str(R.string.chat_mentions_label)
    Column(Modifier.popIn().fillMaxWidth().rkSurface(Rk.elevation.raised, Rk.shapes.card, c.raised).padding(4.dp).semantics { contentDescription = label }) {
        if (matches.isEmpty()) {
            Text(str(R.string.chat_mentions_none), style = Rk.type.text12_5, color = c.text3,
                modifier = Modifier.fillMaxWidth().heightIn(min = 48.dp).padding(horizontal = 10.dp, vertical = 13.dp))
            return@Column
        }
        matches.forEachIndexed { i, m ->
            CenteredRow(Modifier.fillMaxWidth().heightIn(min = 48.dp).background(if (i == active) c.hover else c.raised, Rk.shapes.chip)
                .rkClickable(Rk.shapes.chip, onClick = { onPick(m) }).padding(horizontal = 8.dp), gap = 10.dp) {
                Avatar(m.name, m.id, size = 24.dp, agent = m.isAgent)
                Column(Modifier.weight(1f, fill = false)) {
                    CenteredRow(gap = 10.dp) {
                        EllipsizedText(m.name, Rk.type.text13.medium, c.text, Modifier.weight(1f, fill = false))
                        // desktop-ui 2: same names show the ID's end.
                        if (members.values.count { it.state == "active" && it.name.trim().equals(m.name.trim(), ignoreCase = true) } > 1) {
                            Text(m.id.takeLast(4), style = Rk.type.text12, color = c.text3, maxLines = 1)
                        }
                        val tag = if (m.isAgent) str(R.string.chat_roles_agent) else if (m.role == "guest") str(R.string.chat_roles_guest) else null
                        if (tag != null) Text(tag, style = Rk.type.text11.medium, color = c.text2,
                            modifier = Modifier.background(c.chip, Rk.shapes.chip).padding(horizontal = 6.dp, vertical = 1.dp))
                    }
                    if (m.isAgent && !AgentRules.answers(m.agent, me)) agentAnswersText(m.agent, members)?.let { EllipsizedText(it, Rk.type.text12, c.text3) }
                }
            }
        }
    }
}
@Composable internal fun ComposerBar(app: AppViewModel, ws: String, slot: ComposerSlot, room: Room?, me: String?, workspace: String, inThread: Boolean) {
    val c = Rk.colors; val ui = app.chatUi
    val chatView by app.chatView.collectAsStateWithLifecycle(); val chatNow by app.chatState.collectAsStateWithLifecycle()
    val view = chatView?.takeIf { it.ws.id == ws }; val members = remember(view) { view?.members.orEmpty().associateBy { it.id } }
    val names = rememberChatNames()
    val closed = if (slot is ComposerSlot.Closed && room != null) {
        val blocked = remember(view) { view?.blocks.orEmpty().mapTo(HashSet()) { it.member } }
        val collator = remember { java.text.Collator.getInstance().apply { strength = java.text.Collator.PRIMARY } }
        ComposerSlots.closedBar(room, me, members, blocked, full = ChatListModel.isFullMember(view?.me?.role), compare = { a, b -> collator.compare(a, b) })
    } else null
    val text = when (slot) {
        is ComposerSlot.NotJoined -> str(R.string.chat_input_not_joined, slot.channel.name)
        ComposerSlot.Archived -> str(R.string.chat_input_archived, room?.name.orEmpty())
        is ComposerSlot.Closed -> when (closed?.text ?: ClosedText.CLOSED) {
            ClosedText.YOU_BLOCKED -> str(R.string.chat_input_closed_you_blocked, names.display(members[closed?.blocked]))
            ClosedText.LEFT -> str(R.string.chat_input_closed_left); ClosedText.INELIGIBLE -> str(R.string.chat_input_closed_ineligible)
            ClosedText.CLOSED -> str(R.string.chat_input_closed_blocked)
        }
        ComposerSlot.Paused -> str(R.string.chat_input_paused, workspace); ComposerSlot.Upgrade -> str(R.string.chat_errors_upgrade, chatNow.host)
        ComposerSlot.RootRemoved -> str(R.string.chat_thread_root_removed); ComposerSlot.Composer -> return
    }
    Column(Modifier.fillMaxWidth()) {
        Hairline()
        SpacedColumn(8.dp, Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp)) {
            Text(text, style = Rk.type.text12_5.lineHeight(1.4f), color = c.text2)
            when {
                slot is ComposerSlot.NotJoined -> RkButton(str(R.string.chat_input_join, slot.channel.name), { ui.join(ws, slot.channel.id) },
                    kind = RkButtonKind.PRIMARY, size = RkButtonSize.SMALL, enabled = !ui.isBusy(ui.joinKey(slot.channel.id)))
                slot is ComposerSlot.Closed && room != null && closed != null && !inThread -> {
                    val others = room.participants.orEmpty().distinct().filter { it != me }
                    CenteredRow(gap = 8.dp) {
                        val blocked = closed.blocked
                        if (blocked != null) {
                            RkButton(str(R.string.chat_block_unblock), { ui.unblockMember(ws, blocked, names.display(members[blocked])) },
                                kind = RkButtonKind.SECONDARY, size = RkButtonSize.SMALL, enabled = !ui.isBusy("block:$blocked"))
                        } else if (closed.startNew) {
                            val key = "startDm:${room.id}"
                            RkButton(str(R.string.chat_input_new_conversation), { ui.launch(key, ui.context(ws)) { app.openRoom(startDm(ws, others)) } },
                                kind = RkButtonKind.SECONDARY, size = RkButtonSize.SMALL, enabled = !ui.isBusy(key))
                        }
                        val key = "leaveDm:${room.id}"
                        RkButton(str(R.string.chat_input_remove_from_list), {
                            ui.launch(key, ui.context(ws)) { if (ui.confirmRemoveDm()) { ui.expectGone(room.id); leaveDm(ws, room.id) } }
                        }, kind = RkButtonKind.QUIET, size = RkButtonSize.SMALL, enabled = !ui.isBusy(key))
                    }
                }
            }
        }
    }
}
