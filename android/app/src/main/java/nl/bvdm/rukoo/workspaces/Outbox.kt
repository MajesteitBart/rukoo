package nl.bvdm.rukoo.workspaces

import java.security.SecureRandom
import java.util.Base64
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import nl.bvdm.rukoo.core.*

/** Sending and removing messages (§3.8): a row is written before anything goes out and every attempt sends the same bytes and
 * operation ID; only [resend] SEND on `held/unknown` makes a new ID for a message that might have arrived. */
class Outbox(private val store: WorkspaceStore, private val client: WorkspaceClient, private val scope: CoroutineScope,
    private val hooks: Hooks = object : Hooks {}, private val timing: Timing = Timing(), private val now: () -> Long = System::currentTimeMillis,
    private val newId: (Long) -> String = Uuid7::next, private val automatic: () -> Boolean = { true }) {
    interface Hooks {
        suspend fun restored(ws: String, details: WorkspaceDetails) {}
        fun removed(ws: String) {}; fun upgrade(ws: String) {}
    }
    /** §3.19 in ms: SEND_BACKOFF (the last step repeats), CLOCK_MAX_AGE (6 h), and the wait of a `429` without `Retry-After`. */
    data class Timing(val sendBackoff: List<Long> = listOf(2_000L, 5_000L, 15_000L, 30_000L, 60_000L), val clockMaxAge: Long = 6L * 60 * 60 * 1000,
        val roomsInFlight: Int = 2, val rateLimited: Long = 60_000)
    data class Sent(val ws: String, val room: String, val local: String, val messageId: String, val seq: Long)
    private val lock = Any()
    private val inFlight = HashSet<String>(); private val synced = HashSet<String>()
    private val busy = MutableStateFlow(0); private var wakeJob: Job? = null
    @Volatile private var closed = false; private val _sent = MutableSharedFlow<Sent>(extraBufferCapacity = 64)
    val sent: SharedFlow<Sent> = _sent.asSharedFlow()
    suspend fun enqueue(ws: String, room: String, root: String?, text: String, mentions: List<Mention>): String {
        validate(text, mentions, root); val local = newLocal()
        try { store.tx {
            val w = getWs(ws) ?: throw WorkspaceError("not_found", scope = "workspace")
            when (w.state) { "quarantined" -> throw WorkspaceError("paused"); "upgrade" -> throw WorkspaceError("upgrade_required") }
            val me = w.me; val generation = w.generation
            if (me == null || generation == null) throw WorkspaceError("network", message = "The workspace hasn't loaded yet.")
            val r = getRoom(ws, room) ?: throw WorkspaceError("not_found", scope = "conversation")
            if (r.archived) throw WorkspaceError("archived")
            // Strictly later than the room's last row, so two sends in one millisecond keep their order.
            val last = sql.long("SELECT COALESCE(MAX(createdAt), 0) FROM outbox WHERE ws = ? AND room = ?", ws, room)
            insertOutbox(OutboxRow(local, ws, room, me, r.grantId, generation, text, mentions, root, createdAt = maxOf(now(), last + 1)))
        } } catch (e: Exception) {
            if (e is CancellationException || e is WorkspaceError) throw e
            throw WorkspaceError("not_saved", message = "Rukoo couldn't save this message on the phone.", cause = e)
        }
        kick(ws); return local
    }
    suspend fun resend(local: String, mode: ResendMode) {
        val row = store.tx {
            val r = getOutbox(local) ?: throw WorkspaceError("not_found")
            fun room() = getRoom(r.ws, r.room) ?: throw WorkspaceError("not_found", scope = "conversation")
            val fields: Map<String, Any?> = when {
                mode == ResendMode.SEND && r.state == HELD && r.reason == "stale_grant" -> mapOf("grantId" to room().grantId)
                mode == ResendMode.SEND && r.state == HELD && r.reason == "unknown" -> {
                    val grant = room().grantId; val w = getWs(r.ws) ?: throw WorkspaceError("not_found", scope = "workspace")
                    mapOf("operationId" to null, "grantId" to grant, "generation" to (w.generation ?: r.generation))
                }
                mode == ResendMode.RETRY && r.state == FAILED && r.reason == "quota" -> emptyMap()
                mode == ResendMode.WITHOUT_MENTIONS && r.state == FAILED && r.reason == "mentions" ->
                    mapOf("mentions" to emptyList<Mention>(), "operationId" to null)
                else -> throw WorkspaceError("invalid", field = "mode", message = "$mode doesn't answer ${r.state}/${r.reason}")
            }
            updateOutbox(local, fields + mapOf("state" to QUEUED, "reason" to null, "attempts" to 0, "nextAt" to 0L))
            deleteMeta(limitKey(local)); r
        }
        kick(row.ws)
    }
    suspend fun discard(local: String) {
        val ws = store.tx { getOutbox(local).also { deleteOutbox(local); deleteMeta(limitKey(local)) }?.ws }
        if (ws != null) kick(ws)
    }
    suspend fun redact(ws: String, room: String, message: String) {
        try { client.redact(ws, room, message) } catch (e: WorkspaceError) { workspaceAnswer(ws, e); throw e }
        store.tx { addTombstones(ws, listOf(message)); redact(ws, listOf(message)) }
    }
    suspend fun start() = store.tx {
        for (local in sql.query("SELECT local FROM outbox WHERE state = 'sending'") { it.text(0) }) updateOutbox(local, mapOf("state" to QUEUED))
        sql.exec("DELETE FROM meta WHERE key LIKE ? AND substr(key, ?) NOT IN (SELECT local FROM outbox)", "$LIMITED%", LIMITED.length + 1); Unit
    }
    fun synced(ws: String) { synchronized(lock) { synced += ws }; kick(ws) }
    fun forget(ws: String) { synchronized(lock) { synced -= ws } }
    fun kick(ws: String? = null, retryNow: Boolean = false) {
        if (!closed) scope.launch { if (retryNow) runCatching { retryNow(ws) }; pump() }
    }
    suspend fun flush(budgetMs: Long): Boolean {
        withTimeoutOrNull(budgetMs) {
            while (!closed && automatic()) {
                pump(); busy.first { it == 0 }
                val ready = synchronized(lock) { synced.toSet() }
                if (store.read { nextDue(now(), DUE_LIMIT) }.none { it.ws in ready }) break
            }
        }
        return store.read { sql.long("SELECT COUNT(*) FROM outbox WHERE state IN ('queued', 'sending')") } == 0L
    }
    suspend fun unsent(): Int = store.read { countUnsent() }
    fun close() {
        closed = true
        synchronized(lock) { wakeJob?.cancel(); wakeJob = null }
    }
    // A row a 429 holds keeps its wait: the hold is on disk, so it outlasts the process as its Retry-After does.
    private suspend fun retryNow(ws: String?) = store.tx {
        val rows = sql.query("SELECT local FROM outbox WHERE state = 'queued' AND nextAt > ?${if (ws != null) " AND ws = ?" else ""}",
            *(if (ws != null) arrayOf<Any?>(now(), ws) else arrayOf<Any?>(now()))) { it.text(0) }
        for (local in rows) {
            val held = getMeta(limitKey(local))?.toLongOrNull()
            if (held == null || held <= now()) updateOutbox(local, mapOf("nextAt" to 0L))
        }
    }
    private suspend fun pump() {
        // Without the foreground or the worker's window nothing starts, a backoff's timer included: a resume or the worker's flush does.
        if (closed || !automatic()) return
        val due = recoverUnlessCancelled({ return }) { store.read { nextDue(now(), DUE_LIMIT) } }
        synchronized(lock) {
            for (row in due) {
                if (closed || inFlight.size >= timing.roomsInFlight) break
                val key = "${row.ws}/${row.room}"
                if (row.ws !in synced || !inFlight.add(key)) continue
                busy.update { it + 1 }
                scope.launch {
                    try { attempt(row.local) } catch (e: Exception) {
                        if (e is CancellationException) throw e
                        // Back to the queue with the next backoff; when even that fails, wait a step so the row doesn't rerun at once.
                        AppLog.w(TAG, "A send stopped", e)
                        if (!unstick(row.local)) delay(backoff(1))
                    } finally {
                        synchronized(lock) { inFlight -= key }; busy.update { it - 1 }
                        if (!closed) scope.launch { pump() }
                    }
                }
            }
        }
        scheduleWake()
    }
    private suspend fun unstick(local: String): Boolean = if (closed) true else recoverUnlessCancelled({
        AppLog.w(TAG, "A stopped send stays as it was until the next start", it); false
    }) {
        store.tx {
            val r = getOutbox(local)
            if (r != null && (r.state == SENDING || r.state == QUEUED)) {
                updateOutbox(local, mapOf("state" to QUEUED, "attempts" to r.attempts + 1, "nextAt" to now() + backoff(r.attempts + 1)))
            }
        }
        true
    }
    private suspend fun scheduleWake() {
        val at = orNullUnlessCancelled { store.read { sql.one("""SELECT MIN(o.nextAt) FROM outbox o JOIN ws w ON w.id = o.ws
                       WHERE w.state = 'ok' AND o.state = 'queued' AND o.nextAt > ?
                         AND NOT EXISTS (SELECT 1 FROM outbox p WHERE p.ws = o.ws AND p.room = o.room
                                         AND (p.createdAt < o.createdAt OR (p.createdAt = o.createdAt AND p.local < o.local)))""", now(),
        ) { it.longOrNull(0) } } }
        synchronized(lock) {
            wakeJob?.cancel(); wakeJob = null
            if (at == null || closed) return
            val wait = at - now()
            if (wait > 0) wakeJob = scope.launch { delay(wait); pump() }
        }
    }
    private suspend fun attempt(local: String) {
        var row = store.read { getOutbox(local) } ?: return
        if (closed || row.state != QUEUED || row.nextAt > now()) return
        if (row.reason == LOOKUP && row.operationId != null) return lookup(row)
        if (row.reason == LOOKUP) {
            // Marked for lookup before it ever got an ID: it never went out. It takes the workspace's generation now.
            val marked = row
            row = store.tx {
                val r = getOutbox(local)
                if (r == null || r.state != QUEUED || r.reason != LOOKUP || r.operationId != null) return@tx null
                updateOutbox(local, mapOf("reason" to null, "generation" to (getWs(marked.ws)?.generation ?: marked.generation)))
                getOutbox(local)
            } ?: return
        }
        val fields: Map<String, Any?> = if (row.operationId != null) emptyMap() else {
            val offset = clock(row, force = false) ?: return; mapOf("operationId" to newId(now() + offset))
        }
        post(claim(row, fields) ?: return, clockRetried = false)
    }
    private suspend fun claim(row: OutboxRow, fields: Map<String, Any?>): OutboxRow? = store.tx {
        val r = getOutbox(row.local)
        if (r == null || r.state != row.state || r.operationId != row.operationId || r.reason != row.reason ||
            (r.state != QUEUED && r.state != SENDING) || getWs(row.ws)?.state != "ok") return@tx null
        updateOutbox(row.local, fields + ("state" to SENDING)); getOutbox(row.local)
    }
    private suspend fun post(row: OutboxRow, clockRetried: Boolean) {
        val body = SendBody(row.operationId!!, row.grantId, row.generation, row.text, row.mentions, row.root)
        val ack = answer({ refused(row, it, clockRetried) }) { client.post(row.ws, row.room, body) } ?: return
        if (acked(ack.messageId, ack.seq)) delivered(row, ack.messageId, ack.seq, visible = true)
        else waitOrPark(row, WorkspaceError("server", message = "the send answer isn't one"), reason = null)
    }
    private suspend inline fun <T> answer(refused: (WorkspaceError) -> Unit, request: () -> T): T? =
        try { request().takeUnless { closed } } catch (e: WorkspaceError) { if (!closed) refused(e); null }
    private suspend fun refused(row: OutboxRow, e: WorkspaceError, clockRetried: Boolean) {
        when (e.code) {
            "stale_grant" -> settle(row, HELD, "stale_grant")
            "submission_expired" -> lookup(row)
            "stale_generation" -> staleGeneration(row)
            "operation_conflict" -> { AppLog.w(TAG, "The server refused an operation ID it had seen with another message"); settle(row, FAILED, "conflict") }
            "archived", "quota" -> settle(row, FAILED, e.code)
            "forbidden" -> settle(row, FAILED, "no_access")
            "invalid" -> when (e.field) {
                "mentions" -> settle(row, FAILED, "mentions")
                // The app replies only to top-level messages, so a refused root was removed.
                "root" -> settle(row, FAILED, "root_removed")
                // Ahead of the server's clock: a 400 means the ID never committed, so one new ID from a measured clock is safe.
                "operationId" -> if (clockRetried) settle(row, FAILED, "invalid") else {
                    val offset = clock(row, force = true) ?: run {
                        store.tx { if (still(row) != null) updateOutbox(row.local, mapOf("operationId" to null, "state" to QUEUED)) }; return
                    }
                    post(claim(row, mapOf("operationId" to newId(now() + offset))) ?: return, clockRetried = true)
                }
                else -> settle(row, FAILED, "invalid")
            }
            // An unlisted 4xx won't change by resending, and waiting for it forever blocks the room without offering Discard.
            else -> if (permanent(e)) settle(row, FAILED, if (e.status == 403) "no_access" else "invalid") else waitOrPark(row, e, reason = null)
        }
    }
    private fun permanent(e: WorkspaceError): Boolean = e.status in 400..499 && e.status !in RETRIED_4XX
    private suspend fun waitOrPark(row: OutboxRow, e: WorkspaceError, reason: String?, asked: Asked? = null) {
        when {
            e.code == "not_found" && e.scope == "workspace" -> { requeue(row, reason, asked = asked); hooks.removed(row.ws) }
            e.code == "not_found" -> settle(row, FAILED, "no_access", asked)
            e.code == "upgrade_required" -> { requeue(row, reason, nextAt = row.nextAt, attempts = row.attempts, asked = asked); workspaceAnswer(row.ws, e) }
            e.code == "rate_limited" -> {
                val until = now() + (e.retryAfterS?.times(1000) ?: timing.rateLimited)
                requeue(row, reason, nextAt = until, attempts = row.attempts, asked = asked, limited = true)
            }
            else -> requeue(row, reason, asked = asked)
        }
    }
    private suspend fun workspaceAnswer(ws: String, e: WorkspaceError) {
        when {
            // Parked as the feed does: the revision goes up in the same transaction, so answers on their way are dropped.
            e.code == "upgrade_required" -> { FeedApplier(store).park(ws); hooks.upgrade(ws) }
            e.code == "not_found" && e.scope == "workspace" -> hooks.removed(ws)
        }
    }
    private suspend fun lookup(row: OutboxRow) {
        val op = row.operationId ?: return
        if (store.read { getWs(row.ws) }?.state != "ok") {
            if (row.state == SENDING) store.tx { if (still(row) != null) updateOutbox(row.local, TO_LOOKUP) }
            return
        }
        // The answer belongs to the cache revision the lookup started under (§3.6) as well as to its generation.
        val asked = store.read { Asked(getWs(row.ws)?.generation, revision(row.ws)) }
        val found = try { client.operation(row.ws, row.room, op) } catch (e: WorkspaceError) {
            if (closed) return
            when {
                e.code == "not_found" && e.scope == "conversation" -> settle(row, FAILED, "no_access", asked)
                e.status == 403 -> settle(row, FAILED, "no_access", asked)
                permanent(e) -> settle(row, HELD, "unknown", asked)
                else -> waitOrPark(row, e, LOOKUP, asked)
            }
            return relook(row, asked)
        }
        if (closed) return
        when {
            found == null -> settle(row, HELD, "unknown", asked)
            !acked(found.messageId, found.seq) -> waitOrPark(row, WorkspaceError("server", message = "the lookup answer isn't one"), LOOKUP, asked)
            else -> delivered(row, found.messageId, found.seq, found.visible, asked)
        }
        relook(row, asked)
    }
    // A lookup's answer was dropped because the revision moved: a row left `sending` waits as a lookup instead of blocking its room.
    private suspend fun relook(row: OutboxRow, asked: Asked) {
        if (row.state == SENDING) store.tx { if (revision(row.ws) != asked.revision && still(row) != null) updateOutbox(row.local, TO_LOOKUP) }
    }
    private suspend fun staleGeneration(row: OutboxRow) {
        val details = answer({ waitOrPark(row, it, LOOKUP) }) { measure(row.ws) } ?: return
        if (details.workspace.generation != store.read { getWs(row.ws)?.generation }) hooks.restored(row.ws, details)
        store.tx { if (still(row) != null) updateOutbox(row.local, TO_LOOKUP) }
    }
    private suspend fun clock(row: OutboxRow, force: Boolean): Long? {
        if (!force) store.read {
            val at = getMeta(CLOCK_AT)?.toLongOrNull(); val offset = getMeta(CLOCK_OFFSET)?.toLongOrNull()
            if (at != null && offset != null && now() - at in 0..timing.clockMaxAge) offset else null
        }?.let { return it }
        val asked = store.read { Asked(getWs(row.ws)?.generation) }
        val details = answer({ waitOrPark(row, it, row.reason, asked) }) { measure(row.ws) } ?: return null
        val stored = store.read { getWs(row.ws)?.generation }
        if (stored != null && details.workspace.generation != stored) {
            hooks.restored(row.ws, details)
            store.tx { if (row.state == SENDING && still(row) != null) updateOutbox(row.local, mapOf("state" to QUEUED)) }; return null
        }
        return store.read { getMeta(CLOCK_OFFSET)?.toLongOrNull() }
    }
    private suspend fun measure(ws: String): WorkspaceDetails {
        val t0 = now(); val details = client.get(ws)
        val t1 = now()
        store.tx { setMeta(CLOCK_OFFSET, (details.workspace.time - (t0 + t1) / 2).toString()); setMeta(CLOCK_AT, t1.toString()) }
        return details
    }
    private class Asked(val generation: String?, val revision: Long? = null)
    /** The row as it stands when still the one the request left: state and operation ID, and for `queued` reason and generation. */
    private fun WorkspaceStore.StoreTx.still(row: OutboxRow, asked: Asked? = null): OutboxRow? {
        val r = getOutbox(row.local) ?: return null
        if (r.state != row.state || r.operationId != row.operationId) return null
        if (r.state == QUEUED && (r.reason != row.reason || getWs(row.ws)?.generation != asked?.generation)) return null
        if (asked?.revision != null && revision(row.ws) != asked.revision) return null
        return r
    }
    private suspend fun delivered(row: OutboxRow, messageId: String, seq: Long, visible: Boolean, asked: Asked? = null) {
        val done = store.tx {
            if (still(row, asked) == null) return@tx false
            deleteOutbox(row.local); deleteMeta(limitKey(row.local))
            val room = getRoom(row.ws, row.room) ?: return@tx true
            if (room.hi != null && seq == room.hi + 1) appendEvents(row.ws, row.room, listOf(WireEvent(seq, messageId, WireEvent.MESSAGE_POSTED, row.actor,
                now() + (getMeta(CLOCK_OFFSET)?.toLongOrNull() ?: 0L), row.root, row.text, row.mentions, redacted = !visible)))
            val head = maxOf(room.head, seq); val readLocal = maxOf(room.readLocal, seq)
            val fields = mutableMapOf<String, Any?>("head" to head, "read" to maxOf(room.read, seq), "readLocal" to readLocal,
                "readSent" to maxOf(room.readSent, seq))
            if (readLocal >= head) { fields["unread"] = 0; fields["mentions"] = 0 }
            setRoomFields(row.ws, row.room, fields); true
        }
        if (done) _sent.tryEmit(Sent(row.ws, row.room, row.local, messageId, seq))
    }
    private suspend fun transition(row: OutboxRow, asked: Asked?, fields: Map<String, Any?>, limitedUntil: Long? = null) = store.tx {
        if (still(row, asked) == null) return@tx
        updateOutbox(row.local, fields)
        if (limitedUntil == null) deleteMeta(limitKey(row.local)) else setMeta(limitKey(row.local), limitedUntil.toString())
    }
    private suspend fun settle(row: OutboxRow, state: String, reason: String, asked: Asked? = null) =
        transition(row, asked, mapOf("state" to state, "reason" to reason))
    private suspend fun requeue(row: OutboxRow, reason: String?, nextAt: Long = now() + backoff(row.attempts + 1), attempts: Int = row.attempts + 1,
        asked: Asked? = null, limited: Boolean = false,
    ) = transition(row, asked, mapOf("state" to QUEUED, "reason" to reason, "nextAt" to nextAt, "attempts" to attempts), nextAt.takeIf { limited })
    private fun acked(messageId: String, seq: Long): Boolean = WorkspaceIds.isEvent(messageId) && seq >= 1
    private fun backoff(attempts: Int): Long = timing.sendBackoff.let { it[(attempts - 1).coerceIn(0, it.size - 1)] }
    private fun validate(text: String, mentions: List<Mention>, root: String?) {
        if (text.isBlank()) throw WorkspaceError("invalid", field = "text", message = "A message needs text.")
        // A lone surrogate would go out as '?', one byte where the mentions counted three; desktop refuses it too.
        if (!Utf8Offsets.isWellFormed(text)) throw WorkspaceError("invalid", field = "text", message = "The message has a broken character.")
        if (Utf8Offsets.utf8Length(text) > TEXT_BYTES) throw WorkspaceError("invalid", field = "text", message = "The message is too long.")
        if (!Utf8Offsets.isValid(text, mentions)) throw WorkspaceError("invalid", field = "mentions")
        if (root != null && !WorkspaceIds.isEvent(root)) throw WorkspaceError("invalid", field = "root")
    }
    companion object {
        private const val TAG = "Outbox"
        const val QUEUED = "queued"; const val SENDING = "sending"
        const val HELD = "held"; const val FAILED = "failed"
        const val LOOKUP = "lookup"
        const val CLOCK_OFFSET = "clockOffset"; const val CLOCK_AT = "clockAt"
        private const val LIMITED = "outboxLimited:"
        private fun limitKey(local: String) = LIMITED + local
        private val TO_LOOKUP = mapOf("state" to QUEUED, "reason" to LOOKUP, "nextAt" to 0L)
        private const val DUE_LIMIT = 64
        private val RETRIED_4XX = setOf(401, 404, 408, 426, 429)
        private val random = SecureRandom()
        private fun newLocal(): String = ByteArray(16).also(random::nextBytes).let { Base64.getUrlEncoder().withoutPadding().encodeToString(it) }
        fun pending(rows: List<OutboxRow>): List<Pending> {
            val stopped = HashSet<String>()
            return rows.sortedWith(compareBy({ it.createdAt }, { it.local })).map { r ->
                val key = "${r.ws}/${r.room}"
                val state = if (key in stopped) PendingState.WAITING else when (r.state) {
                    HELD -> PendingState.HELD; FAILED -> PendingState.FAILED; SENDING -> PendingState.SENDING; else -> PendingState.QUEUED
                }
                if (r.state == HELD || r.state == FAILED) stopped += key
                Pending(r.local, r.ws, r.room, r.root, r.text, r.mentions, state, r.reason, r.nextAt, r.createdAt)
            }
        }
    }
}
/** Operation IDs: UUIDv7 with the layout of contract §3.8, the same on both apps. */
object Uuid7 {
    const val MAX_MS = (1L shl 48) - 1
    private val UUID = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")
    private val random = SecureRandom()
    private const val HEX = "0123456789abcdef"
    fun next(ms: Long): String = format(ms, ByteArray(10).also(random::nextBytes))
    fun format(ms: Long, r: ByteArray): String {
        require(ms in 0..MAX_MS) { "milliseconds outside 48 bits" }; require(r.size == 10) { "10 random bytes" }
        val b = ByteArray(16)
        for (i in 0 until 6) b[i] = (ms ushr (8 * (5 - i))).toByte()
        b[6] = (0x70 or (r[0].toInt() and 0x0f)).toByte(); b[7] = r[1]
        b[8] = (0x80 or (r[2].toInt() and 0x3f)).toByte()
        for (i in 9 until 16) b[i] = r[i - 6]
        val hex = buildString(32) { for (x in b) append(HEX[(x.toInt() ushr 4) and 0xf]).append(HEX[x.toInt() and 0xf]) }
        return "${hex.substring(0, 8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20)}"
    }
    fun isValid(id: String?): Boolean = id != null && UUID.matches(id)
    fun timeOf(id: String): Long? = if (isValid(id)) id.replace("-", "").substring(0, 12).toLong(16) else null
}
data class MentionSpan(val start: Int, val end: Int, val actor: String)
/** Mentions between the composer's UTF-16 indices and the wire's UTF-8 byte offsets; the rule names are those of §3.17. */
object Utf8Offsets {
    const val SPLIT_CHARACTER = "split_character"; const val OUT_OF_ORDER = "out_of_order"
    const val OVERLAP = "overlap"; const val PAST_END = "past_end"
    const val EMPTY = "empty"; const val TOO_MANY = "too_many"
    const val BAD_ACTOR = "bad_actor"
    private fun pairAt(text: String, i: Int) = text[i].isHighSurrogate() && i + 1 < text.length && text[i + 1].isLowSurrogate()
    /** The byte offset before every UTF-16 index, `text.length + 1` of them; -1 inside a surrogate pair. */
    fun byteOffsets(text: String): IntArray {
        val out = IntArray(text.length + 1); var bytes = 0
        var i = 0
        while (i < text.length) {
            out[i] = bytes; val pair = pairAt(text, i)
            if (pair) out[i + 1] = -1
            bytes += if (pair) 4 else if (text[i].code < 0x80) 1 else if (text[i].code < 0x800) 2 else 3
            i += if (pair) 2 else 1
        }
        out[text.length] = bytes; return out
    }
    fun utf8Length(text: String): Int = byteOffsets(text)[text.length]
    fun isWellFormed(text: String): Boolean {
        var i = 0
        while (i < text.length) if (pairAt(text, i)) i += 2 else if (text[i].isSurrogate()) return false else i += 1
        return true
    }
    fun toWire(text: String, spans: List<MentionSpan>): List<Mention> {
        val offsets = byteOffsets(text); val out = ArrayList<Mention>()
        var lastEnd = -1
        for (s in spans.sortedWith(compareBy({ it.start }, { it.end }))) {
            if (out.size == MENTION_LIMIT) break
            if (s.start < 0 || s.end <= s.start || s.end > text.length || !WorkspaceIds.isMember(s.actor)) continue
            val start = offsets[s.start]; val end = offsets[s.end]
            if (start < 0 || end < 0 || s.start < lastEnd) continue
            out += Mention(s.actor, start, end); lastEnd = s.end
        }
        return out
    }
    fun fromWire(text: String, mentions: List<Mention>): List<MentionSpan> {
        val index = byteToIndex(byteOffsets(text), text.length); val out = ArrayList<MentionSpan>()
        var lastEnd = -1
        for (m in mentions.take(MENTION_LIMIT)) {
            if (!WorkspaceIds.isMember(m.actor) || m.end <= m.start || m.start < 0) continue
            val start = index[m.start] ?: continue; val end = index[m.end] ?: continue
            if (m.start < lastEnd) continue
            out += MentionSpan(start, end, m.actor); lastEnd = m.end
        }
        return out
    }
    fun violations(text: String, mentions: List<Mention>): Set<String> {
        val offsets = byteOffsets(text); val length = offsets[text.length]
        val index = byteToIndex(offsets, text.length); val broken = LinkedHashSet<String>()
        if (mentions.size > MENTION_LIMIT) broken += TOO_MANY
        var prev: Mention? = null
        for (m in mentions) {
            if (!WorkspaceIds.isMember(m.actor)) broken += BAD_ACTOR
            if (m.end <= m.start) broken += EMPTY
            if (m.start < 0 || m.end < 0 || m.start > length || m.end > length) broken += PAST_END
            if ((m.start in 0..length && m.start !in index) || (m.end in 0..length && m.end !in index)) broken += SPLIT_CHARACTER
            prev?.let { p -> if (m.start < p.start) broken += OUT_OF_ORDER else if (m.start < p.end) broken += OVERLAP }; prev = m
        }
        return broken
    }
    fun isValid(text: String, mentions: List<Mention>): Boolean = violations(text, mentions).isEmpty()
    private fun byteToIndex(offsets: IntArray, length: Int): Map<Int, Int> {
        val out = HashMap<Int, Int>(length + 1)
        for (i in 0..length) if (offsets[i] >= 0) out[offsets[i]] = i
        return out
    }
}