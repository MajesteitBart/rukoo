package nl.bvdm.rukoo.agents

import android.content.Context
import java.io.File
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import kotlinx.serialization.json.*
import nl.bvdm.rukoo.agents.model.*
import nl.bvdm.rukoo.core.*
import nl.bvdm.rukoo.core.Clock
import nl.bvdm.rukoo.desktop.DesktopLink
import nl.bvdm.rukoo.mcp.tools.ToolList
import okhttp3.OkHttpClient

/** A message from the user (desktop send(), spec 1 §2.1). */
data class SendRequest(val text: String = "", val action: String? = null, val display: String? = null, val skill: String? = null,
    val files: List<String> = emptyList(), val emails: List<String> = emptyList())
data class SendResult(val conversationId: String, val itemId: String)
data class ToolIdentity(val agent: String, val conversationId: String? = null, val remote: Boolean = true, val computer: String? = null)
sealed interface UnclearChat { data class Foreign(val conversationId: String) : UnclearChat; data object Ambiguous : UnclearChat }
/** [bound]: tied to [conversation] by something the model doesn't pick (a paired computer, a chat's token, its thread), never "another chat". */
data class ToolRoute(val conversation: Conversation?, val unclear: UnclearChat? = null, val bound: Boolean = false)
data class ApprovalTicket(val itemId: String, val choice: Deferred<String>)
sealed interface HubEvent {
    data class Reveal(val conversationId: String) : HubEvent
    data class ApprovalWaiting(val conversationId: String, val itemId: String) : HubEvent
    data class TurnFinished(val conversationId: String, val status: TurnStatus, val unread: Boolean) : HubEvent
    data class DraftWritten(val conversationId: String, val itemId: String) : HubEvent
}
class AgentException(val code: String, val detail: String = "") : Exception("$code: $detail")
interface AgentHub {
    val agents: StateFlow<List<AgentDescriptor>>; val conversations: StateFlow<List<ConversationRow>>
    val events: SharedFlow<HubEvent>
    fun conversation(id: String): Flow<Conversation?>; fun get(id: String): Conversation?
    suspend fun create(agent: String, message: MessageRef?, model: String? = null, effort: String? = null): Conversation
    suspend fun send(conversationId: String, request: SendRequest): SendResult; suspend fun stop(conversationId: String)
    suspend fun decide(conversationId: String, itemId: String, choiceId: String): Item.Approval
    suspend fun setChoice(conversationId: String, model: Change<String?>? = null, effort: Change<String?>? = null): Conversation
    fun watch(conversationId: String?); suspend fun findFor(ref: MessageRef): Conversation?
    suspend fun relatedFor(ref: MessageRef): RelatedChat?; suspend fun continueFrom(conversationId: String, emailId: String): Conversation
    fun quickActions(): List<QuickAction>; fun skills(): List<RukooSkill>
    suspend fun models(agent: String, refresh: Boolean = false): ModelOptions; suspend fun ownSkills(agent: String, refresh: Boolean = false): OwnSkills
    suspend fun test(agent: String): AgentStatus; suspend fun undo(conversationId: String, itemId: String)
    suspend fun patchDraft(conversationId: String, itemId: String, undone: Boolean); suspend fun remove(conversationId: String)
    fun agentEnabled(agent: String): Boolean; fun agentName(agent: String): String
    fun conversationForTool(identity: ToolIdentity, conversationIdArg: String?, meta: JsonObject? = null): Conversation?
    fun routeForTool(identity: ToolIdentity, conversationIdArg: String?, meta: JsonObject? = null): ToolRoute {
        val c = conversationForTool(identity, conversationIdArg, meta)
        return ToolRoute(c, bound = c != null && (identity.conversationId != null || identity.computer != null))
    }
    fun workingElsewhere(agent: String, conversationId: String): Boolean = false
    suspend fun ensureConversation(identity: ToolIdentity, resolved: Conversation?, openMessageId: String?): Conversation
    fun owns(identity: ToolIdentity, conversationId: String): Boolean; fun toolCalled(conversationId: String)
    fun addItem(conversationId: String, item: Item): Item; fun updateItem(conversationId: String, item: Item)
    suspend fun requestApproval(conversationId: String, request: ApprovalRequest): ApprovalTicket; fun addNote(conversationId: String, note: String)
    suspend fun ready() {}
    fun refreshAgents() {}
    fun readSkill(name: String? = null, file: String? = null): JsonObject {
        if (!name.isNullOrEmpty()) throw SkillException("There is no skill named \"$name\".")
        return buildJsonObject {
            putJsonArray("skills") { for (s in skills()) addJsonObject { put("name", s.name); put("description", s.description); put("source", s.source) } }
        }
    }
    fun skillInstructions(room: Int): String = RukooSkills.instructions(skills(), room)
    fun skillToolDescription(): String = RukooSkills.toolDescription(skills())
    suspend fun runMailAction(conversationId: String, mail: MailApproval, title: String, waitMs: Long = 90_000): MailOutcome? =
        throw AgentException("unknown", "mail actions are not available")
    suspend fun stageFiles(sources: List<FileSource>, room: Int): List<StageResult> =
        sources.map { StageResult(ChatFiles.cleanName(it.name), error = "unreadable") }
    suspend fun unstageFile(id: String) {}
    suspend fun stagedFile(id: String): File? = null
    fun chatFile(conversationId: String, fileId: String): File? = null
}
class AdapterDeps(val context: Context, val settings: AgentSettingsStore, val desktop: DesktopLink, val http: OkHttpClient, val clock: Clock,
    val filesDir: File, val scope: CoroutineScope)
fun interface AdapterFactory { fun create(agentId: String): AgentAdapter? }
/** A file attached to a turn, as the adapter gets it (hub.js:1304-1338). [inline] marks an image small enough to send as is. */
data class TurnFile(val id: String, val name: String, val type: String, val kind: String, val size: Long, val path: String, val inline: Boolean = false)
data class McpGrant(val url: String = "", val token: String = "") { override fun toString() = "McpGrant(url=$url)" }
interface TurnHandle {
    val id: String; val conversation: Conversation
    val input: String; val instructions: String
    val text: String; val action: String?
    val skills: List<String>; val firstTurn: Boolean
    val model: String?; val effort: String?
    val files: List<TurnFile>; val emails: List<String>
    val mcp: McpGrant
    fun emit(event: AdapterEvent); suspend fun approve(request: ApprovalRequest): String
    fun expireApproval(itemOrKey: String); fun setProvider(patch: Map<String, String>)
    fun accepted(); suspend fun startOver(): String
}
/** How [AgentAdapter.runTurn] ended. A turn that throws counts as an error with code `unknown`. */
data class TurnResult(val status: TurnStatus, val error: AgentErrorInfo? = null) {
    companion object {
        val DONE = TurnResult(TurnStatus.DONE); val STOPPED = TurnResult(TurnStatus.STOPPED)
        fun error(code: String, detail: String = "") = TurnResult(TurnStatus.ERROR, AgentErrorInfo(code, detail))
    }
}
interface AgentAdapter {
    val id: String
    suspend fun status(force: Boolean = false): AgentStatus; suspend fun runTurn(turn: TurnHandle): TurnResult
    suspend fun models(refresh: Boolean = false): ModelOptions; suspend fun skills(refresh: Boolean = false): List<OwnSkill> = emptyList()
    suspend fun forget(conversationId: String) {}
}
/** JavaScript's `\s`, which desktop's text rules use. */
internal val JS_SPACES = Regex("[\\t\\n\\u000B\\f\\r \\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]+")
private val JS_TRIM = "\t\n\u000B\u000C\r                  　﻿".toCharArray()
/** `String(v).replace(/\s+/g, ' ').trim()` as desktop writes it. */
internal fun jsOneLine(v: String?): String = (v ?: "").replace(JS_SPACES, " ").trim(*JS_TRIM)
internal fun jsTrim(v: String): String = v.trim(*JS_TRIM)
object ToolLabels {
    private val RUKOO_LABELS = mapOf("get_context" to "Read the email", "read_message" to "Read the email", "search_mail" to "Searched mail",
        "write_draft" to "Wrote the draft", "get_draft" to "Checked the draft", "show_plan" to "Showed a plan", "show_sources" to "Showed sources",
        "propose_action" to "Asked for approval", "mail_action" to "Proposed a mail action", "read_attachment" to "Read an attachment",
        "read_chat_file" to "Read an attached file", "read_skill" to "Read a skill", "list_events" to "Checked the calendar",
        "find_free_time" to "Looked for free time", "create_event" to "Proposed an event", "get_booking_link" to "Got the booking link",
        "read_meeting_transcript" to "Read the meeting", "search_meetings" to "Searched meetings", "read_meeting_notes" to "Read the meeting notes",
        "get_meeting_frame" to "Looked at the screen", "get_meeting_clip" to "Looked at the screen over a stretch",
        "get_meeting_media_link" to "Got a link to meeting media", "name_meeting_speaker" to "Named a voice in the meeting")
    private fun ci(pattern: String) = Regex(pattern, RegexOption.IGNORE_CASE)
    private val COMMANDS = ci("^(bash|terminal|shell|powershell|command|commandexecution|exec(_command)?|run_command|local_shell|execute_code)$")
    private val BUILTINS = listOf(ci("^(websearch|web_search|websearchtool|search_web)$") to "Searched the web",
        ci("^(webfetch|web_fetch|web_extract|fetch_url|browser.*)$") to "Opened a web page", ci("^(read|read_file|view|cat)$") to "Read a file",
        ci("^(write|edit|multiedit|filechange|apply_patch|write_file|patch)$") to "Changed files",
        ci("^(task|agent|delegate_task|subagent.*|collabagenttoolcall)$") to "Ran a subagent",
        ci("^(glob|grep|ls|search_files)$") to "Looked through files", ci("^(todowrite|todo)$") to "Updated its to-do list",
        ci("^toolsearch$") to "Looked up tools", ci("^memory$") to "Checked its memory")
    private val MCP_DOUBLE = Regex("^mcp__([^_].*?)__(.+)$"); private val MCP_SINGLE = ci("^mcp_([a-z0-9-]+)_(.+)$")
    private val RUKOO_PREFIX = Regex("^mcp__rukoo__|^mcp_rukoo_")
    // A dangling piece of a tag at the end of a clipped preview, with signs of a cut (hub.js TAG_TAIL).
    private val TAG_TAIL = ci("</?(u(?:n(?:s(?:a(?:f(?:e(?:_(?:c(?:o(?:n(?:t(?:e(?:n(?:t)?)?)?)?)?)?)?)?)?)?)?)?)?)?" +
        "(?:\\s(?:\"[^\"]*(?:\"|\\z)|[^\"<>])*)?(…|\\.\\.\\.)?\\z")
    fun bareName(name: String?): String = ToolList.bareName(name.orEmpty())
    fun isRukooTool(name: String?): Boolean = (name ?: "").let { it == "rukoo" || RUKOO_PREFIX.containsMatchIn(it) || it in ToolList.NAMES }
    fun label(name: String?): String {
        val n = name ?: ""; if (isRukooTool(n)) RUKOO_LABELS[bareName(n)]?.let { return it }
        if (COMMANDS.matches(n)) return "Ran a command"
        (MCP_DOUBLE.find(n) ?: MCP_SINGLE.find(n))?.let { return "${it.groupValues[1]} · ${it.groupValues[2]}" }
        return BUILTINS.firstOrNull { it.first.containsMatchIn(n) }?.second ?: n
    }
    fun chipDetail(v: String?): String {
        var text = Unsafe.untag(v); val tail = TAG_TAIL.find(text)
        if (tail != null && (tail.groups[2] != null || (tail.groups[1]?.value?.length ?: 0) >= 3)) text = text.substring(0, tail.range.first)
        return jsOneLine(text).take(200)
    }
}
object OwnSkillMentions {
    const val SKILLS_MAX = 500; const val DESCRIPTION_MAX = 400
    // $name at the start of a word, ending at a space, punctuation or the end. A name has a letter somewhere, so $50 is never one.
    private val MENTION = Regex("(^|\\s)\\$(?=[a-zA-Z0-9:_-]*[a-zA-Z])([a-zA-Z0-9][a-zA-Z0-9:_-]*)(?=[\\s,.;!?)]|$)")
    private val ANY = Regex("(^|\\s)\\$[a-zA-Z0-9]"); private val NAME = Regex("^[a-zA-Z0-9][a-zA-Z0-9:_-]*$")
    private val LETTER = Regex("[a-zA-Z]")
    fun mayMention(text: String): Boolean = ANY.containsMatchIn(text)
    fun mentionsIn(text: String, names: Set<String>): List<String> = MENTION.findAll(text).map { it.groupValues[2] }.filter { it in names }.toList()
    private fun clip(v: String?, max: Int): String = jsOneLine(v).let { if (it.length > max) "${it.take(max - 1)}…" else it }
    fun cleanList(list: List<OwnSkill>): List<OwnSkill> {
        val out = mutableListOf<OwnSkill>(); val seen = HashSet<String>()
        for (s in list) {
            if (out.size >= SKILLS_MAX) break; val name = s.name.trim()
            if (!NAME.matches(name) || name.length > 120 || !LETTER.containsMatchIn(name) || !seen.add(name)) continue
            out += OwnSkill(name, clip(s.description, DESCRIPTION_MAX), s.scope?.takeIf { it.isNotEmpty() }?.let { clip(it, 40) })
        }
        return out
    }
}
data class ApprovalCardContent(val title: String, val detail: String, val fields: List<ApprovalField>, val tool: ApprovalTool?,
    val choices: List<ApprovalChoice>, val refusal: ApprovalChoice?)
object ApprovalCards {
    const val FIELD_MAX = 20000; const val MAX_FIELDS = 12
    const val MAX_CHOICES = 6; val DENY_IDS = setOf("deny", "decline", "cancel")
    private val FIELD_KEYS = setOf("command", "folder", "file", "path", "url", "query", "pattern", "content", "before", "after", "diff", "reason", "input")
    val DEFAULT_CHOICES = listOf(ApprovalChoice("allow", "Allow", ChoiceKind.PRIMARY), ApprovalChoice("deny", "Deny", ChoiceKind.DANGER))
    fun denies(choice: ApprovalChoice): Boolean = choice.kind == ChoiceKind.DANGER || choice.id in DENY_IDS
    fun foldFields(fields: List<ApprovalField>): List<ApprovalField> {
        if (fields.size <= MAX_FIELDS) return fields
        val rest = fields.drop(MAX_FIELDS - 1).joinToString("\n") { f -> "${f.label.ifEmpty { f.key.orEmpty().ifEmpty { "input" } }}: ${f.value}" }
        return fields.take(MAX_FIELDS - 1) + ApprovalField(label = "Other input", value = rest, key = "input")
    }
    // A card a computer host relays was cut there already: its count stays, and so does the refusal.
    private fun field(f: ApprovalField) = ApprovalField(label = f.label.take(80), value = f.value.take(FIELD_MAX), key = f.key?.takeIf { it in FIELD_KEYS },
        truncated = if (f.value.length > FIELD_MAX) f.value.length - FIELD_MAX else f.truncated?.takeIf { it > 0 })
    private fun tool(t: ApprovalTool?): ApprovalTool? = t?.let {
        if (it.kind == ToolKind.MCP) ApprovalTool(it.name.take(200), ToolKind.MCP, it.server.orEmpty().take(120), it.tool.orEmpty().take(200))
        else ApprovalTool(it.name.take(200), it.kind)
    }
    fun card(title: String, detail: String, fields: List<ApprovalField>, choices: List<ApprovalChoice>, tool: ApprovalTool?): ApprovalCardContent {
        val clean = choices.filter { it.id.isNotEmpty() }.take(MAX_CHOICES).map { ApprovalChoice(it.id.take(60), it.label.ifEmpty { it.id }.take(60), it.kind) }
        val shown = clean.ifEmpty { DEFAULT_CHOICES }; val shownFields = foldFields(fields).map(::field)
        // The agent gets its own deny choice: cancel would end a Codex turn and leave Hermes unanswered.
        val refusal = if (!shownFields.any { it.truncated != null }) null
            else shown.firstOrNull { it.id != "cancel" && it.id in DENY_IDS } ?: shown.firstOrNull { it.kind == ChoiceKind.DANGER }
                ?: ApprovalChoice("cancel", "cancel")
        return ApprovalCardContent(title = title.ifEmpty { "Approval needed" }.take(200), detail = detail.take(2000), fields = shownFields,
            tool = tool(tool), choices = shown, refusal = refusal)
    }
}
