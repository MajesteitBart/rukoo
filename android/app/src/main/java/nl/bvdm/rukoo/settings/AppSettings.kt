package nl.bvdm.rukoo.settings

import android.app.LocaleManager
import android.content.Context
import android.os.Build
import android.os.LocaleList
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.*
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.*
import nl.bvdm.rukoo.mail.model.SortOrder

enum class ThemeMode { SYSTEM, LIGHT, DARK }
enum class Language(val tag: String?) { SYSTEM(null), EN("en-GB"), NL("nl-NL") }
enum class Density { STANDARD, COMPACT }
/** [wire] is desktop's value in settings.json (swipeRight, swipeLeft). */
enum class SwipeAction(val wire: String) {
    NONE("none"), READ("read"), ARCHIVE("archive"), DELETE("delete"), STAR("star"), MOVE("move"), CATEGORY("category");
    companion object { fun of(wire: String?): SwipeAction? = entries.firstOrNull { it.wire == wire } }
}
data class AppSettings(val theme: ThemeMode = ThemeMode.SYSTEM, val language: Language = Language.SYSTEM, val darkEmails: Boolean = true,
    val swipeActions: Boolean = true, val swipeRight: SwipeAction = SwipeAction.READ, val swipeLeft: SwipeAction = SwipeAction.DELETE,
    val notifyMail: Boolean = true, val notifyAgents: Boolean = true, val notifyChat: Boolean = true,
    val syncMinutes: Int = 5, val defaultAccountId: String? = null, val mcpEnabled: Boolean = false, val mcpPort: Int = DEFAULT_MCP_PORT,
    val density: Density = Density.STANDARD, val sort: SortOrder = SortOrder.DATE_DESC,
    /** RUK-234: "" before the first workspace, "show" after the first one joined or made here, "done" once dismissed. */
    val chatAppsTip: String = "", val chatNotificationsAsked: Boolean = false) {
    companion object { const val DEFAULT_MCP_PORT = 47800 } // Desktop Rukoo's port; Clark's bridge looks for every Rukoo on it (rukoo_bridge.py).
}
/** Per-app language through Android's LocaleManager (API 33+), with the locales of res/xml/locales_config.xml. */
object Locales {
    fun apply(context: Context, language: Language) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return
        val manager = context.getSystemService(LocaleManager::class.java) ?: return
        val wanted = language.tag?.let { LocaleList.forLanguageTags(it) } ?: LocaleList.getEmptyLocaleList()
        if (manager.applicationLocales != wanted) manager.applicationLocales = wanted // The same list again would still restart the activity.
    }
    fun current(context: Context): Language {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return Language.SYSTEM
        val locales = context.getSystemService(LocaleManager::class.java)?.applicationLocales ?: return Language.SYSTEM
        return if (locales.isEmpty) Language.SYSTEM else when (locales[0].language) { "nl" -> Language.NL; "en" -> Language.EN; else -> Language.SYSTEM }
    }
}
private val Context.settingsDataStore: DataStore<Preferences> by preferencesDataStore(name = "settings")
/** [AppSettings] in DataStore Preferences. One key per field; a missing or unknown value reads as the default. */
class SettingsStore(private val store: DataStore<Preferences>) {
    constructor(context: Context) : this(context.applicationContext.settingsDataStore)
    val flow: Flow<AppSettings> = store.data.map(::fromPreferences).distinctUntilChanged()
    suspend fun current(): AppSettings = flow.first()
    suspend fun update(transform: (AppSettings) -> AppSettings): AppSettings {
        var result = AppSettings()
        store.edit { prefs -> result = transform(fromPreferences(prefs)); write(prefs, result) }
        return result
    }
    companion object {
        private val THEME = stringPreferencesKey("theme"); private val LANGUAGE = stringPreferencesKey("language")
        private val DARK_EMAILS = booleanPreferencesKey("dark_emails"); private val SWIPE_ACTIONS = booleanPreferencesKey("swipe_actions")
        private val SWIPE_RIGHT = stringPreferencesKey("swipe_right"); private val SWIPE_LEFT = stringPreferencesKey("swipe_left")
        private val NOTIFY_MAIL = booleanPreferencesKey("notify_mail"); private val NOTIFY_AGENTS = booleanPreferencesKey("notify_agents")
        private val NOTIFY_CHAT = booleanPreferencesKey("notify_chat"); private val SYNC_MINUTES = intPreferencesKey("sync_minutes")
        private val DEFAULT_ACCOUNT = stringPreferencesKey("default_account_id"); private val MCP_ENABLED = booleanPreferencesKey("mcp_enabled")
        private val MCP_PORT = intPreferencesKey("mcp_port"); private val DENSITY = stringPreferencesKey("density")
        private val SORT = stringPreferencesKey("sort"); private val CHAT_APPS_TIP = stringPreferencesKey("chat_apps_tip")
        private val CHAT_NOTIFICATIONS_ASKED = booleanPreferencesKey("chat_notifications_asked")
        private inline fun <reified E : Enum<E>> enumOr(name: String?, default: E): E =
            name?.let { n -> enumValues<E>().firstOrNull { it.name == n } } ?: default
        fun fromPreferences(prefs: Preferences): AppSettings {
            val d = AppSettings()
            return AppSettings(theme = enumOr(prefs[THEME], d.theme), language = enumOr(prefs[LANGUAGE], d.language),
                darkEmails = prefs[DARK_EMAILS] ?: d.darkEmails, swipeActions = prefs[SWIPE_ACTIONS] ?: d.swipeActions,
                swipeRight = SwipeAction.of(prefs[SWIPE_RIGHT]) ?: d.swipeRight, swipeLeft = SwipeAction.of(prefs[SWIPE_LEFT]) ?: d.swipeLeft,
                notifyMail = prefs[NOTIFY_MAIL] ?: d.notifyMail, notifyAgents = prefs[NOTIFY_AGENTS] ?: d.notifyAgents,
                notifyChat = prefs[NOTIFY_CHAT] ?: d.notifyChat, syncMinutes = (prefs[SYNC_MINUTES] ?: d.syncMinutes).coerceIn(0, 24 * 60),
                defaultAccountId = prefs[DEFAULT_ACCOUNT]?.takeIf { it.isNotEmpty() }, mcpEnabled = prefs[MCP_ENABLED] ?: d.mcpEnabled,
                mcpPort = (prefs[MCP_PORT] ?: d.mcpPort).takeIf { it in 1024..65535 } ?: d.mcpPort,
                density = enumOr(prefs[DENSITY], d.density), sort = enumOr(prefs[SORT], SortOrder.DATE_DESC),
                chatAppsTip = prefs[CHAT_APPS_TIP]?.takeIf { it == "show" || it == "done" } ?: d.chatAppsTip,
                chatNotificationsAsked = prefs[CHAT_NOTIFICATIONS_ASKED] ?: d.chatNotificationsAsked)
        }
        fun write(prefs: MutablePreferences, s: AppSettings) {
            prefs[THEME] = s.theme.name; prefs[LANGUAGE] = s.language.name
            prefs[DARK_EMAILS] = s.darkEmails; prefs[SWIPE_ACTIONS] = s.swipeActions
            prefs[SWIPE_RIGHT] = s.swipeRight.wire; prefs[SWIPE_LEFT] = s.swipeLeft.wire
            prefs[NOTIFY_MAIL] = s.notifyMail; prefs[NOTIFY_AGENTS] = s.notifyAgents
            prefs[NOTIFY_CHAT] = s.notifyChat; prefs[SYNC_MINUTES] = s.syncMinutes
            if (s.defaultAccountId == null) prefs.remove(DEFAULT_ACCOUNT) else prefs[DEFAULT_ACCOUNT] = s.defaultAccountId
            prefs[MCP_ENABLED] = s.mcpEnabled; prefs[MCP_PORT] = s.mcpPort
            prefs[DENSITY] = s.density.name; prefs[SORT] = s.sort.name
            if (s.chatAppsTip.isEmpty()) prefs.remove(CHAT_APPS_TIP) else prefs[CHAT_APPS_TIP] = s.chatAppsTip
            prefs[CHAT_NOTIFICATIONS_ASKED] = s.chatNotificationsAsked
        }
    }
}
