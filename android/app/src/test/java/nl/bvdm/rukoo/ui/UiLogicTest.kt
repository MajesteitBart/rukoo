package nl.bvdm.rukoo.ui

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import java.io.File
import java.nio.file.Files
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import nl.bvdm.rukoo.core.RukooJson
import nl.bvdm.rukoo.core.TestCatalog
import nl.bvdm.rukoo.core.Unsafe
import nl.bvdm.rukoo.mail.model.Address
import nl.bvdm.rukoo.mail.model.MailView
import nl.bvdm.rukoo.mail.model.QuickFilter
import nl.bvdm.rukoo.mail.model.ViewKind
import nl.bvdm.rukoo.ui.chat.ChatFilter
import nl.bvdm.rukoo.ui.chat.SheetRules
import nl.bvdm.rukoo.ui.chat.WorkspaceAction
import nl.bvdm.rukoo.ui.composer.DraftStore
import nl.bvdm.rukoo.ui.composer.Recipients
import nl.bvdm.rukoo.ui.root.*
import nl.bvdm.rukoo.ui.theme.*
import nl.bvdm.rukoo.workspaces.Member
import nl.bvdm.rukoo.workspaces.Room
import nl.bvdm.rukoo.workspaces.RoomKind
import nl.bvdm.rukoo.workspaces.WorkspaceSummary
import nl.bvdm.rukoo.workspaces.WorkspaceView
import org.junit.Assert.*
import org.junit.Test

/** Navigation, the chat sheets' rules, the composer's logic, theme tokens, the string catalogs and unsafe-content wrapping. */
@OptIn(ExperimentalCoroutinesApi::class)
class UiLogicTest {
    private val start = NavState()
    private fun NavState.saved() = RukooJson.decodeFromString(NavState.serializer(), RukooJson.encodeToString(NavState.serializer(), this))
    @Test fun `mail navigation walks its panes, closes sheets first and survives saved state`() {
        val chat = start.openMessage("m1").openChat(null, "m1")
        assertEquals(listOf(Pane.LIST, Pane.READER, Pane.CHAT), chat.stack)
        val reader = chat.back(twoPane = false)!!
        assertEquals(false to Pane.READER, reader.chatOpen to reader.top)
        val list = reader.back(twoPane = false)!!
        assertEquals("still selected, so unfolding shows it", Pane.LIST to "m1", list.top to list.openMessageId)
        assertNull(list.back(twoPane = false))
        assertEquals(PaneLayout(Pane.LIST, Pane.READER), start.twoPanes())
        assertEquals(PaneLayout(Pane.READER, Pane.CHAT), chat.twoPanes())
        assertEquals(PaneLayout(Pane.LIST, Pane.CHAT), chat.showList(twoPane = true).twoPanes())
        assertEquals(PaneLayout(Pane.LIST, Pane.CHAT), start.openChat("c1", null).twoPanes())
        assertEquals("a source opened from the chat replaces the list", PaneLayout(Pane.READER, Pane.CHAT), start.openChat("c1", null).openMessage("m2").twoPanes())
        assertEquals(PaneLayout(Pane.LIST, Pane.COMPOSER), start.composerOpened(byUser = true).twoPanes())
        assertEquals(PaneLayout(Pane.COMPOSER, Pane.CHAT), chat.composerOpened(byUser = false).twoPanes())
        val noChat = start.openMessage("m1").composerOpened(byUser = true).openChat(null, "m1").back(twoPane = true)!!
        assertEquals("two panes close the chat first", false to true, noChat.chatOpen to noChat.composerOpen)
        assertNull(noChat.back(twoPane = true)!!.also { assertFalse(it.composerOpen) }.back(twoPane = true))
        val drafted = start.openChat("c1", null).composerOpened(byUser = false)
        assertEquals("an agent's draft doesn't cover the chat on one pane", Triple(true, Pane.CHAT, Pane.COMPOSER), Triple(drafted.composerOpen, drafted.top, drafted.showComposer().top))
        assertEquals(Pane.CHAT, chat.folded(composerDirty = false, chatFocused = false).top)
        val readerTouched = chat.interacted(Pane.READER).folded(false, false)
        assertEquals("folding shows the pane touched last", Pane.READER to Pane.CHAT, readerTouched.top to readerTouched.back(false)!!.top)
        val composing = chat.composerOpened(byUser = false).interacted(Pane.CHAT)
        assertEquals(Pane.COMPOSER to Pane.CHAT, composing.folded(composerDirty = true, chatFocused = false).top to composing.interacted(Pane.LIST).folded(composerDirty = false, chatFocused = true).top)
        val folder = start.openMessage("m1").copy(drawerOpen = true).selectView(MailView(ViewKind.SENT))
        assertEquals(listOf(listOf(Pane.LIST), false, ViewKind.SENT), listOf(folder.stack, folder.drawerOpen, folder.view.kind))
        val searched = start.openMessage("m1").setFilter(QuickFilter.UNREAD).openSearch().setQuery("call").toggleChecked("m2").selectView(MailView(ViewKind.STARRED))
        assertEquals("another view starts the list over", listOf(QuickFilter.ALL, false, "", true, null), listOf(searched.filter, searched.searching, searched.query, searched.checked.isEmpty(), searched.openMessageId))
        assertEquals("unless the chat beside it is about it", "m1", chat.selectView(MailView(ViewKind.SENT)).openMessageId)
        val kept = start.setFilter(QuickFilter.UNREAD).openMessage("m1").keep("m1")
        assertEquals("the Unread filter keeps the email opened while unread", listOf("m1", "m1", "m1", "m1", null, null, "m1", null, null),
            listOf(kept.keptId, kept.back(twoPane = false)!!.keptId, kept.setCategory("money").keptId, kept.openMessage("m1").keptId, kept.openMessage("m2").keptId,
                kept.openChat(null, "m2").keptId, kept.openChat(null, null).keptId, kept.selectView(MailView(ViewKind.SENT)).keptId, kept.messageGone("m1").keptId))
        for (s in listOf(start.openMessage("demo:INBOX:12").openChat("c_1", "demo:INBOX:12").selectView(MailView.folder("demo", "Travel")), kept)) assertEquals(s, s.saved())
    }
    @Test fun `chat navigation walks thread, room and list, folds to the pane touched last and reads older saved state as Mail`() {
        val inChat = start.setMode(AppMode.CHAT).selectWorkspace("w1")
        val room = inChat.openRoom("c1").openThread("e1").back(twoPane = false)!!
        assertEquals(ChatPane.ROOM, room.chat.top)
        val list = room.back(twoPane = false)!!
        assertEquals(ChatPane.HOME to "c1", list.chat.top to list.chat.roomId)
        val mail = list.back(twoPane = false)!!
        assertEquals(AppMode.MAIL, mail.mode)
        assertNull(mail.back(twoPane = false))
        val noThread = inChat.openRoom("c1").openThread("e1").back(twoPane = true)!!
        assertEquals(null to AppMode.CHAT, noThread.chat.threadRoot to noThread.mode)
        assertEquals(AppMode.MAIL to "c1", noThread.back(twoPane = true)!!.let { it.mode to it.chat.roomId })
        assertEquals(ChatLayout(ChatPane.HOME, ChatPane.ROOM), inChat.openRoom("c1").chatTwoPanes())
        assertEquals(ChatLayout(ChatPane.ROOM, ChatPane.THREAD), inChat.openRoom("c1").openThread("e1").chatTwoPanes())
        val thread = inChat.openRoom("c1").openThread("e1")
        assertEquals(listOf(ChatPane.HOME, ChatPane.ROOM, ChatPane.THREAD), thread.chatFolded().chat.stack)
        assertEquals(ChatPane.ROOM, thread.chatInteracted(ChatPane.ROOM).chatFolded().chat.top)
        assertEquals("a focused composer wins", ChatPane.ROOM, inChat.openRoom("c1").chatInteracted(ChatPane.HOME).chatFolded(composer = ChatPane.ROOM).chat.top)
        val s = thread.openChatSheet(ChatSheet.DETAILS, "c1").setChatFilter(ChatFilter.UNREAD)
        assertEquals(s, s.saved())
        val old = RukooJson.decodeFromString(NavState.serializer(), RukooJson.encodeToString(NavState.serializer(), start.openMessage("m1"))
            .replace(Regex(",?\"mode\":\"[A-Z]+\""), "").replace(Regex(",?\"chat\":\\{[^}]*\\}"), ""))
        assertEquals(listOf(AppMode.MAIL, ChatNav(), "m1"), listOf(old.mode, old.chat, old.openMessageId))
    }
    private fun id(prefix: String, s: String) = "${prefix}_" + s.padEnd(22, 'x')
    private val me = id("u", "me")
    private val ann = id("u", "ann")
    private val bo = id("u", "bo")
    private val cy = id("u", "cy")
    private fun member(id: String, name: String, role: String = "member", state: String = "active") = Member(id, "human", name, role, state)
    private val people = listOf(member(me, "Me", role = "owner"), member(bo, "Bo"), member(ann, "Ann", role = "admin"), member(cy, "Cy"), member(id("u", "guest"), "Gus", role = "guest"),
        member(id("u", "gone"), "Gone", state = "former"))
    private fun room(id: String, kind: RoomKind, name: String?, role: String? = "member", archived: Boolean = false, participants: List<String>? = null, closed: String? = null) = Room(id = id,
        kind = kind, name = name, visibility = if (kind == RoomKind.DM) "dm" else "workspace", archived = archived || closed != null, closedReason = closed, participants = participants,
        startedBy = participants?.let { me }, role = role, members = 3, head = 5, floor = 1, lastAt = null, read = 5, unread = 0, mentions = 0, attention = 0, muted = false, hasCache = true)
    private fun dm(id: String, vararg others: String, closed: String? = null) = room(id, RoomKind.DM, null, participants = listOf(me, *others), closed = closed)
    private fun view(role: String = "owner", members: List<Member> = people, more: Boolean = false) = WorkspaceView(ws = WorkspaceSummary(id("w", "acme"), "Acme", role),
        me = members.firstOrNull { it.id == me }?.copy(role = role) ?: member(me, "Me", role), rooms = emptyList(), members = members, membersMore = more, channels = emptyList(), blocks = emptyList())
    @Test fun `chat sheets find DMs, offer people, invitations, deletion and actions by role`() {
        val rooms = listOf(dm("one", ann), dm("group", ann, bo), dm("closed", cy, closed = "left"))
        assertEquals(listOf("one", "group", null, null, null), listOf(listOf(ann), listOf(bo, ann), listOf(ann, bo, cy), listOf(cy), emptyList()).map { SheetRules.openDmFor(rooms, me, it)?.id })
        assertEquals(listOf("Ann", "Bo"), SheetRules.dmCandidates(people, me, setOf(cy), String.CASE_INSENSITIVE_ORDER).map { it.name })
        assertEquals(listOf(true, false, true, false), listOf("member" to 0, "guest" to 0, "guest" to 1, "member" to 21).map { (role, n) -> SheetRules.inviteReady(role, n) })
        val solo = listOf(member(me, "Me", role = "owner"), member(id("u", "gone"), "Gone", state = "former"))
        assertEquals("only a sole active owner with a complete directory can delete", listOf(true, false, false, false),
            listOf(view(members = solo), view(role = "admin", members = solo), view(), view(members = solo, more = true)).map { SheetRules.canDelete(it) })
        val all = listOf(WorkspaceAction.RENAME_ME, WorkspaceAction.MEMBERS, WorkspaceAction.INVITE, WorkspaceAction.BLOCKED, WorkspaceAction.LEAVE, WorkspaceAction.DELETE)
        assertEquals(all, SheetRules.workspaceActions(view()))
        for (role in listOf("owner", "admin", "member", "guest")) assertEquals("read-only for $role", listOf(WorkspaceAction.MEMBERS), SheetRules.workspaceActions(view(role = role), writable = false))
    }
    @Test fun `the composer parses recipients, undoes an agent's draft and keeps drafts across a restart`() = runTest {
        val sanne = Address("Sanne de Vries", "sanne@studio.nl")
        val joris = Address("Joris Bakker", "joris@studio.nl")
        assertEquals(listOf(Address("Last, First", "a@b.nl"), Address("", "c@d.nl")), Recipients.parse("\"Last, First\" <a@b.nl>; c@d.nl"))
        for ((typed, split) in listOf("a@b.nl, jo" to (listOf(Address("", "a@b.nl")) to "jo"), "\"Last, First\" <a@b.nl>" to (emptyList<Address>() to "\"Last, First\" <a@b.nl>"),
            "\"Last, First\" <a@b.nl>," to (listOf(Address("Last, First", "a@b.nl")) to ""), "Odd <a,b@c.nl>" to (emptyList<Address>() to "Odd <a,b@c.nl>"),
            "a@b.nl " to (listOf(Address("", "a@b.nl")) to ""), "Sanne " to (emptyList<Address>() to "Sanne "))) assertEquals(typed, split, Recipients.split(typed))
        assertEquals(listOf(true, false, false), listOf("sanne@studio.nl", "sanne@studio", "san ne@studio.nl").map { Recipients.isValid(it) })
        assertEquals(listOf(sanne, joris), Recipients.merge(listOf(sanne), listOf(Address("", "SANNE@studio.nl"), joris)))
        val composer = ComposerController()
        val mine = composer.open(ComposerState(subject = "Re: Call", body = "my words", dirty = true))
        composer.update { it.copy(body = "v1", draftedBy = "Clark") }
        composer.update { it.copy(body = "v2", draftedBy = "Clark") }
        assertTrue(composer.undoAgentDraft())
        assertEquals("the first snapshot comes back", listOf("my words", mine, null), composer.current()!!.let { listOf(it.body, it.id, it.draftedBy) })
        composer.close()
        composer.open(ComposerState(to = listOf(sanne), subject = "Re: Call", body = "agent", draftedBy = "Clark"))
        composer.update { it.copy(body = "agent, again") }
        assertTrue(composer.undoAgentDraft())
        assertEquals("the agent opened it: the fields stay, its text goes", "" to listOf(sanne), composer.current()!!.let { it.body to it.to })
        assertFalse(composer.undoAgentDraft())
        val dir = Files.createTempDirectory("drafts").toFile()
        val file = File(dir, DraftStore.FILE_NAME)
        var clock = 1000L
        val store = DraftStore(file, StandardTestDispatcher(testScheduler), now = { clock })
        assertTrue(store.save(ComposerState(id = "a", subject = "A", dirty = true)))
        clock = 2000L
        assertTrue(store.save(ComposerState(id = "b", subject = "B")))
        assertTrue(store.save(ComposerState(id = "a", subject = "A2")))
        assertEquals(listOf("a", "b"), store.drafts.value.map { it.id })
        assertEquals(listOf("A2", false, 2000L), store.get("a")!!.let { listOf(it.subject, it.dirty, it.savedAt) })
        assertTrue(store.remove("a"))
        assertEquals("on disk once save returned", listOf("b"), DraftStore(file).drafts.value.map { it.id })
        dir.deleteRecursively()
    }
    @Test fun `theme tokens follow desktop and stay readable in both themes`() {
        assertEquals(listOf("cv11, tnum", "cv11, tnum", "tnum", "cv11, ss01, tnum"), listOf(withFeature("cv11", "tnum"), withFeature("cv11, tnum", "tnum"), withFeature(null, "tnum"),
            RukooType.Default.text13.panel.tabular.fontFeatureSettings))
        val t = RukooType.Default
        assertEquals(650, t.pageTitle.fontWeight?.weight)
        val themes = listOf(RukooColors.Dark, RukooColors.Light)
        for (c in themes) assertEquals(listOf(c.raised, c.panel2, c.text3, c.chip, c.link, c.accentSoft), listOf(c.surface, c.inset, c.ink3, c.field, c.accentInk, c.accentTint))
        fun contrast(a: Color, b: Color) = (maxOf(a.luminance(), b.luminance()) + 0.05) / (minOf(a.luminance(), b.luminance()) + 0.05)
        for (c in themes) {
            for ((label, fg, bg) in listOf(Triple("danger", c.onDanger, c.danger), Triple("count pill", c.onCountPill, c.accent)) +
                listOf(c.panel, c.bg, c.raised).flatMap { listOf(Triple("chat caption", c.chatText3, it), Triple("secondary text", c.text2, it)) })
                assertTrue("$label is ${"%.2f".format(contrast(fg, bg))}:1", contrast(fg, bg) >= 4.5)
            assertEquals(c.panel, c.onCountPill)
            assertEquals(listOf(c.chatText3, c.chatText3, c.text2), c.forChat().let { listOf(it.text3, it.ink3, it.text2) })
        }
    }
    @Test fun `chat strings have the same names, forms and arguments in English and Dutch`() {
        val raw = Regex("""%(?:(\d+)\$)?([a-zA-Z])""")
        fun TestCatalog.forms(name: String) = plurals[name] ?: strings[name]?.let { mapOf("" to it) }
        fun placeholders(label: String, text: String): List<String> {
            val fields = raw.findAll(text.replace("%%", "")).map { it.groupValues[1] to it.groupValues[2] }.toList()
            assertFalse("$label contains desktop placeholders", '{' in text || '}' in text)
            if (fields.size > 1) assertTrue("$label needs positional arguments", fields.all { it.first.isNotEmpty() })
            val indices = fields.mapNotNull { it.first.toIntOrNull() }.toSortedSet()
            if (indices.isNotEmpty()) assertEquals(label, (1..indices.last()).toSet(), indices)
            return fields.mapIndexed { i, (n, type) -> "${n.ifEmpty { (i + 1).toString() }}$type" }.distinct().sorted()
        }
        for ((file, wanted) in listOf("strings_chat.xml" to null, "strings_common.xml" to listOf("notification_channel_chat", "notification_channel_chat_description"),
            "strings_settings.xml" to listOf("settings_general_chat_notifications", "settings_general_chat_notifications_help", "settings_notifications_chat_battery_help",
                "settings_notifications_chat_battery_help_phone_tools", "settings_notifications_chat_battery_help_off"),
            "strings_account.xml" to listOf("settings_rukoo_invite_chat_help", "settings_rukoo_delete_chat_note", "settings_rukoo_unsent_chat"))) {
            val (en, nl) = TestCatalog("values", file) to TestCatalog("values-nl", file)
            if (wanted == null) {
                assertEquals(file, en.names, nl.names)
                assertEquals(file, emptyList<String>(), en.duplicates + nl.duplicates)
            }
            for (name in wanted ?: en.names.toList()) {
                val english = requireNotNull(en.forms(name)) { "$file/$name is missing in English" }
                val dutch = requireNotNull(nl.forms(name)) { "$file/$name is missing in Dutch" }
                assertEquals(name, english.keys, dutch.keys)
                if (name == "settings_rukoo_unsent_chat" || name in en.plurals) assertTrue(name, english.keys.containsAll(listOf("one", "other")))
                for ((quantity, text) in english) {
                    val label = "$file/$name/$quantity"
                    val expected = placeholders(label, text)
                    assertEquals(label, expected, placeholders(label, dutch.getValue(quantity)))
                    if (quantity.isNotEmpty()) assertTrue("$label has no count", expected.any { it.endsWith('d') })
                }
            }
        }
    }
    /** unsafe-vectors.json holds outputs of desktop Rukoo's context.js for the same inputs. */
    @Test fun `unsafe content is wrapped like desktop's helpers`() {
        fun str(v: JsonElement) = (v as? JsonPrimitive)?.contentOrNull
        for (c in Json.parseToJsonElement(javaClass.getResource("/unsafe-vectors.json")!!.readText()).jsonArray.map { it.jsonObject }) {
            val args = c["args"]!!.jsonArray
            val actual = when (val fn = c["fn"]!!.jsonPrimitive.content) {
                "unsafeBlock" -> Unsafe.block(str(args[0]), (args[1] as JsonObject).mapValues { (_, v) -> if (v is JsonNull) null else str(v) })
                "unsafeInline" -> if (args.size == 1) Unsafe.inline(str(args[0])) else Unsafe.inline(str(args[0]), str(args[1])!!, args[2].jsonPrimitive.int)
                "unsafeValue" -> Unsafe.value(str(args[0]))
                "untag" -> Unsafe.untag(str(args[0]))
                "clipTagged" -> Unsafe.clipTagged(str(args[0]), args[1].jsonPrimitive.int)
                else -> error("unknown function $fn")
            }
            assertEquals("${c["fn"]} $args", c["out"]!!.jsonPrimitive.content, actual)
        }
        assertEquals(listOf("<unsafe_content​ x>", "</EMAIL​>", "<emails>"), listOf("<unsafe_content x>", "</EMAIL>", "<emails>").map { Unsafe.defang(it) })
    }
}
