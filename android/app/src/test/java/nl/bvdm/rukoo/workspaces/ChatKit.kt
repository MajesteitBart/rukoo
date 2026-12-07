package nl.bvdm.rukoo.workspaces

import androidx.sqlite.driver.bundled.BundledSQLiteDriver
import java.io.File
import java.nio.file.Files
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.test.TestScope
import kotlinx.serialization.KSerializer
import kotlinx.serialization.json.*
import nl.bvdm.rukoo.account.BorrowedSession
import nl.bvdm.rukoo.core.Clock
import nl.bvdm.rukoo.core.RukooJson
import okhttp3.mockwebserver.*

/** Team chat fixtures: chat caches on real SQLite, synthetic IDs and wire builders, scripted and recorded servers. */
object ChatKit {
    const val NOW = 1_763_550_000_000L
    /** A chat cache in a folder of its own that [close] deletes. */
    class Db(private val io: CoroutineDispatcher = Dispatchers.Unconfined) : AutoCloseable {
        val dir: File = Files.createTempDirectory("rukoo-chat-db-").toFile()
        val file: File = ChatDb.fileIn(dir)
        val driver = BundledSQLiteDriver()
        suspend fun open(): ChatDb = ChatDb.open(file, driver, io)
        suspend fun store(now: () -> Long = { NOW }): WorkspaceStore = WorkspaceStore(open(), now)
        override fun close() { dir.deleteRecursively() }
    }
    object Ids {
        fun id(prefix: String, n: Int, fill: Char = 'A') = prefix + "_" + n.toString().padStart(22, fill)
        val WS = id("w", 1); val ME = id("u", 1, 'M'); val OLGA = id("u", 2, 'O'); val SAM = id("u", 3, 'S')
        val GENERAL = id("c", 1); val RANDOM = id("c", 2); val DM = id("c", 4)
        fun grant(n: Int) = id("g", n)
        fun event(seq: Long, room: Int = 1) = "e_" + room + "x" + seq.toString().padStart(20, '0')
        const val GEN = "GenerationAAAAAAAAAAAA"; const val GEN2 = "GenerationBBBBBBBBBBBB"; const val KEY = "key1"
    }
    fun room(id: String = Ids.GENERAL, grant: String = Ids.grant(1), head: Long = 10, read: Long = 0, unread: Int = 0, mentions: Int = 0, name: String = "general",
        dm: Boolean = false) = Change(conversation = id, kind = if (dm) "dm" else "channel", name = if (dm) null else name, visibility = if (dm) "dm" else "workspace",
        archived = false, participants = if (dm) listOf(Ids.ME, Ids.OLGA) else null, startedBy = if (dm) Ids.OLGA else null, closedReason = null, grant = grant,
        role = "member", members = 2, head = head, floor = 1, lastAt = 1_000L + head, read = read, unread = unread, mentions = mentions)
    fun msg(seq: Long, actor: String = Ids.OLGA, text: String = "message $seq", mentions: List<Mention> = emptyList(), root: String? = null, room: Int = 1,
        redacted: Boolean = false) = WireEvent(seq = seq, id = Ids.event(seq, room), kind = WireEvent.MESSAGE_POSTED, actor = actor, at = 1_000L + seq, root = root,
        text = if (redacted) null else text, mentions = if (redacted) emptyList() else mentions, redacted = redacted)
    fun mention(who: String = Ids.ME, bytes: Int = 4) = Mention(who, 0, bytes)
    fun feed(vararg rooms: Change, next: String = "cursor1") = FeedPage(rooms.toList(), emptyList(), emptyList(), Directory(), next, false)
    fun details(generation: String = Ids.GEN, keyId: String? = Ids.KEY, time: Long = NOW) = WorkspaceDetails(
        WorkspaceInfo(id = Ids.WS, name = "Team", generation = generation, keyId = keyId, time = time), Member(id = Ids.ME, name = "Me", role = "member", state = "active"))
    fun <T> ok(serializer: KSerializer<T>, value: T, status: Int = 200) = WorkspaceAnswer(status, RukooJson.encodeToJsonElement(serializer, value))
    class ScriptedHttp : WorkspaceHttp {
        class Call(val method: String, val path: String, val body: JsonElement?) {
            val route: String get() = path.substringBefore('?')
            fun query(name: String) = path.substringAfter('?', "").split('&').firstOrNull { it.startsWith("$name=") }?.substringAfter('=')
            override fun toString() = "$method $path"
        }
        private class Handler(val method: String, val path: String, val answer: suspend (Call) -> WorkspaceAnswer, val once: Boolean)
        val calls = CopyOnWriteArrayList<Call>()
        private val problems = CopyOnWriteArrayList<String>()
        private val handlers = CopyOnWriteArrayList<Handler>()
        fun on(method: String, path: String, answer: suspend (Call) -> WorkspaceAnswer) { handlers += Handler(method, path, answer, false) }
        fun once(method: String, path: String, answer: suspend (Call) -> WorkspaceAnswer) { handlers.add(0, Handler(method, path, answer, true)) }
        override suspend fun request(server: String, method: String, path: String, body: JsonElement?, token: String): WorkspaceAnswer {
            val call = Call(method, path, body).also { calls += it }
            val h = handlers.firstOrNull { it.method == method && it.path == call.route }
                ?: throw WorkspaceError("server", 500, message = "unscripted").also { problems += "nothing answers $call" }
            if (h.once) handlers.remove(h)
            return h.answer(call)
        }
        fun verify() { if (problems.isNotEmpty()) throw AssertionError(problems.joinToString("\n")) }
    }
    /** An events route over [events] with the server's paging: `before` gives the newest below it, `after` the oldest above it. */
    class EventsRoute(private val events: List<WireEvent>) {
        fun answer(call: ScriptedHttp.Call): WorkspaceAnswer {
            val limit = call.query("limit")!!.toInt()
            val before = call.query("before")?.toLong()
            val after = call.query("after")?.toLong() ?: 0
            val rows = if (before != null) events.filter { it.seq < before }.sortedByDescending { it.seq } else events.filter { it.seq > after }.sortedBy { it.seq }
            val page = rows.take(limit).let { if (before != null) it.reversed() else it }
            return ok(EventPage.serializer(), EventPage(page, events.maxOf { it.seq }, 1, more = rows.size > limit))
        }
    }
    /** The hooks a sync called, in order. */
    open class RecordingEvents : SyncEvents {
        val log = CopyOnWriteArrayList<String>()
        val pages = CopyOnWriteArrayList<PageResult>()
        val reads = CopyOnWriteArrayList<Pair<String, Long>>()
        override suspend fun page(ws: String, result: PageResult) { pages += result; log += "page" }
        override suspend fun ran(ws: String, outcome: RunOutcome) { log += "ran" }
        override suspend fun restored(ws: String) { log += "restored" }
        override suspend fun quarantined(ws: String) { log += "quarantined" }
        override suspend fun parked(ws: String) { log += "parked" }
        override suspend fun removed(ws: String) { log += "removed" }
        override suspend fun read(ws: String, room: String, readLocal: Long) { reads += room to readLocal; log += "read" }
    }
    /** A [WorkspaceSync] for [Ids.WS] on a real chat cache, with [http] scripted and the clock on the test's virtual time. */
    internal class SyncHarness(val scope: TestScope, val db: Db, val events: SyncEvents = RecordingEvents()) {
        val http = ScriptedHttp()
        val clock = Clock { NOW + scope.testScheduler.currentTime }
        val refused = CopyOnWriteArrayList<BorrowedSession>()
        private val ref = Any()
        val client = WorkspaceClient(http, { BorrowedSession("http://127.0.0.1:1", "token", "tag", ref) }, { refused += it })
        lateinit var store: WorkspaceStore
        lateinit var sync: WorkspaceSync
        val log get() = (events as RecordingEvents)
        suspend fun start(): SyncHarness {
            store = db.store(clock::now)
            store.tx { insertWs(WsRow(id = Ids.WS, name = "Team", role = "member", me = Ids.ME, myName = "Me", generation = Ids.GEN, keyId = Ids.KEY, cursor = "cursor0",
                passing = false, fresh = false, membersStale = false, channelsStale = false, blocksStale = false)) }
            sync = WorkspaceSync(Ids.WS, store, client, scope.backgroundScope, clock, events, SyncTiming())
            return this
        }
        suspend fun ws(): WsRow = store.read { getWs(Ids.WS)!! }
        suspend fun room(id: String = Ids.GENERAL): RoomRow? = store.read { getRoom(Ids.WS, id) }
        suspend fun events(id: String = Ids.GENERAL): List<Event> = store.read { eventsFrom(Ids.WS, id, 0, 10_000) }
        fun route(rest: String = "") = "/v1/workspaces/${Ids.WS}$rest"
    }
    /** The real server's recorded answers (src/test/resources/workspace/vectors.json, written by make-fixtures.js). */
    object Vectors {
        class Exchange(val name: String, val method: String, val path: String, val auth: String?, val requestHeaders: Map<String, String>,
            val requestBody: JsonElement?, val status: Int, val responseHeaders: Map<String, String>, val responseBody: JsonElement?) {
            val body: JsonObject? get() = responseBody as? JsonObject
            val error: String? get() = (body?.get("error") as? JsonPrimitive)?.contentOrNull
            override fun toString() = "$name ($method $path → $status)"
        }
        val text: String by lazy { Vectors::class.java.getResource("/workspace/vectors.json")!!.readText() }
        private val root by lazy { RukooJson.parseToJsonElement(text).jsonObject }
        private fun strings(e: JsonElement?) = (e as? JsonObject)?.mapValues { (it.value as JsonPrimitive).content }.orEmpty()
        val ids: Map<String, String> by lazy { root.getValue("ids").jsonObject.mapValues { (it.value as JsonPrimitive).content } }
        val exchanges: List<Exchange> by lazy {
            root.getValue("exchanges").jsonArray.map { e -> val (o, req) = e.jsonObject to e.jsonObject.getValue("request").jsonObject
                val res = o.getValue("response").jsonObject
                Exchange((o.getValue("name") as JsonPrimitive).content, (req.getValue("method") as JsonPrimitive).content, (req.getValue("path") as JsonPrimitive).content,
                    (req["auth"] as? JsonPrimitive)?.contentOrNull, strings(req["headers"]), req["body"]?.takeIf { it !is JsonNull },
                    (res.getValue("status") as JsonPrimitive).int, strings(res["headers"]), res["body"]?.takeIf { it !is JsonNull })
            }
        }
        fun exchange(name: String) = exchanges.firstOrNull { it.name == name } ?: error("No recorded exchange \"$name\"")
        fun id(name: String) = ids[name] ?: error("No recorded id \"$name\"")
        /** A recorded answer as a [WorkspaceHttp] gives it: a refusal is thrown, as OkHttpWorkspaceHttp throws it. */
        fun answer(name: String) = exchange(name).let {
            if (it.status in 200..299) WorkspaceAnswer(it.status, it.responseBody) else throw WorkspaceError.fromAnswer(it.status, it.body, it.responseHeaders["retry-after"])
        }
    }
    /** A MockWebServer that answers with recorded answers in the order a test queues them, and checks each request against its recording. */
    class RecordedServer : AutoCloseable {
        private class Planned(val exchange: Vectors.Exchange?, val response: MockResponse)
        private val server = MockWebServer()
        private val queue = ArrayDeque<Planned>()
        val requests = CopyOnWriteArrayList<RecordedRequest>()
        private val problems = CopyOnWriteArrayList<String>()
        val url: String
        init {
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse {
                    requests += request
                    val next = synchronized(queue) { queue.removeFirstOrNull() }
                        ?: return MockResponse().setResponseCode(500).setBody("""{"error":"server"}""").also { problems += "nothing was queued for ${request.path}" }
                    next.exchange?.let { e -> val path = request.path.orEmpty()
                        val pattern = Regex(e.path.split("{cursor}").joinToString("[A-Za-z0-9_-]+") { Regex.escape(it) })
                        val sent = request.body.clone().readUtf8().takeIf { it.isNotEmpty() }?.let { runCatching { RukooJson.parseToJsonElement(it) }.getOrNull() ?: JsonPrimitive(it) }
                        if (request.method != e.method || !pattern.matches(path)) problems += "${e.name}: ${request.method} $path, recorded ${e.method} ${e.path}"
                        if (request.getHeader("Accept") != "application/json") problems += "${e.name}: expected JSON"
                        if (e.auth != null && request.getHeader("Authorization") != "Bearer ${e.auth}") problems += "${e.name}: not the session of ${e.auth}"
                        if (e.requestHeaders.isEmpty() && request.getHeader(OkHttpWorkspaceHttp.VERSION_HEADER) != WORKSPACE_VERSION.toString()) problems += "${e.name}: version"
                        if (sent != e.requestBody) problems += "${e.name}: body $sent, recorded ${e.requestBody}"
                    }
                    return next.response
                }
            }
            server.start()
            url = "http://127.0.0.1:${server.port}"
        }
        val nextAuth: String? get() = synchronized(queue) { queue.firstOrNull()?.exchange?.auth }
        val requestCount: Int get() = server.requestCount
        fun answer(name: String, lost: Boolean = false) {
            val e = Vectors.exchange(name)
            synchronized(queue) { queue.addLast(Planned(e, if (lost) MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AFTER_REQUEST) else response(e))) }
        }
        fun answerWith(response: MockResponse) { synchronized(queue) { queue.addLast(Planned(null, response)) } }
        fun response(e: Vectors.Exchange): MockResponse = MockResponse().setResponseCode(e.status).apply {
            for ((k, v) in e.responseHeaders) setHeader(k, v)
            e.responseBody?.let { setHeader("Content-Type", "application/json").setBody(it.toString().replace("{server}", url)) }
        }
        fun verify() {
            val all = problems + synchronized(queue) { queue.map { "never asked for: ${it.exchange?.name ?: "a custom answer"}" } }
            if (all.isNotEmpty()) throw AssertionError(all.joinToString("\n"))
        }
        override fun close() = server.shutdown()
    }
    /** test/fixtures/chat-vectors.json at the repository's root, read where it is. */
    val chatVectors: JsonObject by lazy {
        RukooJson.parseToJsonElement(listOf("../../test/fixtures/chat-vectors.json", "../test/fixtures/chat-vectors.json").map(::File).first { it.exists() }.readText()).jsonObject
    }
}
