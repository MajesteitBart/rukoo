package nl.bvdm.rukoo.agents

import java.io.File
import java.io.IOException
import java.time.ZoneId
import kotlinx.coroutines.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.sync.*
import kotlinx.serialization.KSerializer
import kotlinx.serialization.encoding.*
import kotlinx.serialization.json.*
import nl.bvdm.rukoo.agents.model.*
import nl.bvdm.rukoo.core.*
import nl.bvdm.rukoo.core.Clock
import nl.bvdm.rukoo.mail.MailEngine
import nl.bvdm.rukoo.mail.model.*
import nl.bvdm.rukoo.mail.model.Address
import nl.bvdm.rukoo.ui.ScreenState
import nl.bvdm.rukoo.agents.Hub.Companion.cleanEfforts
import nl.bvdm.rukoo.agents.Hub.Companion.toError

/** The phone's agent hub, a port of desktop's src/main/agents/hub.js (spec 1, spec 3 §3). [mcpUrl]: the phone's MCP endpoint, for computer turns. */
class Hub(private val scope: CoroutineScope, private val mail: MailEngine, private val screen: ScreenState, private val settings: AgentSettingsStore,
    private val factory: AdapterFactory, dataDir: File, private val rukooSkills: RukooSkills = RukooSkills(null, null),
    private val alerts: AgentAlerts = AgentAlerts.None, private val strings: HubStrings = HubStrings.English,
    private val mcpUrl: () -> String? = { null }, unsubscribe: UnsubscribeOpener = UnsubscribeOpener.None, private val clock: Clock = Clock.System,
    private val includeFake: Boolean = false, private val zone: () -> ZoneId = { ZoneId.systemDefault() },
    private val dispatcher: CoroutineDispatcher = Dispatchers.Default, private val io: CoroutineDispatcher = Dispatchers.IO,
) : AgentHub {
    private val file = File(dataDir, ConversationStore.FILE_NAME); private val mailLookup = ConversationMail(mail)
    private val mailActions = MailActions(mail, unsubscribe); private val files = ChatFiles(File(dataDir, CHAT_FILES_DIR), clock)
    private val lock = Any()
    private var depth = 0; private var dirty = false
    private val convs = LinkedHashMap<String, Conversation>()
    private val turns = HashMap<String, Turn>(); private val approvals = LinkedHashMap<String, Waiter>()
    private val followUps = HashMap<String, ArrayDeque<FollowUp>>()
    private val threads = HashMap<String, String>(); private val mailChains = HashMap<String, Job>()
    private var watching: String? = null; private var deltaJob: Job? = null
    private var saveJob: Job? = null; private val saveMutex = Mutex()
    @Volatile private var keepFile = false // conversations.json exists but couldn't be read or kept aside: it must not be written over.
    private val loaded = CompletableDeferred<Unit>()
    private val directory = AgentDirectory(settings, strings, includeFake, scope, dispatcher, clock, lock, ::adapterFor)
    // Unchanged chats reuse their rows (streaming publishes every 50 ms). Declared before init, whose background load publishes.
    private val rowCache = HashMap<String, Pair<Conversation, ConversationRow>>()
    private val _store = MutableStateFlow<Map<String, Conversation>>(emptyMap())
    private val _rows = MutableStateFlow<List<ConversationRow>>(emptyList())
    private val _events = MutableSharedFlow<HubEvent>(extraBufferCapacity = 64)
    override val agents: StateFlow<List<AgentDescriptor>> = directory.agents
    override val conversations: StateFlow<List<ConversationRow>> = _rows.asStateFlow(); override val events: SharedFlow<HubEvent> = _events
    private class Waiter(val cid: String, val choice: CompletableDeferred<String>, val key: String?, val turnId: String?)
    private class FollowUp(val text: String, val display: String)
    private inner class Turn(val id: String, val cid: String, val userItem: String, val model: String?, val effort: String?,
        var emails: List<AttachedEmail>, val files: List<ChatFile>) {
        var attached: List<AttachedFile> = emptyList(); val items = HashSet<String>()
        val transcript = TurnTranscript(add = { item -> addItemLocked(cid, item).also { items += it.id } }, find = { itemLocked(cid, it) },
            update = { updateItemLocked(cid, it) }, schedule = ::queueDeltaLocked)
        @Volatile var closed = false; @Volatile var aborted = false
        @Volatile var reached = false; var adapterStarted = false
        var adapterJob: Job? = null; val outcome = CompletableDeferred<TurnResult>()
        var stopTimer: Job? = null; var approvalDisplay: String? = null
        var notes: List<String> = emptyList(); var newer: List<NewerEmail> = emptyList()
        var givenBack = false; @Volatile var startedOver = false
        fun abort() { aborted = true; adapterJob?.cancel() }
    }
    init {
        scope.launch(io) {
            try { load() } finally { loaded.complete(Unit) } // A store that failed to load must not leave the chat waiting forever.
            directory.refreshStatus()
        }
        scope.launch(dispatcher) { settings.settings.drop(1).distinctUntilChanged().collect { directory.configChanged() } }
        scope.launch(dispatcher) {
            var first = true
            screen.state.map { it.foreground }.distinctUntilChanged().collectLatest { foreground ->
                val wasFirst = first; first = false
                if (foreground) {
                    onForeground()
                    if (!wasFirst) directory.refreshStatus() // Back on screen, and every few minutes while it stays, the picker's dots are fresh.
                    while (true) { delay(STATUS_EVERY_MS); directory.refreshStatus() }
                } else if (!wasFirst) flushSave() // Android may end the process any time after this.
            }
        }
    }
    override suspend fun ready() = loaded.await()
    private inline fun <T> locked(block: () -> T): T = synchronized(lock) {
        depth++
        try { block() } finally { depth--; if (depth == 0 && dirty) { dirty = false; publishLocked() } }
    }
    private fun materializeLocked(turn: Turn) {
        val c = convs[turn.cid] ?: return; convs[c.id] = c.copy(items = turn.transcript.snapshot(c.items) ?: return, updatedAt = clock.now())
    }
    private fun publishLocked() {
        for (t in turns.values) materializeLocked(t)
        val snapshot = HashMap(convs)
        _store.value = snapshot; rowCache.keys.retainAll(snapshot.keys)
        _rows.value = snapshot.values.map { c ->
            rowCache[c.id]?.takeIf { it.first === c }?.second ?: row(c, lastMessageAt(c)).also { rowCache[c.id] = c to it }
        }.sortedByDescending { it.lastAt }
    }
    private fun adapterFor(agent: String): AgentAdapter? =
        try { factory.create(agent) } catch (e: Exception) { AppLog.w(TAG, "no adapter for an agent", e); null }
    private fun alert(block: AgentAlerts.() -> Unit) {
        scope.launch(dispatcher) { try { alerts.block() } catch (e: Exception) { AppLog.w(TAG, "an agent notification failed", e) } }
    }
    private fun List<Item>.replaced(id: String, transform: (Item) -> Item): List<Item> =
        indexOfFirst { it.id == id }.let { i -> if (i < 0) this else toMutableList().also { it[i] = transform(it[i]) } }
    private fun touchLocked(cid: String) {
        val c = convs[cid] ?: return; convs[cid] = c.copy(updatedAt = clock.now())
        dirty = true; scheduleSaveLocked()
    }
    private fun editLocked(cid: String, touch: Boolean = true, transform: (Conversation) -> Conversation) {
        convs[cid] = transform(convs[cid] ?: return); dirty = true
        if (touch) touchLocked(cid) else scheduleSaveLocked()
    }
    private fun clipItem(item: Item): Item = when (item) {
        is Item.User -> item.copy(text = item.text.take(MAX_TEXT)); is Item.Assistant -> item.copy(text = item.text.take(MAX_TEXT))
        is Item.Thinking -> item.copy(text = item.text.take(MAX_TEXT)); is Item.Tool -> item.copy(detail = item.detail.take(MAX_TEXT))
        is Item.Approval -> item.copy(detail = item.detail.take(MAX_TEXT))
        is Item.Notice -> item.copy(text = item.text.take(MAX_TEXT), detail = item.detail?.take(MAX_TEXT))
        is Item.Draft -> item.copy(summary = item.summary.take(MAX_TEXT)); else -> item
    }
    private fun addItemLocked(cid: String, raw: Item): Item {
        val c = convs[cid] ?: throw AgentException(ErrorCodes.INVALID, "unknown conversation"); val item = clipItem(raw)
        val items = c.items.toMutableList().apply { add(item) }
        // Past 400 the oldest go; a waiting approval stays, unless nothing else is left: then the oldest one expires and goes.
        while (items.size > MAX_ITEMS) {
            var i = items.indexOfFirst { it.id != item.id && !(it is Item.Approval && it.status == ApprovalStatus.PENDING) }
            if (i < 0) { i = 0; approvals.remove(items[0].id)?.choice?.complete(CANCEL) }
            items.removeAt(i)
        }
        convs[cid] = c.copy(items = items); touchLocked(cid)
        return item
    }
    private fun updateItemLocked(cid: String, item: Item) = editLocked(cid) { chat -> chat.copy(items = chat.items.replaced(item.id) { item }) }
    private fun itemLocked(cid: String, id: String): Item? = convs[cid]?.items?.firstOrNull { it.id == id }
    private fun setStatusLocked(cid: String, status: ConversationStatus) = editLocked(cid) { it.copy(status = status) }
    private fun markUnreadLocked(cid: String, unread: Unread) {
        if ((convs[cid] ?: return).unread != unread) editLocked(cid, touch = false) { it.copy(unread = unread) }
    }
    private fun mustGetLocked(id: String): Conversation = convs[id] ?: throw AgentException(ErrorCodes.INVALID, "unknown conversation")
    private fun onScreen(cid: String) = watching == cid && screen.current.foreground
    private fun errorNotice(err: AgentErrorInfo, at: Long) = Item.Notice(Ids.itemId(), at, ErrorCodes.TEXT.getValue(err.code), err.detail, Tone.ERROR, err.code)
    private fun jsonIds(ids: List<String>) = JsonArray(ids.map { JsonPrimitive(it) }).toString()
    private fun load() {
        val text = try { if (!file.exists()) null else file.readText(Charsets.UTF_8) } catch (e: IOException) {
            // There but unreadable: saving now would write over what may still be recovered.
            AppLog.w(TAG, "could not read conversations; nothing is saved until the next start", e)
            keepFile = true; null
        }
        val decoded = text?.let(ConversationStore::decode) ?: ConversationStore.Decoded(emptyList())
        if (text != null && (decoded.unreadable || decoded.partial) && !keepAside(move = decoded.unreadable)) keepFile = true
        locked {
            for (c in decoded.conversations) { convs[c.id] = c; c.provider["threadId"]?.let { threads[it] = c.id } }
            dirty = true
        }
        // Files of chats that are gone; not while a store read only in part is kept aside, as its chats may come back.
        val whole = !keepFile && (text == null || (!decoded.unreadable && !decoded.partial))
        try { if (whole) files.prune(decoded.conversations.map { it.id }); files.trim() }
        catch (e: Exception) { AppLog.w(TAG, "cleaning up chat files failed", e) }
    }
    private fun keepAside(move: Boolean): Boolean {
        val bad = File(file.parentFile, "${file.name}.bad-${clock.now()}")
        return try {
            if (!move) file.copyTo(bad, overwrite = true) else if (!file.renameTo(bad)) { file.copyTo(bad, overwrite = true); file.delete() }
            true
        } catch (e: IOException) {
            AppLog.w(TAG, "could not keep the conversations file aside; nothing is saved until the next start", e)
            false
        }
    }
    private fun scheduleSaveLocked() {
        if (saveJob?.isActive == true) return; val wait = if (turns.isEmpty()) SAVE_MS else SAVE_RUNNING_MS
        saveJob = scope.launch(io) {
            delay(wait)
            locked { saveJob = null } // From here a change schedules the next save, as desktop's timer does once it fired.
            save()
        }
    }
    private suspend fun save() = saveMutex.withLock {
        if (keepFile) return@withLock
        val snapshot = locked { for (t in turns.values) materializeLocked(t); convs.values.toList() }
        try { withContext(io) { JsonFiles.write(file, ConversationsFileWriter, snapshot) } }
        catch (e: IOException) { AppLog.w(TAG, "saving conversations failed", e) }
    }
    fun flushSave() {
        locked { saveJob?.cancel(); saveJob = null }
        scope.launch(io) { save() }
    }
    override fun conversation(id: String): Flow<Conversation?> = _store.map { it[id] }.distinctUntilChanged()
    override fun get(id: String): Conversation? = locked {
        turns[id]?.let { if (it.transcript.dirty) dirty = true; materializeLocked(it) }
        convs[id]
    }
    override fun watch(conversationId: String?) = alertSeen(locked {
        val c = conversationId?.let { convs[it] }; watching = c?.id
        if (c != null && c.unread != Unread.NONE && screen.current.foreground) markUnreadLocked(c.id, Unread.NONE)
        c?.id
    })
    private fun onForeground() = alertSeen(locked { watching?.also { id -> if (convs[id]?.unread != Unread.NONE) markUnreadLocked(id, Unread.NONE) } })
    private fun alertSeen(id: String?) { if (id != null) alert { seen(id) } }
    override suspend fun create(agent: String, message: MessageRef?, model: String?, effort: String?): Conversation {
        loaded.await(); val id = if (AgentIds.isKnown(agent)) agent else settings.current().defaultAgent
        if (!agentEnabled(id)) throw AgentException(ErrorCodes.DISABLED, "$id is turned off")
        val ref = mailLookup.messageRef(message)
        return locked {
            val chosen = applyChoice(Conversation(id = "", agent = id), Change(model), Change(effort)) // First, so a refused choice leaves no chat.
            createLocked(id, ref, Origin.PANEL, "").copy(model = chosen.model, effort = chosen.effort).also { convs[it.id] = it }
        }
    }
    private fun createLocked(agent: String, ref: MessageRef?, origin: Origin, title: String): Conversation {
        val now = clock.now()
        val c = Conversation(id = Ids.conversationId(clock), agent = agent, title = (ref?.subject?.takeIf { it.isNotEmpty() } ?: title).take(80),
            message = ref, origin = origin, createdAt = now, updatedAt = now)
        convs[c.id] = c
        // At most 150 panel chats and 20 external ones, each counted on its own, so an outside agent never pushes out the user's chats.
        val external = origin == Origin.EXTERNAL; val same = convs.values.filter { (it.origin == Origin.EXTERNAL) == external }
        val idle = same.filter { it.id != c.id && !turns.containsKey(it.id) }.sortedBy { it.updatedAt }.toMutableList(); var n = same.size
        while (n > (if (external) MAX_EXTERNAL else MAX_CONVERSATIONS) && idle.isNotEmpty()) { dropLocked(idle.removeAt(0)); n-- }
        dirty = true; scheduleSaveLocked()
        return c
    }
    override suspend fun remove(conversationId: String) {
        loaded.await()
        locked { dropLocked(convs[conversationId] ?: return@locked); scheduleSaveLocked() }
    }
    private fun dropLocked(c: Conversation) {
        turns[c.id]?.let { it.abort(); finishTurnLocked(it, TurnResult.STOPPED) }
        for ((itemId, w) in approvals.entries.toList()) if (w.cid == c.id) { approvals.remove(itemId); w.choice.complete(CANCEL) }
        followUps.remove(c.id); threads.entries.removeAll { it.value == c.id }
        convs.remove(c.id); mailChains.remove(c.id)
        if (watching == c.id) watching = null; dirty = true
        scope.launch(io) { try { files.remove(c.id) } catch (e: Exception) { AppLog.w(TAG, "removing a chat's files failed", e) } }
        scope.launch(dispatcher) {
            recoverUnlessCancelled({ e -> AppLog.w(TAG, "forgetting a chat failed", e) }) { adapterFor(c.agent)?.forget(c.id) }
            alert { seen(c.id) }
        }
    }
    override suspend fun setChoice(conversationId: String, model: Change<String?>?, effort: Change<String?>?): Conversation = locked {
        val c = mustGetLocked(conversationId)
        convs[c.id] = applyChoice(c, model, effort); touchLocked(c.id)
        convs.getValue(c.id)
    }
    private fun applyChoice(c: Conversation, model: Change<String?>?, effort: Change<String?>?): Conversation {
        val m = if (model != null) cleanModel(model.value, strict = true) else c.model
        var e = if (effort != null) effort.value?.takeIf { it.isNotEmpty() } else c.effort
        if (e != null && e !in ModelOptions.EFFORTS)
            throw AgentException(ErrorCodes.INVALID, "effort must be one of ${ModelOptions.EFFORTS.joinToString(", ")}")
        val offered = if (e != null) directory.effortsFor(c.agent, m) else null; if (offered != null && e !in offered) e = null
        return c.copy(model = m, effort = e)
    }
    private fun turnEffort(c: Conversation): String? {
        val offered = if (c.effort != null) directory.effortsFor(c.agent, c.model) else null
        return if (offered != null && c.effort !in offered) null else c.effort
    }
    override suspend fun findFor(ref: MessageRef): Conversation? {
        loaded.await()
        return locked {
            val want = mailLookup.headerId(ref.messageId); val id = ref.id
            val account = ref.accountId ?: mailLookup.accountOf(id) // The same email in two accounts has chats per copy.
            fun about(mId: String, mMessageId: String?, mAccount: String?): Boolean {
                val own = mAccount ?: mailLookup.accountOf(mId)
                return if (want.isEmpty() || mMessageId.isNullOrEmpty()) id.isNotEmpty() && mId == id
                else mailLookup.headerId(mMessageId) == want && !(account != null && own != null && own != account)
            }
            convs.values.filter { c ->
                c.message?.let { about(it.id, it.messageId, it.accountId) } == true || c.continued.any { about(it.id, it.messageId, it.accountId) }
            }.maxByOrNull { it.updatedAt }
        }
    }
    override suspend fun relatedFor(ref: MessageRef): RelatedChat? {
        loaded.await(); return mailLookup.related(ref) { locked { convs.values.toList() } }
    }
    override suspend fun continueFrom(conversationId: String, emailId: String): Conversation {
        loaded.await(); locked { mustGetLocked(conversationId) }
        val ref = mailLookup.messageRef(MessageRef(emailId))
        val known = ref?.let { mailLookup.threadEmail(it.id) } ?: throw AgentException(ErrorCodes.INVALID, "no such email to continue from")
        val c = locked { mustGetLocked(conversationId) }; c.message?.let { if (mailLookup.sameEmail(it.id, it.messageId, ref)) return c }
        val earlier = mailLookup.earlierInThread(known.email, known.account, mailLookup.chatEmails(c, known.account))
        if (!mailLookup.inThread(c, earlier, known.account)) throw AgentException(ErrorCodes.INVALID, "that email is not a newer one in this chat's thread")
        var entry = ContinuedRef.of(ref.copy(messageId = known.email.messageId ?: ref.messageId), clock.now(), pending = true)
        known.full?.let { mailLookup.threadHeaders(it) }?.let { (inReplyTo, references) -> entry = entry.copy(inReplyTo = inReplyTo, references = references) }
        return locked {
            editLocked(conversationId) { now ->
                now.copy(continued = mailLookup.pruneContinued(now.continued.filterNot { mailLookup.sameEmail(it.id, it.messageId, ref) } + entry))
            }
            mustGetLocked(conversationId)
        }
    }
    override fun quickActions(): List<QuickAction> = QuickActions.list(settings.current().shortcuts)
    override fun skills(): List<RukooSkill> = rukooSkills.models()
    override fun readSkill(name: String?, file: String?): JsonObject = rukooSkills.read(name, file)
    override suspend fun models(agent: String, refresh: Boolean) = directory.models(agent, refresh)
    override suspend fun ownSkills(agent: String, refresh: Boolean) = directory.ownSkills(agent, refresh)
    override fun agentEnabled(agent: String) = directory.agentEnabled(agent)
    override fun agentName(agent: String) = directory.agentName(agent)
    override fun refreshAgents() = directory.refreshAgents()
    override suspend fun test(agent: String) = directory.test(agent)
    private suspend fun mentionedSkills(agent: String, text: String, action: String?): List<String> {
        if (action in NO_MENTIONS || !OwnSkillMentions.mayMention(text)) return emptyList()
        val list = withTimeoutOrNull(MENTION_TIMEOUT_MS) { ownSkills(agent) } ?: return emptyList()
        return OwnSkillMentions.mentionsIn(text, list.skills.map { it.name }.toSet()).distinct()
    }
    override suspend fun send(conversationId: String, request: SendRequest): SendResult {
        loaded.await()
        val c0 = locked {
            mustGetLocked(conversationId).also { if (turns.containsKey(conversationId)) throw AgentException(ErrorCodes.BUSY, "a turn is running") }
        }
        if (!agentEnabled(c0.agent)) throw AgentException(ErrorCodes.DISABLED, "${c0.agent} is turned off")
        val skill = request.skill?.let { name -> withContext(io) { rukooSkills.get(name) }
            ?: throw AgentException("skill-missing", "no skill named ${name.take(80)}") }
        val action = if (skill != null) "skill" else request.action; val display = if (skill != null) "/${skill.name}" else request.display
        val body = (if (skill != null) TurnContext.skillTurn(skill.toModel()) else request.text).take(MAX_MESSAGE)
        // Checked before anything changes, so a refusal leaves the chat and the attachments as they were. Missing ones are named as JSON.
        val fileIds = request.files
        if (fileIds.size > ChatFiles.MAX_FILES) throw AgentException(ErrorCodes.INVALID, "at most ${ChatFiles.MAX_FILES} files per message")
        val staged = withContext(io) { files.pending(fileIds) } ?: throw AgentException("file-missing", jsonIds(withContext(io) { files.missing(fileIds) }))
        val mails = attachEmails(c0, request.emails)
        if (body.isBlank() && staged.isEmpty() && mails.isEmpty()) throw AgentException(ErrorCodes.INVALID, "empty message")
        return locked { startTurnLocked(conversationId, body, action, display, mails, staged) }
    }
    // An approved proposal's follow-up starts here directly, as desktop's does, so two approvals can't race to the same idle chat.
    private fun startTurnLocked(cid: String, body: String, action: String?, display: String?, mails: List<AttachedEmail>,
        staged: List<ChatFiles.Staged> = emptyList()): SendResult {
        val c = mustGetLocked(cid); if (turns.containsKey(c.id)) throw AgentException(ErrorCodes.BUSY, "a turn is running")
        if (!agentEnabled(c.agent)) throw AgentException(ErrorCodes.DISABLED, "${c.agent} is turned off")
        val firstTurn = !c.delivered
        val recap = !firstTurn && c.needsRecap // A new session hasn't had the chat: the email and a recap go along again.
        val shown = display?.take(MAX_MESSAGE) ?: body
        val line = if (display != null) Unsafe.untag(shown) else shown // An approved proposal's title: the agent gets its tags, the user's line none.
        val kept = if (staged.isNotEmpty()) files.keep(c.id, staged) else emptyList() // All or nothing: on failure they stay staged.
        if (kept.isNotEmpty()) editLocked(c.id, touch = false) { it.copy(files = it.files + kept) }
        if (c.title.isEmpty()) {
            val named = if (line.isNotBlank()) line else (kept.map { it.name } + mails.map { it.subject }).joinToString(", ")
            editLocked(c.id, touch = false) { it.copy(title = jsOneLine(named).take(80)) }
        }
        val user = addItemLocked(c.id, Item.User(Ids.itemId(), clock.now(), line, action, files = kept.map(ChatFiles::shown).takeIf { it.isNotEmpty() },
            emails = mails.takeIf { it.isNotEmpty() }))
        val turn = Turn(Ids.turnId(), c.id, user.id, c.model, turnEffort(c), mails, kept)
        if (action == "approved") turn.approvalDisplay = shown.ifEmpty { body } // So a stop before the turn gets going still keeps the approval.
        turns[c.id] = turn; setStatusLocked(c.id, ConversationStatus.RUNNING)
        scope.launch(dispatcher) { runTurn(c.id, turn, body, action, firstTurn, recap) }; return SendResult(c.id, user.id)
    }
    private suspend fun attachEmails(c: Conversation, ids: List<String>): List<AttachedEmail> {
        if (ids.size > MAX_EMAILS) throw AgentException(ErrorCodes.INVALID, "at most $MAX_EMAILS emails per message")
        val out = mutableListOf<AttachedEmail>()
        val gone = mutableListOf<String>(); val seen = mutableListOf<String>()
        fun same(a: String?, b: String?) = !a.isNullOrEmpty() && !b.isNullOrEmpty() && mailLookup.headerId(a) == mailLookup.headerId(b)
        for (raw in ids) {
            val id = raw.take(4000); if (id.isEmpty() || out.any { it.id == id } || id in gone || c.message?.id == id) continue
            val m = mailLookup.summaryOf(id)
            if (m == null) { gone += id; continue }
            if (seen.any { same(it, m.messageId) } || same(c.message?.messageId, m.messageId)) continue
            if (c.continued.any { it.id == id || same(it.messageId, m.messageId) }) continue; m.messageId?.let { seen += it }
            out += AttachedEmail(id, m.subject.take(300), Address(m.from.name.take(200), m.from.address.take(320)),
                messageId = m.messageId?.takeIf { it.isNotEmpty() }?.take(1000), accountId = mailLookup.accountOf(id) ?: m.accountId.takeIf { it.isNotEmpty() })
        }
        if (gone.isNotEmpty()) throw AgentException("email-missing", jsonIds(gone))
        return out
    }
    private fun stoppedEarly(turn: Turn): Boolean = locked {
        if (!turn.closed && !turn.aborted) return@locked false; if (convs[turn.cid] != null) giveBackLocked(turn.cid, turn)
        finishTurnLocked(turn, TurnResult.STOPPED); true
    }
    private suspend fun runTurn(cid: String, turn: Turn, text: String, action: String?, firstTurn: Boolean, recap: Boolean) {
        val result = recoverUnlessCancelled({ TurnResult(TurnStatus.ERROR, toError(it)) }) {
            val agent = locked { convs[cid]?.agent } ?: return
            val adapter = adapterFor(agent) ?: throw if (!directory.configured(agent)) AgentException(ErrorCodes.NOT_CONFIGURED, "$agent is not set up")
                else AgentException(ErrorCodes.UNKNOWN, "$agent adapter not available")
            awaitMail(cid) // Mail work that still runs reports into the notes this turn takes.
            if (stoppedEarly(turn)) return; val chatEmail = locked { convs[cid]?.message }
            var message: LoadedEmail? = null
            if ((firstTurn || recap) && chatEmail != null) { message = loadEmail(cid, null).email; if (stoppedEarly(turn)) return }
            var newer = emptyList<NewerEmail>()
            if (locked { convs[cid]?.continued?.isNotEmpty() == true }) { newer = loadNewer(cid, again = recap); if (stoppedEarly(turn)) return }
            turn.newer = newer
            if (turn.files.isNotEmpty()) { turn.attached = withContext(io) { files.forTurn(cid, turn.files) }; if (stoppedEarly(turn)) return }
            if (turn.emails.isNotEmpty() || recap) { refreshEmails(cid, turn, earlier = recap); if (stoppedEarly(turn)) return }
            val named = mentionedSkills(agent, text, action); if (stoppedEarly(turn)) return
            val open = if (firstTurn) null else openLine(cid, newer)
            val handle = locked {
                if (turn.closed || turn.aborted) return@locked null; val c = convs[cid] ?: return@locked null
                turn.notes = c.notes
                convs[cid] = c.copy(notes = emptyList()); touchLocked(cid)
                val input = turnTextLocked(c, turn, text, firstTurn, message, open, newer, if (recap) earlierLocked(c, turn) else null)
                val handle = Handle(turn, c, input, text, action, named, firstTurn, turn.model, turn.effort,
                    turn.attached.filter { !it.missing }.map { it.turnFile() }, turn.emails.map { it.id }, grantFor(c), ready = firstTurn || recap)
                turn.adapterStarted = true
                val job = scope.launch(dispatcher, start = CoroutineStart.LAZY) {
                    turn.outcome.complete(try { adapter.runTurn(handle) } catch (e: CancellationException) { TurnResult.STOPPED } catch (e: Throwable) {
                        TurnResult(TurnStatus.ERROR, toError(e))
                    })
                }
                job.invokeOnCompletion { turn.outcome.complete(TurnResult.STOPPED) } // Never start the agent for a turn stopped already.
                turn.adapterJob = job; handle
            }
            if (handle == null) { stoppedEarly(turn); return }
            turn.adapterJob?.start(); turn.outcome.await()
        }
        locked {
            val c = convs[cid]
            // A turn that never reached the agent uses up nothing: the next message is still a first turn; newer emails it didn't carry wait.
            if (c != null && (turn.reached || result.status == TurnStatus.DONE)) {
                if (!c.delivered || c.needsRecap) editLocked(cid) { it.copy(delivered = true, needsRecap = false) }
                val told = turn.newer.filter { it.ref.pending }.map { it.ref.id }.toSet()
                if (told.isNotEmpty()) editLocked(cid) { now ->
                    now.copy(continued = mailLookup.pruneContinued(now.continued.map { if (it.id in told) it.copy(pending = false) else it }))
                }
            } else if (c != null) giveBackLocked(cid, turn)
            finishTurnLocked(turn, result)
        }
    }
    private fun turnTextLocked(c: Conversation, turn: Turn, text: String, firstTurn: Boolean, message: LoadedEmail?, open: OpenEmail?,
        newer: List<NewerEmail>, earlier: List<Item>?) = TurnContext.turnText(conversationId = c.id, chatEmail = c.message, text = text,
        firstTurn = firstTurn, notes = turn.notes, message = message, openMessage = open, newer = newer, earlier = earlier, files = turn.attached,
        emails = turn.emails, now = clock.now(), zone = zone())
    // Both the phone's MCP endpoint and the computer's token, or neither: a computer refuses a grant without a token rather than run without tools.
    private fun grantFor(c: Conversation): McpGrant {
        val (pairing, _) = AgentIds.parseComputer(c.agent) ?: return McpGrant()
        val computer = settings.current().computer(pairing) ?: return McpGrant(); val url = mcpUrl()?.takeIf { it.isNotEmpty() } ?: return McpGrant()
        return if (computer.mcpToken.isEmpty()) McpGrant() else McpGrant(url, computer.mcpToken)
    }
    private suspend fun awaitMail(cid: String) {
        var job = locked { mailChains[cid] }
        while (job != null) {
            job.join(); val next = locked { mailChains[cid] }
            job = if (next === job) null else next
        }
    }
    private data class Located(val id: String?, val email: LoadedEmail?)
    private suspend fun loadEmail(cid: String, continuedId: String?): Located {
        val own = continuedId == null
        val ref = locked { convs[cid]?.let { c -> if (own) c.message else c.continued.firstOrNull { it.id == continuedId }?.ref() } }
            ?: return Located(null, null)
        val live = mailLookup.locate(ref.id, ref.messageId, ref.accountId)
        if (live != null && live != ref.id) locked { editLocked(cid) { c -> updateRef(c, ref.id, own) { it.copy(id = live) } } }
        val full = live?.let { mailLookup.fullOf(it) } ?: return Located(live ?: ref.id, null)
        val (inReplyTo, references) = mailLookup.threadHeaders(full) // Chats saved before Rukoo kept these get them here.
        if (ref.inReplyTo != inReplyTo || ref.references.orEmpty() != references) {
            locked { editLocked(cid) { c -> updateRef(c, live, own) { it.copy(inReplyTo = inReplyTo, references = references) } } }
        }
        return Located(live, LoadedEmail(full, mail.accounts.value.firstOrNull { it.id == full.accountId }?.email.orEmpty(), full.folder))
    }
    private fun updateRef(c: Conversation, id: String, own: Boolean, transform: (MessageRef) -> MessageRef): Conversation =
        if (own) c.message?.let { c.copy(message = transform(it)) } ?: c
        else c.copy(continued = c.continued.map { e -> if (e.id == id) ContinuedRef.of(transform(e.ref()), e.at, e.pending) else e })
    private suspend fun loadNewer(cid: String, again: Boolean): List<NewerEmail> {
        val all = locked { convs[cid]?.continued.orEmpty() }; var refs = all.filter { it.pending }.sortedBy { it.date ?: 0 }.takeLast(MAX_NEWER)
        if (refs.isEmpty() && again) refs = all.sortedBy { it.date ?: 0 }.takeLast(1)
        val out = refs.map { ref ->
            val located = recoverUnlessCancelled({ Located(ref.id, null) }) { loadEmail(cid, ref.id) }
            val now = locked { convs[cid]?.continued?.firstOrNull { it.id == (located.id ?: ref.id) } } ?: ref
            NewerEmail(now, located.email?.full, located.email?.account.orEmpty(), located.email?.folder.orEmpty())
        }
        val open = openMessageId() // After the loads: finding a moved email gave it its current id.
        return out.map { it.copy(open = open != null && open == it.ref.id) }
    }
    private suspend fun openMessageId(): String? = screen.current.openMessageId?.takeIf { mailLookup.summaryOf(it) != null }
    private suspend fun openLine(cid: String, newer: List<NewerEmail>): OpenEmail? {
        val openId = openMessageId() ?: return null
        if (openId == locked { convs[cid]?.message?.id } || (newer.size == 1 && newer[0].open)) return null
        return OpenEmail(openId, mailLookup.summaryOf(openId)?.subject.orEmpty())
    }
    private fun earlierLocked(c: Conversation, turn: Turn): List<Item> =
        c.items.indexOfFirst { it.id == turn.userItem }.let { at -> if (at < 0) c.items.toList() else c.items.subList(0, at).toList() }
    // hub.js refreshEmails(): moved attached emails get their new id, in [turn] and the user's message; one at a time, as a lookup can open a folder.
    private suspend fun refreshEmails(cid: String, turn: Turn, earlier: Boolean) {
        val (messages, emails) = locked {
            val c = convs[cid] ?: return@locked null; val before = if (earlier) earlierLocked(c, turn).filterIsInstance<Item.User>() else emptyList()
            (before.map { it.id }.toSet() + turn.userItem) to (turn.emails + before.flatMap { it.emails.orEmpty() })
        } ?: return
        val moved = HashMap<String, String>(); val checked = HashSet<String>()
        for (e in emails) {
            if (e.messageId.isNullOrEmpty() || !checked.add(e.id)) continue
            val live = mailLookup.locate(e.id, e.messageId, e.accountId) ?: continue; if (live != e.id) moved[e.id] = live
        }
        if (moved.isEmpty()) return
        fun List<AttachedEmail>.now() = map { e -> moved[e.id]?.let { e.copy(id = it) } ?: e }
        turn.emails = turn.emails.now()
        fun Item.moved() = if (this is Item.User && this.id in messages && this.emails != null) copy(emails = this.emails.now()) else this
        locked { editLocked(cid) { c -> c.copy(items = c.items.map { it.moved() }) } }
    }
    // The agent lost the chat's session: before the adapter sends anything, input becomes a first turn with the email and a recap. Never throws.
    private suspend fun startOver(turn: Turn, handle: Handle): String {
        if (handle.ready || turn.startedOver) return handle.input; turn.startedOver = true
        locked { editLocked(turn.cid) { it.copy(needsRecap = true) } } // Until a turn reaches the new session.
        val message = recoverUnlessCancelled({ e -> AppLog.w(TAG, "loading the email for a new session failed", e); null }) {
            if (locked { convs[turn.cid]?.message } != null) loadEmail(turn.cid, null).email else null
        }
        val newer = turn.newer.ifEmpty { if (locked { convs[turn.cid]?.continued?.isNotEmpty() == true }) loadNewer(turn.cid, again = true) else emptyList() }
        refreshEmails(turn.cid, turn, earlier = true); if (turn.closed || turn.aborted) return handle.input
        turn.newer = newer; val open = openLine(turn.cid, newer)
        return locked {
            val c = convs[turn.cid] ?: return@locked handle.input
            handle.input = turnTextLocked(c, turn, handle.text, true, message, open, newer, earlierLocked(c, turn)); handle.input
        }
    }
    private inner class Handle(val turn: Turn, override val conversation: Conversation, input: String, override val text: String,
        override val action: String?, override val skills: List<String>, override val firstTurn: Boolean, override val model: String?,
        override val effort: String?, override val files: List<TurnFile>, override val emails: List<String>, override val mcp: McpGrant,
        val ready: Boolean) : TurnHandle {
        override val id: String = turn.id
        @Volatile override var input: String = input
        override val instructions: String = TurnContext.instructions()
        override fun emit(event: AdapterEvent) = onAdapterEvent(turn, event)
        override suspend fun approve(request: ApprovalRequest): String =
            requestApprovalNow(conversation.id, request.copy(source = conversation.agent, kind = ApprovalKind.RUNTIME)).choice.await()
        override fun expireApproval(itemOrKey: String) { locked { expireApprovalLocked(conversation.id, itemOrKey) } }
        override fun setProvider(patch: Map<String, String>) {
            locked {
                editLocked(conversation.id) { it.copy(provider = it.provider + patch) }; val thread = patch["threadId"]
                if (thread != null && convs.containsKey(conversation.id)) threads[thread] = conversation.id
            }
        }
        override fun accepted() { locked { turn.reached = true } }
        override suspend fun startOver(): String = this@Hub.startOver(turn, this)
    }
    private fun onAdapterEvent(turn: Turn, event: AdapterEvent): Unit = locked {
        if (turn.closed || turn.cid !in convs) return@locked
        if (event is AdapterEvent.Text || event is AdapterEvent.Commentary || event is AdapterEvent.Thinking || event is AdapterEvent.ToolStart)
            turn.reached = true
        turn.transcript.accept(event, clock.now())
    }
    private fun queueDeltaLocked() {
        if (deltaJob?.isActive == true) return
        deltaJob = scope.launch(dispatcher) { delay(DELTA_MS); locked { deltaJob = null; if (turns.values.any { it.transcript.dirty }) dirty = true } }
    }
    override suspend fun stop(conversationId: String) {
        locked {
            val turn = turns[conversationId] ?: return@locked
            turn.abort(); expireTurnApprovalsLocked(turn)
            // No adapter runs yet, so nothing to wait for: what the message brought goes back now, before another can be sent.
            if (!turn.adapterStarted) {
                if (!turn.reached) giveBackLocked(conversationId, turn)
                finishTurnLocked(turn, TurnResult.STOPPED); return@locked
            }
            if (turn.stopTimer == null) turn.stopTimer = scope.launch(dispatcher) { delay(STOP_GRACE_MS); turn.outcome.complete(TurnResult.STOPPED) }
        }
    }
    private fun expireTurnApprovalsLocked(turn: Turn) {
        for ((itemId, w) in approvals.entries.toList()) if (w.turnId == turn.id) expireApprovalLocked(w.cid, itemId)
    }
    private fun finishTurnLocked(turn: Turn, result: TurnResult) {
        if (turn.closed) return
        materializeLocked(turn); turn.closed = true
        turn.stopTimer?.cancel(); if (turns[turn.cid] === turn) turns.remove(turn.cid)
        val cid = turn.cid; expireTurnApprovalsLocked(turn)
        val c = convs[cid] ?: return
        val now = clock.now(); val status = result.status
        for (item in c.items) if (item.id in turn.items) item.completed(now, status == TurnStatus.STOPPED)?.let { updateItemLocked(cid, it) }
        val error = if (status != TurnStatus.ERROR) null
            else result.error?.let(::toError) ?: turn.transcript.lastError ?: AgentErrorInfo(ErrorCodes.UNKNOWN, "")
        if (error != null && turn.transcript.lastError == null) addItemLocked(cid, errorNotice(error, now))
        setStatusLocked(cid, if (status == TurnStatus.ERROR) ConversationStatus.ERROR else ConversationStatus.IDLE)
        val unread = status != TurnStatus.STOPPED && !onScreen(cid) // Stop was the user's own doing.
        if (unread) markUnreadLocked(cid, if (status == TurnStatus.ERROR) Unread.ERROR else Unread.REPLY)
        if (error != null && error.code in REFRESH_ON) scope.launch(dispatcher) { directory.probeStatus(c.agent, force = false) }
        // An approval decided while this turn ran goes now (desktop's setImmediate after finishTurn).
        if (followUps[cid]?.isNotEmpty() == true) scope.launch(dispatcher) { locked { drainFollowUpsLocked(cid) } }
        _events.tryEmit(HubEvent.TurnFinished(cid, status, unread))
        if (unread) convs.getValue(cid).let { finished -> alert { replyReady(finished, status) } }
    }
    private fun drainFollowUpsLocked(cid: String) {
        while (convs[cid] != null && !turns.containsKey(cid)) {
            val queue = followUps[cid] ?: return; val next = queue.removeFirstOrNull()
            if (queue.isEmpty()) followUps.remove(cid)
            if (next == null) return
            try { startTurnLocked(cid, next.text.take(MAX_MESSAGE), "approved", next.display, emptyList()) } catch (e: AgentException) {
                addItemLocked(cid, errorNotice(toError(e), clock.now())); keepApprovalLocked(cid, next.display)
            }
        }
    }
    // A turn that never reached the agent uses up nothing: its notes go back, an approval is kept, the next message names the attachments.
    private fun giveBackLocked(cid: String, turn: Turn) {
        if (turn.givenBack) return; turn.givenBack = true
        if (turn.notes.isNotEmpty()) editLocked(cid) { it.copy(notes = turn.notes + it.notes) }
        turn.approvalDisplay?.let { keepApprovalLocked(cid, it) }; if (turn.files.isEmpty() && turn.emails.isEmpty()) return
        val names = turn.files.map { "${Unsafe.inline(it.name, "file name", 100)} (file_id ${it.id})" } +
            turn.emails.map { "the email ${Unsafe.inline(it.subject, "email subject", 100)} (id ${it.id})" }
        addNoteLocked(cid, "The user attached ${names.joinToString(", ")} to a message that did not reach you. read_chat_file and read_message return them.")
    }
    private fun keepApprovalLocked(cid: String, display: String) {
        addNoteLocked(cid, "The user approved: $display. You were not told until now, so it has not been done; check with the user before you carry it out.")
        val title = Unsafe.untag(display); val name = convs[cid]?.agent?.let(::agentName).orEmpty()
        addItemLocked(cid, Item.Notice(Ids.itemId(), clock.now(), "Not done yet: $title. $name hears about your approval with your next message.",
            tone = Tone.INFO, code = "kept-approval", params = NoticeParams(title.take(200))))
    }
    private fun addNoteLocked(cid: String, note: String) = editLocked(cid) { it.copy(notes = it.notes + note) }
    override suspend fun requestApproval(conversationId: String, request: ApprovalRequest): ApprovalTicket = requestApprovalNow(conversationId, request)
    private fun requestApprovalNow(cid: String, request: ApprovalRequest): ApprovalTicket {
        var waiting: Pair<Conversation, Item.Approval>? = null
        val ticket = locked {
            mustGetLocked(cid); val card = ApprovalCards.card(request.title, request.detail, request.fields, request.choices, request.tool)
            val refusal = card.refusal
            val item = addItemLocked(cid, Item.Approval(Ids.itemId(), clock.now(), card.title, card.detail, card.fields, card.tool, card.choices,
                status = if (refusal != null) ApprovalStatus.DENIED else ApprovalStatus.PENDING, decision = refusal?.id,
                declinedBy = if (refusal != null) "rukoo" else null, source = request.source, kind = request.kind, mail = request.mail)) as Item.Approval
            val turn = if (request.kind == ApprovalKind.RUNTIME) turns[cid] else null
            if (turn != null) { turn.items += item.id; turn.reached = true }
            if (refusal != null) {
                val shown = Unsafe.untag(item.title)
                addItemLocked(cid, Item.Notice(Ids.itemId(), clock.now(), "Declined without asking: $shown. Its input is too long to show here in full.",
                    tone = Tone.INFO, code = "approval-too-long", params = NoticeParams(shown)))
                // A runtime request gets the denial as its answer; a proposal or mail action hears it with the next message.
                if (request.kind != ApprovalKind.RUNTIME) {
                    val what = if (request.kind == ApprovalKind.MAIL) Unsafe.inline(item.title, "mail action") else "\"${jsOneLine(item.title)}\""
                    addNoteLocked(cid, "Rukoo declined $what without asking the user: its input was too long to show in full. Ask again with shorter input.")
                }
                return@locked ApprovalTicket(item.id, CompletableDeferred(refusal.id))
            }
            val choice = CompletableDeferred<String>(); approvals[item.id] = Waiter(cid, choice, request.key, turn?.id)
            // A runtime approval outside a running turn has nobody to answer it.
            if (request.kind == ApprovalKind.RUNTIME && turn == null) expireApprovalLocked(cid, item.id)
            else { _events.tryEmit(HubEvent.ApprovalWaiting(cid, item.id)); waiting = convs.getValue(cid) to item }
            ApprovalTicket(item.id, choice)
        }
        waiting?.let { (c, item) -> if (!onScreen(c.id)) alert { approvalWaiting(c, item) } }
        return ticket
    }
    private fun expireApprovalLocked(cid: String, itemOrKey: String): Boolean {
        val (itemId, w) = approvals.entries.firstOrNull { (id, w) -> w.cid == cid && (id == itemOrKey || (w.key != null && w.key == itemOrKey)) }
            ?: return false
        approvals.remove(itemId); val item = itemLocked(cid, itemId) as? Item.Approval
        if (item != null && item.status == ApprovalStatus.PENDING) updateItemLocked(cid, item.copy(status = ApprovalStatus.EXPIRED))
        w.choice.complete(CANCEL); return true
    }
    override suspend fun decide(conversationId: String, itemId: String, choiceId: String): Item.Approval = locked {
        val c = mustGetLocked(conversationId)
        val item = c.items.firstOrNull { it.id == itemId } as? Item.Approval ?: throw AgentException(ErrorCodes.INVALID, "unknown approval")
        if (item.status != ApprovalStatus.PENDING) return@locked item
        val choice = item.choices.firstOrNull { it.id == choiceId } ?: throw AgentException(ErrorCodes.INVALID, "unknown choice")
        val denied = ApprovalCards.denies(choice)
        val decided = item.copy(status = if (denied) ApprovalStatus.DENIED else ApprovalStatus.APPROVED, decision = choice.id)
        updateItemLocked(c.id, decided); approvals.remove(itemId)?.choice?.complete(choice.id)
        when (item.kind) {
            ApprovalKind.PROPOSAL -> onProposalLocked(c.id, decided, !denied)
            // A decline is only a note, there when decide() returns; the mail work itself runs off the caller's thread.
            ApprovalKind.MAIL -> settleMailLocked(c.id, immediate = denied) { onMailDecision(c.id, decided, !denied) }
            ApprovalKind.RUNTIME -> Unit
        }
        decided
    }
    // A proposal is the agent's text as it wrote it: quoted email keeps its tags for the agent, the user's line shows none.
    private fun onProposalLocked(cid: String, item: Item.Approval, approved: Boolean) {
        if (!approved) {
            addNoteLocked(cid, "The user declined: ${item.title}.")
            addItemLocked(cid, Item.User(Ids.itemId(), clock.now(), Unsafe.untag(item.title), "declined")); return
        }
        val lines = mutableListOf("Approved: ${item.title}. Go ahead and do it now, then report back briefly.")
        if (item.detail.isNotEmpty()) lines += "Details you proposed: ${item.detail}"; for (f in item.fields) lines += "${f.label}: ${f.value}"
        followUps.getOrPut(cid) { ArrayDeque() }.addLast(FollowUp(lines.joinToString("\n"), item.title))
        drainFollowUpsLocked(cid) // With no turn running it starts now; otherwise when that turn ends.
    }
    // Mail work reporting into the agent's next notes, one chain per chat in order; runTurn() waits for it. [immediate] runs right here if free.
    private fun settleMailLocked(cid: String, immediate: Boolean = false, work: suspend () -> Unit): Job {
        val before = mailChains[cid]?.takeIf { it.isActive }
        val job = scope.launch(dispatcher, start = if (before == null && immediate) CoroutineStart.UNDISPATCHED else CoroutineStart.DEFAULT) {
            before?.join()
            recoverUnlessCancelled({ e -> mailFailedLocked(cid, toError(e)) }) { work() }
        }
        mailChains[cid] = job
        job.invokeOnCompletion { locked { if (mailChains[cid] === job) mailChains.remove(cid); Unit } }
        return job
    }
    private fun mailFailedLocked(cid: String, err: AgentErrorInfo) = locked { if (convs[cid] != null) addItemLocked(cid, errorNotice(err, clock.now())) }
    // Mail titles and results hold sender names and subjects from the email: tagged as unsafe content.
    private suspend fun onMailDecision(cid: String, item: Item.Approval, approved: Boolean) {
        if (!approved) return locked { addNoteLocked(cid, "The user declined: ${Unsafe.inline(item.title, "mail action")}.") }
        val result = executeMail(cid, item.mail ?: MailApproval("", emptyList()))
        locked { addNoteLocked(cid, "The user approved: ${Unsafe.inline(item.title, "mail action")}. Rukoo: ${Unsafe.inline(result.text, "mail result")}.") }
    }
    private suspend fun executeMail(cid: String, spec: MailApproval): MailOutcome = mailActions.execute(spec).also { result ->
        locked {
            if (convs[cid] != null) addItemLocked(cid, Item.Notice(Ids.itemId(), clock.now(), result.text,
                tone = if (result.done.isNotEmpty()) Tone.SUCCESS else Tone.ERROR, undo = mailActions.undoOf(result), mail = result.mail))
        }
    }
    override suspend fun runMailAction(conversationId: String, mail: MailApproval, title: String, waitMs: Long): MailOutcome? {
        val gate = Any(); var answered = false
        fun claimAnswer(): Boolean = synchronized(gate) { (!answered).also { answered = true } }
        val answer = CompletableDeferred<Result<MailOutcome>>()
        locked {
            mustGetLocked(conversationId)
            settleMailLocked(conversationId) {
                val r = recoverUnlessCancelled({ e -> Result.failure(e) }) { Result.success(executeMail(conversationId, mail)) }
                if (claimAnswer()) answer.complete(r) else {
                    // The call answered that the work goes on, so the outcome goes with the agent's next message.
                    val action = Unsafe.inline(title, "mail action")
                    val note = r.fold({ "Rukoo finished $action: ${Unsafe.inline(it.text, "mail result")}." },
                        { "Rukoo could not finish $action: ${Unsafe.inline(it.message ?: it.toString(), "mail result")}. Part of it may be done; check the mail before you try again." })
                    locked { if (convs[conversationId] != null) addNoteLocked(conversationId, note); Unit }
                    r.exceptionOrNull()?.let { throw it }
                }
            }
        }
        val got = withTimeoutOrNull(waitMs) { answer.await() }; if (got == null && claimAnswer()) return null
        return (got ?: answer.await()).getOrThrow()
    }
    override suspend fun undo(conversationId: String, itemId: String) {
        val job = locked {
            val item = itemLocked(conversationId, itemId) as? Item.Notice; val undo = item?.undo
            if (item == null || undo == null || undo.kind != "move") throw AgentException(ErrorCodes.INVALID, "nothing to undo")
            updateItemLocked(conversationId, item.copy(undo = null))
            settleMailLocked(conversationId) { // On the mail chain, so the agent hears about the undo first.
                var restored = 0; val failed = mutableListOf<String>()
                for (id in undo.ids) recoverUnlessCancelled({ e -> failed += e.message ?: e.javaClass.simpleName }) {
                    val r = mail.undoMove(listOf(id)); if (r.failed.isNotEmpty()) failed += r.failed[0].error else restored++
                }
                val n = undo.ids.size
                val text = if (failed.isNotEmpty()) "Restored $restored of $n email${if (n == 1) "" else "s"}. ${failed[0]}" else "Restored $restored email${if (restored == 1) "" else "s"}"
                locked {
                    if (convs[conversationId] == null) return@locked
                    addItemLocked(conversationId, Item.Notice(Ids.itemId(), clock.now(), text,
                        tone = if (failed.isNotEmpty() && restored == 0) Tone.ERROR else Tone.INFO, mail = NoticeMail("undo", restored, failed.size, null)))
                    addNoteLocked(conversationId, "The user undid ${Unsafe.inline(item.text, "mail result")}. $text.")
                }
            }
        }
        job.join()
    }
    override suspend fun patchDraft(conversationId: String, itemId: String, undone: Boolean) = locked {
        val item = itemLocked(conversationId, itemId) as? Item.Draft ?: throw AgentException(ErrorCodes.INVALID, "unknown draft")
        updateItemLocked(conversationId, item.copy(undone = undone))
    }
    override fun conversationForTool(identity: ToolIdentity, conversationIdArg: String?, meta: JsonObject?): Conversation? =
        routeForTool(identity, conversationIdArg, meta).conversation
    override fun routeForTool(identity: ToolIdentity, conversationIdArg: String?, meta: JsonObject?): ToolRoute = locked {
        fun own(id: String?) = id?.takeIf { it.isNotEmpty() }?.let { convs[it] }?.takeIf { it.agent == identity.agent }
        // A paired computer forwards a phone chat's call with the chat in _meta; never from the arguments, nor into another computer's chat.
        if (identity.computer != null) {
            val id = identity.conversationId ?: metaString(meta, "rukoo/conversation") ?: return@locked ToolRoute(null)
            val c = convs[id] ?: return@locked ToolRoute(null)
            val (pairing, program) = AgentIds.parseComputer(c.agent) ?: return@locked ToolRoute(null)
            if (pairing != identity.computer || (identity.agent != c.agent && identity.agent != program.wire)) return@locked ToolRoute(null)
            return@locked ToolRoute(c, bound = true)
        }
        // A per-chat token speaks for its own chat only: a stale or forged conversation_id must not move its calls.
        if (identity.conversationId != null) return@locked own(identity.conversationId).let { ToolRoute(it, bound = it != null) }
        own(conversationIdArg)?.let { return@locked ToolRoute(it) }
        val codex = (meta?.get("x-codex-turn-metadata") as? JsonObject)?.let { metaString(it, "thread_id") }
        (metaString(meta, "threadId") ?: codex)?.let { threads[it] }?.let(::own)?.let { return@locked ToolRoute(it, bound = true) }
        // The one running turn is only a guess: another agent's chat means the wrong token, and with several a card could land in an unseen chat.
        val running = turns.keys.mapNotNull { convs[it] }.filter { it.agent == identity.agent }
        val named = conversationIdArg?.takeIf { it.isNotEmpty() }?.let { convs[it] }
        ToolRoute(running.singleOrNull(), if (named != null) UnclearChat.Foreign(named.id) else if (running.size > 1) UnclearChat.Ambiguous else null)
    }
    override fun workingElsewhere(agent: String, conversationId: String): Boolean =
        locked { conversationId !in turns && turns.keys.any { it != conversationId && convs[it]?.agent == agent } }
    private fun metaString(meta: JsonObject?, key: String): String? =
        (meta?.get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotEmpty() }
    override suspend fun ensureConversation(identity: ToolIdentity, resolved: Conversation?, openMessageId: String?): Conversation {
        if (resolved != null) return resolved
        // When the computer's phone chat is gone the call must not land in another one (spec 3 §7.9); an unknown agent gets no chat.
        if (identity.computer != null || !AgentIds.isKnown(identity.agent)) throw AgentException(ErrorCodes.INVALID, "unknown conversation")
        loaded.await() // A new chat made while they load would be saved over the stored ones.
        val open = openMessageId?.let { id -> withTimeoutOrNull(MAIL_LOOKUP_MS) { mailLookup.summaryOf(id) } }
        return locked {
            externalForLocked(identity.agent, open?.id, open?.messageId, open?.accountId)?.let { return@locked it }
            val ref = open?.let { MessageRef(it.id, it.messageId, it.accountId, it.subject, it.from, it.date.takeIf { d -> d != 0L },
                inReplyTo = it.inReplyTo) }
            createLocked(identity.agent, ref, Origin.EXTERNAL, agentName(identity.agent)).also { _events.tryEmit(HubEvent.Reveal(it.id)) }
        }
    }
    private fun externalForLocked(agent: String, open: String?, openHeader: String?, openAccount: String?): Conversation? {
        val since = clock.now() - EXTERNAL_REUSE_MS; val account = mailLookup.accountOf(open) ?: openAccount
        fun about(c: Conversation): Boolean {
            val m = c.message; if (open == null || m == null) return open == null && m == null
            val own = m.accountId ?: mailLookup.accountOf(m.id); if (account != null && own != null && own != account) return false
            if (!openHeader.isNullOrEmpty() && !m.messageId.isNullOrEmpty()) return mailLookup.headerId(openHeader) == mailLookup.headerId(m.messageId)
            return m.id == open
        }
        return convs.values.filter { it.origin == Origin.EXTERNAL && it.agent == agent && it.updatedAt >= since && about(it) }.maxByOrNull { it.updatedAt }
    }
    override fun owns(identity: ToolIdentity, conversationId: String): Boolean = locked {
        val c = convs[conversationId] ?: return@locked false; if (c.agent == identity.agent) return@locked true
        val (pairing, program) = AgentIds.parseComputer(c.agent) ?: return@locked false
        identity.computer == pairing && identity.agent == program.wire
    }
    override fun toolCalled(conversationId: String) { locked { turns[conversationId]?.reached = true } }
    override fun addItem(conversationId: String, item: Item): Item {
        var draft: Pair<Conversation, Item.Draft>? = null
        val added = locked {
            mustGetLocked(conversationId); val stored = addItemLocked(conversationId, item.stamped(Ids.itemId(), clock.now()))
            if (stored is Item.Draft) { _events.tryEmit(HubEvent.DraftWritten(conversationId, stored.id)); draft = convs.getValue(conversationId) to stored }
            stored
        }
        draft?.let { (c, d) -> if (!screen.current.foreground) alert { draftWritten(c, d) } }
        return added
    }
    override fun updateItem(conversationId: String, item: Item) =
        locked { if (itemLocked(conversationId, item.id) != null) updateItemLocked(conversationId, clipItem(item)) }
    override fun addNote(conversationId: String, note: String) { locked { mustGetLocked(conversationId); addNoteLocked(conversationId, note) } }
    override suspend fun stageFiles(sources: List<FileSource>, room: Int): List<StageResult> = withContext(io) { files.stageAll(sources, room) }
    override suspend fun unstageFile(id: String) { withContext(io) { files.unstage(id) } }
    override suspend fun stagedFile(id: String): File? = withContext(io) { files.stagedData(id) }
    override fun chatFile(conversationId: String, fileId: String): File? =
        locked { convs[conversationId]?.files?.firstOrNull { it.id == fileId }?.let { files.path(conversationId, it) } }
    private fun lastMessageAt(c: Conversation): Long =
        c.items.lastOrNull { (it is Item.User || it is Item.Assistant || it is Item.Approval) && it.at != 0L }?.at
            ?: c.createdAt.takeIf { it != 0L } ?: c.updatedAt
    private fun row(c: Conversation, lastAt: Long): ConversationRow {
        val text = when (val last = c.items.lastOrNull { (it is Item.Assistant && !it.interim) || it is Item.User }) {
            is Item.Assistant -> last.text
            is Item.User -> last.text.ifEmpty { (last.files.orEmpty().map { it.name } + last.emails.orEmpty().map { it.subject }).joinToString(", ") }
            else -> ""
        }
        return ConversationRow(c.id, c.agent, c.title, c.message, c.origin, c.updatedAt, lastAt, c.status, c.unread,
            waiting = c.items.any { it is Item.Approval && it.status == ApprovalStatus.PENDING }, preview = jsOneLine(text).take(140))
    }
    companion object {
        private const val TAG = "Hub"; const val CHAT_FILES_DIR = "chat-files"
        const val MAX_CONVERSATIONS = 150; const val MAX_EXTERNAL = 20
        const val EXTERNAL_REUSE_MS = 4 * 60 * 60 * 1000L; const val MAX_ITEMS = 400
        const val MAX_TEXT = 40000; const val MAX_CONTINUED = 20
        const val MAX_NEWER = 3; const val MAX_REFERENCES = 50
        const val MAX_MESSAGE = 20000; const val MAX_EMAILS = 10
        const val SAVE_MS = 400L; const val SAVE_RUNNING_MS = 2000L
        const val DELTA_MS = 50L; const val STOP_GRACE_MS = 12000L
        const val MODELS_TTL_MS = 10 * 60 * 1000L; const val MODELS_RETRY_MS = 30 * 1000L
        const val MODELS_TIMEOUT_MS = 20000L; const val MAX_MODELS = 300
        const val OWN_SKILLS_TTL_MS = 60 * 1000L; const val OWN_SKILLS_RETRY_MS = 10 * 1000L
        const val OWN_SKILLS_TIMEOUT_MS = 20000L; const val MENTION_TIMEOUT_MS = 10000L
        const val STATUS_TIMEOUT_MS = 12000L; const val STATUS_EVERY_MS = 3 * 60 * 1000L
        private const val MAIL_LOOKUP_MS = 3000L; private const val CANCEL = "cancel"
        // Actions whose text Rukoo wrote (an approval) or that are a whole skill already: no $name counts.
        private val NO_MENTIONS = setOf("approved", "declined", "skill")
        private val REFRESH_ON =
            setOf(ErrorCodes.OFFLINE, ErrorCodes.UNAUTHORIZED, ErrorCodes.NOT_CONFIGURED, ErrorCodes.NOT_INSTALLED, ErrorCodes.SPAWN_FAILED)
        private val CONTROL = Regex("[\\u0000-\\u001f\\u007f]")
        fun toError(e: Throwable): AgentErrorInfo = when (e) {
            is AgentException -> toError(AgentErrorInfo(e.code, e.detail))
            else -> AgentErrorInfo(ErrorCodes.UNKNOWN, listOfNotNull(e.javaClass.simpleName, e.message).joinToString(": ").take(500))
        }
        fun toError(info: AgentErrorInfo): AgentErrorInfo {
            val known = info.code in ErrorCodes.TEXT
            return AgentErrorInfo(if (known) info.code else ErrorCodes.UNKNOWN, info.detail.ifEmpty { if (known) "" else info.code }.take(500))
        }
        fun cleanModel(v: String?, strict: Boolean): String? {
            if (v.isNullOrEmpty()) return null; val s = v.trim()
            if (s.isNotEmpty() && s.length <= 200 && !CONTROL.containsMatchIn(s)) return s
            if (strict) throw AgentException(ErrorCodes.INVALID, "model must be a model name of at most 200 characters")
            return null
        }
        fun cleanEfforts(list: List<String>): List<String> = ModelOptions.EFFORTS.filter { it in list }
    }
}
private object ConversationsFileWriter : KSerializer<List<Conversation>> {
    private val inner = ConversationsFile.serializer(); override val descriptor = inner.descriptor
    override fun serialize(encoder: Encoder, value: List<Conversation>) =
        inner.serialize(encoder, ConversationsFile(1, value.sortedByDescending { it.updatedAt }))
    override fun deserialize(decoder: Decoder): List<Conversation> = inner.deserialize(decoder).conversations
}
/** conversations.json as desktop reads it (hub.js:427-483): non-chats are skipped, missing fields defaulted, what a turn left open closed. */
object ConversationStore {
    const val FILE_NAME = "conversations.json"
    data class Decoded(val conversations: List<Conversation>, val unreadable: Boolean = false, val partial: Boolean = false)
    fun decode(text: String): Decoded {
        val root = try { RukooJson.parseToJsonElement(text) } catch (_: Exception) { return Decoded(emptyList(), unreadable = true) }
        // Valid JSON is not yet a store: {"conversations": null} would load as no chats at all.
        val list = (root as? JsonObject)?.get("conversations") as? JsonArray ?: return Decoded(emptyList(), unreadable = true); var partial = false
        val out = list.mapNotNull { entry -> decodeOne(entry).also { if (it == null || it.second) partial = true }?.first }
        return Decoded(out, partial = partial)
    }
    private fun str(e: JsonElement?): String? = (e as? JsonPrimitive)?.takeIf { it.isString }?.content
    private fun num(e: JsonElement?): Long? = (e as? JsonPrimitive)?.takeIf { !it.isString }?.let { it.longOrNull ?: it.content.toDoubleOrNull()?.toLong() }
    private fun bool(e: JsonElement?): Boolean? = (e as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull
    private fun <T> decodeOrNull(serializer: KSerializer<T>, e: JsonElement): T? =
        try { RukooJson.decodeFromJsonElement(serializer, e) } catch (_: Exception) { null }
    private fun decodeOne(entry: JsonElement): Pair<Conversation, Boolean>? {
        val o = entry as? JsonObject ?: return null; val id = str(o["id"]) ?: return null
        val agent = str(o["agent"]) ?: return null; val rawItems = o["items"] as? JsonArray ?: return null
        if (!AgentIds.isKnown(agent)) return null; var dropped = false
        val createdAt = num(o["createdAt"]) ?: 0; val updatedAt = num(o["updatedAt"]) ?: createdAt
        val items = rawItems.mapNotNull { raw -> decodeOrNull(Item.serializer(), raw).also { if (it == null) dropped = true } }.map { close(it, updatedAt) }
        val provider = (o["provider"] as? JsonObject)?.mapNotNull { (k, v) -> (v as? JsonPrimitive)?.takeIf { it !is JsonNull }?.let { k to it.content } }
            ?.toMap().orEmpty()
        val continued = (o["continued"] as? JsonArray)?.mapNotNull { e ->
            val obj = (e as? JsonObject)?.takeIf { !str(it["id"]).isNullOrEmpty() } ?: return@mapNotNull null
            // Desktop keeps the entry and coerces pending to `=== true`.
            decodeOrNull(ContinuedRef.serializer(), JsonObject(obj - "pending"))?.copy(pending = bool(obj["pending"]) == true)
        }.orEmpty()
        val files = (o["files"] as? JsonArray)?.mapNotNull { e ->
            (e as? JsonObject)?.takeIf { str(it["id"]) != null && str(it["file"]) != null }?.let { decodeOrNull(ChatFile.serializer(), it) }
        }.orEmpty()
        val message = (o["message"] as? JsonObject)?.takeIf { str(it["id"]) != null }?.let { decodeOrNull(MessageRef.serializer(), it) }
        val unread = o["unread"]?.let { decodeOrNull(UnreadSerializer, it) } ?: Unread.NONE
        // delivered: saved before Rukoo tracked it, a chat the agent answered has had its first turn.
        return Conversation(id = id, agent = agent, title = str(o["title"]).orEmpty(), message = message,
            origin = if (str(o["origin"]) == "external") Origin.EXTERNAL else Origin.PANEL, createdAt = createdAt, updatedAt = updatedAt,
            status = ConversationStatus.IDLE, model = str(o["model"])?.takeIf { it.isNotEmpty() },
            effort = str(o["effort"])?.takeIf { it in ModelOptions.EFFORTS }, provider = provider,
            notes = (o["notes"] as? JsonArray)?.mapNotNull { str(it) }.orEmpty(),
            delivered = bool(o["delivered"]) ?: items.any { it is Item.Assistant }, needsRecap = bool(o["needsRecap"]) == true, unread = unread,
            continued = continued, files = files, items = items) to dropped
    }
    /** A turn can't survive a restart: close whatever it left open. Proposals and mail cards stay decidable. */
    fun close(item: Item, updatedAt: Long): Item = when {
        item is Item.Assistant && item.status == AssistantStatus.STREAMING -> item.copy(status = AssistantStatus.STOPPED)
        item is Item.Thinking && item.status == ThinkingStatus.RUNNING -> item.copy(status = ThinkingStatus.DONE, endedAt = item.endedAt ?: updatedAt)
        item is Item.Tool && item.status == ToolStatus.RUNNING -> item.copy(status = ToolStatus.DONE, endedAt = item.endedAt ?: updatedAt)
        item is Item.Approval && item.status == ApprovalStatus.PENDING && item.kind == ApprovalKind.RUNTIME -> item.copy(status = ApprovalStatus.EXPIRED)
        item is Item.Notice && item.undo != null -> item.copy(undo = null) // The engine keeps what Undo needs in memory only.
        else -> item
    }
}
internal fun Item.completed(at: Long, stopped: Boolean = false): Item? = when {
    this is Item.Assistant && status == AssistantStatus.STREAMING -> copy(status = if (stopped) AssistantStatus.STOPPED else AssistantStatus.DONE)
    this is Item.Thinking && status == ThinkingStatus.RUNNING -> copy(status = ThinkingStatus.DONE, endedAt = at)
    this is Item.Tool && status == ToolStatus.RUNNING -> copy(status = ToolStatus.DONE, endedAt = at)
    else -> null
}
internal class TurnTranscript(private val add: (Item) -> Item, private val find: (String) -> Item?, private val update: (Item) -> Unit,
    private val schedule: () -> Unit) {
    private var active: String? = null; private var thinking = false
    private val text = StringBuilder(); private val tools = mutableMapOf<String, String>()
    var dirty = false
        private set
    var lastError: AgentErrorInfo? = null
        private set
    private fun Item.withText(): Item = when (this) {
        is Item.Assistant -> copy(text = this@TurnTranscript.text.toString()); is Item.Thinking -> copy(text = this@TurnTranscript.text.toString())
        else -> this
    }
    fun snapshot(items: List<Item>): List<Item>? {
        if (!dirty) return null; dirty = false
        val index = active?.let { id -> items.indexOfFirst { it.id == id } } ?: return items
        return if (index < 0) items else items.toMutableList().apply { set(index, get(index).withText()) }
    }
    private fun finish(now: Long) {
        find(active ?: return)?.completed(now)?.withText()?.let(update)
        active = null; text.setLength(0)
    }
    private fun stream(delta: String, isThinking: Boolean, now: Long) {
        if (thinking != isThinking) finish(now)
        thinking = isThinking; val count = minOf(delta.length, Hub.MAX_TEXT - text.length)
        if (count > 0) text.append(delta, 0, count)
        if (active == null) {
            val id = Ids.itemId()
            active = add(if (thinking) Item.Thinking(id, now, text.toString(), ThinkingStatus.RUNNING, now, null)
                else Item.Assistant(id, now, text.toString(), AssistantStatus.STREAMING, interim = false)).id
        } else if (count > 0) { dirty = true; schedule() }
    }
    fun accept(event: AdapterEvent, now: Long) {
        when (event) {
            is AdapterEvent.Text -> if (event.delta.isNotEmpty()) stream(event.delta, false, now)
            is AdapterEvent.Thinking -> stream(event.delta, true, now)
            AdapterEvent.ThinkingDone -> if (thinking) finish(now)
            is AdapterEvent.Commentary -> {
                val value = jsTrim(event.text).ifEmpty { return }
                finish(now); add(Item.Assistant(Ids.itemId(), now, value, AssistantStatus.DONE, interim = true))
            }
            is AdapterEvent.ToolStart -> {
                finish(now); val name = event.name.ifEmpty { "tool" }.take(200)
                val key = event.key.ifEmpty { "$name#${tools.size}" }
                tools[key] = add(Item.Tool(Ids.itemId(), now, name, ToolLabels.label(name), ToolLabels.chipDetail(event.detail), ToolStatus.RUNNING, now, null,
                    rukoo = ToolLabels.isRukooTool(name))).id
            }
            is AdapterEvent.ToolEnd -> {
                val item = (tools[event.key]?.let(find) as? Item.Tool)?.takeIf { it.status == ToolStatus.RUNNING } ?: return
                update(item.copy(status = if (event.error) ToolStatus.ERROR else ToolStatus.DONE, endedAt = now,
                    detail = event.detail?.takeIf { it.isNotEmpty() }?.let(ToolLabels::chipDetail) ?: item.detail))
            }
            is AdapterEvent.Error -> {
                finish(now); val err = Hub.toError(AgentErrorInfo(event.code, event.detail)).also { lastError = it }
                add(Item.Notice(Ids.itemId(), now, ErrorCodes.TEXT.getValue(err.code), err.detail, Tone.ERROR, err.code))
            }
            is AdapterEvent.Notice -> {
                val value = jsOneLine(event.text).take(500).ifEmpty { return }; finish(now)
                add(Item.Notice(Ids.itemId(), now, value, tone = event.tone, code = event.code,
                    params = event.params?.let { NoticeParams(it.title?.take(200)) }))
            }
            AdapterEvent.Usage -> Unit
        }
    }
}
internal class ConversationMail(private val mail: MailEngine) {
    fun headerId(v: String?): String = (v ?: "").trim().removePrefix("<").removeSuffix(">").lowercase()
    fun accountOf(id: String?): String? = id?.let { MessageIds.decode(it)?.accountId }
    suspend fun messageRef(input: MessageRef?): MessageRef? {
        if (input == null || input.id.isEmpty()) return null; val id = input.id.take(2000)
        // unsubscribe keeps the /unsubscribe command for the chat once the email is off screen; inReplyTo comes from Rukoo's own cache.
        val ref = MessageRef(id = id, messageId = input.messageId?.takeIf { it.isNotEmpty() }?.take(1000),
            accountId = input.accountId?.takeIf { it.isNotEmpty() }?.take(200), subject = input.subject.take(1000),
            from = input.from?.let { Address(it.name.take(200), it.address.take(320)) }, date = input.date?.takeIf { it != 0L },
            unsubscribe = input.unsubscribe)
        val cached = summaryOf(id) ?: return ref
        return ref.copy(messageId = ref.messageId ?: cached.messageId?.takeIf { it.isNotEmpty() }, subject = ref.subject.ifEmpty { cached.subject },
            from = ref.from ?: Address(cached.from.name, cached.from.address), date = ref.date ?: cached.date.takeIf { it != 0L },
            inReplyTo = cached.inReplyTo?.takeIf { it.isNotEmpty() }?.take(1000), accountId = ref.accountId ?: MessageIds.accountOf(id) ?: cached.accountId)
    }
    suspend fun summaryOf(id: String) = orNullUnlessCancelled { mail.summary(id) }
    data class ThreadEmail(val messageId: String?, val inReplyTo: String?, val references: List<String>, val date: Long)
    private fun threadIds(m: ThreadEmail): Set<String> =
        (listOf(m.messageId, m.inReplyTo) + m.references).map { headerId(it) }.filter { it.isNotEmpty() }.toSet()
    // tools.js earlierInThread: by headers only, within one account; mail that answers nothing starts its thread.
    suspend fun earlierInThread(m: ThreadEmail, accountId: String, known: List<ThreadEmail>): Set<String> {
        val self = headerId(m.messageId); val named = threadIds(m).filter { it != self }.toSet()
        val out = named.toMutableSet(); if (named.isEmpty() || m.date == 0L) return out
        fun older(r: ThreadEmail) {
            val mid = headerId(r.messageId); if (mid.isNotEmpty() && mid != self && r.date < m.date && threadIds(r).any(named::contains)) out += mid
        }
        val cached = recoverUnlessCancelled({ emptyList() }) { mail.listMessages(MailView(ViewKind.EVERYTHING, accountId)) }
        for (r in cached) older(ThreadEmail(r.messageId, r.inReplyTo, r.references, r.date))
        for (r in known) older(r)
        return out
    }
    fun chatEmails(chat: Conversation, account: String): List<ThreadEmail> {
        val first = chat.message ?: return emptyList(); return (sequenceOf(first) + chat.continued.asSequence().map { it.ref() })
            .filter { !it.messageId.isNullOrEmpty() && (it.accountId ?: accountOf(it.id)) == account }
            .map { ThreadEmail(it.messageId, it.inReplyTo, it.references.orEmpty(), it.date ?: 0) }.toList()
    }
    fun inThread(c: Conversation, earlier: Set<String>, account: String) = chatEmails(c, account).any { headerId(it.messageId) in earlier }
    suspend fun related(ref: MessageRef, conversations: () -> List<Conversation>): RelatedChat? {
        val id = ref.id; val cached = if (id.isNotEmpty()) summaryOf(id) else null
        val account = accountOf(id) ?: cached?.accountId ?: ref.accountId ?: return null
        val email = ThreadEmail(messageId = ref.messageId ?: cached?.messageId, inReplyTo = ref.inReplyTo ?: cached?.inReplyTo,
            references = ref.references?.takeIf { it.isNotEmpty() } ?: cached?.references.orEmpty(), date = ref.date?.takeIf { it != 0L } ?: cached?.date ?: 0)
        val chats = conversations(); val earlier = earlierInThread(email, account, chats.flatMap { chatEmails(it, account) })
        if (earlier.isEmpty()) return null
        val best = chats.filter { inThread(it, earlier, account) }.maxByOrNull { it.updatedAt } ?: return null
        val m = best.message ?: return null; return RelatedChat(best.id, best.agent, best.title, best.updatedAt, m.subject, m.from, m.date)
    }
    data class Known(val account: String, val full: FullMessage?, val email: ThreadEmail)
    suspend fun threadEmail(id: String): Known? {
        val cached = summaryOf(id) ?: return null; val account = accountOf(id) ?: return null
        val full = fullOf(id)
        return Known(account, full, ThreadEmail(full?.messageId ?: cached.messageId, full?.inReplyTo ?: cached.inReplyTo,
            full?.references ?: cached.references, full?.date ?: cached.date))
    }
    suspend fun fullOf(id: String): FullMessage? = orNullUnlessCancelled { mail.fullMessage(id) }
    fun sameEmail(aId: String, aMessageId: String?, b: MessageRef): Boolean =
        if (!aMessageId.isNullOrEmpty() && !b.messageId.isNullOrEmpty()) headerId(aMessageId) == headerId(b.messageId) else aId == b.id
    // Past 20 the oldest emails the agent has had go; one it hasn't had yet stays until a message takes it.
    fun pruneContinued(list: List<ContinuedRef>): List<ContinuedRef> {
        val out = list.toMutableList(); var i = 0
        while (out.size > Hub.MAX_CONTINUED && i < out.size) if (out[i].pending) i++ else out.removeAt(i)
        return out
    }
    fun threadHeaders(full: FullMessage): Pair<String?, List<String>> =
        full.inReplyTo?.takeIf { it.isNotEmpty() }?.take(1000) to full.references.takeLast(Hub.MAX_REFERENCES).map { it.take(1000) }.filter { it.isNotEmpty() }
    // hub.js locate(): the stored id while it holds that email, else its one clear copy by Message-ID in the account, or none.
    suspend fun locate(id: String, header: String?, accountId: String?): String? {
        val cached = if (id.isNotEmpty()) summaryOf(id) else null
        if (cached != null && (header.isNullOrEmpty() || cached.messageId.isNullOrEmpty() || headerId(cached.messageId) == headerId(header))) return id
        if (header.isNullOrEmpty()) return null; val account = accountId ?: accountOf(id)
        val folder = MessageIds.decode(id)?.folder
        val copies = recoverUnlessCancelled({ emptyList() }) { mail.findByMessageId(header, account) }.filter { account == null || it.accountId == account }
        val live = copies.filter { it.role != FolderRole.ALL }; live.filter { it.folder == folder }.singleOrNull()?.let { return it.id }
        if (account != null)
            recoverUnlessCancelled({ e -> AppLog.w("Hub", "finding a moved email failed", e) }) { mail.findMoved(account, header, folder)?.let { return it } }
        if (live.size > 1) return null; return (live.firstOrNull() ?: copies.firstOrNull())?.id
    }
}
internal class AgentDirectory(private val settings: AgentSettingsStore, private val strings: HubStrings, private val includeFake: Boolean,
    private val scope: CoroutineScope, private val dispatcher: CoroutineDispatcher, private val clock: Clock, private val lock: Any,
    private val adapterFor: (String) -> AgentAdapter?) {
    private class Cached<T>(val at: Long, val value: T?, val pending: Deferred<T>?)
    private val modelLists = HashMap<String, Cached<ModelOptions>>()
    private val skillLists = HashMap<String, Cached<OwnSkills>>(); private val statuses = HashMap<String, AgentStatus>()
    private val statusRound = HashMap<String, Int>(); private val _agents = MutableStateFlow(descriptors(settings.current()))
    val agents = _agents.asStateFlow()
    private inline fun <T> locked(block: () -> T) = synchronized(lock, block)
    fun effortsFor(agent: String, model: String?): List<String>? {
        val list = modelLists[agent]?.value?.takeIf { it.error == null } ?: return null
        return if (model == null) list.efforts else list.models.firstOrNull { it.id == model }?.efforts ?: list.custom
    }
    private fun known(agent: String) = agent.also { if (!AgentIds.isKnown(it)) throw AgentException(ErrorCodes.INVALID, "unknown agent") }
    suspend fun models(agent: String, refresh: Boolean): ModelOptions =
        cachedList(modelLists, known(agent), refresh, Hub.MODELS_TTL_MS, Hub.MODELS_RETRY_MS, { it.error != null }) { loadModels(agent, refresh) }
    suspend fun ownSkills(agent: String, refresh: Boolean): OwnSkills =
        cachedList(skillLists, known(agent), refresh, Hub.OWN_SKILLS_TTL_MS, Hub.OWN_SKILLS_RETRY_MS, { it.error != null }) { loadOwnSkills(agent, refresh) }
    // Good for its TTL, reloaded sooner on refresh or after a failure; one load at a time per agent, dropped by a settings change.
    private suspend fun <T : Any> cachedList(lists: HashMap<String, Cached<T>>, agent: String, refresh: Boolean, ttl: Long, retry: Long,
        failed: (T) -> Boolean, load: suspend () -> T): T {
        val pending = locked {
            val entry = lists[agent]; entry?.pending?.let { return@locked it }
            val value = entry?.value; if (value != null && clock.now() - entry.at < (if (refresh || failed(value)) retry else ttl)) return value
            // The list before stays in use (effortsFor) until the new one is in.
            scope.async(dispatcher, start = CoroutineStart.LAZY) { load() }.also { lists[agent] = Cached(entry?.at ?: 0, value, it) }
        }
        pending.start()
        val value = try { pending.await() } catch (e: Throwable) {
            // A failed load isn't kept, or every later call would fail too; a caller cancelled while it runs leaves it for the others.
            if (pending.isCompleted) locked { lists[agent]?.takeIf { it.pending === pending }?.let { lists[agent] = Cached(it.at, it.value, null) } }
            throw e
        }
        locked { if (lists[agent]?.pending === pending) lists[agent] = Cached(clock.now(), value, null) }; return value
    }
    private suspend fun <T> timed(ms: Long, block: suspend CoroutineScope.() -> T): T =
        try { withTimeout(ms, block) } catch (e: TimeoutCancellationException) { throw AgentException(ErrorCodes.TIMEOUT, "no answer after $ms ms") }
    private fun adapterOrThrow(agent: String, what: String): AgentAdapter = adapterFor(agent)
        ?: throw if (!configured(agent)) AgentException(ErrorCodes.NOT_CONFIGURED, "$agent is not set up")
            else AgentException(ErrorCodes.UNKNOWN, "$agent cannot list its $what")
    private suspend fun loadModels(agent: String, refresh: Boolean): ModelOptions {
        val settingsModel = settingsModel(agent).trim()
        val result = recoverUnlessCancelled({ Result.failure(it) }) {
            val adapter = adapterOrThrow(agent, "models"); Result.success(timed(Hub.MODELS_TIMEOUT_MS) { adapter.models(refresh) })
        }
        val res = result.getOrNull(); val error = result.exceptionOrNull()?.let(::toError) ?: res?.error?.let(::toError)
        val models = mutableListOf<ModelOption>()
        for (m in res?.models.orEmpty()) {
            if (models.size >= Hub.MAX_MODELS) break; val id = Hub.cleanModel(m.id, strict = false) ?: continue
            if (models.any { it.id == id }) continue
            models += ModelOption(id = id, label = m.label.ifEmpty { id }.take(120), group = m.group?.takeIf { it.isNotEmpty() }?.take(80),
                tag = m.tag?.takeIf { it.isNotEmpty() }?.take(120), route = m.route, isDefault = m.isDefault, efforts = cleanEfforts(m.efforts),
                defaultEffort = m.defaultEffort.takeIf { it in ModelOptions.EFFORTS }.orEmpty())
        }
        val custom = cleanEfforts(res?.custom.orEmpty())
        // A model in Settings that the agent doesn't list is still the default; a computer's list names its own.
        if (settingsModel.isNotEmpty() && models.none { it.id == settingsModel }) models.add(0, ModelOption(settingsModel, settingsModel, efforts = custom))
        val own = if (settingsModel.isNotEmpty()) models.firstOrNull { it.id == settingsModel } else null
        return ModelOptions(agent = agent, models = models, efforts = own?.efforts ?: cleanEfforts(res?.efforts.orEmpty()), custom = custom,
            defaultModel = settingsModel.ifEmpty { res?.defaultModel.orEmpty() }, error = error)
    }
    private suspend fun loadOwnSkills(agent: String, refresh: Boolean): OwnSkills = recoverUnlessCancelled({ OwnSkills(agent, emptyList(), toError(it)) }) {
        if (!agentEnabled(agent)) throw AgentException(ErrorCodes.DISABLED, "$agent is turned off")
        val adapter = adapterOrThrow(agent, "skills")
        OwnSkills(agent, OwnSkillMentions.cleanList(timed(Hub.OWN_SKILLS_TIMEOUT_MS) { adapter.skills(refresh) }), null)
    }
    fun agentEnabled(agent: String, s: AgentSettings = settings.current()): Boolean = when (agent) {
        AgentIds.CLARK -> s.clark.enabled; AgentIds.OPENCLAW -> s.openclaw.enabled
        AgentIds.FAKE -> includeFake
        else -> AgentIds.parseComputer(agent)?.let { (pairing, program) ->
            s.computer(pairing)?.let { if (program == ComputerProgram.CLAUDE) it.claudeEnabled else it.codexEnabled }
        } ?: false
    }
    fun configured(agent: String): Boolean = settings.current().let { s ->
        when (agent) {
            AgentIds.CLARK -> s.clark.configured; AgentIds.OPENCLAW -> s.openclaw.configured
            AgentIds.FAKE -> includeFake
            else -> AgentIds.parseComputer(agent)?.let { s.computer(it.first) } != null
        }
    }
    private fun settingsModel(agent: String): String =
        if (agent == AgentIds.CLARK) settings.current().clark.model else if (agent == AgentIds.OPENCLAW) settings.current().openclaw.model else ""
    fun agentName(agent: String): String = when (agent) {
        AgentIds.CLARK -> settings.current().clark.name.ifEmpty { "Hermes" }
        AgentIds.OPENCLAW -> "OpenClaw"; AgentIds.FAKE -> strings.fakeName
        else -> when (AgentIds.parseComputer(agent)?.second) { ComputerProgram.CLAUDE -> "Claude"; ComputerProgram.CODEX -> "Codex"; null -> agent }
    }
    private fun agentIds(s: AgentSettings): List<String> = buildList {
        add(AgentIds.CLARK); add(AgentIds.OPENCLAW)
        for (c in s.computers) for (p in listOf(ComputerProgram.CLAUDE, ComputerProgram.CODEX)) add(AgentIds.computer(c.pairingId, p))
        if (includeFake) add(AgentIds.FAKE)
    }
    private fun descriptors(s: AgentSettings): List<AgentDescriptor> = agentIds(s).map { id ->
        val enabled = agentEnabled(id, s)
        val status = if (!enabled) AgentStatus(AgentState.DISABLED) else statuses[id] ?: AgentStatus(AgentState.CHECKING)
        when (id) {
            AgentIds.CLARK -> AgentDescriptor(id, AgentKind.HERMES, s.clark.name.ifEmpty { "Hermes" }, "", enabled, status)
            AgentIds.OPENCLAW -> AgentDescriptor(id, AgentKind.OPENCLAW, "OpenClaw", "", enabled, status)
            AgentIds.FAKE -> AgentDescriptor(id, AgentKind.FAKE, strings.fakeName, "", enabled, status)
            else -> {
                val (pairing, program) = AgentIds.parseComputer(id)!!; val name = s.computer(pairing)?.name.orEmpty()
                val claude = program == ComputerProgram.CLAUDE
                AgentDescriptor(id, if (claude) AgentKind.CLAUDE else AgentKind.CODEX, if (claude) "Claude Code" else "Codex", strings.onComputer(name),
                    enabled, status)
            }
        }
    }
    private fun publishAgents() { _agents.value = synchronized(lock) { descriptors(settings.current()) } }
    fun configChanged() {
        locked { modelLists.clear(); skillLists.clear() }
        publishAgents(); scope.launch(dispatcher) { refreshStatus(force = true) }
    }
    private suspend fun agentStatus(id: String, force: Boolean): AgentStatus {
        if (!agentEnabled(id)) return AgentStatus(AgentState.DISABLED)
        val a = adapterFor(id) ?: return if (!configured(id)) unconfigured(id) else AgentStatus(AgentState.UNKNOWN, "adapter not available")
        return recoverUnlessCancelled({ e -> AgentStatus(AgentState.UNKNOWN, (if (e is AgentException) e.detail else toError(e).detail).take(300)) }) {
            val s = timed(Hub.STATUS_TIMEOUT_MS) { a.status(force) }
            AgentStatus(if (s.state == AgentState.CHECKING) AgentState.UNKNOWN else s.state, s.detail.take(300))
        }
    }
    private fun unconfigured(id: String): AgentStatus {
        val s = settings.current()
        return AgentStatus(AgentState.UNCONFIGURED, when (id) {
            AgentIds.CLARK -> if (s.clark.url.isBlank()) "No server URL" else "No API key"
            AgentIds.OPENCLAW -> if (s.openclaw.url.isBlank()) "No gateway URL" else "No gateway token"
            else -> ""
        })
    }
    // A forced probe asks with the settings as they are now, so an older probe answering after it is dropped.
    suspend fun probeStatus(id: String, force: Boolean): Boolean {
        val round = locked { if (force) statusRound[id] = (statusRound[id] ?: 0) + 1; statusRound[id] ?: 0 }
        val s = agentStatus(id, force); val changed = locked { (statusRound[id] ?: 0) == round && statuses.put(id, s) != s }
        if (changed) publishAgents()
        return changed
    }
    suspend fun refreshStatus(force: Boolean = false) { coroutineScope { agentIds(settings.current()).map { async { probeStatus(it, force) } }.awaitAll() } }
    fun refreshAgents() { scope.launch(dispatcher) { refreshStatus() } }
    suspend fun test(agent: String): AgentStatus { probeStatus(agent, force = true); return locked { statuses[agent] } ?: AgentStatus() }
}
