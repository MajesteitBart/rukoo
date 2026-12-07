package nl.bvdm.rukoo.workspaces

import androidx.sqlite.*
import kotlinx.coroutines.*
import kotlinx.coroutines.test.runTest
import nl.bvdm.rukoo.expectFailure
import org.junit.*
import org.junit.Assert.*

/** The chat cache: schema 3, migration from version 1, and a file that is busy, failing, newer or corrupt. */
class ChatDbTest {
    private val t = ChatKit.Db()
    @After fun close() = t.close()
    private val tables = "block channel draft event member meta notice outbox pass_room room tombstone ws".split(' ')
    private fun Sql.names(query: String) = query(query) { it.text(0) }
    private fun Sql.schema() = one("SELECT value FROM meta WHERE key = 'schema'") { it.text(0) }
    private fun Sql.indexes() = query("SELECT name, sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL") { it.text(0) to it.text(1) }.toMap()
    private fun Sql.layout() = tables.associateWith { query("PRAGMA table_info($it)") { c -> listOf(c.text(1), c.text(2), c.long(3), c.textOrNull(4), c.long(5)) } } to indexes()
    private inline fun <T> onDisk(db: ChatKit.Db = t, block: Sql.() -> T) = db.driver.open(db.file.path).use { Sql(it).block() }
    private fun seedV1(db: ChatKit.Db = t, extra: String? = null) {
        val ddl = requireNotNull(javaClass.getResource("/workspace/chat-v1.sql")).readText().split(';')
        db.file.parentFile!!.mkdirs()
        onDisk(db) { (ChatDb.PRAGMAS + ddl + listOfNotNull(extra)).filter(String::isNotBlank).forEach { exec(it.trim()) } }
    }
    private suspend fun assertQueueIntact() {
        val db = t.open()
        assertEquals(listOf(0L, 1L, 1L), db.read { listOf(db.lostUnsent.toLong(), long("SELECT COUNT(*) FROM outbox"), long("SELECT COUNT(*) FROM draft")) })
        db.close()
    }
    @Test fun `a new cache has schema 3, its tables and pragmas, and a rollback publishes nothing`() = runTest {
        val db = t.open()
        db.read {
            assertEquals("3", schema())
            assertEquals(tables, names("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"))
            assertEquals(tables - "outbox", names("SELECT name FROM sqlite_master WHERE sql LIKE '%WITHOUT ROWID' ORDER BY name"))
            assertEquals(setOf("event_id", "event_root", "event_roster", "outbox_room"), indexes().keys)
            assertEquals("wal", one("PRAGMA journal_mode") { it.text(0) })
            for ((pragma, expected) in mapOf("foreign_keys" to 1L, "secure_delete" to 1L, "busy_timeout" to 2000L, "synchronous" to 1L)) assertEquals(pragma, expected, long("PRAGMA $pragma"))
        }
        val seen = mutableListOf<DbChange>()
        backgroundScope.launch(start = CoroutineStart.UNDISPATCHED) { db.changes.collect { seen += it } }
        expectFailure<IllegalStateException> {
            db.transaction {
                exec("INSERT INTO meta VALUES ('a','1')")
                touch("w_1")
                error("abort")
            }
        }
        assertNull(db.read { one("SELECT value FROM meta WHERE key='a'") { it.text(0) } })
        yield()
        assertTrue(seen.isEmpty())
    }
    @Test fun `a version 1 cache migrates keeping rooms, drafts and the outbox, and a refused migration rolls back`() = runTest {
        seedV1()
        val db = t.open()
        assertEquals(0, db.lostUnsent)
        db.read {
            assertEquals("3", schema())
            assertEquals(1L to 1L, long("SELECT membersStale FROM ws") to long("SELECT COUNT(*) FROM outbox"))
            assertEquals("half a thought", one("SELECT text FROM draft") { it.text(0) })
            assertEquals(1L, long("SELECT COUNT(*) FROM member WHERE agent IS NULL"))
        }
        WorkspaceStore(db).read {
            val room = getRoom("w_1", "c_1")!!
            assertEquals(listOf(0, 7L, 5L, true), listOf(room.agents, room.head, room.readLocal, room.muted))
            assertEquals(listOf(Member("u_1", "human", "Sam", "owner", "active", 1)), listMembers("w_1"))
            assertEquals(emptyMap<String, Long>() to 0L, rosters("w_1") to roster("w_1", "c_1"))
        }
        ChatKit.Db().use { fresh -> assertEquals("the same layout as a new cache", fresh.open().read { layout() }, db.read { layout() }) }
        ChatKit.Db().use { refused -> seedV1(refused, "ALTER TABLE room ADD COLUMN agents INTEGER NOT NULL DEFAULT 0")
            assertEquals("not_saved", expectFailure<WorkspaceError> { refused.open() }.code)
            onDisk(refused) {
                assertEquals("1" to 1L, schema() to long("SELECT COUNT(*) FROM outbox"))
                assertFalse("agent" in names("SELECT name FROM pragma_table_info('member')"))
            }
        }
    }
    @Test fun `a newer schema counts its lost messages, a locked file keeps its queue and a corrupt page is replaced`() = runTest {
        ChatKit.Db().use { newer -> seedV1(newer, "UPDATE meta SET value='4' WHERE key='schema'")
            val replaced = newer.open()
            assertEquals(1, replaced.lostUnsent)
            assertEquals("3" to 0L, replaced.read { schema() to long("SELECT COUNT(*) FROM ws") })
        }
        seedV1()
        t.open().close()
        onDisk {
            listOf("PRAGMA locking_mode=EXCLUSIVE", "BEGIN EXCLUSIVE", "UPDATE meta SET value=value").forEach { exec(it) }
            try {
                assertNull("busy isn't broken", ChatDb.inspect(t.file, t.driver))
                try { t.open().close() } catch (e: WorkspaceError) { assertEquals("not_saved", e.code) }
            } finally { exec("ROLLBACK") }
        }
        assertQueueIntact()
        val db = t.open()
        db.transaction { repeat(400) { exec("INSERT INTO meta VALUES (?,?)", "k$it", "x".repeat(200)) } }
        db.checkpoint()
        db.close()
        t.file.writeBytes(t.file.readBytes().also { assertTrue(it.size > 4096 * 4) }.apply { fill(0x5a, 4096 * 2, 4096 * 3) })
        t.open().let { assertEquals("a corrupt page is replaced", true to 0L, it.quickCheck() to it.read { long("SELECT COUNT(*) FROM ws") }) }
    }
}
