package nl.bvdm.rukoo.mail.session

import java.io.BufferedReader
import java.io.InputStreamReader
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.runBlocking
import nl.bvdm.rukoo.categories.MailSignals
import nl.bvdm.rukoo.mail.MailKit
import nl.bvdm.rukoo.mail.model.*
import nl.bvdm.rukoo.mail.model.Account
import nl.bvdm.rukoo.mail.model.Address
import org.eclipse.angus.mail.iap.Response
import org.eclipse.angus.mail.imap.protocol.IMAPResponse
import org.junit.*
import org.junit.Assert.*

/** The real IMAP parser and connection against a scripted IMAP server on a local socket. */
class ImapTest {
    /** One INBOX with [messages]; it answers the fetches a sync makes and records every command it got. */
    private class FakeImap(messages: List<Msg>, var capabilities: String, val tabs: Map<String, List<Long>> = emptyMap()) : AutoCloseable {
        class Msg(val uid: Long, val subject: String, val headers: String = "", val flags: String = "", val structure: String = TEXT_PLAIN, val text: String? = null)
        val messages = CopyOnWriteArrayList(messages)
        val commands = CopyOnWriteArrayList<String>()
        private val server = ServerSocket(0, 50, java.net.InetAddress.getByName("127.0.0.1"))
        val port: Int get() = server.localPort
        init {
            thread(isDaemon = true) {
                while (!server.isClosed) {
                    val socket = runCatching { server.accept() }.getOrNull() ?: break
                    thread(isDaemon = true) { socket.use { runCatching { serve(it) } } }
                }
            }
        }
        override fun close() = server.close()
        private fun expand(set: String) = set.split(',').flatMap { r -> (r.substringBefore(':').toLong()..r.substringAfter(':', r).toLong()).toList() }
        private fun serve(socket: Socket) {
            val input = BufferedReader(InputStreamReader(socket.getInputStream(), Charsets.ISO_8859_1))
            fun send(text: String) = socket.getOutputStream().run { write(text.toByteArray(Charsets.ISO_8859_1)); flush() }
            send("* OK [CAPABILITY $capabilities] ready\r\n")
            while (true) {
                val line = input.readLine() ?: break
                val (tag, command) = line.substringBefore(' ') to line.substringAfter(' ')
                val verb = command.substringBefore(' ').uppercase()
                commands += command
                val sb = StringBuilder()
                when {
                    verb == "CAPABILITY" -> sb.append("* CAPABILITY $capabilities\r\n")
                    verb == "LOGIN" -> { send("$tag OK [CAPABILITY $capabilities] logged in\r\n"); continue }
                    verb == "LOGOUT" -> return send("* BYE bye\r\n$tag OK done\r\n")
                    verb == "LIST" -> sb.append("* LIST (\\HasNoChildren) \"/\" INBOX\r\n")
                    verb == "EXAMINE" || verb == "SELECT" -> { send("* ${messages.size} EXISTS\r\n* 0 RECENT\r\n* FLAGS (\\Seen \\Flagged \\Answered)\r\n* OK [UIDVALIDITY 9] ok\r\n" +
                        "* OK [UIDNEXT ${messages.maxOf { it.uid } + 1}] ok\r\n$tag OK [${if (verb == "EXAMINE") "READ-ONLY" else "READ-WRITE"}] done\r\n"); continue }
                    verb == "FETCH" -> {
                        val start = Regex("^FETCH (\\d+):").find(command)?.groupValues?.get(1)?.toInt() ?: 1
                        messages.forEachIndexed { i, m -> if (i + 1 >= start) sb.append("* ${i + 1} FETCH (UID ${m.uid} FLAGS (${m.flags}))\r\n") }
                    }
                    command.startsWith("UID FETCH") -> for (uid in expand(command.split(' ')[2])) {
                        val i = messages.indexOfFirst { it.uid == uid }.takeIf { it >= 0 } ?: continue
                        val m = messages[i]
                        val structure = if (command.contains("BODYSTRUCTURE")) " BODYSTRUCTURE ${m.structure}" else ""
                        val section = command.substringAfter("BODY.PEEK[").substringBefore("]")
                        when {
                            command.contains("HEADER.FIELDS") -> {
                                val names = section.substringAfter("(").substringBefore(")").split(' ').map { it.lowercase() }.toSet()
                                val whole = m.headers.split(Regex("\r\n(?![ \t])")).filter { it.substringBefore(':').trim().lowercase() in names }.joinToString("") { "$it\r\n" } + "\r\n"
                                val partial = Regex("\\]<(\\d+)\\.(\\d+)>").find(command)?.groupValues
                                val body = if (partial != null) whole.drop(partial[1].toInt()).take(partial[2].toInt()) else whole
                                sb.append("* ${i + 1} FETCH (UID ${m.uid} BODY[$section]${partial?.let { "<${it[1]}>" } ?: ""} {${body.length}}\r\n$body)\r\n")
                            }
                            command.contains("ENVELOPE") -> sb.append("* ${i + 1} FETCH (UID ${m.uid} RFC822.SIZE 105 INTERNALDATE \"01-Jan-2026 10:00:00 +0000\" " +
                                "ENVELOPE (\"Thu, 1 Jan 2026 10:00:00 +0000\" \"${m.subject}\" ((\"Sender\" NIL \"s\" \"example.com\")) ((\"Sender\" NIL \"s\" \"example.com\")) NIL " +
                                "((NIL NIL \"me\" \"example.com\")) NIL NIL NIL \"<m${m.uid}@example.com>\")$structure)\r\n")
                            structure.isNotEmpty() -> sb.append("* ${i + 1} FETCH (UID ${m.uid}$structure)\r\n")
                            command.contains("BODY.PEEK[") && m.text != null -> sb.append("* ${i + 1} FETCH (UID ${m.uid} BODY[$section]<0> {${m.text.length}}\r\n${m.text})\r\n")
                        }
                    }
                    command.startsWith("UID SEARCH") && command.endsWith(" UNSEEN") -> {
                        val range = Regex("UID (\\d+):(\\d+) UNSEEN").find(command)!!.groupValues
                        val uids = messages.filter { it.uid in range[1].toLong()..range[2].toLong() && "\\Seen" !in it.flags }.map { it.uid }
                        sb.append(if (command.contains("RETURN (COUNT)")) "* ESEARCH (TAG \"$tag\") UID COUNT ${uids.size}\r\n" else "* SEARCH${uids.joinToString("") { " $it" }}\r\n")
                    }
                    command.startsWith("UID SEARCH") -> {
                        val from = Regex("UID (\\d+):\\*").find(command)?.groupValues?.get(1)?.toLong() ?: 0
                        sb.append("* SEARCH${tabs[Regex("category:(\\w+)").find(command)?.groupValues?.get(1)].orEmpty().filter { it >= from }.joinToString("") { " $it" }}\r\n")
                    }
                }
                send("$sb$tag OK done\r\n")
            }
        }
    }
    private val servers = mutableListOf<FakeImap>()
    private val sessions = mutableListOf<ImapSession>()
    private val smallStack = ImapThreads.withStack(256L * 1024)
    @After fun closeConnections() = runBlocking {
        sessions.forEach { it.close() }
        servers.forEach { it.close() }
        smallStack.close()
    }
    private fun server(messages: List<FakeImap.Msg>, capabilities: String = "IMAP4rev1", tabs: Map<String, List<Long>> = emptyMap()) =
        FakeImap(messages, capabilities, tabs).also { servers += it }
    private fun session(server: FakeImap, provider: String = "other", dispatcher: CoroutineDispatcher = ImapThreads.dispatcher): ImapSession {
        val config = ServerConfig("127.0.0.1", server.port, secure = false, user = "me@example.com")
        return ImapSession(Account("acc", AccountType.IMAP, provider, AuthKind.PASSWORD, "me@example.com", "Me", imap = config, smtp = config),
            Credentials.Password("secret"), MailKit.Strings, connectTimeoutMs = 5_000, socketTimeoutMs = 10_000, commandThreads = dispatcher).also { sessions += it }
    }
    private fun stored(uid: Long, subject: String) = CachedMessage(uid = uid, messageId = "<m$uid@example.com>", subject = subject, from = Address("Sender", "s@example.com"), date = 1)
    private fun msg(uid: Long, subject: String, headers: String = "", flags: String = "") = FakeImap.Msg(uid, subject, headers, flags)
    @Test fun `an inbox sync collects the mail-kind headers once and asks Gmail for its tabs every time`() = runBlocking {
        val server = server(listOf(msg(3, "old newsletter", "List-Unsubscribe: <https://x>"), msg(4, "old, kinds known"), msg(5, "new", "Auto-Submitted: auto-generated")),
            "IMAP4rev1 X-GM-EXT-1 UIDPLUS", mapOf("promotions" to listOf(3L), "updates" to listOf(5L)))
        val known = mapOf(3L to stored(3, "cached"), 4L to stored(4, "cached 4").copy(signals = MailSignals(bulk = true), gmailTab = "social"))
        val res = session(server, provider = "google").syncFolder("INBOX", 10, known, "9", signals = true, gmailTabs = true)
        val headers = server.commands.single { it.contains("HEADER.FIELDS (LIST-ID") }
        assertTrue(headers, headers.startsWith("UID FETCH 3,5 ") && headers.contains("HEADER.FIELDS (LIST-ID LIST-UNSUBSCRIBE PRECEDENCE AUTO-SUBMITTED FEEDBACK-ID X-CAMPAIGN X-MAILER)"))
        assertEquals(listOf("promotions", "social", "updates", "forums").map { "UID SEARCH UID 3:* X-GM-RAW \"category:$it\"" }, server.commands.filter { it.startsWith("UID SEARCH") })
        val byUid = res.messages.associateBy { it.uid }
        assertEquals(listOf(MailSignals(list = true), MailSignals(bulk = true), MailSignals(auto = true)), listOf(3L, 4L, 5L).map { byUid.getValue(it).signals })
        assertEquals(listOf("promotions", "primary", "updates"), listOf(3L, 4L, 5L).map { byUid.getValue(it).gmailTab })
    }
    @Test fun `References come with one header fetch and are asked once`() = runBlocking {
        val long = (1..60).joinToString(" ") { "<r$it@example.com>" }
        val server = server(listOf(msg(3, "old reply", "Subject: old reply\r\nReferences: <a@example.com>\r\n <b@example.com>\r\nList-Id: <l@example.com>"),
            msg(4, "old, no References"), msg(5, "new, long thread", "References: $long")))
        val s = session(server)
        val res = s.syncFolder("Archive", 10, mapOf(3L to stored(3, "cached reply"), 4L to stored(4, "cached 4")), "9")
        assertEquals("only the new message's envelope", listOf("UID FETCH 5 "), server.commands.filter { it.contains("ENVELOPE") }.map { it.take(12) })
        assertEquals(listOf("UID FETCH 3:5 (UID BODY.PEEK[HEADER.FIELDS (REFERENCES)]<0.${ImapSession.REFERENCE_BYTES}>)"), server.commands.filter { it.contains("HEADER.FIELDS") })
        assertFalse(server.commands.any { it.startsWith("UID SEARCH") })
        val byUid = res.messages.associateBy { it.uid }
        assertEquals(listOf("<a@example.com>", "<b@example.com>"), byUid.getValue(3).references)
        assertEquals(Triple("cached reply", emptyList<String>(), (11..60).map { "<r$it@example.com>" }),
            Triple(byUid.getValue(3).subject, byUid.getValue(4).references, byUid.getValue(5).references))
        server.commands.clear()
        s.syncFolder("Archive", 10, byUid, "9")
        assertEquals(emptyList<String>(), server.commands.filter { it.startsWith("UID FETCH") })
    }
    @Test fun `messages too deep to parse are listed by their envelope while the rest of the folder syncs`() = runBlocking {
        val deep = "(".repeat(20_000) + TEXT_PLAIN + " \"mixed\")".repeat(20_000)
        fun plain(uid: Long) = FakeImap.Msg(uid, "Message $uid", text = "Hello from $uid")
        val server = server(listOf(plain(1), FakeImap.Msg(2, "Deep one", structure = deep), plain(3), plain(4), FakeImap.Msg(5, "Deep two", structure = deep), plain(6)))
        val s = session(server, dispatcher = smallStack)
        val res = s.syncFolder("INBOX", 10, emptyMap(), null)
        assertEquals((1L..6L).toList(), res.messages.map { it.uid })
        val byUid = res.messages.associateBy { it.uid }
        for (uid in listOf(1L, 3L, 4L, 6L)) assertEquals("Message $uid" to "Hello from $uid", byUid.getValue(uid).let { it.subject to it.preview })
        for ((uid, subject) in listOf(2L to "Deep one", 5L to "Deep two")) assertEquals(listOf(subject, "s@example.com", 105L, "", false),
            byUid.getValue(uid).let { listOf(it.subject, it.from.address, it.size, it.preview, it.hasAttachments) })
        assertEquals(checkNotNull(javaClass.getResource("/mail/deep-structure-commands.txt")).readText().lines().filter(String::isNotEmpty),
            server.commands.filter { it.startsWith("UID FETCH") && it.contains("ENVELOPE") })
        assertEquals(listOf("1:3", "1:2", "1", "2", "3", "4:6", "4:5", "4", "5", "6"),
            server.commands.filter { it.endsWith(" (UID BODYSTRUCTURE)") }.map { it.removePrefix("UID FETCH ").substringBefore(' ') })
        server.commands.clear()
        val again = s.syncFolder("INBOX", 10, res.messages.associateBy { it.uid }, res.uidValidity)
        assertFalse(server.commands.toString(), server.commands.any { it.contains("BODYSTRUCTURE") || it.contains("ENVELOPE") })
        assertEquals(res.messages, again.messages)
        server.messages += FakeImap.Msg(7, "Deep three", structure = deep)
        server.commands.clear()
        assertEquals("Deep three", s.syncFolder("INBOX", 10, again.messages.associateBy { it.uid }, again.uidValidity).messages.last().subject)
        assertTrue(server.commands.none { it.endsWith(" (UID BODYSTRUCTURE)") })
        assertTrue(server.commands.contains("UID FETCH 7 (UID ENVELOPE INTERNALDATE RFC822.SIZE)"))
    }
    @Test fun `older unread mail is counted with only the search its window needs`() = runBlocking {
        fun unseen(capabilities: String = "IMAP4rev1") = server(listOf(msg(10, "old unread"), msg(11, "old read", flags = "\\Seen"), msg(12, "old unread too"),
            msg(13, "new unread"), msg(14, "new read", flags = "\\Seen")), capabilities)
        for ((extended, limit, enabled, count, search) in listOf(listOf(false, 2, true, 2, "UID SEARCH UID 1:12 UNSEEN"),
            listOf(true, 2, true, 2, "UID SEARCH RETURN (COUNT) UID 1:12 UNSEEN"), listOf(false, 10, true, 0, null), listOf(false, 2, false, null, null))) {
            val server = unseen(if (extended == true) "IMAP4rev1 ESEARCH" else "IMAP4rev1")
            val result = session(server).syncFolder("INBOX", limit as Int, emptyMap(), null, olderUnseen = enabled as Boolean)
            val label = "$extended $limit $enabled"
            assertEquals(label, if (limit == 2) listOf(13L, 14L) else (10L..14L).toList(), result.messages.map { it.uid })
            assertEquals(label, count, result.olderUnseen)
            assertEquals(label, listOfNotNull(search), server.commands.filter { it.startsWith("UID SEARCH") && it.endsWith("UNSEEN") })
        }
        fun responses(vararg lines: String): Array<Response> = lines.map(::IMAPResponse).toTypedArray()
        assertEquals(listOf(3L, 7L, 4294967295L), ImapSession.searchUids(responses("* SEARCH 3 7 4294967295", "* OK [UIDNEXT 9] x", "* SEARCH")))
        for ((line, n) in listOf("* ESEARCH (TAG \"A7\") UID COUNT 434" to 434, "* ESEARCH (TAG \"A7\") UID" to 0, "* SEARCH 3 7 4294967295" to 3, "* SEARCH" to 0))
            assertEquals(line, n, ImapSession.searchCount(responses(line)))
    }
    private companion object {
        const val TEXT_PLAIN = "(\"text\" \"plain\" (\"charset\" \"utf-8\") NIL NIL \"7bit\" 5 1 NIL NIL NIL NIL)"
    }
}
