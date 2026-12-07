package nl.bvdm.rukoo.mail.demo

import java.io.File
import java.time.Instant
import java.time.ZoneId
import java.util.Base64
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.*
import kotlinx.serialization.Serializable
import nl.bvdm.rukoo.R
import nl.bvdm.rukoo.categories.MailSignals
import nl.bvdm.rukoo.core.*
import nl.bvdm.rukoo.mail.*
import nl.bvdm.rukoo.mail.mime.*
import nl.bvdm.rukoo.mail.model.*
import nl.bvdm.rukoo.mail.session.*

@Serializable data class DemoAttachment(val filename: String, val contentType: String, val content: String, val encoding: String = "base64",
    val cid: String? = null)
@Serializable data class DemoMessage(val uid: Long, val from: Address, val to: List<Address> = emptyList(), val cc: List<Address> = emptyList(),
    val bcc: List<Address> = emptyList(), val subject: String = "", val date: Long, val html: String? = null, val text: String? = null,
    val attachments: List<DemoAttachment> = emptyList(), val headers: Map<String, String>? = null, val messageId: String,
    val inReplyTo: String? = null, val references: List<String>? = null, val flags: List<String> = emptyList())
@Serializable data class DemoBox(val uidValidity: String = "1", val uidNext: Long = 1, val messages: List<DemoMessage> = emptyList())
@Serializable data class DemoState(val boxes: Map<String, DemoBox> = emptyMap(), val nextUid: Long = 1, val extraFolders: List<String> = emptyList())
/** The demo account's simulated server, ported from desktop's DemoAccount (demo.js:336-518, spec 4 §7). */
class DemoSession(private val file: File, private val strings: MailStrings, private val clock: Clock = Clock.System,
    private val zone: ZoneId = ZoneId.systemDefault(), private val io: CoroutineDispatcher = Dispatchers.IO) : MailSession {
    private val mutex = Mutex(); private var state: DemoState? = null
    private suspend fun <T> withState(write: Boolean = false, block: (DemoState) -> Pair<DemoState, T>): T = mutex.withLock { withContext(io) {
        val current = state ?: load(); val (next, result) = block(current)
        state = next; if (write && next !== current) JsonFiles.write(file, DemoState.serializer(), next)
        result
    } }
    private suspend fun <T> read(block: (DemoState) -> T): T = withState { it to block(it) }
    private fun load(): DemoState {
        val stored = runCatching { JsonFiles.read(file, DemoState.serializer(), DemoState()) }.getOrNull()
        return stored?.takeIf { it.boxes.isNotEmpty() } ?: PreviewData.seed(clock.now(), zone).also { JsonFiles.write(file, DemoState.serializer(), it) }
    }
    private fun DemoState.box(path: String): DemoBox = boxes[path] ?: throw MailException(strings.get(R.string.engine_errors_folder_missing, path), "folder")
    private fun DemoBox.find(uid: Long): DemoMessage =
        messages.firstOrNull { it.uid == uid } ?: throw MailException(strings.get(R.string.engine_errors_message_missing), "missing")
    private fun DemoState.withBox(path: String, box: DemoBox) = copy(boxes = boxes + (path to box))
    override suspend fun verify() = Unit
    override suspend fun listFolders(background: Boolean): List<FolderRecord> = read { s ->
        PreviewData.FOLDERS.map { (path, role) -> FolderRecord(path, path, "/", null, role) } + s.extraFolders.map { FolderRecord(it, it, "/", null) }
    }
    override suspend fun createFolder(name: String): String = withState(write = true) { s ->
        if (name in s.boxes) throw MailException(strings.get(R.string.engine_errors_folder_duplicate), "exists")
        s.copy(boxes = s.boxes + (name to DemoBox()), extraFolders = s.extraFolders + name) to name
    }
    override suspend fun syncFolder(path: String, limit: Int, known: Map<Long, CachedMessage>, uidValidity: String?, background: Boolean,
        signals: Boolean, gmailTabs: Boolean, olderUnseen: Boolean): FolderSync = read { s ->
        val box = s.box(path); val older = if (olderUnseen) box.messages.dropLast(limit).count { "\\Seen" !in it.flags } else null
        FolderSync(box.uidValidity, box.messages.size, box.messages.takeLast(limit).map(::cached), older)
    }
    private fun cached(m: DemoMessage) = CachedMessage(uid = m.uid, messageId = m.messageId, inReplyTo = m.inReplyTo, subject = m.subject, from = m.from,
        to = m.to, cc = m.cc, replyTo = emptyList(), date = m.date, preview = MailText.makePreview(m.text ?: m.html?.let(MailText::htmlToPlain).orEmpty()),
        unread = "\\Seen" !in m.flags, starred = "\\Flagged" in m.flags, answered = "\\Answered" in m.flags,
        hasAttachments = m.attachments.any { it.cid == null }, size = (m.html ?: m.text ?: "").length.toLong(),
        signals = MailSignals.fromHeaders(m.headers), references = MessageIds.referenceIds(m.references.orEmpty().joinToString(" ")))
    override suspend fun fetchSource(path: String, uid: Long, background: Boolean): ByteArray {
        val m = read { it.box(path).find(uid) }
        return MimeComposer.compose(ComposedMail(from = m.from, to = m.to, cc = m.cc, bcc = m.bcc, subject = m.subject, text = m.text.orEmpty(),
            html = m.html, inReplyTo = m.inReplyTo, references = m.references.orEmpty(), date = m.date, messageId = m.messageId,
            attachments = m.attachments.map { MailAttachment(it.filename, it.contentType, Base64.getMimeDecoder().decode(it.content), it.cid) },
            headers = m.headers.orEmpty(), keepBcc = true))
    }
    override suspend fun setFlags(path: String, uids: List<Long>, unread: Boolean?, starred: Boolean?, answered: Boolean?) = withState(write = true) { s ->
        val box = s.box(path); uids.forEach { box.find(it) }
        val changed = box.messages.map { m ->
            if (m.uid !in uids) return@map m
            val set = m.flags.toMutableSet(); if (unread != null) { if (unread) set.remove("\\Seen") else set.add("\\Seen") }
            if (starred != null) { if (starred) set.add("\\Flagged") else set.remove("\\Flagged") }
            if (answered == true) set.add("\\Answered")
            m.copy(flags = set.toList())
        }
        s.withBox(path, box.copy(messages = changed)) to Unit
    }
    override suspend fun move(path: String, uids: List<Long>, destination: String, expectUidValidity: String?): MoveOutcome = withState(write = true) { s ->
        val src = s.box(path); val dest = s.box(destination)
        if (expectUidValidity != null && src.uidValidity != expectUidValidity) throw UidValidityChanged()
        var next = s.nextUid; val map = LinkedHashMap<Long, Long>()
        val moved = uids.map { uid -> src.find(uid).copy(uid = next).also { map[uid] = next++ } }
        val boxes = s.boxes + (path to src.copy(messages = src.messages.filter { it.uid !in uids })) +
            (destination to dest.copy(messages = (dest.messages + moved).sortedBy { it.uid }))
        s.copy(boxes = boxes, nextUid = next) to MoveOutcome(map, dest.uidValidity)
    }
    override suspend fun deleteForever(path: String, uids: List<Long>) = withState(write = true) { s ->
        val box = s.box(path); s.withBox(path, box.copy(messages = box.messages.filter { it.uid !in uids })) to Unit
    }
    override suspend fun append(path: String, raw: ByteArray, flags: List<String>): Long? {
        val parsed = MimeParser.parse(raw)
        return withState(write = true) { s ->
            val box = s.box(path)
            val m = DemoMessage(uid = s.nextUid, from = parsed.from.firstOrNull() ?: Address("", Account.DEMO_EMAIL), to = parsed.to, cc = parsed.cc,
                bcc = parsed.bcc, subject = parsed.subject.orEmpty(), date = parsed.date ?: clock.now(), html = parsed.html, text = parsed.text,
                inReplyTo = parsed.inReplyTo, references = parsed.references.ifEmpty { null },
                attachments = parsed.attachments.map {
                    DemoAttachment(filename = it.filename ?: "attachment-${it.index + 1}", contentType = it.contentType,
                        content = Base64.getEncoder().encodeToString(it.bytes), cid = it.contentId?.let(MimeParser::cidKey))
                }, messageId = parsed.messageId ?: "<demo-${clock.now()}@example.com>", flags = flags)
            s.copy(boxes = s.boxes + (path to box.copy(messages = box.messages + m)), nextUid = s.nextUid + 1) to m.uid
        }
    }
    override suspend fun send(mail: ComposedMail): ByteArray {
        val raw = MimeComposer.compose(mail)
        if (mail.recipients.any { it.address.trim().equals(Account.DEMO_EMAIL, ignoreCase = true) }) append("INBOX", raw, emptyList())
        return raw
    }
    override fun savesSentCopy(): Boolean = false
    override suspend fun close() = Unit
    companion object { const val FILE_NAME = "demo-server.json" }
}
/** The demo mailbox, ported from desktop's `seed()` (src/main/demo.js:44-334, spec 4 §7): the same folders, messages, uids and Message-IDs. */
internal object PreviewData {
    const val ACCOUNT_ID = "demo"
    val FOLDERS = listOf("INBOX" to FolderRole.INBOX, "Sent" to FolderRole.SENT, "Drafts" to FolderRole.DRAFTS, "Trash" to FolderRole.TRASH,
        "Junk" to FolderRole.JUNK, "Archive" to FolderRole.ARCHIVE, "Invoices" to FolderRole.NONE, "Travel" to FolderRole.NONE)
    val PDF: ByteArray = ("%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj " +
        "3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF").toByteArray(Charsets.US_ASCII)
    val ME = Address("Demo User", "demo@example.com")
    @Serializable private class Item(val title: String, val text: String)
    @Serializable private class Newsletter(val brand: String, val color: String, val title: String, val intro: String, val items: List<Item>)
    // Desktop's newsletter template (demo.js:22-42), verbatim.
    private fun Newsletter.html(): String {
        val blocks = items.joinToString("") { i -> """<tr><td style="padding:16px 24px;border-top:1px solid #e6e6e6">
<h3 style="margin:0 0 6px;font:600 18px Arial,sans-serif;color:#111">${i.title}</h3>
<p style="margin:0;font:15px/1.5 Arial,sans-serif;color:#444">${i.text}</p>
<p style="margin:10px 0 0"><a href="https://example.com/${UriComponent.encode(i.title)}" style="color:$color;font:600 14px Arial,sans-serif">Read more</a></p>
</td></tr>"""
        }
        return """<!doctype html><html lang="en"><body style="margin:0;background:#f2f2f2">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f2f2f2"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="background:#ffffff;max-width:600px">
<tr><td style="padding:14px 24px;text-align:right;font:12px Arial,sans-serif"><a href="https://example.com/browser" style="color:#3b78c4">View email in browser</a></td></tr>
<tr><td style="padding:20px 24px;background:$color;color:#fff;font:700 26px Arial,sans-serif">$brand</td></tr>
<tr><td style="padding:24px"><h1 style="margin:0 0 8px;font:700 26px Arial,sans-serif;color:#111">$title</h1>
<p style="margin:0;font:16px/1.5 Arial,sans-serif;color:#333">$intro</p></td></tr>
$blocks
<tr><td style="padding:20px 24px;background:#fafafa;font:12px Arial,sans-serif;color:#777">You are receiving this email because you subscribed. <a href="https://example.com/unsubscribe" style="color:#777">Unsubscribe</a></td></tr>
</table></td></tr></table></body></html>"""
    }
    @Serializable private class DeliveryTime(val days: Int, val hour: Int, val minute: Int)
    @Serializable private class Sample(val from: Address, val subject: String, val time: DeliveryTime, val to: List<Address> = listOf(ME),
        val cc: List<Address> = emptyList(), val newsletter: Newsletter? = null, val text: String? = null, val attachments: List<String> = emptyList(),
        val unread: Boolean = false, val starred: Boolean = false, val key: String? = null, val replyTo: String? = null)
    private val samples: Map<String, List<Sample>> by lazy {
        RukooJson.decodeFromString(requireNotNull(javaClass.getResource("/rukoo/demo/mailbox.json")).readText(Charsets.UTF_8))
    }
    fun at(now: Long, zone: ZoneId, daysAgo: Int, h: Int, m: Int): Long {
        val today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
        val target = today.minusDays(daysAgo.toLong()).atTime(h, m).atZone(zone).toInstant().toEpochMilli(); if (daysAgo > 0) return target
        val midnight = today.atStartOfDay(zone).toInstant().toEpochMilli(); if (now >= midnight + 15 * 3_600_000L) return target
        return midnight + Math.floor(((h * 60 + m) / (15.0 * 60)) * (now - midnight)).toLong()
    }
    fun seed(now: Long, zone: ZoneId): DemoState {
        fun messageId(uid: Long) = "<demo-${uid + 1}@example.com>"
        val keys = FOLDERS.flatMap { samples[it.first].orEmpty() }
            .mapIndexedNotNull { index, sample -> sample.key?.let { it to messageId(index + 1L) } }.toMap()
        val pdf = Base64.getEncoder().encodeToString(PDF); var next = 1L
        val boxes = FOLDERS.associate { (folder, role) ->
            val messages = samples[folder].orEmpty().map { sample ->
                val uid = next++; val parent = keys[sample.replyTo]
                val headers = sample.newsletter?.let {
                    mapOf("List-Unsubscribe" to "<https://example.com/unsubscribe>", "List-Unsubscribe-Post" to "List-Unsubscribe=One-Click")
                }
                DemoMessage(uid = uid, from = sample.from, to = sample.to, cc = sample.cc, subject = sample.subject,
                    date = with(sample.time) { at(now, zone, days, hour, minute) }, html = sample.newsletter?.html(), text = sample.text,
                    attachments = sample.attachments.map { DemoAttachment(it, "application/pdf", pdf) }, headers = headers, messageId = messageId(uid),
                    inReplyTo = parent, references = parent?.let(::listOf),
                    flags = listOfNotNull("\\Seen".takeIf { !sample.unread }, "\\Flagged".takeIf { sample.starred },
                        "\\Draft".takeIf { role == FolderRole.DRAFTS }))
            }
            folder to DemoBox(uidNext = next, messages = messages)
        }
        return DemoState(boxes = boxes, nextUid = next)
    }
}
