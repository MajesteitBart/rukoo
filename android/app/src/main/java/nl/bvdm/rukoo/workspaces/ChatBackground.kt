package nl.bvdm.rukoo.workspaces

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import androidx.lifecycle.*
import androidx.work.*
import java.util.concurrent.ThreadLocalRandom
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import nl.bvdm.rukoo.appContainer
import nl.bvdm.rukoo.core.AppLog
import nl.bvdm.rukoo.core.recoverUnlessCancelled

class ChatBackground(private val context: Context, private val scope: CoroutineScope, private val service: () -> WorkspaceService,
    private val phoneTools: Flow<Boolean>, private val networkBack: () -> Unit = {}) {
    @Volatile private var started = false
    private val network = DefaultNetwork<Network>()
    fun start() {
        if (started) return; started = true
        scope.launch(Dispatchers.Main) {
            ProcessLifecycleOwner.get().lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
                val chat = service(); chat.resumed()
                try {
                    while (true) { delay(catchUpDelay(chat.timing)); chat.catchUp() }
                } finally { chat.paused() }
            }
        }
        // hasWorkspaces stays silent until the service followed the account, so a process WorkManager started for
        // ChatSyncWorker doesn't cancel that worker on the empty first state, and an app start keeps the work's schedule.
        scope.launch(Dispatchers.Default) { service().hasWorkspaces.collect { schedule(it) } }
        watchNetwork()
        scope.launch(Dispatchers.Default) { windowWanted(phoneTools, network.state, NETWORK_SETTLE).collect { service().stayConnected(it) } }
    }
    fun schedule(hasWorkspaces: Boolean) {
        val work = try { WorkManager.getInstance(context) } catch (e: IllegalStateException) {
            AppLog.w(TAG, "WorkManager unavailable", e); return
        }
        if (!hasWorkspaces) { work.cancelUniqueWork(ChatSyncWorker.WORK_NAME); return }
        val request = PeriodicWorkRequestBuilder<ChatSyncWorker>(15, TimeUnit.MINUTES)
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()).build()
        work.enqueueUniquePeriodicWork(ChatSyncWorker.WORK_NAME, ExistingPeriodicWorkPolicy.KEEP, request)
    }
    private fun watchNetwork() {
        val connectivity = context.getSystemService(ConnectivityManager::class.java)
        if (connectivity == null) {
            network.unwatched(); AppLog.w(TAG, "No connectivity service: Phone tools' window stays closed")
            return
        }
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                this@ChatBackground.network.available(network)
                networkBack()
                if (ProcessLifecycleOwner.get().lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) service().nudge()
            }
            override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) {
                val ok = capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
                    capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_SUSPENDED)
                if (this@ChatBackground.network.capabilities(network, ok)) service().networkMoved()
            }
            override fun onBlockedStatusChanged(network: Network, blocked: Boolean) {
                if (this@ChatBackground.network.blocked(network, blocked)) service().networkMoved()
            }
            override fun onLost(network: Network) { this@ChatBackground.network.lost(network) }
        }
        try {
            connectivity.registerDefaultNetworkCallback(callback)
        } catch (e: RuntimeException) {
            // Too many callbacks or no permission: the foreground's 60 s runs still catch up; the window stays closed.
            network.unwatched(); AppLog.w(TAG, "No network callback: Phone tools' window stays closed", e)
        }
    }
    internal data class NetState(val usable: Boolean = false, val pending: Boolean = false, val losses: Int = 0)
    internal class DefaultNetwork<N : Any> {
        private val _state = MutableStateFlow(NetState())
        val state: StateFlow<NetState> = _state.asStateFlow()
        private var watched = true; private var current: N? = null
        private var capable: Boolean? = null; private var blocked: Boolean? = null
        // The network the current usable stretch was last usable on, or null after a loss: for telling a handoff.
        private var usableOn: N? = null
        private var losses = 0
        @Synchronized fun available(network: N) { if (watched && network != current) switchTo(network) }
        @Synchronized fun capabilities(network: N, ok: Boolean): Boolean {
            if (!watched || network != current) return false
            capable = ok; return report()
        }
        @Synchronized fun blocked(network: N, blocked: Boolean): Boolean {
            if (!watched || network != current) return false
            this.blocked = blocked; return report()
        }
        @Synchronized fun lost(network: N) { if (watched && network == current) switchTo(null) }
        @Synchronized fun unwatched() {
            watched = false; current = null
            report()
        }
        private fun switchTo(network: N?) {
            current = network
            capable = null; blocked = null
            report()
        }
        private fun report(): Boolean {
            val net = current?.takeIf { watched }
            val pending = net != null && (capable == null || blocked == null)
            val now = net?.takeIf { capable == true && blocked == false }
            val handoff = now != null && usableOn != null && usableOn != now
            when {
                now != null -> usableOn = now
                // A new default that hasn't reported both keeps the stretch open, for telling a handoff.
                pending -> Unit
                usableOn != null -> { usableOn = null; losses++ }
            }
            _state.value = NetState(usable = now != null, pending = pending, losses = losses)
            return handoff
        }
    }
    companion object {
        private const val TAG = "ChatBackground"; const val NETWORK_SETTLE = 5_000L
        fun catchUpDelay(timing: ChatTiming, random: Double = ThreadLocalRandom.current().nextDouble()): Long =
            timing.catchUpEvery + Math.round((random * 2 - 1) * timing.catchUpJitter)
        internal fun windowWanted(phoneTools: Flow<Boolean>, network: Flow<NetState>, settle: Long): Flow<Boolean> = channelFlow {
            var openAt: Int? = null // The loss count the window opened at, or null while it is closed.
            combine(phoneTools, network) { tools, net -> tools to net }.distinctUntilChanged().collectLatest { (tools, net) ->
                val at = openAt
                when {
                    tools && net.usable -> {
                        if (at == net.losses) return@collectLatest
                        if (at != null) { openAt = null; send(false) }
                        delay(settle)
                        openAt = net.losses
                        send(true)
                    }
                    tools && net.pending && at != null -> {
                        delay(settle)
                        openAt = null; send(false)
                    }
                    else -> { openAt = null; send(false) }
                }
            }
        }.distinctUntilChanged()
    }
}
class ChatSyncWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        recoverUnlessCancelled({ e -> AppLog.w(TAG, "Background chat catch-up failed", e) }) {
            val container = applicationContext.appContainer
            // Workspaces a push wake named run first, and a wake that comes in meanwhile makes it run once more.
            container.push.catchUpRounds { first ->
                val caught = mutableSetOf<String>()
                val ran = container.workspaces.backgroundCatchUp(BUDGET_MS, first) { caught += it }
                AppLog.i(TAG, if (ran == null) "Chat catch-up skipped: no team chat session" else "Chat catch-up ran $ran workspaces")
                caught
            }
            container.push.run()
        }
        return Result.success()
    }
    companion object {
        private const val TAG = "ChatSyncWorker"; const val WORK_NAME = "rukoo-chat-sync"
        const val BUDGET_MS = 60_000L

        /** The one-time work a push wake starts. */
        const val PUSH_WORK = "rukoo-chat-push"

        /**
         * Runs the catch-up now, for a push wake: expedited while Android gives Rukoo the quota, as it does for a few
         * seconds after a distributor delivered a high-priority message, else as soon as it can. A run that is going
         * on is never cancelled: a newer wake queues one more run after it, and the run going on sees the wake too
         * (ChatPush.catchUpRounds).
         */
        fun runNow(context: Context) {
            val request = OneTimeWorkRequestBuilder<ChatSyncWorker>()
                .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .build()
            try {
                val work = WorkManager.getInstance(context)
                // A run still waiting to start takes every wake that came before it (ChatPush keeps them), so a steady
                // stream of wakes queues one run, not one per wake.
                val queued = work.getWorkInfosForUniqueWork(PUSH_WORK).get().any { it.state == WorkInfo.State.ENQUEUED || it.state == WorkInfo.State.BLOCKED }
                if (!queued) work.enqueueUniqueWork(PUSH_WORK, ExistingWorkPolicy.APPEND_OR_REPLACE, request)
            } catch (e: IllegalStateException) {
                AppLog.w(TAG, "WorkManager unavailable for a push wake", e)
            }
        }
    }
}
