package nl.bvdm.rukoo.mail.model

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import nl.bvdm.rukoo.categories.MailSignals
import nl.bvdm.rukoo.core.Change
import nl.bvdm.rukoo.core.UriComponent

@Serializable enum class AccountType { @SerialName("imap") IMAP, @SerialName("demo") DEMO }
@Serializable enum class AuthKind { @SerialName("password") PASSWORD, @SerialName("oauth2") OAUTH2, @SerialName("none") NONE }
/** [secure] is implicit TLS (993/465); false means STARTTLS. */
@Serializable
data class ServerConfig(val host: String, val port: Int, val secure: Boolean = true, val user: String = "", val allowInvalidCert: Boolean = false)
@Serializable data class Alias(val address: String, val name: String = "")
data class Identity(val address: String, val name: String, val primary: Boolean)
/** accounts.json without the secret (SecretBox). Null [signature] means the general one; aliases are fetched while [aliasesFetchedAt] is null. */
@Serializable data class Account(val id: String, val type: AccountType, val provider: String, val auth: AuthKind, val email: String, val name: String,
    val label: String = email, val color: String = COLORS[0], val signature: String? = null, val signatureHtml: String? = null,
    val imap: ServerConfig? = null, val smtp: ServerConfig? = null, val scopes: List<String> = emptyList(), val aliases: List<Alias> = emptyList(),
    val defaultFrom: String? = null, val aliasesFetchedAt: Long? = null, val createdAt: Long = 0) {
    companion object {
        val COLORS = listOf("#2fd6c0", "#4a7dff", "#ff8a3d", "#c56cf0", "#f5c542", "#ff5d73", "#5ec2ff") // engine.js:18
        const val DEMO_EMAIL = "demo@example.com"
    }
}
@Serializable enum class FolderRole(val wire: String?) {
    @SerialName("inbox") INBOX("inbox"), @SerialName("sent") SENT("sent"), @SerialName("drafts") DRAFTS("drafts"),
    @SerialName("trash") TRASH("trash"), @SerialName("junk") JUNK("junk"), @SerialName("archive") ARCHIVE("archive"),
    @SerialName("all") ALL("all"), @SerialName("flagged") FLAGGED("flagged"), @SerialName("important") IMPORTANT("important"),
    @SerialName("none") NONE(null);
    companion object { fun fromWire(value: String?): FolderRole = entries.firstOrNull { it.wire != null && it.wire == value } ?: NONE }
}
@Serializable data class Folder(val accountId: String, val path: String, val name: String, val role: FolderRole = FolderRole.NONE,
    val delimiter: String? = "/", val specialUse: String? = null, val unread: Int = 0, val total: Int = 0)
/** Desktop's folderRole (mailutil.js:18-51): which special use a folder has. */
object FolderRoles {
    private val SPECIAL_USE = FolderRole.entries.filter { it.wire != null }.associateBy { "\\${it.wire}" } // \inbox ... \important
    // Fallback for servers without SPECIAL-USE: common names in English and Dutch.
    private infix fun String.means(role: FolderRole) = Regex(this, RegexOption.IGNORE_CASE) to role
    private val NAME_ROLES = listOf("^(inbox|postvak in)$" means FolderRole.INBOX,
        "^(sent|sent items|sent mail|sent messages|verzonden|verzonden items)$" means FolderRole.SENT, "^(drafts|draft|concepten)$" means FolderRole.DRAFTS,
        "^(trash|deleted|deleted items|deleted messages|bin|prullenbak|verwijderde items)$" means FolderRole.TRASH,
        "^(junk|spam|junk e-mail|junk email|bulk mail|ongewenste e-mail)$" means FolderRole.JUNK, "^(archive|archives|archief)$" means FolderRole.ARCHIVE)
    // IMAP attributes are case-insensitive (RFC 3501); Jakarta Mail hands over what the server sent.
    private fun special(value: String?): FolderRole? = value?.let { SPECIAL_USE[it.trim().lowercase()] }
    fun roleFor(path: String, name: String?, specialUse: String?, flags: Collection<String> = emptyList()): FolderRole {
        if (path.uppercase() == "INBOX") return FolderRole.INBOX
        special(specialUse)?.let { return it }
        for (flag in flags) special(flag)?.let { return it }
        val leaf = (name?.takeIf { it.isNotEmpty() } ?: path).trim()
        return NAME_ROLES.firstOrNull { (re, _) -> re.matches(leaf) }?.second ?: FolderRole.NONE
    }
}
@Serializable
data class MailPrefs(val vips: List<String> = emptyList(), val spam: List<String> = emptyList(), val signature: String = "", val signatureHtml: String = "")
data class Signature(val text: String, val html: String)
data class ProviderPreset(val id: String, val label: String?, val imap: ServerConfig, val smtp: ServerConfig, val manual: Boolean = false)
/** The presets in setup's tile order (setup.js:5), and desktop's server defaults for a typed address (providers.js). */
object MailProviders {
    val all: List<ProviderPreset> = listOf(
        ProviderPreset("google", "Google", ServerConfig("imap.gmail.com", 993, true), ServerConfig("smtp.gmail.com", 465, true)),
        ProviderPreset("yahoo", "Yahoo", ServerConfig("imap.mail.yahoo.com", 993, true), ServerConfig("smtp.mail.yahoo.com", 465, true)),
        ProviderPreset("outlook", "Outlook", ServerConfig("outlook.office365.com", 993, true), ServerConfig("smtp-mail.outlook.com", 587, false)),
        ProviderPreset("exchange", "Exchange", ServerConfig("", 993, true), ServerConfig("", 587, false), manual = true),
        ProviderPreset("office365", "Office365", ServerConfig("outlook.office365.com", 993, true), ServerConfig("smtp.office365.com", 587, false)),
        ProviderPreset("other", null, ServerConfig("", 993, true), ServerConfig("", 465, true)))
    val domainHints: Map<String, String> = mapOf("gmail.com" to "google", "googlemail.com" to "google", "yahoo.com" to "yahoo",
        "ymail.com" to "yahoo", "outlook.com" to "outlook", "hotmail.com" to "outlook", "live.com" to "outlook", "live.nl" to "outlook",
        "hotmail.nl" to "outlook", "msn.com" to "outlook")
    fun preset(id: String): ProviderPreset = all.firstOrNull { it.id == id } ?: all.last()
    fun serverDefaults(providerId: String, email: String): Pair<ServerConfig, ServerConfig> {
        val domain = email.substringAfterLast('@', "").trim().lowercase()
        var preset = preset(providerId)
        if (preset.id == "other") domainHints[domain]?.let { preset = preset(it) }
        val user = email.trim()
        fun fill(c: ServerConfig, prefix: String) = c.copy(host = c.host.ifEmpty { if (domain.isEmpty()) "" else "$prefix.$domain" }, user = user)
        return fill(preset.imap, "imap") to fill(preset.smtp, "smtp")
    }
}
data class SyncStatus(val running: Set<String> = emptySet(), val errors: Map<String, String> = emptyMap(),
    val lastSync: Map<String, Long> = emptyMap()) { val syncing: Boolean get() = running.isNotEmpty() }
/** Desktop's counts(scope) (engine.js:1159-1193): [views] is unread for INBOX/UNREAD/VIP/JUNK/ARCHIVE, the total for STARRED/DRAFTS/SENT/TRASH. */
data class MailCounts(val accounts: Map<String, Int> = emptyMap(), val all: Int = 0, val views: Map<ViewKind, Int> = emptyMap(),
    val folders: Map<String, Int> = emptyMap(), val olderUnread: Int = 0, val inboxLimit: Int = 0)
data class Moved(val oldId: String, val newId: String?, val undoable: Boolean)
data class Failed(val id: String, val error: String)
data class MoveResult(val moved: List<Moved> = emptyList(), val failed: List<Failed> = emptyList(),
    val folder: String? = null) { val undoIds: List<String> get() = moved.filter { it.undoable }.map { it.oldId } }
data class UndoResult(val restored: List<String> = emptyList(), val failed: List<Failed> = emptyList())
/** Desktop's remove: `trash` | `confirm` | `deleted`; NEEDS_CONFIRM: deleting is permanent, so ask first and call again with force. */
enum class DeleteOutcome { TRASHED, NEEDS_CONFIRM, DELETED }
data class DeleteResult(val outcome: DeleteOutcome, val move: MoveResult = MoveResult())
sealed interface UnsubscribeResult {
    data object Done : UnsubscribeResult; data class OpenPage(val url: String) : UnsubscribeResult
    data class SendEmail(val to: String, val subject: String, val body: String) : UnsubscribeResult; data object Unavailable : UnsubscribeResult
}
sealed interface MailEvent {
    data class NewMail(val messages: List<MessageSummary>) : MailEvent; data class AccountRemoved(val accountId: String) : MailEvent
}
// The toString overrides below keep secrets out of logs.
data class ImapAccountInput(val email: String, val name: String, val password: String, val imap: ServerConfig, val smtp: ServerConfig,
    val provider: String = "other") { override fun toString() = "ImapAccountInput(email=$email, provider=$provider)" }
data class GoogleTokens(val email: String, val name: String, val refreshToken: String, val accessToken: String?, val expiresAt: Long?,
    val scopes: List<String>) { override fun toString() = "GoogleTokens(email=$email, scopes=$scopes)" }
@Serializable data class GoogleClient(@SerialName("client_id") val clientId: String,
    @SerialName("client_secret") val clientSecret: String = "") { override fun toString() = "GoogleClient(clientId=$clientId)" }
@Serializable data class ImportedAccount(val id: String, val type: AccountType = AccountType.IMAP, val provider: String = "other",
    val auth: AuthKind = AuthKind.PASSWORD, val email: String, val name: String = "", val label: String = "", val color: String = "",
    val signature: String? = null, val signatureHtml: String? = null, val imap: ServerConfig? = null, val smtp: ServerConfig? = null,
    val aliases: List<Alias> = emptyList(), val defaultFrom: String? = null, val scopes: List<String> = emptyList(), val createdAt: Long = 0,
    val password: String? = null, val refreshToken: String? = null, val secretError: String? = null) {
    override fun toString() = "ImportedAccount(id=$id, email=$email, auth=$auth)"
}
data class AccountPatch(val name: String? = null, val label: String? = null, val color: String? = null,
    val signature: Change<String?>? = null, val signatureHtml: Change<String?>? = null, val defaultFrom: Change<String?>? = null,
    val aliases: List<Alias>? = null, val password: String? = null) { override fun toString() = "AccountPatch(name=$name, label=$label, color=$color)" }
@Serializable data class Address(val name: String = "", val address: String = "") {
    fun display(): String = name.trim().let { n -> if (n.isNotEmpty() && !n.equals(address, ignoreCase = true)) "$n <$address>" else address }
}
/** Desktop's cached message: the first eleven fields never change on the server (STORED); [references] are fetched on their own (ImapSession). */
@Serializable data class CachedMessage(val uid: Long, val messageId: String? = null, val inReplyTo: String? = null, val subject: String = "",
    val from: Address = Address(), val to: List<Address> = emptyList(), val cc: List<Address> = emptyList(),
    val replyTo: List<Address> = emptyList(), val date: Long = 0, val preview: String = "", val unread: Boolean = false,
    val starred: Boolean = false, val answered: Boolean = false, val hasAttachments: Boolean = false, val size: Long = 0,
    val signals: MailSignals? = null, val gmailTab: String? = null, val references: List<String>? = null)
/** A list row: desktop's publicMessage (engine.js:745-769) plus the threading headers the cache has. */
@Serializable data class MessageSummary(val id: String, val accountId: String, val accountColor: String = "", val folder: String,
    val role: FolderRole = FolderRole.NONE, val uid: Long, val messageId: String? = null, val inReplyTo: String? = null,
    val subject: String = "", val from: Address = Address(), val to: List<Address> = emptyList(),
    val cc: List<Address> = emptyList(), val replyTo: List<Address> = emptyList(), val date: Long = 0,
    val preview: String = "", val unread: Boolean = false, val starred: Boolean = false, val answered: Boolean = false,
    val hasAttachments: Boolean = false, val vip: Boolean = false, val signals: MailSignals? = null, val gmailTab: String? = null,
    val references: List<String> = emptyList())
@Serializable data class AttachmentInfo(val index: Int, val filename: String, val contentType: String = "application/octet-stream", val size: Long = 0,
    val related: Boolean = false, val contentId: String? = null)
@Serializable data class Unsubscribe(val url: String? = null, val mail: String? = null, val oneClick: Boolean = false)
@Serializable data class FullMessage(val summary: MessageSummary, val from: Address = summary.from,
    val to: List<Address> = summary.to, val cc: List<Address> = summary.cc, val bcc: List<Address> = emptyList(),
    val replyTo: List<Address> = summary.replyTo, val subject: String = summary.subject, val date: Long = summary.date,
    val messageId: String? = summary.messageId, val inReplyTo: String? = summary.inReplyTo,
    val references: List<String> = emptyList(), val html: String = "", val isHtml: Boolean = false,
    val text: String = "", val unsubscribe: Unsubscribe? = null, val attachments: List<AttachmentInfo> = emptyList()) {
    val id: String get() = summary.id; val accountId: String get() = summary.accountId
    val folder: String get() = summary.folder
}
/** Desktop tools.js pinOf: a rebuilt mailbox reuses uids under a new UIDVALIDITY, so approved actions check [matches] (samePin) first. */
@Serializable data class MessagePin(val messageId: String? = null, val uidValidity: String? = null) {
    fun matches(now: MessagePin): Boolean {
        if (uidValidity != null && now.uidValidity != null && uidValidity != now.uidValidity) return false
        return messageId == null || MessageIds.headerKey(now.messageId) == MessageIds.headerKey(messageId)
    }
}
class AttachmentContent(val filename: String, val contentType: String, val charset: String?, val bytes: ByteArray)
data class MessageKey(val accountId: String, val folder: String, val uid: Long)
/** Desktop's ids (engine.js:105-112): `[accountId, folder, uid].map(encodeURIComponent).join(':')`, never with a Message-ID's `@`. */
object MessageIds {
    const val SAVED_PREFIX = "saved:" // Desktop's copies saved on the device; the phone keeps the prefix reserved.
    fun encode(accountId: String, folder: String, uid: Long): String =
        listOf(accountId, folder, uid.toString()).joinToString(":") { UriComponent.encode(it) }
    fun encode(key: MessageKey): String = encode(key.accountId, key.folder, key.uid)
    fun decode(id: String): MessageKey? {
        if (id.startsWith(SAVED_PREFIX)) return null
        val parts = id.split(':')
        if (parts.size != 3) return null
        val accountId = UriComponent.decode(parts[0]) ?: return null
        val folder = UriComponent.decode(parts[1]) ?: return null
        val uid = UriComponent.decode(parts[2])?.toLongOrNull() ?: return null
        if (accountId.isEmpty() || folder.isEmpty() || uid < 0) return null
        return MessageKey(accountId, folder, uid)
    }
    /** The first segment, decoded, like desktop's fallback in messageRef (hub.js:831). */
    fun accountOf(id: String): String? =
        if (id.startsWith(SAVED_PREFIX)) null else UriComponent.decode(id.substringBefore(':', ""))?.takeIf { it.isNotEmpty() }
    fun isSaved(id: String): Boolean = id.startsWith(SAVED_PREFIX)
    fun headerKey(messageId: String?): String = (messageId ?: "").trim().replace("<", "").replace(">", "").lowercase()
    const val REFERENCES_KEPT = 50
    private const val ID_CHARS = 998 // A header line holds no more (RFC 5322).
    /** The last [REFERENCES_KEPT] Message-IDs a References header value names (desktop mailutil.js referenceIds). */
    fun referenceIds(value: String?): List<String> = ReferenceTail().apply { add(value.orEmpty()) }.ids()
    /** [referenceIds] for a value read in parts (ImapSession), keeping only the newest ids, so a huge header never sits in memory whole. */
    class ReferenceTail {
        // Ids in angle brackets, desktop's <[^<>]*>: an id starts at the last `<` before its `>`; else the words between spaces and commas.
        private val bracketed = ArrayDeque<String>(); private var sawBracketed = false
        private var open: StringBuilder? = null; private var openTooLong = false
        private val words = ArrayDeque<String>(); private val word = StringBuilder()
        private var wordTooLong = false
        fun add(text: String) {
            for (c in text) {
                bracket(c)
                if (c == ' ' || c == ',' || c == '\t' || c == '\r' || c == '\n' || c == '\u000B' || c == '\u000C') endWord()
                else if (!wordTooLong) { if (word.length < ID_CHARS) word.append(c) else { wordTooLong = true; word.setLength(0) } }
            }
        }
        private fun bracket(c: Char) {
            val o = open
            when {
                c == '<' -> { open = StringBuilder("<"); openTooLong = false }
                o == null -> Unit
                c == '>' -> {
                    sawBracketed = true
                    if (!openTooLong && o.length < ID_CHARS) keep(bracketed, o.append('>').toString())
                    open = null
                }
                openTooLong -> Unit
                o.length >= ID_CHARS -> { openTooLong = true; o.setLength(0) }
                else -> o.append(c)
            }
        }
        private fun endWord() {
            if (!wordTooLong && word.isNotEmpty()) keep(words, word.toString())
            word.setLength(0); wordTooLong = false
        }
        private fun keep(list: ArrayDeque<String>, id: String) { list.addLast(id); if (list.size > REFERENCES_KEPT) list.removeFirst() }
        fun ids(): List<String> = if (sawBracketed) bracketed.toList()
            else (if (!wordTooLong && word.isNotEmpty()) words + word.toString() else words.toList()).takeLast(REFERENCES_KEPT)
    }
}
/** The serial names are the agent tools' `mode` values; DRAFT is a saved draft opened again. */
@Serializable enum class ReplyKind {
    @SerialName("new") NEW, @SerialName("reply") REPLY, @SerialName("reply_all") REPLY_ALL, @SerialName("forward") FORWARD, @SerialName("draft") DRAFT,
}
@Serializable
data class OutgoingAttachment(val filename: String, val contentType: String = "application/octet-stream", val path: String, val size: Long = 0,
    val sourceMessageId: String? = null, val sourceIndex: Int? = null)
/** [quote] is the quoted original as HTML (desktop's `data-rukoo-quote`, mail.compose.Quote), after text and signature. */
@Serializable data class OutgoingMessage(val accountId: String, val from: Address, val to: List<Address> = emptyList(),
    val cc: List<Address> = emptyList(), val bcc: List<Address> = emptyList(), val subject: String = "",
    val text: String = "", val inReplyTo: String? = null, val references: List<String> = emptyList(),
    val attachments: List<OutgoingAttachment> = emptyList(), val replyKind: ReplyKind = ReplyKind.NEW, val sourceMessageId: String? = null,
    val quote: String = "", val signature: Boolean = true, val draftId: String? = null, val html: String? = null)
@Serializable enum class ViewKind {
    @SerialName("inbox") INBOX, @SerialName("unread") UNREAD, @SerialName("vip") VIP, @SerialName("starred") STARRED,
    @SerialName("drafts") DRAFTS, @SerialName("sent") SENT, @SerialName("archive") ARCHIVE, @SerialName("junk") JUNK,
    @SerialName("trash") TRASH, @SerialName("folder") FOLDER, @SerialName("everything") EVERYTHING,
}
@Serializable data class MailView(val kind: ViewKind = ViewKind.INBOX, val accountId: String? = null, val folder: String? = null) {
    companion object { val AllInboxes = MailView(); fun folder(accountId: String, path: String) = MailView(ViewKind.FOLDER, accountId, path) }
}
@Serializable enum class SortOrder(val wire: String) {
    @SerialName("date-desc") DATE_DESC("date-desc"), @SerialName("date-asc") DATE_ASC("date-asc"),
    @SerialName("unread") UNREAD("unread"), @SerialName("sender") SENDER("sender"),
}
/** Applied on top of a view (app.js:53-58). */
enum class QuickFilter { ALL, UNREAD, STARRED, ATTACHMENTS }
