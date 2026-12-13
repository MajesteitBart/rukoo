package nl.bvdm.rukoo.mail

import android.content.Context
import androidx.annotation.StringRes
import java.io.*
import java.security.MessageDigest
import java.time.ZoneId
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.sync.*
import kotlinx.serialization.builtins.*
import kotlinx.serialization.json.*
import nl.bvdm.rukoo.R
import nl.bvdm.rukoo.categories.Categories
import nl.bvdm.rukoo.core.*
import nl.bvdm.rukoo.mail.compose.*
import nl.bvdm.rukoo.mail.demo.DemoSession
import nl.bvdm.rukoo.mail.engine.*
import nl.bvdm.rukoo.mail.google.*
import nl.bvdm.rukoo.mail.html.*
import nl.bvdm.rukoo.mail.mime.*
import nl.bvdm.rukoo.mail.model.*
import nl.bvdm.rukoo.mail.net.SafeHttp
import nl.bvdm.rukoo.mail.session.*
import nl.bvdm.rukoo.mail.sync.*
import nl.bvdm.rukoo.settings.*
import nl.bvdm.rukoo.ui.Mailto
import okhttp3.OkHttpClient
import okhttp3.Request

typealias MailStrings = AppStrings
internal fun MailStrings.fail(@StringRes id: Int, vararg args: Any, code: String? = null, cause: Throwable? = null): Nothing =
    throw MailException(get(id, *args), code, cause)
class MailException(message: String, val code: String? = null, cause: Throwable? = null) : Exception(message, cause)
interface MailEngine {
    val accounts: StateFlow<List<Account>>; val loaded: StateFlow<Boolean>
    val folders: StateFlow<Map<String, List<Folder>>>; val sync: StateFlow<SyncStatus>
    val unreadCount: StateFlow<Int>; val events: SharedFlow<MailEvent>
    val prefs: StateFlow<MailPrefs>
    fun messages(view: MailView, query: String = "", sort: SortOrder = SortOrder.DATE_DESC): Flow<List<MessageSummary>>
    suspend fun listMessages(view: MailView, query: String = "", sort: SortOrder = SortOrder.DATE_DESC): List<MessageSummary>
    fun counts(accountId: String? = null): Flow<MailCounts>; suspend fun summary(id: String): MessageSummary?
    suspend fun findByMessageId(messageId: String, accountId: String? = null): List<MessageSummary>
    suspend fun findMoved(accountId: String, messageId: String, fromFolder: String? = null): String?
    suspend fun pinOf(id: String): MessagePin?; suspend fun fullMessage(id: String): FullMessage
    suspend fun rawSource(id: String): ByteArray; suspend fun attachment(id: String, index: Int): AttachmentContent
    suspend fun attachmentFile(id: String, index: Int): File; suspend fun refresh(accountId: String? = null)
    suspend fun openFolder(accountId: String, path: String)
    suspend fun setFlags(ids: List<String>, unread: Boolean? = null, starred: Boolean? = null, answered: Boolean? = null)
    suspend fun markAllRead(view: MailView): Int; suspend fun archive(ids: List<String>): MoveResult
    suspend fun move(ids: List<String>, targetPath: String): MoveResult; suspend fun delete(ids: List<String>, force: Boolean = false): DeleteResult
    fun canUndo(oldId: String): Boolean; suspend fun undoMove(oldIds: List<String>): UndoResult
    suspend fun createFolder(accountId: String, name: String): String; suspend fun send(message: OutgoingMessage)
    suspend fun unsubscribe(id: String): UnsubscribeResult; fun archiveFolder(accountId: String): String?
    fun identities(accountId: String): List<Identity>; suspend fun contacts(): List<Address>
    suspend fun addImapAccount(input: ImapAccountInput): Account; suspend fun addDemoAccount(): Account
    suspend fun importAccounts(imported: List<ImportedAccount>, googleClient: GoogleClient?): List<Account>
    suspend fun updateAccount(id: String, patch: AccountPatch): Account; suspend fun removeAccount(id: String)
    suspend fun updatePrefs(transform: (MailPrefs) -> MailPrefs): MailPrefs; fun signatureFor(accountId: String): Signature?
    suspend fun replyFields(id: String, kind: ReplyKind): ComposerFields; suspend fun saveDraft(message: OutgoingMessage): String?
    suspend fun discardDraft(id: String); suspend fun googleClient(): GoogleClient?
    suspend fun setGoogleClient(client: GoogleClient)
    suspend fun signInWithGoogle(openUrl: (String) -> Unit, reauthAccountId: String? = null): Account
    companion object { const val UNSUPPORTED = "unsupported" }
}
fun interface SessionFactory { fun create(account: Account, credentials: Credentials): MailSession }
private fun sha1Hex(text: String) = MessageDigest.getInstance("SHA-1").digest(text.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }
/** The phone's mail engine, a port of desktop's Engine (src/main/engine.js, spec 4). [onNewMail] runs on the engine's thread. */
@OptIn(ExperimentalCoroutinesApi::class)
class RukooMailEngine(private val dir: File, private val attachmentsDir: File, private val scope: CoroutineScope, private val cipher: SecretCipher,
    private val strings: MailStrings, private val http: OkHttpClient, private val clock: Clock = Clock.System, private val googleAuth: GoogleAuth? = null,
    sessionFactory: SessionFactory? = null, private val safeHttp: SafeHttp = SafeHttp(http), private val zone: () -> ZoneId = { ZoneId.systemDefault() },
    private val locale: () -> Locale = { Locale.getDefault() }, private val saveDelayMs: Long = Limits.CACHE_SAVE_DELAY_MS,
    private val onAccountAdded: suspend (accountId: String) -> Unit = {},
    private val onAccountRemoved: suspend (accountId: String, firstLeft: String?) -> Unit = { _, _ -> },
    private val onNewMail: (List<MessageSummary>) -> Unit = {}, private val onAccountsChanged: (List<Account>) -> Unit = {},
    private val io: CoroutineDispatcher = Dispatchers.IO, private val compute: CoroutineDispatcher = Dispatchers.Default,
    private val engine: CoroutineDispatcher = compute.limitedParallelism(1),
) : MailEngine {
    private val ready = CompletableDeferred<Unit>()
    private val factory: SessionFactory = sessionFactory ?: SessionFactory { account, credentials ->
        if (account.type == AccountType.DEMO) DemoSession(File(dir, DemoSession.FILE_NAME), strings, clock, zone(), io)
        else ImapSession(account, credentials, strings)
    }
    private val _accounts = MutableStateFlow<List<Account>>(emptyList()); override val accounts: StateFlow<List<Account>> = _accounts.asStateFlow()
    private val _loaded = MutableStateFlow(false); override val loaded: StateFlow<Boolean> = _loaded.asStateFlow()
    private val cacheStore = MailCacheStore(dir, scope, engine, io, saveDelayMs)
    private val caches get() = cacheStore.state
    private val _prefs = MutableStateFlow(MailPrefs()); override val prefs: StateFlow<MailPrefs> = _prefs.asStateFlow()
    private val snapshot: StateFlow<MailSnapshot> =
        combine(_accounts, caches, _prefs) { a, c, p -> MailSnapshot(a, c, p) }.stateIn(scope, SharingStarted.Eagerly, MailSnapshot())
    private fun <T> derived(f: (MailSnapshot) -> T): Flow<T> = snapshot.map { f(it) }.distinctUntilChanged().flowOn(compute)
    private fun folderList(acc: Account, cache: AccountCache) = cache.folders.map { f ->
        val box = cache.boxes[f.path]
        Folder(acc.id, f.path, f.name, f.role, f.delimiter, f.specialUse, box?.messages?.count { it.unread } ?: 0, box?.messages?.size ?: 0)
    }
    override val folders: StateFlow<Map<String, List<Folder>>> =
        derived { s -> s.accounts.associate { it.id to folderList(it, s.caches[it.id] ?: AccountCache()) } }.stateIn(scope, SharingStarted.Eagerly, emptyMap())
    private val running = MutableStateFlow<Set<String>>(emptySet())
    override val sync: StateFlow<SyncStatus> = combine(running, caches) { r, c ->
        SyncStatus(running = r, errors = c.mapNotNull { (id, cache) -> cache.error?.let { id to it } }.toMap(),
            lastSync = c.mapNotNull { (id, cache) -> cache.lastSync?.let { id to it } }.toMap())
    }.stateIn(scope, SharingStarted.Eagerly, SyncStatus())
    override val unreadCount: StateFlow<Int> = derived { MailViews.unreadCount(it) }.stateIn(scope, SharingStarted.Eagerly, 0)
    private val _events = MutableSharedFlow<MailEvent>(extraBufferCapacity = 64); override val events: SharedFlow<MailEvent> = _events
    private var secrets: Map<String, String> = emptyMap(); private val sessions = mutableMapOf<String, MailSession>()
    private val syncJobs = mutableMapOf<String, Deferred<List<MessageSummary>>>(); private val pending = mutableMapOf<String, PendingPatch>()
    private val flagLocks = ConcurrentHashMap<String, Mutex>(); private val downloads = mutableMapOf<String, Download>()
    private val prefetching = mutableSetOf<String>(); private val tokens = mutableMapOf<String, TokenEntry>()
    private val parsedCache = object : LinkedHashMap<String, ParsedMail>(8, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, ParsedMail>?) = size > 4
    }
    private val undoable = ConcurrentHashMap<String, UndoRecord>()
    @Volatile private var closed = false
    private class UndoRecord(val accountId: String, val folder: String, val destination: String, val uid: Long, val uidValidity: String,
        val msg: CachedMessage, val at: Long)
    private class Download(val background: Boolean, val raw: Deferred<ByteArray>)
    private class TokenEntry(val accessToken: String?, val expiresAt: Long, val refreshing: Deferred<String>? = null)
    private class Stored(val accounts: List<Account>, val secrets: Map<String, String>, val prefs: MailPrefs, val caches: Map<String, AccountCache>)
    private class Located(val acc: Account, val folder: String, val uid: Long, val box: CachedBox, val msg: CachedMessage, val id: String)
    private val accountsFile get() = File(dir, "accounts.json")
    private val secretsFile get() = File(dir, "secrets.json"); private val prefsFile get() = File(dir, "prefs.json")
    init { scope.launch(engine) {
        try {
            val stored = withContext(io) { load() }
            // Published only when every file read: an engine started from half its data would write over the rest.
            secrets = stored.secrets; _prefs.value = stored.prefs
            caches.value = stored.caches; _accounts.value = stored.accounts
            ready.complete(Unit); _loaded.value = true
            onAccountsChanged(_accounts.value)
        } catch (e: Exception) {
            AppLog.e(TAG, "could not read the mail data", e)
            ready.completeExceptionally(MailException(strings.get(R.string.engine_errors_storage), "storage", e))
        }
    } }
    private fun load(): Stored {
        val list = JsonFiles.read(accountsFile, ACCOUNTS, emptyList()); val secrets = JsonFiles.read(secretsFile, SECRETS, emptyMap())
        val prefs = JsonFiles.read(prefsFile, MailPrefs.serializer(), MailPrefs())
        // Stored signatures are cleaned again, in case a file was edited by hand (engine.js:172-173).
        return Stored(list.map { acc -> acc.signatureHtml?.let { acc.copy(signatureHtml = SignatureHtml.reclean(it).ifEmpty { null }) } ?: acc },
            secrets, prefs.copy(signatureHtml = SignatureHtml.reclean(prefs.signatureHtml)), list.associate { it.id to cacheStore.load(it.id) })
    }
    private suspend fun <T> on(block: suspend () -> T): T = withContext(engine) { ready.await(); block() }
    /** Like [on], but runs to the end once started: a caller that goes away must not leave an optimistic change that never reached the server. */
    private suspend fun <T> change(block: suspend () -> T): T = withContext(engine + NonCancellable) { ready.await(); block() }
    private inline fun <T> friendlyErrors(block: () -> T): T = recoverUnlessCancelled({ throw FriendlyErrors.wrap(it, strings) }, block)
    private suspend fun persistAccounts() = withContext(io) {
        JsonFiles.write(accountsFile, ACCOUNTS, _accounts.value); JsonFiles.write(secretsFile, SECRETS, secrets)
    }
    suspend fun flush() = on { cacheStore.flush() }
    private fun accountOrNull(id: String) = _accounts.value.firstOrNull { it.id == id }
    private fun account(id: String): Account = accountOrNull(id) ?: strings.fail(R.string.engine_errors_account_missing, code = "account")
    private fun friendly(e: Throwable) = FriendlyErrors.message(e, strings)
    private fun credentials(acc: Account, plainSecret: String? = null): Credentials =
        if (acc.auth == AuthKind.OAUTH2) Credentials.OAuth { accessToken(acc.id, plainSecret) }
        else Credentials.Password(plainSecret ?: secrets[acc.id]?.let(cipher::decrypt).orEmpty())
    private fun session(acc: Account): MailSession = sessions.getOrPut(acc.id) { factory.create(acc, credentials(acc)) }
    private suspend fun accessToken(accountId: String, refreshToken: String? = null): String = withContext(engine) {
        val cached = tokens[accountId]
        if (cached?.accessToken != null && cached.expiresAt - clock.now() > 60_000) return@withContext cached.accessToken
        cached?.refreshing?.let { return@withContext it.await() }
        val google = googleAuth ?: strings.fail(R.string.engine_errors_google_unavailable, code = "no_client")
        val secret = refreshToken ?: secrets[accountId]?.let(cipher::decrypt) ?: strings.fail(R.string.engine_errors_google_expired, code = "invalid_grant")
        lateinit var entry: TokenEntry
        val job = scope.async(engine, start = CoroutineStart.LAZY) {
            val grant = google.refresh(secret)
            if (tokens[accountId] === entry) {
                tokens[accountId] = TokenEntry(grant.accessToken, grant.expiresAt); grant.scopes?.let { setScopes(accountId, it) }
            }
            grant.accessToken
        }
        entry = TokenEntry(null, 0, job); tokens[accountId] = entry
        try { job.await() } catch (e: Exception) { if (tokens[accountId] === entry) tokens.remove(accountId); throw e }
    }
    private suspend fun setScopes(accountId: String, scopes: List<String>) {
        val next = scopes.distinct().sorted(); val acc = accountOrNull(accountId)?.takeIf { it.scopes != next } ?: return
        replaceAccount(acc.copy(scopes = next)); persistAccounts()
    }
    private fun replaceAccount(acc: Account) = _accounts.update { list -> list.map { if (it.id == acc.id) acc else it } }
    override fun identities(accountId: String): List<Identity> = accountOrNull(accountId)?.let(MailViews::identities).orEmpty()
    override fun signatureFor(accountId: String): Signature? {
        val acc = accountOrNull(accountId) ?: return null; val general = acc.signature == null && acc.signatureHtml.isNullOrEmpty()
        val prefs = _prefs.value; val text = if (general) prefs.signature else acc.signature.orEmpty()
        val html = if (general) prefs.signatureHtml else acc.signatureHtml.orEmpty()
        val shownText = if (html.isNotEmpty()) SignatureHtml.text(html) else text
        return if (shownText.isBlank() && html.isEmpty()) null else Signature(shownText, html.ifEmpty { MailText.esc(text).replace("\n", "<br>") })
    }
    override fun archiveFolder(accountId: String): String? = caches.value[accountId]?.archiveFolder()?.path
    override suspend fun refresh(accountId: String?) = on {
        if (accountId != null) { friendlyErrors { syncAccount(accountId).await() }; return@on }
        val jobs = _accounts.value.map { it to syncAccount(it.id) }; val errors = mutableListOf<String>()
        for ((acc, job) in jobs) recoverUnlessCancelled({ e -> errors += "${acc.email}: ${friendly(e)}" }) { job.await() }
        if (errors.isNotEmpty()) throw MailException(errors.joinToString("\n"), "sync")
    }
    private fun syncAccount(id: String, extraFolders: List<String> = emptyList()): Deferred<List<MessageSummary>> {
        syncJobs[id]?.takeIf { it.isActive }?.let { return it }
        val job = scope.async(engine, start = CoroutineStart.LAZY) {
            try { runSync(id, extraFolders) } finally { syncJobs.remove(id); running.update { it - id } }
        }
        syncJobs[id] = job; running.update { it + id }
        return job.also { it.start() }
    }
    private suspend fun runSync(id: String, extraFolders: List<String>): List<MessageSummary> {
        var acc = accountOrNull(id) ?: return emptyList()
        if (acc.auth == AuthKind.OAUTH2 && acc.aliasesFetchedAt == null)
            recoverUnlessCancelled({ e -> AppLog.w(TAG, "Gmail aliases unavailable", e) }) { fetchGmailAliasesNow(id) }
        acc = accountOrNull(id) ?: return emptyList(); val fresh = mutableListOf<MessageSummary>()
        var failed: Exception? = null
        try {
            val listed = session(acc).listFolders(background = true); cacheStore.change(id, persist = false) { it.copy(folders = listed) }
            val cache = caches.value[id] ?: return emptyList()
            val targets = cache.folders.filter { it.role in Limits.SYNC_ROLES }.map { it.path }.toMutableList()
            cache.archiveFolder()?.path?.let { if (it !in targets) targets += it }
            for (p in extraFolders + cache.boxes.keys) if (p !in targets && cache.folder(p) != null) targets += p
            for (p in targets) recoverUnlessCancelled({ e ->
                // A failing folder leaves the others to sync, but not once the engine closed or the account went: that opens a new session.
                if (closed || accountOrNull(id) == null) throw e
                AppLog.w(TAG, "folder sync failed", e); if (failed == null) failed = e
            }) { fresh += syncFolderInto(acc, p, background = true) }
            val error = failed?.let { friendly(it) }; val complete = failed == null
            cacheStore.change(id) { c ->
                c.copy(boxes = c.boxes.filterKeys { k -> c.folder(k) != null }, lastSync = if (complete) clock.now() else c.lastSync, error = error)
            }
        } catch (e: CancellationException) { throw e } catch (e: Exception) { cacheStore.change(id) { it.copy(error = friendly(e)) }; throw e }
        // New mail in the folders that did sync is announced now: the next sync no longer sees it as new.
        if (fresh.isNotEmpty()) announce(fresh)
        scope.launch(engine) { prefetch(id) }; failed?.let { throw it }
        return fresh
    }
    private fun announce(fresh: List<MessageSummary>) {
        _events.tryEmit(MailEvent.NewMail(fresh)); runCatching { onNewMail(fresh) }.onFailure { AppLog.w(TAG, "new-mail listener failed", it) }
    }
    private suspend fun syncFolderInto(acc: Account, path: String, background: Boolean = false): List<MessageSummary> {
        val cache = caches.value[acc.id] ?: return emptyList()
        val info = cache.folder(path); val prev = cache.boxes[path]
        val known = prev?.messages?.associateBy { it.uid }.orEmpty(); val inbox = info?.role == FolderRole.INBOX
        val res = session(acc).syncFolder(path, if (inbox) Limits.INBOX else Limits.DEFAULT, known, prev?.uidValidity, background,
            signals = inbox, gmailTabs = inbox && acc.provider == "google", olderUnseen = inbox)
        cacheStore.change(acc.id, persist = false) { c ->
            val messages = CacheOps.applyPending(acc.id, path, res.messages, pending)
            c.copy(boxes = c.boxes + (path to CachedBox(res.uidValidity, res.exists, clock.now(), messages, res.olderUnseen.takeIf { inbox })))
        }
        if (prev != null && prev.uidValidity != res.uidValidity) {
            // Old uids point at other messages now: their bodies and undo records are worthless.
            withContext(io) { cacheStore.bodiesDir(acc.id).deleteRecursively() }
            undoable.entries.removeIf { it.value.accountId == acc.id && it.value.destination == path }
        }
        val prefs = _prefs.value
        return CacheOps.freshMail(prev, res, inbox) { MailViews.isSpam(prefs, it.from) }.map { MailViews.publicMessage(acc, path, info, it, prefs) }
    }
    private suspend fun syncFolderAndNotify(acc: Account, path: String) =
        syncFolderInto(acc, path).let { fresh -> cacheStore.schedule(acc.id); if (fresh.isNotEmpty()) announce(fresh) }
    private fun resyncIfCached(acc: Account, path: String) {
        if (caches.value[acc.id]?.boxes?.containsKey(path) != true) return
        scope.launch(engine) {
            recoverUnlessCancelled({ e -> AppLog.w(TAG, "folder sync failed", e) }) { if (accountOrNull(acc.id) != null) syncFolderAndNotify(acc, path) }
        }
    }
    override suspend fun openFolder(accountId: String, path: String) = on { friendlyErrors { openFolderNow(accountId, path) } }
    private suspend fun openFolderNow(accountId: String, path: String) {
        val box = caches.value[accountId]?.boxes?.get(path)
        if (box == null || clock.now() - box.syncedAt >= Limits.OPEN_FOLDER_FRESH_MS) syncFolderAndNotify(account(accountId), path)
    }
    override fun messages(view: MailView, query: String, sort: SortOrder): Flow<List<MessageSummary>> =
        derived { MailViews.list(it, view, query, sort, locale()) }
    override suspend fun listMessages(view: MailView, query: String, sort: SortOrder): List<MessageSummary> =
        on { MailViews.list(live(), view, query, sort, locale()) }
    private fun live() = MailSnapshot(_accounts.value, caches.value, _prefs.value)
    override fun counts(accountId: String?): Flow<MailCounts> = derived { MailViews.counts(it, accountId) }
    override suspend fun contacts(): List<Address> = on { MailViews.contacts(live()) }
    override suspend fun summary(id: String): MessageSummary? = on { locateOrNull(id)?.let { publicOf(it) } }
    override suspend fun findByMessageId(messageId: String, accountId: String?): List<MessageSummary> =
        on { MailViews.findByMessageId(live(), messageId, accountId) }
    override suspend fun findMoved(accountId: String, messageId: String, fromFolder: String?): String? = on {
        val cache = caches.value[accountId] ?: return@on null; val last = CacheOps.lastMove(cache, messageId, fromFolder) ?: return@on null
        val uid = CacheOps.uidByMessageId(cache, last.folder, messageId) ?: run {
            runCatching { openFolderNow(accountId, last.folder) }; caches.value[accountId]?.let { CacheOps.uidByMessageId(it, last.folder, messageId) }
        }
        uid?.let { MessageIds.encode(accountId, last.folder, it) }
    }
    override suspend fun pinOf(id: String): MessagePin? = on { locateOrNull(id)?.let { MessagePin(it.msg.messageId, it.box.uidValidity) } }
    private fun locateOrNull(id: String): Located? {
        val key = MessageIds.decode(id) ?: return null; val acc = accountOrNull(key.accountId) ?: return null
        val box = caches.value[acc.id]?.boxes?.get(key.folder) ?: return null
        return box.messages.firstOrNull { it.uid == key.uid }?.let { Located(acc, key.folder, key.uid, box, it, id) }
    }
    private fun locate(id: String): Located = locateOrNull(id) ?: strings.fail(R.string.engine_errors_message_missing, code = "missing")
    private fun publicOf(l: Located) = MailViews.publicMessage(l.acc, l.folder, caches.value[l.acc.id]?.folder(l.folder), l.msg, _prefs.value)
    override suspend fun rawSource(id: String): ByteArray = on { rawSourceNow(locate(id)) }
    private suspend fun rawSourceNow(l: Located): ByteArray {
        val file = cacheStore.bodyFile(l.acc.id, l.folder, l.box.uidValidity, l.uid)
        withContext(io) { if (file.exists()) runCatching { file.readBytes() }.getOrNull() else null }?.let { return it }
        return friendlyErrors { download(l.acc, l.box, l.folder, l.uid, file, background = false) }
    }
    private suspend fun download(acc: Account, box: CachedBox, folder: String, uid: Long, file: File, background: Boolean): ByteArray {
        val key = file.path; downloads[key]?.let { running -> if (background || !running.background) return running.raw.await() }
        lateinit var entry: Download
        val raw = scope.async(engine, start = CoroutineStart.LAZY) {
            try {
                val bytes = session(acc).fetchSource(folder, uid, background)
                // Not kept for an account removed meanwhile, or a folder whose uids were reassigned.
                val now = caches.value[acc.id]?.boxes?.get(folder)
                if (accountOrNull(acc.id) != null && now != null && now.uidValidity == box.uidValidity) withContext(io) { runCatching {
                    file.parentFile?.mkdirs(); val tmp = File(file.parentFile, "${file.name}.${Ids.rand(8)}.tmp")
                    tmp.writeBytes(bytes); if (!tmp.renameTo(file)) tmp.delete()
                } }
                bytes
            } finally { if (downloads[key] === entry) downloads.remove(key) }
        }
        entry = Download(background, raw); downloads[key] = entry
        raw.start(); return raw.await()
    }
    private suspend fun prefetch(accountId: String) {
        if (closed || !prefetching.add(accountId)) return
        try {
            recoverUnlessCancelled({}) {
                val acc = accountOrNull(accountId) ?: return; val cache = caches.value[accountId] ?: return
                pruneBodies(accountId, cache); val inbox = cache.folderByRole(FolderRole.INBOX) ?: return
                val box = cache.boxes[inbox.path] ?: return
                for (m in box.messages.sortedByDescending { it.date }.take(Limits.PREFETCH_COUNT)) {
                    if (closed || accountOrNull(accountId) == null) return
                    val file = cacheStore.bodyFile(accountId, inbox.path, box.uidValidity, m.uid)
                    if (m.size > Limits.PREFETCH_MAX_BYTES || withContext(io) { file.exists() }) continue
                    download(acc, box, inbox.path, m.uid, file, background = true)
                }
            }
        } finally { prefetching.remove(accountId) }
    }
    private suspend fun pruneBodies(accountId: String, cache: AccountCache) {
        val keep = HashSet<String>()
        for ((folder, box) in cache.boxes) for (m in box.messages) keep += cacheStore.bodyFile(accountId, folder, box.uidValidity, m.uid).name
        withContext(io) { cacheStore.bodiesDir(accountId).listFiles()?.forEach { if (it.name.endsWith(".eml") && it.name !in keep) it.delete() } }
    }
    private suspend fun parsed(l: Located): ParsedMail {
        val key = "${l.id}|${l.box.uidValidity}"; parsedCache[key]?.let { return it }
        val raw = rawSourceNow(l)
        val parsed = withContext(compute) {
            // A crafted message the mail library still parses recursively: an error, not a crash.
            try { MimeParser.parse(raw) } catch (_: StackOverflowError) {
                throw MailException(strings.get(R.string.engine_errors_message_too_deep), "too-deep")
            }
        }
        parsedCache[key] = parsed; return parsed
    }
    private fun attachmentName(filename: String?, index: Int) = filename ?: strings.get(R.string.engine_attachments_default_numbered, index + 1)
    override suspend fun fullMessage(id: String): FullMessage = on {
        val l = locate(id); val p = parsed(l)
        val summary = publicOf(l)
        withContext(compute) {
            val html = p.html?.let { MailHtml.sanitize(it, p.inlineImages()) } ?: MailText.textToHtml(p.text.orEmpty())
            FullMessage(summary = summary, from = p.from.firstOrNull() ?: summary.from, to = p.to, cc = p.cc, bcc = p.bcc, replyTo = p.replyTo,
                subject = p.subject?.takeIf { it.isNotEmpty() } ?: summary.subject, date = p.date ?: summary.date, messageId = p.messageId,
                inReplyTo = p.inReplyTo, references = p.references, html = html, isHtml = p.html != null,
                text = p.text?.takeIf { it.isNotEmpty() } ?: MailText.htmlToPlain(p.html.orEmpty()), unsubscribe = p.unsubscribe,
                attachments = p.attachments.filter { !it.related }
                    .map { AttachmentInfo(it.index, attachmentName(it.filename, it.index), it.contentType, it.size, false, it.contentId) })
        }
    }
    override suspend fun attachment(id: String, index: Int): AttachmentContent = on { attachmentNow(id, index) }
    private suspend fun attachmentNow(id: String, index: Int): AttachmentContent {
        val a = parsed(locate(id)).attachments.getOrNull(index) ?: strings.fail(R.string.engine_errors_attachment_missing, code = "missing")
        return AttachmentContent(attachmentName(a.filename, a.index), a.contentType, a.charset, a.bytes)
    }
    override suspend fun attachmentFile(id: String, index: Int): File {
        val content = attachment(id, index)
        return withContext(io) {
            val folder = File(File(attachmentsDir, sha1Hex(id)), index.toString()).apply { mkdirs() }
            File(folder, safeName(content.filename, index)).apply { writeBytes(content.bytes) }
        }
    }
    private suspend fun <T> withPending(accountId: String, folder: String, uids: List<Long>, patch: PendingPatch, op: suspend () -> T): T {
        val keys = uids.map { CacheOps.pendingKey(accountId, folder, it) }; for (k in keys) pending[k] = pending[k]?.merge(patch) ?: patch
        try { return op() } finally { keys.forEach { pending.remove(it) } }
    }
    override suspend fun setFlags(ids: List<String>, unread: Boolean?, starred: Boolean?, answered: Boolean?): Unit =
        change { setFlagsNow(ids, unread, starred, answered)?.let { throw it } }
    private suspend fun setFlagsNow(ids: List<String>, unread: Boolean?, starred: Boolean?, answered: Boolean?): MailException? {
        val patch = PendingPatch(unread, starred, answered); var error: MailException? = null
        val located = ids.mapNotNull { id ->
            locateOrNull(id) ?: null.also { if (error == null) error = MailException(strings.get(R.string.engine_errors_message_missing), "missing") }
        }
        for ((key, group) in located.groupBy { it.acc.id to it.folder }) {
            val (accountId, folder) = key
            // One folder's flag changes take turns from snapshot to rollback: a rollback must not overwrite a later change still on its way.
            flagLocks.getOrPut("$accountId\n$folder") { Mutex() }.withLock {
                val before = caches.value[accountId]?.boxes?.get(folder)?.messages.orEmpty()
                    .filter { m -> group.any { it.uid == m.uid } }.associateBy { it.uid }
                if (before.isEmpty()) return@withLock
                flagGroup(group.first().acc, folder, before.keys.toList(), before, patch)?.let { if (error == null) error = it }
            }
        }
        return error
    }
    private suspend fun flagGroup(acc: Account, folder: String, uids: List<Long>, before: Map<Long, CachedMessage>, patch: PendingPatch): MailException? {
        val (unread, starred, answered) = patch
        cacheStore.change(acc.id) { c -> uids.fold(c) { a, uid -> CacheOps.updateMessage(a, folder, uid, patch::applyTo) } }
        return recoverUnlessCancelled({ e ->
            cacheStore.change(acc.id) { c -> uids.fold(c) { a, uid ->
                CacheOps.updateMessage(a, folder, uid) { m ->
                    val old = before.getValue(uid)
                    m.copy(unread = if (unread != null && m.unread == unread) old.unread else m.unread,
                        starred = if (starred != null && m.starred == starred) old.starred else m.starred,
                        answered = if (answered != null && m.answered == answered) old.answered else m.answered)
                }
            } }
            FriendlyErrors.wrap(e, strings)
        }) { withPending(acc.id, folder, uids, patch) { session(acc).setFlags(folder, uids, unread, starred, answered) }; null }
    }
    override suspend fun markAllRead(view: MailView): Int = change {
        val ids = MailViews.list(live(), view, "", SortOrder.DATE_DESC).filter { it.unread }.map { it.id }
        setFlagsNow(ids, unread = false, starred = null, answered = null); ids.size
    }
    private fun notFound(id: String) = Failed(id, strings.get(R.string.engine_errors_message_missing))
    private suspend fun <T> removing(accountId: String, folder: String, items: List<Located>, failed: MutableList<Failed>,
        op: suspend (List<Long>) -> T): T? {
        val uids = items.map { it.uid }; cacheStore.change(accountId) { c -> uids.fold(c) { a, uid -> CacheOps.removeMessage(a, folder, uid) } }
        return recoverUnlessCancelled({ e ->
            cacheStore.change(accountId) { c -> items.fold(c) { a, l -> CacheOps.addMessage(a, folder, l.msg) } }
            val text = friendly(e); items.forEach { failed += Failed(it.id, text) }
            null
        }) { withPending(accountId, folder, uids, PendingPatch(removed = true)) { op(uids) } }
    }
    private suspend fun moveGroup(acc: Account, folder: String, items: List<Located>, destination: String, moved: MutableList<Moved>,
        failed: MutableList<Failed>) {
        if (folder == destination) { items.forEach { moved += Moved(it.id, it.id, undoable = false) }; return }
        val outcome = removing(acc.id, folder, items, failed) { uids -> session(acc).move(folder, uids, destination) } ?: return
        val now = clock.now(); undoable.entries.removeIf { now - it.value.at > Limits.UNDO_MS }
        for (l in items) {
            val newUid = outcome.uids[l.uid]
            // Servers without UIDPLUS don't report the new uid; such a move can't be undone.
            val canUndo = newUid != null && outcome.uidValidity != null
            if (canUndo) undoable[l.id] = UndoRecord(acc.id, folder, destination, newUid, outcome.uidValidity, l.msg, now)
            moved += Moved(l.id, newUid?.let { MessageIds.encode(acc.id, destination, it) }, canUndo)
            cacheStore.change(acc.id) { c ->
                // A cached destination gets the message under its new uid at once: the new id works and the next sync doesn't call it new mail.
                val box = c.boxes[destination]
                val ok = newUid != null && box != null && box.uidValidity == outcome.uidValidity
                CacheOps.noteMove(if (ok) CacheOps.addMessage(c, destination, l.msg.copy(uid = newUid)) else c, l.msg.messageId, destination, folder)
            }
        }
        resyncIfCached(acc, destination)
    }
    private suspend fun moveAll(ids: List<String>, target: (Located) -> String?, noTarget: () -> String): MoveResult {
        val moved = mutableListOf<Moved>(); val failed = mutableListOf<Failed>()
        val located = ids.mapNotNull { id -> locateOrNull(id) ?: null.also { failed += notFound(id) } }; var folderUsed: String? = null
        for ((key, group) in located.groupBy { it.acc.id to it.folder }) {
            val destination = target(group.first())
            if (destination == null) noTarget().let { text -> group.forEach { failed += Failed(it.id, text) } } else {
                folderUsed = folderUsed ?: destination; moveGroup(group.first().acc, key.second, group, destination, moved, failed)
            }
        }
        return MoveResult(moved, failed, folderUsed)
    }
    override suspend fun move(ids: List<String>, targetPath: String): MoveResult = change { moveAll(ids, { targetPath }, { "" }) }
    override suspend fun archive(ids: List<String>): MoveResult =
        change { moveAll(ids, { caches.value[it.acc.id]?.archiveFolder()?.path }, { strings.get(R.string.engine_errors_folder_no_archive) }) }
    override suspend fun delete(ids: List<String>, force: Boolean): DeleteResult = change {
        val located = ids.mapNotNull { locateOrNull(it) }; val missing = ids.filter { id -> located.none { it.id == id } }.map { notFound(it) }
        fun trashOf(l: Located) = caches.value[l.acc.id]?.folderByRole(FolderRole.TRASH)?.path
        val (toTrash, forever) = located.partition { l -> trashOf(l)?.let { it != l.folder } == true }
        if (forever.isNotEmpty() && !force) return@change DeleteResult(DeleteOutcome.NEEDS_CONFIRM, MoveResult(failed = missing))
        val moved = mutableListOf<Moved>(); val failed = missing.toMutableList()
        var trashFolder: String? = null
        for ((key, group) in toTrash.groupBy { it.acc.id to it.folder }) {
            val trash = trashOf(group.first())!!; trashFolder = trashFolder ?: trash
            moveGroup(group.first().acc, key.second, group, trash, moved, failed)
        }
        var deleted = 0
        for ((key, group) in forever.groupBy { it.acc.id to it.folder }) {
            removing(key.first, key.second, group, failed) { uids -> session(group.first().acc).deleteForever(key.second, uids) }?.let { deleted += group.size }
        }
        DeleteResult(if (deleted > 0) DeleteOutcome.DELETED else DeleteOutcome.TRASHED, MoveResult(moved, failed, trashFolder))
    }
    override fun canUndo(oldId: String): Boolean = undoable[oldId]?.let { clock.now() - it.at <= Limits.UNDO_MS } == true
    override suspend fun undoMove(oldIds: List<String>): UndoResult = change {
        val restored = mutableListOf<String>(); val failed = mutableListOf<Failed>()
        val records = oldIds.mapNotNull { id ->
            val rec = undoable.remove(id)
            if (rec != null && clock.now() - rec.at <= Limits.UNDO_MS && accountOrNull(rec.accountId) != null) id to rec
            else null.also { failed += Failed(id, strings.get(R.string.engine_errors_undo_expired)) }
        }
        for ((_, group) in records.groupBy { (_, r) -> listOf(r.accountId, r.destination, r.folder, r.uidValidity) }) {
            val first = group.first().second; val acc = account(first.accountId)
            val uids = group.map { it.second.uid }
            cacheStore.change(acc.id) { c -> uids.fold(c) { a, uid -> CacheOps.removeMessage(a, first.destination, uid) } }
            val outcome = recoverUnlessCancelled({ e ->
                resyncIfCached(acc, first.destination)
                val text = if (e is UidValidityChanged) strings.get(R.string.engine_errors_undo_rebuilt) else friendly(e)
                group.forEach { (id, _) -> failed += Failed(id, text) }; null
            }) {
                withPending(acc.id, first.destination, uids, PendingPatch(removed = true)) {
                    session(acc).move(first.destination, uids, first.folder, expectUidValidity = first.uidValidity)
                }
            } ?: continue
            for ((_, rec) in group) {
                val uid = outcome.uids[rec.uid]
                cacheStore.change(acc.id) { c ->
                    CacheOps.noteMove(if (uid != null) CacheOps.addMessage(c, rec.folder, rec.msg.copy(uid = uid)) else c, rec.msg.messageId, rec.folder,
                        rec.destination)
                }
                if (uid != null) restored += MessageIds.encode(acc.id, rec.folder, uid)
            }
            resyncIfCached(acc, first.folder)
        }
        UndoResult(restored, failed)
    }
    override suspend fun createFolder(accountId: String, name: String): String = change {
        val clean = name.trim(); if (clean.isEmpty()) strings.fail(R.string.engine_errors_folder_name_required, code = "name")
        if (clean.length > 100 || Regex("[\\\\/%*]").containsMatchIn(clean)) strings.fail(R.string.engine_errors_folder_invalid_name, code = "name")
        val acc = account(accountId)
        if (caches.value[accountId]?.folders.orEmpty().any { it.name.equals(clean, ignoreCase = true) })
            strings.fail(R.string.engine_errors_folder_duplicate, code = "exists")
        friendlyErrors {
            val created = session(acc).createFolder(clean); val listed = session(acc).listFolders()
            cacheStore.change(accountId) { it.copy(folders = listed) }; created
        }
    }
    private fun cleanSignature(html: String?) =
        try { SignatureHtml.clean(html) } catch (e: SignatureHtml.TooLarge) { strings.fail(R.string.engine_settings_signature_too_large, code = "signature") }
    override suspend fun updatePrefs(transform: (MailPrefs) -> MailPrefs): MailPrefs = change {
        val next = transform(_prefs.value); val html = cleanSignature(next.signatureHtml)
        fun List<String>.cleaned() = map { it.trim().lowercase() }.filter { it.isNotEmpty() }.distinct()
        val cleaned = next.copy(vips = next.vips.cleaned(), spam = next.spam.cleaned(), signatureHtml = html,
            signature = if (html.isNotEmpty()) SignatureHtml.text(html) else next.signature)
        _prefs.value = cleaned; withContext(io) { JsonFiles.write(prefsFile, MailPrefs.serializer(), cleaned) }
        cleaned
    }
    private suspend fun buildMail(acc: Account, message: OutgoingMessage, keepBcc: Boolean): ComposedMail {
        val identity = MailViews.identity(acc, message.from.address.trim().ifEmpty { null })
            ?: strings.fail(R.string.engine_errors_send_identity, message.from.address, code = "identity")
        val body = ComposeBody.build(message.text, if (message.signature) signatureFor(acc.id) else null, message.quote, message.html)
        val (html, inline) = ComposeBody.inlineDataImages(body.html)
        val files = message.attachments.map { a ->
            if (a.sourceMessageId != null && a.sourceIndex != null) {
                val content = attachmentNow(a.sourceMessageId, a.sourceIndex)
                MailAttachment(a.filename.ifEmpty { content.filename }, content.contentType, content.bytes)
            } else {
                val bytes = withContext(io) { File(a.path).readBytes() }; MailAttachment(a.filename.ifEmpty { File(a.path).name }, a.contentType, bytes)
            }
        }
        fun clean(list: List<Address>) = list.map { it.copy(address = it.address.trim()) }.filter { it.address.isNotEmpty() }
        val domain = identity.address.substringAfter('@', "").ifEmpty { "rukoo.invalid" }
        return ComposedMail(from = Address(identity.name.ifEmpty { acc.name }, identity.address), to = clean(message.to), cc = clean(message.cc),
            bcc = clean(message.bcc), subject = message.subject, text = body.text, html = html, inReplyTo = message.inReplyTo?.takeIf { it.isNotBlank() },
            references = message.references.filter { it.isNotBlank() }, date = clock.now(),
            // A Message-ID of our own finds a stored draft again on servers that don't report its uid.
            messageId = "<${Ids.uuid()}@$domain>", attachments = files + inline, keepBcc = keepBcc)
    }
    override suspend fun send(message: OutgoingMessage) = change {
        val acc = account(message.accountId); val mail = buildMail(acc, message, keepBcc = false)
        if (mail.recipients.isEmpty()) strings.fail(R.string.engine_errors_send_no_recipients, code = "recipients")
        mail.recipients.firstOrNull { !emailRe.matches(it.address) }
            ?.let { strings.fail(R.string.engine_common_errors_invalid_email_value, it.address, code = "recipients") }
        val raw = friendlyErrors { session(acc).send(mail) }
        // New settings close the session sending started on: the Sent copy goes through the account's session as it is now, none for a removed one.
        accountOrNull(acc.id)?.let { now ->
            val session = session(now); val sent = caches.value[now.id]?.folderByRole(FolderRole.SENT)
            if (sent != null && !session.savesSentCopy()) {
                runCatching { session.append(sent.path, raw, listOf("\\Seen")) }.onFailure { AppLog.w(TAG, "could not file the Sent copy", it) }
            }
        }
        message.draftId?.let { id -> runCatching { discardDraftNow(id) } }
        if (message.sourceMessageId != null && (message.replyKind == ReplyKind.REPLY || message.replyKind == ReplyKind.REPLY_ALL))
            setFlagsNow(listOf(message.sourceMessageId), unread = null, starred = null, answered = true)
        syncAccount(acc.id); Unit
    }
    override suspend fun saveDraft(message: OutgoingMessage): String? = change {
        val acc = account(message.accountId)
        val drafts = caches.value[acc.id]?.folderByRole(FolderRole.DRAFTS) ?: strings.fail(R.string.engine_errors_folder_no_drafts, code = "drafts")
        val mail = buildMail(acc, message, keepBcc = true)
        friendlyErrors {
            val raw = withContext(compute) { MimeComposer.compose(mail) }
            val uid = session(acc).append(drafts.path, raw, listOf("\\Seen", "\\Draft")); syncFolderInto(acc, drafts.path)
            cacheStore.schedule(acc.id); val stored = uid ?: caches.value[acc.id]?.let { CacheOps.uidByMessageId(it, drafts.path, mail.messageId) }
            if (stored != null) {
                caches.value[acc.id]?.boxes?.get(drafts.path)?.let { box ->
                    val file = cacheStore.bodyFile(acc.id, drafts.path, box.uidValidity, stored)
                    withContext(io) { runCatching { file.apply { parentFile?.mkdirs() }.writeBytes(raw) } }
                }
                message.draftId?.let { id -> runCatching { discardDraftNow(id) } }
            }
            stored?.let { MessageIds.encode(acc.id, drafts.path, it) }
        }
    }
    override suspend fun discardDraft(id: String) = change { discardDraftNow(id) }
    private suspend fun discardDraftNow(id: String) {
        val l = locate(id); cacheStore.change(l.acc.id) { CacheOps.removeMessage(it, l.folder, l.uid) }
        friendlyErrors { session(l.acc).deleteForever(l.folder, listOf(l.uid)) }
    }
    override suspend fun replyFields(id: String, kind: ReplyKind): ComposerFields {
        val m = fullMessage(id)
        return on {
            val acc = account(m.accountId)
            fun label(res: Int) = strings.get(res, "%1\$s")
            val labels = QuoteLabels(strings.get(R.string.engine_composer_quote_marker), label(R.string.engine_composer_quote_from),
                label(R.string.engine_composer_quote_date), label(R.string.engine_composer_quote_to), label(R.string.engine_composer_quote_subject))
            ReplyBuilder.build(kind, m, acc, MailViews.identities(acc), labels, zone(), locale())
        }
    }
    override suspend fun unsubscribe(id: String): UnsubscribeResult {
        val m = fullMessage(id); val u = m.unsubscribe ?: return UnsubscribeResult.Unavailable
        if (on { account(m.accountId) }.type == AccountType.DEMO) return UnsubscribeResult.Done
        if (u.oneClick && u.url != null && safeHttp.oneClickUnsubscribe(u.url)) return UnsubscribeResult.Done
        if (u.url != null) return UnsubscribeResult.OpenPage(u.url)
        val fields = Mailto.parse(u.mail)
        return UnsubscribeResult.SendEmail(to = fields.to.joinToString(", ") { it.address },
            subject = fields.subject.ifEmpty { strings.get(R.string.engine_reader_unsubscribe_subject) }, body = fields.body)
    }
    private fun color(): String = Account.COLORS[_accounts.value.size % Account.COLORS.size]
    private suspend fun finishAdd(acc: Account, secret: String?): Account {
        if (_accounts.value.any { it.email.equals(acc.email, ignoreCase = true) }) strings.fail(R.string.engine_errors_account_duplicate, code = "duplicate")
        val session = factory.create(acc, credentials(acc, secret))
        try { session.verify() } catch (e: Exception) {
            tokens.remove(acc.id); runCatching { session.close() }
            throw if (e is CancellationException) e else FriendlyErrors.wrap(e, strings)
        }
        if (acc.type == AccountType.IMAP && secret != null) secrets = secrets + (acc.id to cipher.encrypt(secret))
        sessions[acc.id] = session; caches.update { it + (acc.id to AccountCache()) }
        _accounts.update { it + acc }; onAdded(listOf(acc))
        return acc
    }
    private suspend fun onAdded(list: List<Account>) {
        persistAccounts(); list.forEach { cacheStore.schedule(it.id) }
        list.forEach { runCatching { onAccountAdded(it.id) } }; onAccountsChanged(_accounts.value)
        list.forEach { syncAccount(it.id) }
    }
    private fun ServerConfig.normalized(default: ServerConfig, email: String): ServerConfig =
        (if (host.isBlank()) default else this).let { it.copy(host = it.host.trim(), user = it.user.trim().ifEmpty { email }) }
    private fun networkAccount(email: String, name: String, provider: String, auth: AuthKind, imap: ServerConfig, smtp: ServerConfig) =
        Account(id = Ids.uuid(), type = AccountType.IMAP, provider = provider, auth = auth, email = email, name = name.ifEmpty { email.substringBefore('@') },
            label = email, color = color(), imap = imap, smtp = smtp, createdAt = clock.now())
    override suspend fun addImapAccount(input: ImapAccountInput): Account = change {
        val email = input.email.trim(); if (!emailRe.matches(email)) strings.fail(R.string.engine_errors_account_invalid_email, code = "email")
        if (input.password.isEmpty()) strings.fail(R.string.engine_errors_account_password, code = "password")
        val (imapDefault, smtpDefault) = MailProviders.serverDefaults(input.provider, email)
        finishAdd(networkAccount(email, input.name.trim(), input.provider, AuthKind.PASSWORD, input.imap.normalized(imapDefault, email),
            input.smtp.normalized(smtpDefault, email)), input.password)
    }
    private suspend fun addGoogleAccount(tokens: GoogleTokens): Account = change {
        val email = tokens.email.lowercase(); val (imap, smtp) = MailProviders.serverDefaults("google", email)
        val acc = networkAccount(email, tokens.name, "google", AuthKind.OAUTH2, imap.copy(user = email), smtp.copy(user = email))
            .copy(scopes = tokens.scopes.distinct().sorted())
        if (tokens.accessToken != null && tokens.expiresAt != null) this.tokens[acc.id] = TokenEntry(tokens.accessToken, tokens.expiresAt)
        finishAdd(acc, tokens.refreshToken)
    }
    override suspend fun googleClient(): GoogleClient? = googleAuth?.client()
    private fun googleOrFail() = googleAuth ?: strings.fail(R.string.engine_errors_google_unavailable, code = MailEngine.UNSUPPORTED)
    override suspend fun setGoogleClient(client: GoogleClient) { val google = googleOrFail(); withContext(io) { google.setClient(client) } }
    override suspend fun signInWithGoogle(openUrl: (String) -> Unit, reauthAccountId: String?): Account {
        val google = googleOrFail(); val tokens = google.signIn(openUrl, reauthAccountId?.let { id -> on { account(id).email } })
        return if (reauthAccountId != null) reauthorizeGoogle(reauthAccountId, tokens) else addGoogleAccount(tokens)
    }
    private suspend fun reauthorizeGoogle(accountId: String, tokens: GoogleTokens): Account = change {
        val acc = account(accountId)
        if (!acc.email.equals(tokens.email, ignoreCase = true))
            strings.fail(R.string.engine_errors_google_wrong_account, tokens.email, acc.email, code = "wrong_account")
        val next = acc.copy(auth = AuthKind.OAUTH2, scopes = tokens.scopes.distinct().sorted())
        secrets = secrets + (acc.id to cipher.encrypt(tokens.refreshToken))
        this.tokens[acc.id] = TokenEntry(tokens.accessToken, tokens.expiresAt ?: 0); replaceAccount(next)
        sessions.remove(acc.id)?.let { runCatching { it.close() } }
        persistAccounts(); syncAccount(acc.id)
        next
    }
    override suspend fun addDemoAccount(): Account = change {
        _accounts.value.firstOrNull { it.type == AccountType.DEMO }?.let { return@change it }
        finishAdd(Account(id = Ids.uuid(), type = AccountType.DEMO, provider = "demo", auth = AuthKind.NONE, email = Account.DEMO_EMAIL,
            name = strings.get(R.string.engine_setup_demo_name), label = Account.DEMO_EMAIL, color = color(), createdAt = clock.now()), null)
    }
    override suspend fun importAccounts(imported: List<ImportedAccount>, googleClient: GoogleClient?): List<Account> = change {
        googleClient?.takeIf { it.clientId.isNotBlank() && it.clientSecret.isNotBlank() }?.let { googleAuth?.setClient(it) }
        val added = mutableListOf<Account>()
        for (i in imported) {
            val email = i.email.trim(); if (email.isEmpty() || _accounts.value.any { it.email.equals(email, ignoreCase = true) }) continue
            val demo = i.type == AccountType.DEMO
            val auth = if (demo) AuthKind.NONE else if (i.auth == AuthKind.OAUTH2) AuthKind.OAUTH2 else AuthKind.PASSWORD
            val secret = if (auth == AuthKind.OAUTH2) i.refreshToken else i.password
            if (!demo && (i.secretError != null || secret.isNullOrEmpty())) continue
            val id = i.id.takeIf { it.isNotBlank() && _accounts.value.none { a -> a.id == it } } ?: Ids.uuid()
            val (imapDefault, smtpDefault) = MailProviders.serverDefaults(if (i.provider in MailProviders.all.map { it.id }) i.provider else "other", email)
            fun server(s: ServerConfig?, default: ServerConfig) = if (demo) null else (s ?: default).let { it.copy(user = it.user.ifEmpty { email }) }
            val acc = Account(id = id, type = if (demo) AccountType.DEMO else AccountType.IMAP, provider = if (demo) "demo" else i.provider, auth = auth,
                email = if (demo) Account.DEMO_EMAIL else email, name = i.name.ifEmpty { email.substringBefore('@') },
                label = i.label.ifEmpty { email }, color = i.color.ifEmpty { color() }, signature = i.signature,
                signatureHtml = i.signatureHtml?.let(SignatureHtml::reclean)?.ifEmpty { null }, imap = server(i.imap, imapDefault),
                smtp = server(i.smtp, smtpDefault), scopes = i.scopes.distinct().sorted(),
                aliases = i.aliases.map { Alias(it.address.lowercase(), it.name) }.filter { !it.address.equals(email, true) },
                defaultFrom = i.defaultFrom?.lowercase(), createdAt = i.createdAt.takeIf { it > 0 } ?: clock.now())
            if (!demo) secrets = secrets + (id to cipher.encrypt(secret!!))
            caches.update { it + (id to AccountCache()) }; _accounts.update { it + acc }
            added += acc
        }
        if (added.isNotEmpty()) onAdded(added)
        added
    }
    private fun Account.validDefault() = if (defaultFrom != null && MailViews.identity(this, defaultFrom) == null) copy(defaultFrom = null) else this
    override suspend fun updateAccount(id: String, patch: AccountPatch): Account = change {
        val acc = account(id); var next = acc
        patch.name?.let { next = next.copy(name = it) }; patch.label?.let { next = next.copy(label = it) }
        patch.color?.let { if (it.isNotBlank()) next = next.copy(color = it) }
        if (patch.signature != null || patch.signatureHtml != null) {
            val reset = (patch.signature != null && patch.signature.value == null) || (patch.signatureHtml != null && patch.signatureHtml.value == null)
            val html = patch.signatureHtml?.value
            next = when {
                reset -> next.copy(signature = null, signatureHtml = null)
                html != null -> cleanSignature(html).let { clean -> next.copy(signature = SignatureHtml.text(clean), signatureHtml = clean.ifEmpty { null }) }
                else -> next.copy(signature = patch.signature?.value.orEmpty(), signatureHtml = null)
            }
        }
        patch.aliases?.let { list ->
            val seen = mutableSetOf(acc.email.lowercase())
            val aliases = list.mapNotNull { a ->
                val address = a.address.trim().lowercase()
                if (!emailRe.matches(address)) strings.fail(R.string.engine_common_errors_invalid_email_value, a.address, code = "alias")
                if (!seen.add(address)) null else Alias(address, a.name)
            }
            next = next.copy(aliases = aliases).validDefault()
        }
        patch.defaultFrom?.let { change ->
            val value = change.value?.trim()?.lowercase()?.ifEmpty { null }
            if (value != null && MailViews.identity(next, value) == null) strings.fail(R.string.engine_errors_account_identity, code = "identity")
            next = next.copy(defaultFrom = value)
        }
        if (patch.password != null && acc.type == AccountType.IMAP && acc.auth != AuthKind.OAUTH2) {
            val probe = factory.create(next, Credentials.Password(patch.password))
            try { friendlyErrors { probe.verify() } } finally { runCatching { probe.close() } }
            secrets = secrets + (acc.id to cipher.encrypt(patch.password)); sessions.remove(acc.id)?.let { runCatching { it.close() } }
        }
        replaceAccount(next); persistAccounts()
        next
    }
    override suspend fun removeAccount(id: String) = change {
        val acc = account(id)
        // Off the list before its connection closes, so a prefetch going on meanwhile doesn't open a new one.
        _accounts.update { list -> list.filter { it.id != id } }
        sessions.remove(id)?.let { runCatching { it.close() } }
        cacheStore.detach(id); tokens.remove(id)
        secrets = secrets - id; undoable.entries.removeIf { it.value.accountId == id }
        parsedCache.keys.removeIf { MessageIds.accountOf(it.substringBefore('|')) == id }
        cacheStore.erase(id) { if (acc.type == AccountType.DEMO) File(dir, DemoSession.FILE_NAME).delete() }
        persistAccounts(); runCatching { onAccountRemoved(id, _accounts.value.firstOrNull()?.id) }
        onAccountsChanged(_accounts.value); _events.tryEmit(MailEvent.AccountRemoved(id))
        Unit
    }
    private suspend fun fetchGmailAliasesNow(id: String): Account {
        val acc = account(id); if (acc.auth != AuthKind.OAUTH2) strings.fail(R.string.engine_errors_google_aliases_auth, code = "aliases")
        val token = accessToken(id)
        val request = Request.Builder().url("https://gmail.googleapis.com/gmail/v1/users/me/settings/sendAs").header("Authorization", "Bearer $token").build()
        val client = http.newBuilder().followRedirects(false).followSslRedirects(false).build()
        val (status, body) = try {
            withContext(io) { client.newCall(request).execute().use { it.code to it.body?.string().orEmpty() } }
        } catch (e: IOException) { strings.fail(R.string.engine_errors_google_unreachable, code = "network") }
        if (status !in 200..299) strings.fail(R.string.engine_errors_google_aliases, status.toString(), code = "aliases")
        val sendAs = runCatching { Json.parseToJsonElement(body).jsonObject["sendAs"]?.jsonArray.orEmpty().map { it.jsonObject } }.getOrDefault(emptyList())
        fun field(o: JsonObject, k: String) = o[k]?.jsonPrimitive?.content
        fun flag(o: JsonObject, k: String) = o[k]?.jsonPrimitive?.booleanOrNull == true
        val usable = sendAs.filter { flag(it, "isPrimary") || field(it, "verificationStatus") == "accepted" }; val now = accountOrNull(id) ?: return acc
        var next = now.copy(aliases = usable.mapNotNull { s ->
            field(s, "sendAsEmail")?.lowercase()?.takeIf { !it.equals(now.email, true) }?.let { Alias(it, field(s, "displayName").orEmpty()) }
        })
        val gmailDefault = usable.firstOrNull { flag(it, "isDefault") }?.let { field(it, "sendAsEmail")?.lowercase() }
        if (next.defaultFrom == null && gmailDefault != null) next = next.copy(defaultFrom = gmailDefault)
        next = next.validDefault().copy(aliasesFetchedAt = clock.now())
        replaceAccount(next); persistAccounts()
        return next
    }
    suspend fun close() {
        closed = true; flush()
        on { sessions.values.forEach { runCatching { it.close() } }; sessions.clear() }
    }
    companion object {
        private const val TAG = "MailEngine"; private val ACCOUNTS = ListSerializer(Account.serializer())
        private val SECRETS = MapSerializer(String.serializer(), String.serializer()); private val emailRe = Regex("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$")
        /** Flattens an attachment name to one safe file name: no folders, no bidi tricks (files.js safeName). */
        fun safeName(name: String, index: Int = 0): String = name.replace(Regex("[\\\\/]"), "_")
            .replace(Regex("[<>:\"|?*\\u0000-\\u001f\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069]"), "_")
            .replace(Regex("^[.\\s]+|[.\\s]+$"), "").ifEmpty { "attachment-${index + 1}" }
    }
}
internal class MailCacheStore(private val dir: File, private val scope: CoroutineScope, private val engine: CoroutineDispatcher,
    private val io: CoroutineDispatcher, private val delayMs: Long) {
    val state = MutableStateFlow<Map<String, AccountCache>>(emptyMap())
    private val pending = ConcurrentHashMap<String, Job>(); private val locks = ConcurrentHashMap<String, Mutex>()
    private fun lock(id: String) = locks.getOrPut(id) { Mutex() }; private fun file(id: String) = File(dir, "cache/$id.json")
    fun bodiesDir(id: String) = File(dir, "bodies/$id")
    fun load(id: String) = runCatching { JsonFiles.read(file(id), AccountCache.serializer(), AccountCache()) }.getOrNull() ?: AccountCache()
    fun bodyFile(accountId: String, folder: String, uidValidity: String, uid: Long) = File(bodiesDir(accountId), sha1Hex("$folder|$uidValidity|$uid") + ".eml")
    fun change(accountId: String, persist: Boolean = true, change: (AccountCache) -> AccountCache) {
        state.update { all -> all[accountId]?.let { all + (accountId to change(it)) } ?: all }; if (persist) schedule(accountId)
    }
    fun schedule(id: String) {
        val delayed = scope.launch(engine, start = CoroutineStart.LAZY) { delay(delayMs); if (pending.remove(id, coroutineContext.job)) write(id) }
        pending.put(id, delayed)?.cancel(); delayed.start()
    }
    private suspend fun write(id: String) = lock(id).withLock {
        val cache = state.value[id] ?: return@withLock
        withContext(io + NonCancellable) {
            runCatching { JsonFiles.write(file(id), AccountCache.serializer(), cache) }.onFailure { AppLog.w("MailEngine", "could not save a mail cache", it) }
        }
        Unit
    }
    suspend fun flush() {
        for (id in pending.keys.toList()) pending.remove(id)?.cancel()
        for (id in state.value.keys) write(id)
    }
    fun detach(id: String) { state.update { it - id }; pending.remove(id)?.cancel() }
    suspend fun erase(id: String, extra: () -> Unit) = lock(id).withLock { withContext(io) {
        file(id).delete(); bodiesDir(id).deleteRecursively()
        extra()
    } }
}
@OptIn(FlowPreview::class)
object MailModule {
    private const val PRUNE_DELAY_MS = 1_000L
    class Mail(val engine: RukooMailEngine, val notices: MailNotices)
    fun create(context: Context, scope: CoroutineScope, settings: SettingsStore, settingsSnapshot: StateFlow<AppSettings>, http: OkHttpClient,
        categories: () -> Categories? = { null }): Mail {
        val app = context.applicationContext; MimeComposer.ensureMailcap()
        val strings = ResourceStrings { app.resources }; val dir = File(app.filesDir, "mail")
        val google = GoogleAuth(GoogleClientStore(File(dir, "google-client.json"), SecretBox), http, strings)
        val background = MailBackground(app, scope, settingsSnapshot); lateinit var engine: RukooMailEngine
        val notifier = MailNotifier(app, strings, enabled = { settingsSnapshot.value.notifyMail }, foreground = { background.foreground },
            waiting = WaitingMail(File(dir, WaitingMail.FILE_NAME)),
            // The launcher badge leaves out the categories Inbox doesn't show, as desktop's taskbar badge does.
            badge = { list -> categories()?.lookup(engine.accounts.value, list)?.let { lookup -> list.count { !lookup.hidden(it) } } ?: list.size })
        val notices = MailNotices(categories = categories, show = { list, quiet -> notifier.newMail(list, engine.accounts.value, quiet) },
            scope = CoroutineScope(scope.coroutineContext + Dispatchers.Default), current = { list ->
                list.filter { m -> runCatching { engine.summary(m.id) }.getOrNull()?.let { it.unread && it.role == FolderRole.INBOX } == true } })
        engine = RukooMailEngine(dir = dir, attachmentsDir = File(app.cacheDir, "attachments"), scope = scope, cipher = SecretBox, strings = strings,
            http = http, googleAuth = google,
            onAccountAdded = { id -> settings.update { s -> if (s.defaultAccountId == null) s.copy(defaultAccountId = id) else s } },
            onAccountRemoved = { id, first -> settings.update { s -> if (s.defaultAccountId == id) s.copy(defaultAccountId = first) else s } },
            onNewMail = notices::add, onAccountsChanged = { list -> background.schedule(list.isNotEmpty()) })
        background.start(engine) { notifier.clear() }
        scope.launch { engine.events.collect { if (it is MailEvent.AccountRemoved) notifier.forget(it.accountId) } }
        scope.launch(Dispatchers.Default) { engine.folders.drop(1).debounce(PRUNE_DELAY_MS).collect {
            val ids = notifier.waitingIds(); if (ids.isEmpty()) return@collect
            val gone = ids.filter { id -> runCatching { engine.summary(id)?.unread != true }.getOrDefault(false) }.toSet()
            if (gone.isNotEmpty()) notifier.prune(gone, engine.accounts.value)
        } }
        scope.launch(Dispatchers.Default) {
            val cats = runCatching { categories() }.getOrNull() ?: return@launch; notices.attach(cats)
            cats.changes.debounce(PRUNE_DELAY_MS).collect { notifier.recount(engine.accounts.value) }
        }
        return Mail(engine, notices)
    }
}
