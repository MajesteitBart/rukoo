package nl.bvdm.rukoo.workspaces

import java.util.concurrent.ThreadLocalRandom
import java.util.concurrent.TimeUnit
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import nl.bvdm.rukoo.core.AppLog
import nl.bvdm.rukoo.core.RukooJson
import okhttp3.*
import okio.ByteString

class WorkspaceSocket(client: OkHttpClient, val url: String, private val ticket: suspend () -> SocketTicket,
    private val listener: Listener, private val scope: CoroutineScope, private val timing: Timing = Timing(),
    private val now: () -> Long = MONOTONIC, private val random: () -> Double = { ThreadLocalRandom.current().nextDouble() },
    private val pacing: SocketPacing = SocketPacing()) : ChatSocket {
    interface Listener {
        fun opened() {}; fun wake() {}
        fun leaseEnded() {}; fun removed() {}
        fun parked(error: WorkspaceError) {}
    }
    data class Timing(val backoff: List<Long> = SOCKET_BACKOFF, val pingEvery: Long = 30_000, val pongTimeout: Long = 10_000,
        val quickReconnectGap: Long = 10_000, val rateLimited: Long = 60_000, val upgradeTimeout: Long = 20_000)
    private val http: OkHttpClient = client.newBuilder().connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(timing.upgradeTimeout, TimeUnit.MILLISECONDS).writeTimeout(10, TimeUnit.SECONDS)
        .callTimeout(timing.upgradeTimeout, TimeUnit.MILLISECONDS).pingInterval(0, TimeUnit.MILLISECONDS)
        .followRedirects(false).followSslRedirects(false).build()
    private val lock = Any()
    // Everything this socket launches runs here; close cancels it, so no timer or attempt outlives the socket.
    private val job = SupervisorJob(scope.coroutineContext[Job])
    private val own = CoroutineScope(scope.coroutineContext + job)
    private var closed = false // Set once by close: a closed socket doesn't connect again.
    private val _state = MutableStateFlow(SocketState.OFF)
    override val state: StateFlow<SocketState> = _state.asStateFlow()
    private var wanted = false
    private var token = 0 // Each connect gets a number; what an older ticket or socket answers is ignored.
    private var socket: WebSocket? = null; private var connectJob: Job? = null
    private val retry = Timer(); private val ping = Timer()
    private val pong = Timer()
    private var refusedOnce = false // A 401 to the upgrade gets one new ticket at once; a second in a row meets the backoff.
    private var opened = false // Whether [socket] finished its upgrade.
    @Volatile var lastDelay: Long? = null
        private set
    override fun start() {
        synchronized(lock) {
            if (closed || (wanted && _state.value != SocketState.OFF)) return
            wanted = true
            val wait = pacing.waitBeforeStart(now())
            if (wait > 0) laterLocked(wait) else connectLocked()
        }
    }
    fun stop() { synchronized(lock) { parkLocked() } }
    override fun close() {
        synchronized(lock) {
            if (closed) return; closed = true
            if (_state.value == SocketState.CONNECTING) pacing.failed(now(), random(), timing.backoff)
            parkLocked(cancel = true)
        }
        job.cancel()
    }
    override fun nudge() {
        synchronized(lock) {
            if (!wanted || closed) return
            when (_state.value) {
                SocketState.DOWN -> {
                    if (pacing.limited(now())) return
                    pacing.reset(); connectLocked()
                }
                SocketState.OPEN -> pingLocked()
                else -> Unit
            }
        }
    }
    override fun check() { synchronized(lock) { if (wanted && !closed && _state.value == SocketState.OPEN) pingLocked() } }
    private fun connectLocked() {
        if (!wanted || closed) return
        val mine = ++token
        clearTimersLocked(); closeSocketLocked(1000)
        _state.value = SocketState.CONNECTING
        connectJob = own.launch { connect(mine) }
    }
    private suspend fun connect(mine: Int) {
        val t = try { ticket() } catch (e: CancellationException) { throw e } catch (e: Exception) {
            ticketFailed(mine, e as? WorkspaceError ?: WorkspaceError("network", cause = e))
            return
        }
        synchronized(lock) {
            if (mine != token || !wanted || closed) return
            val request = try {
                Request.Builder().url(url).header("Authorization", "Ticket ${t.ticket}").header("Sec-WebSocket-Protocol", SOCKET_PROTOCOL).build()
            } catch (e: IllegalArgumentException) {
                AppLog.w(TAG, "The socket address isn't one", e); parkLocked()
                return
            }
            opened = false
            socket = http.newWebSocket(request, Handler(mine))
        }
    }
    private fun ticketFailed(mine: Int, e: WorkspaceError) {
        val parked = e.code in PARKING_ERRORS
        synchronized(lock) {
            if (mine != token || !wanted) return
            refusedOnce = false
            when {
                parked -> parkLocked()
                e.code == "rate_limited" -> limitedLocked(e.retryAfterS)
                else -> backoffLocked()
            }
        }
        if (parked) safe { listener.parked(e) }
    }
    private inner class Handler(private val mine: Int) : WebSocketListener() {
        private fun current(ws: WebSocket): Boolean = mine == token && socket === ws
        override fun onOpen(webSocket: WebSocket, response: Response) {
            synchronized(lock) {
                if (!current(webSocket)) return
                opened = true; pacing.reset()
                refusedOnce = false; lastDelay = null
                _state.value = SocketState.OPEN; schedulePingLocked()
            }
            safe { listener.opened() }
        }
        private fun received(ws: WebSocket): Boolean = synchronized(lock) { current(ws).also { if (it) pong.cancel() } }
        override fun onMessage(webSocket: WebSocket, text: String) {
            if (!received(webSocket)) return
            if (text.length > MAX_FRAME || text.toByteArray(Charsets.UTF_8).size > MAX_FRAME || text == "pong") return
            val frame = runCatching { RukooJson.parseToJsonElement(text) }.getOrNull() as? JsonObject ?: return
            if ((frame["t"] as? JsonPrimitive)?.takeIf { it.isString }?.content == "wake") safe { listener.wake() }
        }
        override fun onMessage(webSocket: WebSocket, bytes: ByteString) { received(webSocket) }
        override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
            runCatching { webSocket.close(1000, null) }; disconnected(webSocket, code)
        }
        override fun onClosed(webSocket: WebSocket, code: Int, reason: String) = disconnected(webSocket, code)
        override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) =
            disconnected(webSocket, response?.code ?: 0, response?.header("Retry-After"))
        // HTTP upgrade statuses and WebSocket close codes occupy disjoint ranges.
        private fun disconnected(ws: WebSocket, code: Int, retryAfter: String? = null) {
            synchronized(lock) {
                if (!current(ws)) return
                socket = null // A second close callback from this connection is stale.
                clearTimersLocked()
                if (!wanted) { _state.value = SocketState.OFF; return }
                when (code) {
                    401 -> if (refusedOnce) backoffLocked(afterRefusal = true) else { refusedOnce = true; connectLocked() }
                    429 -> { refusedOnce = false; limitedLocked(WorkspaceError.retryAfterSeconds(retryAfter)) }
                    CLOSE_LEASE -> if (pacing.quickReconnect(now(), timing.quickReconnectGap)) connectLocked() else backoffLocked()
                    404, 426, CLOSE_REMOVED -> parkLocked()
                    else -> backoffLocked()
                }
            }
            when (code) {
                CLOSE_LEASE -> safe(listener::leaseEnded)
                CLOSE_REMOVED, 404 -> safe(listener::removed)
                426 -> safe { listener.parked(WorkspaceError("upgrade_required", 426)) }
            }
        }
    }
    // All timer changes hold the socket lock. A cancelled job already waiting for it is stale.
    private inner class Timer {
        private var scheduled: Job? = null
        val active get() = scheduled != null
        fun cancel() { scheduled?.cancel(); scheduled = null }
        fun after(ms: Long, fire: () -> Unit) {
            cancel()
            val next = own.launch(start = CoroutineStart.LAZY) {
                delay(ms)
                synchronized(lock) {
                    if (scheduled !== coroutineContext.job) return@synchronized
                    scheduled = null; fire()
                }
            }
            scheduled = next; next.start()
        }
    }
    private fun schedulePingLocked() = ping.after(timing.pingEvery, ::pingLocked)
    private fun pingLocked() {
        val ws = socket ?: return
        if (_state.value != SocketState.OPEN) return
        ws.send("ping")
        if (!pong.active) pong.after(timing.pongTimeout, ::deadLocked)
        schedulePingLocked()
    }
    private fun deadLocked() {
        token++
        val s = socket
        socket = null; opened = false
        runCatching { s?.cancel() }; backoffLocked()
    }
    // Only consecutive upgrade 401s share a refusal streak.
    private fun backoffLocked(afterRefusal: Boolean = false) {
        if (!afterRefusal) refusedOnce = false
        laterLocked(pacing.failed(now(), random(), timing.backoff))
    }
    private fun limitedLocked(retryAfterS: Long?) {
        val wait = retryAfterS?.times(1000) ?: timing.rateLimited
        pacing.limit(now() + wait); laterLocked(wait)
    }
    private fun laterLocked(delayMs: Long) {
        clearTimersLocked(); lastDelay = delayMs
        _state.value = SocketState.DOWN
        retry.after(delayMs) {
            if (wanted && !closed && _state.value == SocketState.DOWN) {
                val remaining = pacing.limitLeft(now())
                if (remaining > 0) laterLocked(remaining) else connectLocked()
            }
        }
    }
    private fun parkLocked(cancel: Boolean = false) {
        wanted = false; token++
        connectJob?.cancel(); connectJob = null
        clearTimersLocked(); closeSocketLocked(1000, cancel)
        _state.value = SocketState.OFF
    }
    private fun clearTimersLocked() {
        retry.cancel(); ping.cancel()
        pong.cancel()
    }
    // A socket still upgrading must be cancelled because a close frame would only queue.
    private fun closeSocketLocked(code: Int, cancel: Boolean = false) {
        val s = socket ?: return
        val wasOpen = opened
        socket = null; opened = false
        runCatching { if (cancel || !wasOpen || !s.close(code, null)) s.cancel() }
    }
    private inline fun safe(block: () -> Unit) {
        try { block() } catch (e: CancellationException) { throw e } catch (e: Exception) {
            AppLog.w(TAG, "A socket listener failed", e) // The service records its own failures; the socket goes on.
        }
    }
    companion object {
        private const val TAG = "WorkspaceSocket"; private val PARKING_ERRORS = setOf("signed_out", "not_found", "forbidden", "upgrade_required")
        const val MAX_FRAME = 1024
        /** Android supplies elapsedRealtime so sleep counts toward socket deadlines. */
        val MONOTONIC: () -> Long = { System.nanoTime() / 1_000_000 }
        const val CLOSE_LEASE = 4001; const val CLOSE_REMOVED = 4003
        val SOCKET_BACKOFF: List<Long> = listOf(1_000L, 2_000L, 4_000L, 8_000L, 16_000L, 32_000L, 60_000L)
        fun backoffDelay(attempt: Int, random: Double, table: List<Long> = SOCKET_BACKOFF): Long =
            Math.round(table[attempt.coerceIn(0, table.size - 1)] * (0.5 + 0.5 * random.coerceIn(0.0, 1.0)))
        fun socketUrl(server: String, ws: String): String {
            require(WorkspaceIds.isWorkspace(ws)) { "not a workspace id" }
            val base = server.trimEnd('/')
            val scheme = when {
                base.startsWith("https://") -> "wss://" + base.removePrefix("https://")
                base.startsWith("http://") -> "ws://" + base.removePrefix("http://")
                else -> throw IllegalArgumentException("not an http address")
            }
            return "$scheme/v1/workspaces/$ws/socket"
        }
    }
}
class SocketPacing {
    private var attempt = 0 // Failed or cut-short attempts in a row, for the backoff; an open socket resets it.
    private var retryAt = Long.MIN_VALUE // When the backoff allows the next attempt. A nudge may go sooner.
    private var limitedUntil = Long.MIN_VALUE // A 429's Retry-After: no ticket or upgrade before this, whatever nudges.
    private var quickAt = Long.MIN_VALUE / 2 // The last reconnect at once after a 4001.
    @Synchronized fun waitBeforeStart(now: Long): Long = maxOf(retryAt, limitedUntil).let { if (it <= now) 0 else it - now }
    @Synchronized fun limited(now: Long): Boolean = now < limitedUntil
    @Synchronized fun limitLeft(now: Long): Long = if (now < limitedUntil) limitedUntil - now else 0
    @Synchronized fun failed(now: Long, random: Double, table: List<Long>): Long {
        val wait = WorkspaceSocket.backoffDelay(attempt, random, table)
        attempt++; retryAt = now + wait
        return wait
    }
    @Synchronized fun limit(until: Long) { limitedUntil = maxOf(limitedUntil, until) }
    @Synchronized fun reset() { attempt = 0; retryAt = Long.MIN_VALUE }
    @Synchronized fun quickReconnect(now: Long, gap: Long): Boolean {
        if (now - quickAt < gap) return false
        quickAt = now; return true
    }
}
