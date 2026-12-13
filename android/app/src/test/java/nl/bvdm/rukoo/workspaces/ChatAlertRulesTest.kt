package nl.bvdm.rukoo.workspaces

import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.test.runTest
import nl.bvdm.rukoo.ui.Screen
import nl.bvdm.rukoo.ui.chat.ChatNames
import nl.bvdm.rukoo.workspaces.ChatKit.Ids
import nl.bvdm.rukoo.workspaces.ChatKit.msg
import nl.bvdm.rukoo.workspaces.ChatKit.room
import org.junit.*
import org.junit.Assert.*

class ChatAlertRulesTest {
    private val dbs = mutableListOf<ChatKit.Db>()
    @After fun tearDown() = dbs.forEach { it.close() }
    private val ws = Ids.WS
    /** The alerts posted and taken back, and which are on screen now. */
    class RecordingSink : ChatAlertSink {
        val shown = CopyOnWriteArrayList<ChatAlert>()
        val cleared = CopyOnWriteArrayList<String>()
        private val active = LinkedHashMap<String, ChatAlert>()
        override fun show(alert: ChatAlert) {
            shown += alert
            synchronized(active) { active[alert.key] = alert }
        }
        override fun hide(key: String) { synchronized(active) { active.remove(key) } }
        override fun hideAll(prefix: String) {
            cleared += prefix
            synchronized(active) { active.keys.removeAll { it.startsWith(prefix) } }
        }
        override fun active(prefix: String): List<String> = synchronized(active) { active.keys.filter { it.startsWith(prefix) } }
        fun activeKeys(): Set<String> = synchronized(active) { active.keys.toSet() }
    }
    object Words : ChatAlertWords {
        override val names = ChatNames(former = "Former member", deleted = "Deleted member", others = { n -> " and $n others" },
            list = { names -> names.dropLast(1).joinToString(", ") + " and " + names.last() })
        override fun line(name: String, text: String) = "$name: $text"
        override fun reply(name: String, text: String) = "$name replied: $text"
        override fun summaryTitle() = "Team chat"
        override fun summaryBody(count: Int) = if (count == 1) "New messages in 1 conversation" else "New messages in $count conversations"
    }
    private class Setup(val store: WorkspaceStore, val sink: RecordingSink, val engine: ChatAlertEngine) {
        val fetched = CopyOnWriteArrayList<String>()
        var pages: Map<String, EventPage> = emptyMap()
    }
    private suspend fun setup(): Setup {
        val store = ChatKit.Db().also { dbs += it }.store()
        store.tx {
            insertWs(WsRow(id = ws, name = "Team", role = "member", me = Ids.ME, myName = "Me", generation = Ids.GEN, cursor = "c0", passing = false, fresh = false))
            replaceMembers(ws, listOf(Member(Ids.ME, name = "Me", role = "member", state = "active"), Member(Ids.OLGA, name = "Olga", role = "member", state = "active"),
                Member(Ids.SAM, name = "Sam", role = "member", state = "active")))
        }
        val sink = RecordingSink()
        return Setup(store, sink, ChatAlertEngine(sink, { Words }, { true }, { w, r -> ChatAlertRules.onScreen(Screen(), w, r) }))
    }
    private suspend fun Setup.run() = engine.afterRun(ws, store) { room -> fetched += room.id; pages[room.id] ?: throw WorkspaceError("network") }
    private suspend fun Setup.room(change: Change, vararg events: WireEvent) = store.tx {
        upsertRoom(ws, change)
        if (events.isNotEmpty()) appendEvents(ws, change.conversation, events.toList())
    }
    private suspend fun Setup.row(id: String = Ids.GENERAL): RoomRow = store.read { getRoom(ws, id)!! }
    @Test fun `a DM alerts once with its newest messages, and muted rooms and blocked people don't alert`() = runTest {
        val s = setup()
        s.room(room(Ids.DM, dm = true, head = 4, read = 1, unread = 3), msg(1, actor = Ids.ME, room = 4), msg(2, text = "first", room = 4), msg(3, text = "second", room = 4),
            msg(4, text = "third\nline", room = 4))
        s.run()
        val alert = s.sink.shown.single()
        assertEquals(ChatAlertRules.roomKey(ws, Ids.DM), alert.key)
        assertEquals(listOf("Olga", "Olga: first\nOlga: second\nOlga: third line", "Me"), listOf(alert.title, alert.body, alert.me))
        assertEquals(listOf("first", "second", "third line"), alert.lines.map { it.text })
        assertEquals(4L to false, alert.seq to alert.group)
        assertEquals(4L, s.row(Ids.DM).notified)
        s.run()
        assertEquals("nothing new past notified", 1, s.sink.shown.size)
        val m = setup()
        m.room(room(Ids.DM, dm = true, head = 2, unread = 2), msg(1, room = 4), msg(2, room = 4))
        m.store.tx { setRoomFields(ws, Ids.DM, mapOf("muted" to true)) }
        m.run()
        assertEquals(2L, m.row(Ids.DM).notified)
        m.store.tx { setRoomFields(ws, Ids.DM, mapOf("muted" to false)) }
        m.run()
        assertTrue("unmuting brings nothing back", m.sink.shown.isEmpty())
        m.store.tx { replaceBlocks(ws, listOf(Block(Ids.OLGA, 1))) }
        m.room(room(head = 1, unread = 1, mentions = 1), msg(1, mentions = listOf(Mention(Ids.ME, 0, 3))))
        m.run()
        assertTrue(m.sink.shown.isEmpty())
        assertEquals("nothing to show: notified anyway", 1L, m.row().notified)
    }
    @Test fun `the rule itself`() {
        fun row(kind: String, head: Long, notified: Long, unread: Int, mentions: Int, read: Long = 0, readLocal: Long = read) = RoomRow(ws, Ids.GENERAL, kind, null,
            if (kind == "dm") "dm" else "workspace", false, null, null, null, Ids.grant(1), "member", 2, head, 1, null, read, readLocal, read, unread, mentions, null, null, notified, false)
        for ((label, r, due) in listOf(Triple("dm", row("dm", 5, 4, 1, 0), true), Triple("nothing past notified", row("dm", 5, 5, 1, 0), false),
            Triple("a DM needs unread", row("dm", 5, 0, 0, 0), false), Triple("channel mention", row("channel", 5, 0, 0, 1), true),
            Triple("a channel's unread may hold a reply", row("channel", 5, 0, 3, 0), true), Triple("a channel needs something unread", row("channel", 5, 0, 0, 0), false),
        )) assertEquals(label, due, ChatAlertRules.due(r))
        assertEquals(listOf(true, false, false), listOf(row("channel", 5, 0, 3, 0), row("channel", 5, 0, 3, 1), row("dm", 5, 0, 3, 0)).map { ChatAlertRules.repliesOnly(it) })
        assertTrue("looked at past the read position", ChatAlertRules.looked(row("channel", 5, 4, 3, 0, read = 3)))
        assertFalse("read since the last look", ChatAlertRules.looked(row("channel", 5, 4, 3, 0, read = 4)))
        fun q(root: String?, rootActor: String?, mentions: List<Mention> = emptyList(), dm: Boolean = false) =
            ChatAlertRules.qualifies(Ids.OLGA, "text", mentions, false, dm, Ids.ME, emptySet(), root, rootActor)
        assertEquals(listOf(true, false, false, true, true, false), listOf(q("e_1", Ids.ME), q("e_1", Ids.SAM), q("e_1", null), q("e_1", null, listOf(Mention(Ids.ME, 0, 2))),
            q("e_1", null, dm = true), q(null, Ids.ME)))
        assertEquals(listOf(true, true, true, false), listOf(Triple(false, false, false), Triple(true, true, false), Triple(true, false, true), Triple(true, false, false))
            .map { (notify, muted, onScreen) -> ChatAlertRules.silenced(notifyChat = notify, muted = muted, onScreen = onScreen) })
        assertEquals(listOf(true, true, false), listOf(row("dm", 5, 4, 1, 0, read = 0, readLocal = 4), row("dm", 5, 4, 1, 0, read = 5, readLocal = 0),
            row("dm", 5, 4, 1, 0, read = 3)).map { ChatAlertRules.readTo(it) })
    }
    @Test fun `a reply to my message alerts as Name replied, one page per stretch of unread messages`() = runTest {
        val s = setup()
        val mine = Ids.event(1)
        s.room(room(head = 1, read = 1), msg(1, actor = Ids.ME, text = "Who has the keys?"))
        s.run()
        assertTrue(s.sink.shown.isEmpty())
        s.room(room(head = 2, read = 1, unread = 1), msg(2, text = "I do", root = mine))
        s.run()
        val alert = s.sink.shown.single()
        assertEquals(listOf("Olga replied: I do", true, 2L), listOf(alert.body, alert.lines.single().reply, alert.seq))
        assertTrue("the cache holds the reply: no page", s.fetched.isEmpty())
        s.pages = mapOf(Ids.GENERAL to EventPage(listOf(msg(3, text = "Top drawer", root = mine)), head = 3, floor = 1))
        s.room(room(head = 3, read = 1, unread = 2))
        s.run()
        assertEquals("looked at since I last read it: no page, no alert", 1 to 0, s.sink.shown.size to s.fetched.size)
        assertEquals(3L, s.row().notified)
        s.room(room(head = 3, read = 3))
        s.pages = mapOf(Ids.GENERAL to EventPage(listOf(msg(4, actor = Ids.SAM, text = "Or ask Sam", root = mine)), head = 4, floor = 1))
        s.room(room(head = 4, read = 3, unread = 1))
        s.run()
        assertEquals("read on another device: the next reply loads one page", listOf(Ids.GENERAL), s.fetched.toList())
        assertEquals("Sam replied: Or ask Sam" to 4L, s.sink.shown.last().let { it.body to it.seq })
    }
}
