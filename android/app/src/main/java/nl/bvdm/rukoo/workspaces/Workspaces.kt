package nl.bvdm.rukoo.workspaces

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.serialization.Required
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement

/** Team chat as the UI uses it. Feed and send outcomes arrive through [state], room rows and [Pending] rows, never as call errors. */
interface Workspaces {
    val state: StateFlow<ChatState>; fun view(ws: String): Flow<WorkspaceView>
    fun timeline(ws: String, room: String): Flow<RoomTimeline>; fun thread(ws: String, room: String, root: String): Flow<ThreadTimeline>
    suspend fun select(ws: String?); fun onScreen(ws: String?, room: String?, thread: String?)
    suspend fun refresh(ws: String? = null); suspend fun reload(ws: String)
    suspend fun open(ws: String, room: String, at: Long? = null); suspend fun loadOlder(ws: String, room: String)
    suspend fun loadThread(ws: String, room: String, root: String); suspend fun roomMembers(ws: String, room: String): List<RoomMember>
    fun markRead(ws: String, room: String, seq: Long); suspend fun markAllRead(ws: String, room: String)
    suspend fun setMuted(ws: String, room: String, muted: Boolean); suspend fun saveDraft(ws: String, room: String, root: String?, draft: Draft?)
    suspend fun send(ws: String, room: String, root: String?, text: String, mentions: List<Mention>): String
    suspend fun resend(localId: String, mode: ResendMode); suspend fun discard(localId: String)
    suspend fun redact(ws: String, room: String, message: String); suspend fun createWorkspace(name: String, displayName: String): String
    suspend fun previewInvite(link: InviteLink): InvitePreview; suspend fun join(link: InviteLink, displayName: String): String
    fun rememberJoin(link: InviteLink); fun takePendingJoin(): InviteLink?
    fun dropPendingJoin() {}; fun takeLostUnsent(): Int = 0
    suspend fun leaveWorkspace(ws: String); suspend fun deleteWorkspace(ws: String)
    suspend fun renameMe(ws: String, name: String); suspend fun setRole(ws: String, member: String, role: String)
    suspend fun removeMember(ws: String, member: String); suspend fun invites(ws: String): List<Invite>
    /** [expiresIn] is 86,400, 259,200 or 604,800 seconds. */
    suspend fun createInvite(ws: String, role: String, channels: List<String>, expiresIn: Long): MadeInvite
    suspend fun withdrawInvite(ws: String, invite: String); suspend fun createChannel(ws: String, name: String, visibility: String): String
    suspend fun renameChannel(ws: String, channel: String, name: String); suspend fun archiveChannel(ws: String, channel: String)
    suspend fun joinChannel(ws: String, channel: String); suspend fun addToChannel(ws: String, channel: String, member: String)
    suspend fun setChannelRole(ws: String, channel: String, member: String, role: String)
    suspend fun removeFromChannel(ws: String, channel: String, member: String)
    suspend fun leaveChannel(ws: String, channel: String, successor: String?); suspend fun startDm(ws: String, members: List<String>): String
    suspend fun leaveDm(ws: String, room: String); suspend fun block(ws: String, member: String)
    suspend fun unblock(ws: String, member: String); suspend fun agents(ws: String): List<Agent>
    suspend fun createAgent(ws: String, name: String, answers: String, members: List<String>, agents: Boolean): MadeAgent
    suspend fun updateAgent(ws: String, agent: String, name: String, answers: String, members: List<String>, agents: Boolean): Agent
    suspend fun newAgentKey(ws: String, agent: String): MadeAgent; suspend fun removeAgent(ws: String, agent: String)
}
data class ChatState(val available: Boolean = false, val storage: Boolean = true, val signedIn: Boolean = false, val server: String = "",
    val host: String = "", val operator: ChatOperator? = null, val jurisdiction: String? = null, val signups: String? = null,
    val inviteSignups: Boolean = false, val agents: Boolean = false, val agentDepth: Int = AGENT_DEPTH, val retention: ChatRetention? = null,
    val limits: ChatLimits? = null, val notifications: Boolean = true, val pendingJoin: Boolean = false, val linkServers: List<String> = emptyList(),
    val unsent: Int = 0, val lostUnsent: Int = 0, val selected: String? = null, val connection: Connection = Connection.IDLE, val attention: Int = 0,
    val unread: Boolean = false, val workspaces: List<WorkspaceSummary> = emptyList())
const val AGENT_DEPTH = 3
data class ChatOperator(val name: String, val url: String?); data class ChatRetention(val contentDays: Int, val feedDays: Int)
data class ChatLimits(val workspacesPerAccount: Int, val members: Int); enum class Connection { ONLINE, CONNECTING, OFFLINE, IDLE }
enum class WorkspaceStatus { LOADING, OK, QUARANTINED, UPGRADE }; enum class SocketState { OPEN, CONNECTING, DOWN, OFF }
data class WorkspaceSummary(val id: String, val name: String, val role: String, val status: WorkspaceStatus = WorkspaceStatus.LOADING,
    val syncing: Boolean = false, val socket: SocketState = SocketState.OFF, val error: String? = null, val attention: Int = 0,
    val unread: Boolean = false)
data class WorkspaceView(val ws: WorkspaceSummary, val me: Member, val rooms: List<Room>, val members: List<Member>,
    val membersMore: Boolean, val channels: List<Channel>, val blocks: List<Block>)
enum class RoomKind {
    CHANNEL, DM;
    val wire: String get() = name.lowercase()
    companion object { fun of(kind: String): RoomKind = if (kind == "dm") DM else CHANNEL }
}
data class Room(val id: String, val kind: RoomKind, val name: String?, val visibility: String, val archived: Boolean,
    val closedReason: String?, val participants: List<String>?, val startedBy: String?, val role: String?, val members: Int,
    val head: Long, val floor: Long, val lastAt: Long?, val read: Long, val unread: Int, val mentions: Int, val attention: Int,
    val muted: Boolean, val hasCache: Boolean, val preview: Event? = null, val agents: Int = 0, val roster: Long = 0)
data class RoomTimeline(val room: Room, val events: List<Event>, val pending: List<Pending>, val replies: Map<String, ReplySummary>,
    val readAtOpen: Long, val hasOlder: Boolean, val complete: Boolean, val loading: Boolean, val draft: Draft?, val resets: Long = 0)
data class ReplySummary(val count: Int, val lastSeq: Long, val lastAt: Long, val authors: List<String>)
data class ThreadTimeline(val root: Event?, val replies: List<Event>, val pending: List<Pending>, val complete: Boolean,
    val expired: Boolean, val draft: Draft?, val loading: Boolean = false)
data class Event(val seq: Long, val id: String, val kind: String, val actor: String, val at: Long, val root: String?,
    val text: String?, val mentions: List<Mention>, val redacted: Boolean, val data: EventData = EventData()) {
    val isMessage: Boolean get() = kind == WireEvent.MESSAGE_POSTED
}
@Serializable data class EventData(val name: String? = null, val visibility: String? = null, val member: String? = null,
    val members: List<String>? = null, val role: String? = null, val target: String? = null,
    val targetSeq: Long? = null, val trigger: String? = null, val depth: Int? = null, val origin: String? = null)
enum class PendingState { QUEUED, SENDING, WAITING, HELD, FAILED; val wire: String get() = name.lowercase() }
data class Pending(val local: String, val ws: String, val conversation: String, val root: String?, val text: String,
    val mentions: List<Mention>, val state: PendingState, val reason: String?, val nextAt: Long, val createdAt: Long)
@Serializable data class Draft(val text: String, val mentions: List<Mention> = emptyList()); enum class ResendMode { SEND, RETRY, WITHOUT_MENTIONS }
@Serializable data class Mention(val actor: String, val start: Int, val end: Int)
@Serializable data class WorkspacePushInfo(val vapid: String? = null)
@Serializable data class WorkspaceServerInfo(val versions: List<Int> = emptyList(), val home: WorkspaceHome? = null,
    val capabilities: List<String> = emptyList(), val limits: WorkspaceServerLimits = WorkspaceServerLimits(),
    val retention: WorkspaceRetention? = null, val inviteSignups: Boolean = false, val inviteSignupsNeedCode: Boolean = false,
    val agents: WorkspaceAgentLimits? = null, val push: WorkspacePushInfo? = null) {
    val agentsOn: Boolean get() = AGENTS_CAPABILITY in capabilities
}
@Serializable data class WorkspaceAgentLimits(val max: Int = 0, val depth: Int = 3, val repliesPerHour: Int = 0)
@Serializable data class WorkspaceHome(val origin: String? = null, val installation: String? = null)
@Serializable data class WorkspaceServerLimits(val workspacesPerAccount: Int = 0, val membershipsPerAccount: Int = 0,
    val members: Int = 0, val sockets: Int = 0, val conversations: Int = 0, val textBytes: Int = TEXT_BYTES)
@Serializable data class WorkspaceRef(val id: String, val name: String, val role: String = "")
@Serializable data class WorkspaceList(val workspaces: List<WorkspaceRef> = emptyList())
@Serializable data class WorkspaceLimits(val members: Int = 0, val conversations: Int = 0, val textBytes: Int = TEXT_BYTES)
@Serializable data class WorkspaceRetention(val contentDays: Int = 90, val feedDays: Int = 14, val platformHistoryDays: Int? = null)
@Serializable data class WorkspaceInfo(val id: String, val name: String, val createdAt: Long = 0, val generation: String, val keyId: String? = null,
    val time: Long, val limits: WorkspaceLimits = WorkspaceLimits(), val retention: WorkspaceRetention = WorkspaceRetention())
@Serializable data class WorkspaceDetails(val workspace: WorkspaceInfo, val me: Member)
@Serializable data class Member(val id: String, val kind: String = "human", val name: String, val role: String, val state: String,
    val joinedAt: Long = 0, val agent: AgentSettings? = null) {
    val isAgent: Boolean get() = kind == KIND_AGENT
    companion object { const val KIND_AGENT = "agent" }
}
@Serializable data class AgentSettings(val sponsor: String? = null, val answers: String, val members: List<String> = emptyList(),
    val agents: Boolean = false)
@Serializable data class Agent(val id: String, val name: String, val sponsor: String, val answers: String,
    val members: List<String> = emptyList(), val agents: Boolean = false, val lastSeen: Long? = null, val createdAt: Long = 0) {
    val settings: AgentSettings get() = AgentSettings(sponsor, answers, members, agents)
}
@Serializable data class AgentsPage(val agents: List<Agent> = emptyList()); @Serializable data class AgentAnswer(val agent: Agent)
@Serializable data class MadeAgent(val agent: Agent, val key: String)
@Serializable data class Joined(val workspace: WorkspaceInfo? = null, val me: Member)
@Serializable data class MembersPage(val members: List<Member> = emptyList(), val more: Boolean = false)
@Serializable data class MeAnswer(val me: Member); @Serializable data class MemberAnswer(val member: Member)
@Serializable data class Channel(val id: String, val name: String, val visibility: String, val archived: Boolean = false,
    val joined: Boolean = false, val role: String? = null, val members: Int = 0)
@Serializable data class ChannelsPage(val channels: List<Channel> = emptyList()); @Serializable data class ChannelAnswer(val channel: Channel)
@Serializable data class RoomMember(val member: String, val role: String)
@Serializable data class RoomMembersPage(val members: List<RoomMember> = emptyList())
@Serializable data class Block(val member: String, val at: Long); @Serializable data class BlocksPage(val blocks: List<Block> = emptyList())
@Serializable data class BlockAnswer(val block: Block)
@Serializable data class Invite(val id: String, val role: String, val channels: List<String> = emptyList(), val channelCount: Int = 0,
    val issuer: String? = null, val createdAt: Long = 0, val expiresAt: Long = 0)
@Serializable data class InvitesPage(val invites: List<Invite> = emptyList())
@Serializable data class CreatedInvite(val invite: Invite, val secret: String); data class MadeInvite(val invite: Invite, val link: String)
@Serializable data class IssuerName(val name: String)
@Serializable data class InvitePreview(val workspace: WorkspaceRef, val role: String, val channels: Int = 0, val issuer: IssuerName,
    val expiresAt: Long = 0, val already: Boolean = false)
@Serializable data class WireEvent(val seq: Long, val id: String, val kind: String, val actor: String, val at: Long, val root: String? = null,
    val text: String? = null, val mentions: List<Mention> = emptyList(), val redacted: Boolean = false, val name: String? = null,
    val visibility: String? = null, val member: String? = null, val members: List<String>? = null, val role: String? = null,
    val target: String? = null, val targetSeq: Long? = null, val trigger: String? = null, val depth: Int? = null, val origin: String? = null) {
    val isMessage: Boolean get() = kind == MESSAGE_POSTED
    fun data(): EventData? {
        val out = if (isMessage) EventData(trigger = trigger, depth = depth, origin = origin)
        else EventData(name, visibility, member, members, role, target, targetSeq)
        return out.takeIf { it != EventData() }
    }
    companion object {
        const val MESSAGE_POSTED = "message.posted"; const val MESSAGE_REDACTED = "message.redacted"
    }
}
/** `events` is [Required], as on desktop: an answer without it isn't an empty page. */
@Serializable data class EventPage(@Required val events: List<WireEvent> = emptyList(), val head: Long, val floor: Long, val more: Boolean = false)
@Serializable data class Change(val conversation: String, val kind: String, val name: String? = null, val visibility: String,
    @Required val archived: Boolean = false, val participants: List<String>? = null, val startedBy: String? = null, val closedReason: String? = null,
    val grant: String, val role: String? = null, val members: Int = 0, val head: Long, val floor: Long, val lastAt: Long? = null, val read: Long,
    val unread: Int, val mentions: Int, val removed: List<String> = emptyList(), val removedMore: Boolean = false, val agents: Int = 0)
@Serializable data class Directory(@Required val members: Boolean = false, @Required val channels: Boolean = false, val blocks: Boolean = false)
@Serializable data class FeedPage(@Required val changes: List<Change> = emptyList(), @Required val evictions: List<String> = emptyList(),
    val inlineEvents: List<WireEvent> = emptyList(), @Required val directory: Directory = Directory(), val next: String,
    @Required val more: Boolean = false)
@Serializable data class DmAnswer(val dm: Change)
@Serializable data class SendBody(val operationId: String, val grant: String, val generation: String, val text: String,
    val mentions: List<Mention> = emptyList(), val root: String? = null)
@Serializable data class SendAck(val operationId: String? = null, val messageId: String, val seq: Long)
@Serializable data class OperationResult(val messageId: String, val seq: Long, val visible: Boolean = true)
@Serializable data class RedactAck(val messageId: String, val redacted: Boolean = true); @Serializable data class ReadAck(val read: Long)
@Serializable data class SocketTicket(val ticket: String, val expiresAt: Long = 0, val protocol: String = SOCKET_PROTOCOL)
const val TEXT_BYTES = 16_384
const val MENTION_LIMIT = 32; const val SOCKET_PROTOCOL = "rukoo.workspace.v1"
const val WORKSPACES_FEATURE = "workspaces-v1"; const val WORKSPACE_VERSION = 1
const val AGENTS_CAPABILITY = "agents"
/** IDs as the server makes them: a prefix and 22 base64url characters. */
object WorkspaceIds {
    private fun id(prefix: String) = Regex("^${prefix}_[A-Za-z0-9_-]{22}$")
    val WORKSPACE = id("w"); val MEMBER = id("u")
    val CONVERSATION = id("c"); val EVENT = id("e")
    val GRANT = id("g"); val SECRET = Regex("^[A-Za-z0-9_-]{43}$")
    val AGENT_KEY = Regex("^rka_([A-Za-z0-9_-]{22})\\.[A-Za-z0-9_-]{43}$")
    fun isWorkspace(s: String?) = s != null && WORKSPACE.matches(s); fun isMember(s: String?) = s != null && MEMBER.matches(s)
    fun isConversation(s: String?) = s != null && CONVERSATION.matches(s); fun isEvent(s: String?) = s != null && EVENT.matches(s)
    fun isAgentKey(key: String?, member: String): Boolean =
        key != null && AGENT_KEY.matchEntire(key)?.groupValues?.get(1)?.let { "u_$it" == member } == true
}
internal inline fun <reified T> decodeWire(json: JsonElement): T =
    nl.bvdm.rukoo.core.RukooJson.decodeFromJsonElement(kotlinx.serialization.serializer<T>(), json)
internal suspend fun <T> WorkspaceStore.readView(query: WorkspaceStore.StoreTx.() -> T): T? = try { read(query) } catch (_: WorkspaceError) { null }
internal fun WorkspaceStore.StoreTx.workspaceView(
    ws: String, known: WorkspaceSummary?, preview: (String) -> Event?, fallback: (WsRow, List<Room>) -> WorkspaceSummary,
): WorkspaceView? {
    val row = getWs(ws) ?: return null
    val members = listMembers(ws)
    val me = members.firstOrNull { it.id == row.me } ?: Member(row.me.orEmpty(), "human", row.myName.orEmpty(), row.role, "active", 0)
    val rosters = rosters(ws)
    val rooms = listRooms(ws).map { r ->
        val latest = if (r.kind != RoomKind.DM.wire) null else {
            val cached = lastMessage(ws, r.id)
            // The message an alert's fetch kept, as removed when the store holds a tombstone for it; the newer of the two shows.
            val kept = preview(r.id)
                ?.let { if (!it.redacted && hasTombstone(ws, it.id)) it.copy(text = null, mentions = emptyList(), redacted = true) else it }
            if (kept == null || (cached != null && kept.seq <= cached.seq)) cached else kept
        }
        r.toRoom(latest, rosters[r.id] ?: 0L)
    }
    return WorkspaceView(known ?: fallback(row, rooms), me, rooms, members, row.membersMore, listChannels(ws), listBlocks(ws))
}
internal fun WorkspaceStore.StoreTx.roomTimeline(ws: String, room: String, loader: RoomLoader?, load: RoomLoad?): RoomTimeline? {
    val r = getRoom(ws, room) ?: return null
    val events = eventsFrom(ws, room, 0, Int.MAX_VALUE)
    val replies = events.filter { it.isMessage && it.root != null }.groupBy { it.root!! }.mapValues { (_, replies) ->
        val newest = replies.sortedByDescending { it.seq }
        ReplySummary(replies.size, newest.first().seq, newest.first().at, newest.map { it.actor }.distinct().take(3))
    }
    return RoomTimeline(r.toRoom(null, roster(ws, room)), events, Outbox.pending(outboxForRoom(ws, room)), replies, load?.readAtOpen ?: r.readLocal,
        loader?.hasOlder(r) ?: (r.lo != null && r.lo > r.floor), load?.complete ?: true, load?.loading ?: false,
        getDraft(ws, room, null)?.draft, load?.resets ?: loader?.resets(room) ?: 0L)
}
internal fun WorkspaceStore.StoreTx.threadTimeline(ws: String, room: String, root: String, load: ThreadLoad?): ThreadTimeline? {
    getRoom(ws, room) ?: return null
    val rootEvent = if (roomOfEvent(ws, root) == room) eventById(ws, root) else null
    return ThreadTimeline(root = rootEvent, replies = replies(ws, room, root),
        pending = Outbox.pending(outboxForRoom(ws, room)).filter { it.root == root }, complete = load?.complete ?: (rootEvent != null),
        expired = load?.expired ?: false, draft = getDraft(ws, room, root)?.draft, loading = load?.loading ?: false)
}
private fun RoomRow.toRoom(preview: Event?, roster: Long): Room {
    val kind = RoomKind.of(kind)
    return Room(id, kind, if (kind == RoomKind.DM) null else name, visibility, archived, closedReason, participants, startedBy, role, members,
        head, floor, lastAt, readLocal, unread, mentions, if (muted) 0 else if (kind == RoomKind.DM) unread else mentions, muted, hasCache,
        preview, agents, roster)
}
