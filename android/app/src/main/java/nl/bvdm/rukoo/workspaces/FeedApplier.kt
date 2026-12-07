package nl.bvdm.rukoo.workspaces

import kotlin.math.roundToLong
import nl.bvdm.rukoo.core.Clock
import nl.bvdm.rukoo.core.RukooJson

data class PageResult(val changed: Set<String> = emptySet(), val evicted: List<String> = emptyList(), val cacheDropped: Set<String> = emptySet(),
    val droppedSends: Map<String, Int> = emptyMap(), val appendedRoom: String? = null, val appended: List<Event> = emptyList(),
    val removed: Map<String, List<String>> = emptyMap(), val redacted: Map<String, List<String>> = emptyMap(), val pass: Boolean = false,
    val partial: Boolean = false, val reset: Boolean = false, val rebased: Boolean = false)
data class RestoreResult(val restored: Boolean, val keyChanged: Boolean, val marked: Int, val dropped: PageResult? = null,
    val stale: Boolean = false, val superseded: Boolean = false, val revision: Long? = null)
data class StartOverResult(val marked: Int, val dropped: PageResult)
/** Where an events page goes in a room's one range: NEWEST replaces it (no cache, or far behind), FORWARD after `hi`, BACKWARD before `lo`. */
enum class HistoryMode { NEWEST, FORWARD, BACKWARD }
data class HistoryResult(val stored: List<Event>, val removed: List<String>, val merged: Boolean = true)
class FeedApplier(private val store: WorkspaceStore, private val clock: Clock = Clock.System, private val timing: SyncTiming = SyncTiming()) {
    suspend fun apply(ws: String, page: FeedPage, sentCursor: String?, active: String? = null, revision: Long? = null): PageResult? = store.tx {
        val row = getWs(ws) ?: return@tx null
        if (row.state != STATE_OK || row.cursor != sentCursor || (revision != null && revision(ws) != revision)) return@tx null
        val out = Collect()
        when {
            !row.passing -> incremental(ws, page, active, out)
            page.more -> passPage(ws, page, sentCursor, out)
            else -> install(ws, page, sentCursor, row.fresh, out)
        }
        out.result()
    }
    // §3.6 "An incremental page": rooms, evictions, the open room's inline events, directory flags, the cursor.
    private fun WorkspaceStore.StoreTx.incremental(ws: String, page: FeedPage, active: String?, out: Collect) {
        for (c in page.changes) applyRoom(ws, c, out)
        val listed = page.changes.mapTo(HashSet()) { it.conversation }
        for (id in page.evictions) {
            val sends = if (id in listed) -1 else deleteRoom(ws, id)
            if (sends >= 0) { out.dropped[id] = sends; out.evicted += id }
        }
        appendInline(ws, active, page.inlineEvents, out)
        markStale(ws, page.directory); updateWs(ws, mapOf("cursor" to page.next))
    }
    private fun WorkspaceStore.StoreTx.passPage(ws: String, page: FeedPage, sentCursor: String?, out: Collect) {
        stagePass(ws, page, sentCursor)
        for (c in page.changes) {
            putPassRoom(ws, c)
            if (getRoom(ws, c.conversation) != null) {
                applyRemovals(ws, c, out, noticesBelow(ws, c.conversation, c.floor) + applyFloor(ws, c.conversation, c.floor))
            } else if (c.removed.isNotEmpty()) addTombstones(ws, c.removed)
        }
        markStale(ws, page.directory); updateWs(ws, mapOf("cursor" to page.next))
        out.partial = true
    }
    private fun WorkspaceStore.StoreTx.install(ws: String, page: FeedPage, sentCursor: String?, fresh: Boolean, out: Collect) {
        stagePass(ws, page, sentCursor)
        for (c in page.changes) putPassRoom(ws, c)
        val rooms = listPassRooms(ws)
        val keep = rooms.mapTo(HashSet()) { it.conversation }
        for (r in listRooms(ws)) if (r.id !in keep) { out.dropped[r.id] = deleteRoom(ws, r.id); out.evicted += r.id }
        val rebase = getMeta(rebaseKey(ws)) != null
        for (c in rooms) {
            applyRoom(ws, c, out)
            // applyRoom recounted the badges from the old readLocal; with readLocal back at read the server's stand.
            if (rebase) setRoomFields(ws, c.conversation,
                mapOf("readLocal" to c.read, "readSent" to c.read, "notified" to c.read, "unread" to c.unread, "mentions" to c.mentions))
        }
        if (rebase) { deleteMeta(rebaseKey(ws)); out.rebased = true }
        if (fresh) for (r in listRooms(ws)) if (r.notified < r.head) setRoomFields(ws, r.id, mapOf("notified" to r.head))
        markStale(ws, page.directory); updateWs(ws, mapOf("cursor" to page.next, "passing" to false, "fresh" to false))
        clearPass(ws); pruneTombstones(ws, clock.now() - timing.tombstoneMs)
        out.pass = true
    }
    private fun WorkspaceStore.StoreTx.stagePass(ws: String, page: FeedPage, sentCursor: String?) {
        if (sentCursor == null) clearPass(ws)
        if (page.evictions.isEmpty()) return
        val listed = page.changes.mapTo(HashSet()) { it.conversation }
        for (id in page.evictions) if (id !in listed) deletePassRoom(ws, id)
    }
    private fun WorkspaceStore.StoreTx.applyRoom(ws: String, c: Change, out: Collect) {
        val below = noticesBelow(ws, c.conversation, c.floor)
        val up = upsertRoom(ws, c)
        if (up.grantChanged) out.cacheDropped += c.conversation
        applyRemovals(ws, c, out, below + up.dropped)
        recount(ws, c.conversation); out.changed += c.conversation
    }
    // The IDs in removed get a tombstone and lose their text; removedMore drops the room's cache whole. It also raises the
    // revision: the IDs it couldn't list get no tombstone, so an events page or alert fetch that started before it would write
    // their text back (applyHistory, ChatAlertEngine). A grant change needs no bump: applyHistory drops a page from another grant.
    private fun WorkspaceStore.StoreTx.applyRemovals(ws: String, c: Change, out: Collect, alsoGone: List<String>) {
        val room = c.conversation
        val gone = ArrayList(alsoGone)
        if (c.removed.isNotEmpty()) {
            addTombstones(ws, c.removed); out.redacted(redact(ws, c.removed))
            gone += c.removed
        }
        if (c.removedMore && getRoom(ws, room) != null) {
            gone += eventsFrom(ws, room, 0, Int.MAX_VALUE).filter { it.isMessage }.map { it.id }
            gone += noticesForRoom(ws, room).map { it.message }
            dropRoomCache(ws, room); bumpRevision(ws)
            out.cacheDropped += room
        }
        out.removed(room, gone)
    }
    private fun WorkspaceStore.StoreTx.appendInline(ws: String, active: String?, events: List<WireEvent>, out: Collect) {
        if (active == null || events.isEmpty()) return
        val room = getRoom(ws, active) ?: return
        if (!(if (room.hi != null) events.first().seq == room.hi + 1 else events.last().seq == room.head)) return
        val stored = appendEvents(ws, active, events, Int.MAX_VALUE)
        val targets = events.filter { it.kind == WireEvent.MESSAGE_REDACTED && it.target != null }.map { it.target!! }
        if (targets.isNotEmpty()) { out.redacted(mapOf(active to targets)); out.removed(active, targets) }
        recount(ws, active)
        out.appendedRoom = active; out.appended = stored
        out.changed += active
    }
    private fun WorkspaceStore.StoreTx.markStale(ws: String, d: Directory) {
        val flags = listOf("membersStale" to d.members, "channelsStale" to d.channels, "blocksStale" to d.blocks).filter { it.second }
        if (flags.isNotEmpty()) updateWs(ws, flags.associate { it.first to true })
    }
    suspend fun reset(ws: String): PageResult = store.tx { resetTx(ws) }
    suspend fun reset(ws: String, revision: Long): PageResult? = store.tx { if (revision(ws) != revision) null else resetTx(ws) }
    private fun WorkspaceStore.StoreTx.resetTx(ws: String): PageResult {
        bumpRevision(ws)
        return dropBodies(ws).also { clearPass(ws); updateWs(ws, mapOf("cursor" to null, "passing" to true)) }
    }
    // A pass from the start lists no removals, so before one that follows a 410, Start over or a new key the workspace's cached
    // events and notice rows go: a message removed meanwhile must not keep its text (§3.6, §3.10, §3.14). Rooms, read positions,
    // drafts, mute and the outbox stay. Every room counts as changed, with all its alerts to take back, as a reset.
    private fun WorkspaceStore.StoreTx.dropBodies(ws: String): PageResult {
        val out = Collect()
        for (r in listRooms(ws)) { out.removed(r.id, deleteNotices(ws, r.id).map { it.message }); out.changed += r.id }
        deleteWsEvents(ws)
        // A process that dies before the alert engine took the alerts back leaves this marker for the next start (reconcile).
        setMeta(alertsResetKey(ws), revision(ws).toString())
        return out.result().copy(reset = true)
    }
    suspend fun quarantine(ws: String, revision: Long? = null): Boolean = store.tx {
        if (getWs(ws) == null || (revision != null && revision(ws) != revision)) return@tx false
        bumpRevision(ws); updateWs(ws, mapOf("state" to STATE_QUARANTINED))
        deleteWsEvents(ws)
        for (r in listRooms(ws)) if (r.unread != 0 || r.mentions != 0) setRoomFields(ws, r.id, mapOf("unread" to 0, "mentions" to 0))
        true
    }
    suspend fun startOver(ws: String): StartOverResult = store.tx {
        if (getWs(ws) == null) throw WorkspaceError("not_found", scope = "workspace")
        bumpRevision(ws)
        val dropped = dropBodies(ws)
        updateWs(ws, mapOf("state" to STATE_OK, "cursor" to null, "passing" to true)); clearPass(ws)
        StartOverResult(markLookup(ws, null), dropped)
    }
    suspend fun restore(ws: String, details: WorkspaceDetails, t0: Long, t1: Long, revision: Long? = null,
        newest: (() -> Boolean)? = null): RestoreResult = store.tx {
        val row = getWs(ws) ?: return@tx RestoreResult(restored = false, keyChanged = false, marked = 0)
        // A dropped answer still measures the clock, as on the desktop: the server's time is good whatever came since.
        val offset = (details.workspace.time - (t0 + t1) / 2.0).roundToLong().toString()
        fun setClock() { setMeta(META_CLOCK_OFFSET, offset); setMeta(META_CLOCK_AT, t1.toString()) }
        if (revision != null && revision(ws) != revision) { setClock(); return@tx RestoreResult(false, false, 0, stale = true) }
        if (newest != null && !newest()) { setClock(); return@tx RestoreResult(false, false, 0, superseded = true) }
        val w = details.workspace
        val restored = row.generation != null && row.generation != w.generation
        val keyChanged = !restored && row.keyId != null && row.keyId != w.keyId
        var marked = 0
        var dropped: PageResult? = null
        if (restored || keyChanged) {
            bumpRevision(ws); dropped = dropBodies(ws)
            clearPass(ws)
            updateWs(ws, if (restored) mapOf("cursor" to null, "passing" to true, "generation" to w.generation)
                else mapOf("cursor" to null, "passing" to true))
        }
        if (restored) {
            marked = markLookup(ws, row.generation)
            // Zeroed so ReadFlusher can't report an old-generation position and a staged room's upsert can't keep one; the
            // install takes them from the restored feed.
            sql.exec("UPDATE room SET read = 0, readLocal = 0, readSent = 0, notified = 0 WHERE ws = ?", ws)
            setMeta(rebaseKey(ws), "1")
        }
        updateWs(ws, mapOf("name" to w.name, "role" to details.me.role, "me" to details.me.id, "myName" to details.me.name,
            "generation" to w.generation, "keyId" to w.keyId,
            "limits" to RukooJson.encodeToString(WorkspaceLimits.serializer(), w.limits),
            "retention" to RukooJson.encodeToString(WorkspaceRetention.serializer(), w.retention)))
        setClock()
        RestoreResult(restored, keyChanged, marked, dropped, revision = revision(ws))
    }
    suspend fun removeWorkspace(ws: String): Boolean {
        // A cache that can't be read is hidden all the same, so nothing shows it once it can.
        val there = try { store.read { getWs(ws) != null } } catch (e: WorkspaceError) { true }
        if (!there) return false
        store.hideWs(ws); store.deleteHidden()
        return true
    }
    suspend fun park(ws: String): Boolean = store.tx { bumpRevision(ws); updateWs(ws, mapOf("state" to STATE_UPGRADE)) }
    suspend fun applyHistory(ws: String, room: String, grant: String, page: EventPage, mode: HistoryMode,
        max: Int = Int.MAX_VALUE, revision: Long? = null): HistoryResult? = store.tx {
        if (revision != null && revision(ws) != revision) return@tx null
        val r = getRoom(ws, room) ?: return@tx null
        if (r.grantId != grant) return@tx null
        val head = maxOf(r.head, page.head); val floor = maxOf(r.floor, page.floor)
        if (head != r.head || floor != r.floor) setRoomFields(ws, room, mapOf("head" to head, "floor" to floor))
        val removed = noticesBelow(ws, room, floor) + applyFloor(ws, room, floor)
        val events = page.events.filter { it.seq >= floor }
        val now = getRoom(ws, room)!!
        val unmerged = HistoryResult(emptyList(), removed, merged = false)
        val stored: List<Event> = when (mode) {
            HistoryMode.NEWEST -> { dropRoomCache(ws, room); prependEvents(ws, room, events) }
            HistoryMode.FORWARD -> {
                val hi = now.hi ?: return@tx unmerged
                val after = events.filter { it.seq > hi }
                if (after.isNotEmpty() && after.first().seq != hi + 1) return@tx unmerged
                appendEvents(ws, room, after, max)
            }
            HistoryMode.BACKWARD -> {
                val lo = now.lo ?: return@tx unmerged
                val before = events.filter { it.seq < lo }
                if (before.isNotEmpty() && before.last().seq != lo - 1) return@tx unmerged
                prependEvents(ws, room, before)
            }
        }
        recount(ws, room)
        HistoryResult(stored, removed)
    }
    private fun WorkspaceStore.StoreTx.noticesBelow(ws: String, room: String, floor: Long): List<String> =
        noticesForRoom(ws, room).filter { it.seq < floor }.map { it.message }
    private class Collect {
        val changed = LinkedHashSet<String>(); val evicted = ArrayList<String>()
        val cacheDropped = LinkedHashSet<String>(); val dropped = LinkedHashMap<String, Int>()
        var appendedRoom: String? = null; var appended: List<Event> = emptyList()
        private val removed = LinkedHashMap<String, LinkedHashSet<String>>()
        private val redacted = LinkedHashMap<String, LinkedHashSet<String>>()
        var pass = false; var partial = false
        var rebased = false
        fun removed(room: String, ids: Collection<String>) { if (ids.isNotEmpty()) removed.getOrPut(room) { LinkedHashSet() }.addAll(ids) }
        fun redacted(map: Map<String, List<String>>) {
            for ((room, ids) in map) if (ids.isNotEmpty()) redacted.getOrPut(room) { LinkedHashSet() }.addAll(ids)
        }
        fun result() = PageResult(changed = changed.toSet(), evicted = evicted.toList(), cacheDropped = cacheDropped.toSet(),
            droppedSends = dropped.toMap(), appendedRoom = appendedRoom, appended = appended, removed = removed.mapValues { it.value.toList() },
            redacted = redacted.mapValues { it.value.toList() }, pass = pass, partial = partial, rebased = rebased)
    }
    companion object {
        const val STATE_OK = "ok"; const val STATE_QUARANTINED = "quarantined"
        const val STATE_UPGRADE = "upgrade"; fun rebaseKey(ws: String) = "rebase:$ws"
        const val META_CLOCK_OFFSET = "clockOffset"; const val META_CLOCK_AT = "clockAt"
        const val META_ALERTS_RESET = "alertsReset:"; fun alertsResetKey(ws: String) = "$META_ALERTS_RESET$ws"
        // Checking answers: the whole answer is refused when one field isn't what the protocol says. What one answer may hold
        // (server/src/workspace.js): 100 rooms and evictions together, 64 removed IDs per room, 20 inline events, 100 events per
        // page, 8 people in a DM. The server keeps names to 80 code points; 200 UTF-16 units leaves room and refuses nonsense.
        private const val FEED_ROWS = 100; private const val REMOVED_IDS = 64
        private const val INLINE_EVENTS = 20; private const val EVENTS_PAGE = 100
        private const val DM_PEOPLE = 8; private const val BADGE_CAP = 100
        private const val NAME_UNITS = 200
        private val CURSOR = Regex("^[A-Za-z0-9_-]{1,400}$"); private val GENERATION = Regex("^[A-Za-z0-9_-]{22}$")
        private val KEY_ID = Regex("^[A-Za-z0-9_-]{1,64}$"); private val EVENT_KIND = Regex("^[a-z]+(\\.[a-z_]+)+$")
        private val ROOM_ROLES = setOf("manager", "member"); private val CLOSED_REASONS = setOf("left", "ineligible", "closed")
        private val MEMBER_ROLES = setOf("owner", "admin", "member", "guest")
        private fun need(ok: Boolean, where: String) { if (!ok) throw WorkspaceError("server", message = "the answer is malformed at $where") }
        private fun name(s: String?, where: String) = need(s != null && s.isNotEmpty() && s.length <= NAME_UNITS && Utf8Offsets.isWellFormed(s), where)
        private fun ids(list: List<String>, pattern: Regex, where: String, max: Int, min: Int = 0) {
            need(list.size in min..max, where); need(list.all { pattern.matches(it) }, where)
            need(list.toSet().size == list.size, where)
        }
        fun check(page: FeedPage) {
            ids(page.evictions, WorkspaceIds.CONVERSATION, "changes.evictions", FEED_ROWS)
            need(page.changes.size + page.evictions.size <= FEED_ROWS, "changes.changes")
            need(page.changes.map { it.conversation }.toSet().size == page.changes.size, "changes.changes")
            page.changes.forEachIndexed { i, c -> check(c, "changes.changes[$i]") }
            checkEvents(page.inlineEvents, "changes.inlineEvents", INLINE_EVENTS)
            need(CURSOR.matches(page.next), "changes.next")
        }
        fun check(c: Change, where: String = "room") {
            need(WorkspaceIds.isConversation(c.conversation), "$where.conversation"); need(c.kind == "channel" || c.kind == "dm", "$where.kind")
            if (c.kind == "dm") {
                need(c.name.isNullOrEmpty(), "$where.name"); need(c.visibility == "dm", "$where.visibility")
                ids(c.participants ?: emptyList(), WorkspaceIds.MEMBER, "$where.participants", DM_PEOPLE, 2)
                need(c.startedBy == null || WorkspaceIds.isMember(c.startedBy), "$where.startedBy")
                need(c.closedReason == null || c.closedReason in CLOSED_REASONS, "$where.closedReason")
                need(c.archived == (c.closedReason != null), "$where.closedReason")
            } else {
                name(c.name, "$where.name")
                need(c.visibility == "workspace" || c.visibility == "private", "$where.visibility")
            }
            need(WorkspaceIds.GRANT.matches(c.grant), "$where.grant"); need(c.role in ROOM_ROLES, "$where.role")
            need(c.members >= 0, "$where.members"); need(c.agents >= 0, "$where.agents")
            need(c.head >= 0, "$where.head"); need(c.floor >= 0, "$where.floor")
            need(c.lastAt == null || c.lastAt >= 0, "$where.lastAt"); need(c.read in 0..c.head, "$where.read")
            need(c.unread in 0..BADGE_CAP, "$where.unread"); need(c.mentions in 0..BADGE_CAP, "$where.mentions")
            ids(c.removed, WorkspaceIds.EVENT, "$where.removed", REMOVED_IDS)
        }
        fun check(page: EventPage) {
            checkEvents(page.events, "events.events", EVENTS_PAGE)
            need(page.head >= 0, "events.head"); need(page.floor >= 0, "events.floor")
        }
        fun check(details: WorkspaceDetails, ws: String) {
            val w = details.workspace
            need(w.id == ws, "workspace.workspace.id"); name(w.name, "workspace.workspace.name")
            need(GENERATION.matches(w.generation), "workspace.workspace.generation")
            need(w.keyId == null || KEY_ID.matches(w.keyId), "workspace.workspace.keyId"); need(w.time >= 0, "workspace.workspace.time")
            need(WorkspaceIds.isMember(details.me.id), "workspace.me.id"); need(details.me.role in MEMBER_ROLES, "workspace.me.role")
        }
        private fun checkEvents(events: List<WireEvent>, where: String, max: Int) {
            need(events.size <= max, where)
            var last = 0L
            events.forEachIndexed { i, e ->
                check(e, "$where[$i]"); need(e.seq > last, "$where[$i].seq")
                last = e.seq
            }
        }
        fun check(e: WireEvent, where: String = "event") {
            need(e.kind.length <= 40 && EVENT_KIND.matches(e.kind), "$where.kind"); need(e.seq >= 1, "$where.seq")
            need(WorkspaceIds.isEvent(e.id), "$where.id"); need(WorkspaceIds.isMember(e.actor), "$where.actor")
            need(e.at >= 0, "$where.at")
            when (e.kind) {
                WireEvent.MESSAGE_POSTED -> {
                    need(e.root == null || WorkspaceIds.isEvent(e.root), "$where.root")
                    need(e.trigger == null || WorkspaceIds.isEvent(e.trigger), "$where.trigger"); need(e.depth == null || e.depth >= 1, "$where.depth")
                    need(e.origin == null || WorkspaceIds.isMember(e.origin), "$where.origin")
                    if (e.redacted) need(e.text == null && e.mentions.isEmpty(), "$where.redacted") else {
                        val text = e.text
                        val ok = text != null && text.isNotEmpty() && Utf8Offsets.isWellFormed(text) && Utf8Offsets.utf8Length(text) <= TEXT_BYTES
                        need(ok, "$where.text")
                        need(Utf8Offsets.isValid(text!!, e.mentions), "$where.mentions")
                    }
                }
                WireEvent.MESSAGE_REDACTED -> {
                    need(WorkspaceIds.isEvent(e.target), "$where.target"); need((e.targetSeq ?: 0) >= 1, "$where.targetSeq")
                }
                "channel.created" -> {
                    name(e.name, "$where.name"); need(e.visibility == "workspace" || e.visibility == "private", "$where.visibility")
                }
                "channel.renamed" -> name(e.name, "$where.name")
                "member.joined", "member.left" -> need(WorkspaceIds.isMember(e.member), "$where.member")
                "dm.started" -> ids(e.members ?: emptyList(), WorkspaceIds.MEMBER, "$where.members", DM_PEOPLE, 2)
            }
        }
    }
}
internal fun WorkspaceStore.StoreTx.recount(ws: String, room: String): Boolean {
    val r = getRoom(ws, room) ?: return false
    if (r.readLocal <= r.read) return false
    val badges = if (r.readLocal >= r.head) Badges(0, 0) else {
        if (r.lo == null || r.hi == null || r.lo > r.readLocal + 1 || r.hi < r.head) return false
        countBadges(ws, room, r.readLocal, getWs(ws)?.me ?: return false)
    }
    if (badges == Badges(r.unread, r.mentions)) return false
    setRoomFields(ws, room, mapOf("unread" to badges.unread, "mentions" to badges.mentions))
    return true
}
