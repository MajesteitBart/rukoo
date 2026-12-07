package nl.bvdm.rukoo.categories

import android.content.Context
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.text.Collator
import java.text.Normalizer
import java.util.Locale
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.sync.*
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*
import nl.bvdm.rukoo.R
import nl.bvdm.rukoo.account.AccountKeys
import nl.bvdm.rukoo.account.AccountService
import nl.bvdm.rukoo.core.*
import nl.bvdm.rukoo.core.Clock
import nl.bvdm.rukoo.core.net.*
import nl.bvdm.rukoo.mail.MailEngine
import nl.bvdm.rukoo.mail.model.*
import nl.bvdm.rukoo.mail.model.Account
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

class Categories(private val account: AccountService, private val mail: CategoryMail, private val secrets: SecretCipher,
    private val dir: File, private val jev: JevApi, texts: CategoryTexts, scope: CoroutineScope,
    private val clock: Clock = Clock.System, private val sortAfterMs: Long = SORT_AFTER,
) : NoticeCategories {
    // Its own supervisor, off the main thread: a sort reads every inbox email.
    private val scope = CoroutineScope(scope.coroutineContext + SupervisorJob(scope.coroutineContext[Job]) + Dispatchers.Default)
    private val catalog = CategoryCatalog(account, texts)
    private val lock = Any(); private val stateLock = Any()
    private var local = LocalCategories()
    private var timer: Job? = null; internal var retryTimer: Job? = null
    private var sorting: Deferred<Int>? = null
    private data class Ask(val again: Boolean, val user: Boolean)
    private var followUp: Ask? = null; private var soonUser = false
    private val sortLock = Mutex(); @Volatile internal var jevBusyUntil = 0L
    private val enabledSeen = java.util.concurrent.atomic.AtomicBoolean(false)
    @Volatile private var jevGeneration = 0 // Answers to requests made under older Jev settings are dropped.
    internal val redo = HashSet<String>(); private val asking = HashSet<String>()
    private val noticeListeners = java.util.concurrent.CopyOnWriteArrayList<NoticeListener>()
    private val _state = MutableStateFlow(CategoriesState()); val state: StateFlow<CategoriesState> = _state.asStateFlow()
    private val progressLock = Any() // Never taken while holding lock.
    private var progress = SortActivity()
    private val _activity = MutableStateFlow(SortActivity()); val activity: StateFlow<SortActivity> = _activity.asStateFlow()
    private val file get() = File(dir, "categories.json")
    val changes: Flow<Unit> get() = account.records.filter { collections -> collections.any { it in COLLECTIONS } }.map { }
    init {
        local = runCatching { JsonFiles.read(file, LocalCategories.serializer(), LocalCategories()) }.getOrElse { LocalCategories() }
        redo += local.redo; _state.value = computeState()
        enabledSeen.set(settings().enabled)
        this.scope.launch {
            account.records.collect { collections -> if (collections.none { it in COLLECTIONS }) return@collect
                changed()
                // Turned on, also by another device whose setting came down with a sync: the inbox gets sorted.
                val enabled = settings().enabled
                if (enabled && !enabledSeen.getAndSet(true)) soon(0) else if (!enabled) enabledSeen.set(false)
                if ("category" in collections || "setting" in collections) reconsider()
            }
        }
        this.scope.launch { account.status.collect { refresh() } }; this.scope.launch { mail.changes.collect { soon() } }
        soon()
    }
    private fun saveLocal() { // Under [lock].
        local = local.copy(redo = if (account.flush()) redo.toList() else (local.redo + redo).distinct())
        runCatching { JsonFiles.write(file, LocalCategories.serializer(), local) }.onFailure { AppLog.w(TAG, "could not save categories.json", it) }
    }
    // Worked out and published in one step, so a slower thread can't put back an older state over a newer one.
    fun refresh() = synchronized(stateLock) { _state.value = computeState() }
    private fun changed(): CategoriesState { refresh(); return state.value }
    private inline fun change(block: () -> Unit): CategoriesState { block(); return changed() }
    data class Settings(val enabled: Boolean, val unsure: String, val seeded: Boolean)
    fun settings() = catalog.settings(); fun list() = catalog.list()
    private fun computeState(): CategoriesState {
        val s = settings(); val list = list()
        val order = list.map { it.id }; val j = synchronized(lock) { local.jev }
        return CategoriesState(enabled = s.enabled, unsure = order.fallback(s.unsure), categories = list,
            jev = JevState(on = j?.on == true, hasKey = j?.key != null, error = j?.error, model = jev.model),
            senders = catalog.senders(order), muted = mutedIds().let { muted -> order.filter { it in muted } }, signedIn = account.signedIn)
    }
    fun setEnabled(on: Boolean): CategoriesState {
        // The setting goes first, so no record the presets write says categories are still off when the listener reads it.
        enabledSeen.set(on); catalog.put(settings().copy(enabled = on))
        if (on) catalog.seed()
        changed()
        if (on) soon(0, user = true)
        return state.value
    }
    fun setUnsure(id: String): CategoriesState = change { catalog.requireCategory(id); catalog.put(settings().copy(unsure = id)) }
    fun saveCategory(id: String? = null, name: TextEdit = TextEdit.Keep, description: TextEdit = TextEdit.Keep,
        color: String? = null, inbox: Boolean? = null, notify: Boolean? = null): CategoriesState {
        val key = catalog.save(id, name, description, color, inbox)
        return changedThen(notify != null && mute(key, !notify))
    }
    private fun changedThen(reconsider: Boolean): CategoriesState {
        changed()
        if (reconsider) reconsider()
        return state.value
    }
    fun removeCategory(id: String): CategoriesState = change { catalog.remove(id); mute(id, false) }
    fun reorder(ids: List<String>): CategoriesState = change { catalog.reorder(ids) }
    fun key(acc: Account, m: MessageSummary): String {
        val messageId = m.messageId
        return "${lower(acc.email)}\n" + when {
            messageId.isNullOrEmpty() -> "h:" + sha256Hex("${lower(m.from.address)}\n${m.date}\n${m.subject}")
            messageId.length > MESSAGE_ID_MAX -> "m:" + sha256Hex(messageId)
            else -> messageId
        }
    }
    fun own(acc: Account): List<String> = (listOf(acc.email) + acc.aliases.map { it.address }).filter { it.isNotEmpty() }
    data class Placed(val category: String, val strength: Strength)
    private fun byRules(acc: Account, m: MessageSummary, order: List<String>, unsure: String): Placed {
        val known = lower(m.from.address) in mail.writtenTo(); val r = CategoryRules.presetFor(m, own(acc), m.vip, known, order)
        return if (r.preset in order) Placed(r.preset, r.strength) else Placed(unsure, Strength.WEAK)
    }
    fun of(acc: Account, m: MessageSummary): String? = of(listOf(acc), listOf(m))[m.id]
    fun of(accounts: List<Account>, messages: List<MessageSummary>): Map<String, String> = placing()?.let { of(accounts, messages, it) }.orEmpty()
    fun lookup(accounts: List<Account>, messages: List<MessageSummary>): CategoryLookup =
        placing()?.let { CategoryLookup(of(accounts, messages, it), it.hidden) } ?: CategoryLookup.NONE
    /** The categories as placing an email needs them, worked out once for many (desktop's context()). */
    internal class Placing(val order: List<String>, val ids: Set<String>, val unsure: String, val hidden: Set<String>)
    private fun placing(): Placing? {
        val s = settings()
        val list = if (s.enabled) list().ifEmpty { return null } else return null
        val order = list.map { it.id }
        return Placing(order, order.toSet(), order.fallback(s.unsure)!!, list.filterNot { it.inbox }.mapTo(HashSet()) { it.id })
    }
    private fun of(accounts: List<Account>, messages: List<MessageSummary>, placing: Placing): Map<String, String> {
        val byId = accounts.associateBy { it.id }; val out = HashMap<String, String>(messages.size * 2)
        for (m in messages) {
            if (m.role != FolderRole.INBOX) continue
            val acc = byId[m.accountId] ?: continue
            out[m.id] = placed(acc, m, key(acc, m), placing)
        }
        return out
    }
    private fun placed(acc: Account, m: MessageSummary, key: String, placing: Placing): String =
        listOf("override" to key, "sender" to lower(m.from.address), "classification" to key).firstNotNullOfOrNull { (collection, k) ->
            (account.get(collection, k) as? JsonObject).text("category")?.takeIf { it in placing.ids }
        } ?: byRules(acc, m, placing.order, placing.unsure).category
    fun move(messages: List<MessageSummary>, category: String, sender: Boolean = false) {
        catalog.requireCategory(category)
        val accounts = mail.accounts.associateBy { it.id }; val senders = LinkedHashSet<String>()
        for (m in messages) {
            val acc = accounts[m.accountId] ?: continue
            account.put("override", key(acc, m), mark(category))
            if (sender && m.from.address.isNotEmpty()) senders += lower(m.from.address)
        }
        for (address in senders) account.put("sender", address, mark(category))
        changed()
    }
    private fun mark(category: String) = jsonObjectOf("category" to category, "at" to clock.now())
    fun forgetSender(address: String) { account.remove("sender", lower(address)); changed() }
    fun soon(delayMs: Long = sortAfterMs, user: Boolean = false) {
        val now = synchronized(lock) {
            timer?.cancel(); timer = null
            soonUser = soonUser || user
            if (delayMs > 0) {
                timer = scope.launch { delay(delayMs); startSort(false, synchronized(lock) { soonUser.also { soonUser = false } }) }
                null
            } else soonUser.also { soonUser = false }
        }
        if (now != null) startSort(false, now)
    }
    private class Item(val acc: Account, val m: MessageSummary, val key: String)
    private suspend fun unsorted(again: Boolean): List<Item> = mail.inboxes().flatMap { (acc, messages) ->
        messages.mapNotNull { m -> key(acc, m).let { k -> if (toSort(k, again)) Item(acc, m, k) else null } }
    }.sortedByDescending { it.m.date }
    private fun toSort(key: String, again: Boolean): Boolean =
        account.get("override", key) == null && (again || synchronized(lock) { key in redo } || account.get("classification", key) == null)
    private fun jevWanted(): Boolean = synchronized(lock) { local.jev }?.let { it.on && it.key != null } == true
    internal fun jevKey(): String? {
        val j = synchronized(lock) { local.jev } ?: return null
        if (!jevWanted() || j.error == "key" || clock.now() < jevBusyUntil) return null
        return j.key?.let(secrets::decrypt)
    }
    suspend fun sort(again: Boolean = false, user: Boolean = false): Int = startSort(again, user)?.await() ?: 0
    private fun startSort(again: Boolean, user: Boolean = false): Deferred<Int>? {
        if (!settings().enabled) return null
        return synchronized(lock) {
            sorting?.also { followUp = Ask(followUp?.again == true || again, followUp?.user == true || user) } ?: scope.async(start = CoroutineStart.LAZY) {
                var total = 0; var ask: Ask? = Ask(again, user)
                while (ask != null) {
                    if (!settings().enabled) break
                    total += run(ask.again, ask.user)
                    // Taking the follow-up, or finishing, is one step, so an ask that comes now isn't left behind.
                    ask = synchronized(lock) { followUp.also { followUp = null; if (it == null) sorting = null } }
                }
                total
            }.also { made ->
                sorting = made
                made.invokeOnCompletion { e ->
                    synchronized(lock) { if (sorting === made) { sorting = null; followUp = null } }
                    if (e != null && e !is CancellationException) AppLog.w(TAG, "sorting failed", e)
                }
            }
        }.also { it.start() }
    }
    suspend fun sortAgain(): Int = sort(again = true, user = true)
    private fun progress(change: (SortActivity) -> SortActivity) = synchronized(progressLock) { progress = change(progress); publishActivity() }
    private fun publishActivity() = synchronized(progressLock) {
        val j = synchronized(lock) { local.jev }
        val jev = jevWanted(); val busyUntil = jevBusyUntil
        _activity.value = progress.copy(jev = jev, error = if (jev) j?.error else null, retryAt = if (jev && busyUntil > clock.now()) busyUntil else 0)
    }
    private suspend fun run(again: Boolean, user: Boolean = false): Int = sortLock.withLock {
        val list = list().ifEmpty { return 0 }
        val order = list.map { it.id }; val unsure = order.fallback(settings().unsure)!!
        val wanted = jevWanted(); val key = jevKey()
        val generation = jevGeneration
        // Sorting again replaces what an email had; otherwise the first stored category stays (first write wins).
        fun replace(k: String) = again || synchronized(lock) { k in redo }
        fun store(k: String, value: JsonObject): Boolean =
            account.put("classification", k, value, ifAbsent = !replace(k)).also { synchronized(lock) { redo.remove(k) } }
        fun later(k: String) { if (replace(k)) synchronized(lock) { redo.add(k) } }
        val forJev = ArrayDeque<Item>()
        var sorted = 0; var byRules = 0
        var waiting = 0
        for (item in unsorted(again)) {
            // Cached before Rukoo kept the mail-kind headers: the next sync brings them; the rules show a category meanwhile.
            if (item.m.signals == null) continue
            val rule = byRules(item.acc, item.m, order, unsure)
            if (rule.strength == Strength.STRONG || !wanted) {
                val value = jsonObjectOf("category" to rule.category, "source" to "rules", "at" to clock.now())
                byRules++
                if (store(item.key, value)) sorted++
            } else if (key != null) forJev += item else { waiting++; later(item.key) }
        }
        if (user || byRules + forJev.size > 0) {
            progress { it.copy(running = true, user = user, again = again, total = byRules + forJev.size, done = byRules, asked = forJev.size,
                answered = 0, sorted = sorted, waiting = waiting, startedAt = clock.now(), finishedAt = 0) }
        } else if (synchronized(progressLock) { progress.waiting } != waiting) progress { it.copy(waiting = waiting) }
        // A re-sort's emails are on file before Jev is asked, so a sort Android stops midway goes on after a restart.
        synchronized(lock) {
            val pending = forJev.filter { replace(it.key) }
            if (pending.isNotEmpty()) { pending.forEach { redo += it.key }; saveLocal() }
        }
        var stop: Throwable? = null; var cancelled = false
        val queue = Any(); val asked = forJev.size
        synchronized(lock) { forJev.forEach { asking += it.key } }
        coroutineScope {
            repeat(JEV_AT_ONCE) {
                launch(Dispatchers.IO) {
                    while (true) {
                        val stillWanted = settings().enabled && jevGeneration == generation && jevKey() == key
                        val item = synchronized(queue) {
                            if (stop != null || cancelled) null else if (!stillWanted) { cancelled = true; null } else forJev.removeFirstOrNull()
                        } ?: break
                        try {
                            val toMe = own(item.acc).map(::lower).let { own -> item.m.to.any { lower(it.address) in own } }
                            val res = jev.classify(key!!, item.m, list, toMe)
                            if (!settings().enabled || jevGeneration != generation) {
                                later(item.key); synchronized(queue) { cancelled = true }
                                break
                            }
                            val sure = res.confidence >= JEV_CONFIDENT; val category = if (sure) res.category else unsure
                            val stored = store(item.key, jsonObjectOf("category" to category, "source" to "jev", "confidence" to res.confidence,
                                "model" to res.model, "at" to clock.now()))
                            val total = synchronized(queue) { if (stored) sorted++; sorted }
                            val decision = SortDecision(id = item.m.id, accountId = item.acc.id, subject = item.m.subject,
                                from = item.m.from.name.ifEmpty { item.m.from.address }, category = category, chose = res.category,
                                confidence = res.confidence, sure = sure, at = clock.now())
                            progress { p -> p.copy(answered = p.answered + 1, done = p.done + 1, sorted = total,
                                recent = (listOf(decision) + p.recent.filter { it.id != decision.id }).take(RECENT)) }
                        } catch (e: CancellationException) { throw e } catch (e: Throwable) {
                            later(item.key); synchronized(queue) { if (stop == null) stop = e }
                        } finally {
                            synchronized(lock) { asking -= item.key }; answered(item.key)
                        }
                    }
                }
            }
        }
        for (item in forJev) later(item.key)
        if (synchronized(lock) { asking.isNotEmpty().also { asking.clear() } }) reconsider()
        val stillWanted = jevWanted()
        progress { if (it.running) it.copy(running = false, sorted = sorted, waiting = if (stillWanted) waiting + (it.asked - it.answered) else 0,
            finishedAt = clock.now()) else it }
        if (jevGeneration == generation) {
            val failure = stop; val error = synchronized(lock) { local.jev?.error }
            // A refused key only clears with a new key (setJev).
            if (failure != null) jevFailed(failure) else if (asked > 0 && (error == "busy" || error == "network")) setJevError(null)
        }
        val now = clock.now()
        if (wanted && key == null && now < jevBusyUntil && synchronized(lock) { retryTimer == null }) retryAfter(jevBusyUntil - now + 1000)
        synchronized(lock) { if (redo.isNotEmpty() || local.redo.isNotEmpty()) saveLocal() }
        if (sorted > 0) changed()
        publishActivity(); sorted
    }
    private fun jevFailed(e: Throwable) {
        if ((e as? JevError)?.code == "key") setJevError("key") else {
            jevBusyUntil = clock.now() + JEV_WAIT_MS
            setJevError(if ((e as? JevError)?.code == "busy") "busy" else "network")
            retryAfter(JEV_WAIT_MS + 1000)
        }
    }
    private fun retryAfter(ms: Long): Unit = synchronized(lock) {
        retryTimer?.cancel()
        lateinit var job: Job
        job = scope.launch(start = CoroutineStart.LAZY) {
            delay(ms); synchronized(lock) { if (retryTimer === job) retryTimer = null }
            runCatching { sort() }.onFailure { if (it is CancellationException) throw it else AppLog.w(TAG, "sorting failed", it) }
        }
        retryTimer = job; job.start()
    }
    private fun setJevError(code: String?) {
        synchronized(lock) { local = local.copy(jev = (local.jev ?: LocalJev()).copy(error = code)); saveLocal() }
        changed(); reconsider()
        publishActivity()
    }
    /** Jev on this phone: on, off, a new key, or ([removeKey]) none. The key stays here, encrypted like mail passwords. */
    fun setJev(on: Boolean? = null, key: String? = null, removeKey: Boolean = false): CategoriesState {
        val j = synchronized(lock) {
            var j = local.jev ?: LocalJev()
            if (!key.isNullOrBlank()) j = j.copy(key = secrets.encrypt(key.trim()))
            if (removeKey) j = j.copy(key = null)
            if (on != null) j = j.copy(on = on && j.key != null)
            j = j.copy(error = null); local = local.copy(jev = j)
            jevBusyUntil = 0; jevGeneration++
            retryTimer?.cancel(); retryTimer = null
            saveLocal()
            j
        }
        changed()
        if (!j.on) progress { it.copy(waiting = 0) } else publishActivity()
        reconsider()
        if (j.on) soon(0, user = true)
        return state.value
    }
    val jevOn: Boolean get() = state.value.jev.on
    fun mutedIds(): List<String> = synchronized(lock) { local.muted }
    fun setNotify(id: String, on: Boolean): CategoriesState { catalog.requireCategory(id); return changedThen(mute(id, !on)) }
    private fun mute(id: String, muted: Boolean): Boolean = synchronized(lock) {
        if ((id in local.muted) == muted) return@synchronized false
        local = local.copy(muted = if (muted) local.muted + id else local.muted - id); saveLocal()
        true
    }
    override fun noticeContext(): NoticeContext {
        val placing = placing(); val ids = mutedIds()
        val muted = placing?.order?.filterTo(LinkedHashSet()) { it in ids }.orEmpty()
        return NoticeContext(muted = muted, placing = placing, jev = muted.isNotEmpty() && jevKey() != null,
            again = synchronized(lock) { followUp?.again == true })
    }
    override fun notice(m: MessageSummary, ctx: NoticeContext, jev: Boolean): NoticeDecision {
        val placing = ctx.placing
        if (ctx.muted.isEmpty() || placing == null || m.role != FolderRole.INBOX) return NoticeDecision(MailNotice.SHOW)
        val acc = mail.accounts.firstOrNull { it.id == m.accountId } ?: return NoticeDecision(MailNotice.SHOW)
        val key = key(acc, m)
        if (jev && jevSoon(acc, m, key, ctx, placing)) return NoticeDecision(MailNotice.WAIT, key)
        return NoticeDecision(if (placed(acc, m, key, placing) in ctx.muted) MailNotice.MUTE else MailNotice.SHOW, key)
    }
    private fun jevSoon(acc: Account, m: MessageSummary, key: String, ctx: NoticeContext, placing: Placing): Boolean {
        if (!ctx.jev || account.get("override", key) != null) return false
        if ((account.get("sender", lower(m.from.address)) as? JsonObject).text("category")?.let { it in placing.ids } == true) return false
        if (synchronized(lock) { key in asking }) return true
        return m.signals != null && toSort(key, ctx.again) && byRules(acc, m, placing.order, placing.unsure).strength != Strength.STRONG
    }
    override fun addNoticeListener(listener: NoticeListener) { noticeListeners += listener }
    override fun removeNoticeListener(listener: NoticeListener) { noticeListeners -= listener }
    private fun tell(f: (NoticeListener) -> Unit) =
        noticeListeners.forEach { l -> runCatching { f(l) }.onFailure { AppLog.w(TAG, "notice listener failed", it) } }
    private fun answered(key: String) = tell { it.answered(key) }
    private fun reconsider() = tell { it.reconsider() }
    fun close() { synchronized(lock) { timer?.cancel(); retryTimer?.cancel() }; scope.cancel() }
    internal fun redoKeys(): Set<String> = synchronized(lock) { redo.toSet() }
    companion object {
        const val MAX_CATEGORIES = 12; const val SORT_AFTER = 1500L
        private const val MESSAGE_ID_MAX = 256; private const val JEV_WAIT_MS = 5 * 60 * 1000L
        private const val JEV_AT_ONCE = 3; private const val RECENT = 12
        const val JEV_CONFIDENT = 0.5 // Below this Jev guesses, and the email goes to the category for when Rukoo isn't sure.
        val COLORS = listOf("#ff5d73", "#4a7dff", "#2fd6c0", "#f5c542", "#c56cf0", "#ff8a3d", "#5ec2ff", "#7a808e")
        private val COLLECTIONS = setOf("category", "classification", "override", "sender", "setting")
        private const val TAG = "Categories"
        fun lower(address: String?): String = address.orEmpty().trim().lowercase()
        private fun sha256Hex(text: String): String =
            MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }
    }
}
internal fun JsonObject?.text(name: String): String? = (this?.get(name) as? JsonPrimitive)?.takeIf { it.isString && it.content.isNotEmpty() }?.content
internal fun List<String>.fallback(requested: String): String? = requested.takeIf { it in this } ?: firstOrNull()
internal class CategoryCatalog(private val account: AccountService, private val texts: CategoryTexts) {
    private fun entry(id: String) = account.get("category", id)
    private fun JsonObject?.orderNumber(): Double? =
        (this?.get("order") as? JsonPrimitive)?.let { if (it.isString) it.content.trim().toDoubleOrNull() else it.doubleOrNull }
    private fun JsonObject?.order(): Int = orderNumber()?.toInt() ?: 0
    fun settings(): Categories.Settings {
        val fields = account.get("setting", "categories") as? JsonObject
        val unsure = (fields?.get("unsure") as? JsonPrimitive)?.takeIf { it.isString }?.content ?: "to-read"
        return Categories.Settings(fields?.get("enabled") == JsonPrimitive(true), unsure, fields?.get("seeded") == JsonPrimitive(true))
    }
    fun put(s: Categories.Settings) { account.put("setting", "categories", jsonObjectOf("enabled" to s.enabled, "unsure" to s.unsure, "seeded" to s.seeded)) }
    fun list(): List<Category> {
        val collator = Collator.getInstance(Locale.ROOT)
        return account.list("category").map { (id, value) ->
            val fields = value as? JsonObject
            val preset = id.takeIf { it in CategoryRules.PRESETS }
            val name = fields.text("name"); val description = fields.text("description")
            Category(id, preset, name ?: preset?.let(texts::presetName) ?: id, description ?: preset?.let(texts::presetDescription).orEmpty(),
                name != null, description != null, fields.text("color") ?: CategoryRules.PRESET_COLORS[preset] ?: Categories.COLORS.first(),
                fields.order(), inbox = fields?.get("inbox") != JsonPrimitive(false))
        }.sortedWith(compareBy<Category> { it.order }.thenComparator { a, b -> collator.compare(a.id, b.id) })
    }
    fun senders(valid: List<String>): List<SenderRule> {
        val collator = Collator.getInstance(Locale.ROOT)
        return account.list("sender").mapNotNull { (address, fields) ->
            (fields as? JsonObject).text("category")?.takeIf { it in valid }?.let { SenderRule(address, it) }
        }.sortedWith { a, b -> collator.compare(a.address, b.address) }
    }
    fun requireCategory(id: String, categories: List<Category> = list()) { if (categories.none { it.id == id }) throw CategoryException("invalid") }
    fun seed() {
        if (settings().seeded) return
        CategoryRules.PRESETS.forEachIndexed { order, id ->
            if (entry(id) == null) account.put("category", id, jsonObjectOf("name" to null, "description" to null,
                "color" to CategoryRules.PRESET_COLORS.getValue(id), "order" to order))
        }
        put(settings().copy(seeded = true))
    }
    fun save(id: String?, name: TextEdit, description: TextEdit, color: String?, inbox: Boolean?): String {
        val categories = list(); val previous = id?.let(::entry)
        if (id != null && previous == null) throw CategoryException("invalid")
        if (id == null && categories.size >= Categories.MAX_CATEGORIES) throw CategoryException("too_many")
        val key = id ?: "c-" + AccountKeys.randomBytes(5).joinToString("") { "%02x".format(it) }; val fields = previous as? JsonObject
        fun edit(input: TextEdit, field: String, limit: Int) = when (input) {
            TextEdit.Keep -> fields.text(field)
            TextEdit.Reset -> null
            is TextEdit.To -> input.text.trim().take(limit).ifEmpty { null }
        }
        val title = edit(name, "name", 40)
        if (key !in CategoryRules.PRESETS && title == null) throw CategoryException("need_name")
        val tint = color?.takeIf(COLOR::matches) ?: fields.text("color") ?: Categories.COLORS[categories.size % Categories.COLORS.size]
        val order = if (fields != null) fields.order() else maxOf(-1, categories.maxOfOrNull { it.order } ?: -1) + 1
        account.put("category", key, buildJsonObject {
            fields?.forEach { (name, value) -> if (name !in EDITABLE) put(name, value) }
            put("name", title); put("description", edit(description, "description", 400))
            put("color", tint); put("order", order)
            if (inbox == false) put("inbox", false) else if (inbox == null) fields?.get("inbox")?.let { put("inbox", it) }
        })
        return key
    }
    fun remove(id: String) {
        val categories = list().also { requireCategory(id, it) }
        if (categories.size <= 1) throw CategoryException("last")
        account.remove("category", id); val current = settings()
        if (current.unsure == id) put(current.copy(unsure = categories.first { it.id != id }.id))
    }
    fun reorder(ids: List<String>) {
        val categories = list()
        if (ids.size != categories.size || !categories.all { it.id in ids }) throw CategoryException("invalid")
        ids.forEachIndexed { position, id ->
            val fields = entry(id) as? JsonObject ?: return@forEachIndexed
            if (fields.orderNumber() != position.toDouble()) account.put("category", id, JsonObject(fields + ("order" to JsonPrimitive(position))))
        }
    }
    private companion object {
        val COLOR = Regex("#[0-9a-f]{6}", RegexOption.IGNORE_CASE)
        val EDITABLE = setOf("name", "description", "color", "order", "inbox")
    }
}
data class Category(val id: String, val preset: String?, val name: String, val description: String, val customName: Boolean,
    val customDescription: Boolean, val color: String, val order: Int, val inbox: Boolean = true)
data class CategoryLookup(val of: Map<String, String> = emptyMap(), val hiddenCategories: Set<String> = emptySet()) {
    operator fun get(m: MessageSummary): String? = of[m.id]
    fun hidden(m: MessageSummary): Boolean = hiddenCategories.isNotEmpty() && of[m.id] in hiddenCategories
    companion object { val NONE = CategoryLookup() }
}
enum class MailNotice { SHOW, MUTE, WAIT }
data class NoticeDecision(val what: MailNotice, val key: String? = null)
class NoticeContext internal constructor(val muted: Set<String>, internal val placing: Categories.Placing? = null,
    internal val jev: Boolean = false, internal val again: Boolean = false) {
    companion object { val NONE = NoticeContext(emptySet()) }
}
/** Called outside category locks when one or all queued notifications can be decided. */
interface NoticeListener { fun answered(key: String); fun reconsider() }
interface NoticeCategories {
    fun noticeContext(): NoticeContext; fun notice(m: MessageSummary, ctx: NoticeContext, jev: Boolean = true): NoticeDecision
    fun addNoticeListener(listener: NoticeListener); fun removeNoticeListener(listener: NoticeListener)
}
data class JevState(val on: Boolean = false, val hasKey: Boolean = false, val error: String? = null, val model: String = Jev.MODEL)
data class SenderRule(val address: String, val category: String)
data class CategoriesState(val enabled: Boolean = false, val unsure: String? = null, val categories: List<Category> = emptyList(),
    val jev: JevState = JevState(), val senders: List<SenderRule> = emptyList(), val muted: List<String> = emptyList(),
    val signedIn: Boolean = false, val limit: Int = Categories.MAX_CATEGORIES)
data class SortDecision(val id: String, val accountId: String, val subject: String, val from: String, val category: String,
    val chose: String, val confidence: Double, val sure: Boolean, val at: Long)
data class SortActivity(val running: Boolean = false, val user: Boolean = false, val again: Boolean = false, val total: Int = 0, val done: Int = 0,
    val asked: Int = 0, val answered: Int = 0, val sorted: Int = 0, val waiting: Int = 0, val startedAt: Long = 0, val finishedAt: Long = 0,
    val jev: Boolean = false, val error: String? = null, val retryAt: Long = 0, val recent: List<SortDecision> = emptyList())
/** A change Rukoo refuses: `invalid`, `too_many`, `need_name` or `last`; the UI says it in words. */
class CategoryException(val code: String) : Exception(code)
sealed interface TextEdit {
    data object Keep : TextEdit; data object Reset : TextEdit
    data class To(val text: String) : TextEdit
}
interface CategoryTexts { fun presetName(id: String): String; fun presetDescription(id: String): String }
interface CategoryMail {
    val accounts: List<Account>; suspend fun inboxes(): List<Pair<Account, List<MessageSummary>>>
    fun writtenTo(): Set<String>; val changes: Flow<Unit>
}
@Serializable data class LocalCategories(val jev: LocalJev? = null, val redo: List<String> = emptyList(), val muted: List<String> = emptyList())
@Serializable data class LocalJev(val on: Boolean = false, val key: String? = null, val error: String? = null)
enum class Strength { STRONG, WEAK }
data class RuleResult(val preset: String, val strength: Strength)
object CategoryRules {
    val PRESETS = listOf("needs-you", "to-read", "money", "updates", "promotions")
    val PRESET_COLORS = mapOf("needs-you" to "#ff5d73", "to-read" to "#4a7dff", "money" to "#2fd6c0", "updates" to "#f5c542", "promotions" to "#c56cf0")
    private val MACHINE = Regex("(no-?reply|do-?not-?reply|donotreply|notifications?|notify|alerts?|mailer(-daemon)?|bounces?|updates?|" +
        "automated|system|postmaster|security|accounts?)([+._-].*)?", RegexOption.IGNORE_CASE)
    private val MARKETING =
        Regex("(news(letter)?s?|nieuwsbrief|marketing|promo(tions?)?|offers?|deals|aanbiedingen|acties)([+._-].*)?", RegexOption.IGNORE_CASE)
    private const val W = "A-Za-z0-9_" // JavaScript's \b is a boundary of [A-Za-z0-9_].
    private val MONEY = Regex(
        "(?<![$W])(invoices?|factu(u|)r(en)?|receipts?|kassabon|betaal(verzoek|bewijs)?|betaling(en)?|payments?|paid|betaald|order confirmation|" +
            "orderbevestiging|bestelbevestiging|bill(ing)?|aanmaning|incasso|refunds?|terugbetaling|(bank)?afschrift|statement|belastingdienst|" +
            "aangifte|btw|vat|tikkie|declaratie|creditnota|credit note|subscription renew(al|ed)|abonnement verlengd)(?![$W])", RegexOption.IGNORE_CASE)
    private val SPACES = Regex("[\\t\\n\\u000B\\f\\r \\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF]+") // JavaScript's \s.
    private val WORD = Regex("[a-z][a-z'-]+"); private val MARKS = Regex("[\\u0300-\\u036f]")
    fun localPart(address: String?): String = address.orEmpty().split('@')[0]
    fun domainOf(address: String?): String = address.orEmpty().split('@').getOrNull(1).orEmpty()
    fun isMachine(from: Address?): Boolean = MACHINE.matches(localPart(from?.address))
    fun looksLikePerson(from: Address?): Boolean {
        val words = MARKS.replace(Normalizer.normalize(from?.name.orEmpty().lowercase(), Normalizer.Form.NFKD), "").split(SPACES).filter { WORD.matches(it) }
        if (words.size < 2) return false
        val local = localPart(from?.address).lowercase()
        return listOf(words.first(), words.last()).any { it.length >= 3 && local.contains(it) }
    }
    fun toMe(m: MessageSummary, own: List<String>): Boolean = own.map { it.lowercase() }.let { mine -> m.to.any { it.address.lowercase() in mine } }
    fun presetsFor(m: MessageSummary, own: List<String> = emptyList(), vip: Boolean = false, known: Boolean = false): List<RuleResult> {
        val s = m.signals ?: MailSignals()
        val tab = m.gmailTab; val from = m.from
        fun personal(strength: Strength) = RuleResult(if (toMe(m, own)) "needs-you" else "to-read", strength)
        val out = ArrayList<RuleResult>()
        if (vip) out += RuleResult("needs-you", Strength.STRONG)
        if (s.campaign || tab == "promotions" || MARKETING.matches(localPart(from.address))) out += RuleResult("promotions", Strength.STRONG)
        if (MONEY.containsMatchIn(m.subject)) out += RuleResult("money", Strength.WEAK)
        if (isMachine(from) || s.auto) out += RuleResult("updates", Strength.STRONG)
        else if (tab == "social" || tab == "updates" || tab == "forums") out += RuleResult("updates", Strength.WEAK)
        // An unsubscribe link: a newsletter, unless it comes from someone you write to (a mailing list).
        if (s.list) out += (if (known) personal(Strength.WEAK) else RuleResult("promotions", Strength.WEAK))
        else if (s.bulk) out += RuleResult("updates", Strength.WEAK)
        if (out.isNotEmpty()) return out
        val colleague = own.any { domainOf(it).lowercase() == domainOf(from.address).lowercase() }
        if (known || colleague || looksLikePerson(from) || Sites.siteOf(from.address) == null) return listOf(personal(Strength.WEAK))
        return listOf(RuleResult("updates", Strength.WEAK))
    }
    fun presetFor(m: MessageSummary, own: List<String> = emptyList(), vip: Boolean = false, known: Boolean = false, order: List<String> = PRESETS): RuleResult {
        fun rank(preset: String): Int = order.indexOf(preset).let { if (it < 0) order.size + PRESETS.indexOf(preset) else it }
        return presetsFor(m, own, vip, known).sortedBy { rank(it.preset) }.first()
    }
}
/** Desktop's logos.js siteOf: "nieuwsbrieven.anwb.nl" is "anwb.nl", "mail.bbc.co.uk" is "bbc.co.uk". */
object Sites {
    private val PERSONAL = setOf("gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "hotmail.nl", "live.com", "live.nl", "msn.com",
        "yahoo.com", "yahoo.nl", "ymail.com", "icloud.com", "me.com", "mac.com", "aol.com", "mail.com", "gmx.com", "gmx.net", "gmx.de", "web.de",
        "proton.me", "protonmail.com", "pm.me", "tutanota.com", "fastmail.com", "hey.com", "duck.com", "ziggo.nl", "kpnmail.nl", "kpnplanet.nl",
        "planet.nl", "home.nl", "hetnet.nl", "xs4all.nl", "telfort.nl", "casema.nl", "chello.nl", "upcmail.nl", "quicknet.nl", "tele2.nl",
        "online.nl", "zonnet.nl", "freedom.nl", "caiway.nl", "solcon.nl", "onsbrabantnet.nl", "telenet.be", "skynet.be")
    private val SECOND_LEVEL = setOf("co", "com", "org", "net", "ac", "gov", "edu", "ltd", "plc")
    private val DOMAIN = Regex("[a-z0-9.-]+\\.[a-z]{2,}", RegexOption.IGNORE_CASE)
    fun siteOf(address: String?): String? {
        val domain = address.orEmpty().split('@').getOrNull(1)
        if (domain.isNullOrEmpty() || !DOMAIN.matches(domain)) return null
        val labels = domain.lowercase().split('.')
        val site = labels.takeLast(if (labels.size > 2 && labels.last().length == 2 && labels[labels.size - 2] in SECOND_LEVEL) 3 else 2).joinToString(".")
        return if (site in PERSONAL || domain.lowercase() in PERSONAL) null else site
    }
}
@Serializable data class MailSignals(val list: Boolean = false, val bulk: Boolean = false, val auto: Boolean = false, val campaign: Boolean = false) {
    companion object {
        val HEADERS = listOf("list-id", "list-unsubscribe", "precedence", "auto-submitted", "feedback-id", "x-campaign", "x-mailer")
        private val BULK_MAILERS = Regex(
            "mailchimp|sendgrid|mailgun|hubspot|marketo|salesforce|klaviyo|brevo|sendinblue|mailjet|customer\\.io|campaign|newsletter|" +
                "mailerlite|constant ?contact|acoustic|exacttarget|emarsys|selligent|spotler|laposta", RegexOption.IGNORE_CASE)
        private val PRECEDENCE = Regex("bulk|list|junk", RegexOption.IGNORE_CASE); private val NO = Regex("no", RegexOption.IGNORE_CASE)
        private val FOLD = Regex("\\r?\\n[ \\t]+"); private val LINE = Regex("\\r?\\n")
        fun headerMap(raw: String?): Map<String, String> = if (raw.isNullOrEmpty()) emptyMap() else LinkedHashMap<String, String>().apply {
            for (line in FOLD.replace(raw, " ").split(LINE)) {
                val i = line.indexOf(':')
                if (i > 0) put(line.substring(0, i).trim().lowercase(), line.substring(i + 1).trim())
            }
        }
        fun parse(raw: String?): MailSignals = of(headerMap(raw))
        fun fromHeaders(headers: Map<String, String>?): MailSignals = of(headers.orEmpty().mapKeys { it.key.lowercase() })
        private fun of(h: Map<String, String>): MailSignals {
            fun has(name: String) = !h[name].isNullOrEmpty() // JavaScript reads an empty header value as false.
            return MailSignals(list = has("list-id") || has("list-unsubscribe"), bulk = PRECEDENCE.matches(h["precedence"].orEmpty()) || has("feedback-id"),
                auto = has("auto-submitted") && !NO.matches(h.getValue("auto-submitted")),
                campaign = has("x-campaign") || BULK_MAILERS.containsMatchIn(h["x-mailer"].orEmpty()))
        }
    }
}
data class JevAnswer(val category: String, val confidence: Double, val model: String)
/** A failed Jev call: `key` (TypeSafe refused the key), `busy`, `server`, `network` or `answer` (a choice it didn't offer). */
class JevError(val code: String, val status: Int = 0) : Exception(code)
interface JevApi { val model: String; suspend fun classify(key: String, m: MessageSummary, categories: List<Category>, toMe: Boolean): JevAnswer }
/** Jev, TypeSafe's decision model: one choice question per email, the person's categories as its options (https://docs.typesafe.ai). */
class Jev(base: OkHttpClient, private val endpoint: String = ENDPOINT) : JevApi {
    // Every byte of an answer counts, framing too, while connections stay open: a TLS handshake per email would slow a sort (#252).
    private val client = ConnectionMeter(MAX_ANSWER + FRAMING_ALLOWANCE).client(base)
        .callTimeout(TIMEOUT_S, TimeUnit.SECONDS).readTimeout(TIMEOUT_S, TimeUnit.SECONDS).followRedirects(false).build()
    override val model: String = MODEL
    override suspend fun classify(key: String, m: MessageSummary, categories: List<Category>, toMe: Boolean): JevAnswer =
        withContext(Dispatchers.IO) { ask(key, m, categories, toMe) }
    private suspend fun ask(key: String, m: MessageSummary, categories: List<Category>, toMe: Boolean): JevAnswer {
        val names = optionNames(categories)
        // identity: the limit is on what was downloaded, and a gzip header can carry megabytes of padding before a few bytes of JSON.
        val request = Request.Builder().url(endpoint).header("Authorization", "Bearer $key").header("Accept-Encoding", "identity")
            .post(RukooJson.encodeToString(JsonObject.serializer(), body(m, categories, names, toMe)).toRequestBody(JSON)).build()
        val response = try {
            client.newCall(request).awaitResponse()
        } catch (e: TooMuchRead) { throw JevError("server") } catch (e: IOException) { throw JevError("network") }
        val json = response.use { res -> if (res.compressed()) throw JevError("server", res.code)
            val text = try {
                res.body?.source()?.let { source ->
                    source.request(MAX_ANSWER + 1)
                    if (source.buffer.size > MAX_ANSWER) throw JevError("server", res.code)
                    source.buffer.readUtf8()
                } ?: ""
            } catch (e: TooMuchRead) { throw JevError("server", res.code) } catch (e: IOException) { throw JevError("network") }
            val parsed = runCatching { RukooJson.parseToJsonElement(text) as? JsonObject }.getOrNull()
            if (res.code !in 200..299 || parsed == null) throw JevError(when (res.code) { 401, 403 -> "key"; 429, 529 -> "busy"; else -> "server" }, res.code)
            parsed
        }
        return answer(json, names)
    }
    companion object {
        const val ENDPOINT = "https://api.typesafe.ai/v1/systemone"
        const val MODEL = "jev-1.13.0" // Fixed, so the sorting doesn't change when TypeSafe moves jev-latest.
        const val TEXT_CHARS = 1000; private const val TIMEOUT_S = 20L
        const val MAX_ANSWER = 1024L * 1024
        private val MODEL_NAME = Regex("[a-z0-9.-]{1,40}")
        private val JSON = "application/json".toMediaType()
        private val MARKS = Regex("[\\u0300-\\u036f]"); private val NOT_WORD = Regex("[^a-z0-9]+")
        private val EDGES = Regex("^_+|_+$")
        fun optionNames(categories: List<Category>): LinkedHashMap<String, String> {
            val names = LinkedHashMap<String, String>(); val taken = HashSet<String>()
            for (c in categories) {
                val base = EDGES.replace(NOT_WORD.replace(MARKS.replace(Normalizer.normalize(c.name.ifEmpty { c.id }, Normalizer.Form.NFKD), "")
                    .lowercase(), "_"), "").take(40).ifEmpty { "category" }
                var name = base; var i = 2
                while (name in taken) name = "${base}_${i++}"
                taken += name; names[c.id] = name
            }
            return names
        }
        /** What Jev reads about one email. Nothing else of the mail leaves the phone. */
        fun emailState(m: MessageSummary, toMe: Boolean): JsonObject = (m.signals ?: MailSignals()).let { s ->
            buildJsonObject {
                putJsonObject("from") { put("name", m.from.name); put("address", m.from.address) }
                put("addressed_to_me", toMe); put("subject", m.subject)
                put("text", m.preview.take(TEXT_CHARS)); put("has_attachments", m.hasAttachments)
                put("mailing_list", s.list); put("sent_in_bulk", s.bulk)
                put("sent_automatically", s.auto); put("marketing_software", s.campaign)
                if (!m.gmailTab.isNullOrEmpty()) put("gmail_tab", m.gmailTab)
            }
        }
        fun body(m: MessageSummary, categories: List<Category>, names: Map<String, String>, toMe: Boolean): JsonObject = buildJsonObject {
            put("model", MODEL); put("state", emailState(m, toMe))
            putJsonObject("questions") { putJsonObject("category") {
                put("type", "choice")
                put("instructions", "Which of these inbox categories does this email belong in? Read each category's description. " +
                    "When more than one fits, choose the one listed first.")
                putJsonObject("criteria") { for (c in categories) put(names.getValue(c.id), c.description.ifEmpty { c.name }) }
            } }
        }
        fun answer(res: JsonObject, names: Map<String, String>): JevAnswer {
            val answer = (res["answers"] as? JsonObject)?.get("category") as? JsonObject
            val choice = (answer?.get("choice") as? JsonPrimitive)?.content
            val chosen = names.entries.firstOrNull { it.value == choice } ?: throw JevError("answer")
            val confidence = (answer?.get("confidence") as? JsonPrimitive)?.doubleOrNull ?: 0.0
            val model = (res["model"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { MODEL_NAME.matches(it) } ?: MODEL
            return JevAnswer(chosen.key, confidence, model)
        }
    }
}
class EngineCategoryMail(private val engine: MailEngine, scope: CoroutineScope) : CategoryMail {
    @Volatile private var written: Set<String> = emptySet()
    init { // Addresses in the Sent folders, worked out again whenever they change (desktop does it at most every 30 s).
        scope.launch {
            engine.messages(MailView(ViewKind.SENT)).collect { list ->
                written = list.asSequence().flatMap { it.to + it.cc }.map { Categories.lower(it.address) }.filter { it.isNotEmpty() }.toHashSet()
            }
        }
    }
    override val accounts: List<Account> get() = engine.accounts.value
    override suspend fun inboxes(): List<Pair<Account, List<MessageSummary>>> = engine.accounts.value.map { acc ->
        acc to engine.folders.value[acc.id].orEmpty().filter { it.role == FolderRole.INBOX }.flatMap { engine.listMessages(MailView.folder(acc.id, it.path)) }
    }
    override fun writtenTo(): Set<String> = written
    // Desktop sorts after each 'updated'; the first one counts too: a cache loaded before the categories started never changes.
    override val changes: Flow<Unit> = engine.messages(MailView.AllInboxes).map { }
}
class ResourceCategoryTexts(private val context: Context) : CategoryTexts {
    private fun text(id: String, name: Boolean): String = context.resources.getString(when (id) {
        "needs-you" -> if (name) R.string.categories_presets_needs_you_name else R.string.categories_presets_needs_you_description
        "to-read" -> if (name) R.string.categories_presets_to_read_name else R.string.categories_presets_to_read_description
        "money" -> if (name) R.string.categories_presets_money_name else R.string.categories_presets_money_description
        "updates" -> if (name) R.string.categories_presets_updates_name else R.string.categories_presets_updates_description
        else -> if (name) R.string.categories_presets_promotions_name else R.string.categories_presets_promotions_description
    })
    override fun presetName(id: String): String = text(id, true)
    override fun presetDescription(id: String): String = text(id, false)
}
