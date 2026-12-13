package nl.bvdm.rukoo.mail.mime

import jakarta.activation.*
import jakarta.mail.*
import jakarta.mail.internet.*
import jakarta.mail.util.ByteArrayDataSource
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.nio.charset.Charset
import java.util.Base64
import java.util.Date
import java.util.Properties
import nl.bvdm.rukoo.mail.model.Address
import nl.bvdm.rukoo.mail.model.Unsubscribe
import org.jsoup.Jsoup
import org.jsoup.nodes.*
import org.jsoup.select.*
class ParsedAttachment(val index: Int, val filename: String?, val contentType: String, val charset: String?, val contentId: String?,
    val related: Boolean, val bytes: ByteArray) {
    val size: Long get() = bytes.size.toLong()
}
class ParsedMail(val from: List<Address>, val to: List<Address>, val cc: List<Address>, val bcc: List<Address>, val replyTo: List<Address>,
    val subject: String?, val date: Long?, val messageId: String?, val inReplyTo: String?, val references: List<String>, val html: String?,
    val text: String?, val attachments: List<ParsedAttachment>, val unsubscribe: Unsubscribe?) {
    fun inlineImages(): Map<String, String> = attachments.filter { !it.contentId.isNullOrEmpty() }
        .associate { MimeParser.cidKey(it.contentId!!) to "data:${it.contentType};base64,${Base64.getEncoder().encodeToString(it.bytes)}" }
}
object MimeParser {
    private val session: Session by lazy {
        Session.getInstance(Properties().apply {
            setProperty("mail.mime.address.strict", "false"); setProperty("mail.mime.decodetext.strict", "false")
            setProperty("mail.mime.parameters.strict", "false"); setProperty("mail.mime.decodefilename", "true")
            setProperty("mail.mime.decodeparameters", "true"); setProperty("mail.mime.base64.ignoreerrors", "true")
            setProperty("mail.mime.multipart.ignoremissingendboundary", "true"); setProperty("mail.mime.multipart.ignoremissingboundaryparameter", "true")
        })
    }
    private val MESSAGE_ID = Regex("<[^<>]*>")
    fun cidKey(cid: String): String = cid.trim().removePrefix("<").removeSuffix(">").lowercase()
    private fun messageId(msg: Part, name: String) = header(msg, name)?.let { MESSAGE_ID.find(it)?.value ?: it.trim() }?.takeIf { it.isNotEmpty() }
    fun parse(raw: ByteArray): ParsedMail {
        val msg = MimeMessage(session, ByteArrayInputStream(raw)); val body = Body()
        walk(msg, body, inRelated = false)
        val listUnsubscribe = header(msg, "List-Unsubscribe")
        return ParsedMail(addresses(msg, "From"), addresses(msg, "To"), addresses(msg, "Cc"), addresses(msg, "Bcc"), addresses(msg, "Reply-To"),
            subject = runCatching { msg.subject }.getOrNull() ?: header(msg, "Subject"), date = runCatching { msg.sentDate?.time }.getOrNull(),
            messageId = messageId(msg, "Message-ID"), inReplyTo = messageId(msg, "In-Reply-To"),
            references = header(msg, "References")?.let { refs -> MESSAGE_ID.findAll(refs).map { it.value }.toList() }.orEmpty(),
            html = body.html, text = body.text, attachments = body.attachments,
            unsubscribe = unsubscribeInfo(listUnsubscribe, header(msg, "List-Unsubscribe-Post")))
    }
    fun unsubscribeInfo(listUnsubscribe: String?, post: String?): Unsubscribe? {
        if (listUnsubscribe.isNullOrBlank()) return null
        val links = Regex("<([^>]*)>").findAll(listUnsubscribe).map { it.groupValues[1].trim() }.toList()
            .ifEmpty { listUnsubscribe.split(',').map { it.trim() } }
        val url = links.firstOrNull { Regex("^https?://", RegexOption.IGNORE_CASE).containsMatchIn(it) }
        val mail = links.firstOrNull { it.startsWith("mailto:", ignoreCase = true) }?.let { "mailto:" + it.substring(7) }
        val oneClick = url != null && url.startsWith("https:", ignoreCase = true) && post?.contains("one-click", ignoreCase = true) == true
        return if (url != null || mail != null) Unsubscribe(url, mail, oneClick) else null
    }
    private fun header(part: Part, name: String): String? =
        runCatching { part.getHeader(name)?.firstOrNull() }.getOrNull()?.let { MimeUtility.unfold(it) }?.trim()
    private fun addresses(msg: MimeMessage, name: String): List<Address> {
        val value = runCatching { msg.getHeader(name, ",") }.getOrNull() ?: return emptyList()
        val parsed = runCatching { InternetAddress.parseHeader(value, false).toList() }.getOrElse {
            Regex("[^\\s<>,;\"]+@[^\\s<>,;\"]+").findAll(value).map { InternetAddress().apply { address = it.value } }.toList()
        }
        return parsed.flatMap { a ->
            if (runCatching { a.isGroup }.getOrDefault(false)) runCatching { a.getGroup(false)?.toList() }.getOrNull().orEmpty() else listOf(a)
        }.map { Address(it.personal.orEmpty(), it.address.orEmpty()) }
    }
    private class Body(var html: String? = null, var text: String? = null) { val attachments = mutableListOf<ParsedAttachment>() }
    private fun bytes(part: Part): ByteArray {
        // Angus decodes quoted-printable with a call per soft line break, so thousands of them run out of stack; MailText decodes in one pass.
        val encoding = runCatching { (part as? MimePart)?.encoding }.getOrNull()?.trim()?.lowercase()
        if (encoding == "quoted-printable") raw(part)?.let { return MailText.decodeQuotedPrintable(it) }
        return try { part.inputStream.use { it.readBytes() } } catch (e: Exception) { raw(part) ?: ByteArray(0) }
    }
    private fun raw(part: Part): ByteArray? =
        runCatching { ((part as? MimeBodyPart)?.rawInputStream ?: (part as? MimeMessage)?.rawInputStream)?.use { it.readBytes() } }.getOrNull()
    private fun walk(part: Part, body: Body, inRelated: Boolean, depth: Int = 0) {
        val type = runCatching { ContentType(part.contentType) }.getOrElse { ContentType("text", "plain", null) }
        val base = type.baseType.lowercase(); val disposition = runCatching { part.disposition }.getOrNull()?.lowercase()
        if (base.startsWith("multipart/")) {
            if (depth >= Structure.MAX_DEPTH) return // nesting past the limit is a crafted message: what is below it is left out
            val multipart = runCatching { MimeMultipart(MimePartDataSource(part as MimePart)) }.getOrNull() ?: return
            val count = runCatching { multipart.count }.getOrDefault(0); val related = inRelated || base == "multipart/related"
            // The alternatives come in rising preference: the last HTML and the last plain text win.
            if (base == "multipart/alternative") for (i in 0 until count) {
                val child = Body()
                walk(multipart.getBodyPart(i), child, related, depth + 1)
                child.html?.let { body.html = it }; child.text?.let { body.text = it }
                for (a in child.attachments) body.attachments += a.reindexed(body.attachments.size)
            } else for (i in 0 until count) walk(multipart.getBodyPart(i), body, related, depth + 1)
            return
        }
        if ((base == "text/plain" || base == "text/html") && disposition != "attachment") {
            val text = MailText.decodeCharset(bytes(part), type.getParameter("charset"))
            if (base == "text/html") body.html = body.html?.let { it + text } ?: text else {
                body.text = body.text?.let { "$it\n$text" } ?: text
                // A plain tail after HTML in a mixed message (a mailing list footer) shows in the HTML too, like mailparser.
                body.html?.let { body.html = it + MailText.textToHtml(text) }
            }
            return
        }
        val contentId = runCatching { (part as? MimePart)?.contentID }.getOrNull()?.takeIf { it.isNotBlank() }
        val filename = runCatching { part.fileName }.getOrNull()?.takeIf { it.isNotBlank() }
            ?: type.getParameter("name")?.let { runCatching { MimeUtility.decodeText(it) }.getOrDefault(it) }
        body.attachments += ParsedAttachment(body.attachments.size, filename, base, type.getParameter("charset"), contentId,
            inRelated && contentId != null || (disposition == "inline" && contentId != null), bytes(part))
    }
    private fun ParsedAttachment.reindexed(i: Int) = if (i == index) this else ParsedAttachment(i, filename, contentType, charset, contentId, related, bytes)
}
class MailAttachment(val filename: String, val contentType: String, val bytes: ByteArray, val cid: String? = null)
class ComposedMail(val from: Address, val to: List<Address> = emptyList(), val cc: List<Address> = emptyList(), val bcc: List<Address> = emptyList(),
    val subject: String = "", val text: String = "", val html: String? = null, val inReplyTo: String? = null, val references: List<String> = emptyList(),
    val date: Long, val messageId: String, val attachments: List<MailAttachment> = emptyList(), val headers: Map<String, String> = emptyMap(),
    val keepBcc: Boolean = false) {
    val recipients: List<Address> get() = to + cc + bcc
}
object MimeComposer {
    private val session: Session by lazy { ensureMailcap(); Session.getInstance(Properties().apply { setProperty("mail.mime.encodefilename", "true") }) }
    // Some Android builds lose META-INF/mailcap from the jars; Jakarta Mail then can't write text or multipart content.
    fun ensureMailcap() {
        val map = CommandMap.getDefaultCommandMap() as? MailcapCommandMap ?: return
        if (map.createDataContentHandler("multipart/mixed") != null && map.createDataContentHandler("text/plain") != null) return
        map.addMailcap("text/plain;; x-java-content-handler=org.eclipse.angus.mail.handlers.text_plain")
        map.addMailcap("text/html;; x-java-content-handler=org.eclipse.angus.mail.handlers.text_html")
        map.addMailcap("text/xml;; x-java-content-handler=org.eclipse.angus.mail.handlers.text_xml")
        map.addMailcap("multipart/*;; x-java-content-handler=org.eclipse.angus.mail.handlers.multipart_mixed; x-java-fallback-entry=true")
        map.addMailcap("message/rfc822;; x-java-content-handler=org.eclipse.angus.mail.handlers.message_rfc822")
    }
    fun internetAddress(a: Address): InternetAddress = // lenient: a draft may hold an address still being typed; sending validates first
        InternetAddress().apply { address = a.address.trim(); if (a.name.isNotBlank()) setPersonal(a.name, "UTF-8") }
    private fun Part.putText(text: String, subtype: String) { // a data source rather than setText needs no content handler from mailcap
        dataHandler = DataHandler(ByteArrayDataSource(text.toByteArray(Charsets.UTF_8), "text/$subtype; charset=UTF-8"))
        setHeader("Content-Type", "text/$subtype; charset=UTF-8")
    }
    // Readable content, applied to the message itself or to one of its parts: one text, or a multipart of them.
    private fun textContent(text: String, subtype: String): (Part) -> Unit = { it.putText(text, subtype) }
    private fun multiContent(multipart: MimeMultipart): (Part) -> Unit = { it.setContent(multipart) }
    private fun part(content: (Part) -> Unit) = MimeBodyPart().also(content)
    private fun textPart(text: String, subtype: String) = part(textContent(text, subtype))
    private fun filePart(a: MailAttachment): MimeBodyPart = MimeBodyPart().apply {
        dataHandler = DataHandler(ByteArrayDataSource(a.bytes, a.contentType)); fileName = a.filename
        if (a.cid != null) { disposition = MimeBodyPart.INLINE; contentID = "<${a.cid}>" } else disposition = MimeBodyPart.ATTACHMENT
    }
    private fun multipart(subtype: String, first: MimeBodyPart, rest: List<MailAttachment>) =
        MimeMultipart(subtype).apply { addBodyPart(first); rest.forEach { addBodyPart(filePart(it)) } }
    fun compose(mail: ComposedMail): ByteArray {
        val msg = object : MimeMessage(session) {
            override fun updateMessageID() = setHeader("Message-ID", mail.messageId) // Jakarta's ends in the host name; drafts are found by it
        }
        msg.setFrom(internetAddress(mail.from))
        fun recipients(type: Message.RecipientType, list: List<Address>) {
            if (list.isNotEmpty()) msg.setRecipients(type, list.map(::internetAddress).toTypedArray())
        }
        recipients(Message.RecipientType.TO, mail.to); recipients(Message.RecipientType.CC, mail.cc)
        if (mail.keepBcc) recipients(Message.RecipientType.BCC, mail.bcc)
        msg.setSubject(mail.subject, "UTF-8"); msg.sentDate = Date(mail.date)
        mail.inReplyTo?.takeIf { it.isNotBlank() }?.let { msg.setHeader("In-Reply-To", it) }
        if (mail.references.isNotEmpty()) msg.setHeader("References", MimeUtility.fold(12, mail.references.joinToString(" ")))
        for ((name, value) in mail.headers) msg.setHeader(name, value)
        val (inline, files) = mail.attachments.partition { it.cid != null }
        // Like nodemailer, only the parts the message has: an HTML-only newsletter gets no empty text part.
        val htmlOrRelated = mail.html?.let { html ->
            if (inline.isEmpty()) textContent(html, "html") else multiContent(multipart("related", textPart(html, "html"), inline))
        }
        val readable = when {
            htmlOrRelated == null -> textContent(mail.text, "plain")
            mail.text.isEmpty() -> htmlOrRelated
            else -> multiContent(MimeMultipart("alternative").apply { addBodyPart(textPart(mail.text, "plain")); addBodyPart(part(htmlOrRelated)) })
        }
        if (files.isNotEmpty()) msg.setContent(multipart("mixed", part(readable), files)) else readable(msg)
        msg.saveChanges()
        return ByteArrayOutputStream().also { msg.writeTo(it) }.toByteArray()
    }
}
data class PartNode(val part: String?, val type: String, val disposition: String? = null, val id: String? = null, val encoding: String? = null,
    val charset: String? = null, val filename: String? = null, val name: String? = null, val children: List<PartNode> = emptyList())
/** Desktop's structure rules for previews and the attachment icon (mailutil.js:58-99, spec 4 §2.7). */
object Structure {
    const val MAX_DEPTH = 100
    fun partKey(node: PartNode): String = node.part ?: "1"
    fun walk(node: PartNode?, visit: (PartNode) -> Unit) { // parents before children, in a loop: no tree is too deep for it
        val pending = ArrayDeque(listOfNotNull(node))
        while (pending.isNotEmpty()) {
            val next = pending.removeFirst(); visit(next)
            for (child in next.children.asReversed()) pending.addFirst(child)
        }
    }
    fun isAttachmentNode(node: PartNode): Boolean {
        val type = node.type.lowercase(); val disposition = node.disposition?.lowercase()
        if (type.startsWith("multipart/")) return false
        if (disposition == "attachment" || type == "message/rfc822") return true
        // Inline images referenced by cid are part of the body.
        return !type.startsWith("text/") && !(disposition == "inline" && !node.id.isNullOrEmpty()) &&
            (!node.filename.isNullOrEmpty() || !node.name.isNullOrEmpty())
    }
    private fun nodes(root: PartNode?) = buildList { walk(root) { add(it) } }
    fun findPreviewPart(root: PartNode?): PartNode? {
        val body = nodes(root).filterNot(::isAttachmentNode)
        return body.firstOrNull { it.type.lowercase() == "text/plain" } ?: body.firstOrNull { it.type.lowercase() == "text/html" }
    }
    fun hasAttachments(root: PartNode?): Boolean = nodes(root).any(::isAttachmentNode)
}
object MailText {
    // JavaScript's \s, which Java's \s doesn't fully cover (no-break and other Unicode spaces).
    private const val JS_SPACE = "\\t\\n\\u000B\\f\\r \\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF"
    private val SPACES = Regex("[$JS_SPACE]+"); private val INVISIBLE = Regex("[\\u00A0\\u200C\\u200B\\u034F\\uFEFF]")
    private val URL = Regex("(https?://[^\\s<]+[^\\s<.,;:!?)\\]'\"])"); private val LINK_URL = Regex("^(https?:|mailto:)", RegexOption.IGNORE_CASE)
    private val SKIP = setOf("img", "style", "script", "head", "title", "meta", "link", "template", "noscript")
    private val KEEPS_SPACE = Regex("(?:^|;)\\s*white-space\\s*:\\s*(?:pre|break-spaces)", RegexOption.IGNORE_CASE) // pre, pre-wrap, pre-line
    private const val SPACE = ' '.code.toByte(); private const val TAB = '\t'.code.toByte()
    private const val CR = '\r'.code.toByte(); private const val LF = '\n'.code.toByte()
    private const val EQUALS = '='.code.toByte(); private const val MAX_DEPTH = 100 // the same limit as signatures
    fun escapeHtml(text: String): String = text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;")
    fun esc(text: String): String = escapeHtml(text).replace("'", "&#39;")
    fun jsTrim(text: String): String = text.trim { it.isWhitespace() || it == ' ' || it == '﻿' }
    fun textToHtml(text: String): String =
        "<div style=\"white-space:pre-wrap;word-wrap:break-word\">${URL.replace(escapeHtml(text)) { "<a href=\"${it.value}\">${it.value}</a>" }}</div>"
    fun makePreview(text: String, max: Int = 200): String =
        jsTrim(SPACES.replace(INVISIBLE.replace(text, " "), " ")).let { if (it.length <= max) it else it.substring(0, max) }
    fun htmlToPlain(html: String, linkUrls: Boolean = false): String = if (html.isBlank()) "" else try {
        PlainWriter(linkUrls).apply { walk(Jsoup.parse(html).body()) }.result()
    } catch (e: Exception) { // a preview is never worth failing a sync over; strip tags instead
        html.replace(Regex("<(style|script|head)[\\s\\S]*?</\\1>", RegexOption.IGNORE_CASE), " ").replace(Regex("<[^>]+>"), " ").replace("&nbsp;", " ")
    }
    fun decodeTransfer(bytes: ByteArray, encoding: String?): ByteArray = when (encoding?.lowercase()) {
        "base64" -> {
            val clean = String(bytes, Charsets.US_ASCII).replace(Regex("[^A-Za-z0-9+/=]"), "") // partial fetches can cut a group in half
            runCatching { Base64.getMimeDecoder().decode(clean.substring(0, clean.length - clean.length % 4)) }.getOrElse { ByteArray(0) }
        }
        "quoted-printable" -> decodeQuotedPrintable(bytes)
        else -> bytes
    }
    fun decodeQuotedPrintable(bytes: ByteArray): ByteArray {
        val joined = joinLines(bytes); val out = ByteArrayOutputStream(joined.size)
        var i = 0
        while (i < joined.size) {
            val b = joined[i]
            val hi = if (b == EQUALS && i + 2 < joined.size) Character.digit(joined[i + 1].toInt(), 16) else -1
            val lo = if (hi >= 0) Character.digit(joined[i + 2].toInt(), 16) else -1
            if (lo >= 0) { out.write((hi shl 4) or lo); i += 3 } else { out.write(b.toInt()); i++ }
        }
        return out.toByteArray()
    }
    // libqp's first step: spaces and tabs at the end of a line go, and "=" at the end of a line or of the text joins two lines.
    private fun joinLines(bytes: ByteArray): ByteArray {
        val out = ByteArrayOutputStream(bytes.size); val n = bytes.size
        fun blank(j: Int) = j < n && (bytes[j] == SPACE || bytes[j] == TAB)
        fun lineEnd(j: Int) = j >= n || bytes[j] == CR || bytes[j] == LF
        var i = 0
        while (i < n) {
            val b = bytes[i]
            if (blank(i)) {
                var j = i; while (blank(j)) j++
                if (!lineEnd(j)) out.write(bytes, i, j - i)
                i = j; continue
            }
            if (b == EQUALS) {
                var j = i + 1; while (blank(j)) j++
                val next = when {
                    j >= n -> j
                    bytes[j] == LF -> j + 1
                    bytes[j] == CR && j + 1 < n && bytes[j + 1] == LF -> j + 2
                    else -> -1
                }
                if (next >= 0) { i = next; continue }
            }
            out.write(b.toInt()); i++
        }
        return out.toByteArray()
    }
    fun decodeCharset(bytes: ByteArray, charset: String?): String {
        val cs = charset?.trim()?.trim('"')?.takeIf { it.isNotEmpty() } ?: return String(bytes, Charsets.UTF_8)
        return String(bytes, runCatching { Charset.forName(MimeUtility.javaCharset(cs)) }.getOrNull()
            ?: runCatching { Charset.forName(cs) }.getOrNull() ?: Charsets.UTF_8)
    }
    fun previewFromPart(bytes: ByteArray, type: String, encoding: String?, charset: String?): String {
        val decoded = decodeCharset(decodeTransfer(bytes, encoding), charset)
        return makePreview(if (type.equals("text/html", ignoreCase = true)) htmlToPlain(decoded) else decoded) // jsoup copes with cut-off HTML
    }
    private class PlainWriter(private val linkUrls: Boolean = false) {
        private val out = StringBuilder(); private var atLineStart = true
        private var breaks = 0; private var space = false
        fun result(): String = out.toString().replace(Regex("[ \\t]+\\n"), "\n").replace(Regex("\\n{3,}"), "\n\n").trim()
        private fun block(n: Int) { breaks = maxOf(breaks, n) }
        private inline fun around(n: Int, body: () -> Unit) { block(n); body(); block(n) }
        private fun flushBreaks() {
            if (breaks > 0 && out.isNotEmpty()) { repeat(breaks) { out.append('\n') }; atLineStart = true }
            breaks = 0; space = false
        }
        private fun word(text: String) {
            if (breaks > 0) flushBreaks(); if (space && !atLineStart) out.append(' ')
            out.append(text); space = false
            atLineStart = false
        }
        private fun text(raw: String, pre: Boolean) {
            if (raw.isEmpty()) return
            if (pre) {
                if (breaks > 0) flushBreaks(); out.append(raw.replace("\r\n", "\n").replace(' ', ' '))
                atLineStart = raw.endsWith("\n"); return
            }
            if (raw.first().let { it.isWhitespace() || it == ' ' }) space = true
            raw.split(SPACES).filter { it.isNotEmpty() }.forEachIndexed { i, w -> if (i > 0) space = true; word(w) }
            if (raw.last().let { it.isWhitespace() || it == ' ' }) space = true
        }
        fun walk(node: Node, pre: Boolean = false, list: ListState? = null, depth: Int = 0) {
            if (depth > MAX_DEPTH && node is Element) return flat(node, pre) // crafted mail nests this deep to exhaust the stack
            for (child in node.childNodes()) when (child) {
                is TextNode -> text(child.wholeText, pre)
                is Element -> element(child, pre, list, depth + 1)
            }
        }
        private fun flat(root: Element, pre: Boolean) {
            NodeTraversor.filter(object : NodeFilter {
                override fun head(node: Node, depth: Int): NodeFilter.FilterResult {
                    if (node is TextNode) text(node.wholeText, pre)
                    if (node is Element && node !== root) {
                        if (node.normalName() in SKIP) return NodeFilter.FilterResult.SKIP_ENTIRELY
                        if (node.isBlock || node.normalName() == "br") block(1)
                    }
                    return NodeFilter.FilterResult.CONTINUE
                }
                override fun tail(node: Node, depth: Int): NodeFilter.FilterResult =
                    NodeFilter.FilterResult.CONTINUE.also { if (node is Element && node !== root && node.isBlock) block(1) }
            }, root)
        }
        private class ListState(val ordered: Boolean, var n: Int)
        private fun element(el: Element, inPre: Boolean, list: ListState?, depth: Int) {
            val pre = inPre || KEEPS_SPACE.containsMatchIn(el.attr("style")) // textToHtml's plain text keeps its lines
            when (val tag = el.normalName()) {
                in SKIP -> return
                "br" -> { // flushBreaks leaves breaks at 0, as it was without one
                    if (breaks > 0) flushBreaks(); out.append('\n')
                    atLineStart = true; space = false
                }
                "p", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "hr" -> around(2) { if (tag != "hr") walk(el, pre || tag == "pre", list, depth) }
                "ul", "ol" -> around(2) { walk(el, pre, ListState(tag == "ol", el.attr("start").toIntOrNull() ?: 1), depth) }
                "li" -> around(1) {
                    val prefix = if (list?.ordered == true) "${list.n++}. " else " * "
                    if (breaks > 0) flushBreaks(); out.append(prefix)
                    atLineStart = true; space = false
                    walk(el, pre, list, depth)
                }
                "td", "th", "div", "table", "tr", "section", "article", "header", "footer", "nav", "aside", "address", "center", "dl", "dt", "dd",
                "figure", "figcaption", "form", "fieldset", "main", "caption", "tbody", "thead", "tfoot" -> around(1) { walk(el, pre, list, depth) }
                "a" -> {
                    val from = out.length; walk(el, pre, list, depth)
                    val href = el.attr("href").trim()
                    if (linkUrls && LINK_URL.containsMatchIn(href)) {
                        val text = out.substring(minOf(from, out.length)).trim(); val bare = href.removePrefix("mailto:").removeSuffix("/")
                        if (text != href && text != bare && text.removeSuffix("/") != bare.substringAfter("://")) {
                            space = true; word("[${href.removePrefix("mailto:")}]")
                        }
                    }
                }
                else -> walk(el, pre, list, depth)
            }
        }
    }
}
