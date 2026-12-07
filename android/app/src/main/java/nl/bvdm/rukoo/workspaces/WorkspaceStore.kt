package nl.bvdm.rukoo.workspaces

import kotlinx.coroutines.flow.SharedFlow
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.builtins.serializer
import nl.bvdm.rukoo.core.RukooJson

data class WsRow(val id: String, val name: String, val role: String, val me: String? = null, val myName: String? = null,
    val generation: String? = null, val keyId: String? = null, val limits: String? = null, val retention: String? = null,
    val cursor: String? = null, val passing: Boolean = true, val fresh: Boolean = true, val state: String = "ok",
    val membersStale: Boolean = true, val channelsStale: Boolean = true, val blocksStale: Boolean = true, val membersMore: Boolean = false,
    val syncedAt: Long? = null, val activeAt: Long? = null)
data class RoomRow(val ws: String, val id: String, val kind: String, val name: String?, val visibility: String, val archived: Boolean,
    val closedReason: String?, val participants: List<String>?, val startedBy: String?, val grantId: String, val role: String?,
    val members: Int, val head: Long, val floor: Long, val lastAt: Long?, val read: Long, val readLocal: Long, val readSent: Long,
    val unread: Int, val mentions: Int, val lo: Long?, val hi: Long?, val notified: Long, val muted: Boolean, val agents: Int = 0) {
    val hasCache: Boolean get() = lo != null && hi != null
}
data class OutboxRow(val local: String, val ws: String, val room: String, val actor: String, val grantId: String, val generation: String,
    val text: String, val mentions: List<Mention>, val root: String?, val operationId: String? = null, val state: String = "queued",
    val reason: String? = null, val attempts: Int = 0, val nextAt: Long = 0, val createdAt: Long)
data class DraftRow(val text: String, val mentions: List<Mention>, val at: Long) {
    val draft: Draft get() = Draft(text, mentions)
}
data class Notice(val message: String, val seq: Long)
data class UpsertResult(val row: RoomRow, val inserted: Boolean, val grantChanged: Boolean, val dropped: List<String>)
data class Badges(val unread: Int, val mentions: Int)
/** The cache's queries, mirroring desktop's store.js; each runs inside [tx] or [read], whose block can't suspend (no network call). */
class WorkspaceStore(val db: ChatDb, private val now: () -> Long = System::currentTimeMillis) {
    val changes: SharedFlow<DbChange> get() = db.changes; val lostUnsent: Int get() = db.lostUnsent
    private val revisions = java.util.concurrent.ConcurrentHashMap<String, Long>()
    // Gone workspaces whose rows SQLite hasn't deleted yet, hidden from listWs and getWs as desktop's store.hideWs does; in memory.
    private val hidden: MutableSet<String> = java.util.concurrent.ConcurrentHashMap.newKeySet()
    /** Bumped by the transactions that reset, restore, re-key, start over, quarantine, park or remove (§3.6); recheck it when writing. */
    fun revision(ws: String): Long = revisions[ws] ?: 0L
    fun hideWs(ws: String) { hidden += ws; revisions.merge(ws, 1L, Long::plus) }
    val hasHidden: Boolean get() = hidden.isNotEmpty()
    suspend fun deleteHidden(): Boolean {
        var deleted = false
        for (ws in hidden.toList()) {
            try {
                db.transaction { with(StoreTx(this, now, revisions)) { deleteMeta(FeedApplier.rebaseKey(ws)); deleteWs(ws) } }
                hidden -= ws; deleted = true
            } catch (e: Exception) { if (e is kotlin.coroutines.cancellation.CancellationException) throw e } // full disk or closed cache: stays hidden
        }
        if (deleted) runCatching { db.checkpoint() }
        return hidden.isEmpty()
    }
    suspend fun <T> tx(block: StoreTx.() -> T): T = db.transaction { StoreTx(this, now, revisions, hidden).block() }
    suspend fun <T> read(block: StoreTx.() -> T): T = db.read { StoreTx(this, now, revisions, hidden).block() }
    suspend fun wipe() = db.wipe(); suspend fun close() = db.close()
    class StoreTx internal constructor(val sql: Sql, private val now: () -> Long, private val revisions: MutableMap<String, Long>,
        private val hidden: Set<String> = emptySet()) {
        fun revision(ws: String): Long = revisions[ws] ?: 0L
        /** Raises the revision from inside the transaction that changes the cache's basis; a rollback keeps the bump, which only drops an answer. */
        fun bumpRevision(ws: String) { revisions.merge(ws, 1L, Long::plus) }
        fun getMeta(key: String): String? = sql.one("SELECT value FROM meta WHERE key = ?", key) { it.text(0) }
        fun setMeta(key: String, value: String) {
            sql.exec("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value", key, value)
        }
        fun deleteMeta(key: String) { sql.exec("DELETE FROM meta WHERE key = ?", key) }
        fun listWs(): List<WsRow> =
            sql.query("SELECT $WS_COLUMNS FROM ws ORDER BY id", row = ::wsRow).let { rows -> if (hidden.isEmpty()) rows else rows.filter { it.id !in hidden } }
        fun getWs(id: String): WsRow? = if (id in hidden) null else sql.one("SELECT $WS_COLUMNS FROM ws WHERE id = ?", id, row = ::wsRow)
        fun insertWs(row: WsRow): WsRow {
            sql.exec("""INSERT INTO ws (id, name, role, me, myName, generation, keyId, limits, retention, cursor, passing, fresh, state,
                     membersStale, channelsStale, blocksStale, membersMore, syncedAt, activeAt)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT (id) DO UPDATE SET name = excluded.name, role = excluded.role""",
                row.id, row.name, row.role, row.me, row.myName, row.generation, row.keyId, row.limits, row.retention, row.cursor,
                row.passing, row.fresh, row.state, row.membersStale, row.channelsStale, row.blocksStale, row.membersMore, row.syncedAt, row.activeAt)
            sql.touch(row.id)
            // Not getWs: a hidden workspace the listing names again still has its row.
            return sql.one("SELECT $WS_COLUMNS FROM ws WHERE id = ?", row.id, row = ::wsRow)!!
        }
        private fun changed(count: Int, ws: String, vararg rooms: String): Boolean = (count > 0).also { if (it) sql.touch(ws, *rooms) }
        fun updateWs(id: String, fields: Map<String, Any?>): Boolean = changed(setFields("ws", fields, WS_FIELDS, "id = ?", id), id)
        // Rooms, the pass, tombstones and the directory reference ws; events, the outbox, drafts and notices go with their room.
        fun deleteWs(id: String): Boolean = changed(sql.exec("DELETE FROM ws WHERE id = ?", id), id)
        fun listRooms(ws: String): List<RoomRow> = sql.query("SELECT $ROOM_COLUMNS FROM room WHERE ws = ? ORDER BY id", ws, row = ::roomRow)
        fun getRoom(ws: String, id: String): RoomRow? = sql.one("SELECT $ROOM_COLUMNS FROM room WHERE ws = ? AND id = ?", ws, id, row = ::roomRow)
        // §3.6: a new room comes in uncached with its reads at the server's; another grant empties the cache first; events below floor go.
        fun upsertRoom(ws: String, feed: Change, keepLocal: Boolean = true): UpsertResult {
            val before = getRoom(ws, feed.conversation); val grantChanged = before != null && before.grantId != feed.grant
            if (before != null && (grantChanged || !keepLocal)) dropRoomCache(ws, feed.conversation)
            val local = before != null && keepLocal; val readLocal = if (local) "MAX(room.readLocal, excluded.read)" else "excluded.read"
            val readSent = if (local) "MAX(room.readSent, excluded.read)" else "excluded.read"
            sql.exec("""INSERT INTO room (ws, id, kind, name, visibility, archived, closedReason, participants, startedBy, grantId, role,
                     members, head, floor, lastAt, read, readLocal, readSent, unread, mentions, agents)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                   ON CONFLICT (ws, id) DO UPDATE SET
                     kind = excluded.kind, name = excluded.name, visibility = excluded.visibility, archived = excluded.archived,
                     closedReason = excluded.closedReason, participants = excluded.participants, startedBy = excluded.startedBy,
                     grantId = excluded.grantId, role = excluded.role, members = excluded.members, head = excluded.head,
                     floor = excluded.floor, lastAt = excluded.lastAt, read = excluded.read,
                     readLocal = $readLocal, readSent = $readSent,
                     unread = excluded.unread, mentions = excluded.mentions, agents = excluded.agents""",
                ws, feed.conversation, feed.kind, feed.name, feed.visibility, feed.archived, feed.closedReason,
                feed.participants?.let { RukooJson.encodeToString(STRINGS, it) }, feed.startedBy, feed.grant, feed.role,
                feed.members, feed.head, feed.floor, feed.lastAt, feed.read, feed.read, feed.read, feed.unread, feed.mentions, feed.agents)
            val dropped = applyFloor(ws, feed.conversation, feed.floor); sql.touch(ws, feed.conversation)
            return UpsertResult(getRoom(ws, feed.conversation)!!, before == null, grantChanged, dropped)
        }
        fun setRoomFields(ws: String, id: String, fields: Map<String, Any?>): Boolean =
            changed(setFields("room", fields, ROOM_FIELDS, "ws = ? AND id = ?", ws, id), ws, id)
        fun deleteRoom(ws: String, id: String): Int {
            val sends = sql.long("SELECT COUNT(*) FROM outbox WHERE ws = ? AND room = ?", ws, id).toInt()
            if (sql.exec("DELETE FROM room WHERE ws = ? AND id = ?", ws, id) <= 0) return -1
            sql.touch(ws); return sends
        }
        fun dropRoomCache(ws: String, id: String) {
            sql.exec("DELETE FROM event WHERE ws = ? AND room = ?", ws, id)
            sql.exec("UPDATE room SET lo = NULL, hi = NULL WHERE ws = ? AND id = ?", ws, id); sql.touch(ws, id)
        }
        fun putPassRoom(ws: String, row: Change) {
            sql.exec("INSERT INTO pass_room (ws, id, row) VALUES (?, ?, ?) ON CONFLICT (ws, id) DO UPDATE SET row = excluded.row",
                ws, row.conversation, RukooJson.encodeToString(Change.serializer(), row))
        }
        fun deletePassRoom(ws: String, id: String) { sql.exec("DELETE FROM pass_room WHERE ws = ? AND id = ?", ws, id) }
        fun listPassRooms(ws: String): List<Change> =
            sql.query("SELECT row FROM pass_room WHERE ws = ? ORDER BY id", ws) { RukooJson.decodeFromString(Change.serializer(), it.text(0)) }
        fun clearPass(ws: String) { sql.exec("DELETE FROM pass_room WHERE ws = ?", ws) }
        // A tombstoned message is stored removed, a removed one never gets its text back, a `message.redacted` tombstones its target.
        fun writeEvents(ws: String, room: String, events: List<WireEvent>): List<Event> {
            for (e in events) {
                val removed = e.isMessage && (e.redacted || hasTombstone(ws, e.id)); val keepText = e.isMessage && !removed
                val data = if (e.isMessage && removed) null else e.data()
                sql.exec("""INSERT INTO event (ws, room, seq, id, kind, actor, at, root, text, mentions, data, redacted)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                       ON CONFLICT (ws, room, seq) DO UPDATE SET
                         id = excluded.id, kind = excluded.kind, actor = excluded.actor, at = excluded.at, root = excluded.root,
                         text = CASE WHEN event.redacted = 1 OR excluded.redacted = 1 THEN NULL ELSE excluded.text END,
                         mentions = CASE WHEN event.redacted = 1 OR excluded.redacted = 1 THEN NULL ELSE excluded.mentions END,
                         data = CASE WHEN event.redacted = 1 OR excluded.redacted = 1 THEN NULL ELSE excluded.data END,
                         redacted = MAX(event.redacted, excluded.redacted)""",
                    ws, room, e.seq, e.id, e.kind, e.actor, e.at, e.root, if (keepText) e.text else null,
                    if (keepText) RukooJson.encodeToString(MENTIONS, e.mentions) else null,
                    data?.let { RukooJson.encodeToString(EventData.serializer(), it) }, removed)
                if (e.kind == WireEvent.MESSAGE_REDACTED && e.target != null) { addTombstones(ws, listOf(e.target)); redact(ws, listOf(e.target)) }
            }
            sql.touch(ws, room); return events.mapNotNull { eventAt(ws, room, it.seq) }
        }
        fun appendEvents(ws: String, room: String, events: List<WireEvent>, max: Int = ROOM_CACHE_MAX): List<Event> {
            if (events.isEmpty()) return emptyList()
            val stored = writeEvents(ws, room, events); val (first, last) = events.first().seq to events.last().seq
            sql.exec("UPDATE room SET lo = COALESCE(lo, ?), hi = MAX(COALESCE(hi, ?), ?), head = MAX(head, ?) WHERE ws = ? AND id = ?",
                first, last, last, last, ws, room)
            trimRoom(ws, room, max); return stored.filter { eventAt(ws, room, it.seq) != null }
        }
        fun prependEvents(ws: String, room: String, events: List<WireEvent>): List<Event> {
            if (events.isEmpty()) return emptyList()
            val stored = writeEvents(ws, room, events); val (first, last) = events.first().seq to events.last().seq
            sql.exec("UPDATE room SET lo = MIN(COALESCE(lo, ?), ?), hi = COALESCE(hi, ?), head = MAX(head, ?) WHERE ws = ? AND id = ?",
                first, first, last, last, ws, room)
            return stored
        }
        fun eventsFrom(ws: String, room: String, seq: Long, limit: Int): List<Event> =
            sql.query("SELECT $EVENT_COLUMNS FROM event WHERE ws = ? AND room = ? AND seq >= ? ORDER BY seq LIMIT ?", ws, room, seq, limit, row = ::event)
        fun eventById(ws: String, id: String): Event? = sql.one("SELECT $EVENT_COLUMNS FROM event WHERE ws = ? AND id = ?", ws, id, row = ::event)
        fun roomOfEvent(ws: String, id: String): String? = sql.one("SELECT room FROM event WHERE ws = ? AND id = ?", ws, id) { it.text(0) }
        fun eventAt(ws: String, room: String, seq: Long): Event? =
            sql.one("SELECT $EVENT_COLUMNS FROM event WHERE ws = ? AND room = ? AND seq = ?", ws, room, seq, row = ::event)
        fun lastMessage(ws: String, room: String): Event? = sql.one(
            "SELECT $EVENT_COLUMNS FROM event WHERE ws = ? AND room = ? AND kind = 'message.posted' ORDER BY seq DESC LIMIT 1", ws, room, row = ::event)
        fun rosters(ws: String): Map<String, Long> =
            sql.query("SELECT room, MAX(seq) FROM event INDEXED BY event_roster WHERE ws = ? AND ${ChatDb.ROSTER_EVENTS} GROUP BY room", ws) {
                it.text(0) to it.long(1)
            }.toMap()
        fun roster(ws: String, room: String): Long =
            sql.one("SELECT MAX(seq) FROM event INDEXED BY event_roster WHERE ws = ? AND room = ? AND ${ChatDb.ROSTER_EVENTS}", ws, room) {
                it.longOrNull(0)
            } ?: 0L
        fun replies(ws: String, room: String, root: String): List<Event> =
            sql.query("SELECT $EVENT_COLUMNS FROM event WHERE ws = ? AND room = ? AND root = ? ORDER BY seq", ws, room, root, row = ::event)
        fun repliers(ws: String, room: String, root: String, limit: Int = 3): List<String> = sql.query(
            "SELECT actor FROM event WHERE ws = ? AND room = ? AND root = ? AND kind = 'message.posted' GROUP BY actor ORDER BY MAX(seq) DESC LIMIT ?",
            ws, room, root, limit) { it.text(0) }
        fun applyFloor(ws: String, room: String, floor: Long): List<String> {
            val gone = sql.query("SELECT id FROM event WHERE ws = ? AND room = ? AND seq < ? AND kind = 'message.posted'", ws, room, floor) { it.text(0) }
            val deleted = sql.exec("DELETE FROM event WHERE ws = ? AND room = ? AND seq < ?", ws, room, floor)
            val moved = sql.exec("""UPDATE room SET lo = CASE WHEN hi IS NULL OR hi < ? THEN NULL ELSE MAX(lo, ?) END,
                                   hi = CASE WHEN hi IS NULL OR hi < ? THEN NULL ELSE hi END
                   WHERE ws = ? AND id = ? AND (lo IS NOT NULL AND lo < ? OR hi IS NOT NULL AND hi < ?)""",
                floor, floor, floor, ws, room, floor, floor)
            if (deleted > 0 || moved > 0) sql.touch(ws, room)
            return gone
        }
        fun redact(ws: String, ids: Collection<String>): Map<String, List<String>> {
            val out = LinkedHashMap<String, MutableList<String>>()
            for (id in ids) {
                val (room, was) = sql.one("SELECT room, redacted FROM event WHERE ws = ? AND id = ?", ws, id) { it.text(0) to it.bool(1) } ?: continue
                sql.exec("UPDATE event SET text = NULL, mentions = NULL, data = CASE WHEN kind = 'message.posted' THEN NULL ELSE data END, " +
                    "redacted = 1 WHERE ws = ? AND id = ?", ws, id)
                sql.touch(ws, room); if (!was) out.getOrPut(room) { ArrayList() } += id
            }
            return out
        }
        fun trimRoom(ws: String, room: String, max: Int = ROOM_CACHE_MAX): Int {
            if (sql.long("SELECT COUNT(*) FROM event WHERE ws = ? AND room = ?", ws, room) <= max) return 0
            val cut = sql.long("SELECT seq FROM event WHERE ws = ? AND room = ? ORDER BY seq DESC LIMIT 1 OFFSET ?", ws, room, max - 1)
            val gone = sql.exec("DELETE FROM event WHERE ws = ? AND room = ? AND seq < ?", ws, room, cut)
            sql.exec("UPDATE room SET lo = ? WHERE ws = ? AND id = ?", cut, ws, room); sql.touch(ws, room)
            return gone
        }
        fun deleteWsEvents(ws: String) {
            sql.exec("DELETE FROM event WHERE ws = ?", ws); sql.exec("UPDATE room SET lo = NULL, hi = NULL WHERE ws = ?", ws)
            sql.touch(ws)
        }
        fun countBadges(ws: String, room: String, after: Long, me: String, blocked: Collection<String>? = null): Badges {
            val skip = (blocked ?: listBlocks(ws).map { it.member }).toHashSet()
            val unread = sql.long("""SELECT COUNT(*) FROM (SELECT 1 FROM event WHERE ws = ? AND room = ? AND seq > ? AND kind = 'message.posted'
                     AND actor != ? AND redacted = 0 LIMIT $BADGE_CAP)""",
                ws, room, after, me).toInt()
            val named = sql.query("""SELECT actor, mentions FROM event WHERE ws = ? AND room = ? AND seq > ? AND kind = 'message.posted'
                     AND actor != ? AND redacted = 0 AND mentions IS NOT NULL AND instr(mentions, ?) > 0 ORDER BY seq""",
                ws, room, after, me, me) { it.text(0) to it.text(1) }
            var mentions = 0
            for ((actor, json) in named) {
                if (mentions >= BADGE_CAP) break
                if (actor !in skip && runCatching { RukooJson.decodeFromString(MENTIONS, json) }.getOrNull()?.any { it.actor == me } == true) mentions++
            }
            return Badges(unread, mentions)
        }
        fun addTombstones(ws: String, ids: Collection<String>, at: Long = now()) {
            for (id in ids) sql.exec("INSERT INTO tombstone (ws, message, at) VALUES (?, ?, ?) ON CONFLICT (ws, message) DO NOTHING", ws, id, at)
        }
        fun hasTombstone(ws: String, id: String): Boolean = sql.one("SELECT 1 FROM tombstone WHERE ws = ? AND message = ?", ws, id) { true } ?: false
        fun pruneTombstones(ws: String, before: Long): Int = sql.exec("DELETE FROM tombstone WHERE ws = ? AND at < ?", ws, before)
        fun replaceMembers(ws: String, rows: List<Member>, more: Boolean = false) {
            sql.exec("DELETE FROM member WHERE ws = ?", ws)
            for (m in rows) sql.exec(
                "INSERT INTO member (ws, id, kind, name, role, state, joinedAt, agent) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (ws, id) DO NOTHING",
                ws, m.id, m.kind, m.name, m.role, m.state, m.joinedAt, m.agent?.let { RukooJson.encodeToString(AgentSettings.serializer(), it) })
            sql.exec("UPDATE ws SET membersStale = 0, membersMore = ? WHERE id = ?", more, ws); val row = getWs(ws)
            rows.firstOrNull { it.id == row?.me }?.let {
                val crossed = (row?.role == "guest") != (it.role == "guest")
                sql.exec("UPDATE ws SET role = ?, myName = ?, channelsStale = CASE WHEN ? THEN 1 ELSE channelsStale END WHERE id = ?",
                    it.role, it.name, crossed, ws)
            }
            sql.touch(ws)
        }
        fun listMembers(ws: String): List<Member> =
            sql.query("SELECT id, kind, name, role, state, joinedAt, agent FROM member WHERE ws = ? ORDER BY id", ws) { r ->
                // Settings this version can't read are left out; the member still shows, as an agent.
                val agent = r.textOrNull(6)?.let { runCatching { RukooJson.decodeFromString(AgentSettings.serializer(), it) }.getOrNull() }
                Member(r.text(0), r.text(1), r.text(2), r.text(3), r.text(4), r.long(5), agent)
            }
        /** Directory snapshots keep the first duplicate. A successful edit replaces its cached fields. */
        fun putChannel(ws: String, channel: Channel, replace: Boolean = true) {
            val conflict = if (replace) """DO UPDATE SET name = excluded.name, visibility = excluded.visibility,
                archived = excluded.archived, joined = excluded.joined, role = excluded.role, members = excluded.members"""
            else "DO NOTHING"
            sql.exec("""INSERT INTO channel (ws, id, name, visibility, archived, joined, role, members)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (ws, id) $conflict""",
                ws, channel.id, channel.name, channel.visibility, channel.archived, channel.joined, channel.role, channel.members)
        }
        fun replaceChannels(ws: String, rows: List<Channel>) {
            sql.exec("DELETE FROM channel WHERE ws = ?", ws); rows.forEach { putChannel(ws, it, replace = false) }
            sql.exec("UPDATE ws SET channelsStale = 0 WHERE id = ?", ws); sql.touch(ws)
        }
        fun listChannels(ws: String): List<Channel> =
            sql.query("SELECT id, name, visibility, archived, joined, role, members FROM channel WHERE ws = ? ORDER BY id", ws) { r ->
                Channel(r.text(0), r.text(1), r.text(2), r.bool(3), r.bool(4), r.textOrNull(5), r.int(6))
            }
        fun replaceBlocks(ws: String, rows: List<Block>) {
            sql.exec("DELETE FROM block WHERE ws = ?", ws)
            for (b in rows) sql.exec("INSERT INTO block (ws, member, at) VALUES (?, ?, ?) ON CONFLICT (ws, member) DO NOTHING", ws, b.member, b.at)
            sql.exec("UPDATE ws SET blocksStale = 0 WHERE id = ?", ws); sql.touch(ws)
        }
        fun listBlocks(ws: String): List<Block> =
            sql.query("SELECT member, at FROM block WHERE ws = ? ORDER BY at DESC, member", ws) { r -> Block(r.text(0), r.long(1)) }
        fun insertOutbox(row: OutboxRow): OutboxRow {
            sql.exec("""INSERT INTO outbox (local, ws, room, actor, grantId, generation, text, mentions, root, operationId, """ +
                """state, reason, attempts, nextAt, createdAt)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                row.local, row.ws, row.room, row.actor, row.grantId, row.generation, row.text, RukooJson.encodeToString(MENTIONS, row.mentions), row.root,
                row.operationId, row.state, row.reason, row.attempts, row.nextAt, row.createdAt)
            sql.touch(row.ws, row.room); return getOutbox(row.local)!!
        }
        fun getOutbox(local: String): OutboxRow? = sql.one("SELECT $OUTBOX_COLUMNS FROM outbox WHERE local = ?", local, row = ::outboxRow)
        fun updateOutbox(local: String, fields: Map<String, Any?>): Boolean {
            val row = getOutbox(local) ?: return false
            val mapped = fields.mapValues { (k, v) ->
                if (k == "mentions" && v is List<*>) RukooJson.encodeToString(MENTIONS, v.filterIsInstance<Mention>()) else v
            }
            return changed(setFields("outbox", mapped, OUTBOX_FIELDS, "local = ?", local), row.ws, row.room)
        }
        fun deleteOutbox(local: String): Boolean {
            val row = getOutbox(local) ?: return false; sql.exec("DELETE FROM outbox WHERE local = ?", local)
            sql.touch(row.ws, row.room); return true
        }
        fun outboxForRoom(ws: String, room: String): List<OutboxRow> =
            sql.query("SELECT $OUTBOX_COLUMNS FROM outbox WHERE ws = ? AND room = ? ORDER BY createdAt, local", ws, room, row = ::outboxRow)
        fun outboxForWs(ws: String): List<OutboxRow> =
            sql.query("SELECT $OUTBOX_COLUMNS FROM outbox WHERE ws = ? ORDER BY createdAt, local", ws, row = ::outboxRow)
        fun nextDue(now: Long, limit: Int): List<OutboxRow> = sql.query(
            """SELECT ${OUTBOX_COLUMNS.split(", ").joinToString(", ") { "o.$it" }} FROM outbox o JOIN ws w ON w.id = o.ws
               WHERE w.state = 'ok' AND o.state = 'queued' AND o.nextAt <= ?
                 AND NOT EXISTS (SELECT 1 FROM outbox p WHERE p.ws = o.ws AND p.room = o.room
                                 AND (p.createdAt < o.createdAt OR (p.createdAt = o.createdAt AND p.local < o.local)))
               ORDER BY o.createdAt, o.local LIMIT ?""",
            now, limit, row = ::outboxRow)
        fun countUnsent(): Int = sql.long("SELECT COUNT(*) FROM outbox").toInt()
        fun markLookup(ws: String, generation: String? = null): Int {
            val one = generation != null
            val marked = sql.exec("""UPDATE outbox SET state = 'queued', reason = 'lookup', nextAt = 0
                   WHERE ws = ?${if (one) " AND generation = ?" else ""}
                     AND (state IN ('queued', 'sending') OR (state = 'held' AND reason = 'stale_grant'))""",
                *(if (one) arrayOf(ws, generation) else arrayOf(ws)))
            if (marked > 0) sql.touch(ws)
            return marked
        }
        fun getDraft(ws: String, room: String, root: String?): DraftRow? =
            sql.one("SELECT text, mentions, at FROM draft WHERE ws = ? AND room = ? AND root = ?", ws, room, root.orEmpty()) { r ->
                DraftRow(r.text(0), RukooJson.decodeFromString(MENTIONS, r.text(1)), r.long(2))
            }
        fun putDraft(ws: String, room: String, root: String?, draft: Draft) {
            sql.exec("""INSERT INTO draft (ws, room, root, text, mentions, at) VALUES (?, ?, ?, ?, ?, ?)
                   ON CONFLICT (ws, room, root) DO UPDATE SET text = excluded.text, mentions = excluded.mentions, at = excluded.at""",
                ws, room, root.orEmpty(), draft.text, RukooJson.encodeToString(MENTIONS, draft.mentions), now())
            sql.touch(ws, room)
        }
        fun deleteDraft(ws: String, room: String, root: String?) {
            if (sql.exec("DELETE FROM draft WHERE ws = ? AND room = ? AND root = ?", ws, room, root.orEmpty()) > 0) sql.touch(ws, room)
        }
        fun addNotices(ws: String, room: String, rows: List<Notice>) {
            for (n in rows) sql.exec(
                "INSERT INTO notice (ws, room, message, seq) VALUES (?, ?, ?, ?) ON CONFLICT (ws, room, message) DO UPDATE SET seq = excluded.seq",
                ws, room, n.message, n.seq)
        }
        fun noticesForRoom(ws: String, room: String): List<Notice> =
            sql.query("SELECT message, seq FROM notice WHERE ws = ? AND room = ? ORDER BY seq", ws, room) { r -> Notice(r.text(0), r.long(1)) }
        fun deleteNotices(ws: String, room: String, messages: Collection<String>? = null): List<Notice> {
            val rows = noticesForRoom(ws, room).filter { messages == null || it.message in messages }
            for (n in rows) sql.exec("DELETE FROM notice WHERE ws = ? AND room = ? AND message = ?", ws, room, n.message)
            return rows
        }
        private fun setFields(table: String, fields: Map<String, Any?>, allowed: Set<String>, where: String, vararg keys: Any?): Int {
            if (fields.isEmpty()) return 0
            for (k in fields.keys) require(k in allowed) { "$table has no field $k" }
            val args = ArrayList<Any?>(fields.values); args.addAll(keys)
            return sql.exec("UPDATE $table SET ${fields.keys.joinToString(", ") { "$it = ?" }} WHERE $where", *args.toTypedArray())
        }
        // Positional: the constructors' parameters follow the column lists.
        private fun wsRow(r: Row) = WsRow(r.text(0), r.text(1), r.text(2), r.textOrNull(3), r.textOrNull(4), r.textOrNull(5), r.textOrNull(6),
            r.textOrNull(7), r.textOrNull(8), r.textOrNull(9), r.bool(10), r.bool(11), r.text(12), r.bool(13), r.bool(14), r.bool(15), r.bool(16),
            r.longOrNull(17), r.longOrNull(18))
        private fun roomRow(r: Row) = RoomRow(r.text(0), r.text(1), r.text(2), r.textOrNull(3), r.text(4), r.bool(5), r.textOrNull(6),
            r.textOrNull(7)?.let { RukooJson.decodeFromString(STRINGS, it) }, r.textOrNull(8), r.text(9), r.textOrNull(10), r.int(11), r.long(12),
            r.long(13), r.longOrNull(14), r.long(15), r.long(16), r.long(17), r.int(18), r.int(19), r.longOrNull(20), r.longOrNull(21), r.long(22),
            r.bool(23), r.int(24))
        private fun event(r: Row) = Event(seq = r.long(0), id = r.text(1), kind = r.text(2), actor = r.text(3), at = r.long(4), root = r.textOrNull(5),
            text = r.textOrNull(6), mentions = r.textOrNull(7)?.let { RukooJson.decodeFromString(MENTIONS, it) } ?: emptyList(), redacted = r.bool(9),
            data = r.textOrNull(8)?.let { RukooJson.decodeFromString(EventData.serializer(), it) } ?: EventData())
        private fun outboxRow(r: Row) = OutboxRow(r.text(0), r.text(1), r.text(2), r.text(3), r.text(4), r.text(5), r.text(6),
            RukooJson.decodeFromString(MENTIONS, r.text(7)), r.textOrNull(8), r.textOrNull(9), r.text(10), r.textOrNull(11), r.int(12), r.long(13), r.long(14))
    }
    companion object {
        const val ROOM_CACHE_MAX = 2000; const val BADGE_CAP = 100
        const val TOMBSTONE_MS = 14L * 24 * 60 * 60 * 1000
        private val STRINGS = ListSerializer(String.serializer()); private val MENTIONS = ListSerializer(Mention.serializer())
        private const val WS_COLUMNS = "id, name, role, me, myName, generation, keyId, limits, retention, cursor, passing, fresh, state, " +
            "membersStale, channelsStale, blocksStale, membersMore, syncedAt, activeAt"
        private const val ROOM_COLUMNS = "ws, id, kind, name, visibility, archived, closedReason, participants, startedBy, grantId, role, members, " +
            "head, floor, lastAt, read, readLocal, readSent, unread, mentions, lo, hi, notified, muted, agents"
        private const val EVENT_COLUMNS = "seq, id, kind, actor, at, root, text, mentions, data, redacted"
        private const val OUTBOX_COLUMNS =
            "local, ws, room, actor, grantId, generation, text, mentions, root, operationId, state, reason, attempts, nextAt, createdAt"
        private val WS_FIELDS = WS_COLUMNS.split(", ").toSet() - "id"
        private val ROOM_FIELDS = ROOM_COLUMNS.split(", ").toSet() - setOf("ws", "id")
        private val OUTBOX_FIELDS = setOf("grantId", "generation", "text", "mentions", "root", "operationId", "state", "reason", "attempts", "nextAt")
    }
}