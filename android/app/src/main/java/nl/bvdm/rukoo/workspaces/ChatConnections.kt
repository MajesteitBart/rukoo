package nl.bvdm.rukoo.workspaces

import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ThreadLocalRandom
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import kotlinx.serialization.Serializable
import nl.bvdm.rukoo.account.*
import nl.bvdm.rukoo.core.*
import nl.bvdm.rukoo.core.Clock
import okhttp3.OkHttpClient

internal interface ChatAccount {
    val status: StateFlow<AccountStatus>; val sessionEnded: SharedFlow<Unit>
    fun borrowSession(): BorrowedSession?; fun sessionRefused(session: BorrowedSession)
    suspend fun refreshInfo(); fun infoAt(): Long? = null
}
internal class AccountChat(private val account: () -> AccountService) : ChatAccount {
    override val status: StateFlow<AccountStatus> get() = account().status
    override val sessionEnded: SharedFlow<Unit> get() = account().sessionEnded
    override fun borrowSession(): BorrowedSession? = account().borrowSession()
    override fun sessionRefused(session: BorrowedSession) { account().sessionRefused(session) }
    override suspend fun refreshInfo() { account().serverInfo() }
    override fun infoAt(): Long? = account().infoAt()
}
interface ChatSocket {
    val state: StateFlow<SocketState>
    fun start(); fun nudge()
    fun check(); fun close()
}
fun interface ChatSockets {
    fun open(url: String, ticket: suspend () -> SocketTicket, listener: WorkspaceSocket.Listener, scope: CoroutineScope,
        pacing: SocketPacing): ChatSocket
}
class OkHttpChatSockets(private val client: OkHttpClient, private val timing: WorkspaceSocket.Timing = WorkspaceSocket.Timing(),
    private val now: () -> Long = WorkspaceSocket.MONOTONIC,
    private val random: () -> Double = { ThreadLocalRandom.current().nextDouble() }) : ChatSockets {
    override fun open(url: String, ticket: suspend () -> SocketTicket, listener: WorkspaceSocket.Listener, scope: CoroutineScope,
        pacing: SocketPacing): ChatSocket = WorkspaceSocket(client, url, ticket, listener, scope, timing, now, random, pacing)
}
data class ChatTiming(val sync: SyncTiming = SyncTiming(), val outbox: Outbox.Timing = Outbox.Timing(),
    val listEvery: Long = 30 * MINUTE, val listResumeGap: Long = MINUTE, val infoEvery: Long = HOUR,
    // A `GET /v1/info` that failed while signed out is asked again after these, then at the hourly tick.
    val infoRetry: List<Long> = listOf(15 * SECOND, MINUTE, 5 * MINUTE),
    val resumeRunGap: Long = 5 * SECOND, val resumeSpread: Long = 10 * SECOND, val catchUpEvery: Long = MINUTE,
    val catchUpJitter: Long = 10 * SECOND, val windowCatchUpEvery: Long = 5 * MINUTE, val windowCatchUpJitter: Long = 30 * SECOND,
    val windowSockets: Int = 5, val writeRetries: Int = 3, val writeRetryWindow: Long = 30 * SECOND,
    val notifyRooms: Int = ChatAlertRules.NOTIFY_ROOMS, val workerWorkspaces: Int = 10, val socketRecheck: Long = 5 * SECOND,
    val wipeRetry: Long = MINUTE) {
    companion object {
        const val SECOND = 1_000L; const val MINUTE = 60 * SECOND
        const val HOUR = 60 * MINUTE
    }
}
// Runs [block]; a failure becomes null, except that cancelling the caller stays cancelling.
internal suspend fun <T> quietly(block: suspend () -> T): T? = try { block() } catch (e: CancellationException) {
    if (currentCoroutineContext().isActive) null else throw e
} catch (e: Exception) { null }
internal class ChatServerDiscovery(private val account: ChatAccount, private val clock: Clock, private val timing: ChatTiming,
    private val scope: CoroutineScope, private val automatic: Boolean, private val signedIn: () -> Boolean, private val hasInfo: () -> Boolean) {
    private class Attempt(val at: Long, val job: Job, @Volatile var failures: Int)
    private val attempts = ConcurrentHashMap<String, Attempt>(); private val retries = mutableMapOf<String, Job>()
    private val lock = Any()
    private val server get() = account.status.value.server; private val retryGap get() = timing.infoRetry.firstOrNull() ?: ChatTiming.MINUTE
    fun stopRetries() = synchronized(lock) { retries.values.forEach { it.cancel() }; retries.clear() }
    private fun answeredSince(attempt: Attempt): Boolean {
        if ((account.infoAt() ?: return false) < attempt.at) return false
        attempt.failures = 0; return true
    }
    fun retry() {
        if (signedIn() || !automatic) return; val attempt = attempts[server] ?: return
        if (attempt.failures > 0 && !attempt.job.isActive && !answeredSince(attempt) && clock.now() - attempt.at >= retryGap) refresh()
    }
    fun refreshIfStale(maxAge: Long = timing.infoEvery) {
        if (!signedIn() && !automatic) return
        val now = clock.now()
        attempts[server]?.let { attempt ->
            val failed = !signedIn() && attempt.failures > 0 && !answeredSince(attempt)
            if (attempt.job.isActive || now - attempt.at < (if (failed) retryGap else ChatTiming.MINUTE)) return
        }
        val at = account.infoAt()
        if (!hasInfo() || at == null || now - at >= maxAge) refresh()
    }
    private fun refresh() {
        if (!signedIn() && !automatic) return
        val target = server.takeIf { it.isNotEmpty() } ?: return
        synchronized(lock) {
            val prior = attempts[target]
            if (prior?.job?.isActive == true) return
            retries.remove(target)?.cancel()
            val job = scope.launch(start = CoroutineStart.LAZY) {
                if (server != target) return@launch
                val ok = quietly { account.refreshInfo() } != null
                answered(target, currentCoroutineContext()[Job], ok)
            }
            attempts[target] = Attempt(clock.now(), job, prior?.failures ?: 0); job.start()
        }
    }
    private fun answered(target: String, job: Job?, ok: Boolean) {
        synchronized(lock) {
            val attempt = attempts[target]?.takeIf { it.job === job } ?: return
            attempt.failures = if (ok) 0 else attempt.failures + 1
            if (ok || signedIn() || !automatic) return
            val wait = timing.infoRetry.getOrNull(attempt.failures - 1) ?: return
            retries.remove(target)?.cancel()
            retries[target] = scope.launch {
                delay(wait)
                val me = currentCoroutineContext()[Job]
                synchronized(lock) {
                    if (retries[target] !== me) return@launch
                    retries.remove(target)
                    if (!signedIn() && server == target && !answeredSince(attempt)) refresh()
                }
            }
        }
    }
}
internal class PendingWorkspaceJoin(private val file: File, private val clock: Clock, private val accountTag: () -> String?,
    private val liveTag: () -> String?, private val changed: () -> Unit) {
    @Serializable private data class Saved(val link: String, val tag: String, val at: Long)
    private data class Pending(val link: InviteLink, val tag: String, val at: Long)
    private var pending: Pending? = null
    private var loaded = false; private var offered = false
    @Synchronized fun forSession(tag: String) { load(); if (pending?.let { it.tag != tag } == true) clear() }
    @Synchronized fun settled(secret: String) { if (pending?.link?.secret == secret) clear() }
    @Synchronized fun remember(link: InviteLink) {
        val tag = accountTag() ?: return
        loaded = true; pending = Pending(link, tag, clock.now())
        offered = false; save()
        changed()
    }
    @Synchronized fun clear() {
        loaded = true
        val had = pending != null
        pending = null; offered = false
        if (had || file.exists()) save()
        if (had) changed()
    }
    @Synchronized fun available(): Boolean = current() != null && !offered
    @Synchronized fun take(): InviteLink? {
        val link = current() ?: return null
        if (offered) return null
        offered = true; changed()
        return link
    }
    private fun current(): InviteLink? {
        load()
        val p = pending ?: return null
        if (accountTag() != p.tag || liveTag() != p.tag) return null
        if (clock.now() - p.at in -MAX_AGE..MAX_AGE) return p.link
        clear()
        return null
    }
    private fun load() {
        if (loaded) return
        loaded = true; if (!file.exists()) return
        val saved = runCatching { JsonFiles.read(file, Saved.serializer(), Saved("", "", 0)) }.getOrNull() ?: return
        val link = InviteLink.parse(saved.link, devHosts = true) ?: return
        if (saved.tag.isNotEmpty()) pending = Pending(link, saved.tag, saved.at)
    }
    private fun save() {
        val p = pending
        try {
            if (p == null) { if (file.exists()) file.delete() } else {
                file.parentFile?.mkdirs()
                JsonFiles.write(file, Saved.serializer(), Saved(p.link.text, p.tag, p.at))
            }
        } catch (e: Exception) { AppLog.w("WorkspaceService", "The pending join couldn't be saved", e) }
    }
    private companion object { const val MAX_AGE = 7 * 24 * 60 * 60 * 1000L }
}
