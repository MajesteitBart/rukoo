package nl.bvdm.rukoo.workspaces

import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import nl.bvdm.rukoo.core.Clock

/** The numbers of contract §3.19 (FEED_LIMIT, PAGES_PER_RUN, MIN_FETCH_GAP, SYNC_BACKOFF, EVENTS_NEWEST, ...), in ms where times. */
data class SyncTiming(val feedLimit: Int = 64, val pagesPerRun: Int = 50, val minFetchGapMs: Long = 500, val moreAfterMs: Long = 1_000,
    val syncBackoffMs: List<Long> = listOf(5_000, 15_000, 30_000, 60_000, 120_000), val eventsNewest: Int = 50, val eventsPage: Int = 100,
    val forwardGapMax: Long = 300, val backfillPages: Int = 10, val roomCacheMax: Int = WorkspaceStore.ROOM_CACHE_MAX,
    val readFlushMs: Long = 5_000, val tombstoneMs: Long = WorkspaceStore.TOMBSTONE_MS)
interface SyncEvents {
    suspend fun page(ws: String, result: PageResult) {}
    suspend fun ran(ws: String, outcome: RunOutcome) {}
    suspend fun restored(ws: String) {}; suspend fun quarantined(ws: String) {}
    suspend fun parked(ws: String) {}; suspend fun removed(ws: String) {}
    suspend fun read(ws: String, room: String, readLocal: Long) {}
}
data class RunOutcome(val changed: Set<String> = emptySet(), val pass: Boolean = false, val more: Boolean = false, val skipped: Boolean = false,
    val quarantined: Boolean = false, val gone: Boolean = false, val upgrade: Boolean = false, val error: WorkspaceError? = null) {
    val ok: Boolean get() = error == null && !skipped && !quarantined && !gone && !upgrade
}
data class RunnerState(val running: Boolean = false, val error: String? = null, val failures: Int = 0)
private typealias Waiter = CompletableDeferred<RunOutcome>
/** One feed loop for one workspace: single flight, runs at least `MIN_FETCH_GAP` apart. */
class FeedRunner(private val scope: CoroutineScope, private val clock: Clock, private val timing: SyncTiming = SyncTiming(),
    private val automatic: () -> Boolean = { true }, private val work: suspend () -> RunOutcome) {
    private val lock = Any()
    private var running = false; private var again = false
    private var timer: Job? = null; private var due = 0L
    private var lastStart: Long? = null
    private var notBefore = 0L; private var backoffUntil = 0L
    private var failures = 0; private var stopped = false
    private val waiters = ArrayList<Waiter>()
    private var current: List<Waiter> = emptyList() // the waiters of the run in progress
    private val _state = MutableStateFlow(RunnerState())
    val state: StateFlow<RunnerState> = _state.asStateFlow()
    fun request(reset: Boolean = true) = synchronized(lock) { if (reset) clearBackoff(); schedule(0) }
    suspend fun now(reset: Boolean = true): RunOutcome {
        val waiter = CompletableDeferred<RunOutcome>()
        synchronized(lock) {
            if (stopped) return RunOutcome(skipped = true)
            waiters += waiter; if (reset) clearBackoff()
            schedule(0)
        }
        return try { waiter.await() } catch (e: CancellationException) {
            // The caller stopped waiting: a run not started yet isn't owed to it, and the one in progress no longer goes on for it.
            synchronized(lock) { waiters -= waiter }
            waiter.cancel(); throw e
        }
    }
    fun wanted(): Boolean = synchronized(lock) { !stopped && current.any { it.isActive } } || automatic()
    fun stop() {
        val left = synchronized(lock) {
            stopped = true; timer?.cancel()
            timer = null; waiters.toList().also { waiters.clear() }
        }
        for (w in left) w.complete(RunOutcome(skipped = true))
    }
    private fun clearBackoff() { failures = 0; backoffUntil = 0 }
    // Under lock. A run after delayMs, or sooner when one is due sooner already.
    private fun schedule(delayMs: Long) {
        if (stopped) return
        if (running) { if (delayMs == 0L) again = true; return }
        val now = clock.now(); val at = maxOf(now + delayMs, lastStart?.let { it + timing.minFetchGapMs } ?: now, notBefore, backoffUntil)
        val current = timer
        if (current != null && due <= at) return
        current?.cancel(); due = at
        // Started only once it is the timer, so it finds itself there on any dispatcher.
        val job = scope.launch(start = CoroutineStart.LAZY) {
            val wait = at - clock.now(); if (wait > 0) delay(wait)
            fire(coroutineContext.job)
        }
        timer = job; job.start()
    }
    private suspend fun fire(job: Job) {
        val taken: List<Waiter>
        synchronized(lock) {
            if (timer !== job || stopped || running) return
            timer = null
            // Nobody waits: an automatic run, which waits for the foreground or a worker's window.
            if (waiters.isEmpty() && !automatic()) return
            running = true; again = false
            lastStart = clock.now(); taken = waiters.toList()
            waiters.clear(); current = taken
        }
        _state.update { it.copy(running = true) }
        val outcome = try { work() } catch (e: CancellationException) {
            // Only the scope's end cancels a run, and no run starts after it: every waiter hears skipped.
            val late = synchronized(lock) {
                running = false; current = emptyList()
                waiters.toList().also { waiters.clear() }
            }
            _state.update { it.copy(running = false) }
            for (w in taken + late) w.complete(RunOutcome(skipped = true))
            throw e
        } catch (e: WorkspaceError) { RunOutcome(error = e) }
        catch (e: Exception) { RunOutcome(error = WorkspaceError("server", message = e.message, cause = e)) }
        val late = synchronized(lock) {
            running = false; current = emptyList()
            val e = outcome.error; val now = clock.now()
            when {
                e == null -> clearBackoff()
                e.code == "rate_limited" -> notBefore = now + (e.retryAfterS ?: 1) * 1000
                ends(e) -> Unit
                else -> { failures += 1; backoffUntil = now + timing.syncBackoffMs.let { it[minOf(failures - 1, it.size - 1)] } }
            }
            _state.value = RunnerState(running = false, error = e?.let { if (it.internal) "server" else it.code }, failures = failures)
            // After a halt no run follows for the now() calls that came during this one: they hear why.
            if (stopped || outcome.skipped || outcome.quarantined || outcome.gone || outcome.upgrade || (e != null && ends(e))) {
                waiters.toList().also { waiters.clear() }
            } else {
                if (again) schedule(0) else if (outcome.more) schedule(timing.moreAfterMs) else if (e != null) schedule(0)
                emptyList<Waiter>()
            }
        }
        for (w in taken + late) w.complete(outcome)
    }
    private fun ends(e: WorkspaceError) =
        e.code == "signed_out" || e.code == "upgrade_required" || e.code == "paused" || (e.code == "not_found" && e.scope == "workspace")
}
// GET / requests one run may make before its pages, as the desktop's runSync allows.
private const val DETAILS_PER_RUN = 3
class WorkspaceSync(val ws: String, val store: WorkspaceStore, private val client: WorkspaceClient, scope: CoroutineScope,
    val clock: Clock = Clock.System, internal val events: SyncEvents = object : SyncEvents {}, val timing: SyncTiming = SyncTiming(),
    automatic: () -> Boolean = { true },
) {
    private val job = SupervisorJob(scope.coroutineContext[Job])
    internal val scope: CoroutineScope = CoroutineScope(scope.coroutineContext + job)
    val applier = FeedApplier(store, clock, timing); val runner = FeedRunner(this.scope, clock, timing, automatic) { runFeed() }
    val loader = RoomLoader(this); val reads = ReadFlusher(this)
    @Volatile private var detailsDue = false
    // The revision the last applied `GET /` answered under: a pass from the start begins only when it is the current one.
    @Volatile private var detailsRevision: Long? = null
    // GET / requests in start order, and the newest applied: an older answer arriving after a newer one was applied is dropped.
    private val detailsStarted = java.util.concurrent.atomic.AtomicLong()
    private val detailsLock = Any(); private var detailsApplied = 0L
    @Volatile private var trimmed = false
    @Volatile var closed = false
        private set
    fun request(reset: Boolean = true) = runner.request(reset)
    suspend fun now(reset: Boolean = true): RunOutcome = runner.now(reset)
    fun close() {
        if (closed) return
        closed = true; runner.stop()
        reads.stop(); job.cancel()
    }
    suspend fun reload() {
        val result = applier.startOver(ws); loader.onReset()
        hook { events.page(ws, result.dropped) }; detailsDue = true
        runner.request()
    }
    suspend fun details(inRun: Boolean = false): WorkspaceDetails {
        val revision = store.revision(ws); val ticket = detailsStarted.incrementAndGet()
        val t0 = clock.now(); val answer = call { get(ws) }
        val t1 = clock.now(); FeedApplier.check(answer, ws)
        // In the restore's transaction: only when no GET / that started later was applied first, as the desktop does.
        val newest = { synchronized(detailsLock) { (ticket > detailsApplied).also { if (it) detailsApplied = ticket } } }
        val result = applier.restore(ws, answer, t0, t1, revision, newest); guard()
        // A reset, restore or park came in between: dropped and asked again. One a newer answer replaced is dropped with nothing due.
        if (result.stale) detailsDue = true else if (!result.superseded) detailsRevision = result.revision
        if (result.restored || result.keyChanged) loader.onReset()
        result.dropped?.let { hook { events.page(ws, it) } }
        if (result.restored) hook { events.restored(ws) }
        if (result.keyChanged && !inRun) runner.request()
        return answer
    }
    suspend fun runFeed(): RunOutcome = try { runInner() } catch (e: WorkspaceError) {
        if (e.code == "not_found" && e.scope == "workspace") RunOutcome(gone = true)
        else if (e.code == "upgrade_required") RunOutcome(upgrade = true) else throw e
    }
    private suspend fun runInner(): RunOutcome {
        var row = store.read { getWs(ws) } ?: return RunOutcome(skipped = true)
        if (closed) return RunOutcome(skipped = true)
        // Before any request, so a start without a network trims too.
        if (!trimmed) trimmed = loader.trimIdle()
        if (row.state != FeedApplier.STATE_OK) return RunOutcome(skipped = true)
        val changed = LinkedHashSet<String>(); var installed = false
        var resets = 0; var pages = 0
        var asked = 0
        while (true) {
            // The revision before the row: a bump comes at the start of its transaction, which this read waits for.
            val revision = store.revision(ws)
            row = store.read { getWs(ws) } ?: return RunOutcome(changed = changed, gone = true)
            if (row.state != FeedApplier.STATE_OK) return RunOutcome(changed = changed, skipped = true)
            if (pages >= timing.pagesPerRun) return RunOutcome(changed = changed, pass = installed, more = true)
            // A run whose waiters stopped waiting goes on only while runs may start on their own; every page so far committed.
            if ((pages > 0 || asked > 0) && !runner.wanted()) return RunOutcome(changed = changed, pass = installed, more = true)
            // At most three GET / per run, so answers dropped again and again can't keep the run going, as the desktop does.
            if ((row.generation == null || detailsDue || (row.passing && row.cursor == null && detailsRevision != revision)) && asked < DETAILS_PER_RUN) {
                asked += 1; detailsDue = false
                try { details(inRun = true) } catch (e: WorkspaceError) { detailsDue = true; throw e }
                continue
            }
            val sent = row.cursor; val active = if (row.passing) null else loader.activeQuery()
            val page = try { call { changes(ws, after = sent, limit = timing.feedLimit, active = active?.room, roomAfter = active?.after) } }
            catch (e: WorkspaceError) {
                // Start over or a restore came in between: a late 409 or 410 speaks of the cache before it.
                if (store.revision(ws) != revision && !holds(e)) continue
                when (e.code) {
                    "reset_required" -> {
                        if (resets++ > 0) throw WorkspaceError("server", 410, message = "The feed asked for a second reset in one run.")
                        val result = applier.reset(ws, revision); guard()
                        if (result == null) { resets -= 1; continue }
                        loader.onReset(); changed += result.changed
                        hook { events.page(ws, result) }; detailsDue = true
                        continue
                    }
                    "history_regressed" -> {
                        val applied = applier.quarantine(ws, revision); guard()
                        if (!applied) continue
                        loader.onReset(); hook { events.quarantined(ws) }
                        return RunOutcome(changed = changed, quarantined = true)
                    }
                    else -> throw e
                }
            }
            FeedApplier.check(page); pages += 1
            // Null when the cursor or the revision moved meanwhile: the loop starts from the new one.
            val result = applier.apply(ws, page, sent, active?.room, revision) ?: continue
            guard(); changed += result.changed
            if (result.pass) installed = true
            if (result.evicted.isNotEmpty()) loader.onEvicted(result.evicted)
            if (result.cacheDropped.isNotEmpty()) loader.onCacheDropped(result.cacheDropped)
            if (result.rebased) loader.onRebased()
            hook { events.page(ws, result) }
            if (!page.more) break
        }
        directory(); reads.flushDue()
        loader.afterRun(); guard()
        store.tx { updateWs(ws, mapOf("syncedAt" to clock.now())) }; val outcome = RunOutcome(changed = changed, pass = installed)
        hook { events.ran(ws, outcome) }; return outcome
    }
    // Each flag, the role and the revision are read together and afresh, as the desktop does: the members reload can change my role
    // and mark the channels stale, and a load's answer must belong to the revision its role was read under.
    suspend fun directory(): Boolean {
        val (membersRevision, membersRow) = snapshot()
        var changed = loadDir(membersRow?.membersStale == true, membersRevision, { call { members(ws) } }) { replaceMembers(ws, it.members, it.more) }
        val (revision, row) = snapshot()
        if (row == null) return changed
        val fetchChannels: suspend () -> List<Channel> = { if (row.role == "guest") emptyList() else call { channels(ws) } }
        changed = loadDir(row.channelsStale, revision, fetchChannels) { replaceChannels(ws, it) } || changed
        val (blocksRevision, blocksRow) = snapshot()
        return loadDir(blocksRow?.blocksStale == true, blocksRevision, {
            try { call { blocks(ws) } } catch (e: WorkspaceError) { if (e.code != "not_found" || e.scope != null) throw e; emptyList() }
        }) { replaceBlocks(ws, it) } || changed
    }
    private suspend fun snapshot(): Pair<Long, WsRow?> = store.read { revision(ws) to getWs(ws) }
    private suspend fun <T> loadDir(stale: Boolean, revision: Long, fetch: suspend () -> T, replace: WorkspaceStore.StoreTx.(T) -> Unit): Boolean {
        if (!stale) return false
        return try {
            val got = fetch()
            store.tx { getWs(ws) != null && revision(ws) == revision && run { replace(got); true } }
        } catch (e: WorkspaceError) { if (holds(e)) throw e; false }
    }
    suspend fun removed() {
        val gone = applier.removeWorkspace(ws); runner.stop()
        reads.stop(); loader.onGone()
        if (gone) try { events.removed(ws) } catch (e: Exception) { if (e is CancellationException) throw e }
    }
    internal suspend fun <T> call(block: suspend WorkspaceClient.() -> T): T {
        guard()
        val value = try { client.block() } catch (e: WorkspaceError) {
            guard()
            when {
                e.code == "not_found" && e.scope == "workspace" -> removed()
                e.code == "upgrade_required" -> if (applier.park(ws)) hook { events.parked(ws) }
            }
            throw e
        }
        guard(); return value
    }
    internal fun guard() { if (closed) throw CancellationException("This workspace's sync was closed.") }
    internal fun holds(e: WorkspaceError) = e.code == "signed_out" || e.code == "upgrade_required" || (e.code == "not_found" && e.scope == "workspace")
    internal suspend fun hook(block: suspend () -> Unit) {
        try { block() } catch (e: Exception) { if (e is CancellationException) throw e }
        guard()
    }
    internal suspend fun requireUsable() {
        when (store.read { getWs(ws) }?.state ?: throw WorkspaceError("not_found", scope = "workspace")) {
            FeedApplier.STATE_QUARANTINED -> throw WorkspaceError("paused")
            FeedApplier.STATE_UPGRADE -> throw WorkspaceError("upgrade_required", 426)
        }
    }
    internal suspend fun usable(): Boolean = store.read { getWs(ws)?.state == FeedApplier.STATE_OK }
}