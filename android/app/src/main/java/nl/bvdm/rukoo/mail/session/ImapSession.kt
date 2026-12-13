package nl.bvdm.rukoo.mail.session

import jakarta.mail.*
import jakarta.mail.Folder
import jakarta.mail.internet.*
import java.io.ByteArrayInputStream
import java.net.*
import java.security.cert.*
import java.util.Properties
import java.util.concurrent.Executors
import javax.net.ssl.*
import kotlinx.coroutines.*
import kotlinx.serialization.Serializable
import nl.bvdm.rukoo.R
import nl.bvdm.rukoo.categories.MailSignals
import nl.bvdm.rukoo.core.recoverUnlessCancelled
import nl.bvdm.rukoo.mail.*
import nl.bvdm.rukoo.mail.mime.*
import nl.bvdm.rukoo.mail.model.*
import nl.bvdm.rukoo.mail.model.Address
import nl.bvdm.rukoo.mail.session.ImapSession.Companion.partNode
import nl.bvdm.rukoo.mail.session.ImapSession.Companion.searchCount
import nl.bvdm.rukoo.mail.session.ImapSession.Companion.searchUids
import nl.bvdm.rukoo.mail.session.ImapSession.Companion.uidSet
import okhttp3.internal.tls.OkHostnameVerifier
import org.eclipse.angus.mail.iap.Argument
import org.eclipse.angus.mail.iap.Response
import org.eclipse.angus.mail.imap.*
import org.eclipse.angus.mail.imap.protocol.*
import org.eclipse.angus.mail.smtp.*

@Serializable data class FolderRecord(val path: String, val name: String, val delimiter: String? = "/", val specialUse: String? = null,
    val role: FolderRole = FolderRole.NONE)
data class FolderSync(val uidValidity: String, val exists: Int, val messages: List<CachedMessage>, val olderUnseen: Int? = null)
data class MoveOutcome(val uids: Map<Long, Long>, val uidValidity: String?)
class UidValidityChanged : Exception("UIDVALIDITY changed")
interface MailSession {
    suspend fun verify(); suspend fun listFolders(background: Boolean = false): List<FolderRecord>
    suspend fun createFolder(name: String): String
    suspend fun syncFolder(path: String, limit: Int, known: Map<Long, CachedMessage>, uidValidity: String?, background: Boolean = false,
        signals: Boolean = false, gmailTabs: Boolean = false, olderUnseen: Boolean = false): FolderSync
    suspend fun fetchSource(path: String, uid: Long, background: Boolean = false): ByteArray
    suspend fun setFlags(path: String, uids: List<Long>, unread: Boolean? = null, starred: Boolean? = null, answered: Boolean? = null)
    suspend fun move(path: String, uids: List<Long>, destination: String, expectUidValidity: String? = null): MoveOutcome
    suspend fun deleteForever(path: String, uids: List<Long>); suspend fun append(path: String, raw: ByteArray, flags: List<String> = emptyList()): Long?
    suspend fun send(mail: ComposedMail): ByteArray; fun savesSentCopy(): Boolean
    suspend fun close()
}
sealed interface Credentials {
    class Password(val password: String) : Credentials { override fun toString() = "Password(...)" }
    class OAuth(val accessToken: suspend () -> String) : Credentials { override fun toString() = "OAuth(...)" }
}
/** One holder at a time; waiting user work goes before waiting background work, and running work is never pre-empted. */
class PriorityLock {
    private val lock = Any(); private var held = false
    private val now = ArrayDeque<CompletableDeferred<Unit>>(); private val later = ArrayDeque<CompletableDeferred<Unit>>()
    suspend fun <T> withLock(background: Boolean = false, block: suspend () -> T): T {
        val ticket = synchronized(lock) {
            if (!held) { held = true; null } else CompletableDeferred<Unit>().also { (if (background) later else now).addLast(it) }
        }
        if (ticket != null) try { ticket.await() } catch (e: CancellationException) {
            // Granted just as the waiter was cancelled: pass the turn on.
            if (!synchronized(lock) { now.remove(ticket) || later.remove(ticket) }) release()
            throw e
        }
        try { return block() } finally { release() }
    }
    private fun release() {
        synchronized(lock) { (now.removeFirstOrNull() ?: later.removeFirstOrNull()).also { if (it == null) held = false } }?.complete(Unit)
    }
}
/** Desktop's friendlyError (imap.js:22-34, spec 4 §2.14) for Java's network and mail exceptions. */
object FriendlyErrors {
    private val AUTH = Regex("AUTHENTICATIONFAILED|Invalid credentials|authentication failed|535|Username and Password not accepted", RegexOption.IGNORE_CASE)
    private val HOST = Regex("ENOTFOUND|EAI_AGAIN|Unable to resolve host|No address associated", RegexOption.IGNORE_CASE)
    private val REFUSED = Regex("ECONNREFUSED|Connection refused", RegexOption.IGNORE_CASE)
    private val TIMEOUT = Regex("ETIMEDOUT|timeout|timed out", RegexOption.IGNORE_CASE)
    private val CERTIFICATE = Regex("certificate|self.signed|CERT_|PKIX|Trust anchor", RegexOption.IGNORE_CASE)
    fun message(e: Throwable, strings: MailStrings): String {
        if (e is MailException) return e.message.orEmpty()
        val all = generateSequence(e) { it.cause?.takeIf { c -> c !== it } }.take(8).toList()
        all.firstOrNull { it is MailException }?.let { return it.message.orEmpty() }; val msg by lazy { all.mapNotNull { it.message }.joinToString(" ") }
        return strings.get(when {
            all.any { it is AuthenticationFailedException } -> R.string.engine_errors_connection_auth
            all.any { it is UnknownHostException } -> R.string.engine_errors_connection_host
            all.any { it is ConnectException } -> R.string.engine_errors_connection_refused
            all.any { it is SocketTimeoutException } -> R.string.engine_errors_connection_timeout
            all.any { it is SSLPeerUnverifiedException || it is CertPathValidatorException || it is CertificateException || it is SSLHandshakeException } ->
                R.string.engine_errors_connection_certificate
            AUTH.containsMatchIn(msg) -> R.string.engine_errors_connection_auth
            HOST.containsMatchIn(msg) -> R.string.engine_errors_connection_host
            REFUSED.containsMatchIn(msg) -> R.string.engine_errors_connection_refused
            TIMEOUT.containsMatchIn(msg) -> R.string.engine_errors_connection_timeout
            CERTIFICATE.containsMatchIn(msg) -> R.string.engine_errors_connection_certificate
            else -> return e.message?.takeIf { it.isNotBlank() } ?: e.javaClass.simpleName
        })
    }
    fun wrap(e: Throwable, strings: MailStrings, prefix: String = ""): MailException =
        if (e is MailException && prefix.isEmpty()) e else MailException(prefix + message(e, strings), (e as? MailException)?.code, e)
}
/** desktop ImapAccount (imap.js, spec 4 §2-3). Two connections: main (syncs, flags, moves) and reader (the opened message only). */
class ImapSession(private val account: Account, private val credentials: Credentials, private val strings: MailStrings,
    private val connectTimeoutMs: Int = 20_000, private val socketTimeoutMs: Int = 5 * 60_000,
    private val commandThreads: CoroutineDispatcher = ImapThreads.dispatcher,
) : MailSession {
    private class Line { val lock = PriorityLock(); @Volatile var store: IMAPStore? = null }
    private val main = Line(); private val reader = Line()
    @Volatile private var oneConnection = false; @Volatile private var closed = false
    private val imap: ServerConfig get() = account.imap ?: throw MailException(strings.get(R.string.engine_errors_account_missing))
    private val smtp: ServerConfig get() = account.smtp ?: throw MailException(strings.get(R.string.engine_errors_account_missing))
    private fun closedError() = MailException(strings.get(R.string.engine_errors_connection_closed), "closed")
    private suspend fun secret(): String = when (val c = credentials) { is Credentials.Password -> c.password; is Credentials.OAuth -> c.accessToken() }
    private fun properties(server: ServerConfig, name: String, timeout: Int) = Properties().apply {
        val protocol = if (server.secure) name + "s" else name
        fun option(key: String, value: Any) { setProperty("mail.$protocol.$key", value.toString()) }
        val sends = name == "smtp"; setProperty(if (sends) "mail.transport.protocol" else "mail.store.protocol", protocol)
        option("host", server.host); option("port", server.port)
        option("connectiontimeout", connectTimeoutMs); option("timeout", timeout)
        if (credentials is Credentials.OAuth) option("auth.mechanisms", "XOAUTH2")
        if (!server.secure) { option("starttls.enable", true); if (sends) option("starttls.required", true) }
        option("ssl.checkserveridentity", !server.allowInvalidCert)
        if (server.allowInvalidCert) option("ssl.trust", "*") else this["mail.$protocol.ssl.hostnameverifier"] = OkHostnameVerifier
        if (sends) { option("auth", true); option("localhost", "[127.0.0.1]") } else option("peek", true)
    }
    private suspend fun Service.closeQuietly() { withContext(NonCancellable + Dispatchers.IO) { runCatching { close() } } }
    private suspend fun <T : Service> open(server: ServerConfig, service: T): T {
        val password = secret()
        try {
            withContext(Dispatchers.IO) { service.connect(server.host, server.port, server.user.ifBlank { account.email }, password) }
        } catch (e: Exception) { service.closeQuietly(); throw e }
        return service
    }
    private suspend fun openStore(): IMAPStore {
        val props = properties(imap, "imap", socketTimeoutMs)
        return open(imap, Session.getInstance(props).getStore(props.getProperty("mail.store.protocol")) as IMAPStore)
    }
    private suspend fun connect(line: Line): IMAPStore {
        line.store?.let { if (withContext(Dispatchers.IO) { it.isConnected }) return it }; line.store = null
        val store = openStore()
        if (closed) { store.closeQuietly(); throw closedError() }
        line.store = store; return store
    }
    private suspend fun <T> execute(line: Line, store: IMAPStore, block: (IMAPStore) -> T): T {
        if (closed) throw closedError()
        return try { withContext(commandThreads) { block(store) } } catch (e: Exception) {
            if (!withContext(Dispatchers.IO) { runCatching { store.isConnected }.getOrDefault(false) }) line.store = null
            throw e
        } catch (e: StackOverflowError) {
            // The response reader stopped halfway through a reply, so the connection can't be trusted for the next command.
            store.closeQuietly(); line.store = null
            throw MailException(strings.get(R.string.engine_errors_connection_too_deep), TOO_DEEP)
        }
    }
    private suspend fun <T> run(background: Boolean = false, block: (IMAPStore) -> T): T = main.lock.withLock(background) {
        if (closed) throw closedError()
        val store = try { connect(main) } catch (e: Exception) {
            // A server that takes one connection at a time refuses the second: the reader gives its connection up for good.
            val readerStore = reader.store ?: throw e
            oneConnection = true; reader.store = null
            readerStore.closeQuietly(); connect(main)
        }
        execute(main, store, block)
    }
    private suspend fun <T : Any> read(block: (IMAPStore) -> T): T {
        if (!oneConnection) reader.lock.withLock {
            if (closed) throw closedError()
            val store = recoverUnlessCancelled({
                if (main.store == null) throw it
                oneConnection = true; return@withLock null
            }) { connect(reader) }
            execute(reader, store, block)
        }?.let { return it }
        return run(false, block)
    }
    override suspend fun verify() {
        suspend fun probe(protocol: String, connect: suspend () -> Service) =
            recoverUnlessCancelled({ throw MailException("$protocol: ${FriendlyErrors.message(it, strings)}", protocol.lowercase(), it) }) {
                connect().closeQuietly()
            }
        probe("IMAP", ::openStore); probe("SMTP") { connectTransport().second }
    }
    override suspend fun listFolders(background: Boolean): List<FolderRecord> = run(background) { store ->
        store.defaultFolder.list("*").mapNotNull { f ->
            val folder = f as IMAPFolder; val attributes = runCatching { folder.attributes?.toList() }.getOrNull().orEmpty()
            if (attributes.any { it.equals("\\Noselect", true) || it.equals("\\NonExistent", true) }) return@mapNotNull null
            val special = attributes.firstOrNull { it.lowercase() in SPECIAL_USE }
            FolderRecord(path = folder.fullName, name = folder.name, delimiter = runCatching { folder.separator.toString() }.getOrNull(),
                specialUse = special, role = FolderRoles.roleFor(folder.fullName, folder.name, special, attributes))
        }
    }
    override suspend fun createFolder(name: String): String = run { store ->
        val namespace = runCatching { store.personalNamespaces.firstOrNull() }.getOrNull()
        val prefix = namespace?.fullName?.takeIf { it.isNotEmpty() }?.let { it + namespace.separator } ?: ""; val folder = store.getFolder(prefix + name)
        if (!folder.create(Folder.HOLDS_MESSAGES)) throw MailException(strings.get(R.string.engine_errors_folder_duplicate), "exists")
        folder.fullName
    }
    private fun IMAPProtocol.mailbox(name: String): Argument =
        Argument().apply { if (supportsUtf8()) writeString(name, Charsets.UTF_8) else writeString(BASE64MailboxEncoder.encode(name)) }
    private fun <T> withFolder(store: IMAPStore, path: String, mode: Int, block: (IMAPFolder) -> T): T {
        val folder = store.getFolder(path) as IMAPFolder; folder.open(mode)
        try { return block(folder) } finally { runCatching { if (folder.isOpen) folder.close(false) } }
    }
    private suspend fun <T> inFolder(path: String, mode: Int = Folder.READ_ONLY, background: Boolean = false, block: (IMAPFolder) -> T): T =
        run(background) { store -> withFolder(store, path, mode, block) }
    override suspend fun syncFolder(path: String, limit: Int, known: Map<Long, CachedMessage>, uidValidity: String?,
        background: Boolean, signals: Boolean, gmailTabs: Boolean, olderUnseen: Boolean): FolderSync {
        val window = ImapWindow(limit, known, uidValidity, signals, gmailTabs, olderUnseen)
        // New messages whose structure overflows the parser; one overflow loses the whole batch, so these are fetched without a structure.
        var bare = emptySet<Long>()
        while (true) {
            var fresh = emptyList<Long>()
            try {
                return inFolder(path, background = background) { folder -> window.read(folder, bare) { fresh = it } }
            } catch (e: MailException) {
                if (e.code != TOO_DEEP) throw e
                bare = bare + tooDeep(path, fresh - bare, background).ifEmpty { throw e }
            }
        }
    }
    private suspend fun tooDeep(path: String, uids: List<Long>, background: Boolean): Set<Long> {
        if (uids.size <= 1) return uids.toSet()
        val out = HashSet<Long>()
        for (half in uids.chunked((uids.size + 1) / 2)) try {
            inFolder(path, background = background) { folder -> folder.protocol { p -> p.exec("UID FETCH ${uidSet(half)} (UID BODYSTRUCTURE)") } }
        } catch (e: MailException) {
            if (e.code != TOO_DEEP) throw e
            out += tooDeep(path, half, background)
        }
        return out
    }
    override suspend fun fetchSource(path: String, uid: Long, background: Boolean): ByteArray {
        val fetch = { store: IMAPStore ->
            withFolder(store, path, Folder.READ_ONLY) { folder ->
                // PEEK never sets \Seen; marking read is the reader's explicit choice.
                folder.protocol { p -> p.exec("UID FETCH $uid (UID BODY.PEEK[])").filterIsInstance<FetchResponse>().firstNotNullOfOrNull { it.bodyBytes() } }
            } ?: throw MailException(strings.get(R.string.engine_errors_message_server_missing), "missing")
        }
        return if (background) run(true, fetch) else read(fetch)
    }
    override suspend fun setFlags(path: String, uids: List<Long>, unread: Boolean?, starred: Boolean?, answered: Boolean?) {
        if (uids.isEmpty()) return
        val set = uidSet(uids)
        inFolder(path, Folder.READ_WRITE) { folder -> folder.protocol { p ->
            fun flag(value: Boolean?, name: String) { if (value != null) p.exec("UID STORE $set ${if (value) "+" else "-"}FLAGS.SILENT ($name)") }
            flag(unread?.not(), "\\Seen"); flag(starred, "\\Flagged")
            if (answered == true) flag(true, "\\Answered")
        } }
    }
    private fun IMAPProtocol.expunge(set: String) {
        exec("UID STORE $set +FLAGS.SILENT (\\Deleted)"); exec(if (hasCapability("UIDPLUS")) "UID EXPUNGE $set" else "EXPUNGE")
    }
    override suspend fun move(path: String, uids: List<Long>, destination: String, expectUidValidity: String?): MoveOutcome =
        inFolder(path, Folder.READ_WRITE) { folder ->
            if (expectUidValidity != null && folder.uidValidity.toString() != expectUidValidity) throw UidValidityChanged()
            val set = uidSet(uids)
            folder.protocol { p ->
                val responses = if (p.hasCapability("MOVE")) p.exec("UID MOVE $set", p.mailbox(destination))
                else p.exec("UID COPY $set", p.mailbox(destination)).also { p.expunge(set) }
                val copy = responses.firstNotNullOfOrNull { CopyUid.parse(it.toString()) }; MoveOutcome(copy?.map.orEmpty(), copy?.uidValidity)
            }
        }
    override suspend fun deleteForever(path: String, uids: List<Long>) {
        if (uids.isNotEmpty()) inFolder(path, Folder.READ_WRITE) { folder -> folder.protocol { it.expunge(uidSet(uids)) } }
    }
    override suspend fun append(path: String, raw: ByteArray, flags: List<String>): Long? = run { store ->
        val folder = store.getFolder(path) as IMAPFolder; val message = MimeMessage(Session.getInstance(Properties()), ByteArrayInputStream(raw))
        message.setFlags(Flags().apply { flags.mapNotNull { APPEND_FLAGS[it.lowercase()] }.forEach { add(it) } }, true)
        folder.appendUIDMessages(arrayOf(message))?.firstOrNull()?.uid?.takeIf { it > 0 }
    }
    private suspend fun connectTransport(): Pair<Session, SMTPTransport> {
        val props = properties(smtp, "smtp", 60_000); val session = Session.getInstance(props)
        return session to open(smtp, session.getTransport(props.getProperty("mail.transport.protocol")) as SMTPTransport)
    }
    override suspend fun send(mail: ComposedMail): ByteArray {
        val raw = MimeComposer.compose(mail)
        recoverUnlessCancelled({ throw FriendlyErrors.wrap(it, strings) }) {
            val (session, transport) = connectTransport()
            try {
                withContext(Dispatchers.IO) {
                    val message = SMTPMessage(session, ByteArrayInputStream(raw)).apply { envelopeFrom = mail.from.address }
                    transport.sendMessage(message, mail.recipients.map { InternetAddress().apply { address = it.address.trim() } }.toTypedArray())
                }
            } finally { transport.closeQuietly() }
        }
        return raw
    }
    override fun savesSentCopy(): Boolean = AUTO_SENT_HOSTS.containsMatchIn(account.smtp?.host.orEmpty())
    override suspend fun close() {
        closed = true; val stores = listOfNotNull(main.store, reader.store)
        main.store = null; reader.store = null
        stores.forEach { it.closeQuietly() }
    }
    companion object {
        const val PREVIEW_BYTES = 4096; const val SIGNAL_BYTES = 8192
        const val REFERENCE_BYTES = 16384; const val REFERENCE_PARTS = 64
        private const val TOO_DEEP = "too-deep"
        /** Hosts whose SMTP service already files a copy in the Sent folder (imap.js:20). */
        val AUTO_SENT_HOSTS = Regex("(gmail\\.com|googlemail\\.com|office365\\.com|outlook\\.com)$", RegexOption.IGNORE_CASE)
        val GMAIL_TABS = listOf("promotions", "social", "updates", "forums")
        fun searchUids(responses: Array<Response>): List<Long> = responses.filterIsInstance<IMAPResponse>().filter { it.keyEquals("SEARCH") }
            .flatMap { r -> generateSequence { r.readLong().takeIf { it >= 0 } }.toList() }
        private val ESEARCH_COUNT = Regex("\\bCOUNT (\\d+)", RegexOption.IGNORE_CASE)
        fun searchCount(responses: Array<Response>): Int {
            responses.firstOrNull { it is IMAPResponse && it.keyEquals("ESEARCH") }
                ?.let { return ESEARCH_COUNT.find(it.toString())?.groupValues?.get(1)?.toIntOrNull() ?: 0 }
            return searchUids(responses).size
        }
        private val APPEND_FLAGS = mapOf("\\seen" to Flags.Flag.SEEN, "\\draft" to Flags.Flag.DRAFT, "\\flagged" to Flags.Flag.FLAGGED,
            "\\answered" to Flags.Flag.ANSWERED)
        private val SPECIAL_USE = setOf("\\inbox", "\\sent", "\\drafts", "\\trash", "\\junk", "\\archive", "\\all", "\\flagged", "\\important")
        /** A UID set with ranges: 1,2,3,5 → 1:3,5. */
        fun uidSet(uids: Collection<Long>): String = uids.toSortedSet().fold(mutableListOf<LongRange>()) { runs, uid ->
            runs.apply { if (isNotEmpty() && last().last + 1 == uid) set(lastIndex, last().first..uid) else add(uid..uid) }
        }.joinToString(",") { if (it.first == it.last) "${it.first}" else "${it.first}:${it.last}" }
        fun partNode(bs: BODYSTRUCTURE, part: String?, depth: Int = 0): PartNode = if (bs.isMulti) {
            PartNode(part = part, type = "multipart/${bs.subtype.orEmpty().lowercase()}",
                children = if (depth >= Structure.MAX_DEPTH) emptyList() else bs.bodies.orEmpty().mapIndexed { i, child ->
                    partNode(child, if (part == null) "${i + 1}" else "$part.${i + 1}", depth + 1)
                })
        } else PartNode(part = part, type = "${bs.type.orEmpty()}/${bs.subtype.orEmpty()}".lowercase(), disposition = bs.disposition, id = bs.id,
            encoding = bs.encoding, charset = bs.cParams?.get("charset"), filename = bs.dParams?.get("filename"), name = bs.cParams?.get("name"))
    }
}
class CopyUid(val uidValidity: String, val map: Map<Long, Long>) {
    companion object {
        private val CODE = Regex("\\[COPYUID (\\d+) ([0-9:,]+) ([0-9:,]+)]", RegexOption.IGNORE_CASE)
        fun expand(set: String): List<Long> = set.split(',').flatMap { range ->
            val a = range.substringBefore(':').toLongOrNull() ?: return@flatMap emptyList()
            val b = range.substringAfter(':', range).toLongOrNull() ?: a; if (b >= a) (a..b).toList() else (a downTo b).toList()
        }
        fun parse(line: String): CopyUid? {
            val m = CODE.find(line) ?: return null
            val from = expand(m.groupValues[2]); val to = expand(m.groupValues[3])
            return if (from.size != to.size) null else CopyUid(m.groupValues[1], from.zip(to).toMap())
        }
    }
}
internal object ImapThreads {
    private const val STACK_BYTES = 32L * 1024 * 1024
    val dispatcher: CoroutineDispatcher = withStack(STACK_BYTES)
    fun withStack(stackBytes: Long): ExecutorCoroutineDispatcher =
        Executors.newCachedThreadPool { work -> Thread(null, work, "rukoo-imap", stackBytes).apply { isDaemon = true } }.asCoroutineDispatcher()
}
@Suppress("UNCHECKED_CAST")
internal fun <T> IMAPFolder.protocol(block: (IMAPProtocol) -> T): T = doCommand { p -> block(p) } as T
internal fun IMAPProtocol.exec(command: String, args: Argument? = null): Array<Response> {
    val responses = command(command, args)
    notifyResponseHandlers(responses); handleResult(responses.last())
    return responses
}
internal fun FetchResponse.bodyBytes(): ByteArray? = getItem(BODY::class.java)?.byteArray?.newBytes
internal class ImapWindow(private val limit: Int, private val known: Map<Long, CachedMessage>, private val uidValidity: String?,
    private val signals: Boolean, private val gmailTabs: Boolean, private val olderUnseen: Boolean) {
    private class Detail(val envelope: ENVELOPE?, val structure: BODYSTRUCTURE?, val internalDate: Long?, val size: Long)
    fun read(folder: IMAPFolder, bare: Set<Long>, onFresh: (List<Long>) -> Unit): FolderSync {
        val validity = folder.uidValidity.toString()
        // After a UIDVALIDITY change old UIDs point at different messages; reuse nothing.
        val cache = if (uidValidity != null && uidValidity == validity) known else emptyMap()
        val exists = folder.messageCount; if (exists <= 0) return FolderSync(validity, 0, emptyList(), if (olderUnseen) 0 else null)
        val start = maxOf(1, exists - limit + 1)
        return folder.protocol { p ->
            val rows = p.exec("FETCH $start:* (UID FLAGS)").filterIsInstance<FetchResponse>()
                .mapNotNull { fr -> fr.getItem(UID::class.java)?.let { Triple(fr.number, it.uid, fr.getItem(FLAGS::class.java) ?: Flags()) } }
                .sortedBy { it.first }.distinctBy { it.second }
            val fresh = rows.map { it.second }.filter { it !in cache }; onFresh(fresh)
            val details = mutableMapOf<Long, Detail>(); val (flat, full) = fresh.partition { it in bare }
            for ((uids, items) in listOf(full to "ENVELOPE BODYSTRUCTURE", flat to "ENVELOPE")) {
                if (uids.isEmpty()) continue
                for (fr in p.exec("UID FETCH ${uidSet(uids)} (UID $items INTERNALDATE RFC822.SIZE)").filterIsInstance<FetchResponse>()) {
                    val uid = fr.getItem(UID::class.java)?.uid ?: continue
                    details[uid] = Detail(fr.getItem(ENVELOPE::class.java), fr.getItem(BODYSTRUCTURE::class.java),
                        fr.getItem(INTERNALDATE::class.java)?.date?.time, fr.getItem(RFC822SIZE::class.java)?.size ?: 0)
                }
            }
            val previews = previews(p, details)
            val kinds = if (signals) signalsOf(p, rows.map { it.second }.filter { it in details || cache[it]?.signals == null }) else emptyMap()
            val refs = referencesOf(p, rows.map { it.second }.filter { it in details || cache[it]?.references == null })
            // Gmail's tabs aren't folders, but X-GM-RAW search finds them; asked on every sync since a message can move tab. None of them: Primary.
            val tabs = if (gmailTabs && rows.isNotEmpty() && p.hasCapability("X-GM-EXT-1")) gmailTabsOf(p, rows.minOf { it.second }) else null
            val older = if (!olderUnseen) null else if (start == 1) 0 else unseenBelow(p, rows.minOfOrNull { it.second })
            fun CachedMessage.extra(prior: CachedMessage?): CachedMessage = copy(signals = kinds[uid] ?: prior?.signals,
                gmailTab = if (tabs != null) tabs[uid] ?: "primary" else prior?.gmailTab, references = refs[uid] ?: prior?.references)
            val messages = rows.mapNotNull { (_, uid, flags) ->
                val unread = !flags.contains(Flags.Flag.SEEN); val starred = flags.contains(Flags.Flag.FLAGGED)
                val answered = flags.contains(Flags.Flag.ANSWERED)
                val detail = details[uid]; val prior = cache[uid]
                when {
                    detail != null -> fromDetail(uid, detail, previews[uid] ?: prior?.preview.orEmpty(), unread, starred, answered).extra(prior)
                    prior != null -> prior.copy(unread = unread, starred = starred, answered = answered).extra(prior)
                    else -> null
                }
            }
            FolderSync(validity, exists, messages, older)
        }
    }
    private fun <T> headers(p: IMAPProtocol, uids: List<Long>, part: String, decode: (Long, ByteArray) -> T): Map<Long, T> {
        if (uids.isEmpty()) return emptyMap()
        val rows = p.exec("UID FETCH ${uidSet(uids)} (UID $part)").filterIsInstance<FetchResponse>()
        return buildMap {
            for (row in rows) { val uid = row.getItem(UID::class.java)?.uid ?: continue; put(uid, decode(uid, row.bodyBytes() ?: ByteArray(0))) }
        }
    }
    private fun signalsOf(p: IMAPProtocol, uids: List<Long>): Map<Long, MailSignals> {
        val fields = MailSignals.HEADERS.joinToString(" ") { it.uppercase() }
        return headers(p, uids, "BODY.PEEK[HEADER.FIELDS ($fields)]<0.${ImapSession.SIGNAL_BYTES}>") { _, b -> MailSignals.parse(String(b, Charsets.UTF_8)) }
    }
    private fun referencesOf(p: IMAPProtocol, uids: List<Long>): Map<Long, List<String>> = headers(p, uids, referencesPart(0)) { uid, bytes ->
        if (bytes.size >= ImapSession.REFERENCE_BYTES) longReferences(p, uid, bytes)
        else MessageIds.referenceIds(MailSignals.headerMap(String(bytes, Charsets.UTF_8))["references"])
    }
    private fun longReferences(p: IMAPProtocol, uid: Long, first: ByteArray): List<String> {
        val tail = MessageIds.ReferenceTail()
        // One character per byte keeps a part cut inside a character harmless; the value starts after the field name.
        tail.add(String(first, Charsets.ISO_8859_1).substringAfter(':'))
        var offset = ImapSession.REFERENCE_BYTES.toLong()
        for (part in 1 until ImapSession.REFERENCE_PARTS) {
            val bytes = p.exec("UID FETCH $uid (UID ${referencesPart(offset)})").filterIsInstance<FetchResponse>()
                .firstNotNullOfOrNull { fr -> fr.bodyBytes() } ?: break
            tail.add(String(bytes, Charsets.ISO_8859_1)); if (bytes.size < ImapSession.REFERENCE_BYTES) break
            offset += ImapSession.REFERENCE_BYTES
        }
        return tail.ids()
    }
    private fun referencesPart(offset: Long) = "BODY.PEEK[HEADER.FIELDS (REFERENCES)]<$offset.${ImapSession.REFERENCE_BYTES}>"
    private fun gmailTabsOf(p: IMAPProtocol, first: Long): Map<Long, String>? = try {
        val tabs = HashMap<Long, String>()
        for (tab in ImapSession.GMAIL_TABS) for (uid in searchUids(p.exec("UID SEARCH UID $first:* X-GM-RAW \"category:$tab\""))) tabs[uid] = tab
        tabs
    } catch (e: Exception) { null }
    private fun unseenBelow(p: IMAPProtocol, first: Long?): Int? {
        if (first == null) return null
        if (first <= 1) return 0
        val below = "UID 1:${first - 1} UNSEEN"
        return try {
            searchCount(p.exec(if (p.hasCapability("ESEARCH")) "UID SEARCH RETURN (COUNT) $below" else "UID SEARCH $below"))
        } catch (e: Exception) { null }
    }
    private fun previews(p: IMAPProtocol, details: Map<Long, Detail>): Map<Long, String> {
        val byPart = details.mapNotNull { (uid, d) -> Structure.findPreviewPart(d.structure?.let { partNode(it, null) })?.let { uid to it } }
            .groupBy { Structure.partKey(it.second) }
        val out = mutableMapOf<Long, String>()
        for ((key, items) in byPart) {
            val nodes = items.toMap(); val uids = uidSet(items.map { it.first })
            val responses = runCatching { p.exec("UID FETCH $uids (UID BODY.PEEK[$key]<0.${ImapSession.PREVIEW_BYTES}>)") }.getOrNull() ?: continue
            for (fr in responses.filterIsInstance<FetchResponse>()) {
                val uid = fr.getItem(UID::class.java)?.uid ?: continue
                val node = nodes[uid] ?: continue; val bytes = fr.bodyBytes() ?: continue
                out[uid] = runCatching { MailText.previewFromPart(bytes, node.type, node.encoding, node.charset) }.getOrDefault("")
            }
        }
        return out
    }
    private fun addresses(list: Array<InternetAddress>?): List<Address> = list.orEmpty().flatMap { a ->
        if (runCatching { a.isGroup }.getOrDefault(false)) runCatching { a.getGroup(false)?.toList() }.getOrNull().orEmpty() else listOf(a)
    }.map { Address(it.personal.orEmpty(), it.address.orEmpty()) }
    private fun fromDetail(uid: Long, d: Detail, preview: String, unread: Boolean, starred: Boolean, answered: Boolean): CachedMessage {
        val env = d.envelope
        val subject = env?.subject?.let { s -> runCatching { MimeUtility.decodeText(MimeUtility.unfold(s)) }.getOrDefault(s) }.orEmpty()
        return CachedMessage(uid = uid, messageId = env?.messageId?.trim()?.takeIf { it.isNotEmpty() },
            inReplyTo = env?.inReplyTo?.trim()?.takeIf { it.isNotEmpty() }, subject = subject,
            from = addresses(env?.from).firstOrNull() ?: Address(), to = addresses(env?.to), cc = addresses(env?.cc),
            replyTo = addresses(env?.replyTo), date = env?.date?.time ?: d.internalDate ?: System.currentTimeMillis(),
            preview = preview, unread = unread, starred = starred, answered = answered,
            hasAttachments = Structure.hasAttachments(d.structure?.let { partNode(it, null) }), size = d.size)
    }
}
