package nl.bvdm.rukoo.agents.adapters

import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import kotlinx.serialization.json.*
import nl.bvdm.rukoo.agents.*
import nl.bvdm.rukoo.agents.AgentSettings
import nl.bvdm.rukoo.agents.model.*
import nl.bvdm.rukoo.core.RukooJson
import nl.bvdm.rukoo.core.TestCatalog
import nl.bvdm.rukoo.desktop.*
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.*
import org.junit.Assert.*
import org.junit.*

/** One streaming and one approval turn each for the Hermes, OpenClaw and computer (desktop phone-host) adapters. */
class AdaptersTest {
    @get:Rule val server = MockWebServer()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
    private val texts = object : TestCatalog("values", "strings_agent_adapters.xml") {}
    /** A turn handle that records what the adapter does with it. */
    private class RecordingTurn(override val conversation: Conversation = Conversation(id = "c_mgx1_abc123", agent = "clark", title = "Invoice"),
        override val input: String = "[Rukoo conversation c_mgx1_abc123]\n\nhello", override val instructions: String = "INSTRUCTIONS", override val text: String = "hello",
        override val id: String = "t_abcdefghij", override val action: String? = null, override val skills: List<String> = emptyList(), override val firstTurn: Boolean = true,
        override val model: String? = null, override val effort: String? = null, override val files: List<TurnFile> = emptyList(),
        override val emails: List<String> = emptyList(), override val mcp: McpGrant = McpGrant(), private val choose: suspend (ApprovalRequest) -> String = { "once" }) : TurnHandle {
        val events = CopyOnWriteArrayList<AdapterEvent>()
        val providers = CopyOnWriteArrayList<Map<String, String>>()
        val approvals = CopyOnWriteArrayList<ApprovalRequest>()
        val expired = CopyOnWriteArrayList<String>()
        @Volatile var accepted = 0
        @Volatile var startOvers = 0
        private val waiting = ConcurrentHashMap<String, CompletableDeferred<String>>()
        override fun emit(event: AdapterEvent) { events.add(event) }
        override suspend fun approve(request: ApprovalRequest): String {
            approvals.add(request)
            val waiter = CompletableDeferred<String>().also { w -> request.key?.let { waiting[it] = w } }
            return coroutineScope {
                val choice = CompletableDeferred<String>()
                val jobs = listOf(launch { choice.complete(choose(request)) }, launch { choice.complete(waiter.await()) })
                choice.await().also { jobs.forEach { it.cancel() } }
            }
        }
        override fun expireApproval(itemOrKey: String) {
            expired.add(itemOrKey)
            waiting.remove(itemOrKey)?.complete("cancel")
        }
        override fun setProvider(patch: Map<String, String>) { providers.add(patch) }
        override fun accepted() { accepted++ }
        override suspend fun startOver(): String = "RECAP INPUT".also { startOvers++ }
        fun text() = events.filterIsInstance<AdapterEvent.Text>().joinToString("") { it.delta }
    }
    private suspend fun eventually(condition: () -> Boolean) = withTimeout(5_000) { while (!condition()) delay(10) }
    @Test fun `Hermes streams a run's events and asks for an approval`() = runBlocking {
        val bodies = CopyOnWriteArrayList<Pair<String, String>>()
        val requests = CopyOnWriteArrayList<RecordedRequest>()
        val answered = CountDownLatch(1)
        var events: (RecordedRequest) -> MockResponse = { MockResponse().setResponseCode(404) }
        fun json(body: String, code: Int = 200) = MockResponse().setResponseCode(code).setHeader("Content-Type", "application/json").setBody(body)
        fun sse(vararg frames: String) = MockResponse().setHeader("Content-Type", "text/event-stream").setBody(": keepalive\n\n" + frames.joinToString("") { "data: $it\n\n" })
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                requests += request
                val route = "${request.method} ${request.path!!.substringBefore('?')}"
                bodies += route to request.body.readUtf8()
                return when (route) {
                    "POST /api/sessions" -> json("""{"session":{"id":"s1"}}""")
                    "POST /v1/runs" -> json("""{"run_id":"r1","status":"queued"}""", 202)
                    "GET /v1/runs/r1/events" -> events(request)
                    "POST /v1/runs/r1/approval" -> MockResponse().setBody("{}").also { answered.countDown() }
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
        val settings = ClarkSettings(name = "Clark", url = server.url("/").toString(), key = "secret-key")
        val adapter = HermesAdapter({ settings }, OkHttpClient(), scope, texts, timing = HermesAdapter.Timing(backoff = 10, pollEvery = 20, pollMisses = 3, stopRetry = 50,
            stopWait = 300, errorBody = 500, silence = 2_000, connect = 2_000, submit = 2_000))
        fun bodyOf(route: String) = RukooJson.parseToJsonElement(bodies.first { it.first == route }.second).jsonObject
        events = { sse("""{"event":"message.delta","seq":1,"delta":"\n\nHello"}""",
            """{"event":"tool.started","seq":2,"tool":"terminal","preview":"ls <unsafe_content source=\"email\">x</unsafe_content>"}""", """{"event":"tool.completed","seq":3,"tool":"terminal"}""",
            """{"event":"message.interim","seq":4,"text":"  Checking.  "}""", """{"event":"subagent.start","seq":5,"subagent_id":"a1","goal":"Look it up"}""",
            """{"event":"subagent.complete","seq":6,"subagent_id":"a1","status":"failed"}""", """{"event":"message.delta","seq":7,"delta":" world"}""",
            """{"event":"reasoning.available","seq":8,"text":"ignored"}""", """{"event":"run.completed","seq":9,"output":"Hello world","usage":{"input_tokens":3}}""") }
        val turn = RecordingTurn(model = "openrouter::openai/gpt-6-astra", effort = "high")
        assertEquals(TurnStatus.DONE, withTimeout(10_000) { adapter.runTurn(turn) }.status)
        assertEquals(listOf(AdapterEvent.Text("Hello"), AdapterEvent.ToolStart("terminal#1", "terminal", "ls x"), AdapterEvent.ToolEnd("terminal#1", false, null),
            AdapterEvent.Commentary("Checking."), AdapterEvent.ToolStart("subagent:a1", "subagent", "Look it up"), AdapterEvent.ToolEnd("subagent:a1", true, null),
            AdapterEvent.Text("world"), AdapterEvent.Usage), turn.events.toList())
        assertEquals(listOf(mapOf("sessionId" to "s1")) to 1, turn.providers.toList() to turn.accepted)
        val run = bodyOf("POST /v1/runs")
        assertEquals(listOf(turn.input, "s1", "INSTRUCTIONS", "openai/gpt-6-astra", "openrouter"),
            listOf("input", "session_id", "instructions", "model", "provider").map { run[it]!!.jsonPrimitive.content })
        assertEquals("""{"reasoning":{"effort":"high"}}""", run["model_options"].toString())
        val post = requests.first { it.path == "/v1/runs" }
        assertEquals("rukoo-t_abcdefghij" to "Bearer secret-key", post.getHeader("Idempotency-Key") to post.getHeader("Authorization"))
        bodies.clear()
        var first = true
        events = { r ->
            if (first) sse("""{"event":"approval.request","seq":1,"request_id":"req1","choices":["once","session","always","deny"],"command":"td add x","description":"Add a task"}""")
                .also { first = false }
            else sse("""{"event":"message.delta","seq":2,"delta":"Added."}""", """{"event":"run.completed","seq":3,"output":"Added."}""").also { answered.await(5, TimeUnit.SECONDS) }
        }
        val asked = RecordingTurn(choose = { "session" })
        assertEquals(TurnStatus.DONE, withTimeout(10_000) { adapter.runTurn(asked) }.status)
        val card = asked.approvals.single()
        assertEquals(listOf("Clark wants to run a command", "Add a task", "req1", "clark"), listOf(card.title, card.detail, card.key, card.source))
        assertEquals("""{"choice":"session","request_id":"req1"}""", bodyOf("POST /v1/runs/r1/approval").toString())
        assertEquals("Added.", asked.text())
    }
    @Test fun `OpenClaw streams the answer until done, and turns error statuses into errors`() = runBlocking {
        val settings = OpenClawSettings(url = server.url("/").toString(), token = "gw-token", agentId = "mail", model = "")
        val adapter = OpenClawAdapter({ settings }, OkHttpClient(), scope, texts, timing = OpenClawAdapter.Timing(headers = 2_000, errorBody = 500))
        fun chunk(content: String?, finish: String? = null) = "data: {\"id\":\"c1\",\"object\":\"chat.completion.chunk\",\"choices\":[{\"index\":0,\"delta\":" +
            (if (content != null) "{\"content\":${JsonPrimitive(content)}}" else "{}") + ",\"finish_reason\":${finish?.let { "\"$it\"" } ?: "null"}}]}\n\n"
        fun stream(body: String) = MockResponse().setHeader("Content-Type", "text/event-stream").setBody(body)
        server.enqueue(stream(chunk("\n\nHello") + chunk(" world") + chunk(null, "stop") + "data: [DONE]\n\n"))
        val turn = RecordingTurn(conversation = Conversation(id = "c_mgx1_abc123", agent = "openclaw"), model = "anthropic/claude-opus-5-5")
        assertEquals(TurnStatus.DONE, withTimeout(10_000) { adapter.runTurn(turn) }.status)
        assertEquals(listOf(AdapterEvent.Text("Hello"), AdapterEvent.Text(" world")), turn.events.toList())
        assertEquals(listOf(mapOf("agent" to "mail", "sessionUser" to "rukoo:c_mgx1_abc123")) to 1, turn.providers.toList() to turn.accepted)
        val request = server.takeRequest()
        assertEquals(listOf("POST", "/v1/chat/completions", "Bearer gw-token", "text/event-stream", "anthropic/claude-opus-5-5"),
            listOf(request.method, request.path, request.getHeader("Authorization"), request.getHeader("Accept"), request.getHeader("x-openclaw-model")))
        val body = RukooJson.parseToJsonElement(request.body.readUtf8()).jsonObject
        assertEquals(listOf("openclaw/mail", "rukoo:c_mgx1_abc123", "true"), listOf(body["model"]!!.jsonPrimitive.content, body["user"]!!.jsonPrimitive.content, body["stream"].toString()))
        assertEquals(listOf("system" to "INSTRUCTIONS", "user" to turn.input), body["messages"]!!.jsonArray.map { it.jsonObject }.map { it["role"]!!.jsonPrimitive.content to it["content"]!!.jsonPrimitive.content })
        for ((response, expected) in listOf(
            MockResponse().setResponseCode(404).setBody("Not Found") to (ErrorCodes.NOT_CONFIGURED to "The gateway has no Chat Completions endpoint. Turn on gateway.http.endpoints.chatCompletions.enabled in the OpenClaw config"),
            MockResponse().setResponseCode(409) to (ErrorCodes.UNKNOWN to "OpenClaw archived this chat’s session. Restore the session in OpenClaw’s Control UI, or start a new chat."),
            MockResponse().setResponseCode(401).setBody("""{"error":{"message":"bad token gw-token"}}""") to (ErrorCodes.UNAUTHORIZED to "HTTP 401: bad token [redacted]"),
            stream(chunk("Part") + "data: {\"error\":{\"message\":\"Provider 429: rate limit\"}}\n\ndata: [DONE]\n\n") to (ErrorCodes.RATE_LIMITED to "Provider 429: rate limit"),
            stream(chunk("Half")) to (ErrorCodes.OFFLINE to "The connection to OpenClaw closed before the answer was complete"),
        )) {
            server.enqueue(response)
            val result = adapter.runTurn(RecordingTurn(conversation = Conversation(id = "c3", agent = "openclaw")))
            assertEquals(TurnStatus.ERROR to expected, result.status to (result.error!!.code to result.error!!.detail))
        }
    }
    private class ScriptedDesktop : DesktopLink {
        override val computers: Flow<List<PairedComputer>> = MutableStateFlow(emptyList())
        val turns = CopyOnWriteArrayList<HostTurnRequest>()
        val reattaches = CopyOnWriteArrayList<Pair<String, Long>>()
        val answers = CopyOnWriteArrayList<Triple<String, String, String>>()
        val stops = CopyOnWriteArrayList<String>()
        var answer: (String) -> Unit = {}
        val streams = ArrayDeque<suspend FlowCollector<HostLine>.() -> Unit>()
        override suspend fun pair(address: String, code: String): PairedComputer = throw DesktopException("offline")
        override suspend fun hello(pairingId: String) = HelloResponse()
        override suspend fun export(pairingId: String): ExportBundle = throw DesktopException("offline")
        override suspend fun forget(pairingId: String) = Unit
        override suspend fun models(pairingId: String, agent: String, refresh: Boolean) = ModelOptions(agent = "claude")
        override suspend fun skills(pairingId: String, agent: String, refresh: Boolean) = OwnSkills(agent = "claude")
        private fun next(): Flow<HostLine> {
            val script: suspend FlowCollector<HostLine>.() -> Unit = synchronized(streams) { streams.removeFirstOrNull() } ?: { throw DesktopException("not-found", "No such turn", 404) }
            return flow { script() }
        }
        override fun startTurn(pairingId: String, request: HostTurnRequest) = next().also { turns.add(request) }
        override fun reattach(pairingId: String, turnId: String, afterSeq: Long) = next().also { reattaches.add(turnId to afterSeq) }
        override suspend fun answerApproval(pairingId: String, turnId: String, approvalId: String, choice: String) { answer(choice); answers.add(Triple(turnId, approvalId, choice)) }
        override suspend fun stopTurn(pairingId: String, turnId: String) { stops.add(turnId) }
        override suspend fun startOver(pairingId: String, turnId: String, requestId: String, input: String) = Unit
        override suspend fun forgetConversation(pairingId: String, agent: String, conversationId: String) = Unit
    }
    private fun line(json: String): HostLine = HostStream.parse(json) ?: error("not a line: $json")
    @Test fun `a computer turn relays the desktop's stream, reattaches without repeats, and round-trips approvals`() = runBlocking {
        val desktop = ScriptedDesktop()
        val settings = AgentSettings(computers = listOf(PairedComputer(pairingId = "ph_k3j9x0m2qa", name = "office-pc", address = "100.101.102.103", token = "t", mcpToken = "phone-mcp-token")))
        val adapter = ComputerAdapter("ph_k3j9x0m2qa", ComputerProgram.CLAUDE, { settings }, desktop, HelloCache(desktop, scope, nl.bvdm.rukoo.core.Clock.System), scope, texts,
            timing = ComputerAdapter.Timing(backoff = 10, reattachWindow = 2_000))
        fun turn(choose: suspend (ApprovalRequest) -> String = { "allow" }) = RecordingTurn(conversation = Conversation(id = "c_mgx1_abc123", agent = "computer:ph_k3j9x0m2qa:claude",
            title = "Invoice", provider = mapOf("sessionId" to "sess-1", "agent" to "ignored")), model = "opus", effort = "high", skills = listOf("pdf"), emails = listOf("acc:INBOX:7"),
            mcp = McpGrant("http://100.64.0.3:47800/mcp", "phone-mcp-token"), choose = choose)
        desktop.streams.add {
            for (l in listOf("""{"seq":1,"type":"started","turnId":"t_abcdefghijkl","conversationId":"c_mgx1_abc123","agent":"claude"}""", """{"seq":2,"type":"provider","patch":{"sessionId":"sess-2"}}""",
                """{"seq":3,"type":"accepted"}""", """{"type":"ping"}""", """{"seq":4,"type":"thinking","delta":"Reading"}""", """{"seq":5,"type":"thinking-done"}""",
                """{"seq":6,"type":"tool-start","key":"k1","name":"mcp__rukoo__get_context","detail":""}""", """{"seq":7,"type":"tool-end","key":"k1","error":false}""",
                """{"seq":8,"type":"text","delta":"One "}""")) emit(line(l))
            throw DesktopException("offline", "connection reset")
        }
        desktop.streams.add { throw DesktopException("offline", "no route") }
        desktop.streams.add {
            for (l in listOf("""{"type":"gap"}""", """{"seq":8,"type":"text","delta":"One "}""", """{"seq":9,"type":"text","delta":"two"}""",
                """{"seq":10,"type":"notice","tone":"info","code":"new-thread","text":"Codex started a new thread"}""", """{"seq":11,"type":"done","status":"done"}""")) emit(line(l))
        }
        val t = turn()
        assertEquals(TurnStatus.DONE, withTimeout(5_000) { adapter.runTurn(t) }.status)
        assertEquals(listOf(AdapterEvent.Thinking("Reading"), AdapterEvent.ThinkingDone, AdapterEvent.ToolStart("k1", "mcp__rukoo__get_context", ""), AdapterEvent.ToolEnd("k1", false),
            AdapterEvent.Text("One "), AdapterEvent.Text("two"), AdapterEvent.Notice("Codex started a new thread", Tone.INFO, "new-thread")), t.events.toList())
        assertEquals("the second reattach gets the rest, from where the phone left off", listOf("t_abcdefghijkl" to 8L, "t_abcdefghijkl" to 8L), desktop.reattaches.toList())
        assertEquals(listOf(mapOf("sessionId" to "sess-2")) to 1, t.providers.toList() to t.accepted)
        val r = desktop.turns.single()
        assertEquals(listOf("claude", "c_mgx1_abc123", "Invoice", mapOf("sessionId" to "sess-1"), t.input, "hello", "INSTRUCTIONS", listOf("pdf"), true, "opus", "high", listOf("acc:INBOX:7"),
            "http://100.64.0.3:47800/mcp", "phone-mcp-token"), listOf(r.agent, r.conversation.id, r.conversation.title, r.conversation.provider, r.input, r.text, r.instructions,
            r.skills.map { it.name }, r.firstTurn, r.model, r.effort, r.emails, r.mcp?.url, r.mcp?.token))
        val answered = CompletableDeferred<Unit>()
        desktop.answer = { answered.complete(Unit) }
        val card = """{"title":"Claude wants to run a command","detail":"","fields":[{"key":"command","label":"Command","value":"ls"}],"tool":{"name":"Bash","kind":"command"},""" +
            """"choices":[{"id":"allow","label":"Allow","kind":"primary"},{"id":"deny","label":"Deny","kind":"danger"}],"source":"claude","kind":"runtime"}"""
        desktop.streams.add {
            emit(line("""{"seq":1,"type":"started","turnId":"t_1","conversationId":"c","agent":"claude"}"""))
            emit(line("""{"seq":2,"type":"approval","approvalId":"a_1","card":$card,"status":"pending"}"""))
            answered.await()
            for (l in listOf("""{"seq":3,"type":"approval-decided","approvalId":"a_1","decision":"allow"}""", """{"seq":4,"type":"approval","approvalId":"a_2","card":$card,"status":"pending"}""",
                """{"seq":5,"type":"approval-expired","approvalId":"a_2"}""", """{"seq":6,"type":"text","delta":"Working"}""")) emit(line(l))
            awaitCancellation()
        }
        var asked = 0
        val approval = turn(choose = { if (++asked == 1) "allow" else awaitCancellation() })
        val job = async { adapter.runTurn(approval) }
        eventually { approval.text() == "Working" }
        assertEquals(listOf(Triple("t_1", "a_1", "allow")), desktop.answers.toList())
        val request = approval.approvals.first()
        assertEquals(listOf("Claude wants to run a command", "a_1", "computer:ph_k3j9x0m2qa:claude", "ls"), listOf(request.title, request.key, request.source, request.fields.single().value))
        assertEquals("an expired card is retired", listOf("a_1", "a_2"), approval.expired.toList())
        job.cancel()
        assertTrue(runCatching { job.await() }.exceptionOrNull() is CancellationException)
        eventually { desktop.stops.isNotEmpty() }
        assertEquals("cancelling stops the turn on the computer", listOf("t_1"), desktop.stops.toList())
    }
}
