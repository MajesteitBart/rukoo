package nl.bvdm.rukoo.agents

import java.io.*
import java.security.MessageDigest
import kotlinx.serialization.Serializable
import nl.bvdm.rukoo.agents.model.*
import nl.bvdm.rukoo.core.*
import nl.bvdm.rukoo.core.Clock
import nl.bvdm.rukoo.mcp.tools.FileResults

@Serializable
data class StagedFile(val id: String, val name: String, val size: Long, val type: String, val kind: String)
data class StageResult(val name: String, val file: StagedFile? = null, val error: String? = null)
class FileSource(val name: String, val claimedSize: Long?, val open: () -> InputStream?)
@Serializable
data class AttachedFile(val id: String, val name: String, val size: Long, val type: String, val kind: String, val path: String,
    val missing: Boolean = false, val text: String? = null, val truncated: Boolean = false, val omitted: Boolean = false, val partial: Boolean = false,
    val failed: String? = null, val encrypted: Boolean = false, val inline: Boolean = false) {
    fun turnFile() = TurnFile(id, name, type, kind, size, path, inline)
}
class ChatFiles(private val root: File, private val clock: Clock = Clock.System) {
    private val chats = File(root, "chats"); private val stagedDir = File(root, "staged")
    private val lock = Any(); private val staged = LinkedHashMap<String, Staged>()
    private var loaded = false
    class Staged internal constructor(val id: String, val name: String, val size: Long, val type: String, val kind: String, val at: Long, val data: File) {
        fun shown() = StagedFile(id, name, size, type, kind)
    }
    @Serializable
    private data class Record(val id: String, val name: String, val size: Long, val type: String, val kind: String, val at: Long)
    fun refuse(name: String, size: Long?): String? =
        if (FileResults.RISKY.containsMatchIn(cleanName(name))) "blocked" else if (size != null && size > FILE_MAX) "too-big" else null
    fun stageAll(sources: List<FileSource>, room: Int): List<StageResult> {
        var left = room.coerceIn(0, MAX_FILES)
        return sources.map { if (left == 0) StageResult(cleanName(it.name), error = "too-many") else stage(it).also { r -> if (r.error == null) left-- } }
    }
    /** The claimed size only refuses a file early; the copy stops past [FILE_MAX] whatever it said, so a file that grew or lied is never read whole. */
    fun stage(source: FileSource): StageResult {
        val clean = cleanName(source.name); refuse(clean, source.claimedSize)?.let { return StageResult(clean, error = it) }
        synchronized(lock) { readyLocked(); if (staged.size >= STAGED_MAX) return StageResult(clean, error = "full") }
        val id = "s_${Ids.rand(16)}"; stagedDir.mkdirs()
        val part = File(stagedDir, "$id.part"); val head = ByteArray(HEAD)
        var headSize = 0; var size = 0L
        try {
            val input = source.open() ?: return StageResult(clean, error = "unreadable")
            input.use { stream ->
                part.outputStream().use { out ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        val n = stream.read(buffer); if (n < 0) break
                        if (headSize < HEAD) minOf(n, HEAD - headSize).let { System.arraycopy(buffer, 0, head, headSize, it); headSize += it }
                        size += n; if (size > FILE_MAX) break
                        out.write(buffer, 0, n)
                    }
                }
            }
        } catch (e: Exception) {
            part.delete(); AppLog.w(TAG, "a picked file could not be read", e)
            return StageResult(clean, error = "unreadable")
        }
        if (size > FILE_MAX) { part.delete(); return StageResult(clean, error = "too-big") }
        val type = typeOf(clean, head.copyOf(headSize))
        val entry = Staged(id, clean, size, type, kindOf(clean, type), clock.now(), File(stagedDir, id))
        synchronized(lock) {
            readyLocked()
            if (staged.size >= STAGED_MAX || staged.values.sumOf { it.size } + size > STAGED_BYTES) { part.delete(); return StageResult(clean, error = "full") }
            try {
                if (!part.renameTo(entry.data)) throw IOException("could not keep the staged file")
                recordOf(id).writeText(RukooJson.encodeToString(Record.serializer(), Record(id, clean, size, type, entry.kind, entry.at)))
            } catch (e: IOException) {
                part.delete(); entry.data.delete()
                recordOf(id).delete(); AppLog.w(TAG, "a picked file could not be kept", e)
                return StageResult(clean, error = "unreadable")
            }
            staged[id] = entry
        }
        return StageResult(clean, entry.shown())
    }
    fun unstage(id: String): Boolean = synchronized(lock) { loadLocked(); staged[id]?.let { dropLocked(it); true } ?: false }
    fun staged(id: String): StagedFile? = synchronized(lock) { loadLocked(); staged[id]?.takeIf { fresh(it) }?.shown() }
    fun stagedData(id: String): File? = synchronized(lock) { loadLocked(); staged[id]?.takeIf { fresh(it) }?.data }
    fun missing(ids: List<String>): List<String> = ids.distinct().filter { pending(listOf(it)) == null }
    fun pending(ids: List<String>): List<Staged>? = synchronized(lock) {
        loadLocked(); val out = mutableListOf<Staged>()
        for (id in ids) { val s = staged[id]?.takeIf { fresh(it) } ?: return@synchronized null; if (s !in out) out += s }
        out
    }
    fun trim() = synchronized(lock) { readyLocked() }
    private fun readyLocked() { loadLocked(); trimLocked() }
    private fun fresh(s: Staged) = clock.now() - s.at <= STAGED_TTL
    private fun trimLocked() { for (s in staged.values.toList()) if (!fresh(s)) dropLocked(s) }
    private fun dropLocked(s: Staged) {
        staged.remove(s.id)
        s.data.delete(); recordOf(s.id).delete()
    }
    private fun recordOf(id: String) = File(stagedDir, "$id.json")
    // The staged files of an earlier run, still there for the chips the input kept. Anything else (a broken-off copy, a lone record) goes.
    private fun loadLocked() {
        if (loaded) return; loaded = true
        val names = stagedDir.listFiles() ?: return; val keep = HashSet<String>()
        for (f in names) {
            if (!f.name.endsWith(".json")) continue
            val r = runCatching { RukooJson.decodeFromString(Record.serializer(), f.readText()) }.getOrNull() ?: continue
            val data = File(stagedDir, r.id)
            if (!STAGED_ID.matches(r.id) || "${r.id}.json" != f.name || !data.isFile || data.length() != r.size) continue
            val s = Staged(r.id, cleanName(r.name), r.size, r.type, r.kind, r.at, data); if (!fresh(s)) continue
            staged[r.id] = s; keep += listOf(r.id, f.name)
        }
        for (f in names) if (f.name !in keep) f.deleteRecursively()
    }
    fun dir(cid: String): File = File(chats, folderOf(cid))
    /** Only the file's own name counts, so a changed conversations.json can't point anywhere else. */
    fun path(cid: String, f: ChatFile): File = File(dir(cid), File(f.file).name)
    fun read(cid: String, f: ChatFile): ByteArray = readCapped(path(cid, f), FILE_MAX)
    fun keep(cid: String, entries: List<Staged>): List<ChatFile> = synchronized(lock) {
        val dir = dir(cid); dir.mkdirs()
        val kept = mutableListOf<ChatFile>()
        val done = mutableListOf<Triple<Staged, File, Boolean>>() // Each file where it went, and whether it was moved (else copied).
        try {
            for (s in entries) {
                val id = "f_${Ids.rand(10)}"; val ext = extname(s.name).lowercase()
                val file = "$id${if (EXT.matches(ext)) ext else ""}"; val full = File(dir, file)
                val moved = s.data.renameTo(full); if (!moved) s.data.copyTo(full, overwrite = false)
                done += Triple(s, full, moved); kept += ChatFile(id, s.name, file, s.size, s.type, s.kind, clock.now())
            }
        } catch (e: Exception) {
            for ((s, full, moved) in done) if (moved) full.renameTo(s.data) else full.delete()
            throw if (e is IOException) e else IOException(e)
        }
        for (s in entries) dropLocked(s)
        kept
    }
    fun forTurn(cid: String, files: List<ChatFile>): List<AttachedFile> {
        var room = TURN_TEXT_MAX
        return files.map { f ->
            val file = path(cid, f); val out = AttachedFile(f.id, f.name, f.size, f.type, f.kind, file.absolutePath)
            if (!file.isFile) return@map out.copy(missing = true)
            val max = minOf(FILE_TEXT_INLINE, room)
            val done = when (f.kind) {
                "text" -> {
                    val data = try { read(cid, f) } catch (_: Exception) { return@map out.copy(missing = true) }
                    // At 0 the files before it used up TURN_TEXT_MAX; read_chat_file returns it.
                    if (max > 0) FileResults.decodeText(data).let { out.copy(text = it.take(max), truncated = it.length > max) }
                    else out.copy(omitted = data.isNotEmpty())
                }
                "pdf" -> out.copy(failed = "error")
                "image" -> out.copy(inline = file.length() <= INLINE_IMAGE_MAX) // An adapter that sends it along reads it itself.
                else -> out
            }
            room -= done.text?.length ?: 0; done
        }
    }
    fun remove(cid: String) { if (!dir(cid).deleteRecursively()) AppLog.w(TAG, "a chat's files could not all be removed") }
    fun prune(cids: Collection<String>) {
        val known = cids.map(::folderOf).toSet(); for (f in chats.listFiles() ?: return) if (f.name !in known) f.deleteRecursively()
    }
    companion object {
        private const val TAG = "ChatFiles"
        const val FILE_MAX = 10L * 1024 * 1024 // The same cap as read_attachment's.
        const val MAX_FILES = 10
        // Across chats; past these a new file is refused ('full'): a file that waits never makes room for another.
        const val STAGED_MAX = 30; const val STAGED_BYTES = 120L * 1024 * 1024
        const val STAGED_TTL = 2 * 60 * 60 * 1000L
        const val FILE_TEXT_INLINE = 20000; const val TURN_TEXT_MAX = 60000
        const val INLINE_IMAGE_MAX = 3_932_160L; private const val HEAD = 1024
        private val STAGED_ID = Regex("^s_[a-z0-9]{16}$"); private val EXT = Regex("^\\.[a-z0-9]{1,10}$")
        private val FOLDER = Regex("^[A-Za-z0-9_-]{1,100}$"); private val TEXT_TYPES = Regex("^(text/|application/(json|xml|csv|x-yaml|yaml|ics)\\b)")
        private val TEXT_EXT = Regex("\\.(csv|md|markdown|ics|txt|json|xml|yaml|yml|log|vcf)$", RegexOption.IGNORE_CASE)
        private val IMAGE_TYPES = Regex("^image/(png|jpeg|gif|webp)$"); private const val OOXML = "application/vnd.openxmlformats-officedocument"
        private val TYPES = mapOf("pdf" to "application/pdf", "txt" to "text/plain", "log" to "text/plain", "md" to "text/markdown",
            "markdown" to "text/markdown", "csv" to "text/csv", "tsv" to "text/tab-separated-values", "json" to "application/json",
            "xml" to "application/xml", "yaml" to "application/yaml", "yml" to "application/yaml", "ics" to "text/calendar", "vcf" to "text/vcard",
            "html" to "text/html", "htm" to "text/html", "png" to "image/png", "jpg" to "image/jpeg", "jpeg" to "image/jpeg", "gif" to "image/gif",
            "webp" to "image/webp", "svg" to "image/svg+xml", "eml" to "message/rfc822", "doc" to "application/msword",
            "docx" to "$OOXML.wordprocessingml.document", "xls" to "application/vnd.ms-excel", "xlsx" to "$OOXML.spreadsheetml.sheet",
            "ppt" to "application/vnd.ms-powerpoint", "pptx" to "$OOXML.presentationml.presentation", "odt" to "application/vnd.oasis.opendocument.text",
            "rtf" to "application/rtf", "zip" to "application/zip")
        internal fun extname(name: String): String = name.lastIndexOf('.').let { if (it <= 0) "" else name.substring(it) }
        /** The type goes by the name, or by the bytes for a PDF; never by what the picker says. */
        fun typeOf(name: String, head: ByteArray): String =
            if (FileResults.isPdf(head)) "application/pdf" else TYPES[extname(name).drop(1).lowercase()] ?: "application/octet-stream"
        fun kindOf(name: String, type: String): String = when {
            type == "application/pdf" -> "pdf"; IMAGE_TYPES.matches(type) -> "image"
            TEXT_TYPES.containsMatchIn(type) || TEXT_EXT.containsMatchIn(name) -> "text"; else -> "file"
        }
        fun cleanName(name: String): String {
            val n = FileResults.safeName(name); if (n.length <= 150) return n
            val ext = extname(n).take(20); return n.take(150 - ext.length) + ext
        }
        /** Rukoo's ids are safe as they are; anything else becomes a hash, so no id can point outside. */
        fun folderOf(cid: String): String = if (FOLDER.matches(cid)) cid
            else "c_" + MessageDigest.getInstance("SHA-256").digest(cid.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }.take(24)
        fun shown(f: ChatFile) = ShownFile(f.id, f.name, f.size, f.type, f.kind)
        fun readCapped(file: File, max: Long): ByteArray = file.inputStream().use { input ->
            val out = ByteArrayOutputStream(minOf(file.length(), max).toInt().coerceAtLeast(0)); val buffer = ByteArray(64 * 1024)
            var total = 0L
            while (true) {
                val n = input.read(buffer); if (n < 0) break
                total += n; if (total > max) throw IOException("the file is larger than $max bytes")
                out.write(buffer, 0, n)
            }
            out.toByteArray()
        }
    }
}
