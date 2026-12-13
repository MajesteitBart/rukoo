package nl.bvdm.rukoo.ui.settings

import nl.bvdm.rukoo.workspaces.ChatDelivery
import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.*
import android.content.ClipboardManager
import android.content.pm.PackageManager
import android.content.res.Resources
import android.net.Uri
import android.os.*
import android.provider.Settings
import android.text.format.Formatter
import androidx.activity.compose.*
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.StringRes
import androidx.browser.customtabs.CustomTabsIntent
import androidx.compose.animation.*
import androidx.compose.foundation.*
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.selection.*
import androidx.compose.foundation.shape.*
import androidx.compose.foundation.text.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.*
import androidx.compose.ui.res.*
import androidx.compose.ui.semantics.*
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.*
import androidx.compose.ui.text.style.*
import androidx.compose.ui.unit.*
import androidx.compose.ui.window.*
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.net.toUri
import androidx.lifecycle.*
import androidx.lifecycle.compose.*
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.viewmodel.compose.viewModel
import java.io.File
import java.time.*
import java.time.format.*
import java.util.Locale
import kotlinx.coroutines.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.*
import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.json.*
import nl.bvdm.rukoo.AppServices
import nl.bvdm.rukoo.BuildConfig
import nl.bvdm.rukoo.R
import nl.bvdm.rukoo.account.*
import nl.bvdm.rukoo.agents.AgentSettings
import nl.bvdm.rukoo.agents.PairedComputer
import nl.bvdm.rukoo.agents.QuickActions
import nl.bvdm.rukoo.agents.model.*
import nl.bvdm.rukoo.categories.*
import nl.bvdm.rukoo.core.AppLog
import nl.bvdm.rukoo.core.RukooJson
import nl.bvdm.rukoo.core.Tailnet
import nl.bvdm.rukoo.core.recoverUnlessCancelled
import nl.bvdm.rukoo.desktop.*
import nl.bvdm.rukoo.mail.MailEngine
import nl.bvdm.rukoo.mail.MailException
import nl.bvdm.rukoo.mail.model.*
import nl.bvdm.rukoo.mcp.*
import nl.bvdm.rukoo.settings.*
import nl.bvdm.rukoo.settings.Density
import nl.bvdm.rukoo.ui.agent.AgentText
import nl.bvdm.rukoo.ui.agent.text
import nl.bvdm.rukoo.ui.components.*
import nl.bvdm.rukoo.ui.icons.*
import nl.bvdm.rukoo.ui.mail.MailCheckbox
import nl.bvdm.rukoo.ui.mail.rememberMailDates
import nl.bvdm.rukoo.ui.root.*
import nl.bvdm.rukoo.ui.settings.RukooAccountModel.Form
import nl.bvdm.rukoo.ui.settings.RukooAccountModel.FormError
import nl.bvdm.rukoo.ui.settings.SetupModel.PairStep
import nl.bvdm.rukoo.ui.theme.*
import nl.bvdm.rukoo.workspaces.InviteLink
import nl.bvdm.rukoo.workspaces.Workspaces

@Composable @ReadOnlyComposable private fun str(@StringRes id: Int): String = stringResource(id)
@Composable @ReadOnlyComposable private fun str(@StringRes id: Int, vararg args: Any): String = stringResource(id, *args)
object SettingsRoutes {
    const val ACCOUNTS = "accounts"; const val AGENTS = "agents"
    const val PHONE = "phone"; const val NOTIFICATIONS = "notifications"
    const val APPEARANCE = "appearance"; const val LANGUAGE = "language"
    const val ABOUT = "about"; const val ADD_ACCOUNT = "add-account"
    const val GOOGLE = "google"; const val IMAP = "imap:"
    const val PAIR = "pair"; const val IMPORT = "import"
    const val SHORTCUTS = "shortcuts"; const val SHORTCUT = "shortcut:"
    const val RUKOO = "rukoo"; const val RUKOO_SIGNUP = "rukoo-signup"
    const val RUKOO_SIGNIN = "rukoo-signin"; const val RUKOO_RECOVER = "rukoo-recover"
    const val RUKOO_PRIVACY = "rukoo-privacy"; const val CATEGORIES = "categories"
}
class SettingsNav(val push: (String) -> Unit, val pop: () -> Unit, val reset: (String) -> Unit)
@Composable fun SettingsScreen(app: AppViewModel, modifier: Modifier = Modifier) {
    val model: SetupModel = viewModel { SetupModel(app.services) }
    remember { app.takeSettingsStart()?.let(model::setSettingsStack) } // opened on a page (the chat's Edit shortcuts)
    val stack by model.settingsStack.collectAsStateWithLifecycle(); val account = rukooAccountModel(app)
    // Leaving a Rukoo account form drops the link onboarding carried (RUK-234) and ends the form's visit; the stack survives folding.
    LaunchedEffect(stack) {
        if (stack.lastOrNull() != SettingsRoutes.RUKOO_SIGNUP && stack.lastOrNull() != SettingsRoutes.RUKOO_SIGNIN) app.dropCarriedJoin()
        account.pageShown(stack.lastOrNull())
    }
    val pages = rememberSaveableStateHolder() // each page keeps its fields when the layout moves it between panes
    val toast = rememberRkToastState()
    val nav = SettingsNav(push = { route -> model.setSettingsStack(model.settingsStack.value + route) },
        pop = { model.setSettingsStack(model.settingsStack.value.dropLast(1)) }, reset = { route -> model.setSettingsStack(listOf(route)) })
    DisposableEffect(Unit) { onDispose { if (app.state.value.overlay != Overlay.SETTINGS) { model.settingsClosed(); account.pageShown(null) } } }
    val add by model.add.collectAsStateWithLifecycle(); val addedText = add.added?.let { str(R.string.settings_setup_account_added, it.email) }
    val clientText = str(R.string.settings_setup_google_ready)
    LaunchedEffect(add.added, add.clientImported) {
        if (addedText != null) { toast.showToast(addedText); nav.reset(SettingsRoutes.ACCOUNTS) } else if (add.clientImported) toast.showToast(clientText)
        if (add.added != null || add.clientImported) model.consumeAdded()
    }
    CompositionLocalProvider(LocalRkToast provides toast) {
        Box(modifier.background(Rk.colors.bg)) {
            BoxWithConstraints(Modifier.fillMaxSize()) {
                val two = maxWidth >= TwoPaneMinWidth; BackHandler(enabled = stack.size > 1 || (!two && stack.isNotEmpty())) { nav.pop() }
                if (two) {
                    val route = stack.lastOrNull() ?: SettingsRoutes.ACCOUNTS
                    Row(Modifier.fillMaxSize()) {
                        Column(Modifier.width(300.dp).fillMaxHeight()) {
                            SettingsBar(str(R.string.settings_title_short), onBack = app::closeOverlay)
                            SettingsHome(app, selected = stack.firstOrNull() ?: SettingsRoutes.ACCOUNTS, chevrons = false, onOpen = nav.reset)
                        }
                        Hairline(Modifier.fillMaxHeight(), vertical = true)
                        Column(Modifier.weight(1f).fillMaxHeight()) {
                            SettingsBar(routeTitle(route), onBack = if (stack.size > 1) nav.pop else null); Page(app, model, nav, route, pages)
                        }
                    }
                } else {
                    val route = stack.lastOrNull()
                    Column(Modifier.fillMaxSize()) {
                        if (route == null) {
                            SettingsBar(str(R.string.settings_title_short), onBack = app::closeOverlay)
                            SettingsHome(app, selected = null, chevrons = true, onOpen = nav.push)
                        } else { SettingsBar(routeTitle(route), onBack = nav.pop); Page(app, model, nav, route, pages) }
                    }
                }
            }
            RkToastHost(toast, Modifier.align(Alignment.BottomCenter))
        }
    }
}
@Composable private fun SettingsBar(title: String, onBack: (() -> Unit)?) = RkTopBar(title = title, titleStyle = Rk.type.pageTitle,
    navigation = onBack?.let { back -> { RkIconButton(RukooIcons.Back, str(R.string.common_actions_back), onClick = back) } }, background = Rk.colors.bg,
    hairline = false)
@Composable private fun Page(app: AppViewModel, model: SetupModel, nav: SettingsNav, route: String, pages: SaveableStateHolder) {
    val motion = Rk.motion
    AnimatedContent(targetState = route, transitionSpec = { fadeIn(motion.tween(160)) togetherWith fadeOut(motion.tween(100)) },
        label = "settings page") { page ->
        pages.SaveableStateProvider(page) { PageContent(app, model, nav, page) }
    }
}
@Composable private fun PageContent(app: AppViewModel, model: SetupModel, nav: SettingsNav, page: String) {
    when {
        page == SettingsRoutes.ACCOUNTS -> AccountsPage(app, model, nav)
        page == SettingsRoutes.AGENTS -> AgentsPage(app, model, nav)
        page == SettingsRoutes.SHORTCUTS -> ShortcutsPage(app, nav)
        page.startsWith(SettingsRoutes.SHORTCUT) -> ShortcutPage(app, model, nav, page.removePrefix(SettingsRoutes.SHORTCUT))
        page == SettingsRoutes.PHONE -> PhoneToolsPage(app)
        page == SettingsRoutes.NOTIFICATIONS -> NotificationsPage(app)
        page == SettingsRoutes.APPEARANCE -> AppearancePage(app)
        page == SettingsRoutes.LANGUAGE -> LanguagePage(app)
        page == SettingsRoutes.ABOUT -> AboutPage()
        page == SettingsRoutes.RUKOO -> RukooAccountPage(app, nav)
        page == SettingsRoutes.RUKOO_SIGNUP -> RukooFormPage(app, nav, RukooAccountModel.Form.SIGN_UP)
        page == SettingsRoutes.RUKOO_SIGNIN -> RukooFormPage(app, nav, RukooAccountModel.Form.SIGN_IN)
        page == SettingsRoutes.RUKOO_RECOVER -> RukooFormPage(app, nav, RukooAccountModel.Form.RECOVER)
        page == SettingsRoutes.RUKOO_PRIVACY -> RukooPrivacyPage(app)
        page == SettingsRoutes.CATEGORIES -> CategoriesPage(app)
        page == SettingsRoutes.ADD_ACCOUNT -> AddAccountPage(app, model, nav)
        page == SettingsRoutes.GOOGLE -> SettingsPageBody {
            GoogleSetup(model, onPassword = { nav.push(SettingsRoutes.IMAP + "google") }, onPair = { pairOrImport(app, model, nav) },
                modifier = Modifier.padding(top = 12.dp))
        }
        page.startsWith(SettingsRoutes.IMAP) ->
            SettingsPageBody { ImapAccountForm(page.removePrefix(SettingsRoutes.IMAP), model, Modifier.padding(top = 12.dp)) }
        page == SettingsRoutes.PAIR || page == SettingsRoutes.IMPORT -> SettingsPageBody {
            PairComputerFlow(model, onDone = {
                val leave = model.importLeavesSettings; model.resetPair()
                if (leave) app.closeOverlay() else nav.pop() // a first-run import that moved on here is done: the inbox comes next
            }, modifier = Modifier.padding(top = 12.dp))
        }
        else -> AccountsPage(app, model, nav)
    }
}
fun pairOrImport(app: AppViewModel, model: SetupModel, nav: SettingsNav) {
    val computer = app.services.agentSettings.current().computers.maxByOrNull { it.pairedAt }
    if (computer == null) { model.resetPair(); nav.push(SettingsRoutes.PAIR) } else { model.offerImport(computer); nav.push(SettingsRoutes.IMPORT) }
}
private val ROUTE_TITLES = with(SettingsRoutes) {
    mapOf(ACCOUNTS to R.string.settings_groups_accounts, AGENTS to R.string.settings_agents_title, SHORTCUTS to R.string.settings_agents_shortcuts,
        SHORTCUT to R.string.settings_shortcuts_new_title, PHONE to R.string.settings_phone_tools_title,
        NOTIFICATIONS to R.string.settings_general_notifications, APPEARANCE to R.string.settings_appearance_title,
        LANGUAGE to R.string.settings_general_language, ABOUT to R.string.settings_groups_about, ADD_ACCOUNT to R.string.settings_accounts_add,
        GOOGLE to R.string.settings_setup_google_title, PAIR to R.string.settings_pair_title, IMPORT to R.string.settings_import_title,
        RUKOO to R.string.settings_rukoo_title, RUKOO_SIGNUP to R.string.settings_rukoo_sign_up, RUKOO_SIGNIN to R.string.settings_rukoo_sign_in,
        RUKOO_RECOVER to R.string.settings_rukoo_forgot, RUKOO_PRIVACY to R.string.settings_rukoo_privacy, CATEGORIES to R.string.settings_categories_title)
}
@Composable private fun routeTitle(route: String): String = ROUTE_TITLES[route]?.let { str(it) } ?: when {
    route.startsWith(SettingsRoutes.SHORTCUT) -> str(R.string.settings_shortcuts_edit_title)
    route.startsWith(SettingsRoutes.IMAP) ->
        str(R.string.settings_setup_sign_in_title, providerLabel(MailProviders.preset(route.removePrefix(SettingsRoutes.IMAP))))
    else -> str(R.string.settings_title_short)
}
@Composable private fun SettingsHome(app: AppViewModel, selected: String?, chevrons: Boolean, onOpen: (String) -> Unit) {
    val s = app.services; val settings by s.settingsSnapshot.collectAsStateWithLifecycle()
    val accounts by s.mail.accounts.collectAsStateWithLifecycle(); val agentSettings by s.agentSettings.settings.collectAsStateWithLifecycle()
    val agents by s.agents.agents.collectAsStateWithLifecycle(); val mcp by s.mcp.status.collectAsStateWithLifecycle()
    val accountsSummary = if (accounts.size == 1) accounts.first().email
        else pluralStringResource(R.plurals.settings_accounts_count, accounts.size, accounts.size)
    val default = agents.firstOrNull { it.id == agentSettings.defaultAgent }
    val agentsSummary = default?.let { str(R.string.settings_agents_row_desc, it.name, str(agentStateLabel(it.status.state))) }
    val phoneSummary = when {
        !settings.mcpEnabled -> str(R.string.settings_off)
        mcp.running && mcp.address != null -> str(R.string.settings_phone_tools_on_at, mcp.address!!)
        else -> str(R.string.settings_on)
    }
    val notifySummary = when {
        settings.notifyMail && settings.notifyAgents -> str(R.string.settings_notifications_both)
        settings.notifyMail -> str(R.string.settings_notifications_mail)
        settings.notifyAgents -> str(R.string.settings_notifications_agents)
        else -> str(R.string.settings_off)
    }
    @Composable fun Home(route: String, @StringRes title: Int, summary: String?, icon: ImageVector) {
        val on = route == selected
        SettingsRow(str(title), description = summary, modifier = Modifier.background(if (on) Rk.colors.sel else Color.Transparent), leading = { RowIcon(icon,
            if (on) Rk.colors.text else Rk.colors.text2) }, trailing = if (chevrons) ({ SettingsChevron() }) else null, onClick = { onOpen(route) })
    }
    SettingsPageBody(top = 12.dp) {
        SettingsCard { Home(SettingsRoutes.ACCOUNTS, R.string.settings_groups_accounts, accountsSummary, RukooIcons.People) }
        s.account?.let { account -> val status by account.status.collectAsStateWithLifecycle()
            SettingsSection(R.string.settings_groups_sync) {
                Home(SettingsRoutes.RUKOO, R.string.settings_rukoo_title, rukooAccountSummary(status), PanelIcons.Shield)
            }
        }
        GapCard(16.dp) {
            Home(SettingsRoutes.AGENTS, R.string.settings_agents_title, agentsSummary, RukooIcons.Sparkle)
            Home(SettingsRoutes.PHONE, R.string.settings_phone_tools_title, phoneSummary, PanelIcons.Wrench)
        }
        SettingsSection(R.string.settings_groups_general) {
            Home(SettingsRoutes.NOTIFICATIONS, R.string.settings_general_notifications, notifySummary, RukooIcons.Bell)
            Home(SettingsRoutes.APPEARANCE, R.string.settings_appearance_title, themeLabel(settings.theme), PanelIcons.Sliders)
            Home(SettingsRoutes.LANGUAGE, R.string.settings_general_language, languageLabel(settings.language), PanelIcons.Globe)
            s.categories?.let { cats -> val state by cats.state.collectAsStateWithLifecycle()
                Home(SettingsRoutes.CATEGORIES, R.string.settings_general_categories,
                    str(if (state.enabled) R.string.settings_general_categories_on else R.string.settings_general_categories_off), RukooIcons.Inbox)
            }
        }
        GapCard(16.dp) {
            Home(SettingsRoutes.ABOUT, R.string.settings_groups_about, str(R.string.settings_about_version_value, BuildConfig.VERSION_NAME), RukooIcons.Info)
        }
    }
}
private val THEME_LABELS = mapOf(ThemeMode.SYSTEM to R.string.settings_theme_system, ThemeMode.LIGHT to R.string.settings_theme_light,
    ThemeMode.DARK to R.string.settings_theme_dark)
@Composable fun themeLabel(theme: ThemeMode): String = str(THEME_LABELS.getValue(theme))
private val LANGUAGE_LABELS = mapOf(Language.SYSTEM to R.string.settings_language_system, Language.EN to R.string.settings_language_en,
    Language.NL to R.string.settings_language_nl)
@Composable fun languageLabel(language: Language): String = str(LANGUAGE_LABELS.getValue(language))
@Composable fun SettingsPageBody(modifier: Modifier = Modifier, top: Dp = 0.dp, content: @Composable ColumnScope.() -> Unit) {
    Box(modifier.fillMaxSize().verticalScroll(rememberScrollState()), contentAlignment = Alignment.TopCenter) {
        Column(Modifier.widthIn(max = 720.dp).fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 48.dp)) {
            if (top > 0.dp) Spacer(Modifier.height(top)) // [top]: the gap most pages open with
            content()
        }
    }
}
@Composable private fun SettingsSection(@StringRes title: Int, content: @Composable () -> Unit) { SectionTitle(str(title)); SettingsCard(content = content) }
@Composable private fun GapCard(gap: Dp, content: @Composable () -> Unit) { Spacer(Modifier.height(gap)); SettingsCard(content = content) }
@Composable private fun SettingsResRow(@StringRes title: Int, @StringRes help: Int? = null, value: String? = null, leading: (@Composable () -> Unit)? = null,
    trailing: (@Composable () -> Unit)? = null, enabled: Boolean = true, titleColor: Color = Rk.colors.text, onClick: (() -> Unit)? = null) =
    SettingsRow(str(title), description = help?.let { str(it) }, value = value, leading = leading, trailing = trailing, onClick = onClick, enabled = enabled,
        titleColor = titleColor)
@Composable private fun SettingsResSwitch(@StringRes title: Int, @StringRes help: Int, checked: Boolean, enabled: Boolean = true, onChange: (Boolean) -> Unit) =
    SettingsSwitchRow(str(title), description = str(help), checked = checked, enabled = enabled, onCheckedChange = onChange)
@Composable fun AgentGroupTitle(name: String, product: String?) =
    Row(Modifier.padding(start = 4.dp, top = 18.dp, bottom = 6.dp, end = 4.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        EllipsizedText(name, Rk.type.text12.semibold, Rk.colors.text3, Modifier.weight(1f, fill = false))
        if (product != null) Text(product, style = Rk.type.text12, color = Rk.colors.text3.copy(alpha = 0.75f), maxLines = 1)
    }
@Composable fun SettingsIntro(text: String, modifier: Modifier = Modifier) {
    Text(text, modifier.padding(start = 4.dp, end = 4.dp, top = 10.dp, bottom = 2.dp), style = Rk.type.text12_5, color = Rk.colors.text2)
}
enum class NoteTone { INFO, WARN, OK, ERROR }
@Composable fun NoteBox(text: String, modifier: Modifier = Modifier, tone: NoteTone = NoteTone.INFO, selectable: Boolean = false) {
    val c = Rk.colors
    val (icon, tint) = when (tone) {
        NoteTone.INFO -> PanelIcons.Info to c.text3
        NoteTone.WARN -> PanelIcons.Shield to c.warn
        NoteTone.OK -> PanelIcons.Check to c.ok
        NoteTone.ERROR -> PanelIcons.X to c.danger
    }
    Row(modifier.fillMaxWidth().rkSurface(null, Rk.shapes.card, c.chip).padding(horizontal = 12.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        RkIcon(icon, null, Modifier.padding(top = 1.dp), size = 16.dp, tint = tint)
        val body: @Composable () -> Unit = { Text(text, style = Rk.type.text13, color = if (tone == NoteTone.ERROR) c.text else c.text2) }
        if (selectable) SelectionContainer { body() } else body()
    }
}
@Composable fun ErrorLine(text: String, modifier: Modifier = Modifier) { Text(text, modifier, style = Rk.type.text13, color = Rk.colors.danger) }
@Composable fun StatusLine(label: String, tone: DotTone, modifier: Modifier = Modifier, detail: String? = null, pulsing: Boolean = false,
    note: String? = null) {
    SpacedColumn(2.dp, modifier) {
        CenteredRow(gap = 8.dp) { StatusDot(tone, size = 8.dp, pulsing = pulsing); EllipsizedText(label, Rk.type.text13, Rk.colors.text, maxLines = 2) }
        if (!note.isNullOrBlank()) Text(note, Modifier.padding(start = 16.dp), style = Rk.type.text12_5, color = Rk.colors.text2)
        if (!detail.isNullOrBlank()) {
            SelectionContainer { Text(detail, Modifier.padding(start = 16.dp), style = Rk.type.mono, color = Rk.colors.text3, maxLines = 3,
                overflow = TextOverflow.Ellipsis) }
        }
    }
}
data class Choice<T>(val value: T, val label: String, val hint: String? = null)
@Composable fun <T> ChoiceSheet(title: String, choices: List<Choice<T>>, selected: T?, onSelect: (T) -> Unit, onDismiss: () -> Unit) =
    RkBottomSheet(onDismissRequest = onDismiss, title = title) {
        for (choice in choices) SheetRow(choice.label, hint = choice.hint, checked = choice.value == selected, onClick = { onSelect(choice.value); dismiss() })
    }
@Composable fun RowIcon(icon: ImageVector, tint: Color = Rk.colors.text2) { RkIcon(icon, null, size = 18.dp, tint = tint) }
@Composable fun AddIcon() { RkIcon(RukooIcons.Plus, null, size = 18.dp, tint = Rk.colors.ok) }
/** The interface locale, for dates: the app's language, not the system's. */
@Composable fun currentLocale(): Locale = LocalConfiguration.current.locales[0] ?: Locale.getDefault()
fun formatDate(ms: Long, locale: Locale): String =
    DateTimeFormatter.ofLocalizedDate(FormatStyle.SHORT).withLocale(locale).format(Instant.ofEpochMilli(ms).atZone(ZoneId.systemDefault()))
fun formatTime(ms: Long, locale: Locale): String = DateTimeFormatter.ofPattern("HH:mm", locale).format(Instant.ofEpochMilli(ms).atZone(ZoneId.systemDefault()))
private val STATE_LABELS = mapOf(AgentState.READY to R.string.settings_agent_status_ready, AgentState.OFFLINE to R.string.settings_agent_status_offline,
    AgentState.UNCONFIGURED to R.string.settings_agent_status_unconfigured, AgentState.DISABLED to R.string.settings_agent_status_disabled,
    AgentState.MISSING to R.string.settings_agent_status_missing, AgentState.UNAUTHORIZED to R.string.settings_agent_status_unauthorized,
    AgentState.UNKNOWN to R.string.settings_agent_status_unknown, AgentState.CHECKING to R.string.settings_agent_status_checking)
@StringRes fun agentStateLabel(state: AgentState): Int = STATE_LABELS.getValue(state)
fun agentStateTone(state: AgentState): DotTone = when (state) {
    AgentState.READY -> DotTone.READY
    AgentState.CHECKING -> DotTone.BUSY
    AgentState.OFFLINE, AgentState.UNAUTHORIZED -> DotTone.OFFLINE
    else -> DotTone.MUTED
}
fun hostState(state: String): AgentState = AgentState.entries.firstOrNull { it.name.equals(state.replace("-", ""), ignoreCase = true) } ?: AgentState.UNKNOWN
/** Copies a token marked sensitive, kept out of the clipboard preview and keyboard suggestions (dudan SettingsScreen.kt:680-686). */
fun copySensitive(context: Context, label: String, text: String) {
    val clip = ClipData.newPlainText(label, text)
    val key = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) ClipDescription.EXTRA_IS_SENSITIVE else "android.content.extra.IS_SENSITIVE"
    clip.description.extras = PersistableBundle().apply { putBoolean(key, true) }; context.getSystemService(ClipboardManager::class.java)?.setPrimaryClip(clip)
}
fun openWebPage(context: Context, url: String): Boolean =
    runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, url.toUri()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }.isSuccess
object AgentUrls {
    fun normalize(raw: String): String = raw.trim().trimEnd('/')
    fun isValid(raw: String): Boolean {
        val url = normalize(raw); if (url.isEmpty()) return true
        val scheme = url.substringBefore("://", "").lowercase()
        return (scheme == "http" || scheme == "https") && UrlHosts.host(url) != null && url.none { it.isWhitespace() }
    }
    /** True for an `http://` address outside the tailnet, where the API key would travel in clear text. */
    fun isInsecureRemote(raw: String): Boolean {
        val url = normalize(raw)
        if (!url.lowercase().startsWith("http://")) return false
        val host = UrlHosts.host(url) ?: return false; if (host == "localhost" || host == "10.0.2.2" || UrlHosts.isLoopback(url)) return false
        if (':' in host) return !host.startsWith("fd7a:115c:a1e0:")
        if (host.endsWith(".ts.net") || !host.contains('.')) return false
        val parts = host.split('.').map { it.toIntOrNull() }
        return !(parts.size == 4 && parts.all { it != null && it in 0..255 } && parts[0] == 100 && parts[1]!! in 64..127)
    }
    /** OpenClaw's agent id as the gateway takes it in `openclaw/<agentId>` (config.js OPENCLAW_AGENT); empty is the default agent. */
    fun isValidOpenClawAgent(raw: String): Boolean = raw.isEmpty() || Regex("^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$").matches(raw)
}
object GoogleClientFile {
    class Invalid : Exception("This file does not contain a Google OAuth client.")
    fun parse(text: String): GoogleClient? {
        val root = runCatching { RukooJson.parseToJsonElement(text) as? JsonObject }.getOrNull() ?: return null
        val section = (root["installed"] as? JsonObject) ?: (root["web"] as? JsonObject) ?: root
        fun field(name: String) = (section[name] as? JsonPrimitive)?.takeIf { it.isString }?.content?.trim().orEmpty()
        val id = field("client_id"); val secret = field("client_secret")
        return if (id.isEmpty() || secret.isEmpty()) null else GoogleClient(id, secret)
    }
}
object ErrorTexts {
    private val PAIR_ERRORS = with(DesktopErrors) {
        mapOf(INVALID_ADDRESS to R.string.settings_pair_error_address, INVALID_CODE to R.string.settings_pair_error_code,
            WRONG_CODE to R.string.settings_pair_error_wrong_code, EXPIRED to R.string.settings_pair_error_expired,
            RATE_LIMITED to R.string.settings_pair_error_rate_limited,
            UNKNOWN_COMPUTER to R.string.settings_pair_error_unknown_computer, PROTOCOL to R.string.settings_pair_error_protocol)
    }
    private val PAIR_ERRORS_WHERE = mapOf(DesktopErrors.OFFLINE to R.string.settings_pair_error_offline,
        DesktopErrors.NOT_ENABLED to R.string.settings_pair_error_not_enabled)
    private val PAIR_ERRORS_WHO = mapOf(DesktopErrors.FULL to R.string.settings_pair_error_full,
        DesktopErrors.EXPORT_CLOSED to R.string.settings_pair_error_export_closed, DesktopErrors.UNAUTHORIZED to R.string.settings_pair_error_unauthorized)
    fun of(res: Resources, error: Throwable, address: String? = null, name: String? = null): String {
        val where = address?.takeIf { it.isNotBlank() } ?: name.orEmpty(); val who = name?.takeIf { it.isNotBlank() } ?: where
        return when (error) {
            is DesktopException -> PAIR_ERRORS_WHERE[error.code]?.let { res.getString(it, where) }
                ?: PAIR_ERRORS_WHO[error.code]?.let { res.getString(it, who) } ?: res.getString(PAIR_ERRORS[error.code] ?: R.string.settings_pair_error_unknown)
            is GoogleClientFile.Invalid -> res.getString(R.string.settings_google_invalid_client)
            is MailException -> if (error.code == MailEngine.UNSUPPORTED) res.getString(R.string.settings_google_unsupported)
                else error.message?.takeIf { it.isNotBlank() } ?: res.getString(R.string.settings_error_generic)
            else -> res.getString(R.string.settings_error_generic)
        }
    }
}
@Composable fun errorText(error: Throwable, address: String? = null, name: String? = null): String {
    LocalConfiguration.current // read so a language change recomposes the text
    return ErrorTexts.of(LocalContext.current.resources, error, address, name)
}
object NotificationPermission {
    private const val REQUEST = 4713
    fun granted(context: Context): Boolean = Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU ||
        ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
    fun shouldAsk(sdk: Int, granted: Boolean, wanted: Boolean): Boolean = sdk >= Build.VERSION_CODES.TIRAMISU && !granted && wanted
    /** Asks without a registered launcher: the screen that asks may be gone before the answer comes (setup closes once an account exists). */
    fun ask(context: Context, wanted: Boolean): Boolean {
        val activity = context.activity() ?: return false; if (activity.isFinishing || activity.isChangingConfigurations) return false
        if (!shouldAsk(Build.VERSION.SDK_INT, granted(activity), wanted)) return true
        ActivityCompat.requestPermissions(activity, arrayOf(Manifest.permission.POST_NOTIFICATIONS), REQUEST)
        return true
    }
    private tailrec fun Context.activity(): Activity? = when (this) {
        is Activity -> this
        is ContextWrapper -> baseContext.activity()
        else -> null
    }
}
@Composable fun NotificationsPage(app: AppViewModel) {
    val s = app.services; val context = LocalContext.current
    val scope = rememberCoroutineScope(); val settings by s.settingsSnapshot.collectAsStateWithLifecycle()
    val needsPermission = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
    var granted by remember { mutableStateOf(NotificationPermission.granted(context)) }; var asked by remember { mutableStateOf(false) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(lifecycle) { lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) { granted = NotificationPermission.granted(context) } }
    val request = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok -> granted = ok; asked = true }
    // Turning a notification on is when it needs the permission: Android asks once, then only its settings can.
    fun turnedOn() {
        if (!asked && NotificationPermission.shouldAsk(Build.VERSION.SDK_INT, granted, wanted = true)) request.launch(Manifest.permission.POST_NOTIFICATIONS)
    }
    @Composable fun NotificationSwitch(title: Int, help: Int, checked: Boolean, update: AppSettings.(Boolean) -> AppSettings) =
        SettingsSwitchRow(str(title), description = str(help), checked = checked,
            onCheckedChange = { on -> scope.launch { s.settings.update { it.update(on) } }; if (on) turnedOn() })
    SettingsPageBody(top = 12.dp) {
        SettingsCard {
            if (needsPermission && !granted) {
                SettingsResRow(R.string.settings_notifications_allow, R.string.settings_notifications_allow_help, leading = { RowIcon(RukooIcons.Bell,
                    Rk.colors.warn) }, onClick = { if (asked) openNotificationSettings(context) else request.launch(Manifest.permission.POST_NOTIFICATIONS) })
            }
            NotificationSwitch(R.string.settings_notifications_new_mail, R.string.settings_notifications_new_mail_help,
                settings.notifyMail) { copy(notifyMail = it) }
            NotificationSwitch(R.string.settings_notifications_agents_row, R.string.settings_notifications_agents_help,
                settings.notifyAgents) { copy(notifyAgents = it) }
            // Team chat's switch, only where Chat shows (contract §3.1, §3.10).
            val chatState = s.workspaces?.state?.collectAsStateWithLifecycle()?.value
            val chatAvailable = chatState?.available == true
            if (chatAvailable) NotificationSwitch(R.string.settings_general_chat_notifications, R.string.settings_general_chat_notifications_help,
                settings.notifyChat) { copy(notifyChat = it) }
            val push = s.chatPush
            val pushState = push?.state?.collectAsStateWithLifecycle()?.value
            if (push != null && pushState != null && chatAvailable && settings.notifyChat && DeliveryTexts.shows(pushState.delivery)) {
                // A distributor installed or removed while Rukoo was in the background shows when the page comes back.
                // Returning from the distributor's own app, as after ACTION_REQUIRED, tries a failed registration again.
                LaunchedEffect(lifecycle) { lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) { push.check(force = true) } }
                DeliveryRow(push, pushState)
            }
            // How soon a message notifies with Rukoo in the background: Android's battery setting, and Phone tools.
            // It shows with the switch on or off, while someone is signed in; its line says what the switch's state means.
            if (BatteryTexts.showUnderChat(chatAvailable, signedIn = chatState?.signedIn == true)) {
                val phoneTools = s.mcp.status.collectAsStateWithLifecycle().value.running
                val instant = pushState?.delivery as? ChatDelivery.Instant
                BatteryRow(
                    BatteryPlace.TeamChat,
                    phoneTools = phoneTools,
                    notifyChat = settings.notifyChat,
                    pushThrough = instant?.let { distributorLabel(context, it.distributor) },
                    pushEmbedded = instant?.distributor == context.packageName,
                )
            }
        }
        GapCard(10.dp) {
            SettingsResRow(R.string.settings_notifications_system, R.string.settings_notifications_system_help) { openNotificationSettings(context) }
        }
    }
}
private fun openNotificationSettings(context: Context) {
    val intent = Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName)
    runCatching { context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
}
@Composable fun AppearancePage(app: AppViewModel) {
    val s = app.services; val scope = rememberCoroutineScope()
    val settings by s.settingsSnapshot.collectAsStateWithLifecycle(); var sheet by remember { mutableStateOf<String?>(null) }
    val densityLabel = str(if (settings.density == Density.COMPACT) R.string.settings_density_compact else R.string.settings_density_standard)
    fun change(transform: (AppSettings) -> AppSettings) { scope.launch { s.settings.update(transform) } }
    SettingsPageBody(top = 12.dp) {
        SettingsCard {
            SettingsResRow(R.string.settings_general_theme, value = themeLabel(settings.theme)) { sheet = "theme" }
            SettingsResRow(R.string.settings_general_density, value = densityLabel) { sheet = "density" }
            SettingsResSwitch(R.string.settings_general_dark_emails, R.string.settings_general_dark_emails_help,
                settings.darkEmails) { on -> change { it.copy(darkEmails = on) } }
            SettingsResSwitch(R.string.settings_general_swipe, R.string.settings_general_swipe_help,
                settings.swipeActions) { on -> change { it.copy(swipeActions = on) } }
            if (settings.swipeActions) {
                SettingsResRow(R.string.settings_swipe_right, value = swipeLabel(settings.swipeRight)) { sheet = "swipeRight" }
                SettingsResRow(R.string.settings_swipe_left, value = swipeLabel(settings.swipeLeft)) { sheet = "swipeLeft" }
            }
        }
    }
    when (sheet) {
        "swipeRight", "swipeLeft" -> {
            val right = sheet == "swipeRight"
            ChoiceSheet(str(if (right) R.string.settings_swipe_right else R.string.settings_swipe_left),
                choices = SwipeAction.entries.map { Choice(it, swipeLabel(it)) }, selected = if (right) settings.swipeRight else settings.swipeLeft,
                onSelect = { a -> change { if (right) it.copy(swipeRight = a) else it.copy(swipeLeft = a) } }, onDismiss = { sheet = null })
        }
        "theme" -> ChoiceSheet(str(R.string.settings_general_theme), choices = listOf(ThemeMode.DARK, ThemeMode.LIGHT, ThemeMode.SYSTEM).map { Choice(it,
            themeLabel(it)) }, selected = settings.theme, onSelect = { mode -> change { it.copy(theme = mode) } }, onDismiss = { sheet = null })
        "density" -> ChoiceSheet(str(R.string.settings_general_density), choices = listOf(
            Choice(Density.STANDARD, str(R.string.settings_density_standard), str(R.string.settings_density_standard_hint)),
            Choice(Density.COMPACT, str(R.string.settings_density_compact), str(R.string.settings_density_compact_hint)),
        ), selected = settings.density, onSelect = { d -> change { it.copy(density = d) } }, onDismiss = { sheet = null })
    }
}
@Composable fun LanguagePage(app: AppViewModel) {
    val s = app.services; val scope = rememberCoroutineScope()
    val settings by s.settingsSnapshot.collectAsStateWithLifecycle()
    SettingsPageBody {
        SettingsIntro(str(R.string.settings_general_language_help)); Spacer(Modifier.height(12.dp))
        SettingsCard {
            for (language in listOf(Language.SYSTEM, Language.EN, Language.NL)) {
                val on = settings.language == language
                SettingsRow(languageLabel(language), trailing = if (on) ({ RowIcon(RukooIcons.Check, Rk.colors.accent) }) else null,
                    onClick = { scope.launch { s.settings.update { it.copy(language = language) } } })
            }
        }
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) { Spacer(Modifier.height(10.dp)); NoteBox(str(R.string.settings_language_old_android)) }
    }
}
internal data class License(val name: String, val license: String, val url: String, val text: String? = null)

/** The libraries the About page lists, in the order it lists them. */
internal val LICENSES = listOf(
    License("Rukoo Mail", "MIT", "https://github.com/MajesteitBart/rukoo"),
    License("Inter", "SIL Open Font License 1.1", "https://github.com/rsms/inter"),
    License("JetBrains Mono", "SIL Open Font License 1.1", "https://github.com/JetBrains/JetBrainsMono"),
    License("Beautiful UI", "MIT", "https://www.beautifului.dev"),
    License("dudan", "MIT", "https://github.com/MajesteitBart/dudan"),
    License("Angus Mail", "EPL 2.0 or GPL 2.0 with Classpath Exception", "https://eclipse-ee4j.github.io/angus-mail/"),
    License("jsoup", "MIT", "https://jsoup.org/license"),
    License("commonmark-java", "BSD 2-Clause", "https://github.com/commonmark/commonmark-java"),
    License("autolink-java", "MIT", "https://github.com/robinst/autolink-java"),
    License("OkHttp", "Apache 2.0", "https://square.github.io/okhttp/"),
    License("Bouncy Castle", "MIT", "https://www.bouncycastle.org/about/license/"),
    License("UnifiedPush connector", "Apache 2.0", "https://codeberg.org/UnifiedPush/android-connector"),
    License("Tink", "Apache 2.0", "https://github.com/tink-crypto/tink-java"),
    License("AndroidX, Jetpack Compose, Kotlin", "Apache 2.0", "https://developer.android.com/jetpack/androidx"),
) + listOfNotNull(
    // UnifiedPush's embedded FCM distributor, in builds that have it (-Prukoo.fcm=off leaves it out). Its Maven POM for
    // 3.1.0 says Apache 2.0, but the LICENSE file in its repository at tag 3.1.0 is the LGPL 2.1, so Rukoo treats it as
    // LGPL 2.1: the About page shows that license's text and links to the library's source at that tag.
    License(
        "UnifiedPush embedded FCM distributor 3.1.0",
        "LGPL 2.1",
        "https://codeberg.org/UnifiedPush/android-embedded_fcm_distributor/src/tag/3.1.0",
        text = "licenses/LGPL-2.1.txt",
    ).takeIf { BuildConfig.EMBEDDED_FCM },
)

/** Version, what the app stores on this phone, and the open-source licenses. */
@Composable fun AboutPage() {
    val context = LocalContext.current
    var shown by remember { mutableStateOf<License?>(null) }
    val size by produceState<Long?>(null) { value = withContext(Dispatchers.IO) { folderSize(context.dataDir) + folderSize(context.externalCacheDir) } }
    SettingsPageBody(top = 12.dp) {
        SettingsCard {
            SettingsResRow(R.string.app_name, R.string.settings_about_tagline,
                trailing = { SettingsTrailingValue(BuildConfig.VERSION_NAME + if (BuildConfig.DEBUG) " (debug)" else "") })
            SettingsResRow(R.string.settings_about_storage, R.string.settings_about_storage_help,
                trailing = { SettingsTrailingValue(size?.let { Formatter.formatShortFileSize(context, it) } ?: "…") })
        }
        SettingsSection(R.string.settings_about_licenses) {
            for (l in LICENSES) {
                SettingsRow(
                    title = l.name,
                    description = l.license,
                    trailing = { RowIcon(if (l.text != null) RukooIcons.ChevronRight else PanelIcons.ArrowOut, Rk.colors.text3) },
                    onClick = { if (l.text != null) shown = l else openWebPage(context, l.url) },
                )
            }
        }
    }
    shown?.let { l -> LicenseSheet(l, onDismiss = { shown = null }) }
}

/**
 * A license text written for 80 columns, as paragraphs a phone wraps itself: the lines of each paragraph joined. The
 * file in the app stays as the library ships it.
 */
internal fun reflow(text: String): String =
    text.replace("\r\n", "\n").split(Regex("\n\\s*\n")).joinToString("\n\n") { paragraph ->
        paragraph.lines().map { it.trim() }.filter { it.isNotEmpty() }.joinToString(" ")
    }.trim()

/** A license text bundled with the app, and the library's source. */
@Composable
private fun LicenseSheet(license: License, onDismiss: () -> Unit) {
    val context = LocalContext.current
    val text by produceState<String?>(null, license.text) {
        value = withContext(Dispatchers.IO) {
            runCatching { reflow(context.assets.open(license.text!!).bufferedReader().use { it.readText() }) }.getOrNull()
        }
    }
    RkBottomSheet(onDismissRequest = onDismiss, title = license.name) {
        SheetRow(
            label = str(R.string.settings_about_license_source),
            icon = PanelIcons.ArrowOut,
            hint = license.license,
            onClick = { openWebPage(context, license.url) },
        )
        Text(
            text.orEmpty(),
            style = Rk.type.text12_5.tabular,
            color = Rk.colors.text2,
            modifier = Modifier.heightIn(max = 520.dp).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 8.dp),
        )
    }
}

private fun folderSize(dir: File?): Long = dir?.walkBottomUp()?.filter { it.isFile }?.sumOf { it.length() } ?: 0L
private val SWIPE_LABELS = mapOf(SwipeAction.NONE to R.string.settings_actions_none, SwipeAction.READ to R.string.settings_actions_read,
    SwipeAction.ARCHIVE to R.string.settings_actions_archive, SwipeAction.DELETE to R.string.settings_actions_delete,
    SwipeAction.STAR to R.string.settings_actions_star, SwipeAction.MOVE to R.string.settings_actions_move,
    SwipeAction.CATEGORY to R.string.settings_actions_category)
@Composable private fun swipeLabel(a: SwipeAction): String = str(SWIPE_LABELS.getValue(a))
enum class BatteryPlace { PhoneTools, TeamChat }
object BatteryTexts {
    @StringRes fun value(unrestricted: Boolean): Int =
        if (unrestricted) R.string.settings_phone_tools_battery_unrestricted else R.string.settings_phone_tools_battery_optimized
    @StringRes fun help(place: BatteryPlace, samsung: Boolean, phoneTools: Boolean, notifyChat: Boolean = true, push: Boolean = false, embedded: Boolean = false): Int = when (place) {
        BatteryPlace.PhoneTools -> if (samsung) R.string.settings_phone_tools_battery_help else R.string.settings_phone_tools_battery_help_other
        BatteryPlace.TeamChat -> when {
            !notifyChat -> R.string.settings_notifications_chat_battery_help_off
            push && embedded -> R.string.settings_notifications_chat_battery_help_fcm
            push -> R.string.settings_notifications_chat_battery_help_push
            phoneTools -> R.string.settings_notifications_chat_battery_help_phone_tools
            else -> R.string.settings_notifications_chat_battery_help
        }
    }
    /** Shown under Team chat while someone is signed in: signed out, nothing checks for messages, so its line would promise what can't happen. */
    fun showUnderChat(chatAvailable: Boolean, signedIn: Boolean): Boolean = chatAvailable && signedIn
}
@Composable fun BatteryRow(place: BatteryPlace, phoneTools: Boolean = false, notifyChat: Boolean = true, pushThrough: String? = null, pushEmbedded: Boolean = false) {
    val context = LocalContext.current; val lifecycle = LocalLifecycleOwner.current.lifecycle
    var unrestricted by remember { mutableStateOf(isUnrestricted(context)) }
    LaunchedEffect(lifecycle) { lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) { unrestricted = isUnrestricted(context) } }
    SettingsRow(str(R.string.settings_phone_tools_battery_row), description = BatteryTexts.help(place, isSamsung(), phoneTools, notifyChat, pushThrough != null, pushEmbedded).let { res ->
            if (pushThrough != null && res == R.string.settings_notifications_chat_battery_help_push) str(res, pushThrough) else str(res)
        },
        value = str(BatteryTexts.value(unrestricted)), leading = { RowIcon(PanelIcons.Bolt) }, onClick = { openBatterySettings(context) })
}
private fun isUnrestricted(context: Context): Boolean =
    context.getSystemService(PowerManager::class.java)?.isIgnoringBatteryOptimizations(context.packageName) == true
private fun isSamsung(): Boolean = Build.MANUFACTURER.equals("samsung", ignoreCase = true)
@SuppressLint("BatteryLife") private fun openBatterySettings(context: Context) {
    val uri = "package:${context.packageName}".toUri()
    for (intent in listOf(Intent("android.settings.VIEW_ADVANCED_POWER_USAGE_DETAIL", uri), Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, uri))) {
        if (runCatching { context.startActivity(intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }.isSuccess) return
    }
}
fun categoryColor(hex: String): Color = runCatching { Color(android.graphics.Color.parseColor(hex)) }.getOrDefault(Color(0xFFFF5D73))
private fun errorRes(e: Throwable): Int = when ((e as? CategoryException)?.code) {
    "too_many" -> R.string.categories_errors_too_many
    "need_name" -> R.string.categories_errors_need_name
    "last" -> R.string.categories_errors_last
    else -> R.string.settings_error_generic
}
@Composable fun categoryErrorText(e: Throwable): String =
    if ((e as? CategoryException)?.code == "too_many") str(R.string.categories_errors_too_many, Categories.MAX_CATEGORIES) else str(errorRes(e))
@Composable fun CategoryDot(color: String, modifier: Modifier = Modifier, size: Dp = 10.dp) =
    Box(modifier.size(size).background(categoryColor(color), CircleShape))
@Composable fun CategoriesPage(app: AppViewModel) {
    val cats = app.services.categories ?: return; val state by cats.state.collectAsStateWithLifecycle()
    val activity by cats.activity.collectAsStateWithLifecycle(); val toast = LocalRkToast.current
    val res = LocalContext.current.resources; val scope = rememberCoroutineScope()
    var editing by remember { mutableStateOf<Category?>(null) }; var adding by remember { mutableStateOf(false) }
    var unsureSheet by remember { mutableStateOf(false) }; var keyDialog by remember { mutableStateOf(false) }
    var forget by remember { mutableStateOf<String?>(null) }
    fun attempt(block: () -> Unit) { try { block() } catch (e: Exception) { toast.showError(res.getString(errorRes(e), Categories.MAX_CATEGORIES)) } }
    val nameOf = { id: String? -> state.categories.firstOrNull { it.id == id }?.name.orEmpty() }
    SettingsPageBody(top = 12.dp) {
        SettingsCard { SettingsResSwitch(R.string.settings_categories_on, R.string.settings_categories_on_help,
            state.enabled) { on -> attempt { cats.setEnabled(on) } } }
        SettingsText(str(if (state.signedIn) R.string.settings_categories_sync else R.string.settings_categories_sync_local))
        if (state.enabled) {
            SettingsSection(R.string.settings_categories_list) {
                state.categories.forEachIndexed { i, c ->
                    CategoryRow(c, muted = c.id in state.muted, canUp = i > 0, canDown = i < state.categories.size - 1, onEdit = { editing = c }) { by ->
                        val ids = state.categories.map { it.id }.toMutableList(); val j = i + by
                        if (j in ids.indices) { ids[i] = ids[j].also { ids[j] = ids[i] }; attempt { cats.reorder(ids) } }
                    }
                }
                if (state.categories.size < state.limit) SettingsResRow(R.string.settings_categories_add, leading = { AddIcon() }, onClick = { adding = true })
            }
            SettingsText(str(R.string.settings_categories_list_help)); Spacer(Modifier.height(10.dp))
            SettingsCard { SettingsResRow(R.string.settings_categories_unsure, value = nameOf(state.unsure)) { unsureSheet = true } }
            SectionTitle(str(R.string.settings_categories_sorting)); SettingsText(str(R.string.settings_categories_rules), top = 0.dp)
            GapCard(10.dp) {
                val error = state.jev.error?.let {
                    str(when (it) {
                        "key" -> R.string.settings_categories_jev_error_key
                        "busy" -> R.string.settings_categories_jev_error_busy
                        else -> R.string.settings_categories_jev_error_network
                    })
                }
                SettingsSwitchRow(str(R.string.settings_categories_jev),
                    description = str(R.string.settings_categories_jev_help) + (error?.let { "\n$it" } ?: ""), checked = state.jev.on, onCheckedChange = { on ->
                        if (on && !state.jev.hasKey) {
                            toast.showToast(res.getString(R.string.settings_categories_need_key)); keyDialog = true
                        } else cats.setJev(on = on)
                    })
                SettingsResRow(R.string.settings_categories_key,
                    value = str(if (state.jev.hasKey) R.string.settings_categories_key_set else R.string.settings_categories_key_missing)) { keyDialog = true }
            }
            SettingsText(str(R.string.settings_categories_jev_shares)); Spacer(Modifier.height(10.dp))
            SettingsCard {
                SettingsRow(str(R.string.settings_categories_again), description = if (activity.running) str(R.string.categories_activity_progress,
                    activity.done, activity.total) else str(R.string.settings_categories_again_help), onClick = {
                        scope.launch {
                            val count = runCatching { cats.sortAgain() }.getOrDefault(0)
                            toast.showToast(res.getQuantityString(R.plurals.settings_categories_again_done, count, count))
                        }
                    })
            }
            if (state.senders.isNotEmpty()) SettingsSection(R.string.settings_categories_senders) {
                for (s in state.senders) {
                    SettingsRow(s.address, description = str(R.string.settings_categories_sender_help, nameOf(s.category)),
                        onClick = { forget = s.address })
                }
            }
        }
    }
    if (adding || editing != null) {
        val c = editing
        // With notifications off for all new mail, a category's switch would change nothing you can see.
        val settings by app.services.settingsSnapshot.collectAsStateWithLifecycle()
        CategoryDialog(category = c, canDelete = state.categories.size > 1, notify = c == null || c.id !in state.muted, notifyAllowed = settings.notifyMail,
            onDismiss = { adding = false; editing = null }, onSave = { name, description, color, inbox, notify ->
                // A preset keeps following the language until its text is changed.
                val nameEdit = if (c?.preset != null && name == c.name && !c.customName) TextEdit.Keep
                    else if (name.isEmpty()) TextEdit.Reset else TextEdit.To(name)
                val descriptionEdit = if (c?.preset != null && description == c.description && !c.customDescription) TextEdit.Keep
                    else if (description.isEmpty()) TextEdit.Reset else TextEdit.To(description)
                cats.saveCategory(c?.id, nameEdit, descriptionEdit, color, inbox = inbox, notify = notify)
            },
            onRestore = { inbox, notify -> c?.let { attempt { cats.saveCategory(it.id, TextEdit.Reset, TextEdit.Reset, inbox = inbox, notify = notify) } } },
            onDelete = { c?.let { attempt { cats.removeCategory(it.id) } } })
    }
    if (unsureSheet) ChoiceSheet(str(R.string.settings_categories_unsure), choices = state.categories.map { Choice(it.id, it.name) }, selected = state.unsure,
        onSelect = { id -> attempt { cats.setUnsure(id) } }, onDismiss = { unsureSheet = false })
    if (keyDialog) {
        KeyDialog(hasKey = state.jev.hasKey, onDismiss = { keyDialog = false }, onRemove = { keyDialog = false; cats.setJev(on = false, removeKey = true) },
            onSave = { key -> keyDialog = false; cats.setJev(on = true, key = key) })
    }
    forget?.let { address ->
        ConfirmDialog(str(R.string.settings_categories_sender_remove, address), text = str(R.string.settings_categories_sender_remove_help),
            confirmLabel = str(R.string.common_actions_delete), danger = true, onDismiss = { forget = null },
            onConfirm = { forget = null; cats.forgetSender(address) })
    }
}
@Composable private fun CategoryRow(c: Category, muted: Boolean, canUp: Boolean, canDown: Boolean, onEdit: () -> Unit, onMove: (Int) -> Unit) {
    CenteredRow(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(end = 6.dp)) {
        CenteredRow(Modifier.weight(1f).heightIn(min = 56.dp).rkClickable(Rk.shapes.control, onClick = onEdit)
            .padding(start = 16.dp, end = 8.dp, top = 10.dp, bottom = 10.dp), gap = 12.dp) {
            CategoryDot(c.color)
            SpacedColumn(2.dp, Modifier.weight(1f)) {
                CenteredRow {
                    EllipsizedText(c.name, Rk.type.text13_5.medium, Rk.colors.text, Modifier.weight(1f, fill = false))
                    if (!c.inbox) {
                        Spacer(Modifier.size(6.dp)); RkIcon(RukooIcons.EyeOff, str(R.string.mailbox_categories_hidden), size = 14.dp, tint = Rk.colors.text3)
                    }
                }
                if (c.description.isNotEmpty()) EllipsizedText(c.description, Rk.type.text12_5, Rk.colors.text2, maxLines = 2)
            }
            if (muted) RkIcon(RukooIcons.BellOff, str(R.string.settings_categories_notify_off), size = 16.dp, tint = Rk.colors.text3)
        }
        RkIconButton(RukooIcons.Up, str(R.string.settings_categories_up), onClick = { onMove(-1) }, enabled = canUp)
        RkIconButton(RukooIcons.Down, str(R.string.settings_categories_down), onClick = { onMove(1) }, enabled = canDown)
    }
}
@OptIn(ExperimentalLayoutApi::class)
@Composable private fun CategoryDialog(category: Category?, canDelete: Boolean, notify: Boolean, notifyAllowed: Boolean, onDismiss: () -> Unit,
    onSave: (name: String, description: String, color: String, inbox: Boolean, notify: Boolean) -> Unit, onRestore: (inbox: Boolean, notify: Boolean) -> Unit,
    onDelete: () -> Unit) {
    val c = Rk.colors
    var name by remember { mutableStateOf(category?.name.orEmpty()) }; var description by remember { mutableStateOf(category?.description.orEmpty()) }
    var color by remember { mutableStateOf(category?.color ?: Categories.COLORS[0]) }; var inbox by remember { mutableStateOf(category?.inbox != false) }
    var notifies by remember { mutableStateOf(notify) }; var error by remember { mutableStateOf<Throwable?>(null) }
    var confirmDelete by remember { mutableStateOf(false) }; val needName = remember { CategoryException("need_name") }
    Dialog(onDismissRequest = onDismiss) {
        val shape = Rk.shapes.window
        SpacedColumn(14.dp, Modifier.popIn(140).widthIn(max = 480.dp).fillMaxWidth().rkSurface(Rk.elevation.overlay, shape, c.raised)
            .border(1.dp, c.border, shape).verticalScroll(rememberScrollState()).padding(start = 20.dp, end = 20.dp, top = 20.dp, bottom = 16.dp)) {
            Text(str(if (category != null) R.string.settings_categories_edit_title else R.string.settings_categories_new_title),
                style = Rk.type.dialogTitle, color = c.text)
            RkTextField(name, { name = it.take(40) }, label = str(R.string.settings_categories_name),
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences))
            RkTextField(description, { description = it.take(400) }, label = str(R.string.settings_categories_description),
                help = str(R.string.settings_categories_description_help), singleLine = false, minLines = 3, maxLines = 6,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences))
            CenteredRow(gap = 12.dp) {
                Text(str(R.string.settings_categories_color), style = Rk.type.text13, color = c.text2)
                FlowRow(Modifier.selectableGroup(), horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    for (value in Categories.COLORS) {
                        val on = value.equals(color, ignoreCase = true)
                        Box(Modifier.size(36.dp).selectable(on, role = Role.RadioButton, interactionSource = null, indication = null) { color = value }
                            .semantics { contentDescription = value }, contentAlignment = Alignment.Center) {
                            Box(Modifier.size(24.dp).then(if (on) Modifier.border(2.dp, categoryColor(value), CircleShape) else Modifier.border(1.dp, c.border,
                                CircleShape)).padding(if (on) 4.dp else 1.dp).background(categoryColor(value), CircleShape))
                        }
                    }
                }
            }
            DialogSwitch(str(R.string.settings_categories_inbox), str(R.string.settings_categories_inbox_help), checked = inbox,
                onCheckedChange = { inbox = it })
            DialogSwitch(str(R.string.settings_categories_notify),
                str(if (notifyAllowed) R.string.settings_categories_notify_help else R.string.settings_categories_notify_blocked),
                checked = notifies, onCheckedChange = { notifies = it }, enabled = notifyAllowed)
            error?.let { ErrorLine(categoryErrorText(it)) }
            FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (category != null && canDelete) RkLinkButton(str(R.string.common_actions_delete), { confirmDelete = true }, color = c.danger)
                if (category?.preset != null && (category.customName || category.customDescription)) {
                    RkLinkButton(str(R.string.settings_categories_restore), { onRestore(inbox, notifies); onDismiss() })
                }
                Spacer(Modifier.weight(1f)); RkButton(str(R.string.common_actions_cancel), onDismiss, kind = RkButtonKind.SECONDARY)
                RkButton(str(if (category != null) R.string.common_actions_save else R.string.common_actions_add), {
                    if (name.isBlank() && category?.preset == null) error = needName
                    else try { onSave(name.trim(), description.trim(), color, inbox, notifies); onDismiss() } catch (e: Exception) { error = e }
                }, kind = RkButtonKind.PRIMARY)
            }
        }
    }
    if (confirmDelete && category != null) {
        ConfirmDialog(str(R.string.settings_categories_delete_title, category.name), text = str(R.string.settings_categories_delete_help),
            confirmLabel = str(R.string.common_actions_delete), danger = true, onDismiss = { confirmDelete = false },
            onConfirm = { confirmDelete = false; onDelete(); onDismiss() })
    }
}
@Composable private fun DialogSwitch(title: String, help: String, checked: Boolean, onCheckedChange: (Boolean) -> Unit, enabled: Boolean = true) {
    val shape = Rk.shapes.control
    CenteredRow(Modifier.fillMaxWidth().clip(shape).toggleable(value = checked, enabled = enabled, role = Role.Switch, interactionSource = null,
        indication = Rk.indication(shape), onValueChange = onCheckedChange).padding(vertical = 4.dp), gap = 12.dp) {
        SpacedColumn(2.dp, Modifier.weight(1f)) {
            Text(title, style = Rk.type.text13_5.medium, color = Rk.colors.text); Text(help, style = Rk.type.text12_5, color = Rk.colors.text2)
        }
        RkSwitch(checked, null, enabled = enabled)
    }
}
@Composable private fun KeyDialog(hasKey: Boolean, onDismiss: () -> Unit, onRemove: () -> Unit, onSave: (String) -> Unit) {
    var key by remember { mutableStateOf("") }
    ConfirmDialog(str(R.string.settings_categories_key_prompt), text = str(R.string.settings_categories_jev_shares),
        confirmLabel = str(R.string.common_actions_save), confirmEnabled = key.isNotBlank(), onDismiss = onDismiss,
        onConfirm = { if (key.isNotBlank()) onSave(key.trim()) }) {
        RkTextField(key, { key = it }, password = true, mono = true, keyboardOptions = KeyboardOptions(autoCorrectEnabled = false))
        if (hasKey) Row(Modifier.fillMaxWidth()) { RkLinkButton(str(R.string.settings_categories_key_remove), onRemove, color = Rk.colors.danger) }
    }
}
@Composable fun AgentsPage(app: AppViewModel, model: SetupModel, nav: SettingsNav) {
    val s = app.services; val stored by s.agentSettings.settings.collectAsStateWithLifecycle()
    val agents by s.agents.agents.collectAsStateWithLifecycle(); val scope = rememberCoroutineScope()
    var defaultSheet by remember { mutableStateOf(false) }; val computers = stored.computers.associate { it.pairingId to it.name }
    SettingsPageBody {
        SettingsIntro(str(R.string.settings_agents_help)); SectionTitle(str(R.string.settings_groups_general))
        SettingsCard {
            val default = agents.firstOrNull { it.id == stored.defaultAgent }
            SettingsResRow(R.string.settings_agents_default, value = default?.let { agentLabel(it, computers) } ?: str(R.string.settings_agents_default_none)) {
                defaultSheet = true
            }
            SettingsResRow(R.string.settings_agents_shortcuts, R.string.settings_agents_shortcuts_help,
                trailing = { SettingsChevron() }, onClick = { nav.push(SettingsRoutes.SHORTCUTS) })
            SettingsResSwitch(R.string.settings_agents_auto_mail, R.string.settings_agents_auto_mail_help, stored.autoMailActions) { on ->
                scope.launch { s.agentSettings.update { it.copy(autoMailActions = on) } }
            }
        }
        for (id in listOf(AgentIds.CLARK, AgentIds.OPENCLAW)) key(id) { RemoteAgentCard(app, model, id, stored, agents.firstOrNull { it.id == id }?.status) }
        ComputersCard(model, stored.computers, agents, nav)
    }
    if (defaultSheet) ChoiceSheet(str(R.string.settings_agents_default),
        choices = agents.filter { it.enabled }.map { Choice(it.id, agentLabel(it, computers), str(agentStateLabel(it.status.state))) },
        selected = stored.defaultAgent, onSelect = { id -> scope.launch { s.agentSettings.update { it.copy(defaultAgent = id) } } },
        onDismiss = { defaultSheet = false })
}
@Composable private fun agentLabel(agent: AgentDescriptor, computers: Map<String, String>): String {
    val where = AgentText.place(agent, computers)?.text() ?: return agent.name
    return "${agent.name} $where"
}
@Composable private fun AgentStatusRow(status: AgentStatus?, testing: Boolean) {
    val shown = if (testing) AgentStatus(AgentState.CHECKING) else status ?: AgentStatus(AgentState.CHECKING)
    val label = if (testing) str(R.string.settings_agents_testing) else str(agentStateLabel(shown.state))
    StatusLine(label = label, tone = agentStateTone(shown.state), detail = shown.detail.takeIf { shown.state != AgentState.READY }, pulsing = testing,
        modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp))
}
private data class RemoteFields(val url: String, val secret: String, val model: String, val name: String = "", val agent: String = "") {
    override fun toString() = "RemoteFields(redacted)"
    companion object {
        fun from(settings: AgentSettings, hermes: Boolean) = if (hermes) with(settings.clark) { RemoteFields(url, key, model, name = name) }
            else with(settings.openclaw) { RemoteFields(url, token, model, agent = agentId) }
    }
    fun applyTo(settings: AgentSettings, hermes: Boolean): AgentSettings {
        val address = AgentUrls.normalize(url)
        return if (hermes) settings.copy(clark = settings.clark.copy(name = name.trim().ifBlank { "Hermes" }, url = address, key = secret.trim(),
            model = model.trim()))
        else settings.copy(openclaw = settings.openclaw.copy(url = address, token = secret.trim(), agentId = agent.trim(), model = model.trim()))
    }
}
@Composable private fun RemoteAgentCard(app: AppViewModel, setup: SetupModel, id: String, stored: AgentSettings, status: AgentStatus?) {
    val hermes = id == AgentIds.CLARK; val scope = rememberCoroutineScope()
    val toast = LocalRkToast.current; val saved = str(R.string.settings_agents_saved)
    val storage = app.services.agentSettings; val base = RemoteFields.from(stored, hermes)
    val prefix = SetupModel.DRAFT_AGENT + "$id:"; remember(base) { setup.rebaseDrafts(prefix, base) }
    var form by rememberDraft(setup, prefix + "fields", base) { base }
    var badUrl by remember { mutableStateOf(false) }; var badAgent by remember { mutableStateOf(false) }
    var testing by remember { mutableStateOf(false) }; var tested by remember { mutableStateOf<AgentStatus?>(null) }
    suspend fun save(): Boolean {
        badUrl = !AgentUrls.isValid(form.url); badAgent = !hermes && !AgentUrls.isValidOpenClawAgent(form.agent.trim())
        if (badUrl || badAgent) return false
        form = RemoteFields.from(storage.update { form.applyTo(it, hermes) }, hermes)
        tested = null
        return true
    }
    @Composable fun pick(hermesRes: Int, openClawRes: Int) = str(if (hermes) hermesRes else openClawRes)
    val title = if (hermes) base.name.ifBlank { "Hermes" } else "OpenClaw"
    AgentGroupTitle(title, if (hermes) str(R.string.settings_agents_product_hermes) else null)
    SettingsCard {
        AgentStatusRow(tested ?: status, testing)
        SettingsSwitchRow(str(R.string.settings_agents_enabled, title), checked = if (hermes) stored.clark.enabled else stored.openclaw.enabled,
            onCheckedChange = { on ->
                scope.launch { storage.update { if (hermes) it.copy(clark = it.clark.copy(enabled = on))
                    else it.copy(openclaw = it.openclaw.copy(enabled = on)) } }
            })
        SpacedColumn(14.dp, Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 16.dp)) {
            if (hermes) RkTextField(form.name, { form = form.copy(name = it) }, label = str(R.string.settings_agents_name), placeholder = "Hermes")
            RkTextField(form.url, { form = form.copy(url = it); badUrl = false },
                label = pick(R.string.settings_agents_url, R.string.settings_agents_gateway_url),
                placeholder = if (hermes) "http://100.64.0.1:8642" else "http://100.64.0.2:18789",
                error = if (badUrl) str(R.string.settings_agents_bad_url) else null,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false))
            if (AgentUrls.isInsecureRemote(form.url)) {
                NoteBox(pick(R.string.settings_agents_insecure_url, R.string.settings_agents_insecure_url_token), tone = NoteTone.WARN)
            }
            RkTextField(form.secret, { form = form.copy(secret = it) }, password = true,
                label = pick(R.string.settings_agents_key, R.string.settings_agents_token),
                placeholder = pick(R.string.settings_agents_key_placeholder, R.string.settings_agents_token_placeholder),
                showPasswordLabel = pick(R.string.settings_agents_key_show, R.string.settings_agents_token_show),
                hidePasswordLabel = pick(R.string.settings_agents_key_hide, R.string.settings_agents_token_hide),
                help = if (form.secret.isNotEmpty() && form.secret == base.secret) {
                    pick(R.string.settings_agents_key_stored, R.string.settings_agents_token_stored)
                } else null)
            if (!hermes) {
                RkTextField(form.agent, { form = form.copy(agent = it); badAgent = false }, label = str(R.string.settings_agents_openclaw_agent),
                    placeholder = str(R.string.settings_agents_openclaw_agent_hint),
                    error = if (badAgent) str(R.string.settings_agents_bad_agent) else null, keyboardOptions = KeyboardOptions(autoCorrectEnabled = false))
            }
            RkTextField(form.model, { form = form.copy(model = it) }, label = str(R.string.settings_agents_model),
                placeholder = if (hermes) str(R.string.settings_agents_optional) else str(R.string.settings_agents_model_hint, "openai/gpt-5.4"))
            val dirty = form != base
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End), verticalAlignment = Alignment.CenterVertically) {
                if (testing) Spinner(size = 14.dp)
                RkButton(str(R.string.settings_agents_test_connection), {
                    scope.launch {
                        if (form != base && !save()) return@launch
                        testing = true
                        try {
                            tested = recoverUnlessCancelled({ AgentStatus(AgentState.UNKNOWN, it.message.orEmpty()) }) { app.services.agents.test(id) }
                        } finally { testing = false }
                    }
                }, kind = RkButtonKind.SECONDARY, enabled = !testing)
                // Filled only while this card has edits: the page holds two cards and one filled button.
                RkButton(str(R.string.common_actions_save), { scope.launch { if (save()) toast.showToast(saved) } },
                    kind = if (dirty) RkButtonKind.PRIMARY else RkButtonKind.DEFAULT, enabled = dirty && !testing)
            }
        }
    }
}
@Composable private fun ComputersCard(model: SetupModel, computers: List<PairedComputer>, agents: List<AgentDescriptor>, nav: SettingsNav) {
    val hellos by model.hellos.collectAsStateWithLifecycle(); val testing by model.testingComputers.collectAsStateWithLifecycle()
    var open by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(computers.map { it.pairingId }) { computers.forEach { model.refreshHello(it.pairingId) } }
    val locale = currentLocale(); AgentGroupTitle(str(R.string.settings_computers_title), str(R.string.settings_computers_product))
    SettingsCard {
        if (computers.isEmpty()) SettingsResRow(R.string.settings_computers_empty, R.string.settings_computers_empty_help, enabled = true)
        for (c in computers) {
            val claude = agents.firstOrNull { it.id == AgentIds.computer(c.pairingId, ComputerProgram.CLAUDE) }
            val codex = agents.firstOrNull { it.id == AgentIds.computer(c.pairingId, ComputerProgram.CODEX) }
            val seen = c.lastSeenAt?.let { str(R.string.settings_computers_last_seen, formatDate(it, locale), formatTime(it, locale)) }
                ?: str(R.string.settings_computers_never_seen)
            SettingsRow(c.name, description = listOfNotNull(computerStatus(hellos[c.pairingId], claude, codex, c.pairingId in testing),
                seen).joinToString("\n"), leading = { RowIcon(PanelIcons.Terminal) }, onClick = { open = c.pairingId })
        }
        SettingsResRow(R.string.settings_computers_pair, R.string.settings_computers_pair_help,
            leading = { AddIcon() }, onClick = { model.resetPair(); nav.push(SettingsRoutes.PAIR) })
    }
    computers.firstOrNull { it.pairingId == open }?.let { c -> ComputerSheet(model, c, hellos[c.pairingId], nav, onDismiss = { open = null }) }
}
@Composable private fun computerStatus(state: SetupModel.HelloUi?, claude: AgentDescriptor?, codex: AgentDescriptor?, testing: Boolean): String? {
    val hello = state?.hello; val error = state?.error
    val refused = when ((error as? DesktopException)?.code) {
        DesktopErrors.UNAUTHORIZED -> str(R.string.settings_computers_removed_there)
        DesktopErrors.NOT_ENABLED -> str(R.string.settings_computers_off_there)
        else -> null
    }
    return when {
        refused != null -> refused
        testing -> str(R.string.settings_agents_testing)
        claude != null && codex != null ->
            "Claude Code: ${str(agentStateLabel(claude.status.state))} · Codex: ${str(agentStateLabel(codex.status.state))}"
        hello != null -> "Claude Code: ${hostAgentLabel(hello.agents["claude"])} · Codex: ${hostAgentLabel(hello.agents["codex"])}"
        error != null -> str(if ((error as? DesktopException)?.code == DesktopErrors.OFFLINE) R.string.settings_agent_status_offline
            else R.string.settings_agent_status_unknown)
        state?.loading == true -> str(R.string.settings_server_checking)
        else -> null
    }
}
@Composable private fun hostAgentLabel(info: HostAgentInfo?): String = when {
    info == null -> str(R.string.settings_agent_status_unknown)
    !info.enabled -> str(R.string.settings_agent_status_disabled)
    else -> str(agentStateLabel(hostState(info.state)))
}
@Composable private fun ComputerSheet(model: SetupModel, c: PairedComputer, state: SetupModel.HelloUi?, nav: SettingsNav, onDismiss: () -> Unit) {
    var confirm by remember { mutableStateOf(false) }; val toast = LocalRkToast.current
    val forgotten = str(R.string.settings_computers_forgotten, c.name)
    val open = state?.hello?.exportUntil != null || (state?.hello == null && c.exportUntil != null)
    RkBottomSheet(onDismissRequest = onDismiss, title = c.name) {
        SheetRow(str(R.string.settings_import_from_computer),
            hint = if (open) str(R.string.settings_computers_export_open) else str(R.string.settings_computers_export_again, c.name),
            icon = RukooIcons.Download, onClick = { model.offerImport(c); nav.push(SettingsRoutes.IMPORT); dismiss() })
        SheetRow(str(R.string.settings_computers_check), hint = "http://${c.address}:${c.port}" + if (c.version.isNotBlank()) " · Rukoo ${c.version}" else "",
            icon = RukooIcons.Sync, onClick = { model.testComputer(c.pairingId); dismiss() })
        SheetDivider(); SheetRow(str(R.string.settings_computers_forget), icon = RukooIcons.Trash, danger = true, onClick = { confirm = true })
    }
    if (confirm) ConfirmDialog(str(R.string.settings_computers_forget_title, c.name), text = str(R.string.settings_computers_forget_help, c.name),
        confirmLabel = str(R.string.settings_computers_forget_ok), danger = true, onDismiss = { confirm = false },
        onConfirm = { confirm = false; onDismiss(); model.forget(c.pairingId) { toast.showToast(forgotten) } })
}
@Composable fun ShortcutsPage(app: AppViewModel, nav: SettingsNav) {
    val s = app.services; val stored by s.agentSettings.settings.collectAsStateWithLifecycle()
    val list = remember(stored.shortcuts) { QuickActions.list(stored.shortcuts) }; val scope = rememberCoroutineScope()
    val toast = LocalRkToast.current; var reset by remember { mutableStateOf(false) }
    val tooMany = str(R.string.settings_shortcuts_too_many, QuickActions.MAX); val resetDone = str(R.string.settings_shortcuts_reset_done)
    // Each change applies to the list as stored then, so two quick taps don't undo each other.
    fun save(change: (List<QuickAction>) -> List<QuickAction>) { scope.launch { if (!s.agentSettings.changeShortcuts(change)) toast.showToast(tooMany) } }
    SettingsPageBody {
        SettingsIntro(str(R.string.settings_shortcuts_help))
        SettingsCard {
            list.forEachIndexed { i, a ->
                ShortcutRow(a, first = i == 0, last = i == list.lastIndex, onEdit = { nav.push(SettingsRoutes.SHORTCUT + a.key) },
                    onMove = { by -> save { QuickActions.move(it, a.key, by) } },
                    onShow = { on -> save { QuickActions.change(it, a.key) { x -> x.copy(hidden = !on) } } })
            }
            SettingsResRow(R.string.settings_shortcuts_add, leading = { AddIcon() },
                onClick = { if (list.size >= QuickActions.MAX) toast.showToast(tooMany) else nav.push(SettingsRoutes.SHORTCUT) })
        }
        GapCard(16.dp) { SettingsResRow(R.string.settings_shortcuts_reset, R.string.settings_shortcuts_reset_help) { reset = true } }
    }
    if (reset) ConfirmDialog(str(R.string.settings_shortcuts_reset_title), text = str(R.string.settings_shortcuts_reset_confirm),
        confirmLabel = str(R.string.settings_shortcuts_reset_ok), onDismiss = { reset = false },
        onConfirm = { reset = false; scope.launch { s.agentSettings.update { it.copy(shortcuts = null) }; toast.showToast(resetDone) } })
}
@Composable private fun ShortcutRow(a: QuickAction, first: Boolean, last: Boolean, onEdit: () -> Unit, onMove: (Int) -> Unit, onShow: (Boolean) -> Unit) {
    val c = Rk.colors; val name = AgentText.actionLabel(a).text()
    val desc = listOfNotNull(a.slash, shortcutWhen(a), if (QuickActions.edited(a)) str(R.string.settings_shortcuts_edited) else null).joinToString(" · ")
    val show = str(R.string.settings_shortcuts_show, name)
    SettingsRow(name, description = desc, titleColor = if (a.hidden) c.text3 else c.text,
        leading = { RowIcon(PanelIcons.named(a.icon), tint = if (a.hidden) c.text3 else c.text2) }, trailing = {
            CenteredRow {
                RkIconButton(RukooIcons.Up, str(R.string.settings_shortcuts_move_up, name), onClick = { onMove(-1) }, size = RkIconButtonSize.SMALL,
                    enabled = !first)
                RkIconButton(RukooIcons.Down, str(R.string.settings_shortcuts_move_down, name), onClick = { onMove(1) }, size = RkIconButtonSize.SMALL,
                    enabled = !last)
                Spacer(Modifier.size(8.dp)); RkSwitch(!a.hidden, onShow, Modifier.semantics { contentDescription = show })
            }
        }, onClick = onEdit)
}
@Composable private fun shortcutWhen(a: QuickAction): String = str(when {
    a.custom -> if (a.always) R.string.settings_shortcuts_when_always else R.string.settings_shortcuts_when_email
    a.needsUnsubscribe -> R.string.settings_shortcuts_when_newsletter
    a.needsEmail -> R.string.settings_shortcuts_when_email
    else -> R.string.settings_shortcuts_when_no_email
})
private enum class Field { LABEL, KEY, PROMPT }
private const val DRAFT_SHORTCUT = "shortcut:"
@OptIn(ExperimentalLayoutApi::class) @Composable fun ShortcutPage(app: AppViewModel, model: SetupModel, nav: SettingsNav, key: String) {
    val s = app.services; val context = LocalContext.current
    val scope = rememberCoroutineScope(); val toast = LocalRkToast.current
    val stored by s.agentSettings.settings.collectAsStateWithLifecycle(); val list = remember(stored.shortcuts) { QuickActions.list(stored.shortcuts) }
    val editing = list.firstOrNull { it.key == key }; val fresh = key.isEmpty()
    var leaving by remember { mutableStateOf(false) } // set while a save leaves the page, which itself renames or deletes the shortcut
    if (!fresh && editing == null) {
        if (!leaving) LaunchedEffect(Unit) { nav.pop() } // gone while open (Restore Rukoo's shortcuts, an import)
        return
    }
    val custom = fresh || editing!!.custom; val defaultLabel = editing?.takeIf { !it.custom }?.let { QuickActions.labelRes(it.key) }?.let(context::getString)
    val k = DRAFT_SHORTCUT + key + ":"
    // A new shortcut starts again once the list changed (it was added); an edit once its shortcut changed.
    val base = listOf(editing, if (fresh) stored.shortcuts else null)
    remember(base) { model.rebaseDrafts(k, base) }
    var label by rememberDraft(model, k + "label", base) { editing?.let { QuickActions.label(context, it) }.orEmpty() }
    var command by rememberDraft(model, k + "key", base) { editing?.key.orEmpty() }
    var prompt by rememberDraft(model, k + "prompt", base) { editing?.prompt.orEmpty() }
    var icon by rememberDraft(model, k + "icon", base) { editing?.icon ?: "sparkle" }
    var always by rememberDraft(model, k + "always", base) { editing?.always ?: false }
    var error by remember { mutableStateOf<Pair<Field, String>?>(null) }; var whenSheet by remember { mutableStateOf(false) }
    val needLabel = str(R.string.settings_shortcuts_need_label); val needPrompt = str(R.string.settings_shortcuts_need_prompt)
    val badCommand = str(R.string.settings_shortcuts_bad_command); val saved = str(R.string.settings_agents_saved)
    val tooMany = str(R.string.settings_shortcuts_too_many, QuickActions.MAX)
    val whenEmail = str(R.string.settings_shortcuts_when_email_option); val whenAlways = str(R.string.settings_shortcuts_when_always_option)
    // [change] applies to the list as stored at the save; [taken] names a command in use by then, and the page stays with that error.
    fun finish(change: (List<QuickAction>) -> List<QuickAction>, message: String, taken: () -> String? = { null }) {
        if (leaving) return
        leaving = true
        scope.launch {
            val fits = s.agentSettings.changeShortcuts(change); val conflict = taken()
            if (!fits || conflict != null) {
                leaving = false
                if (conflict != null) error = Field.KEY to context.getString(R.string.settings_shortcuts_taken_command, conflict) else toast.showToast(tooMany)
                return@launch
            }
            model.clearDrafts(k); toast.showToast(message)
            nav.pop()
        }
    }
    fun submit() {
        val l = label.trim(); val p = prompt.trim()
        if (l.isEmpty()) return run { error = Field.LABEL to needLabel }
        if (p.isEmpty()) return run { error = Field.PROMPT to needPrompt }
        if (!custom) return finish({ QuickActions.change(it, key) { a -> QuickActions.rewrite(a, l, p, defaultLabel) } }, saved)
        val name = QuickActions.commandOf(command)
        when (QuickActions.commandProblem(name, list, editing?.key)) {
            QuickActions.CommandProblem.BAD -> return run { error = Field.KEY to badCommand }
            QuickActions.CommandProblem.TAKEN -> return run { error = Field.KEY to context.getString(R.string.settings_shortcuts_taken_command, name) }
            null -> Unit
        }
        // A command another shortcut took since the check (an import) leaves the list as it is, and says so.
        var taken = false
        val takenNow = { now: List<QuickAction> -> now.any { it.key == name && it.key != editing?.key }.also { taken = it } }
        if (editing == null) {
            if (list.size >= QuickActions.MAX) return toast.showToast(tooMany)
            finish({ now -> if (takenNow(now)) now else now + QuickActions.custom(name, l, p, icon, always) },
                context.getString(R.string.settings_shortcuts_added, l)) {
                name.takeIf { taken }
            }
        } else {
            finish({ now -> if (takenNow(now)) now else QuickActions.change(now, key) { QuickActions.custom(name, l, p, icon, always, hidden = it.hidden) } },
                saved) {
                name.takeIf { taken }
            }
        }
    }
    fun errorFor(field: Field) = error?.takeIf { it.first == field }?.second
    SettingsPageBody(top = 12.dp) {
        SettingsCard {
            SpacedColumn(14.dp, Modifier.fillMaxWidth().padding(16.dp)) {
                RkTextField(label, { label = it.take(QuickActions.LABEL_MAX); error = null }, label = str(R.string.settings_shortcuts_label),
                    error = errorFor(Field.LABEL), keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences))
                RkTextField(if (custom) command else "/$command", { command = it.take(QuickActions.KEY_MAX + 1); error = null },
                    label = str(R.string.settings_shortcuts_command), placeholder = str(R.string.settings_shortcuts_command_placeholder),
                    help = str(if (custom) R.string.settings_shortcuts_command_help else R.string.settings_shortcuts_command_fixed),
                    error = errorFor(Field.KEY), mono = true, enabled = custom, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri,
                    autoCorrectEnabled = false, capitalization = KeyboardCapitalization.None))
            }
        }
        if (custom) GapCard(16.dp) {
            SettingsResRow(R.string.settings_shortcuts_when, value = if (always) whenAlways else whenEmail) { whenSheet = true }
            SpacedColumn(10.dp, Modifier.fillMaxWidth().padding(16.dp)) {
                Text(str(R.string.settings_shortcuts_icon), style = Rk.type.text13_5.medium, color = Rk.colors.text)
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    for (name in QuickActions.ICONS) IconChoice(name, name == icon) { icon = name }
                }
            }
        }
        GapCard(16.dp) {
            Column(Modifier.fillMaxWidth().padding(16.dp)) {
                RkTextField(prompt, { prompt = it.take(QuickActions.PROMPT_MAX); error = null }, label = str(R.string.settings_shortcuts_prompt),
                    help = str(if (custom) R.string.settings_shortcuts_prompt_help else R.string.settings_shortcuts_prompt_help_builtin),
                    error = errorFor(Field.PROMPT), singleLine = false, minLines = 6,
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences))
            }
        }
        Spacer(Modifier.height(16.dp))
        CenteredRow(Modifier.fillMaxWidth(), gap = 8.dp) {
            when {
                editing != null && editing.custom -> RkButton(str(R.string.common_actions_delete),
                    onClick = { finish({ now -> now.filterNot { it.key == key } }, saved) }, kind = RkButtonKind.DANGER)
                editing != null && QuickActions.edited(editing) -> RkButton(str(R.string.settings_shortcuts_restore),
                    onClick = { finish({ QuickActions.change(it, key, QuickActions::restore) }, saved) }, kind = RkButtonKind.SECONDARY)
            }
            Spacer(Modifier.weight(1f))
            RkButton(str(if (fresh) R.string.common_actions_add else R.string.common_actions_save), onClick = ::submit, kind = RkButtonKind.PRIMARY)
        }
    }
    if (whenSheet) ChoiceSheet(str(R.string.settings_shortcuts_when), choices = listOf(Choice(false, whenEmail), Choice(true, whenAlways)), selected = always,
        onSelect = { always = it }, onDismiss = { whenSheet = false })
}
@Composable private fun IconChoice(name: String, chosen: Boolean, onClick: () -> Unit) {
    val c = Rk.colors; val shape = Rk.shapes.control
    Box(Modifier.size(40.dp).border(if (chosen) 2.dp else 1.dp, if (chosen) c.accent else c.border, shape).rkClickable(shape, role = Role.RadioButton,
        onClick = onClick).semantics { contentDescription = name; selected = chosen }, contentAlignment = Alignment.Center) {
        RkIcon(PanelIcons.named(name), null, size = 16.dp, tint = if (chosen) c.accent else c.text2)
    }
}
@Composable fun PhoneToolsPage(app: AppViewModel) {
    val s = app.services; val context = LocalContext.current
    val scope = rememberCoroutineScope(); val toast = LocalRkToast.current
    val settings by s.settingsSnapshot.collectAsStateWithLifecycle(); val agentSettings by s.agentSettings.settings.collectAsStateWithLifecycle()
    val status by s.mcp.status.collectAsStateWithLifecycle(); val lifecycle = LocalLifecycleOwner.current.lifecycle
    var tailnet by remember { mutableStateOf<String?>(null) }; var portDialog by remember { mutableStateOf(false) }
    LaunchedEffect(lifecycle) {
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            while (true) { tailnet = withContext(Dispatchers.IO) { Tailnet.ownAddress()?.hostAddress }; delay(3_000) }
        }
    }
    val clark = agentSettings.clark; val openclaw = agentSettings.openclaw
    val port = if (status.running && status.port > 0) status.port else settings.mcpPort
    val hermesNote = remember(status, clark, tailnet) { s.mcp.hermesNote() } // reads the stored settings and the address; follows both
    SettingsPageBody {
        SettingsIntro(str(R.string.settings_phone_tools_intro)); Spacer(Modifier.height(12.dp))
        SettingsCard {
            SettingsResSwitch(R.string.settings_phone_tools_toggle, R.string.settings_phone_tools_toggle_help, settings.mcpEnabled) { on ->
                scope.launch {
                    s.settings.update { it.copy(mcpEnabled = on) }
                    if (on) s.mcp.start() else s.mcp.stop()
                }
            }
            if (settings.mcpEnabled) {
                val shown = PhoneToolsTexts.status(status)
                val label = when (shown) {
                    PhoneToolsTexts.Shown.Reachable -> str(R.string.settings_phone_tools_reachable, status.url.orEmpty())
                    PhoneToolsTexts.Shown.Starting -> str(R.string.settings_phone_tools_starting)
                    PhoneToolsTexts.Shown.Problem -> McpTexts.status(context, status).orEmpty()
                }
                val agents = McpTexts.agents(context, status)
                val note = when {
                    shown != PhoneToolsTexts.Shown.Reachable -> null
                    agents.isEmpty() -> str(R.string.settings_phone_tools_no_agents)
                    else -> str(R.string.settings_phone_tools_for, agents.joinToString(", "))
                }
                StatusLine(label, shown.tone, Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp),
                    detail = status.detail?.takeIf { shown == PhoneToolsTexts.Shown.Problem && status.error == McpStatus.ERROR_FAILED },
                    pulsing = shown.tone == DotTone.BUSY, note = note)
            }
            SettingsResRow(R.string.settings_phone_tools_port, R.string.settings_phone_tools_port_help, port.toString()) { portDialog = true }
        }
        SettingsSection(R.string.settings_phone_tools_who) {
            val clarkName = clark.name.ifBlank { "Hermes" }
            // The server lets Clark in with its key alone (McpSetup.secrets), as desktop's hasKey: Clark's bridge finds the phone itself.
            val clarkOn = clark.key.isNotBlank()
            // Whether the bridge got here yet tells an outdated bridge (which never looks for a phone) from a working one.
            val seen = status.clarkSeen?.takeIf { settings.mcpEnabled && clarkOn }
            val dates = rememberMailDates()
            val description = when {
                !clarkOn -> str(R.string.settings_phone_tools_clark_off, clarkName)
                seen != null -> str(R.string.settings_phone_tools_clark_seen,
                    if (dates.sameDay(seen, System.currentTimeMillis())) dates.time(seen) else "${dates.numericDate(seen)} ${dates.time(seen)}")
                !settings.mcpEnabled -> hermesNote.ifBlank { str(R.string.settings_phone_tools_clark_help, clarkName) }
                else -> str(R.string.settings_phone_tools_clark_not_seen) + " " +
                    hermesNote.ifBlank { str(R.string.settings_phone_tools_clark_help, clarkName) }
            }
            SettingsRow(str(R.string.settings_phone_tools_clark, clarkName), description = description,
                leading = { StatusDot(if (seen != null) DotTone.READY else DotTone.MUTED, size = 8.dp) })
            for (c in agentSettings.computers) SettingsRow(str(R.string.settings_phone_tools_computer, c.name),
                description = str(if (settings.mcpEnabled) R.string.settings_phone_tools_computer_help else R.string.settings_phone_tools_computer_off),
                leading = { StatusDot(if (settings.mcpEnabled) DotTone.READY else DotTone.MUTED, size = 8.dp) })
            val gatewayToken = openclaw.token.isNotBlank()
            SettingsResSwitch(R.string.settings_phone_tools_openclaw,
                if (gatewayToken) R.string.settings_phone_tools_openclaw_help else R.string.settings_phone_tools_openclaw_needs_token,
                checked = openclaw.remote && gatewayToken, enabled = gatewayToken) { on ->
                scope.launch { s.agentSettings.update { it.copy(openclaw = it.openclaw.copy(remote = on)) } }
            }
            val needToken = str(R.string.settings_agents_token_first); val noAddress = str(R.string.settings_phone_tools_no_tailnet)
            val copyLabel = str(R.string.settings_agents_copy_open_claw)
            SettingsRow(copyLabel, description = str(R.string.settings_phone_tools_copy_open_claw_help), leading = { RowIcon(PanelIcons.Copy) },
                enabled = gatewayToken, onClick = {
                    val command = if (gatewayToken) s.mcp.openClawSetup() else null
                    when {
                        !gatewayToken -> toast.showError(needToken)
                        command == null -> toast.showError(noAddress)
                        else -> {
                            copySensitive(context, copyLabel, command); val url = PhoneToolsTexts.setupUrl(command).orEmpty()
                            toast.showToast(context.getString(R.string.settings_phone_tools_copied_open_claw, url), durationMs = 8000L)
                        }
                    }
                })
        }
        SectionTitle(str(R.string.settings_phone_tools_battery)); SettingsCard { BatteryRow(BatteryPlace.PhoneTools) }
        if (BuildConfig.DEBUG) DebugAddress(app, status)
    }
    if (portDialog) PortDialog(port = settings.mcpPort, onSave = { next -> scope.launch { s.settings.update { it.copy(mcpPort = next) } } },
        onDismiss = { portDialog = false })
}
@Composable private fun PortDialog(port: Int, onSave: (Int) -> Unit, onDismiss: () -> Unit) {
    var text by remember { mutableStateOf(port.toString()) }; val parsed = PhoneToolsTexts.port(text)
    ConfirmDialog(str(R.string.settings_phone_tools_port), confirmLabel = str(R.string.common_actions_save),
        onConfirm = { parsed?.let(onSave); onDismiss() }, onDismiss = onDismiss, confirmEnabled = parsed != null) {
        RkTextField(text, { text = it.filter(Char::isDigit).take(5) }, label = str(R.string.settings_phone_tools_port),
            placeholder = AppSettings.DEFAULT_MCP_PORT.toString(),
            error = if (parsed == null && text.isNotEmpty()) str(R.string.settings_phone_tools_port_invalid) else null,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
    }
}
/** Debug builds only: the address other devices reach this phone at instead of its Tailscale one ([McpDebug]), for an emulator behind `adb forward`. */
@Composable private fun DebugAddress(app: AppViewModel, status: McpStatus) {
    val context = LocalContext.current; val toast = LocalRkToast.current
    var dialog by remember { mutableStateOf(false) }; var current by remember { mutableStateOf(McpDebug.advertised(context)) }
    val invalid = str(R.string.settings_phone_tools_debug_invalid); SectionTitle(str(R.string.settings_phone_tools_debug))
    SettingsCard {
        SettingsResRow(R.string.settings_phone_tools_debug_address, R.string.settings_phone_tools_debug_address_help,
            value = current ?: str(R.string.settings_off), leading = { RowIcon(PanelIcons.Wrench) }, onClick = { dialog = true })
    }
    if (dialog) {
        var text by remember { mutableStateOf(current ?: status.advertised.orEmpty()) }
        fun apply(value: String?) {
            // McpDebug drops an address it can't use; the one saved before stays then.
            val before = McpDebug.advertised(context)
            McpDebug.setAdvertised(context, value); val stored = McpDebug.advertised(context)
            if (!value.isNullOrBlank() && stored == null) {
                McpDebug.setAdvertised(context, before); toast.showError(invalid)
                return
            }
            current = stored
            (app.services.mcp as? AndroidMcpController)?.restart() // a new address needs a new socket, as the debug receiver does
            dialog = false
        }
        ConfirmDialog(str(R.string.settings_phone_tools_debug_address), confirmLabel = str(R.string.common_actions_save),
            onConfirm = { apply(text.trim()) }, onDismiss = { dialog = false }) {
            RkTextField(text, { text = it }, label = str(R.string.settings_phone_tools_debug_address), placeholder = "100.64.0.9:47800",
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false))
            RkLinkButton(str(R.string.common_actions_clear), { apply(null) }, Modifier.padding(top = 4.dp))
        }
    }
}
object PhoneToolsTexts {
    enum class Shown(val tone: DotTone) { Reachable(DotTone.READY), Starting(DotTone.BUSY), Problem(DotTone.OFFLINE) }
    fun status(status: McpStatus): Shown = when {
        status.running && status.url != null -> Shown.Reachable
        status.error != null && status.error != McpStatus.ERROR_DISABLED -> Shown.Problem
        else -> Shown.Starting
    }
    fun port(text: String): Int? = text.toIntOrNull()?.takeIf { it in 1024..65535 }
    private val URL = Regex("\"url\"\\s*:\\s*\"([^\"]+)\"")
    fun setupUrl(command: String): String? = URL.find(command)?.groupValues?.get(1)
}
@Composable fun providerLabel(preset: ProviderPreset): String = preset.label ?: str(R.string.settings_setup_providers_other_label)
private val PROVIDER_NOTES = mapOf("google" to R.string.settings_setup_providers_google_note, "yahoo" to R.string.settings_setup_providers_yahoo_note,
    "outlook" to R.string.settings_setup_providers_outlook_note, "exchange" to R.string.settings_setup_providers_exchange_note,
    "office365" to R.string.settings_setup_providers_office365_note)
@Composable fun ProviderGrid(onPick: (String) -> Unit, modifier: Modifier = Modifier) {
    BoxWithConstraints(modifier.fillMaxWidth()) {
        val columns = if (maxWidth >= 330.dp) 3 else 2
        SpacedColumn(10.dp) {
            for (row in MailProviders.all.chunked(columns)) Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                for (preset in row) ProviderTile(preset, Modifier.weight(1f)) { onPick(preset.id) }
                repeat(columns - row.size) { Spacer(Modifier.weight(1f)) }
            }
        }
    }
}
@Composable private fun ProviderTile(preset: ProviderPreset, modifier: Modifier, onClick: () -> Unit) {
    val c = Rk.colors; val shape = Rk.shapes.panel
    val logo = RoundedCornerShape(10.dp); val source = remember { MutableInteractionSource() }
    Column(modifier.heightIn(min = 108.dp).pressScale(source, 0.98f).rkSurface(Rk.elevation.shadowSm, shape, c.panel).border(1.dp, c.border, shape)
        .rkClickable(shape, interactionSource = source, onClick = onClick).padding(horizontal = 8.dp, vertical = 16.dp),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(10.dp, Alignment.CenterVertically)) {
        Box(Modifier.size(44.dp).background(c.logoBackground, logo).border(1.dp, c.logoRing, logo), contentAlignment = Alignment.Center) {
            Image(ProviderLogos.forProvider(preset.id), null, Modifier.size(30.dp))
        }
        Text(providerLabel(preset), style = Rk.type.text13.medium, color = c.text, maxLines = 1, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center)
    }
}
private val EMAIL = Regex("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$")
@Composable fun ImapAccountForm(presetId: String, model: SetupModel, modifier: Modifier = Modifier) {
    val preset = MailProviders.preset(presetId); val add by model.add.collectAsStateWithLifecycle()
    // Drafts in the model, not rememberSaveable: they survive folding, and the password never reaches a Bundle.
    val k = SetupModel.DRAFT_IMAP + preset.id + ":"
    var email by rememberDraft(model, k + "email") { "" }; var password by rememberDraft(model, k + "password") { "" }
    var manual by rememberDraft(model, k + "manual") { preset.manual }; var edited by rememberDraft(model, k + "edited") { false }
    var user by rememberDraft(model, k + "user") { "" }; var imapHost by rememberDraft(model, k + "imapHost") { "" }
    var imapPort by rememberDraft(model, k + "imapPort") { preset.imap.port.toString() }
    var imapSecure by rememberDraft(model, k + "imapSecure") { preset.imap.secure }; var smtpHost by rememberDraft(model, k + "smtpHost") { "" }
    var smtpPort by rememberDraft(model, k + "smtpPort") { preset.smtp.port.toString() }
    var smtpSecure by rememberDraft(model, k + "smtpSecure") { preset.smtp.secure }; var problem by remember { mutableStateOf<String?>(null) }
    val working = add.working == SetupModel.AddKind.IMAP
    fun follow(address: String) {
        if (edited) return
        val (imap, smtp) = MailProviders.serverDefaults(preset.id, address)
        imapHost = imap.host; smtpHost = smtp.host
        imapPort = imap.port.toString(); smtpPort = smtp.port.toString()
        imapSecure = imap.secure; smtpSecure = smtp.secure
    }
    LaunchedEffect(Unit) {
        if (add.working == null) model.clearAddError() // another provider's error doesn't belong on this form
        if (imapHost.isEmpty() && !edited) follow(email)
    }
    LaunchedEffect(add.error) { if (add.error is MailException) manual = true }; val invalidEmail = str(R.string.settings_errors_account_invalid_email)
    val needPassword = str(R.string.settings_errors_account_password)
    fun submit() {
        problem = null; model.clearAddError()
        val address = email.trim()
        when {
            !EMAIL.matches(address) -> problem = invalidEmail
            password.isEmpty() -> problem = needPassword
            else -> {
                val (defImap, defSmtp) = MailProviders.serverDefaults(preset.id, address); val login = user.trim().ifEmpty { address }
                val imap = if (manual) ServerConfig(imapHost.trim(), imapPort.toIntOrNull() ?: defImap.port, imapSecure, login) else defImap.copy(user = login)
                val smtp = if (manual) ServerConfig(smtpHost.trim(), smtpPort.toIntOrNull() ?: defSmtp.port, smtpSecure, login) else defSmtp.copy(user = login)
                model.addImap(ImapAccountInput(address, address.substringBefore('@'), password, imap, smtp, preset.id))
            }
        }
    }
    SpacedColumn(14.dp, modifier.fillMaxWidth()) {
        NoteBox(providerNote(preset.id))
        RkTextField(email, { email = it; follow(it.trim()) }, label = str(R.string.settings_setup_fields_email),
            placeholder = str(R.string.settings_setup_fields_email_example),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Next, autoCorrectEnabled = false), enabled = !working)
        RkTextField(password, { password = it }, label = str(R.string.settings_setup_fields_password),
            placeholder = str(R.string.settings_setup_fields_password_hint), password = true,
            keyboardOptions = KeyboardOptions(imeAction = if (manual) ImeAction.Next else ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { submit() }), enabled = !working)
        if (manual) {
            RkTextField(user, { user = it }, label = str(R.string.settings_setup_fields_username),
                placeholder = email.trim().ifEmpty { null }, help = str(R.string.settings_setup_fields_username_hint),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, autoCorrectEnabled = false), enabled = !working)
            ServerFields(label = str(R.string.settings_setup_fields_imap), host = imapHost, port = imapPort, secure = imapSecure, enabled = !working,
                onHost = { imapHost = it; edited = true }, onPort = { imapPort = it.filter(Char::isDigit).take(5); edited = true },
                onSecure = { imapSecure = it; edited = true })
            ServerFields(label = str(R.string.settings_setup_fields_smtp), host = smtpHost, port = smtpPort, secure = smtpSecure, enabled = !working,
                onHost = { smtpHost = it; edited = true }, onPort = { smtpPort = it.filter(Char::isDigit).take(5); edited = true },
                onSecure = { smtpSecure = it; edited = true })
        }
        val error = problem ?: add.error?.let { errorText(it) }; if (error != null) ErrorLine(error)
        CenteredRow(Modifier.fillMaxWidth(), gap = 8.dp) {
            if (!manual) RkLinkButton(str(R.string.settings_setup_manual_action), { manual = true }, enabled = !working)
            Spacer(Modifier.weight(1f)); if (working) Spinner(size = 14.dp)
            RkButton(str(if (working) R.string.settings_setup_sign_in_pending else R.string.settings_setup_sign_in_action), onClick = ::submit,
                kind = RkButtonKind.PRIMARY, enabled = !working)
        }
    }
}
@Composable private fun providerNote(id: String): String = str(PROVIDER_NOTES[id] ?: R.string.settings_setup_providers_other_note)
@Composable private fun ServerFields(label: String, host: String, port: String, secure: Boolean, enabled: Boolean, onHost: (String) -> Unit,
    onPort: (String) -> Unit, onSecure: (Boolean) -> Unit) {
    Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.Bottom) {
        RkTextField(host, onHost, label = label, modifier = Modifier.weight(1f),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false), enabled = enabled)
        RkTextField(port, onPort, label = str(R.string.settings_setup_fields_port), modifier = Modifier.width(88.dp),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number), enabled = enabled)
    }
    CenteredRow(Modifier.fillMaxWidth().rkClickable(Rk.shapes.control, enabled = enabled) { onSecure(!secure) }.padding(vertical = 2.dp), gap = 10.dp) {
        Text(str(R.string.settings_setup_fields_ssl), style = Rk.type.text13, color = Rk.colors.text2, modifier = Modifier.weight(1f))
        RkSwitch(secure, onSecure, enabled = enabled)
    }
}
/** Opens Google's consent page in a Custom Tab (Google refuses embedded WebViews), or the browser. */
fun openSignInPage(context: Context, url: String) {
    val uri = Uri.parse(url); val opened = runCatching { CustomTabsIntent.Builder().setShowTitle(true).build().launchUrl(context, uri) }.isSuccess
    if (!opened) runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
}
@Composable fun GoogleSetup(model: SetupModel, onPassword: () -> Unit, onPair: (() -> Unit)?, modifier: Modifier = Modifier) {
    val context = LocalContext.current; val scope = rememberCoroutineScope()
    val add by model.add.collectAsStateWithLifecycle()
    LaunchedEffect(Unit) {
        if (add.working == null) model.clearAddError()
        model.loadGoogleClient()
    }
    val pick = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri -> if (uri != null) {
            scope.launch {
                val text = withContext(Dispatchers.IO) {
                    runCatching {
                        context.contentResolver.openInputStream(uri)?.use { input ->
                            val buffer = java.io.ByteArrayOutputStream(); val chunk = ByteArray(8192)
                            while (buffer.size() < 256 * 1024) { val n = input.read(chunk); if (n < 0) break else buffer.write(chunk, 0, n) }
                            buffer.toString(Charsets.UTF_8.name())
                        }
                    }.getOrNull()
                }
                model.importClientFile(text.orEmpty())
            }
        }
    }
    val waiting = add.working == SetupModel.AddKind.GOOGLE
    SpacedColumn(14.dp, modifier.fillMaxWidth()) {
        when {
            !add.clientLoaded -> CenteredRow(gap = 8.dp) {
                Spinner(size = 14.dp); Text(str(R.string.settings_server_checking), style = Rk.type.text13, color = Rk.colors.text2)
            }
            add.googleClient != null -> {
                Text(str(R.string.settings_setup_google_help), style = Rk.type.text13, color = Rk.colors.text2)
                if (waiting) GoogleWait(model)
                else RkButton(str(R.string.settings_setup_google_action), onClick = { model.signInWithGoogle({ url -> openSignInPage(context, url) }) },
                    kind = RkButtonKind.PRIMARY, size = RkButtonSize.LARGE, modifier = Modifier.fillMaxWidth())
            }
            else -> {
                NoteBox(str(R.string.settings_setup_google_no_client))
                SpacedColumn(8.dp) {
                    if (onPair != null) {
                        RkButton(str(R.string.settings_setup_google_from_computer), onPair, kind = RkButtonKind.PRIMARY, modifier = Modifier.fillMaxWidth())
                    }
                    RkButton(str(R.string.settings_setup_google_choose_file), onClick = { pick.launch(arrayOf("application/json", "text/*",
                        "application/octet-stream")) }, kind = if (onPair != null) RkButtonKind.SECONDARY else RkButtonKind.PRIMARY,
                        enabled = add.working == null, modifier = Modifier.fillMaxWidth())
                }
            }
        }
        add.error?.let { ErrorLine(errorText(it)) }; if (!waiting) RkLinkButton(str(R.string.settings_setup_google_password_mode), onPassword)
    }
}
@Composable private fun GoogleWait(model: SetupModel, modifier: Modifier = Modifier) {
    CenteredRow(modifier, gap = 8.dp) {
        Spinner(size = 14.dp); Text(str(R.string.settings_setup_google_wait), style = Rk.type.text13, color = Rk.colors.text2, modifier = Modifier.weight(1f))
        RkLinkButton(str(R.string.common_actions_cancel), model::cancelAdd)
    }
}
private val SYNC_CHOICES = listOf(0, 1, 5, 15, 30, 60)
private val SYNC_LABELS = mapOf(0 to R.string.settings_sync_manual, 1 to R.string.settings_sync_minute, 5 to R.string.settings_sync_five_minutes,
    15 to R.string.settings_sync_fifteen_minutes, 30 to R.string.settings_sync_thirty_minutes, 60 to R.string.settings_sync_hour)
@Composable fun syncLabel(minutes: Int): String = SYNC_LABELS[minutes]?.let { str(it) } ?: pluralStringResource(R.plurals.settings_sync_every, minutes, minutes)
@Composable fun AccountsPage(app: AppViewModel, model: SetupModel, nav: SettingsNav) {
    val s = app.services; val accounts by s.mail.accounts.collectAsStateWithLifecycle()
    val sync by s.mail.sync.collectAsStateWithLifecycle(); val settings by s.settingsSnapshot.collectAsStateWithLifecycle()
    val computers by s.agentSettings.settings.collectAsStateWithLifecycle(); val add by model.add.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope() // outlives the sheets on this page, which close as soon as a choice is made
    var open by remember { mutableStateOf<String?>(null) }; var syncSheet by remember { mutableStateOf(false) }
    val locale = currentLocale()
    val defaultId = settings.defaultAccountId?.takeIf { id -> accounts.any { it.id == id } } ?: accounts.firstOrNull()?.id
    SettingsPageBody {
        if (add.working == SetupModel.AddKind.GOOGLE) GoogleWait(model, Modifier.padding(top = 10.dp))
        else add.error?.let { ErrorLine(errorText(it), Modifier.padding(top = 10.dp)) }
        GapCard(12.dp) {
            for (account in accounts) {
                val title = account.label.ifBlank { account.email } + if (account.id == defaultId) str(R.string.settings_account_default_suffix) else ""
                val last = sync.lastSync[account.id]
                val description = when {
                    account.id in sync.running -> str(R.string.settings_account_syncing)
                    sync.errors[account.id] != null -> sync.errors[account.id]
                    last != null -> str(R.string.settings_account_last_sync, formatDate(last, locale), formatTime(last, locale))
                    else -> null
                }
                SettingsRow(title, description = description, leading = { AccountAvatar(account.label.ifBlank { account.email },
                    AccountColors.parse(account.color)) }, onClick = { open = account.id })
            }
            SettingsResRow(R.string.settings_accounts_add, leading = { AddIcon() }, onClick = { nav.push(SettingsRoutes.ADD_ACCOUNT) })
        }
        if (computers.computers.isNotEmpty()) { Spacer(Modifier.height(10.dp)); SettingsCard { ImportRow(app, model, nav) } }
        SettingsSection(R.string.settings_general_sync) {
            SettingsResRow(R.string.settings_general_sync, R.string.settings_sync_help, syncLabel(settings.syncMinutes)) { syncSheet = true }
        }
    }
    accounts.firstOrNull { it.id == open }?.let { account -> AccountSheet(model, account, isDefault = account.id == defaultId, onDismiss = { open = null }) }
    if (syncSheet) ChoiceSheet(str(R.string.settings_general_sync), choices = SYNC_CHOICES.map { Choice(it, syncLabel(it)) }, selected = settings.syncMinutes,
        onSelect = { minutes -> scope.launch { s.settings.update { it.copy(syncMinutes = minutes) } } }, onDismiss = { syncSheet = false })
}
@Composable private fun ImportRow(app: AppViewModel, model: SetupModel, nav: SettingsNav) =
    SettingsResRow(R.string.settings_import_from_computer, R.string.settings_import_from_computer_help,
        leading = { RowIcon(RukooIcons.Download) }, onClick = { pairOrImport(app, model, nav) })
@Composable private fun AccountSheet(model: SetupModel, account: Account, isDefault: Boolean, onDismiss: () -> Unit) {
    val toast = LocalRkToast.current; val context = LocalContext.current
    var confirm by remember { mutableStateOf(false) }; val removed = str(R.string.settings_account_removed)
    val res = context.resources
    RkBottomSheet(onDismissRequest = onDismiss, title = account.email) {
        if (!isDefault) SheetRow(str(R.string.settings_account_make_default), hint = str(R.string.settings_account_make_default_help),
            icon = RukooIcons.Check, onClick = { model.setDefaultAccount(account.id); dismiss() })
        SheetRow(str(R.string.settings_account_sync), icon = RukooIcons.Sync, onClick = { model.syncAccount(account.id); dismiss() })
        if (account.auth == AuthKind.OAUTH2) {
            SheetRow(str(R.string.settings_account_google_reauth), hint = str(R.string.settings_account_google_reauth_help), icon = RukooIcons.Person,
                onClick = { model.signInWithGoogle({ url -> openSignInPage(context, url) }, reauthAccountId = account.id); dismiss() })
        }
        SheetDivider(); SheetRow(str(R.string.settings_account_remove), icon = RukooIcons.Trash, danger = true, onClick = { confirm = true })
    }
    if (confirm) ConfirmDialog(str(R.string.settings_account_remove_title), text = str(R.string.settings_account_remove_help, account.email),
        confirmLabel = str(R.string.settings_account_remove), danger = true, onDismiss = { confirm = false }, onConfirm = {
            confirm = false; onDismiss()
            model.removeAccount(account.id) { failure -> if (failure == null) toast.showToast(removed) else toast.showError(ErrorTexts.of(res, failure)) }
        })
}
@Composable fun AddAccountPage(app: AppViewModel, model: SetupModel, nav: SettingsNav) {
    val add by model.add.collectAsStateWithLifecycle(); LaunchedEffect(Unit) { if (add.working == null) model.clearAddError() }
    SettingsPageBody {
        SectionTitle(str(R.string.settings_setup_choose_provider))
        ProviderGrid(onPick = { id -> nav.push(if (id == "google") SettingsRoutes.GOOGLE else SettingsRoutes.IMAP + id) })
        GapCard(18.dp) {
            ImportRow(app, model, nav)
            SettingsResRow(R.string.settings_setup_demo_action, R.string.settings_setup_demo_help,
                leading = { RowIcon(RukooIcons.Sparkle) }, enabled = add.working == null, onClick = model::addDemo)
        }
        add.error?.takeIf { add.working == null }?.let { Spacer(Modifier.height(10.dp)); ErrorLine(errorText(it)) }
    }
}
@Composable fun PairComputerFlow(model: SetupModel, onDone: () -> Unit, modifier: Modifier = Modifier, onAddAccount: (() -> Unit)? = null) {
    val ui by model.pair.collectAsStateWithLifecycle()
    SpacedColumn(14.dp, modifier.fillMaxWidth()) {
        when (ui.step) {
            PairStep.FORM, PairStep.PAIRING -> PairForm(model, ui)
            PairStep.PAIRED, PairStep.CHECKING -> ImportOffer(model, ui, onDone)
            PairStep.IMPORTING -> CenteredRow(gap = 10.dp) {
                Spinner(size = 14.dp); Text(str(R.string.settings_import_running), style = Rk.type.text13, color = Rk.colors.text2)
            }
            PairStep.DONE -> {
                ui.result?.let { ImportSummary(it, ui.computer?.name.orEmpty()) }
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End)) {
                    if (onAddAccount != null && ui.result?.added.isNullOrEmpty()) {
                        RkButton(str(R.string.settings_accounts_add), onAddAccount, kind = RkButtonKind.SECONDARY)
                    }
                    RkButton(str(R.string.settings_done), onDone, kind = RkButtonKind.PRIMARY)
                }
            }
        }
    }
}
@Composable private fun EndButtons(busy: Boolean, content: @Composable RowScope.() -> Unit) =
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End), verticalAlignment = Alignment.CenterVertically) {
        if (busy) Spinner(size = 14.dp)
        content()
    }
@Composable private fun PairForm(model: SetupModel, ui: SetupModel.PairUi) {
    var address by rememberDraft(model, SetupModel.DRAFT_PAIR + "address") { ui.address }
    var code by rememberDraft(model, SetupModel.DRAFT_PAIR + "code") { "" } // a short-lived secret: memory only, never the saved state
    val pairing = ui.step == PairStep.PAIRING; val submit = { if (address.isNotBlank() && code.isNotBlank()) model.pair(address, code) }
    NoteBox(str(R.string.settings_pair_steps))
    RkTextField(address, { address = it }, label = str(R.string.settings_pair_address),
        placeholder = str(R.string.settings_pair_address_placeholder), help = str(R.string.settings_pair_address_help),
        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Next, autoCorrectEnabled = false), enabled = !pairing)
    RkTextField(code, { code = it.uppercase().take(12) }, label = str(R.string.settings_pair_code), placeholder = str(R.string.settings_pair_code_placeholder),
        mono = true, keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters, keyboardType = KeyboardType.Ascii,
            imeAction = ImeAction.Done, autoCorrectEnabled = false), keyboardActions = KeyboardActions(onDone = { submit() }), enabled = !pairing)
    ui.error?.let { ErrorLine(errorText(it, address = address.trim())) }
    EndButtons(pairing) {
        RkButton(str(if (pairing) R.string.settings_pair_pending else R.string.settings_pair_action), onClick = submit, kind = RkButtonKind.PRIMARY,
            enabled = !pairing && address.isNotBlank() && code.isNotBlank())
    }
}
@Composable private fun ImportOffer(model: SetupModel, ui: SetupModel.PairUi, onDone: () -> Unit) {
    val name = ui.computer?.name.orEmpty(); val checking = ui.step == PairStep.CHECKING
    NoteBox(str(R.string.settings_pair_paired, name), tone = NoteTone.OK)
    if (ui.exportOpen) Text(str(R.string.settings_import_offer, name), style = Rk.type.text13, color = Rk.colors.text2)
    else Text(str(R.string.settings_import_closed, name), style = Rk.type.text13, color = Rk.colors.text2)
    ui.error?.let { ErrorLine(errorText(it, address = ui.computer?.address, name = name)) }
    EndButtons(checking) {
        if (ui.exportOpen) {
            RkButton(str(R.string.settings_import_not_now), onDone, kind = RkButtonKind.SECONDARY)
            RkButton(str(R.string.settings_import_action), model::importFrom, kind = RkButtonKind.PRIMARY, enabled = !checking)
        } else {
            RkButton(str(R.string.settings_done), onDone, kind = RkButtonKind.SECONDARY)
            RkButton(str(R.string.settings_import_check), model::checkExport, kind = RkButtonKind.PRIMARY, enabled = !checking)
        }
    }
}
@Composable fun ImportSummary(result: ImportResult, computer: String) {
    val lines = importLines(result, computer)
    SpacedColumn(8.dp) {
        NoteBox(lines.first(), tone = if (result.accountError != null) NoteTone.WARN else NoteTone.OK)
        for (line in lines.drop(1)) Text(line, style = Rk.type.text13, color = Rk.colors.text2)
        result.accountError?.let { ErrorLine(errorText(it)) }
    }
}
@Composable fun importLines(result: ImportResult, computer: String): List<String> {
    val lines = mutableListOf<String>(); val added = result.added.size
    val and = R.string.settings_list_and
    lines += when {
        added > 0 -> pluralStringResource(R.plurals.settings_import_accounts_added, added, added)
        result.accountError != null -> str(R.string.settings_import_accounts_failed) // the error itself follows the lines
        result.alreadyHere > 0 -> str(R.string.settings_import_accounts_here)
        else -> str(R.string.settings_import_no_accounts, computer)
    }
    val agents = listOfNotNull(str(R.string.settings_import_agent_clark).takeIf { result.clark },
        str(R.string.settings_import_agent_openclaw).takeIf { result.openclaw })
    if (agents.isNotEmpty()) lines += str(R.string.settings_import_agents, agents.joinToString(str(and)))
    if (result.googleClient) lines += str(R.string.settings_setup_google_ready)
    if (result.skipped.isNotEmpty()) {
        lines += pluralStringResource(R.plurals.settings_import_skipped, result.skipped.size, result.skipped.joinToString(", ") { it.email }, computer)
    }
    if (result.localOnly.isNotEmpty()) {
        lines += pluralStringResource(R.plurals.settings_import_local_only, result.localOnly.size, result.localOnly.joinToString(str(and)), computer)
    }
    return lines
}
private val ACCOUNT_ERRORS = mapOf("invalid" to R.string.account_errors_invalid, "unauthorized" to R.string.account_errors_unauthorized,
    "wrong_password" to R.string.account_errors_wrong_password, "locked" to R.string.account_errors_locked,
    "rate_limited" to R.string.account_errors_rate_limited, "exists" to R.string.account_errors_exists,
    "signups_closed" to R.string.account_errors_signups_closed, "invite_required" to R.string.account_errors_invite_required,
    "quota" to R.string.account_errors_quota, "too_large" to R.string.account_errors_too_large, "not_configured" to R.string.account_errors_not_configured,
    "network" to R.string.account_errors_network, "invalid_email" to R.string.account_errors_invalid_email,
    "weak_password" to R.string.account_errors_weak_password, "recovery_key" to R.string.account_errors_recovery_key,
    "weak_kdf" to R.string.account_errors_weak_kdf, "heavy_kdf" to R.string.account_errors_heavy_kdf, "no_server" to R.string.account_errors_no_server,
    "protocol" to R.string.account_errors_protocol, "signed_in" to R.string.account_errors_signed_in, "signed_out" to R.string.account_errors_signed_out,
    "code_required" to R.string.account_errors_code_required, "code_wrong" to R.string.account_errors_code_wrong,
    "code_expired" to R.string.account_errors_code_expired, "code_in_use" to R.string.account_errors_code_in_use,
    "mail_unavailable" to R.string.account_errors_mail_unavailable, "code_format" to R.string.account_errors_code_format)
@StringRes fun accountErrorRes(code: String?): Int = ACCOUNT_ERRORS[AccountError.known(code)] ?: R.string.account_errors_server
fun hostOf(url: String): String = runCatching { java.net.URI(url).let { u -> u.host?.let { h -> if (u.port > 0) "$h:${u.port}" else h } } }.getOrNull() ?: url
private val WHERE = mapOf("eu" to R.string.settings_rukoo_where_eu, "us" to R.string.settings_rukoo_where_us,
    "fedramp" to R.string.settings_rukoo_where_fedramp)
@Composable internal fun whereText(info: ServerInfo?): String = str(WHERE[info?.hosting?.jurisdiction.orEmpty()] ?: R.string.settings_rukoo_where_any)
private val PLATFORMS = mapOf("win32" to R.string.settings_rukoo_platform_win32, "darwin" to R.string.settings_rukoo_platform_darwin,
    "linux" to R.string.settings_rukoo_platform_linux, "android" to R.string.settings_rukoo_platform_android, "web" to R.string.settings_rukoo_platform_web)
@Composable private fun platformName(platform: String): String = PLATFORMS[platform]?.let { str(it) } ?: platform
@Composable fun rukooAccountModel(app: AppViewModel): RukooAccountModel = viewModel { RukooAccountModel(app.services) }
@Composable fun rukooAccountSummary(status: AccountStatus?): String {
    if (status == null || !status.signedIn) return str(R.string.settings_rukoo_row_signed_out)
    val line = str(R.string.settings_rukoo_row_signed_in, status.email.orEmpty())
    return if (status.error != null) "$line · ${str(accountErrorRes(status.error))}" else line
}
@Composable internal fun SettingsText(text: String, modifier: Modifier = Modifier, error: Boolean = false, top: Dp = 12.dp) {
    Text(text, modifier.padding(start = 4.dp, end = 4.dp, top = top, bottom = 2.dp),
        style = Rk.type.text13.copy(lineHeight = Rk.type.text13.fontSize * 1.5f), color = if (error) Rk.colors.danger else Rk.colors.text2)
}
@Composable internal fun StaticRow(title: String, description: String? = null) = SettingsRow(title, description = description)
@Composable fun RukooAccountPage(app: AppViewModel, nav: SettingsNav) {
    val model = rukooAccountModel(app); val account = model.account ?: return
    val status by account.status.collectAsStateWithLifecycle(); val ui by model.ui.collectAsStateWithLifecycle()
    LaunchedEffect(status.signedIn) { model.fill(SettingsRoutes.RUKOO) }
    if (status.signedIn) SignedInPage(app, model, nav, status, ui) else SignedOutPage(model, nav, status, ui)
    ui.recoveryKey?.let { RecoveryKeyDialog(it, onDone = model::recoveryKeyShown) }
}
@Composable private fun ServerRow(model: RukooAccountModel, status: AccountStatus, ui: RukooAccountModel.Ui) {
    val toast = LocalRkToast.current; val res = LocalContext.current.resources
    var prompt by remember { mutableStateOf(false) }; val info = ui.info ?: status.info
    val server = status.server
    val description = when {
        server.isNotEmpty() && ui.infoFailed && info == null -> str(R.string.settings_rukoo_server_unreachable)
        server.isNotEmpty() && info != null -> "${str(R.string.settings_rukoo_server_run_by, info.operator?.name ?: hostOf(server))} · ${whereText(info)}"
        else -> null
    }
    SettingsCard {
        SettingsRow(if (server.isNotEmpty()) hostOf(server) else str(R.string.settings_rukoo_server_none), description = description,
            trailing = { SettingsChevron() }, onClick = { prompt = true })
    }
    if (prompt) {
        var value by remember { mutableStateOf(server) }; val saved = str(R.string.settings_rukoo_server_saved)
        ConfirmDialog(str(R.string.settings_rukoo_server_prompt), confirmLabel = str(R.string.common_actions_save),
            onDismiss = { prompt = false }, onConfirm = {
                prompt = false
                model.setServer(value,
                    failed = { toast.showError(res.getString(accountErrorRes(it))) }) { toast.showToast(saved); model.fill(SettingsRoutes.RUKOO) }
            }) {
            RkTextField(value, { value = it }, placeholder = "https://",
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false))
        }
    }
}
@Composable private fun AccountPageLink(nav: SettingsNav, route: String, @StringRes label: Int, @StringRes help: Int? = null) {
    SettingsRow(str(label), description = help?.let { str(it) }, trailing = { SettingsChevron() }, onClick = { nav.push(route) })
}
@Composable private fun SignedOutPage(model: RukooAccountModel, nav: SettingsNav, status: AccountStatus, ui: RukooAccountModel.Ui) {
    SettingsPageBody {
        SettingsText(str(R.string.settings_rukoo_intro))
        if (status.error == "signed_out") SettingsText(str(R.string.account_errors_signed_out), error = true)
        SectionTitle(str(R.string.settings_rukoo_server)); ServerRow(model, status, ui)
        GapCard(16.dp) {
            AccountPageLink(nav, SettingsRoutes.RUKOO_SIGNUP, R.string.settings_rukoo_sign_up)
            AccountPageLink(nav, SettingsRoutes.RUKOO_SIGNIN, R.string.settings_rukoo_sign_in)
            AccountPageLink(nav, SettingsRoutes.RUKOO_RECOVER, R.string.settings_rukoo_forgot)
        }
        GapCard(16.dp) { AccountPageLink(nav, SettingsRoutes.RUKOO_PRIVACY, R.string.settings_rukoo_privacy, R.string.settings_rukoo_privacy_help) }
    }
}
@Composable private fun syncLine(status: AccountStatus): String {
    val locale = currentLocale(); if (status.syncing) return str(R.string.settings_rukoo_syncing)
    if (status.error != null) return str(accountErrorRes(status.error))
    val last = status.lastSync?.let { str(R.string.settings_account_last_sync, formatDate(it, locale), formatTime(it, locale)) }
        ?: str(R.string.settings_rukoo_never_synced)
    return if (status.pending > 0) "${pluralStringResource(R.plurals.settings_rukoo_pending, status.pending, status.pending)} · $last" else last
}
private enum class Ask { NONE, PASSWORD, NEW_KEY, SIGN_OUT, DELETE }
@Composable private fun SignedInPage(app: AppViewModel, model: RukooAccountModel, nav: SettingsNav, status: AccountStatus, ui: RukooAccountModel.Ui) {
    val toast = LocalRkToast.current; val context = LocalContext.current
    val res = context.resources
    var ask by remember { mutableStateOf(Ask.NONE) }; var device by remember { mutableStateOf<AccountDevice?>(null) }
    val chat by app.chatState.collectAsStateWithLifecycle()
    val failed: (String) -> Unit = { toast.showError(res.getString(accountErrorRes(it))) }
    fun act(work: suspend (AccountService) -> Unit, @StringRes done: Int) = model.run(work, failed) { toast.showToast(res.getString(done)) }
    val exportFile = str(R.string.settings_rukoo_export_file)
    val export = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri ->
        if (uri != null) model.export(context.contentResolver, uri) { ok ->
            if (ok) toast.showToast(res.getString(R.string.settings_rukoo_exported))
            else toast.showError(res.getString(R.string.settings_rukoo_export_failed))
        }
    }
    val info = ui.info ?: status.info; val by = info?.operator?.name?.let { " · " + str(R.string.settings_rukoo_server_run_by, it) }.orEmpty()
    SettingsPageBody {
        SettingsSection(R.string.settings_rukoo_account) {
            StaticRow(status.email.orEmpty(), hostOf(status.server) + by)
            SettingsRow(str(R.string.settings_rukoo_sync_now), description = syncLine(status),
                trailing = if (status.syncing) ({ Spinner(size = 14.dp) }) else null, onClick = { act({ it.sync() }, R.string.settings_rukoo_synced) })
        }
        SettingsSection(R.string.settings_rukoo_devices) {
            val details = ui.details
            when {
                details == null && ui.detailsFailed -> StaticRow(str(R.string.settings_rukoo_devices_unavailable))
                details == null -> Row(Modifier.fillMaxWidth().padding(16.dp)) { Spinner(size = 14.dp) }
                else -> {
                    val list = details.devices.sortedWith(compareByDescending<AccountDevice> { it.current }.thenByDescending { it.lastSeenAt ?: 0 })
                    val locale = currentLocale()
                    for (d in list) {
                        if (d.current) StaticRow(d.name, "${str(R.string.settings_rukoo_this_device)} · ${platformName(d.platform)}")
                        else str(R.string.settings_rukoo_last_seen, formatDate(d.lastSeenAt ?: d.createdAt, locale)).let { seen ->
                            SettingsRow(d.name, description = "$seen · ${platformName(d.platform)}", onClick = { device = d })
                        }
                    }
                }
            }
        }
        SettingsSection(R.string.settings_rukoo_security) {
            SettingsResRow(R.string.settings_rukoo_change_password, R.string.settings_rukoo_change_password_help) { ask = Ask.PASSWORD }
            SettingsResRow(R.string.settings_rukoo_new_key, R.string.settings_rukoo_new_key_help) { ask = Ask.NEW_KEY }
        }
        SettingsSection(R.string.settings_rukoo_your_data) {
            AccountPageLink(nav, SettingsRoutes.RUKOO_PRIVACY, R.string.settings_rukoo_privacy, R.string.settings_rukoo_privacy_help)
            SettingsResRow(R.string.settings_rukoo_export, R.string.settings_rukoo_export_help) { export.launch(exportFile) }
        }
        GapCard(16.dp) {
            SettingsResRow(R.string.settings_rukoo_sign_out, R.string.settings_rukoo_sign_out_help) { ask = Ask.SIGN_OUT }
            SettingsResRow(R.string.settings_rukoo_delete, R.string.settings_rukoo_delete_help, titleColor = Rk.colors.danger, onClick = { ask = Ask.DELETE })
        }
    }
    device?.let { d ->
        ConfirmDialog(str(R.string.settings_rukoo_remove_device, d.name), text = str(R.string.settings_rukoo_remove_device_help, d.name),
            confirmLabel = str(R.string.settings_rukoo_remove_device_action), danger = true, onDismiss = { device = null },
            onConfirm = { device = null; act({ it.removeDevice(d.id) }, R.string.settings_rukoo_device_removed) })
    }
    when (ask) {
        Ask.NONE -> Unit
        Ask.PASSWORD -> ChangePasswordDialog(onDismiss = { ask = Ask.NONE }) { current, next ->
            ask = Ask.NONE; act({ it.changePassword(current, next) }, R.string.settings_rukoo_password_changed)
        }
        Ask.NEW_KEY -> PasswordDialog(title = str(R.string.settings_rukoo_new_key), help = str(R.string.settings_rukoo_new_key_help),
            confirmLabel = str(R.string.settings_rukoo_continue), onDismiss = { ask = Ask.NONE }) { password ->
            ask = Ask.NONE; model.newRecoveryKey(password, failed)
        }
        // Signing out deletes the chat cache, and unsent chat messages with it, so the dialog counts them first (§3.4).
        Ask.SIGN_OUT -> ConfirmDialog(str(R.string.settings_rukoo_sign_out), text = str(R.string.settings_rukoo_sign_out_help) +
            if (chat.unsent > 0) "\n\n" + pluralStringResource(R.plurals.settings_rukoo_unsent_chat, chat.unsent, chat.unsent) else "",
            confirmLabel = str(R.string.settings_rukoo_sign_out), onDismiss = { ask = Ask.NONE },
            onConfirm = { ask = Ask.NONE; act({ it.signOut() }, R.string.settings_rukoo_signed_out) })
        Ask.DELETE -> PasswordDialog(title = str(R.string.settings_rukoo_delete),
            help = str(R.string.settings_rukoo_delete_help) + if (chat.available) "\n\n" + str(R.string.settings_rukoo_delete_chat_note) else "",
            confirmLabel = str(R.string.settings_rukoo_delete), danger = true, onDismiss = { ask = Ask.NONE }) { password ->
            ask = Ask.NONE; act({ it.deleteAccount(password) }, R.string.settings_rukoo_deleted)
        }
    }
}
private const val PROTOCOL_URL = "https://github.com/MajesteitBart/rukoo/blob/main/server/PROTOCOL.md"
private const val SELF_HOST_URL = "https://github.com/MajesteitBart/rukoo/blob/main/server/README.md"
@Composable fun RukooPrivacyPage(app: AppViewModel) {
    val model = rukooAccountModel(app); val account = model.account ?: return
    val status by account.status.collectAsStateWithLifecycle(); val ui by model.ui.collectAsStateWithLifecycle()
    val jevOn = app.services.categories?.state?.collectAsStateWithLifecycle()?.value?.jev?.on == true; val context = LocalContext.current
    LocalConfiguration.current; LaunchedEffect(status.signedIn) { model.fill(SettingsRoutes.RUKOO_PRIVACY) }
    val counts = status.counts; val corrections = (counts["override"] ?: 0) + (counts["sender"] ?: 0)
    val info = ui.info ?: status.info; val operator = info?.operator?.name
    val hosting = info?.hosting; val country = if (hosting?.country == "US") str(R.string.settings_rukoo_country_us) else hosting?.country.orEmpty()
    val where = whereText(info)
    @Composable fun LinkRow(title: String, description: String, url: String) =
        SettingsRow(title, description = description, trailing = { RowIcon(PanelIcons.ArrowOut, Rk.colors.text3) }, onClick = { openWebPage(context, url) })
    @Composable fun ResRow(@StringRes title: Int, @StringRes help: Int) = StaticRow(str(title), str(help))
    SettingsPageBody {
        SectionTitle(str(if (status.signedIn) R.string.settings_rukoo_stored else R.string.settings_rukoo_stored_local))
        SettingsCard {
            StaticRow(pluralStringResource(R.plurals.settings_rukoo_count_category, counts["category"] ?: 0, counts["category"] ?: 0))
            StaticRow(pluralStringResource(R.plurals.settings_rukoo_count_classification, counts["classification"] ?: 0, counts["classification"] ?: 0))
            StaticRow(pluralStringResource(R.plurals.settings_rukoo_count_correction, corrections, corrections)); val usage = ui.details?.usage
            if (status.signedIn && usage != null) StaticRow(str(R.string.settings_rukoo_server_usage, Formatter.formatShortFileSize(context, usage.bytes)))
        }
        SettingsText(str(R.string.settings_rukoo_stored_help)); SectionTitle(str(R.string.settings_rukoo_can_see))
        SettingsCard {
            StaticRow(str(R.string.settings_rukoo_see_email)); StaticRow(str(R.string.settings_rukoo_see_devices))
            StaticRow(str(R.string.settings_rukoo_see_records)); StaticRow(str(R.string.settings_rukoo_see_ip))
        }
        SectionTitle(str(R.string.settings_rukoo_cant_see)); SettingsCard { StaticRow(str(R.string.settings_rukoo_cant_see_help)) }
        SettingsSection(R.string.settings_rukoo_services) {
            if (info != null) StaticRow(operator ?: hostOf(status.server), str(R.string.settings_rukoo_operator_help))
            else StaticRow(str(if (status.server.isNotEmpty()) R.string.settings_rukoo_server_unreachable else R.string.settings_rukoo_server_none))
            if (info != null && hosting?.company != null) {
                val law = if (hosting.country == "US") " " + str(R.string.settings_rukoo_us_law) else ""
                StaticRow(hosting.company, str(R.string.settings_rukoo_host_help, country, where) + law)
            }
            if (jevOn) ResRow(R.string.settings_rukoo_typesafe, R.string.settings_rukoo_typesafe_help)
            ResRow(R.string.settings_rukoo_mail_providers, R.string.settings_rukoo_mail_providers_help)
            ResRow(R.string.settings_rukoo_nobody_else, R.string.settings_rukoo_nobody_else_help)
        }
        GapCard(16.dp) {
            val policy = info?.operator?.privacy
            if (policy != null) {
                LinkRow(str(R.string.settings_rukoo_policy), str(R.string.settings_rukoo_policy_help, operator ?: hostOf(status.server)), policy)
            }
            LinkRow(str(R.string.settings_rukoo_protocol), str(R.string.settings_rukoo_protocol_help), PROTOCOL_URL)
            LinkRow(str(R.string.settings_rukoo_self_host), str(R.string.settings_rukoo_self_host_help), SELF_HOST_URL)
        }
    }
}
@Composable private fun waitText(seconds: Long): String {
    val s = seconds.coerceAtLeast(1)
    return when {
        s < 60 -> pluralStringResource(R.plurals.settings_rukoo_code_wait_seconds, s.toInt(), s.toInt())
        s < 3600 -> ((s + 59) / 60).toInt().let { pluralStringResource(R.plurals.settings_rukoo_code_wait_minutes, it, it) }
        else -> ((s + 3599) / 3600).toInt().let { pluralStringResource(R.plurals.settings_rukoo_code_wait_hours, it, it) }
    }
}
@Composable private fun CheckRow(text: String, checked: Boolean, enabled: Boolean, onChange: (Boolean) -> Unit) =
    CenteredRow(Modifier.fillMaxWidth().toggleable(checked, enabled = enabled, role = Role.Checkbox, interactionSource = null,
        indication = Rk.indication(Rk.shapes.control), onValueChange = onChange).padding(vertical = 6.dp), gap = 10.dp) {
        MailCheckbox(checked); Text(text, style = Rk.type.text13, color = Rk.colors.text, modifier = Modifier.weight(1f))
    }
/** Up to this wait, in seconds, Send a new code counts down; a longer one (the hourly or daily limit) is said in the error line. */
private const val CODE_COUNTDOWN = 90
@Composable private fun CodeStepFields(step: RukooAccountModel.CodeStep, value: String, onValueChange: (String) -> Unit, resendAt: Long, working: Boolean,
    onResend: () -> Unit, onDone: () -> Unit) {
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(resendAt) {
        now = System.currentTimeMillis()
        while (now < resendAt) { delay(1000); now = System.currentTimeMillis() }
    }
    val left = ((resendAt - now + 999) / 1000).coerceAtLeast(0).toInt(); val focus = remember { FocusRequester() }
    LaunchedEffect(step) { runCatching { focus.requestFocus() } }
    SpacedColumn(10.dp) {
        Hairline()
        val sent = when {
            step.notSent -> R.string.settings_rukoo_code_not_sent
            step.inviteFailed -> R.string.settings_rukoo_code_invite_failed
            step.resent -> R.string.settings_rukoo_code_resent
            else -> R.string.settings_rukoo_code_sent
        }
        Text(str(sent, step.email), Modifier.padding(top = 4.dp), style = Rk.type.text13.copy(lineHeight = Rk.type.text13.fontSize * 1.45f),
            color = Rk.colors.text2)
        RkTextField(value, onValueChange, label = str(R.string.settings_rukoo_code_label), help = str(R.string.settings_rukoo_code_help),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Ascii, imeAction = ImeAction.Done, autoCorrectEnabled = false),
            keyboardActions = KeyboardActions(onDone = { onDone() }), enabled = !working, focusRequester = focus)
        RkLinkButton(if (left in 1..CODE_COUNTDOWN) pluralStringResource(R.plurals.settings_rukoo_code_resend_in, left, left)
            else str(R.string.settings_rukoo_code_resend), onResend, Modifier.offset(x = (-4).dp), enabled = left <= 0 && !working)
    }
}
@Composable fun RukooFormPage(app: AppViewModel, nav: SettingsNav, form: Form) {
    val model = rukooAccountModel(app); val account = model.account ?: return
    val ui by model.ui.collectAsStateWithLifecycle(); val status by account.status.collectAsStateWithLifecycle()
    val toast = LocalRkToast.current; val res = LocalContext.current.resources
    val route = when (form) {
        Form.SIGN_UP -> SettingsRoutes.RUKOO_SIGNUP
        Form.SIGN_IN -> SettingsRoutes.RUKOO_SIGNIN
        Form.RECOVER -> SettingsRoutes.RUKOO_RECOVER
    }
    // A visit's start and end come from the settings stack (RukooAccountModel.pageShown): folding composes this page again within one visit.
    LaunchedEffect(Unit) { model.fill(route) }
    val info = ui.info ?: status.info; val working = ui.working
    fun field(name: String) = model.fields[name].orEmpty()
    fun set(name: String, value: String) { model.fields[name] = value }
    val carried by app.carriedJoin.collectAsStateWithLifecycle()
    val lang = currentLocale().language // the language a code's email comes in
    val code = ui.code?.takeIf { it.form == form && it.server == status.server }
    // A sign-in or sign-up that carried an invitation link closes Settings back to Chat, which opens Join (RUK-234, contract §3.3, §5.10).
    fun leave(@StringRes text: Int, joinWithLink: Boolean) {
        if (joinWithLink) { model.joinShown(); app.closeOverlay(); app.setMode(AppMode.CHAT) } else nav.pop()
        toast.showToast(res.getString(text))
    }
    fun submit() = model.submit(form, carried, lang) { text -> if (form != Form.SIGN_UP) leave(text, model.ui.value.joinWithLink) }
    ui.recoveryKey?.let { RecoveryKeyDialog(it) { model.recoveryKeyShown(); leave(R.string.settings_rukoo_welcome, ui.joinWithLink) } }
    SettingsPageBody {
        if (form == Form.SIGN_UP && info?.signups == "closed") { SettingsText(str(R.string.settings_rukoo_closed)); return@SettingsPageBody }
        if (form == Form.RECOVER) SettingsText(str(R.string.settings_rukoo_recover_help))
        if (carried != null && form != Form.RECOVER) NoteBox(str(R.string.settings_rukoo_link_note, hostOf(status.server)))
        Spacer(Modifier.height(12.dp))
        SpacedColumn(14.dp,
            Modifier.fillMaxWidth().rkSurface(null, Rk.shapes.panel, Rk.colors.panel).border(1.dp, Rk.colors.border, Rk.shapes.panel).padding(16.dp)) {
            RkTextField(field("email"), { set("email", it); model.emailChanged(it) }, label = str(R.string.settings_setup_fields_email),
                placeholder = str(R.string.settings_setup_fields_email_example), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email,
                imeAction = ImeAction.Next, autoCorrectEnabled = false), enabled = !working)
            if (form == Form.RECOVER) RkTextField(field("recoveryKey"), { set("recoveryKey", it) }, label = str(R.string.settings_rukoo_recovery_key_field),
                placeholder = "XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX", mono = true,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Next, autoCorrectEnabled = false),
                enabled = !working)
            RkTextField(field("password"), { set("password", it) },
                label = str(if (form == Form.RECOVER) R.string.settings_rukoo_new_password else R.string.settings_setup_fields_password),
                help = if (form == Form.SIGN_IN) null else str(R.string.settings_rukoo_password_help), password = true,
                keyboardOptions = KeyboardOptions(imeAction = if (form == Form.SIGN_IN) ImeAction.Done else ImeAction.Next),
                keyboardActions = KeyboardActions(onDone = { submit() }), enabled = !working)
            if (form != Form.SIGN_IN) RkTextField(field("repeat"), { set("repeat", it) }, label = str(R.string.settings_rukoo_repeat), password = true,
                keyboardOptions = KeyboardOptions(imeAction = if (form == Form.SIGN_UP && info?.signups == "invite") ImeAction.Next else ImeAction.Done),
                enabled = !working)
            // A workspace invitation link works here too (contract §2.12, §3.3); a carried one already does. A server that checks
            // addresses takes the invite code instead of a code by email, so there the field is optional.
            val linkWorks = info?.let { it.teamChat && it.workspace?.inviteSignups == true } == true
            val verified = info?.codesFor("signup") == true
            if (form == Form.SIGN_UP && info?.signups == "invite" && !(carried != null && linkWorks)) {
                val helps = listOfNotNull(if (verified) str(R.string.settings_rukoo_invite_optional_help) else null,
                    if (linkWorks) str(R.string.settings_rukoo_invite_chat_help) else null)
                RkTextField(field("invite"), { set("invite", it) },
                    label = str(if (verified) R.string.settings_rukoo_invite_optional else R.string.settings_rukoo_invite),
                    help = helps.takeIf { it.isNotEmpty() }?.joinToString(" "), keyboardOptions = KeyboardOptions(autoCorrectEnabled = false),
                    enabled = !working)
            }
            if (form == Form.SIGN_UP) {
                CheckRow(str(R.string.settings_rukoo_understand), field("understand") == "on", enabled = !working) { set("understand", if (it) "on" else "") }
            }
            if (code != null) {
                CodeStepFields(step = code, value = field("emailCode"), onValueChange = { set("emailCode", it) }, resendAt = ui.resendAt, working = working,
                    onResend = { model.sendCode(form, lang) }, onDone = { submit() })
            }
            ui.formError?.let { e ->
                when (e) {
                    is FormError.Locked -> SpacedColumn(2.dp) {
                        ErrorLine(str(R.string.settings_rukoo_code_locked))
                        RkLinkButton(str(R.string.settings_rukoo_code_email_me), { model.sendCode(form, lang) }, Modifier.offset(x = (-4).dp),
                            enabled = !working)
                    }
                    else -> ErrorLine(when (e) {
                        is FormError.Code -> when {
                            e.code == "code_wrong" && (e.attemptsLeft ?: 0) > 0 ->
                                pluralStringResource(R.plurals.settings_rukoo_code_wrong, e.attemptsLeft!!, e.attemptsLeft)
                            e.code == "code_wrong" -> str(R.string.settings_rukoo_code_wrong_last)
                            else -> str(accountErrorRes(e.code))
                        }
                        is FormError.Text -> str(e.res)
                        is FormError.OtherServer -> str(R.string.chat_join_other_host, e.host, hostOf(status.server))
                        is FormError.Wait -> waitText(e.seconds)
                        FormError.Locked -> ""
                    })
                }
            }
            CenteredRow(Modifier.fillMaxWidth(), gap = 8.dp) {
                Spacer(Modifier.weight(1f)); if (working) Spinner(size = 14.dp)
                val label = when {
                    working -> R.string.settings_rukoo_working
                    form == Form.SIGN_UP -> R.string.settings_rukoo_create
                    form == Form.SIGN_IN -> R.string.settings_rukoo_sign_in
                    else -> R.string.settings_rukoo_recover_submit
                }
                RkButton(str(label), onClick = ::submit, kind = RkButtonKind.PRIMARY, enabled = !working)
            }
        }
    }
}
@Composable internal fun PasswordDialog(title: String, help: String, confirmLabel: String, onDismiss: () -> Unit, danger: Boolean = false,
    onPassword: (String) -> Unit) {
    var password by remember { mutableStateOf("") }
    ConfirmDialog(title, text = help, confirmLabel = confirmLabel, danger = danger, confirmEnabled = password.isNotEmpty(), onDismiss = onDismiss,
        onConfirm = { if (password.isNotEmpty()) onPassword(password) }) {
        RkTextField(password, { password = it }, label = str(R.string.settings_setup_fields_password), password = true,
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
            keyboardActions = KeyboardActions(onDone = { if (password.isNotEmpty()) onPassword(password) }))
    }
}
@Composable internal fun ChangePasswordDialog(onDismiss: () -> Unit, onChange: (String, String) -> Unit) {
    var current by remember { mutableStateOf("") }; var next by remember { mutableStateOf("") }
    var repeat by remember { mutableStateOf("") }; var error by remember { mutableStateOf<Int?>(null) }
    fun submit() {
        error = when {
            current.isEmpty() -> null
            next.codePointCount(0, next.length) < AccountService.MIN_PASSWORD -> R.string.account_errors_weak_password
            next != repeat -> R.string.settings_rukoo_mismatch
            else -> return onChange(current, next)
        }
    }
    ConfirmDialog(str(R.string.settings_rukoo_change_password), text = str(R.string.settings_rukoo_change_password_help),
        confirmLabel = str(R.string.settings_rukoo_change_password), confirmEnabled = current.isNotEmpty(), onDismiss = onDismiss, onConfirm = ::submit) {
        RkTextField(current, { current = it }, label = str(R.string.settings_rukoo_current_password), password = true)
        RkTextField(next, { next = it }, label = str(R.string.settings_rukoo_new_password), password = true, help = str(R.string.settings_rukoo_password_help))
        RkTextField(repeat, { repeat = it }, label = str(R.string.settings_rukoo_repeat), password = true); error?.let { ErrorLine(str(it)) }
    }
}
@Composable fun RecoveryKeyDialog(key: String, onDone: () -> Unit) {
    val context = LocalContext.current; val toast = LocalRkToast.current
    val copied = str(R.string.settings_rukoo_copied)
    Dialog(onDismissRequest = {}, properties = DialogProperties(dismissOnBackPress = false, dismissOnClickOutside = false)) {
        val c = Rk.colors; val shape = Rk.shapes.window
        SpacedColumn(12.dp, Modifier.popIn(140).widthIn(max = 480.dp).fillMaxWidth().rkSurface(Rk.elevation.overlay, shape, c.raised)
            .border(1.dp, c.border, shape).padding(start = 20.dp, end = 20.dp, top = 20.dp, bottom = 16.dp)) {
            Text(str(R.string.settings_rukoo_key_title), style = Rk.type.dialogTitle, color = c.text)
            Text(str(R.string.settings_rukoo_key_help), style = Rk.type.text13.copy(lineHeight = Rk.type.text13.fontSize * 1.5f), color = c.text2)
            BoxWithConstraints(Modifier.fillMaxWidth().background(c.panel2, Rk.shapes.control).border(1.dp, c.borderStrong, Rk.shapes.control)
                .padding(horizontal = 12.dp, vertical = 14.dp)) {
                val shown = if (maxWidth >= 380.dp) key else key.split('-').chunked(4).joinToString("\n") { it.joinToString("-") }
                SelectionContainer {
                    Text(shown, Modifier.fillMaxWidth(), style = Rk.type.mono.copy(fontFamily = RukooMono, fontSize = 15.sp, letterSpacing = 0.04.sp * 15,
                        lineHeight = 24.sp), color = c.text, textAlign = TextAlign.Center, softWrap = false)
                }
            }
            CenteredRow(Modifier.fillMaxWidth()) {
                RkButton(str(R.string.settings_rukoo_copy), { copySensitive(context, "Rukoo", key); toast.showToast(copied) },
                    kind = RkButtonKind.SECONDARY, size = RkButtonSize.SMALL)
                Spacer(Modifier.weight(1f)); RkButton(str(R.string.settings_rukoo_key_saved), onDone, kind = RkButtonKind.PRIMARY)
            }
        }
    }
}
/** Pairing with a computer, importing from it, and adding accounts, for onboarding and Settings alike. Secrets pass through, never kept in state. */
class SetupModel(private val services: AppServices,
    private val systemLanguage: () -> String? = { runCatching { Resources.getSystem().configuration.locales[0]?.language }.getOrNull() }) : ViewModel() {
    enum class PairStep { FORM, PAIRING, PAIRED, CHECKING, IMPORTING, DONE }
    data class PairUi(val step: PairStep = PairStep.FORM, val address: String = "", val computer: PairedComputer? = null, val exportOpen: Boolean = false,
        val result: ImportResult? = null, val error: Throwable? = null)
    data class HelloUi(val loading: Boolean = false, val hello: HelloResponse? = null, val error: Throwable? = null)
    enum class AddKind { IMAP, GOOGLE, DEMO, CLIENT }
    data class AddUi(val working: AddKind? = null, val error: Throwable? = null, val added: Account? = null, val googleClient: GoogleClient? = null,
        val clientLoaded: Boolean = false, val clientImported: Boolean = false)
    private val _pair = MutableStateFlow(PairUi())
    val pair: StateFlow<PairUi> = _pair.asStateFlow()
    private val _hellos = MutableStateFlow<Map<String, HelloUi>>(emptyMap())
    val hellos: StateFlow<Map<String, HelloUi>> = _hellos.asStateFlow()
    private val _add = MutableStateFlow(AddUi())
    val add: StateFlow<AddUi> = _add.asStateFlow()
    private var addJob: Job? = null
    private val _settingsStack = MutableStateFlow(emptyList<String>())
    val settingsStack: StateFlow<List<String>> = _settingsStack.asStateFlow()
    fun setSettingsStack(stack: List<String>) { _settingsStack.value = stack }
    var importLeavesSettings: Boolean = false
        private set
    fun continueImportInSettings() { importLeavesSettings = true; _settingsStack.value = listOf(SettingsRoutes.IMPORT) }
    fun settingsClosed() {
        importLeavesSettings = false
        _settingsStack.value = emptyList(); drafts.clear()
    }
    /** Unfinished form fields by key ([rememberDraft]), passwords included: memory only, never the activity's saved Bundle. */
    internal val drafts = mutableMapOf<String, Any?>()
    fun clearDrafts(prefix: String) { drafts.keys.removeAll { it.startsWith(prefix) } }
    fun rebaseDrafts(prefix: String, base: Any) {
        val key = prefix + BASE
        if (drafts[key] != base) { clearDrafts(prefix); drafts[key] = base }
    }
    // Each pairing step bumps this; an answer that arrives after the user moved on (back, another computer) is dropped.
    private var generation = 0L
    private fun next(ui: PairUi): Long { _pair.value = ui; return ++generation }
    private fun settle(gen: Long, transform: (PairUi) -> PairUi) { if (gen == generation) _pair.update(transform) }
    private val importing: Boolean get() = _pair.value.step == PairStep.IMPORTING
    fun pair(address: String, code: String) {
        if (_pair.value.step == PairStep.PAIRING || importing) return
        val typed = address.trim(); val gen = next(PairUi(step = PairStep.PAIRING, address = typed))
        viewModelScope.launch { // not cancelled when the user leaves: a pairing the computer made is kept
            recoverUnlessCancelled({ e -> settle(gen) { PairUi(step = PairStep.FORM, address = typed, error = e) } }) {
                val computer = services.desktop.pair(address, code); if (gen == generation) clearDrafts(DRAFT_PAIR)
                settle(gen) { PairUi(step = PairStep.PAIRED, address = typed, computer = computer, exportOpen = computer.exportUntil != null) }
            }
        }
    }
    fun offerImport(computer: PairedComputer) {
        if (importing) return
        next(PairUi(step = PairStep.PAIRED, address = computer.address, computer = computer, exportOpen = computer.exportUntil != null)); checkExport()
    }
    fun checkExport() {
        val computer = _pair.value.computer ?: return; if (importing) return
        val gen = next(_pair.value.copy(step = PairStep.CHECKING, error = null))
        viewModelScope.launch {
            recoverUnlessCancelled({ e -> settle(gen) { it.copy(step = PairStep.PAIRED, error = e) } }) {
                val hello = services.desktop.hello(computer.pairingId); putHello(computer.pairingId, HelloUi(hello = hello))
                settle(gen) { it.copy(step = PairStep.PAIRED, exportOpen = hello.exportUntil != null) }
            }
        }
    }
    fun importFrom() {
        val computer = _pair.value.computer ?: return; if (importing) return
        val gen = next(_pair.value.copy(step = PairStep.IMPORTING, error = null))
        viewModelScope.launch {
            try {
                val bundle = services.desktop.export(computer.pairingId)
                val result = DesktopImport.apply(bundle = bundle, pairingId = computer.pairingId, mail = services.mail, agentStore = services.agentSettings,
                    settingsStore = services.settings, systemLanguage = systemLanguage())
                clearDrafts(DRAFT_AGENT) // the agent cards start from what came over
                settle(gen) { it.copy(step = PairStep.DONE, result = result, exportOpen = false) }
            } catch (e: CancellationException) { throw e } catch (e: Exception) {
                val closed = e is DesktopException && e.code == DesktopErrors.EXPORT_CLOSED
                settle(gen) { it.copy(step = PairStep.PAIRED, error = e, exportOpen = if (closed) false else it.exportOpen) }
            }
        }
    }
    fun resetPair() {
        if (importing) return
        clearDrafts(DRAFT_PAIR); next(PairUi())
    }
    fun refreshHello(pairingId: String) {
        if (_hellos.value[pairingId]?.loading == true) return
        putHello(pairingId, (_hellos.value[pairingId] ?: HelloUi()).copy(loading = true, error = null))
        viewModelScope.launch {
            val next = recoverUnlessCancelled({ e -> HelloUi(error = e) }) { HelloUi(hello = services.desktop.hello(pairingId)) }
            putHello(pairingId, next)
        }
    }
    private val _testingComputers = MutableStateFlow<Set<String>>(emptySet())
    val testingComputers: StateFlow<Set<String>> = _testingComputers.asStateFlow()
    fun testComputer(pairingId: String) {
        if (pairingId in _testingComputers.value) return
        _testingComputers.update { it + pairingId }; refreshHello(pairingId)
        viewModelScope.launch {
            try {
                coroutineScope {
                    for (program in ComputerProgram.entries) launch {
                        try { services.agents.test(AgentIds.computer(pairingId, program)) } catch (e: CancellationException) { throw e } catch (_: Exception) {}
                    }
                }
            } finally { _testingComputers.update { it - pairingId } }
        }
    }
    fun forget(pairingId: String, done: () -> Unit = {}) {
        viewModelScope.launch {
            runCatching { services.desktop.forget(pairingId) }; _hellos.update { it - pairingId }
            done()
        }
    }
    private fun putHello(pairingId: String, hello: HelloUi) = _hellos.update { it + (pairingId to hello) }
    fun syncAccount(id: String) { viewModelScope.launch { runCatching { services.mail.refresh(id) } } }
    fun setDefaultAccount(id: String) { viewModelScope.launch { services.settings.update { it.copy(defaultAccountId = id) } } }
    fun removeAccount(id: String, done: (Throwable?) -> Unit) {
        viewModelScope.launch {
            val failure = recoverUnlessCancelled({ e -> e }) {
                services.mail.removeAccount(id)
                if (services.settingsSnapshot.value.defaultAccountId == id) services.settings.update { it.copy(defaultAccountId = null) }
                null
            }
            done(failure)
        }
    }
    fun loadGoogleClient() {
        viewModelScope.launch {
            val client = runCatching { services.mail.googleClient() }.getOrNull(); _add.update { it.copy(googleClient = client, clientLoaded = true) }
        }
    }
    fun addImap(input: ImapAccountInput) = runAdd(AddKind.IMAP) { services.mail.addImapAccount(input) }
    fun addDemo() = runAdd(AddKind.DEMO) { services.mail.addDemoAccount() }
    fun signInWithGoogle(openUrl: (String) -> Unit, reauthAccountId: String? = null) =
        runAdd(AddKind.GOOGLE) { services.mail.signInWithGoogle(openUrl, reauthAccountId) }
    fun importClientFile(text: String) = launchAdd(AddKind.CLIENT) {
        val client = GoogleClientFile.parse(text) ?: throw GoogleClientFile.Invalid(); services.mail.setGoogleClient(client)
        _add.update { it.copy(working = null, googleClient = client, clientLoaded = true, clientImported = true) }
    }
    fun cancelAdd() { addJob?.cancel() }
    fun clearAddError() = _add.update { it.copy(error = null) }
    fun consumeAdded() = _add.update { it.copy(added = null, clientImported = false) }
    private fun runAdd(kind: AddKind, block: suspend () -> Account) = launchAdd(kind) {
        val account = block(); clearDrafts(DRAFT_IMAP)
        _add.update { it.copy(working = null, added = account) }
    }
    private fun launchAdd(kind: AddKind, block: suspend () -> Unit) {
        if (_add.value.working != null) return
        _add.update { it.copy(working = kind, error = null) }
        addJob = viewModelScope.launch {
            try {
                block()
            } catch (e: CancellationException) {
                _add.update { it.copy(working = null) }; throw e
            } catch (e: Exception) { _add.update { it.copy(working = null, error = e) } }
        }
    }
    companion object {
        const val DRAFT_IMAP = "imap:"; const val DRAFT_PAIR = "pair:"
        const val DRAFT_AGENT = "agent:"; private const val BASE = "\u0000base"
    }
}
@Composable fun <T> rememberDraft(model: SetupModel, key: String, base: Any? = null, initial: () -> T): MutableState<T> =
    remember(model, key, base) { DraftState(model.drafts, key, initial) }
private class DraftState<T>(private val drafts: MutableMap<String, Any?>, private val key: String, initial: () -> T) : MutableState<T> {
    @Suppress("UNCHECKED_CAST") private val state = mutableStateOf(if (key in drafts) drafts[key] as T else initial())
    override var value: T
        get() = state.value
        set(v) { state.value = v; drafts[key] = v }
    override fun component1(): T = value
    override fun component2(): (T) -> Unit = { value = it }
}
/** Settings > Rukoo account's work (desktop's rukoo-account.js); the form fields live here, outside any Bundle, so a password is never saved. */
class RukooAccountModel(services: AppServices, private val devHosts: Boolean = BuildConfig.DEBUG) : ViewModel() {
    val account: AccountService? = services.account
    private val workspaces: Workspaces? = services.workspaces
    data class Ui(val info: ServerInfo? = null, val infoFailed: Boolean = false, val details: AccountDetails? = null, val detailsFailed: Boolean = false,
        val working: Boolean = false, val formError: FormError? = null, val recoveryKey: String? = null, val joinWithLink: Boolean = false,
        val code: CodeStep? = null, val resendAt: Long = 0)
    data class CodeStep(val form: Form, val email: String, val server: String, val resent: Boolean = false, val inviteFailed: Boolean = false,
        val notSent: Boolean = false)
    sealed interface FormError {
        data class Code(val code: String, val attemptsLeft: Int? = null) : FormError
        data class Text(@StringRes val res: Int) : FormError
        data class OtherServer(val host: String) : FormError
        data object Locked : FormError
        data class Wait(val seconds: Long) : FormError
    }
    sealed interface InviteInput {
        data class Code(val code: String) : InviteInput
        data class Link(val link: InviteLink) : InviteInput
        /** A link for another server: refused here, so its secret never leaves the phone. */
        data class OtherServer(val host: String) : InviteInput
    }
    private val _ui = MutableStateFlow(Ui())
    val ui: StateFlow<Ui> = _ui.asStateFlow(); val fields = mutableStateMapOf<String, String>()
    private var filled: Pair<String, Long>? = null
    init {
        val acc = account
        if (acc != null) {
            viewModelScope.launch {
                acc.status.map { it.signedIn }.distinctUntilChanged().collect {
                    _ui.update { u -> u.copy(details = null, detailsFailed = false) }; filled = null
                }
            }
            viewModelScope.launch { acc.status.map { it.server }.distinctUntilChanged().drop(1).collect { dropCode() } }
        }
    }
    fun fill(page: String, force: Boolean = false) {
        val acc = account ?: return; val now = System.currentTimeMillis()
        val last = filled; if (!force && last != null && last.first == page && now - last.second < FILL_AGAIN_AFTER) return
        filled = page to now
        viewModelScope.launch {
            if (acc.server.isNotEmpty()) recoverUnlessCancelled({ _ui.update { it.copy(infoFailed = true) } }) {
                val info = acc.serverInfo(); _ui.update { it.copy(info = info, infoFailed = false) }
            }
            if (acc.signedIn && (page == SettingsRoutes.RUKOO || page == SettingsRoutes.RUKOO_PRIVACY)) {
                recoverUnlessCancelled({ _ui.update { it.copy(detailsFailed = true) } }) {
                    val details = acc.details(); _ui.update { it.copy(details = details, detailsFailed = false) }
                }
            }
        }
    }
    private fun refill() {
        val page = filled?.first; filled = null
        if (page != null) fill(page, force = true)
    }
    fun clearFormError() = _ui.update { it.copy(formError = null) }
    private var visiting: Form? = null; private var requesting: Form? = null
    fun pageShown(route: String?) {
        val form = formOf(route); val was = visiting
        if (was == form) return
        visiting = form; if (was != null) left(was)
        if (form != null) entered(form)
    }
    private fun entered(form: Form) {
        clearFormError(); val step = _ui.value.code
        val stale = step != null && (step.form != form || step.server != account?.server); if (stale || (requesting != null && requesting != form)) dropCode()
    }
    // A sign-in's or recovery's code step goes with the form: the lock may be over at the next visit. A sign-up's stays.
    private fun left(form: Form) { if (form != Form.SIGN_UP && (_ui.value.code?.form == form || requesting == form)) dropCode() }
    fun emailChanged(value: String) {
        val step = _ui.value.code ?: return; if (AccountKeys.normalizeEmail(value) != step.email) dropCode()
    }
    private fun dropCode() {
        codeRequests += 1; requesting = null
        fields.remove("emailCode"); _ui.update { it.copy(code = null) }
    }
    fun sendCode(form: Form, lang: String, inviteFailed: Boolean = false) {
        val acc = account ?: return; val email = fields["email"].orEmpty()
        val address = AccountKeys.normalizeEmail(email); val purpose = if (form == Form.SIGN_UP) "signup" else "unlock"
        val at = acc.server; val asked = ++codeRequests
        requesting = form
        fun current() = asked == codeRequests && acc.server == at && AccountKeys.normalizeEmail(fields["email"].orEmpty()) == address
        _ui.update { it.copy(working = true, formError = null) }
        viewModelScope.launch {
            try {
                val sent = acc.requestCode(email, purpose, lang); if (!current()) return@launch
                val was = _ui.value.code; val again = was != null && was.form == form && was.email == sent.email && was.server == at
                _ui.update {
                    it.copy(code = CodeStep(form, sent.email, at, resent = again, inviteFailed = inviteFailed && !again),
                        resendAt = System.currentTimeMillis() + CODE_GAP * 1000)
                }
            } catch (e: CancellationException) { throw e } catch (e: Exception) {
                AppLog.w(TAG, "a code by email was not sent", e); if (!current()) return@launch
                val err = e as? AccountError
                if (err?.code == "rate_limited") {
                    // The step shows anyway: the long code of an email sent before works on any device (server/PROTOCOL.md, POST /v1/email-code).
                    val wait = err.retryAfter ?: CODE_GAP
                    _ui.update {
                        val step = it.code?.takeIf { s -> s.form == form && s.email == address && s.server == at }
                            ?: CodeStep(form, address, at, notSent = true)
                        it.copy(code = step, formError = FormError.Wait(wait), resendAt = System.currentTimeMillis() + wait * 1000)
                    }
                } else _ui.update { it.copy(formError = FormError.Code(err?.code ?: "server")) }
            } finally {
                if (asked == codeRequests) requesting = null
                _ui.update { it.copy(working = false) }
            }
        }
    }
    private var codeRequests = 0
    fun recoveryKeyShown() = _ui.update { it.copy(recoveryKey = null) }
    fun joinShown() = _ui.update { it.copy(joinWithLink = false) }
    enum class Form { SIGN_UP, SIGN_IN, RECOVER }
    fun submit(form: Form, carriedLink: InviteLink? = null, lang: String = "en", done: (Int) -> Unit) {
        val acc = account ?: return; if (_ui.value.working) return
        val f = fields.toMap(); val email = f["email"].orEmpty()
        val password = f["password"].orEmpty()
        fun stop(error: FormError) = _ui.update { it.copy(formError = error) }
        if (form != Form.SIGN_IN) {
            if (password.codePointCount(0, password.length) < AccountService.MIN_PASSWORD) return stop(FormError.Code("weak_password"))
            if (password != f["repeat"].orEmpty()) return stop(FormError.Text(R.string.settings_rukoo_mismatch))
        }
        if (form == Form.SIGN_UP && f["understand"] != "on") return stop(FormError.Text(R.string.settings_rukoo_need_understand))
        val servers = InviteLink.sameServers(acc.server); val invite = if (form == Form.SIGN_UP) inviteInput(f["invite"].orEmpty(), servers, devHosts) else null
        if (invite is InviteInput.OtherServer) return stop(FormError.OtherServer(invite.host))
        val carried = carriedLink?.takeIf { it.server in servers && form != Form.RECOVER }; val at = acc.server
        val shown = _ui.value.code?.takeIf { it.form == form && it.server == at }; val emailCode = if (shown != null) f["emailCode"].orEmpty().trim() else ""
        val invited = invite is InviteInput.Code && invite.code.isNotBlank()
        if (form == Form.SIGN_UP && shown != null && emailCode.isEmpty() && !invited) return stop(FormError.Text(R.string.settings_rukoo_code_missing))
        _ui.update { it.copy(working = true, formError = null) }
        viewModelScope.launch {
            var codeNext: Boolean? = null
            try {
                when (form) {
                    Form.SIGN_UP -> {
                        val res = when {
                            invite is InviteInput.Link -> acc.signUp(email, password, workspaceInvite = invite.link, emailCode = emailCode)
                            invite is InviteInput.Code && invite.code.isBlank() && carried != null ->
                                acc.signUp(email, password, workspaceInvite = carried, emailCode = emailCode)
                            invite is InviteInput.Code -> acc.signUp(email, password, invite.code, emailCode = emailCode)
                            else -> acc.signUp(email, password, "", emailCode = emailCode)
                        }
                        // Chat opens the Join sheet with the link next time it shows, also after a restart (§3.3).
                        val link = (invite as? InviteInput.Link)?.link ?: carried
                        if (link != null) workspaces?.rememberJoin(link)
                        _ui.update { it.copy(recoveryKey = res.recoveryKey, joinWithLink = link != null) }
                    }
                    Form.SIGN_IN -> {
                        acc.signIn(email, password, emailCode)
                        if (carried != null) { workspaces?.rememberJoin(carried); _ui.update { it.copy(joinWithLink = true) } }
                    }
                    Form.RECOVER -> acc.recover(email, f["recoveryKey"].orEmpty(), password, emailCode)
                }
                fields.clear(); _ui.update { it.copy(code = null) }
                refill()
                done(if (form == Form.SIGN_UP) R.string.settings_rukoo_welcome else R.string.settings_rukoo_signed_in)
            } catch (e: CancellationException) { throw e } catch (e: Exception) {
                AppLog.w(TAG, "the account form failed", e); val err = e as? AccountError
                val code = err?.code ?: "server"
                // The step as it is now: leaving the form or changing the address or server meanwhile dropped the one shown at the submit.
                val step = _ui.value.code?.takeIf { it.form == form && it.server == at }
                when {
                    // A code was sent already: the invite code typed since didn't work, and the emailed code still does.
                    form == Form.SIGN_UP && code == "code_required" && step != null && step.email == AccountKeys.normalizeEmail(email) ->
                        stop(FormError.Text(R.string.settings_rukoo_code_invite_wrong))
                    form == Form.SIGN_UP && code == "code_required" -> codeNext = invited
                    form != Form.SIGN_UP && code == "locked" && step != null -> stop(FormError.Text(R.string.settings_rukoo_code_missing))
                    form != Form.SIGN_UP && code == "locked" && step == null && acc.status.value.info?.codesFor("unlock") == true -> stop(FormError.Locked)
                    else -> stop(FormError.Code(code, err?.attemptsLeft))
                }
            } finally { _ui.update { it.copy(working = false) } }
            if (acc.server == at) codeNext?.let { inviteFailed -> sendCode(form, lang, inviteFailed) }
        }
    }
    fun <T> run(work: suspend (AccountService) -> T, failed: (String) -> Unit, done: (T) -> Unit = {}) {
        val acc = account ?: return; _ui.update { it.copy(working = true) }
        viewModelScope.launch {
            try {
                done(work(acc))
            } catch (e: CancellationException) { throw e } catch (e: Exception) {
                AppLog.w(TAG, "an account action failed", e); failed((e as? AccountError)?.code ?: "server")
            } finally { _ui.update { it.copy(working = false) }; refill() }
        }
    }
    fun setServer(url: String, failed: (String) -> Unit, done: () -> Unit) {
        _ui.update { it.copy(info = null, infoFailed = false) }; run({ it.setServer(url.trim()) }, failed) { done() }
    }
    fun newRecoveryKey(password: String, failed: (String) -> Unit) =
        run({ it.newRecoveryKey(password) }, failed) { key -> _ui.update { u -> u.copy(recoveryKey = key) } }
    @OptIn(ExperimentalSerializationApi::class) fun export(resolver: ContentResolver, uri: Uri, done: (Boolean) -> Unit) {
        val acc = account ?: return
        viewModelScope.launch {
            val ok = withContext(Dispatchers.IO) {
                runCatching {
                    val text = PRETTY.encodeToString(JsonObject.serializer(), acc.exportData())
                    resolver.openOutputStream(uri, "wt")!!.use { it.write(text.toByteArray(Charsets.UTF_8)) }
                }.isSuccess
            }
            done(ok)
        }
    }
    companion object {
        private const val FILL_AGAIN_AFTER = 15_000L; private const val TAG = "RukooAccount"
        const val CODE_GAP = 60L
        fun formOf(route: String?): Form? = when (route) {
            SettingsRoutes.RUKOO_SIGNUP -> Form.SIGN_UP
            SettingsRoutes.RUKOO_SIGNIN -> Form.SIGN_IN
            SettingsRoutes.RUKOO_RECOVER -> Form.RECOVER
            else -> null
        }
        fun inviteInput(text: String, servers: List<String>, devHosts: Boolean): InviteInput {
            val link = InviteLink.parse(text, devHosts) ?: return InviteInput.Code(text)
            return if (link.server in servers) InviteInput.Link(link) else InviteInput.OtherServer(hostOf(link.server))
        }
        // JSON.stringify(data, null, 2), as desktop writes the export.
        @OptIn(ExperimentalSerializationApi::class) private val PRETTY = Json { prettyPrint = true; prettyPrintIndent = "  " }
    }
}
