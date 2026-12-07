package nl.bvdm.rukoo.ui

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.NotificationManager.IMPORTANCE_HIGH
import android.app.NotificationManager.IMPORTANCE_MIN
import android.content.Context
import java.io.File
import java.io.IOException
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.nullable
import nl.bvdm.rukoo.R
import nl.bvdm.rukoo.core.*
import nl.bvdm.rukoo.core.Clock
import nl.bvdm.rukoo.mail.compose.RichDoc
import nl.bvdm.rukoo.mail.compose.RichText
import nl.bvdm.rukoo.mail.model.*
import nl.bvdm.rukoo.mail.model.Address

/** [draftedIn]: the chat whose agent wrote the text, cleared with [draftedBy] on user edits; [editedAgent]: "Drafted by {name} · edited". */
@Serializable data class ComposerState(val id: String = Ids.uuid(), val accountId: String? = null, val from: Address? = null,
    val to: List<Address> = emptyList(), val cc: List<Address> = emptyList(), val bcc: List<Address> = emptyList(),
    val subject: String = "", val body: String = "", val quote: String = "", val replyKind: ReplyKind = ReplyKind.NEW,
    val sourceMessageId: String? = null, val inReplyTo: String? = null, val references: List<String> = emptyList(),
    val attachments: List<OutgoingAttachment> = emptyList(), val draftedBy: String? = null, val dirty: Boolean = false,
    val draftedIn: String? = null, val quoteExcluded: Boolean = false, val editedAgent: String? = null, val savedAt: Long = 0,
    val typed: Map<String, String> = emptyMap(), val signatureExcluded: Boolean = false, val draftId: String? = null,
    val rebind: PendingRebind? = null, val bodyHtml: String? = null) {
    /** [bodyHtml] while it still holds [body]'s words: code that only sets [body] leaves an older HTML behind that must not be sent or shown. */
    fun richHtml(): String? = bodyHtml?.takeIf { RichText.sameText(RichText.plain(RichText.parse(it)), body) }
    fun richDoc(): RichDoc = richHtml()?.let(RichText::parse) ?: RichText.fromText(body)
}
/** A save replaced the stored draft [from] with [to], but the attachments that came from [from] couldn't be pointed at [to] yet. */
@Serializable data class PendingRebind(val from: String, val to: String, val saved: List<OutgoingAttachment>)
/** The single composer, shared by the UI and the agent tools (write_draft, get_draft): an open draft survives folding and the activity going away. */
class ComposerController(private val file: File? = null, scope: CoroutineScope? = null, private val io: CoroutineDispatcher = Dispatchers.IO,
    private val clock: Clock = Clock.System) {
    private val _state = MutableStateFlow(file?.let { restore(it) })
    val state: StateFlow<ComposerState?> = _state.asStateFlow()
    private val _savedAt = MutableStateFlow<Long?>(null)
    val savedAt: StateFlow<Long?> = _savedAt.asStateFlow()
    // What the composer held right before an agent's draft replaced it, keyed by that draft's id so Undo never restores over another draft.
    private var beforeAgent: Pair<String, ComposerState?>? = null
    private var beforeAgentAt = 0L
    init {
        // collectLatest lets a running write finish before the next state is handled, so a close during a write still deletes the file.
        if (file != null && scope != null) scope.launch {
            _state.collectLatest { draft -> if (draft != null) delay(SAVE_DELAY_MS)
                try {
                    withContext(io) { if (draft == null) file.delete() else JsonFiles.write(file, ComposerState.serializer(), draft) }
                    _savedAt.value = if (draft == null) null else System.currentTimeMillis()
                } catch (e: IOException) { AppLog.w(TAG, "could not save the open draft", e) }
            }
        }
    }
    private fun restore(file: File): ComposerState? = runCatching { JsonFiles.read(file, ComposerState.serializer().nullable, null) }.getOrNull()
    fun current(): ComposerState? = _state.value
    val isOpen: Boolean get() = _state.value != null
    fun open(draft: ComposerState = ComposerState()): String {
        remember(_state.value, draft); _state.value = draft
        return draft.id
    }
    fun update(transform: (ComposerState) -> ComposerState) {
        var before: ComposerState? = null; var after: ComposerState? = null
        _state.update { current -> before = current; current?.let(transform).also { after = it } }
        after?.let { remember(before, it) }
    }
    // When the agent rewrites its own draft, the first snapshot stays: Undo goes back to before the agent, not to its earlier version.
    private fun remember(before: ComposerState?, after: ComposerState) {
        if (after.draftedBy == null) return
        val agentsOwn = before != null && before.id == after.id && before.draftedBy != null
        if (agentsOwn && (beforeAgent?.first == after.id || (before!!.body == after.body && before.bodyHtml == after.bodyHtml))) return
        beforeAgent = after.id to before; beforeAgentAt = clock.now()
    }
    fun undoAgentDraft(): Boolean = undoAgentDraftSince() != null
    /** [undoAgentDraft], returning when the undone writes started; 0 without a snapshot (a draft restored after a restart): every write. */
    fun undoAgentDraftSince(): Long? {
        val current = _state.value ?: return null
        if (current.draftedBy == null && current.editedAgent == null) return null
        val snapshot = beforeAgent?.takeIf { it.first == current.id }; val since = if (snapshot != null) beforeAgentAt else 0L
        beforeAgent = null
        _state.value = snapshot?.second ?: current.copy(body = "", bodyHtml = null, draftedBy = null, editedAgent = null, dirty = true)
        return since
    }
    fun close() { beforeAgent = null; _state.value = null }
    companion object {
        const val FILE_NAME = "composer.json"
        private const val SAVE_DELAY_MS = 400L; private const val TAG = "Composer"
    }
}
data class MailtoFields(val to: List<Address> = emptyList(), val cc: List<Address> = emptyList(), val bcc: List<Address> = emptyList(),
    val subject: String = "", val body: String = "") {
    fun toComposer(): ComposerState = ComposerState(to = to, cc = cc, bcc = bcc, subject = subject, body = body)
}
/** mailto: links (RFC 6068), ported from desktop's src/main/mailto.js. */
object Mailto {
    private const val MAX_RECIPIENTS = 100
    private val ESCAPES = Regex("(?:%[0-9a-fA-F]{2})+")
    private val PARTS = Regex("(?:\"[^\"]*\"|<[^>]*>|[^,])+")
    private val NAMED = Regex("^(.*?)<([^>]+)>$")
    fun isMailto(url: String?): Boolean = url?.startsWith("mailto:", ignoreCase = true) == true
    // A malformed escape stays as it is instead of dropping the link; "+" stays a plus (not a form encoding).
    private fun decode(text: String): String = UriComponent.decode(text) ?: ESCAPES.replace(text) { UriComponent.decode(it.value) ?: it.value }
    private fun addresses(text: String): List<Address> = PARTS.findAll(text).mapNotNull { match ->
        val item = match.value.trim().ifEmpty { return@mapNotNull null }
        val named = NAMED.find(item)
        val address = (named?.groupValues?.get(2) ?: item).trim().ifEmpty { return@mapNotNull null }
        Address(named?.groupValues?.get(1)?.trim()?.removeSurrounding("\"").orEmpty(), address)
    }.toList()
    fun parse(url: String?): MailtoFields {
        if (!isMailto(url)) return MailtoFields()
        val rest = url!!.substring("mailto:".length).substringBefore('#')
        val q = rest.indexOf('?')
        val to = addresses(decode(if (q < 0) rest else rest.substring(0, q))).toMutableList()
        val cc = mutableListOf<Address>(); val bcc = mutableListOf<Address>()
        var subject = ""; var body = ""
        if (q >= 0) for (pair in rest.substring(q + 1).split('&')) {
            val eq = pair.indexOf('=')
            val name = decode(if (eq < 0) pair else pair.substring(0, eq)).lowercase()
            val value = decode(if (eq < 0) "" else pair.substring(eq + 1))
            when (name) {
                "to" -> to += addresses(value)
                "cc" -> cc += addresses(value)
                "bcc" -> bcc += addresses(value)
                // The first subject and body count; RFC 6068 leaves repeats undefined.
                "subject" -> if (subject.isEmpty()) subject = value
                "body" -> if (body.isEmpty()) body = value
            }
        }
        return MailtoFields(to.take(MAX_RECIPIENTS), cc.take(MAX_RECIPIENTS), bcc.take(MAX_RECIPIENTS), subject, body.replace(Regex("\r\n?"), "\n"))
    }
    fun withExtras(fields: MailtoFields, to: Array<String>? = null, cc: Array<String>? = null, bcc: Array<String>? = null,
        subject: String? = null, text: String? = null): MailtoFields {
        fun join(list: List<Address>, extra: Array<String>?): List<Address> =
            (list + extra.orEmpty().flatMap { addresses(it) }).distinctBy { it.address.lowercase() }.take(MAX_RECIPIENTS)
        return fields.copy(to = join(fields.to, to), cc = join(fields.cc, cc), bcc = join(fields.bcc, bcc),
            subject = fields.subject.ifEmpty { subject.orEmpty() }, body = fields.body.ifEmpty { text.orEmpty().replace(Regex("\r\n?"), "\n") })
    }
}
/** What the user sees, for the agent tools (get_context) and the bridge's `rukoo/hello` (desktop hub.view(), spec 1 §5.5). */
data class Screen(val view: MailView = MailView.AllInboxes, val openMessageId: String? = null, val selectedIds: List<String> = emptyList(),
    val composer: ComposerState? = null, val chatConversationId: String? = null, val foreground: Boolean = false, val lastInteractionAt: Long = 0,
    val leftForegroundAt: Long = 0, val chatWorkspace: String? = null, val chatRoom: String? = null)
class ScreenState(private val clock: Clock = Clock.System) {
    private val _state = MutableStateFlow(Screen())
    val state: StateFlow<Screen> = _state.asStateFlow()
    val current: Screen get() = _state.value
    fun update(transform: (Screen) -> Screen) = _state.update(transform)
    fun touched() = _state.update { it.copy(lastInteractionAt = clock.now()) }
    fun setForeground(foreground: Boolean) = _state.update { s -> clock.now().let { now ->
        if (foreground) s.copy(foreground = true, lastInteractionAt = now) else s.copy(foreground = false, leftForegroundAt = now) } }
    /** The bridge's idle (design.md "Decisions"): 0 on screen, else whole seconds since leaving the foreground, so it can pick the device used last. */
    fun idleSeconds(): Long = _state.value.let { s ->
        if (s.foreground) 0 else if (s.leftForegroundAt == 0L) NEVER_USED_IDLE else ((clock.now() - s.leftForegroundAt) / 1000).coerceAtLeast(0)
    }
    companion object {
        const val NEVER_USED_IDLE = 365L * 24 * 3600 // Not used since the process started: calls without a chat go to a computer.
    }
}
object Notifications {
    const val CHANNEL_MAIL = "mail"; const val CHANNEL_AGENTS = "agents"
    const val CHANNEL_SERVICE = "service"; const val CHANNEL_CHAT = "chat"
    const val SERVICE_NOTIFICATION_ID = 1
    fun createChannels(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        fun channel(id: String, name: Int, desc: Int, importance: Int) =
            NotificationChannel(id, context.getString(name), importance).apply { description = context.getString(desc) }
        manager.createNotificationChannels(listOf(
            channel(CHANNEL_MAIL, R.string.notification_channel_mail, R.string.notification_channel_mail_description, NotificationManager.IMPORTANCE_DEFAULT),
            channel(CHANNEL_AGENTS, R.string.notification_channel_agents, R.string.notification_channel_agents_description, IMPORTANCE_HIGH),
            channel(CHANNEL_SERVICE, R.string.notification_channel_service, R.string.notification_channel_service_description, IMPORTANCE_MIN)
                .apply { setShowBadge(false) },
            channel(CHANNEL_CHAT, R.string.notification_channel_chat, R.string.notification_channel_chat_description, IMPORTANCE_HIGH)))
    }
}
