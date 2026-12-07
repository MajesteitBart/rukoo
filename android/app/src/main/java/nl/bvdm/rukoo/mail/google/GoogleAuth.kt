package nl.bvdm.rukoo.mail.google

import java.io.*
import java.net.*
import java.security.*
import java.util.Base64
import java.util.Locale
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*
import nl.bvdm.rukoo.R
import nl.bvdm.rukoo.core.*
import nl.bvdm.rukoo.core.net.*
import nl.bvdm.rukoo.mail.*
import nl.bvdm.rukoo.mail.google.GoogleOAuth.string
import nl.bvdm.rukoo.mail.mime.MailText
import nl.bvdm.rukoo.mail.model.*
import okhttp3.*

data class TokenGrant(val accessToken: String, val expiresAt: Long, val scopes: List<String>?) {
    override fun toString() = "TokenGrant(expiresAt=$expiresAt, scopes=$scopes)"
}
/** OAuth 2.0 for installed apps with a loopback redirect and PKCE, ported from desktop's google.js. */
class GoogleAuth(private val clients: GoogleClientStore, http: OkHttpClient, private val strings: MailStrings, private val clock: Clock = Clock.System,
    private val tokenEndpoint: String = GoogleOAuth.TOKEN_ENDPOINT, private val authEndpoint: String = GoogleOAuth.AUTH_ENDPOINT) {
    private val http = http.newBuilder().followRedirects(false).followSslRedirects(false)
        .callTimeout(GoogleOAuth.TOKEN_TIMEOUT_MS, TimeUnit.MILLISECONDS).build()
    @Volatile private var pending: CompletableDeferred<String>? = null
    private fun oauthError(message: String, code: String) = MailException(message, code)
    private fun oauthError(res: Int, code: String) = MailException(strings.get(res), code)
    fun setClient(client: GoogleClient) = clients.set(client)
    fun client(): GoogleClient? = clients.client.value
    suspend fun signIn(openUrl: (String) -> Unit, loginHint: String? = null): GoogleTokens {
        val client = client() ?: throw oauthError(R.string.engine_errors_google_not_configured, "no_client")
        pending?.completeExceptionally(oauthError(R.string.engine_errors_google_cancelled, "cancelled")); val pkce = GoogleOAuth.Pkce.create()
        val server = withContext(Dispatchers.IO) { ServerSocket(0, 8, InetAddress.getByName("127.0.0.1")) }
        val redirectUri = "http://127.0.0.1:${server.localPort}/"
        val waiting = CompletableDeferred<String>(); pending = waiting
        try {
            val open = Connections()
            val code = coroutineScope {
                val acceptor = launch(Dispatchers.IO) { serve(server, pkce.state, waiting, open) }
                try {
                    openUrl(GoogleOAuth.authUrl(client, redirectUri, pkce, loginHint, authEndpoint))
                    withTimeout(GoogleOAuth.SIGN_IN_TIMEOUT_MS) { waiting.await() }
                } catch (e: TimeoutCancellationException) { throw oauthError(R.string.engine_errors_google_timeout, "timeout") } finally {
                    runCatching { server.close() }
                    // Closing a connection the browser left idle ends its blocked read at once.
                    open.closeAll(); acceptor.cancel()
                }
            }
            return exchange(client, code, redirectUri, pkce.verifier)
        } finally {
            if (pending === waiting) pending = null
            runCatching { server.close() }
        }
    }
    internal suspend fun exchange(client: GoogleClient, code: String, redirectUri: String, verifier: String): GoogleTokens {
        val tokens = tokenRequest(mapOf("grant_type" to "authorization_code", "code" to code, "redirect_uri" to redirectUri, "code_verifier" to verifier,
            "client_id" to client.clientId, "client_secret" to client.clientSecret))
        val granted = tokens.string("scope").orEmpty().split(' ').filter { it.isNotEmpty() }
        if (GoogleOAuth.MAIL_SCOPE !in granted) throw oauthError(R.string.engine_errors_google_scope, "scope")
        val refreshToken = tokens.string("refresh_token") ?: throw oauthError(R.string.engine_errors_google_no_refresh_token, "no_refresh")
        val profile = GoogleOAuth.decodeJwtPayload(tokens.string("id_token"))
        val email = profile.string("email") ?: throw oauthError(R.string.engine_errors_google_no_email, "no_email")
        return GoogleTokens(email = email, name = profile.string("name").orEmpty(), refreshToken = refreshToken,
            accessToken = tokens.string("access_token"), expiresAt = expiry(tokens), scopes = granted)
    }
    private fun expiry(tokens: JsonObject) = clock.now() + (tokens.string("expires_in")?.toLongOrNull() ?: 3600) * 1000
    suspend fun refresh(refreshToken: String): TokenGrant {
        val client = client() ?: throw oauthError(R.string.engine_errors_google_not_configured, "no_client")
        val tokens = tokenRequest(mapOf("grant_type" to "refresh_token", "refresh_token" to refreshToken, "client_id" to client.clientId,
            "client_secret" to client.clientSecret))
        val access = tokens.string("access_token") ?: throw oauthError(R.string.engine_errors_google_connection, "network")
        val scopes = tokens.string("scope")?.split(' ')?.filter { it.isNotEmpty() }; return TokenGrant(access, expiry(tokens), scopes)
    }
    private suspend fun tokenRequest(form: Map<String, String>): JsonObject = withContext(Dispatchers.IO) {
        val body = FormBody.Builder().apply { form.forEach { (k, v) -> add(k, v) } }.build()
        // As it was sent, so what is read is what was downloaded: OkHttp would ask for gzip and unpack it first.
        val request = Request.Builder().url(tokenEndpoint).header("Accept-Encoding", "identity").post(body).build()
        val sockets = MeteredSocketFactory(MAX_ANSWER + FRAMING_ALLOWANCE)
        val (ok, status, text) = try {
            ownConnection(http, sockets).newCall(request).execute().use { res ->
                if (res.compressed()) throw IOException("a compressed answer")
                val source = res.body?.source()
                val text = if (source == null) "" else {
                    source.request(MAX_ANSWER + 1); if (source.buffer.size > MAX_ANSWER) throw IOException("an answer over $MAX_ANSWER bytes")
                    source.buffer.readUtf8()
                }
                Triple(res.isSuccessful, res.code, text)
            }
        } catch (e: IOException) { throw oauthError(R.string.engine_errors_google_connection, "network") }
        val json = runCatching { Json.parseToJsonElement(text).jsonObject }.getOrNull()
        if (ok) return@withContext json ?: throw oauthError(R.string.engine_errors_google_connection, "network")
        val error = json?.string("error"); if (error == "invalid_grant") throw oauthError(R.string.engine_errors_google_expired, "invalid_grant")
        throw oauthError(strings.get(R.string.engine_errors_google_request, error ?: status.toString()), error ?: "token_error")
    }
    private fun CoroutineScope.serve(server: ServerSocket, state: String, waiting: CompletableDeferred<String>, open: Connections) {
        while (!server.isClosed && !waiting.isCompleted) {
            val socket = try { server.accept() } catch (e: IOException) { return }
            // Accepted while the sign-in ended: closed at once. Otherwise closeAll() reaches it, also when its handler is cancelled before it starts.
            if (!open.add(socket)) continue
            launch(Dispatchers.IO) { try { socket.use { runCatching { answer(it, state, waiting) } } } finally { open.remove(socket) } }
        }
    }
    internal class Connections {
        private val open = mutableSetOf<Socket>(); private var closed = false
        @Synchronized fun add(socket: Socket): Boolean {
            if (closed) { runCatching { socket.close() }; return false }
            open += socket; return true
        }
        @Synchronized fun remove(socket: Socket) { open -= socket }
        @Synchronized fun closeAll() {
            closed = true
            open.forEach { runCatching { it.close() } }; open.clear()
        }
    }
    /** The request head, at most 16 KiB within 10 s in all, so a connection that trickles bytes can't keep its handler busy. */
    private fun readHead(socket: Socket): String? {
        val input = BufferedInputStream(socket.getInputStream()); val head = ByteArrayOutputStream()
        val deadline = System.currentTimeMillis() + 10_000; var lineStart = true
        while (head.size() < 16 * 1024) {
            val left = deadline - System.currentTimeMillis(); if (left <= 0) return null
            socket.soTimeout = left.toInt(); val b = input.read()
            if (b < 0) break
            head.write(b)
            if (b == '\n'.code) {
                if (lineStart && head.size() > 2) break
                lineStart = true
            } else if (b != '\r'.code) lineStart = false
        }
        return head.toString(Charsets.ISO_8859_1.name()).takeIf { it.isNotEmpty() }
    }
    private fun answer(socket: Socket, state: String, waiting: CompletableDeferred<String>) {
        val requestLine = readHead(socket)?.lineSequence()?.firstOrNull()?.trimEnd('\r') ?: return
        val target = requestLine.split(' ').getOrNull(1).orEmpty(); if (target.substringBefore('?') != "/") return respond(socket, 404, "")
        val params = target.substringAfter('?', "").split('&').filter { it.isNotEmpty() }.associate { pair ->
            val k = pair.substringBefore('='); val v = pair.substringAfter('=', "")
            (UriComponent.decode(k.replace('+', ' ')) ?: k) to (UriComponent.decode(v.replace('+', ' ')) ?: v)
        }
        if (params["state"] != state) {
            return respond(socket, 200, page(R.string.engine_google_page_failed, R.string.engine_google_page_invalid_request, returnToApp = false))
        }
        val error = params["error"]
        if (error != null) {
            respond(socket, 200, page(R.string.engine_google_page_cancelled, R.string.engine_google_page_close_tab, returnToApp = true))
            val message = if (error == "access_denied") strings.get(R.string.engine_errors_google_denied) else "Google: $error"
            waiting.completeExceptionally(oauthError(message, error)); return
        }
        respond(socket, 200, page(R.string.engine_google_page_success, R.string.engine_google_page_return, returnToApp = true))
        params["code"]?.let { waiting.complete(it) }
    }
    private fun respond(socket: Socket, status: Int, html: String) {
        val body = html.toByteArray(Charsets.UTF_8)
        val head = "HTTP/1.1 $status ${if (status == 200) "OK" else "Not Found"}\r\n" +
            "Content-Type: text/html; charset=utf-8\r\nContent-Length: ${body.size}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n"
        socket.getOutputStream().apply { write(head.toByteArray(Charsets.ISO_8859_1)); write(body); flush() }
    }
    /** Desktop's PAGE (google.js:40-42). */
    private fun page(title: Int, text: Int, returnToApp: Boolean): String {
        val t = MailText.escapeHtml(strings.get(title)); val p = MailText.escapeHtml(strings.get(text))
        val back = GoogleOAuth.RETURN_URL; val redirect = if (returnToApp) "<meta http-equiv=\"refresh\" content=\"0;url=$back\">" else ""
        val link = if (!returnToApp) "" else "<p><a href=\"$back\" style=\"display:inline-block;margin-top:8px;padding:10px 18px;border-radius:999px;" +
            "background:#eee;color:#111;text-decoration:none;font-weight:600\">${MailText.escapeHtml(strings.get(R.string.engine_google_page_open))}</a></p>" +
            "<script>location.replace(\"$back\")</script>"
        return "<!doctype html><html lang=\"${Locale.getDefault().language}\"><meta charset=\"utf-8\">" +
            "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">$redirect<title>$t</title>\n" +
            "<body style=\"font:16px system-ui,'Segoe UI',sans-serif;background:#111;color:#eee;display:grid;place-items:center;height:100vh;margin:0\">\n" +
            "<div style=\"text-align:center;max-width:420px;padding:0 24px\"><h1 style=\"font-weight:600;font-size:24px\">$t</h1>" +
            "<p style=\"color:#aaa\">$p</p>$link</div></body></html>"
    }
    internal companion object { const val MAX_ANSWER = 256L * 1024 }
}
/** Google's endpoints and Rukoo's scopes, verbatim from desktop's google.js:11-21. */
object GoogleOAuth {
    val CALENDAR_SCOPES = listOf("https://www.googleapis.com/auth/calendar.calendarlist.readonly", "https://www.googleapis.com/auth/calendar.events")
    const val MAIL_SCOPE = "https://mail.google.com/"
    val SCOPES = listOf("openid", "email", "profile", MAIL_SCOPE) + CALENDAR_SCOPES
    const val AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth"; const val TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token"
    const val SIGN_IN_TIMEOUT_MS = 5 * 60 * 1000L; const val TOKEN_TIMEOUT_MS = 30_000L
    const val RETURN_URL = "rukoo-oauth://done"; private val random = SecureRandom()
    fun base64url(bytes: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    fun randomToken(bytes: Int): String = base64url(ByteArray(bytes).also(random::nextBytes))
    fun challenge(verifier: String): String = base64url(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray(Charsets.US_ASCII)))
    data class Pkce(val verifier: String, val challenge: String, val state: String) {
        override fun toString() = "Pkce(...)"
        companion object { fun create(): Pkce = randomToken(48).let { verifier -> Pkce(verifier, challenge(verifier), randomToken(24)) } }
    }
    fun authUrl(client: GoogleClient, redirectUri: String, pkce: Pkce, loginHint: String? = null, endpoint: String = AUTH_ENDPOINT): String {
        val query = listOf("client_id" to client.clientId, "redirect_uri" to redirectUri, "response_type" to "code", "scope" to SCOPES.joinToString(" "),
            "access_type" to "offline", "prompt" to "consent", "include_granted_scopes" to "true", "code_challenge" to pkce.challenge,
            "code_challenge_method" to "S256", "state" to pkce.state) + listOfNotNull(loginHint?.takeIf { it.isNotEmpty() }?.let { "login_hint" to it })
        return endpoint + "?" + query.joinToString("&") { (k, v) -> "$k=${UriComponent.encode(v).replace("%20", "+")}" }
    }
    fun xoauth2(email: String, accessToken: String): String =
        Base64.getEncoder().encodeToString("user=$email\u0001auth=Bearer $accessToken\u0001\u0001".toByteArray(Charsets.UTF_8))
    /** The payload of a JWT (an id_token), without checking its signature: it came straight from Google over TLS. */
    fun decodeJwtPayload(jwt: String?): JsonObject {
        val part = jwt?.split('.')?.getOrNull(1) ?: return JsonObject(emptyMap())
        return runCatching {
            Json.parseToJsonElement(String(Base64.getUrlDecoder().decode(part.replace('+', '-').replace('/', '_').trimEnd('=')), Charsets.UTF_8)).jsonObject
        }.getOrElse { JsonObject(emptyMap()) }
    }
    fun JsonObject.string(key: String): String? = this[key]?.let { runCatching { it.jsonPrimitive.contentOrNull }.getOrNull() }
}
class GoogleClientStore(private val file: File, private val cipher: SecretCipher) {
    @Serializable private data class Stored(@SerialName("client_id") val clientId: String, @SerialName("client_secret") val secret: String)
    private val _client = MutableStateFlow(load()); val client: StateFlow<GoogleClient?> = _client.asStateFlow()
    private fun load(): GoogleClient? {
        val stored = runCatching { JsonFiles.read(file, Stored.serializer(), Stored("", "")) }.getOrNull()?.takeIf { it.clientId.isNotEmpty() } ?: return null
        val secret = cipher.decrypt(stored.secret) ?: return null.also { AppLog.w("GoogleClient", "the Google client secret could not be decrypted") }
        return GoogleClient(stored.clientId, secret)
    }
    fun set(client: GoogleClient) {
        JsonFiles.write(file, Stored.serializer(), Stored(client.clientId, cipher.encrypt(client.clientSecret))); _client.value = client
    }
}
