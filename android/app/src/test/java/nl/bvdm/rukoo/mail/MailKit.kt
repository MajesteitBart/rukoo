package nl.bvdm.rukoo.mail

import java.io.File
import java.time.ZoneId
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import nl.bvdm.rukoo.core.Clock
import nl.bvdm.rukoo.core.JsonFiles
import nl.bvdm.rukoo.core.SecretCipher
import nl.bvdm.rukoo.core.TestCatalog
import nl.bvdm.rukoo.mail.mime.ComposedMail
import nl.bvdm.rukoo.mail.mime.MimeComposer
import nl.bvdm.rukoo.mail.mime.MimeParser
import nl.bvdm.rukoo.mail.model.*
import nl.bvdm.rukoo.mail.model.Account
import nl.bvdm.rukoo.mail.model.Address
import nl.bvdm.rukoo.mail.demo.PreviewData
import nl.bvdm.rukoo.mail.session.*
import okhttp3.OkHttpClient

/** Shared mail fixtures: the engine's strings, a visible cipher, an IMAP server in memory and the demo account. */
object MailKit {
    object Strings : TestCatalog("values", "strings_mail_engine.xml")
    /** Reversible and visible, so tests can see that secrets are stored encrypted. */
    object Cipher : SecretCipher {
        override fun encrypt(plain: String) = "enc:" + plain.reversed()
        override fun decrypt(blob: String) = if (blob.startsWith("enc:")) blob.removePrefix("enc:").reversed() else null
    }
    data class ServerMessage(val uid: Long, val subject: String, val from: Address = Address("Sender", "sender@example.com"),
        val to: List<Address> = listOf(Address("Me", "me@example.com")), val date: Long = 1_700_000_000_000, val messageId: String = "<m$uid@example.com>",
        val text: String = "Body of $subject", val flags: Set<String> = emptySet(), val raw: ByteArray? = null)
    class ServerBox(var uidValidity: String = "1", val messages: MutableList<ServerMessage> = mutableListOf())
    /** An IMAP server in memory: folders, uids, flags, moves with or without UIDPLUS, and failures on demand. */
    class FakeServer(val folders: List<FolderRecord> = STANDARD) {
        val boxes = folders.associate { it.path to ServerBox() }.toMutableMap()
        var nextUid = 1000L
        var uidplus = true
        var failNext: Pair<String, Exception>? = null
        val fullyFetched = mutableListOf<Long>()
        val sent = mutableListOf<ComposedMail>()
        val appended = mutableListOf<Pair<String, ByteArray>>()
        fun add(folder: String, m: ServerMessage) { boxes.getValue(folder).messages += m }
        fun box(path: String) = boxes[path] ?: throw IllegalStateException("no folder $path")
        private fun maybeFail(op: String) {
            val (name, error) = failNext ?: return
            if (name != op) return
            failNext = null
            throw error
        }
        fun session(): MailSession = object : MailSession {
            override suspend fun verify() = maybeFail("verify")
            override suspend fun listFolders(background: Boolean) = folders
            override suspend fun createFolder(name: String) = name.also { boxes[it] = ServerBox() }
            override suspend fun syncFolder(path: String, limit: Int, known: Map<Long, CachedMessage>, uidValidity: String?, background: Boolean,
                signals: Boolean, gmailTabs: Boolean, olderUnseen: Boolean): FolderSync {
                maybeFail("syncFolder")
                val box = box(path)
                val useKnown = if (uidValidity == box.uidValidity) known else emptyMap()
                return FolderSync(box.uidValidity, box.messages.size, box.messages.takeLast(limit).map { m ->
                    val (unread, starred, answered) = Triple("\\Seen" !in m.flags, "\\Flagged" in m.flags, "\\Answered" in m.flags)
                    useKnown[m.uid]?.copy(unread = unread, starred = starred, answered = answered) ?: CachedMessage(uid = m.uid, messageId = m.messageId,
                        subject = m.subject, from = m.from, to = m.to, date = m.date, preview = m.text, unread = unread, starred = starred, answered = answered,
                        size = m.text.length.toLong()).also { fullyFetched += m.uid }
                }, olderUnseen = if (!olderUnseen) null else box.messages.dropLast(limit).count { "\\Seen" !in it.flags })
            }
            override suspend fun fetchSource(path: String, uid: Long, background: Boolean): ByteArray {
                val m = box(path).messages.first { it.uid == uid }
                return m.raw ?: MimeComposer.compose(ComposedMail(from = m.from, to = m.to, subject = m.subject, text = m.text, date = m.date, messageId = m.messageId))
            }
            override suspend fun setFlags(path: String, uids: List<Long>, unread: Boolean?, starred: Boolean?, answered: Boolean?) {
                maybeFail("setFlags")
                box(path).messages.replaceAll { m -> if (m.uid !in uids) return@replaceAll m
                    val f = m.flags.toMutableSet()
                    if (unread != null) if (unread) f -= "\\Seen" else f += "\\Seen"
                    if (starred != null) if (starred) f += "\\Flagged" else f -= "\\Flagged"
                    if (answered == true) f += "\\Answered"
                    m.copy(flags = f)
                }
            }
            override suspend fun move(path: String, uids: List<Long>, destination: String, expectUidValidity: String?): MoveOutcome {
                maybeFail("move")
                val (src, dest) = box(path) to box(destination)
                if (expectUidValidity != null && src.uidValidity != expectUidValidity) throw UidValidityChanged()
                val map = uids.associateWith { uid -> val m = src.messages.first { it.uid == uid }.also { src.messages.remove(it) }
                    m.copy(uid = nextUid++).also { dest.messages += it }.uid
                }
                return if (uidplus) MoveOutcome(map, dest.uidValidity) else MoveOutcome(emptyMap(), null)
            }
            override suspend fun deleteForever(path: String, uids: List<Long>) { box(path).messages.removeAll { it.uid in uids } }
            override suspend fun append(path: String, raw: ByteArray, flags: List<String>): Long? {
                appended += path to raw
                val parsed = MimeParser.parse(raw)
                val uid = nextUid++
                box(path).messages += ServerMessage(uid, parsed.subject.orEmpty(), messageId = parsed.messageId ?: "<x$uid>", flags = flags.toSet(), raw = raw)
                return if (uidplus) uid else null
            }
            override suspend fun send(mail: ComposedMail): ByteArray {
                maybeFail("send")
                sent += mail
                return MimeComposer.compose(mail)
            }
            override fun savesSentCopy() = false
            override suspend fun close() = Unit
        }
    }
    val STANDARD = listOf(FolderRecord("INBOX", "INBOX", "/", null, FolderRole.INBOX), FolderRecord("Sent", "Sent", "/", null, FolderRole.SENT),
        FolderRecord("Drafts", "Drafts", "/", null, FolderRole.DRAFTS), FolderRecord("Trash", "Trash", "/", null, FolderRole.TRASH),
        FolderRecord("Archive", "Archive", "/", null, FolderRole.ARCHIVE), FolderRecord("Projects", "Projects", "/", null, FolderRole.NONE))
    /** A real demo account with a stable ID for tool calls and pinned messages. */
    fun demoMailbox(dir: File, scope: CoroutineScope, clock: Clock = Clock.System, zone: ZoneId = ZoneId.systemDefault(),
        dispatcher: CoroutineDispatcher = Dispatchers.Unconfined): RukooMailEngine {
        val account = Account(id = PreviewData.ACCOUNT_ID, type = AccountType.DEMO, provider = "demo", auth = AuthKind.NONE, email = Account.DEMO_EMAIL,
            name = PreviewData.ME.name, label = Account.DEMO_EMAIL, color = Account.COLORS.first(), createdAt = clock.now())
        JsonFiles.write(File(dir, "accounts.json"), listOf(account))
        val engine = RukooMailEngine(dir, File(dir, "attachments"), CoroutineScope(scope.coroutineContext + dispatcher), Cipher, Strings, OkHttpClient(), clock,
            zone = { zone }, saveDelayMs = 5, io = dispatcher, compute = dispatcher, engine = dispatcher)
        runBlocking {
            engine.refresh(account.id)
            engine.folders.first { it[account.id]?.isNotEmpty() == true }
        }
        return engine
    }
}
