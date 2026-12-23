package nl.bvdm.rukoo.workspaces

import androidx.sqlite.SQLiteDriver
import java.io.File
import java.net.URI
import java.text.Collator
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ThreadLocalRandom
import java.util.concurrent.atomic.*
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.Channel as Queue
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import nl.bvdm.rukoo.account.*
import nl.bvdm.rukoo.core.*
import nl.bvdm.rukoo.core.Clock
import nl.bvdm.rukoo.settings.AppSettings
import nl.bvdm.rukoo.ui.ScreenState

// Team chat on the phone. Each session's work runs in its own scope (Live), so a late answer never touches the next session's cache.
// A workspace the listing leaves out is asked GET /, whose 404 removes it: absence alone never does.
class WorkspaceService internal constructor(private val account: ChatAccount, private val http: WorkspaceHttp, private val file: File,
    private val driver: SQLiteDriver, private val sockets: ChatSockets?, scope: CoroutineScope, private val settings: StateFlow<AppSettings>,
    private val screen: ScreenState, sink: ChatAlertSink, words: () -> ChatAlertWords, private val clock: Clock = Clock.System,
    val timing: ChatTiming = ChatTiming(), private val io: CoroutineDispatcher = Dispatchers.IO,
    private val random: () -> Double = { ThreadLocalRandom.current().nextDouble() },
    /** `GET /v1/info` by itself while signed out too (RUK-234), so Chat shows on a server that has team chat before anyone signs in. */
    private val autoInfo: Boolean = false,
) : Workspaces {
    private val scope = CoroutineScope(scope.coroutineContext + SupervisorJob(scope.coroutineContext[Job]))
    private val lifecycle = Mutex(); private val liveFlow = MutableStateFlow<Live?>(null)
    private val live: Live? get() = liveFlow.value
    @Volatile private var info: ServerInfo? = null; @Volatile private var configured = ""
    @Volatile private var signedIn = false; @Volatile private var available = false
    @Volatile private var storage = true
    private val lostUnsent = AtomicInteger() // unsent messages broken cache files took with them, until the UI takes the count (§3.4)
    @Volatile private var followed: String? = null
    private val join = PendingWorkspaceJoin(File(file.parentFile, "chat-join.json"), clock, accountTag = { account.borrowSession()?.tag },
        liveTag = { if (signedIn) live?.takeUnless { it.closed }?.session?.tag else null }, changed = ::stateChanged)
    private val discovery = ChatServerDiscovery(account, clock, timing, scope, autoInfo, { signedIn }, { info != null })
    @Volatile private var foreground = false
    private val workerWindows = AtomicInteger() // ChatSyncWorker's catch-ups under way: runs nobody waits for may start meanwhile
    private val stayWanted = MutableStateFlow(false) // ChatBackground's ask: Phone tools runs, with a network
    @Volatile private var window = false; @Volatile private var onScreenNow = OnScreen()
    @Volatile private var started = false; private val ready = CompletableDeferred<Unit>()
    private val syncVersion = MutableStateFlow(0) // up whenever a workspace's sync is made or dropped, so the flows find the current one
    private val stateTicks = Queue<Unit>(Queue.CONFLATED); private val _state = MutableStateFlow(ChatState(notifications = settings.value.notifyChat))
    override val state: StateFlow<ChatState> = _state.asStateFlow()
    // Whether ChatSyncWorker should be scheduled; null until the service followed the account once, as the first state says nothing.
    private val scheduled = MutableStateFlow<Boolean?>(null)
    private val alerts = ChatAlertEngine(sink, words, { settings.value.notifyChat }, ::isOnScreen, timing.notifyRooms)
    private data class OnScreen(val ws: String? = null, val room: String? = null, val thread: String? = null)
    // Closing is final: a nudge or recheck that took it from liveSockets before can still call it, but can't make it connect again.
    private class LiveSocket(val ws: String, val socket: ChatSocket, val watch: Job, val listener: WorkspaceSocket.Listener) {
        fun close() { socket.close(); watch.cancel() }
    }
    fun start(): WorkspaceService {
        if (started) return this
        started = true
        scope.launch {
            for (tick in stateTicks) recoverUnlessCancelled({ e -> AppLog.w(TAG, "Chat state failed", e) }) {
                val followedOnce = ready.isCompleted // read first: a state begun before the first follow ended may miss the account
                val s = computeState(); _state.value = s
                if (followedOnce) scheduled.value = s.signedIn && s.available && s.workspaces.isNotEmpty()
            }
        }
        scope.launch { account.status.collect { follow() } }; scope.launch { account.sessionEnded.collect { follow() } }
        scope.launch { settings.map { it.notifyChat }.distinctUntilChanged().collect { stateChanged() } }
        scope.launch {
            combine(stayWanted, settings.map { it.notifyChat }) { wanted, notify -> wanted && notify }.distinctUntilChanged().collectLatest { open ->
                val note = if (open) "Phone tools window open: team chat sockets may stay open in the background" else "Phone tools window closed"
                if (window != open) AppLog.i(TAG, note)
                window = open; updateSockets()
                if (!open) return@collectLatest
                // In the foreground ChatBackground's minute runs already catch up.
                while (true) { if (!foreground) catchUp(); delay(windowCatchUpDelay(timing, random())) }
            }
        }
        scope.launch { while (true) { delay(timing.listEvery); if (isLive() && automatic()) quietly { list() } } }
        // Every hour, unless something else asked within the last 54 minutes.
        scope.launch { while (true) { delay(timing.infoEvery); discovery.refreshIfStale(maxAge = timing.infoEvery * 9 / 10) } }
        return this
    }
    suspend fun close() {
        lifecycle.withLock {
            val l = liveFlow.value; liveFlow.value = null
            if (l != null) { l.shutdown(); try { l.store.close() } catch (e: Exception) {} } // closing the cache is best effort
        }
        scope.cancel()
    }
    private fun isLive(): Boolean = live.let { l -> l != null && !l.closed && signedIn && available }
    private fun liveNow(): Live? = live?.takeIf { isLive() }
    private fun automatic(): Boolean = foreground || workerWindows.get() > 0 || window
    private suspend fun rows(l: Live): List<WsRow> = quietly { l.store.read { listWs() } }.orEmpty()
    private suspend fun okRows(l: Live): List<WsRow> = rows(l).filter { it.state == FeedApplier.STATE_OK }
    // Only the signature of signed in, server and session tag changes the cache; availability starts or stops the network.
    private suspend fun follow() = lifecycle.withLock {
        val status = account.status.value; val session = account.borrowSession()
        val sig = if (session == null) "out\n${status.server}" else "in\n${session.server}\n${session.tag}"; info = status.info
        configured = status.server; val nowAvailable = status.info?.teamChat == true
        val changed = sig != followed; val availableChanged = nowAvailable != available
        followed = sig; signedIn = session != null
        available = nowAvailable
        if (changed) {
            endSession(signedOut = session == null)
            if (session == null) discard() else {
                openCache(session)
                // The sign-in fetched the info a moment ago itself, and the hourly tick asks again.
                discovery.stopRetries()
                discovery.refreshIfStale(maxAge = ChatTiming.MINUTE); startNetwork()
            }
        } else if (availableChanged && session != null) {
            if (nowAvailable && live == null) openCache(session)
            if (isLive()) startNetwork() else stopNetwork()
        }
        // Signed out too: whether the server has team chat decides whether Chat shows, and onboarding's way to it.
        if (session == null) discovery.refreshIfStale()
        if (!ready.isCompleted) ready.complete(Unit)
        stateChanged()
    }
    private suspend fun endSession(signedOut: Boolean) {
        val l = liveFlow.value; liveFlow.value = null
        if (l != null) { l.shutdown(); try { l.store.wipe() } catch (e: Exception) { AppLog.w(TAG, "The chat cache couldn't be deleted", e) } }
        if (l != null || signedOut) alerts.clear() // alerts posted before this process started go when the session is known to have ended
        syncVersion.update { it + 1 }
    }
    private suspend fun discard() {
        lostUnsent.set(0); storage = true
        withContext(io) { join.clear(); ChatDb.deleteFiles(file) }
    }
    // Another session's or server's file goes first; without team chat on the server an existing file is still checked, none made.
    private suspend fun openCache(session: BorrowedSession) {
        if (!available && !withContext(io) { file.exists() }) return
        val store = try {
            var store = WorkspaceStore(ChatDb.open(file, driver, io), clock::now)
            val (tag, server) = store.read { getMeta(META_SESSION) to getMeta(META_SERVER) }
            if ((tag != null && tag != session.tag) || (server != null && server != session.server)) {
                store.wipe(); alerts.clear()
                store = WorkspaceStore(ChatDb.open(file, driver, io), clock::now)
            }
            store.tx {
                if (getMeta(META_SESSION) == null) { setMeta(META_SESSION, session.tag); setMeta(META_SERVER, session.server) }
                // A workspace parked for a newer protocol tries again once per start: this may be the newer Rukoo.
                sql.exec("UPDATE ws SET state = 'ok' WHERE state = 'upgrade'")
            }
            store
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            AppLog.w(TAG, "The chat cache couldn't be opened", e); storage = false
            return
        }
        storage = true; lostUnsent.addAndGet(store.lostUnsent)
        withContext(io) { join.forSession(session.tag) }
        // Alerts an earlier process posted whose take-back it didn't live to run go before anything runs (§3.10).
        quietly { alerts.reconcile(store) }
        val l = Live(session, store); l.selected = quietly { store.read { getMeta(META_SELECTED)?.takeIf { getWs(it) != null } } }
        quietly { l.outbox.start() }; l.begin()
        liveFlow.value = l; l.screenEvents.trySend(OnScreen() to onScreenNow)
    }
    private fun linkServers() = InviteLink.sameServers(configured)
    private suspend fun startNetwork() {
        val l = liveNow() ?: return
        if (automatic()) l.scope.launch { quietly { list() } }
        for (row in okRows(l)) l.sync(row.id)?.request()
        updateSockets(l)
    }
    private suspend fun stopNetwork() {
        val l = live ?: return
        for (row in rows(l)) l.outbox.forget(row.id)
        l.stopSyncs()
    }
    private inner class Live(val session: BorrowedSession, val store: WorkspaceStore) {
        val tag: String get() = session.tag; val server: String get() = session.server
        private val job = SupervisorJob(this@WorkspaceService.scope.coroutineContext[Job])
        val scope = CoroutineScope(this@WorkspaceService.scope.coroutineContext + job)
        @Volatile var closed = false
        // Borrows only this session at call time: after another sign-in an old call fails with signed_out instead of reaching the server.
        val client = WorkspaceClient(http, { account.borrowSession()?.takeIf { it.tag == tag } }, { account.sessionRefused(it) })
        val syncs = ConcurrentHashMap<String, WorkspaceSync>()
        val ran: MutableSet<String> = ConcurrentHashMap.newKeySet() // the workspaces with a good run in this session
        val outbox = Outbox(store, client, scope, OutboxHooks(this), timing.outbox, clock::now, automatic = ::automatic)
        @Volatile var selected: String? = null
        val liveSockets = ConcurrentHashMap<String, LiveSocket>() // added under socketLock
        val pacing = ConcurrentHashMap<String, SocketPacing>() // each workspace's socket waits (backoff, Retry-After), for the session
        val socketLock = Mutex()
        var focus: String? = null // the workspace on screen in the foreground at the last reconciliation, under socketLock
        val listLock = Any(); @Volatile var listing: Deferred<List<WorkspaceRef>?>? = null
        @Volatile var listedAt: Long? = null; @Volatile var listError: String? = null
        val nudgedAt = ConcurrentHashMap<String, Long>()
        val wiping = AtomicBoolean(false) // a retry of the deletions SQLite refused is under way
        val screenEvents = Queue<Pair<OnScreen, OnScreen>>(Queue.UNLIMITED)
        fun begin() {
            scope.launch { store.changes.collect { stateChanged() } }
            scope.launch { for (change in screenEvents) applyScreen(this@Live, change.first, change.second) }
        }
        fun stopSyncs() {
            for (ws in liveSockets.keys.toList()) liveSockets.remove(ws)?.close()
            syncs.values.toList().also { syncs.clear() }.forEach { it.close() }; syncVersion.update { it + 1 }
        }
        fun shutdown() {
            closed = true; stopSyncs()
            outbox.close(); screenEvents.close()
            job.cancel()
        }
        suspend fun sync(ws: String): WorkspaceSync? {
            if (closed || !isLive()) return null
            syncs[ws]?.let { if (!it.closed) return it }
            val exists = try { store.read { getWs(ws) != null } } catch (e: WorkspaceError) { false }
            if (!exists || closed) return null
            return synchronized(syncs) {
                syncs[ws]?.takeIf { !it.closed } ?: WorkspaceSync(ws, store, client, scope, clock, Events(this), timing.sync, ::automatic).also { s ->
                    syncs[ws] = s
                    s.scope.launch { s.runner.state.collect { stateChanged() } }; syncVersion.update { it + 1 }
                }
            }
        }
    }
    private inner class Events(private val l: Live) : SyncEvents {
        override suspend fun page(ws: String, result: PageResult) = alerts.onPage(ws, result, l.store)
        override suspend fun ran(ws: String, outcome: RunOutcome) {
            l.ran += ws; l.outbox.synced(ws)
            alerts.afterRun(ws, l.store) { room -> newest(l, ws, room) }; l.outbox.kick(ws)
            stateChanged()
        }
        // The restore's transaction marked the old generation's unsent messages; one found outside a run needs a run for its pass.
        override suspend fun restored(ws: String) { l.outbox.kick(ws); l.syncs[ws]?.request() }
        override suspend fun quarantined(ws: String) = socketsChanged(l)
        override suspend fun parked(ws: String) = socketsChanged(l)
        override suspend fun removed(ws: String) = workspaceGone(l, ws)
        override suspend fun read(ws: String, room: String, readLocal: Long) = alerts.onRead(ws, room, l.store)
    }
    private suspend fun newest(l: Live, ws: String, room: RoomRow): EventPage = (l.syncs[ws] ?: throw notFound("workspace"))
        .call { events(ws, room.id, before = room.head + 1, limit = ChatAlertRules.FETCH) }.also { FeedApplier.check(it) }
    private inner class OutboxHooks(private val l: Live) : Outbox.Hooks {
        override suspend fun restored(ws: String, details: WorkspaceDetails) {
            val s = l.sync(ws) ?: return
            try { guarded(l, s) { s.details() } } catch (e: WorkspaceError) {} // the next run's GET / finds the generation
            s.request()
        }
        override fun removed(ws: String) { l.scope.launch { l.sync(ws)?.let { s -> quietly { guarded(l, s) { s.removed() } } } } }
        override fun upgrade(ws: String) = socketsChanged(l)
    }
    private fun socketsChanged(l: Live) { updateSockets(l); stateChanged() }
    // The removal path's end (§3.6), called from inside the sync, which this closes last; rows SQLite refused wait for retryHidden.
    private suspend fun workspaceGone(l: Live, ws: String) {
        if (l.store.hasHidden) retryHidden(l)
        val s = l.syncs.remove(ws); l.ran -= ws
        l.nudgedAt.remove(ws); l.outbox.forget(ws)
        alerts.onWorkspaceGone(ws)
        // Under the socket lock, so a socket made from an older list goes too; not cancellable, so a caller that gives up leaves none.
        withContext(NonCancellable) { l.socketLock.withLock { l.liveSockets.remove(ws)?.close(); l.pacing.remove(ws) } }
        syncVersion.update { it + 1 }
        l.scope.launch {
            if (l.selected == ws) quietly { pickSelected(l) }
            quietly { list() }; socketsChanged(l)
        }
        stateChanged(); s?.close()
    }
    private fun retryHidden(l: Live) {
        if (!l.wiping.compareAndSet(false, true)) return
        l.scope.launch {
            try { while (!l.closed && l.store.hasHidden) { delay(timing.wipeRetry); if (l.store.deleteHidden()) break } } finally { l.wiping.set(false) }
            if (!l.closed && l.store.hasHidden) retryHidden(l) // one hidden while this loop was ending found it still running
        }
    }
    private suspend fun list(): List<WorkspaceRef>? {
        val l = liveNow() ?: return null
        return synchronized(l.listLock) { l.listing?.takeIf { it.isActive } ?: l.scope.async { listNow(l) }.also { l.listing = it } }.await()
    }
    private suspend fun listNow(l: Live): List<WorkspaceRef>? = try {
        val refs = try { l.client.list() } catch (e: WorkspaceError) {
            if (!l.closed) { l.listError = if (e.internal) "server" else e.code; stateChanged() }
            return null
        }
        if (l.closed) return null
        val listed = refs.filter { WorkspaceIds.isWorkspace(it.id) && it.name.isNotBlank() }.distinctBy { it.id }
        val known = l.store.read { listWs().mapTo(HashSet()) { it.id } }
        l.store.tx { for (w in listed) insertWs(WsRow(w.id, w.name.take(NAME_MAX), w.role.takeIf { it in ROLES } ?: "member")) }
        l.listedAt = clock.now(); l.listError = null
        val ids = listed.mapTo(HashSet()) { it.id }; val selected = l.selected
        if (selected == null || (selected !in known && selected !in ids)) pickSelected(l)
        for (id in ids - known) l.sync(id)?.request()
        for (id in known - ids) l.scope.launch { l.sync(id)?.let { s -> quietly { guarded(l, s) { s.details() } } } }
        socketsChanged(l); listed
    } catch (e: WorkspaceError) { null }
    private val byName: Comparator<WsRow> = Comparator { a, b -> Collator.getInstance().compare(a.name, b.name).takeIf { it != 0 } ?: a.id.compareTo(b.id) }
    private suspend fun pickSelected(l: Live) = setSelected(l, l.store.read { listWs() }.sortedWith(byName).firstOrNull()?.id)
    private suspend fun setSelected(l: Live, ws: String?) {
        l.selected = ws; l.store.tx { if (ws != null) setMeta(META_SELECTED, ws) else deleteMeta(META_SELECTED) }
    }
    // Recent activity in the workspace: the background worker runs the most recent first.
    private suspend fun touch(l: Live, ws: String) { quietly { l.store.tx { if (getWs(ws) != null) updateWs(ws, mapOf("activeAt" to clock.now())) } } }
    private fun updateSockets(l: Live? = live) { if (l != null && !l.closed) l.scope.launch { l.socketLock.withLock { reconcileSockets(l) } } }
    // Sockets (§3.11): the workspace on screen in the foreground, plus in Phone tools' window the most recently active (never: last).
    private suspend fun wantedSockets(l: Live): Set<String> {
        if (sockets == null || l.closed || !isLive() || !(foreground || window)) return emptySet()
        val rows = okRows(l); val onScreen = onScreenNow.ws.takeIf { foreground }
        val extra = if (window) timing.windowSockets else 0; val out = LinkedHashSet<String>()
        if (onScreen != null && rows.any { it.id == onScreen }) out += onScreen
        rows.sortedWith(compareByDescending<WsRow> { it.activeAt ?: Long.MIN_VALUE }.thenBy { it.id }).take(extra.coerceAtLeast(0)).mapTo(out) { it.id }
        return out
    }
    private suspend fun reconcileSockets(l: Live) {
        val wanted = wantedSockets(l)
        // A workspace that comes on screen in the foreground tries its socket at once, even one in a backoff; Retry-After still holds.
        val focus = onScreenNow.ws.takeIf { foreground && it in wanted }
        val arrived = focus?.takeIf { it != l.focus }; l.focus = focus
        val dropped = l.liveSockets.entries.toList().filter { it.key !in wanted }
        for ((ws, current) in dropped) { l.liveSockets.remove(ws); current.close() }
        if (dropped.isNotEmpty()) stateChanged()
        val sockets = sockets ?: return
        if (arrived != null) l.liveSockets[arrived]?.socket?.nudge()
        for (ws in wanted) {
            // The list may be older than a removal, which waits for this lock: look again before making the socket.
            if (l.liveSockets.containsKey(ws) || l.closed || quietly { l.store.read { getWs(ws)?.state } } != FeedApplier.STATE_OK) continue
            val url = try { WorkspaceSocket.socketUrl(l.server, ws) } catch (e: IllegalArgumentException) { continue }
            val listener = SocketListener(l, ws)
            val socket = sockets.open(url, { l.client.socketTicket(ws) }, listener, l.scope, l.pacing.getOrPut(ws) { SocketPacing() })
            l.liveSockets[ws] = LiveSocket(ws, socket, l.scope.launch { socket.state.collect { stateChanged() } }, listener); socket.start()
            if (ws == arrived) socket.nudge()
        }
    }
    private inner class SocketListener(private val l: Live, private val ws: String) : WorkspaceSocket.Listener {
        private fun mine() = !l.closed && l.liveSockets[ws]?.listener === this
        override fun opened() {
            if (!mine()) return
            l.scope.launch { l.sync(ws)?.request() } // wakes sent while it was down are lost: a run catches up
            l.outbox.kick(ws, retryNow = true)
        }
        override fun wake() { if (mine()) l.scope.launch { l.sync(ws)?.request() } }
        override fun leaseEnded() = wake()
        // 4003: GET / says whether the person is still a member; its 404 runs the removal path.
        override fun removed() { if (mine()) l.scope.launch { recheck(restart = true) } }
        override fun parked(error: WorkspaceError) {
            if (!mine()) return
            when {
                error.code == "not_found" && error.scope == "workspace" -> l.scope.launch { recheck(restart = false) }
                error.code == "upgrade_required" -> l.scope.launch { l.sync(ws)?.let { s -> if (quietly { s.applier.park(ws) } == true) socketsChanged(l) } }
            }
        }
        private suspend fun recheck(restart: Boolean) {
            val s = l.sync(ws) ?: return
            try { guarded(l, s) { s.details() } } catch (e: WorkspaceError) {
                if (restart && e.code in RECHECKED) {
                    delay(e.retryAfterS?.times(1000) ?: timing.socketRecheck)
                    if (mine()) l.liveSockets[ws]?.socket?.start()
                }
                return
            }
            if (restart && mine() && quietly { l.store.read { getWs(ws)?.state } } == FeedApplier.STATE_OK) l.liveSockets[ws]?.socket?.start()
        }
    }
    fun resumed() {
        foreground = true; updateSockets()
        nudge()
    }
    fun paused() { foreground = false; updateSockets() }
    fun stayConnected(on: Boolean) { stayWanted.value = on }
    fun networkMoved() {
        if (!window || foreground) return
        val l = liveNow() ?: return
        for (open in l.liveSockets.values) open.socket.check()
        catchUp()
    }
    fun nudge() {
        discovery.retry() // signed out, a start without network left Chat and onboarding's way to it hidden
        val l = liveNow() ?: return
        l.scope.launch {
            val now = clock.now(); val listed = l.listedAt
            if (listed == null || now - listed >= timing.listResumeGap) launch { quietly { list() } }
            for (row in rows(l)) {
                if (row.state != FeedApplier.STATE_OK) continue
                val s = l.sync(row.id) ?: continue
                if (row.id == l.selected) {
                    val last = l.nudgedAt[row.id]
                    if (last == null || now - last >= timing.resumeRunGap) { l.nudgedAt[row.id] = now; s.request(reset = true) }
                } else {
                    val wait = (random() * timing.resumeSpread).toLong(); launch { delay(wait); s.request(reset = true) }
                }
            }
            // The socket on screen tries at once; Phone tools' others keep their backoff and only ping. Closing is final.
            val focus = onScreenNow.ws.takeIf { foreground }
            for (open in l.liveSockets.values) {
                val socket = open.socket
                if (socket.state.value == SocketState.OFF) socket.start() else if (open.ws == focus) socket.nudge() else socket.check()
            }
            updateSockets(l); l.outbox.kick(retryNow = true)
        }
    }
    fun catchUp() {
        val l = liveNow() ?: return; l.scope.launch { for (row in okRows(l)) l.sync(row.id)?.request(reset = false) }
    }
    val hasWorkspaces: Flow<Boolean>
        get() = scheduled.filterNotNull().distinctUntilChanged()
    suspend fun backgroundCatchUp(budgetMs: Long, first: Set<String> = emptySet(), caughtUp: (String) -> Unit = {}): Int? {
        withTimeoutOrNull(READY_WAIT) { ready.await() }; val l = liveNow() ?: return null
        val started = clock.now(); var ran = 0
        workerWindows.incrementAndGet()
        try {
            withTimeoutOrNull(budgetMs) {
                quietly { list() }
                val (named, rest) = okRows(l).partition { it.id in first }
                for (row in named + rest.sortedByDescending { it.activeAt ?: 0 }.take(timing.workerWorkspaces)) {
                    val s = l.sync(row.id) ?: continue; var runs = 0
                    while (runs++ < WORKER_RUNS) {
                        val outcome = quietly { guarded(l, s) { s.now(reset = true) } } ?: break
                        if (!outcome.more) {
                            if (outcome.ok && row.id in first) caughtUp(row.id)
                            break
                        }
                    }
                    ran += 1
                }
            }
            val left = budgetMs - (clock.now() - started)
            if (left > 0 && !l.closed) quietly { l.outbox.flush(left) }
        } finally { workerWindows.decrementAndGet() }
        return ran
    }
    private fun stateChanged() { stateTicks.trySend(Unit) }
    private suspend fun computeState(): ChatState {
        val l = live; val i = info
        val w = i?.workspace; var summaries = emptyList<WorkspaceSummary>()
        var unsent = 0
        if (l != null && !l.closed) try {
            val (rows, totals, count) = l.store.read { Triple(listWs(), totals(), countUnsent()) }
            summaries = rows.sortedWith(byName).map { summary(l, it, totals[it.id]) }; unsent = count
        } catch (e: WorkspaceError) {} // the cache closed meanwhile; the next state comes with the next session
        val operator = i?.operator?.let { o -> o.name?.trim()?.takeIf { it.isNotEmpty() }?.let { ChatOperator(it.take(NAME_MAX), o.url?.take(2000)) } }
        return ChatState(available = available, storage = storage, signedIn = signedIn, server = configured, host = hostOf(configured),
            operator = operator, jurisdiction = i?.hosting?.jurisdiction?.takeIf { it in JURISDICTIONS },
            signups = i?.signups?.takeIf { it in SIGNUPS }, inviteSignups = w?.inviteSignups == true, agents = w?.agentsOn == true,
            agentDepth = w?.agents?.depth?.takeIf { it in 1..AGENT_DEPTH_MAX } ?: AGENT_DEPTH,
            retention = w?.retention?.let { ChatRetention(it.contentDays, it.feedDays) },
            limits = w?.limits?.let { ChatLimits(it.workspacesPerAccount, it.members) }, notifications = settings.value.notifyChat,
            pendingJoin = join.available(), linkServers = linkServers(), unsent = unsent, lostUnsent = lostUnsent.get(), selected = l?.selected,
            connection = connection(l, summaries), attention = minOf(summaries.sumOf { it.attention }, BADGE_CAP),
            unread = summaries.any { it.unread }, workspaces = summaries)
    }
    private fun connection(l: Live?, workspaces: List<WorkspaceSummary>): Connection {
        if (l == null || !isLive()) return Connection.IDLE
        val w = workspaces.firstOrNull { it.id == l.selected } ?: workspaces.firstOrNull()
            ?: return if (l.listError == "network") Connection.OFFLINE else if (l.listedAt != null) Connection.ONLINE else Connection.CONNECTING
        return when {
            w.error == "network" -> Connection.OFFLINE
            w.status == WorkspaceStatus.QUARANTINED || w.status == WorkspaceStatus.UPGRADE -> Connection.IDLE
            w.socket == SocketState.OPEN -> Connection.ONLINE
            w.socket != SocketState.CONNECTING && w.id in l.ran && w.error == null -> Connection.ONLINE
            else -> Connection.CONNECTING
        }
    }
    private class Totals(val attention: Int, val unread: Boolean)
    // Attention and unread per workspace (§3.10): a muted room asks for nothing, a DM for its unread messages, a channel for its mentions.
    private fun WorkspaceStore.StoreTx.totals(): Map<String, Totals> = sql.query(
        """SELECT ws, SUM(CASE WHEN muted = 1 THEN 0 WHEN kind = 'dm' THEN unread ELSE mentions END),
                  MAX(CASE WHEN muted = 0 AND unread > 0 THEN 1 ELSE 0 END)
           FROM room GROUP BY ws""",
    ) { r -> r.text(0) to Totals(minOf(r.long(1), BADGE_CAP.toLong()).toInt(), r.long(2) != 0L) }.toMap()
    private fun summary(l: Live, row: WsRow, totals: Totals?): WorkspaceSummary {
        val runner = l.syncs[row.id]?.runner?.state?.value
        val status = when (row.state) {
            FeedApplier.STATE_QUARANTINED -> WorkspaceStatus.QUARANTINED; FeedApplier.STATE_UPGRADE -> WorkspaceStatus.UPGRADE
            else -> if (row.fresh) WorkspaceStatus.LOADING else WorkspaceStatus.OK
        }
        return WorkspaceSummary(id = row.id, name = row.name, role = row.role, status = status, syncing = runner?.running == true,
            socket = l.liveSockets[row.id]?.socket?.state?.value ?: SocketState.OFF, error = runner?.error, attention = totals?.attention ?: 0,
            unread = totals?.unread ?: false)
    }
    private fun ticks(l: Live, which: (DbChange) -> Boolean): Flow<Unit> = l.store.changes.onSubscription { emit(DbChange(null)) }.filter(which).map { }
    @OptIn(ExperimentalCoroutinesApi::class)
    private fun <T> liveViews(query: (Live) -> Flow<T>): Flow<T> = liveFlow.flatMapLatest { it?.let(query) ?: emptyFlow() }
    override fun view(ws: String): Flow<WorkspaceView> = liveViews { session ->
        val summaries = state.map { it.workspaces.firstOrNull { row -> row.id == ws } }.distinctUntilChanged()
        combine(ticks(session) { it.affects(ws) }, summaries, alerts.previews) { _, known, _ -> known }.conflate().mapNotNull { known ->
            session.store.readView {
                workspaceView(ws, known, { room -> alerts.fetchedPreview(ws, room) }) { row, rooms ->
                    summary(session, row, Totals(minOf(rooms.sumOf { it.attention }, BADGE_CAP), rooms.any { !it.muted && it.unread > 0 }))
                }
            }
        }
    }
    @OptIn(ExperimentalCoroutinesApi::class)
    private fun <K, L, T : Any> roomViews(ws: String, room: String, key: K, loads: (RoomLoader) -> Flow<Map<K, L>>,
        query: WorkspaceStore.StoreTx.(RoomLoader?, L?) -> T?): Flow<T> = liveViews { session ->
        syncVersion.flatMapLatest {
            val loader = (session.syncs[ws]?.takeUnless { it.closed } ?: session.sync(ws))?.loader
            combine(ticks(session) { it.affects(ws, room) }, loader?.let(loads) ?: flowOf(emptyMap())) { _, values -> values[key] }
                .conflate().mapNotNull { load -> session.store.readView { query(loader, load) } }
        }
    }
    override fun timeline(ws: String, room: String) = roomViews(ws, room, room, RoomLoader::rooms) { loader, load -> roomTimeline(ws, room, loader, load) }
    override fun thread(ws: String, room: String, root: String) =
        roomViews(ws, room, ThreadKey(room, root), RoomLoader::threads) { _, load -> threadTimeline(ws, room, root, load) }
    private fun requireLive(): Live {
        if (!signedIn) throw WorkspaceError("signed_out")
        if (!available) throw WorkspaceError("server", message = "Team chat is off on this server.")
        val l = live
        if (l == null || l.closed) throw WorkspaceError(if (!storage) "not_saved" else "signed_out")
        return l
    }
    // A sync closed under a call means its workspace or the session went: the call says which, unless the caller itself was cancelled.
    private suspend fun <T> guarded(l: Live, s: WorkspaceSync, block: suspend () -> T): T = try { block() } catch (e: CancellationException) {
        if (!s.closed || !currentCoroutineContext().isActive) throw e
        throw if (!l.closed && live === l) notFound("workspace") else WorkspaceError("signed_out")
    }
    private suspend fun <T> onWs(ws: String, block: suspend (Live, WorkspaceSync) -> T): T {
        val l = requireLive(); val s = l.sync(ws) ?: throw notFound("workspace")
        return guarded(l, s) { block(l, s) }
    }
    // A write with the 429 rule of §4.4: it waits Retry-After and tries again, up to three times in all within 30 s, then fails.
    private suspend fun <T> retrying(block: suspend () -> T): T {
        val started = clock.now(); var attempt = 0
        while (true) {
            try { return block() } catch (e: WorkspaceError) {
                val wait = (e.retryAfterS ?: 1) * 1000
                if (e.code != "rate_limited" || attempt + 1 >= timing.writeRetries || clock.now() + wait - started > timing.writeRetryWindow) throw e
                attempt += 1; delay(wait)
            }
        }
    }
    // A workspace a 426 parked (§3.15) is read-only, so a write fails before it reaches the server.
    private suspend fun <T> write(s: WorkspaceSync, block: suspend WorkspaceClient.() -> T): T { requireWritable(s); return retrying { s.call(block) } }
    private suspend fun requireWritable(s: WorkspaceSync) {
        if (s.store.read { getWs(s.ws) }?.state == FeedApplier.STATE_UPGRADE) throw WorkspaceError("upgrade_required")
    }
    // A write outside one workspace's routes (making, previewing, joining): a 404 here is about the link and never removes one.
    private suspend fun <T> writeTop(l: Live, block: suspend WorkspaceClient.() -> T): T = retrying { l.client.block() }
    // A run after a write, so the feed confirms it. With [wait], until that run ended; its failure doesn't fail the write.
    private suspend fun confirm(s: WorkspaceSync, wait: Boolean = false) {
        if (!wait) return s.request()
        try { s.now() } catch (e: CancellationException) { if (!s.closed || !currentCoroutineContext().isActive) throw e }
    }
    private suspend fun row(l: Live, ws: String): WsRow = l.store.read { getWs(ws) } ?: throw notFound("workspace")
    override suspend fun select(ws: String?) {
        val l = requireLive()
        if (ws != null) row(l, ws)
        setSelected(l, ws)
        if (ws != null) { touch(l, ws); l.sync(ws)?.request() }
        socketsChanged(l)
    }
    override fun onScreen(ws: String?, room: String?, thread: String?) {
        val next = OnScreen(ws, room?.takeIf { ws != null }, thread?.takeIf { ws != null && room != null }); val prev = onScreenNow
        if (next == prev) return
        onScreenNow = next; screen.update { it.copy(chatWorkspace = next.ws, chatRoom = next.room) }
        val l = live ?: return; l.screenEvents.trySend(prev to next)
        if (prev.ws != next.ws) updateSockets(l)
    }
    // The room on screen opens in its loader; the one that left closes, which resets its New divider and cuts its range back (§3.7).
    private suspend fun applyScreen(l: Live, prev: OnScreen, next: OnScreen) {
        if (prev.ws == next.ws && prev.room == next.room) return
        val prevWs = prev.ws; val prevRoom = prev.room
        if (prevWs != null && prevRoom != null) l.syncs[prevWs]?.let { s -> quietly { guarded(l, s) { s.loader.close(prevRoom) } } }
        val ws = next.ws ?: return; val room = next.room ?: return
        val s = l.sync(ws) ?: return; touch(l, ws)
        l.scope.launch { quietly { guarded(l, s) { s.loader.open(room) } } }
    }
    private fun isOnScreen(ws: String, room: String): Boolean = ChatAlertRules.onScreen(screen.current, ws, room)
    override suspend fun refresh(ws: String?) {
        val l = liveNow() ?: return
        if (ws != null) {
            val s = l.sync(ws) ?: throw notFound("workspace"); quietly { guarded(l, s) { s.now() } }
            return
        }
        quietly { list() }; val all = rows(l).mapNotNull { l.sync(it.id) }
        all.map { s -> l.scope.async { quietly { guarded(l, s) { s.now() } } } }.forEach { it.await() }
    }
    override suspend fun reload(ws: String) = onWs(ws) { l, s ->
        s.reload(); l.outbox.kick(ws)
        socketsChanged(l)
    }
    override suspend fun open(ws: String, room: String, at: Long?) = onWs(ws) { l, s -> touch(l, ws); s.loader.open(room, at) }
    override suspend fun loadOlder(ws: String, room: String) = onWs(ws) { _, s -> s.loader.older(room) }
    override suspend fun loadThread(ws: String, room: String, root: String) = onWs(ws) { _, s -> s.loader.loadThread(room, root) }
    override suspend fun roomMembers(ws: String, room: String): List<RoomMember> = onWs(ws) { l, s ->
        val r = l.store.read { getRoom(ws, room) } ?: throw notFound("conversation")
        if (r.kind == RoomKind.DM.wire) r.participants.orEmpty().distinct().map { RoomMember(it, "member") }
        else { s.requireUsable(); s.call { channelMembers(ws, room) } }
    }
    override fun markRead(ws: String, room: String, seq: Long) {
        val l = live ?: return; l.scope.launch { l.sync(ws)?.let { s -> quietly { guarded(l, s) { s.reads.mark(room, seq) } } } }
    }
    override suspend fun markAllRead(ws: String, room: String) { onWs(ws) { _, s -> s.reads.markAll(room) } }
    override suspend fun setMuted(ws: String, room: String, muted: Boolean) {
        requireLive().store.tx { getRoom(ws, room) ?: throw notFound("conversation"); setRoomFields(ws, room, mapOf("muted" to muted)) }
    }
    override suspend fun saveDraft(ws: String, room: String, root: String?, draft: Draft?) {
        requireLive().store.tx {
            getRoom(ws, room) ?: throw notFound("conversation")
            if (draft == null || draft.text.isEmpty()) deleteDraft(ws, room, root) else putDraft(ws, room, root, draft)
        }
    }
    override suspend fun send(ws: String, room: String, root: String?, text: String, mentions: List<Mention>): String =
        requireLive().outbox.enqueue(ws, room, root, text, mentions)
    override suspend fun resend(localId: String, mode: ResendMode) = requireLive().outbox.resend(localId, mode)
    override suspend fun discard(localId: String) = requireLive().outbox.discard(localId)
    override suspend fun redact(ws: String, room: String, message: String) = onWs(ws) { l, s ->
        requireWritable(s)
        l.outbox.redact(ws, room, message)
        // The cache knows the text is gone: an alert that showed it goes now, not when the feed confirms (as desktop's outbox does).
        quietly { alerts.onRemoved(ws, room, listOf(message), l.store) }
        confirm(s)
    }
    private suspend fun adopt(l: Live, answer: Joined, t0: Long, t1: Long): String {
        val workspace = answer.workspace ?: throw WorkspaceError("server", message = "the answer names no workspace")
        val details = WorkspaceDetails(workspace, answer.me); FeedApplier.check(details, workspace.id)
        val known = l.store.read { getWs(workspace.id) }; l.store.tx { insertWs(WsRow(workspace.id, workspace.name, answer.me.role)) }
        if (known?.generation == null) FeedApplier(l.store, clock, timing.sync).restore(workspace.id, details, t0, t1)
        stateChanged(); return workspace.id
    }
    private suspend fun arrive(l: Live, ws: String) {
        quietly { list() }
        if (l.closed) throw WorkspaceError("signed_out")
        row(l, ws); select(ws)
        val s = l.sync(ws) ?: throw notFound("workspace"); guarded(l, s) { confirm(s, wait = true) }
    }
    override suspend fun createWorkspace(name: String, displayName: String): String {
        val l = requireLive(); val t0 = clock.now()
        val answer = writeTop(l) { create(name.trim(), displayName.trim()) }; val t1 = clock.now()
        if (l.closed) throw WorkspaceError("signed_out")
        return adopt(l, answer, t0, t1).also { arrive(l, it) }
    }
    private fun checkLink(link: InviteLink) {
        if (link.server !in linkServers()) throw WorkspaceError("other_server")
        if (!WorkspaceIds.isWorkspace(link.workspace) || !WorkspaceIds.SECRET.matches(link.secret)) throw WorkspaceError("bad_link")
    }
    override suspend fun previewInvite(link: InviteLink): InvitePreview {
        val l = requireLive()
        // A pending link that no longer reads as this server's, or one the server refuses for good, won't work after a restart either.
        try { checkLink(link) } catch (e: WorkspaceError) { join.settled(link.secret); throw e }
        val already = l.store.read { getWs(link.workspace) != null }
        try {
            val preview = writeTop(l) { previewInvite(link.workspace, link.secret) }
            if (preview.workspace.id != link.workspace) throw WorkspaceError("server", message = "the preview names another workspace")
            val isIn = already || l.store.read { getWs(link.workspace) != null }
            if (isIn) join.settled(link.secret) // a pending join of a workspace the person is in has nothing left to do
            return preview.copy(already = isIn)
        } catch (e: WorkspaceError) {
            if (e.code in FAILS_FOR_GOOD && e.scope != "conversation") join.settled(link.secret)
            if (!already) throw e
            val row = l.store.read { getWs(link.workspace) } ?: throw e
            val channels = l.store.read { listRooms(link.workspace).count { it.kind == RoomKind.CHANNEL.wire && !it.archived } }
            return InvitePreview(workspace = WorkspaceRef(row.id, row.name), role = if (row.role == "guest") "guest" else "member", channels = channels,
                issuer = IssuerName(""), expiresAt = 0, already = true)
        }
    }
    override suspend fun join(link: InviteLink, displayName: String): String {
        val l = requireLive(); checkLink(link)
        val t0 = clock.now(); val answer = writeTop(l) { join(link.workspace, link.secret, displayName.trim()) }.value
        val t1 = clock.now()
        if (answer.workspace?.id != link.workspace) throw WorkspaceError("server", message = "the answer names another workspace")
        if (l.closed) throw WorkspaceError("signed_out")
        val ws = adopt(l, answer, t0, t1)
        join.settled(link.secret) // the link of a sign-up or sign-in is used now
        arrive(l, ws); return ws
    }
    override fun rememberJoin(link: InviteLink) = join.remember(link)
    override fun takePendingJoin() = join.take()
    override fun dropPendingJoin() = join.clear()
    override fun takeLostUnsent(): Int = lostUnsent.getAndSet(0).also { if (it != 0) stateChanged() }
    override suspend fun leaveWorkspace(ws: String) = removeWorkspace(ws) { leave(ws) }
    override suspend fun deleteWorkspace(ws: String) = removeWorkspace(ws) { deleteWorkspace(ws) }
    private suspend fun removeWorkspace(ws: String, remove: suspend WorkspaceClient.() -> Unit) = onWs(ws) { live, sync ->
        try { write(sync, remove) } catch (e: WorkspaceError) { if (e.code == "not_found" && e.scope == "workspace") return@onWs; throw e }
        guarded(live, sync) { sync.removed() }
    }
    private suspend fun changeMember(ws: String, checkOwnRole: Boolean, change: suspend WorkspaceClient.() -> Member) = onWs(ws) { l, sync ->
        val m = write(sync, change)
        l.store.tx {
            sql.exec("UPDATE member SET name = ?, role = ?, state = ? WHERE ws = ? AND id = ?", m.name, m.role, m.state, ws, m.id)
            sql.touch(ws)
            if (getWs(ws)?.me == m.id) updateWs(ws, mapOf("myName" to m.name, "role" to m.role))
        }
        confirm(sync, wait = checkOwnRole && m.id == row(l, ws).me)
    }
    override suspend fun renameMe(ws: String, name: String) = changeMember(ws, false) { renameMe(ws, name.trim()) }
    override suspend fun setRole(ws: String, member: String, role: String) = changeMember(ws, true) { setRole(ws, member, role) }
    private suspend fun removeIfPresent(sync: WorkspaceSync, scope: String? = null, remove: suspend WorkspaceClient.() -> Unit) {
        try { write(sync, remove) } catch (error: WorkspaceError) { if (error.code != "not_found" || error.scope != scope) throw error }
    }
    private suspend fun changeDirectory(ws: String, change: suspend WorkspaceClient.() -> Unit) { onWs(ws) { _, sync -> write(sync, change); confirm(sync) } }
    override suspend fun removeMember(ws: String, member: String) {
        val l = requireLive()
        if (member == row(l, ws).me) return leaveWorkspace(ws) // removing yourself is leaving
        onWs(ws) { _, s ->
            removeIfPresent(s) { removeMember(ws, member) }
            l.store.tx { updateWs(ws, mapOf("membersStale" to true)) }; confirm(s)
        }
    }
    override suspend fun invites(ws: String): List<Invite> = onWs(ws) { _, s -> s.call { invites(ws) } }
    override suspend fun createInvite(ws: String, role: String, channels: List<String>, expiresIn: Long): MadeInvite = onWs(ws) { l, s ->
        val made = write(s) { createInvite(ws, role, channels, expiresIn) }
        confirm(s)
        // From the server's home, so devices at its former address read the link as theirs too.
        MadeInvite(made.invite, InviteLink.format(InviteLink.inviteServer(l.server, InviteLink.homeOf(info?.workspace?.home?.origin)), ws, made.secret))
    }
    override suspend fun withdrawInvite(ws: String, invite: String) = changeDirectory(ws) { withdrawInvite(ws, invite) }
    // A channel write whose answer is the channel; the run that follows puts its room in the cache, so it is waited for.
    private suspend fun changeChannel(ws: String, block: suspend WorkspaceClient.() -> Channel): Channel = onWs(ws) { l, s ->
        val channel = write(s, block)
        l.store.tx { if (getWs(ws) != null) { putChannel(ws, channel); sql.touch(ws) } }
        confirm(s, wait = true); channel
    }
    override suspend fun createChannel(ws: String, name: String, visibility: String): String =
        changeChannel(ws) { createChannel(ws, name.trim(), visibility) }.id
    override suspend fun renameChannel(ws: String, channel: String, name: String) { changeChannel(ws) { renameChannel(ws, channel, name.trim()) } }
    override suspend fun archiveChannel(ws: String, channel: String) { changeChannel(ws) { archiveChannel(ws, channel) } }
    override suspend fun joinChannel(ws: String, channel: String) { changeChannel(ws) { joinChannel(ws, channel) } }
    override suspend fun addToChannel(ws: String, channel: String, member: String) = changeDirectory(ws) { admit(ws, channel, member) }
    override suspend fun setChannelRole(ws: String, channel: String, member: String, role: String) {
        onWs(ws) { l, s -> write(s) { setChannelRole(ws, channel, member, role) }; confirm(s, wait = member == row(l, ws).me) }
    }
    override suspend fun removeFromChannel(ws: String, channel: String, member: String) {
        val l = requireLive()
        if (member == row(l, ws).me) return leaveChannel(ws, channel, null) // removing yourself is leaving
        changeDirectory(ws) { removeFromChannel(ws, channel, member) }
    }
    private suspend fun leaveRoom(ws: String, leave: suspend WorkspaceClient.() -> Unit) =
        onWs(ws) { _, sync -> removeIfPresent(sync, "conversation", leave); confirm(sync, wait = true) }
    override suspend fun leaveChannel(ws: String, channel: String, successor: String?) = leaveRoom(ws) { leaveChannel(ws, channel, successor) }
    // The room the server answered with goes into the cache at once as its feed row, unless a pass is under way: then the run brings it.
    override suspend fun startDm(ws: String, members: List<String>): String = onWs(ws) { l, s ->
        // The set finds the same DM, so a start whose answer got lost is safe to send once more.
        val dm = try { write(s) { startDm(ws, members) }.value } catch (e: WorkspaceError) {
            if (e.code != "network") throw e
            write(s) { startDm(ws, members) }.value
        }
        FeedApplier.check(dm, "dm")
        // Null when a pass is under way; else whether the DM came back under a new grant, which emptied its cache.
        val grantChanged = l.store.tx {
            val row = getWs(ws)
            if (row == null || row.passing) null else upsertRoom(ws, dm).also { recount(ws, dm.conversation) }.grantChanged
        }
        if (grantChanged == true) s.loader.onCacheDropped(listOf(dm.conversation))
        confirm(s, wait = grantChanged == null); dm.conversation
    }
    override suspend fun leaveDm(ws: String, room: String) = leaveRoom(ws) { leaveDm(ws, room) }
    override suspend fun block(ws: String, member: String) = onWs(ws) { l, s ->
        val block = write(s) { block(ws, member) }.value
        l.store.tx {
            sql.exec("INSERT INTO block (ws, member, at) VALUES (?, ?, ?) ON CONFLICT (ws, member) DO UPDATE SET at = excluded.at", ws, block.member, block.at)
            sql.touch(ws)
        }
        afterDirectory(l, s, ws, "blocksStale", wait = true)
    }
    override suspend fun unblock(ws: String, member: String) = onWs(ws) { l, s ->
        write(s) { unblock(ws, member) }
        l.store.tx { sql.exec("DELETE FROM block WHERE ws = ? AND member = ?", ws, member); sql.touch(ws) }
        afterDirectory(l, s, ws, "blocksStale", wait = true)
    }
    private suspend fun afterDirectory(l: Live, s: WorkspaceSync, ws: String, stale: String, wait: Boolean = false) {
        l.store.tx { updateWs(ws, mapOf(stale to true)) }; quietly { s.directory() }
        confirm(s, wait)
    }
    override suspend fun agents(ws: String): List<Agent> = onWs(ws) { _, s ->
        s.requireUsable()
        s.call { agents(ws) }.filter { WorkspaceIds.isMember(it.id) && WorkspaceIds.isMember(it.sponsor) }
    }
    override suspend fun createAgent(ws: String, name: String, answers: String, members: List<String>, agents: Boolean): MadeAgent = onWs(ws) { l, s ->
        val made = write(s) { createAgent(ws, name.trim(), answers, chosen(answers, members), agents) }
        checkKey(made); afterDirectory(l, s, ws, "membersStale")
        made
    }
    override suspend fun updateAgent(ws: String, agent: String, name: String, answers: String, members: List<String>, agents: Boolean): Agent =
        onWs(ws) { l, s ->
            write(s) { updateAgent(ws, agent, name.trim(), answers, chosen(answers, members), agents) }.also { afterDirectory(l, s, ws, "membersStale") }
        }
    override suspend fun newAgentKey(ws: String, agent: String): MadeAgent = onWs(ws) { _, s -> write(s) { agentKey(ws, agent) }.also(::checkKey) }
    override suspend fun removeAgent(ws: String, agent: String) {
        onWs(ws) { l, s -> removeIfPresent(s) { removeAgent(ws, agent) }; afterDirectory(l, s, ws, "membersStale") }
    }
    // The people an agent answers besides its sponsor go only with `members`, each once; the server clears them else.
    private fun chosen(answers: String, members: List<String>): List<String> = if (answers == "members") members.distinct() else emptyList()
    private fun notFound(scope: String) = WorkspaceError("not_found", scope = scope)
    private fun checkKey(made: MadeAgent) {
        if (!WorkspaceIds.isAgentKey(made.key, made.agent.id)) throw WorkspaceError("server", message = "the answer has no key for the agent")
    }
    companion object {
        private const val TAG = "WorkspaceService"
        private const val META_SESSION = "session"; private const val META_SERVER = "server"
        private const val META_SELECTED = "selected"
        private const val NAME_MAX = 200; private const val BADGE_CAP = 100
        private const val AGENT_DEPTH_MAX = 20 // a larger depth from `GET /v1/info` reads as the default: no chain of agents runs that long
        private const val READY_WAIT = 10_000L // a worker waits this long for the account to load in a process it started
        private const val WORKER_RUNS = 4 // runs per workspace in one background catch-up, while its feed has more pages
        private val FAILS_FOR_GOOD = setOf("invite_gone", "not_found", "bad_link", "other_server") // a pending link these refuse never works
        private val ROLES = setOf("owner", "admin", "member", "guest")
        private val JURISDICTIONS = setOf("eu", "us", "fedramp"); private val SIGNUPS = setOf("open", "invite", "closed")
        private val RECHECKED = setOf("network", "server", "rate_limited") // failures a socket's recheck after a 4003 waits out
        private fun windowCatchUpDelay(timing: ChatTiming, random: Double): Long =
            timing.windowCatchUpEvery + Math.round((random.coerceIn(0.0, 1.0) * 2 - 1) * timing.windowCatchUpJitter)
        private fun hostOf(server: String): String = try {
            val uri = URI(server); val host = uri.host ?: ""
            if (uri.port > 0) "$host:${uri.port}" else host
        } catch (e: Exception) { "" }
    }
}