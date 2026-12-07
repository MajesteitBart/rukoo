package nl.bvdm.rukoo.account

import java.io.File
import java.security.MessageDigest
import java.util.Base64
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import nl.bvdm.rukoo.core.Clock
import nl.bvdm.rukoo.core.RukooJson
import nl.bvdm.rukoo.core.SecretCipher
import nl.bvdm.rukoo.core.jsonObjectOf
import nl.bvdm.rukoo.expectFailure
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.*
import org.junit.*
import org.junit.Assert.*
import org.junit.rules.TemporaryFolder

/** Plain text that says it is a secret, so tests can see that secrets go through the Keystore box. */
object PlainSecrets : SecretCipher {
    override fun encrypt(plain: String) = "plain:" + Base64.getEncoder().encodeToString(plain.toByteArray())
    override fun decrypt(blob: String) = if (blob.startsWith("plain:")) String(Base64.getDecoder().decode(blob.removePrefix("plain:"))) else null
}

fun rule(category: String): JsonObject = jsonObjectOf("category" to category)

/** A Rukoo account server in memory, after desktop's test/fixtures/account-server.js, without email codes. */
private class FakeAccounts(private val kdf: JsonElement = AccountKeys.DEFAULT_KDF.toJson()) : AutoCloseable {
    class Acc(val email: String, var kdf: JsonElement, var salt: String, var auth: String, var wrapped: String, var recovery: String,
        var recoveryWrapped: String, val records: LinkedHashMap<String, Pair<Long, String?>> = LinkedHashMap(), var seq: Long = 0)
    val accounts = LinkedHashMap<String, Acc>()
    private val sessions = LinkedHashMap<String, String>()
    val calls = CopyOnWriteArrayList<Pair<String, String>>()
    private val server = MockWebServer().apply {
        dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest) = synchronized(this@FakeAccounts) { handle(request) }
        }
        start()
    }
    val url get() = "http://127.0.0.1:${server.port}"
    override fun close() = server.shutdown()
    private fun b64(b: ByteArray) = Base64.getUrlEncoder().withoutPadding().encodeToString(b)
    private fun verifier(proof: String) = b64(MessageDigest.getInstance("SHA-256").digest(Base64.getUrlDecoder().decode(proof)))
    private fun res(status: Int, body: JsonElement? = null) = MockResponse().setResponseCode(status).apply { if (body != null) setHeader("content-type", "application/json").setBody(body.toString()) }
    private fun err(status: Int, code: String) = res(status, jsonObjectOf("error" to code))
    private fun JsonObject.s(key: String) = (this[key] as? JsonPrimitive)?.contentOrNull.orEmpty()
    private fun view(a: Acc) = jsonObjectOf("email" to a.email, "createdAt" to 1L, "kdf" to a.kdf,
        "usage" to jsonObjectOf("records" to a.records.values.count { it.second != null }, "bytes" to 0), "devices" to JsonArray(emptyList()))
    private fun started(a: Acc, body: JsonObject, status: Int, wrapped: Boolean = false): MockResponse {
        val token = b64(AccountKeys.randomBytes(32))
        sessions[token] = a.email
        val out = jsonObjectOf("token" to token, "account" to view(a))
        return res(status, if (wrapped) JsonObject(out + ("wrappedKey" to JsonPrimitive(a.wrapped))) else out)
    }
    private fun Acc.password(b: JsonObject, key: String) { kdf = b["kdf"] ?: JsonNull; salt = b.s("salt"); auth = verifier(b.s(key)); wrapped = b.s("wrappedKey") }
    private fun handle(request: RecordedRequest): MockResponse {
        val url = request.requestUrl!!
        val text = request.body.readUtf8()
        val body = runCatching { RukooJson.parseToJsonElement(text) as? JsonObject }.getOrNull() ?: JsonObject(emptyMap())
        val route = "${request.method} ${url.encodedPath}"
        calls += route to text
        val tok = request.getHeader("Authorization").orEmpty().removePrefix("Bearer ")
        val acc = sessions[tok]?.let { accounts[it] }
        val owner = accounts[body.s("email")]
        if (route !in OPEN && acc == null) return err(401, "unauthorized")
        if (route in PROTECTED && acc!!.auth != verifier(body.s("authKey"))) return err(403, "wrong_password")
        return when (route) {
            "GET /v1/info" -> res(200, JsonObject(RukooJson.parseToJsonElement(javaClass.getResource("/account/server-info.json")!!.readText()).jsonObject +
                mapOf("signups" to JsonPrimitive("open"), "features" to JsonArray(emptyList()))))
            "POST /v1/prelogin" -> res(200, jsonObjectOf("kdf" to (owner?.kdf ?: kdf), "salt" to (owner?.salt ?: b64(ByteArray(16) { 7 }))))
            "POST /v1/signup" -> if (owner != null) err(409, "exists") else Acc(body.s("email"), body["kdf"] ?: JsonNull, body.s("salt"),
                verifier(body.s("authKey")), body.s("wrappedKey"), verifier(body.s("recoveryAuth")), body.s("recoveryWrappedKey"))
                .also { accounts[it.email] = it }.let { started(it, body, 201) }
            "POST /v1/login" -> if (owner == null || owner.auth != verifier(body.s("authKey"))) err(401, "unauthorized") else started(owner, body, 200, true)
            "POST /v1/recover/start", "POST /v1/recover/finish" -> when {
                owner == null || owner.recovery != verifier(body.s("recoveryAuth")) -> err(401, "unauthorized")
                route.endsWith("start") -> res(200, jsonObjectOf("recoveryWrappedKey" to owner.recoveryWrapped, "kdf" to owner.kdf))
                else -> {
                    owner.password(body, "authKey")
                    sessions.entries.removeIf { it.value == owner.email }
                    started(owner, body, 200)
                }
            }
            "POST /v1/logout" -> res(204).also { sessions.remove(tok) }
            "GET /v1/account" -> res(200, view(acc!!))
            "POST /v1/password" -> res(204).also {
                acc!!.password(body, "newAuthKey")
                sessions.entries.removeIf { it.value == acc.email && it.key != tok }
            }
            "DELETE /v1/account" -> res(204).also {
                accounts.remove(acc!!.email)
                sessions.entries.removeIf { it.value == acc.email }
            }
            "GET /v1/records" -> {
                val since = url.queryParameter("since")?.toLongOrNull() ?: 0
                val limit = minOf(url.queryParameter("limit")?.toIntOrNull() ?: 1000, 1000)
                val changed = acc!!.records.entries.filter { it.value.first > since }.sortedBy { it.value.first }
                res(200, jsonObjectOf("records" to JsonArray(changed.take(limit).map { (id, r) -> jsonObjectOf("id" to id, "seq" to r.first, "data" to r.second) }),
                    "seq" to acc.seq, "more" to (changed.size > limit)))
            }
            "POST /v1/records" -> res(200, jsonObjectOf("results" to JsonArray((body["records"] as JsonArray).map { it.jsonObject }.map { row ->
                val id = row.s("id")
                val existing = acc!!.records[id]
                val skip = (row["ifAbsent"] as? JsonPrimitive)?.booleanOrNull == true && existing?.second != null
                val saved = if (skip) existing!! else (++acc.seq to (row["data"] as? JsonPrimitive)?.contentOrNull).also { acc.records[id] = it }
                jsonObjectOf("id" to id, "seq" to saved.first, "stored" to !skip)
            }), "seq" to acc!!.seq))
            else -> err(404, "not_found")
        }
    }
    private companion object {
        val PROTECTED = setOf("POST /v1/password", "DELETE /v1/account")
        val OPEN = setOf("GET /v1/info", "POST /v1/prelogin", "POST /v1/signup", "POST /v1/login", "POST /v1/recover/start", "POST /v1/recover/finish")
    }
}

class AccountTest {
    @get:Rule val tmp = TemporaryFolder()
    private val scopes = mutableListOf<CoroutineScope>()
    private val devices = mutableListOf<AccountService>()
    private val servers = mutableListOf<FakeAccounts>()
    private val okhttp = OkHttpClient()
    @After fun tearDown() {
        devices.forEach { it.close() }
        scopes.forEach { it.cancel() }
        servers.forEach { it.close() }
    }
    private fun server(kdf: JsonElement = AccountKeys.DEFAULT_KDF.toJson()) = FakeAccounts(kdf).also { servers += it }
    private fun device(srv: FakeAccounts, name: String = "desk") = AccountService(tmp.newFolder(), PlainSecrets, srv.url, name, OkHttpAccountHttp(okhttp),
        CoroutineScope(SupervisorJob() + Dispatchers.Default).also { scopes += it }, devHosts = true, platform = "linux", clock = Clock.System, pushAfterMs = 60_000).also { devices += it }
    private suspend fun rejects(code: String, block: suspend () -> Unit) = assertEquals(code, expectFailure<AccountError> { block() }.code)
    private fun cat(name: String) = jsonObjectOf("name" to name)
    /** test/fixtures/account-vectors.json at the repository's root, read where it is, not from a copy. */
    @Test fun `the keys match the shared vectors`() {
        val vectors = RukooJson.parseToJsonElement(listOf("../../test/fixtures/account-vectors.json", "../test/fixtures/account-vectors.json")
            .map(::File).first { it.exists() }.readText()).jsonObject
        fun v(name: String) = vectors.getValue(name).jsonPrimitive.content
        fun b64(bytes: ByteArray) = AccountKeys.b64u(bytes)
        val salt = AccountKeys.unb64u(v("salt"), 16)
        val k = vectors.getValue("kdf").jsonObject
        val kdf = Kdf(k.getValue("alg").jsonPrimitive.content, k.getValue("m").jsonPrimitive.int, k.getValue("t").jsonPrimitive.int, k.getValue("p").jsonPrimitive.int)
        assertEquals(v("normalizedEmail"), AccountKeys.normalizeEmail(v("email")))
        assertEquals(v("masterKey"), b64(AccountKeys.masterKey(v("password"), salt, kdf)))
        val keys = AccountKeys.passwordKeys(v("password"), salt, kdf, v("server"))
        assertEquals(listOf(v("authKey"), v("wrapKey"), v("authVerifier")),
            listOf(b64(keys.authKey), b64(keys.wrapKey), b64(MessageDigest.getInstance("SHA-256").digest(keys.authKey))))
        val dataKey = AccountKeys.unwrapDataKey(keys.wrapKey, AccountKeys.unb64u(v("wrappedKey")))
        assertEquals(v("dataKey"), b64(dataKey))
        assertEquals(v("wrappedKey"), b64(AccountKeys.wrapDataKey(keys.wrapKey, dataKey, AccountKeys.unb64u(v("wrapNonce")))))
        val recovery = AccountKeys.unb64u(v("recoveryKeyBytes"))
        assertEquals(v("recoveryKey"), AccountKeys.formatRecoveryKey(recovery))
        assertArrayEquals(recovery, AccountKeys.parseRecoveryKey(v("recoveryKey")))
        val rk = AccountKeys.recoveryKeys(recovery, v("server"))
        assertEquals(v("recoveryAuth") to v("recoveryWrap"), b64(rk.recoveryAuth) to b64(rk.recoveryWrap))
        val records = AccountKeys.recordKeys(dataKey)
        assertEquals(v("recordKey") to v("indexKey"), b64(records.recordKey) to b64(records.indexKey))
        val record = vectors.getValue("record").jsonObject
        val (c, key) = record.getValue("c").jsonPrimitive.content to record.getValue("k").jsonPrimitive.content
        assertEquals(v("recordId"), AccountKeys.recordId(records.indexKey, c, key))
        val expected = Rec(c, key, record.getValue("v"), record.getValue("t").jsonPrimitive.long)
        assertEquals(expected, AccountKeys.openRecord(records, v("recordId"), v("recordData")))
        assertEquals(SealedRecord(v("recordId"), v("recordData")), AccountKeys.sealRecord(records, expected, AccountKeys.unb64u(v("recordNonce"))))
    }
    @Test fun `keys bind to the server, sealed records refuse tampering, and settings are checked`() {
        val salt = AccountKeys.randomBytes(16)
        val (a, b) = listOf("https://one.example", "https://two.example").map { AccountKeys.passwordKeys(PASSWORD, salt, AccountKeys.DEFAULT_KDF, it) }
        assertFalse("proofs are bound to the server", a.authKey.contentEquals(b.authKey))
        assertArrayEquals("the data key opens the same everywhere", a.wrapKey, b.wrapKey)
        val rk = AccountKeys.randomBytes(20)
        assertFalse(AccountKeys.recoveryKeys(rk, "https://one.example").recoveryAuth.contentEquals(AccountKeys.recoveryKeys(rk, "https://two.example").recoveryAuth))
        expectFailure<IllegalArgumentException> { AccountKeys.recoveryKeys(rk, "") }
        val keys = AccountKeys.recordKeys(AccountKeys.randomBytes(32))
        val sealed = AccountKeys.sealRecord(keys, Rec("sender", "a@b.c", jsonObjectOf("category" to "x"), 1))
        assertEquals("a@b.c", AccountKeys.openRecord(keys, sealed.id, sealed.data)?.k)
        val bytes = AccountKeys.unb64u(sealed.data).also { it[it.size - 1] = (it[it.size - 1].toInt() xor 1).toByte() }
        val versioned = AccountKeys.unb64u(sealed.data).also { it[0] = 2 }
        for ((label, id, data) in listOf(Triple("swapped", AccountKeys.sealRecord(keys, Rec("sender", "d@e.f", JsonNull, 1)).id, sealed.data),
            Triple("changed tag", sealed.id, AccountKeys.b64u(bytes)), Triple("not base64", sealed.id, "not base64url!"),
            Triple("version", sealed.id, AccountKeys.b64u(versioned)),
            Triple("other collection", sealed.id, AccountKeys.sealRecord(keys, Rec("override", "a@b.c", JsonNull, 1)).data),
        )) assertNull(label, AccountKeys.openRecord(keys, id, data))
        val deleted = AccountKeys.openRecord(keys, sealed.id, AccountKeys.sealRecord(keys, Rec("sender", "a@b.c", jsonObjectOf("category" to "x"), 5, d = true)).data)!!
        assertEquals(true to JsonNull, deleted.d to deleted.v)
        assertEquals("{\"c\":\"sender\",\"k\":\"a@b.c\",\"v\":null,\"t\":5,\"d\":true}", AccountKeys.recordJson(Rec("sender", "a@b.c", JsonNull, 5, d = true)))
        val text = AccountKeys.formatRecoveryKey(rk)
        assertTrue(text, Regex("^([0-9A-HJKMNP-TV-Z]{4}-){7}[0-9A-HJKMNP-TV-Z]{4}$").matches(text))
        assertArrayEquals(rk, AccountKeys.parseRecoveryKey(" ${text.lowercase().replace('-', ' ')} "))
        for (bad in listOf("too short", "${text}U", "U" + text.replace("-", "").drop(1))) assertNull(bad, AccountKeys.parseRecoveryKey(bad))
        fun kdf(json: String) = RukooJson.parseToJsonElement(json)
        for (weak in listOf("""{"alg":"argon2id","m":1024,"t":3,"p":1}""", """{"alg":"argon2id","m":65536,"t":1,"p":1}""", """{"alg":"scrypt","m":65536,"t":3,"p":1}""",
            """{"alg":"argon2id","m":65536,"t":3,"p":9}""", """{"alg":"argon2id","m":"65536","t":3,"p":1}""",
        )) expectFailure<IllegalArgumentException> { AccountKeys.checkKdf(kdf(weak)) }
        for (ok in listOf("""{"alg":"argon2id","m":65536,"t":3,"p":1,"extra":true}""", """{"alg":"argon2id","m":65536.0,"t":3,"p":1}"""))
            assertEquals(AccountKeys.DEFAULT_KDF, AccountKeys.checkKdf(kdf(ok)))
        val s = AccountServers
        for ((input, dev, out) in listOf(Triple("https://example.com/rukoo/", false, "https://example.com/rukoo"), Triple(" https://Example.com:8443 ", false, "https://example.com:8443"),
            Triple("http://10.0.2.2:8790/", true, "http://10.0.2.2:8790"), Triple("http://127.0.0.1:8787", false, null), Triple("http://sync.example.com", true, null),
            Triple("https://user:pw@example.com", false, null), Triple("https://example.com/?a=1", false, null))) assertEquals("$input $dev", out, s.serverUrl(input, dev))
        val (money, updates) = rule("money") to rule("updates")
        assertTrue(AccountService.newer(2, false, money, 1, false, updates))
        assertTrue("a tie goes to the larger JSON", AccountService.newer(5, false, updates, 5, false, money))
        assertFalse(AccountService.newer(5, false, money, 5, false, updates))
        assertTrue("a deletion beats a value", AccountService.newer(5, true, JsonNull, 5, false, updates))
    }
    @Test fun `two devices share sealed records, conflicts settle, and a recovery key brings the account back`() = runBlocking<Unit> {
        val srv = server()
        val phone = device(srv, "phone")
        phone.put("category", "needs-you", cat("Needs you"))
        val recoveryKey = phone.signUp(" Bart@Example.com ", PASSWORD).recoveryKey
        assertNotNull(AccountKeys.parseRecoveryKey(recoveryKey))
        assertEquals("bart@example.com", phone.status().email)
        phone.sync()
        val sent = srv.calls.joinToString("\n") { it.second }
        assertFalse("the password never leaves the device", sent.contains(PASSWORD))
        assertFalse("records go up sealed", sent.contains("Needs you") || sent.contains("needs-you"))
        val tablet = device(srv, "tablet")
        tablet.put("sender", "shop@example.com", rule("promotions"))
        tablet.signIn("BART@example.com", PASSWORD)
        tablet.sync()
        assertEquals(cat("Needs you"), tablet.get("category", "needs-you"))
        phone.sync()
        assertEquals(rule("promotions"), phone.get("sender", "shop@example.com"))
        val key = "bart@example.com\n<m1@example.com>"
        phone.put("classification", key, rule("money"), ifAbsent = true)
        tablet.put("classification", key, rule("updates"), ifAbsent = true)
        phone.sync()
        tablet.sync()
        assertEquals("the first classification stays", rule("money"), tablet.get("classification", key))
        phone.remove("category", "needs-you")
        for (i in 0 until 1200) phone.put("classification", "bart@example.com\n<bulk-$i@example.com>", rule("updates"), ifAbsent = true)
        phone.sync()
        tablet.sync()
        assertNull("a deletion travels", tablet.get("category", "needs-you"))
        assertEquals("many records, in pages both ways", 1201, tablet.list("classification").size)
        assertEquals("a sender rule, 1201 classifications and the sealed deletion", 1203L, phone.details().usage?.records)
        rejects("wrong_password") { phone.changePassword("not the password!", "another long password") }
        assertTrue("a typo is not an ended session", phone.status().signedIn)
        phone.changePassword(PASSWORD, "another long password")
        rejects("signed_out") { tablet.sync() }
        val other = device(srv, "other")
        other.recover("bart@example.com", recoveryKey, "a recovered password")
        other.sync()
        assertEquals(rule("promotions"), other.get("sender", "shop@example.com"))
        rejects("signed_out") { phone.sync() }
        other.deleteAccount("a recovered password")
        rejects("unauthorized") { device(srv, "again").signIn("bart@example.com", "a recovered password") }
    }
    @Test fun `what the server can't prove is refused, and a refused session ends once`() = runBlocking<Unit> {
        val weak = server(kdf = jsonObjectOf("alg" to "argon2id", "m" to 1024, "t" to 1, "p" to 1))
        rejects("weak_kdf") { device(weak).signIn("f@example.com", PASSWORD) }
        assertFalse("no key for the password went out", weak.calls.any { it.first == "POST /v1/login" })
        val srv = server()
        val helper = device(srv, "helper")
        helper.signUp("order@example.com", PASSWORD)
        helper.put("sender", "a@example.com", rule("money"))
        helper.put("sender", "b@example.com", rule("money"))
        helper.sync()
        val laptop = device(srv, "laptop")
        laptop.signIn("order@example.com", PASSWORD)
        laptop.sync()
        val first = laptop.borrowSession()!!
        assertTrue(laptop.sessionRefused(first))
        assertEquals(false to "signed_out", laptop.status().signedIn to laptop.status().error)
        assertFalse("a second 401 for the same session changes nothing", laptop.sessionRefused(first))
        laptop.signIn("order@example.com", PASSWORD)
        assertFalse("a late 401 for the session before leaves the new one alone", laptop.sessionRefused(first))
        assertTrue(laptop.status().signedIn)
    }
    private companion object { const val PASSWORD = "a long enough password" }
}
