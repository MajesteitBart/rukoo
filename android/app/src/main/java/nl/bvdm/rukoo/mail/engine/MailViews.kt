package nl.bvdm.rukoo.mail.engine

import java.text.Collator
import java.util.Locale
import kotlinx.serialization.Serializable
import nl.bvdm.rukoo.mail.model.*
import nl.bvdm.rukoo.mail.session.FolderRecord
import nl.bvdm.rukoo.mail.session.FolderSync

@Serializable data class CachedBox(val uidValidity: String, val exists: Int = 0, val syncedAt: Long = 0, val messages: List<CachedMessage> = emptyList(),
    val olderUnseen: Int? = null)
@Serializable data class MoveNote(val id: String, val folder: String, val past: List<String> = emptyList())
@Serializable data class AccountCache(val folders: List<FolderRecord> = emptyList(), val boxes: Map<String, CachedBox> = emptyMap(),
    val lastSync: Long? = null, val error: String? = null, val moves: List<MoveNote> = emptyList()) {
    fun folder(path: String): FolderRecord? = folders.firstOrNull { it.path == path }
    fun folderByRole(role: FolderRole): FolderRecord? = folders.firstOrNull { it.role == role }
    fun archiveFolder(): FolderRecord? = folderByRole(FolderRole.ARCHIVE) ?: folderByRole(FolderRole.ALL)
}
data class MailSnapshot(val accounts: List<Account> = emptyList(), val caches: Map<String, AccountCache> = emptyMap(), val prefs: MailPrefs = MailPrefs())
object Limits {
    const val INBOX = 300; const val DEFAULT = 100
    const val PREFETCH_COUNT = 30; const val PREFETCH_MAX_BYTES = 1024 * 1024L
    const val UNDO_MS = 10 * 60 * 1000L; const val MOVES_KEPT = 500
    const val MOVE_PAST = 5; const val OPEN_FOLDER_FRESH_MS = 60_000L
    const val CACHE_SAVE_DELAY_MS = 250L
    val SYNC_ROLES = setOf(FolderRole.INBOX, FolderRole.SENT, FolderRole.DRAFTS, FolderRole.TRASH, FolderRole.JUNK, FolderRole.ARCHIVE)
    val SYSTEM_ROLES = setOf(FolderRole.INBOX, FolderRole.SENT, FolderRole.DRAFTS, FolderRole.TRASH, FolderRole.JUNK)
}
data class PendingPatch(val unread: Boolean? = null, val starred: Boolean? = null, val answered: Boolean? = null, val removed: Boolean = false) {
    fun merge(other: PendingPatch) = PendingPatch(other.unread ?: unread, other.starred ?: starred, other.answered ?: answered, removed || other.removed)
    fun applyTo(m: CachedMessage) = m.copy(unread = unread ?: m.unread, starred = starred ?: m.starred, answered = answered ?: m.answered)
}
object CacheOps {
    fun pendingKey(accountId: String, folder: String, uid: Long) = "$accountId\n$folder\n$uid"
    /** Re-applies local changes still on their way, so a sync that read the server just before can't undo them (engine.js applyPending). */
    fun applyPending(accountId: String, folder: String, messages: List<CachedMessage>, pending: Map<String, PendingPatch>): List<CachedMessage> =
        if (pending.isEmpty()) messages else messages.mapNotNull { m ->
            val p = pending[pendingKey(accountId, folder, m.uid)] ?: return@mapNotNull m; if (p.removed) null else p.applyTo(m)
        }
    fun freshMail(prev: CachedBox?, res: FolderSync, isInbox: Boolean, isSpam: (CachedMessage) -> Boolean): List<CachedMessage> {
        if (!isInbox || prev == null) return emptyList()
        val maxKnown = if (prev.uidValidity == res.uidValidity) prev.messages.maxOfOrNull { it.uid } ?: 0L else Long.MAX_VALUE
        return res.messages.filter { it.uid > maxKnown && it.unread && !isSpam(it) }
    }
    fun noteMove(cache: AccountCache, messageId: String?, folder: String, source: String? = null): AccountCache {
        val key = MessageIds.headerKey(messageId).ifEmpty { return cache }
        val prev = cache.moves.lastOrNull { it.id == key && (source == null || it.folder == source) }
        val past = ((prev?.past ?: emptyList()) + listOfNotNull(source)).filter { it != folder }.takeLast(Limits.MOVE_PAST)
        val rest = cache.moves.filter { !(it.id == key && (source == null || it === prev)) }
        return cache.copy(moves = (rest + MoveNote(key, folder, past)).takeLast(Limits.MOVES_KEPT))
    }
    fun lastMove(cache: AccountCache, messageId: String, from: String?): MoveNote? {
        val key = MessageIds.headerKey(messageId).ifEmpty { return null }
        return cache.moves.lastOrNull { it.id == key && (from == null || from in it.past) }?.takeIf { cache.folder(it.folder) != null }
    }
    fun uidByMessageId(cache: AccountCache, folder: String, messageId: String?): Long? {
        val want = MessageIds.headerKey(messageId).ifEmpty { return null }
        return cache.boxes[folder]?.messages?.firstOrNull { it.messageId != null && MessageIds.headerKey(it.messageId) == want }?.uid
    }
    private fun withBox(cache: AccountCache, folder: String, change: (CachedBox) -> CachedBox?): AccountCache {
        val box = cache.boxes[folder] ?: return cache; return change(box)?.let { cache.copy(boxes = cache.boxes + (folder to it)) } ?: cache
    }
    fun removeMessage(cache: AccountCache, folder: String, uid: Long) = withBox(cache, folder) { b -> b.copy(messages = b.messages.filter { it.uid != uid }) }
    fun addMessage(cache: AccountCache, folder: String, m: CachedMessage) =
        withBox(cache, folder) { b -> if (b.messages.any { it.uid == m.uid }) null else b.copy(messages = b.messages + m) }
    fun updateMessage(cache: AccountCache, folder: String, uid: Long, change: (CachedMessage) -> CachedMessage) = withBox(cache, folder) { b ->
        if (b.messages.none { it.uid == uid }) null else b.copy(messages = b.messages.map { if (it.uid == uid) change(it) else it })
    }
}
/** Lists, counts, search and contacts computed from the cache (engine.js:775-893, 1344-1369; spec 4 §1.14-1.15, §1.18). */
object MailViews {
    private fun lowerAddr(a: Address?): String = a?.address.orEmpty().trim().lowercase()
    fun isSpam(prefs: MailPrefs, from: Address?) = lowerAddr(from).let { it.isNotEmpty() && it in prefs.spam }
    fun isVip(prefs: MailPrefs, from: Address?) = lowerAddr(from).let { it.isNotEmpty() && it in prefs.vips }
    fun publicMessage(acc: Account, folderPath: String, info: FolderRecord?, m: CachedMessage, prefs: MailPrefs) = MessageSummary(
        id = MessageIds.encode(acc.id, folderPath, m.uid), accountId = acc.id, accountColor = acc.color,
        folder = folderPath, role = info?.role ?: FolderRole.NONE, uid = m.uid, messageId = m.messageId,
        inReplyTo = m.inReplyTo, subject = m.subject, from = m.from, to = m.to, cc = m.cc, replyTo = m.replyTo,
        date = m.date, preview = m.preview, unread = m.unread, starred = m.starred, answered = m.answered,
        hasAttachments = m.hasAttachments, vip = isVip(prefs, m.from), signals = m.signals, gmailTab = m.gmailTab,
        references = m.references.orEmpty())
    class Predicate(val archive: Boolean = false, val test: (FolderRecord, CachedMessage) -> Boolean)
    fun predicate(view: MailView, prefs: MailPrefs): Predicate {
        val inbox = { info: FolderRecord, m: CachedMessage -> info.role == FolderRole.INBOX && !isSpam(prefs, m.from) }
        fun role(r: FolderRole) = Predicate { info, _ -> info.role == r }
        return when (view.kind) {
            ViewKind.INBOX -> Predicate(test = inbox)
            ViewKind.UNREAD -> Predicate { info, m -> inbox(info, m) && m.unread }
            ViewKind.VIP -> Predicate { info, m -> inbox(info, m) && isVip(prefs, m.from) }
            ViewKind.STARRED -> Predicate { info, m -> m.starred && info.role != FolderRole.TRASH && info.role != FolderRole.JUNK }
            ViewKind.FOLDER -> Predicate { info, _ -> info.path == view.folder }
            ViewKind.EVERYTHING -> Predicate { _, _ -> true }
            ViewKind.ARCHIVE -> Predicate(archive = true) { info, _ -> info.role == FolderRole.ARCHIVE || info.role == FolderRole.ALL }
            ViewKind.DRAFTS -> role(FolderRole.DRAFTS)
            ViewKind.SENT -> role(FolderRole.SENT)
            ViewKind.TRASH -> role(FolderRole.TRASH)
            ViewKind.JUNK -> role(FolderRole.JUNK)
        }
    }
    private fun MailSnapshot.cachesOf(accountId: String?) =
        accounts.filter { accountId == null || it.id == accountId }.mapNotNull { acc -> caches[acc.id]?.let { acc to it } }
    private fun messageIdsOutside(cache: AccountCache, folderPath: String, roles: Set<FolderRole>?): Set<String> =
        cache.boxes.filter { (p, _) -> p != folderPath && (roles == null || cache.folder(p)?.role in roles) }.values
            .flatMapTo(HashSet()) { box -> box.messages.mapNotNull { it.messageId } }
    fun collect(s: MailSnapshot, accountId: String?, predicate: Predicate): List<MessageSummary> = buildList {
        for ((acc, cache) in s.cachesOf(accountId)) for ((folderPath, box) in cache.boxes) {
            val info = cache.folder(folderPath) ?: FolderRecord(folderPath, folderPath)
            val roles = if (predicate.archive) Limits.SYSTEM_ROLES else null
            val elsewhere = if (info.role != FolderRole.ALL) null else messageIdsOutside(cache, folderPath, roles)
            for (m in box.messages) {
                if (elsewhere != null && m.messageId != null && m.messageId in elsewhere) continue
                if (predicate.test(info, m)) add(publicMessage(acc, folderPath, info, m, s.prefs))
            }
        }
    }
    fun matches(m: MessageSummary, query: String): Boolean {
        val q = query.trim().lowercase().ifEmpty { return true }
        return q in buildString {
            append(m.subject).append(' ').append(m.preview).append(' ').append(m.from.name).append(' ').append(m.from.address)
            for (t in m.to) append(' ').append(t.name).append(' ').append(t.address)
        }.lowercase()
    }
    fun sort(list: List<MessageSummary>, order: SortOrder, locale: Locale = Locale.getDefault()): List<MessageSummary> {
        val byDate = compareByDescending<MessageSummary> { it.date }
        return when (order) {
            SortOrder.DATE_DESC -> list.sortedWith(byDate)
            SortOrder.DATE_ASC -> list.sortedBy { it.date }
            SortOrder.UNREAD -> list.sortedWith(compareByDescending<MessageSummary> { it.unread }.then(byDate))
            SortOrder.SENDER ->
                list.sortedWith(compareBy<MessageSummary, String>(Collator.getInstance(locale)) { it.from.name.ifEmpty { it.from.address } }.then(byDate))
        }
    }
    fun list(s: MailSnapshot, view: MailView, query: String, order: SortOrder, locale: Locale = Locale.getDefault()): List<MessageSummary> =
        collect(s, view.accountId, predicate(view, s.prefs)).let { all -> sort(if (query.isBlank()) all else all.filter { matches(it, query) }, order, locale) }
    fun olderUnread(s: MailSnapshot, accountId: String?, folderPath: String? = null): Int = s.cachesOf(accountId).sumOf { (_, cache) ->
        cache.folders.filter { it.role == FolderRole.INBOX && (folderPath == null || it.path == folderPath) }.sumOf { cache.boxes[it.path]?.olderUnseen ?: 0 }
    }
    fun unreadCount(s: MailSnapshot): Int = collect(s, null, predicate(MailView(ViewKind.UNREAD), s.prefs)).size + olderUnread(s, null)
    fun counts(s: MailSnapshot, accountId: String?): MailCounts {
        val perAccount = s.accounts.associate { it.id to collect(s, it.id, predicate(MailView(ViewKind.UNREAD), s.prefs)).size + olderUnread(s, it.id) }
        fun count(kind: ViewKind, onlyUnread: Boolean) = collect(s, accountId, predicate(MailView(kind, accountId), s.prefs)).count { !onlyUnread || it.unread }
        // Only Inbox and Unread add the older unread mail: VIP picks its mail by sender, and other folders count their cache.
        val older = olderUnread(s, accountId)
        val views = mapOf(ViewKind.INBOX to count(ViewKind.INBOX, true) + older, ViewKind.UNREAD to count(ViewKind.UNREAD, true) + older) +
            listOf(ViewKind.VIP to true, ViewKind.STARRED to false, ViewKind.DRAFTS to false, ViewKind.SENT to false, ViewKind.TRASH to false,
                ViewKind.JUNK to true, ViewKind.ARCHIVE to true).associate { (kind, unread) -> kind to count(kind, unread) }
        val folders = if (accountId == null) emptyMap()
        else s.caches[accountId]?.boxes.orEmpty().mapValues { (path, box) -> box.messages.count { it.unread } + olderUnread(s, accountId, path) }
        return MailCounts(perAccount, perAccount.values.sum(), views, folders, olderUnread = older, inboxLimit = Limits.INBOX)
    }
    fun identities(acc: Account): List<Identity> = listOf(Identity(acc.email, acc.name, primary = true)) +
        acc.aliases.filter { it.address.isNotEmpty() && !it.address.equals(acc.email, ignoreCase = true) }
            .map { Identity(it.address, it.name.ifEmpty { acc.name }, primary = false) }
    fun identity(acc: Account, address: String?): Identity? = identities(acc).let { list ->
        if (address.isNullOrEmpty()) list.firstOrNull { it.address.equals(acc.defaultFrom.orEmpty(), ignoreCase = true) } ?: list.first()
        else list.firstOrNull { it.address.equals(address, ignoreCase = true) }
    }
    fun contacts(s: MailSnapshot): List<Address> {
        class Entry(var name: String, val address: String, var score: Int)
        val map = LinkedHashMap<String, Entry>()
        fun add(a: Address, weight: Int) {
            val key = lowerAddr(a); if (key.isEmpty() || '@' !in key || Regex("no-?reply|do-?not-?reply").containsMatchIn(key)) return
            val prev = map.getOrPut(key) { Entry("", a.address, 0) }; if (prev.name.isEmpty() && a.name.isNotEmpty()) prev.name = a.name
            prev.score += weight
        }
        val own = s.accounts.flatMap { identities(it).map { i -> i.address.lowercase() } }.toSet()
        for (cache in s.caches.values) for ((folderPath, box) in cache.boxes) {
            val sent = cache.folder(folderPath)?.role == FolderRole.SENT
            for (m in box.messages) if (sent) (m.to + m.cc).forEach { add(it, 3) } else add(m.from, 1)
        }
        return map.values.filter { it.address.lowercase() !in own }.sortedByDescending { it.score }.map { Address(it.name, it.address) }
    }
    fun findByMessageId(s: MailSnapshot, messageId: String, accountId: String?): List<MessageSummary> {
        val key = MessageIds.headerKey(messageId).ifEmpty { return emptyList() }
        return s.cachesOf(accountId).flatMap { (acc, cache) ->
            cache.boxes.flatMap { (folderPath, box) ->
                val info = cache.folder(folderPath)
                box.messages.filter { MessageIds.headerKey(it.messageId) == key }.map { publicMessage(acc, folderPath, info, it, s.prefs) }
            }
        }.sortedBy { if (it.role == FolderRole.ALL) 1 else 0 }
    }
}
