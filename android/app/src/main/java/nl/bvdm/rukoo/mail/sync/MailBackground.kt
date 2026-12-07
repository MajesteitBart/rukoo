package nl.bvdm.rukoo.mail.sync

import android.Manifest
import android.app.*
import android.content.*
import android.content.pm.PackageManager
import androidx.core.app.*
import androidx.core.content.ContextCompat
import androidx.lifecycle.*
import androidx.work.*
import java.io.File
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.*
import kotlinx.serialization.builtins.*
import nl.bvdm.rukoo.MainActivity
import nl.bvdm.rukoo.R
import nl.bvdm.rukoo.account.AccountBackground
import nl.bvdm.rukoo.appContainer
import nl.bvdm.rukoo.categories.*
import nl.bvdm.rukoo.core.*
import nl.bvdm.rukoo.core.Clock
import nl.bvdm.rukoo.mail.*
import nl.bvdm.rukoo.mail.model.*
import nl.bvdm.rukoo.settings.AppSettings
import nl.bvdm.rukoo.ui.Notifications

class MailBackground(private val context: Context, private val scope: CoroutineScope, private val settings: StateFlow<AppSettings>,
    private val clock: Clock = Clock.System) {
    @Volatile var foreground: Boolean = false
        private set
    fun schedule(hasAccounts: Boolean) {
        val work = runCatching { WorkManager.getInstance(context) }.getOrElse { AppLog.w("MailBackground", "WorkManager unavailable", it); return }
        if (!hasAccounts) { work.cancelUniqueWork(WORK_NAME); return }
        val request = PeriodicWorkRequestBuilder<SyncWorker>(15, TimeUnit.MINUTES)
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()).build()
        work.enqueueUniquePeriodicWork(WORK_NAME, ExistingPeriodicWorkPolicy.KEEP, request)
    }
    fun start(engine: MailEngine, onForeground: () -> Unit) { scope.launch(Dispatchers.Main) {
        val lifecycle = ProcessLifecycleOwner.get().lifecycle
        lifecycle.addObserver(object : DefaultLifecycleObserver {
            override fun onStart(owner: LifecycleOwner) { foreground = true; onForeground() }
            override fun onStop(owner: LifecycleOwner) { foreground = false }
        })
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { settings.map { it.syncMinutes }.distinctUntilChanged().collectLatest { minutes ->
            var first = true
            while (true) {
                val last = engine.sync.value.lastSync.values.maxOrNull() ?: 0L
                if (!first || clock.now() - last > FRESH_MS) recoverUnlessCancelled({}) { engine.refresh(null) }
                first = false; if (minutes <= 0) break
                delay(minutes * 60_000L)
            }
        } }
    } }
    private companion object { const val WORK_NAME = "rukoo-mail-sync"; const val FRESH_MS = 60_000L }
}
class SyncWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result = try {
        val container = applicationContext.appContainer
        try { container.mail.refresh(null) } finally {
            AccountBackground.afterMailSync(container.account, container.categories)
            // A notification waiting for Jev's category shows before the work ends: Android may end the process soon after.
            withTimeoutOrNull(MailNotices.HOLD + SETTLE_SLACK_MS) { container.mailNotices.settle() }
        }
        Result.success()
    } catch (e: CancellationException) { throw e } catch (e: Exception) { AppLog.w("SyncWorker", "background sync failed", e); Result.success() }
    private companion object { const val SETTLE_SLACK_MS = 5_000L }
}
/** New-mail notifications by inbox category, a port of desktop's src/main/categories/notices.js. */
class MailNotices(private val categories: () -> NoticeCategories?, private val show: (List<MessageSummary>, Set<String>) -> Set<String>,
    private val scope: CoroutineScope, private val hold: Long = HOLD, private val current: suspend (List<MessageSummary>) -> List<MessageSummary> = { it }) {
    private class Batch(val held: List<MessageSummary>, val entries: List<Entry>, val alerted: Set<String>) {
        val waiting = HashSet<Entry>()
        var timer: Job? = null; var showing: Job? = null
    }
    private class Entry(val m: MessageSummary, val key: String) { lateinit var batch: Batch }
    private val lock = Any(); private val batches = LinkedHashSet<Batch>()
    private val open = HashSet<Batch>(); private val byKey = HashMap<String, MutableSet<Entry>>()
    private val pending = MutableStateFlow(0); private var attached: NoticeCategories? = null
    private val listener = object : NoticeListener {
        override fun answered(key: String) = recheck(synchronized(lock) { byKey[key]?.toList().orEmpty() })
        override fun reconsider() = recheck(synchronized(lock) { byKey.values.flatten() })
    }
    fun attach(cats: NoticeCategories) {
        synchronized(lock) { if (attached != null) return; attached = cats }
        cats.addNoticeListener(listener)
    }
    fun add(messages: List<MessageSummary>) {
        if (messages.isEmpty()) return
        val cats = categories(); val ctx = cats?.noticeContext() ?: NoticeContext.NONE
        if (cats == null || ctx.muted.isEmpty()) { show(messages, emptySet()); return }
        attach(cats); val now = ArrayList<MessageSummary>()
        val held = ArrayList<MessageSummary>(); val entries = ArrayList<Entry>()
        for (m in messages) {
            val d = cats.notice(m, ctx)
            when (d.what) {
                MailNotice.SHOW -> now += m
                MailNotice.MUTE -> Unit
                MailNotice.WAIT -> { held += m; entries += Entry(m, d.key ?: continue) }
            }
        }
        val alerted = if (now.isNotEmpty()) show(now, emptySet()) else emptySet(); if (held.isEmpty()) return
        val batch = Batch(held, entries, alerted)
        synchronized(lock) {
            for (e in entries) {
                e.batch = batch; batch.waiting += e
                byKey.getOrPut(e.key) { HashSet() } += e
            }
            batches += batch; open += batch
            pending.value = open.size
        }
        batch.timer = scope.launch { delay(hold); release(batch) }
        // An answer that came in while this batch was being decided found nothing waiting for it.
        recheck(entries)
    }
    suspend fun settle() { pending.first { it == 0 } }
    private fun recheck(entries: List<Entry>) {
        if (entries.isEmpty()) return
        val cats = synchronized(lock) { attached } ?: return; val ctx = cats.noticeContext()
        val decided = entries.filter { cats.notice(it.m, ctx).what != MailNotice.WAIT }; if (decided.isEmpty()) return
        val done = synchronized(lock) {
            for (e in decided) drop(e)
            decided.map { it.batch }.distinct().filter { it.waiting.isEmpty() && it in batches }
        }
        for (batch in done) release(batch, ctx)
    }
    private fun drop(entry: Entry) {
        entry.batch.waiting -= entry; val same = byKey[entry.key] ?: return
        if (same.remove(entry) && same.isEmpty()) byKey.remove(entry.key)
    }
    private fun release(batch: Batch, given: NoticeContext? = null) {
        synchronized(lock) { if (!batches.remove(batch)) return; batch.entries.forEach(::drop) }
        val shows = try {
            // From the timer this cancels its own coroutine, which has nothing left to suspend for.
            batch.timer?.cancel()
            val cats = synchronized(lock) { attached }; val ctx = given ?: cats?.noticeContext()
            if (cats == null || ctx == null) batch.held else batch.held.filter { cats.notice(it, ctx, jev = false).what == MailNotice.SHOW }
        } catch (e: Exception) { finish(batch); throw e }
        val job = scope.launch { val still = if (shows.isEmpty()) shows else current(shows); if (still.isNotEmpty()) show(still, batch.alerted) }
        // Also when the job is cancelled before it starts, or the scope has ended: the batch is done either way.
        job.invokeOnCompletion { finish(batch) }
        synchronized(lock) { if (batch in open) batch.showing = job else job.cancel() }
    }
    private fun finish(batch: Batch) { synchronized(lock) { if (open.remove(batch)) pending.value = open.size } }
    fun close() {
        val cats = synchronized(lock) {
            // A copy: cancelling a job that hasn't started finishes it here and now (finish), which changes open.
            for (b in open.toList()) { b.timer?.cancel(); b.showing?.cancel() }
            batches.clear(); open.clear()
            byKey.clear(); pending.value = 0
            attached.also { attached = null }
        }
        cats?.removeNoticeListener(listener)
    }
    companion object { const val HOLD = 20_000L }
}
class WaitingMail(private val file: File? = null) {
    private val byAccount = LinkedHashMap<String, List<MessageSummary>>()
    init { file?.let { f -> byAccount.putAll(runCatching { JsonFiles.read(f, SERIALIZER, emptyMap()) }.getOrDefault(emptyMap())) } }
    fun of(accountId: String): List<MessageSummary> = byAccount[accountId].orEmpty()
    val accountIds: Set<String> get() = byAccount.keys.toSet()
    val ids: List<String> get() = byAccount.values.flatten().map { it.id }
    fun add(fresh: List<MessageSummary>): Set<String> {
        val grown = mutableSetOf<String>()
        for ((accountId, list) in fresh.groupBy { it.accountId }) {
            val before = byAccount[accountId].orEmpty(); val added = list.filter { m -> before.none { it.id == m.id } }
            if (added.isEmpty()) continue
            byAccount[accountId] = (before + added).distinctBy { it.id }.sortedByDescending { it.date }.take(MAX); grown += accountId
        }
        return grown.also { if (it.isNotEmpty()) save() }
    }
    fun drop(gone: Set<String>): Set<String> {
        val changed = mutableSetOf<String>()
        for ((accountId, list) in byAccount.toList()) {
            val kept = list.filter { it.id !in gone }; if (kept.size == list.size) continue
            changed += accountId; if (kept.isEmpty()) byAccount.remove(accountId) else byAccount[accountId] = kept
        }
        return changed.also { if (it.isNotEmpty()) save() }
    }
    fun forget(accountId: String) { if (byAccount.remove(accountId) != null) save() }
    fun clear() { if (byAccount.isNotEmpty() || file?.exists() == true) { byAccount.clear(); save() } }
    private fun save() {
        val f = file ?: return
        runCatching { if (byAccount.isEmpty()) f.delete() else JsonFiles.write(f, SERIALIZER, byAccount.toMap()) }
            .onFailure { AppLog.w(TAG, "could not keep the new-mail list", it) }
    }
    companion object {
        const val FILE_NAME = "notified.json"; const val MAX = 50
        private const val TAG = "WaitingMail"; private val SERIALIZER = MapSerializer(String.serializer(), ListSerializer(MessageSummary.serializer()))
    }
}
/** New-mail notifications on the `mail` channel, one per account, for what arrived since Rukoo was last on screen (desktop main.js:192-215). */
class MailNotifier(private val context: Context, private val strings: MailStrings, private val enabled: () -> Boolean,
    private val foreground: () -> Boolean, private val waiting: WaitingMail = WaitingMail(), private val badge: (List<MessageSummary>) -> Int = { it.size }) {
    private val manager get() = NotificationManagerCompat.from(context)
    private fun allowed(): Boolean = enabled() && !foreground() && manager.areNotificationsEnabled() &&
        ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
    private fun active() = context.getSystemService(NotificationManager::class.java)?.activeNotifications.orEmpty().filter { it.tag == TAG }
    private fun shown(): Set<Int> = runCatching { active().map { it.id }.toSet() }.getOrDefault(emptySet())
    @Synchronized fun newMail(messages: List<MessageSummary>, accounts: List<Account>, quiet: Set<String> = emptySet()): Set<String> {
        if (!allowed()) return emptySet()
        // A notification the user swiped away has done its job: the next one starts over.
        val inShade = shown()
        for (accountId in waiting.accountIds) if (notificationId(accountId) !in inShade) waiting.forget(accountId)
        val grown = waiting.add(messages)
        for (accountId in grown) post(accounts.firstOrNull { it.id == accountId } ?: continue, waiting.of(accountId), quietly = accountId in quiet)
        return grown
    }
    @Synchronized fun prune(gone: Set<String>, accounts: List<Account>) {
        val changed = waiting.drop(gone); if (changed.isEmpty()) return
        val inShade = shown()
        for (accountId in changed) {
            val list = waiting.of(accountId); val account = accounts.firstOrNull { it.id == accountId }
            if (list.isEmpty() || account == null || notificationId(accountId) !in inShade) {
                manager.cancel(TAG, notificationId(accountId)); if (list.isNotEmpty()) waiting.forget(accountId)
            } else post(account, list, quietly = true)
        }
    }
    @Synchronized fun recount(accounts: List<Account>) {
        val numbers = runCatching { active().associate { it.id to it.notification.number } }.getOrDefault(emptyMap())
        for (accountId in waiting.accountIds) {
            val number = numbers[notificationId(accountId)] ?: continue; val list = waiting.of(accountId)
            val account = accounts.firstOrNull { it.id == accountId } ?: continue
            if (list.isNotEmpty() && badge(list) != number) post(account, list, quietly = true)
        }
    }
    @Synchronized fun waitingIds(): List<String> = waiting.ids
    @Synchronized fun clear() {
        for (id in shown()) manager.cancel(TAG, id)
        for (accountId in waiting.accountIds) manager.cancel(TAG, notificationId(accountId))
        waiting.clear()
    }
    @Synchronized fun forget(accountId: String) { waiting.forget(accountId); manager.cancel(TAG, notificationId(accountId)) }
    private fun post(account: Account, list: List<MessageSummary>, quietly: Boolean) {
        try { manager.notify(TAG, notificationId(account.id), build(account, list, quietly)) } catch (e: SecurityException) {}
    }
    private fun sender(m: MessageSummary) = m.from.name.ifBlank { m.from.address }.ifBlank { strings.get(R.string.engine_notifications_unknown_sender) }
    private fun subject(m: MessageSummary) = m.subject.ifBlank { strings.get(R.string.engine_notifications_no_subject) }
    private fun build(account: Account, list: List<MessageSummary>, quietly: Boolean): Notification {
        val newest = list.first()
        val intent = Intent(context, MainActivity::class.java).apply {
            for ((key, value) in extras(account.id, list)) putExtra(key, value)
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val pending = PendingIntent.getActivity(context, notificationId(account.id), intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val label = account.label.ifBlank { account.email }
        val builder = NotificationCompat.Builder(context, Notifications.CHANNEL_MAIL).setSmallIcon(R.drawable.ic_stat_rukoo)
            .setCategory(NotificationCompat.CATEGORY_EMAIL).setAutoCancel(true).setContentIntent(pending).setWhen(newest.date).setShowWhen(true)
            .setNumber(badge(list)).setOnlyAlertOnce(quietly).setSilent(quietly)
        if (list.size == 1) {
            val body = listOf(subject(newest), newest.preview).filter { it.isNotBlank() }.joinToString("\n").take(180)
            builder.setContentTitle(sender(newest)).setContentText(subject(newest)).setSubText(label).setStyle(NotificationCompat.BigTextStyle().bigText(body))
        } else {
            val title = strings.plural(R.plurals.engine_notifications_new_count, list.size, list.size)
            val style = NotificationCompat.InboxStyle().setSummaryText(label); list.take(6).forEach { style.addLine("${sender(it)}  ${subject(it)}") }
            builder.setContentTitle(title).setContentText(list.take(3).joinToString(", ") { sender(it) }).setSubText(label).setStyle(style)
        }
        return builder.build()
    }
    companion object {
        private const val TAG = "mail"
        fun notificationId(accountId: String) = ("mail:$accountId").hashCode()
        fun extras(accountId: String, list: List<MessageSummary>): Map<String, String> =
            buildMap { put(MainActivity.EXTRA_ACCOUNT_ID, accountId); if (list.size == 1) put(MainActivity.EXTRA_MESSAGE_ID, list.first().id) }
    }
}
