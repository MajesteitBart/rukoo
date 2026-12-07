package nl.bvdm.rukoo.account

import androidx.lifecycle.*
import java.io.File
import java.io.IOException
import java.math.BigDecimal
import java.security.MessageDigest
import java.security.SecureRandom
import java.text.Normalizer
import java.time.*
import java.time.format.DateTimeFormatter
import java.util.Base64
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.*
import javax.crypto.*
import javax.crypto.spec.*
import kotlinx.coroutines.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.*
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*
import nl.bvdm.rukoo.categories.Categories
import nl.bvdm.rukoo.core.*
import nl.bvdm.rukoo.core.Clock
import nl.bvdm.rukoo.core.net.*
import nl.bvdm.rukoo.mail.MailEngine
import nl.bvdm.rukoo.workspaces.InviteLink
import nl.bvdm.rukoo.workspaces.WORKSPACES_FEATURE
import nl.bvdm.rukoo.workspaces.WORKSPACE_VERSION
import nl.bvdm.rukoo.workspaces.WorkspaceServerInfo
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import org.bouncycastle.crypto.generators.Argon2BytesGenerator
import org.bouncycastle.crypto.params.Argon2Parameters
internal class BorrowedSession(val server: String, val token: String, val tag: String, internal val ref: Any) {
    override fun toString(): String = "BorrowedSession($server, $tag)" // the token signs in as the person: keep it out of logs
}
class AccountService(private val dir: File, private val secrets: SecretCipher, defaultServer: String, deviceName: String, private val http: AccountHttp,
    scope: CoroutineScope, private val devHosts: Boolean = false, private val platform: String = "android", private val clock: Clock = Clock.System,
    private val pushAfterMs: Long = PUSH_AFTER, private val saveAfterMs: Long = SAVE_AFTER,
) {
    private val lock = Any()
    private val scope = CoroutineScope(scope.coroutineContext + SupervisorJob(scope.coroutineContext[Job]) + Dispatchers.Default)
    val defaultServer: String = AccountServers.serverUrl(defaultServer, devHosts).orEmpty()
    private val deviceName = deviceName.ifBlank { "Rukoo" }.take(100)
    class Session(val token: String, val dataKey: ByteArray, val keys: RecordKeys)
    private class Syncing(val session: Session, val job: Deferred<AccountStatus>)
    private var state = AccountState()
    private var durableCursor = 0L // the cursor of the records last written to disk: the state on disk never goes past it
    private val entries = AccountJournal()
    private var session: Session? = null; private var syncing: Syncing? = null
    private var pushJob: Job? = null; private var saveJob: Job? = null
    private val emailChallenges = EmailChallenges(clock) { fail(it) }
    private val _status = MutableStateFlow(AccountStatus()); val status: StateFlow<AccountStatus> = _status.asStateFlow()
    private val _records = MutableSharedFlow<Set<String>>(extraBufferCapacity = 64); val records: SharedFlow<Set<String>> = _records
    private val _version = MutableStateFlow(0L); val version: StateFlow<Long> = _version.asStateFlow()
    private val _sessionEnded = MutableSharedFlow<Unit>(extraBufferCapacity = Int.MAX_VALUE); val sessionEnded: SharedFlow<Unit> = _sessionEnded
    private val stateFile get() = File(dir, "account.json"); private val recordsFile get() = File(dir, "account-records.json")
    init { load() }
    private fun load() = synchronized(lock) {
        state = runCatching { JsonFiles.read(stateFile, AccountState.serializer(), AccountState()) }.getOrElse { AccountState() }
        runCatching { JsonFiles.read(recordsFile, StoredEntries.serializer(), StoredEntries()) }.getOrElse { StoredEntries() }.entries.forEach(entries::store)
        durableCursor = state.cursor
        val token = state.token; val dataKey = state.dataKey
        if (state.email != null && token != null && dataKey != null) {
            pin()
            val plainToken = secrets.decrypt(token); val key = secrets.decrypt(dataKey)?.let { runCatching { Base64.getDecoder().decode(it) }.getOrNull() }
            if (plainToken != null && key != null && key.size == 32) open(plainToken, key)
            else { state = state.copy(error = "signed_out"); forget(announce = false) } // a Keystore key this phone no longer has
        }
        _status.value = statusNow()
    }
    val server: String get() = synchronized(lock) { state.server ?: defaultServer }
    // A session belongs to the address it signed in at, because the password proofs include it (server/PROTOCOL.md, Keys).
    private fun pin() {
        val at = if (state.server == null) AccountServers.serverUrl(state.sessionServer ?: state.info?.server, devHosts) else null
        if (at != null && at != defaultServer) { state = state.copy(server = at); saveState() }
    }
    val signedIn: Boolean get() = synchronized(lock) { session != null }
    fun status(): AccountStatus = synchronized(lock) { statusNow() }
    private fun statusNow(): AccountStatus {
        val counts = HashMap<String, Int>()
        for (e in entries.values) if (!e.deleted) counts[e.c] = (counts[e.c] ?: 0) + 1
        val server = state.server ?: defaultServer; val signedIn = session != null
        return AccountStatus(server, defaultServer, signedIn, if (signedIn) state.email else null, state.lastSync,
            syncing != null && syncing?.session === session, state.error?.let(AccountError::known), state.info?.takeIf { it.server == server }?.data,
            if (signedIn) entries.values.count { it.dirty } else 0, counts)
    }
    private fun fail(code: String, status: Int = 0, attemptsLeft: Int? = null, retryAfter: Long? = null) =
        AccountError(AccountError.known(code), status, null, attemptsLeft, retryAfter)
    private fun translated(e: Throwable): Throwable = if (e is AccountError) fail(e.code, e.status, e.attemptsLeft, e.retryAfter) else e
    private suspend fun call(method: String, route: String, body: JsonElement? = null, auth: Boolean = false, server: String = this.server,
        session: Session? = synchronized(lock) { this.session }, meter: AtomicLong? = null): JsonElement? {
        if (server.isEmpty()) throw fail("no_server")
        try { return http.request(server, method, route, body, if (auth) session?.token else null, meter) } catch (e: AccountError) {
            if (auth && e.status == 401) { endIf(session, "signed_out"); throw fail("signed_out", 401) }
            throw translated(e)
        }
    }
    fun infoAt(): Long? = synchronized(lock) { state.info?.takeIf { it.server == (state.server ?: defaultServer) }?.at }
    suspend fun serverInfo(url: String = server): ServerInfo {
        val target = AccountServers.serverUrl(url, devHosts) ?: throw fail("no_server")
        val data = call("GET", "/v1/info", server = target) as? JsonObject
        val protocol = (data?.get("protocol") as? JsonPrimitive)?.takeIf { !it.isString }?.content?.toDoubleOrNull()
        if (data == null || protocol != PROTOCOL.toDouble()) throw fail("protocol")
        val info = runCatching { RukooJson.decodeFromJsonElement(ServerInfo.serializer(), data) }.getOrElse { throw fail("protocol") }
        val kept = synchronized(lock) {
            (target == (state.server ?: defaultServer)).also { if (it) { state = state.copy(info = StoredInfo(target, info, clock.now())); saveState() } }
        }
        if (kept) changedStatus()
        return info
    }
    fun setServer(url: String): AccountStatus {
        synchronized(lock) {
            if (session != null) throw fail("signed_in")
            val next = if (url.isNotEmpty()) AccountServers.serverUrl(url, devHosts) ?: throw fail("no_server") else ""
            state = state.copy(server = next.takeIf { it.isNotEmpty() && it != defaultServer }, info = null); saveState()
        }
        changedStatus(); return status()
    }
    private fun unwrap(response: JsonObject?, field: String, key: ByteArray) =
        try { AccountKeys.unwrapDataKey(key, AccountKeys.unb64u((response?.get(field) as? JsonPrimitive)?.content)) } catch (error: Exception) {
            throw fail("server")
        }
    private fun address(email: String) = AccountKeys.normalizeEmail(email).also {
        if (signedIn) throw fail("signed_in"); if (!validEmail(it)) throw fail("invalid_email")
    }
    private fun newAddress(email: String, password: String) = address(email).also {
        if (password.codePointCount(0, password.length) < MIN_PASSWORD) throw fail("weak_password"); checkStorage()
    }
    private fun checkStorage() { secrets.encrypt("rukoo") } // the session must be storable (Keystore) before the server makes an account
    private suspend fun passwordKeys(password: String, salt: ByteArray, kdf: Kdf, at: String) = withContext(Dispatchers.Default) {
        try { AccountKeys.passwordKeys(password, salt, kdf, at) } catch (e: OutOfMemoryError) { throw fail("heavy_kdf") } // one block, freed again
    }
    private suspend fun newPasswordEnvelope(password: String, dataKey: ByteArray, at: String, auth: String = "authKey"): JsonObject {
        val salt = AccountKeys.randomBytes(16); val keys = passwordKeys(password, salt, AccountKeys.DEFAULT_KDF, at)
        return buildJsonObject { passwordEnvelope(AccountKeys.DEFAULT_KDF, salt, keys, dataKey, auth) }
    }
    private fun JsonObjectBuilder.identify(email: String, code: JsonObject?, includeDevice: Boolean = true) {
        put("email", email); if (code != null) put("emailCode", code)
        if (includeDevice) put("device", jsonObjectOf("name" to deviceName, "platform" to platform))
    }
    data class CodeSent(val email: String, val expiresIn: Long)
    suspend fun requestCode(email: String, purpose: String, lang: String = "en"): CodeSent {
        val address = address(email); if (purpose !in CODE_PURPOSES) throw fail("invalid")
        val at = server; val seq = emailChallenges.next()
        val body = jsonObjectOf("email" to address, "purpose" to purpose, "lang" to (if (lang == "nl") "nl" else "en"))
        return CodeSent(address, emailChallenges.received(purpose, address, at, seq, call("POST", "/v1/email-code", body, server = at) as? JsonObject))
    }
    suspend fun signUp(email: String, password: String, invite: String = "", workspaceInvite: InviteLink? = null, emailCode: String = ""): SignUpResult {
        val address = newAddress(email, password); val at = server
        // rukoo.io and its former address are one server (InviteLink.sameServers); the request still goes to at.
        if (workspaceInvite != null && workspaceInvite.server !in InviteLink.sameServers(at)) throw fail("invalid")
        val plain = if (workspaceInvite == null) invite.trim() else ""; val info = serverInfo(at)
        // With an invite code, a typed code that can't be sent fails the sign-up only when the server still asks for a code.
        var unusable: AccountError? = null
        val code = try { emailChallenges.input("signup", address, at, emailCode) } catch (e: AccountError) {
            unusable = e.takeIf { plain.isNotEmpty() } ?: throw e; null
        }
        val codesOn = info.codesFor("signup"); if (code == null && plain.isEmpty() && codesOn) throw fail("code_required", 403)
        val dataKey = AccountKeys.randomBytes(32); val envelope = newPasswordEnvelope(password, dataKey, at)
        val recoveryKey = AccountKeys.randomBytes(20); val recovery = AccountKeys.recoveryKeys(recoveryKey, at)
        val held = unusable
        val body = buildJsonObject {
            identify(address, code)
            if (workspaceInvite != null) {
                putJsonObject("workspaceInvite") { put("workspace", workspaceInvite.workspace); put("invite", workspaceInvite.secret) }
            } else if (plain.isNotEmpty()) put("invite", plain)
            envelope.forEach { (key, value) -> put(key, value) }; recoveryEnvelope(recovery, dataKey)
        }
        // The operator's invite code didn't work on a server that checks addresses: used up (invite_required) or wrong (code_required).
        fun inviteFailed(e: Exception) = codesOn && plain.isNotEmpty() && e is AccountError && (e.code == "invite_required" || e.code == "code_required")
        val mapError = { e: Exception -> when {
            inviteFailed(e) -> held ?: if ((e as AccountError).code == "code_required") e else fail("code_required", 403)
            held != null && e is AccountError && e.code == "code_required" -> held
            else -> e
        } }
        val res = emailChallenges.use("signup", address, at, code, mapError) {
            try { call("POST", "/v1/signup", body, server = at) as? JsonObject } catch (e: AccountError) {
                if (code == null || e.code != "invite_required" || !inviteFailed(e)) throw e
                call("POST", "/v1/signup", JsonObject(body - "invite"), server = at) as? JsonObject
            }
        }
        return SignUpResult(AccountKeys.formatRecoveryKey(recoveryKey), joined(address, res, dataKey, at))
    }
    private fun tokenOf(res: JsonObject?): String =
        (res?.get("token") as? JsonPrimitive)?.takeIf { it.isString && it.content.isNotEmpty() }?.content ?: throw fail("server")
    private fun detailsOf(e: JsonElement?): AccountDetails? =
        (e as? JsonObject)?.let { runCatching { RukooJson.decodeFromJsonElement(AccountDetails.serializer(), it) }.getOrNull() }
    private suspend fun joined(address: String, res: JsonObject?, dataKey: ByteArray, at: String): AccountDetails? =
        attach(address, tokenOf(res), dataKey, at).let { detailsOf(res?.get("account")) }
    private suspend fun authFor(email: String, password: String, at: String): AccountKeys.PasswordKeys {
        val pre = call("POST", "/v1/prelogin", jsonObjectOf("email" to email), server = at) as? JsonObject
        val kdf = try { AccountKeys.checkKdf(pre?.get("kdf")) } catch (e: IllegalArgumentException) { throw fail("weak_kdf") }
        if (!AccountKeys.affordable(kdf)) throw fail("heavy_kdf")
        val saltText = (pre?.get("salt") as? JsonPrimitive)?.takeIf { it.isString }?.content
        val salt = try { AccountKeys.unb64u(saltText, 16) } catch (e: IllegalArgumentException) { throw fail("server") }
        return passwordKeys(password, salt, kdf, at)
    }
    suspend fun signIn(email: String, password: String, emailCode: String = ""): AccountDetails? {
        val address = address(email)
        if (password.isEmpty()) throw fail("unauthorized"); checkStorage()
        val at = server; val code = emailChallenges.input("unlock", address, at, emailCode)
        serverInfo(at); val keys = authFor(address, password, at)
        val res = emailChallenges.use("unlock", address, at, code) {
            call("POST", "/v1/login", buildJsonObject { identify(address, code); put("authKey", AccountKeys.b64u(keys.authKey)) }, server = at) as? JsonObject
        }
        return joined(address, res, unwrap(res, "wrappedKey", keys.wrapKey), at)
    }
    suspend fun recover(email: String, recoveryKey: String, password: String, emailCode: String = ""): AccountDetails? {
        val address = newAddress(email, password)
        val key = AccountKeys.parseRecoveryKey(recoveryKey) ?: throw fail("recovery_key")
        val at = server; val code = emailChallenges.input("unlock", address, at, emailCode)
        serverInfo(at); val recovery = AccountKeys.recoveryKeys(key, at)
        val auth = AccountKeys.b64u(recovery.recoveryAuth)
        val start = try {
            call("POST", "/v1/recover/start", buildJsonObject { identify(address, code, includeDevice = false); put("recoveryAuth", auth) }, server = at)
        } catch (e: AccountError) { emailChallenges.settle("unlock", address, at, code, e); throw e }
        val dataKey = unwrap(start as? JsonObject, "recoveryWrappedKey", recovery.recoveryWrap); val envelope = newPasswordEnvelope(password, dataKey, at)
        val res = emailChallenges.use("unlock", address, at, code) {
            call("POST", "/v1/recover/finish", buildJsonObject {
                identify(address, code); put("recoveryAuth", auth)
                envelope.forEach { (key, value) -> put(key, value) }
            }, server = at) as? JsonObject
        }
        return joined(address, res, dataKey, at)
    }
    suspend fun signOut(): AccountStatus {
        val session = synchronized(lock) { session } ?: return status()
        quietly { call("POST", "/v1/logout", auth = true, session = session) } // signed out here all the same; the server ends it later
        endIf(session); return status()
    }
    private fun endIf(expected: Any?, error: String? = null): Boolean {
        synchronized(lock) {
            if (expected == null || session !== expected) return false
            state = state.copy(error = error); forget()
        }
        changedStatus(); return true
    }
    internal fun borrowSession(): BorrowedSession? = synchronized(lock) {
        val s = session ?: return null
        BorrowedSession(state.sessionServer ?: state.server ?: defaultServer, s.token, sessionTag(s.token), s)
    }
    internal fun sessionRefused(borrowed: BorrowedSession) = endIf(borrowed.ref, "signed_out")
    suspend fun details(): AccountDetails =
        if (!signedIn) throw fail("signed_out") else detailsOf(call("GET", "/v1/account", auth = true)) ?: throw fail("server")
    suspend fun removeDevice(id: String): Boolean =
        if (!signedIn) throw fail("signed_out") else call("DELETE", "/v1/devices/${UriComponent.encode(id)}", auth = true).let { true }
    private class AccountProof(val email: String, val server: String, val session: Session)
    private fun proof(): AccountProof = synchronized(lock) { AccountProof(state.email.orEmpty(), server, session ?: throw fail("signed_out")) }
    private suspend fun AccountProof.authorize(password: String, route: String, method: String = "POST",
        fields: suspend () -> JsonObject = { JsonObject(emptyMap()) }) {
        val keys = authFor(email, password, server)
        call(method, route, JsonObject(fields() + ("authKey" to JsonPrimitive(AccountKeys.b64u(keys.authKey)))), auth = true, server = server,
            session = session)
    }
    suspend fun changePassword(current: String, next: String): Boolean {
        val proof = proof(); if (next.codePointCount(0, next.length) < MIN_PASSWORD) throw fail("weak_password")
        proof.authorize(current, "/v1/password") { newPasswordEnvelope(next, proof.session.dataKey, proof.server, "newAuthKey") }; return true
    }
    suspend fun newRecoveryKey(password: String): String {
        val proof = proof(); val key = AccountKeys.randomBytes(20)
        val recovery = AccountKeys.recoveryKeys(key, proof.server)
        proof.authorize(password, "/v1/recovery") { buildJsonObject { recoveryEnvelope(recovery, proof.session.dataKey) } }
        return AccountKeys.formatRecoveryKey(key)
    }
    suspend fun deleteAccount(password: String): AccountStatus {
        val proof = proof(); proof.authorize(password, "/v1/account", method = "DELETE")
        endIf(proof.session); return status()
    }
    private fun open(token: String, dataKey: ByteArray) { // under the lock
        val s = Session(token, dataKey, AccountKeys.recordKeys(dataKey)); session = s
        for (entry in entries.values) entry.id = AccountKeys.recordId(s.keys.indexKey, entry.c, entry.k)
    }
    private suspend fun attach(email: String, token: String, dataKey: ByteArray, at: String) {
        val attached = synchronized(lock) {
            if ((state.server ?: defaultServer) != at) return@synchronized false // setServer takes this lock and refuses once signed in
            state = state.copy(email = email, sessionServer = at, token = secrets.encrypt(token),
                dataKey = secrets.encrypt(Base64.getEncoder().encodeToString(dataKey)), cursor = 0, lastSync = null, error = null)
            val acct = bookingAcct(email)
            for (e in entries.values) {
                // Another account's booking page stays here, never sent; a first write goes up as one unless it is a deletion.
                val other = e.c in PER_ACCOUNT && acctOfKey(e.c, e.k) != acct
                e.seq = null; e.dirty = !other
                if (other) e.ifAbsent = false else if (e.c in FIRST_WRITE_WINS && !e.deleted) { e.ifAbsent = true; e.first = true }
            }
            open(token, dataKey); saveState()
            true
        }
        if (!attached) { quietly { http.request(at, "POST", "/v1/logout", null, token, null) }; throw fail("server") } // it expires on the server
        changedStatus(); startSync()
        changedStatus()
    }
    private fun forget(announce: Boolean = true) {
        val had = session != null || state.token != null
        session = null; pushJob?.cancel()
        if (entries.values.removeAll { it.c == "bookingkey" }) saveEntries() // a booking page's key leaves with the session: dropped, not deleted
        for (e in entries.values) { e.id = null; e.seq = null }
        for (e in entries.values) { e.dirty = false; e.ifAbsent = false }
        state = if (state.server in FORMER_SERVERS) AccountState(error = state.error)
        else AccountState(server = state.server, info = state.info, error = state.error)
        saveState(); if (had && announce) _sessionEnded.tryEmit(Unit)
    }
    fun get(c: String, k: String): JsonElement? = synchronized(lock) { entries[c, k]?.takeIf { !it.deleted }?.v }
    data class Item(val k: String, val v: JsonElement, val t: Long)
    fun list(c: String): List<Item> = synchronized(lock) { entries.values.filter { it.c == c && !it.deleted }.map { Item(it.k, it.v, it.t) } }
    fun put(c: String, k: String, v: JsonElement, ifAbsent: Boolean = false) = writeRecord(c, k, v, ifAbsent)
    fun remove(c: String, k: String) = writeRecord(c, k, null, false)
    private fun writeRecord(c: String, k: String, value: JsonElement?, ifAbsent: Boolean): Boolean {
        synchronized(lock) {
            val active = session
            if (!entries.write(c, k, value, ifAbsent, active?.keys, clock.now())) return false
            saveEntries()
            if (active != null) { pushJob?.cancel(); pushJob = scope.launch { delay(pushAfterMs); runCatching { sync() } } }
        }
        changedRecords(setOf(c)); return true
    }
    fun exportData(): JsonObject = synchronized(lock) {
        val signedIn = session != null; val acct = state.email?.takeIf { signedIn }?.let(::bookingAcct)
        buildJsonObject {
            put("exportedAt", iso(clock.now())); put("server", if (signedIn) JsonPrimitive(state.server ?: defaultServer) else JsonNull)
            put("email", if (signedIn) JsonPrimitive(state.email) else JsonNull)
            putJsonArray("records") {
                for (e in entries.values) {
                    if (e.deleted || e.c == "bookingkey" || e.c in PER_ACCOUNT && (acct == null || acctOfKey(e.c, e.k) != acct)) continue
                    addJsonObject { put("collection", e.c); put("key", e.k); put("value", e.v); put("changed", iso(e.t)) }
                }
            }
        }
    }
    suspend fun sync(): AccountStatus = startSync()?.let { changedStatus(); it.await() } ?: status()
    private fun startSync(): Deferred<AccountStatus>? {
        val job = synchronized(lock) {
            val s = session ?: return null
            syncing?.takeIf { it.session === s }?.job ?: scope.async(start = CoroutineStart.LAZY) { runSync(s) }.also { syncing = Syncing(s, it) }
        }
        job.start(); return job
    }
    internal fun running(): Deferred<AccountStatus>? = synchronized(lock) { syncing?.job }
    private suspend fun runSync(session: Session): AccountStatus {
        try {
            for (round in 0 until SYNC_ROUNDS) {
                if (!synchronized(lock) { this.session === session }) break
                pull(session)
                if (!push(session) && synchronized(lock) { entries.values.none { it.dirty } }) break
            }
            synchronized(lock) { if (this.session === session) state = state.copy(lastSync = clock.now(), error = null) }
        } catch (e: Throwable) {
            synchronized(lock) {
                if (this.session === session && e !is CancellationException) state = state.copy(error = (e as? AccountError)?.code ?: "server")
            }
            throw translated(e)
        } finally {
            synchronized(lock) {
                if (syncing?.session === session) syncing = null
                if (this.session === session) saveState() else saveEntries(now = true)
            }
            changedStatus()
        }
        return status()
    }
    suspend fun pull(session: Session? = synchronized(lock) { this.session }) {
        val touched = HashSet<String>()
        try { pullPages(session, touched) } finally { if (touched.isNotEmpty()) changedRecords(touched) }
    }
    private suspend fun pullPages(session: Session?, touched: MutableSet<String>) {
        var restarted = false; var more = true
        var pages = 0; val meter = AtomicLong()
        while (more) {
            if (session == null || !synchronized(lock) { this.session === session }) return
            // Every byte of an answer counts, headers and framing too: a server that keeps answering more can't keep the phone busy.
            if (pages >= PULL_PAGES || meter.get() >= PULL_DATA) return
            pages++; val since = synchronized(lock) { state.cursor }
            val res = call("GET", "/v1/records?since=$since&limit=$PULL_LIMIT", auth = true, session = session, meter = meter) as? JsonObject
            more = synchronized(lock) {
                if (this.session !== session) return
                val top = accountSequence(res?.get("seq"))
                // The server's newest change is older than this phone's cursor: it lost data or lied. Start again, once.
                if (top != null && top < since) {
                    if (restarted) throw fail("server")
                    restarted = true; state = state.copy(cursor = 0)
                    return@synchronized true
                }
                val page = accountPage(res, since, top, PULL_LIMIT) { throw fail("server") }
                for (record in page) entries.accept(session.keys, record.id, record.seq, record.data)?.let(touched::add)
                page.lastOrNull()?.let { state = state.copy(cursor = maxOf(state.cursor, it.seq)) }
                page.isNotEmpty() && (res?.get("more") as? JsonPrimitive)?.booleanOrNull == true
            }
        }
    }
    internal fun cursor(): Long = synchronized(lock) { state.cursor }
    suspend fun push(session: Session? = synchronized(lock) { this.session }): Boolean {
        var refused = false
        while (true) {
            if (session == null) return refused
            val batch = synchronized(lock) { if (this.session !== session) return refused; entries.prepare(session.keys) ?: return refused }
            if (batch.records.isEmpty()) { synchronized(lock) { saveEntries() }; continue }
            val response = call("POST", "/v1/records", jsonObjectOf("records" to batch.records), auth = true, session = session)
            synchronized(lock) {
                if (this.session !== session) return refused
                val rewind = entries.acknowledge(batch, response as? JsonObject) { throw fail("server") }
                if (rewind != null) { refused = true; state = state.copy(cursor = minOf(state.cursor, rewind)) }
                saveEntries()
            }
        }
    }
    // Under the lock. Records first: a cursor on disk past records that aren't there would skip them for good after a restart.
    private fun saveState() {
        saveEntries(now = true)
        val saved = state.copy(cursor = minOf(state.cursor, durableCursor))
        runCatching { JsonFiles.write(stateFile, AccountState.serializer(), saved) }.onFailure { AppLog.w(TAG, "could not save the account", it) }
    }
    private fun saveEntries(now: Boolean = false): Boolean {
        saveJob?.cancel(); saveJob = null
        if (now) return writeEntries()
        saveJob = scope.launch { delay(saveAfterMs); synchronized(lock) { writeEntries() } }; return true
    }
    private fun writeEntries(): Boolean {
        val copy = entries.values.map { AccountEntry(it.c, it.k, it.v, it.t, it.deleted, it.dirty, it.ifAbsent, it.first, it.id, it.seq, it.tooLarge) }
        val cursor = state.cursor
        val written = runCatching { JsonFiles.write(recordsFile, StoredEntries.serializer(), StoredEntries(copy)) }
            .onFailure { AppLog.w(TAG, "could not save the account's records", it) }.isSuccess
        if (written) durableCursor = cursor else saveJob = scope.launch { delay(SAVE_RETRY); synchronized(lock) { writeEntries() } }
        return written
    }
    fun flush(): Boolean = synchronized(lock) { if (saveJob != null) saveEntries(now = true) else true }
    fun close() = synchronized(lock) { pushJob?.cancel(); if (saveJob != null) saveEntries(now = true) }
    private fun changedStatus() { _status.value = status() }
    private fun changedRecords(collections: Set<String>) {
        _version.value++; _records.tryEmit(collections)
        changedStatus()
    }
    companion object {
        const val PROTOCOL = 1; const val MIN_PASSWORD = 12
        const val SYNC_EVERY = 5 * 60 * 1000L; const val PUSH_AFTER = 2000L
        const val SAVE_AFTER = 1000L; private const val SAVE_RETRY = 30_000L
        private const val PULL_LIMIT = 1000; internal const val PULL_PAGES = 500
        internal const val PULL_DATA = 256L * 1024 * 1024; val CODE_PURPOSES = setOf("signup", "unlock")
        private const val SYNC_ROUNDS = 3 // enough for a refused first write or a newer value that has to go up again
        private val FIRST_WRITE_WINS = setOf("classification") // decided by the first device to write one (server/PROTOCOL.md)
        private val PER_ACCOUNT = setOf("booking", "bookingkey") // keys name the Rukoo account (<acct>) they belong to
        private val ACCT_IN_KEY = Regex("^[a-z]+:([A-Za-z0-9_-]{16})(?::|$)")
        internal val FORMER_SERVERS = listOf("https://rukoo-account.bvdm.ai") // kept while a session lasts ([pin]), then left ([forget])
        private fun sha256(text: String, chars: Int) =
            AccountKeys.b64u(MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8))).take(chars)
        fun bookingAcct(email: String): String = sha256(AccountKeys.normalizeEmail(email), 16)
        internal fun acctOfKey(c: String, k: String): String? = if (c == "bookingkey") k else ACCT_IN_KEY.find(k)?.groupValues?.get(1)
        private const val TAG = "Account"; private val EMAIL = Regex("^[^@$JS_SPACE]+@[^@$JS_SPACE]+\\.[^@$JS_SPACE]+$")
        fun validEmail(email: String): Boolean = EMAIL.matches(email) && email.length <= 320
        fun sessionTag(token: String): String = sha256(token, 22)
        fun newer(aT: Long, aGone: Boolean, aV: JsonElement, bT: Long, bGone: Boolean, bV: JsonElement): Boolean =
            if (aT != bT) aT > bT else json(aGone, aV) > json(bGone, bV)
        private fun json(gone: Boolean, v: JsonElement) = JsJson.stringify(buildJsonArray { add(if (gone) 1 else 0); add(v) })
        private val ISO = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC)
        fun iso(ms: Long): String = ISO.format(Instant.ofEpochMilli(ms)) // new Date(ms).toISOString()
    }
}
private const val JS_SPACE = "\\t\\n\\u000B\\f\\r \\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF" // JavaScript's \s
private inline fun quietly(block: () -> Unit) = try { block() } catch (e: CancellationException) { throw e } catch (e: Exception) { }
private class RemoteRecord(val id: String, val seq: Long, val data: String?)
private val RECORD_ID = Regex("[A-Za-z0-9_-]{43}")
private fun JsonObject.string(key: String) = (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content
private fun accountSequence(v: JsonElement?): Long? {
    val d = (v as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content?.trim()?.toDoubleOrNull() ?: return null
    return if (d % 1.0 == 0.0 && kotlin.math.abs(d) <= 9007199254740991.0) d.toLong() else null
}
private fun accountPage(body: JsonObject?, since: Long, top: Long?, limit: Int, invalid: () -> Nothing): List<RemoteRecord> {
    val records = (body?.get("records") as? JsonArray).orEmpty()
    if (records.size > limit) invalid()
    var previous = since
    return records.map { raw ->
        val item = raw as? JsonObject ?: invalid()
        val seq = accountSequence(item["seq"]) ?: invalid(); val id = item.string("id") ?: invalid()
        if (seq <= previous || (top != null && seq > top) || !RECORD_ID.matches(id)) invalid()
        previous = seq; RemoteRecord(id, seq, item.string("data"))
    }
}
private class UploadBatch(val entries: List<AccountEntry>, val records: JsonArray)
private class AccountJournal {
    private val rows = linkedMapOf<Pair<String, String>, AccountEntry>()
    val values get() = rows.values
    operator fun get(c: String, k: String) = rows[c to k]
    fun store(entry: AccountEntry) { rows[entry.c to entry.k] = entry }
    fun write(c: String, k: String, value: JsonElement?, ifAbsent: Boolean, keys: RecordKeys?, now: Long): Boolean {
        val old = get(c, k)
        if (value == null && (old == null || old.deleted) || ifAbsent && old != null && !old.deleted) return false
        val first = ifAbsent && old?.deleted != true // a known tombstone takes part in timestamp resolution, even for insert-if-absent
        store(AccountEntry(c, k, value ?: JsonNull, maxOf(now, old?.let { it.t + 1 } ?: 0L), deleted = value == null,
            ifAbsent = first, first = first, dirty = keys != null, id = keys?.let { AccountKeys.recordId(it.indexKey, c, k) }))
        return true
    }
    fun accept(keys: RecordKeys, id: String, seq: Long, data: String?): String? {
        // A tombstone (data null) proves nothing about who wrote it; devices delete with sealed d: true records instead.
        if (data == null) return null
        val rec = AccountKeys.openRecord(keys, id, data) ?: return null
        val mine = get(rec.c, rec.k)
        if (mine != null && !mine.dirty && mine.seq == seq) return null
        // The later change wins on every device, so a newer one here goes up again; a first write keeps whichever came first.
        if (mine != null && !mine.first && AccountService.newer(mine.t, mine.deleted, mine.v, rec.t, rec.d, rec.v)) { mine.dirty = true; return null }
        store(AccountEntry(rec.c, rec.k, rec.v, rec.t, deleted = rec.d, id = id, seq = seq)); return rec.c
    }
    fun prepare(keys: RecordKeys): UploadBatch? {
        val dirty = values.asSequence().filter { it.dirty }.take(500).toList()
        if (dirty.isEmpty()) return null
        val batch = ArrayList<AccountEntry>()
        val records = buildJsonArray {
            for (entry in dirty) {
                val sealed = AccountKeys.sealRecord(keys, Rec(entry.c, entry.k, if (entry.deleted) JsonNull else entry.v, entry.t, entry.deleted))
                if (AccountKeys.unb64u(sealed.data).size > 16_384) {
                    entry.dirty = false; entry.ifAbsent = false
                    entry.tooLarge = true
                } else {
                    batch += entry
                    addJsonObject { put("id", sealed.id); put("data", sealed.data); if (entry.ifAbsent && !entry.deleted) put("ifAbsent", true) }
                }
            }
        }
        return UploadBatch(batch, records)
    }
    fun acknowledge(batch: UploadBatch, response: JsonObject?, invalid: () -> Nothing): Long? {
        val results = (response?.get("results") as? JsonArray).orEmpty().filterIsInstance<JsonObject>().associateBy { (it["id"] as? JsonPrimitive)?.content }
        if (batch.entries.any { it.id !in results }) invalid()
        var rewind: Long? = null
        for (entry in batch.entries) {
            if (get(entry.c, entry.k) !== entry) continue
            val result = results.getValue(entry.id)
            val seq = (result["seq"] as? JsonPrimitive)?.content?.toDoubleOrNull()?.toLong() ?: 0L
            val stored = (result["stored"] as? JsonPrimitive)?.booleanOrNull == true
            entry.dirty = false; entry.ifAbsent = false
            entry.seq = seq.takeIf { stored }; if (!stored) rewind = minOf(rewind ?: Long.MAX_VALUE, seq - 1)
        }
        return rewind
    }
}
private class EmailChallenges(private val clock: Clock, private val fail: (String) -> AccountError) {
    private data class Key(val purpose: String, val address: String, val server: String)
    private data class Held(val challenge: String, val until: Long, val seq: Long)
    private val codes = LinkedHashMap<Key, Held>()
    private var sequence = 0L
    @Synchronized fun next() = ++sequence
    @Synchronized fun received(purpose: String, address: String, server: String, seq: Long, response: JsonObject?): Long {
        val token = (response?.get("challenge") as? JsonPrimitive)?.takeIf { it.isString && CODE_TOKEN.matches(it.content) } ?: throw fail("server")
        val seconds = (response["expiresIn"] as? JsonPrimitive)?.takeUnless { it.isString }?.longOrNull?.takeIf { it > 0 }?.coerceAtMost(3600) ?: 600
        val key = Key(purpose, address, server)
        if ((codes[key]?.seq ?: Long.MIN_VALUE) < seq) {
            codes.remove(key); codes[key] = Held(token.content, clock.now() + seconds * 1000, seq)
            while (codes.size > MAX_HELD_CODES) codes.remove(codes.keys.first())
        }
        return seconds
    }
    fun input(purpose: String, address: String, at: String, typed: String): JsonObject? {
        val text = typed.replace(Regex("\\s+"), "")
        if (text.isEmpty()) return null; if (CODE_TOKEN.matches(text)) return jsonObjectOf("token" to text)
        val digits = text.replace("-", ""); if (!DIGITS.matches(digits)) throw fail("code_format")
        val held = synchronized(this) { codes[Key(purpose, address, at)] }?.takeIf { it.until > clock.now() } ?: throw fail("code_expired")
        return jsonObjectOf("challenge" to held.challenge, "code" to digits)
    }
    fun settle(purpose: String, address: String, at: String, emailCode: JsonObject?, error: Throwable? = null) {
        if (emailCode == null) return
        val key = Key(purpose, address, at)
        synchronized(this) {
            if (error == null) { codes.remove(key); return }
            val held = codes[key] ?: return
            if ((emailCode["challenge"] as? JsonPrimitive)?.content != held.challenge) return
            val e = error as? AccountError ?: return
            if (e.code == "code_expired" || (e.code == "code_wrong" && e.attemptsLeft == 0)) codes.remove(key)
        }
    }
    suspend fun <T> use(purpose: String, address: String, at: String, emailCode: JsonObject?, mapError: (Exception) -> Exception = { it },
        request: suspend () -> T): T {
        val result = try { request() } catch (e: CancellationException) { throw e } catch (e: Exception) {
            settle(purpose, address, at, emailCode, e); throw mapError(e)
        }
        settle(purpose, address, at, emailCode); return result
    }
    private companion object {
        val CODE_TOKEN = Regex("[A-Za-z0-9_-]{43}"); val DIGITS = Regex("[0-9]{6}")
        const val MAX_HELD_CODES = 8
    }
}
class AccountBackground(private val scope: CoroutineScope, private val account: () -> AccountService, private val mail: () -> MailEngine) {
    fun start() {
        scope.launch(Dispatchers.Main) {
            ProcessLifecycleOwner.get().lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
                while (true) { syncQuietly(); delay(AccountService.SYNC_EVERY) }
            }
        }
        scope.launch(Dispatchers.Default) { mail().sync.map { it.lastSync }.distinctUntilChanged().drop(1).collect { syncQuietly() } }
    }
    private suspend fun syncQuietly() = quietly { withContext(Dispatchers.Default) { account().sync() } }
    companion object {
        suspend fun afterMailSync(account: AccountService, categories: Categories) {
            runCatching { account.sync() }; runCatching { categories.sort() }
            if (account.status().pending > 0) runCatching { account.sync() }
        }
    }
}
class AccountError(val code: String, val status: Int = 0, message: String? = null, val attemptsLeft: Int? = null, val retryAfter: Long? = null) :
    Exception(message ?: code) {
    companion object {
        val CODES = setOf("invalid", "unauthorized", "locked", "rate_limited", "exists", "signups_closed", "invite_required", "quota", "too_large",
            "not_configured", "network", "server", "invalid_email", "weak_password", "recovery_key", "weak_kdf", "no_server", "protocol", "signed_in",
            "signed_out", "wrong_password", "code_required", "code_wrong", "code_expired", "code_in_use", "mail_unavailable", "code_format", "heavy_kdf")
        fun known(code: String?): String = if (code != null && code in CODES) code else "server"
        const val DAY_SECONDS = 86_400L // the longest Retry-After read: an address gets at most ten codes a day
        fun retryAfter(header: String?, now: Long = System.currentTimeMillis()): Long? {
            val text = header?.trim().orEmpty(); if (text.isEmpty()) return null
            val seconds = text.toLongOrNull() ?: runCatching { ZonedDateTime.parse(text, DateTimeFormatter.RFC_1123_DATE_TIME).toInstant().toEpochMilli() }
                .getOrNull()?.let { at -> if (at <= now) 0L else (at - now + 999) / 1000 } ?: return null // no Math.ceilDiv on older phones
            return seconds.coerceIn(1L, DAY_SECONDS)
        }
    }
}
fun interface AccountHttp {
    suspend fun request(server: String, method: String, path: String, body: JsonElement?, token: String?, meter: AtomicLong?): JsonElement?
}
object AccountServers {
    private val LOCAL = setOf("localhost", "127.0.0.1", "[::1]", "::1", "10.0.2.2")
    fun serverUrl(text: String?, devHosts: Boolean): String? {
        val raw = text.orEmpty().trim(); val url = raw.toHttpUrlOrNull() ?: return null
        if (raw.substringBefore("://", "").lowercase() != url.scheme) return null
        val host = url.host.lowercase()
        if (url.scheme != "https" && !(url.scheme == "http" && devHosts && host in LOCAL)) return null
        if (url.username.isNotEmpty() || url.password.isNotEmpty() || url.encodedQuery != null || url.encodedFragment != null) return null
        if (raw.contains('?') || raw.contains('#')) return null // written but empty still counts, as desktop's URL parsing sees it
        val port = if (url.port != (if (url.scheme == "https") 443 else 80)) ":${url.port}" else ""
        return "${url.scheme}://${if (host.contains(':')) "[$host]" else host}$port" + url.encodedPath.trimEnd('/')
    }
}
class OkHttpAccountHttp(base: OkHttpClient) : AccountHttp {
    private val client = base.newBuilder().connectTimeout(TIMEOUT_S, TimeUnit.SECONDS).readTimeout(TIMEOUT_S, TimeUnit.SECONDS)
        .writeTimeout(TIMEOUT_S, TimeUnit.SECONDS).callTimeout(2 * TIMEOUT_S, TimeUnit.SECONDS).followRedirects(false).followSslRedirects(false)
        .protocols(listOf(Protocol.HTTP_1_1)).build()
    override suspend fun request(server: String, method: String, path: String, body: JsonElement?, token: String?, meter: AtomicLong?): JsonElement? =
        withContext(Dispatchers.IO) { send(server, method, path, body, token, meter) }
    private suspend fun send(server: String, method: String, path: String, body: JsonElement?, token: String?, meter: AtomicLong?): JsonElement? {
        val url = (server + path).toHttpUrlOrNull() ?: throw AccountError("no_server")
        val payload = body?.let { RukooJson.encodeToString(JsonElement.serializer(), it).toRequestBody(JSON) }
            ?: if (method == "POST") ByteArray(0).toRequestBody(JSON) else null // OkHttp wants a body on every POST
        // identity: OkHttp would otherwise ask for gzip and unpack it, and tiny JSON can hide megabytes of gzip header padding.
        val request = Request.Builder().url(url).header("Accept", "application/json").header("Accept-Encoding", "identity")
            .header("Connection", "close").apply { if (token != null) header("Authorization", "Bearer $token") }.method(method, payload).build()
        // Counted off the connection, so headers and chunk extensions count too; an empty pool of its own per call.
        val sockets = MeteredSocketFactory(RAW_LIMIT); val own = ownConnection(client, sockets)
        var body = 0L
        try {
            val response = try { own.newCall(request).awaitResponse() } catch (e: IOException) { throw failed(sockets, e) }
            response.use { res ->
                if (res.compressed()) throw AccountError("server", res.code)
                val text = try {
                    val source = res.body?.source()
                    if (source == null) "" else {
                        source.request(MAX_BYTES + 1); body = source.buffer.size
                        if (body > MAX_BYTES) throw AccountError("too_large", res.code)
                        source.buffer.readUtf8()
                    }
                } catch (e: IOException) { throw failed(sockets, e) }
                val json = text.takeIf { it.isNotEmpty() }?.let { runCatching { RukooJson.parseToJsonElement(it) }.getOrNull() }
                if (res.code in 200..299) return json
                val error = json as? JsonObject
                fun str(key: String) = (error?.get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content
                val attemptsLeft = (error?.get("attemptsLeft") as? JsonPrimitive)?.takeIf { !it.isString }?.content?.toIntOrNull()
                    ?.takeIf { it >= 0 }?.coerceAtMost(100)
                throw AccountError(str("error") ?: "server", res.code, str("message"), attemptsLeft, AccountError.retryAfter(res.header("Retry-After")))
            }
        } finally { meter?.addAndGet(counted(sockets.read.get(), body)) }
    }
    private fun failed(sockets: MeteredSocketFactory, e: IOException) = AccountError(if (sockets.over) "too_large" else "network", 0, e.message)
    private fun counted(raw: Long, body: Long): Long = maxOf(raw, body).also {
        if (raw < body && bypassNoted.compareAndSet(false, true)) AppLog.w(TAG, "account answers count by their body only: the connection's bytes weren't seen")
    }
    internal companion object {
        private const val TIMEOUT_S = 20L; const val MAX_BYTES = 32L * 1024 * 1024
        const val RAW_LIMIT = MAX_BYTES + FRAMING_ALLOWANCE; private val bypassNoted = AtomicBoolean(false)
        private const val TAG = "Account"; private val JSON = "application/json".toMediaType()
    }
}
@Serializable data class ServerOperator(val name: String? = null, val url: String? = null, val contact: String? = null, val privacy: String? = null)
@Serializable data class ServerHosting(val provider: String? = null, val company: String? = null, val country: String? = null,
    val jurisdiction: String? = null)
@Serializable data class EmailCodesInfo(val purposes: List<String> = emptyList(), val digits: Int = 6, val expiresIn: Long = 600,
    val tokenExpiresIn: Long = 86_400)
@Serializable data class ServerInfo(val protocol: Int = 0, val version: String = "", val operator: ServerOperator? = null,
    val hosting: ServerHosting? = null, val signups: String = "open", val features: List<String> = emptyList(),
    val workspace: WorkspaceServerInfo? = null, val emailCodes: EmailCodesInfo? = null) {
    val teamChat: Boolean get() = WORKSPACES_FEATURE in features && workspace?.versions?.contains(WORKSPACE_VERSION) == true
    fun codesFor(purpose: String): Boolean = EMAIL_CODES_FEATURE in features && emailCodes?.purposes?.contains(purpose) == true
    companion object { const val EMAIL_CODES_FEATURE = "email-codes" }
}
@Serializable data class AccountUsage(val records: Long = 0, val bytes: Long = 0)
@Serializable data class AccountDevice(val id: String, val name: String = "", val platform: String = "", val createdAt: Long = 0,
    val lastSeenAt: Long? = null, val current: Boolean = false)
@Serializable data class AccountDetails(val email: String = "", val createdAt: Long = 0, val usage: AccountUsage? = null,
    val devices: List<AccountDevice> = emptyList(), @SerialName("class") val accountClass: String? = null, val incarnation: String? = null)
@Serializable data class StoredInfo(val server: String, val data: ServerInfo, val at: Long = 0)
@Serializable data class AccountState(val server: String? = null, val info: StoredInfo? = null, val error: String? = null,
    val email: String? = null, val sessionServer: String? = null, val token: String? = null, val dataKey: String? = null,
    val cursor: Long = 0, val lastSync: Long? = null)
@Serializable class AccountEntry(val c: String, val k: String, var v: JsonElement = JsonNull, var t: Long = 0, var deleted: Boolean = false,
    var dirty: Boolean = false, var ifAbsent: Boolean = false, var first: Boolean = false, var id: String? = null, var seq: Long? = null,
    var tooLarge: Boolean = false)
@Serializable data class StoredEntries(val entries: List<AccountEntry> = emptyList())
data class AccountStatus(val server: String = "", val defaultServer: String = "", val signedIn: Boolean = false, val email: String? = null,
    val lastSync: Long? = null, val syncing: Boolean = false, val error: String? = null, val info: ServerInfo? = null, val pending: Int = 0,
    val counts: Map<String, Int> = emptyMap())
data class SignUpResult(val recoveryKey: String, val account: AccountDetails?)
@Serializable data class Kdf(val alg: String = "argon2id", val m: Int, val t: Int, val p: Int) {
    fun toJson(): JsonObject = jsonObjectOf("alg" to alg, "m" to m, "t" to t, "p" to p)
}
class RecordKeys(val recordKey: ByteArray, val indexKey: ByteArray)
data class SealedRecord(val id: String, val data: String)
data class Rec(val c: String, val k: String, val v: JsonElement, val t: Long, val d: Boolean = false)
object AccountKeys {
    val DEFAULT_KDF = Kdf("argon2id", 65536, 3, 1)
    // MIN_*: anything weaker makes a stolen verifier cheap to attack. PHONE_*: what a phone affords of the protocol's MAX_* limits.
    private const val MIN_M = 19456; private const val MIN_T = 2
    private const val MAX_M = 1048576; private const val MAX_T = 10
    private const val MAX_P = 4; private const val PHONE_M = 262144
    private const val PHONE_WORK = 1048576L; private const val VERSION: Byte = 1
    private const val NONCE = 12; private const val TAG = 16
    private const val CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; private const val DATA_KEY_AAD = "rukoo/v1/data-key"
    private val random = SecureRandom()
    private val B64U = Regex("^[A-Za-z0-9_-]*$")
    private val SEPARATORS = Regex("[$JS_SPACE-]")
    fun randomBytes(n: Int): ByteArray = ByteArray(n).also(random::nextBytes)
    fun b64u(bytes: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    fun unb64u(text: String?, bytes: Int? = null): ByteArray {
        if (text == null || !B64U.matches(text)) throw IllegalArgumentException("invalid base64url")
        val out = try { Base64.getUrlDecoder().decode(text) } catch (e: IllegalArgumentException) { throw IllegalArgumentException("invalid base64url", e) }
        return out.also { if (bytes != null && it.size != bytes) throw IllegalArgumentException("invalid length") }
    }
    fun normalizeEmail(email: String?): String = email.orEmpty().trim().lowercase()
    fun checkKdf(kdf: JsonElement?): Kdf {
        val k = kdf as? JsonObject ?: throw IllegalArgumentException("kdf")
        fun int(name: String): Int {
            val p = k[name] as? JsonPrimitive ?: throw IllegalArgumentException("kdf")
            val d = if (p.isString) null else p.doubleOrNull
            if (d == null || d % 1.0 != 0.0 || d > Int.MAX_VALUE || d < Int.MIN_VALUE) throw IllegalArgumentException("kdf")
            return d.toInt()
        }
        if ((k["alg"] as? JsonPrimitive)?.takeIf { it.isString }?.content != "argon2id") throw IllegalArgumentException("kdf")
        val (m, t, p) = listOf("m", "t", "p").map(::int)
        if (m < MIN_M || t < MIN_T || m > MAX_M || t > MAX_T || p < 1 || p > MAX_P) throw IllegalArgumentException("kdf")
        return Kdf("argon2id", m, t, p)
    }
    fun checkKdf(kdf: Kdf): Kdf = checkKdf(kdf.toJson())
    fun affordable(k: Kdf, heap: Long = Runtime.getRuntime().maxMemory()): Boolean =
        k.m <= maxOf(DEFAULT_KDF.m.toLong(), minOf(PHONE_M.toLong(), heap / 2 / 1024)) && k.m.toLong() * k.t <= PHONE_WORK
    fun masterKey(password: String, salt: ByteArray, kdf: Kdf): ByteArray {
        val k = checkKdf(kdf)
        val params = Argon2Parameters.Builder(Argon2Parameters.ARGON2_id).withVersion(Argon2Parameters.ARGON2_VERSION_13).withSalt(salt)
            .withParallelism(k.p).withIterations(k.t).withMemoryAsKB(k.m).build()
        val generator = Argon2BytesGenerator().apply { init(params) }
        return ByteArray(32).also { generator.generateBytes(Normalizer.normalize(password, Normalizer.Form.NFC).toByteArray(Charsets.UTF_8), it) }
    }
    private fun hmac(key: ByteArray) = Mac.getInstance("HmacSHA256").apply { init(SecretKeySpec(key, "HmacSHA256")) }
    fun hkdf(ikm: ByteArray, info: String): ByteArray =
        hmac(hmac(ByteArray(32)).doFinal(ikm)).run { update(info.toByteArray(Charsets.UTF_8)); update(1); doFinal() }.copyOf(32)
    class PasswordKeys(val authKey: ByteArray, val wrapKey: ByteArray)
    fun passwordKeys(password: String, salt: ByteArray, kdf: Kdf, server: String): PasswordKeys {
        require(server.isNotEmpty()) { "server" }
        val master = masterKey(password, salt, kdf)
        return PasswordKeys(hkdf(master, "rukoo/v1/auth\n$server"), hkdf(master, "rukoo/v1/wrap"))
    }
    private fun gcm(mode: Int, key: ByteArray, spec: GCMParameterSpec, aad: String) =
        Cipher.getInstance("AES/GCM/NoPadding").apply { init(mode, SecretKeySpec(key, "AES"), spec); updateAAD(aad.toByteArray(Charsets.UTF_8)) }
    fun seal(key: ByteArray, plaintext: ByteArray, aad: String, nonce: ByteArray = randomBytes(NONCE)): ByteArray =
        byteArrayOf(VERSION) + nonce + gcm(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(TAG * 8, nonce), aad).doFinal(plaintext)
    fun open(key: ByteArray, sealed: ByteArray, aad: String): ByteArray {
        if (sealed.size < 1 + NONCE + TAG || sealed[0] != VERSION) throw IllegalArgumentException("sealed")
        return gcm(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG * 8, sealed, 1, NONCE), aad).doFinal(sealed, 1 + NONCE, sealed.size - 1 - NONCE)
    }
    fun wrapDataKey(wrapKey: ByteArray, dataKey: ByteArray, nonce: ByteArray = randomBytes(NONCE)): ByteArray = seal(wrapKey, dataKey, DATA_KEY_AAD, nonce)
    fun unwrapDataKey(wrapKey: ByteArray, wrapped: ByteArray): ByteArray =
        open(wrapKey, wrapped, DATA_KEY_AAD).also { if (it.size != 32) throw IllegalArgumentException("sealed") }
    fun formatRecoveryKey(bytes: ByteArray): String {
        var bits = 0; var value = 0
        val out = StringBuilder()
        for (b in bytes) {
            value = (value shl 8) or (b.toInt() and 0xff); bits += 8
            while (bits >= 5) { out.append(CROCKFORD[(value ushr (bits - 5)) and 31]); bits -= 5 }
            value = value and ((1 shl bits) - 1) // only the bits not yet written, so the value never outgrows an Int
        }
        if (bits > 0) out.append(CROCKFORD[(value shl (5 - bits)) and 31])
        return out.chunked(4).joinToString("-")
    }
    fun parseRecoveryKey(text: String?): ByteArray? {
        val clean = SEPARATORS.replace(text.orEmpty().uppercase(), "").replace('O', '0').replace('I', '1').replace('L', '1')
        if (clean.length != 32) return null
        var bits = 0; var value = 0
        val out = ArrayList<Byte>(20)
        for (ch in clean) {
            val v = CROCKFORD.indexOf(ch)
            if (v < 0) return null
            value = ((value shl 5) or v) and 0xffff; bits += 5
            if (bits >= 8) { out += ((value ushr (bits - 8)) and 0xff).toByte(); bits -= 8 }
        }
        return out.toByteArray()
    }
    class RecoveryKeys(val recoveryAuth: ByteArray, val recoveryWrap: ByteArray)
    fun recoveryKeys(recoveryKey: ByteArray, server: String): RecoveryKeys {
        require(server.isNotEmpty()) { "server" }
        return RecoveryKeys(hkdf(recoveryKey, "rukoo/v1/recovery-auth\n$server"), hkdf(recoveryKey, "rukoo/v1/recovery-wrap"))
    }
    fun recordKeys(dataKey: ByteArray) = RecordKeys(hkdf(dataKey, "rukoo/v1/records"), hkdf(dataKey, "rukoo/v1/index"))
    fun recordId(indexKey: ByteArray, c: String, k: String): String = b64u(hmac(indexKey).doFinal("$c\n$k".toByteArray(Charsets.UTF_8)))
    private fun recordAad(id: String) = "rukoo/v1/record:$id"
    fun recordJson(r: Rec): String = JsJson.stringify(buildJsonObject {
        put("c", r.c); put("k", r.k)
        put("v", if (r.d) JsonNull else r.v); put("t", r.t)
        if (r.d) put("d", true)
    })
    fun sealRecord(keys: RecordKeys, r: Rec, nonce: ByteArray = randomBytes(NONCE)): SealedRecord {
        val id = recordId(keys.indexKey, r.c, r.k)
        return SealedRecord(id, b64u(seal(keys.recordKey, recordJson(r).toByteArray(Charsets.UTF_8), recordAad(id), nonce)))
    }
    fun openRecord(keys: RecordKeys, id: String, data: String?): Rec? = try {
        val rec = RukooJson.parseToJsonElement(String(open(keys.recordKey, unb64u(data), recordAad(id)), Charsets.UTF_8)).jsonObject
        val c = (rec["c"] as? JsonPrimitive)?.takeIf { it.isString }?.content; val k = (rec["k"] as? JsonPrimitive)?.takeIf { it.isString }?.content
        if (c == null || k == null || recordId(keys.indexKey, c, k) != id) null else {
            // Number(rec.t) || 0, as desktop reads it.
            val t = (rec["t"] as? JsonPrimitive)?.content?.trim()?.toDoubleOrNull()?.takeIf { !it.isNaN() }?.toLong() ?: 0L
            Rec(c, k, rec["v"] ?: JsonNull, t, (rec["d"] as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull == true)
        }
    } catch (e: Exception) { null }
}
internal fun JsonObjectBuilder.passwordEnvelope(kdf: Kdf, salt: ByteArray, keys: AccountKeys.PasswordKeys, dataKey: ByteArray, auth: String = "authKey") {
    put("kdf", kdf.toJson()); put("salt", AccountKeys.b64u(salt))
    put(auth, AccountKeys.b64u(keys.authKey)); put("wrappedKey", AccountKeys.b64u(AccountKeys.wrapDataKey(keys.wrapKey, dataKey)))
}
internal fun JsonObjectBuilder.recoveryEnvelope(keys: AccountKeys.RecoveryKeys, dataKey: ByteArray) {
    put("recoveryAuth", AccountKeys.b64u(keys.recoveryAuth)); put("recoveryWrappedKey", AccountKeys.b64u(AccountKeys.wrapDataKey(keys.recoveryWrap, dataKey)))
}
object JsJson {
    private val ESCAPES = mapOf('"' to "\\\"", '\\' to "\\\\", '\b' to "\\b", '\u000C' to "\\f", '\n' to "\\n", '\r' to "\\r", '\t' to "\\t")
    fun stringify(element: JsonElement?): String = when (val e = element ?: JsonNull) {
        is JsonNull -> "null"
        is JsonPrimitive -> if (e.isString) quote(e.content) else if (e.content == "true" || e.content == "false") e.content else number(e.content)
        is JsonArray -> e.joinToString(",", "[", "]") { stringify(it) }
        // A JavaScript object lists keys that are array indexes first, in numeric order, then the rest as inserted.
        is JsonObject -> e.keys.partition(::isIndex).let { (indexes, rest) -> indexes.sortedBy { it.toLong() } + rest }
            .joinToString(",", "{", "}") { quote(it) + ":" + stringify(e.getValue(it)) }
    }
    private fun isIndex(key: String): Boolean =
        key.isNotEmpty() && key.length <= 10 && key.all { it in '0'..'9' } && (key == "0" || key[0] != '0') && key.toLong() < 4294967295L
    private fun quote(s: String): String {
        val out = StringBuilder("\"")
        var i = 0
        while (i < s.length) {
            val ch = s[i]
            val escape = ESCAPES[ch]
            when {
                escape != null -> out.append(escape)
                // A surrogate without its pair is written as an escape, as JSON.stringify has done since ES2019.
                ch.isHighSurrogate() && i + 1 < s.length && s[i + 1].isLowSurrogate() -> out.append(ch).append(s[++i])
                ch < ' ' || ch.isSurrogate() -> out.append("\\u").append("%04x".format(ch.code))
                else -> out.append(ch)
            }
            i++
        }
        return out.append('"').toString()
    }
    fun number(text: String): String {
        val d = text.toDoubleOrNull() ?: return "null"
        if (d.isNaN() || d.isInfinite()) return "null"
        if (d == 0.0) return "0"; if (d < 0) return "-" + number((-d).toString())
        val exact = BigDecimal(d.toString()).stripTrailingZeros()
        val digits = exact.unscaledValue().toString()
        val k = digits.length; val n = k - exact.scale()
        return when {
            n in k..21 -> digits + "0".repeat(n - k)
            n in 1..21 -> digits.substring(0, n) + "." + digits.substring(n)
            n in -5..0 -> "0." + "0".repeat(-n) + digits
            else -> (if (k == 1) digits else digits[0] + "." + digits.substring(1)) + (if (n - 1 < 0) "e${n - 1}" else "e+${n - 1}")
        }
    }
}
