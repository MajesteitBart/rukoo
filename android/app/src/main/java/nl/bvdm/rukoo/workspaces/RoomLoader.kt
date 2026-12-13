package nl.bvdm.rukoo.workspaces

import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

data class ActiveQuery(val room: String, val after: Long?)
data class RoomLoad(val readAtOpen: Long = 0, val loading: Boolean = false, val complete: Boolean = true, val olderDone: Boolean = false,
    val error: String? = null, val resets: Long = 0)
data class ThreadKey(val room: String, val root: String)
data class ThreadLoad(val loading: Boolean = false, val complete: Boolean = true, val expired: Boolean = false, val error: String? = null)
class RoomLoader internal constructor(private val sync: WorkspaceSync) {
    private val ws get() = sync.ws
    private val store get() = sync.store; private val timing get() = sync.timing
    private val mutex = Mutex()
    @Volatile var openRoom: String? = null
        private set
    private val _rooms = MutableStateFlow<Map<String, RoomLoad>>(emptyMap()); val rooms: StateFlow<Map<String, RoomLoad>> = _rooms.asStateFlow()
    private val _threads = MutableStateFlow<Map<ThreadKey, ThreadLoad>>(emptyMap())
    val threads: StateFlow<Map<ThreadKey, ThreadLoad>> = _threads.asStateFlow()
    private val allResets = AtomicLong(); private val roomResets = ConcurrentHashMap<String, Long>()
    fun resets(room: String): Long = allResets.get() + (roomResets[room] ?: 0L)
    fun hasOlder(row: RoomRow): Boolean = row.lo != null && row.lo > row.floor && _rooms.value[row.id]?.olderDone != true
    suspend fun activeQuery(): ActiveQuery? {
        val room = openRoom ?: return null
        return store.read { getRoom(ws, room) }?.let { ActiveQuery(room, it.hi) }
    }
    suspend fun open(room: String, at: Long? = null) {
        val row = store.read { getRoom(ws, room) } ?: return
        val previous = openRoom; val again = previous == room
        openRoom = room
        _rooms.update { rooms ->
            val current = rooms[room]?.takeIf { again } ?: RoomLoad(readAtOpen = row.readLocal, resets = resets(room))
            rooms + (room to current.copy(loading = true, error = null))
        }
        try {
            if (previous != null && !again) close(previous) // The UI may switch rooms without closing the last one.
            if (!sync.usable()) return
            mutex.withLock { catchUp(room); if (at != null) reach(room, at) }
        } catch (e: WorkspaceError) {
            failed(room, e)
        } finally { updateRoom(room, create = false) { it.copy(loading = false) } }
    }
    suspend fun close(room: String) {
        if (openRoom == room) openRoom = null
        _rooms.update { it - room }; _threads.update { m -> m.filterKeys { it.room != room } }
        // A closed cache or a full disk: the next close or append cuts it.
        mutex.withLock { try { store.tx { trimRoom(ws, room, timing.roomCacheMax) } } catch (e: WorkspaceError) {} }
    }
    internal suspend fun trimIdle(): Boolean {
        val cut = try {
            mutex.withLock {
                store.tx { openRoom.let { open -> listRooms(ws).filter { it.id != open && trimRoom(ws, it.id, timing.roomCacheMax) > 0 }.map { it.id } } }
            }
        } catch (e: WorkspaceError) { return false }
        if (cut.isNotEmpty()) _rooms.update { m -> m.mapValues { (id, load) -> if (id in cut) load.copy(olderDone = false) else load } }
        return true
    }
    suspend fun older(room: String) {
        sync.requireUsable(); setLoading(room, true)
        try {
            mutex.withLock {
                val row = store.read { getRoom(ws, room) } ?: throw WorkspaceError("not_found", scope = "conversation")
                if (row.lo == null) { catchUp(room); return }
                if (row.lo <= row.floor) { olderDone(room); return }
                val page = backward(room, row, timing.eventsNewest) ?: return
                val first = page.events.firstOrNull()?.seq
                if (first == null || first <= maxOf(row.floor, page.floor) || !page.more) olderDone(room)
            }
        } catch (e: WorkspaceError) {
            failed(room, e); throw e
        } finally { setLoading(room, false) }
    }
    /** Makes sure a thread's root is in the cache, paging back from `lo` at most `BACKFILL_PAGES`; a failure stays in its state. */
    suspend fun ensureThread(room: String, root: String) { try { backfillThread(room, root) } catch (e: WorkspaceError) {} }
    suspend fun loadThread(room: String, root: String) { sync.requireUsable(); backfillThread(room, root) }
    private suspend fun backfillThread(room: String, root: String) {
        val key = ThreadKey(room, root)
        _threads.update { m -> m + (key to (m[key] ?: ThreadLoad()).copy(loading = true, error = null)) }
        var state = ThreadLoad()
        try {
            if (!sync.usable()) { state = ThreadLoad(complete = hasRoot(room, root)); return }
            mutex.withLock {
                if (hasRoot(room, root)) return
                var row = store.read { getRoom(ws, room) } ?: throw WorkspaceError("not_found", scope = "conversation")
                if (row.lo == null) catchUp(room)
                var pages = 0
                while (!hasRoot(room, root)) {
                    row = store.read { getRoom(ws, room) } ?: return
                    val lo = row.lo
                    if (lo == null || lo <= row.floor) { state = ThreadLoad(expired = true); return }
                    if (pages >= timing.backfillPages) { state = ThreadLoad(complete = false); return }
                    // A page dropped because the cache moved on left the root unreached: the thread stays incomplete, so Load
                    // earlier or the next opening tries again.
                    val page = backward(room, row, timing.eventsPage) ?: run { state = ThreadLoad(complete = false); return }
                    pages += 1
                    if (page.events.isEmpty()) { state = ThreadLoad(expired = true); return }
                }
            }
        } catch (e: WorkspaceError) {
            state = ThreadLoad(complete = hasRoot(room, root), error = if (e.internal) "server" else e.code)
            throw e
        } finally { _threads.update { m -> m + (key to state.copy(loading = false)) } }
    }
    private suspend fun hasRoot(room: String, root: String): Boolean = store.read { roomOfEvent(ws, root) == room }
    internal suspend fun afterRun() {
        val room = openRoom ?: return; if (!sync.usable()) return
        try { mutex.withLock { catchUp(room) } } catch (e: WorkspaceError) { failed(room, e) }
    }
    internal fun onReset() {
        allResets.incrementAndGet()
        _rooms.update { m -> m.mapValues { (id, load) -> load.copy(complete = true, olderDone = false, resets = resets(id)) } }
        _threads.value = emptyMap()
    }
    internal suspend fun onRebased() {
        allResets.incrementAndGet()
        val rows = store.read { listRooms(ws) }.associateBy { it.id }
        _rooms.update { m -> m.mapValues { (id, load) ->
            rows[id]?.let { load.copy(readAtOpen = it.readLocal, resets = resets(id)) } ?: load.copy(resets = resets(id))
        } }
    }
    internal suspend fun onCacheDropped(rooms: Collection<String>) {
        val ids = rooms.toSet()
        for (id in ids) roomResets.merge(id, 1L, Long::plus)
        val rows = store.read { ids.mapNotNull { getRoom(ws, it) } }.associateBy { it.id }
        _rooms.update { m -> m.mapValues { (id, load) ->
            rows[id]?.let { load.copy(readAtOpen = it.readLocal, complete = true, olderDone = false, resets = resets(id)) } ?: load
        } }
        _threads.update { m -> m.filterKeys { it.room !in ids } }
    }
    internal fun onEvicted(rooms: Collection<String>) {
        if (openRoom in rooms) openRoom = null
        _rooms.update { it - rooms.toSet() }
        _threads.update { m -> m.filterKeys { it.room !in rooms } }
    }
    internal fun onGone() {
        openRoom = null
        _rooms.value = emptyMap(); _threads.value = emptyMap()
    }
    // Brings the range up to head: the newest page when there is no cache or it is further behind than FORWARD_GAP_MAX, else
    // forward pages. CATCH_UP_PAGES is FORWARD_GAP_MAX / EVENTS_PAGE and a few for what arrives meanwhile; the next run goes on.
    private suspend fun catchUp(room: String) {
        repeat(CATCH_UP_PAGES) {
            val row = store.read { getRoom(ws, room) } ?: return
            val hi = row.hi
            when {
                hi == null || row.lo == null -> if (row.head < 1 || (page(room, row, HistoryMode.NEWEST) ?: return).events.isEmpty()) return
                hi >= row.head -> return
                row.head - hi > timing.forwardGapMax -> if ((page(room, row, HistoryMode.NEWEST) ?: return).events.isEmpty()) return
                else -> if ((page(room, row, HistoryMode.FORWARD) ?: return).events.none { it.seq > hi }) return
            }
        }
    }
    private suspend fun reach(room: String, at: Long) {
        var pages = 0; var complete = true
        while (true) {
            val row = store.read { getRoom(ws, room) } ?: break
            val lo = row.lo ?: break
            if (lo <= at || lo <= row.floor) break
            if (pages >= timing.backfillPages) { complete = false; break }
            val page = backward(room, row, timing.eventsPage)
            if (page == null) { complete = false; break }
            pages += 1
            if (page.events.isEmpty()) { olderDone(room); break }
        }
        updateRoom(room, create = false) { it.copy(complete = complete) }
    }
    private suspend fun backward(room: String, row: RoomRow, limit: Int): EventPage? = page(room, row, HistoryMode.BACKWARD, limit)
    // One events page and its transaction. Null when the page was discarded: another grant, a range that moved, or a cache
    // revision other than the one recorded before the request (the page would put back what a reset or restore dropped).
    private suspend fun page(room: String, row: RoomRow, mode: HistoryMode, limit: Int = 0): EventPage? {
        val revision = store.revision(ws)
        val page = try {
            sync.call {
                when (mode) {
                    HistoryMode.NEWEST -> events(ws, room, before = row.head + 1, limit = timing.eventsNewest)
                    HistoryMode.FORWARD -> events(ws, room, after = row.hi, limit = timing.eventsPage)
                    HistoryMode.BACKWARD -> events(ws, room, before = row.lo, limit = limit)
                }
            }
        } catch (e: WorkspaceError) {
            // A refusal from before a reset or restore says nothing of the room now; those that hold whatever the cache is go on.
            if (store.revision(ws) != revision && !sync.holds(e)) return null
            if (e.code == "not_found" && e.scope == "conversation") sync.request() // The feed's eviction deletes the room.
            throw e
        }
        FeedApplier.check(page)
        val max = if (room == openRoom) Int.MAX_VALUE else timing.roomCacheMax
        val result = sync.applier.applyHistory(ws, room, row.grantId, page, mode, max, revision) ?: return null
        sync.guard()
        // A floor the page raised took messages, some perhaps in an alert: those go, also when the page didn't join the range.
        if (result.removed.isNotEmpty()) sync.hook { sync.events.page(ws, PageResult(removed = mapOf(room to result.removed))) }
        return if (result.merged) page else null
    }
    private fun updateRoom(room: String, create: Boolean = true, change: (RoomLoad) -> RoomLoad) = _rooms.update { rooms ->
        val old = rooms[room] ?: if (create) RoomLoad() else return@update rooms
        rooms + (room to change(old))
    }
    private fun olderDone(room: String) = updateRoom(room) { it.copy(olderDone = true) }
    private fun setLoading(room: String, loading: Boolean) = updateRoom(room) { it.copy(loading = loading) }
    private fun failed(room: String, error: WorkspaceError) {
        if (error.code != "signed_out") updateRoom(room) { it.copy(error = if (error.internal) "server" else error.code) }
    }
    private companion object { const val CATCH_UP_PAGES = 10 }
}
class ReadFlusher internal constructor(private val sync: WorkspaceSync) {
    private val ws get() = sync.ws; private val store get() = sync.store
    private val lock = Any(); private val lastPost = HashMap<String, Long>()
    private val timers = HashMap<String, Job>(); private val inFlight = HashSet<String>()
    private var stopped = false
    /** [mark] without waiting, for the UI's reports; one not on disk is covered by the next report. */
    fun markRead(room: String, seq: Long) { sync.scope.launch { try { mark(room, seq) } catch (e: WorkspaceError) {} } }
    suspend fun mark(room: String, seq: Long): Boolean {
        val raised = store.tx {
            val r = getRoom(ws, room) ?: return@tx null
            val s = minOf(seq, r.head)
            if (s <= r.readLocal) return@tx null
            setRoomFields(ws, room, mapOf("readLocal" to s)); recount(ws, room)
            s
        } ?: return false
        sync.hook { sync.events.read(ws, room, raised) }; schedule(room)
        return true
    }
    suspend fun markAll(room: String): Boolean = mark(room, Long.MAX_VALUE)
    internal suspend fun flushDue() {
        val rooms = store.read {
            if (getWs(ws)?.state != FeedApplier.STATE_OK) emptyList() else listRooms(ws).filter { it.readLocal > it.readSent }.map { it.id }
        }
        for (room in rooms) try { flush(room) } catch (e: WorkspaceError) {
            if (e.code == "signed_out" || (e.code == "not_found" && e.scope == "workspace")) throw e
        }
    }
    internal fun stop() = synchronized(lock) {
        stopped = true
        for (t in timers.values) t.cancel()
        timers.clear()
    }
    private fun schedule(room: String) {
        synchronized(lock) {
            if (stopped || room in inFlight || timers[room]?.isActive == true) return
            val wait = (lastPost[room]?.plus(sync.timing.readFlushMs) ?: 0L) - sync.clock.now()
            timers[room] = sync.scope.launch {
                if (wait > 0) delay(wait)
                synchronized(lock) { timers.remove(room) }
                try { flush(room) } catch (e: WorkspaceError) {} // The end of the next run tries again.
            }
        }
    }
    private suspend fun flush(room: String): Boolean {
        val revision = store.revision(ws) // Before the row: the position this reports belongs to this revision of the cache.
        val row = store.read { if (getWs(ws)?.state == FeedApplier.STATE_OK) getRoom(ws, room) else null } ?: return false
        if (row.readLocal <= row.readSent) return false
        synchronized(lock) {
            if (stopped || room in inFlight) return false
            val last = lastPost[room]
            if (last != null && sync.clock.now() - last < sync.timing.readFlushMs) { schedule(room); return false }
            inFlight += room; lastPost[room] = sync.clock.now()
        }
        try {
            val ack = sync.call { read(ws, room, row.readLocal) }
            store.tx {
                if (revision(ws) != revision) return@tx // An answer from before a restore names an old generation's position.
                val r = getRoom(ws, room) ?: return@tx
                setRoomFields(ws, room, mapOf("readSent" to maxOf(r.readSent, ack.read), "read" to maxOf(r.read, ack.read)))
                recount(ws, room)
            }
        } finally { synchronized(lock) { inFlight -= room } }
        val after = store.read { getRoom(ws, room) }
        if (after != null && after.readLocal > after.readSent) schedule(room)
        return true
    }
}
