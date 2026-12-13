package nl.bvdm.rukoo.ui.chat
import androidx.compose.runtime.*
import androidx.compose.ui.platform.*
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import java.text.Normalizer
import java.time.*
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.EnumSet
import java.util.Locale
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*
import nl.bvdm.rukoo.R
import nl.bvdm.rukoo.core.ResourceStrings
import nl.bvdm.rukoo.ui.components.NewsTone
import nl.bvdm.rukoo.ui.icons.*
import nl.bvdm.rukoo.ui.mail.*
import nl.bvdm.rukoo.workspaces.*
import nl.bvdm.rukoo.workspaces.Event
import org.nibor.autolink.*
@Serializable enum class ChatFilter { ALL, UNREAD }
data class ChatBadge(val count: Int, val dot: Boolean) {
    val text: String get() = if (count > 99) "99+" else count.toString()
    companion object {
        fun of(attention: Int, unread: Boolean): ChatBadge? =
            if (attention > 0) ChatBadge(attention, dot = false) else if (unread) ChatBadge(0, dot = true) else null
    }
}
data class RowBadge(val attention: Int, val pill: Int?, val dot: Boolean, val bold: Boolean, val dim: Boolean) {
    companion object {
        fun attention(room: Room): Int = if (room.muted) 0 else maxOf(0, if (room.kind == RoomKind.DM) room.unread else room.mentions)
        fun of(room: Room): RowBadge {
            val dim = room.muted || (room.kind == RoomKind.DM && room.closedReason != null)
            if (room.muted) return RowBadge(0, pill = null, dot = false, bold = false, dim = dim)
            val unread = maxOf(0, room.unread); val mentions = maxOf(0, room.mentions)
            val pill = (if (room.kind == RoomKind.DM) unread else mentions).takeIf { it > 0 }
            return RowBadge(attention(room), pill, room.kind == RoomKind.CHANNEL && mentions == 0 && unread > 0, bold = unread > 0, dim = dim)
        }
    }
}
class ChatNames(val former: String, val deleted: String, val others: (Int) -> String, val list: (List<String>) -> String) {
    fun display(member: Member?): String =
        if (member == null) former else if (member.state == "deleted") deleted else member.name.trim().ifEmpty { former }
    fun dmTitle(participants: List<String>?, members: Map<String, Member>, me: String?): String {
        val others = participants.orEmpty().distinct().filter { it != me }
        if (others.isEmpty()) return display(me?.let(members::get))
        val names = others.map { display(members[it]) }
        return if (names.size == 1) names[0] else if (names.size <= 3) list(names) else names.take(2).joinToString(", ") + others(names.size - 2)
    }
    fun everyoneElse(participants: List<String>?, members: Map<String, Member>, me: String?): String {
        val names = participants.orEmpty().distinct().filter { it != me }.map { display(members[it]) }
        return if (names.size == 1) names[0] else list(names)
    }
    fun title(room: Room, members: Map<String, Member>, me: String?): String =
        if (room.kind == RoomKind.DM) dmTitle(room.participants, members, me) else room.name.orEmpty()
}
data class RoomPreview(val author: String?, val text: String?, val removed: Boolean, val mine: Boolean = false)
data class RoomRow(val room: Room, val title: String, val badge: RowBadge, val closed: Boolean, val private: Boolean, val preview: RoomPreview?,
    val open: Boolean) {
    val key: String get() = room.id
}
data class ChatSections(val channels: List<RoomRow>, val dms: List<RoomRow>, val archived: List<RoomRow>, val showDms: Boolean, val canCreate: Boolean,
    val unreadCount: Int) {
    val isEmpty: Boolean get() = channels.isEmpty() && dms.isEmpty() && archived.isEmpty()
}
/** What the status line under the workspace list says (desktop's foot status, contract §5.3). */
enum class ChatStatus { SIGNED_OUT, CATCHING_UP, CONNECTED, CONNECTING, OFFLINE, IDLE }
enum class ChatGate { STORAGE, SIGNED_OUT, LOADING, NO_WORKSPACE }
object ChatListModel {
    val FULL_ROLES = setOf("owner", "admin", "member")
    fun isFullMember(role: String?): Boolean = role in FULL_ROLES
    fun gate(state: ChatState): ChatGate? = when {
        !state.storage -> ChatGate.STORAGE
        !state.signedIn -> ChatGate.SIGNED_OUT
        state.workspaces.isNotEmpty() -> null
        state.connection == Connection.CONNECTING -> ChatGate.LOADING
        else -> ChatGate.NO_WORKSPACE
    }
    fun status(state: ChatState, ws: WorkspaceSummary?): ChatStatus = when {
        !state.signedIn -> ChatStatus.SIGNED_OUT
        ws?.status == WorkspaceStatus.LOADING -> ChatStatus.CATCHING_UP
        state.connection == Connection.ONLINE -> ChatStatus.CONNECTED
        state.connection == Connection.CONNECTING -> ChatStatus.CONNECTING
        state.connection == Connection.OFFLINE -> ChatStatus.OFFLINE
        else -> ChatStatus.IDLE
    }
    /** The dot on the list's workspace button, as desktop's chat.js `tileHtml` and `othersAsk`. */
    fun othersNews(workspaces: List<WorkspaceSummary>, selected: String?): NewsTone? = when {
        workspaces.any { it.id == selected && it.status == WorkspaceStatus.QUARANTINED } -> NewsTone.WAITING
        workspaces.any { it.id != selected && (it.attention > 0 || it.unread) } -> NewsTone.UNREAD
        else -> null
    }
    fun matches(room: Room, filter: ChatFilter, open: String?): Boolean = filter == ChatFilter.ALL || room.id == open || (!room.muted && room.unread > 0)
    fun preview(room: Room, members: Map<String, Member>, me: String?, names: ChatNames): RoomPreview? {
        if (room.kind != RoomKind.DM) return null
        val e = room.preview ?: return null
        if (room.unread > 0 && e.seq <= room.read) return null
        val removed = e.redacted || e.text == null; val group = room.participants.orEmpty().distinct().count { it != me } > 1
        val author = if (group && e.actor != me) names.display(members[e.actor]) else null
        return RoomPreview(author, if (removed) null else e.text.replace(Regex("\\s+"), " ").trim(), removed, mine = me != null && e.actor == me)
    }
    fun sections(rooms: List<Room>, filter: ChatFilter, me: Member?, members: Map<String, Member>, names: ChatNames,
        open: String? = null, compare: Comparator<String> = String.CASE_INSENSITIVE_ORDER, writable: Boolean = true,
    ): ChatSections {
        val myId = me?.id
        fun row(room: Room) = RoomRow(room = room, title = names.title(room, members, myId), badge = RowBadge.of(room),
            closed = room.kind == RoomKind.DM && room.closedReason != null, private = room.kind == RoomKind.CHANNEL && room.visibility == "private",
            preview = preview(room, members, myId, names), open = room.id == open)
        val byName = Comparator<Room> { a, b -> compare.compare(a.name.orEmpty(), b.name.orEmpty()) }.thenBy { it.id }
        val shown = rooms.filter { matches(it, filter, open) }
        val channels = shown.filter { it.kind == RoomKind.CHANNEL && (!it.archived || it.id == open) }.sortedWith(byName)
        val archived = shown.filter { it.kind == RoomKind.CHANNEL && it.archived && it.id != open }.sortedWith(byName)
        val dms = shown.filter { it.kind == RoomKind.DM }
            .sortedWith(compareBy<Room> { if (it.closedReason != null) 1 else 0 }.thenByDescending { it.lastAt ?: 0L }.thenBy { it.id })
        val full = isFullMember(me?.role)
        return ChatSections(channels = channels.map(::row), dms = dms.map(::row), archived = archived.map(::row),
            showDms = full || rooms.any { it.kind == RoomKind.DM }, canCreate = full && writable, unreadCount = rooms.count { !it.muted && it.unread > 0 })
    }
}
data class ErrorContext(val host: String = "", val workspace: String = "", val member: String? = null, val linkHost: String? = null)
data class MentionRoster(val people: Int, val agents: Int, val roster: Long) {
    companion object { fun of(room: Room) = MentionRoster(room.members, room.agents, room.roster) }
}
/** The texts of contract §3.15 for a [WorkspaceError], and of a failed send's reason. */
object ChatErrors {
    // The inputs a `400 invalid` names that are names, which get the name rule's text (§3.16).
    private val NAME_FIELDS = setOf("name", "displayName")
    private val gone = mapOf("workspace" to R.string.chat_errors_gone_workspace, "conversation" to R.string.chat_errors_gone_conversation)
    private val quotas = mapOf("members" to R.string.chat_errors_quota_members, "conversations" to R.string.chat_errors_quota_conversations,
        "invites" to R.string.chat_errors_quota_invites, "bytes" to R.string.chat_errors_quota_bytes)
    private val messages = mapOf(
        "signed_out" to R.string.chat_errors_signed_out, "forbidden" to R.string.chat_errors_forbidden,
        "cosign_required" to R.string.chat_channel_add_guest_needs_admin, "workspace_account_scope" to R.string.chat_errors_account_scope,
        "dm_unavailable" to R.string.chat_errors_dm_unavailable, "name_taken" to R.string.chat_errors_name_taken,
        "last_owner" to R.string.chat_errors_last_owner, "last_manager" to R.string.chat_errors_last_manager,
        "members_remain" to R.string.chat_errors_members_remain, "archived" to R.string.chat_errors_archived,
        "invite_gone" to R.string.chat_errors_invite_gone, "agent_in_dm" to R.string.chat_errors_agent_in_dm,
        "agent_not_manager" to R.string.chat_errors_agent_not_manager, "agent_block" to R.string.chat_errors_agent_block,
        "agent_role" to R.string.chat_errors_agent_role, "sponsor_not_in_channel" to R.string.chat_errors_agent_sponsor_not_in_channel,
        "bad_link" to R.string.chat_join_bad_link, "not_saved" to R.string.chat_errors_not_saved,
    )
    fun text(e: Throwable, s: UiStrings, ctx: ErrorContext): String {
        if (e !is WorkspaceError) return s.get(R.string.chat_errors_failed)
        return when (e.code) {
            "network" -> s.get(R.string.chat_errors_network, ctx.host)
            "upgrade_required" -> s.get(R.string.chat_errors_upgrade, ctx.host)
            "rate_limited" -> if (e.limit == "dailyDms") s.get(R.string.chat_errors_daily_dms)
                else (e.retryAfterS ?: 1L).toInt().let { s.plural(R.plurals.chat_errors_rate_limited, it, it) }
            "not_found" -> s.get(gone[e.scope] ?: R.string.chat_errors_not_found)
            "workspace_limit" -> s.get(R.string.chat_errors_workspace_limit, ctx.host)
            "workspaces_full" -> s.get(R.string.chat_errors_workspaces_full, ctx.host)
            "blocked" -> s.get(R.string.chat_errors_blocked, ctx.member.orEmpty())
            "quota" -> s.get(quotas[e.limit] ?: R.string.chat_errors_quota, ctx.workspace)
            "invalid" -> if (e.field in NAME_FIELDS) s.get(R.string.chat_errors_invalid_name) else s.get(R.string.chat_errors_invalid)
            "agent_limit" -> s.get(R.string.chat_errors_agent_limit, ctx.workspace)
            "other_server" -> s.get(R.string.chat_join_other_host, ctx.linkHost.orEmpty(), ctx.host)
            "paused" -> s.get(R.string.chat_errors_paused, ctx.workspace)
            // `server`, and the engine's own outcomes, which never reach the UI as call errors (§3.15).
            else -> s.get(messages[e.code] ?: R.string.chat_errors_failed)
        }
    }
    private val reasons = mapOf("conflict" to R.string.chat_errors_operation_conflict, "archived" to R.string.chat_errors_archived,
        "mentions" to R.string.chat_errors_mentions, "root_removed" to R.string.chat_errors_root_removed, "invalid" to R.string.chat_errors_invalid,
        "no_access" to R.string.chat_errors_gone_conversation)
    fun reasonText(reason: String?, s: UiStrings, ctx: ErrorContext): String =
        if (reason == "quota") s.get(R.string.chat_errors_quota, ctx.workspace) else s.get(reasons[reason] ?: R.string.chat_errors_failed)
}
sealed interface ChatPrompt {
    data class Successor(val ws: String, val room: Room, val people: List<Member>?, val agents: String? = null) : ChatPrompt
    data class HandOver(val ws: String, val name: String, val channels: List<HandOverChannel>) : ChatPrompt
}
data class HandOverChannel(val id: String, val name: String, val private: Boolean, val people: List<Member>? = null, val failed: Boolean = false)
internal fun agentIds(members: Map<String, Member>): Set<String> = members.values.filter { it.isAgent }.mapTo(HashSet()) { it.id }
fun chatNames(s: UiStrings): ChatNames = ChatNames(former = s.get(R.string.chat_log_former_member), deleted = s.get(R.string.chat_log_deleted_member),
    others = { n -> s.plural(R.plurals.reader_recipients_others, n, n) }, list = listFormat(s.locale))
/** Joins names as the language lists them, with commas where ICU isn't there (unit tests). */
internal fun listFormat(locale: Locale): (List<String>) -> String = { names ->
    runCatching { android.icu.text.ListFormatter.getInstance(locale).format(names) }.getOrNull() ?: names.joinToString(", ")
}
@Composable fun rememberChatNames(): ChatNames {
    val resources = LocalContext.current.resources; val locale = LocalConfiguration.current.locales[0]
    return remember(resources, locale) { chatNames(ResourceStrings(resources)) }
}
internal object ChatIcons {
    private val set = IconSet("chat", fallback = null)
    val Lock get() = set.get("lock")
    val Hash get() = set.get("hash")
    val Clipboard get() = set.get("clipboard")
    val Bubble get() = set.get("bubble")
    val Key get() = set.get("key")
}
/** A room's timeline as rows, a port of desktop chat-model.js `timeline()`. RoomPane draws the rows bottom up. */
object ChatTimeline {
    const val GROUP_MS = 5 * 60 * 1000L
    enum class SysKind { CREATED, RENAMED, ARCHIVED, JOINED, ADDED, LEFT, REMOVED_BY, DM_STARTED }
    sealed interface Row { val key: String }
    data object Intro : Row { override val key = "intro" }
    data object Floor : Row { override val key = "floor" }
    data class Day(val date: LocalDate, val at: Long) : Row { override val key = "day:$date" }
    data object New : Row { override val key = "new" }
    data class Count(val count: Int) : Row { override val key = "count" }
    data class Sys(val id: String, val seq: Long, val kind: SysKind, val actor: String, val at: Long, val member: String?, val name: String?) : Row {
        override val key = id
    }
    data class Replies(val count: Int, val lastAt: Long?, val actors: List<String>, val hasNew: Boolean, val unsent: Int = 0, val failed: Boolean = false)
    data class Orphan(val root: String, val gone: Boolean, val replies: Replies) : Row { override val key = "thread:$root" }
    data class NewReplies(val root: String, val count: Int, val oldest: Long)
    data class Message(override val key: String, val seq: Long?, val id: String?, val local: String?, val actor: String, val at: Long, val root: String?,
        val head: Boolean, val text: String?, val mentions: List<Mention>, val removed: Boolean, val mentionsMe: Boolean, val blocked: Boolean,
        val pending: PendingState?, val reason: String?, val nextAt: Long?, val replies: Replies?) : Row
    private class Counts(var count: Int = 0, var lastAt: Long? = null, var newest: Long = 0, var actors: List<String> = emptyList(),
        val others: MutableList<Long> = ArrayList())
    private fun counts(events: List<Event>, me: String?): Map<String, Counts> {
        val out = HashMap<String, Counts>()
        for (e in events) {
            val root = e.root ?: continue
            if (!e.isMessage) continue
            val c = out.getOrPut(root) { Counts() }
            c.count++; c.newest = e.seq
            if (e.actor != me && !e.redacted && e.text != null) c.others += e.seq
            c.lastAt = e.at
            if (!e.redacted && e.text != null) c.actors = (listOf(e.actor) + c.actors.filter { it != e.actor }).take(3)
        }
        return out
    }
    private fun sysKind(e: Event): SysKind? {
        val member = e.data.member
        return when (e.kind) {
            "channel.created" -> SysKind.CREATED
            "channel.renamed" -> SysKind.RENAMED
            "channel.archived" -> SysKind.ARCHIVED
            "member.joined" -> if (member != null && member != e.actor) SysKind.ADDED else SysKind.JOINED
            "member.left" -> if (member != null && member != e.actor) SysKind.REMOVED_BY else SysKind.LEFT
            "dm.started" -> SysKind.DM_STARTED
            else -> null
        }
    }
    // Replies new on this visit (issue #376): by someone else, after [readAtOpen] and never shown in view. Desktop's chat-model.js newIn.
    private fun newIn(c: Counts?, root: String, readAtOpen: Long?, seen: Map<String, Set<Long>>): List<Long> {
        if (readAtOpen == null || c == null) return emptyList()
        val shown = seen[root].orEmpty()
        return c.others.filter { it > readAtOpen && it !in shown }
    }
    fun newReplies(events: List<Event>, me: String?, readAtOpen: Long?, seen: Map<String, Set<Long>> = emptyMap()): List<NewReplies> {
        if (readAtOpen == null) return emptyList()
        return counts(events.sortedBy { it.seq }.distinctBy { it.seq }, me).mapNotNull { (root, c) ->
            val fresh = newIn(c, root, readAtOpen, seen)
            if (fresh.isEmpty()) null else NewReplies(root, fresh.size, fresh.first())
        }.sortedBy { it.oldest }
    }
    fun mentionsMe(text: String?, mentions: List<Mention>, actor: String, me: String?, blocked: Boolean): Boolean =
        text != null && me != null && actor != me && !blocked && Utf8Offsets.fromWire(text, mentions).any { it.actor == me }
    fun rows(events: List<Event>, pending: List<Pending> = emptyList(), me: String?, readAtOpen: Long? = null, root: String? = null, floor: Long = 1,
        hasOlder: Boolean = false, blocked: Set<String> = emptySet(), replies: Map<String, ReplySummary> = emptyMap(),
        zone: ZoneId = ZoneId.systemDefault(), groupMs: Long = GROUP_MS, seen: Map<String, Set<Long>> = emptyMap(),
    ): List<Row> {
        // One row per seq, in seq order: a page loaded twice must not show a message twice.
        val list = events.sortedBy { it.seq }.distinctBy { it.seq }; val counts = counts(list, me)
        val shown = if (root != null) list.filter { it.isMessage && (it.id == root || it.root == root) }
            else list.filter { !(it.isMessage && it.root != null) }
        val waiting = pending.filter { if (root == null) it.root == null else it.root == root }.sortedBy { it.createdAt }
        val unsent: Map<String, Pair<Int, Boolean>> = if (root != null) emptyMap() else pending.filter { it.root != null }.groupBy { it.root!! }
            .mapValues { (_, l) -> l.size to l.any { it.state == PendingState.HELD || it.state == PendingState.FAILED } }
        fun summaryOf(id: String): Replies? {
            val c = counts[id]; val s = replies[id]
            val u = unsent[id]
            // The engine's summary counts replies outside the events on hand; what is on hand tells whose they are.
            val sNewer = s != null && s.lastSeq > (c?.newest ?: 0) && s.authors.firstOrNull() != me; val count = maxOf(c?.count ?: 0, s?.count ?: 0)
            if (count == 0 && u == null) return null
            val hasNew = newIn(c, id, readAtOpen, seen).isNotEmpty() ||
                (sNewer && readAtOpen != null && s!!.lastSeq > readAtOpen && s.lastSeq !in seen[id].orEmpty())
            return Replies(count = count, lastAt = if (count == 0) null else if (s != null && s.lastSeq >= (c?.newest ?: 0)) s.lastAt else c?.lastAt,
                actors = s?.authors?.takeIf { it.isNotEmpty() }?.take(3) ?: c?.actors.orEmpty(), hasNew = hasNew,
                unsent = u?.first ?: 0, failed = u?.second ?: false)
        }
        val gone = !hasOlder && floor > 1; val orphans = if (root != null) emptyList() else {
            val ids = list.filter { it.isMessage }.mapTo(HashSet()) { it.id }
            (counts.keys + unsent.keys).filter { it !in ids && (gone || it in unsent) }
                .mapNotNull { id -> summaryOf(id)?.let { Orphan(id, gone = gone, replies = it) } }
                .sortedWith(compareBy<Orphan> { o -> list.filter { it.isMessage && it.root == o.root }.minOfOrNull { it.seq } ?: Long.MAX_VALUE }
                    .thenBy { it.root })
        }
        val rows = ArrayList<Row>()
        if (root == null && !hasOlder) rows += if (floor <= 1) Intro else Floor
        rows += orphans.filter { it.gone }
        val days = HashSet<LocalDate>()
        var lastDay: LocalDate? = null; var lastAt = Long.MIN_VALUE
        var prev: Message? = null; var newPlaced = false
        fun dayBefore(at: Long) {
            val day = Instant.ofEpochMilli(at).atZone(zone).toLocalDate()
            if (day == lastDay || day in days) return
            rows += Day(day, day.atStartOfDay(zone).toInstant().toEpochMilli())
            days += day; lastDay = day
            prev = null
        }
        fun addMessage(key: String, seq: Long?, id: String?, local: String?, actor: String, at: Long, threadOf: String?, text: String?,
            mentions: List<Mention>, removed: Boolean, state: PendingState?, reason: String?, nextAt: Long?) {
            val isPending = state != null
            // Pending rows come after every sent row, so one written before the last sent row takes that row's day.
            dayBefore(if (isPending) maxOf(at, lastAt) else at)
            lastAt = maxOf(lastAt, at)
            if (root == null && !isPending && !newPlaced && readAtOpen != null && actor != me && seq != null && seq > readAtOpen) {
                rows += New; newPlaced = true
                prev = null
            }
            val p = prev
            val head = !(p != null && p.actor == actor && at >= p.at && at - p.at < groupMs && !p.removed && !removed && p.root == threadOf)
            val isBlocked = actor in blocked
            val shownText = if (removed) null else text; val shownMentions = if (removed) emptyList() else mentions
            val summary = if (threadOf == null && !isPending && id != null) summaryOf(id) else null
            val row = Message(key = key, seq = seq, id = id, local = local, actor = actor, at = at, root = threadOf, head = head, text = shownText,
                mentions = shownMentions, removed = removed, mentionsMe = !removed && mentionsMe(shownText, shownMentions, actor, me, isBlocked),
                blocked = isBlocked, pending = state, reason = reason, nextAt = nextAt, replies = summary)
            rows += row; prev = row
        }
        for (e in shown) {
            if (e.isMessage) {
                addMessage(e.id, e.seq, e.id, null, e.actor, e.at, e.root, e.text, e.mentions, e.redacted || e.text == null, null, null, null)
                // No "0 replies" divider over a reply of the person's that is still on its way.
                if (root != null && e.id == root) {
                    val sent = shown.count { it.root == root }
                    if (sent > 0 || waiting.isEmpty()) rows += Count(sent)
                    prev = null
                }
            } else sysKind(e)?.let { kind ->
                dayBefore(e.at); lastAt = maxOf(lastAt, e.at)
                rows += Sys(e.id, e.seq, kind, e.actor, e.at, e.data.member, e.data.name); prev = null
            }
        }
        for (o in orphans) if (!o.gone) { rows += o; prev = null }
        for (p in waiting) {
            addMessage("local:${p.local}", null, null, p.local, me.orEmpty(), p.createdAt, p.root, p.text, p.mentions, false, p.state, p.reason,
                p.nextAt.takeIf { it > 0 })
        }
        return rows
    }
    /** What the main timeline reports as read for the rows whose keys are fully in view (issue #376). */
    fun readableSeq(rows: List<Row>, inView: Collection<String>, newest: Long? = null): Long? {
        if (inView.isEmpty()) return null
        val keys = inView as? Set<String> ?: inView.toSet()
        val sent = rows.filterIsInstance<Message>().filter { it.pending == null && it.seq != null }.map { it.key to it.seq!! }
        val top = rows.any { (it is Intro || it is Floor) && it.key in keys }
        val best = sent.filter { it.first in keys }.maxOfOrNull { it.second } ?: if (top) 0L else return null
        val next = sent.map { it.second }.filter { it > best }.minOrNull()
        return (if (next != null) next - 1 else maxOf(best, newest ?: best)).takeIf { it > 0 }
    }
    fun replyLineShown(offset: Int, size: Int, viewportStart: Int, viewportEnd: Int, linePx: Int, bottomUp: Boolean = true): Boolean {
        val line = minOf(linePx, size); val start = if (bottomUp) offset else offset + size - line
        return size > 0 && start >= viewportStart && start + line <= viewportEnd
    }
    data class InView(val key: String, val offset: Int, val size: Int)
    /** The seqs of the thread's sent replies in view by at least half of themselves, or of the view (issue #376). */
    fun seenInThread(rows: List<Row>, root: String, items: List<InView>, viewportStart: Int, viewportEnd: Int, settled: Boolean = true): Set<Long> {
        if (!settled) return emptySet()
        val view = viewportEnd - viewportStart; val shown = items.filter { i ->
            val part = minOf(i.offset + i.size, viewportEnd) - maxOf(i.offset, viewportStart)
            i.size > 0 && part * 2 >= minOf(i.size, view)
        }.mapTo(HashSet()) { it.key }
        return rows.filterIsInstance<Message>().filter { it.root == root && it.pending == null && it.seq != null && it.key in shown }
            .mapTo(HashSet()) { it.seq!! }
    }
    fun openingScroll(offset: Int, size: Int, viewportEnd: Int, margin: Int): Float = -((viewportEnd - margin) - (offset + size)).toFloat()
    fun replyLineRoot(key: String): String = key.removePrefix("thread:")
    fun openingSeq(events: List<Event>, at: Long): Long {
        val root = events.firstOrNull { it.seq == at && it.isMessage }?.root ?: return at
        return events.firstOrNull { it.id == root }?.seq ?: at
    }
    fun newSince(rows: List<Row>, seenSeq: Long, me: String?): Int =
        rows.count { it is Message && it.pending == null && (it.seq ?: 0) > seenSeq && it.actor != me }
    fun holds(events: List<Event>, oldest: Long?): Boolean = oldest == null || (events.minOfOrNull { it.seq } ?: Long.MAX_VALUE) <= oldest
    fun openingTarget(items: List<Row>, at: Long, complete: Boolean): Int? {
        val i = items.indexOfLast { it is Message && it.pending == null && (it.seq ?: 0) >= at }
        if (i >= 0) return i
        if (complete) return null
        return items.indexOfLast { it is Message && it.pending == null }.takeIf { it >= 0 }
    }
}
data class ThreadsSeen(val ws: String? = null, val room: String? = null, val opening: Long? = null, val seen: Map<String, Set<Long>> = emptyMap()) {
    fun of(ws: String, room: String, opening: Long?): Map<String, Set<Long>> =
        if (this.ws == ws && this.room == room && this.opening == opening) seen else emptyMap()
    fun with(ws: String, room: String, opening: Long?, root: String, seqs: Set<Long>): ThreadsSeen {
        val here = of(ws, room, opening); val had = here[root].orEmpty()
        return if (had.containsAll(seqs)) this else ThreadsSeen(ws, room, opening, here + (root to had + seqs))
    }
}
object ChatText {
    enum class Kind { TEXT, MENTION, MENTION_ME, LINK }
    data class Segment(val start: Int, val end: Int, val kind: Kind, val actor: String? = null, val url: String? = null)
    private val extractor = LinkExtractor.builder().linkTypes(EnumSet.of(LinkType.URL)).build()
    fun links(text: String): List<Segment> = extractor.extractLinks(text).mapNotNull { link ->
        val url = text.substring(link.beginIndex, link.endIndex); val scheme = url.substringBefore(':', "").lowercase(Locale.ROOT)
        if (scheme != "http" && scheme != "https") null else Segment(link.beginIndex, link.endIndex, Kind.LINK, url = url)
    }
    fun segments(text: String, mentions: List<Mention>, me: String?, blocked: Boolean): List<Segment> {
        val marks = ArrayList<Segment>()
        if (!blocked) {
            for (m in Utf8Offsets.fromWire(text, mentions)) marks += Segment(m.start, m.end, if (m.actor == me) Kind.MENTION_ME else Kind.MENTION, m.actor)
        }
        // A link inside a mention stays the mention.
        for (l in links(text)) if (marks.none { it.kind != Kind.LINK && l.start < it.end && it.start < l.end }) marks += l
        marks.sortBy { it.start }
        val out = ArrayList<Segment>(); var at = 0
        for (s in marks) {
            if (s.start < at) continue
            if (s.start > at) out += Segment(at, s.start, Kind.TEXT)
            out += s; at = s.end
        }
        if (at < text.length) out += Segment(at, text.length, Kind.TEXT)
        return out
    }
}
class ChatDays(private val locale: Locale, private val today: String, private val yesterday: String, private val zone: ZoneId = ZoneId.systemDefault()) {
    private val weekday = DateTimeFormatter.ofPattern("EEEE", locale); private val dayMonth = DateTimeFormatter.ofPattern("d MMMM", locale)
    private val full = DateTimeFormatter.ofPattern("d MMMM yyyy", locale)
    fun date(at: Long): String = full.format(Instant.ofEpochMilli(at).atZone(zone))
    fun label(day: LocalDate, now: Long): String {
        val current = Instant.ofEpochMilli(now).atZone(zone).toLocalDate(); val diff = ChronoUnit.DAYS.between(day, current)
        return when {
            diff <= 0L -> today
            diff == 1L -> yesterday
            diff < 7L -> weekday.format(day).replaceFirstChar { if (it.isLowerCase()) it.titlecase(locale) else it.toString() }
            day.year == current.year -> dayMonth.format(day)
            else -> full.format(day)
        }
    }
}
internal class ScrollAnchor(private var saved: TimelineScroll?) {
    sealed interface Step {
        data object None : Step; data object Wait : Step
        data class Reach(val seq: Long) : Step; data class ScrollTo(val index: Int, val offset: Int) : Step
    }
    private enum class Load { NONE, RUNNING, DONE }
    var waiting: TimelineScroll? = null; private set
    var holding by mutableStateOf(false); private set
    private var load = Load.NONE; private var reachedOldest: Long? = null
    fun start(keys: List<String>) { val s = saved ?: return; if (!s.atBottom && s.key != null && s.key !in keys) wait(s) }
    fun onScrolled(now: TimelineScroll, keys: List<String>, scrolling: Boolean): Boolean {
        if (waiting != null) return false
        val s = saved
        if (!scrolling && s != null && !s.atBottom && s.key != null && s.key != now.key && s.key !in keys) { wait(s); return false }
        saved = now
        return true
    }
    fun onTimeline(keys: List<String>, events: List<Event>, loading: Boolean): Step {
        val w = waiting ?: return Step.None; val i = w.key?.let { keys.indexOf(it) } ?: -1
        if (i >= 0) return Step.ScrollTo(i, w.offset).also { done(); saved = w }
        return when (load) {
            Load.NONE -> w.seq?.let { load = Load.RUNNING; Step.Reach(it) } ?: none()
            Load.RUNNING -> Step.Wait
            Load.DONE -> if (!loading && ChatTimeline.holds(events, reachedOldest)) none() else Step.Wait
        }
    }
    fun reached(oldest: Long?) { if (load == Load.RUNNING) { load = Load.DONE; reachedOldest = oldest } }
    fun scrolled() { if (waiting == null) holding = false }
    fun cancel() { if (waiting != null) giveUp(); holding = false }
    private fun none(): Step = Step.None.also { giveUp() }
    // The row isn't coming back, or the person moved on: the list's position stands, and the next one it takes is saved.
    private fun giveUp() {
        done(); saved = null
        holding = false
    }
    private fun wait(s: TimelineScroll) {
        done(); waiting = s
        holding = true
    }
    private fun done() {
        waiting = null; load = Load.NONE
        reachedOldest = null
    }
}
internal class ReadReports {
    var reported = 0L; private set
    private var read = -1L
    fun follow(read: Long): Boolean {
        val back = this.read >= 0 && read < this.read; this.read = read
        if (back) reported = 0L
        return back
    }
    fun next(seq: Long, read: Long): Long? = if (seq <= reported || seq <= read) null else seq.also { reported = it }
}
internal object RoomReading {
    fun seen(seen: Long, seq: Long, anchor: ScrollAnchor): Long = if (anchor.holding || seq <= seen) seen else seq
    fun report(seq: Long, read: Long, anchor: ScrollAnchor, reports: ReadReports): Long? = if (anchor.holding) null else reports.next(seq, read)
}
data class ComposerValue(val field: TextFieldValue = TextFieldValue(), val spans: List<MentionSpan> = emptyList()) { val text: String get() = this.field.text }
data class MentionToken(val start: Int, val end: Int, val query: String)
data class WireText(val text: String, val mentions: List<Mention>, val bytes: Int, val mentionCount: Int) {
    val tooLong: Boolean get() = bytes > TEXT_BYTES
    val tooManyMentions: Boolean get() = mentionCount > MENTION_LIMIT
    val canSend: Boolean get() = text.isNotEmpty() && !tooLong && !tooManyMentions
    val bytesLeft: Int? get() = if (bytes > NEAR_LIMIT_BYTES && !tooLong) TEXT_BYTES - bytes else null
    companion object { const val NEAR_LIMIT_BYTES = 15_000 }
}
private fun List<MentionSpan>.shifted(start: Int, end: Int, delta: Int) = mapNotNull { s ->
    if (s.end <= start) s else if (s.start >= end) s.copy(start = s.start + delta, end = s.end + delta) else null
}
/** An agent's key in the composer's text (desktop chat-text.js `hasAgentKey`, `withoutAgentKeys`), as the server makes them. */
object AgentKeys {
    private val KEY = Regex("rka_[A-Za-z0-9_-]{22}\\.[A-Za-z0-9_-]{43}")
    const val MARK = "[agent key removed]"
    fun has(text: String): Boolean = KEY.containsMatchIn(text)
    fun removed(value: ComposerValue): ComposerValue {
        val found = KEY.findAll(value.text).toList()
        if (found.isEmpty()) return value
        var text = value.text; var spans = value.spans
        for (m in found.asReversed()) {
            val start = m.range.first; val end = m.range.last + 1
            text = text.replaceRange(start, end, MARK); spans = spans.shifted(start, end, MARK.length - (end - start))
        }
        return ComposerValue(TextFieldValue(text, TextRange(text.length)), spans)
    }
}
object MentionEditing {
    /** A name of a few words fits in this; longer text after an @ is a sentence (mention-match.js MAX_QUERY). */
    const val MAX_QUERY = 40
    // What may come right before the @ of a mention; a letter there makes it an email address, which never opens the picker.
    private const val OPENERS = "([{\"'“‘«"
    private fun opener(c: Char): Boolean = c.isWhitespace() || c == '\u00A0' || c in OPENERS
    fun token(text: String, caret: Int, spans: List<MentionSpan> = emptyList()): MentionToken? {
        if (caret <= 0 || caret > text.length || spans.any { caret > it.start && caret < it.end }) return null
        val lineStart = text.lastIndexOf('\n', caret - 1) + 1
        // Like desktop's text node: the text between the line's start, or the last picked mention, and the caret.
        val from = maxOf(lineStart, spans.filter { it.end <= caret }.maxOfOrNull { it.end } ?: 0); val at = text.lastIndexOf('@', caret - 1)
        if (at < from) return null
        val before = if (at > from) text[at - 1] else if (from > lineStart) text[from - 1] else null
        if (before != null && !opener(before)) return null
        val query = text.substring(at + 1, caret).replace('\u00A0', ' ')
        if (query.length > MAX_QUERY || '\n' in query || query.firstOrNull()?.isWhitespace() == true) return null
        if (query.zipWithNext().any { (a, b) -> a.isWhitespace() && b.isWhitespace() }) return null
        return MentionToken(at, caret, query)
    }
    fun edited(old: ComposerValue, new: TextFieldValue): ComposerValue {
        val before = old.text; val after = new.text
        if (before == after) return old.copy(field = new)
        val (p, oldEnd, newEnd) = changed(before, after, new.selection)
        // A single character taken off the end or the start of a picked mention takes the mention with it.
        if (newEnd == p && oldEnd - p == 1) {
            val chip = old.spans.firstOrNull { (oldEnd == it.end && p >= it.start) || (p == it.start && oldEnd <= it.end) }
            if (chip != null) {
                val cut = chip.end - chip.start; val spans = old.spans.mapNotNull { s ->
                    if (s == chip) null else if (s.end <= chip.start) s else s.copy(start = s.start - cut, end = s.end - cut)
                }
                return ComposerValue(TextFieldValue(before.removeRange(chip.start, chip.end), TextRange(chip.start)), spans)
            }
        }
        return ComposerValue(new, old.spans.shifted(p, oldEnd, (newEnd - p) - (oldEnd - p)))
    }
    /** Where [before] became [after]: the edit replaced `before[p, oldEnd)` with `after[p, newEnd)`. */
    private fun changed(before: String, after: String, selection: TextRange): Triple<Int, Int, Int> {
        val caret = selection.end
        if (selection.collapsed && caret in 0..after.length) {
            val tail = after.length - caret
            if (tail <= before.length && before.regionMatches(before.length - tail, after, caret, tail)) {
                val limit = minOf(before.length - tail, caret); var p = 0
                while (p < limit && before[p] == after[p]) p++
                return Triple(p, before.length - tail, caret)
            }
        }
        var p = 0; val limit = minOf(before.length, after.length)
        while (p < limit && before[p] == after[p]) p++
        var s = 0
        while (s < before.length - p && s < after.length - p && before[before.length - 1 - s] == after[after.length - 1 - s]) s++
        return Triple(p, before.length - s, after.length - s)
    }
    fun insert(value: ComposerValue, token: MentionToken, member: Member): ComposerValue {
        val text = value.text; val label = "@" + member.name.trim()
        val rest = text.substring(token.end); val space = if (rest.startsWith(" ")) "" else " "
        val next = text.substring(0, token.start) + label + space + rest
        val spans = value.spans.shifted(token.start, token.end, label.length + space.length - (token.end - token.start)) +
            MentionSpan(token.start, token.start + label.length, member.id)
        return ComposerValue(TextFieldValue(next, TextRange(token.start + label.length + 1)), spans.sortedBy { it.start })
    }
    /** No-break spaces as spaces, trimmed before any offset is counted (desktop chat-text.js `toWire`), mentions in UTF-8 bytes. */
    fun wire(value: ComposerValue): WireText {
        val text = value.text.replace('\u00A0', ' '); val trimmed = text.trim()
        val lead = text.length - text.trimStart().length; val spans = value.spans.mapNotNull { s ->
            val start = s.start - lead; val end = s.end - lead
            if (start < 0 || end > trimmed.length || end <= start) null else MentionSpan(start, end, s.actor)
        }
        return WireText(trimmed, Utf8Offsets.toWire(trimmed, spans), Utf8Offsets.utf8Length(trimmed), spans.size)
    }
    fun toDraft(value: ComposerValue): Draft? = if (value.text.isEmpty()) null else Draft(value.text, Utf8Offsets.toWire(value.text, value.spans))
    fun fromDraft(draft: Draft?): ComposerValue {
        if (draft == null || draft.text.isEmpty()) return ComposerValue()
        return ComposerValue(TextFieldValue(draft.text, TextRange(draft.text.length)), Utf8Offsets.fromWire(draft.text, draft.mentions))
    }
    fun append(value: ComposerValue, text: String, mentions: List<Mention>): ComposerValue {
        val glue = if (value.text.isEmpty()) "" else "\n"; val offset = value.text.length + glue.length
        val next = value.text + glue + text
        val spans = value.spans + Utf8Offsets.fromWire(text, mentions).map { it.copy(start = it.start + offset, end = it.end + offset) }
        return ComposerValue(TextFieldValue(next, TextRange(next.length)), spans)
    }
    fun appendToDraft(draft: Draft?, text: String, mentions: List<Mention>): Draft? = toDraft(append(fromDraft(draft), text, mentions))
}
/** Who fits a mention being typed: a port of desktop mention-match.js `matchScore` and `rankMembers`. */
object MentionMatch {
    const val LIMIT = 6
    private val MARKS = Regex("\\p{M}+")
    // JavaScript's \s, which also takes the no-break and other Unicode spaces.
    private val SPACES = Regex("[\\s\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF]+")
    fun fold(s: String?): String =
        Normalizer.normalize(s.orEmpty(), Normalizer.Form.NFD).replace(MARKS, "").replace(SPACES, " ").trim().lowercase(Locale.ROOT)
    fun score(name: String, query: String): Int {
        val q = fold(query)
        if (q.isEmpty()) return 1
        val n = fold(name)
        if (n.startsWith(q)) return 4
        val words = n.split(' ')
        for (i in 1 until words.size) if (words.subList(i, words.size).joinToString(" ").startsWith(q)) return 3
        return 0
    }
    fun rank(query: String, people: List<Member>, me: String?, recent: List<String> = emptyList(), limit: Int = LIMIT): List<Member> {
        val order = HashMap<String, Int>()
        for (id in recent) if (id !in order) order[id] = order.size
        val seen = HashSet<String>()
        data class Hit(val member: Member, val score: Int, val recent: Int, val index: Int)
        val hits = ArrayList<Hit>()
        people.forEachIndexed { i, m ->
            if (m.id == me || m.state != "active" || !seen.add(m.id)) return@forEachIndexed
            val s = score(m.name, query)
            if (s > 0) hits += Hit(m, s, order[m.id] ?: Int.MAX_VALUE, i)
        }
        return hits.sortedWith(compareByDescending<Hit> { it.score }.thenBy { it.recent }.thenBy { it.index }).take(limit).map { it.member }
    }
}
/** Agents in channels as the sheets need them (WORKSPACES.md "Agents in channels", the spec's desktop and Android parts). */
object AgentRules {
    const val EVERYONE = "everyone"
    const val SPONSOR = "sponsor"
    const val MEMBERS = "members"
    val ANSWERS = listOf(EVERYONE, SPONSOR, MEMBERS)
    const val MEMBERS_MAX = 50
    fun answers(settings: AgentSettings?, me: String?): Boolean = when {
        settings == null || me == null || settings.sponsor == me || settings.answers == EVERYONE -> true
        settings.answers == MEMBERS -> me in settings.members
        else -> false
    }
    fun answeredKnown(settings: AgentSettings, known: (String) -> Boolean): List<String>? = when (settings.answers) {
        EVERYONE -> null
        MEMBERS -> (listOfNotNull(settings.sponsor) + settings.members).distinct()
        else -> listOfNotNull(settings.sponsor)
    }?.filter(known)
    fun canManage(sponsor: String?, me: String?, myRole: String?): Boolean = (me != null && sponsor == me) || myRole == "owner" || myRole == "admin"
    fun canNewKey(sponsor: String?, me: String?): Boolean = me != null && sponsor == me
    fun ownAgents(members: List<Member>, me: String?, on: Boolean): Boolean =
        on && me != null && members.any { it.isAgent && it.state == "active" && it.agent?.sponsor == me }
    fun agentOf(member: Member): Agent? {
        val s = member.agent ?: return null
        if (!member.isAgent) return null
        val sponsor = s.sponsor ?: return null
        return Agent(member.id, member.name, sponsor, s.answers, s.members, s.agents)
    }
    data class Opened(val agent: String, val key: Boolean)
    fun editTarget(agent: String) = "edit:$agent"
    fun keyTarget(agent: String) = "key:$agent"
    fun opened(target: String?): Opened? = when {
        target == null -> null
        target.startsWith("edit:") -> Opened(target.removePrefix("edit:"), key = false)
        target.startsWith("key:") -> Opened(target.removePrefix("key:"), key = true)
        else -> null
    }
    fun sponsorAdds(room: Room, ownAgents: Boolean): Boolean = ownAgents && room.kind == RoomKind.CHANNEL && !room.archived && room.visibility == "workspace"
    fun addable(members: List<Member>, inside: Set<String>, room: Room, me: String?, compare: Comparator<String>, on: Boolean): List<Member> {
        if (!on || room.kind != RoomKind.CHANNEL || room.archived) return emptyList()
        val manager = room.role == "manager"; val open = room.visibility == "workspace"
        return members.filter { m ->
            val sponsor = m.agent?.sponsor
            m.isAgent && m.state == "active" && m.id !in inside && (manager || (open && me != null && sponsor == me)) &&
                (open || (sponsor != null && sponsor in inside))
        }.sortedWith { a, b -> compare.compare(a.name, b.name) }
    }
    fun choosable(members: List<Member>, sponsor: String?, compare: Comparator<String>): List<Member> =
        members.filter { it.state == "active" && !it.isAgent && it.id != sponsor }.sortedWith { a, b -> compare.compare(a.name, b.name) }
    fun formReady(name: String, answers: String, chosen: Collection<String>): Boolean =
        SheetRules.nameOk(name) && answers in ANSWERS && (answers != MEMBERS || chosen.isNotEmpty()) && chosen.size <= MEMBERS_MAX
    /** As desktop's chat-model.js `agentAnswersText`: up to three, or the first two and how many more. */
    fun named(ids: List<String>): Pair<List<String>, Int> = if (ids.size <= 3) ids to 0 else ids.take(2) to ids.size - 2
    // Desktop's chat-agents.js PLACEHOLDER_BACKEND, PLAIN_AGENTS and OWN_PROGRAM, RUNNER_COMMAND and RUNNER_URL.
    const val CONFIG_COMMAND = "my-agent"
    const val CLAUDE = "claude"
    const val CODEX = "codex"
    const val OWN_PROGRAM = "own"
    val BACKENDS = listOf(CLAUDE, CODEX, OWN_PROGRAM)
    const val RUNNER_COMMAND = "node runner.js --config agent.json"
    const val RUNNER_URL = "https://github.com/MajesteitBart/rukoo/blob/main/integrations/agent-runner/README.md#get-the-runner"
    @OptIn(kotlinx.serialization.ExperimentalSerializationApi::class)
    private val pretty = Json { prettyPrint = true; prettyPrintIndent = "  " }
    /** A config for the reference runner (integrations/agent-runner), as desktop's chat-agents.js `runnerConfig` and `runnerText` write it. */
    fun runnerConfig(server: String, workspace: String, key: String, backend: String = BACKENDS.first()): String {
        val config: JsonObject = buildJsonObject {
            put("server", server.trimEnd('/')); put("workspace", workspace)
            put("key", key)
            putJsonObject("backend") {
                when (backend) {
                    CLAUDE, CODEX -> put("type", backend)
                    else -> { put("type", "command"); put("command", CONFIG_COMMAND) }
                }
            }
            putJsonObject("context") {
                put("threadMessages", 50); put("channelMessages", 20)
                put("maxChars", 30000)
            }
            put("instructions", "")
        }
        return pretty.encodeToString(JsonObject.serializer(), config) + "\n"
    }
}
