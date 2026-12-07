package nl.bvdm.rukoo.core.net

import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.net.*
import java.util.Collections
import java.util.WeakHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong
import javax.net.SocketFactory
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.*
import okhttp3.EventListener

/** Reads on OkHttp's dispatcher. Cancellation also interrupts a read already blocked in the response body. */
internal suspend fun <T> Call.readResponse(read: (Response) -> T): T = await({}, { it.use(read) })
/** A streaming caller owns the response, even if cancellation races with delivery of its headers. */
internal suspend fun Call.awaitResponse(): Response = await(Response::close) { it }
private suspend fun <T> Call.await(undelivered: (T) -> Unit, decode: (Response) -> T): T = suspendCancellableCoroutine { continuation ->
    continuation.invokeOnCancellation { runCatching { cancel() } }
    enqueue(object : Callback {
        override fun onFailure(call: Call, e: IOException) { if (continuation.isActive) continuation.resumeWithException(e) }
        override fun onResponse(call: Call, response: Response) {
            val value = try { decode(response) } catch (e: Exception) {
                if (continuation.isActive) continuation.resumeWithException(e)
                return
            }
            continuation.resume(value) { _, dropped, _ -> undelivered(dropped) }
        }
    })
}
internal abstract class ConnectingSocketFactory : SocketFactory() {
    protected abstract fun socket(): Socket
    override fun createSocket(host: String?, port: Int): Socket = connected(socket(), InetSocketAddress(InetAddress.getByName(host), port), null)
    override fun createSocket(host: String?, port: Int, localHost: InetAddress?, localPort: Int): Socket =
        connected(socket(), InetSocketAddress(InetAddress.getByName(host), port), InetSocketAddress(localHost, localPort))
    override fun createSocket(host: InetAddress?, port: Int): Socket = connected(socket(), InetSocketAddress(host, port), null)
    override fun createSocket(address: InetAddress?, port: Int, localAddress: InetAddress?, localPort: Int): Socket =
        connected(socket(), InetSocketAddress(address, port), InetSocketAddress(localAddress, localPort))
}
/** Plain sockets that count every byte read from them, so an answer's headers and HTTP framing count as well as its body. */
internal class MeteredSocketFactory(val limit: Long) : ConnectingSocketFactory() {
    val read = AtomicLong()
    val over: Boolean get() = read.get() > limit // whether the sockets read past [limit]
    override fun createSocket(): Socket = socket()
    override fun socket(): Socket = object : Socket() { override fun getInputStream(): InputStream = Counted(super.getInputStream(), read, limit) }
}
// Counts what each call reads off its connection, on a client that keeps its connections: the count starts again when a call takes the
// connection (EventListener.connectionAcquired), and a read that takes it past [limit] fails with [TooMuchRead].
internal class ConnectionMeter(val limit: Long) {
    private val made = ThreadLocal<CountingSocket?>() // the socket this thread made last, until connectStart takes it
    // Each connection's socket. Weak, so a connection the pool let go of goes with its entry.
    private val sockets: MutableMap<Connection, CountingSocket> = Collections.synchronizedMap(WeakHashMap())
    fun client(base: OkHttpClient): OkHttpClient.Builder = base.newBuilder().socketFactory(Factory())
        .eventListenerFactory { Listener() }.protocols(listOf(Protocol.HTTP_1_1)).connectionPool(ConnectionPool())
    private inner class Factory : ConnectingSocketFactory() {
        override fun socket(): Socket = CountingSocket(limit)
        override fun createSocket(): Socket = CountingSocket(limit).also { made.set(it) }
    }
    private inner class Listener : EventListener() {
        private var fresh: CountingSocket? = null
        override fun connectStart(call: Call, inetSocketAddress: InetSocketAddress, proxy: Proxy) { fresh = made.get(); made.remove() }
        override fun connectionAcquired(call: Call, connection: Connection) {
            val own = fresh?.takeUnless { it.isClosed } // one this call made, unless it lost a race to a pooled one and was closed
            fresh = null
            (if (own != null) own.also { sockets[connection] = it } else sockets[connection])?.restart()
        }
    }
}
private class CountingSocket(private val limit: Long) : Socket() {
    private val read = AtomicLong()
    fun restart() = read.set(0)
    override fun getInputStream(): InputStream = Counted(super.getInputStream(), read, limit)
}
private class Counted(input: InputStream, private val bytes: AtomicLong, private val limit: Long) : FilterInputStream(input) {
    private fun refuse() { if (bytes.get() > limit) throw TooMuchRead(limit) }
    private fun count(n: Long) { if (bytes.addAndGet(n) > limit) throw TooMuchRead(limit) }
    override fun read(): Int { refuse(); return super.read().also { if (it >= 0) count(1) } }
    override fun read(b: ByteArray, off: Int, len: Int): Int { refuse(); return super.read(b, off, len).also { if (it > 0) count(it.toLong()) } }
    override fun skip(n: Long): Long { refuse(); return super.skip(n).also { if (it > 0) count(it) } }
}
private fun connected(socket: Socket, remote: InetSocketAddress, local: InetSocketAddress?): Socket = socket.apply {
    try {
        if (local != null) bind(local)
        connect(remote)
    } catch (e: IOException) { close(); throw e }
}
/** [base] for one call whose bytes [sockets] counts: its own HTTP/1.1 connection that ends with the answer, so every byte is that call's. */
internal fun ownConnection(base: OkHttpClient, sockets: MeteredSocketFactory): OkHttpClient = base.newBuilder()
    .socketFactory(sockets).connectionPool(ConnectionPool(0, 1, TimeUnit.SECONDS)).protocols(listOf(Protocol.HTTP_1_1)).build()
internal fun Response.compressed(): Boolean =
    headers("Content-Encoding").flatMap { it.split(',') }.map { it.trim() }.any { it.isNotEmpty() && !it.equals("identity", ignoreCase = true) }
/** Room for headers (OkHttp takes up to 256 KiB of them) and, under TLS, the handshake and the encryption's few bytes per record. */
internal const val FRAMING_ALLOWANCE = 512L * 1024
internal class TooMuchRead(limit: Long) : IOException("more than $limit bytes read")
