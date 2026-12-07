package nl.bvdm.rukoo.agents

import kotlin.coroutines.*
import kotlinx.coroutines.withContext
import nl.bvdm.rukoo.agents.model.*
import nl.bvdm.rukoo.core.recoverUnlessCancelled
import nl.bvdm.rukoo.mail.MailEngine
import nl.bvdm.rukoo.mail.model.*
import nl.bvdm.rukoo.mail.model.Address
import nl.bvdm.rukoo.mail.model.Folder
import nl.bvdm.rukoo.ui.*
import nl.bvdm.rukoo.ui.composer.Recipients

data class MailOutcome(val done: List<String>, val failed: List<Pair<String, String>>, val undo: List<String>, val text: String, val mail: NoticeMail)
interface UnsubscribeOpener {
    suspend fun openPage(url: String): Boolean
    suspend fun openEmail(accountId: String, email: UnsubscribeResult.SendEmail): String
    object None : UnsubscribeOpener {
        override suspend fun openPage(url: String) = false
        override suspend fun openEmail(accountId: String, email: UnsubscribeResult.SendEmail): String = throw IllegalStateException(MailActions.ONLY_BY_EMAIL)
    }
}
/** The phone has one composer, which the unsubscribe email only takes while nothing the user or an agent wrote is in it. */
class ComposerUnsubscribeOpener(private val mail: MailEngine, private val composer: ComposerController, private val pages: (String) -> Boolean,
    private val main: CoroutineContext = EmptyCoroutineContext) : UnsubscribeOpener {
    override suspend fun openPage(url: String): Boolean = withContext(main) { pages(url) }
    override suspend fun openEmail(accountId: String, email: UnsubscribeResult.SendEmail): String {
        val to = Recipients.parse(email.to).filter { Recipients.isValid(it.address) } // The engine joins every mailto address with commas.
        if (to.isEmpty()) throw IllegalStateException(MailActions.ONLY_BY_EMAIL)
        val ids = mail.identities(accountId); val from = (ids.firstOrNull { it.primary } ?: ids.firstOrNull())?.let { Address(it.name, it.address) }
        return withContext(main) {
            if (!isEmpty(composer.current())) throw IllegalStateException(COMPOSER_BUSY)
            composer.open(ComposerState(accountId = accountId, from = from, to = to, subject = email.subject, body = email.body, replyKind = ReplyKind.NEW))
            to[0].address.take(320)
        }
    }
    companion object {
        const val COMPOSER_BUSY = "Rukoo's composer holds another email, so the unsubscribe email was not opened. Ask the user to send or close it first."
        fun isEmpty(open: ComposerState?): Boolean = open == null || (open.draftedBy == null && !open.dirty && open.body.isBlank() &&
            open.subject.isBlank() && open.quote.isBlank() && open.to.isEmpty() && open.cc.isEmpty() && open.bcc.isEmpty() &&
            open.attachments.isEmpty() && open.typed.values.all { it.isBlank() })
    }
}
class AmbiguousFolder(val paths: List<String>) : Exception("More than one folder is called that: ${paths.joinToString(", ")}.")
object AgentFolders {
    private val ROLE_WORDS = mapOf("inbox" to "inbox", "sent" to "sent", "drafts" to "drafts", "draft" to "drafts", "archive" to "archive",
        "trash" to "trash", "deleted" to "trash", "bin" to "trash", "junk" to "junk", "spam" to "junk")
    // Starred and Important are views. All Mail only counts as the account's [archive], so `archive` never means it next to a real Archive.
    fun visible(folders: List<Folder>, archive: String?): List<Folder> =
        folders.filter { it.role != FolderRole.FLAGGED && it.role != FolderRole.IMPORTANT && (it.role != FolderRole.ALL || it.path == archive) }
    fun role(role: FolderRole): String? = if (role == FolderRole.ALL) "archive" else role.wire
    fun resolve(folders: List<Folder>, archive: String?, value: String?): String? {
        val v = value.orEmpty().trim(); val lv = v.lowercase()
        val shown = visible(folders, archive); shown.firstOrNull { it.path == v }?.let { return it.path }
        for (same in listOf<(Folder) -> Boolean>({ it.path.lowercase() == lv }, { it.name.lowercase() == lv })) {
            val hits = shown.filter(same); if (hits.size > 1) throw AmbiguousFolder(hits.map { it.path })
            if (hits.isNotEmpty()) return hits[0].path
        }
        val role = ROLE_WORDS[lv] ?: return null; return shown.firstOrNull { role(it.role) == role }?.path
    }
}
/** Mail actions an agent asked for (tools.js mailTitle, executeMail). Each email is checked against its pin first; nothing is deleted for good. */
class MailActions(private val mail: MailEngine, private val opener: UnsubscribeOpener = UnsubscribeOpener.None) {
    companion object {
        val VERBS = mapOf("archive" to ("Archive" to "Archived"), "trash" to ("Delete" to "Moved to Trash:"), "move" to ("Move" to "Moved"),
            "mark_read" to ("Mark as read" to "Marked as read:"), "mark_unread" to ("Mark as unread" to "Marked as unread:"),
            "star" to ("Star" to "Starred"), "unstar" to ("Unstar" to "Removed the star from"), "unsubscribe" to ("Unsubscribe" to "Unsubscribed from"))
        private val MOVES = setOf("archive", "trash", "move"); private const val GONE = "The email is no longer there (it may have moved)."
        const val ONLY_BY_EMAIL = "This sender only takes unsubscribe requests by email."
        fun emails(n: Int) = "$n email${if (n == 1) "" else "s"}"
        // Desktop's samePin: a missing or empty pin is no check, but an email the cache can't pin any more is not the same one.
        private fun samePin(pin: MessagePin?, now: MessagePin?): Boolean =
            pin == null || (pin.messageId == null && pin.uidValidity == null) || (now != null && pin.matches(now))
        private fun fail(message: String): Nothing = throw IllegalStateException(message)
    }
    suspend fun senderName(id: String): String =
        jsOneLine(mail.summary(id)?.from?.let { it.name.ifEmpty { it.address } }.orEmpty()).take(80).ifEmpty { "this sender" }
    private suspend fun fromSenders(verb: String, ids: List<String>): String {
        val senders = ids.map { senderName(it) }.distinct()
        return if (senders.size == 1) "$verb from ${senders[0]}" else "$verb from ${senders.size} senders"
    }
    suspend fun title(spec: MailApproval): String {
        val n = spec.ids.size
        return when (spec.action) {
            "move" -> "Move ${emails(n)} to ${spec.folder}"
            "trash" -> "Delete ${emails(n)}"
            "mark_read" -> "Mark ${emails(n)} as read"
            "mark_unread" -> "Mark ${emails(n)} as unread"
            "unsubscribe" -> fromSenders("Unsubscribe", spec.ids)
            else -> "${VERBS[spec.action]?.first ?: spec.action} ${emails(n)}"
        }
    }
    fun resolveFolder(accountId: String, value: String): String? =
        AgentFolders.resolve(mail.folders.value[accountId].orEmpty(), mail.archiveFolder(accountId), value)
    private fun movedUndoable(id: String, r: MoveResult): Boolean { r.failed.firstOrNull()?.let { fail(it.error) }; return id in r.undoIds }
    suspend fun execute(spec: MailApproval): MailOutcome {
        val done = mutableListOf<String>(); val failed = mutableListOf<Pair<String, String>>()
        val undo = mutableListOf<String>()
        val unsubscribed = mutableListOf<String>(); val opened = mutableListOf<String>()
        val mailed = mutableListOf<String>()
        for ((i, id) in spec.ids.withIndex()) recoverUnlessCancelled({ e -> failed += id to (e.message ?: e.javaClass.simpleName) }) {
            val key = MessageIds.decode(id) ?: fail(GONE)
            if (mail.summary(id) == null || !samePin(spec.pins.getOrNull(i), mail.pinOf(id))) fail(GONE)
            val email = mail.accounts.value.firstOrNull { it.id == key.accountId }?.email ?: key.accountId; var undoable = false
            when (spec.action) {
                "archive" -> undoable = movedUndoable(id, mail.archive(listOf(id)))
                "trash" -> if (mail.folders.value[key.accountId].orEmpty().firstOrNull { it.role == FolderRole.TRASH }?.path != key.folder) {
                    // Never delete for good: mail that is already in the trash stays there.
                    val r = mail.delete(listOf(id), force = false); if (r.outcome == DeleteOutcome.NEEDS_CONFIRM) fail("$email has no Trash folder.")
                    undoable = movedUndoable(id, r.move)
                }
                "move" -> {
                    // The name came from the agent and may be a sender's text; this message reaches the agent, so it isn't repeated.
                    val dest = try { resolveFolder(key.accountId, spec.folder.orEmpty()) } catch (_: AmbiguousFolder) {
                        fail("More than one folder in $email has the destination's name now. Ask again with its full path.")
                    } ?: fail("The destination folder is no longer in $email.")
                    undoable = movedUndoable(id, mail.move(listOf(id), dest))
                }
                "mark_read" -> mail.setFlags(listOf(id), unread = false)
                "mark_unread" -> mail.setFlags(listOf(id), unread = true)
                "star" -> mail.setFlags(listOf(id), starred = true)
                "unstar" -> mail.setFlags(listOf(id), starred = false)
                "unsubscribe" -> when (val r = mail.unsubscribe(id)) {
                    UnsubscribeResult.Done -> unsubscribed += id
                    is UnsubscribeResult.OpenPage -> {
                        if (!opener.openPage(r.url)) fail("Rukoo could not open the unsubscribe page on the phone."); opened += id
                    }
                    // By email only: it opens filled in, like the reader's Unsubscribe button does. The user sends it.
                    is UnsubscribeResult.SendEmail -> { if (r.to.isBlank()) fail(ONLY_BY_EMAIL); mailed += opener.openEmail(key.accountId, r) }
                    UnsubscribeResult.Unavailable -> fail("This email has no unsubscribe link.")
                }
                else -> fail("Unknown action ${spec.action}.")
            }
            done += id; if (spec.action in MOVES && (undoable || mail.canUndo(id))) undo += id
        }
        val verbs = VERBS[spec.action] ?: (spec.action to spec.action)
        var text = when (spec.action) {
            "unsubscribe" -> {
                // Only a one-click unsubscribe is done; a page may still ask to confirm, and Rukoo can't see whether it worked.
                val parts = mutableListOf<String>(); if (unsubscribed.isNotEmpty()) parts += fromSenders("Unsubscribed", unsubscribed)
                if (opened.isNotEmpty()) parts += if (opened.size == 1) {
                    "Opened the unsubscribe page for ${senderName(opened[0])} in the browser. Finish there; Rukoo cannot tell whether it worked"
                } else "Opened ${opened.size} unsubscribe pages in the browser. Finish there; Rukoo cannot tell whether they worked"
                if (mailed.isNotEmpty()) {
                    parts += if (mailed.size == 1) "Opened an unsubscribe email to ${mailed[0]}. Send it to finish" else "Opened ${mailed.size} unsubscribe emails. Send them to finish"
                }
                parts.joinToString(". ")
            }
            "move" -> "Moved ${emails(done.size)} to ${spec.folder}"
            else -> "${verbs.second} ${emails(done.size)}"
        }
        if (done.isEmpty()) text = "Could not ${verbs.first.lowercase()} ${emails(spec.ids.size)}"
        if (failed.isNotEmpty()) text += ". ${failed.size} failed: ${failed[0].second}"
        // An unsubscribe that still needs sending or finishing in the browser is not "Unsubscribed".
        val action = if (mailed.isNotEmpty()) "unsubscribe_email" else if (opened.isNotEmpty()) "unsubscribe_page" else spec.action
        return MailOutcome(done, failed, undo, text, NoticeMail(action = action, count = done.size, failed = failed.size, folder = spec.folder,
            mailed = mailed.size, to = mailed.singleOrNull(), opened = opened.size, sender = opened.singleOrNull()?.let { senderName(it) }))
    }
    fun undoOf(outcome: MailOutcome): NoticeUndo? = if (outcome.undo.isNotEmpty()) NoticeUndo("move", outcome.undo) else null
}
