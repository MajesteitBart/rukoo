package nl.bvdm.rukoo.workspaces

import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import androidx.core.app.*
import kotlinx.coroutines.flow.*
import nl.bvdm.rukoo.MainActivity
import nl.bvdm.rukoo.R
import nl.bvdm.rukoo.core.ResourceStrings
import nl.bvdm.rukoo.core.orNullUnlessCancelled
import nl.bvdm.rukoo.ui.Notifications
import nl.bvdm.rukoo.ui.Screen
import nl.bvdm.rukoo.ui.chat.ChatNames
import nl.bvdm.rukoo.ui.chat.chatNames
import nl.bvdm.rukoo.ui.settings.NotificationPermission

object ChatAlertRules {
    const val LINES = 3; const val BODY_CHARS = 120
    const val FETCH = 20; const val NOTIFY_ROOMS = 3
    fun roomKey(ws: String, room: String) = "chat:$ws:$room"; fun summaryKey(ws: String) = "chat:$ws:summary"
    const val PREFIX = "chat:"
    fun workspacePrefix(ws: String) = "chat:$ws:"
    /** A channel's unread messages without a mention may hold a reply to the person (issue #376). */
    fun due(room: RoomRow): Boolean =
        room.head > room.notified && (if (room.kind == RoomKind.DM.wire) room.unread > 0 else room.mentions > 0 || room.unread > 0)
    fun repliesOnly(room: RoomRow): Boolean = room.kind != RoomKind.DM.wire && room.mentions <= 0
    fun looked(room: RoomRow): Boolean = room.notified > maxOf(room.read, room.readLocal)
    fun silenced(notifyChat: Boolean, muted: Boolean, onScreen: Boolean): Boolean = !notifyChat || muted || onScreen
    fun onScreen(screen: Screen, ws: String, room: String): Boolean = screen.foreground && screen.chatWorkspace == ws && screen.chatRoom == room
    fun readTo(room: RoomRow): Boolean = maxOf(room.read, room.readLocal) >= room.notified
    fun qualifies(actor: String, text: String?, mentions: List<Mention>, redacted: Boolean, dm: Boolean, me: String, blocked: Set<String>,
        root: String? = null, rootActor: String? = null): Boolean {
        if (actor == me || actor in blocked || redacted || text.isNullOrEmpty()) return false
        return dm || mentions.any { it.actor == me } || (root != null && rootActor == me)
    }
    fun alertText(text: String, mentions: List<Mention>): String {
        val built = StringBuilder()
        var at = 0
        for (s in Utf8Offsets.fromWire(text, mentions).sortedBy { it.start }) {
            val part = text.substring(s.start, s.end)
            built.append(text, at, s.start).append(if (part.startsWith("@")) "" else "@").append(part)
            at = s.end
        }
        val folded = built.append(text, at, text.length).toString().replace(WHITE, " ").trim()
        return if (folded.codePointCount(0, folded.length) <= BODY_CHARS) folded
        else folded.substring(0, folded.offsetByCodePoints(0, BODY_CHARS)).trimEnd() + "…"
    }
    private val WHITE = Regex("\\s+")
}
data class AlertLine(val message: String, val seq: Long, val at: Long, val author: String, val text: String, val reply: Boolean = false)
data class ChatAlert(val key: String, val ws: String, val room: String, val seq: Long, val title: String, val me: String,
    val group: Boolean, val lines: List<AlertLine>, val body: String, val summary: Boolean = false, val workspace: String? = null)
interface ChatAlertSink {
    fun show(alert: ChatAlert); fun hide(key: String)
    fun hideAll(prefix: String); fun active(prefix: String): List<String>
}
interface ChatAlertWords {
    val names: ChatNames; fun line(name: String, text: String): String
    fun reply(name: String, text: String): String = line(name, text); fun replier(name: String): String = name
    fun summaryTitle(): String; fun summaryBody(count: Int): String
}
class ChatAlertEngine(private val sink: ChatAlertSink, private val words: () -> ChatAlertWords,
    private val enabled: () -> Boolean, private val onScreen: (ws: String, room: String) -> Boolean,
    private val notifyRooms: Int = ChatAlertRules.NOTIFY_ROOMS) {
    private class Shown(val ws: String, val room: String?, val messages: Set<String>, val rooms: MutableSet<String>)
    private class Ctx(val me: String, val myName: String, val members: Map<String, Member>, val blocked: Set<String>, val suffix: String?) {
        fun withBlocks(now: Set<String>) = Ctx(me, myName, members, now, suffix)
    }
    private val lock = Any(); private val shown = HashMap<String, Shown>()
    // Workspaces whose summary this process tracks or settled; any other may still show one from before the process started.
    private val settled = HashSet<String>()
    // The newest message a DM alert's fetch loaded, by "ws/room": the row's preview until the cache holds it (§7.4).
    private val fetchedNewest = HashMap<String, Event>()
    private val previewVersion = MutableStateFlow(0L); val previews: StateFlow<Long> = previewVersion.asStateFlow()
    private fun previewKey(ws: String, room: String) = "$ws/$room"; private fun bump() = previewVersion.update { it + 1 }
    fun fetchedPreview(ws: String, room: String): Event? = synchronized(lock) { fetchedNewest[previewKey(ws, room)] }
    suspend fun reconcile(store: WorkspaceStore) {
        val resets = store.read {
            sql.query("SELECT key, value FROM meta WHERE key LIKE ?", FeedApplier.META_ALERTS_RESET + "%") { it.text(0) to it.text(1) }
        }
        for ((key, value) in resets) key.removePrefix(FeedApplier.META_ALERTS_RESET).let { dropWorkspace(it); clearResetMarker(store, it, value) }
        val keys = sink.active(ChatAlertRules.PREFIX)
        if (keys.isEmpty()) return
        val (workspaces, noticed) = store.read {
            listWs().mapTo(HashSet()) { it.id } to
                sql.query("SELECT DISTINCT ws, room FROM notice") { ChatAlertRules.roomKey(it.text(0), it.text(1)) }.toHashSet()
        }
        val tracked = synchronized(lock) { shown.keys.toHashSet() }
        for (key in keys) {
            val ws = key.removePrefix(ChatAlertRules.PREFIX).substringBefore(':')
            if (key !in noticed && key !in tracked && !(ws in workspaces && key == ChatAlertRules.summaryKey(ws))) sink.hide(key)
        }
    }
    suspend fun afterRun(ws: String, store: WorkspaceStore, fetch: suspend (RoomRow) -> EventPage) {
        val rev = store.revision(ws)
        val row = store.read { getWs(ws) } ?: return
        takeBackRead(ws, store); settleSummary(ws, store)
        val me = row.me ?: return
        if (row.state != FeedApplier.STATE_OK || row.fresh) return
        // Channels that may hold only a reply go last, so they never take a page or an alert from the others.
        val due = store.read { listRooms(ws).filter(ChatAlertRules::due) }.sortedWith(compareBy<RoomRow> { if (ChatAlertRules.repliesOnly(it)) 1 else 0 }
            .thenByDescending { it.lastAt ?: 0 }.thenByDescending { it.head }.thenBy { it.id })
        if (due.isEmpty()) return
        var ctx = store.read {
            val members = listMembers(ws).associateBy { it.id }
            Ctx(me, members[me]?.name ?: row.myName.orEmpty(), members, listBlocks(ws).mapTo(HashSet()) { it.member },
                if (listWs().size > 1) row.name else null)
        }
        var slots = notifyRooms; var fetches = notifyRooms
        val rest = ArrayList<RoomRow>()
        for (d in due) {
            if (store.revision(ws) != rev) return
            var room = store.read { getRoom(ws, d.id) } ?: continue
            if (!ChatAlertRules.due(room)) continue
            if (silenced(ws, room)) { mark(store, ws, room, rev); continue }
            val only = ChatAlertRules.repliesOnly(room)
            var messages = cached(store, ws, room, maxOf(room.read, room.readLocal, room.notified), ctx)
            if (messages?.isEmpty() == true || (messages == null && only && ChatAlertRules.looked(room))) { mark(store, ws, room, rev); continue }
            if (slots <= 0) { if (!only || messages != null) rest += room; continue } // What may be a reply waits for a run with room.
            if (messages == null) {
                if (fetches <= 0) { if (!only) rest += room; continue }
                fetches -= 1
                val page = orNullUnlessCancelled { fetch(room) }
                // The page, or a refusal, belongs to the cache as it stood: after a reset or restore the run's alerts end.
                if (store.revision(ws) != rev) return
                ctx = ctx.withBlocks(store.read { listBlocks(ws).mapTo(HashSet()) { it.member } })
                if (page == null) continue
                if (room.kind == RoomKind.DM.wire) keepNewest(store, ws, room, page, rev)
                room = store.read { getRoom(ws, d.id) } ?: continue // Meanwhile it may have been read, muted or opened.
                if (!ChatAlertRules.due(room)) continue
                if (silenced(ws, room)) { mark(store, ws, room, rev); continue }
                messages = fetched(store, ws, page, room, maxOf(room.read, room.readLocal, room.notified), ctx)
                // A page that showed nothing and didn't reach back: a mention goes into the summary, an older reply goes unalerted.
                if ((messages == null && ChatAlertRules.repliesOnly(room)) || messages?.isEmpty() == true) { mark(store, ws, room, rev); continue }
                if (messages == null) { rest += room; continue }
            }
            if (!alert(store, ws, room, messages, ctx, rev)) return
            slots -= 1
        }
        if (rest.isNotEmpty()) summarize(store, ws, rest, ctx, rev)
    }
    suspend fun onRead(ws: String, room: String, store: WorkspaceStore) {
        store.read { getRoom(ws, room) }.let { if (it == null || ChatAlertRules.readTo(it)) takeBack(ws, room, store) }
    }
    suspend fun onPage(ws: String, result: PageResult, store: WorkspaceStore) {
        if (result.reset) {
            val marker = store.read { getMeta(FeedApplier.alertsResetKey(ws)) }
            onReset(ws); if (marker != null) clearResetMarker(store, ws, marker)
            return
        }
        for ((room, ids) in result.removed) onRemoved(ws, room, ids, store)
        for (room in result.cacheDropped) dropPreview(ws, room)
        for (room in result.evicted) onEvicted(ws, room)
    }
    suspend fun onRemoved(ws: String, room: String, ids: Collection<String>, store: WorkspaceStore) {
        if (ids.isEmpty()) return
        val changed = synchronized(lock) {
            val key = previewKey(ws, room)
            fetchedNewest[key]?.takeIf { it.id in ids && !it.redacted }
                ?.let { fetchedNewest[key] = it.copy(text = null, mentions = emptyList(), redacted = true) } != null
        }
        if (changed) bump()
        val noticed = store.read { if (getRoom(ws, room) != null) noticesForRoom(ws, room).map { it.message }.toSet() else emptySet() }
        val entry = synchronized(lock) { shown[ChatAlertRules.roomKey(ws, room)] }
        if (ids.any { it in noticed || (entry != null && it in entry.messages) }) takeBack(ws, room, store, summary = false)
    }
    fun onEvicted(ws: String, room: String) {
        dropPreview(ws, room); forget(ws, room)
        sink.hide(ChatAlertRules.roomKey(ws, room))
    }
    // Unless a newer reset replaced it. Unsaved, the next start takes the alerts back again, which shows nothing new.
    private suspend fun clearResetMarker(store: WorkspaceStore, ws: String, value: String) {
        try { store.tx { if (getMeta(FeedApplier.alertsResetKey(ws)) == value) deleteMeta(FeedApplier.alertsResetKey(ws)) } } catch (e: WorkspaceError) {}
    }
    private fun dropPreview(ws: String, room: String) { if (synchronized(lock) { fetchedNewest.remove(previewKey(ws, room)) != null }) bump() }
    fun onReset(ws: String) = dropWorkspace(ws); fun onWorkspaceGone(ws: String) = dropWorkspace(ws)
    fun clear() {
        synchronized(lock) {
            shown.clear(); settled.clear()
            fetchedNewest.clear()
        }
        bump(); sink.hideAll(ChatAlertRules.PREFIX)
    }
    private fun dropWorkspace(ws: String) {
        synchronized(lock) {
            shown.entries.removeAll { it.value.ws == ws }
            settled += ws
            fetchedNewest.keys.removeAll { it.startsWith(previewKey(ws, "")) }
        }
        bump(); sink.hideAll(ChatAlertRules.workspacePrefix(ws))
    }
    private fun silenced(ws: String, room: RoomRow) = ChatAlertRules.silenced(enabled(), room.muted, onScreen(ws, room.id))
    private fun WireEvent.asEvent() = Event(seq, id, kind, actor, at, root, text, mentions, redacted)
    private fun WorkspaceStore.StoreTx.noticedRooms(ws: String) = sql.query("SELECT DISTINCT room FROM notice WHERE ws = ?", ws) { it.text(0) }
    private suspend fun qualifies(store: WorkspaceStore, ws: String, e: Event, room: RoomRow, ctx: Ctx,
        roots: Map<String, String> = emptyMap()): Boolean {
        if (!e.isMessage) return false
        val dm = room.kind == RoomKind.DM.wire
        // The thread starter matters only for a channel reply without a mention: from its page ([roots]), else the cache.
        val needsRoot = e.root != null && !dm && e.actor != ctx.me && e.mentions.none { it.actor == ctx.me }
        val rootActor = if (needsRoot) roots[e.root] ?: store.read {
            sql.query("SELECT actor FROM event WHERE ws = ? AND id = ? AND room = ? AND root IS NULL", ws, e.root, room.id) { it.text(0) }
                .firstOrNull()
        } else null
        return ChatAlertRules.qualifies(e.actor, e.text, e.mentions, e.redacted, dm, ctx.me, ctx.blocked, e.root, rootActor)
    }
    // Empty when the cache holds every event after [after] and none to show; null when it can't tell.
    private suspend fun cached(store: WorkspaceStore, ws: String, room: RoomRow, after: Long, ctx: Ctx): List<Event>? {
        if (room.hi == null || room.hi < room.head) return null
        val rows = store.read { eventsFrom(ws, room.id, after + 1, Int.MAX_VALUE) }
            .filter { it.seq <= room.head && qualifies(store, ws, it, room, ctx) }
        if (rows.isNotEmpty()) return rows.takeLast(ChatAlertRules.LINES)
        val lo = room.lo ?: return null
        return if (lo <= maxOf(after + 1, room.floor)) emptyList() else null
    }
    private suspend fun fetched(store: WorkspaceStore, ws: String, page: EventPage, room: RoomRow, after: Long, ctx: Ctx): List<Event>? {
        val gone = store.read { page.events.filter { it.isMessage && hasTombstone(ws, it.id) }.mapTo(HashSet()) { it.id } }
        val roots = page.events.filter { it.kind == WireEvent.MESSAGE_POSTED && it.root == null }.associate { it.id to it.actor }
        val lines = page.events.filter { it.seq > after && it.seq <= room.head && it.id !in gone }.map { it.asEvent() }
            .filter { qualifies(store, ws, it, room, ctx, roots = roots) }.takeLast(ChatAlertRules.LINES)
        if (lines.isNotEmpty()) return lines
        return if (!page.more || (page.events.isNotEmpty() && page.events.first().seq <= after + 1)) emptyList() else null
    }
    // The revision is checked under the lock: a reset raises it before its onReset clears the previews under the same lock.
    private suspend fun keepNewest(store: WorkspaceStore, ws: String, room: RoomRow, page: EventPage, rev: Long) {
        val newest = page.events.filter { it.kind == WireEvent.MESSAGE_POSTED && it.seq <= room.head }.maxByOrNull { it.seq } ?: return
        if (store.read { hasTombstone(ws, newest.id) }) return
        val event = newest.asEvent()
        val kept = synchronized(lock) {
            val key = previewKey(ws, room.id)
            val kept = fetchedNewest[key]
            (store.revision(ws) == rev && (kept == null || kept.seq < event.seq)).also { if (it) fetchedNewest[key] = event }
        }
        if (kept) bump()
    }
    private fun suffixed(base: String, ctx: Ctx) = if (ctx.suffix != null) "$base · ${ctx.suffix}" else base
    private suspend fun mark(store: WorkspaceStore, ws: String, room: RoomRow, rev: Long) =
        store.tx { if (revision(ws) == rev) markNotified(ws, room.id, room.head) }
    private fun WorkspaceStore.StoreTx.markNotified(ws: String, room: String, head: Long) {
        val r = getRoom(ws, room) ?: return
        if (r.notified < head) setRoomFields(ws, room, mapOf("notified" to head))
    }
    private suspend fun alert(store: WorkspaceStore, ws: String, room: RoomRow, messages: List<Event>, ctx: Ctx, rev: Long): Boolean {
        val w = words(); val key = ChatAlertRules.roomKey(ws, room.id)
        val current = store.tx {
            if (revision(ws) != rev) return@tx false
            markNotified(ws, room.id, room.head); deleteNotices(ws, room.id)
            addNotices(ws, room.id, messages.map { Notice(it.id, it.seq) })
            true
        }
        if (!current) return false
        synchronized(lock) { shown[key] = Shown(ws, room.id, messages.mapTo(HashSet()) { it.id }, HashSet()) }
        val lines = messages.map { m ->
            AlertLine(m.id, m.seq, m.at, w.names.display(ctx.members[m.actor]), ChatAlertRules.alertText(m.text.orEmpty(), m.mentions),
                reply = m.root != null)
        }
        val dm = room.kind == RoomKind.DM.wire
        sink.show(ChatAlert(key = key, ws = ws, room = room.id, seq = messages.last().seq,
            title = suffixed(if (dm) w.names.dmTitle(room.participants, ctx.members, ctx.me) else "#${room.name.orEmpty()}", ctx),
            me = ctx.myName, group = !dm || (room.participants?.distinct()?.size ?: 0) > 2, lines = lines,
            body = lines.joinToString("\n") { if (it.reply) w.reply(it.author, it.text) else w.line(it.author, it.text) }, workspace = ctx.suffix))
        return withdrawIfStale(store, ws, key, rev)
    }
    // A reset between the transaction and the post raised the revision before its onReset hid the workspace's alerts.
    private fun withdrawIfStale(store: WorkspaceStore, ws: String, key: String, rev: Long): Boolean {
        if (store.revision(ws) == rev) return true
        synchronized(lock) { shown.remove(key) }; sink.hide(key)
        return false
    }
    private suspend fun summarize(store: WorkspaceStore, ws: String, rooms: List<RoomRow>, ctx: Ctx, rev: Long) {
        val w = words(); val key = ChatAlertRules.summaryKey(ws)
        val current = store.tx {
            if (revision(ws) != rev) return@tx false
            for (r in rooms) markNotified(ws, r.id, r.head)
            true
        }
        if (!current) return
        val count = synchronized(lock) {
            val entry = shown.getOrPut(key) { Shown(ws, null, emptySet(), HashSet()) }
            entry.rooms += rooms.map { it.id }
            settled += ws
            entry.rooms.size
        }
        sink.show(ChatAlert(key = key, ws = ws, room = rooms.first().id, seq = rooms.first().head, title = suffixed(w.summaryTitle(), ctx),
            me = ctx.myName, group = true, lines = emptyList(), body = w.summaryBody(count), summary = true))
        withdrawIfStale(store, ws, key, rev)
    }
    private fun forget(ws: String, room: String, summary: Boolean = true): Boolean {
        var hideSummary = false
        val had = synchronized(lock) {
            val had = shown.remove(ChatAlertRules.roomKey(ws, room)) != null
            val entry = if (summary) shown[ChatAlertRules.summaryKey(ws)] else null
            if (entry != null && entry.rooms.remove(room) && entry.rooms.isEmpty()) { shown.remove(ChatAlertRules.summaryKey(ws)); hideSummary = true }
            had
        }
        if (hideSummary) sink.hide(ChatAlertRules.summaryKey(ws))
        return had
    }
    private suspend fun takeBack(ws: String, room: String, store: WorkspaceStore, force: Boolean = false, summary: Boolean = true) {
        val had = forget(ws, room, summary)
        val deleted = try { store.tx { getRoom(ws, room) != null && deleteNotices(ws, room).isNotEmpty() } } catch (e: WorkspaceError) { false }
        if (had || deleted || force) sink.hide(ChatAlertRules.roomKey(ws, room))
    }
    private suspend fun takeBackRead(ws: String, store: WorkspaceStore) {
        val rooms = LinkedHashSet<String>(store.read { noticedRooms(ws) })
        synchronized(lock) { for (entry in shown.values) if (entry.ws == ws) { entry.room?.let { rooms += it }; rooms += entry.rooms } }
        for (room in rooms) {
            val row = store.read { getRoom(ws, room) }
            if (row == null || ChatAlertRules.readTo(row)) takeBack(ws, room, store, force = row == null)
        }
    }
    // A summary from before this process started goes once no room of the workspace could still stand behind it.
    private suspend fun settleSummary(ws: String, store: WorkspaceStore) {
        if (synchronized(lock) { ws in settled }) return
        val waiting = store.read {
            val alerted = noticedRooms(ws).toHashSet()
            listRooms(ws).any { r ->
                r.id !in alerted && !r.muted && !ChatAlertRules.readTo(r) && (if (r.kind == RoomKind.DM.wire) r.unread > 0 else r.mentions > 0)
            }
        }
        if (waiting) return
        synchronized(lock) { if (!settled.add(ws)) return }
        sink.hide(ChatAlertRules.summaryKey(ws))
    }
}
class ChatNotifier(context: Context) : ChatAlertSink, ChatAlertWords {
    private val context = context.applicationContext
    override val names: ChatNames get() = chatNames(ResourceStrings(context.resources))
    override fun line(name: String, text: String): String = context.getString(R.string.chat_notify_body, name, text)
    override fun reply(name: String, text: String): String = context.getString(R.string.chat_notify_reply, name, text)
    override fun replier(name: String): String = context.getString(R.string.chat_notify_replied, name)
    override fun summaryTitle(): String = context.getString(R.string.chat_notify_summary_title)
    override fun summaryBody(count: Int): String = context.resources.getQuantityString(R.plurals.chat_notify_summary_body, count, count)
    private fun allowed(): Boolean = NotificationPermission.granted(context) && NotificationManagerCompat.from(context).areNotificationsEnabled()
    override fun show(alert: ChatAlert) {
        if (!allowed()) return
        val open = Intent(context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra(MainActivity.EXTRA_WORKSPACE_ID, alert.ws).putExtra(MainActivity.EXTRA_ROOM_ID, alert.room)
            .putExtra(MainActivity.EXTRA_SEQ, alert.seq)
        val pending =
            PendingIntent.getActivity(context, alert.key.hashCode(), open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val builder = NotificationCompat.Builder(context, Notifications.CHANNEL_CHAT)
            .setSmallIcon(R.drawable.ic_stat_rukoo).setContentTitle(alert.title)
            .setContentText(alert.body.substringAfterLast('\n')).setContentIntent(pending).setAutoCancel(true)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE).setGroup(GROUP_PREFIX + alert.ws)
        if (alert.summary || alert.lines.isEmpty()) builder.setStyle(NotificationCompat.BigTextStyle().bigText(alert.body)) else {
            val style = NotificationCompat.MessagingStyle(Person.Builder().setName(alert.me.ifEmpty { " " }).build())
                .setConversationTitle(if (alert.group) alert.title else null).setGroupConversation(alert.group)
            if (!alert.group && alert.workspace != null) builder.setSubText(alert.workspace)
            // A reply's sender reads "Name replied", so the collapsed line is "Name replied: text" (issue #376).
            for (l in alert.lines) style.addMessage(l.text, l.at, Person.Builder().setName(if (l.reply) replier(l.author) else l.author).build())
            builder.setStyle(style)
        }
        try {
            NotificationManagerCompat.from(context).notify(alert.key, NOTIFICATION_ID, builder.build())
        } catch (_: SecurityException) {} // The permission went away between the check and the post.
    }
    override fun hide(key: String) { NotificationManagerCompat.from(context).cancel(key, NOTIFICATION_ID) }
    override fun hideAll(prefix: String) {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        for (tag in active(prefix)) manager.cancel(tag, NOTIFICATION_ID)
    }
    override fun active(prefix: String): List<String> {
        val manager = context.getSystemService(NotificationManager::class.java) ?: return emptyList()
        val posted = try { manager.activeNotifications.orEmpty() } catch (_: RuntimeException) { return emptyList() }
        return posted.mapNotNull { n -> n.tag?.takeIf { it.startsWith(prefix) && n.id == NOTIFICATION_ID } }
    }
    companion object { const val NOTIFICATION_ID = 7001; private const val GROUP_PREFIX = "chat:" }
}
