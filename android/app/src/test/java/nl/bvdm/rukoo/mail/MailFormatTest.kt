package nl.bvdm.rukoo.mail

import jakarta.mail.Session
import jakarta.mail.internet.MimeMessage
import java.io.ByteArrayInputStream
import java.io.OutputStream
import java.io.PrintStream
import java.util.Base64
import java.util.Properties
import kotlinx.serialization.json.*
import nl.bvdm.rukoo.core.RukooJson
import nl.bvdm.rukoo.mail.compose.*
import nl.bvdm.rukoo.mail.engine.MailViews
import nl.bvdm.rukoo.mail.html.MailHtml
import nl.bvdm.rukoo.mail.html.SignatureHtml
import nl.bvdm.rukoo.mail.mime.*
import nl.bvdm.rukoo.mail.model.*
import nl.bvdm.rukoo.mail.model.Account
import nl.bvdm.rukoo.mail.model.Address
import nl.bvdm.rukoo.mail.session.ImapSession
import nl.bvdm.rukoo.ui.ComposerState
import nl.bvdm.rukoo.ui.reader.MailFrame
import org.eclipse.angus.mail.iap.Protocol
import org.eclipse.angus.mail.imap.protocol.*
import org.junit.Assert.*
import org.junit.Test

/** MIME, mail text, the HTML sanitizer, rich text and deeply nested mail. */
class MailFormatTest {
    private val png = Base64.getDecoder().decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==")
    private fun mail(keepBcc: Boolean) = ComposedMail(from = Address("Zoë Tester", "zoe@example.com"), to = listOf(Address("Sanne de Vries", "sanne@example.com")),
        cc = listOf(Address("", "joris@example.com")), bcc = listOf(Address("", "secret@example.com")), subject = "Integratie € café", text = "Plain with café",
        html = "<p>HTML with <b>café</b><img src=\"cid:logo1@rukoo\"></p>", inReplyTo = "<parent@example.com>", references = listOf("<root@example.com>", "<parent@example.com>"),
        date = 1_760_000_000_000, messageId = "<abc-123@example.com>", attachments = listOf(MailAttachment("note.txt", "text/plain", "hello".toByteArray()),
            MailAttachment("logo.png", "image/png", png, cid = "logo1@rukoo"), MailAttachment("Offerte über €.pdf", "application/pdf", "%PDF-1.4".toByteArray())), keepBcc = keepBcc)
    @Test fun `a composed message parses back with its headers, bodies and parts, and other clients' mail parses leniently`() {
        val raw = MimeComposer.compose(mail(keepBcc = false))
        val text = String(raw, Charsets.ISO_8859_1)
        assertFalse("sent mail never carries Bcc", text.contains("secret@example.com"))
        assertTrue(text.contains("Message-ID: <abc-123@example.com>"))
        val p = MimeParser.parse(raw)
        assertEquals(listOf("Integratie € café", "<abc-123@example.com>", "<parent@example.com>", 1_760_000_000_000, "Plain with café"), listOf(p.subject, p.messageId, p.inReplyTo, p.date, p.text))
        assertEquals(listOf(listOf(Address("Zoë Tester", "zoe@example.com")), listOf(Address("Sanne de Vries", "sanne@example.com")), listOf(Address("", "joris@example.com")), emptyList()),
            listOf(p.from, p.to, p.cc, p.bcc))
        assertEquals(listOf("<root@example.com>", "<parent@example.com>"), p.references)
        assertTrue(p.html!!.contains("<b>café</b>"))
        assertEquals("the inline image comes first", listOf("logo.png", "note.txt", "Offerte über €.pdf"), p.attachments.map { it.filename })
        assertEquals(listOf(0, 1, 2) to listOf(true, false, false), p.attachments.map { it.index } to p.attachments.map { it.related })
        assertEquals(png.toList() to "hello", p.attachments[0].bytes.toList() to String(p.attachments[1].bytes))
        assertTrue(p.inlineImages().getValue("logo1@rukoo").startsWith("data:image/png;base64,iVBOR"))
        assertEquals("drafts keep their Bcc", listOf(Address("", "secret@example.com")), MimeParser.parse(MimeComposer.compose(mail(keepBcc = true))).bcc)
        val other = MimeParser.parse(("From: =?UTF-8?B?Sm9yaXMgQsOka2tlcg==?= <joris@example.com>\r\nTo: undisclosed-recipients:;, Team: a@example.com, b@example.com;\r\n" +
            "Subject: =?ISO-8859-1?Q?Caf=E9?=\r\nMessage-ID: <m1@example.com>\r\nReferences: <a@x> <b@x>\r\n <c@x>\r\n" +
            "List-Unsubscribe: <mailto:leave@example.com?subject=stop>, <https://example.com/u?id=1>\r\nList-Unsubscribe-Post: List-Unsubscribe=One-Click\r\n" +
            "MIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=\"b1\"\r\n\r\n--b1\r\nContent-Type: text/plain; charset=windows-1252\r\n" +
            "Content-Transfer-Encoding: quoted-printable\r\n\r\nPrijs: =80 5\r\n--b1\r\nContent-Type: application/octet-stream\r\n" +
            "Content-Disposition: attachment; filename*=UTF-8''r%C3%A9sum%C3%A9.pdf\r\nContent-Transfer-Encoding: base64\r\n\r\nJVBERi0=\r\n--b1--\r\n").toByteArray(Charsets.ISO_8859_1))
        assertEquals(listOf("Joris Bäkker", "Café", "Prijs: € 5", "résumé.pdf", "%PDF-"),
            listOf(other.from.single().name, other.subject, other.text?.trim(), other.attachments.single().filename, String(other.attachments.single().bytes)))
        assertEquals(listOf("a@example.com", "b@example.com"), other.to.map { it.address }.filter { it.isNotEmpty() })
        assertEquals(listOf("<a@x>", "<b@x>", "<c@x>"), other.references)
        assertEquals(Triple("https://example.com/u?id=1", "mailto:leave@example.com?subject=stop", true), other.unsubscribe!!.let { Triple(it.url, it.mail, it.oneClick) })
        assertEquals(false, MimeParser.unsubscribeInfo("<http://example.com/u>", "List-Unsubscribe=One-Click")!!.oneClick)
        assertEquals(false, MimeParser.unsubscribeInfo("<https://example.com/u>", null)!!.oneClick)
        assertNull(MimeParser.unsubscribeInfo("<ftp://example.com/u>", null))
        assertNull(MimeParser.unsubscribeInfo(null, null))
    }
    @OptIn(ExperimentalStdlibApi::class)
    @Test fun `mail text makes previews, plain text and html like desktop`() {
        assertEquals("Hello there friend", MailText.makePreview("  Hello​\n\n there  friend﻿ "))
        assertEquals(200, MailText.makePreview("x".repeat(500)).length)
        assertEquals("<div style=\"white-space:pre-wrap;word-wrap:break-word\">Visit <a href=\"https://example.com/a?b=1&amp;c=2\">https://example.com/a?b=1&amp;c=2</a>. &lt;b&gt;no&lt;/b&gt;</div>",
            MailText.textToHtml("Visit https://example.com/a?b=1&c=2. <b>no</b>"))
        for ((html, plain) in listOf("<html><head><style>p{color:red}</style></head><body><p>Hi <a href=\"https://x.example\">there</a></p><table><tr><td>Jan Jansen</td>" +
            "<td>06-12345678</td></tr></table><img src=\"x.png\" alt=\"logo\"><h1>Title</h1></body></html>" to "Hi there\n\nJan Jansen\n06-12345678\n\nTitle",
            "Items:<ul><li>one</li><li>two</li></ul>end" to "Items:\n\n * one\n * two\n\nend", "a<br>b" to "a\nb")) assertEquals(plain, MailText.htmlToPlain(html))
        val full = Base64.getEncoder().encodeToString("Hello world, this is a preview".toByteArray())
        assertEquals("cut-off base64 decodes what is there", "Hello ", String(MailText.decodeTransfer(full.substring(0, 11).toByteArray(), "base64")))
        assertEquals("café = fine", String(MailText.decodeTransfer("caf=C3=A9 =3D fi=\r\nne".toByteArray(), "quoted-printable"), Charsets.UTF_8))
        for ((file, count) in mapOf("qp-edge-cases" to 21, "qp-vectors" to 500)) {
            val cases = Json.parseToJsonElement(checkNotNull(javaClass.getResource("/mail/$file.json")).readText()).jsonArray
            assertEquals(file, count, cases.size)
            for (case in cases) {
                val input = case.jsonObject.getValue("input").jsonPrimitive.content
                assertEquals(input, case.jsonObject.getValue("output").jsonPrimitive.content, MailText.decodeQuotedPrintable(input.hexToByteArray()).toHexString())
            }
        }
        assertEquals("Héllo", MailText.previewFromPart("<p>H=C3=A9llo</p>".toByteArray(), "text/html", "quoted-printable", "utf-8"))
        val root = PartNode(part = null, type = "multipart/mixed", children = listOf(
            PartNode("1", "multipart/alternative", children = listOf(PartNode("1.1", "text/plain"), PartNode("1.2", "text/html"))),
            PartNode("2", "image/png", disposition = "inline", id = "<logo@x>"), PartNode("3", "application/pdf", disposition = "attachment", filename = "a.pdf")))
        assertEquals("1.1", Structure.findPreviewPart(root)?.part)
        assertTrue(Structure.hasAttachments(root))
        assertFalse(Structure.isAttachmentNode(root.children[1]))
        val single = PartNode(null, "text/html")
        assertEquals("1", Structure.partKey(Structure.findPreviewPart(single)!!))
        assertFalse(Structure.hasAttachments(single))
        assertTrue(Structure.isAttachmentNode(PartNode("2", "message/rfc822")) && Structure.isAttachmentNode(PartNode("2", "image/jpeg", name = "photo.jpg")))
        assertNull(Structure.findPreviewPart(PartNode(null, "application/pdf", disposition = "attachment")))
    }
    @Test fun `the sanitizer removes active content, keeps inline parts and signatures keep static formatting`() {
        val out = MailHtml.sanitize("<html><head><meta http-equiv=\"refresh\" content=\"0;url=https://evil.example\"><script>alert(1)</script></head>" +
            "<body onload=\"steal()\"><p onclick=\"x()\" style=\"color:red\">Hi</p><iframe src=\"https://x\"></iframe><object data=\"x.swf\"></object><embed src=\"x\">" +
            "<base href=\"https://evil.example/\"><SCRIPT src=x></SCRIPT><form action=\"https://x/submit\"><p>Name</p><input name=\"n\"></form>" +
            "<a href=\"java\tscript:alert(1)\">a</a><a href=\" JAVASCRIPT:alert(2)\">b</a><img src=\"vbscript:x\"><a href=\"https://ok.example\">ok</a></body></html>")
        for (gone in listOf("script", "onload", "onclick", "iframe", "<object", "<embed", "<base", "refresh", "<form")) assertFalse(gone, out.contains(gone, ignoreCase = true))
        for (kept in listOf("<p style=\"color:red\">Hi</p>", "<p>Name</p>", "<a href=\"#\">a</a>", "href=\"https://ok.example\"")) assertTrue(kept, out.contains(kept))
        val cid = MailHtml.sanitize("<style>.x{background:url(cid:bg@x)}</style><img src=\"cid:logo@Example\"><img src=\"https://remote.example/a.png\">",
            mapOf("logo@example" to "data:image/png;base64,AAAA", "bg@x" to "data:image/gif;base64,BBBB"))
        for (kept in listOf("src=\"data:image/png;base64,AAAA\"", "url(data:image/gif;base64,BBBB)", "https://remote.example/a.png")) assertTrue(kept, cid.contains(kept))
        assertEquals("<div style=\"color:#333\"><b>Bart</b><br>bad <a href=\"https://bvdm.ai\">site</a><img src=\"https://bvdm.ai/logo.png\" width=\"80\"></div>",
            SignatureHtml.clean("<div style=\"color:#333;position:fixed;background:url(x)\" onclick=\"x()\"><b>Bart</b><br><a href=\"javascript:alert(1)\">bad</a> " +
                "<a href=\"https://bvdm.ai\" class=\"x\">site</a><img src=\"https://bvdm.ai/logo.png\" width=\"80\"><img src=\"file:///etc/passwd\"><script>x</script><!-- c --></div>"))
    }
    // A Gmail plain-text draft: CRLF lines, paragraphs, a "- " list and a numbered list.
    private val plainMail = "Hi Sanne,\r\n\r\nThanks for the call. Two things:\r\n\r\n- the draft is in Drafts\r\n- the plan follows\r\n\r\n" +
        "Next steps:\r\n1. Read it\r\n2. Reply by Friday\r\n\r\nGreetings,\r\nBart\r\n"
    @Test fun `the reader keeps a plain-text mail's line breaks and an html mail's markup`() {
        val expected = plainMail.replace("\r\n", "\n")
        for ((light, darkEmails) in listOf(true to false, false to true)) {
            val doc = MailFrame.document(MailText.textToHtml(plainMail), isHtml = false, light = light, darkEmails = darkEmails)
            val text = org.jsoup.Jsoup.parse(doc).selectFirst("[data-rukoo-mail] > div[style*=pre-wrap]")!!.wholeText().replace("\r\n", "\n")
            assertEquals(expected, text)
        }
        val html = "<p onclick=\"x()\">Hello <b>there</b></p>\n<pre>a\n  b</pre><div style=\"white-space:pre-line\">one\ntwo</div><span>x</span> <span>y</span>"
        val doc = MailFrame.document(MailHtml.sanitize(html), isHtml = true, light = true, darkEmails = false)
        assertTrue(doc, doc.contains("<p>Hello <b>there</b></p>\n<pre>a\n  b</pre><div style=\"white-space:pre-line\">one\ntwo</div><span>x</span> <span>y</span>"))
    }
    @Test fun `a quoted plain-text mail keeps its line breaks in the composer and the text part`() {
        val expected = plainMail.replace("\r\n", "\n").trim()
        assertEquals(expected, MailText.htmlToPlain(MailText.textToHtml(plainMail)))
        val quote = Quote.block("-------- Original message --------\nFrom: Sanne <sanne@example.com>", MailText.textToHtml(plainMail))
        assertEquals("-------- Original message --------\nFrom: Sanne <sanne@example.com>" to expected, Quote.parts(quote))
        assertTrue(Quote.plain(quote).endsWith(expected.lines().joinToString("\n") { if (it.isEmpty()) ">" else "> $it" }))
        assertEquals("one two", MailText.htmlToPlain("<div>one\n  two</div>"))
    }
    // "Hi Sanne," / "" / bullets "one", "two" / a heading / numbered "a", "b" / "See the plan." with a link.
    private val sample = RichDoc(text = "Hi Sanne,\n\none\ntwo with bold\nNext steps\na\nb\nSee the plan.",
        marks = listOf(MarkRange(3, 8, Mark.BOLD), MarkRange(24, 28, Mark.BOLD), MarkRange(24, 28, Mark.ITALIC)), links = listOf(LinkRange(52, 56, "https://example.com/plan")),
        blocks = listOf(Block.TEXT, Block.TEXT, Block.BULLET, Block.BULLET, Block.HEADING, Block.NUMBER, Block.NUMBER, Block.TEXT))
    @Test fun `rich text round-trips, maps other clients' html onto its subset and writes a text part`() {
        assertEquals(sample, RichText.parse(RichText.toHtml(sample)))
        assertEquals(RichDoc("Hi\n\nbold it", listOf(MarkRange(4, 8, Mark.BOLD), MarkRange(9, 11, Mark.ITALIC)), blocks = listOf(Block.TEXT, Block.TEXT, Block.TEXT)),
            RichText.parse("<div dir=\"ltr\">Hi<div><br></div><div><b>bold</b> <i>it</i></div></div>"))
        assertEquals("One\n\nTwo", RichText.parse("<p>One</p><p>Two</p>").text)
        assertEquals("One\nTwo", RichText.parse("<p class=MsoNormal>One</p><p class=MsoNormal>Two</p>").text)
        val hostile = RichText.parse("<style>p{}</style><script>alert(1)</script><p>Click <a href=\"javascript:alert(1)\">here</a><img src=x onerror=y> <button>Hidden</button>now</p>")
        assertEquals("Click here now" to emptyList<LinkRange>(), hostile.text to hostile.links)
        assertEquals(listOf(MarkRange(0, 1, Mark.BOLD), MarkRange(2, 3, Mark.ITALIC), MarkRange(4, 5, Mark.STRIKE)),
            RichText.parse("<strong>a</strong> <em>b</em> <del>c</del> <b style=\"font-weight:normal\">d</b>").marks)
        val nested = RichText.parse("<h1>Title</h1><ul><li>one<ul><li>inner</li></ul></li><li>two</li></ul><blockquote><div>said</div></blockquote><pre>a  b\nc</pre>")
        assertEquals("Title\none\ninner\ntwo\n> said\na  b\nc", nested.text)
        assertEquals(listOf(Block.HEADING, Block.BULLET, Block.BULLET, Block.BULLET, Block.TEXT, Block.TEXT, Block.TEXT), nested.blocks)
        val deep = RichText.parse("<blockquote>x".repeat(7000) + "</blockquote>".repeat(7000))
        assertEquals(7000, deep.text.count { it == 'x' })
        assertTrue(deep.text.length < 7000 * 8)
        assertEquals("> > > x", deep.text.lines().last())
        assertEquals("Name\nPhone", RichText.parse("<table><tr><td>Name</td></tr><tr><td>Phone</td></tr></table>").text)
        assertEquals(RichDoc(""), RichText.parse(""))
        assertEquals("", RichText.parse("<div> </div>").text)
        assertEquals("Hi Sanne,\n\n * one\n * two with bold\n\nNext steps\n\n1. a\n2. b\n\nSee the plan [https://example.com/plan].", RichText.textPart(RichText.toHtml(sample)))
        assertEquals("Mail Sanne [sanne@example.com]", RichText.textPart("<div>Mail <a href=\"mailto:sanne@example.com\">Sanne</a></div>"))
        assertEquals("bvdm.ai and sanne@example.com", RichText.textPart("<a href=\"https://bvdm.ai/\">bvdm.ai</a> and <a href=\"mailto:sanne@example.com\">sanne@example.com</a>"))
    }
    @Test fun `a formatted body goes out between the signature and the quote, and a formatted draft reopens formatted`() {
        val body = ComposeBody.build(RichText.plain(sample), Signature("Bart", "<b>Bart</b>"), Quote.block("-------- Original message --------\nFrom: Sanne", "<p>Old</p>"),
            RichText.toHtml(sample) + "<script>bad()</script>")
        assertTrue(body.html.startsWith(Quote.WRAPPER_OPEN + RichText.toHtml(sample) + "<div><br></div><div class=\"signature\"><b>Bart</b></div>"))
        assertFalse(body.html.contains("script"))
        assertTrue(body.html.endsWith("</blockquote></div>"))
        assertTrue(body.text.startsWith("Hi Sanne,\n\n * one\n * two with bold\n\nNext steps\n\n1. a\n2. b\n\nSee the plan [https://example.com/plan].\n\nBart\n\n-------- Original message --------"))
        assertEquals(Quote.WRAPPER_OPEN + "<div><b>Hi</b></div></div>", ComposeBody.build("Hi\n\n", null, "", "<div><b>Hi</b></div><div><br></div><div><br></div>").html)
        assertEquals(ComposeBody.build("Hi\nthere", null, ""), ComposeBody.build("Hi\nthere", null, "", null))
        assertEquals(Quote.WRAPPER_OPEN + "<div>Hi<br>there</div></div>", ComposeBody.build("Hi\nthere", null, "").html)
        val me = Address("Demo User", "demo@example.com")
        val account = Account(id = "acc", type = AccountType.IMAP, provider = "other", auth = AuthKind.PASSWORD, email = "demo@example.com", name = "Demo User")
        val out = ComposerState(accountId = "acc", from = me, to = listOf(Address("Sanne", "sanne@example.com")), subject = "Plan", body = RichText.plain(sample),
            bodyHtml = RichText.toHtml(sample)).toOutgoing("acc", me)
        assertEquals(RichText.toHtml(sample), out.html)
        val saved = ComposeBody.build(out.text, Signature("Bart", "<b>Bart</b>"), out.quote, out.html)
        val draft = FullMessage(summary = MessageSummary(id = "acc:Drafts:3", accountId = "acc", folder = "Drafts", uid = 3, subject = "Plan", from = me, to = out.to),
            html = saved.html, isHtml = true, text = saved.text)
        val reopened = ReplyBuilder.build(ReplyKind.DRAFT, draft, account, MailViews.identities(account))
        assertEquals(RichText.plain(sample) to RichText.toHtml(sample), reopened.body to reopened.bodyHtml)
        assertFalse(reopened.signatureExcluded)
        assertEquals(RichText.toHtml(sample), reopened.toComposerState().richHtml())
        assertNull(ReplyBuilder.build(ReplyKind.DRAFT, draft.copy(html = Quote.WRAPPER_OPEN + "<div>Just text.</div></div>"), account, MailViews.identities(account)).bodyHtml)
        val old = RukooJson.decodeFromString(ComposerState.serializer(), """{"id":"x","subject":"Hi","body":"Plain words","dirty":true}""")
        assertEquals("drafts kept by the previous version still load", "Plain words" to null, old.body to old.bodyHtml)
        assertEquals("<div><b>Plain</b> words</div>", RukooJson.decodeFromString(ComposerState.serializer(),
            RukooJson.encodeToString(ComposerState.serializer(), old.copy(bodyHtml = "<div><b>Plain</b> words</div>"))).bodyHtml)
    }
    /** [block] on a thread with a 256 KB stack, rethrowing what it threw. */
    private fun <T> onSmallStack(block: () -> T): T {
        var result: Result<T>? = null
        Thread(null, { result = runCatching(block) }, "small-stack", 256L * 1024).apply { start(); join() }
        return result!!.getOrThrow()
    }
    private fun nestedMultiparts(levels: Int) = buildString {
        append("From: a@example.com\r\nSubject: Deep\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=\"b0\"\r\n\r\n")
        for (i in 0 until levels - 1) append("--b$i\r\nContent-Type: multipart/mixed; boundary=\"b${i + 1}\"\r\n\r\n")
        append("--b${levels - 1}\r\nContent-Type: text/plain\r\n\r\nHello from the bottom\r\n")
        for (i in levels - 1 downTo 0) append("--b$i--\r\n")
    }.toByteArray()
    @Test fun `mail nested deep enough to exhaust the stack reads as mail`() {
        val soft = "Hi" + "=\r\n".repeat(50_000) + " caf=C3=A9"
        val single = "From: a@example.com\r\nSubject: Soft\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n$soft\r\n"
        assertTrue("Angus Mail runs out of stack on this", onSmallStack {
            runCatching { MimeMessage(Session.getInstance(Properties()), ByteArrayInputStream(single.toByteArray())).inputStream.use { it.readBytes() } }.exceptionOrNull()
        } is StackOverflowError)
        assertEquals("Hi café", onSmallStack { MimeParser.parse(single.toByteArray()) }.text?.trim())
        fun part(type: String) = ("From: a@example.com\r\nSubject: Soft\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=\"b\"\r\n\r\n" +
            "--b\r\n${type}Content-Transfer-Encoding: quoted-printable\r\n\r\n$soft\r\n--b--\r\n").toByteArray()
        assertEquals("Hi café", onSmallStack { MimeParser.parse(part("Content-Type: text/plain; charset=utf-8\r\n")) }.text?.trim())
        val pdf = onSmallStack { MimeParser.parse(part("Content-Type: application/pdf; name=\"a.pdf\"\r\nContent-Disposition: attachment; filename=\"a.pdf\"\r\n")) }.attachments.single()
        assertEquals("a.pdf" to "Hi café", pdf.filename to String(pdf.bytes, Charsets.UTF_8))
        val raw = nestedMultiparts(2000)
        assertEquals(138_776, raw.size)
        val p = onSmallStack { MimeParser.parse(raw) }
        assertEquals(listOf("Deep", "a@example.com", null, null, true), listOf(p.subject, p.from.single().address, p.text, p.html, p.attachments.isEmpty()))
        assertEquals("Hello from the bottom", onSmallStack { MimeParser.parse(nestedMultiparts(Structure.MAX_DEPTH)) }.text?.trim())
        val protocol = Protocol(ByteArrayInputStream(ByteArray(0)), PrintStream(OutputStream.nullOutputStream()), Properties(), false)
        fun structure(levels: Int): PartNode {
            val text = "(\"text\" \"plain\" (\"charset\" \"us-ascii\") NIL NIL \"7bit\" 21 1)"
            val response = IMAPResponse("* 1 FETCH (BODYSTRUCTURE ${"(".repeat(levels)}$text${" \"mixed\")".repeat(levels)})")
            return ImapSession.partNode(FetchResponse(response, null, protocol).getItem(BODYSTRUCTURE::class.java), null)
        }
        assertEquals("1".repeat(Structure.MAX_DEPTH).toList().joinToString("."), Structure.findPreviewPart(structure(Structure.MAX_DEPTH))?.part)
        assertNull(Structure.findPreviewPart(structure(Structure.MAX_DEPTH + 50)))
        val deepDivs = "<div>".repeat(4000) + "Deep text" + "</div>".repeat(4000)
        assertEquals("Deep text", onSmallStack { MailText.htmlToPlain(deepDivs) })
        assertEquals("Deep text", onSmallStack { RichText.plain(RichText.parse(deepDivs)) })
        val clean = onSmallStack { MailHtml.sanitize(deepDivs) }
        assertTrue(clean.contains("Deep text"))
        assertTrue(onSmallStack { MailFrame.document(clean, isHtml = true, light = true, darkEmails = false) }.contains("Deep text"))
        assertTrue(onSmallStack { MailHtml.fragment(deepDivs) }.contains("Deep text"))
        assertEquals("a\nb", MailText.htmlToPlain("<div>".repeat(50) + "<div>a</div><div>b</div>" + "</div>".repeat(50)))
        val inline = "a" + "<span>".repeat(102) + " b <title>Hidden</title><style>p{}</style>" + "</span>".repeat(102) + "c"
        val blocks = "<div>".repeat(102) + "<div>one</div><div>two<br>three</div>" + "</div>".repeat(102)
        for ((html, text) in listOf(inline to "a b c", blocks to "one\ntwo\nthree")) assertEquals(text to text, MailText.htmlToPlain(html) to RichText.plain(RichText.parse(html)))
    }
}
