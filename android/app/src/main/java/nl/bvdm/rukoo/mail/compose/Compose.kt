package nl.bvdm.rukoo.mail.compose

import java.security.SecureRandom
import java.time.*
import java.time.chrono.IsoChronology
import java.time.format.*
import java.util.Base64
import java.util.Locale
import java.util.UUID
import nl.bvdm.rukoo.core.Ids
import nl.bvdm.rukoo.mail.html.MailHtml
import nl.bvdm.rukoo.mail.mime.MailAttachment
import nl.bvdm.rukoo.mail.mime.MailText
import nl.bvdm.rukoo.mail.model.*
import nl.bvdm.rukoo.ui.ComposerState
import org.jsoup.Jsoup
import org.jsoup.nodes.*
import org.jsoup.select.*
data class ComposerFields(val accountId: String, val from: Address, val to: List<Address> = emptyList(), val cc: List<Address> = emptyList(),
    val bcc: List<Address> = emptyList(), val subject: String = "", val body: String = "", val quote: String = "", val replyKind: ReplyKind,
    val sourceMessageId: String? = null, val inReplyTo: String? = null, val references: List<String> = emptyList(),
    val attachments: List<OutgoingAttachment> = emptyList(), val draftId: String? = null,
    val signatureExcluded: Boolean = false, val bodyHtml: String? = null,
) {
    fun toComposerState(): ComposerState = ComposerState(id = draftId?.let { UUID.nameUUIDFromBytes("draft|$it".toByteArray()).toString() } ?: Ids.uuid(),
        accountId = accountId, from = from, to = to, cc = cc, bcc = bcc, subject = subject, body = body, quote = quote, replyKind = replyKind,
        sourceMessageId = sourceMessageId, inReplyTo = inReplyTo, references = references, attachments = attachments,
        signatureExcluded = signatureExcluded, draftId = draftId, bodyHtml = bodyHtml)
}
fun ComposerState.toOutgoing(accountId: String, from: Address): OutgoingMessage = OutgoingMessage(accountId = accountId, from = this.from ?: from,
    to = to, cc = cc, bcc = bcc, subject = subject, text = body, inReplyTo = inReplyTo, references = references, attachments = attachments,
    replyKind = replyKind, sourceMessageId = sourceMessageId, quote = if (quoteExcluded) "" else quote, signature = !signatureExcluded,
    draftId = draftId, html = richHtml())
/** Reply, reply-all, forward and reopen-draft, ported from desktop's composer (composer.js:18-237, spec 4 §3.6, §3.8). */
object ReplyBuilder {
    private val RE = Regex("^(re|antw|aw)\\s*:", RegexOption.IGNORE_CASE); private val FWD = Regex("^(fwd?|doorst)\\s*:", RegexOption.IGNORE_CASE)
    fun prefixed(subject: String?, prefix: String): String =
        subject.orEmpty().let { s -> if ((if (prefix == "Re") RE else FWD).containsMatchIn(MailText.jsTrim(s))) s else "$prefix: $s" }
    private fun same(a: String?, b: String?) = a.orEmpty().equals(b.orEmpty(), ignoreCase = true)
    fun uniq(list: List<Address>): List<Address> = list.filter { it.address.isNotEmpty() }.distinctBy { it.address.lowercase() }
    fun replyEnvelope(identities: List<Identity>, m: FullMessage, all: Boolean): Pair<List<Address>, List<Address>> {
        fun own(address: String?) = identities.any { same(it.address, address) }
        val fromSelf = own(m.from.address)
        val to = if (fromSelf) m.to else (m.replyTo.ifEmpty { listOf(m.from) }).filter { it.address.isNotEmpty() || it.name.isNotEmpty() }
        if (!all) return to to emptyList()
        val everyone = uniq(to + if (fromSelf) emptyList() else m.to.filter { !own(it.address) })
        return everyone to uniq(m.cc.filter { a -> !own(a.address) && everyone.none { same(it.address, a.address) } })
    }
    fun replyFrom(account: Account, identities: List<Identity>, m: FullMessage): String? {
        identities.firstOrNull { same(it.address, m.from.address) }?.let { return it.address }
        val recipients = m.to + m.cc
        identities.firstOrNull { i -> !i.primary && recipients.any { same(it.address, i.address) } }?.let { return it.address }
        return if (recipients.any { same(it.address, account.email) }) account.email else null
    }
    fun defaultIdentity(account: Account, identities: List<Identity>): Identity =
        identities.firstOrNull { same(it.address, account.defaultFrom) } ?: identities.firstOrNull() ?: Identity(account.email, account.name, primary = true)
    private fun addressOf(identities: List<Identity>, address: String, fallback: Identity): Address =
        (identities.firstOrNull { same(it.address, address) } ?: fallback).let { Address(it.name, it.address) }
    private fun attachmentsOf(m: FullMessage) =
        m.attachments.map { OutgoingAttachment(it.filename, it.contentType, path = "", size = it.size, sourceMessageId = m.id, sourceIndex = it.index) }
    fun build(kind: ReplyKind, m: FullMessage, account: Account, identities: List<Identity>, labels: QuoteLabels = QuoteLabels.ENGLISH,
        zone: ZoneId = ZoneId.systemDefault(), locale: Locale = Locale.getDefault()): ComposerFields {
        val fallback = defaultIdentity(account, identities)
        fun from() = addressOf(identities, replyFrom(account, identities, m) ?: fallback.address, fallback)
        return when (kind) {
            ReplyKind.REPLY, ReplyKind.REPLY_ALL -> {
                val (to, cc) = replyEnvelope(identities, m, kind == ReplyKind.REPLY_ALL)
                ComposerFields(account.id, from(), to, cc, subject = prefixed(m.subject, "Re"), quote = Quote.of(m, labels, zone, locale), replyKind = kind,
                    sourceMessageId = m.id, inReplyTo = m.messageId, references = (m.references + listOfNotNull(m.messageId)).filter { it.isNotBlank() })
            }
            ReplyKind.FORWARD -> ComposerFields(account.id, from(), subject = prefixed(m.subject, "Fwd"), quote = Quote.of(m, labels, zone, locale),
                replyKind = kind, sourceMessageId = m.id, attachments = attachmentsOf(m))
            ReplyKind.DRAFT -> draft(m, account, identities)
            ReplyKind.NEW -> ComposerFields(account.id, Address(fallback.name, fallback.address), replyKind = kind)
        }
    }
    fun draft(m: FullMessage, account: Account, identities: List<Identity>): ComposerFields {
        val fallback = defaultIdentity(account, identities); val split = Quote.split(m.html)
        val quote = if (split.head != null && split.quoteHtml != null) Quote.block(split.head, split.quoteHtml) else ""
        val (body, signed) = if (m.isHtml) withoutSignature(split.body) else split.body to false
        val rich = if (m.isHtml) RichText.trim(RichText.parse(body)) else null
        return ComposerFields(account.id, addressOf(identities, m.from.address, fallback), m.to, m.cc, m.bcc, m.subject,
            if (rich != null) RichText.plain(rich) else m.text, quote, ReplyKind.DRAFT, m.id, m.inReplyTo, m.references, attachmentsOf(m),
            draftId = m.id, signatureExcluded = !signed, bodyHtml = rich?.takeUnless { it.isPlain }?.let(RichText::toHtml))
    }
    internal fun withoutSignature(bodyHtml: String): Pair<String, Boolean> { // desktop's signature div and its spacer (composer.js:96-98)
        val doc = Jsoup.parseBodyFragment(bodyHtml).apply { outputSettings().prettyPrint(false) }
        val sig = doc.body().selectFirst("div.signature") ?: return bodyHtml to false
        val spacer = sig.previousElementSibling()
        if (spacer != null && spacer.normalName() == "div" && spacer.text().isBlank() && spacer.select("img").isEmpty()) spacer.remove()
        sig.remove(); return doc.body().html() to true
    }
}
data class QuoteLabels(val marker: String, val from: String, val date: String, val to: String, val subject: String) {
    companion object {
        val ENGLISH = QuoteLabels("-------- Original message --------", "From: %1\$s", "Date: %1\$s", "To: %1\$s", "Subject: %1\$s")
        internal val MARKERS = Regex("^-------- (Oorspronkelijk bericht|Original message) --------")
    }
}
data class SplitQuote(val body: String, val head: String?, val quoteHtml: String?)
/** Desktop's quote format (composer.js:227-237, 822-828; spec 4 §3.6), kept exactly so drafts round-trip. */
object Quote {
    const val WRAPPER_OPEN = "<div style=\"font-family:'Segoe UI',Arial,sans-serif;font-size:12pt\">"
    private const val HEAD_STYLE = "font-size:13px;color:#555"
    private const val BLOCKQUOTE_STYLE = "margin:0 0 0 .8ex;border-left:1px solid #ccc;padding-left:1ex"
    private const val BLOCK_START = "<br><div data-rukoo-quote"
    fun formatAddress(a: Address?): String = if (a == null) "" else if (a.name.isNotEmpty()) "${a.name} <${a.address}>" else a.address
    fun quoteDate(ms: Long, zone: ZoneId, locale: Locale): String {
        val at = Instant.ofEpochMilli(ms).atZone(zone)
        val pattern = DateTimeFormatterBuilder.getLocalizedDateTimePattern(FormatStyle.SHORT, null, IsoChronology.INSTANCE, locale)
            .replace(Regex("y+"), "yyyy").replace(Regex("d+"), "dd").replace(Regex("M+"), "MM")
        val date = DateTimeFormatter.ofPattern(pattern, locale).format(at)
        val offset = at.offset.totalSeconds / 60; val abs = Math.abs(offset)
        return "$date ${DateTimeFormatter.ofPattern("HH:mm", locale).format(at)} " +
            "(GMT${if (offset >= 0) "+" else "-"}${"%02d".format(abs / 60)}:${"%02d".format(abs % 60)})"
    }
    fun header(m: FullMessage, labels: QuoteLabels, zone: ZoneId, locale: Locale): String = listOfNotNull(labels.marker,
        labels.from.format(formatAddress(m.from)), labels.date.format(quoteDate(m.date, zone, locale)),
        labels.to.format(m.to.joinToString(", ") { formatAddress(it) }),
        m.cc.takeIf { it.isNotEmpty() }?.let { cc -> "Cc: ${cc.joinToString(", ") { formatAddress(it) }}" }, // desktop leaves Cc untranslated
        labels.subject.format(m.subject)).joinToString("\n")
    fun block(head: String, originalHtml: String): String =
        "<br><div data-rukoo-quote style=\"$HEAD_STYLE\">${MailText.esc(head).replace("\n", "<br>")}</div><br>" +
            "<blockquote style=\"$BLOCKQUOTE_STYLE\">$originalHtml</blockquote>"
    // A plain-text quote (header lines, an empty line, the text), as an agent may write one, is escaped, so email text never becomes markup.
    fun normalize(quote: String): String = if (quote.isBlank() || quote.startsWith(BLOCK_START)) quote
        else block(quote.substringBefore("\n\n").trim(), MailText.textToHtml(quote.substringAfter("\n\n", "")))
    fun of(m: FullMessage, labels: QuoteLabels, zone: ZoneId, locale: Locale): String = block(header(m, labels, zone, locale), MailHtml.fragment(m.html))
    fun plain(quoteHtml: String): String {
        if (quoteHtml.isBlank()) return ""
        val (head, quoted) = parts(quoteHtml)
        val body = if (quoted.isEmpty()) "" else quoted.lines().joinToString("\n") { if (it.isEmpty()) ">" else "> $it" }
        return listOf(head, body).filter { it.isNotBlank() }.joinToString("\n\n")
    }
    fun parts(quoteHtml: String): Pair<String, String> {
        if (quoteHtml.isBlank()) return "" to ""
        val doc = Jsoup.parse(normalize(quoteHtml)).apply { outputSettings().prettyPrint(false) } // keeps a quoted plain-text mail's lines
        val head = doc.selectFirst("div[data-rukoo-quote]")?.let(::headText).orEmpty()
        return head to doc.selectFirst("blockquote")?.html()?.let { MailText.htmlToPlain(it) }.orEmpty().trim()
    }
    private fun headText(head: Element): String = head.apply { select("br").forEach { it.replaceWith(TextNode("\n")) } }.wholeText().trim()
    fun split(html: String): SplitQuote {
        val doc = Jsoup.parse(html).apply { outputSettings().prettyPrint(false) }
        for (head in doc.body().select("div")) {
            if (!head.hasAttr("data-rukoo-quote") && !QuoteLabels.MARKERS.containsMatchIn(head.text().trim())) continue
            var quote: Element? = head.nextElementSibling()
            while (quote != null && quote.normalName() == "br") quote = quote.nextElementSibling()
            if (quote == null || quote.normalName() != "blockquote") continue
            val text = headText(head); val quoteHtml = quote.html()
            head.previousSibling()?.takeIf { it is Element && it.normalName() == "br" }?.remove()
            generateSequence<Node>(head) { it.nextSibling() }.takeWhile { it !== quote }.toList().forEach { it.remove() }
            quote.remove()
            return SplitQuote(doc.body().html(), text, quoteHtml)
        }
        return SplitQuote(html, null, null)
    }
}
data class ComposedBody(val html: String, val text: String)
object ComposeBody {
    private val DATA_IMAGE = Regex("(<img\\b[^>]*?\\ssrc\\s*=\\s*)([\"'])data:image/(png|jpe?g|gif|webp);base64,([a-z0-9+/=\\s]+)\\2", RegexOption.IGNORE_CASE)
    private val random = SecureRandom()
    fun build(text: String, signature: Signature?, rawQuote: String, html: String? = null): ComposedBody {
        val quote = Quote.normalize(rawQuote); val sigHtml = signature?.html?.takeIf { it.isNotBlank() }
        val signatureBlock = sigHtml?.let { "<div><br></div><div class=\"signature\">$it</div>" }.orEmpty()
        // Formatted text is read onto the subset again, so only the composer's own markup goes out.
        val rich = html?.let { RichText.trimEnd(RichText.parse(it)) }?.takeUnless { it.isPlain && it.text.isEmpty() }
        val (body, typed) = if (rich != null) RichText.toHtml(rich).let { it to RichText.textPart(it) }
            else text.replace("\r\n", "\n").trimEnd().let { "<div>${MailText.esc(it).replace("\n", "<br>").ifEmpty { "<br>" }}</div>" to it }
        val sigText = if (sigHtml != null) signature.text.trim() else ""
        val plain = listOf(typed, sigText, Quote.plain(quote)).filter { it.isNotEmpty() }.joinToString("\n\n")
        return ComposedBody("${Quote.WRAPPER_OPEN}$body$signatureBlock$quote</div>", plain)
    }
    // Gmail and Outlook drop data: images (a signature's logo), so they go out as inline attachments by Content-ID, once each (mailutil.js).
    fun inlineDataImages(html: String): Pair<String, List<MailAttachment>> {
        val attachments = mutableListOf<MailAttachment>(); val byData = mutableMapOf<String, String>()
        val out = DATA_IMAGE.replace(html) { m ->
            val (prefix, quote, type, data) = m.destructured
            val base64 = data.replace(Regex("\\s+"), "")
            val cid = byData.getOrPut(base64) {
                val cid = ByteArray(10).also(random::nextBytes).joinToString("") { "%02x".format(it) } + "@rukoo"
                val ext = if (type.lowercase() == "jpg") "jpeg" else type.lowercase()
                val content = runCatching { Base64.getMimeDecoder().decode(base64) }.getOrElse { ByteArray(0) }
                attachments += MailAttachment("image-${attachments.size + 1}.${if (ext == "jpeg") "jpg" else ext}", "image/$ext", content, cid)
                cid
            }
            "$prefix${quote}cid:$cid$quote"
        }
        return out to attachments
    }
}
/** Inline formatting the composer writes: `<b>`, `<i>`, `<u>` and `<s>`. The entry order is the order tags nest in. */
enum class Mark { BOLD, ITALIC, UNDERLINE, STRIKE }
enum class Block { TEXT, BULLET, NUMBER, HEADING }
data class MarkRange(val start: Int, val end: Int, val mark: Mark)
data class LinkRange(val start: Int, val end: Int, val url: String)
data class RichDoc(val text: String, val marks: List<MarkRange> = emptyList(), val links: List<LinkRange> = emptyList(),
    val blocks: List<Block> = emptyList()) {
    fun block(paragraph: Int): Block = blocks.getOrNull(paragraph) ?: Block.TEXT
    val isPlain: Boolean get() = marks.isEmpty() && links.isEmpty() && blocks.all { it == Block.TEXT }
}
object RichText {
    const val HEADING_OPEN = "<h2 style=\"font-size:1.3em;margin:0.4em 0\">"
    private const val ZWSP = '\u200B'
    private val SAFE_HREF = Regex("^(https?:|mailto:)", RegexOption.IGNORE_CASE)
    private val TAGS = mapOf(Mark.BOLD to "b", Mark.ITALIC to "i", Mark.UNDERLINE to "u", Mark.STRIKE to "s")
    private val DROP = setOf("script", "style", "svg", "math", "iframe", "frame", "frameset", "object", "embed", "applet", "form", "button", "input",
        "select", "option", "optgroup", "datalist", "textarea", "template", "noscript", "link", "meta", "base", "title", "head", "video", "audio",
        "source", "track", "picture", "img", "canvas", "map", "area")
    private val BLOCKS = setOf("div", "li", "ul", "ol", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote", "pre", "table", "tr", "td", "th", "section",
        "article", "header", "footer", "nav", "aside", "address", "center", "dl", "dt", "dd", "figure", "figcaption", "main", "caption", "details",
        "summary", "body")
    private val HEADINGS = setOf("h1", "h2", "h3", "h4", "h5", "h6")
    private val SPACES = Regex("[ \\t\\u00A0\\u200B]+")
    fun fromText(text: String): RichDoc = RichDoc(text.replace("\r\n", "\n").replace('\r', '\n'))
    fun paragraphStarts(text: CharSequence): IntArray = (listOf(0) + text.indices.filter { text[it] == '\n' }.map { it + 1 }).toIntArray()
    fun paragraphEnd(text: CharSequence, start: Int): Int = (start until text.length).firstOrNull { text[it] == '\n' } ?: maxOf(start, text.length)
    fun safeUrl(url: String): Boolean = SAFE_HREF.containsMatchIn(url.trim())
    fun linkTarget(typed: String): String? {
        val t = typed.trim()
        if (t.isEmpty() || t.any { it.isWhitespace() }) return null
        return when {
            safeUrl(t) -> t
            Regex("^[a-z][a-z0-9+.-]*:", RegexOption.IGNORE_CASE).containsMatchIn(t) && !Regex("^[^:/]+:\\d").containsMatchIn(t) -> null
            Regex("^[^@\\s/]+@[^@\\s/]+\\.[^@\\s/]+$").matches(t) -> "mailto:$t"
            else -> "https://$t"
        }
    }
    fun plain(doc: RichDoc): String {
        val starts = paragraphStarts(doc.text); val out = StringBuilder(doc.text.length + starts.size * 3)
        var number = 0
        for (i in starts.indices) {
            if (i > 0) out.append('\n')
            val block = doc.block(i)
            number = if (block == Block.NUMBER) number + 1 else 0
            if (block == Block.BULLET) out.append(" * ") else if (block == Block.NUMBER) out.append(number).append(". ")
            out.append(doc.text, starts[i], paragraphEnd(doc.text, starts[i]))
        }
        return out.toString()
    }
    fun sameText(a: String, b: String): Boolean = squash(a) == squash(b)
    private fun squash(s: String) = s.replace("\r\n", "\n").lines().joinToString("\n") { SPACES.replace(it, " ").trim() }.trim()
    fun textPart(html: String): String = MailText.htmlToPlain(html, linkUrls = true)
    private fun emptyText(doc: RichDoc, starts: IntArray, i: Int) =
        doc.block(i) == Block.TEXT && doc.text.substring(starts[i], paragraphEnd(doc.text, starts[i])).isBlank()
    fun trimEnd(doc: RichDoc): RichDoc {
        val starts = paragraphStarts(doc.text); var last = starts.size - 1
        while (last > 0 && emptyText(doc, starts, last)) last--
        return if (last == starts.size - 1) doc else cut(doc, 0, paragraphEnd(doc.text, starts[last]), 0, last + 1)
    }
    fun trim(doc: RichDoc): RichDoc {
        val end = trimEnd(doc); val starts = paragraphStarts(end.text)
        var first = 0
        while (first < starts.size - 1 && emptyText(end, starts, first)) first++
        return if (first == 0) end else cut(end, starts[first], end.text.length, first, starts.size)
    }
    private fun cut(doc: RichDoc, from: Int, to: Int, firstParagraph: Int, paragraphs: Int) = RichDoc(doc.text.substring(from, to),
        doc.marks.mapNotNull { m -> clip(m.start, m.end, from, to)?.let { (s, e) -> MarkRange(s, e, m.mark) } },
        doc.links.mapNotNull { l -> clip(l.start, l.end, from, to)?.let { (s, e) -> LinkRange(s, e, l.url) } },
        (firstParagraph until paragraphs).map { doc.block(it) })
    private fun clip(start: Int, end: Int, from: Int, to: Int): Pair<Int, Int>? =
        (maxOf(start, from) to minOf(end, to)).takeIf { (s, e) -> s < e }?.let { (s, e) -> (s - from) to (e - from) }
    fun toHtml(doc: RichDoc): String {
        val starts = paragraphStarts(doc.text); val out = StringBuilder(doc.text.length * 2 + 32)
        var list: Block? = null
        fun closeList() { if (list != null) out.append(if (list == Block.NUMBER) "</ol>" else "</ul>") }
        for (i in starts.indices) {
            val block = doc.block(i)
            val inner = inline(doc, starts[i], paragraphEnd(doc.text, starts[i])).ifEmpty { "<br>" }
            val listKind = block.takeIf { it == Block.BULLET || it == Block.NUMBER }
            if (list != listKind) {
                closeList(); if (listKind != null) out.append(if (listKind == Block.NUMBER) "<ol>" else "<ul>")
                list = listKind
            }
            when (block) {
                Block.BULLET, Block.NUMBER -> out.append("<li>").append(inner).append("</li>")
                Block.HEADING -> out.append(HEADING_OPEN).append(inner).append("</h2>")
                Block.TEXT -> out.append("<div>").append(inner).append("</div>")
            }
        }
        closeList(); return out.toString()
    }
    private data class Tag(val mark: Mark?, val url: String?)
    private fun open(t: Tag) = if (t.mark != null) "<${TAGS[t.mark]}>" else "<a href=\"${MailText.esc(t.url.orEmpty())}\">"
    private fun close(t: Tag) = if (t.mark != null) "</${TAGS[t.mark]}>" else "</a>"
    private fun inline(doc: RichDoc, start: Int, end: Int): String {
        if (start >= end) return ""
        val cuts = sortedSetOf(start, end)
        for ((s, e) in doc.marks.map { it.start to it.end } + doc.links.map { it.start to it.end }) {
            if (e > start && s < end) { cuts += s.coerceIn(start, end); cuts += e.coerceIn(start, end) }
        }
        val out = StringBuilder(); val stack = ArrayList<Tag>()
        val points = cuts.toIntArray()
        for (k in 0 until points.size - 1) {
            val a = points[k]; val b = points[k + 1]
            if (a >= b) continue
            val want = ArrayList<Tag>()
            doc.links.firstOrNull { it.start <= a && it.end >= b }?.let { want += Tag(null, it.url) }
            for (mark in Mark.entries) if (doc.marks.any { it.mark == mark && it.start <= a && it.end >= b }) want += Tag(mark, null)
            var same = 0
            while (same < stack.size && same < want.size && stack[same] == want[same]) same++
            while (stack.size > same) out.append(close(stack.removeAt(stack.size - 1)))
            for (j in same until want.size) { out.append(open(want[j])); stack += want[j] }
            escapeText(doc.text, a, b, start, end, out)
        }
        while (stack.isNotEmpty()) out.append(close(stack.removeAt(stack.size - 1)))
        return out.toString()
    }
    // Spaces HTML would collapse stay as no-break spaces, as a browser's editor keeps them: at the start and end of a line and after a space.
    private fun escapeText(text: String, from: Int, to: Int, lineStart: Int, lineEnd: Int, out: StringBuilder) {
        for (i in from until to) when (val ch = text[i]) {
            '&', '<', '>', '"', '\'' -> out.append(MailText.esc(ch.toString()))
            ZWSP -> {}
            ' ', '\t' -> out.append(if (i == lineStart || i == lineEnd - 1 || text[i - 1] == ' ' || text[i - 1] == '\t') "&nbsp;" else " ")
            else -> out.append(ch)
        }
    }
    fun parse(html: String): RichDoc =
        if (html.isBlank()) RichDoc("") else Reader().also { NodeTraversor.filter(it, Jsoup.parseBodyFragment(html).body()) }.result()
    private class Style(val marks: Set<Mark>, val link: String?)
    private class Frame(val style: Boolean = false, val block: Boolean = false, val list: Boolean = false, val quote: Boolean = false,
        val pre: Boolean = false, val after: Int = 0)
    private class Run(val start: Int, val end: Int, val style: Style)
    private class Reader : NodeFilter {
        private val sb = StringBuilder(); private val runs = ArrayList<Run>()
        private val blocks = ArrayList<Block>(); private val blockKinds = ArrayList<Block>()
        private val styles = arrayListOf(Style(emptySet(), null)); private val lists = ArrayList<String>()
        private val frames = ArrayList<Frame>()
        private var quoteDepth = 0; private var preDepth = 0
        private var open = false; private var pending = 0 // else the next content starts a paragraph after [pending] line breaks
        private var space: Style? = null // a collapsed space waiting for the next word on the line, in the style before it
        private val style get() = styles.last()
        override fun head(node: Node, depth: Int): NodeFilter.FilterResult {
            if (node is TextNode) { if (preDepth > 0) preText(node.wholeText) else text(node.wholeText) }
            if (node !is Element) return NodeFilter.FilterResult.CONTINUE
            val tag = node.normalName()
            if (tag in DROP) return NodeFilter.FilterResult.SKIP_ENTIRELY
            if (tag == "br") { lineBreak(); frames += Frame(); return NodeFilter.FilterResult.CONTINUE }
            if (tag == "hr") { boundary(2); frames += Frame(after = 2); return NodeFilter.FilterResult.CONTINUE }
            val tight = tag == "p" && (node.attr("style").replace(" ", "").contains("margin:0") || node.hasClass("MsoNormal"))
            val after = if (tag == "p") (if (tight) 1 else 2) else if (tag in BLOCKS) 1 else 0
            if (after > 0) boundary(after)
            val list = tag == "ul" || tag == "ol"; if (list) lists += tag
            val kind = if (tag == "li") (if (lists.lastOrNull() == "ol") Block.NUMBER else Block.BULLET) else Block.HEADING.takeIf { tag in HEADINGS }
            kind?.let { blockKinds += it }
            if (tag == "blockquote") quoteDepth++; if (tag == "pre") preDepth++
            val next = styled(node, tag); if (next != null) styles += next
            frames += Frame(style = next != null, block = kind != null, list = list, quote = tag == "blockquote", pre = tag == "pre", after = after)
            return NodeFilter.FilterResult.CONTINUE
        }
        override fun tail(node: Node, depth: Int): NodeFilter.FilterResult {
            if (node !is Element) return NodeFilter.FilterResult.CONTINUE
            val frame = frames.removeAt(frames.size - 1)
            if (frame.style) styles.removeAt(styles.size - 1); if (frame.block) blockKinds.removeAt(blockKinds.size - 1)
            if (frame.list) lists.removeAt(lists.size - 1); if (frame.quote) quoteDepth--
            if (frame.pre) preDepth--; if (frame.after > 0) boundary(frame.after)
            return NodeFilter.FilterResult.CONTINUE
        }
        private fun styled(el: Element, tag: String): Style? {
            var marks = style.marks; var link = style.link
            when (tag) {
                "b", "strong" -> marks += Mark.BOLD
                "i", "em", "cite", "var", "dfn" -> marks += Mark.ITALIC
                "u", "ins" -> marks += Mark.UNDERLINE
                "s", "strike", "del" -> marks += Mark.STRIKE
                "a" -> el.attr("href").trim().takeIf { it.isNotEmpty() && SAFE_HREF.containsMatchIn(it) && it.length <= 4000 }?.let { link = it }
            }
            val css = el.attr("style"); if (css.isNotBlank()) marks = applyCss(marks, css)
            return if (marks == style.marks && link == style.link) null else Style(marks, link)
        }
        private fun applyCss(start: Set<Mark>, css: String): Set<Mark> {
            var marks = start
            for (decl in css.split(';')) {
                val name = decl.substringBefore(':', "").trim().lowercase()
                val value = decl.substringAfter(':', "").trim().lowercase().removeSuffix("!important").trim()
                if (name.isEmpty() || value.isEmpty()) continue
                val n = value.toIntOrNull()
                when (name) {
                    "font-weight" -> if (value == "bold" || value == "bolder" || (n != null && n >= 600)) marks += Mark.BOLD
                        else if (value == "normal" || value == "lighter" || n != null) marks -= Mark.BOLD
                    "font-style" -> if (value.startsWith("italic") || value.startsWith("oblique")) marks += Mark.ITALIC
                        else if (value == "normal") marks -= Mark.ITALIC
                    "text-decoration", "text-decoration-line" -> {
                        if (value.contains("underline")) marks += Mark.UNDERLINE
                        if (value.contains("line-through")) marks += Mark.STRIKE
                        if (value == "none") marks = marks - Mark.UNDERLINE - Mark.STRIKE
                    }
                }
            }
            return marks
        }
        private fun boundary(n: Int) {
            open = false; space = null
            pending = maxOf(pending, n)
        }
        private fun startParagraph() {
            if (open) return
            if (blocks.isNotEmpty()) {
                if (pending >= 2 && !(sb.isEmpty() || sb.last() == '\n')) { sb.append('\n'); blocks += Block.TEXT }
                sb.append('\n')
            }
            blocks += blockKinds.lastOrNull() ?: Block.TEXT
            open = true; pending = 0
            space = null
            // At most three marks, however deep the quotes nest: thousands of nested quotes would otherwise multiply the text.
            if (quoteDepth > 0) append("> ".repeat(minOf(quoteDepth, MAX_QUOTE_MARKS)), Style(emptySet(), null))
        }
        private fun lineBreak() {
            startParagraph()
            open = false; pending = 1
            space = null
        }
        private fun append(text: String, s: Style) {
            if (text.isEmpty()) return
            val start = sb.length; sb.append(text)
            if (s.marks.isNotEmpty() || s.link != null) runs += Run(start, sb.length, s)
        }
        private fun text(raw: String) {
            if (raw.isEmpty()) return
            val collapsed = WHITESPACE.replace(raw, " ").replace("\u200B", "").replace('\u00A0', ' ')
            if (collapsed.isEmpty()) return
            val leading = WHITESPACE.matchesAt(raw, 0)
            val trailing = raw.last().let { it == ' ' || it == '\t' || it == '\n' || it == '\r' || it == '\u000C' }
            val words = collapsed.let { if (leading) it.drop(1) else it }.let { if (trailing && it.endsWith(' ')) it.dropLast(1) else it }
            if (words.isEmpty()) { if (open && space == null) space = style; return }
            if (leading && open && space == null) space = style
            startParagraph()
            space?.let { append(" ", it) }; space = null
            append(words, style); if (trailing) space = style
        }
        private fun preText(raw: String) {
            raw.replace("\r\n", "\n").replace('\r', '\n').replace("\u200B", "").replace('\u00A0', ' ').split('\n').forEachIndexed { i, line ->
                if (i > 0) lineBreak()
                if (line.isNotEmpty()) { startParagraph(); append(line, style) }
            }
        }
        private fun <T> merged(key: (Style) -> Any?, make: (Int, Int, Any) -> T): List<T> {
            val out = ArrayList<T>()
            var start = -1; var end = -1
            var current: Any? = null
            for (r in runs) {
                val k = key(r.style) ?: continue
                if (r.start == end && k == current) end = r.end else {
                    if (start >= 0) out += make(start, end, current!!)
                    start = r.start; end = r.end
                    current = k
                }
            }
            if (start >= 0) out += make(start, end, current!!)
            return out
        }
        fun result(): RichDoc {
            if (blocks.isEmpty()) return RichDoc("")
            val marks = Mark.entries.flatMap { mark -> merged({ s -> mark.takeIf { it in s.marks } }) { a, b, _ -> MarkRange(a, b, mark) } }
            val links = merged({ it.link }) { a, b, url -> LinkRange(a, b, url as String) }
            return RichDoc(sb.toString(), marks.sortedWith(compareBy({ it.start }, { it.mark })), links, blocks.toList())
        }
        private companion object {
            val WHITESPACE = Regex("[ \\t\\n\\r\\u000C]+"); const val MAX_QUOTE_MARKS = 3
        }
    }
}
