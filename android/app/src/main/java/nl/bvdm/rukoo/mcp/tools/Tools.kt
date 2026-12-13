package nl.bvdm.rukoo.mcp.tools

import java.io.File
import java.net.URI
import java.nio.ByteBuffer
import java.nio.charset.*
import java.security.MessageDigest
import java.text.Normalizer
import java.time.*
import java.time.format.DateTimeFormatter
import java.util.Base64
import java.util.Collections
import kotlin.coroutines.*
import kotlinx.coroutines.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.*
import kotlinx.serialization.json.*
import nl.bvdm.rukoo.account.*
import nl.bvdm.rukoo.agents.*
import nl.bvdm.rukoo.agents.MailActions as HubMailActions
import nl.bvdm.rukoo.agents.model.*
import nl.bvdm.rukoo.core.*
import nl.bvdm.rukoo.core.Clock
import nl.bvdm.rukoo.mail.MailEngine
import nl.bvdm.rukoo.mail.compose.*
import nl.bvdm.rukoo.mail.model.*
import nl.bvdm.rukoo.mcp.*
import nl.bvdm.rukoo.ui.*
import nl.bvdm.rukoo.ui.composer.Recipients

fun interface ChatFileReader { fun read(conversation: Conversation, file: ChatFile): ByteArray }
class ToolDeps(val mail: MailEngine, val hub: AgentHub, val screen: ScreenState, val composer: ComposerController, val agentSettings: () -> AgentSettings,
    val workContext: CoroutineContext = EmptyCoroutineContext, val mainContext: CoroutineContext = EmptyCoroutineContext,
    val defaultAccountId: () -> String? = { null }, val chatFiles: ChatFileReader = ChatFileReader { _, f -> File(f.file).readBytes() },
    val zone: () -> ZoneId = { ZoneId.systemDefault() }, val clock: Clock = Clock.System,
    // Clients give up on a call after 120 s, so mail_action waits 90 s; write_draft waits 20 s for its email, as desktop's composer.
    val mailWaitMs: Long = 90_000, val draftWaitMs: Long = 20_000,
    val bookingSettings: () -> JsonObject? = { null }, // the Rukoo account's booking settings record (BookingLink.settings)
)
class ToolCall(val identity: ToolIdentity, val meta: JsonObject, var conversation: Conversation?, val unclear: UnclearChat? = null,
    val bound: Boolean = false) { val agent: String get() = identity.agent; var elsewhere: String? = null }
/** Desktop chatFor: the call's chat (fresh from the hub), else the hub's choice of the agent's recent external chat or a new one. */
internal suspend fun ensureConversation(d: ToolDeps, lookup: MailLookup, call: ToolCall): Conversation {
    when (val unclear = call.unclear) {
        is UnclearChat.Foreign -> throw ToolError(ChatRoute.foreign(unclear.conversationId, d.hub.agentName(call.agent)))
        UnclearChat.Ambiguous -> throw ToolError(ChatRoute.UNCLEAR); null -> Unit
    }
    val c = call.conversation?.let { d.hub.get(it.id) ?: it }
        ?: d.hub.ensureConversation(call.identity, null, lookup.live(d.screen.current.openMessageId)).also { call.conversation = it }
    // A call tied to its chat is where it belongs; only a chat the model named or a guess can be another one than it is answering in.
    if (!(call.bound && call.conversation?.id == c.id) && d.hub.workingElsewhere(call.agent, c.id)) call.elsewhere = ChatRoute.elsewhere(c.title)
    return c
}
/** Rukoo's tools on the phone (desktop tools.js): the same twenty-three tools, arguments, validation, tagging, results and error texts. */
class McpTools(private val d: ToolDeps) : McpBackend {
    private val lookup = MailLookup(d.mail); private val drafts = DraftWriter(d, lookup)
    private val reads = MailReadTools(d, lookup, drafts); private val mailActions = MailActions(d, lookup); private val plans = Mutex()
    override fun listTools(): JsonArray = ToolList.list { d.hub.skillToolDescription() }
    override fun skillInstructions(room: Int): String = d.hub.skillInstructions(room)
    override suspend fun ready() = d.hub.ready()
    override fun owns(identity: ToolIdentity, conversationId: String): Boolean = d.hub.owns(identity, conversationId)
    override fun idleSeconds(): Long? = d.screen.idleSeconds()
    override fun identity(caller: McpCaller, meta: JsonObject?): ToolIdentity = when (caller) {
        McpCaller.Clark -> ToolIdentity(AgentIds.CLARK, null, remote = true)
        McpCaller.OpenClaw -> ToolIdentity(AgentIds.OPENCLAW, null, remote = true)
        is McpCaller.Computer -> {
            val cid = meta?.str(McpHandler.META_CONVERSATION)?.takeIf { it.isNotEmpty() }
            val own = cid?.let { d.hub.get(it) }?.agent?.takeIf { AgentIds.parseComputer(it)?.first == caller.pairingId }
            val program = meta?.str(McpHandler.META_AGENT)?.let { p -> ComputerProgram.entries.firstOrNull { it.wire == p } }
            ToolIdentity(own ?: AgentIds.computer(caller.pairingId, program ?: ComputerProgram.CLAUDE), cid, remote = true, computer = caller.pairingId)
        }
    }
    override suspend fun callTool(identity: ToolIdentity, name: String, args: JsonObject, meta: JsonObject): JsonObject =
        withContext(d.workContext) { call(identity, name, args, meta) }
    private suspend fun call(identity: ToolIdentity, name: String, args: JsonObject, meta: JsonObject): JsonObject {
        // Turning an agent off also closes Rukoo to it: a tool error rather than a 401, so the agent keeps the server and can say why.
        if (!d.hub.agentEnabled(identity.agent)) return McpHandler.errorResult(
            "${d.hub.agentName(identity.agent)} is turned off in Rukoo, so Rukoo's tools are not available. The user can turn it on in Settings > Agents.")
        val tool = ToolList.byName(ToolList.bareName(name))
            ?: return McpHandler.errorResult("Unknown tool \"$name\". Rukoo's tools are: ${ToolList.NAMES.joinToString(", ")}.")
        val clean = try { Validator.validate(tool.inputSchema, args, "arguments") as JsonObject } catch (e: ToolError) {
            return McpHandler.errorResult("${e.message} Check the ${tool.name} input schema and try again.")
        }
        val route = d.hub.routeForTool(identity, clean.str("conversation_id"), meta)
        route.conversation?.let { d.hub.toolCalled(it.id) } // a tool call during a turn shows the agent got that turn's input
        val call = ToolCall(identity, meta, route.conversation, route.unclear, route.bound)
        return try { toResult(withElsewhere(run(tool.name, clean, call), call.elsewhere)) } catch (e: ToolError) {
            McpHandler.errorResult(e.message.orEmpty())
        } catch (e: CancellationException) { throw e } catch (e: Exception) {
            McpHandler.errorResult("Rukoo could not complete ${tool.name}: ${e.message ?: e.javaClass.simpleName}")
        }
    }
    private suspend fun run(name: String, args: JsonObject, call: ToolCall): ToolOut = when (name) {
        "get_context" -> ToolOut.Data(reads.getContext(call)); "search_mail" -> ToolOut.Data(reads.searchMail(args))
        "read_message" -> ToolOut.Data(reads.readMessage(args, call)); "read_attachment" -> reads.readAttachment(args, call)
        "read_chat_file" -> reads.readChatFile(args, call); "write_draft" -> ToolOut.Data(drafts.write(args, call))
        "get_draft" -> ToolOut.Data(drafts.current())
        // Tool calls run side by side; a plan update reads the plan and writes it back whole, so two at once would undo each other's tasks.
        "show_plan" -> ToolOut.Data(plans.withLock { updatePlan(args, call) })
        "show_sources" -> ToolOut.Data(showSources(args, call)); "propose_action" -> ToolOut.Data(proposeAction(args, call))
        "mail_action" -> ToolOut.Data(mailActions.request(args, call)); "read_skill" -> ToolOut.Data(readSkill(args))
        // No calendar or meetings on the phone yet. The arguments were checked as on a computer, so a wrong call still says what's wrong.
        "list_events", "find_free_time", "create_event" -> throw ToolError(BookingLink.NO_CALENDAR)
        "get_booking_link" -> ToolOut.Data(BookingLink.answer(d.bookingSettings()))
        "read_meeting_transcript", "search_meetings", "read_meeting_notes", "get_meeting_frame", "get_meeting_clip",
        "get_meeting_media_link", "name_meeting_speaker" -> throw ToolError(NO_MEETINGS)
        else -> throw ToolError("Unknown tool \"$name\".")
    }
    private suspend fun updatePlan(args: JsonObject, call: ToolCall): JsonObject {
        val tasks = args.list("tasks").orEmpty().map { it as JsonObject }
        // With no conversation to update, every task is new: checked before one is made, so a bad call from outside a chat leaves nothing.
        val untitled = tasks.firstOrNull { it.str("title").isNullOrEmpty() }
        if (untitled != null && call.conversation == null && externalFor(call.agent) == null) throw ToolError(
            "Task ${untitled.nonEmptyStr("id") ?: "(no id)"} is new and needs a title. Pass conversation_id to update a plan you showed earlier.")
        val c = ensureConversation(d, lookup, call); val plans = c.items.filterIsInstance<Item.Plan>()
        val planId = args.nonEmptyStr("plan_id")
        var item: Item.Plan? = planId?.let { p -> plans.firstOrNull { it.planId == p } }
        if (item == null && planId == null) {
            val latest = plans.lastOrNull()
            if (latest != null && tasks.all { t -> t.nonEmptyStr("id")?.let { id -> latest.tasks.any { it.id == id } } == true }) item = latest
        }
        val isNew = item == null
        for (t in tasks) { // checked before changing anything, so a bad call leaves the plan on screen as it was
            val id = t.nonEmptyStr("id"); val known = item != null && id != null && item.tasks.any { it.id == id }
            if (!known && t.str("title").isNullOrEmpty()) throw ToolError("Task ${id ?: "(no id)"} is new and needs a title.")
        }
        var plan = item ?: Item.Plan("", 0, planId ?: nextId("p", plans.size) { p -> plans.any { it.planId == p } }, args.str("title").orEmpty(), emptyList())
        if (!isNew && args.has("title")) plan = plan.copy(title = args.str("title").orEmpty())
        val list = plan.tasks.toMutableList()
        for (t in tasks) {
            val id = t.nonEmptyStr("id"); val at = if (id != null) list.indexOfFirst { it.id == id } else -1
            val old = if (at >= 0) list[at] else PlanTask(id ?: nextId("t", list.size) { n -> list.any { it.id == n } })
            val status = t.str("status")?.let { s -> TaskStatus.entries.firstOrNull { it.name.lowercase() == s } }
            val task = old.copy(title = t.str("title") ?: old.title, detail = t.str("detail") ?: old.detail, system = t.str("system") ?: old.system,
                status = status ?: old.status, owner = t.str("owner") ?: old.owner, due = t.str("due") ?: old.due,
                url = if (t.has("url")) safeUrl(t.str("url")) else old.url)
            if (at >= 0) list[at] = task else list += task
        }
        plan = plan.copy(tasks = list).let { if (isNew) d.hub.addItem(c.id, it) as Item.Plan else it.also { p -> d.hub.updateItem(c.id, p) } }
        return jsonObjectOf("conversation_id" to c.id, "plan_id" to plan.planId, "tasks" to JsonArray(plan.tasks.map { t ->
            jsonObjectOf("id" to t.id, "title" to t.title, "status" to RukooJson.encodeToJsonElement(TaskStatus.serializer(), t.status))
        }))
    }
    private fun nextId(prefix: String, count: Int, taken: (String) -> Boolean) =
        generateSequence(count + 1) { it + 1 }.map { "$prefix$it" }.first { !taken(it) }
    // desktop externalFor (hub.js:2015-2033): the agent's recent external chat about the open email, or about none.
    private suspend fun externalFor(agent: String): Conversation? {
        val open = lookup.live(d.screen.current.openMessageId); val m = open?.let { d.mail.summary(it) }
        val since = d.clock.now() - EXTERNAL_REUSE_MS; val account = open?.let(MessageIds::accountOf) ?: m?.accountId
        return d.hub.conversations.value.filter { it.origin == Origin.EXTERNAL && it.agent == agent && it.updatedAt >= since }
            .mapNotNull { d.hub.get(it.id) }.filter { c ->
                val ref = c.message; if (m == null || ref == null) return@filter m == null && ref == null
                val own = ref.accountId ?: MessageIds.accountOf(ref.id)
                if (account != null && own != null && own != account) return@filter false
                val byHeader = !m.messageId.isNullOrEmpty() && !ref.messageId.isNullOrEmpty()
                if (byHeader) MailLookup.normId(m.messageId) == MailLookup.normId(ref.messageId) else ref.id == open
            }.maxByOrNull { it.updatedAt }
    }
    private suspend fun showSources(args: JsonObject, call: ToolCall): JsonObject {
        val c = ensureConversation(d, lookup, call); val sources = mutableListOf<SourceRef>()
        for (s in args.list("sources").orEmpty().map { it as JsonObject }) {
            val messageId = s.nonEmptyStr("message_id")?.let { runCatching { lookup.resolveId(it) }.getOrNull() }
            val known = messageId?.let { d.mail.summary(it) } // ids change when mail moves; the header and account let the card find it again
            sources += SourceRef(title = s.str("title").orEmpty(), source = s.nonEmptyStr("source") ?: if (messageId != null) "Email" else "",
                snippet = s.str("snippet").orEmpty(), url = safeUrl(s.str("url")), messageId = messageId, messageHeader = known?.messageId?.take(1000),
                accountId = messageId?.let { MessageIds.accountOf(it) ?: known?.accountId })
        }
        d.hub.addItem(c.id, Item.Sources("", 0, args.str("title").orEmpty(), sources))
        return jsonObjectOf("ok" to true, "conversation_id" to c.id, "shown" to sources.size)
    }
    private suspend fun proposeAction(args: JsonObject, call: ToolCall): JsonObject {
        val c = ensureConversation(d, lookup, call)
        val ticket = d.hub.requestApproval(c.id, ApprovalRequest(title = args.str("title").orEmpty(), detail = args.str("detail").orEmpty(),
            fields = args.list("fields").orEmpty().map { (it as JsonObject).let { f -> ApprovalField(f.str("label").orEmpty(), f.str("value").orEmpty()) } },
            choices = listOf(ApprovalChoice("approve", args.nonEmptyStr("confirm_label") ?: "Approve", ChoiceKind.PRIMARY),
                ApprovalChoice("decline", "Decline", ChoiceKind.DEFAULT)), source = call.agent, kind = ApprovalKind.PROPOSAL))
        return jsonObjectOf("conversation_id" to c.id, "proposal_id" to ticket.itemId, "status" to "waiting_for_user", "note" to "Stop here and wait. " +
            "When the user approves, you receive a new message that says so; then carry it out. If they decline, you will be told.")
    }
    private fun readSkill(args: JsonObject): JsonObject {
        val name = args.str("name").orEmpty(); val file = args.str("file").orEmpty()
        if (file.isNotEmpty() && name.isEmpty()) throw ToolError("Pass the name of the skill the file belongs to.")
        return try { d.hub.readSkill(name.ifEmpty { null }, file.ifEmpty { null }) } catch (e: SkillException) { throw ToolError(e.message.orEmpty()) }
    }
    companion object {
        const val NO_MEETINGS = "Rukoo on this phone has no meetings. Rukoo Voice records them on the user's computer; ask the user to use Rukoo there."
        private const val EXTERNAL_REUSE_MS = 4 * 60 * 60 * 1000L
        private val SAFE_URL = Regex("^(https?://|mailto:|obsidian://)", RegexOption.IGNORE_CASE)
        fun safeUrl(u: String?): String? = u?.trim()?.takeIf { it.isNotEmpty() && SAFE_URL.containsMatchIn(it) }
        fun withElsewhere(out: ToolOut, note: String?): ToolOut =
            if (note != null && out is ToolOut.Data) ToolOut.Data(JsonObject(out.value + ("elsewhere" to JsonPrimitive(note)))) else out
        fun toResult(out: ToolOut): JsonObject = when (out) {
            is ToolOut.Data -> jsonObjectOf("content" to JsonArray(listOf(FileResults.textBlock(out.value))), "structuredContent" to out.value)
            is ToolOut.Raw -> buildJsonObject { put("content", out.content); out.structured?.let { put("structuredContent", it) } }
        }
    }
}
class ToolSpec internal constructor(entry: JsonObject) {
    val name = entry.getValue("name").jsonPrimitive.content; val wire = JsonObject(entry - setOf("whole", "untag"))
    val inputSchema = Schema(entry.getValue("inputSchema").jsonObject, "", marks(entry, "whole"), marks(entry, "untag"))
    private fun marks(entry: JsonObject, key: String) = entry[key]?.jsonArray.orEmpty().map { it.jsonPrimitive.content }.toSet()
}
object ToolList {
    private val catalog = requireNotNull(ToolList::class.java.getResourceAsStream("/rukoo/mcp-tools.json"))
        .bufferedReader(Charsets.UTF_8).use { Json.parseToJsonElement(it.readText()).jsonArray }.map { ToolSpec(it.jsonObject) }
    private val byName = catalog.associateBy { it.name }; val NAMES = catalog.map { it.name }
    fun byName(name: String): ToolSpec? = byName[name]
    fun list(readSkill: () -> String): JsonArray = JsonArray(catalog.map { tool -> if (tool.name != "read_skill") tool.wire
        else runCatching { JsonObject(tool.wire + ("description" to JsonPrimitive(readSkill()))) }.getOrDefault(tool.wire) })
    private val prefix = Regex("^mcp__rukoo__|^mcp_rukoo_|^rukoo[.:/]")
    fun bareName(name: String): String = name.replaceFirst(prefix, "")
}
class Schema internal constructor(json: JsonObject, path: String, wholePaths: Set<String>, untagPaths: Set<String>) {
    val whole = path in wholePaths; val untag = path in untagPaths
    val type = json["type"]?.jsonPrimitive?.content
    val properties: Map<String, Schema> =
        json["properties"]?.jsonObject.orEmpty().mapValues { (key, value) -> Schema(value.jsonObject, "$path.$key", wholePaths, untagPaths) }
    val items: Schema? = json["items"]?.let { Schema(it.jsonObject, "$path[]", wholePaths, untagPaths) }
    val anyOf: List<Schema> = json["anyOf"]?.jsonArray.orEmpty().mapIndexed { i, value -> Schema(value.jsonObject, "$path|$i", wholePaths, untagPaths) }
    val required = json["required"]?.jsonArray.orEmpty().map { it.jsonPrimitive.content }
    val enum = json["enum"]?.jsonArray?.map { it.jsonPrimitive.content }; val maxLength = json["maxLength"]?.jsonPrimitive?.int
    val minimum = json["minimum"]?.jsonPrimitive?.long; val maximum = json["maximum"]?.jsonPrimitive?.long
    val minItems = json["minItems"]?.jsonPrimitive?.int; val maxItems = json["maxItems"]?.jsonPrimitive?.int
}
open class ToolError(message: String, val ambiguous: Boolean = false) : Exception(message)
/** desktop validate() (tools.js:310-370), lenient where models slip: numeric strings, "true"/"false", one value for a list, text cut unless whole. */
object Validator {
    private val INT = Regex("^-?\\d+$")
    fun validate(s: Schema, value: JsonElement, where: String): JsonElement {
        if (s.anyOf.isNotEmpty()) {
            var last: ToolError? = null
            for (option in s.anyOf) try { return validate(option, value, where) } catch (e: ToolError) { last = e }
            throw last!!
        }
        return when (s.type) {
            "object" -> {
                if (value !is JsonObject) throw ToolError("$where must be an object.")
                val out = LinkedHashMap<String, JsonElement>()
                for ((key, sub) in s.properties) value[key]?.takeIf { it !is JsonNull }?.let { out[key] = validate(sub, it, "$where.$key") }
                s.required.firstOrNull { key -> out[key].let { it == null || (it is JsonPrimitive && it.isString && it.content.isEmpty()) } }
                    ?.let { throw ToolError("$where.$it is required.") }
                JsonObject(out)
            }
            "string" -> {
                val raw = value as? JsonPrimitive
                if (raw == null || raw is JsonNull) throw ToolError("$where must be a string.")
                // Numbers and booleans as text, as JS String(). A copied value loses its tags; errors that echo it tag it again (a sender's text).
                val text = (if (raw.isString) raw.content else jsString(raw)).let { if (s.untag) Unsafe.untag(it) else it }
                if (s.enum != null && text !in s.enum) throw ToolError("$where must be one of: ${s.enum.joinToString(", ")}.")
                val max = s.maxLength
                if (s.whole && max != null && text.length > max) throw ToolError("$where is ${text.length} characters; at most $max. " +
                    "The user approves what the card shows, so it is not cut: make it shorter.")
                JsonPrimitive(if (max != null) Unsafe.clipTagged(text, max) else text)
            }
            "integer" -> {
                val raw = value as? JsonPrimitive
                val n: Long = when {
                    raw == null || raw is JsonNull -> null
                    raw.isString -> raw.content.trim().takeIf { INT.matches(it) }?.toLongOrNull()
                    raw.booleanOrNull != null -> null
                    else -> raw.doubleOrNull?.takeIf { it.isFinite() && it == Math.floor(it) && Math.abs(it) < 9.0e15 }?.toLong()
                } ?: throw ToolError("$where must be a whole number.")
                s.minimum?.let { if (n < it) throw ToolError("$where must be at least $it.") }
                s.maximum?.let { if (n > it) throw ToolError("$where must be at most $it.") }
                JsonPrimitive(n)
            }
            "boolean" -> {
                val raw = (value as? JsonPrimitive)?.takeIf { it !is JsonNull }
                val b = if (raw != null && raw.isString) raw.content.takeIf { it == "true" || it == "false" }?.toBooleanStrict() else raw?.booleanOrNull
                JsonPrimitive(b ?: throw ToolError("$where must be true or false."))
            }
            "array" -> {
                val list = if (value is JsonArray) value.toList() else listOf(value)
                s.minItems?.let { if (list.size < it) throw ToolError("$where needs at least $it item(s).") }
                s.maxItems?.let { if (list.size > it) throw ToolError("$where takes at most $it items.") }
                JsonArray(list.mapIndexed { i, v -> s.items?.let { validate(it, v, "$where[$i]") } ?: v })
            }
            else -> value
        }
    }
    private fun jsString(p: JsonPrimitive): String = // JS String(n) for the numbers models send: 3 not 3.0
        p.doubleOrNull?.takeIf { it.isFinite() && it == Math.floor(it) && Math.abs(it) < 1e21 }?.toLong()?.toString() ?: p.content
}
object BookingLink {
    const val NO_CALENDAR = "Rukoo on this phone has no calendar yet. Ask the user to use Rukoo on their computer."
    private val URL_CHARS = Regex("^[A-Za-z0-9\\-._~:/?#\\[\\]@!\$&()*+,;=%]{1,300}$")
    private val LOOPBACK = setOf("127.0.0.1", "localhost", "[::1]")
    private val SLUG = Regex("^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,39}$")
    /** desktop tools.js bookingUrl: agents pass the address on as it is, so only URL characters, and https (http on the computer itself). */
    fun safeUrl(value: String?): String? {
        if (value == null || !URL_CHARS.matches(value)) return null
        val uri = runCatching { URI(value) }.getOrNull() ?: return null; val scheme = uri.scheme?.lowercase() ?: return null
        val host = uri.host?.lowercase() ?: return null; return value.takeIf { scheme == "https" || (scheme == "http" && host in LOOPBACK) }
    }
    /** `<acct>`: the first 16 characters of base64url(SHA-256) of the trimmed, lowercased Rukoo account email. */
    fun acct(email: String): String =
        AccountKeys.b64u(MessageDigest.getInstance("SHA-256").digest(AccountKeys.normalizeEmail(email).toByteArray(Charsets.UTF_8))).take(16)
    fun settings(account: AccountService?): JsonObject? {
        val email = account?.status()?.email ?: return null; return account.get("booking", "settings:${acct(email)}") as? JsonObject
    }
    fun answer(settings: JsonObject?): JsonObject {
        val url = safeUrl(settings?.str("url")) ?: return jsonObjectOf("on" to JsonNull, "url" to JsonNull, "types" to JsonArray(emptyList()),
            "note" to "Rukoo on this phone doesn't have the user's booking link. If they have a booking page, Rukoo on their computer has it.")
        val base = url.trimEnd('/')
        val types = settings?.list("types").orEmpty().mapNotNull { t ->
            val type = t as? JsonObject ?: return@mapNotNull null
            val slug = type.str("slug")?.takeIf { SLUG.matches(it) } ?: return@mapNotNull null
            if (type.bool("hidden") == true) null
            else jsonObjectOf("slug" to slug, "title" to type.str("title").orEmpty(), "duration_minutes" to type.long("duration"), "url" to "$base/$slug")
        }
        return jsonObjectOf("on" to JsonNull, "url" to url, "types" to JsonArray(types), "note" to "Rukoo on this phone can't tell whether the booking " +
            "page is turned on. If the user isn't sure, they can check in Rukoo on their computer, under Settings > Booking page.")
    }
}
object ChatRoute {
    const val UNCLEAR = "Rukoo showed nothing: more than one of your chats is working right now, so Rukoo can't tell which one this is for. " +
        "Call again with the conversation_id from the message you are answering."
    fun foreign(id: String, name: String) = "Rukoo showed nothing: conversation $id belongs to another agent, and this call comes with the token " +
        "Rukoo gave $name. If the user is talking to you in that chat, your Rukoo setup has the wrong token: tell the user to copy your setup from " +
        "Rukoo's settings again."
    fun elsewhere(title: String?) = "Rukoo showed this in another chat${named(title)}, not in the one you are answering in now, so the user may " +
        "not see it. Tell the user which chat it is in."
    private fun named(title: String?) = if (title.isNullOrEmpty()) "" else ", " + Unsafe.inline(title, "chat title") // the sender wrote an email chat's title
}
internal fun JsonObject.str(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it !is JsonNull && it.isString }?.content
internal fun JsonObject.nonEmptyStr(key: String): String? = str(key)?.ifEmpty { null }
internal fun JsonObject.long(key: String): Long? = (this[key] as? JsonPrimitive)?.takeIf { it !is JsonNull }?.longOrNull
internal fun JsonObject.bool(key: String): Boolean? = (this[key] as? JsonPrimitive)?.takeIf { it !is JsonNull && !it.isString }?.booleanOrNull
internal fun JsonObject.list(key: String): List<JsonElement>? = this[key] as? JsonArray
internal fun JsonObject.has(key: String): Boolean = this[key] != null && this[key] !is JsonNull
internal fun JsonObject.plus(vararg entries: Pair<String, Any?>): JsonObject = JsonObject(this + jsonObjectOf(*entries))
/** A folder as agents see it (desktop publicAccount): no Starred or Important, and Gmail's All Mail as `archive`. */
data class PublicFolder(val path: String, val name: String, val role: String?)
class MailLookup(private val mail: MailEngine) {
    fun accounts(): List<Account> = mail.accounts.value
    fun account(id: String?): Account? = id?.let { a -> accounts().firstOrNull { it.id == a } }
    fun publicFolders(accountId: String): List<PublicFolder> =
        AgentFolders.visible(mail.folders.value[accountId].orEmpty(), mail.archiveFolder(accountId)).map { PublicFolder(it.path, it.name, agentRole(it.role)) }
    suspend fun resolveId(value: String?): String {
        val v = value.orEmpty().trim(); if (v.isEmpty()) throw ToolError("message_id is required.")
        if (MessageIds.isSaved(v)) throw ToolError("${Unsafe.value(v)} is a copy saved on this device; it cannot be changed with mail_action.")
        if (mail.summary(v) != null) return v
        if ('@' in v) {
            // Live copies in two accounts or folders: a header names none of them, so only the Rukoo id says which. All Mail counts alone only.
            val copies = mail.findByMessageId(v); val live = copies.filter { it.role != FolderRole.ALL }
            if (live.size > 1 || copies.map { it.accountId }.toSet().size > 1) {
                val where = live.ifEmpty { copies }.joinToString(", ") { "${account(it.accountId)?.email ?: it.accountId} in ${it.folder}" }
                throw ToolError("More than one copy of the email with Message-ID ${Unsafe.value(v)} is here: $where. " +
                    "Pass the Rukoo id of the copy you mean; search_mail and get_context list them.", ambiguous = true)
            }
            if (copies.isNotEmpty()) return (live.firstOrNull() ?: copies.first()).id
        }
        throw ToolError("No email with id ${Unsafe.value(v)}. Ids change when mail moves; use search_mail or get_context for current ids.")
    }
    fun findAccount(value: String): Account {
        val v = value.trim().lowercase()
        return accounts().firstOrNull { it.id == value || it.email.trim().lowercase() == v || it.label.trim().lowercase() == v } ?: throw ToolError(
            "Unknown account ${Unsafe.value(value)}. Accounts: ${accounts().joinToString(", ") { "${it.email} (id ${it.id})" }.ifEmpty { "none" }}.")
    }
    // The exact path wins; a name, or a path in another case, must belong to one folder only. The hub's rule, so the hub moves there too.
    fun resolveFolder(acc: Account, value: String?): String? = try {
        AgentFolders.resolve(mail.folders.value[acc.id].orEmpty(), mail.archiveFolder(acc.id), value)
    } catch (e: AmbiguousFolder) {
        throw ToolError("More than one folder in ${acc.email} is called ${Unsafe.value(value.orEmpty().trim())}: ${e.paths.joinToString(", ")}. " +
            "Pass the full path.", ambiguous = true)
    }
    fun folderList(accounts: List<Account>): String = accounts.joinToString("; ") { a -> "${a.email}: ${publicFolders(a.id).joinToString(", ") { it.path }}" }
    suspend fun live(id: String?): String? = id?.takeIf { it.isNotEmpty() && mail.summary(it) != null } // the open email while it is cached
    // desktop hub.locate (hub.js:783-806): its id while it holds the message, else the copy in the same folder, where Rukoo moved it, or the one live copy.
    suspend fun locate(ref: MessageRef): String? {
        val id = ref.id; val header = ref.messageId.orEmpty()
        val cached = if (id.isNotEmpty()) mail.summary(id) else null
        if (cached != null && (header.isEmpty() || cached.messageId.isNullOrEmpty() || normId(cached.messageId) == normId(header))) return id
        if (header.isEmpty()) return null
        val account = ref.accountId ?: MessageIds.accountOf(id); val folder = MessageIds.decode(id)?.folder
        val copies = mail.findByMessageId(header).filter { account == null || it.accountId == account }
        val live = copies.filter { it.role != FolderRole.ALL }; val same = live.filter { it.folder == folder }
        if (same.size == 1) return same[0].id
        if (account != null) runCatching { mail.findMoved(account, header, folder) }.getOrNull()?.let { return it }
        return if (live.size > 1) null else (live.firstOrNull() ?: copies.firstOrNull())?.id
    }
    suspend fun loadMessage(id: String): FullMessage? = runCatching { mail.fullMessage(id) }.getOrNull()
    private fun accountName(id: String) = account(id)?.email ?: id.ifEmpty { null }
    fun summary(m: MessageSummary): JsonObject {
        val header = m.messageId?.takeIf { it.isNotBlank() }?.let { arrayOf<Pair<String, Any?>>("messageId" to headerId(it)) } ?: emptyArray()
        return jsonObjectOf("id" to m.id, *header, "account" to accountName(m.accountId), "folder" to m.folder.ifEmpty { null },
            "role" to agentRole(m.role), "date" to iso(m.date), "from" to emailAddr(m.from), "to" to people(m.to), "cc" to people(m.cc),
            "subject" to Unsafe.value(m.subject), "preview" to Unsafe.value(m.preview), "unread" to m.unread, "starred" to m.starred,
            "has_attachments" to m.hasAttachments)
    }
    suspend fun summaryById(id: String): JsonObject? = mail.summary(id)?.let(::summary)
    fun fullView(m: FullMessage, maxChars: Int = TEXT_MAX): JsonObject {
        val text = m.text
        val attachments = m.attachments.map { a ->
            jsonObjectOf("index" to a.index, "filename" to Unsafe.value(a.filename),
                "content_type" to Unsafe.value(a.contentType.ifEmpty { "application/octet-stream" }), "size" to a.size)
        }
        val bcc = if (m.bcc.isNotEmpty()) arrayOf<Pair<String, Any?>>("bcc" to people(m.bcc)) else emptyArray()
        // The body and the List-Unsubscribe links (for an agent that finishes the page in its own browser) are the sender's, so tagged.
        return jsonObjectOf("id" to m.id, "message_id_header" to headerId(m.messageId), "account" to accountName(m.accountId),
            "folder" to m.folder.ifEmpty { null }, "role" to agentRole(m.summary.role), "date" to iso(m.date), "from" to emailAddr(m.from),
            "to" to people(m.to), "cc" to people(m.cc), "reply_to" to people(m.replyTo), "subject" to Unsafe.value(m.subject),
            "in_reply_to" to Unsafe.value(m.inReplyTo).ifEmpty { null },
            "references" to JsonArray(m.references.map(Unsafe::value).filter { it.isNotEmpty() }.map(::JsonPrimitive)),
            "unread" to m.summary.unread, "starred" to m.summary.starred,
            "text" to Unsafe.block(text.take(maxChars), mapOf("source" to "email", "message_id" to (m.messageId ?: ""))),
            "truncated" to (text.length > maxChars), "attachments" to JsonArray(attachments), "unsubscribe" to (m.unsubscribe != null),
            "unsubscribe_url" to Unsafe.value(m.unsubscribe?.url).ifEmpty { null },
            "unsubscribe_mailto" to Unsafe.value(m.unsubscribe?.mail).ifEmpty { null }, *bcc)
    }
    fun ownAddresses(): Set<String> = accounts().flatMap { a -> mail.identities(a.id).map { it.address.trim().lowercase() } }.toSet()
    /** Related mail (desktop threadOf, tools.js:665-696): linked by Message-ID, In-Reply-To or References, or same base subject and people. */
    suspend fun threadOf(m: FullMessage, limit: Int = 10): List<JsonObject> {
        val ids = threadIds(m.messageId, m.inReplyTo, m.references); val self = normId(m.messageId)
        val subject = baseSubject(m.subject); val own = ownAddresses()
        val theirs = participants(m.from, m.to, m.cc).filter { it !in own }.toSet(); val seen = HashSet<String>()
        val hits = mail.listMessages(MailView(ViewKind.EVERYTHING)).sortedBy { if (it.role == FolderRole.ALL) 1 else 0 }.filter { r ->
            val mid = normId(r.messageId)
            if (r.id == m.id || (mid.isNotEmpty() && mid == self)) return@filter false
            val link = linked(ids, r)
            val similar = !link && subject.isNotEmpty() && baseSubject(r.subject) == subject && participants(r.from, r.to, r.cc).any { it in theirs }
            (link || similar) && seen.add(mid.ifEmpty { r.id })
        }
        return hits.sortedByDescending { it.date }.take(limit).map(::summary)
    }
    // Desktop mailutil.js linked(): it is one of the ids, it answers one of them, or its References name one.
    private fun linked(ids: Set<String>, r: MessageSummary): Boolean = normId(r.messageId).let { mid -> (mid.isNotEmpty() && mid in ids) ||
        (!r.inReplyTo.isNullOrEmpty() && normId(r.inReplyTo) in ids) || r.references.any { normId(it) in ids } }
    companion object {
        const val TEXT_MAX = 20000
        private val MESSAGE_ID_FORM = Regex("""^<[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]+@[A-Za-z0-9!#$%&'*+/=?^_`{|}~.-]+>$""")
        private val SUBJECT_PREFIX = Regex("^(?:re|fwd?|fw|antw|aw|doorst)(?:\\s*\\[\\d+\\])?\\s*:\\s*", RegexOption.IGNORE_CASE)
        private val ISO = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)
        private val MARKS = Regex("[\\u0300-\\u036f]")
        private val SPACES = Regex("\\s+")
        /** A Message-ID is a key agents pass on to link back to the email, so one in the usual <local@domain> form stays plain. */
        fun headerId(v: String?): String? =
            v.orEmpty().trim().takeIf { it.isNotEmpty() }?.let { s -> if (s.length <= 250 && MESSAGE_ID_FORM.matches(s)) s else Unsafe.value(s) }
        fun agentRole(role: FolderRole): String? = AgentFolders.role(role) // All Mail is `archive` to agents; a user folder is null
        fun iso(ms: Long): String? = if (ms == 0L) null else ISO.format(Instant.ofEpochMilli(ms)) // JS toISOString(), or null for no date
        fun normId(v: String?): String = v.orEmpty().trim().removePrefix("<").removeSuffix(">").lowercase()
        fun fold(s: String?): String = MARKS.replace(Normalizer.normalize(s.orEmpty(), Normalizer.Form.NFD), "").lowercase()
        fun baseSubject(subject: String?): String {
            var s = subject.orEmpty().trim()
            while (true) s = SUBJECT_PREFIX.replaceFirst(s, "").trim().takeIf { it != s } ?: break
            return s.lowercase().replace(SPACES, " ")
        }
        fun threadIds(messageId: String?, inReplyTo: String?, references: List<String>): Set<String> =
            (listOf(messageId, inReplyTo) + references).map(::normId).filter { it.isNotEmpty() }.toSet()
        fun participants(from: Address?, to: List<Address>, cc: List<Address>): List<String> =
            (listOfNotNull(from) + to + cc).map { it.address.trim().lowercase() }.filter { it.isNotEmpty() }
        fun emailAddr(a: Address?): JsonObject = jsonObjectOf("name" to Unsafe.value(a?.name), "address" to Unsafe.value(a?.address))
        fun people(list: List<Address>): JsonArray = JsonArray(list.map(::emailAddr))
    }
}
internal class MailReadTools(private val d: ToolDeps, private val lookup: MailLookup, private val drafts: DraftWriter) {
    suspend fun getContext(call: ToolCall): JsonObject {
        val view = d.screen.current; val c = call.conversation
        val openId = lookup.live(view.openMessageId); val boundId = c?.message?.let { lookup.locate(it) }
        val open = openId?.let { lookup.loadMessage(it) }; val bound = if (boundId != null && boundId != openId) lookup.loadMessage(boundId) else null
        val composer = d.composer.current()?.let(drafts::view)
        val today = Instant.ofEpochMilli(d.clock.now()).atZone(d.zone()).toLocalDate() // the injected clock, so a pinned clock pins the date
        val accounts = lookup.accounts().map { a ->
            jsonObjectOf("id" to a.id, "email" to a.email, "name" to a.name,
                "identities" to JsonArray(d.mail.identities(a.id).map { jsonObjectOf("address" to it.address, "name" to it.name) }),
                "folders" to JsonArray(lookup.publicFolders(a.id).map { jsonObjectOf("path" to it.path, "role" to it.role) }))
        }
        val missing = if (c?.message != null && boundId == null) {
            arrayOf<Pair<String, Any?>>("chat_message_missing" to true, "chat_message_subject" to Unsafe.value(c.message.subject))
        } else emptyArray()
        return jsonObjectOf("conversation_id" to c?.id, "agent" to (AgentIds.parseComputer(call.agent)?.second?.wire ?: call.agent),
            "today" to today.toString(), "time_zone" to runCatching { d.zone().id }.getOrNull(), "user" to jsonObjectOf("accounts" to JsonArray(accounts)),
            "meeting" to JsonNull, "open_message" to open?.let { lookup.fullView(it) }, "chat_message" to bound?.let { lookup.fullView(it) }, *missing,
            "thread" to JsonArray((bound ?: open)?.let { lookup.threadOf(it) } ?: emptyList()),
            "selection" to JsonArray(view.selectedIds.take(20).mapNotNull { lookup.summaryById(it) }), "composer" to composer,
            "view" to jsonObjectOf("scope" to (view.view.accountId ?: "all"), "view" to RukooJson.encodeToJsonElement(ViewKind.serializer(), view.view.kind),
                "folder" to view.view.folder))
    }
    suspend fun searchMail(args: JsonObject): JsonObject {
        val acc = args.str("account")?.let(lookup::findAccount); val unloaded = Collections.synchronizedList(mutableListOf<JsonObject>())
        val folderArg = args.str("folder")
        val list = if (folderArg != null) {
            val targets = acc?.let(::listOf) ?: lookup.accounts()
            val paths = targets.mapNotNull { a -> lookup.resolveFolder(a, folderArg)?.let { a to it } }
            if (paths.isEmpty()) throw ToolError("No folder ${Unsafe.value(folderArg)}. Folders: ${lookup.folderList(targets)}.")
            // User folders are only cached once opened. When opening fails (offline, signed out), an earlier copy is searched; a folder without
            // one has nothing to search, and the agent must not tell the user there is no such mail.
            coroutineScope {
                paths.map { (a, p) -> async {
                    try { d.mail.openFolder(a.id, p) } catch (e: CancellationException) { throw e } catch (e: Exception) {
                        if (d.mail.listMessages(MailView.folder(a.id, p)).isEmpty()) {
                            unloaded += jsonObjectOf("account" to a.email, "folder" to p, "error" to (e.message ?: e.javaClass.simpleName))
                        }
                    }
                } }.awaitAll()
            }
            if (unloaded.size == paths.size) {
                val where = unloaded.joinToString(", ") { "\"${it.str("folder")}\" in ${it.str("account")} (${it.str("error")})" }
                throw ToolError("Rukoo could not load $where, so it could not search there. Tell the user; this does not mean there is no such mail.")
            }
            paths.flatMap { (a, p) -> d.mail.listMessages(MailView.folder(a.id, p)) }
        } else d.mail.listMessages(MailView(ViewKind.EVERYTHING, acc?.id))
        val words = MailLookup.fold(args.str("query")).split(QUERY_SPACES).map { it.replace(TOKEN_EDGES, "") }.filter { it.isNotEmpty() }
        val from = MailLookup.fold(args.str("from")).trim(); val unread = args.bool("unread")
        fun person(a: Address?) = "${a?.name.orEmpty()} ${a?.address.orEmpty()}"
        val hits = list.filter { m ->
            if ((unread != null && m.unread != unread) || (from.isNotEmpty() && !MailLookup.fold(person(m.from)).contains(from))) return@filter false
            if (words.isEmpty()) return@filter true
            val hay = MailLookup.fold((listOf(m.subject, m.preview, person(m.from)) + m.to.map(::person) + m.cc.map(::person)).joinToString(" "))
            words.all { hay.contains(it) }
        }.sortedByDescending { it.date }
        val limit = args.long("limit")?.toInt() ?: 15
        val more = if (unloaded.isNotEmpty()) arrayOf<Pair<String, Any?>>("unloaded_folders" to JsonArray(unloaded.toList())) else emptyArray()
        return jsonObjectOf("results" to JsonArray(hits.take(limit).map(lookup::summary)), "total" to hits.size, *more)
    }
    // tools.js readableId(), hub.js relocate(): an id this chat gave the agent still reads its email after a move, found by its Message-ID.
    private suspend fun readableId(value: String?, call: ToolCall): String = try { lookup.resolveId(value) } catch (e: ToolError) {
        val c = if (e.ambiguous) null else call.conversation?.let { d.hub.get(it.id) }
        c?.let { relocate(it, value.orEmpty().trim()) } ?: throw e
    }
    private suspend fun relocate(c: Conversation, id: String): String? {
        if (id.isEmpty()) return null
        val attached = c.items.filterIsInstance<Item.User>().flatMap { it.emails.orEmpty() }.map { MessageRef(it.id, it.messageId, it.accountId) }
        val ref = (listOfNotNull(c.message) + c.continued.map { it.ref() } + attached).firstOrNull { it.id == id && !it.messageId.isNullOrEmpty() }
        return ref?.let { lookup.locate(it) }
    }
    suspend fun readMessage(args: JsonObject, call: ToolCall): JsonObject =
        lookup.fullView(d.mail.fullMessage(readableId(args.str("message_id"), call)), args.long("max_chars")?.toInt() ?: MailLookup.TEXT_MAX)
    suspend fun readAttachment(args: JsonObject, call: ToolCall): ToolOut {
        val id = readableId(args.str("message_id"), call); val index = args.long("index")!!.toInt()
        val full = d.mail.fullMessage(id)
        val meta = full.attachments.firstOrNull { it.index == index } ?: throw ToolError("That email has no attachment with index $index. " +
            "Attachments: ${full.attachments.joinToString(", ") { "${it.index}: ${Unsafe.value(it.filename)}" }.ifEmpty { "none" }}.")
        val a = d.mail.attachment(id, index); val name = FileResults.safeName(a.filename)
        val declared = a.contentType.ifEmpty { meta.contentType }.ifEmpty { "application/octet-stream" }.lowercase()
        val type = FileResults.mimeType(declared); val bytes = a.bytes.size // Rukoo goes by type; the sender's own words only show, tagged
        val info = jsonObjectOf("message_id" to id, "index" to index, "filename" to Unsafe.value(name), "content_type" to Unsafe.value(declared),
            "size" to bytes)
        if (FileResults.RISKY.containsMatchIn(name)) return ToolOut.Data(info.plus("blocked" to true,
            "note" to "Rukoo does not hand out programs or scripts from email. Tell the user what it is instead."))
        if (bytes > FileResults.ATTACHMENT_MAX) throw ToolError(
            "${Unsafe.value(name)} is ${FileResults.sizeText(bytes.toLong())}; Rukoo hands out attachments up to 10 MB.")
        val charset = a.charset ?: FileResults.charsetOf(meta.contentType) ?: "utf-8"
        return FileResults.result(info, name, type, a.bytes, uri = "rukoo://attachment/${UriComponent.encode(id)}/$index", source = "attachment",
            decode = { FileResults.decodeCharset(it, charset) })
    }
    // The files the user attached in this chat. Anyone can have chosen their names, so they are tagged like an email's attachment names.
    suspend fun readChatFile(args: JsonObject, call: ToolCall): ToolOut {
        val c = call.conversation?.let { d.hub.get(it.id) ?: it }
            ?: throw ToolError("Rukoo does not know which chat this is. Pass the conversation_id from the message.")
        val list = c.files; val wanted = args.str("file_id")
        if (wanted.isNullOrEmpty()) return ToolOut.Data(jsonObjectOf("conversation_id" to c.id, "files" to JsonArray(list.map { f ->
            jsonObjectOf("file_id" to f.id, "filename" to Unsafe.value(f.name), "content_type" to f.type, "size" to f.size) })))
        val want = wanted.trim()
        val f = list.firstOrNull { it.id == want } ?: throw ToolError("This chat has no file with file_id ${Unsafe.value(want)}. " +
            "Its files: ${list.joinToString(", ") { "${it.id}: ${Unsafe.value(it.name)}" }.ifEmpty { "none" }}.")
        val content = recoverUnlessCancelled({ throw ToolError("Rukoo no longer has ${Unsafe.value(f.name)}. Ask the user to attach it again.") }) {
            withContext(kotlinx.coroutines.Dispatchers.IO) { d.chatFiles.read(c, f) }
        }
        val info = jsonObjectOf("conversation_id" to c.id, "file_id" to f.id, "filename" to Unsafe.value(f.name), "content_type" to f.type,
            "size" to content.size)
        return FileResults.result(info, f.name, f.type, content, uri = "rukoo://chat-file/${UriComponent.encode(c.id)}/${f.id}/${UriComponent.encode(f.name)}",
            source = "file", decode = FileResults::decodeText)
    }
    private companion object {
        private val QUERY_SPACES = Regex("[\\s\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff]+")
        private val TOKEN_EDGES = Regex("^[\"'(\\[]+|[\"')\\].,;:!?]+$")
    }
}
/** mail_action (tools.js:1250-1525): checks the request and hands it to the hub, which runs every mail action, as desktop's does. */
internal class MailActions(private val d: ToolDeps, private val lookup: MailLookup) {
    private val titles = HubMailActions(d.mail)
    suspend fun request(args: JsonObject, call: ToolCall): JsonObject {
        val action = args.str("action").orEmpty()
        val ids = mutableListOf<String>(); val bad = mutableListOf<String>()
        for (v in args.list("message_ids").orEmpty().map { (it as JsonPrimitive).content }.distinct()) {
            try { ids += lookup.resolveId(v) } catch (e: ToolError) { if (e.ambiguous) throw e else bad += v }
        }
        if (bad.isNotEmpty()) throw ToolError(
            "Unknown message ids: ${bad.joinToString(", ") { Unsafe.value(it) }}. Ids change when mail moves; use search_mail for current ids.")
        val accounts = ids.mapNotNull { MessageIds.decode(it)?.accountId }.distinct().mapNotNull { lookup.account(it) }
        val folder = args.str("folder")
        if (action == "move") {
            if (folder.isNullOrEmpty()) throw ToolError("folder is required for move.")
            val missing = accounts.filter { lookup.resolveFolder(it, folder) == null }
            if (missing.isNotEmpty()) throw ToolError("No folder ${Unsafe.value(folder)}. Folders: ${lookup.folderList(missing)}.")
        }
        if (action == "archive") {
            val none = accounts.filter { d.mail.archiveFolder(it.id) == null }
            if (none.isNotEmpty()) throw ToolError("${none.joinToString(", ") { it.email }} has no archive folder. Use move instead.")
        }
        val c = ensureConversation(d, lookup, call)
        val spec = MailApproval(action, ids, if (action == "move") folder else null, ids.map { d.mail.pinOf(it) ?: MessagePin() })
        val title = titles.title(spec)
        // The setting covers archive, move and mark, as desktop's Auto does. Deleting and unsubscribing always ask, and so does a move into
        // Trash, a delete by another name, or into Spam, which empties itself and learns from the move (permission.js).
        val asks = action == "move" && accounts.any { a ->
            val target = lookup.resolveFolder(a, folder)
            lookup.publicFolders(a.id).any { it.path == target && (it.role == "trash" || it.role == "junk") }
        }
        if (d.agentSettings().autoMailActions && action != "unsubscribe" && action != "trash" && !asks) return runNow(c.id, spec, title)
        val fields = ids.take(6).map { id -> d.mail.summary(id).let { m ->
            ApprovalField(m?.from?.let { it.name.ifEmpty { it.address } }.orEmpty(), m?.subject?.ifEmpty { null } ?: "(no subject)") } }.toMutableList()
        if (ids.size > 6) fields += ApprovalField("", "and ${ids.size - 6} more")
        val ticket = d.hub.requestApproval(c.id, ApprovalRequest(title = title, detail = "", fields = fields,
            choices = listOf(ApprovalChoice("approve", HubMailActions.VERBS.getValue(action).first, ChoiceKind.PRIMARY),
                ApprovalChoice("decline", "Cancel", ChoiceKind.DEFAULT)), source = "rukoo", kind = ApprovalKind.MAIL, mail = spec))
        return jsonObjectOf("conversation_id" to c.id, "proposal_id" to ticket.itemId, "status" to "waiting_for_user",
            "note" to "Rukoo is asking the user. Do not repeat the request; you will be told the outcome in your next message.")
    }
    private suspend fun runNow(cid: String, spec: MailApproval, title: String): JsonObject {
        val result = d.hub.runMailAction(cid, spec, title, d.mailWaitMs) ?: return jsonObjectOf("conversation_id" to cid, "status" to "in_progress",
            "note" to "Rukoo is still doing this. You will be told the outcome in your next message; do not repeat the request.")
        return jsonObjectOf("conversation_id" to cid, "status" to "done", "done" to result.done.size,
            "failed" to JsonArray(result.failed.map { (id, error) -> jsonObjectOf("id" to id, "error" to Unsafe.inline(error, "mail result")) }),
            "undoable" to result.undo.isNotEmpty(), "summary" to Unsafe.inline(result.text, "mail result"))
    }
}
sealed interface ToolOut {
    data class Data(val value: JsonObject) : ToolOut; data class Raw(val content: JsonArray, val structured: JsonObject? = null) : ToolOut
}
/** A file as read_attachment and read_chat_file hand it out (tools.js:918-969); every MCP caller of the phone is remote, so never a local_path. */
object FileResults {
    const val ATTACHMENT_MAX = 10 * 1024 * 1024; private const val ATTACHMENT_TEXT_MAX = 200000; private const val IMAGE_MAX = 5 * 1024 * 1024
    private val TEXT_TYPES = Regex("^(text/|application/(json|xml|csv|x-yaml|yaml|ics)\\b)")
    private val TEXT_EXT = Regex("\\.(csv|md|markdown|ics|txt|json|xml|yaml|yml|log|vcf)$", RegexOption.IGNORE_CASE)
    private val IMAGE_TYPES = Regex("^image/(png|jpeg|gif|webp)$")
    private val MIME_FORM = Regex("^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$")
    // Programs and launchers are never handed out from mail (files.js:7). Android adds its own packages (apk, apks, xapk, aab).
    val RISKY = Regex(
        "\\.(dmg|pkg|mpkg|command|tool|terminal|scpt|scptd|applescript|workflow|app|prefpane|fileloc|inetloc|webloc|exe|bat|cmd|com|scr|pif|lnk|url|" +
            "hta|js|jse|vbs|vbe|wsf|wsh|ps1|psm1|psd1|msi|msp|mst|reg|cpl|jar|appref-ms|application|gadget|inf|scf|sct|chm|iso|img|vhd|vhdx|msc|xll|" +
            "library-ms|settingcontent-ms|sh|bash|zsh|fish|ksh|csh|desktop|appimage|run|apk|apks|xapk|aab)$", RegexOption.IGNORE_CASE)
    private val UNSAFE_NAME = Regex("[<>:\"|?*\\u0000-\\u001f\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069]")
    private val NAME_EDGES = Regex("^[.\\s]+|[.\\s]+$")
    /** One safe file name: no folders, no bidi tricks (files.js safeName). */
    fun safeName(name: String?): String =
        name.orEmpty().replace(Regex("[\\\\/]"), "_").replace(UNSAFE_NAME, "_").replace(NAME_EDGES, "").ifEmpty { "attachment" }
    fun mimeType(v: String?): String = v.orEmpty().substringBefore(';').trim().lowercase().let { if (MIME_FORM.matches(it)) it else "application/octet-stream" }
    fun isPdf(bytes: ByteArray): Boolean = String(bytes, 0, minOf(bytes.size, 1024), Charsets.ISO_8859_1).contains("%PDF-") // whatever its name says
    fun sizeText(n: Long): String =
        if (n < 1024 * 1024) "${maxOf(1, Math.round(n / 1024.0))} KB" else String.format(java.util.Locale.ROOT, "%.1f MB", n / 1024.0 / 1024.0)
    fun charsetOf(type: String?): String? = Regex("charset=\"?([^\";\\s]+)", RegexOption.IGNORE_CASE).find(type.orEmpty())?.groupValues?.get(1)
    /** Mail text in the charset it declares, as desktop's decodeCharset: UTF-8 when Java doesn't know it. */
    fun decodeCharset(bytes: ByteArray, charset: String?): String =
        String(bytes, runCatching { Charset.forName(charset.orEmpty().ifEmpty { "utf-8" }.trim()) }.getOrNull() ?: Charsets.UTF_8)
    /** A user's text file: UTF-16 or UTF-8 by its byte order mark, else strict UTF-8, else Windows-1252 (chatfiles.js). */
    fun decodeText(bytes: ByteArray): String {
        if (bytes.size >= 2 && bytes[0] == 0xff.toByte() && bytes[1] == 0xfe.toByte()) return String(bytes, 2, bytes.size - 2, Charsets.UTF_16LE)
        if (bytes.size >= 2 && bytes[0] == 0xfe.toByte() && bytes[1] == 0xff.toByte()) return String(bytes, 2, bytes.size - 2, Charsets.UTF_16BE)
        val start = if (bytes.size >= 3 && bytes[0] == 0xef.toByte() && bytes[1] == 0xbb.toByte() && bytes[2] == 0xbf.toByte()) 3 else 0
        return try {
            Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(bytes, start, bytes.size - start)).toString()
        } catch (_: CharacterCodingException) { String(bytes, start, bytes.size - start, Charset.forName("windows-1252")) }
    }
    suspend fun result(info: JsonObject, name: String, type: String, content: ByteArray, uri: String, source: String, decode: (ByteArray) -> String,
    ): ToolOut = withContext(Dispatchers.Default) {
        val pdf = isPdf(content)
        if (!pdf && (TEXT_TYPES.containsMatchIn(type) || TEXT_EXT.containsMatchIn(name))) {
            val text = decode(content).removePrefix("\uFEFF")
            return@withContext ToolOut.Data(info.plus("text" to Unsafe.block(text.take(ATTACHMENT_TEXT_MAX), mapOf("source" to source, "filename" to name)),
                "truncated" to (text.length > ATTACHMENT_TEXT_MAX)))
        }
        val data = Base64.getEncoder().encodeToString(content)
        if (IMAGE_TYPES.matches(type) && content.size <= IMAGE_MAX) {
            // No structured result: Codex passes only that on when there is one, and the image would never reach it. The note comes before
            // the image: it cannot carry tags, and its text can be anyone's.
            val note = info.plus("note" to "The image follows. ${Unsafe.IMAGE_DATA}")
            return@withContext ToolOut.Raw(JsonArray(listOf(textBlock(note), jsonObjectOf("type" to "image", "data" to data, "mimeType" to type))))
        }
        val resource = jsonObjectOf("type" to "resource", "resource" to jsonObjectOf("uri" to uri, "mimeType" to type, "blob" to data))
        // A PDF (no reader on the phone) says why there is no text; an Office file, an archive, or a too big image reaches the agent untagged.
        val full = if (pdf) info.plus("failed" to "error", "note" to "Rukoo could not extract text from this PDF: ${Unsafe.PDF_FAILED_ERROR}. " +
            "The file itself is attached as a resource. ${Unsafe.FILE_DATA}")
        else info.plus("note" to "The file is attached as a resource. ${if (IMAGE_TYPES.matches(type)) Unsafe.IMAGE_DATA else Unsafe.FILE_DATA}")
        ToolOut.Raw(JsonArray(listOf(textBlock(full), resource)), full)
    }
    fun textBlock(data: JsonObject): JsonObject = jsonObjectOf("type" to "text", "text" to RukooJson.encodeToString(JsonElement.serializer(), data))
}
private class ComposerBusy : Exception("The user is writing another email in the composer.")
// write_draft and get_draft (tools.js:1045-1154) on the phone's one composer, with the desktop panel's rules for replacing what is open
// (panel.js:1939-2029): a chat not on screen never replaces the user's words or another email; the chat on screen may, unless someone wrote in it.
internal class DraftWriter(private val d: ToolDeps, private val lookup: MailLookup) {
    // Desktop gives the composer 20 seconds; finding and loading the email can wait for the server, so the whole write has that limit.
    suspend fun write(args: JsonObject, call: ToolCall): JsonObject = withTimeoutOrNull(d.draftWaitMs) { writeNow(args, call) }
        ?: throw ToolError("Rukoo did not respond in time, so the draft could not be shown. Check with get_draft before trying again.")
    private suspend fun writeNow(args: JsonObject, call: ToolCall): JsonObject {
        val bound = call.conversation; val mode = args.str("mode")
        val given = args.nonEmptyStr("message_id"); val ref = bound?.message
        val messageId = when {
            given != null -> lookup.resolveId(given)
            mode == "new" -> null
            ref != null -> { // never fall back to whatever email is open: the reply would go to someone else
                val located = lookup.locate(ref)
                if (d.hub.get(bound.id) == null) throw ToolError("This chat was deleted, so Rukoo did not write the draft.")
                located ?: throw ToolError("Rukoo cannot find the email this chat is about any more (it may have moved to another folder or been " +
                    "deleted). Pass message_id: search_mail with its folder finds the current id.")
            }
            else -> lookup.live(d.screen.current.openMessageId)
        }
        val finalMode = mode ?: if (messageId != null) "reply" else "new"
        if (finalMode != "new" && messageId == null) throw ToolError("Mode \"$finalMode\" needs an email: pass message_id, or use mode \"new\".")
        // Recipients the agent did not pass stay absent, so the composer keeps its own; an empty list clears the field.
        val to = people(args.list("to"), "to"); val cc = people(args.list("cc"), "cc"); val bcc = people(args.list("bcc"), "bcc")
        val subject = if (args.has("subject")) args.str("subject").orEmpty() else null
        val format = args.str("format") ?: "markdown"; val body = args.str("body").orEmpty()
        val html = DraftHtml.toHtml(body, format)
        if (html.length > DRAFT_HTML_MAX) throw ToolError("The draft is too long for the composer: ${html.length} characters once formatted, " +
            "the limit is $DRAFT_HTML_MAX. Write a shorter one.") // refused whole, before a chat is made, as it would be cut off mid-way
        val c = ensureConversation(d, lookup, call); val rich = if (format == "text") null else RichText.trim(RichText.parse(html))
        val bodyText = if (rich == null) body.trim() else RichText.plain(rich); val bodyHtml = rich?.takeUnless { it.isPlain }?.let(RichText::toHtml)
        val target = if (finalMode == "new") null else messageId; val kind = KINDS.getValue(finalMode)
        val fields = target?.let { id ->
            recoverUnlessCancelled({ e -> throw ToolError("Rukoo could not update the composer: ${e.message ?: e.javaClass.simpleName}") }) {
                d.mail.replyFields(id, kind)
            }
        }
        val agentName = d.hub.agentName(call.agent)
        // On the composer's thread, and finished once started: a write the deadline stops halfway would leave a composer changed without its card.
        val shown = withContext(NonCancellable + d.mainContext) {
            val placed = try { place(c, kind, fields, agentName, bodyText, bodyHtml, to, cc, bcc, subject) } catch (_: ComposerBusy) { null }
            placed?.also { s ->
                d.hub.addItem(c.id, Item.Draft(id = "", at = 0, mode = DraftMode.entries.first { it.name.lowercase() == finalMode }, to = s.to,
                    subject = s.subject, summary = bodyText.replace(Regex("\\s+"), " ").trim().take(160), messageRef = target,
                    composerKey = s.id, undone = false)) // the composer's Undo and the card's Show and Undo compare it with ComposerState.id
            }
        } ?: throw ToolError("The user is writing another email in Rukoo's composer, so the draft was not shown. Do not retry on your own: ask the " +
            "user to finish or close that email, then write the draft again. You can put the text in the chat meanwhile.")
        return jsonObjectOf("ok" to true, "conversation_id" to c.id, "draft" to jsonObjectOf("mode" to finalMode, "to" to MailLookup.people(shown.to),
            "cc" to MailLookup.people(shown.cc), "subject" to Unsafe.value(shown.subject), "body_text" to shown.body.take(MailLookup.TEXT_MAX)),
            "note" to "The draft is in the composer. The user reviews and sends it; you cannot send email.")
    }
    // Puts the draft in the composer, or throws [ComposerBusy]; returns what the composer holds now. Not suspend, so nothing stops it halfway.
    private fun place(c: Conversation, kind: ReplyKind, fields: ComposerFields?, agentName: String, body: String, bodyHtml: String?,
        to: List<Address>?, cc: List<Address>?, bcc: List<Address>?, subject: String?): ComposerState {
        // A chat that is not on screen, or one an agent started from elsewhere, never closes what the user is writing.
        val background = !d.screen.current.let { it.foreground && it.chatConversationId == c.id } || c.origin == Origin.EXTERNAL
        val current = d.composer.current()
        if (current != null) {
            // Mine: this chat's agent wrote what is there. Theirs: the user's own words (the body never holds the signature), typed since
            // the composer opened, a draft they reopened, or an agent draft they changed (the UI clears draftedBy then).
            val mine = current.draftedBy != null && (if (current.draftedIn != null) current.draftedIn == c.id else current.draftedBy == agentName)
            val theirs = current.draftedBy == null && (current.dirty || current.body.isNotBlank() || current.replyKind == ReplyKind.DRAFT)
            val fit = fits(current, fields, kind, mine, theirs)
            // A reopened draft keeps no record of reply or reply-all: recipients left out follow the mode, so a private reply drops the old Cc.
            val envelope = if (fit && current.replyKind == ReplyKind.DRAFT && fields != null && (to == null || cc == null)) fields.to to fields.cc else null
            // A chat that is not on screen leaves the user's words alone even where it would fit; the chat on screen may rewrite them.
            if (background && theirs) throw ComposerBusy()
            if (fit) {
                val next = current.copy(to = to ?: envelope?.first ?: current.to, cc = cc ?: envelope?.second ?: current.cc, bcc = bcc ?: current.bcc,
                    subject = subject ?: current.subject, body = body, bodyHtml = bodyHtml, draftedBy = agentName, draftedIn = c.id, dirty = true)
                // The user may have closed or replaced it while the email loaded: only write into the same composer.
                var wrote = false; d.composer.update { now -> if (now.id == current.id) next.also { wrote = true } else now }
                if (!wrote) throw ComposerBusy() else return next
            }
            if (background || ((current.dirty || theirs) && !mine)) throw ComposerBusy()
        }
        return build(fields, agentName, c.id, body, bodyHtml, to, cc, bcc, subject).also { d.composer.open(it) }
    }
    // The open composer is this write's: the same email in the same mode, a reopened draft answering it, or an untouched or own new email.
    private fun fits(current: ComposerState, fields: ComposerFields?, kind: ReplyKind, mine: Boolean, theirs: Boolean): Boolean = when {
        fields == null -> current.replyKind == ReplyKind.NEW && (mine || !theirs)
        current.replyKind == ReplyKind.DRAFT -> (kind == ReplyKind.REPLY || kind == ReplyKind.REPLY_ALL) && !current.inReplyTo.isNullOrEmpty() &&
            MailLookup.normId(current.inReplyTo) == MailLookup.normId(fields.inReplyTo)
        else -> current.sourceMessageId == fields.sourceMessageId && current.replyKind == kind
    }
    private fun build(fields: ComposerFields?, agentName: String, conversationId: String, body: String, bodyHtml: String?,
        to: List<Address>?, cc: List<Address>?, bcc: List<Address>?, subject: String?): ComposerState {
        if (fields == null) {
            val accountId = d.defaultAccountId()?.takeIf { id -> lookup.accounts().any { it.id == id } } ?: lookup.accounts().firstOrNull()?.id
            val from = lookup.account(accountId)?.let { ReplyBuilder.defaultIdentity(it, d.mail.identities(it.id)) }?.let { Address(it.name, it.address) }
            return ComposerState(accountId = accountId, from = from, to = to.orEmpty(), cc = cc.orEmpty(), bcc = bcc.orEmpty(), subject = subject.orEmpty(),
                body = body, bodyHtml = bodyHtml, replyKind = ReplyKind.NEW, draftedBy = agentName, draftedIn = conversationId, dirty = true)
        }
        return fields.toComposerState().copy(to = to ?: fields.to, cc = cc ?: fields.cc, bcc = bcc ?: fields.bcc, subject = subject ?: fields.subject,
            body = body, bodyHtml = bodyHtml, draftedBy = agentName, draftedIn = conversationId, dirty = true)
    }
    fun current(): JsonObject = d.composer.current()?.let(::view) ?: jsonObjectOf("open" to false)
    fun view(state: ComposerState): JsonObject {
        fun with(list: List<Address>, field: String) = MailLookup.people(Recipients.merge(list, Recipients.parse(state.typed[field].orEmpty())))
        return jsonObjectOf("open" to true, "mode" to MODE_NAMES.getValue(state.replyKind), "from" to state.from?.address?.ifEmpty { null },
            "to" to with(state.to, "to"), "cc" to with(state.cc, "cc"), "bcc" to with(state.bcc, "bcc"), "subject" to Unsafe.value(state.subject),
            "text" to state.body.take(MailLookup.TEXT_MAX), "truncated" to (state.body.length > MailLookup.TEXT_MAX), "agent" to state.draftedBy,
            "dirty" to state.dirty)
    }
    companion object {
        private const val DRAFT_HTML_MAX = 200000
        private val KINDS = mapOf("reply" to ReplyKind.REPLY, "reply_all" to ReplyKind.REPLY_ALL, "forward" to ReplyKind.FORWARD, "new" to ReplyKind.NEW)
        private val MODE_NAMES = mapOf(ReplyKind.REPLY to "reply", ReplyKind.REPLY_ALL to "replyAll", ReplyKind.FORWARD to "forward", // getDraft's
            ReplyKind.NEW to "new", ReplyKind.DRAFT to "draft")
        private val ADDRESS = Regex("^[^@\\s<>,;]+@[^@\\s<>,;]+$"); private val SPLIT = Regex("[,;](?=(?:[^\"]*\"[^\"]*\")*[^\"]*$)")
        private val NAMED = Regex("^\\s*\"?([^\"<]*?)\"?\\s*<([^>]+)>\\s*$")
        fun people(list: List<JsonElement>?, field: String): List<Address>? {
            if (list == null) return null
            val out = mutableListOf<Address>()
            for (v in list) {
                val parts: List<Pair<String, String>> = when (v) {
                    is JsonPrimitive -> v.content.split(SPLIT).map { p ->
                        NAMED.find(p)?.let { it.groupValues[1].trim() to it.groupValues[2].trim() } ?: ("" to p.trim())
                    }
                    is JsonObject -> listOf(v.str("name").orEmpty().trim() to v.str("address").orEmpty().trim())
                    else -> emptyList()
                }
                for ((name, address) in parts) if (address.isNotEmpty()) {
                    if (!ADDRESS.matches(address)) throw ToolError("$field: ${Unsafe.value(address)} is not an email address.")
                    out += Address(name.take(200), address.take(320))
                }
            }
            return out
        }
    }
}
/** An agent's draft body as the composer's HTML (desktop markdown.js, one to one): a `<div>` per line, a small markdown subset, safe links only. */
object DraftHtml {
    private val ESC = mapOf('&' to "&amp;", '<' to "&lt;", '>' to "&gt;", '"' to "&quot;", '\'' to "&#39;")
    fun esc(s: String): String = buildString(s.length) { for (c in s) append(ESC[c] ?: c) }
    private val SAFE_HREF = Regex("^(https?://|mailto:)", RegexOption.IGNORE_CASE)
    private const val EMPTY = "<div><br></div>"
    private val CONTROL = Regex("[\\u0000-\\u0008\\u000b\\u000c\\u000e-\\u001f\\u007f]")
    private val EDGE_NEWLINES = Regex("^\\n+|\\n+$")
    private fun clean(text: String): String = text.replace(Regex("\\r\\n?"), "\n").replace(CONTROL, "")
    private fun line(html: String) = if (html.isNotEmpty()) "<div>$html</div>" else EMPTY
    fun textToHtml(text: String): String = clean(text).replace(EDGE_NEWLINES, "").split('\n').joinToString("") { line(esc(it)) }
    private val CODE = Regex("`([^`\\n]+)`")
    private val LINK = Regex("\\[([^\\]\\n]+)]\\(\\s*<?([^)\\s>]+)>?(?:\\s+\"[^\"]*\")?\\s*\\)")
    private val URL = Regex("\\b(https?://[^\\s<>()]+[^\\s<>().,;:!?'\"\\]])")
    private val MAILTO = Regex("\\bmailto:[^\\s<>()]+[^\\s<>().,;:!?'\"\\]]")
    private val SLOT = Regex("\\u0000(\\d+)\\u0000")
    private fun inline(src: String): String {
        val slots = mutableListOf<String>()
        fun keep(html: String): String { slots += html; return "\u0000${slots.size - 1}\u0000" }
        var s = CODE.replace(src) { keep("<code>${esc(it.groupValues[1])}</code>") }
        s = LINK.replace(s) { m ->
            val (label, url) = m.groupValues[1] to m.groupValues[2]
            keep(if (SAFE_HREF.containsMatchIn(url)) "<a href=\"${esc(url)}\">${inlineText(label)}</a>" else inlineText(label))
        }
        s = URL.replace(s) { keep("<a href=\"${esc(it.value)}\">${esc(it.value)}</a>") }
        s = MAILTO.replace(s) { keep("<a href=\"${esc(it.value)}\">${esc(it.value.substring(7))}</a>") }
        return SLOT.replace(emphasis(esc(s))) { slots[it.groupValues[1].toInt()] }
    }
    private fun inlineText(src: String) = emphasis(esc(src)) // link labels may carry emphasis but no further links
    private val BOLD_STARS = Regex("\\*\\*(?=\\S)([^*]+?)(?<=\\S)\\*\\*")
    private val BOLD_UNDERSCORES = Regex("(^|[^\\w])__(?=\\S)([^_]+?)(?<=\\S)__(?!\\w)")
    private val ITALIC_STAR = Regex("(^|[^\\w*])\\*(?=\\S)([^*\\n]+?)(?<=\\S)\\*(?![\\w*])")
    // Underscores only count at word edges, so snake_case and file_names stay as they are.
    private val ITALIC_UNDERSCORE = Regex("(^|[^\\w])_(?=\\S)([^_\\n]+?)(?<=\\S)_(?!\\w)")
    private fun emphasis(html: String): String = html.replace(BOLD_STARS, "<b>$1</b>").replace(BOLD_UNDERSCORES, "$1<b>$2</b>")
        .replace(ITALIC_STAR, "$1<i>$2</i>").replace(ITALIC_UNDERSCORE, "$1<i>$2</i>")
    private val BULLET = Regex("^\\s{0,3}[-*+]\\s+(.*)$"); private val ORDERED = Regex("^\\s{0,3}\\d{1,3}[.)]\\s+(.*)$")
    private val QUOTE = Regex("^\\s{0,3}>\\s?(.*)$"); private val HEADING = Regex("^\\s{0,3}#{1,6}\\s+(.*?)\\s*#*\\s*$")
    private val FENCE = Regex("^\\s{0,3}```"); private val RULE = Regex("^\\s{0,3}([-*_])(\\s*\\1){2,}\\s*$")
    fun markdownToHtml(text: String): String {
        val lines = clean(text).replace(EDGE_NEWLINES, "").split('\n'); val out = mutableListOf<String>()
        var blank = false; var i = 0
        fun block(html: String) {
            if (blank && out.isNotEmpty()) out += EMPTY
            blank = false; out += html
        }
        fun take(re: Regex): List<String> { // the first groups of the lines from [i] on that [re] matches whole
            val got = mutableListOf<String>()
            while (i < lines.size) got += (re.matchEntire(lines[i]) ?: break).groupValues[1].also { i++ }
            return got
        }
        while (i < lines.size) {
            val l = lines[i]
            when {
                l.isBlank() -> { blank = true; i++ }
                FENCE.containsMatchIn(l) -> {
                    val body = mutableListOf<String>(); i++
                    while (i < lines.size && !FENCE.containsMatchIn(lines[i])) body += lines[i++]
                    i++
                    block("<pre><code>${esc(body.joinToString("\n"))}</code></pre>")
                }
                RULE.matches(l) -> { block("<hr>"); i++ }
                BULLET.matches(l) -> block("<ul>${take(BULLET).joinToString("") { "<li>${inline(it)}</li>" }}</ul>")
                ORDERED.matches(l) -> block("<ol>${take(ORDERED).joinToString("") { "<li>${inline(it)}</li>" }}</ol>")
                QUOTE.matches(l) -> block("<blockquote>${take(QUOTE).joinToString("") { line(inline(it)) }}</blockquote>")
                else -> { // headings read as shouting in an email; a bold line keeps the structure without the size
                    val heading = HEADING.matchEntire(l)
                    block(line(if (heading != null) "<b>${inline(heading.groupValues[1])}</b>" else inline(l)))
                    i++
                }
            }
        }
        return out.joinToString("")
    }
    fun toHtml(text: String, format: String = "markdown"): String = when (format) { "html" -> text; "text" -> textToHtml(text); else -> markdownToHtml(text) }
}
