@file:OptIn(ExperimentalSerializationApi::class)

package nl.bvdm.rukoo.agents.model

import kotlinx.serialization.*
import kotlinx.serialization.descriptors.*
import kotlinx.serialization.encoding.*
import kotlinx.serialization.json.*
import nl.bvdm.rukoo.core.RukooJson
import nl.bvdm.rukoo.mail.model.Address
import nl.bvdm.rukoo.mail.model.MessagePin
object AgentIds {
    const val CLARK = "clark"; const val OPENCLAW = "openclaw"
    const val FAKE = "fake"; private const val COMPUTER = "computer:"
    fun computer(pairingId: String, program: ComputerProgram) = "$COMPUTER$pairingId:${program.wire}"
    fun parseComputer(agent: String): Pair<String, ComputerProgram>? {
        val parts = agent.takeIf { it.startsWith(COMPUTER) }?.removePrefix(COMPUTER)?.split(':')?.takeIf { it.size == 2 && it[0].isNotEmpty() } ?: return null
        return ComputerProgram.entries.firstOrNull { it.wire == parts[1] }?.let { parts[0] to it }
    }
    fun isKnown(agent: String) = agent == CLARK || agent == OPENCLAW || agent == FAKE || parseComputer(agent) != null
}
enum class ComputerProgram(val wire: String) { CLAUDE("claude"), CODEX("codex") }
@Serializable enum class AgentState { // desktop's agent states (hub.js:44), plus CHECKING while the first probe runs
    @SerialName("ready") READY, @SerialName("offline") OFFLINE, @SerialName("unconfigured") UNCONFIGURED, @SerialName("disabled") DISABLED,
    @SerialName("missing") MISSING, @SerialName("unauthorized") UNAUTHORIZED, @SerialName("unknown") UNKNOWN, @SerialName("checking") CHECKING,
}
@Serializable data class AgentStatus(val state: AgentState = AgentState.UNKNOWN, val detail: String = "")
enum class AgentKind { HERMES, OPENCLAW, CLAUDE, CODEX, FAKE }
data class AgentDescriptor(val id: String, val kind: AgentKind, val name: String, val subtitle: String = "",
    val enabled: Boolean = true, val status: AgentStatus = AgentStatus(AgentState.CHECKING))
@Serializable
data class ModelOption(val id: String, val label: String = id, val group: String? = null, val tag: String? = null, val route: Boolean = false,
    val isDefault: Boolean = false, val efforts: List<String> = emptyList(), val defaultEffort: String = "")
@Serializable data class ModelOptions(val agent: String, val models: List<ModelOption> = emptyList(), val efforts: List<String> = emptyList(),
    val custom: List<String> = emptyList(), val defaultModel: String = "", val error: AgentErrorInfo? = null) {
    companion object { val EFFORTS = listOf("minimal", "low", "medium", "high", "xhigh", "max", "ultra") } // desktop's config.js:15
}
@Serializable data class OwnSkill(val name: String, val description: String = "", val scope: String? = null)
@Serializable data class OwnSkills(val agent: String, val skills: List<OwnSkill> = emptyList(), val error: AgentErrorInfo? = null)
data class RukooSkill(val name: String, val description: String, val source: String, val body: String)
data class ApprovalRequest(val title: String, val detail: String = "", val fields: List<ApprovalField> = emptyList(),
    val choices: List<ApprovalChoice> = emptyList(), val source: String, val kind: ApprovalKind = ApprovalKind.RUNTIME,
    val key: String? = null, val mail: MailApproval? = null, val tool: ApprovalTool? = null)
@Serializable data class AgentErrorInfo(val code: String = ErrorCodes.UNKNOWN, val detail: String = "")
object ErrorCodes { // desktop's error codes (hub.js:59-73); the UI translates by code
    const val OFFLINE = "offline"; const val UNAUTHORIZED = "unauthorized"
    const val NOT_CONFIGURED = "not-configured"; const val NOT_INSTALLED = "not-installed"
    const val DISABLED = "disabled"; const val SPAWN_FAILED = "spawn-failed"
    const val BUSY = "busy"; const val WINDOW = "window"
    const val TIMEOUT = "timeout"; const val PROTOCOL = "protocol"
    const val RATE_LIMITED = "rate-limited"; const val STOPPED = "stopped"
    const val UNKNOWN = "unknown"; const val INVALID = "invalid"
    val TEXT = mapOf(OFFLINE to "Could not reach the agent.", UNAUTHORIZED to "The agent rejected the key or token.",
        NOT_CONFIGURED to "The agent is not set up yet.", NOT_INSTALLED to "The agent program was not found.", DISABLED to "The agent is turned off.",
        SPAWN_FAILED to "The agent program stopped unexpectedly.", BUSY to "The agent is still working on the previous message.",
        WINDOW to "Rukoo's window is closed.", TIMEOUT to "The agent did not respond in time.",
        PROTOCOL to "The agent sent something Rukoo did not understand.", RATE_LIMITED to "The agent is rate limited. Try again in a moment.",
        STOPPED to "Stopped.", UNKNOWN to "Something went wrong.")
}
@Serializable @JsonClassDiscriminator("type") sealed class AdapterEvent {
    @Serializable @SerialName("text") data class Text(val delta: String) : AdapterEvent()
    @Serializable @SerialName("commentary") data class Commentary(val text: String) : AdapterEvent()
    @Serializable @SerialName("thinking") data class Thinking(val delta: String) : AdapterEvent()
    @Serializable @SerialName("thinking-done") data object ThinkingDone : AdapterEvent()
    @Serializable @SerialName("tool-start") data class ToolStart(val key: String, val name: String, val detail: String = "") : AdapterEvent()
    @Serializable @SerialName("tool-end") data class ToolEnd(val key: String, val error: Boolean = false, val detail: String? = null) : AdapterEvent()
    @Serializable @SerialName("error") data class Error(val code: String = ErrorCodes.UNKNOWN, val detail: String = "") : AdapterEvent()
    @Serializable @SerialName("notice")
    data class Notice(val text: String, val tone: Tone = Tone.INFO, val code: String? = null, val params: NoticeParams? = null) : AdapterEvent()
    @Serializable @SerialName("usage") data object Usage : AdapterEvent()
}
@Serializable enum class TurnStatus { @SerialName("done") DONE, @SerialName("stopped") STOPPED, @SerialName("error") ERROR }
@Serializable
data class ApprovalCard(val title: String, val detail: String = "", val fields: List<ApprovalField> = emptyList(), val tool: ApprovalTool? = null,
    val choices: List<ApprovalChoice> = emptyList(), val source: String = "", val kind: ApprovalKind = ApprovalKind.RUNTIME)
@Serializable @JsonClassDiscriminator("type") sealed class HostEvent {
    @Serializable @SerialName("started") data class Started(val turnId: String, val conversationId: String = "", val agent: String = "") : HostEvent()
    @Serializable @SerialName("provider") data class Provider(val patch: Map<String, String> = emptyMap()) : HostEvent()
    @Serializable @SerialName("accepted") data object Accepted : HostEvent()
    @Serializable @SerialName("approval")
    data class Approval(val approvalId: String, val card: ApprovalCard, val status: ApprovalStatus = ApprovalStatus.PENDING,
        val decision: String? = null, val declinedBy: String? = null) : HostEvent()
    @Serializable @SerialName("approval-decided") data class ApprovalDecided(val approvalId: String, val decision: String) : HostEvent()
    @Serializable @SerialName("approval-expired") data class ApprovalExpired(val approvalId: String) : HostEvent()
    @Serializable @SerialName("start-over") data class StartOver(val requestId: String) : HostEvent()
    @Serializable @SerialName("done") data class Done(val status: TurnStatus = TurnStatus.DONE, val error: AgentErrorInfo? = null) : HostEvent()
    @Serializable @SerialName("ping") data object Ping : HostEvent()
    @Serializable @SerialName("gap") data object Gap : HostEvent()
}
data class HostLine(val seq: Long?, val event: AdapterEvent? = null, val host: HostEvent? = null)
object HostStream {
    private val HOST_TYPES = setOf("started", "provider", "accepted", "approval", "approval-decided", "approval-expired", "start-over", "done", "ping", "gap")
    private val ADAPTER_TYPES = setOf("text", "commentary", "thinking", "thinking-done", "tool-start", "tool-end", "error", "notice", "usage")
    fun parse(line: String): HostLine? { // null for a blank line, bad JSON or a type this version doesn't know (skipped, like desktop's cleanEvent)
        if (line.isBlank()) return null
        val obj = runCatching { RukooJson.parseToJsonElement(line) as? JsonObject }.getOrNull() ?: return null
        val type = (obj["type"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return null
        val seq = (obj["seq"] as? JsonPrimitive)?.longOrNull
        return runCatching {
            if (type in HOST_TYPES) HostLine(seq, host = RukooJson.decodeFromJsonElement(HostEvent.serializer(), obj))
            else if (type in ADAPTER_TYPES) HostLine(seq, event = RukooJson.decodeFromJsonElement(AdapterEvent.serializer(), obj)) else null
        }.getOrNull()
    }
}
@Serializable data class MessageRef(val id: String, val messageId: String? = null, val accountId: String? = null, val subject: String = "",
    val from: Address? = null, val date: Long? = null, val unsubscribe: Boolean = false, val inReplyTo: String? = null,
    val references: List<String>? = null)
@Serializable data class ContinuedRef(val id: String, val messageId: String? = null, val accountId: String? = null, val subject: String = "",
    val from: Address? = null, val date: Long? = null, val unsubscribe: Boolean = false, val inReplyTo: String? = null,
    val references: List<String>? = null, val at: Long = 0, val pending: Boolean = false) {
    fun ref() = MessageRef(id, messageId, accountId, subject, from, date, unsubscribe, inReplyTo, references)
    companion object {
        fun of(ref: MessageRef, at: Long, pending: Boolean) =
            ContinuedRef(ref.id, ref.messageId, ref.accountId, ref.subject, ref.from, ref.date, ref.unsubscribe, ref.inReplyTo, ref.references, at, pending)
    }
}
@Serializable
data class ChatFile(val id: String, val name: String, val file: String, val size: Long = 0, val type: String = "", val kind: String = "file", val at: Long = 0)
@Serializable enum class ConversationStatus { @SerialName("idle") IDLE, @SerialName("running") RUNNING, @SerialName("error") ERROR }
@Serializable enum class Origin { @SerialName("panel") PANEL, @SerialName("external") EXTERNAL }
@Serializable(with = UnreadSerializer::class)
enum class Unread { NONE, REPLY, ERROR }
object UnreadSerializer : KSerializer<Unread> { // desktop writes `false` for "nothing new" and `'reply'`/`'error'` otherwise
    override val descriptor = PrimitiveSerialDescriptor("nl.bvdm.rukoo.Unread", PrimitiveKind.STRING)
    override fun serialize(encoder: Encoder, value: Unread) = when {
        value != Unread.NONE -> encoder.encodeString(value.name.lowercase())
        encoder is JsonEncoder -> encoder.encodeJsonElement(JsonPrimitive(false))
        else -> encoder.encodeString("")
    }
    override fun deserialize(decoder: Decoder): Unread {
        val raw = if (decoder is JsonDecoder) (decoder.decodeJsonElement() as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return Unread.NONE
            else decoder.decodeString()
        return if (raw == "reply") Unread.REPLY else if (raw == "error") Unread.ERROR else Unread.NONE
    }
}
@Serializable data class Conversation(val id: String, val agent: String, val title: String = "", val message: MessageRef? = null,
    val origin: Origin = Origin.PANEL, val createdAt: Long = 0, val updatedAt: Long = createdAt,
    val status: ConversationStatus = ConversationStatus.IDLE, val model: String? = null, val effort: String? = null,
    val provider: Map<String, String> = emptyMap(), val notes: List<String> = emptyList(),
    val delivered: Boolean = false,
    val needsRecap: Boolean = false, val unread: Unread = Unread.NONE, val continued: List<ContinuedRef> = emptyList(),
    val files: List<ChatFile> = emptyList(), val items: List<Item> = emptyList())
@Serializable data class ConversationsFile(val version: Int = 1, val conversations: List<Conversation> = emptyList())
data class ConversationRow(val id: String, val agent: String, val title: String, val message: MessageRef?, val origin: Origin, val updatedAt: Long,
    val lastAt: Long, val status: ConversationStatus, val unread: Unread, val waiting: Boolean, val preview: String)
data class RelatedChat(val id: String, val agent: String, val title: String, val updatedAt: Long, val subject: String, val from: Address?, val date: Long?)
@Serializable enum class AssistantStatus { @SerialName("streaming") STREAMING, @SerialName("done") DONE, @SerialName("stopped") STOPPED }
@Serializable enum class ThinkingStatus { @SerialName("running") RUNNING, @SerialName("done") DONE }
@Serializable enum class ToolStatus { @SerialName("running") RUNNING, @SerialName("done") DONE, @SerialName("error") ERROR }
@Serializable
enum class ApprovalStatus { @SerialName("pending") PENDING, @SerialName("approved") APPROVED, @SerialName("denied") DENIED, @SerialName("expired") EXPIRED }
@Serializable enum class ApprovalKind { @SerialName("runtime") RUNTIME, @SerialName("proposal") PROPOSAL, @SerialName("mail") MAIL }
@Serializable enum class ChoiceKind { @SerialName("primary") PRIMARY, @SerialName("danger") DANGER, @SerialName("default") DEFAULT }
@Serializable enum class ToolKind {
    @SerialName("command") COMMAND, @SerialName("readFile") READ_FILE, @SerialName("changeFiles") CHANGE_FILES, @SerialName("web") WEB,
    @SerialName("mcp") MCP, @SerialName("permissions") PERMISSIONS, @SerialName("other") OTHER,
}
@Serializable enum class Tone { @SerialName("info") INFO, @SerialName("success") SUCCESS, @SerialName("error") ERROR }
@Serializable
enum class DraftMode { @SerialName("reply") REPLY, @SerialName("reply_all") REPLY_ALL, @SerialName("forward") FORWARD, @SerialName("new") NEW }
@Serializable enum class TaskStatus {
    @SerialName("proposed") PROPOSED, @SerialName("todo") TODO, @SerialName("running") RUNNING, @SerialName("done") DONE,
    @SerialName("failed") FAILED, @SerialName("skipped") SKIPPED,
}
@Serializable data class ShownFile(val id: String, val name: String, val size: Long = 0, val type: String = "", val kind: String = "file")
@Serializable // an email attached to a user message. Subject and sender come from Rukoo's cache, never from the UI
data class AttachedEmail(val id: String, val subject: String = "", val from: Address? = null, val messageId: String? = null, val accountId: String? = null)
@Serializable data class ApprovalField(val label: String, val value: String, val key: String? = null, val truncated: Int? = null)
@Serializable data class ApprovalTool(val name: String, val kind: ToolKind = ToolKind.OTHER, val server: String? = null, val tool: String? = null)
@Serializable data class ApprovalChoice(val id: String, val label: String, val kind: ChoiceKind = ChoiceKind.DEFAULT)
@Serializable data class MailApproval(val action: String, val ids: List<String>, val folder: String? = null, val pins: List<MessagePin> = emptyList())
@Serializable data class NoticeUndo(val kind: String = "move", val ids: List<String>)
@Serializable data class NoticeParams(val title: String? = null)
@Serializable // marks a notice that reports a mail action's outcome (tools.js:1505-1523); only these enter a recap
data class NoticeMail(val action: String, val count: Int = 0, val failed: Int = 0, val folder: String? = null, val mailed: Int? = null,
    val to: String? = null, val opened: Int? = null, val sender: String? = null)
@Serializable data class PlanTask(val id: String, val title: String = "", val detail: String = "", val system: String = "",
    val status: TaskStatus = TaskStatus.TODO, val url: String? = null, val owner: String = "", val due: String = "")
@Serializable
data class SourceRef(val title: String, val source: String = "", val snippet: String = "", val url: String? = null, val messageId: String? = null,
    val messageHeader: String? = null, val accountId: String? = null)
@Serializable @JsonClassDiscriminator("type") sealed class Item {
    abstract val id: String
    abstract val at: Long
    abstract fun stamped(id: String, at: Long): Item
    @Serializable @SerialName("user")
    data class User(override val id: String, override val at: Long, val text: String, val action: String? = null, val files: List<ShownFile>? = null,
        val emails: List<AttachedEmail>? = null) : Item() { override fun stamped(id: String, at: Long) = copy(id = id, at = at) }
    @Serializable @SerialName("assistant")
    data class Assistant(override val id: String, override val at: Long, val text: String, val status: AssistantStatus = AssistantStatus.DONE,
        val interim: Boolean = false) : Item() { override fun stamped(id: String, at: Long) = copy(id = id, at = at) }
    @Serializable @SerialName("thinking")
    data class Thinking(override val id: String, override val at: Long, val text: String = "", val status: ThinkingStatus = ThinkingStatus.RUNNING,
        val startedAt: Long = at, val endedAt: Long? = null) : Item() { override fun stamped(id: String, at: Long) = copy(id = id, at = at) }
    @Serializable @SerialName("tool")
    data class Tool(override val id: String, override val at: Long, val name: String, val label: String = name, val detail: String = "",
        val status: ToolStatus = ToolStatus.RUNNING, val startedAt: Long = at, val endedAt: Long? = null,
        val rukoo: Boolean = false) : Item() { override fun stamped(id: String, at: Long) = copy(id = id, at = at) }
    @Serializable @SerialName("approval")
    data class Approval(override val id: String, override val at: Long, val title: String, val detail: String = "",
        val fields: List<ApprovalField> = emptyList(), val tool: ApprovalTool? = null, val choices: List<ApprovalChoice> = emptyList(),
        val status: ApprovalStatus = ApprovalStatus.PENDING, val decision: String? = null, val declinedBy: String? = null,
        val source: String = "rukoo", val kind: ApprovalKind = ApprovalKind.RUNTIME,
        val mail: MailApproval? = null) : Item() { override fun stamped(id: String, at: Long) = copy(id = id, at = at) }
    @Serializable @SerialName("notice")
    data class Notice(override val id: String, override val at: Long, val text: String, val detail: String? = null, val tone: Tone = Tone.INFO,
        val code: String? = null, val undo: NoticeUndo? = null, val params: NoticeParams? = null,
        val mail: NoticeMail? = null) : Item() { override fun stamped(id: String, at: Long) = copy(id = id, at = at) }
    @Serializable @SerialName("draft")
    data class Draft(override val id: String, override val at: Long, val mode: DraftMode = DraftMode.NEW, val to: List<Address> = emptyList(),
        val subject: String = "", val summary: String = "", val messageRef: String? = null, val composerKey: String? = null,
        val undone: Boolean = false, val draftId: String? = null) : Item() { override fun stamped(id: String, at: Long) = copy(id = id, at = at) }
    @Serializable @SerialName("plan") data class Plan(override val id: String, override val at: Long, val planId: String, val title: String = "",
        val tasks: List<PlanTask> = emptyList()) : Item() { override fun stamped(id: String, at: Long) = copy(id = id, at = at) }
    @Serializable @SerialName("sources") data class Sources(override val id: String, override val at: Long, val title: String = "",
        val sources: List<SourceRef> = emptyList()) : Item() { override fun stamped(id: String, at: Long) = copy(id = id, at = at) }
}
data class QuickAction(val key: String, val icon: String, val prompt: String, val label: String? = null, val description: String? = null,
    val needsEmail: Boolean = true, val needsUnsubscribe: Boolean = false, val custom: Boolean = false, val hidden: Boolean = false,
    val always: Boolean = false) {
    val slash: String get() = "/$key"
    val action: String get() = if (custom) "shortcut" else key
    fun applies(emailOpen: Boolean, unsubscribe: Boolean): Boolean = // desktop's applies() (actions.js:136-151)
        if (custom) always || emailOpen else if (!emailOpen) !needsEmail else if (needsUnsubscribe) unsubscribe else needsEmail
    companion object {
        val BUILT_IN: List<QuickAction> = listOf(QuickAction("reply", "mail", // Rukoo's actions in desktop order, prompts verbatim
                "Draft a reply to this email in my voice, in the language of the email. First gather what you need: earlier mail with this person (search_mail), your memory, my notes and any other system you can reach. Then put the reply in the composer with write_draft. Keep it short. Afterwards tell me in one or two sentences what you assumed or left open."),
            QuickAction("brief", "search",
                "Before I reply: who is this, what is our history and what do I need to know or decide? Search my other mail, your memory, my notes and the other systems you can reach. Show the most useful sources with show_sources, then give me a short brief. Do not change anything."),
            QuickAction("tasks", "list",
                "Extract the follow-up actions from this email, with owner and due date where you can tell. Show them with show_plan. Then propose adding them to my task system with propose_action. Do not create anything until I approve."),
            QuickAction("team", "arrow-right",
                "Who on my team should know about this? Instead of forwarding the email, write a short message for the right channel (Slack, Mattermost, WhatsApp, Telegram or whatever you use for them) with the key points and the Message-ID so they can find it. Propose it with propose_action and only send it after I approve."),
            QuickAction("update", "layers",
                "Record this email where it belongs: CRM contact or deal, my notes, Linear, Todoist or anything else you manage for me. Show the planned updates with show_plan and propose each one with propose_action. After I approve, do it and update the plan with links."),
            QuickAction("unsubscribe", "x",
                "Unsubscribe me from this sender with mail_action (action \"unsubscribe\"), and propose archiving their other mail in my inbox with mail_action.",
                needsUnsubscribe = true),
            QuickAction("summary", "sparkle",
                "Summarize this email and its thread in at most three bullets, then tell me whether it needs a reply from me and by when."),
            QuickAction("triage", "clock",
                "Look at my inbox across all accounts with search_mail and tell me what needs my attention today, most urgent first, with one line per email. Show the emails as sources with show_sources (use the message ids).",
                needsEmail = false))
    }
}
