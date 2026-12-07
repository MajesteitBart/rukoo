package nl.bvdm.rukoo.workspaces

import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import nl.bvdm.rukoo.account.AccountDetails
import nl.bvdm.rukoo.account.BorrowedSession
import nl.bvdm.rukoo.core.RukooJson
import nl.bvdm.rukoo.core.jsonObjectOf
import nl.bvdm.rukoo.core.net.readResponse
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okio.BufferedSink

data class Created<T>(val value: T, val created: Boolean)
/** The team chat routes of the Rukoo account server. A denial is never retried under another account. */
class WorkspaceClient internal constructor(private val http: WorkspaceHttp, private val session: () -> BorrowedSession?,
    private val refused: (BorrowedSession) -> Unit) {
    suspend fun identity(): AccountDetails = fetch<AccountDetails>("/v1/account")
    suspend fun list(): List<WorkspaceRef> = fetch<WorkspaceList>("/v1/workspaces").workspaces
    suspend fun create(name: String, displayName: String) = post<Joined>("/v1/workspaces", jsonObjectOf("name" to name, "displayName" to displayName))
    suspend fun get(w: String): WorkspaceDetails = fetch<WorkspaceDetails>(ws(w))
    suspend fun deleteWorkspace(w: String) = none("DELETE", ws(w))
    suspend fun members(w: String): MembersPage = fetch<MembersPage>(ws(w, "/members"))
    suspend fun renameMe(w: String, name: String): Member = patch<MeAnswer>(ws(w, "/members/me"), jsonObjectOf("name" to name)).me
    suspend fun setRole(w: String, member: String, role: String) = patch<MemberAnswer>(ws(w, "/members/${id(member)}"), jsonObjectOf("role" to role)).member
    suspend fun removeMember(w: String, member: String) = none("DELETE", ws(w, "/members/${id(member)}"))
    suspend fun leave(w: String) = none("DELETE", ws(w, "/members/me"))
    suspend fun invites(w: String): List<Invite> = fetch<InvitesPage>(ws(w, "/invites")).invites
    suspend fun createInvite(w: String, role: String, channels: List<String>, expiresIn: Long?): CreatedInvite =
        post<CreatedInvite>(ws(w, "/invites"), buildJsonObject {
            put("role", role); putJsonArray("channels") { channels.forEach { add(it) } }
            if (expiresIn != null) put("expiresIn", expiresIn)
        })
    suspend fun withdrawInvite(w: String, invite: String) = none("DELETE", ws(w, "/invites/${id(invite)}"))
    suspend fun previewInvite(w: String, secret: String) = post<InvitePreview>(ws(w, "/invites/preview"), jsonObjectOf("invite" to secret))
    suspend fun join(w: String, secret: String, name: String) = created<Joined>(ws(w, "/join"), jsonObjectOf("invite" to secret, "name" to name))
    suspend fun channels(w: String): List<Channel> = fetch<ChannelsPage>(ws(w, "/channels")).channels
    suspend fun createChannel(w: String, name: String, visibility: String): Channel =
        post<ChannelAnswer>(ws(w, "/channels"), jsonObjectOf("name" to name, "visibility" to visibility)).channel
    suspend fun renameChannel(w: String, channel: String, name: String): Channel =
        patch<ChannelAnswer>(ws(w, "/channels/${id(channel)}"), jsonObjectOf("name" to name)).channel
    suspend fun archiveChannel(w: String, channel: String): Channel =
        patch<ChannelAnswer>(ws(w, "/channels/${id(channel)}"), jsonObjectOf("archived" to true)).channel
    suspend fun joinChannel(w: String, channel: String): Channel = post<ChannelAnswer>(ws(w, "/channels/${id(channel)}/join")).channel
    suspend fun channelMembers(w: String, channel: String) = fetch<RoomMembersPage>(ws(w, "/channels/${id(channel)}/members")).members
    suspend fun admit(w: String, channel: String, member: String): RoomMember =
        post<RoomMember>(ws(w, "/channels/${id(channel)}/members"), jsonObjectOf("member" to member))
    suspend fun setChannelRole(w: String, channel: String, member: String, role: String): RoomMember =
        patch<RoomMember>(ws(w, "/channels/${id(channel)}/members/${id(member)}"), jsonObjectOf("role" to role))
    suspend fun removeFromChannel(w: String, channel: String, member: String, successor: String? = null) =
        none("DELETE", ws(w, "/channels/${id(channel)}/members/${id(member)}") + successorQuery(successor))
    suspend fun leaveChannel(w: String, channel: String, successor: String? = null) =
        none("DELETE", ws(w, "/channels/${id(channel)}/members/me") + successorQuery(successor))
    suspend fun startDm(w: String, members: List<String>): Created<Change> =
        created<DmAnswer>(ws(w, "/dms"), buildJsonObject { putJsonArray("members") { members.forEach { add(it) } } })
            .let { Created(it.value.dm, it.created) }
    suspend fun leaveDm(w: String, dm: String) = none("POST", ws(w, "/dms/${id(dm)}/leave"))
    suspend fun blocks(w: String): List<Block> = fetch<BlocksPage>(ws(w, "/blocks")).blocks
    suspend fun block(w: String, member: String): Created<Block> =
        created<BlockAnswer>(ws(w, "/blocks"), jsonObjectOf("member" to member)).let { Created(it.value.block, it.created) }
    suspend fun unblock(w: String, member: String) = none("DELETE", ws(w, "/blocks/${id(member)}"))
    suspend fun agents(w: String): List<Agent> = fetch<AgentsPage>(ws(w, "/agents")).agents
    suspend fun createAgent(w: String, name: String, answers: String, members: List<String>, agents: Boolean): MadeAgent =
        post<MadeAgent>(ws(w, "/agents"), buildJsonObject {
            put("name", name); put("answers", answers)
            putJsonArray("members") { members.forEach { add(it) } }; put("agents", agents)
        })
    suspend fun updateAgent(w: String, agent: String, name: String? = null, answers: String? = null, members: List<String>? = null,
        agents: Boolean? = null): Agent = patch<AgentAnswer>(ws(w, "/agents/${id(agent)}"), buildJsonObject {
        if (name != null) put("name", name); if (answers != null) put("answers", answers)
        if (members != null) putJsonArray("members") { members.forEach { add(it) } }; if (agents != null) put("agents", agents)
    }).agent
    suspend fun agentKey(w: String, agent: String): MadeAgent = post<MadeAgent>(ws(w, "/agents/${id(agent)}/key"))
    suspend fun removeAgent(w: String, agent: String) = none("DELETE", ws(w, "/agents/${id(agent)}"))
    suspend fun post(w: String, conversation: String, body: SendBody): SendAck =
        post<SendAck>(ws(w, "/conversations/${id(conversation)}/messages"), RukooJson.encodeToJsonElement(SendBody.serializer(), body))
    suspend fun operation(w: String, conversation: String, op: String): OperationResult? = try {
        fetch<OperationResult>(ws(w, "/conversations/${id(conversation)}/operations/${id(op)}"))
    } catch (e: WorkspaceError) {
        if (e.code == "not_found" && e.scope == null) null else throw e
    }
    suspend fun events(w: String, conversation: String, after: Long? = null, before: Long? = null, limit: Int = 50): EventPage {
        require(after == null || before == null) { "after or before, not both" }
        val query = listOfNotNull(after?.let { "after=$it" }, before?.let { "before=$it" }, "limit=$limit").joinToString("&")
        return fetch<EventPage>(ws(w, "/conversations/${id(conversation)}/events?$query"))
    }
    suspend fun redact(w: String, conversation: String, message: String): RedactAck =
        post<RedactAck>(ws(w, "/conversations/${id(conversation)}/messages/${id(message)}/redact"))
    suspend fun read(w: String, conversation: String, seq: Long): ReadAck =
        post<ReadAck>(ws(w, "/conversations/${id(conversation)}/read"), jsonObjectOf("seq" to seq))
    suspend fun changes(w: String, after: String? = null, limit: Int? = null, active: String? = null, roomAfter: Long? = null): FeedPage {
        val query = listOfNotNull(after?.let { "after=${id(it)}" }, limit?.let { "limit=$it" }, active?.let { "active=${id(it)}" },
            roomAfter?.let { "roomAfter=$it" })
        return fetch<FeedPage>(ws(w, "/changes") + if (query.isEmpty()) "" else "?" + query.joinToString("&"))
    }
    suspend fun socketTicket(w: String): SocketTicket = post<SocketTicket>(ws(w, "/socket-ticket"))
    private suspend fun call(method: String, path: String, body: JsonElement?): WorkspaceAnswer {
        val s = session() ?: throw WorkspaceError("signed_out")
        return try { http.request(s.server, method, path, body, s.token) } catch (e: WorkspaceError) {
            if (e.status == 401 && e.scope != "workspace") refused(s)
            throw e
        }
    }
    private inline fun <reified T> decode(answer: WorkspaceAnswer): T {
        val body = answer.body as? JsonObject ?: throw WorkspaceError("server", answer.status, message = "no answer")
        return try { RukooJson.decodeFromJsonElement<T>(body) } catch (e: IllegalArgumentException) {
            throw WorkspaceError("server", answer.status, message = "an answer of the wrong shape", cause = e)
        }
    }
    private suspend inline fun <reified T> fetch(path: String): T = decode(call("GET", path, null))
    private suspend inline fun <reified T> post(path: String, body: JsonElement? = null): T = decode(call("POST", path, body))
    private suspend inline fun <reified T> patch(path: String, body: JsonElement): T = decode(call("PATCH", path, body))
    private suspend inline fun <reified T> created(path: String, body: JsonElement): Created<T> =
        call("POST", path, body).let { Created(decode<T>(it), it.status == 201) }
    private suspend fun none(method: String, path: String) { call(method, path, null) }
    private fun successorQuery(successor: String?) = if (successor == null) "" else "?successor=${id(successor)}"
    private fun ws(w: String, rest: String = "") = "/v1/workspaces/${id(w)}$rest"
    companion object {
        // IDs, cursors and operation IDs are base64url or UUIDs; anything else is refused, so ".." or "/" never lands in a path.
        private val SEGMENT = Regex("^[A-Za-z0-9_-]{1,400}$")
        private fun id(value: String): String = if (SEGMENT.matches(value)) value else throw WorkspaceError("not_found", message = "not an id")
    }
}
class WorkspaceAnswer(val status: Int, val body: JsonElement?)
fun interface WorkspaceHttp {
    suspend fun request(server: String, method: String, path: String, body: JsonElement?, token: String): WorkspaceAnswer
}
class OkHttpWorkspaceHttp(base: OkHttpClient) : WorkspaceHttp {
    // Redirects aren't followed: a bearer token never goes to another address, or from https to http.
    internal val client: OkHttpClient = base.newBuilder().connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS).writeTimeout(30, TimeUnit.SECONDS).callTimeout(45, TimeUnit.SECONDS)
        .followRedirects(false).followSslRedirects(false).build()
    override suspend fun request(server: String, method: String, path: String, body: JsonElement?, token: String): WorkspaceAnswer =
        withContext(Dispatchers.IO) { send(server, method, path, body, token) }
    private suspend fun send(server: String, method: String, path: String, body: JsonElement?, token: String): WorkspaceAnswer {
        val url = (server + path).toHttpUrlOrNull() ?: throw WorkspaceError("server", message = "not an address")
        // Every write goes out once: OkHttp silently resends a request whose pooled connection dropped unless its body is
        // one-shot, and a create sent twice makes a second one. A DELETE gets an empty body too; GETs keep OkHttp's retries.
        val payload = if (method == "GET") null
        else OneShotBody(body?.let { RukooJson.encodeToString(JsonElement.serializer(), it).encodeToByteArray() })
        val request = Request.Builder().url(url).header("Accept", "application/json")
            .header("Authorization", "Bearer $token").header(VERSION_HEADER, WORKSPACE_VERSION.toString())
            .method(method, payload).build()
        val res = try {
            client.newCall(request).readResponse { Read(it.code, read(it), it.header("Retry-After")) }
        } catch (e: IOException) {
            throw WorkspaceError("network", message = e.message, cause = e)
        }
        val text = res.text
        val json = text?.takeIf { it.isNotEmpty() }?.let { runCatching { RukooJson.parseToJsonElement(it) }.getOrNull() }
        if (res.code in 200..299) {
            if (text != null && text.isNotEmpty() && json == null) throw WorkspaceError("server", res.code, message = "the answer isn't JSON")
            return WorkspaceAnswer(res.code, json)
        }
        throw WorkspaceError.fromAnswer(res.code, json as? JsonObject, res.retryAfter)
    }
    private class Read(val code: Int, val text: String?, val retryAfter: String?)
    // Counted after OkHttp undid any gzip, so a small compressed answer can't unpack into more.
    private fun read(res: Response): String? {
        val source = res.body?.source() ?: return null
        source.request(MAX_BYTES + 1)
        if (source.buffer.size > MAX_BYTES) throw WorkspaceError("server", res.code, message = "the answer is too large")
        return source.buffer.readUtf8()
    }
    private class OneShotBody(private val bytes: ByteArray?) : RequestBody() {
        override fun contentType(): MediaType? = if (bytes != null) JSON else null
        override fun contentLength(): Long = bytes?.size?.toLong() ?: 0L
        override fun writeTo(sink: BufferedSink) { bytes?.let { sink.write(it) } }
        override fun isOneShot(): Boolean = true
    }
    companion object {
        const val MAX_BYTES = 16L * 1024 * 1024; const val VERSION_HEADER = "Rukoo-Workspace-Version"
        private val JSON = "application/json".toMediaType()
    }
}
class WorkspaceError(code: String, val status: Int = 0, val scope: String? = null, val field: String? = null,
    val retryAfterS: Long? = null, val minVersion: Int? = null, val channels: List<String> = emptyList(),
    val member: String? = null, val limit: String? = null, message: String? = null, cause: Throwable? = null,
) : Exception(message ?: code, cause) {
    val code: String = known(code)
    val internal: Boolean get() = code in ENGINE_CODES
    override fun toString(): String = buildString {
        append("WorkspaceError(").append(code)
        if (status != 0) append(", ").append(status)
        scope?.let { append(", scope=").append(it) }; field?.let { append(", field=").append(it) }
        limit?.let { append(", limit=").append(it) }
        append(')')
    }
    companion object {
        val UI_CODES: Set<String> = setOf(
            "network", "signed_out", "upgrade_required", "rate_limited", "not_found", "forbidden", "cosign_required",
            "workspace_limit", "workspaces_full", "workspace_account_scope", "dm_unavailable", "blocked", "name_taken",
            "last_owner", "last_manager", "members_remain", "archived", "invite_gone", "quota", "invalid", "bad_link",
            "other_server", "not_saved", "paused", "server",
            "agent_limit", "agent_in_dm", "agent_not_manager", "agent_block", "agent_role", "sponsor_not_in_channel")
        val ENGINE_CODES: Set<String> =
            setOf("operation_conflict", "submission_expired", "stale_grant", "stale_generation", "history_regressed", "reset_required")
        val CODES: Set<String> = UI_CODES + ENGINE_CODES
        fun known(code: String?): String = if (code != null && code in CODES) code else "server"
        private val SCOPES = setOf("workspace", "conversation", "account")
        private const val MAX_CHANNELS = 100; private const val MAX_TEXT = 200
        private val BY_STATUS = mapOf(429 to "rate_limited", 404 to "not_found", 403 to "forbidden")
        fun fromAnswer(status: Int, body: JsonObject?, retryAfter: String? = null): WorkspaceError {
            fun text(name: String): String? = (body?.get(name) as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull?.take(MAX_TEXT)
            val sent = text("error")
            val code = when {
                status == 401 -> "signed_out"
                status == 426 -> "upgrade_required"
                status >= 500 -> "server"
                // A body without a code we know, such as a proxy's own HTML 429 page, still says what its status says.
                else -> known(sent).let { if (it == "server") BY_STATUS[status] ?: it else it }
            }
            val channels = (body?.get("channels") as? JsonArray).orEmpty()
                .mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }
                .filter { WorkspaceIds.CONVERSATION.matches(it) }.take(MAX_CHANNELS)
            return WorkspaceError(code = code, status = status, scope = text("scope")?.takeIf { it in SCOPES },
                field = text("field")?.takeIf { it.length <= 40 }, retryAfterS = retryAfterSeconds(retryAfter),
                minVersion = (body?.get("minVersion") as? JsonPrimitive)?.intOrNull, channels = channels,
                member = text("member")?.takeIf { WorkspaceIds.MEMBER.matches(it) },
                limit = text("limit")?.takeIf { it.length <= 40 }, message = text("message"))
        }
        fun retryAfterSeconds(header: String?): Long? = header?.trim()?.toLongOrNull()?.coerceIn(1, 3600)
    }
}
/** An invitation link, `<credential URL>/join#w=<w_id>&i=<secret>`; the fragment never reaches the server. */
data class InviteLink(val server: String, val workspace: String, val secret: String) {
    val text: String get() = format(server, workspace, secret)
    // The secret lets anyone in; keep it out of logs and crash reports.
    override fun toString(): String = "InviteLink($server, $workspace)"
    companion object {
        const val EMULATOR_HOST = "10.0.2.2"; private val LOCAL = setOf("localhost", "127.0.0.1", "::1")
        // JavaScript's \s, so a link ends where desktop's ends.
        private const val SPACE = "\\t\\n\\u000B\\f\\r \\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff"
        private val URL_IN_TEXT = Regex("https?://[^$SPACE]+"); private val WORDS = Regex("[$SPACE]+")
        // Characters that can't end a link (a sentence's full stop, a bracket) or start one written without its scheme.
        private const val QUOTES = "‘’‚“”„«»‹›"
        private val CLOSING = Regex("[.,;:!?)\\]}>'\"$QUOTES]+\\z"); private val OPENING = Regex("^[(\\[{<'\"$QUOTES]+")
        private val WITHOUT_SCHEME = Regex("[A-Za-z0-9.-]+(:[0-9]+)?(/[^$SPACE]*)?/join#[^$SPACE]*")
        private fun linkIn(text: String): String? {
            val trimmed = text.trim()
            URL_IN_TEXT.find(trimmed)?.let { return it.value.replace(CLOSING, "") }
            for (word in trimmed.split(WORDS)) {
                val bare = word.replace(OPENING, "").replace(CLOSING, "")
                if (WITHOUT_SCHEME.matches(bare)) return "https://$bare"
            }
            return null
        }
        private fun originOf(url: HttpUrl, local: Boolean): String? {
            if (url.scheme != "https" && !(url.scheme == "http" && local)) return null
            if (url.username.isNotEmpty() || url.password.isNotEmpty()) return null
            val host = url.host.lowercase()
            val defaultPort = if (url.scheme == "https") 443 else 80
            return "${url.scheme}://${if (host.contains(':')) "[$host]" else host}${if (url.port != defaultPort) ":${url.port}" else ""}"
        }
        fun parse(text: String, devHosts: Boolean): InviteLink? {
            val url = linkIn(text)?.toHttpUrlOrNull() ?: return null
            val host = url.host.lowercase()
            val origin = originOf(url, host in LOCAL || (devHosts && host == EMULATOR_HOST)) ?: return null
            val path = url.encodedPath
            if (!path.endsWith("/join")) return null
            val pairs = url.encodedFragment.orEmpty().split('&').map { p -> p.split('=', limit = 2).let { it[0] to it.getOrNull(1) } }
            if (pairs.size != 2) return null
            val fragment = pairs.toMap()
            val w = fragment["w"]; val i = fragment["i"]
            if (fragment.keys != setOf("w", "i") || w == null || !WorkspaceIds.WORKSPACE.matches(w) || i == null) return null
            return if (WorkspaceIds.SECRET.matches(i)) InviteLink(origin + path.removeSuffix("/join").trimEnd('/'), w, i) else null
        }
        fun check(text: String, configured: String, devHosts: Boolean): InviteLink = check(text, listOf(configured), devHosts)
        fun check(text: String, servers: List<String>, devHosts: Boolean): InviteLink {
            val link = parse(text, devHosts) ?: throw WorkspaceError("bad_link")
            if (link.server !in servers) throw WorkspaceError("other_server")
            return link
        }
        /** Addresses that are one server (RUK-234): rukoo.io was rukoo-account.bvdm.ai (AccountService.FORMER_SERVERS). */
        val SAME_SERVERS: List<List<String>> = listOf(listOf("https://rukoo.io", "https://rukoo-account.bvdm.ai"))
        fun homeOf(origin: String?): String? {
            if (origin.isNullOrEmpty() || origin.length > 2000) return null
            val url = origin.toHttpUrlOrNull() ?: return null
            val host = url.host.lowercase()
            return originOf(url, host in LOCAL || host == EMULATOR_HOST)
        }
        fun sameServers(configured: String): List<String> {
            if (configured.isEmpty()) return emptyList()
            val group = SAME_SERVERS.firstOrNull { configured in it } ?: return listOf(configured)
            return listOf(configured) + group.filter { it != configured }
        }
        fun inviteServer(server: String, home: String?): String = if (!home.isNullOrEmpty() && home in sameServers(server)) home else server
        fun format(server: String, workspace: String, secret: String): String = "$server/join#w=$workspace&i=$secret"
    }
}
