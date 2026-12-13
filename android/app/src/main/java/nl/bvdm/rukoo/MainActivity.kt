package nl.bvdm.rukoo

import android.content.Intent
import android.os.Bundle
import androidx.activity.*
import androidx.activity.compose.setContent
import androidx.compose.material3.Surface
import androidx.compose.runtime.getValue
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import nl.bvdm.rukoo.ui.Mailto
import nl.bvdm.rukoo.ui.root.*
import nl.bvdm.rukoo.ui.theme.*

class MainActivity : ComponentActivity() {
    private val container: AppContainer get() = appContainer
    private val app: AppViewModel by viewModels { AppViewModel.factory(container) }
    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge(); super.onCreate(savedInstanceState)
        if (savedInstanceState == null) handleIntent(intent) // A restored activity already handled the intent that started it.
        setContent {
            val settings by container.settingsSnapshot.collectAsStateWithLifecycle()
            RukooTheme(settings.theme) { Surface(color = Rk.colors.bg) { RukooRoot(app) } }
        }
    }
    override fun onStart() { super.onStart(); container.screen.setForeground(true) }
    override fun onStop() { container.screen.setForeground(false); super.onStop() }
    override fun onUserInteraction() { super.onUserInteraction(); container.screen.touched() }
    override fun onNewIntent(intent: Intent) { super.onNewIntent(intent); handleIntent(intent) }
    private fun handleIntent(intent: Intent?) {
        intent ?: return
        val data = intent.data
        when (data?.scheme?.lowercase()) {
            "mailto" -> if (intent.action == Intent.ACTION_VIEW || intent.action == Intent.ACTION_SENDTO) {
                // Android's "compose an email" intent may carry the fields as extras instead of in the URI.
                val fields = Mailto.withExtras(Mailto.parse(data.toString()), to = intent.getStringArrayExtra(Intent.EXTRA_EMAIL),
                    cc = intent.getStringArrayExtra(Intent.EXTRA_CC), bcc = intent.getStringArrayExtra(Intent.EXTRA_BCC),
                    subject = intent.getStringExtra(Intent.EXTRA_SUBJECT), text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString())
                app.newMessage(fields)
                return
            }
            OAUTH_SCHEME -> { container.oauthReturns.tryEmit(data); return }
        }
        NotificationRoute.of(string = intent::getStringExtra, flag = { intent.getBooleanExtra(it, false) },
            long = { if (intent.hasExtra(it)) intent.getLongExtra(it, 0L) else null })?.let(app::openRoute)
    }
    companion object {
        const val OAUTH_SCHEME = "rukoo-oauth" // A fixed scheme: applicationId has dots.
        // The extras every notification uses to open a screen, read by NotificationRoute: the only definition of the keys.
        const val EXTRA_CONVERSATION_ID = "nl.bvdm.rukoo.conversation"; const val EXTRA_MESSAGE_ID = "nl.bvdm.rukoo.message"
        const val EXTRA_ACCOUNT_ID = "nl.bvdm.rukoo.account"; const val EXTRA_SHOW_COMPOSER = "nl.bvdm.rukoo.composer"
        const val EXTRA_WORKSPACE_ID = "nl.bvdm.rukoo.workspace"; const val EXTRA_ROOM_ID = "nl.bvdm.rukoo.room"
        const val EXTRA_SEQ = "nl.bvdm.rukoo.seq"
    }
}
sealed interface NotificationRoute {
    data class Composer(val chat: Chat?) : NotificationRoute
    data class Chat(val conversationId: String, val messageId: String?) : NotificationRoute
    data class Message(val messageId: String) : NotificationRoute
    data class Inbox(val accountId: String) : NotificationRoute
    data class Room(val workspaceId: String, val roomId: String, val seq: Long?) : NotificationRoute
    companion object {
        fun of(string: (String) -> String?, flag: (String) -> Boolean, long: (String) -> Long? = { null }): NotificationRoute? {
            val workspace = string(MainActivity.EXTRA_WORKSPACE_ID); val room = string(MainActivity.EXTRA_ROOM_ID)
            if (workspace != null && room != null) return Room(workspace, room, long(MainActivity.EXTRA_SEQ)?.takeIf { it >= 0 })
            val conversation = string(MainActivity.EXTRA_CONVERSATION_ID); val message = string(MainActivity.EXTRA_MESSAGE_ID)
            val account = string(MainActivity.EXTRA_ACCOUNT_ID)
            val chat = conversation?.let { Chat(it, message) }
            return when {
                flag(MainActivity.EXTRA_SHOW_COMPOSER) -> Composer(chat)
                chat != null -> chat
                message != null -> Message(message)
                else -> account?.let { Inbox(it) }
            }
        }
    }
}
