package nl.bvdm.rukoo.workspaces

import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.*
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.json.*
import nl.bvdm.rukoo.account.AccountError
import nl.bvdm.rukoo.account.AccountServers
import nl.bvdm.rukoo.account.BorrowedSession
import nl.bvdm.rukoo.account.ServerInfo
import nl.bvdm.rukoo.core.RukooJson
import nl.bvdm.rukoo.expectFailure
import nl.bvdm.rukoo.workspaces.ChatKit.RecordedServer
import nl.bvdm.rukoo.workspaces.ChatKit.Vectors
import okhttp3.OkHttpClient
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okhttp3.mockwebserver.*
import okio.ByteString.Companion.encodeUtf8
import org.junit.*
import org.junit.Assert.*

/** Team chat on the wire: the shared vectors, the client and the wake socket against the real server's recorded answers. */
class ChatWireTest {
    private val vectors = ChatKit.chatVectors
    private fun JsonElement?.s() = (this as? JsonPrimitive)?.contentOrNull
    private fun list(key: String) = vectors.getValue(key).jsonArray.map { it.jsonObject }
    private fun mentions(e: JsonElement) = RukooJson.decodeFromJsonElement(ListSerializer(Mention.serializer()), e)
    private val server = RecordedServer()
    private val okhttp = OkHttpClient()
    private val http = OkHttpWorkspaceHttp(okhttp)
    private val refused = CopyOnWriteArrayList<BorrowedSession>()
    private val ref = Any()
    private val client = WorkspaceClient(http, { BorrowedSession(server.url, server.nextAuth ?: "olga", "tag", ref) }, { refused += it })
    private val w = Vectors.id("workspace")
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val sockets = CopyOnWriteArrayList<WorkspaceSocket>()
    @After fun tearDown() {
        sockets.forEach { it.stop() }
        scope.cancel()
        server.use { it.verify() }
    }
    @Test fun `mentions move between UTF-16 indices and UTF-8 bytes on the shared vectors`() {
        assertTrue(list("mentions").size >= 12)
        for (c in list("mentions")) {
            val (name, text) = c["name"].s() to c["text"].s()!!
            val bytes = mentions(c.getValue("bytes"))
            val spans = mentions(c.getValue("utf16")).map { MentionSpan(it.start, it.end, it.actor) }
            assertEquals(name, bytes, Utf8Offsets.toWire(text, spans))
            assertEquals(name, spans, Utf8Offsets.fromWire(text, bytes))
            assertEquals(name, emptySet<String>(), Utf8Offsets.violations(text, bytes))
            assertEquals(name, text.toByteArray(Charsets.UTF_8).size, Utf8Offsets.utf8Length(text))
        }
        assertTrue(list("badMentions").size >= 8)
        for (c in list("badMentions")) {
            val (name, text, rule) = Triple(c["name"].s(), c["text"].s()!!, c["rule"].s()!!)
            val bytes = mentions(c.getValue("bytes"))
            assertEquals(name, setOf(rule), Utf8Offsets.violations(text, bytes))
            val kept = Utf8Offsets.fromWire(text, bytes)
            assertEquals(name, when (rule) { Utf8Offsets.OUT_OF_ORDER, Utf8Offsets.OVERLAP -> 1; Utf8Offsets.TOO_MANY -> MENTION_LIMIT; else -> 0 }, kept.size)
            assertTrue("whatever stays is valid again: $name", Utf8Offsets.isValid(text, Utf8Offsets.toWire(text, kept)))
        }
        val (ann, bob) = "u_TSZouSPGbcL97eX33zpRL2" to "u_1Sw3x5RkUNDzTu7h42PrUD"
        val text = "@Ann and @Bob 👍"
        assertEquals(listOf(Mention(ann, 0, 4), Mention(bob, 9, 13)), Utf8Offsets.toWire(text, listOf(MentionSpan(9, 13, bob), MentionSpan(0, 4, ann))))
        assertEquals(listOf(Mention(ann, 0, 4)), Utf8Offsets.toWire(text, listOf(MentionSpan(0, 4, ann), MentionSpan(2, 6, bob))))
        assertEquals(MENTION_LIMIT, Utf8Offsets.toWire((0 until 40).joinToString(" ") { "@a" }, (0 until 40).map { MentionSpan(it * 3, it * 3 + 2, ann) }).size)
        assertEquals("a lone surrogate counts as its replacement character", 5, Utf8Offsets.utf8Length("a\uD83Db"))
        for (ok in listOf("", "plain", "é ✓", "a😀b", "😀😀")) assertTrue(ok, Utf8Offsets.isWellFormed(ok))
        for (bad in listOf("a\uD83Db", "\uDE00", "x\uD83D", "\uDE00\uD83D", "\uD83D😀")) assertFalse(bad, Utf8Offsets.isWellFormed(bad))
    }
    @Test fun `invitation links parse as debug and release builds expect, and operation IDs follow the vectors`() {
        val cases = list("inviteLinks")
        assertTrue(cases.size >= 14 && cases.any { "android" in it })
        fun link(e: JsonElement?) = (e as? JsonObject)?.let { Triple(it["server"].s(), it["workspace"].s(), it["secret"].s()) }
        fun outcome(text: String, server: String, devHosts: Boolean): Pair<Triple<String?, String?, String?>?, String?> = try {
            InviteLink.check(text, server, devHosts).let { Triple<String?, String?, String?>(it.server, it.workspace, it.secret) } to null
        } catch (e: WorkspaceError) { null to e.code }
        for (c in cases) {
            val (name, text, srv) = Triple(c["name"].s(), c["text"].s()!!, c["server"].s()!!)
            val release = link(c["expect"]) to c["error"].s()
            val android = (c["android"] as? JsonObject)?.takeIf { it["build"].s() == "debug" }
            assertEquals(name, if (android != null) link(android["expect"]) to android["error"].s() else release, outcome(text, srv, devHosts = true))
            assertEquals(name, release, outcome(text, srv, devHosts = false))
            assertEquals(name, srv, AccountServers.serverUrl(srv, devHosts = true))
            InviteLink.parse(text, devHosts = true)?.let { assertEquals(name, it, InviteLink.parse(it.text, devHosts = true)); assertTrue(name, it.text.startsWith(it.server + "/join#w=")) }
        }
        val emulator = cases.first { "android" in it }
        assertNull("the emulator host needs dev hosts", InviteLink.parse(emulator["text"].s()!!, devHosts = false))
        assertEquals("bad_link", expectFailure<WorkspaceError> { InviteLink.check(emulator["text"].s()!!, emulator["server"].s()!!, devHosts = false) }.code)
        val parsed = InviteLink.parse(cases.first { it["expect"] is JsonObject }["text"].s()!!, devHosts = false)!!
        assertFalse("the secret stays out of toString", parsed.toString().contains(parsed.secret))
        fun at(server: String) = "$server/join#w=w_${"A".repeat(22)}&i=${"S".repeat(43)}"
        val atOld = InviteLink.sameServers("https://rukoo-account.bvdm.ai")
        assertEquals("rukoo.io and its former address are one server", "https://rukoo.io", InviteLink.check(at("https://rukoo.io"), atOld, devHosts = false).server)
        assertEquals("other_server", expectFailure<WorkspaceError> { InviteLink.check(at("https://chat.example.net"), atOld, devHosts = false) }.code)
        fun hex(s: String) = ByteArray(s.length / 2) { s.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
        assertTrue(list("uuidv7").size >= 3)
        for (c in list("uuidv7")) {
            val (id, ms) = c["id"].s()!! to c.getValue("ms").jsonPrimitive.long
            assertEquals(id, Uuid7.format(ms, hex(c["random"].s()!!)))
            assertTrue(Uuid7.isValid(id) && Uuid7.timeOf(id) == ms)
        }
    }
    @Test fun `the recording speaks the phone's protocol, with codes it knows and names in place of tokens`() {
        for (e in Vectors.exchanges.filter { it.status >= 400 }) {
            val code = e.error ?: throw AssertionError("$e has no error code")
            assertTrue("$e: $code", if ("${e.method} ${e.path}" == "POST /v1/signup") code in AccountError.CODES else code in WorkspaceError.CODES || e.status == 401)
        }
        val info = RukooJson.decodeFromJsonElement(ServerInfo.serializer(), Vectors.exchange("info").body!!)
        assertTrue(WORKSPACES_FEATURE in info.features && info.teamChat)
        val ws = info.workspace!!
        assertTrue(WORKSPACE_VERSION in ws.versions && ws.inviteSignups)
        val posted = RukooJson.decodeFromJsonElement(EventPage.serializer(), Vectors.exchange("events").body!!).events.first { it.id == Vectors.id("message") }
        val m = posted.mentions.single()
        assertEquals("@Mila", posted.text!!.toByteArray(Charsets.UTF_8).copyOfRange(m.start, m.end).toString(Charsets.UTF_8))
        assertTrue(Utf8Offsets.isValid(posted.text!!, posted.mentions))
        val names = setOf("olga", "mila", "bart", "pia", "tom", "gus", "zoe", "rex", "tina")
        for (e in Vectors.exchanges) if (e.auth != null) assertTrue("$e", e.auth in names)
        assertFalse("no address of the recording server", Vectors.text.contains("127.0.0.1"))
    }
    @Test fun `only account refusals end the borrowed session, and odd answers or ids are refused without a sign-out`() = runBlocking {
        server.answer("signed out list")
        assertEquals("signed_out", expectFailure<WorkspaceError> { client.list() }.code)
        assertSame(ref, refused.single().ref)
        assertEquals("rex", refused.single().token)
        server.answer("signed out workspace route")
        expectFailure<WorkspaceError> { client.changes(w) }
        server.answerWith(MockResponse().setResponseCode(401).setBody("""{"error":"unauthorized","scope":"workspace"}"""))
        assertEquals("signed_out", expectFailure<WorkspaceError> { client.socketTicket(w) }.code)
        assertEquals(2, refused.size)
        val count = server.requestCount
        for (bad in listOf("..", "w_x/../../v1/account", "", "w_a?b=c", "w_ä")) assertEquals("not_found", expectFailure<WorkspaceError> { client.get(bad) }.code)
        assertEquals(count, server.requestCount)
        val signedOut = WorkspaceClient(http, { null }, { refused += it })
        assertEquals("signed_out" to 0, expectFailure<WorkspaceError> { signedOut.list() }.let { it.code to it.status })
        assertEquals("without a session nothing is sent", count, server.requestCount)
        assertEquals("nobody else was signed out", 2, refused.size)
    }
    @Test fun `requests reuse connections with credentials in headers, and a lost write is never sent again on its own`() = runBlocking {
        server.answer("account")
        assertEquals(listOf("olga@example.com", "full"), client.identity().let { listOf(it.email, it.accountClass) })
        server.answer("members")
        client.members(w)
        server.answer("start dm")
        client.startDm(w, listOf(Vectors.id("mila")))
        assertEquals(listOf("Bearer mila", "Bearer olga"), server.requests.drop(1).map { it.getHeader("Authorization") })
        assertTrue(server.requests.none { it.path!!.contains("mila") || it.path!!.contains("olga") })
        assertEquals(2, server.requests.last().sequenceNumber)
        assertTrue(server.requests.last().getHeader("Content-Type")!!.startsWith("application/json"))
        assertEquals(listOf(15000, 30000, 30000, 45000), http.client.run { listOf(connectTimeoutMillis, readTimeoutMillis, writeTimeoutMillis, callTimeoutMillis) })
        val send = RukooJson.decodeFromJsonElement(SendBody.serializer(), Vectors.exchange("post").requestBody!!)
        server.answer("post", lost = true)
        assertEquals("network", expectFailure<WorkspaceError> { client.post(w, Vectors.id("general"), send) }.code)
        server.answer("post retry")
        assertEquals("the retry with the same body gets the first answer", Vectors.id("message"), client.post(w, Vectors.id("general"), send).messageId)
        val writes = listOf<Pair<String, suspend WorkspaceClient.() -> Unit>>("create channel" to { createChannel(w, "project", "private") },
            "leave channel" to { leaveChannel(w, Vectors.id("random")) }, "join channel" to { joinChannel(w, Vectors.id("random")) })
        for ((name, write) in writes) {
            server.answer("members")
            client.members(w)
            val before = server.requests.size
            server.answer(name, lost = true)
            assertEquals(name, "network", expectFailure<WorkspaceError> { client.write() }.code)
            assertEquals("$name is sent once, on the GET's connection", 1 to true, server.requests.drop(before).let { it.size to (it.single().sequenceNumber > 0) })
        }
    }
    @Test fun `a redirect is not followed, so the token stays with the server`() = runBlocking {
        MockWebServer().use { elsewhere -> elsewhere.enqueue(MockResponse().setBody("""{"workspaces":[]}"""))
            server.answerWith(MockResponse().setResponseCode(302).setHeader("Location", elsewhere.url("/v1/workspaces")))
            assertEquals("server" to 302, expectFailure<WorkspaceError> { client.list() }.let { it.code to it.status })
            assertEquals("the token stays with the server", 0, elsewhere.requestCount)
        }
        assertFalse(http.client.followRedirects || http.client.followSslRedirects)
    }
    private val opened = AtomicInteger()
    private val wakes = AtomicInteger()
    private val removals = AtomicInteger()
    private val parked = CopyOnWriteArrayList<WorkspaceError>()
    private val listener = object : WorkspaceSocket.Listener {
        override fun opened() { opened.incrementAndGet() }
        override fun wake() { wakes.incrementAndGet() }
        override fun leaseEnded() = Unit
        override fun removed() { removals.incrementAndGet() }
        override fun parked(error: WorkspaceError) { parked += error }
    }
    /** The server's end of each upgraded socket: it records what the phone sends and answers ping. */
    private class ServerSide : WebSocketListener() {
        val sockets = LinkedBlockingQueue<WebSocket>()
        override fun onOpen(webSocket: WebSocket, response: Response) { sockets += webSocket }
        override fun onMessage(webSocket: WebSocket, text: String) { if (text == "ping") webSocket.send("pong") }
        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) { webSocket.close(code, null) }
        fun next(): WebSocket = sockets.poll(5, TimeUnit.SECONDS) ?: throw AssertionError("no socket opened")
    }
    private fun upgrade(side: ServerSide) = server.answerWith(MockResponse().setHeader("Sec-WebSocket-Protocol", SOCKET_PROTOCOL).withWebSocketUpgrade(side))
    private fun socket() = WorkspaceSocket(okhttp, WorkspaceSocket.socketUrl(server.url, w), { client.socketTicket(w) }, listener, scope,
        timing = WorkspaceSocket.Timing(backoff = listOf(40L, 80L, 160L), pingEvery = 150, pongTimeout = 150, quickReconnectGap = 10_000), random = { 0.0 }).also { sockets += it }
    private fun await(what: String, cond: () -> Boolean) {
        val until = System.currentTimeMillis() + 5_000
        while (!cond()) if (System.currentTimeMillis() > until) throw AssertionError("timed out waiting for $what") else Thread.sleep(10)
    }
    @Test fun `the socket upgrades with its ticket in a header, wakes on wake frames only, and 4003 parks it`() {
        val side = ServerSide()
        server.answer("ticket")
        upgrade(side)
        val s = socket()
        s.start()
        val end = side.next()
        await("open") { s.state.value == SocketState.OPEN && opened.get() == 1 }
        val ticketText = (Vectors.exchange("ticket").body!!.getValue("ticket") as JsonPrimitive).content
        val (ticket, up) = server.requests
        assertEquals("POST /v1/workspaces/$w/socket-ticket", "${ticket.method} ${ticket.path}")
        assertEquals("GET /v1/workspaces/$w/socket", "${up.method} ${up.path}")
        assertEquals(listOf("Ticket $ticketText", "websocket"), listOf(up.getHeader("Authorization"), up.getHeader("Upgrade")?.lowercase()))
        assertEquals(listOf(SOCKET_PROTOCOL), up.getHeader("Sec-WebSocket-Protocol")!!.split(',').map { it.trim() })
        assertFalse(up.path!!.contains(ticketText) || up.path!!.contains('?'))
        end.send("""{"t":"wake"}""")
        end.send("""{"t":"wake"}""".encodeUtf8())
        end.send("""{"t":"wake","pad":"${"x".repeat(WorkspaceSocket.MAX_FRAME)}"}""")
        for (other in listOf("""{"t":"other"}""", """["wake"]""", "wake", "pong", """{"t":"wake"}""")) end.send(other)
        await("two wakes") { wakes.get() == 2 }
        Thread.sleep(100)
        assertEquals("binary, large and other frames are ignored", 2, wakes.get())
        end.close(WorkspaceSocket.CLOSE_REMOVED, "removed")
        await("removed") { removals.get() == 1 }
        assertEquals(SocketState.OFF, s.state.value)
        Thread.sleep(300)
        assertEquals("nothing tries again", 2, server.requestCount)
    }
    @Test fun `a 401, 404 or 426 to the ticket parks the socket`() {
        for ((name, code) in listOf("signed out workspace route" to "signed_out", "not a member" to "not_found", "upgrade required" to "upgrade_required")) {
            val before = server.requestCount
            server.answerWith(server.response(Vectors.exchange(name)))
            val s = socket()
            s.start()
            await("parked with $code") { parked.any { it.code == code } }
            assertEquals(SocketState.OFF, s.state.value)
            Thread.sleep(200)
            assertEquals("$code: no second try", before + 1, server.requestCount)
        }
        assertEquals("workspace", parked.single { it.code == "not_found" }.scope)
        assertEquals("the ticket's 401 ended the session once", 1, refused.size)
    }
}
