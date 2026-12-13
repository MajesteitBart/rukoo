package nl.bvdm.rukoo.mail

import java.io.File
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import nl.bvdm.rukoo.core.Change
import nl.bvdm.rukoo.expectFailure
import nl.bvdm.rukoo.mail.MailKit.FakeServer
import nl.bvdm.rukoo.mail.MailKit.ServerMessage
import nl.bvdm.rukoo.mail.compose.toOutgoing
import nl.bvdm.rukoo.mail.model.*
import nl.bvdm.rukoo.mail.model.Account
import nl.bvdm.rukoo.mail.model.Address
import okhttp3.OkHttpClient
import org.junit.*
import org.junit.Assert.*
import org.junit.rules.TemporaryFolder

/** The engine against an IMAP server in memory: syncs, flags, moves with undo, rollback, outgoing mail and drafts. */
class EngineTest {
    @get:Rule val tmp = TemporaryFolder()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val newMail = mutableListOf<List<MessageSummary>>()
    @After fun stop() = scope.cancel()
    private fun engine(server: FakeServer, dir: File = tmp.root) = RukooMailEngine(dir = dir, attachmentsDir = File(dir, "attachments"), scope = scope,
        cipher = MailKit.Cipher, strings = MailKit.Strings, http = OkHttpClient(), sessionFactory = { _, _ -> server.session() }, saveDelayMs = 5,
        onNewMail = { synchronized(newMail) { newMail += it } })
    private fun server(inbox: Int = 3) = FakeServer().apply { for (uid in 1L..inbox) add("INBOX", ServerMessage(uid, "Message $uid", date = 1_700_000_000_000 + uid * 1000)) }
    private suspend fun added(engine: RukooMailEngine): Account = engine.addImapAccount(ImapAccountInput(email = "me@example.com", name = "Me",
        password = "hunter2", imap = ServerConfig("imap.example.com", 993), smtp = ServerConfig("smtp.example.com", 465))).also { engine.refresh(it.id) }
    private suspend fun RukooMailEngine.inbox() = listMessages(MailView(ViewKind.INBOX))
    private inner class Inbox(val server: FakeServer, val engine: RukooMailEngine, val acc: Account) {
        suspend fun first() = engine.inbox().first()
        fun flags(uid: Long) = server.box("INBOX").messages.first { it.uid == uid }.flags
    }
    private fun withInbox(server: FakeServer = server(), test: suspend Inbox.() -> Unit) = runBlocking { engine(server).let { Inbox(server, it, added(it)) }.test() }
    @Test fun `later syncs fetch only new uids, refresh flags and report new mail`() = withInbox {
        assertEquals(listOf(1L, 2L, 3L), server.fullyFetched.toList())
        assertTrue("the first sync announces nothing", newMail.isEmpty())
        server.fullyFetched.clear()
        server.add("INBOX", ServerMessage(4, "Fresh"))
        server.box("INBOX").messages.replaceAll { if (it.uid == 1L) it.copy(flags = setOf("\\Seen", "\\Flagged")) else it }
        engine.refresh(acc.id)
        assertEquals(listOf(4L), server.fullyFetched.toList())
        assertEquals(false to true, engine.inbox().first { it.uid == 1L }.let { it.unread to it.starred })
        assertEquals(listOf("Fresh"), newMail.single().map { it.subject })
        assertEquals(3, engine.unreadCount.first { it == 3 })
    }
    @Test fun `a refused flag change rolls back each message and a retry works`() = withInbox {
        val (unread, read) = engine.inbox().take(2)
        engine.setFlags(listOf(read.id), unread = false)
        val both = listOf(read.id, unread.id)
        server.failNext = "setFlags" to IllegalStateException("NO STORE failed")
        assertEquals("NO STORE failed", expectFailure<MailException> { engine.setFlags(both, unread = false) }.message)
        assertEquals(listOf(false, true), both.map { engine.summary(it)!!.unread })
        engine.setFlags(listOf(unread.id), unread = false, starred = true)
        assertFalse(engine.summary(unread.id)!!.unread)
        assertEquals(setOf("\\Seen", "\\Flagged"), flags(unread.uid))
    }
    @Test fun `archive moves with an undo, a failed move puts the message back, and delete asks before deleting for good`() = withInbox {
        val id = first().id
        val result = engine.archive(listOf(id))
        assertEquals("Archive", result.folder)
        val moved = result.moved.single()
        assertTrue(moved.undoable)
        assertEquals(MessageIds.encode(acc.id, "Archive", 1000), moved.newId)
        assertTrue(engine.canUndo(id))
        assertEquals(2, engine.inbox().size)
        val undo = engine.undoMove(listOf(id))
        assertTrue(undo.failed.isEmpty())
        assertEquals(MessageIds.encode(acc.id, "INBOX", 1001), undo.restored.single())
        assertEquals(3, engine.inbox().size)
        assertFalse(engine.canUndo(id))
        assertEquals("This action can no longer be undone.", engine.undoMove(listOf(id)).failed.single().error)
        val next = first().id
        server.failNext = "move" to java.net.SocketTimeoutException("read timed out")
        assertEquals("The connection to the server timed out.", engine.archive(listOf(next)).failed.single().error)
        assertNotNull(engine.summary(next))
        val trashed = engine.delete(listOf(next))
        assertEquals(DeleteOutcome.TRASHED, trashed.outcome)
        val inTrash = trashed.move.moved.single().newId!!
        engine.refresh(acc.id)
        assertEquals(DeleteOutcome.NEEDS_CONFIRM, engine.delete(listOf(inTrash)).outcome)
        assertEquals(DeleteOutcome.DELETED, engine.delete(listOf(inTrash), force = true).outcome)
        assertTrue(server.box("Trash").messages.isEmpty())
    }
    @Test fun `without UIDPLUS a move can't be undone`() = withInbox(server().apply { uidplus = false }) {
        val id = first().id
        val moved = engine.move(listOf(id), "Trash").moved.single()
        assertEquals(Triple(false, null, false), Triple(moved.undoable, moved.newId, engine.canUndo(id)))
    }
    @Test fun `replying sends threaded mail with the account's signature, files the Sent copy and marks the original answered`() = withInbox {
        val original = first()
        engine.updateAccount(acc.id, AccountPatch(signatureHtml = Change("<b>Bart</b><br><img src=\"https://bvdm.ai/logo.png\" width=\"80\">")))
        val fields = engine.replyFields(original.id, ReplyKind.REPLY)
        assertEquals(listOf(Address("Sender", "sender@example.com")), fields.to)
        engine.send(fields.toComposerState().copy(body = "Thanks!").toOutgoing(acc.id, Address("Me", "me@example.com")))
        val sent = server.sent.single()
        assertEquals(Triple("<m3@example.com>", listOf("<m3@example.com>"), "Re: Message 3"), Triple(sent.inReplyTo, sent.references, sent.subject))
        val html = sent.html!!
        assertTrue(html.contains("<div>Thanks!</div><div><br></div><div class=\"signature\"><b>Bart</b><br><img src=\"https://bvdm.ai/logo.png\" width=\"80\"></div>"))
        assertTrue(html.indexOf("class=\"signature\"") < html.indexOf("data-rukoo-quote"))
        assertTrue(sent.text, sent.text.startsWith("Thanks!\n\n") && sent.text.contains("\n-------- Original message --------"))
        assertEquals("Sent", server.appended.single().first)
        assertTrue(engine.summary(original.id)!!.answered)
        assertTrue("\\Answered" in flags(3))
        engine.send(OutgoingMessage(acc.id, Address("Me", "me@example.com"), to = listOf(Address("", "x@example.com")), subject = "Hi", text = "Hello", signature = false))
        assertFalse(server.sent.last().html!!.contains("class=\"signature\""))
        for ((message, expected) in listOf(OutgoingMessage(acc.id, Address("", "me@example.com"), subject = "Nobody") to "Add at least one recipient.",
            OutgoingMessage(acc.id, Address("", "someone@else.example"), to = listOf(Address("", "a@b.example"))) to "You cannot send as someone@else.example from this account.",
            OutgoingMessage(acc.id, Address("", "me@example.com"), to = listOf(Address("", "broken"))) to "Invalid email address: broken",
        )) assertEquals(expected, expectFailure<MailException> { engine.send(message) }.message)
    }
    @Test fun `drafts are stored on the server, replaced on the next save and found by their id`() = withInbox {
        val message = OutgoingMessage(acc.id, Address("", "me@example.com"), to = listOf(Address("", "x@example.com")), bcc = listOf(Address("", "hidden@example.com")),
            subject = "Plan", text = "Draft one")
        val first = engine.saveDraft(message)!!
        assertEquals("Drafts", MessageIds.decode(first)!!.folder)
        assertEquals(listOf("hidden@example.com"), engine.fullMessage(first).bcc.map { it.address })
        val second = engine.saveDraft(message.copy(text = "Draft two", draftId = first))!!
        assertEquals(1, server.box("Drafts").messages.size)
        assertNull(engine.summary(first))
        assertEquals("Draft two", engine.fullMessage(second).text)
        val reopened = engine.replyFields(second, ReplyKind.DRAFT)
        assertEquals("Draft two" to second, reopened.body to reopened.draftId)
        engine.discardDraft(second)
        assertTrue(server.box("Drafts").messages.isEmpty())
    }
}
