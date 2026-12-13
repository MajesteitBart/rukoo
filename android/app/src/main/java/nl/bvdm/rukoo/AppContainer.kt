package nl.bvdm.rukoo

import android.app.Application
import android.content.Context
import android.net.Uri
import android.os.SystemClock
import androidx.lifecycle.*
import androidx.sqlite.driver.AndroidSQLiteDriver
import java.io.File
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import kotlinx.serialization.json.JsonObject
import nl.bvdm.rukoo.account.*
import nl.bvdm.rukoo.agents.*
import nl.bvdm.rukoo.agents.adapters.*
import nl.bvdm.rukoo.categories.*
import nl.bvdm.rukoo.core.Clock
import nl.bvdm.rukoo.core.SecretBox
import nl.bvdm.rukoo.desktop.*
import nl.bvdm.rukoo.mail.*
import nl.bvdm.rukoo.mail.sync.MailNotices
import nl.bvdm.rukoo.mcp.*
import nl.bvdm.rukoo.settings.*
import nl.bvdm.rukoo.ui.*
import nl.bvdm.rukoo.ui.composer.DraftStore
import nl.bvdm.rukoo.workspaces.*
import okhttp3.OkHttpClient

class RukooApp : Application() {
    val container: AppContainer by lazy { AppContainer(this) }
    override fun onCreate() { super.onCreate(); Notifications.createChannels(this) }
}
val Context.appContainer: AppContainer get() = (applicationContext as RukooApp).container
/** What the UI reaches through AppViewModel. AppContainer implements it; fakes get in-memory drafts and no account, categories or team chat. */
interface AppServices {
    val mail: MailEngine; val agents: AgentHub
    val composer: ComposerController; val screen: ScreenState
    val settings: SettingsStore; val settingsSnapshot: StateFlow<AppSettings>
    val agentSettings: AgentSettingsStore; val desktop: DesktopLink
    val mcp: McpController
    val drafts: DraftStore get() = DraftStore.InMemory
    val account: AccountService? get() = null
    val categories: Categories? get() = null
    val chatPush: ChatPushControl? get() = null
    val workspaces: Workspaces? get() = null
}
class AppContainer(context: Context) : AppServices {
    val appContext: Context = context.applicationContext
    val appScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    val clock: Clock = Clock.System
    override val settings = SettingsStore(appContext)
    override val settingsSnapshot: StateFlow<AppSettings> = settings.flow.stateIn(appScope, SharingStarted.Eagerly, AppSettings())
    override val agentSettings: AgentSettingsStore by lazy { AgentSettingsStore(File(appContext.filesDir, AgentSettingsStore.FILE_NAME), SecretBox) }
    // Hermes and the computer host send keepalives every 10-15 s, so a long read timeout only trips on a dead link.
    val http: OkHttpClient = OkHttpClient.Builder().connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(45, TimeUnit.SECONDS).writeTimeout(60, TimeUnit.SECONDS).build()
    override val screen = ScreenState(clock)
    override val composer = ComposerController(File(appContext.filesDir, ComposerController.FILE_NAME), appScope, clock = clock)
    override val drafts = DraftStore(File(appContext.filesDir, DraftStore.FILE_NAME))
    // The categories read the engine, so the notifications ask for them only once mail arrives.
    private val realMail by lazy { MailModule.create(appContext, appScope, settings, settingsSnapshot, http, categories = { categories }) }
    override val mail: MailEngine get() = realMail.engine; val mailNotices: MailNotices get() = realMail.notices
    override val agents: AgentHub by lazy {
        lateinit var hub: Hub
        hub = Hub(scope = appScope, mail = mail, screen = screen, settings = agentSettings,
            factory = DefaultAdapterFactory(AdapterDeps(appContext, agentSettings, desktop, http, clock, appContext.filesDir, appScope),
                hub = { hub }, fakeTools = FakeTools { identity, name, args -> mcp.tools.callTool(identity, name, args, JsonObject(emptyMap())) }),
            dataDir = appContext.filesDir, rukooSkills = RukooSkills.forApp(appContext.assets, appContext.filesDir),
            alerts = AgentNotifier(appContext, settingsSnapshot, screen) { hub.agentName(it) },
            strings = AndroidHubStrings(appContext), mcpUrl = { mcp.status.value.url },
            unsubscribe = ComposerUnsubscribeOpener(mail, composer, PageOpener(appContext, screen)::open, Dispatchers.Main.immediate),
            clock = clock, includeFake = BuildConfig.DEBUG)
        hub
    }
    // Made with the container, not lazily: it starts Rukoo's tools as soon as the app (or the boot receiver) runs.
    override val mcp: AndroidMcpController = AndroidMcpController(this)
    override val desktop: DesktopLink by lazy { HttpDesktopLink(agentSettings, http, { DesktopDevice.info(appContext) }, clock) }
    override val account: AccountService by lazy {
        AccountService(dir = File(appContext.filesDir, "account"), secrets = SecretBox, defaultServer = BuildConfig.ACCOUNT_SERVER,
            deviceName = DesktopDevice.info(appContext).name, http = OkHttpAccountHttp(http), scope = appScope, devHosts = BuildConfig.DEBUG)
    }
    override val categories: Categories by lazy {
        Categories(account = account, mail = EngineCategoryMail(mail, appScope), secrets = SecretBox, dir = File(appContext.filesDir, "account"),
            jev = Jev(http), texts = ResourceCategoryTexts(appContext), scope = appScope)
    }
    override val workspaces: WorkspaceService by lazy {
        val notifier = ChatNotifier(appContext)
        WorkspaceService(account = AccountChat { account }, http = OkHttpWorkspaceHttp(http), file = ChatDb.fileIn(appContext.filesDir),
            driver = AndroidSQLiteDriver(),
            // Socket waits on the clock that counts sleep and that a wall-clock correction doesn't move.
            sockets = OkHttpChatSockets(http, now = SystemClock::elapsedRealtime),
            scope = CoroutineScope(appScope.coroutineContext + Dispatchers.Default), settings = settingsSnapshot,
            screen = screen, sink = notifier, words = { notifier }, clock = clock, autoInfo = true).start()
    }
    internal val push: ChatPush by lazy {
        ChatPush(
            account = AccountChat { account },
            settings = settingsSnapshot,
            distributors = UnifiedPushDistributors(appContext),
            http = OkHttpAccountHttp(http),
            file = File(appContext.filesDir, ChatPush.FILE_NAME),
            scope = CoroutineScope(appScope.coroutineContext + Dispatchers.IO),
            catchUp = { ChatSyncWorker.runNow(appContext) },
            clock = clock,
            retryLater = { wait -> PushRetryWorker.schedule(appContext, wait) },
        )
    }

    override val chatPush: ChatPushControl get() = push
    val oauthReturns = MutableSharedFlow<Uri>(extraBufferCapacity = 1)
    init {
        appScope.launch(Dispatchers.IO) { categories } // Loads its files off the main thread.
        AccountBackground(appScope, { account }, { mail }).start()
        ChatBackground(appContext, appScope, { workspaces }, mcp.status.map { it.running }, networkBack = { push.check(force = true) }).start()
        appScope.launch(Dispatchers.IO) { push.start() }
        appScope.launch(Dispatchers.Main) {
            ProcessLifecycleOwner.get().lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) { push.check(force = true) }
        }
        // LocaleManager keeps the language, so only changes are applied.
        appScope.launch { settings.flow.map { it.language }.distinctUntilChanged().drop(1).collect { Locales.apply(appContext, it) } }
    }
}
