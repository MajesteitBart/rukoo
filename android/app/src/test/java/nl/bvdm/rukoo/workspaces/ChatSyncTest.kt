package nl.bvdm.rukoo.workspaces

import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import nl.bvdm.rukoo.workspaces.ChatKit.EventsRoute
import nl.bvdm.rukoo.workspaces.ChatKit.Ids
import nl.bvdm.rukoo.workspaces.ChatKit.SyncHarness
import nl.bvdm.rukoo.workspaces.ChatKit.Vectors
import nl.bvdm.rukoo.workspaces.ChatKit.details
import nl.bvdm.rukoo.workspaces.ChatKit.feed
import nl.bvdm.rukoo.workspaces.ChatKit.mention
import nl.bvdm.rukoo.workspaces.ChatKit.msg
import nl.bvdm.rukoo.workspaces.ChatKit.ok
import nl.bvdm.rukoo.workspaces.ChatKit.room
import org.junit.*
import org.junit.Assert.*

/** The feed, resets, Start over, read positions and the background window, on a real cache with a scripted server. */
@OptIn(ExperimentalCoroutinesApi::class)
class ChatSyncTest {
    private val db = ChatKit.Db()
    @After fun tearDown() = db.close()
    private val ws = Ids.WS
    private fun refusedWith(name: String) = Vectors.exchange(name).let { WorkspaceError.fromAnswer(it.status, it.body) }
    private fun outbox(local: String, generation: String = Ids.GEN, state: String = "queued", reason: String? = null) = OutboxRow(local = local, ws = ws, room = Ids.GENERAL,
        actor = Ids.ME, grantId = Ids.grant(1), generation = generation, text = "unsent $local", mentions = emptyList(), root = null, state = state, reason = reason,
        createdAt = local.first().code.toLong())
    private suspend fun SyncHarness.withRoom(change: Change = room(head = 5, unread = 2), events: List<WireEvent> = (1L..5L).map { msg(it) }) {
        sync.applier.apply(ws, feed(change), "cursor0")
        store.tx { appendEvents(ws, change.conversation, events) }
    }
    private suspend fun SyncHarness.state(local: String) = store.read { getOutbox(local)!! }.let { listOf(it.state, it.reason) }
    private fun SyncHarness.answerDetails(d: WorkspaceDetails = details()) = http.on("GET", route()) { ok(WorkspaceDetails.serializer(), d) }
    private suspend fun TestScope.changes(h: SyncHarness) = CopyOnWriteArrayList<DbChange>().also { seen ->
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { h.store.changes.collect { seen += it } }
    }
    private val unsent = listOf("A" to "sending", "B" to "held", "C" to "failed").map { (c, state) -> c.repeat(22) to state }
    private suspend fun SyncHarness.seedUnsent(newer: Boolean = false) = store.tx {
        for ((local, state) in unsent) insertOutbox(outbox(local, state = state, reason = mapOf("held" to "stale_grant", "failed" to "quota")[state]))
        if (newer) insertOutbox(outbox("F".repeat(22), generation = Ids.GEN2))
    }
    private suspend fun SyncHarness.assertLookups() {
        assertEquals(listOf(listOf("queued", "lookup"), listOf("queued", "lookup"), listOf("failed", "quota")), unsent.map { state(it.first) })
        assertTrue(ws().passing)
        assertNull(ws().cursor)
    }
    @Test fun `the WK-7 case - a message removed while the phone was away loses its body everywhere once the reset runs`() = runTest {
        val h = SyncHarness(this, db).start()
        val dm = room(Ids.DM, Ids.grant(4), head = 5, dm = true)
        h.withRoom(dm, (1L..5L).map { msg(it, room = 4, text = if (it == 5L) "the secret plan" else "hello $it") })
        h.store.tx { addNotices(ws, Ids.DM, listOf(Notice(Ids.event(5, 4), 5))) }
        assertEquals("the secret plan", h.store.read { lastMessage(ws, Ids.DM)!! }.text)
        h.http.once("GET", h.route("/changes")) { throw refusedWith("bad cursor") }
        h.answerDetails()
        h.http.on("GET", h.route("/changes")) { ok(FeedPage.serializer(), feed(dm, next = "fresh")) }
        h.sync.now()
        assertNull(h.store.read { eventById(ws, Ids.event(5, 4)) })
        assertNull(h.store.read { lastMessage(ws, Ids.DM) })
        assertEquals(emptyList<Notice>(), h.store.read { noticesForRoom(ws, Ids.DM) })
        assertTrue(Ids.event(5, 4) in h.log.pages.first().removed.getValue(Ids.DM))
        val route = EventsRoute((1L..4L).map { msg(it, room = 4) } + msg(5, room = 4, redacted = true))
        h.http.on("GET", h.route("/conversations/${Ids.DM}/events")) { route.answer(it) }
        h.sync.loader.open(Ids.DM)
        val preview = h.store.read { lastMessage(ws, Ids.DM)!! }
        assertEquals(listOf(5L, true, null), listOf(preview.seq, preview.redacted, preview.text))
        h.http.verify()
    }
    @Test fun `Start over and a new generation mark unsent rows for a lookup in one transaction`() = runTest {
        val h = SyncHarness(this, db).start()
        h.withRoom()
        h.seedUnsent()
        h.store.tx { updateWs(ws, mapOf("state" to "quarantined")) }
        val seen = changes(h)
        assertEquals(2, h.sync.applier.startOver(ws).marked)
        assertEquals("one transaction: one change for the workspace", listOf(DbChange(ws)), seen.toList())
        h.assertLookups()
        assertEquals("ok", h.ws().state)
        ChatKit.Db().use { other -> val g = SyncHarness(this, other).start()
            g.withRoom()
            g.seedUnsent(newer = true)
            g.answerDetails(details(generation = Ids.GEN2, time = ChatKit.NOW + 5_000))
            val changed = changes(g)
            g.sync.details()
            assertEquals(listOf(DbChange(ws)), changed.toList())
            g.assertLookups()
            assertEquals(listOf("queued", null), g.state("F".repeat(22)))
            assertEquals(Ids.GEN2, g.ws().generation)
            assertEquals(emptyList<Event>(), g.events())
            assertTrue("restored" in g.log.log)
            assertEquals("the clock came with it", "5000" to ChatKit.NOW.toString(),
                g.store.read { getMeta(FeedApplier.META_CLOCK_OFFSET) to getMeta(FeedApplier.META_CLOCK_AT) })
        }
    }
    @Test fun `a new key starts a pass without the cached bodies, and a 401 tells the account once`() = runTest {
        val h = SyncHarness(this, db).start()
        h.withRoom()
        h.store.tx { insertOutbox(outbox("A".repeat(22), state = "sending")) }
        h.answerDetails(details(keyId = "key2"))
        h.sync.details()
        val row = h.ws()
        assertEquals(listOf<Any?>("key2", true, null), listOf(row.keyId, row.passing, row.cursor))
        assertEquals(emptyList<Event>(), h.events())
        assertTrue(h.log.pages.single().reset)
        assertEquals(listOf("sending", null), h.state("A".repeat(22)))
        assertFalse("restored" in h.log.log)
        h.http.on("GET", h.route("/changes")) { throw refusedWith("signed out workspace route") }
        assertEquals("signed_out", h.sync.now().error?.code)
        advanceTimeBy(600_000)
        assertEquals("once, and no retry", 1, h.refused.size)
        assertNotNull(h.store.read { getWs(ws) })
    }
    // general: 10 messages from Olga, except 8 by the person and 6 and 8 by Sam; 3, 6, 7 and 9 mention the person.
    private suspend fun SyncHarness.readRoom() {
        sync.applier.apply(ws, feed(room(head = 10, unread = 9, mentions = 2), room(Ids.RANDOM, Ids.grant(2), head = 4, name = "random")), "cursor0")
        store.tx { appendEvents(ws, Ids.GENERAL, (1L..10L).map { seq -> when (seq) {
            8L -> msg(seq, actor = Ids.SAM)
            6L -> msg(seq, actor = Ids.SAM, text = "@Me hi", mentions = listOf(mention(Ids.ME, 3)))
            3L, 7L, 9L -> msg(seq, text = "@Me hi", mentions = listOf(mention(Ids.ME, 3)))
            else -> msg(seq)
        } }) }
        http.on("POST", route("/conversations/${Ids.GENERAL}/read")) { call -> ok(ReadAck.serializer(), ReadAck((call.body as JsonObject).getValue("seq").jsonPrimitive.long)) }
    }
    @Test fun `read positions never go back, and leave blocked people's mentions out of the recount`() = runTest {
        val h = SyncHarness(this, db).start()
        h.readRoom()
        h.store.tx { replaceBlocks(ws, listOf(Block(Ids.SAM, 1))) }
        assertTrue(h.sync.reads.mark(Ids.GENERAL, 5))
        assertEquals("Sam's posts stay unread, his mention doesn't count", listOf(5, 2), h.room()!!.let { listOf(it.unread, it.mentions) })
        assertFalse(h.sync.reads.mark(Ids.GENERAL, 4))
        assertTrue(h.sync.reads.mark(Ids.GENERAL, 99))
        assertEquals("it stops at the head", 10L, h.room()!!.readLocal)
        assertFalse(h.sync.reads.mark(Ids.GENERAL, 10))
        h.sync.applier.apply(ws, feed(room(head = 10, read = 2, unread = 8), next = "cursor2"), "cursor1")
        assertEquals("an older feed row doesn't move it back", 10L, h.room()!!.readLocal)
        assertEquals(listOf(Ids.GENERAL to 5L, Ids.GENERAL to 10L), h.log.reads.toList())
    }
    /** Android callback traces: the handoff signal and the entire snapshot after every callback. */
    @Test fun `the default network follows Android's callbacks`() {
        var scenario = ""
        var net = ChatBackground.DefaultNetwork<String>()
        for (row in requireNotNull(javaClass.getResource("/workspace/network-callbacks.csv")).readText().lineSequence().drop(1).filter(String::isNotBlank)) {
            val (name, action, radio, expected, handoff) = row.split(',')
            if (name != scenario) {
                net = ChatBackground.DefaultNetwork()
                scenario = name
                assertEquals(name, ChatBackground.NetState(), net.state.value)
            }
            val moved = when (action) {
                "available" -> net.available(radio).let { false }
                "internet", "suspended" -> net.capabilities(radio, action == "internet")
                "blocked", "unblocked" -> net.blocked(radio, action == "blocked")
                "lost" -> net.lost(radio).let { false }
                "unwatched" -> net.unwatched().let { false }
                else -> error(action)
            }
            val (state, losses) = expected.split('/')
            assertEquals(row, handoff.toBooleanStrict(), moved)
            assertEquals(row, ChatBackground.NetState(state == "usable", state == "pending", losses.toInt()), net.state.value)
        }
    }
    @Test fun `the background window opens once Phone tools and the network have held for the settle time`() = runTest {
        val tools = MutableStateFlow(true)
        val net = ChatBackground.DefaultNetwork<String>()
        val seen = mutableListOf<Boolean>()
        backgroundScope.launch { ChatBackground.windowWanted(tools, net.state, 5_000).collect(seen::add) }
        fun usable(network: String) = net.run { available(network); capabilities(network, ok = true); blocked(network, blocked = false) }
        fun check(vararg values: Boolean) = assertEquals(values.toList(), seen.toList())
        runCurrent()
        check(false)
        usable("wifi")
        advanceTimeBy(4_900)
        check(false)
        advanceTimeBy(200)
        check(false, true)
        net.lost("wifi")
        runCurrent()
        check(false, true, false)
        repeat(10) { usable("wifi"); advanceTimeBy(1_000); net.lost("wifi"); advanceTimeBy(1_000) }
        check(false, true, false)
        usable("wifi")
        advanceTimeBy(5_100)
        net.lost("wifi")
        usable("wifi")
        runCurrent()
        check(false, true, false, true, false)
        advanceTimeBy(5_100)
        tools.value = false
        runCurrent()
        check(false, true, false, true, false, true, false)
    }
}
