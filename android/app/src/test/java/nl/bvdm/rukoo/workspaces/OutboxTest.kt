package nl.bvdm.rukoo.workspaces

import java.util.Collections
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import nl.bvdm.rukoo.account.BorrowedSession
import nl.bvdm.rukoo.core.jsonObjectOf
import nl.bvdm.rukoo.expectFailure
import nl.bvdm.rukoo.workspaces.ChatKit.Vectors
import org.junit.*
import org.junit.Assert.*

/** The outbox: saved before it sends, one operation per message however often it goes out, one message per room in flight. */
class OutboxTest {
    private val w = Vectors.id("workspace")
    private val general = Vectors.id("general")
    private val olga = Vectors.id("olga")
    private fun str(name: String, key: String) = (Vectors.exchange(name).requestBody!!.jsonObject.getValue(key) as JsonPrimitive).content
    private fun op(name: String) = str(name, "operationId")
    private val grant = str("post", "grant")
    private val generation = str("post", "generation")
    private val text = str("post", "text")
    private val mentions = listOf(Mention(Vectors.id("mila"), 4, 9))
    private val db = ChatKit.Db()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    @Volatile private var clock = ChatKit.NOW
    private val ids = ArrayDeque<String>()
    private val idTimes = CopyOnWriteArrayList<Long>()
    private lateinit var store: WorkspaceStore
    @After fun tearDown() {
        scope.cancel()
        db.close()
    }
    /** Message posts as they went out, and what the outbox held on disk at that moment. */
    private val posts = CopyOnWriteArrayList<JsonObject>()
    private fun outbox(http: WorkspaceHttp) = Outbox(store, WorkspaceClient(http, { BorrowedSession("http://127.0.0.1:1", "olga", "tag", Any()) }, {}), scope,
        now = { clock }, newId = { ms -> idTimes += ms; synchronized(ids) { ids.removeFirstOrNull() } ?: Uuid7.next(ms) })
    private fun answering(vararg answers: (JsonObject) -> WorkspaceAnswer) = ArrayDeque(answers.toList()).let { queue ->
        WorkspaceHttp { _, method, path, body, _ -> check(method == "POST" && path.endsWith("/messages")) { "unexpected $method $path" }
            posts += body!!.jsonObject
            val next = synchronized(queue) { queue.removeFirst() }
            next(body.jsonObject)
        }
    }
    private fun created(seq: Long, message: String = "e_" + "N".repeat(21) + seq % 10): (JsonObject) -> WorkspaceAnswer = { body ->
        WorkspaceAnswer(201, jsonObjectOf("operationId" to body.getValue("operationId"), "messageId" to message, "seq" to seq))
    }
    private val lost: (JsonObject) -> WorkspaceAnswer = { throw WorkspaceError("network", message = "the answer was lost on the way back") }
    private fun room(id: String, grant: String, head: Long = 7) = Change(conversation = id, kind = "channel", name = "room", visibility = "workspace", grant = grant,
        role = "member", members = 3, head = head, floor = 1, read = head, unread = 0, mentions = 0)
    private suspend fun seed(roomGrant: String = grant) {
        store = db.store { clock }
        store.tx {
            insertWs(WsRow(id = w, name = "Acme", role = "owner", me = olga, myName = "Olga Owner", generation = generation))
            upsertRoom(w, room(general, roomGrant))
            setRoomFields(w, general, mapOf("lo" to 1L, "hi" to 7L))
            setMeta(Outbox.CLOCK_OFFSET, "0")
            setMeta(Outbox.CLOCK_AT, (clock - 60_000).toString())
        }
    }
    private suspend fun Outbox.message() = enqueue(w, general, null, text, mentions)
    private suspend fun rows() = store.read { outboxForWs(w) }
    private suspend fun row(local: String) = store.read { getOutbox(local) } ?: throw AssertionError("no row $local")
    private fun onDisk() = db.driver.open(db.file.path).use { conn ->
        conn.prepare("SELECT local, operationId, state FROM outbox ORDER BY createdAt").use { st ->
            buildList { while (st.step()) add(Triple(st.getText(0), if (st.isNull(1)) null else st.getText(1), st.getText(2))) }
        }
    }
    private suspend fun waitFor(what: String, check: suspend () -> Boolean) = checkNotNull(withTimeoutOrNull(5_000) { while (!check()) delay(10) }) { "timed out waiting for $what" }
    @Test fun `a message is saved before it goes out, and a lost acknowledgement sends the same operation and bytes again`() = runBlocking {
        seed()
        val seen = CopyOnWriteArrayList<List<Triple<String, String?, String>>>()
        val box = outbox(answering({ seen += onDisk(); lost(it) }, { Vectors.answer("post retry") }))
        val sent = CopyOnWriteArrayList<Outbox.Sent>()
        scope.launch(start = CoroutineStart.UNDISPATCHED) { box.sent.collect { sent += it } }
        ids += op("post")
        val local = box.message()
        assertEquals("written before anything was sent", listOf(Triple(local, null, "queued")), onDisk())
        box.synced(w)
        assertFalse(box.flush(10_000))
        assertEquals("the ID was saved before the POST", listOf(listOf(Triple(local, op("post"), "sending"))), seen)
        val waiting = row(local)
        assertEquals(listOf("queued", 1, op("post"), clock + 2_000), listOf(waiting.state, waiting.attempts, waiting.operationId, waiting.nextAt))
        clock += 2_000
        assertTrue(box.flush(10_000))
        assertEquals("the same bytes, so the same operation", posts[0], posts[1])
        assertEquals(1, idTimes.size)
        assertTrue(rows().isEmpty())
        val roomRow = store.read { getRoom(w, general) }!!
        assertEquals(listOf(8L, 8L, 8L, 8L), listOf(roomRow.hi, roomRow.read, roomRow.readLocal, roomRow.readSent))
        val event = store.read { eventAt(w, general, 8) }!!
        assertEquals(listOf(Vectors.id("message"), olga, text, mentions), listOf(event.id, event.actor, event.text, event.mentions))
        waitFor("delivery") { sent.isNotEmpty() }
        assertEquals(listOf(Outbox.Sent(w, general, local, Vectors.id("message"), 8)), sent.toList())
        expectFailure<WorkspaceError> { box.enqueue(w, general, null, "a\uD83Db", emptyList()) }.let { assertEquals("half a surrogate pair is refused", "invalid" to "text", it.code to it.field) }
    }
    @Test fun `rows survive a reopen, and a row left sending goes out with its ID`() = runBlocking {
        seed()
        val first = outbox(answering())
        val local = first.message()
        val later = first.enqueue(w, general, null, "Nog eentje", emptyList())
        store.tx { updateOutbox(local, mapOf("operationId" to op("post"), "state" to "sending")) }
        first.close()
        store.close()
        store = db.store { clock }
        val second = outbox(answering({ Vectors.answer("post") }, created(9)))
        assertEquals(listOf(local, later), rows().map { it.local })
        second.start()
        assertEquals(listOf("queued", "queued"), rows().map { it.state })
        assertEquals(op("post") to 2, row(local).operationId to second.unsent())
        second.synced(w)
        assertTrue(second.flush(10_000))
        assertEquals(op("post"), (posts[0].getValue("operationId") as JsonPrimitive).content)
        assertEquals("only the second needed an ID", 1, idTimes.size)
        assertEquals("Nog eentje", (posts.last().getValue("text") as JsonPrimitive).content)
        assertTrue(rows().isEmpty())
    }
    @Test fun `one message per room is in flight, two rooms at once, each room in order`() = runBlocking {
        seed()
        val rooms = listOf("R", "S", "T").map { "c_" + it.repeat(22) }
        store.tx { for (r in rooms) upsertRoom(w, room(r, "g_" + r.takeLast(22), head = 0)) }
        val active = Collections.synchronizedMap(HashMap<String, Int>())
        val total = AtomicInteger()
        var (maxTotal, maxRoom) = 0 to 0
        val order = Collections.synchronizedList(ArrayList<Pair<String, String>>())
        val seqs = AtomicInteger()
        val slow = WorkspaceHttp { _, _, path, body, _ -> val room = path.substringAfter("/conversations/").substringBefore('/')
            val now = total.incrementAndGet()
            val inRoom = synchronized(active) { (active[room] ?: 0).plus(1).also { active[room] = it } }
            synchronized(order) { maxTotal = maxOf(maxTotal, now); maxRoom = maxOf(maxRoom, inRoom) }
            order += room to (body!!.jsonObject.getValue("text") as JsonPrimitive).content
            delay(150)
            synchronized(active) { active[room] = active[room]!! - 1 }
            total.decrementAndGet()
            WorkspaceAnswer(201, jsonObjectOf("messageId" to "e_" + "M".repeat(20) + seqs.incrementAndGet().toString().padStart(2, '0'), "seq" to 1))
        }
        val box = outbox(slow)
        for (r in rooms) for (i in 1..2) box.enqueue(w, r, null, "$r $i", emptyList())
        box.synced(w)
        assertTrue(box.flush(20_000))
        assertEquals(listOf(6, 2, 1), listOf(order.size, maxTotal, maxRoom))
        for (r in rooms) assertEquals(listOf("$r 1", "$r 2"), order.filter { it.first == r }.map { it.second })
    }
}
