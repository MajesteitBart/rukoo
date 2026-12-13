package nl.bvdm.rukoo.desktop

import androidx.datastore.preferences.core.PreferenceDataStoreFactory
import java.io.File
import java.nio.file.Files
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.toList
import kotlinx.serialization.json.*
import nl.bvdm.rukoo.agents.*
import nl.bvdm.rukoo.agents.AgentSettings
import nl.bvdm.rukoo.agents.model.*
import nl.bvdm.rukoo.core.RukooJson
import nl.bvdm.rukoo.core.SecretCipher
import nl.bvdm.rukoo.expectFailure
import nl.bvdm.rukoo.mail.MailEngine
import nl.bvdm.rukoo.mail.MailException
import nl.bvdm.rukoo.mail.MailKit
import nl.bvdm.rukoo.mail.model.*
import nl.bvdm.rukoo.mail.model.Account
import nl.bvdm.rukoo.settings.*
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.*
import org.junit.*
import org.junit.Assert.*
import org.junit.rules.TemporaryFolder

/** Pairing with desktop Rukoo and its turn stream, and importing what the computer exports (phonehost.js bundle()). */
class DesktopTest {
    @get:Rule val tmp = TemporaryFolder()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    @After fun tearDown() = scope.cancel()
    private val plain = object : SecretCipher {
        override fun encrypt(plain: String) = plain
        override fun decrypt(blob: String) = blob
    }
    private val bundle = RukooJson.decodeFromString(ExportBundle.serializer(), checkNotNull(javaClass.getResource("/desktop/account-export.json")).readText())
    private val pairing = "ph_k3j9x0m2qa"
    @Test fun `a phone pairs, stores the pairing, streams a turn's lines and refuses ids that could leave the route`() = runBlocking<Unit> {
        MockWebServer().use { server -> val store = AgentSettingsStore(File(tmp.newFolder(), AgentSettingsStore.FILE_NAME), plain)
            val now = 1_761_130_000_000L
            val link = HttpDesktopLink(store, OkHttpClient(), { DeviceInfo(name = "Galaxy Z Fold7", model = "SM-F966B", appVersion = "0.1.0") }, { now })
            fun json(status: Int, body: String) = MockResponse().setResponseCode(status).setHeader("Content-Type", "application/json").setBody(body)
            fun answer(address: String = "127.0.0.1", port: Int = server.port) = json(200, """{"pairingId":"$pairing","token":"phone-token-123","desktop":{"name":"office-pc",""" +
                """"version":"1.4.0","platform":"win32","address":"$address","port":$port},"exportUntil":1761130600000}""")
            server.enqueue(answer())
            val c = link.pair("http://127.0.0.1:${server.port}", "k7qm-2xpa")
            val request = server.takeRequest()
            assertEquals(listOf("POST", "/phone/v1/pair", null), listOf(request.method, request.path, request.getHeader("Authorization")))
            val body = Json.parseToJsonElement(request.body.readUtf8()).jsonObject
            assertEquals(listOf("K7QM-2XPA", "Galaxy Z Fold7", "android"), listOf(body["code"]!!.jsonPrimitive.content, (body["device"] as JsonObject)["name"]!!.jsonPrimitive.content,
                (body["device"] as JsonObject)["platform"]!!.jsonPrimitive.content))
            assertEquals(listOf(pairing, "office-pc", "127.0.0.1", server.port, "phone-token-123", 43, 1_761_130_600_000L, now),
                listOf(c.pairingId, c.name, c.address, c.port, c.token, c.mcpToken.length, c.exportUntil, c.lastSeenAt))
            assertEquals(listOf(c), store.current().computers)
            server.enqueue(answer(address = "100.88.12.34", port = 47800))
            assertEquals("by name it stores the Tailscale IP", "100.88.12.34" to 47800, link.pair("localhost:${server.port}", "K7QM-2XPA").let { it.address to it.port })
            server.takeRequest()
            server.enqueue(json(401, """{"error":"unauthorized"}"""))
            assertEquals(DesktopErrors.UNAUTHORIZED, expectFailure<DesktopException> { link.hello(c.pairingId) }.code)
            server.takeRequest()
            val lines = listOf("""{"seq":1,"type":"started","turnId":"t_abcdefghijkl","conversationId":"c_m3x9a1_ab12cd","agent":"claude"}""", """{"type":"ping"}""",
                """{"seq":2,"type":"provider","patch":{"sessionId":"s-1"}}""", """{"seq":3,"type":"text","delta":"Hello"}""", "", """{"seq":4,"type":"some-future-event"}""",
                """{"seq":5,"type":"done","status":"done"}""")
            server.enqueue(MockResponse().setHeader("Content-Type", "application/x-ndjson").setBody(lines.joinToString("\n", postfix = "\n")))
            val got = link.startTurn(c.pairingId, HostTurnRequest(agent = "claude", conversation = HostConversation("c_m3x9a1_ab12cd", "Re: invoice"), input = "input", text = "Summarize",
                firstTurn = true)).toList()
            val sent = server.takeRequest()
            assertEquals(listOf("POST", "/phone/v1/turns", "Bearer phone-token-123"), listOf(sent.method, sent.path, sent.getHeader("Authorization")))
            val turn = Json.parseToJsonElement(sent.body.readUtf8()).jsonObject
            assertFalse("without an MCP address no mcp", "mcp" in turn)
            assertEquals(listOf(1L, null, 2L, 3L, 5L), got.map { it.seq })
            assertEquals(listOf("t_abcdefghijkl", HostEvent.Ping, mapOf("sessionId" to "s-1"), "Hello", TurnStatus.DONE), listOf((got[0].host as HostEvent.Started).turnId, got[1].host,
                (got[2].host as HostEvent.Provider).patch, (got[3].event as AdapterEvent.Text).delta, (got[4].host as HostEvent.Done).status))
            server.enqueue(MockResponse().setBody("""{"type":"gap"}""" + "\n" + """{"seq":9,"type":"done","status":"stopped"}""" + "\n"))
            val again = link.reattach(c.pairingId, "t_abcdefghijkl", 7).toList()
            assertEquals("/phone/v1/turns/t_abcdefghijkl/events?after=7", server.takeRequest().path)
            assertEquals(HostEvent.Gap to TurnStatus.STOPPED, again[0].host to (again[1].host as HostEvent.Done).status)
            assertEquals(DesktopErrors.INVALID, expectFailure<DesktopException> { link.answerApproval(c.pairingId, "../hello", "a_1", "once") }.code)
            assertEquals(DesktopErrors.INVALID, expectFailure<DesktopException> { link.stopTurn(c.pairingId, "t_1?x=1") }.code)
        }
    }
    @Test fun `an export brings accounts with secrets, mail prefs, reachable agents, shortcuts and settings`() {
        val (accounts, skipped) = DesktopImport.accounts(bundle)
        assertEquals(listOf("bart@example.nl", "bart@gmail.com"), accounts.map { it.email })
        assertEquals(listOf(SkippedAccount("old@yahoo.com", SkipReason.NO_SECRET)), skipped)
        assertEquals("accounts on the general signature stay on it", listOf(null, null, "Groet, Bart"), listOf(accounts[0].signature, accounts[0].signatureHtml, accounts[1].signature))
        val demo = ImportedAccount(id = "demo", type = AccountType.DEMO, auth = AuthKind.NONE, email = "demo@example.com")
        assertEquals("the demo account stays on the computer", emptyList<Any>() to emptyList<Any>(), DesktopImport.accounts(bundle.copy(accounts = listOf(demo))).let { it.first to it.second })
        val exported = bundle.settings.copy(vips = listOf("Sanne@Example.nl", "anna@example.nl"), spam = listOf("deals@shop.example"))
        val phone = MailPrefs(vips = listOf("anna@example.nl"), spam = emptyList(), signature = "Old", signatureHtml = "")
        val next = DesktopImport.prefs(exported, phone)
        assertEquals(listOf(listOf("anna@example.nl", "sanne@example.nl"), listOf("deals@shop.example"), "Bart van der Meeren", ""), listOf(next.vips, next.spam, next.signature, next.signatureHtml))
        val result = DesktopImport.agents(bundle, AgentSettings(), pairing)
        assertEquals(listOf(true, "Clark", "http://100.91.52.84:8642", "hermes-key", false, emptyList<String>(), AgentIds.computer(pairing, ComputerProgram.CLAUDE), true),
            listOf(result.clark, result.settings.clark.name, result.settings.clark.url, result.settings.clark.key, result.openclaw, result.localOnly, result.settings.defaultAgent,
                result.settings.autoMailActions))
        val withToken = DesktopImport.agents(bundle.copy(agents = bundle.agents.copy(openclaw = bundle.agents.openclaw!!.copy(key = "gw"))), AgentSettings(), pairing)
        assertEquals("a loopback agent with a token is named", false to listOf("OpenClaw"), withToken.openclaw to withToken.localOnly)
        val noKey = bundle.copy(agents = bundle.agents.copy(clark = bundle.agents.clark!!.copy(key = "")))
        val current = AgentSettings(clark = ClarkSettings(name = "Clark", url = "http://100.91.52.84:8642", key = "phone-key"))
        assertEquals("an empty key keeps the phone's for the same server", "phone-key", DesktopImport.agents(noKey, current, pairing).settings.clark.key)
        assertEquals("", DesktopImport.agents(noKey, current.copy(clark = current.clark.copy(url = "http://100.1.2.3:8642")), pairing).settings.clark.key)
        val app = DesktopImport.appSettings(bundle.settings, AppSettings(), "en", mapOf("acc-google" to "phone-google"))
        assertEquals(listOf(ThemeMode.DARK, Language.NL, false, false, SwipeAction.ARCHIVE, SwipeAction.STAR, true, 15, Density.COMPACT, SortOrder.UNREAD, "phone-google"),
            listOf(app.theme, app.language, app.darkEmails, app.swipeActions, app.swipeRight, app.swipeLeft, app.notifyMail, app.syncMinutes, app.density, app.sort, app.defaultAccountId))
        assertEquals("Dutch on a Dutch phone keeps following the system", Language.SYSTEM, DesktopImport.appSettings(bundle.settings, AppSettings(), "nl", emptyMap()).language)
    }
    private inner class FakeMail(demo: MailEngine) : MailEngine by demo {
        val list = MutableStateFlow<List<Account>>(emptyList())
        override val accounts: StateFlow<List<Account>> get() = list
        var imported: List<ImportedAccount>? = null
        var importClient: GoogleClient? = null
        var client: GoogleClient? = null
        var failure: MailException? = null
        var mailPrefs = MailPrefs()
        override suspend fun importAccounts(imported: List<ImportedAccount>, googleClient: GoogleClient?): List<Account> {
            failure?.let { throw it }
            this.imported = imported
            importClient = googleClient
            val added = imported.filter { i -> list.value.none { it.email.equals(i.email, ignoreCase = true) } }
                .map { Account(id = "phone-${it.id}", type = it.type, provider = it.provider, auth = it.auth, email = it.email, name = it.name) }
            list.value = list.value + added
            return added
        }
        override suspend fun setGoogleClient(client: GoogleClient) { this.client = client }
        override suspend fun updatePrefs(transform: (MailPrefs) -> MailPrefs): MailPrefs = transform(mailPrefs).also { mailPrefs = it }
    }
    @Test fun `applying an export brings everything over, counts accounts already here and survives a mail failure`() = runBlocking<Unit> {
        val demo = MailKit.demoMailbox(tmp.newFolder("mail"), scope)
        fun stores(): Pair<AgentSettingsStore, SettingsStore> {
            val dir: File = Files.createTempDirectory("rukoo-import").toFile().apply { deleteOnExit() }
            return AgentSettingsStore(File(dir, "agents.json"), plain) to SettingsStore(PreferenceDataStoreFactory.create(scope = scope) { File(dir, "settings.preferences_pb") })
        }
        val mail = FakeMail(demo)
        val (agents, settings) = stores()
        val result = DesktopImport.apply(bundle, pairing, mail, agents, settings, systemLanguage = "en")
        assertEquals(listOf("bart@example.nl", "bart@gmail.com"), result.added.map { it.email })
        assertEquals(listOf(0, 1, true, true, null), listOf(result.alreadyHere, result.skipped.size, result.clark, result.googleClient, result.accountError))
        assertEquals("client-id.apps.googleusercontent.com", mail.client!!.clientId)
        assertEquals(mail.client, mail.importClient)
        assertEquals("hermes-key", agents.current().clark.key)
        assertEquals("phone-acc-google" to Language.NL, settings.current().let { it.defaultAccountId to it.language })
        assertEquals("the general signature goes to the engine", "Bart van der Meeren", mail.mailPrefs.signature)
        assertNull(mail.imported!!.first { it.email == "bart@example.nl" }.signature)
        val here = FakeMail(demo).apply { list.value = listOf(Account(id = "mine", type = AccountType.IMAP, provider = "google", auth = AuthKind.OAUTH2, email = "Bart@Gmail.com", name = "Bart")) }
        val (a3, s3) = stores()
        val counted = DesktopImport.apply(bundle, pairing, here, a3, s3, systemLanguage = "en")
        assertEquals(listOf(listOf("bart@example.nl"), 1, "mine"), listOf(counted.added.map { it.email }, counted.alreadyHere, s3.current().defaultAccountId))
        val failing = FakeMail(demo).apply { failure = MailException("Sign-in failed.") }
        val (a4, s4) = stores()
        val failed = DesktopImport.apply(bundle, pairing, failing, a4, s4, systemLanguage = "en")
        assertEquals(listOf("Sign-in failed.", true, "http://100.91.52.84:8642", ThemeMode.DARK),
            listOf(failed.accountError!!.message, failed.added.isEmpty(), a4.current().clark.url, s4.current().theme))
    }
}
