package nl.bvdm.rukoo.agents

import java.io.File
import java.nio.file.Files
import java.time.ZoneId
import java.util.Collections
import kotlinx.coroutines.*
import kotlinx.coroutines.test.*
import kotlinx.serialization.json.*
import nl.bvdm.rukoo.agents.model.*
import nl.bvdm.rukoo.core.Clock
import nl.bvdm.rukoo.core.RukooJson
import nl.bvdm.rukoo.core.SecretCipher
import nl.bvdm.rukoo.mail.MailEngine
import nl.bvdm.rukoo.mail.MailKit
import nl.bvdm.rukoo.mail.model.*
import nl.bvdm.rukoo.mail.model.Address
import nl.bvdm.rukoo.ui.ComposerController
import nl.bvdm.rukoo.ui.ScreenState

/** A hub on the test scheduler with scripted agents, and what desktop Rukoo's own code produced (src/test/agent-fixtures). */
object AgentKit {
    /** An agent that runs whatever the test scripts and records every turn it got. */
    class ScriptedAdapter(override val id: String, var script: suspend (TurnHandle) -> TurnResult = { TurnResult.DONE }) : AgentAdapter {
        val turns: MutableList<TurnHandle> = Collections.synchronizedList(mutableListOf())
        override suspend fun status(force: Boolean) = AgentStatus(AgentState.READY, "ok")
        override suspend fun runTurn(turn: TurnHandle): TurnResult = script(turn.also { turns += it })
        override suspend fun models(refresh: Boolean) = ModelOptions(id)
        override suspend fun skills(refresh: Boolean) = emptyList<OwnSkill>()
        override suspend fun forget(conversationId: String) = Unit
    }
    object PlainCipher : SecretCipher {
        override fun encrypt(plain: String) = plain
        override fun decrypt(blob: String): String = blob
    }
    class RecordingAlerts : AgentAlerts {
        val replies: MutableList<Pair<String, TurnStatus>> = Collections.synchronizedList(mutableListOf())
        override fun replyReady(conversation: Conversation, status: TurnStatus) { replies += conversation.id to status }
        override fun approvalWaiting(conversation: Conversation, item: Item.Approval) = Unit
        override fun draftWritten(conversation: Conversation, item: Item.Draft) = Unit
        override fun seen(conversationId: String) = Unit
    }
    /** The demo mailbox, with a delay on moving mail and another unsubscribe answer when a test needs them. */
    class SlowMail(private val base: MailEngine) : MailEngine by base {
        var moveDelayMs = 0L
        var unsubscribeAs: UnsubscribeResult? = null
        var archives = 0
        override suspend fun unsubscribe(id: String): UnsubscribeResult = unsubscribeAs ?: base.unsubscribe(id)
        override suspend fun archive(ids: List<String>): MoveResult {
            archives += ids.size
            if (moveDelayMs > 0) delay(moveDelayMs)
            return base.archive(ids)
        }
    }
    /** One hub on the test scheduler, its adapters, mail and screen. */
    @OptIn(ExperimentalCoroutinesApi::class)
    class HubKit(val test: TestScope, val dir: File = Files.createTempDirectory("rukoo-hub").toFile(),
        settings: AgentSettings = AgentSettings(clark = ClarkSettings(name = "Clark", url = "http://clark", key = "k")), val zone: ZoneId = ZoneId.of("Europe/Amsterdam"),
        private val includeFake: Boolean = false, private val mcpUrl: () -> String? = { null }, startMs: Long = BASE) {
        val clark = ScriptedAdapter("clark")
        val openclaw = ScriptedAdapter("openclaw")
        val clock = Clock { startMs + test.testScheduler.currentTime }
        val engine = MailKit.demoMailbox(File(dir, "test-mail"), test.backgroundScope, clock, zone, UnconfinedTestDispatcher(test.testScheduler))
        val mail = SlowMail(engine)
        val screen = ScreenState(clock)
        val alerts = RecordingAlerts()
        val composer = ComposerController()
        val settingsStore = AgentSettingsStore(File(dir, "agents.json"), PlainCipher).also { store -> if (settings != AgentSettings()) runBlocking { store.update { settings } } }
        val adapters = mutableMapOf<String, AgentAdapter>("clark" to clark, "openclaw" to openclaw)
        private val dispatcher = StandardTestDispatcher(test.testScheduler)
        // Ends with the test, but isn't background work: advanceUntilIdle() runs the hub's turns.
        private val scope = CoroutineScope(SupervisorJob(test.backgroundScope.coroutineContext.job) + dispatcher)
        val hub = newHub()
        fun newHub() = Hub(scope = scope, mail = mail, screen = screen, settings = settingsStore, factory = AdapterFactory { adapters[it] }, dataDir = dir,
            rukooSkills = RukooSkills(FileSkillTree(Fixtures.bundledSkills), null), alerts = alerts, mcpUrl = mcpUrl,
            unsubscribe = ComposerUnsubscribeOpener(mail, composer, { true }), clock = clock, includeFake = includeFake, zone = { zone }, dispatcher = dispatcher, io = dispatcher)
        companion object {
            /** 22 October 2026, 10:00 UTC. */
            const val BASE = 1792663200000L
        }
    }
    object Fixtures {
        fun json(name: String): JsonObject = RukooJson.parseToJsonElement(requireNotNull(javaClass.getResource("/agents/$name")) { "missing fixture $name" }.readText()).jsonObject
        fun dir(name: String): File = File(requireNotNull(javaClass.getResource("/agents/$name")).toURI())
        /** The repository's skills/ folder: the skills the APK bundles. */
        val bundledSkills: File = listOf(File("../../skills"), File("../skills"), File("skills")).first { File(it, "data-deletion-request").isDirectory }
        fun str(e: JsonElement?): String? = (e as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content
        private fun address(e: JsonElement?) = (e as? JsonObject)?.let { Address(str(it["name"]).orEmpty(), str(it["address"]).orEmpty()) }
        /** Desktop's getMessage() shape as the phone's FullMessage. */
        fun full(e: JsonElement?): FullMessage? {
            val o = e as? JsonObject ?: return null
            val id = str(o["id"])!!
            val summary = MessageSummary(id = id, accountId = id.substringBefore(':'), folder = str(o["folder"]).orEmpty(), uid = 1, messageId = str(o["messageId"]),
                subject = str(o["subject"]).orEmpty(), from = address(o["from"]) ?: Address(), to = o["to"]!!.jsonArray.map { address(it)!! },
                cc = o["cc"]?.jsonArray?.map { address(it)!! }.orEmpty(), date = o["date"]!!.jsonPrimitive.long)
            return FullMessage(summary = summary, text = str(o["text"]).orEmpty(),
                unsubscribe = if (o["unsubscribe"]?.jsonPrimitive?.booleanOrNull == true) Unsubscribe(url = "https://example.com/unsubscribe") else null,
                attachments = o["attachments"]!!.jsonArray.map {
                    val a = it.jsonObject
                    AttachmentInfo(a["index"]!!.jsonPrimitive.long.toInt(), str(a["filename"]).orEmpty(), str(a["contentType"]).orEmpty(), a["size"]!!.jsonPrimitive.long)
                })
        }
    }
}
