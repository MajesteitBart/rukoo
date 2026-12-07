package nl.bvdm.rukoo.agents

import android.content.Context
import androidx.annotation.StringRes
import java.io.File
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.sync.*
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*
import nl.bvdm.rukoo.R
import nl.bvdm.rukoo.agents.model.*
import nl.bvdm.rukoo.core.*

@Serializable
data class ClarkSettings(val enabled: Boolean = true, val name: String = "Hermes", val url: String = "", val key: String = "", val model: String = "") {
    val configured: Boolean get() = url.isNotBlank() && key.isNotBlank()
    override fun toString() = "ClarkSettings(enabled=$enabled, name=$name, url=$url, model=$model)"
}
@Serializable
data class OpenClawSettings(val enabled: Boolean = true, val url: String = "", val token: String = "", val agentId: String = "",
    val model: String = "", val remote: Boolean = false) {
    val configured: Boolean get() = url.isNotBlank() && token.isNotBlank()
    override fun toString() = "OpenClawSettings(enabled=$enabled, url=$url, agentId=$agentId, model=$model, remote=$remote)"
}
@Serializable
data class PairedComputer(val pairingId: String, val name: String, val address: String, val port: Int = 47800, val token: String = "",
    val mcpToken: String = "", val claudeEnabled: Boolean = true, val codexEnabled: Boolean = true, val exportUntil: Long? = null,
    val version: String = "", val pairedAt: Long = 0, val lastSeenAt: Long? = null) {
    val baseUrl: String get() = "http://$address:$port"
    override fun toString() = "PairedComputer(pairingId=$pairingId, name=$name, address=$address, port=$port)"
}
@Serializable
data class AgentSettings(val defaultAgent: String = "clark", val autoMailActions: Boolean = false, val shortcuts: JsonElement? = null,
    val clark: ClarkSettings = ClarkSettings(), val openclaw: OpenClawSettings = OpenClawSettings(), val computers: List<PairedComputer> = emptyList()) {
    fun mapSecrets(f: (String) -> String): AgentSettings {
        fun s(v: String) = if (v.isEmpty()) v else f(v)
        return copy(clark = clark.copy(key = s(clark.key)), openclaw = openclaw.copy(token = s(openclaw.token)),
            computers = computers.map { it.copy(token = s(it.token), mcpToken = s(it.mcpToken)) })
    }
    fun computer(pairingId: String): PairedComputer? = computers.firstOrNull { it.pairingId == pairingId }
}
class AgentSettingsStore(private val file: File, private val cipher: SecretCipher) {
    private val mutex = Mutex(); private val _settings = MutableStateFlow(load())
    val settings: StateFlow<AgentSettings> = _settings.asStateFlow()
    fun current(): AgentSettings = _settings.value
    private fun load(): AgentSettings = JsonFiles.read(file, AgentSettings.serializer(), AgentSettings())
        .mapSecrets { stored -> if (stored.startsWith(PREFIX)) cipher.decrypt(stored.removePrefix(PREFIX)).orEmpty() else "" }
    suspend fun update(transform: (AgentSettings) -> AgentSettings): AgentSettings = mutex.withLock {
        val next = transform(_settings.value)
        withContext(Dispatchers.IO) { JsonFiles.write(file, AgentSettings.serializer(), next.mapSecrets { PREFIX + cipher.encrypt(it) }) }
        _settings.value = next; next
    }
    /** Changes the shortcuts as they are stored now, so quick changes build on each other instead of on what a page showed. */
    suspend fun changeShortcuts(change: (List<QuickAction>) -> List<QuickAction>): Boolean {
        var fits = true
        update { current ->
            val next = QuickActions.store(change(QuickActions.list(current.shortcuts))); fits = QuickActions.fits(next)
            if (fits) current.copy(shortcuts = next) else current
        }
        return fits
    }
    companion object { const val FILE_NAME = "agents.json"; private const val PREFIX = "enc:" }
}
object QuickActions {
    val ICONS = listOf("sparkle", "mail", "search", "list", "arrow-right", "layers", "clock", "file", "pen", "calendar", "person", "globe", "chart",
        "link", "check", "shield", "info", "x")
    val KEY = Regex("^[a-z0-9]+(?:-[a-z0-9]+)*$"); val RESERVED = setOf("approved", "declined", "skill", "shortcut")
    const val MAX = 40; const val KEY_MAX = 40
    const val LABEL_MAX = 60; const val PROMPT_MAX = 4000
    data class Entry(val key: String, val custom: Boolean = false, val hidden: Boolean = false, val label: String = "", val prompt: String = "",
        val icon: String = "sparkle", val always: Boolean = false)
    private fun text(v: JsonElement?, max: Int): String? = when {
        v == null || v is JsonNull -> ""
        v is JsonPrimitive && v.isString -> v.content.trim().takeIf { it.length <= max }
        else -> null
    }
    private fun str(v: JsonElement?) = (v as? JsonPrimitive)?.takeIf { it.isString }?.content
    /** The stored list, or null for Rukoo's own, also when it breaks a rule, as desktop's storedShortcuts gives way to the defaults. */
    fun entries(stored: JsonElement?): List<Entry>? {
        val list = stored as? JsonArray ?: return null; if (list.size > MAX) return null
        val seen = HashSet<String>()
        return list.map { raw ->
            val e = raw as? JsonObject ?: return null; val key = text(e["key"], KEY_MAX)?.lowercase() ?: return null
            if (!KEY.matches(key) || key in RESERVED || !seen.add(key)) return null
            val custom = (e["custom"] as? JsonPrimitive)?.booleanOrNull == true
            val hidden = e["hidden"]?.let { h -> (h as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull ?: return null } ?: false
            val label = text(e["label"], LABEL_MAX) ?: return null; val prompt = text(e["prompt"], PROMPT_MAX) ?: return null
            if (custom && (label.isEmpty() || prompt.isEmpty())) return null
            Entry(key, custom, hidden, label, prompt, str(e["icon"])?.takeIf { it in ICONS } ?: "sparkle", custom && str(e["when"]) == "always")
        }
    }
    fun stored(entries: List<Entry>): JsonArray = JsonArray(entries.map { e ->
        buildJsonObject {
            put("key", e.key); if (e.custom) put("custom", true)
            if (e.hidden) put("hidden", true)
            if (e.label.isNotEmpty()) put("label", e.label)
            if (e.prompt.isNotEmpty()) put("prompt", e.prompt)
            if (e.custom) { put("icon", e.icon); put("when", if (e.always) "always" else "email") }
        }
    })
    private fun builtIn(key: String) = QuickAction.BUILT_IN.firstOrNull { it.key == key }
    // Rukoo's keep their translated label (null here) unless the user wrote their own.
    private fun make(e: Entry?, base: QuickAction?): QuickAction = if (base == null) requireNotNull(e).let {
        QuickAction(key = it.key, icon = it.icon, prompt = it.prompt, label = it.label, description = it.label, needsEmail = !it.always, custom = true,
            hidden = it.hidden, always = it.always)
    } else base.copy(hidden = e?.hidden == true, label = e?.label?.takeIf { it.isNotEmpty() }, prompt = e?.prompt?.takeIf { it.isNotEmpty() } ?: base.prompt)
    fun list(stored: JsonElement?): List<QuickAction> = build(entries(stored).orEmpty())
    private fun build(entries: List<Entry>): List<QuickAction> {
        val out = mutableListOf<QuickAction>(); val seen = HashSet<String>()
        for (e in entries) {
            if (e.key in seen) continue; val base = builtIn(e.key)
            if (base == null && !(e.custom && e.label.isNotEmpty() && e.prompt.isNotEmpty())) continue; seen += e.key
            out += make(e, base)
        }
        QuickAction.BUILT_IN.forEachIndexed { i, a ->
            if (a.key in seen) return@forEachIndexed; val before = QuickAction.BUILT_IN.take(i).lastOrNull { it.key in seen }
            out.add(if (before != null) out.indexOfFirst { it.key == before.key } + 1 else 0, make(null, a)); seen += a.key
        }
        return out
    }
    fun store(list: List<QuickAction>): JsonArray? {
        val entries = list.map { a ->
            if (a.custom) Entry(a.key, custom = true, hidden = a.hidden, label = a.label.orEmpty(), prompt = a.prompt, icon = a.icon, always = a.always)
            else Entry(a.key, hidden = a.hidden, label = a.label.orEmpty(), prompt = if (a.prompt == builtIn(a.key)?.prompt) "" else a.prompt)
        }
        val plain = entries.size == QuickAction.BUILT_IN.size && entries.zip(QuickAction.BUILT_IN).all { (e, b) -> e == Entry(b.key) }
        return if (plain) null else stored(compact(entries))
    }
    fun fits(stored: JsonArray?): Boolean = stored == null || stored.size <= MAX
    // Within MAX where that keeps the same shortcuts: an unchanged one of Rukoo's can go when list() puts it back in the same place.
    private fun compact(entries: List<Entry>): List<Entry> {
        var out = entries
        for (e in entries) {
            if (out.size <= MAX) break; if (e.custom || e != Entry(e.key)) continue
            val fewer = out - e; if (build(fewer) == build(out)) out = fewer
        }
        return out
    }
    fun edited(a: QuickAction): Boolean = !a.custom && (a.label != null || a.prompt != builtIn(a.key)?.prompt)
    fun move(list: List<QuickAction>, key: String, by: Int): List<QuickAction> {
        val i = list.indexOfFirst { it.key == key }; val j = i + by
        return if (i < 0 || j !in list.indices) list else list.toMutableList().also { java.util.Collections.swap(it, i, j) }
    }
    fun change(list: List<QuickAction>, key: String, change: (QuickAction) -> QuickAction): List<QuickAction> =
        list.map { if (it.key == key) change(it) else it }
    fun rewrite(a: QuickAction, label: String, prompt: String, defaultLabel: String?): QuickAction =
        a.copy(label = label.takeIf { it != defaultLabel }, prompt = prompt)
    fun restore(a: QuickAction): QuickAction = builtIn(a.key)?.let { a.copy(label = null, prompt = it.prompt) } ?: a
    fun custom(key: String, label: String, prompt: String, icon: String, always: Boolean, hidden: Boolean = false): QuickAction =
        make(Entry(key, custom = true, hidden = hidden, label = label, prompt = prompt, icon = icon.takeIf { it in ICONS } ?: "sparkle", always = always), null)
    enum class CommandProblem { BAD, TAKEN }
    fun commandOf(raw: String): String = raw.trim().removePrefix("/").lowercase()
    fun commandProblem(key: String, list: List<QuickAction>, editing: String?): CommandProblem? = when {
        !KEY.matches(key) || key.length > KEY_MAX -> CommandProblem.BAD
        key in RESERVED || builtIn(key) != null || list.any { it.key == key && it.key != editing } -> CommandProblem.TAKEN
        else -> null
    }
    fun chips(list: List<QuickAction>, emailOpen: Boolean, unsubscribe: Boolean): List<QuickAction> =
        list.filter { !it.hidden && it.applies(emailOpen, unsubscribe) }
    fun commands(list: List<QuickAction>, emailOpen: Boolean, unsubscribe: Boolean): List<QuickAction> =
        list.filter { it.key == "triage" || (it.custom && it.always) || it.applies(emailOpen, unsubscribe) }
    fun skillCommands(skills: List<RukooSkill>, list: List<QuickAction>): List<RukooSkill> = skills.filter { s -> list.none { it.key == s.name } }
    /** A message that is exactly `/name` runs that command; `/reply some words` is plain text (panel.js). */
    fun slashName(text: String): String? = Regex("^/([\\w-]+)$").matchEntire(text)?.groupValues?.get(1)?.lowercase()
    private class Words(@param:StringRes val label: Int, @param:StringRes val description: Int)
    private val words = mapOf(
        "reply" to Words(R.string.agents_action_reply_label, R.string.agents_action_reply_description),
        "brief" to Words(R.string.agents_action_brief_label, R.string.agents_action_brief_description),
        "tasks" to Words(R.string.agents_action_tasks_label, R.string.agents_action_tasks_description),
        "team" to Words(R.string.agents_action_team_label, R.string.agents_action_team_description),
        "update" to Words(R.string.agents_action_update_label, R.string.agents_action_update_description),
        "unsubscribe" to Words(R.string.agents_action_unsubscribe_label, R.string.agents_action_unsubscribe_description),
        "summary" to Words(R.string.agents_action_summary_label, R.string.agents_action_summary_description),
        "triage" to Words(R.string.agents_action_triage_label, R.string.agents_action_triage_description),
    )
    @StringRes fun labelRes(key: String) = words[key]?.label
    @StringRes fun descriptionRes(key: String) = words[key]?.description
    fun label(context: Context, action: QuickAction): String = action.label ?: labelRes(action.key)?.let(context::getString) ?: action.key
}
