package nl.bvdm.rukoo.desktop

import android.content.Context
import android.os.Build
import android.provider.Settings
import java.io.IOException
import java.net.InetAddress
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.*
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.*
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import nl.bvdm.rukoo.BuildConfig
import nl.bvdm.rukoo.agents.*
import nl.bvdm.rukoo.agents.AgentSettings
import nl.bvdm.rukoo.agents.model.*
import nl.bvdm.rukoo.agents.model.AgentIds
import nl.bvdm.rukoo.agents.model.ComputerProgram
import nl.bvdm.rukoo.core.*
import nl.bvdm.rukoo.core.Clock
import nl.bvdm.rukoo.core.net.awaitResponse
import nl.bvdm.rukoo.mail.MailEngine
import nl.bvdm.rukoo.mail.MailException
import nl.bvdm.rukoo.mail.model.*
import nl.bvdm.rukoo.mail.model.Account
import nl.bvdm.rukoo.settings.*
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import okio.BufferedSource
class DesktopException(val code: String, val detail: String = "", val status: Int = 0, val retryAfterSeconds: Int? = null) : Exception("$code: $detail")
object DesktopErrors {
    const val WRONG_CODE = "wrong-code"; const val EXPIRED = "expired"
    const val FULL = "full"; const val RATE_LIMITED = "rate-limited"
    const val EXPORT_CLOSED = "export-closed"; const val UNAUTHORIZED = "unauthorized"
    const val BUSY = "busy"; const val INVALID = "invalid"
    const val DISABLED = "disabled"; const val TOO_LARGE = "too-large"
    const val NOT_FOUND = "not-found"; const val UNKNOWN = "unknown"
    const val OFFLINE = "offline"
    /** `404 {"error":"not found"}`: phones aren't let in (switch off, or not over Tailscale), which desktop doesn't tell from a wrong path. */
    const val NOT_ENABLED = "not-enabled"
    const val PROTOCOL = "protocol"; const val INVALID_ADDRESS = "invalid-address"
    const val INVALID_CODE = "invalid-code"; const val UNKNOWN_COMPUTER = "unknown-computer"
}
interface DesktopLink {
    val computers: Flow<List<PairedComputer>>
    suspend fun pair(address: String, code: String): PairedComputer
    suspend fun hello(pairingId: String): HelloResponse
    suspend fun export(pairingId: String): ExportBundle // fails with export-closed outside the window
    suspend fun forget(pairingId: String)
    suspend fun models(pairingId: String, agent: String, refresh: Boolean = false): ModelOptions
    suspend fun skills(pairingId: String, agent: String, refresh: Boolean = false): OwnSkills
    fun startTurn(pairingId: String, request: HostTurnRequest): Flow<HostLine>
    fun reattach(pairingId: String, turnId: String, afterSeq: Long): Flow<HostLine>
    suspend fun answerApproval(pairingId: String, turnId: String, approvalId: String, choice: String)
    suspend fun stopTurn(pairingId: String, turnId: String)
    suspend fun startOver(pairingId: String, turnId: String, requestId: String, input: String)
    suspend fun forgetConversation(pairingId: String, agent: String, conversationId: String)
}
// The phone <-> computer wire format, spec 3 §7 exactly. Field names are the JSON names; toString() never shows a secret.
@Serializable data class DeviceInfo(val name: String, val platform: String = "android", val model: String = "", val appVersion: String = "")
@Serializable data class PairRequest(val code: String, val device: DeviceInfo)
@Serializable data class DesktopInfo(val name: String = "", val version: String = "", val address: String = "", val port: Int = 47800)
@Serializable
data class PairResponse(val pairingId: String, val token: String, val desktop: DesktopInfo = DesktopInfo(), val exportUntil: Long? = null) {
    override fun toString() = "PairResponse(pairingId=$pairingId, desktop=$desktop, exportUntil=$exportUntil)"
}
@Serializable
data class HostAgentInfo(val enabled: Boolean = false, val state: String = "unknown", val detail: String = "", val model: String? = null,
    val access: String? = null)
@Serializable data class HelloResponse(val desktop: DesktopInfo = DesktopInfo(), val pairingId: String = "", val exportUntil: Long? = null,
    val agents: Map<String, HostAgentInfo> = emptyMap())
@Serializable
data class ExportedSettings(val defaultAccountId: String? = null, val language: String? = null, val theme: String? = null, val signature: String? = null,
    val signatureHtml: String? = null, val vips: List<String> = emptyList(), val spam: List<String> = emptyList(), val syncInterval: Int? = null,
    val hiddenViews: List<String> = emptyList(), val darkEmails: Boolean? = null, val swipeActions: Boolean? = null, val swipeRight: String? = null,
    val swipeLeft: String? = null, val notifications: Boolean? = null, val sort: String? = null, val density: String? = null)
@Serializable
data class ExportedClark(val enabled: Boolean = true, val name: String = "Hermes", val url: String = "", val key: String = "", val model: String = "") {
    override fun toString() = "ExportedClark(enabled=$enabled, name=$name, url=$url, model=$model)"
}
@Serializable
data class ExportedOpenClaw(val enabled: Boolean = true, val url: String = "", val key: String = "", val agent: String = "", val model: String = "") {
    override fun toString() = "ExportedOpenClaw(enabled=$enabled, url=$url, agent=$agent, model=$model)"
}
@Serializable data class ExportedLocalAgent(val enabled: Boolean = true, val model: String = "", val access: String = "")
@Serializable data class ExportedMcp(val port: Int = 47800)
@Serializable data class ExportedAgents(val defaultAgent: String = "clark", val autoMailActions: Boolean = false, val shortcuts: JsonElement? = null,
    val clark: ExportedClark? = null, val openclaw: ExportedOpenClaw? = null, val claude: ExportedLocalAgent? = null,
    val codex: ExportedLocalAgent? = null, val mcp: ExportedMcp? = null)
@Serializable
data class ExportBundle(val version: Int = 1, val exportedAt: Long = 0, val desktop: DesktopInfo = DesktopInfo(), val google: GoogleClient? = null,
    val accounts: List<ImportedAccount> = emptyList(), val settings: ExportedSettings = ExportedSettings(), val agents: ExportedAgents = ExportedAgents()) {
    override fun toString() = "ExportBundle(accounts=${accounts.size}, desktop=$desktop)"
}
@Serializable data class HostConversation(val id: String, val title: String = "", val provider: Map<String, String> = emptyMap())
@Serializable data class HostFile(val id: String, val name: String, val type: String, val kind: String = "image", val size: Long, val data: String) {
    override fun toString() = "HostFile(id=$id, name=$name, size=$size)"
}
@Serializable data class HostMcp(val url: String, val token: String) { override fun toString() = "HostMcp(url=$url)" }
@Serializable data class HostSkill(val name: String)
@Serializable data class HostTurnRequest(val agent: String, val conversation: HostConversation, val input: String, val text: String,
    val instructions: String? = null, val action: String? = null, val skills: List<HostSkill> = emptyList(), val firstTurn: Boolean = false,
    val model: String? = null, val effort: String? = null, val files: List<HostFile> = emptyList(), val emails: List<String> = emptyList(),
    val mcp: HostMcp? = null) // the phone's MCP endpoint and the token for this computer; null (left out) when the phone serves no tools now
@Serializable data class ChoiceBody(val choice: String)
@Serializable data class StartOverBody(val input: String)
@Serializable data class ForgetBody(val agent: String, val conversationId: String)
@Serializable data class HostErrorBody(val error: String = "unknown", val detail: String = "")
object PairingCode { // the 8-character code desktop Rukoo shows as `XXXX-XXXX` while it pairs a phone (phonehost.js newCode)
    const val ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ" // crockford base32 without I, L, O and U, as phonehost.js CODE_ALPHABET
    const val LENGTH = 8
    fun normalize(input: String): String? { // as phonehost.js normalizeCode
        val code = input.uppercase().filterNot { it.isWhitespace() || it == '-' }.map { if (it == 'O') '0' else if (it == 'I' || it == 'L') '1' else it }
            .joinToString("")
        return code.takeIf { it.length == LENGTH && it.all { c -> c in ALPHABET } }
    }
    fun format(code: String): String = if (code.length == LENGTH) code.substring(0, 4) + "-" + code.substring(4) else code
}
data class DesktopAddress(val host: String, val port: Int = DEFAULT_PORT) {
    val baseUrl: String get() = "http://${if (':' in host) "[$host]" else host}:$port"
    companion object {
        const val DEFAULT_PORT = 47800 // desktop Rukoo's Tailscale listener (agents.json mcp.port)
        private val HOST_NAME = Regex("^[A-Za-z0-9]([A-Za-z0-9-]{0,62})(\\.[A-Za-z0-9]([A-Za-z0-9-]{0,62}))*\\.?$")
        private val IPV6 = Regex("^[0-9A-Fa-f:.]+$")
        fun parse(input: String): DesktopAddress? {
            var s = input.trim()
            if (s.isEmpty() || s.any { it.isWhitespace() }) return null
            val scheme = s.substringBefore("://", "")
            if (scheme.isNotEmpty()) {
                if (!scheme.equals("http", ignoreCase = true)) return null // the listener speaks plain HTTP; Tailscale encrypts the link
                s = s.substringAfter("://")
            }
            s = s.substringBefore('/').substringBefore('?').substringBefore('#')
            if (s.isEmpty() || '@' in s) return null
            val host: String; val portText: String?
            if (s.startsWith("[")) {
                val end = s.indexOf(']')
                if (end < 0) return null
                host = s.substring(1, end); val rest = s.substring(end + 1)
                portText = if (rest.isEmpty()) null else rest.removePrefix(":").takeIf { rest.startsWith(":") } ?: return null
                if (!IPV6.matches(host)) return null
            } else if (s.count { it == ':' } > 1) {
                if (!IPV6.matches(s)) return null // a bare IPv6 address has no room for a port
                host = s; portText = null
            } else {
                host = s.substringBefore(':'); portText = if (':' in s) s.substringAfter(':') else null
                if (!HOST_NAME.matches(host)) return null
            }
            val port = if (portText == null) DEFAULT_PORT else portText.toIntOrNull()?.takeIf { it in 1..65535 } ?: return null
            return DesktopAddress(host.trimEnd('.').lowercase(), port)
        }
    }
}
object DesktopDevice { // how this phone introduces itself when it pairs: the computer lists it under this name ("Galaxy Z Fold7")
    fun info(context: Context): DeviceInfo {
        val name = runCatching { Settings.Global.getString(context.contentResolver, Settings.Global.DEVICE_NAME) }.getOrNull()?.trim()?.ifEmpty { null }
            ?: listOf(Build.MANUFACTURER.replaceFirstChar { it.uppercase() }, Build.MODEL).filter { it.isNotBlank() }.joinToString(" ")
        return DeviceInfo(name = name.take(60), platform = "android", model = Build.MODEL.orEmpty().take(60), appVersion = BuildConfig.VERSION_NAME)
    }
}
data class SkippedAccount(val email: String, val reason: SkipReason)
enum class SkipReason { NO_SECRET } // NO_SECRET: the computer couldn't decrypt its password or Google sign-in (another Windows user, a new keyring)
data class ImportResult(val added: List<Account> = emptyList(), val alreadyHere: Int = 0, val skipped: List<SkippedAccount> = emptyList(),
    val clark: Boolean = false, val openclaw: Boolean = false, val localOnly: List<String> = emptyList(), val googleClient: Boolean = false,
    val accountError: MailException? = null) // set when the accounts couldn't be added; the agent and app settings came over all the same
data class AgentImport(val settings: AgentSettings, val clark: Boolean, val openclaw: Boolean, val localOnly: List<String>)
object DesktopImport {
    fun accounts(bundle: ExportBundle): Pair<List<ImportedAccount>, List<SkippedAccount>> {
        val skipped = mutableListOf<SkippedAccount>(); val out = mutableListOf<ImportedAccount>()
        for (a in bundle.accounts) {
            if (a.type == AccountType.DEMO || a.auth == AuthKind.NONE) continue
            val secret = if (a.auth == AuthKind.OAUTH2) a.refreshToken else a.password
            if (a.secretError != null || secret.isNullOrEmpty()) skipped += SkippedAccount(a.email, SkipReason.NO_SECRET) else out += a
        }
        return out to skipped
    }
    fun prefs(exported: ExportedSettings, current: MailPrefs): MailPrefs {
        fun join(a: List<String>, b: List<String>) = (a + b).map { it.trim().lowercase() }.filter { it.isNotEmpty() }.distinct()
        val text = exported.signature.orEmpty(); val html = exported.signatureHtml.orEmpty()
        val signed = text.isNotBlank() || html.isNotBlank()
        return current.copy(vips = join(current.vips, exported.vips), spam = join(current.spam, exported.spam),
            signature = if (signed) text else current.signature, signatureHtml = if (signed) html else current.signatureHtml)
    }
    fun googleClient(bundle: ExportBundle): GoogleClient? = bundle.google?.takeIf { it.clientId.isNotBlank() && it.clientSecret.isNotBlank() }
    fun agents(bundle: ExportBundle, current: AgentSettings, pairingId: String): AgentImport {
        val exported = bundle.agents; val localOnly = mutableListOf<String>()
        var clark = current.clark; var tookClark = false
        exported.clark?.takeIf { it.url.isNotBlank() }?.let { c ->
            if (UrlHosts.isLoopback(c.url)) { localOnly += c.name.ifBlank { "Hermes" } } else {
                val url = c.url.trim().trimEnd('/')
                val key = c.key.ifBlank { if (sameServer(current.clark.url, url)) current.clark.key else "" }
                clark = ClarkSettings(enabled = c.enabled, name = c.name.trim().ifBlank { "Hermes" }, url = url, key = key, model = c.model.trim())
                tookClark = true
            }
        }
        var openclaw = current.openclaw; var tookOpenClaw = false
        exported.openclaw?.takeIf { it.url.isNotBlank() }?.let { o ->
            // Desktop's default gateway address; only a gateway that set a token is one the user really uses.
            if (UrlHosts.isLoopback(o.url)) { if (o.key.isNotBlank()) localOnly += "OpenClaw" } else {
                val url = o.url.trim().trimEnd('/')
                val token = o.key.ifBlank { if (sameServer(current.openclaw.url, url)) current.openclaw.token else "" }
                openclaw = OpenClawSettings(enabled = o.enabled, url = url, token = token, agentId = o.agent.trim(), model = o.model.trim(),
                    remote = current.openclaw.remote)
                tookOpenClaw = true
            }
        }
        val default = when (exported.defaultAgent) {
            AgentIds.CLARK -> AgentIds.CLARK.takeIf { clark.configured }
            AgentIds.OPENCLAW -> AgentIds.OPENCLAW.takeIf { openclaw.configured }
            else -> ComputerProgram.entries.firstOrNull { it.wire == exported.defaultAgent }?.let { AgentIds.computer(pairingId, it) }
        } ?: current.defaultAgent
        val settings = current.copy(defaultAgent = default, autoMailActions = exported.autoMailActions,
            shortcuts = exported.shortcuts?.let { QuickActions.entries(it) }?.let(QuickActions::stored) ?: current.shortcuts,
            clark = clark, openclaw = openclaw) // shortcuts are rebuilt from what passed the rules, never stored as they came
        return AgentImport(settings, tookClark, tookOpenClaw, localOnly)
    }
    fun appSettings(exported: ExportedSettings, current: AppSettings, systemLanguage: String?, accountIds: Map<String, String>): AppSettings {
        val language = mapOf("en" to Language.EN, "nl" to Language.NL)[exported.language?.lowercase()?.substringBefore('-')]
            ?.takeIf { current.language == Language.SYSTEM }
            ?.let { wanted -> if (wanted.tag?.substringBefore('-') == systemLanguage?.lowercase()) Language.SYSTEM else wanted } ?: current.language
        val theme = mapOf("system" to ThemeMode.SYSTEM, "light" to ThemeMode.LIGHT, "dark" to ThemeMode.DARK)[exported.theme] ?: current.theme
        val density = mapOf("standard" to Density.STANDARD, "compact" to Density.COMPACT)[exported.density] ?: current.density
        return current.copy(theme = theme, language = language, darkEmails = exported.darkEmails ?: current.darkEmails,
            swipeActions = exported.swipeActions ?: current.swipeActions, swipeRight = SwipeAction.of(exported.swipeRight) ?: current.swipeRight,
            swipeLeft = SwipeAction.of(exported.swipeLeft) ?: current.swipeLeft, notifyMail = exported.notifications ?: current.notifyMail,
            syncMinutes = exported.syncInterval?.coerceIn(0, 24 * 60) ?: current.syncMinutes, density = density,
            sort = SortOrder.entries.firstOrNull { it.wire == exported.sort } ?: current.sort,
            defaultAccountId = exported.defaultAccountId?.let(accountIds::get) ?: current.defaultAccountId)
    }
    suspend fun apply(bundle: ExportBundle, pairingId: String, mail: MailEngine, agentStore: AgentSettingsStore, settingsStore: SettingsStore,
        systemLanguage: String?,
    ): ImportResult {
        var agentImport: AgentImport? = null
        agentStore.update { current -> agents(bundle, current, pairingId).also { agentImport = it }.settings }
        val client = googleClient(bundle)
        val clientSet = client != null && runCatching { mail.setGoogleClient(client) }.isSuccess
        importPrefs(bundle.settings, mail); val (accounts, skipped) = accounts(bundle)
        val before = mail.accounts.value.map { it.email.lowercase() }.toSet()
        val accountError = if (accounts.isEmpty()) null else try { mail.importAccounts(accounts, client); null } catch (e: MailException) { e }
        val now = mail.accounts.value; val byEmail = now.associateBy { it.email.lowercase() }
        val ids = bundle.accounts.mapNotNull { a -> byEmail[a.email.lowercase()]?.let { a.id to it.id } }.toMap()
        settingsStore.update { appSettings(bundle.settings, it, systemLanguage, ids) }
        val taken = agentImport!!
        return ImportResult(added = now.filter { it.email.lowercase() !in before }, alreadyHere = accounts.count { it.email.lowercase() in before },
            skipped = skipped, clark = taken.clark, openclaw = taken.openclaw, localOnly = taken.localOnly, googleClient = clientSet,
            accountError = accountError)
    }
    private suspend fun importPrefs(exported: ExportedSettings, mail: MailEngine) { // VIPs, spam addresses and the general signature. Never fails the import
        recoverUnlessCancelled({ e ->
            if (e is MailException) {
                AppLog.w(TAG, "the computer's HTML signature didn't come over", e)
                recoverUnlessCancelled({ e2 -> AppLog.w(TAG, "the computer's mail settings didn't come over", e2) }) {
                    mail.updatePrefs { prefs(exported.copy(signatureHtml = null), it) }
                }
            } else AppLog.w(TAG, "the computer's mail settings didn't come over", e)
        }) { mail.updatePrefs { prefs(exported, it) } }
    }
    private const val TAG = "DesktopImport"
    private fun sameServer(a: String, b: String) = a.trim().trimEnd('/').equals(b.trim().trimEnd('/'), ignoreCase = true)
}
object UrlHosts {
    fun host(raw: String): String? {
        val rest = raw.trim().substringAfter("://", "").ifEmpty { return null }
        val authority = rest.substringBefore('/').substringBefore('?').substringBefore('#').substringAfterLast('@')
        val host = if (authority.startsWith("[")) authority.substringAfter('[').substringBefore(']') else authority.substringBefore(':')
        return host.lowercase().trimEnd('.').takeIf { it.isNotEmpty() }
    }
    fun isLoopback(raw: String): Boolean {
        val host = host(raw) ?: return false
        return host == "localhost" || host.endsWith(".localhost") || host == "::1" || host == "0.0.0.0" || host.startsWith("127.")
    }
}
class HttpDesktopLink(private val store: AgentSettingsStore, http: OkHttpClient, private val device: () -> DeviceInfo,
    private val clock: Clock = Clock.System,
) : DesktopLink {
    // Node's http server closes a connection after 5 s without a request: idle connections go before that.
    private val client: OkHttpClient = http.newBuilder().connectTimeout(CONNECT_TIMEOUT_S, TimeUnit.SECONDS)
        .readTimeout(READ_TIMEOUT_S, TimeUnit.SECONDS).callTimeout(0, TimeUnit.MILLISECONDS).followRedirects(false)
        .connectionPool(ConnectionPool(MAX_IDLE_CONNECTIONS, KEEP_ALIVE_S, TimeUnit.SECONDS)).build()
    // A turn must not be sent twice (the computer would start it twice): no retry, and never a pooled connection it may have closed.
    private val streams: OkHttpClient = client.newBuilder().readTimeout(STREAM_READ_TIMEOUT_S, TimeUnit.SECONDS)
        .retryOnConnectionFailure(false).connectionPool(ConnectionPool(0, 1, TimeUnit.SECONDS)).build()
    override val computers: Flow<List<PairedComputer>> = store.settings.map { it.computers }.distinctUntilChanged()
    override suspend fun pair(address: String, code: String): PairedComputer {
        val target = DesktopAddress.parse(address) ?: throw DesktopException(DesktopErrors.INVALID_ADDRESS)
        val normalized = PairingCode.normalize(code) ?: throw DesktopException(DesktopErrors.INVALID_CODE)
        val body = encode(PairRequest.serializer(), PairRequest(PairingCode.format(normalized), device()))
        val answer = exchange(target.baseUrl + "/phone/v1/pair", body, PairResponse.serializer())
        if (!PAIRING_ID.matches(answer.pairingId) || answer.token.isBlank() || answer.token.length > 512) {
            throw DesktopException(DesktopErrors.PROTOCOL, "the pairing answer had no usable id or token")
        }
        val reported = answer.desktop; val now = clock.now()
        // A typed IP stays; a MagicDNS name becomes the reported Tailscale IP. Other reported addresses may not be reachable.
        val reportedIp = reported.address.trim().takeIf { isIpLiteral(it) && isTailscaleIp(it) }
        val useReported = !isIpLiteral(target.host) && reportedIp != null
        val computer = PairedComputer(pairingId = answer.pairingId, name = reported.name.trim().ifBlank { target.host }.take(80),
            address = if (useReported) reportedIp!! else target.host,
            port = if (useReported) reported.port.takeIf { it in 1..65535 } ?: target.port else target.port, token = answer.token,
            mcpToken = Ids.token(), exportUntil = answer.exportUntil, version = reported.version.take(40), pairedAt = now, lastSeenAt = now)
        var replaced = emptyList<PairedComputer>()
        store.update { s ->
            replaced = s.computers.filter { it.isSameComputer(computer) } // pairing a computer again replaces its pairing
            s.copy(computers = s.computers.filterNot { it.isSameComputer(computer) } + computer)
        }
        for (old in replaced) withTimeoutOrNull(FORGET_TIMEOUT_MS) { runCatching { unpairRemote(old) } }
        return computer
    }
    override suspend fun hello(pairingId: String): HelloResponse = request(computer(pairingId), "GET", "/phone/v1/hello", null, HelloResponse.serializer())
        .also { h -> seen(pairingId) { it.copy(name = h.desktop.name.trim().ifBlank { it.name }.take(80),
            version = h.desktop.version.ifBlank { it.version }.take(40), exportUntil = h.exportUntil) } }
    override suspend fun export(pairingId: String): ExportBundle {
        val c = computer(pairingId)
        val bundle = try { request(c, "GET", "/phone/v1/export", null, ExportBundle.serializer(), maxBytes = EXPORT_MAX_BYTES) } catch (e: DesktopException) {
            if (e.code == DesktopErrors.EXPORT_CLOSED) seen(pairingId) { it.copy(exportUntil = null) }; throw e
        }
        seen(pairingId) { it.copy(exportUntil = null) } // the window closes when the computer sent the bundle
        return bundle
    }
    override suspend fun forget(pairingId: String) {
        store.current().computer(pairingId)?.let { c -> withTimeoutOrNull(FORGET_TIMEOUT_MS) { runCatching { unpairRemote(c) } } }
        store.update { s -> s.copy(computers = s.computers.filterNot { it.pairingId == pairingId }) }
    }
    private suspend fun unpairRemote(c: PairedComputer) { call(c, "DELETE", "/phone/v1/pairing", "", touch = false) }
    override suspend fun models(pairingId: String, agent: String, refresh: Boolean): ModelOptions =
        request(computer(pairingId), "GET", listPath(agent, "models", refresh), null, ModelOptions.serializer())
    override suspend fun skills(pairingId: String, agent: String, refresh: Boolean): OwnSkills =
        request(computer(pairingId), "GET", listPath(agent, "skills", refresh), null, OwnSkills.serializer())
    private fun listPath(agent: String, what: String, refresh: Boolean): String {
        if (agent !in AGENTS) throw DesktopException(DesktopErrors.INVALID, "agent must be claude or codex")
        return "/phone/v1/agents/$agent/$what" + if (refresh) "?refresh=1" else ""
    }
    override fun startTurn(pairingId: String, request: HostTurnRequest): Flow<HostLine> = stream(pairingId) { c ->
        if (request.agent !in AGENTS) throw DesktopException(DesktopErrors.INVALID, "agent must be claude or codex")
        build(c, "POST", "/phone/v1/turns", encode(HostTurnRequest.serializer(), request))
    }
    override fun reattach(pairingId: String, turnId: String, afterSeq: Long): Flow<HostLine> =
        stream(pairingId) { c -> build(c, "GET", "/phone/v1/turns/${id(turnId)}/events?after=${afterSeq.coerceAtLeast(0)}", null) }
    override suspend fun answerApproval(pairingId: String, turnId: String, approvalId: String, choice: String) {
        val path = "/phone/v1/turns/${id(turnId)}/approvals/${id(approvalId)}"
        call(computer(pairingId), "POST", path, encode(ChoiceBody.serializer(), ChoiceBody(choice)))
    }
    override suspend fun stopTurn(pairingId: String, turnId: String) {
        try { call(computer(pairingId), "POST", "/phone/v1/turns/${id(turnId)}/stop", "") }
        catch (e: DesktopException) { if (e.code != DesktopErrors.NOT_FOUND) throw e } // the turn already ended there
    }
    override suspend fun startOver(pairingId: String, turnId: String, requestId: String, input: String) {
        val path = "/phone/v1/turns/${id(turnId)}/start-over/${id(requestId)}"
        call(computer(pairingId), "POST", path, encode(StartOverBody.serializer(), StartOverBody(input)))
    }
    override suspend fun forgetConversation(pairingId: String, agent: String, conversationId: String) {
        val body = encode(ForgetBody.serializer(), ForgetBody(agent, conversationId))
        call(computer(pairingId), "POST", "/phone/v1/conversations/forget", body)
    }
    private fun computer(pairingId: String): PairedComputer =
        store.current().computer(pairingId) ?: throw DesktopException(DesktopErrors.UNKNOWN_COMPUTER)
    private fun id(value: String): String =
        value.takeIf { SEGMENT.matches(it) } ?: throw DesktopException(DesktopErrors.INVALID, "not an id the computer hands out")
    private fun build(c: PairedComputer, method: String, path: String, body: String?): Request = Request.Builder()
        .url(DesktopAddress(c.address, c.port).baseUrl + path).header("Authorization", "Bearer ${c.token}")
        .header("Accept", "application/json, application/x-ndjson").method(method, body?.let(::jsonBody)).build()
    private suspend fun <T> request(c: PairedComputer, method: String, path: String, body: String?, serializer: KSerializer<T>,
        maxBytes: Long = MAX_BYTES): T = decode(serializer, call(c, method, path, body, maxBytes))
    private suspend fun call(c: PairedComputer, method: String, path: String, body: String?, maxBytes: Long = MAX_BYTES, touch: Boolean = true): String =
        send(build(c, method, path, body), maxBytes).also { if (touch) seen(c.pairingId) }
    private suspend fun <T> exchange(url: String, body: String, serializer: KSerializer<T>): T =
        decode(serializer, send(Request.Builder().url(url).header("Accept", "application/json").post(jsonBody(body)).build(), MAX_BYTES))
    private suspend fun send(request: Request, maxBytes: Long): String {
        val response = try { client.newCall(request).awaitResponse() } catch (e: IOException) { throw offline(e) }
        return withContext(Dispatchers.IO) {
            response.use {
                if (!it.isSuccessful) throw errorOf(it)
                try { it.body?.let { b -> readCapped(b, maxBytes) }.orEmpty() } catch (e: IOException) { throw offline(e) }
            }
        }
    }
    private fun stream(pairingId: String, request: (PairedComputer) -> Request): Flow<HostLine> = callbackFlow {
        val call = streams.newCall(request(computer(pairingId)))
        launch(Dispatchers.IO) {
            try {
                call.execute().use { response ->
                    if (!response.isSuccessful) throw errorOf(response)
                    val source = response.body?.source() ?: throw DesktopException(DesktopErrors.PROTOCOL, "empty stream")
                    var first = true
                    while (true) {
                        val line = nextLine(source) ?: break
                        if (first) { first = false; seen(pairingId) }
                        HostStream.parse(line)?.let { send(it) }
                    }
                }
                channel.close()
            } catch (e: DesktopException) {
                channel.close(e)
            } catch (e: IOException) {
                channel.close(if (call.isCanceled()) null else offline(e)) // A cancelled call fails its read too; then nobody is listening any more
            }
        }
        awaitClose { call.cancel() }
    }
    private fun nextLine(source: BufferedSource): String? {
        val at = source.indexOf('\n'.code.toByte(), 0, MAX_LINE + 2)
        if (at >= 0) {
            val length = if (at > 0 && source.buffer[at - 1] == '\r'.code.toByte()) at - 1 else at
            if (length > MAX_LINE) throw tooLong()
            return source.readUtf8(length).also { source.skip(at + 1 - length) }
        }
        if (source.buffer.size > MAX_LINE) throw tooLong()
        return if (source.buffer.size == 0L) null else source.readUtf8() // the stream ended: what came after the last line end is a last line
    }
    private fun tooLong() = DesktopException(DesktopErrors.PROTOCOL, "a stream line is too long")
    private suspend fun seen(pairingId: String, change: (PairedComputer) -> PairedComputer = { it }) {
        val now = clock.now(); val before = store.current().computer(pairingId) ?: return
        val last = before.lastSeenAt
        // A computer that answers every few seconds shouldn't rewrite agents.json each time.
        if (change(before) == before && !(last == null || now - last >= SEEN_SAVE_MS)) return
        store.update { s -> s.copy(computers = s.computers.map { if (it.pairingId == pairingId) change(it).copy(lastSeenAt = now) else it }) }
    }
    private fun <T> encode(serializer: KSerializer<T>, value: T): String = RukooJson.encodeToString(serializer, value)
    private fun <T> decode(serializer: KSerializer<T>, text: String): T = try { RukooJson.decodeFromString(serializer, text) }
        catch (e: IllegalArgumentException) { throw DesktopException(DesktopErrors.PROTOCOL, "the answer wasn't the expected JSON") }
    companion object {
        val AGENTS = setOf("claude", "codex"); private const val CONNECT_TIMEOUT_S = 10L
        private const val READ_TIMEOUT_S = 30L; private const val MAX_IDLE_CONNECTIONS = 2
        private const val KEEP_ALIVE_S = 4L
        const val STREAM_READ_TIMEOUT_S = 45L // above the computer's 15 s heartbeat
        private const val FORGET_TIMEOUT_MS = 5_000L; private const val SEEN_SAVE_MS = 60_000L
        private const val MAX_BYTES = 4L * 1024 * 1024
        private const val EXPORT_MAX_BYTES = 32L * 1024 * 1024 // accounts with their signatures, which can carry pictures
        private const val ERROR_MAX_BYTES = 64L * 1024; private const val MAX_LINE = 1_000_000L
        private val PAIRING_ID = Regex("^ph_[a-z0-9]{10}$")
        private val SEGMENT = Regex("^[A-Za-z0-9_-]{1,40}$") // phonehost.js ID: the turn, approval and start-over ids it hands out
        private val IPV4 = Regex("^(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})$")
        private val JSON = "application/json; charset=utf-8".toMediaType()
        private val STATUS_CODES = mapOf(401 to DesktopErrors.UNAUTHORIZED, 403 to DesktopErrors.EXPORT_CLOSED, 404 to DesktopErrors.NOT_ENABLED,
            413 to DesktopErrors.TOO_LARGE, 422 to DesktopErrors.INVALID, 429 to DesktopErrors.RATE_LIMITED)
        private fun jsonBody(text: String): RequestBody = text.toRequestBody(JSON)
        internal fun isIpLiteral(s: String): Boolean = IPV4.matchEntire(s)?.groupValues?.drop(1)?.all { (it.toIntOrNull() ?: 256) <= 255 } == true ||
            (':' in s && s.all { it.isLetterOrDigit() || it == ':' || it == '.' })
        internal fun isTailscaleIp(s: String): Boolean = runCatching { Tailnet.isTailscaleAddress(InetAddress.getByName(s)) }.getOrDefault(false)
        internal fun errorOf(response: Response): DesktopException {
            val text = runCatching { response.body?.let { readCapped(it, ERROR_MAX_BYTES) } }.getOrNull().orEmpty()
            val body = runCatching { RukooJson.decodeFromString(HostErrorBody.serializer(), text) }.getOrNull()
            val status = response.code
            val code = when {
                body == null || body.error.isBlank() -> STATUS_CODES[status] ?: DesktopErrors.UNKNOWN
                body.error == "not found" -> DesktopErrors.NOT_ENABLED // with a space: phones aren't let in there
                else -> body.error.take(40)
            }
            val retry = response.header("Retry-After")?.trim()?.toIntOrNull()?.takeIf { it >= 0 }
            return DesktopException(code, body?.detail.orEmpty().take(300), status, retry)
        }
        private fun readCapped(body: ResponseBody, max: Long): String {
            val source = body.source()
            if (source.request(max + 1)) throw DesktopException(DesktopErrors.TOO_LARGE, "the answer is larger than $max bytes")
            return source.buffer.readUtf8()
        }
        private fun offline(e: IOException) = DesktopException(DesktopErrors.OFFLINE, e.javaClass.simpleName) // never the request: it carries the token
        // The listener's address, not the name: two computers can share a host name.
        private fun PairedComputer.isSameComputer(other: PairedComputer): Boolean = address.equals(other.address, ignoreCase = true) && port == other.port
    }
}
