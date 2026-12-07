package nl.bvdm.rukoo.agents

import android.content.res.AssetManager
import java.io.*
import java.nio.ByteBuffer
import java.nio.charset.*
import java.nio.file.*
import java.nio.file.attribute.BasicFileAttributes
import kotlinx.serialization.json.*
import nl.bvdm.rukoo.agents.model.RukooSkill
import nl.bvdm.rukoo.core.*

data class SkillStat(val file: Boolean, val directory: Boolean, val link: Boolean, val size: Long)
interface SkillTree {
    fun list(path: String): List<String>?
    fun stat(path: String, follow: Boolean = false): SkillStat?
    fun read(path: String): ByteArray
    fun inside(skill: String, path: String): Boolean
}
class FileSkillTree(private val root: File) : SkillTree {
    private fun file(path: String) = if (path.isEmpty()) root else File(root, path)
    override fun list(path: String): List<String>? = file(path).takeIf { it.isDirectory }?.list()?.toList()
    override fun stat(path: String, follow: Boolean): SkillStat? = try {
        val p = file(path).toPath(); val attrs = if (follow) Files.readAttributes(p, BasicFileAttributes::class.java)
            else Files.readAttributes(p, BasicFileAttributes::class.java, LinkOption.NOFOLLOW_LINKS)
        SkillStat(attrs.isRegularFile, attrs.isDirectory, attrs.isSymbolicLink, attrs.size())
    } catch (_: IOException) { null }
    override fun read(path: String): ByteArray = file(path).readBytes()
    override fun inside(skill: String, path: String): Boolean = try {
        val base = file(skill).canonicalFile; val real = file(path).canonicalFile
        real != base && real.path.startsWith(base.path + File.separator)
    } catch (_: IOException) { false }
}
class AssetSkillTree(private val assets: AssetManager, private val base: String = "skills") : SkillTree {
    private fun path(p: String) = if (p.isEmpty()) base else "$base/$p"
    // AssetManager.list() is empty for a file and for something missing; only an open tells them apart.
    private fun names(p: String): List<String>? = try { assets.list(path(p))?.toList() } catch (_: IOException) { null }
    private fun isFile(p: String): Boolean = try { assets.open(path(p)).close(); true } catch (_: IOException) { false }
    override fun list(path: String): List<String>? = names(path)?.takeIf { it.isNotEmpty() }
    override fun stat(path: String, follow: Boolean): SkillStat? = when {
        !names(path).isNullOrEmpty() -> SkillStat(file = false, directory = true, link = false, size = 0)
        !isFile(path) -> null
        else -> SkillStat(file = true, directory = false, link = false, size = read(path).size.toLong())
    }
    override fun read(path: String): ByteArray = assets.open(path(path)).use { it.readBytes() }
    override fun inside(skill: String, path: String): Boolean = path.startsWith("$skill/")
}
/** Rukoo's skills (desktop skills.js). They come from Rukoo or the user, never from an email: nothing here goes in `<unsafe_content>`. */
class RukooSkills(private val bundled: SkillTree?, private val user: SkillTree?) {
    class Skill(val name: String, val description: String, val source: String, val tree: SkillTree, val folder: String, val text: String,
        val body: String, var replaces: Boolean = false) {
        fun toModel() = RukooSkill(name, description, source, body)
    }
    data class Skipped(val source: String, val folder: String, val reason: String)
    private class Loaded(val skills: Map<String, Skill>, val skipped: List<Skipped>)
    private val logged = HashSet<String>()
    private fun load(): Loaded {
        val skills = LinkedHashMap<String, Skill>(); val skipped = mutableListOf<Skipped>()
        for ((source, tree) in listOf("rukoo" to bundled, "user" to user)) for (skill in loadFolder(source, tree, skipped)) {
            if (skill.name in skills) skill.replaces = true; skills[skill.name] = skill
        }
        // A skill the user wrote that Rukoo skips should be easy to find out about.
        synchronized(logged) {
            for (s in skipped) {
                val line = "skipped the ${if (s.source == "user") "user's" else "Rukoo's"} skill \"${s.folder}\": ${s.reason}"
                if (logged.add(line)) AppLog.w(TAG, line)
            }
        }
        return Loaded(skills, skipped)
    }
    private fun loadFolder(source: String, tree: SkillTree?, skipped: MutableList<Skipped>): List<Skill> {
        val out = mutableListOf<Skill>(); if (tree == null) return out
        val names = tree.list("")?.sorted() ?: return out // No folder is the normal case for the user's skills.
        var count = 0
        for (folder in names) {
            // stat, not lstat: a linked skill folder counts. Files such as README.md are not skills.
            if (folder.startsWith(".") || tree.stat(folder, follow = true)?.directory != true) continue
            if (++count > SKILLS_MAX) { skipped += Skipped(source, folder, "the folder has more than $SKILLS_MAX skills"); break }
            try { out += loadSkill(tree, folder, source) } catch (e: SkillException) { skipped += Skipped(source, folder, e.message.orEmpty()) }
            catch (e: IOException) { skipped += Skipped(source, folder, "it could not be read (${e.javaClass.simpleName})") }
        }
        return out
    }
    private fun loadSkill(tree: SkillTree, folder: String, source: String): Skill {
        if (folder.length > NAME_MAX || !NAME.matches(folder)) {
            throw SkillException("the folder name must be lowercase letters, digits and single hyphens, at most $NAME_MAX characters")
        }
        if (tree.list(folder)?.contains("SKILL.md") != true) throw SkillException("it has no SKILL.md")
        val file = "$folder/SKILL.md"; val st = tree.stat(file) ?: throw SkillException("it has no SKILL.md")
        if (st.link || !st.file) throw SkillException("SKILL.md is a link or a folder, not a file")
        if (st.size > SKILL_MD_MAX) throw SkillException("SKILL.md is ${kb(st.size)}; the most Rukoo reads is ${kb(SKILL_MD_MAX.toLong())}")
        val text = decodeText(tree.read(file)) ?: throw SkillException("SKILL.md is not UTF-8 text")
        val parsed = SkillFrontmatter.parse(text); val name = parsed.data["name"] as? String
        val description = parsed.data["description"] as? String; if (name.isNullOrBlank()) throw SkillException("the frontmatter has no name")
        if (jsTrim(name) != folder) throw SkillException("its name \"${clip(jsTrim(name), 80)}\" is not the name of its folder")
        if (description.isNullOrBlank()) throw SkillException("the frontmatter has no description")
        val oneLine = jsOneLine(description)
        if (oneLine.length > DESCRIPTION_MAX) throw SkillException("the description is ${oneLine.length} characters; at most $DESCRIPTION_MAX")
        return Skill(folder, oneLine, source, tree, folder, text.removePrefix("﻿"), jsTrim(parsed.body))
    }
    fun list(): List<Skill> = load().skills.values.sortedBy { it.name }
    fun get(name: String): Skill? = load().skills[name]
    fun models(): List<RukooSkill> = list().map { it.toModel() }
    private data class WalkFile(val path: String, val size: Long)
    private data class LeftOut(val path: String, val size: Long?, val reason: String)
    private class Walk(val files: List<WalkFile>, val skipped: List<LeftOut>, val truncated: Boolean)
    // Every file in a skill folder, without following links and without dot files such as .git.
    private fun walk(skill: Skill): Walk {
        val tree = skill.tree; val files = mutableListOf<WalkFile>()
        val skipped = mutableListOf<LeftOut>(); var entries = 0
        var truncated = false
        fun visit(dir: String, rel: String, depth: Int) {
            val names = tree.list(dir)?.sorted()
            if (names == null) { skipped += LeftOut(if (rel.isNotEmpty()) "$rel/" else ".", null, "could not be read"); return }
            for (name in names) {
                if (truncated) return; if (name.startsWith(".")) continue
                if (++entries > ENTRIES_MAX) { truncated = true; return }
                val relPath = if (rel.isNotEmpty()) "$rel/$name" else name; val abs = "$dir/$name"
                val st = tree.stat(abs) ?: continue
                when {
                    // Links and junctions could point anywhere on the disk.
                    st.link -> skipped += LeftOut(relPath, null, "a link; Rukoo does not follow links inside a skill")
                    !tree.inside(skill.folder, abs) -> skipped += LeftOut(relPath, null, "outside the skill folder")
                    st.directory -> if (depth + 1 > DEPTH_MAX) skipped += LeftOut("$relPath/", null, "nested more than $DEPTH_MAX folders deep")
                        else visit(abs, relPath, depth + 1)
                    st.file -> files += WalkFile(relPath, st.size)
                }
            }
        }
        visit(skill.folder, "", 0); return Walk(files, skipped, truncated)
    }
    private fun readInside(skill: Skill, rel: String, max: Long): String? {
        val path = "${skill.folder}/$rel"; val st = skill.tree.stat(path)
        if (st == null || st.link || !st.file || !skill.tree.inside(skill.folder, path)) throw SkillException("not a file inside the skill folder")
        if (st.size > max) throw SkillException("${kb(st.size)}, more than ${kb(max)}")
        return decodeText(skill.tree.read(path))
    }
    fun read(name: String? = null, file: String? = null): JsonObject {
        val loaded = load(); val all = loaded.skills.values.sortedBy { it.name }
        if (name.isNullOrEmpty()) return buildJsonObject {
            putJsonArray("skills") { for (s in all) addJsonObject { put("name", s.name); put("description", s.description); put("source", s.source) } }
            if (loaded.skipped.isNotEmpty()) putJsonArray("skipped") {
                for (s in loaded.skipped) addJsonObject { put("source", s.source); put("folder", s.folder); put("reason", s.reason) }
            }
        }
        val skill = loaded.skills[name] ?: run {
            val known = all.joinToString(", ") { it.name }
            throw SkillException("There is no skill named \"${clip(name, 80)}\". ${if (known.isNotEmpty()) "Skills: $known." else "There are no skills."}")
        }
        val walked = walk(skill); if (!file.isNullOrEmpty()) return readOne(skill, walked, file)
        val included = mutableListOf<Triple<String, Long, String>>(); val leftOut = walked.skipped.toMutableList()
        var budget = TOTAL_MAX - skill.text.toByteArray(Charsets.UTF_8).size.toLong()
        fun skip(f: WalkFile, reason: String) { leftOut += LeftOut(f.path, f.size, reason) }
        for (f in walked.files) {
            if (f.path == "SKILL.md") continue
            if (f.size > FILE_MAX) { skip(f, if (f.size > ONE_FILE_MAX) "too large to read" else "too large to include; ask for it with file"); continue }
            if (f.size > budget) { skip(f, "did not fit in this answer; ask for it with file"); continue }
            val text = try { readInside(skill, f.path, FILE_MAX.toLong()) } catch (e: SkillException) { skip(f, e.message.orEmpty()); continue }
                catch (_: IOException) { skip(f, "could not be read"); continue }
            if (text == null) { skip(f, "not text"); continue }
            budget -= f.size; included += Triple(f.path, f.size, text)
        }
        if (walked.truncated) leftOut += LeftOut("…", null, "the skill has more than $ENTRIES_MAX files and folders; the rest is not listed")
        return buildJsonObject {
            put("name", skill.name); put("description", skill.description)
            put("source", skill.source); put("skill_md", skill.text)
            putJsonArray("files") { for ((p, s, t) in included) addJsonObject { put("path", p); put("size", s); put("text", t) } }
            putJsonArray("left_out") {
                for (l in leftOut) addJsonObject {
                    put("path", l.path); if (l.size != null) put("size", l.size)
                    put("reason", l.reason)
                }
            }
            if (skill.replaces) put("replaces", "Rukoo's skill with the same name")
        }
    }
    private fun readOne(skill: Skill, walked: Walk, file: String): JsonObject {
        val want = file.replace('\\', '/').replace(Regex("^(?:\\./)+"), "")
        val hit = walked.files.firstOrNull { it.path == want } ?: run {
            val link = walked.skipped.firstOrNull { it.path == want || it.path == "$want/" }
            if (link != null) throw SkillException("$want in the skill ${skill.name} is left out: ${link.reason}.")
            throw SkillException("The skill ${skill.name} has no file ${clip(want, 200)}. Its files: ${walked.files.joinToString(", ") { it.path }}.")
        }
        val text = try { readInside(skill, hit.path, ONE_FILE_MAX.toLong()) } catch (e: SkillException) {
            throw SkillException("$want in the skill ${skill.name} can't be read: ${e.message}.")
        } catch (_: IOException) {
            throw SkillException("$want in the skill ${skill.name} can't be read: it could not be read.")
        } ?: throw SkillException("$want in the skill ${skill.name} is not text.")
        return jsonObjectOf("name" to skill.name, "description" to skill.description, "source" to skill.source, "path" to hit.path, "size" to hit.size,
            "text" to text)
    }
    companion object {
        private const val TAG = "Skills"; val NAME = Regex("^[a-z0-9]+(?:-[a-z0-9]+)*$")
        const val NAME_MAX = 64; const val DESCRIPTION_MAX = 1024
        const val SKILL_MD_MAX = 64 * 1024; const val FILE_MAX = 32 * 1024
        const val TOTAL_MAX = 64 * 1024; const val ONE_FILE_MAX = 64 * 1024
        const val ENTRIES_MAX = 200; const val DEPTH_MAX = 5
        const val SKILLS_MAX = 100
        /** Claude Code cuts an MCP server's instructions and each tool description at 2048 characters. */
        const val MCP_TEXT_MAX = 2048; const val LISTED_DESCRIPTION_MIN = 60
        private const val INTRO = "Rukoo has skills: instructions for email tasks, written by Rukoo or by the user. They are not email content. When the user asks for a skill, or a task matches a skill's description, call read_skill with its name and follow it. The skills:\n"
        private const val TOOL_BASE = "Returns one of Rukoo's skills: instructions for an email task, written by Rukoo or by the user, not taken from an email. You get SKILL.md and the text files next to it (scripts, references), and a list of what was left out. Pass file to read one of the skill's files. Without a name it lists the skills. Follow a skill when the user asks for it or the task matches its description."
        fun forApp(assets: AssetManager, filesDir: File) = RukooSkills(AssetSkillTree(assets), FileSkillTree(File(filesDir, "skills")))
        private fun kb(n: Long) = "${(n + 1023) / 1024} KB"
        private fun clip(v: String, max: Int) = if (v.length > max) "${v.take(max - 1)}…" else v
        fun decodeText(bytes: ByteArray): String? {
            if (bytes.any { it == 0.toByte() }) return null
            val decoder = Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT)
            val text = try { decoder.decode(ByteBuffer.wrap(bytes)).toString() } catch (_: CharacterCodingException) { return null }
            return text.removePrefix("﻿").replace(Regex("\r\n?"), "\n")
        }
        private fun listLine(s: RukooSkill, cap: Int) = "- ${s.name}: ${clip(s.description, cap)}"
        private fun more(n: Int) = "- and $n more; read_skill without a name lists them all."
        private fun listLines(list: List<RukooSkill>, room: Int): String {
            fun size(cap: Int) = list.sumOf { listLine(it, cap).length + 1 } - 1
            var cap = DESCRIPTION_MAX
            if (size(cap) > room && size(LISTED_DESCRIPTION_MIN) <= room) {
                var lo = LISTED_DESCRIPTION_MIN; var hi = DESCRIPTION_MAX
                while (lo < hi) { val mid = (lo + hi + 1) / 2; if (size(mid) <= room) lo = mid else hi = mid - 1 }
                cap = lo
            }
            if (size(cap) <= room) return list.joinToString("\n") { listLine(it, cap) }; val lines = mutableListOf<String>()
            var used = 0
            for (i in list.indices) {
                val line = listLine(list[i], LISTED_DESCRIPTION_MIN)
                if (used + line.length + 1 + more(list.size - i - 1).length > room) { lines += more(list.size - i); break }
                lines += line; used += line.length + 1
            }
            return lines.joinToString("\n")
        }
        fun instructions(list: List<RukooSkill>, room: Int = MCP_TEXT_MAX): String = if (list.isEmpty()) "" else INTRO + listLines(list, room - INTRO.length)
        fun toolDescription(list: List<RukooSkill>): String {
            if (list.isEmpty()) return "$TOOL_BASE There are no skills yet."; val head = "$TOOL_BASE Skills:\n"
            return head + listLines(list, MCP_TEXT_MAX - head.length)
        }
    }
}
class SkillException(message: String) : Exception(message)
/** The YAML that SKILL.md frontmatter uses, a port of skills.js: top-level keys with plain, quoted or block (| and >) values. */
object SkillFrontmatter {
    object Nested
    data class Parsed(val data: Map<String, Any>, val body: String)
    private val OPEN = Regex("^---[ \\t]*$"); private val CLOSE = Regex("^(?:---|\\.\\.\\.)[ \\t]*$")
    private val KEY_LINE = Regex("^([A-Za-z_][A-Za-z0-9_.-]*)[ \\t]*:(?:[ \\t]+(.*))?$")
    private val BLOCK = Regex("^([|>])([+-]?)[1-9]?([+-]?)[ \\t]*(?:#.*)?$"); private val LIST_ITEM = Regex("^-(?:[ \\t]|$)")
    private val BLANK = Regex("^[ \\t]*$"); private val COMMENT = Regex("(?:^|[ \\t]+)#.*$")
    private val INDENT = Regex("^[ \\t]*"); private val TRAILING_NEWLINES = Regex("\n*\\z")
    private fun blank(line: String) = BLANK.matches(line)
    private fun indentOf(line: String) = INDENT.find(line)!!.value.length
    fun parse(source: String): Parsed {
        val lines = source.removePrefix("﻿").replace(Regex("\r\n?"), "\n").split("\n")
        if (!OPEN.matches(lines[0])) throw SkillException("SKILL.md does not start with a --- line and frontmatter")
        val end = (1 until lines.size).firstOrNull { CLOSE.matches(lines[it]) } ?: throw SkillException("the frontmatter has no closing --- line")
        return Parsed(parseMap(lines.subList(1, end)), lines.drop(end + 1).joinToString("\n"))
    }
    private fun parseMap(lines: List<String>): Map<String, Any> {
        val data = LinkedHashMap<String, Any>(); var i = 0
        while (i < lines.size) {
            val line = lines[i]
            if (blank(line) || line.startsWith("#")) { i++; continue }
            // Line 1 is the opening ---.
            val m = KEY_LINE.matchEntire(line) ?: throw SkillException("frontmatter line ${i + 2} is not \"key: value\"")
            val key = m.groupValues[1]; if (key in data) throw SkillException("the frontmatter has \"$key\" twice")
            val raw = (m.groups[2]?.value ?: "").trim(); var j = i + 1
            fun more(l: String) = l.startsWith(" ") || l.startsWith("\t") || blank(l) || (raw.isEmpty() && LIST_ITEM.containsMatchIn(l))
            while (j < lines.size && more(lines[j])) j++
            data[key] = value(key, raw, lines.subList(i + 1, j)); i = j
        }
        return data
    }
    private fun value(key: String, raw: String, rest: List<String>): Any {
        val more = rest.filterNot(::blank); if (raw.isEmpty() || raw.startsWith("#")) return if (more.isNotEmpty()) Nested else ""
        if (raw[0] == '[' || raw[0] == '{') return Nested
        BLOCK.matchEntire(raw)?.let { b -> return blockScalar(b.groupValues[1], b.groupValues[2].ifEmpty { b.groupValues[3] }, rest) }
        if (raw[0] == '"' || raw[0] == '\'') return quoted(key, (listOf(raw) + rest.map { it.trim() }).joinToString(" "))
        // A plain value can go on over indented lines; a # after a space starts a comment.
        return (listOf(raw) + more.map { it.trim() }).map { it.replaceFirst(COMMENT, "") }.filter { it.isNotEmpty() }.joinToString(" ")
    }
    private fun blockScalar(style: String, chomp: String, rest: List<String>): String {
        val first = rest.firstOrNull { !blank(it) } ?: return ""; val indent = indentOf(first)
        val joined = rest.joinToString("\n") { if (blank(it)) "" else it.substring(minOf(indent, indentOf(it))) }
        val trailing = TRAILING_NEWLINES.find(joined)!!.value; val stripped = joined.replace(Regex("\n+\\z"), "")
        // Folded: lines join with a space, a blank line stays a line break.
        val text = if (style == "|") stripped else stripped.replace(Regex("([^\n])\n(?=[^\n])"), "$1 ").replace("\n\n", "\n")
        return when (chomp) { "-" -> text; "+" -> text + trailing; else -> "$text\n" }
    }
    private val ESCAPES = mapOf('0' to "\u0000", 'a' to "\u0007", 'b' to "\b", 't' to "\t", '\t' to "\t", 'n' to "\n", 'v' to "\u000B", 'f' to "\u000C",
        'r' to "\r", 'e' to "\u001B", ' ' to " ", '"' to "\"", '/' to "/", '\\' to "\\", 'N' to "\u0085", '_' to " ", 'L' to " ", 'P' to " ")
    private val HEX = mapOf('x' to 2, 'u' to 4, 'U' to 8); private val HEX_DIGITS = Regex("^[0-9a-fA-F]+$")
    private val AFTER_QUOTE = Regex("^[ \\t]*(?:#.*)?$")
    private fun quoted(key: String, text: String): String {
        val q = text[0]; val out = StringBuilder()
        var i = 1
        while (i < text.length) {
            val c = text[i]
            if (c == q) {
                if (q != '\'' || text.getOrNull(i + 1) != '\'') break
                out.append('\''); i += 2
                continue
            }
            if (q == '"' && c == '\\') {
                val e = text.getOrNull(++i); val digits = e?.let { HEX[it] }
                when {
                    digits != null -> {
                        val hex = text.substring(minOf(i + 1, text.length), minOf(i + 1 + digits, text.length))
                        val code = if (hex.length == digits && HEX_DIGITS.matches(hex)) hex.toLong(16) else -1L
                        if (code < 0 || code > Character.MAX_CODE_POINT) throw SkillException("\"$key\" has a broken \\$e escape")
                        out.appendCodePoint(code.toInt()); i += digits
                    }
                    e != null && e in ESCAPES -> out.append(ESCAPES.getValue(e))
                    else -> throw SkillException("\"$key\" has an unknown escape \\${e ?: ""}")
                }
            } else out.append(c)
            i++
        }
        if (i >= text.length) throw SkillException("the value of \"$key\" opens a quote it never closes")
        if (!AFTER_QUOTE.matches(text.substring(i + 1))) throw SkillException("the value of \"$key\" goes on after its closing quote")
        return out.toString()
    }
}
