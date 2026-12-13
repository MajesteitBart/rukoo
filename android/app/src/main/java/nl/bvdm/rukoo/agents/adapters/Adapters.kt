package nl.bvdm.rukoo.agents.adapters

import java.io.File
import java.io.IOException
import java.io.InterruptedIOException
import java.security.MessageDigest
import java.util.Base64
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlinx.coroutines.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.*
import kotlinx.serialization.json.*
import nl.bvdm.rukoo.BuildConfig
import nl.bvdm.rukoo.R
import nl.bvdm.rukoo.agents.*
import nl.bvdm.rukoo.agents.AgentSettings
import nl.bvdm.rukoo.agents.model.*
import nl.bvdm.rukoo.core.*
import nl.bvdm.rukoo.core.Clock
import nl.bvdm.rukoo.core.net.awaitResponse
import nl.bvdm.rukoo.core.net.readResponse
import nl.bvdm.rukoo.desktop.*
import okhttp3.*
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import okio.*
import okio.ByteString.Companion.encodeUtf8
typealias AdapterTexts = AppStrings
class DefaultAdapterFactory(private val deps: AdapterDeps, private val hub: () -> AgentHub? = { null },
    private val fakeTools: FakeTools = FakeTools.None, private val allFake: Boolean = false, private val debug: Boolean = BuildConfig.DEBUG,
    private val texts: AdapterTexts = ResourceStrings { deps.context.resources }, private val fakeScale: Double = 1.0,
) : AdapterFactory {
    private val adapters = ConcurrentHashMap<String, AgentAdapter>()
    private val hello = HelloCache(deps.desktop, deps.scope, deps.clock)
    override fun create(agentId: String): AgentAdapter? {
        val computer = AgentIds.parseComputer(agentId)
        val fake = debug && (agentId == AgentIds.FAKE || (allFake && AgentIds.isKnown(agentId)))
        if (!fake && computer != null && deps.settings.current().computer(computer.first) == null) { adapters.remove(agentId); return null }
        adapters[agentId]?.let { return it }; val made = build(agentId, fake) ?: return null
        return adapters.putIfAbsent(agentId, made) ?: made
    }
    private fun build(agentId: String, fake: Boolean): AgentAdapter? {
        if (fake) return FakeAdapter(agentId, fakeTools, hub, fakeScale)
        val settings = deps.settings
        return when (agentId) {
            AgentIds.CLARK -> HermesAdapter({ settings.current().clark }, deps.http, deps.scope, texts, deps.clock)
            AgentIds.OPENCLAW -> OpenClawAdapter({ settings.current().openclaw }, deps.http, deps.scope, texts, deps.clock)
            else -> {
                val (pairingId, program) = AgentIds.parseComputer(agentId) ?: return null
                ComputerAdapter(pairingId, program, { settings.current() }, deps.desktop, hello, deps.scope, texts, deps.clock)
            }
        }
    }
}
// hermes.js/openclaw.js status cache: kept [ttlMs] per key, a running check (in [scope]) is shared, only the newest may fill it.
internal class StatusCache<T>(private val scope: CoroutineScope, private val clock: Clock, private val ttlMs: Long = 30_000) {
    private class Entry<T>(val key: String, val at: Long, val value: T)
    private val lock = Any()
    private var cache: Entry<T>? = null
    private var checking: Pair<String, Deferred<T>>? = null
    private var checks = 0; private var cachedCheck = 0
    suspend fun get(key: String, force: Boolean, check: suspend () -> T): T {
        val running: Deferred<T> = synchronized(lock) {
            val c = cache
            if (!force && c != null && c.key == key && clock.now() - c.at < ttlMs) return c.value
            val shared = checking
            if (!force && shared != null && shared.first == key) shared.second else {
                val n = ++checks
                lateinit var self: Deferred<T>
                // Lazy, so the body can't run (on an immediate dispatcher) before `self` is set; await starts it.
                self = scope.async(start = CoroutineStart.LAZY) {
                    try {
                        val value = check()
                        synchronized(lock) { if (n > cachedCheck) { cachedCheck = n; cache = Entry(key, clock.now(), value) } }
                        value
                    } finally { synchronized(lock) { if (checking?.second === self) checking = null } }
                }
                checking = key to self
                self
            }
        }
        return running.await()
    }
    fun invalidate() = synchronized(lock) { cache = null; cachedCheck = checks }
}
// The HTTP plumbing of Hermes and OpenClaw (desktop's http.js): plain OkHttp to a Tailscale address, never following redirects.
internal const val CONNECT_TIMEOUT = 8_000L
private val JSON_MEDIA = "application/json; charset=utf-8".toMediaType()
internal fun clip(text: String?, max: Int): String = (text ?: "").let { s -> if (s.length > max) s.take(max - 1) + "…" else s }
internal fun sha256Hex(text: String): String =
    MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }
internal fun describe(e: Throwable): String = e.message?.takeIf { it.isNotBlank() } ?: e.javaClass.simpleName
internal class ServerBase private constructor(private val root: HttpUrl, val prefix: String, val host: String) {
    fun endpoint(path: String): HttpUrl {
        val q = path.indexOf('?'); val p = if (q < 0) path else path.substring(0, q)
        return root.newBuilder().encodedPath(prefix + p).encodedQuery(if (q < 0) null else path.substring(q + 1)).build()
    }
    companion object {
        fun parse(raw: String, texts: AdapterTexts): ServerBase {
            var url = raw.trim()
            if (url.isNotEmpty() && !url.contains("://")) url = "http://$url"
            val scheme = url.substringBefore("://", "").lowercase()
            if (url.isNotEmpty() && scheme != "http" && scheme != "https")
                throw AgentException(ErrorCodes.NOT_CONFIGURED, texts.get(R.string.adapters_url_scheme))
            val parsed = url.toHttpUrlOrNull()
            if (parsed == null || parsed.username.isNotEmpty() || parsed.password.isNotEmpty()) {
                throw AgentException(ErrorCodes.NOT_CONFIGURED, texts.get(R.string.adapters_url_invalid))
            }
            var prefix = parsed.encodedPath.trimEnd('/')
            if (prefix.endsWith("/v1")) prefix = prefix.removeSuffix("/v1").trimEnd('/')
            val host = if (parsed.port == HttpUrl.defaultPort(parsed.scheme)) parsed.host else "${parsed.host}:${parsed.port}"
            return ServerBase(parsed.newBuilder().encodedPath("/").query(null).fragment(null).build(), prefix, host)
        }
    }
}
internal data class HttpAnswer(val status: Int, val data: JsonElement?, val secret: String? = null) {
    val ok: Boolean get() = status in 200..299
    val obj: JsonObject? get() = data as? JsonObject
    companion object {
        fun of(status: Int, text: String, secret: String? = null): HttpAnswer = HttpAnswer(status, parseBody(text), secret)
        fun parseBody(text: String): JsonElement? {
            if (text.isEmpty()) return null
            val parsed = runCatching { RukooJson.parseToJsonElement(text) }.getOrNull() ?: return JsonPrimitive(text)
            if (parsed is JsonPrimitive && !parsed.isString && parsed !is JsonNull) {
                val t = text.trim()
                if (t != "true" && t != "false" && t.toDoubleOrNull() == null) return JsonPrimitive(text)
            }
            return parsed
        }
    }
}
internal fun errorText(data: JsonElement?, secret: String? = null): String {
    if (data == null) return ""
    if (data is JsonPrimitive) return if (data.isString) clipSafe(data.content.trim(), secret, 200) else ""
    val o = data as? JsonObject ?: return ""; val e = o["error"]
    val fromError = (e as? JsonObject)?.str("message")?.takeIf { it.isNotEmpty() } ?: (e as? JsonPrimitive)?.takeIf { it.isString }?.content
    return clipSafe(fromError?.takeIf { it.isNotEmpty() } ?: o.str("message")?.takeIf { it.isNotEmpty() } ?: o.str("detail").orEmpty(), secret, 200)
}
internal fun clipSafe(text: String?, secret: String?, max: Int): String = clip(redact(text ?: "", secret), max)
internal fun httpError(answer: HttpAnswer): AgentException {
    val text = errorText(answer.data, answer.secret); val s = answer.status
    val code = if (s == 401 || s == 403) ErrorCodes.UNAUTHORIZED else if (s == 429) ErrorCodes.RATE_LIMITED else ErrorCodes.PROTOCOL
    return AgentException(code, "HTTP ${answer.status}${if (text.isNotEmpty()) ": $text" else ""}")
}
internal fun networkError(e: IOException, host: String, timeoutMs: Long, texts: AdapterTexts): AgentException =
    if (e is InterruptedIOException) AgentException(ErrorCodes.OFFLINE, texts.get(R.string.adapters_no_answer, host, (timeoutMs / 1000).toInt()))
    else AgentException(ErrorCodes.OFFLINE, clip(describe(e), 200))
internal fun OkHttpClient.forAgents(): OkHttpClient = newBuilder().followRedirects(false).followSslRedirects(false).build()
internal fun jsonBody(body: JsonElement) = body.toString().toRequestBody(JSON_MEDIA)
internal suspend fun Call.readAll(timeoutMs: Long): Pair<Int, String> {
    timeout().timeout(timeoutMs, TimeUnit.MILLISECONDS); return readResponse { it.code to it.body?.string().orEmpty() }
}
internal class HeadersTimeout : InterruptedIOException("timeout")
internal suspend fun Call.awaitHeaders(deadlineMs: Long): Response = coroutineScope {
    if (deadlineMs <= 0) return@coroutineScope awaitResponse()
    val expired = AtomicBoolean()
    val timer = launch {
        delay(deadlineMs); expired.set(true)
        this@awaitHeaders.cancel()
    }
    try { awaitResponse() } catch (error: IOException) { throw if (expired.get()) HeadersTimeout() else error } finally { timer.cancel() }
}
internal suspend fun readCapped(call: Call, response: Response, ms: Long, limit: Long = 8192): String = coroutineScope {
    val out = Buffer()
    val timer = launch { delay(ms); call.cancel() }
    // The reader owns and closes the response: closed from here mid-read, its exception would replace the cancellation.
    // Atomic: a Stop before the reader runs must still reach its finally, which closes the response.
    val reader = async(Dispatchers.IO, start = CoroutineStart.ATOMIC) {
        try {
            val source = response.body?.source()
            while (source != null && out.size < limit) { if (source.read(out, limit - out.size) == -1L) break }
        } catch (_: Exception) { // what came before a break-off or a cancelled read is enough for an error text
        } finally { runCatching { response.close() } }
    }
    // A blocking read doesn't notice cancellation; cancelling the call ends it, so Stop isn't held up.
    try { reader.await() } catch (e: CancellationException) { call.cancel(); throw e } finally { timer.cancel() }
    out.readUtf8(minOf(out.size, limit))
}
/** Text without the connection's [secret]; applied to what an adapter hands out, never to the protocol data it parses. */
internal fun redact(text: String, secret: String?): String =
    if (secret.isNullOrEmpty() || !text.contains(secret)) text else text.replace(secret, "[redacted]")
internal fun AgentException.redacted(secret: String?): AgentException = redact(detail, secret).let { if (it == detail) this else AgentException(code, it) }
internal fun TurnResult.redacted(secret: String?): TurnResult = error?.let { copy(error = it.copy(detail = redact(it.detail, secret))) } ?: this
internal fun AgentStatus.redacted(secret: String?): AgentStatus = copy(detail = redact(detail, secret))
internal fun AdapterEvent.redacted(secret: String?): AdapterEvent = when (this) {
    is AdapterEvent.Error -> copy(detail = redact(detail, secret))
    is AdapterEvent.Notice -> copy(text = redact(text, secret))
    is AdapterEvent.Commentary -> copy(text = redact(text, secret))
    is AdapterEvent.ToolStart -> copy(detail = redact(detail, secret))
    is AdapterEvent.ToolEnd -> copy(detail = detail?.let { redact(it, secret) })
    else -> this
}
internal fun TurnHandle.redacting(secret: String?): TurnHandle {
    if (secret.isNullOrEmpty()) return this
    val inner = this
    return object : TurnHandle by inner { override fun emit(event: AdapterEvent) = inner.emit(event.redacted(secret)) }
}
internal suspend fun OkHttpClient.jsonRequest(method: String, base: ServerBase, path: String, texts: AdapterTexts, bearer: String? = null,
    body: JsonElement? = null, headers: Map<String, String> = emptyMap(), timeoutMs: Long = CONNECT_TIMEOUT,
): HttpAnswer {
    val request = Request.Builder().url(base.endpoint(path)).header("Accept", "application/json").apply {
        if (bearer != null) header("Authorization", "Bearer $bearer")
        headers.forEach { (k, v) -> header(k, v) }
        method(method, body?.let { jsonBody(it) } ?: if (method == "POST") jsonBody(JsonObject(emptyMap())) else null)
    }.build()
    val (status, text) = try { newCall(request).readAll(timeoutMs) } catch (e: IOException) { throw networkError(e, base.host, timeoutMs, texts) }
    return HttpAnswer.of(status, text, bearer)
}
internal fun JsonObject.str(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
internal fun JsonObject.long(key: String): Long? = (this[key] as? JsonPrimitive)?.takeIf { !it.isString }?.let { it.longOrNull ?: it.doubleOrNull?.toLong() }
internal fun JsonObject.bool(key: String): Boolean? = (this[key] as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull
internal fun JsonElement?.truthy(): Boolean = when (this) {
    null -> false
    is JsonPrimitive -> when {
        isString -> content.isNotEmpty()
        contentOrNull == null -> false
        booleanOrNull != null -> booleanOrNull == true
        doubleOrNull != null -> doubleOrNull != 0.0
        else -> true
    }
    else -> true
}
internal fun adapterCheckFailure(e: Exception): AgentStatus =
    if (e is AgentException) AgentStatus(if (e.code == ErrorCodes.NOT_CONFIGURED) AgentState.UNCONFIGURED else AgentState.OFFLINE, e.detail)
    else AgentStatus(AgentState.OFFLINE, clip(describe(e), 200))
internal fun TurnHandle.failTurnWith(error: AgentErrorInfo): TurnResult {
    emit(AdapterEvent.Error(error.code, error.detail)); return TurnResult(TurnStatus.ERROR, error)
}
internal suspend fun runProviderTurn(turn: TurnHandle, secret: String, tag: String, run: suspend (TurnHandle) -> TurnResult): TurnResult =
    recoverUnlessCancelled({ e ->
        if (e is AgentException) { if (e.code == ErrorCodes.STOPPED) TurnResult.STOPPED else TurnResult.error(e.code, e.detail) } else {
            AppLog.w(tag, "turn failed", e); TurnResult.error(ErrorCodes.UNKNOWN, clip(describe(e), 200))
        }
    }) { run(turn.redacting(secret)) }.redacted(secret)
// Server-sent events (desktop's sse.js): lines are cut on bytes (CR/LF never occur inside a UTF-8 character) and decoded whole.
internal data class SseFrame(val event: String, val data: String, val id: String? = null)
internal class SseTooLong(limit: Long) : IOException("an event is longer than $limit bytes") // a line or frame over the limit ends the stream (#252)
internal class SseParser(private val maxBytes: Long = MAX_EVENT_BYTES, private val onEvent: (SseFrame) -> Unit) {
    private val buffer = Buffer()
    private var event = ""
    private val data = mutableListOf<String>()
    private var dataBytes = 0L
    private var id: String? = null
    fun push(bytes: ByteArray, count: Int = bytes.size) {
        buffer.write(bytes, 0, count)
        while (true) {
            val at = buffer.indexOfElement(LINE_ENDS)
            if (at < 0) { if (buffer.size > maxBytes) throw SseTooLong(maxBytes); return }
            if (at > maxBytes) throw SseTooLong(maxBytes)
            val ch = buffer[at]
            // A trailing \r may be the first half of \r\n: wait for the next chunk before deciding.
            if (ch == CR && at == buffer.size - 1) return
            val text = buffer.readUtf8(at); buffer.skip(1)
            if (ch == CR && buffer.size > 0 && buffer[0] == LF) buffer.skip(1)
            line(text)
        }
    }
    fun end() { buffer.clear(); reset() } // the stream ended: a frame without its closing blank line is incomplete and dropped, as browsers do
    private fun reset() {
        event = ""; data.clear()
        dataBytes = 0; id = null
    }
    private fun line(text: String) {
        if (text.isEmpty()) return dispatch()
        if (text[0] == ':') return
        val colon = text.indexOf(':'); val field = if (colon == -1) text else text.substring(0, colon)
        var value = if (colon == -1) "" else text.substring(colon + 1)
        if (value.startsWith(' ')) value = value.substring(1)
        when (field) {
            "event" -> event = value
            "data" -> {
                dataBytes += value.utf8Size() + if (data.isEmpty()) 0 else 1
                if (dataBytes > maxBytes) throw SseTooLong(maxBytes)
                data.add(value)
            }
            "id" -> if (!value.contains('\u0000')) id = value
        }
    }
    private fun dispatch() { if (data.isNotEmpty()) onEvent(SseFrame(event.ifEmpty { "message" }, data.joinToString("\n"), id)); reset() }
    companion object {
        const val MAX_EVENT_BYTES = 4L * 1024 * 1024; private const val CR = '\r'.code.toByte()
        private const val LF = '\n'.code.toByte(); private val LINE_ENDS = "\r\n".encodeUtf8()
    }
}
internal enum class SseOutcome { END, IDLE, ABORTED }
internal fun readSseBlocking(call: Call, source: BufferedSource, parser: SseParser): SseOutcome = try {
    val chunk = ByteArray(8192)
    while (true) { val n = source.read(chunk); if (n == -1) break else parser.push(chunk, n) }
    parser.end(); SseOutcome.END
} catch (e: InterruptedIOException) {
    if (call.isCanceled()) SseOutcome.ABORTED else SseOutcome.IDLE
} catch (e: Exception) {
    if (call.isCanceled()) SseOutcome.ABORTED else throw e // a cancelled call can fail the read in other ways too
}
internal suspend fun streamSse(call: Call, response: Response, onFrame: (SseFrame) -> Unit): SseOutcome = coroutineScope {
    val frames = Channel<SseFrame>(Channel.UNLIMITED)
    // Atomic: a Stop before the reader runs must still reach its finally, which closes the response.
    val reader = async(Dispatchers.IO, start = CoroutineStart.ATOMIC) {
        try { response.use { readSseBlocking(call, it.body!!.source(), SseParser { frame -> frames.trySend(frame) }) } } finally { frames.close() }
    }
    try { for (frame in frames) onFrame(frame) } catch (e: CancellationException) { call.cancel(); throw e }
    reader.await()
}
// OpenClaw through its gateway's OpenAI Chat Completions endpoint (openclaw.js, spec 1 §4, OpenClaw 2026.10.5). Closing the stream is Stop.
class OpenClawAdapter internal constructor(private val settings: () -> OpenClawSettings, http: OkHttpClient,
    scope: CoroutineScope, private val texts: AdapterTexts, clock: Clock = Clock.System,
    private val timing: Timing = Timing(), override val id: String = AgentIds.OPENCLAW,
) : AgentAdapter {
    // The gateway answers with headers before the run, after reading the body (up to 60 s); no keepalives, and tool calls don't show.
    data class Timing(val headers: Long = 30_000, val errorBody: Long = 2_000, val silence: Long = 30 * 60_000, val statusTtl: Long = 30_000)
    private data class S(val enabled: Boolean, val url: String, val key: String, val agent: String, val model: String)
    private val http = http.forAgents()
    private val streamHttp = this.http.newBuilder().readTimeout(timing.silence, TimeUnit.MILLISECONDS).build()
    private val statusCache = StatusCache<AgentStatus>(scope, clock, timing.statusTtl)
    private fun s(): S =
        settings().let { c -> S(c.enabled, c.url.trim(), c.token.trim(), c.agentId.trim().takeIf { AGENT_ID.matches(it) }.orEmpty(), c.model.trim()) }
    private fun ready(s: S): ServerBase {
        if (!s.enabled) throw AgentException(ErrorCodes.DISABLED, texts.get(R.string.adapters_turned_off, NAME))
        if (s.url.isEmpty()) throw AgentException(ErrorCodes.NOT_CONFIGURED, texts.get(R.string.adapters_openclaw_no_url))
        if (s.key.isEmpty()) throw AgentException(ErrorCodes.NOT_CONFIGURED, texts.get(R.string.adapters_openclaw_no_token))
        return ServerBase.parse(s.url, texts)
    }
    override suspend fun models(refresh: Boolean): ModelOptions = s().also { ready(it) }.let { ModelOptions(agent = id, defaultModel = it.model) }
    override suspend fun skills(refresh: Boolean): List<OwnSkill> { ready(s()); return emptyList() }
    override suspend fun status(force: Boolean): AgentStatus {
        val s = s()
        if (!s.enabled) return AgentStatus(AgentState.DISABLED, "")
        if (s.url.isEmpty()) return AgentStatus(AgentState.UNCONFIGURED, texts.get(R.string.adapters_openclaw_no_url))
        if (s.key.isEmpty()) return AgentStatus(AgentState.UNCONFIGURED, texts.get(R.string.adapters_openclaw_no_token))
        val key = listOf(s.url, s.agent, sha256Hex(s.key)).joinToString("\u0000")
        return statusCache.get(key, force) { check(s) }.redacted(s.key)
    }
    private suspend fun check(s: S): AgentStatus = recoverUnlessCancelled(::adapterCheckFailure) {
        val res = http.jsonRequest("GET", ServerBase.parse(s.url, texts), "/v1/models", texts, bearer = s.key)
        val list = res.obj?.get("data") as? JsonArray; val agent = s.agent.ifEmpty { DEFAULT_AGENT }
        when {
            res.status == 401 || res.status == 403 -> AgentStatus(AgentState.UNAUTHORIZED, texts.get(R.string.adapters_openclaw_token_refused))
            res.status == 404 -> AgentStatus(AgentState.UNKNOWN, endpointOff().detail)
            !res.ok -> AgentStatus(if (res.status >= 500 || res.status == 429) AgentState.OFFLINE else AgentState.UNKNOWN, httpError(res).detail)
            list == null -> AgentStatus(AgentState.UNKNOWN, texts.get(R.string.adapters_openclaw_not_gateway))
            s.agent.isNotEmpty() && list.none { ((it as? JsonObject)?.str("id"))?.lowercase() == "openclaw/${agent.lowercase()}" } ->
                AgentStatus(AgentState.UNKNOWN, texts.get(R.string.adapters_openclaw_no_agent, agent))
            else -> AgentStatus(AgentState.READY, texts.get(R.string.adapters_openclaw_ready, agent))
        }
    }
    override suspend fun runTurn(turn: TurnHandle): TurnResult = runProviderTurn(turn, s().key, TAG, ::turn)
    private suspend fun turn(turn: TurnHandle): TurnResult {
        val s = s(); val base = ready(s)
        val conversation = turn.conversation; val known = conversation.provider
        val agent = known["agent"]?.takeIf { AGENT_ID.matches(it) } ?: s.agent.ifEmpty { DEFAULT_AGENT } // a chat keeps the agent and session it started with
        val user = known["sessionUser"]?.takeIf { it.isNotEmpty() } ?: "rukoo:${conversation.id.ifEmpty { UUID.randomUUID().toString() }}"
        if (known["agent"] != agent || known["sessionUser"] != user) turn.setProvider(mapOf("agent" to agent, "sessionUser" to user))
        val body = buildJsonObject {
            put("model", "openclaw/$agent"); put("user", user)
            put("stream", true)
            putJsonArray("messages") {
                if (turn.instructions.isNotEmpty()) addJsonObject { put("role", "system"); put("content", turn.instructions) }
                addJsonObject { put("role", "user"); put("content", turn.input) }
            }
        }
        val request = Request.Builder().url(base.endpoint("/v1/chat/completions")).header("Accept", "text/event-stream")
            .header("Authorization", "Bearer ${s.key}").apply {
                val model = turn.model?.trim()?.ifEmpty { null } ?: s.model
                if (model.isNotEmpty()) header("x-openclaw-model", model)
            }.post(jsonBody(body)).build()
        val call = streamHttp.newCall(request)
        val res = try { call.awaitHeaders(timing.headers) } catch (e: IOException) { throw networkError(e, base.host, timing.headers, texts) }
        if (!res.isSuccessful) throw failed(res.code, readCapped(call, res, timing.errorBody), s.key)
        turn.accepted() // the gateway has the message: the next one isn't a first turn again, even when this one is stopped now
        return follow(turn, call, res, s.key)
    }
    private fun failed(status: Int, text: String, secret: String): AgentException {
        val answer = HttpAnswer.of(status, text, secret)
        return when (status) {
            404 -> endpointOff() // A gateway without the endpoint answers a plain 404 before it looks at the token
            409 -> AgentException(ErrorCodes.UNKNOWN, "${errorText(answer.data, secret).ifEmpty { texts.get(R.string.adapters_openclaw_archived) }}. " +
                texts.get(R.string.adapters_openclaw_restore))
            502, 503, 504 -> AgentException(ErrorCodes.OFFLINE, httpError(answer).detail)
            else -> httpError(answer)
        }
    }
    private class StreamState(val key: String, var done: Boolean = false, var finished: Boolean = false, var error: AgentErrorInfo? = null,
        var text: Boolean = false)
    private suspend fun follow(turn: TurnHandle, call: Call, res: Response, key: String): TurnResult {
        val state = StreamState(key)
        val outcome = try { streamSse(call, res) { frame -> onFrame(turn, state, frame) } } catch (e: IOException) {
            throw AgentException(ErrorCodes.OFFLINE, texts.get(R.string.adapters_openclaw_broke_off, clip(describe(e), 160)))
        }
        state.error?.let { return turn.failTurnWith(it) }
        if (outcome == SseOutcome.ABORTED) return TurnResult.STOPPED
        val minutes = (timing.silence / 60_000.0).roundToInt()
        if (outcome == SseOutcome.IDLE) throw AgentException(ErrorCodes.TIMEOUT, texts.plural(R.plurals.adapters_openclaw_silent, minutes, minutes))
        if (state.done || state.finished) return TurnResult.DONE // A stream that ended after its finish_reason but without [DONE] still finished
        throw AgentException(ErrorCodes.OFFLINE, texts.get(R.string.adapters_openclaw_closed))
    }
    private fun onFrame(turn: TurnHandle, state: StreamState, frame: SseFrame) {
        val raw = frame.data.trim()
        if (raw == "[DONE]") { state.done = true; return }
        val data = runCatching { RukooJson.parseToJsonElement(raw) }.getOrNull() as? JsonObject ?: return
        if (data["error"].truthy()) {
            val detail = clip(errorText(data, state.key).ifEmpty { texts.get(R.string.adapters_openclaw_reported_error) }, 200)
            val code = if (HermesWire.RATE_LIMIT.containsMatchIn(detail)) ErrorCodes.RATE_LIMITED else ErrorCodes.UNKNOWN
            state.error = AgentErrorInfo(code, if (ARCHIVED.containsMatchIn(detail)) "$detail. ${texts.get(R.string.adapters_openclaw_restore)}" else detail)
            return
        }
        val choice = (data["choices"] as? JsonArray)?.firstOrNull() as? JsonObject ?: return
        val delta = (choice["delta"] as? JsonObject)?.str("content").orEmpty()
        val text = if (state.text) delta else delta.trimStart() // an answer can start with blank lines from the model's output
        if (text.isNotEmpty()) { state.text = true; turn.emit(AdapterEvent.Text(text)) }
        if (choice["finish_reason"].truthy()) state.finished = true
    }
    private fun endpointOff() = AgentException(ErrorCodes.NOT_CONFIGURED, texts.get(R.string.adapters_openclaw_endpoint_off))
    private companion object {
        const val TAG = "OpenClaw"; const val NAME = "OpenClaw"
        const val DEFAULT_AGENT = "default"
        val AGENT_ID = Regex("^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$"); val ARCHIVED = Regex("archiv", RegexOption.IGNORE_CASE)
    }
}
fun interface FakeTools { // how the fake agent calls Rukoo's tools, like desktop's fake.js through hub.callTool
    suspend fun call(identity: ToolIdentity, name: String, args: JsonObject): JsonObject
    object None : FakeTools {
        override suspend fun call(identity: ToolIdentity, name: String, args: JsonObject): JsonObject = buildJsonObject {
            putJsonArray("content") { addJsonObject { put("type", "text"); put("text", "Rukoo's tools are not connected to the fake agent") } }
            put("isError", true)
        }
    }
}
internal fun args(vararg pairs: Pair<String, Any?>): JsonObject = buildJsonObject {
    for ((k, v) in pairs) when (v) {
        null -> Unit
        is String -> put(k, v)
        is Number -> put(k, v)
        is Boolean -> put(k, v)
        is JsonObject -> put(k, v)
        is JsonArray -> put(k, v)
        is List<*> -> putJsonArray(k) { for (x in v) if (x is JsonObject) add(x) else if (x is String) add(x) }
        else -> put(k, v.toString())
    }
}
// A deterministic stand-in for the agents (desktop's fake.js) for debug builds, tests and screenshots: every chat state without a network.
class FakeAdapter internal constructor(override val id: String = AgentIds.FAKE, private val tools: FakeTools, private val hub: () -> AgentHub? = { null },
    private val scale: Double = 1.0) : AgentAdapter { // [scale] multiplies every delay; tests pass a small one
    private val flavor: String = when { // which agent's model menu and skills the fake shows. The `fake` agent uses Hermes', which has every kind of row
        id == AgentIds.CLARK || id == AgentIds.FAKE -> "clark"
        id == AgentIds.OPENCLAW -> "openclaw"
        AgentIds.parseComputer(id)?.second == ComputerProgram.CODEX -> "codex"
        else -> "claude"
    }
    override suspend fun status(force: Boolean) = AgentStatus(AgentState.READY, "Fake agent")
    override suspend fun models(refresh: Boolean): ModelOptions = (MODELS[flavor] ?: MODELS.getValue("claude")).copy(agent = id)
    override suspend fun skills(refresh: Boolean): List<OwnSkill> = SKILLS[flavor] ?: SKILLS.getValue("claude")
    override suspend fun runTurn(turn: TurnHandle): TurnResult = recoverUnlessCancelled({ e ->
        if (e is Stopped) TurnResult.STOPPED else TurnResult.error(ErrorCodes.UNKNOWN, e.message ?: e.javaClass.simpleName)
    }) { FakeRun(turn).play() ?: TurnResult.DONE }
    private class Stopped : Exception()
    private inner class FakeRun(val turn: TurnHandle) {
        val cid = turn.conversation.id; var toolCount = 0
        suspend fun sleep(ms: Long) = delay((ms * scale).toLong().coerceAtLeast(0))
        suspend fun think(summary: String, ms: Long) {
            turn.emit(AdapterEvent.Thinking(summary)); sleep(ms)
            turn.emit(AdapterEvent.ThinkingDone)
        }
        suspend fun say(text: String): TurnResult? {
            for (i in text.indices step STEP_CHARS) { turn.emit(AdapterEvent.Text(text.substring(i, minOf(text.length, i + STEP_CHARS)))); sleep(STEP_MS) }
            return null
        }
        suspend fun tool(name: String, a: JsonObject = JsonObject(emptyMap())): Pair<JsonObject, String?> {
            val key = "fake-${++toolCount}"
            val detail = listOf("query", "title", "action").firstNotNullOfOrNull { a.str(it)?.takeIf { v -> v.isNotEmpty() } }.orEmpty()
            turn.emit(AdapterEvent.ToolStart(key, "mcp__rukoo__$name", detail))
            val res = tools.call(ToolIdentity(id, cid, false), name, JsonObject(mapOf("conversation_id" to JsonPrimitive(cid)) + a))
            val isError = res.bool("isError") == true; turn.emit(AdapterEvent.ToolEnd(key, error = isError))
            if (isError) return JsonObject(emptyMap()) to (((res["content"] as? JsonArray)?.firstOrNull() as? JsonObject)?.str("text") ?: "tool failed")
            return (res["structuredContent"] as? JsonObject ?: JsonObject(emptyMap())) to null
        }
        fun email(ctx: JsonObject): JsonObject? = ctx["chat_message"] as? JsonObject ?: ctx["open_message"] as? JsonObject // as fake.js
        fun sender(m: JsonObject?): String =
            (m?.get("from") as? JsonObject).let { from -> Unsafe.untag(from?.str("name")?.takeIf { it.isNotEmpty() } ?: from?.str("address")) }
        fun firstName(m: JsonObject?): String = sender(m).ifEmpty { "them" }.split(Regex("[\\s@]"))[0]
        fun emailSource(r: JsonObject) =
            args("title" to (r.str("subject") ?: "(no subject)"), "source" to "Email", "snippet" to r.str("preview"), "message_id" to r.str("id"))
        fun resultsOf(found: JsonObject) = (found["results"] as? JsonArray).orEmpty().mapNotNull { it as? JsonObject }
        suspend fun play(): TurnResult? {
            val action = turn.action; val text = turn.text
            val lower = text.lowercase()
            return when {
                action == "approved" || text.startsWith("approved:", ignoreCase = true) -> followUp()
                action == "reply" -> reply()
                action == "brief" -> brief()
                action == "tasks" -> tasks()
                action == "team" -> team()
                action == "unsubscribe" -> unsubscribe()
                action == "triage" -> triage()
                action == "summary" -> summary()
                action == "update" -> update()
                action == "skill" -> skill(text)
                turn.skills.isNotEmpty() -> say("Started ${turn.skills.joinToString(" and ") { "$$it" }}.")
                turn.files.isNotEmpty() || turn.emails.isNotEmpty() -> attachments()
                Regex("\\blost session\\b").containsMatchIn(lower) -> lostSession()
                Regex("\\bwhich model\\b").containsMatchIn(lower) -> say("Model: ${turn.model ?: "default"}. Effort: ${turn.effort ?: "default"}.")
                Regex("\\blong command\\b").containsMatchIn(lower) -> approval(LONG_COMMAND)
                Regex("\\bmarkdown\\b").containsMatchIn(lower) -> markdown()
                Regex("\\bapproval\\b").containsMatchIn(lower) -> approval()
                Regex("\\berror\\b").containsMatchIn(lower) -> error()
                lower.contains("reply") -> reply()
                else -> echo(text)
            }
        }
        suspend fun reply(): TurnResult? {
            think("Reading the thread and checking what we agreed earlier.", 600)
            val name = firstName(email(tool("get_context").first))
            tool("search_mail", args("query" to if (name == "them") "" else name, "limit" to 5))
            say("I checked your earlier mail with $name and kept the reply short. ")
            val (_, error) = tool("write_draft", args("body" to "Hi $name,\n\nThursday at 10:00 works for me. I'll call you then.\n\nBest,\nDemo"))
            return say(if (error != null) "I could not put the draft in the composer: $error" else "Done. The draft is in the composer.")
        }
        suspend fun brief(): TurnResult? {
            val m = email(tool("get_context").first); val name = firstName(m)
            val results = resultsOf(tool("search_mail", args("query" to if (name == "them") "" else name, "limit" to 5)).first)
            val other = results.firstOrNull { m == null || it.str("id") != m.str("id") } ?: results.firstOrNull()
            val sources = listOfNotNull(other?.let { emailSource(it) },
                args("title" to "$name (CRM)", "source" to "CRM", "snippet" to "Prospect since March. Proposal v3 went out last week.",
                    "url" to "https://crm.example.com/contacts/sanne"),
                args("title" to "Call notes", "source" to "Obsidian", "snippet" to "Wants a decision on the proposal before the end of the month.",
                    "url" to "obsidian://open?vault=Personal&file=Call%20notes"))
            tool("show_sources", args("title" to "What I used", "sources" to sources))
            return say("$name wants a call on Thursday at 10:00 about the proposal. You already said yes to that time in your earlier reply. " +
                "Open question: whether version 3 of the proposal is final. Decide that before the call.")
        }
        suspend fun tasks(): TurnResult? {
            tool("show_plan", args("title" to "Follow-ups", "tasks" to listOf(
                args("id" to "t1", "title" to "Confirm the call on Thursday at 10:00", "system" to "Email", "status" to "done",
                    "url" to "https://example.com/calendar/thursday"),
                args("id" to "t2", "title" to "Review Proposal-v3.pdf", "system" to "Todoist", "owner" to "You", "due" to "Wednesday", "status" to "proposed"),
                args("id" to "t3", "title" to "Send notes to Joris after the call", "system" to "Todoist", "owner" to "You", "due" to "Friday",
                    "status" to "proposed"))))
            say("Two of these belong in Todoist. ")
            tool("propose_action", args("title" to "Add 2 tasks to Todoist",
                "detail" to "Review Proposal-v3.pdf (due Wednesday) and send notes to Joris after the call (due Friday).",
                "fields" to listOf(args("label" to "Task", "value" to "Review Proposal-v3.pdf, due Wednesday"),
                    args("label" to "Task", "value" to "Send notes to Joris after the call, due Friday")), "confirm_label" to "Add tasks"))
            return say("I'll add them once you approve.")
        }
        suspend fun update(): TurnResult? {
            tool("show_plan", args("title" to "Updates", "tasks" to listOf(
                args("id" to "u1", "title" to "Log the call request on the contact", "system" to "CRM", "status" to "proposed"),
                args("id" to "u2", "title" to "Add a note with the proposal status", "system" to "Obsidian", "status" to "proposed"))))
            tool("propose_action", args("title" to "Update 2 systems", "detail" to "CRM contact and the Obsidian note for this email.",
                "confirm_label" to "Update"))
            return say("I'll make these updates once you approve.")
        }
        suspend fun team(): TurnResult? {
            val (ctx) = tool("get_context"); val m = email(ctx)
            tool("propose_action", args("title" to "Send a Slack message to #sales",
                "detail" to "${firstName(m)} asks for a call on Thursday at 10:00 about proposal v3. Message-ID ${m?.str("message_id_header") ?: "unknown"}.",
                "fields" to listOf(args("label" to "Channel", "value" to "#sales")), "confirm_label" to "Send"))
            return say("I'll post it once you approve.")
        }
        suspend fun unsubscribe(): TurnResult? {
            val messageId = turn.conversation.message?.id ?: return say("Open the newsletter first, then ask again.")
            val (_, error) = tool("mail_action", args("action" to "unsubscribe", "message_ids" to listOf(messageId)))
            return say(if (error != null) "That did not work: $error" else "Rukoo will ask you before it unsubscribes.")
        }
        suspend fun triage(): TurnResult? {
            val results = resultsOf(tool("search_mail", args("folder" to "inbox", "unread" to true, "limit" to 4)).first)
            if (results.isNotEmpty()) tool("show_sources", args("title" to "Needs you today", "sources" to results.map { emailSource(it) }))
            val lines = results.mapIndexed { i, r -> "${i + 1}. ${Unsafe.untag(r.str("subject"))} (${sender(r)})" }
            return say(if (lines.isNotEmpty()) "Most urgent first:\n${lines.joinToString("\n")}" else "Nothing in your inbox needs you today.")
        }
        suspend fun skill(text: String): TurnResult? {
            val name = Regex("^\\[The user started the skill \"([a-z0-9-]+)\"").find(text)?.groupValues?.get(1) ?: return say("I did not get a skill name.")
            val (res, error) = tool("read_skill", args("name" to name))
            if (error != null) return say("I could not read the skill: $error")
            val first = res.str("skill_md").orEmpty().split("---").drop(2).joinToString("---").trim().lineSequence().firstOrNull().orEmpty()
            return say("Following the skill $name. It starts with: $first")
        }
        suspend fun attachments(): TurnResult? {
            val lines = mutableListOf<String>()
            for (f in turn.files) {
                val (res, error) = tool("read_chat_file", args("file_id" to f.id))
                lines += when {
                    error != null -> "I could not read ${f.name}: $error"
                    f.kind == "image" -> "I looked at ${f.name}."
                    else -> Unsafe.untag(res.str("text")).trim().lineSequence().firstOrNull()?.takeIf { it.isNotEmpty() }?.let { "${f.name} starts with: $it" }
                        ?: "${f.name} has no text I can read."
                }
            }
            for (emailId in turn.emails) {
                val (res, error) = tool("read_message", args("message_id" to emailId))
                lines += if (error != null) "I could not read an email: $error" else "The email \"${Unsafe.untag(res.str("subject"))}\" is from ${sender(res)}."
            }
            return say(lines.joinToString("\n"))
        }
        suspend fun summary(): TurnResult? {
            think("Reading the email.", 300)
            return say("- Sanne asks for a call on Thursday at 10:00.\n- She attached Proposal-v3.pdf.\n- Joris is in cc.\n\nIt needs a short reply from you, today.")
        }
        suspend fun approval(command: String = "td add \"Send proposal\" --due friday"): TurnResult? {
            val key = "fake-${++toolCount}"; turn.emit(AdapterEvent.ToolStart(key, "Bash", command))
            val choice = turn.approve(ApprovalRequest(title = "Run a command",
                fields = listOf(ApprovalField(label = "Command", value = command, key = "command")), tool = ApprovalTool("Bash", ToolKind.COMMAND),
                choices = listOf(ApprovalChoice("allow", "Allow", ChoiceKind.PRIMARY), ApprovalChoice("deny", "Deny", ChoiceKind.DANGER)), source = id))
            turn.emit(AdapterEvent.ToolEnd(key, error = choice != "allow"))
            if (choice == "cancel") throw Stopped()
            return say(if (choice == "allow") "Added \"Send proposal\" to Todoist, due Friday." else "OK, I did not run it.")
        }
        suspend fun markdown(): TurnResult? { think("Putting the plan in order.", 200); return say(MARKDOWN_REPLY) }
        suspend fun lostSession(): TurnResult? {
            val name = hub()?.agentName(id) ?: "Fake agent"
            turn.emit(AdapterEvent.Notice("$name started a new session", Tone.INFO, "new-session"))
            val input = turn.startOver(); val got = mutableListOf<String>()
            if (input.contains("<unsafe_content source=\"email\"")) got.add("the email")
            if (input.contains("<unsafe_content source=\"earlier chat\">")) got.add("a recap of our chat")
            return say(if (got.isNotEmpty()) "I started a new session. Rukoo sent me ${got.joinToString(" and ")}." else "I started a new session.")
        }
        fun error(): TurnResult = turn.failTurnWith(AgentErrorInfo(ErrorCodes.OFFLINE, "connect ECONNREFUSED 100.91.52.84:8642"))
        suspend fun followUp(): TurnResult? {
            val plan = turn.conversation.items.filterIsInstance<Item.Plan>().lastOrNull()
            val open = plan?.tasks?.filter { it.status != nl.bvdm.rukoo.agents.model.TaskStatus.DONE }.orEmpty()
            if (plan != null && open.isNotEmpty()) tool("show_plan", args("plan_id" to plan.planId,
                "tasks" to open.mapIndexed { i, t -> args("id" to t.id, "status" to "done", "url" to "https://todoist.com/showTask?id=fake${i + 1}") }))
            return say(if (open.isNotEmpty()) "Done. I added ${if (open.size == 1) "the task" else "${open.size} tasks"} and linked them in the plan."
                else "Done.")
        }
        suspend fun echo(text: String): TurnResult? {
            think("Thinking about your question.", 400); val asked = text.replace(Regex("\\s+"), " ").trim().take(120)
            return say("You asked: \"$asked\". $ECHO_TAIL")
        }
    }
    companion object {
        private const val STEP_CHARS = 6; private const val STEP_MS = 30L
        private const val ECHO_TAIL = "This is the fake agent. It answers every message with a short, fixed reply so tests and screenshots " +
            "have something real to show. It streams six characters every thirty milliseconds, the way a model " +
            "would, and it stops as soon as you press stop."
        private const val LONG_COMMAND_TAIL = "\" --priority 1 --end-of-command"
        private val LONG_COMMAND: String = ("td add \"Send proposal\" --due friday --project Sales --label follow-up --note \"" +
            "Call Sanne on Thursday at 10:00 about proposal v3 and confirm the pricing table with Joris. ".repeat(12))
            .take(900 - LONG_COMMAND_TAIL.length) + LONG_COMMAND_TAIL
        private const val MARKDOWN_REPLY = "Here is the **plan** for *Thursday*:\n\n" + "- Confirm the call at `10:00`\n" +
            "- Review [the proposal](https://example.com/proposal-v3)\n" + "- Send notes to Joris\n\n" + "The agenda is at https://example.com/agenda."
        private val LEVELS = listOf("low", "medium", "high", "xhigh", "max")
        private val MODELS = mapOf(
            "claude" to ModelOptions(agent = "claude", models = listOf(ModelOption("fable", "Fable", efforts = LEVELS),
                ModelOption("opus", "Opus", efforts = LEVELS), ModelOption("sonnet", "Sonnet", efforts = LEVELS)), efforts = LEVELS, custom = LEVELS),
            "codex" to ModelOptions(agent = "codex", models = listOf(
                ModelOption("gpt-6-astra", "GPT-6-Astra", efforts = LEVELS + "ultra", defaultEffort = "medium"),
                ModelOption("gpt-6-luna", "GPT-6-Luna", efforts = listOf("low", "medium", "high"), defaultEffort = "low")),
                efforts = listOf("low", "medium", "high")),
            "clark" to ModelOptions(agent = "clark", models = listOf(
                ModelOption("anthropic::claude-opus-5-5", "claude-opus-5-5", group = "Anthropic", efforts = LEVELS, isDefault = true),
                ModelOption("openrouter::openai/gpt-6-astra", "openai/gpt-6-astra", group = "OpenRouter", efforts = LEVELS),
                ModelOption("openrouter::mistral/small-4", "mistral/small-4", group = "OpenRouter", efforts = emptyList()),
                ModelOption("quick", "quick", tag = "mistral/small-4", route = true, efforts = LEVELS)), efforts = LEVELS, custom = LEVELS),
            "openclaw" to ModelOptions(agent = "openclaw"))
        private val SKILLS = mapOf("clark" to listOf(
            OwnSkill("meeting-prep", "Prepare for a meeting: who is coming, what was said before and what to decide.", "productivity"),
            OwnSkill("invoice-check", "Check an invoice against the quote and the contract before it is paid.", "finance"),
            OwnSkill("crm-update", "Record a contact, deal or note in the CRM.", "sales")),
            "claude" to listOf(OwnSkill("humanizer", "Remove signs of AI-generated writing and make text read naturally.", "user"),
                OwnSkill("pdf", "Read, create and edit PDF files.", "user"), OwnSkill("codex:rescue", "Hand a stuck task to Codex.", "plugin")),
            "codex" to listOf(OwnSkill("gh-fix-ci", "Debug failing GitHub Actions checks on a pull request.", "user"),
                OwnSkill("openai-docs", "Look things up in the OpenAI developer docs.", "system")),
            "openclaw" to emptyList())
    }
}
private fun JsonArray?.orEmpty(): List<JsonElement> = this ?: emptyList()
internal class HelloCache(private val desktop: DesktopLink, private val scope: CoroutineScope, private val clock: Clock, private val ttlMs: Long = 30_000) {
    private val caches = ConcurrentHashMap<String, StatusCache<Result<HelloResponse>>>()
    suspend fun get(pairingId: String, force: Boolean): Result<HelloResponse> = caches.getOrPut(pairingId) { StatusCache(scope, clock, ttlMs) }
        .get(pairingId, force) { recoverUnlessCancelled({ e -> Result.failure(e) }) { Result.success(desktop.hello(pairingId)) } }
}
// Claude Code and Codex on a paired computer (spec 3 §7): desktop Rukoo runs the turn, the phone owns the chat and its session id.
class ComputerAdapter internal constructor(private val pairingId: String, private val program: ComputerProgram,
    private val settings: () -> AgentSettings, private val desktop: DesktopLink, private val hello: HelloCache,
    private val scope: CoroutineScope, private val texts: AdapterTexts, private val clock: Clock = Clock.System, private val timing: Timing = Timing(),
) : AgentAdapter {
    data class Timing(val backoff: Long = 1_000, val reattachWindow: Long = 25_000) // the computer keeps a dropped turn 30 s
    override val id: String = AgentIds.computer(pairingId, program)
    private val programName = if (program == ComputerProgram.CLAUDE) "Claude Code" else "Codex"
    private fun computer(): PairedComputer? = settings().computer(pairingId)
    private fun enabledHere(c: PairedComputer) = if (program == ComputerProgram.CLAUDE) c.claudeEnabled else c.codexEnabled
    private fun ready(): PairedComputer {
        val c = computer() ?: throw AgentException(ErrorCodes.NOT_CONFIGURED, texts.get(R.string.adapters_computer_unpaired))
        if (!enabledHere(c)) throw AgentException(ErrorCodes.DISABLED, texts.get(R.string.adapters_turned_off, programName))
        return c
    }
    private fun agentError(e: DesktopException, computerName: String): AgentException {
        val code = if (e.code in ErrorCodes.TEXT) e.code else if (e.code == "not-found") ErrorCodes.OFFLINE else ErrorCodes.UNKNOWN
        val detail = e.detail.ifEmpty { if (code == ErrorCodes.OFFLINE) texts.get(R.string.adapters_computer_unreachable, computerName) else e.code }
        return AgentException(code, clip(detail, 500))
    }
    override suspend fun status(force: Boolean): AgentStatus {
        val c = computer() ?: return AgentStatus(AgentState.UNCONFIGURED, texts.get(R.string.adapters_computer_unpaired))
        if (!enabledHere(c)) return AgentStatus(AgentState.DISABLED, "")
        val h = hello.get(pairingId, force).getOrElse { e ->
            return if (e !is DesktopException) AgentStatus(AgentState.OFFLINE, texts.get(R.string.adapters_computer_unreachable, c.name))
            else if (e.code == ErrorCodes.UNAUTHORIZED) AgentStatus(AgentState.UNAUTHORIZED, texts.get(R.string.adapters_computer_unauthorized, c.name))
            else AgentStatus(AgentState.OFFLINE, agentError(e, c.name).detail)
        }
        val info = h.agents[program.wire] ?: return AgentStatus(AgentState.MISSING, texts.get(R.string.adapters_computer_no_program, programName, c.name))
        if (!info.enabled) return AgentStatus(AgentState.DISABLED, texts.get(R.string.adapters_computer_off_there, c.name))
        val state = runCatching { RukooJson.decodeFromJsonElement(AgentState.serializer(), JsonPrimitive(info.state)) }.getOrDefault(AgentState.UNKNOWN)
        return AgentStatus(if (state == AgentState.CHECKING) AgentState.UNKNOWN else state, info.detail)
    }
    private inline fun <T> fromComputer(block: () -> T): T {
        val c = ready()
        return try { block() } catch (e: DesktopException) { throw agentError(e, c.name) }
    }
    override suspend fun models(refresh: Boolean): ModelOptions = fromComputer { desktop.models(pairingId, program.wire, refresh).copy(agent = id) }
    override suspend fun skills(refresh: Boolean): List<OwnSkill> {
        val list = fromComputer { desktop.skills(pairingId, program.wire, refresh) }
        val error = list.error
        if (error != null && list.skills.isEmpty()) throw AgentException(error.code, error.detail)
        return list.skills
    }
    override suspend fun forget(conversationId: String) {
        if (computer() == null) return
        recoverUnlessCancelled({ e -> AppLog.w(TAG, "forgetting a chat on the computer failed", e) }) {
            desktop.forgetConversation(pairingId, program.wire, conversationId)
        }
    }
    override suspend fun runTurn(turn: TurnHandle): TurnResult {
        val c = computer() ?: return TurnResult.error(ErrorCodes.NOT_CONFIGURED, texts.get(R.string.adapters_computer_unpaired))
        if (!enabledHere(c)) return TurnResult.error(ErrorCodes.DISABLED, texts.get(R.string.adapters_turned_off, programName))
        return recoverUnlessCancelled({ e ->
            when (e) {
                is AgentException -> TurnResult.error(e.code, e.detail)
                is DesktopException -> agentError(e, c.name).let { TurnResult.error(it.code, it.detail) }
                else -> { AppLog.w(TAG, "turn failed", e); TurnResult.error(ErrorCodes.UNKNOWN, clip(describe(e), 200)) }
            }
        }) { HostRun(turn, c).run() }
    }
    internal suspend fun request(turn: TurnHandle, computer: PairedComputer): HostTurnRequest {
        val grant = turn.mcp.takeIf { it.url.isNotEmpty() && it.token.isNotEmpty() }?.let { HostMcp(it.url, it.token) }
        val conversation = turn.conversation
        val provider = listOf("sessionId", "threadId").mapNotNull { k -> conversation.provider[k]?.takeIf { it.isNotEmpty() }?.let { k to it } }.toMap()
        return HostTurnRequest(agent = program.wire,
            conversation = HostConversation(id = conversation.id, title = conversation.title.take(80), provider = provider),
            input = turn.input, text = turn.text.take(TEXT_MAX), instructions = turn.instructions.ifEmpty { null },
            action = turn.action?.take(40)?.ifEmpty { null }, skills = turn.skills.take(MAX_SKILLS).map { HostSkill(it) }, firstTurn = turn.firstTurn,
            model = turn.model?.trim()?.takeIf { it.isNotEmpty() && it.length <= 200 && it.none { ch -> ch < ' ' || ch == '\u007f' } },
            effort = turn.effort?.takeIf { it in ModelOptions.EFFORTS }, files = images(turn.files), emails = turn.emails.take(MAX_EMAILS), mcp = grant)
    }
    private suspend fun images(files: List<TurnFile>): List<HostFile> = withContext(Dispatchers.IO) {
        files.asSequence().filter { it.kind == "image" && it.inline && it.type in IMAGE_TYPES }.mapNotNull { f ->
            val file = File(f.path)
            val bytes = runCatching { if (file.isFile && file.length() <= INLINE_IMAGE_MAX) file.readBytes() else null }.getOrNull()
            bytes?.let { HostFile(id = f.id, name = f.name, type = f.type, kind = "image", size = it.size.toLong(),
                data = Base64.getEncoder().encodeToString(it)) }
        }.take(MAX_FILES).toList()
    }
    private inner class HostRun(val turn: TurnHandle, val computer: PairedComputer) {
        @Volatile var turnId: String? = null
        var lastSeq = 0L
        @Volatile var done: HostEvent.Done? = null
        val settled: MutableSet<String> = ConcurrentHashMap.newKeySet()
        private fun lost() = AgentException(ErrorCodes.OFFLINE, texts.get(R.string.adapters_computer_lost, computer.name))
        suspend fun run(): TurnResult {
            val request = request(turn, computer)
            if (request.mcp == null) turn.emit(AdapterEvent.Notice(texts.get(R.string.adapters_computer_no_tools, programName), Tone.INFO, "no-phone-tools"))
            try {
                coroutineScope { try { follow(this, desktop.startTurn(pairingId, request)) } finally { coroutineContext.cancelChildren() } }
            } catch (e: Exception) {
                // Stop, or Rukoo lets go of a turn that may still be running there: the computer stops the turn and its agent.
                val id = turnId
                if (id != null && done == null) scope.launch { stop(id) }
                throw e
            }
            val d = done ?: throw lost()
            return if (d.status == TurnStatus.ERROR) TurnResult(TurnStatus.ERROR, d.error ?: AgentErrorInfo()) else TurnResult(d.status)
        }
        private suspend fun stop(turnId: String) =
            recoverUnlessCancelled({ e -> AppLog.w(TAG, "stopping a turn on the computer failed", e) }) { desktop.stopTurn(pairingId, turnId) }
        private suspend fun follow(runScope: CoroutineScope, first: Flow<HostLine>) {
            var flow = first; var droppedAt: Long? = null
            var attempt = 0
            while (true) {
                var attached = false // any line, a ping too, restarts the computer's grace at the next drop (desktop's attach())
                val failure: Exception? = recoverUnlessCancelled({ e -> e }) {
                    flow.takeWhile { line ->
                        attached = true
                        handle(runScope, line)
                        done == null
                    }.collect()
                    null
                }
                if (done != null) return
                // Nothing to reattach to before the computer named the turn: its refusal is the answer.
                val id = turnId ?: throw (if (failure is DesktopException) agentError(failure, computer.name)
                    else failure?.let { AgentException(ErrorCodes.OFFLINE, clip(describe(it), 200)) } ?: lost())
                if (failure is DesktopException && (failure.status == 404 || failure.code == "not-found")) throw lost()
                if (attached) { droppedAt = null; attempt = 0 }
                val now = clock.now(); val since = droppedAt ?: now.also { droppedAt = it }
                if (now - since > timing.reattachWindow) throw lost()
                AppLog.i(TAG, "turn stream dropped, reattaching"); delay(min(timing.backoff shl attempt, 4 * timing.backoff))
                attempt++
                flow = desktop.reattach(pairingId, id, lastSeq)
            }
        }
        private fun handle(runScope: CoroutineScope, line: HostLine) {
            val seq = line.seq
            if (seq != null) { // a reattach replays what came after `after`; never apply a line twice
                if (seq <= lastSeq) return
                lastSeq = seq
            }
            line.event?.let { turn.emit(it) }
            when (val h = line.host) {
                is HostEvent.Started -> turnId = h.turnId
                is HostEvent.Provider -> h.patch.filterValues { it.isNotEmpty() }.takeIf { it.isNotEmpty() }?.let { turn.setProvider(it) }
                HostEvent.Accepted -> turn.accepted()
                is HostEvent.Approval -> when {
                    h.status == ApprovalStatus.PENDING -> launchApproval(runScope, h)
                    h.declinedBy == "rukoo" -> {
                        // Declined unasked (a value was too long to show): a card with cut counts is recorded as a local turn's; settled.
                        settled.add(h.approvalId)
                        if (h.card.fields.any { (it.truncated ?: 0) > 0 }) launchApproval(runScope, h) else {
                            val title = Unsafe.untag(h.card.title)
                            turn.emit(AdapterEvent.Notice(texts.get(R.string.adapters_approval_too_long, title), Tone.INFO, "approval-too-long",
                                NoticeParams(title.take(200))))
                        }
                    }
                    else -> settled.add(h.approvalId)
                }
                is HostEvent.ApprovalDecided -> expire(h.approvalId)
                is HostEvent.ApprovalExpired -> expire(h.approvalId)
                is HostEvent.StartOver -> {
                    val id = turnId ?: return
                    runScope.launch(start = CoroutineStart.UNDISPATCHED) {
                        guarded("start-over") { desktop.startOver(pairingId, id, h.requestId, turn.startOver()) }
                    }
                }
                is HostEvent.Done -> done = h
                HostEvent.Ping, HostEvent.Gap, null -> Unit
            }
        }
        // Undispatched: the card is up before the next line, which may already expire it.
        private fun launchApproval(runScope: CoroutineScope, h: HostEvent.Approval) =
            runScope.launch(start = CoroutineStart.UNDISPATCHED) { guarded("approval") { approve(h) } }
        private fun expire(approvalId: String) { settled.add(approvalId); turn.expireApproval(approvalId) }
        private suspend fun guarded(what: String, block: suspend () -> Unit) { recoverUnlessCancelled({ e -> AppLog.w(TAG, "$what failed", e) }) { block() } }
        private suspend fun approve(h: HostEvent.Approval) {
            val card = h.card
            val choice = turn.approve(ApprovalRequest(title = card.title, detail = card.detail, fields = card.fields, choices = card.choices,
                source = id, kind = ApprovalKind.RUNTIME, key = h.approvalId, tool = card.tool))
            val tid = turnId ?: return
            if (choice.isEmpty() || choice == "cancel" || h.approvalId in settled || done != null) return
            answer(tid, h.approvalId, choice)
        }
        private suspend fun answer(turnId: String, approvalId: String, choice: String) {
            var failure: DesktopException? = null
            for (attempt in 0 until 3) {
                if (attempt > 0) delay(timing.backoff shl (attempt - 1))
                if (done != null || approvalId in settled) return
                try { desktop.answerApproval(pairingId, turnId, approvalId, choice); return } catch (e: DesktopException) {
                    if (e.status == 404 || e.code == "not-found") return // the turn or the request is gone: nothing waits for this answer
                    failure = e
                    if (e.code != ErrorCodes.OFFLINE && e.status < 500 && e.code != ErrorCodes.RATE_LIMITED) break
                }
            }
            if (done != null) return
            val f = failure?.let { agentError(it, computer.name) } ?: lost()
            val lead = if (f.detail.isNotEmpty()) "${f.detail}. " else ""
            turn.emit(AdapterEvent.Error(f.code, lead + texts.get(R.string.adapters_computer_answer_lost, computer.name)))
            stop(turnId)
        }
    }
    private companion object {
        const val TAG = "Computer"; val IMAGE_TYPES = setOf("image/png", "image/jpeg", "image/gif", "image/webp")
        const val INLINE_IMAGE_MAX = 3_932_160L // chatfiles.js INLINE_IMAGE_MAX: floor(3.75 MiB)
        const val MAX_FILES = 10; const val MAX_EMAILS = 10
        const val MAX_SKILLS = 20; const val TEXT_MAX = 20_000
    }
}
/** Hermes (desktop's hermes.js). A run belongs to one session; its stop request outlives the turn, in [scope], if the connection drops. */
class HermesAdapter internal constructor(private val settings: () -> ClarkSettings, http: OkHttpClient,
    private val scope: CoroutineScope, private val texts: AdapterTexts, private val clock: Clock = Clock.System,
    private val timing: Timing = Timing(), override val id: String = AgentIds.CLARK,
) : AgentAdapter {
    // hermes.js's timings: Hermes sends a keepalive every 10 s; stopAnswer stays inside the hub's 12 s; stock Hermes answers 500 on skills.
    data class Timing(val backoff: Long = 1_000, val pollEvery: Long = 3_000, val pollMisses: Int = 20, val stopRetry: Long = 30_000,
        val stopWait: Long = 10_000, val errorBody: Long = 2_000, val silence: Long = 45_000, val connect: Long = CONNECT_TIMEOUT,
        val submit: Long = 20_000, val statusTtl: Long = 30_000, val quitAnswer: Long = 1_500, val stopAnswer: Long = 8_000,
        val brokenSkills: Long = 10 * 60_000)
    private data class Server(val base: ServerBase, val key: String)
    private val http = http.forAgents()
    private val streamHttp = this.http.newBuilder().readTimeout(timing.silence, TimeUnit.MILLISECONDS).build()
    private val statusCache = StatusCache<AgentStatus>(scope, clock, timing.statusTtl)
    private val unstopped = ConcurrentHashMap<String, Job>() // run id -> a run Rukoo let go of whose stop Hermes hasn't taken yet
    @Volatile private var skillsBroken: Pair<String, Long>? = null // the server whose skill list answered 500, and since when
    private fun snapshot() =
        settings().let { it.copy(name = it.name.trim().ifEmpty { "Hermes" }, url = it.url.trim(), key = it.key.trim(), model = it.model.trim()) }
    private fun ClarkSettings.cacheKey() = url + "\u0000" + sha256Hex(key)
    private fun ready(s: ClarkSettings): Server {
        if (!s.enabled) throw AgentException(ErrorCodes.DISABLED, texts.get(R.string.adapters_turned_off, s.name))
        if (s.url.isEmpty()) throw AgentException(ErrorCodes.NOT_CONFIGURED, texts.get(R.string.adapters_hermes_no_url))
        if (s.key.isEmpty()) throw AgentException(ErrorCodes.NOT_CONFIGURED, texts.get(R.string.adapters_hermes_no_key))
        return Server(ServerBase.parse(s.url, texts), s.key)
    }
    private suspend fun request(method: String, server: Server, path: String, body: JsonElement? = null, headers: Map<String, String> = emptyMap(),
        auth: Boolean = true, timeoutMs: Long = timing.connect,
    ): HttpAnswer = http.jsonRequest(method, server.base, path, texts, if (auth) server.key else null, body, headers, timeoutMs)
    private fun enc(id: String) = UriComponent.encode(id)
    override suspend fun status(force: Boolean): AgentStatus {
        val s = snapshot()
        if (!s.enabled) return AgentStatus(AgentState.DISABLED, "")
        if (s.url.isEmpty()) return AgentStatus(AgentState.UNCONFIGURED, texts.get(R.string.adapters_hermes_no_url))
        if (s.key.isEmpty()) return AgentStatus(AgentState.UNCONFIGURED, texts.get(R.string.adapters_hermes_no_key))
        return statusCache.get(s.cacheKey(), force) { check(s) }.redacted(s.key)
    }
    private suspend fun check(s: ClarkSettings): AgentStatus = recoverUnlessCancelled(::adapterCheckFailure) {
        val server = Server(ServerBase.parse(s.url, texts), s.key); val started = System.nanoTime()
        val health = request("GET", server, "/health", auth = false)
        if (!health.ok) AgentStatus(AgentState.OFFLINE, texts.get(R.string.adapters_health_http, health.status)) else {
            val caps = request("GET", server, "/v1/capabilities", timeoutMs = max(2_000, 10_000 - (System.nanoTime() - started) / 1_000_000))
            val features = caps.obj?.get("features") as? JsonObject
            when {
                caps.status == 401 || caps.status == 403 -> AgentStatus(AgentState.UNAUTHORIZED, texts.get(R.string.adapters_hermes_key_refused))
                !caps.ok -> AgentStatus(AgentState.UNKNOWN, texts.get(R.string.adapters_capabilities_http, caps.status))
                features?.bool("run_submission") == false || features?.bool("run_events_sse") == false ->
                    AgentStatus(AgentState.UNKNOWN, texts.get(R.string.adapters_hermes_no_runs))
                else -> health.obj?.hermesText("version").let { version -> AgentStatus(AgentState.READY, if (version != null) "Hermes $version" else "Hermes") }
            }
        }
    }
    override suspend fun models(refresh: Boolean): ModelOptions = redacting(::loadModels)
    override suspend fun skills(refresh: Boolean): List<OwnSkill> = redacting(::loadSkills)
    private suspend fun <T> redacting(block: suspend (ClarkSettings) -> T): T {
        val s = snapshot()
        return try { block(s) } catch (e: AgentException) { throw e.redacted(s.key) }
    }
    private suspend fun loadModels(s: ClarkSettings): ModelOptions = coroutineScope {
        val server = ready(s)
        val routes = async { runCatching { request("GET", server, "/v1/models") } }
        val options = async { runCatching { request("GET", server, "/api/model/options?include_unconfigured=false", timeoutMs = 15_000) } }
        val (r, o) = awaitAll(routes, options)
        for (x in listOf(r, o)) (x.exceptionOrNull() as? CancellationException)?.let { throw it }
        fun good(x: Result<HttpAnswer>) = x.getOrNull()?.takeIf { it.ok }?.obj
        if (good(r) == null && good(o) == null) {
            throw listOf(r, o).firstNotNullOfOrNull { it.getOrNull() }?.let(::httpError)
                ?: r.exceptionOrNull() as? AgentException ?: AgentException(ErrorCodes.OFFLINE, "")
        }
        val (models, efforts, custom) = HermesWire.models(good(r), good(o))
        ModelOptions(agent = id, models = models, efforts = efforts, custom = custom, defaultModel = s.model)
    }
    private suspend fun loadSkills(s: ClarkSettings): List<OwnSkill> {
        val server = ready(s); val key = s.cacheKey()
        val broken = skillsBroken
        if (broken != null && broken.first == key && clock.now() - broken.second < timing.brokenSkills) throw AgentException(ErrorCodes.PROTOCOL, "HTTP 500")
        val res = request("GET", server, "/v1/skills", timeoutMs = 15_000)
        if (res.status == 404) return emptyList()
        if (res.status == 500) skillsBroken = key to clock.now()
        if (!res.ok) throw httpError(res)
        skillsBroken = null; return HermesWire.skills(res.data)
    }
    private suspend fun skillBody(name: String, server: Server): String? = try {
        val res = request("GET", server, "/v1/skills/${enc(name)}")
        (res.obj?.get("body") as? JsonPrimitive)?.takeIf { res.ok && it.isString }?.content?.trim()
    } catch (e: AgentException) { null }
    override suspend fun runTurn(turn: TurnHandle): TurnResult { val s = snapshot(); return runProviderTurn(turn, s.key, TAG) { send(it, s) } }
    private suspend fun send(turn: TurnHandle, s: ClarkSettings): TurnResult {
        // The whole turn talks to this server, so a changed URL or key can't split a run between two.
        val server = ready(s)
        val sessionId = session(turn, server, s.name); val input = turn.input
        val blocks = if (input.startsWith(HermesWire.SKILL_BLOCK_START)) emptyList()
            else turn.skills.take(HermesWire.SKILLS_PER_TURN).map { name -> HermesWire.skillBlock(name, skillBody(name, server)) }
        val body = buildJsonObject {
            put("input", if (blocks.isNotEmpty()) "${blocks.joinToString("\n\n")}\n\n$input" else input)
            put("session_id", sessionId)
            if (turn.instructions.isNotEmpty()) put("instructions", turn.instructions)
            val (provider, model) = HermesWire.splitModel(turn.model?.trim()?.ifEmpty { null } ?: s.model)
            if (model.isNotEmpty()) put("model", model)
            if (provider.isNotEmpty()) put("provider", provider)
            val effort = turn.effort
            if (effort != null && effort in HermesWire.EFFORTS) putJsonObject("model_options") { putJsonObject("reasoning") { put("effort", effort) } }
        }
        // A retried POST (lost response) must not start the same turn twice.
        val idem = turn.id.filter { it in '!'..'~' }.take(200).ifEmpty { UUID.randomUUID().toString() }
        val runId = runIdOf(submit(turn, body, "rukoo-$idem", server))
            ?: throw AgentException(ErrorCodes.PROTOCOL, texts.get(R.string.adapters_hermes_no_run_id))
        turn.accepted() // even a run stopped before its first event used up this turn's email and notes
        statusCache.invalidate(); return follow(turn, runId, server, s.name)
    }
    private fun runIdOf(res: HttpAnswer?): String? = res?.takeIf { it.status == 200 || it.status == 202 }?.obj?.hermesText("run_id")
    private suspend fun session(turn: TurnHandle, server: Server, name: String): String {
        val conversation = turn.conversation
        val known = conversation.provider["sessionId"]?.takeIf { it.isNotEmpty() }
        if (known != null) {
            val res = request("GET", server, "/api/sessions/${enc(known)}")
            if (res.ok) return known
            if (res.status != 404) throw httpError(res)
            AppLog.i(TAG, "session is gone, starting a new one")
        }
        val title = clip("Rukoo: ${conversation.title.ifEmpty { "Chat" }}", 100)
        val suffix = conversation.id.takeLast(6).ifEmpty { clock.now().toString(36) }
        for (t in listOf(title, clip("${title.take(85)} ($suffix)", 100), null)) {
            val res = request("POST", server, "/api/sessions", body = buildJsonObject { if (t != null) put("title", t) })
            val id = ((res.obj?.get("session") as? JsonObject)?.get("id"))?.takeIf { res.ok && it.truthy() }?.let(HermesWire::jsText)
            if (id != null) {
                turn.setProvider(mapOf("sessionId" to id))
                if (known != null) { turn.emit(AdapterEvent.Notice(texts.get(R.string.adapters_new_session, name), code = "new-session")); turn.startOver() }
                return id
            }
            if (res.status != 400) throw httpError(res)
        }
        throw AgentException(ErrorCodes.PROTOCOL, texts.get(R.string.adapters_hermes_no_session))
    }
    private suspend fun submit(turn: TurnHandle, body: JsonObject, key: String, server: Server): HttpAnswer {
        var failure: AgentException? = null
        for (attempt in 0 until 3) {
            if (attempt > 0) delay(timing.backoff shl (attempt - 1))
            // In the app scope, wrapped in a Result, so a failed start never fails that scope.
            val pending = scope.async { runCatching { request("POST", server, "/v1/runs", body, mapOf("Idempotency-Key" to key), timeoutMs = timing.submit) } }
            val res = try {
                pending.await().getOrThrow()
            } catch (e: CancellationException) {
                // As desktop, wait for this answer: a run Hermes took used up the email and notes, so it counts as reached.
                val early = withContext(NonCancellable) { withTimeoutOrNull(timing.stopAnswer) { pending.await().getOrNull() } }
                if (runIdOf(early) != null) runCatching { turn.accepted() }
                scope.launch { stopSubmitted(turn, pending, body, key, server) }; throw e
            } catch (e: AgentException) {
                if (e.code != ErrorCodes.OFFLINE) throw e
                failure = e; continue
            }
            if (res.status == 200 || res.status == 202) return res
            failure = httpError(res)
            if (!(res.status >= 500 || res.status == 408)) throw failure
        }
        throw failure ?: AgentException(ErrorCodes.OFFLINE, "")
    }
    private suspend fun stopSubmitted(turn: TurnHandle, pending: Deferred<Result<HttpAnswer>>, body: JsonObject, key: String, server: Server) {
        recoverUnlessCancelled({ e -> AppLog.w(TAG, "stopping a run being started failed", e) }) {
            val runId = runIdOf(pending.await().getOrNull()) ?: try {
                runIdOf(request("POST", server, "/v1/runs", body, mapOf("Idempotency-Key" to key), timeoutMs = timing.quitAnswer))
            } catch (e: AgentException) { AppLog.w(TAG, "asking for a run being started failed"); null }
            if (runId != null) { runCatching { turn.accepted() }; stopOrKeep(server, runId, timing.connect) }
        }
    }
    private class Pending(val requestId: String) { @Volatile var expired = false }
    private class RunState(val runId: String, val server: Server, val turn: TurnHandle, val name: String) {
        var lastSeq = -1L
        @Volatile var terminal: Terminal? = null // read by the approval coroutines too, maybe on another thread
        var lost = false; val transcript = HermesTranscript(turn, server.key)
        val approvals = ConcurrentHashMap<String, Pending>()
        @Volatile var stopping = false
        val aborted = CompletableDeferred<Unit>()
        @Volatile var call: Call? = null
        fun abort() { aborted.complete(Unit); call?.cancel() }
        val isAborted get() = aborted.isCompleted
    }
    private data class Terminal(val status: TurnStatus, val output: String = "", val error: AgentErrorInfo? = null)
    private suspend fun sleep(ms: Long, state: RunState) { withTimeoutOrNull(ms) { state.aborted.await() } }
    private suspend fun follow(turn: TurnHandle, runId: String, server: Server, name: String): TurnResult {
        val state = RunState(runId, server, turn, name)
        try {
            coroutineScope {
                try {
                    var failures = 0
                    while (state.terminal == null && !state.isAborted) {
                        val seen = state.lastSeq
                        val gone = try { streamIsGone(state, this) } catch (e: AgentException) {
                            if (e.code != ErrorCodes.OFFLINE) throw e
                            AppLog.i(TAG, "event stream failed (${e.code})"); false
                        }
                        if (state.terminal != null || state.isAborted) break
                        if (state.lastSeq > seen) failures = 0 // five reconnects in a row without progress, not five over a long run
                        if (gone || ++failures > RECONNECTS) {
                            // Follow the run by its status: a stream that kept failing is tried again while the run goes on, a gone one not.
                            val res = watch(state, retry = !gone)
                            if (res != null && res.terminal == null) { failures = 0; continue }
                            state.lost = true; state.terminal = res?.terminal
                            break
                        }
                        sleep(min(timing.backoff shl (failures - 1), 8 * timing.backoff), state)
                    }
                } finally {
                    coroutineContext.cancelChildren() // the approval answers and stop timers of this run end with it
                }
            }
        } catch (e: Exception) {
            if (state.terminal == null && !state.stopping) {
                state.stopping = true
                if (e is CancellationException || !currentCoroutineContext().isActive) scope.launch { stopOrKeep(server, runId, timing.connect) }
                else stopOrKeep(server, runId)
            }
            throw e
        } finally { if (state.terminal != null) unstopped.remove(runId)?.cancel() }
        val t = state.terminal
        state.transcript.finish(t?.output.takeIf { t?.status == TurnStatus.DONE }, state.lost)
        if (t == null) return TurnResult.STOPPED
        return if (t.status == TurnStatus.ERROR) turn.failTurnWith(t.error ?: AgentErrorInfo()) else TurnResult(t.status)
    }
    private suspend fun streamIsGone(state: RunState, runScope: CoroutineScope): Boolean {
        var path = "/v1/runs/${enc(state.runId)}/events"
        val request = Request.Builder().header("Authorization", "Bearer ${state.server.key}").header("Accept", "text/event-stream")
        if (state.lastSeq >= 0) { request.header("Last-Event-ID", state.lastSeq.toString()); path += "?last_seq=${state.lastSeq}" }
        val call = streamHttp.newCall(request.url(state.server.base.endpoint(path)).build())
        state.call = call; if (state.isAborted) return false
        val res = try { call.awaitHeaders(timing.connect) } catch (e: IOException) {
            if (state.isAborted) return false else throw networkError(e, state.server.base.host, timing.connect, texts)
        }
        if (res.code == 404) { res.close(); return true }
        if (!res.isSuccessful) {
            val err = httpError(HttpAnswer.of(res.code, readCapped(call, res, timing.errorBody), state.server.key))
            // A server error, timeout or rate limit says nothing about the run: like a dropped connection, retry, then poll the status.
            throw if (res.code >= 500 || res.code == 408 || res.code == 429) AgentException(ErrorCodes.OFFLINE, err.detail) else err
        }
        try { streamSse(call, res) { frame -> onFrame(state, runScope, frame) } } catch (e: IOException) {
            throw AgentException(ErrorCodes.OFFLINE, clip(describe(e), 200))
        }
        return false
    }
    private class Poll(val terminal: Terminal?)
    private suspend fun poll(state: RunState): Poll? {
        val res = request("GET", state.server, "/v1/runs/${enc(state.runId)}")
        val d = res.obj?.takeIf { res.ok } ?: return null
        return when (d.str("status")) {
            "completed" -> Poll(Terminal(TurnStatus.DONE, output = d.hermesText("output").orEmpty()))
            "cancelled" -> Poll(Terminal(TurnStatus.STOPPED))
            "failed", "interrupted" -> Poll(Terminal(TurnStatus.ERROR, error = failure(d, state.server.key)))
            "queued", "running", "waiting_for_approval", "stopping" -> Poll(null)
            else -> null
        }
    }
    private suspend fun watch(state: RunState, retry: Boolean): Poll? {
        var misses = 0
        while (!state.isAborted) {
            val res = orNullUnlessCancelled { poll(state) }
            if (res != null && (res.terminal != null || retry)) return res
            if (res != null) misses = 0 else if (++misses >= timing.pollMisses) {
                state.stopping = true
                if (sendStop(state.server, state.runId)) throw AgentException(ErrorCodes.OFFLINE, texts.get(R.string.adapters_hermes_lost_stopped, state.name))
                keepStopping(state.server, state.runId)
                throw AgentException(ErrorCodes.OFFLINE, texts.get(R.string.adapters_hermes_lost_stopping, state.name))
            }
            sleep(timing.pollEvery, state)
        }
        return null
    }
    private fun failure(data: JsonObject, secret: String): AgentErrorInfo {
        val detail = clipSafe(data.hermesText("error", "message", "turn_exit_reason") ?: texts.get(R.string.adapters_hermes_run_failed), secret, 200)
        val code = when {
            HermesWire.RATE_LIMIT.containsMatchIn(detail) -> ErrorCodes.RATE_LIMITED
            data.str("event") == "run.interrupted" || data.str("status") == "interrupted" -> ErrorCodes.OFFLINE
            else -> ErrorCodes.UNKNOWN
        }
        return AgentErrorInfo(code, detail)
    }
    private fun onFrame(state: RunState, runScope: CoroutineScope, frame: SseFrame) {
        val data = runCatching { RukooJson.parseToJsonElement(frame.data) }.getOrNull() as? JsonObject ?: return
        val seq = data.long("seq") ?: frame.id?.takeIf { DIGITS.matches(it) }?.toLongOrNull()
        if (seq != null) { if (seq <= state.lastSeq) return; state.lastSeq = seq } // a resumed stream replays from Last-Event-ID
        val event = data.str("event")?.takeIf { it.isNotEmpty() } ?: frame.event
        try { onEvent(state, runScope, event, data) } catch (e: Exception) { AppLog.w(TAG, "could not handle $event", e) }
        // The run is over: a server that keeps the stream open with keepalives must not hold the turn.
        if (state.terminal != null) state.call?.cancel()
    }
    private fun onEvent(state: RunState, runScope: CoroutineScope, event: String, data: JsonObject) {
        if (state.transcript.accept(event, data)) return
        when (event) {
            "approval.request" -> {
                state.transcript.boundary(); val request = HermesWire.approval(state.name, id, data)
                val pending = Pending(request.key.orEmpty())
                if (pending.requestId.isNotEmpty()) state.approvals[pending.requestId] = pending
                // Undispatched, as desktop calls approve() at once: the card is up before the next event, which may withdraw it.
                runScope.launch(start = CoroutineStart.UNDISPATCHED) {
                    recoverUnlessCancelled({ e -> AppLog.w(TAG, "approval failed", e) }) { approval(state, runScope, request, pending) }
                }
            }
            "approval.responded" -> { // answered elsewhere (another client, or Hermes timed it out): retire our card
                val pending = state.approvals[data.hermesText("request_id").orEmpty()] ?: return
                pending.expired = true; state.turn.expireApproval(pending.requestId)
            }
            "run.completed" -> {
                state.terminal = Terminal(TurnStatus.DONE, output = data.str("output").orEmpty())
                if (data["usage"].truthy()) state.turn.emit(AdapterEvent.Usage)
            }
            "run.cancelled" -> state.terminal = Terminal(TurnStatus.STOPPED)
            "run.failed", "run.interrupted" -> state.terminal = Terminal(TurnStatus.ERROR, error = failure(data, state.server.key))
            "error" -> {
                val message = data.hermesText("message") ?: texts.get(R.string.adapters_hermes_reported_error)
                state.terminal = Terminal(TurnStatus.ERROR, error = AgentErrorInfo(ErrorCodes.UNKNOWN, clipSafe(message, state.server.key, 200)))
            }
        }
    }
    private suspend fun approval(state: RunState, runScope: CoroutineScope, request: ApprovalRequest, pending: Pending) {
        val requestId = pending.requestId
        val choice = try { state.turn.approve(request) } finally { state.approvals.remove(requestId) }
        if (choice.isEmpty() || choice == "cancel" || pending.expired || state.terminal != null) return
        answer(state, runScope, buildJsonObject { put("choice", choice); if (requestId.isNotEmpty()) put("request_id", requestId) })
    }
    private suspend fun answer(state: RunState, runScope: CoroutineScope, body: JsonObject) {
        var failure: AgentException? = null
        for (attempt in 0 until 3) {
            if (attempt > 0) sleep(timing.backoff shl (attempt - 1), state)
            // Stop wins: an answer sent after the user stopped would let the waiting command go on.
            if (state.terminal != null || state.stopping || state.isAborted) return
            val res = try { request("POST", state.server, "/v1/runs/${enc(state.runId)}/approval", body) } catch (e: AgentException) {
                if (e.code != ErrorCodes.OFFLINE) throw e
                failure = e; continue
            }
            if (res.ok || res.status == 409) return // 409: the run ended or Hermes gave up waiting
            failure = httpError(res)
            if (!(res.status >= 500 || res.status == 408 || res.status == 429)) break
        }
        if (state.terminal != null || state.stopping) return
        val f = failure ?: AgentException(ErrorCodes.OFFLINE, "")
        val lead = if (f.detail.isNotEmpty()) "${f.detail}. " else ""
        state.turn.emit(AdapterEvent.Error(f.code, lead + texts.get(R.string.adapters_hermes_answer_lost)))
        stopRun(state, runScope)
    }
    private fun stopRun(state: RunState, runScope: CoroutineScope) {
        if (state.stopping) return else state.stopping = true
        scope.launch { if (!sendStop(state.server, state.runId, timing.connect) && state.terminal == null) keepStopping(state.server, state.runId) }
        runScope.launch { delay(timing.stopWait); state.abort() }
    }
    private suspend fun stopOrKeep(server: Server, runId: String, ms: Long = 5_000) { if (!sendStop(server, runId, ms)) keepStopping(server, runId) }
    private suspend fun sendStop(server: Server, runId: String, timeoutMs: Long = 5_000): Boolean =
        recoverUnlessCancelled({ e -> AppLog.w(TAG, "stopping a run failed", e); false }) {
            val res = request("POST", server, "/v1/runs/${enc(runId)}/stop", timeoutMs = timeoutMs)
            (res.ok || res.status == 404 || res.status == 409).also { if (!it) AppLog.w(TAG, "stopping a run failed: HTTP ${res.status}") }
        }
    private fun keepStopping(server: Server, runId: String) {
        if (unstopped.containsKey(runId)) return
        val job = scope.launch(start = CoroutineStart.LAZY) {
            var wait = timing.stopRetry
            try {
                while (true) {
                    delay(wait)
                    if (sendStop(server, runId)) break
                    wait = min(wait * 2, 10 * timing.stopRetry)
                }
            } finally { unstopped.remove(runId, coroutineContext[Job]) }
        }
        if (unstopped.putIfAbsent(runId, job) == null) job.start() else job.cancel()
    }
    private companion object {
        const val TAG = "Hermes"; const val RECONNECTS = 5
        val DIGITS = Regex("^\\d+$")
    }
}
internal fun JsonObject.hermesText(vararg keys: String): String? =
    keys.firstNotNullOfOrNull { key -> get(key)?.takeIf { it.truthy() }?.let(HermesWire::jsText) }
internal class HermesTranscript(private val turn: TurnHandle, private val secret: String) {
    private val text = StringBuilder()
    private val segment = StringBuilder()
    private val counters = mutableMapOf<String, Int>()
    private val tools = linkedMapOf<String, ArrayDeque<String>>()
    private val delegated = linkedSetOf<String>()
    fun boundary() { segment.setLength(0) }
    private fun next(name: String) = (counters.getOrDefault(name, 0) + 1).also { counters[name] = it }
    private fun startTool(name: String, preview: String): String = "$name#${next(name)}".also { turn.emit(AdapterEvent.ToolStart(it, name, preview)) }
    fun accept(event: String, data: JsonObject): Boolean {
        when (event) {
            "message.delta", "assistant.delta" -> {
                val raw = data.str("delta").orEmpty(); val delta = if (segment.isEmpty()) raw.trimStart() else raw
                if (delta.isNotEmpty()) {
                    text.append(delta); segment.append(delta)
                    turn.emit(AdapterEvent.Text(delta))
                }
            }
            "message.interim", "assistant.commentary" -> {
                val line = data.str("text")?.trim().orEmpty()
                if (!data["already_streamed"].truthy() && line.isNotEmpty()) { boundary(); turn.emit(AdapterEvent.Commentary(line)) }
            }
            "tool.started", "tool.completed", "tool.failed" -> {
                boundary(); val name = data.hermesText("tool", "tool_name") ?: "tool"
                val queue = tools.getOrPut(name) { ArrayDeque() }
                if (event == "tool.started") queue.addLast(startTool(name, HermesWire.preview(data.str("preview"), secret))) else {
                    val key = queue.removeFirstOrNull() ?: startTool(name, "")
                    val failed = event == "tool.failed" || data["error"].truthy()
                    turn.emit(AdapterEvent.ToolEnd(key, failed, if (failed) data.hermesText("preview")?.let { clipSafe(it, secret, 200) } else null))
                }
            }
            "subagent.start" -> {
                boundary(); val n = next("subagent")
                val id = data.hermesText("subagent_id", "delegation_id") ?: "#$n"; delegated += id
                turn.emit(AdapterEvent.ToolStart("subagent:$id", "subagent", clipSafe(data.hermesText("goal", "preview").orEmpty(), secret, 200)))
            }
            "subagent.complete" -> {
                val id = data.hermesText("subagent_id", "delegation_id")?.takeIf { it in delegated } ?: delegated.firstOrNull() ?: return true
                delegated -= id
                turn.emit(AdapterEvent.ToolEnd("subagent:$id", error = FAILED.containsMatchIn(data.hermesText("status").orEmpty())))
            }
            else -> return false
        }
        return true
    }
    fun finish(output: String?, lost: Boolean) {
        tools.values.forEach { keys -> keys.forEach { turn.emit(AdapterEvent.ToolEnd(it, error = false)) } }
        val missing = if (output.isNullOrEmpty()) "" else HermesWire.missingText(text.toString(), segment.toString(), output, lost)
        if (missing.isNotEmpty()) turn.emit(AdapterEvent.Text(missing))
    }
    private companion object { val FAILED = Regex("fail|error", RegexOption.IGNORE_CASE) }
}
internal object HermesWire {
    val EFFORTS = listOf("low", "medium", "high", "xhigh", "max") // minimal and ultra are never sent
    const val MAX_MODELS = 300 // an aggregator such as OpenRouter lists hundreds of models
    const val MAX_PER_PROVIDER = 60; const val SKILLS_PER_TURN = 3
    const val SKILL_BODY_MAX = 16_000; const val SKILL_BLOCK_START = "[The user invoked the \""
    private val PROVIDER = Regex("^[A-Za-z0-9_.:-]{2,80}$")
    val RATE_LIMIT = Regex("\\b429\\b|rate.?limit", RegexOption.IGNORE_CASE)
    fun splitModel(value: String?): Pair<String, String> {
        val text = (value ?: "").trim(); val at = text.indexOf("::")
        return if (at > 0 && PROVIDER.matches(text.substring(0, at)) && text.substring(at + 2).trim().isNotEmpty()) {
            text.substring(0, at) to text.substring(at + 2).trim()
        } else "" to text
    }
    fun missingText(streamed: String, segment: String, output: String?, lost: Boolean = false): String {
        val out = (output ?: "").trimStart().trimEnd()
        if (out.isEmpty() || streamed.trimEnd().endsWith(out) || segment.startsWith(out)) return ""
        if (segment.isNotEmpty() && out.startsWith(segment)) return out.substring(segment.length)
        if (segment.isEmpty()) return out
        // Other text streamed last: the answer worded differently, or after a lost stream text from before an unreported tool call.
        return if (lost) "\n\n$out" else ""
    }
    /** A value as JavaScript's String() shows it: arrays joined with commas and flattened (iteratively), null in them as nothing. */
    fun jsText(v: JsonElement): String = when (v) {
        is JsonNull -> "null"
        is JsonPrimitive -> v.content
        is JsonObject -> OBJECT_TEXT
        is JsonArray -> buildString {
            val levels = ArrayDeque(listOf(v.iterator())); var first = true
            while (levels.isNotEmpty()) {
                val level = levels.last()
                if (level.hasNext()) {
                    if (!first) append(','); first = false
                    when (val item = level.next()) {
                        is JsonNull -> Unit
                        is JsonPrimitive -> append(item.content)
                        is JsonObject -> append(OBJECT_TEXT)
                        is JsonArray -> { levels.addLast(item.iterator()); first = true }
                    }
                } else { levels.removeLast(); first = false }
            }
        }
    }
    private const val OBJECT_TEXT = "[object Object]"
    fun models(routes: JsonObject?, options: JsonObject?): Triple<List<ModelOption>, List<String>, List<String>> {
        val models = mutableListOf<ModelOption>()
        fun add(m: ModelOption) { if (models.size < MAX_MODELS && models.none { it.id == m.id }) models.add(m) }
        var current: String? = null
        if (options != null) {
            for (row in (options["providers"] as? JsonArray).orEmpty()) {
                val r = row as? JsonObject ?: continue; val slug = r.str("slug")?.trim().orEmpty()
                if (!PROVIDER.matches(slug)) continue
                val caps = r["capabilities"] as? JsonObject
                val featured = (r["featured_models"] as? JsonArray)?.takeIf { it.isNotEmpty() }
                val ids = (featured ?: (r["models"] as? JsonArray).orEmpty()).mapNotNull { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content }
                    .filter { it.isNotBlank() && it.length <= 150 }
                val group = r.hermesText("name") ?: slug
                for (id in ids.take(MAX_PER_PROVIDER)) {
                    val noReasoning = (caps?.get(id) as? JsonObject)?.bool("reasoning") == false
                    add(ModelOption(id = "$slug::$id", label = id, group = group, efforts = if (noReasoning) emptyList() else EFFORTS))
                }
            }
            val model = options.str("model")
            if (!model.isNullOrEmpty()) options.str("provider").let { provider -> current = if (!provider.isNullOrEmpty()) "$provider::$model" else model }
        }
        for (entry in (routes?.get("data") as? JsonArray).orEmpty()) {
            val m = entry as? JsonObject ?: continue; val id = m.str("id")
            if (id.isNullOrEmpty() || !m["parent"].truthy()) continue
            add(ModelOption(id = id, label = id, tag = m.str("root").let { r -> if (r != null && r != id) r else "" }, route = true, efforts = EFFORTS))
        }
        val own = current?.let { c -> models.indexOfFirst { it.id == c } }?.takeIf { it >= 0 }
        if (own != null) models[own] = models[own].copy(isDefault = true)
        return Triple(models, if (own != null) models[own].efforts else EFFORTS, EFFORTS)
    }
    fun skills(data: JsonElement?): List<OwnSkill> {
        val list = (data as? JsonObject)?.get("data") as? JsonArray ?: data as? JsonArray ?: JsonArray(emptyList())
        return list.mapNotNull { e ->
            (e as? JsonObject)?.let { k -> k.str("name")?.let { OwnSkill(it, k.str("description").orEmpty(), k.str("category")?.ifEmpty { null }) } }
        }
    }
    fun skillBlock(name: String, body: String?): String {
        val intro = "[The user invoked the \"$name\" skill, so they want you to follow its instructions."
        return if (!body.isNullOrEmpty() && body.length <= SKILL_BODY_MAX) "$intro The full skill content is loaded below.]\n\n$body"
        else "$intro Load it with skill_view (name \"$name\") and follow it.]"
    }
    private val CHOICES = mapOf("once" to ApprovalChoice("once", "Allow once", ChoiceKind.PRIMARY),
        "session" to ApprovalChoice("session", "Allow for this turn", ChoiceKind.DEFAULT),
        "always" to ApprovalChoice("always", "Always allow", ChoiceKind.DEFAULT), "deny" to ApprovalChoice("deny", "Deny", ChoiceKind.DANGER))
    private val MCP_GATE = Regex("MCP tool '([^']+)' on (?:UNTRUSTED )?server '([^']+)'", RegexOption.IGNORE_CASE)
    fun approval(name: String, source: String, data: JsonObject): ApprovalRequest {
        val ids = (data["choices"] as? JsonArray)?.takeIf { it.isNotEmpty() }?.map { jsText(it) } ?: listOf("once", "deny")
        val choices = ids.mapNotNull { CHOICES[it.lowercase()] }.toMutableList()
        if (choices.none { it.id == "deny" }) choices.add(CHOICES.getValue("deny"))
        // The MCP trust gate reuses the command approval: "MCP tool '<t>' on UNTRUSTED server '<s>' wants to run…".
        val command = data.str("command").orEmpty()
        var tool = ApprovalTool("terminal", ToolKind.COMMAND); val fields = mutableListOf<ApprovalField>()
        if (data.str("pattern_key") == "mcp_elicitation") {
            tool = MCP_GATE.find(command)?.destructured?.let { (t, server) -> ApprovalTool("mcp__${server}__$t", ToolKind.MCP, server = server, tool = t) }
                ?: ApprovalTool("mcp", ToolKind.OTHER)
            if (command.isNotEmpty()) fields.add(ApprovalField(label = "Tool", value = command, key = "input"))
        } else if (command.isNotEmpty()) fields.add(ApprovalField(label = "Command", value = command, key = "command")) // whole: it alone stands in between
        val description = data.str("description").orEmpty()
        val detail = if (description.isNotEmpty() && fields.any { it.value == description }) "" else description
        val requestId = data.hermesText("request_id").orEmpty()
        return ApprovalRequest(title = approvalTitle(name, tool, "a tool"), detail = clip(detail, 2000), fields = fields, choices = choices,
            source = source, key = requestId.ifEmpty { null }, tool = tool)
    }
    private val ASKS = mapOf(ToolKind.COMMAND to "run a command", ToolKind.READ_FILE to "read a file", ToolKind.CHANGE_FILES to "change files",
        ToolKind.WEB to "open a web page")
    fun approvalTitle(agent: String, tool: ApprovalTool, fallback: String?): String { // proc.js approvalTitle
        if (tool.kind == ToolKind.MCP && !tool.server.isNullOrEmpty()) {
            return "$agent wants to use ${if (!tool.tool.isNullOrEmpty()) "${tool.server} · ${tool.tool}" else tool.server}"
        }
        if (tool.kind == ToolKind.PERMISSIONS) return "$agent wants more permissions"
        ASKS[tool.kind]?.let { return "$agent wants to $it" }
        return "$agent wants to use ${fallback ?: tool.name.ifEmpty { "a tool" }}"
    }
    fun preview(text: String?, secret: String? = null): String = clipSafe(Unsafe.untag(text), secret, 200)
}
