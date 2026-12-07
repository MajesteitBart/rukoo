package nl.bvdm.rukoo.workspaces

import androidx.sqlite.*
import java.io.File
import java.util.concurrent.atomic.AtomicReference
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

data class DbChange(val ws: String?, val rooms: Set<String> = emptySet()) {
    fun affects(ws: String): Boolean = this.ws == null || this.ws == ws
    fun affects(ws: String, room: String): Boolean = this.ws == null || (this.ws == ws && (rooms.isEmpty() || room in rooms))
}
// A marker set: the whole workspace changed.
private val WHOLE: MutableSet<String> = java.util.Collections.unmodifiableSet(LinkedHashSet<String>())
class Sql internal constructor(private val conn: SQLiteConnection) {
    private val touched = LinkedHashMap<String, MutableSet<String>>()
    fun exec(sql: String, vararg args: Any?): Int {
        conn.prepare(sql).use { st -> bind(st, args); while (st.step()) Unit }
        return conn.prepare("SELECT changes()").use { st -> st.step(); st.getLong(0).toInt() }
    }
    fun <T> query(sql: String, vararg args: Any?, row: (Row) -> T): List<T> = conn.prepare(sql).use { st ->
        bind(st, args); val r = Row(st)
        ArrayList<T>().also { out -> while (st.step()) out.add(row(r)) }
    }
    fun <T> one(sql: String, vararg args: Any?, row: (Row) -> T): T? = conn.prepare(sql).use { st -> bind(st, args); if (st.step()) row(Row(st)) else null }
    fun long(sql: String, vararg args: Any?): Long = one(sql, *args) { it.long(0) } ?: 0
    fun touch(ws: String, vararg rooms: String) {
        val set = touched.getOrPut(ws) { LinkedHashSet() }
        if (rooms.isEmpty()) touched[ws] = WHOLE else if (set !== WHOLE) set.addAll(rooms)
    }
    internal fun drained(): List<DbChange> =
        touched.map { (ws, rooms) -> DbChange(ws, if (rooms === WHOLE) emptySet() else rooms.toSet()) }.also { touched.clear() }
    private fun bind(st: SQLiteStatement, args: Array<out Any?>) = args.forEachIndexed { i, value ->
        val at = i + 1
        when (value) {
            null -> st.bindNull(at)
            is String -> st.bindText(at, value)
            is Long -> st.bindLong(at, value)
            is Int -> st.bindLong(at, value.toLong())
            is Boolean -> st.bindLong(at, if (value) 1 else 0)
            is Double -> st.bindDouble(at, value)
            else -> throw IllegalArgumentException("can't bind ${value::class.simpleName}")
        }
    }
}
class Row internal constructor(private val st: SQLiteStatement) {
    fun text(i: Int): String = st.getText(i)
    fun textOrNull(i: Int): String? = if (st.isNull(i)) null else st.getText(i)
    fun long(i: Int): Long = st.getLong(i)
    fun longOrNull(i: Int): Long? = if (st.isNull(i)) null else st.getLong(i)
    fun int(i: Int): Int = st.getLong(i).toInt()
    fun bool(i: Int): Boolean = st.getLong(i) != 0L
}
/** The team chat cache `filesDir/chat/chat.db`, one connection; [changes] hears what a transaction touched only after its COMMIT. */
class ChatDb private constructor(val file: File, private var conn: SQLiteConnection?, private val io: CoroutineDispatcher,
    val lostUnsent: Int) {
    private val mutex = Mutex()
    // Unbounded: a collector that falls behind in a burst still hears every room; a dropped touch would keep a removed message showing.
    private val _changes = MutableSharedFlow<DbChange>(extraBufferCapacity = Channel.UNLIMITED)
    val changes: SharedFlow<DbChange> = _changes.asSharedFlow()
    /** A cancellation after COMMIT returns the committed result, even if it is null. */
    suspend fun <T> transaction(block: Sql.() -> T): T {
        val committed = AtomicReference<Result<T>?>(null)
        return try {
            access("BEGIN IMMEDIATE", block) { result, sql -> committed.set(Result.success(result)); sql.drained().forEach(_changes::tryEmit) }
        } catch (e: CancellationException) { (committed.get() ?: throw e).getOrThrow() }
    }
    suspend fun <T> read(block: Sql.() -> T): T = access("BEGIN", block) { _, _ -> }
    private suspend fun <T> access(begin: String, block: Sql.() -> T, committed: (T, Sql) -> Unit): T = withContext(io) {
        mutex.withLock {
            val c = conn ?: throw WorkspaceError("signed_out", message = "The chat cache is closed."); val sql = Sql(c)
            c.inTransaction(begin, ::translate) { sql.block() }.also { committed(it, sql) }
        }
    }
    suspend fun quickCheck(): Boolean = withContext(io) { mutex.withLock { conn?.let { c -> runCatching { quickCheck(c) }.getOrDefault(false) } ?: false } }
    suspend fun checkpoint() { withContext(io) { mutex.withLock { conn?.let { c -> runCatching { run(c, "PRAGMA wal_checkpoint(TRUNCATE)") } } } } }
    suspend fun close() = withContext(io) { mutex.withLock { closeLocked() } }
    suspend fun wipe() { withContext(io) { mutex.withLock { closeLocked(); deleteFiles(file) }; _changes.tryEmit(DbChange(null)) } }
    private fun closeLocked() {
        val c = conn ?: return; conn = null
        runCatching { c.close() }
    }
    companion object {
        const val SCHEMA_VERSION = 3
        internal const val ROSTER_EVENTS = "kind IN ('member.joined', 'member.left')"
        internal const val ROSTER_INDEX = "CREATE INDEX event_roster ON event (ws, room, seq) WHERE $ROSTER_EVENTS"
        const val FILE_NAME = "chat.db"
        fun fileIn(filesDir: File): File = File(File(filesDir, "chat"), FILE_NAME)
        suspend fun open(file: File, driver: SQLiteDriver, io: CoroutineDispatcher = Dispatchers.IO): ChatDb {
            val made = AtomicReference<ChatDb?>(null)
            try { return withContext(io) { openOn(file, driver, io).also { made.set(it) } } } catch (e: Throwable) {
                made.getAndSet(null)?.let { db -> runCatching { db.closeLocked() } }; throw e
            }
        }
        private fun openOn(file: File, driver: SQLiteDriver, io: CoroutineDispatcher): ChatDb {
            file.parentFile?.mkdirs(); val lost = if (file.exists()) inspect(file, driver)?.also { deleteFiles(file) } else null
            val conn = try {
                driver.open(file.path).also { c ->
                    try {
                        for (pragma in PRAGMAS) run(c, pragma)
                        if (!hasTable(c, "meta")) install(c, SCHEMA) else migrate(c)
                    } catch (e: Throwable) { runCatching { c.close() }; throw e }
                }
            } catch (e: Throwable) {
                if (e is CancellationException || e is WorkspaceError) throw e
                throw WorkspaceError("not_saved", message = "The chat cache can't be opened.", cause = e)
            }
            return ChatDb(file, conn, io, lost ?: 0)
        }
        fun deleteFiles(file: File) { for (suffix in listOf("", "-wal", "-shm", "-journal")) File(file.path + suffix).delete() }
        /** Whether an existing file can be kept: null when it can, else the unsent messages it held (0 when they can't be counted). */
        internal fun inspect(file: File, driver: SQLiteDriver): Int? {
            val c = try { driver.open(file.path) } catch (e: Throwable) { return if (isBusy(e) || isTransient(e)) null else 0 }
            fun passes(e: Throwable, started: Long) = isBusy(e) || isTransient(e) || waitedOut(started)
            try {
                runCatching { run(c, "PRAGMA busy_timeout = $INSPECT_BUSY_MS") }; var started = System.nanoTime()
                val sound = try { quickCheck(c) } catch (e: Throwable) { if (passes(e, started)) return null; false }
                started = System.nanoTime()
                val schema = try { schemaOf(c) } catch (e: Throwable) { if (passes(e, started)) return null; null }
                // An older version migrates when it opens; only a newer one, or none, is replaced. An empty file becomes a fresh cache.
                val keep = sound && schema != null && schema in 1..SCHEMA_VERSION
                val empty = sound && runCatching { Sql(c).long("SELECT COUNT(*) FROM sqlite_master") == 0L }.getOrDefault(false)
                if (keep || empty) return null
                return runCatching { Sql(c).long("SELECT COUNT(*) FROM outbox").toInt() }.getOrDefault(0)
            } finally { runCatching { c.close() } }
        }
        private const val INSPECT_BUSY_MS = 2000
        private fun waitedOut(startedNs: Long): Boolean = System.nanoTime() - startedNs >= INSPECT_BUSY_MS * 900_000L
        private fun Throwable.matchesCause(test: (String, String) -> Boolean) =
            generateSequence(this) { it.cause }.take(8).any { test(it.javaClass.simpleName, it.message.orEmpty()) }
        // SQLITE_BUSY (5) or SQLITE_LOCKED (6) in either driver's words: "Error code: 5" (bundled) or "(code 5 SQLITE_BUSY)" (platform).
        internal fun isBusy(e: Throwable) = e.matchesCause { name, message ->
            name.contains("Locked") || name.contains("Busy") || BUSY_TEXT.any { message.contains(it, ignoreCase = true) } ||
                BUSY_CODE.containsMatchIn(message)
        }
        private val BUSY_TEXT = listOf("SQLITE_BUSY", "SQLITE_LOCKED", "database is locked", "database table is locked")
        private val BUSY_CODE = Regex("""(?i)\b(?:error )?code:? ?(5|6|261|262|517)\b""")
        // A failure that may pass and says nothing about the file: PERM, NOMEM, READONLY, IOERR (and extended), FULL, CANTOPEN, PROTOCOL.
        internal fun isTransient(e: Throwable) = e.matchesCause { name, message ->
            val code = CODE.find(message)?.groupValues?.get(1)?.toIntOrNull()
            TRANSIENT_CLASSES.any(name::contains) || TRANSIENT_TEXT.any { message.contains(it, ignoreCase = true) } ||
                (code != null && (code and 0xFF) in TRANSIENT_CODES)
        }
        private val TRANSIENT_CLASSES = listOf("DiskIO", "Full", "CantOpen", "OutOfMemory", "ReadOnly", "AccessPerm")
        private val TRANSIENT_TEXT = listOf("SQLITE_IOERR", "SQLITE_FULL", "SQLITE_CANTOPEN", "SQLITE_NOMEM", "SQLITE_READONLY", "SQLITE_PERM",
            "disk I/O error", "database or disk is full", "unable to open database file", "out of memory")
        private val TRANSIENT_CODES = setOf(3, 7, 8, 10, 13, 14, 15)
        private val CODE = Regex("""(?i)\bcode:? ?(\d+)\b""")
        private fun migrate(c: SQLiteConnection) {
            val from = schemaOf(c) ?: return
            if (from < SCHEMA_VERSION) install(c, (from + 1..SCHEMA_VERSION).flatMap(MIGRATIONS::getValue))
        }
        private inline fun <T> SQLiteConnection.inTransaction(begin: String, onFailure: (Throwable) -> Throwable = { it }, block: () -> T): T {
            run(this, begin)
            try { return block().also { run(this, "COMMIT") } } catch (e: Throwable) { runCatching { run(this, "ROLLBACK") }; throw onFailure(e) }
        }
        private fun install(c: SQLiteConnection, statements: List<String>) = c.inTransaction("BEGIN IMMEDIATE") {
            statements.forEach { run(c, it) }; run(c, "INSERT OR REPLACE INTO meta (key, value) VALUES ('schema', '$SCHEMA_VERSION')")
        }
        private fun quickCheck(c: SQLiteConnection): Boolean = c.prepare("PRAGMA quick_check").use { st -> st.step() && st.getText(0) == "ok" }
        private fun hasTable(c: SQLiteConnection, name: String) =
            Sql(c).one("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?", name) { true } == true
        private fun schemaOf(c: SQLiteConnection) =
            if (hasTable(c, "meta")) Sql(c).one("SELECT value FROM meta WHERE key = 'schema'") { it.text(0).toIntOrNull() } else null
        private fun run(c: SQLiteConnection, sql: String) { c.prepare(sql).use { st -> st.step() } }
        private fun translate(e: Throwable): Throwable = when (e) {
            is CancellationException, is WorkspaceError, is Error -> e
            is IllegalArgumentException, is IllegalStateException, is NoSuchElementException, is kotlinx.serialization.SerializationException -> e
            // Anything else came from SQLite: a write it couldn't make.
            else -> WorkspaceError("not_saved", message = "Rukoo couldn't save this on the phone.", cause = e)
        }
        internal val PRAGMAS = listOf("PRAGMA journal_mode = WAL", "PRAGMA synchronous = NORMAL", "PRAGMA foreign_keys = ON",
            "PRAGMA secure_delete = ON", "PRAGMA busy_timeout = 2000")
        internal val MIGRATIONS: Map<Int, List<String>> = mapOf(2 to listOf("ALTER TABLE member ADD COLUMN agent TEXT",
            "ALTER TABLE room ADD COLUMN agents INTEGER NOT NULL DEFAULT 0", "UPDATE ws SET membersStale = 1"), 3 to listOf(ROSTER_INDEX))
        /** Contract §3.5 as of [SCHEMA_VERSION]: desktop's store.js version 1 with Android's own versions 2 and 3 ([MIGRATIONS]). */
        internal val SCHEMA by lazy {
            val ddl = requireNotNull(ChatDb::class.java.getResourceAsStream("/rukoo/chat-schema.sql")).bufferedReader(Charsets.UTF_8).use { it.readText() }
            ddl.split(';').map(String::trim).filter(String::isNotEmpty) + ROSTER_INDEX
        }
    }
}