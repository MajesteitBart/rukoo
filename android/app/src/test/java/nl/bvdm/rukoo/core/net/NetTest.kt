package nl.bvdm.rukoo.core.net

import java.io.FilterOutputStream
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.util.Base64
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.*
import kotlin.concurrent.thread
import kotlinx.coroutines.*
import nl.bvdm.rukoo.categories.*
import nl.bvdm.rukoo.core.Clock
import nl.bvdm.rukoo.core.UriComponent
import nl.bvdm.rukoo.expectFailure
import nl.bvdm.rukoo.mail.MailException
import nl.bvdm.rukoo.mail.MailKit
import nl.bvdm.rukoo.mail.google.*
import nl.bvdm.rukoo.mail.model.*
import nl.bvdm.rukoo.mail.model.Address
import nl.bvdm.rukoo.mail.net.PublicAddress
import nl.bvdm.rukoo.mail.net.PublicDns
import nl.bvdm.rukoo.mail.net.SafeHttp
import okhttp3.Dns
import okhttp3.OkHttpClient
import okhttp3.mockwebserver.*
import org.junit.Assert.*
import org.junit.*
import org.junit.rules.TemporaryFolder

/** The app's HTTP clients: limits that count every byte (#252), unsubscribe requests, and Google sign-in. */
class NetTest {
    @get:Rule val tmp = TemporaryFolder()
    /** An HTTP/1.1 server on a plain socket that answers each request with a chunk extension MockWebServer can't send. */
    private class Raw(private val body: ByteArray, private val extension: Long) : AutoCloseable {
        private val server = ServerSocket(0, 50, InetAddress.getLoopbackAddress())
        val url = "http://127.0.0.1:${server.localPort}"
        val written = AtomicLong()
        val cutOff = AtomicInteger()
        private val served = LinkedBlockingQueue<Unit>()
        init {
            thread(isDaemon = true) {
                while (true) {
                    val client = try { server.accept() } catch (e: IOException) { break }
                    thread(isDaemon = true) { try { client.use { answer(it) } } finally { served.put(Unit) } }
                }
            }
        }
        private fun answer(socket: java.net.Socket) {
            val input = socket.getInputStream().bufferedReader(Charsets.ISO_8859_1)
            val head = generateSequence { input.readLine()?.takeIf { it.isNotEmpty() } }.toList()
            repeat(head.firstOrNull { it.startsWith("Content-Length", true) }?.substringAfter(':')?.trim()?.toInt() ?: 0) { input.read() }
            val out = object : FilterOutputStream(socket.getOutputStream().buffered(64 * 1024)) {
                override fun write(b: ByteArray, off: Int, len: Int) = out.write(b, off, len).also { written.addAndGet(len.toLong()) }
            }
            try {
                out.write("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n${body.size.toString(16)}".toByteArray())
                val piece = ByteArray(64 * 1024) { 'x'.code.toByte() }.also { if (extension > 0) it[0] = ';'.code.toByte() }
                var left = extension
                while (left > 0) minOf(left, piece.size.toLong()).toInt().let { n -> out.write(piece, 0, n); left -= n; piece[0] = 'x'.code.toByte() }
                out.write("\r\n".toByteArray() + body + "\r\n0\r\n\r\n".toByteArray())
                out.flush()
            } catch (e: IOException) {
                cutOff.incrementAndGet()
            }
        }
        fun awaitServed() = served.poll(30, TimeUnit.SECONDS) != null
        override fun close() = server.close()
    }
    private class Client(val name: String, val body: String, val call: suspend (String) -> String?)
    private val safe = SafeHttp(OkHttpClient(), scheme = "http", dns = Dns.SYSTEM, checkLiterals = false)
    private fun google(url: String) = GoogleAuth(GoogleClientStore(java.io.File(tmp.newFolder(), "client.json"), MailKit.Cipher).apply { set(GoogleClient("cid", "secret")) },
        OkHttpClient(), MailKit.Strings, Clock { 1_000 }, tokenEndpoint = "$url/token")
    private val categories = listOf(Category("updates", "updates", "Updates", "Notifications", customName = false, customDescription = false, color = "blue", order = 0),
        Category("people", "people", "People", "Mail from people", customName = false, customDescription = false, color = "green", order = 1))
    private val message = MessageSummary(id = "acc1:INBOX:1", accountId = "acc1", folder = "INBOX", uid = 1, from = Address("App", "app@example.com"), subject = "Your code")
    private fun answer(pad: Int = 0) = """{"model":"jev-1.13.0","answers":{"category":{"choice":"updates","confidence":0.9}}${if (pad > 0) ",\"pad\":\"${"x".repeat(pad)}\"" else ""}}"""
    private suspend fun Jev.ask() = classify("KEY", message, categories, toMe = true)
    @Test fun `an answer behind a long chunk extension is dropped where the connection passes the limit`() = runBlocking {
        val clients = listOf(Client("remote", "ok") { url -> safe.request("$url/u")?.body?.toString(Charsets.UTF_8) },
            Client("token", """{"access_token":"at","expires_in":60}""") { url ->
                runCatching { google(url).refresh("rt").accessToken }.getOrElse { assertEquals("network", (it as MailException).code); null }
            },
            Client("jev", answer()) { url -> runCatching { Jev(OkHttpClient(), "$url/v1/systemone").ask().category }.getOrElse { assertEquals("server", (it as JevError).code); null } })
        val extension = 8L * 1024 * 1024
        for (c in clients) {
            Raw(c.body.toByteArray(), extension).use { srv -> assertNull(c.name, c.call(srv.url))
                assertTrue(srv.awaitServed())
                assertEquals("${c.name}: the server couldn't send its whole answer", 1, srv.cutOff.get())
                assertTrue("${c.name} wrote less than the answer (${srv.written.get()})", srv.written.get() < extension)
            }
            Raw(c.body.toByteArray(), 10_000).use { srv -> assertNotNull("a short one is read by ${c.name}", c.call(srv.url)) }
        }
    }
    @Test fun `answers come uncompressed and within their limit, and each call on a kept connection counts from zero`() = runBlocking {
        MockWebServer().use { server -> server.enqueue(MockResponse().setBody("plain"))
            server.enqueue(MockResponse().setHeader("Content-Encoding", "gzip").setBody("not really gzip"))
            server.enqueue(MockResponse().setBody("""{"access_token":"at","pad":"${"x".repeat(GoogleAuth.MAX_ANSWER.toInt())}"}"""))
            server.enqueue(MockResponse().setHeader("Content-Encoding", "gzip").setBody("""{"access_token":"at"}"""))
            server.enqueue(MockResponse().setBody("""{"access_token":"at","expires_in":60}"""))
            server.start()
            assertEquals("plain", safe.request(server.url("/a").toString())!!.body!!.toString(Charsets.UTF_8))
            assertEquals("identity", server.takeRequest().getHeader("Accept-Encoding"))
            assertNull(safe.request(server.url("/b").toString()))
            val auth = google(server.url("").toString().trimEnd('/'))
            repeat(2) { assertEquals("network", expectFailure<MailException> { auth.refresh("rt") }.code) }
            assertEquals("at", auth.refresh("rt").accessToken)
        }
        val client = ConnectionMeter(64 * 1024).client(OkHttpClient()).build()
        MockWebServer().use { server -> repeat(4) { server.enqueue(MockResponse().setBody("x".repeat(40 * 1024))) }
            server.enqueue(MockResponse().setBody("x".repeat(80 * 1024)))
            server.start()
            fun get(path: String) = client.newCall(okhttp3.Request.Builder().url(server.url(path)).build()).execute().use { it.body!!.string() }
            repeat(4) { assertEquals(40 * 1024, get("/$it").length) }
            assertNotNull("an answer over the limit fails", runCatching { get("/big") }.exceptionOrNull() as? TooMuchRead)
        }
    }
    @Test fun `unsubscribe requests refuse private addresses, post the one-click form and never follow redirects`() = runBlocking {
        for (ip in listOf("8.8.8.8", "142.250.180.14", "2a00:1450:4001:80b::200e", "::ffff:8.8.8.8")) assertTrue(ip, PublicAddress.isPublic(ip))
        for (ip in listOf("10.0.0.1", "127.0.0.1", "100.91.52.84", "169.254.1.1", "172.16.5.4", "192.168.1.1", "192.0.0.8", "198.18.0.1", "0.0.0.0", "224.0.0.1", "::1", "::",
            "fe80::1", "fd00::1", "fc00::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:10.1.2.3", "64:ff9b::1.2.3.4", "::127.0.0.1", "not-an-ip", "1.2.3", "01.2.3.4",
        )) assertFalse(ip, PublicAddress.isPublic(ip))
        val https = SafeHttp(OkHttpClient())
        for (url in listOf("http://example.com/u", "https://127.0.0.1/u", "https://[::1]/u", "ftp://example.com/u")) assertNull(url, https.request(url))
        val intranet = object : Dns { override fun lookup(hostname: String) = listOf(InetAddress.getByName("10.0.0.5")) }
        assertNull(SafeHttp(OkHttpClient(), dns = PublicDns(intranet)).request("https://intranet.example/u"))
        MockWebServer().use { server -> server.enqueue(MockResponse().setResponseCode(200))
            server.enqueue(MockResponse().setResponseCode(302).setHeader("Location", "/elsewhere"))
            server.start()
            assertTrue(safe.oneClickUnsubscribe(server.url("/u").toString()))
            val req = server.takeRequest()
            assertEquals("POST" to "List-Unsubscribe=One-Click", req.method to req.body.readUtf8())
            assertTrue(req.getHeader("Content-Type")!!.startsWith("application/x-www-form-urlencoded"))
            assertFalse("only 2xx counts, without following", safe.oneClickUnsubscribe(server.url("/u").toString()))
        }
    }
    @Test fun `PKCE, the consent URL, XOAUTH2 and the code exchange follow the standards`() = runBlocking {
        assertEquals("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM", GoogleOAuth.challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"))
        val pkce = GoogleOAuth.Pkce.create()
        val url = GoogleOAuth.authUrl(GoogleClient("cid.apps.googleusercontent.com", "s"), "http://127.0.0.1:5555/", pkce, "me@gmail.com")
        val params = url.substringAfter('?').split('&').associate { p -> p.substringBefore('=') to UriComponent.decode(p.substringAfter('=').replace("+", " "))!! }
        assertTrue(url.startsWith("https://accounts.google.com/o/oauth2/v2/auth?client_id="))
        for ((key, value) in mapOf("redirect_uri" to "http://127.0.0.1:5555/", "response_type" to "code", "scope" to GoogleOAuth.SCOPES.joinToString(" "),
            "access_type" to "offline", "prompt" to "consent", "include_granted_scopes" to "true", "code_challenge_method" to "S256", "code_challenge" to pkce.challenge,
            "state" to pkce.state, "login_hint" to "me@gmail.com")) assertEquals(key, value, params[key])
        assertEquals("user=me@gmail.com\u0001auth=Bearer ya29.token\u0001\u0001", String(Base64.getDecoder().decode(GoogleOAuth.xoauth2("me@gmail.com", "ya29.token"))))
        val idToken = "h." + Base64.getUrlEncoder().withoutPadding().encodeToString("{\"email\":\"me@gmail.com\",\"name\":\"Me\"}".toByteArray()) + ".s"
        assertEquals("me@gmail.com", GoogleOAuth.decodeJwtPayload(idToken)["email"]?.toString()?.trim('"'))
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setBody("{\"access_token\":\"at\",\"refresh_token\":\"rt\",\"expires_in\":3599,\"scope\":\"openid https://mail.google.com/ email\",\"id_token\":\"$idToken\"}"))
            server.enqueue(MockResponse().setBody("{\"access_token\":\"at\",\"refresh_token\":\"rt\",\"scope\":\"openid email\",\"id_token\":\"$idToken\"}"))
            server.enqueue(MockResponse().setResponseCode(400).setBody("{\"error\":\"invalid_grant\"}"))
            server.enqueue(MockResponse().setResponseCode(400).setBody("{\"error\":\"invalid_client\"}"))
            server.start()
            val google = google(server.url("").toString().trimEnd('/'))
            val tokens = google.exchange(GoogleClient("cid", "secret"), "code1", "http://127.0.0.1:1/", "verifier")
            assertEquals(Triple("me@gmail.com", "rt", 1_000 + 3_599_000L), Triple(tokens.email, tokens.refreshToken, tokens.expiresAt))
            val form = server.takeRequest().body.readUtf8()
            assertTrue(form.contains("grant_type=authorization_code") && form.contains("code_verifier=verifier") && form.contains("client_secret=secret"))
            val scope = expectFailure<MailException> { google.exchange(GoogleClient("cid", "secret"), "code2", "http://127.0.0.1:1/", "v") }
            assertEquals("scope" to "Allow Rukoo Mail to access Gmail (select all permissions) and try again.", scope.code to scope.message)
            assertEquals("Your Google access has expired or been revoked. Sign in again through Settings.", expectFailure<MailException> { google.refresh("old") }.message)
            assertEquals("Google rejected the request (invalid_client).", expectFailure<MailException> { google.refresh("old") }.message)
        }
        val file = tmp.newFile("google.json").also { it.delete() }
        GoogleClientStore(file, MailKit.Cipher).set(GoogleClient("cid", "topsecret"))
        assertFalse("the client secret is stored encrypted", file.readText().contains("topsecret"))
        assertEquals(GoogleClient("cid", "topsecret"), GoogleClientStore(file, MailKit.Cipher).client.value)
    }
}
