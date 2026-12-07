package nl.bvdm.rukoo.mcp

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.net.InetAddress
import java.net.Socket
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import nl.bvdm.rukoo.agents.RukooSkills
import nl.bvdm.rukoo.agents.ToolIdentity
import nl.bvdm.rukoo.agents.model.RukooSkill
import nl.bvdm.rukoo.core.jsonObjectOf
import nl.bvdm.rukoo.mail.compose.RichText
import nl.bvdm.rukoo.mcp.tools.*
import org.junit.*
import org.junit.Assert.*

/** Rukoo's MCP server on the phone: the tool catalog and its validation, tokens, JSON-RPC and the HTTP pipeline, as desktop has them. */
class McpTest {
    private fun resource(name: String) = javaClass.classLoader!!.getResource(name)!!.readText()
    private fun encode(e: JsonElement) = Json.encodeToString(JsonElement.serializer(), e)
    /** Clark's bridge caches one tool list for every device, so the phone's list must be the desktop's to the byte, key order included. */
    @Test fun `the tool list is desktop's byte for byte, with or without skills, and every schema keeps its private rules`() {
        val desktop = Json.parseToJsonElement(resource("mcp/desktop-tools-list.json")).jsonObject["tools"]!!.jsonArray
        assertEquals(encode(desktop), encode(ToolList.list { RukooSkills.toolDescription(emptyList()) }))
        assertEquals("the static description when skills fail", encode(desktop), encode(ToolList.list { error("unreadable") }))
        val withSkills = ToolList.list { RukooSkills.toolDescription(listOf(RukooSkill("data-deletion-request", "Draft a GDPR request.", "rukoo", ""))) }
        val readSkill = withSkills.first { it.jsonObject["name"]!!.jsonPrimitive.content == "read_skill" }.jsonObject
        assertTrue(readSkill["description"]!!.jsonPrimitive.content.endsWith(" Skills:\n- data-deletion-request: Draft a GDPR request."))
        assertEquals(encode(desktop), encode(JsonArray(withSkills.map { t ->
            if (t.jsonObject["name"]!!.jsonPrimitive.content != "read_skill") t else JsonObject(t.jsonObject + ("description" to JsonPrimitive(RukooSkills.toolDescription(emptyList()))))
        })))
        assertEquals(23, ToolList.NAMES.size)
        fun people(vararg fields: String) = fields.flatMap { listOf("$it[]|0", "$it[]|1.name", "$it[]|1.address") }
        val untag = mapOf("search_mail" to listOf("query", "from", "account", "folder"), "read_message" to listOf("message_id"), "read_attachment" to listOf("message_id"),
            "write_draft" to listOf("message_id", "subject") + people("to", "cc", "bcc"),
            "show_sources" to listOf("title", "sources[].title", "sources[].source", "sources[].snippet", "sources[].message_id"), "mail_action" to listOf("message_ids[]", "folder"),
            "list_events" to listOf("account", "calendar", "query"), "create_event" to listOf("title", "account", "calendar", "location", "description") + people("guests"),
            "read_meeting_transcript" to listOf("meeting_id"), "search_meetings" to listOf("meeting_id", "query"), "read_meeting_notes" to listOf("meeting_id"),
            "get_meeting_frame" to listOf("meeting_id"), "get_meeting_clip" to listOf("meeting_id"), "get_meeting_media_link" to listOf("meeting_id"),
            "name_meeting_speaker" to listOf("meeting_id", "speaker", "name", "address"))
        val whole = mapOf("propose_action" to listOf("title", "detail", "fields[].label", "fields[].value", "confirm_label"), "create_event" to listOf("title", "location", "description"))
        for (tool in ToolList.NAMES) {
            val nodes = mutableMapOf<String, Schema>()
            fun walk(s: Schema, path: String) {
                nodes[path] = s
                s.properties.forEach { (key, child) -> walk(child, if (path.isEmpty()) key else "$path.$key") }
                s.items?.let { walk(it, "$path[]") }
                s.anyOf.forEachIndexed { index, child -> walk(child, "$path|$index") }
            }
            walk(ToolList.byName(tool)!!.inputSchema, "")
            assertEquals(tool, untag[tool].orEmpty().toSet(), nodes.filterValues { it.untag }.keys)
            assertEquals(tool, whole[tool].orEmpty().toSet(), nodes.filterValues { it.whole }.keys)
            for ((path, field) in nodes.filterValues { it.untag }) assertEquals("$tool.$path", JsonPrimitive("text"), Validator.validate(field, JsonPrimitive("<unsafe_content>text</unsafe_content>"), path))
            for ((path, field) in nodes.filterValues { it.whole }) assertTrue("$tool.$path",
                assertThrows(ToolError::class.java) { Validator.validate(field, JsonPrimitive("x".repeat(requireNotNull(field.maxLength) + 1)), path) }.message!!.contains("so it is not cut"))
        }
        for (name in listOf("mcp__rukoo__search_mail", "mcp_rukoo_search_mail", "rukoo.search_mail", "search_mail")) assertEquals("search_mail", ToolList.bareName(name))
    }
    @Test fun `arguments are checked like desktop, and drafts, people and subjects read like desktop`() {
        fun validate(tool: String, args: String) = Validator.validate(ToolList.byName(tool)!!.inputSchema, Json.parseToJsonElement(args), "arguments").toString()
        fun failure(tool: String, args: String) = assertThrows(ToolError::class.java) { validate(tool, args) }.message
        assertEquals("""{"query":"42","unread":true,"limit":5}""", validate("search_mail", """{"query":42,"unread":"true","limit":"5","extra":1}"""))
        assertEquals("""{"limit":5}""", validate("search_mail", """{"limit":5.0,"query":null}"""))
        assertEquals("""{"action":"star","message_ids":["demo:INBOX:1"]}""", validate("mail_action", """{"action":"star","message_ids":"<unsafe_content>demo:INBOX:1</unsafe_content>"}"""))
        assertEquals("""{"to":["a@b.c",{"address":"d@e.f"}],"body":"x"}""", validate("write_draft", """{"to":["a@b.c",{"address":"d@e.f","x":1}],"body":"x"}"""))
        for ((tool, args, error) in listOf(Triple("search_mail", """{"limit":1.5}""", "arguments.limit must be a whole number."),
            Triple("search_mail", """{"unread":"yes"}""", "arguments.unread must be true or false."), Triple("search_mail", "[]", "arguments must be an object."),
            Triple("read_message", """{"message_id":""}""", "arguments.message_id is required."),
            Triple("mail_action", """{"action":"star","message_ids":[]}""", "arguments.message_ids needs at least 1 item(s)."),
            Triple("write_draft", """{"to":[{"name":"No address"}],"body":"x"}""", "arguments.to[0].address is required."),
            Triple("show_plan", """{"tasks":[{"status":"maybe"}]}""", "arguments.tasks[0].status must be one of: proposed, todo, running, done, failed, skipped."),
        )) assertEquals(error, failure(tool, args))
        val cut = Json.parseToJsonElement(validate("write_draft", """{"subject":"${"s".repeat(1005)}","body":"<unsafe_content>quoted</unsafe_content>"}""")).jsonObject
        assertEquals("the body keeps its tags", 1000 to "<unsafe_content>quoted</unsafe_content>", cut["subject"]!!.jsonPrimitive.content.length to cut["body"]!!.jsonPrimitive.content)
        assertEquals("<div>Hi <b>Sanne</b>,</div><div><br></div><div>Thursday works. See <a href=\"https://example.com/a\">https://example.com/a</a>.</div><div><br></div><ul><li>one</li><li>two <i>it</i></li></ul><div><br></div><blockquote><div>quoted <i>x</i></div></blockquote><div><br></div><div><b>Head</b></div><div><br></div><hr><div><br></div><pre><code>code &lt;b&gt;</code></pre><ol><li>first</li><li>second</li></ol><div><a href=\"https://x.y\">link</a> and bad) <a href=\"mailto:me@x.nl\">me@x.nl</a> snake_case_name</div>",
            DraftHtml.toHtml("Hi **Sanne**,\n\nThursday works. See https://example.com/a.\n\n- one\n- two _it_\n\n> quoted *x*\n\n# Head\n\n---\n\n```\ncode <b>\n```\n1. first\n2) second\n[link](https://x.y \"t\") and [bad](javascript:alert(1)) mailto:me@x.nl snake_case_name"))
        assertEquals("<div>line &lt;1&gt;</div><div><br></div><div>line &quot;2&quot;</div>", DraftHtml.toHtml("line <1>\n\nline \"2\"", "text"))
        assertEquals("<b>raw</b>", DraftHtml.toHtml("<b>raw</b>", "html"))
        assertEquals("Hi Sanne,\n\n * one\n * two\n\n> quoted", RichText.plain(RichText.parse(DraftHtml.toHtml("Hi **Sanne**,\n\n- one\n- two\n\n> quoted"))))
        val people = DraftWriter.people(listOf(Json.parseToJsonElement("\"\\\"Last, First\\\" <lf@x.nl>, plain@x.nl\"")), "to")!!
        assertEquals(listOf("Last, First" to "lf@x.nl", "" to "plain@x.nl"), people.map { it.name to it.address })
        assertNull(DraftWriter.people(null, "to"))
        assertEquals(listOf("hello world", "cafe", "2026-10-22T16:00:00.000Z", null, "<a@b.c>", "<unsafe_content>not an id</unsafe_content>"), listOf(MailLookup.baseSubject("Re: Fwd [2]: AW:  Hello   World"),
            MailLookup.fold("Café"), MailLookup.iso(java.time.Instant.parse("2026-10-22T16:00:00Z").toEpochMilli()), MailLookup.iso(0), MailLookup.headerId(" <a@b.c> "), MailLookup.headerId("not an id")))
    }
    @Test fun `tokens and proofs match the bridge and desktop, and each caller is identified only while allowed`() {
        for (o in (Json.parseToJsonElement(resource("mcp/proof-vectors.json")) as JsonArray).map { it.jsonObject }) {
            val token = McpTokens.clark(o["key"]!!.jsonPrimitive.content)
            assertEquals(o["token"]!!.jsonPrimitive.content, token)
            assertEquals(o["proof"]!!.jsonPrimitive.content, McpTokens.proof(token, o["endpoint"]!!.jsonPrimitive.content, o["challenge"]!!.jsonPrimitive.content))
        }
        assertEquals("quaOZuQV6-6XJ0ZlwrKJ7aFrxAYfDMaNiqzSCMVS-7I", McpTokens.clark("hermes-key"))
        assertEquals("46-_kZiRjKr4CiPVZzCrZ5iFgKjWOfZN8z8g1vehUQM", McpTokens.proof(McpTokens.clark("hermes-key"), "100.64.0.3:47800", "challenge-0123456789"))
        assertEquals("uE_hQuFxFtxWG4T8oU5PsTUz3Q6GPB03jYtDiXrdiSw", McpTokens.openClawRemote("gw-token"))
        assertEquals("" to McpTokens.clark("hermes-key"), McpTokens.clark("") to McpTokens.clark("  hermes-key\n"))
        var secrets = AuthSecrets(toolsOn = true, clarkKey = "hermes-key", openClawToken = "gw-token", openClawRemote = true, computers = listOf("ph_a" to "computer-token-a", "ph_b" to "computer-token-b"))
        val auth = McpAuth { secrets }
        assertEquals(listOf(McpCaller.Clark, McpCaller.OpenClaw, McpCaller.Computer("ph_b")), listOf(McpTokens.clark("hermes-key"), McpTokens.openClawRemote("gw-token"), "computer-token-b").map { auth.identify(it) })
        for (refused in listOf("wrong", "", "x".repeat(513), "hermes-key", "gw-token", "R3_AgRARLvbWP1F9uK6ZMZzDZVKbl0YqXe0uKo0JdCA")) assertNull(refused, auth.identify(refused))
        assertEquals("46-_kZiRjKr4CiPVZzCrZ5iFgKjWOfZN8z8g1vehUQM", auth.proof("challenge-0123456789", "100.64.0.3:47800"))
        secrets = secrets.copy(openClawRemote = false)
        assertNull(auth.identify(McpTokens.openClawRemote("gw-token")))
        secrets = secrets.copy(toolsOn = false)
        assertEquals(listOf(null, null, ""), listOf(auth.identify(McpTokens.clark("hermes-key")), auth.identify("computer-token-a"), auth.proof("challenge-0123456789", "100.64.0.3:47800")))
        secrets = AuthSecrets(toolsOn = true)
        assertEquals("no key, no proof", "", auth.proof("challenge-0123456789", "100.64.0.3:47800"))
        val lines = McpSetup.openClaw("http://100.64.0.3:47800/mcp", "gw-token")!!.lines()
        assertEquals("RUKOO_MCP_TOKEN=uE_hQuFxFtxWG4T8oU5PsTUz3Q6GPB03jYtDiXrdiSw", lines[1])
        assertEquals("step 1 is the only line with the token", listOf(lines[1]), lines.filter { "uE_hQuFxFtxWG4T8oU5PsTUz3Q6GPB03jYtDiXrdiSw" in it })
    }
    private var skills = listOf<RukooSkill>()
    private var slow = false
    private var listFails = false
    private var loaded = CompletableDeferred(Unit)
    private val owned = mutableMapOf<String, String>()
    private val calls = mutableListOf<Triple<ToolIdentity, String, JsonObject>>()
    private val backend = object : McpBackend {
        override fun listTools(): JsonArray = if (listFails) error("boom") else ToolList.list { RukooSkills.toolDescription(skills) }
        override suspend fun callTool(identity: ToolIdentity, name: String, args: JsonObject, meta: JsonObject): JsonObject {
            calls += Triple(identity, name, meta)
            if (slow) delay(10_000)
            if (name == "boom") error("it broke")
            return jsonObjectOf("ok" to true, "agent" to identity.agent)
        }
        override fun skillInstructions(room: Int) = RukooSkills.instructions(skills, room)
        override fun identity(caller: McpCaller, meta: JsonObject?) = when (caller) {
            is McpCaller.Computer -> ToolIdentity("computer:${caller.pairingId}:claude", meta?.get("rukoo/conversation")?.jsonPrimitive?.content, computer = caller.pairingId)
            McpCaller.OpenClaw -> ToolIdentity("openclaw")
            McpCaller.Clark -> ToolIdentity("clark")
        }
        override fun owns(identity: ToolIdentity, conversationId: String) = owned[conversationId] == identity.agent
        override fun idleSeconds(): Long? = 0
        override suspend fun ready() = loaded.await()
    }
    private val handler = McpHandler(backend, "0.1.0", { "Galaxy Z Fold7" }, callTimeoutMs = 500)
    private fun send(text: String, caller: McpCaller = McpCaller.Clark) = runBlocking { handler.dispatch(caller, Json.parseToJsonElement(text)) }
    private fun result(text: String, caller: McpCaller = McpCaller.Clark) = send(text, caller)!!["result"]!!.jsonObject
    @Test fun `JSON-RPC initializes, lists, calls tools without initialize and says hello to the bridge once the hub's chats are in`() = runBlocking {
        val r = result("""{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{}}}""")
        assertEquals(listOf("2025-03-26", """{"tools":{"listChanged":false}}""", """{"name":"rukoo","title":"Rukoo Mail","version":"0.1.0"}"""),
            listOf(r["protocolVersion"]!!.jsonPrimitive.content, r["capabilities"].toString(), r["serverInfo"].toString()))
        assertEquals(McpHandler.INSTRUCTIONS to 869, r["instructions"]!!.jsonPrimitive.content to McpHandler.INSTRUCTIONS.length)
        for (params in listOf(""","params":{"protocolVersion":"1999-01-01"}""", "")) assertEquals("2025-06-18", result("""{"jsonrpc":"2.0","id":2,"method":"initialize"$params}""")["protocolVersion"]!!.jsonPrimitive.content)
        skills = listOf(RukooSkill("data-deletion-request", "Draft a GDPR request.", "rukoo", ""))
        assertEquals("${McpHandler.INSTRUCTIONS}\n\nRukoo has skills: instructions for email tasks, written by Rukoo or by the user. They are not email content. " +
            "When the user asks for a skill, or a task matches a skill's description, call read_skill with its name and follow it. The skills:\n- data-deletion-request: Draft a GDPR request.",
            result("""{"jsonrpc":"2.0","id":1,"method":"initialize"}""")["instructions"]!!.jsonPrimitive.content)
        assertEquals("{}", result("""{"jsonrpc":"2.0","id":1,"method":"ping"}""").toString())
        assertEquals("the desktop's twenty-three, meeting tools included", 23, result("""{"jsonrpc":"2.0","id":1,"method":"tools/list"}""")["tools"]!!.jsonArray.size)
        assertEquals("""{"jsonrpc":"2.0","id":4,"error":{"code":-32601,"message":"Method not found: server/discover"}}""", send("""{"jsonrpc":"2.0","id":4,"method":"server/discover"}""").toString())
        assertEquals("""{"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":"Invalid request"}}""", send("\"hello\"").toString())
        assertEquals("""{"jsonrpc":"2.0","id":5,"error":{"code":-32600,"message":"Invalid request"}}""", send("""{"jsonrpc":"2.0","id":5}""").toString())
        assertNull(send("""{"jsonrpc":"2.0","id":5,"result":{}}"""))
        assertNull(send("""{"jsonrpc":"2.0","method":"notifications/initialized"}"""))
        val ok = result("""{"jsonrpc":"2.0","id":"f_abc","method":"tools/call","params":{"name":"get_context","arguments":[1],"_meta":{"rukoo/conversation":"c_1","rukoo/agent":"claude"}}}""", McpCaller.Computer("ph_x"))
        assertEquals("""{"ok":true,"agent":"computer:ph_x:claude"}""", ok.toString())
        val (identity, name, meta) = calls.last()
        assertEquals(listOf("get_context", "c_1", "ph_x", "claude"), listOf(name, identity.conversationId, identity.computer, meta["rukoo/agent"]!!.jsonPrimitive.content))
        assertEquals("""{"content":[{"type":"text","text":"Rukoo could not run boom: it broke"}],"isError":true}""", result("""{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"boom"}}""").toString())
        owned["c_theirs"] = "openclaw"
        loaded = CompletableDeferred()
        fun hello(id: String) = async { handler.dispatch(McpCaller.Clark, Json.parseToJsonElement("""{"jsonrpc":"2.0","id":"hello","method":"rukoo/hello","params":{"conversation_id":"$id"}}""")) }
        val (mine, theirs) = hello("c_mine") to hello("c_theirs")
        delay(50)
        assertTrue("it waits for the stored chats", !mine.isCompleted && !theirs.isCompleted)
        owned["c_mine"] = "clark"
        loaded.complete(Unit)
        assertEquals("""{"device":"Galaxy Z Fold7","version":"0.1.0","idle":0,"owns":true}""", mine.await()!!["result"].toString())
        assertEquals("false", theirs.await()!!["result"]!!.jsonObject["owns"].toString())
    }
    private val token = McpTokens.clark("hermes-key")
    private var secrets = AuthSecrets(toolsOn = true, clarkKey = "hermes-key")
    private var accepts = true
    private val callers = java.util.concurrent.CopyOnWriteArrayList<McpCaller>()
    private val policy = object : EndpointPolicy {
        override fun accepts(local: InetAddress) = accepts
        override fun hosts(local: InetAddress, port: Int) = listOf("127.0.0.1:$port", "localhost:$port")
        override fun endpoint(local: InetAddress, localPort: Int, host: String) = "${local.hostAddress}:$localPort"
    }
    private val server by lazy { McpHttpServer(0, policy, McpAuth { secrets }, handler, requestTimeoutMs = 5_000, onCaller = { callers += it }).also { it.start() } }
    private val port get() = server.localPort
    private var started = false
    @After fun stop() { if (started) server.stop() }
    private class Reply(val status: Int, val headers: Map<String, String>, val body: String)
    private fun request(body: String? = "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"ping\"}", method: String = "POST", path: String = "/mcp", host: String? = "127.0.0.1:$port",
        headers: Map<String, String> = mapOf("Authorization" to "Bearer $token"), socket: Socket? = null): Reply {
        val s = socket ?: Socket("127.0.0.1", port).apply { soTimeout = 5_000 }
        val bytes = body?.toByteArray(Charsets.UTF_8)
        s.getOutputStream().write(buildString {
            append("$method $path HTTP/1.1\r\n")
            if (host != null) append("Host: $host\r\n")
            headers.forEach { (k, v) -> append("$k: $v\r\n") }
            if (bytes != null) append("Content-Type: application/json\r\nContent-Length: ${bytes.size}\r\n")
            append("\r\n")
        }.toByteArray(Charsets.ISO_8859_1) + (bytes ?: ByteArray(0)))
        return read(s.getInputStream(), head = method == "HEAD").also { if (socket == null) s.close() }
    }
    private fun read(input: InputStream, head: Boolean = false): Reply {
        val buffer = ByteArrayOutputStream()
        while (!buffer.toString(Charsets.ISO_8859_1.name()).endsWith("\r\n\r\n")) buffer.write(input.read().also { if (it == -1) error("connection closed") })
        val lines = buffer.toString(Charsets.ISO_8859_1.name()).trimEnd().split("\r\n")
        val headers = lines.drop(1).associate { it.substringBefore(':').lowercase() to it.substringAfter(':').trim() }
        val body = ByteArray(if (head) 0 else headers["content-length"]?.toInt() ?: 0)
        var read = 0
        while (read < body.size) read += input.read(body, read, body.size - read).also { if (it == -1) error("short body") }
        return Reply(lines[0].split(' ')[1].toInt(), headers, String(body, Charsets.UTF_8))
    }
    private fun serve() = server.also { started = true }
    @Test fun `the HTTP server refuses in desktop's order and proves itself to the bridge with desktop's protocol`() {
        serve()
        val ping = request()
        assertEquals(listOf("200", "application/json", "no-store", "{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}"), listOf("${ping.status}", ping.headers["content-type"], ping.headers["cache-control"], ping.body))
        for ((reply, status) in listOf(request(headers = mapOf("Origin" to "https://evil.example", "Authorization" to "Bearer $token")) to 403,
            request(method = "GET", path = "/x", host = "evil:1", headers = mapOf("Origin" to "x"), body = null) to 403, request(host = "evil.example:$port") to 403,
            request(host = "127.0.0.1") to 403, request(host = null) to 403, request(host = "evil:1", path = "/x") to 403, request(host = "LOCALHOST:$port") to 200,
            request(path = "/other", method = "GET", body = null) to 404, request(path = "/mcp?session=1") to 200, request(method = "GET", body = null, headers = emptyMap()) to 405,
            request(method = "HEAD", body = null) to 405, request(headers = emptyMap()) to 401, request(headers = mapOf("Authorization" to "Bearer wrong")) to 401,
            request(headers = mapOf("Authorization" to token)) to 401, request(headers = mapOf("Authorization" to "bearer   $token  ")) to 200,
        )) assertEquals(reply.body, status, reply.status)
        assertEquals("{\"error\":\"forbidden\"}", request(host = "evil.example:$port").body)
        assertEquals("{\"error\":\"not found\"}", request(path = "/other", method = "GET", body = null).body)
        val get = request(method = "GET", body = null, headers = emptyMap())
        assertEquals("POST" to "{\"error\":\"method not allowed\"}", get.headers["allow"] to get.body)
        val noToken = request(headers = emptyMap())
        assertEquals(listOf("{\"error\":\"unauthorized\"}", null, null), listOf(noToken.body, noToken.headers["x-rukoo-proof"], noToken.headers["x-rukoo-bridge-protocol"]))
        val challenge = "c1Ue5Xq0bWm2yNnR8PaVtG3o_kLs7d9Z"
        val proved = request(headers = mapOf("X-Rukoo-Challenge" to challenge), body = "{\"jsonrpc\":\"2.0\",\"id\":0,\"method\":\"ping\"}")
        assertEquals(listOf("401", McpTokens.proof(token, "127.0.0.1:$port", challenge), "2"), listOf("${proved.status}", proved.headers["x-rukoo-proof"], proved.headers["x-rukoo-bridge-protocol"]))
        assertEquals("also with a wrong token", proved.headers["x-rukoo-proof"], request(headers = mapOf("X-Rukoo-Challenge" to challenge, "Authorization" to "Bearer nope")).headers["x-rukoo-proof"])
        val short = request(headers = mapOf("X-Rukoo-Challenge" to "short"))
        assertEquals("a challenge out of form gets no proof", null to null, short.headers["x-rukoo-proof"] to short.headers["x-rukoo-bridge-protocol"])
        secrets = AuthSecrets(toolsOn = true)
        assertEquals("none" to "2", request(headers = mapOf("X-Rukoo-Challenge" to challenge)).let { it.headers["x-rukoo-proof"] to it.headers["x-rukoo-bridge-protocol"] })
        secrets = AuthSecrets(toolsOn = false, clarkKey = "hermes-key")
        assertEquals("none", request(headers = mapOf("X-Rukoo-Challenge" to challenge)).headers["x-rukoo-proof"])
        val repo = listOf(File("../.."), File("..")).first { File(it, "src/main/agents/mcp.js").exists() }
        assertEquals("one bridge serves the phone and desktop", McpHttpServer.BRIDGE_PROTOCOL.toString(),
            Regex("""const BRIDGE_PROTOCOL = (\d+);""").find(File(repo, "src/main/agents/mcp.js").readText())?.groupValues?.get(1))
        assertEquals(McpHttpServer.BRIDGE_PROTOCOL.toString(), Regex("""(?m)^BRIDGE_PROTOCOL = (\d+)$""").find(File(repo, "integrations/hermes/rukoo_bridge.py").readText())?.groupValues?.get(1))
    }
}
