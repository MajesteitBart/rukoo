package nl.bvdm.rukoo.agents

import android.Manifest
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import kotlinx.coroutines.flow.StateFlow
import nl.bvdm.rukoo.MainActivity
import nl.bvdm.rukoo.R
import nl.bvdm.rukoo.agents.model.*
import nl.bvdm.rukoo.core.Unsafe
import nl.bvdm.rukoo.settings.AppSettings
import nl.bvdm.rukoo.ui.Notifications
import nl.bvdm.rukoo.ui.ScreenState

interface AgentAlerts {
    fun replyReady(conversation: Conversation, status: TurnStatus) {}
    fun approvalWaiting(conversation: Conversation, item: Item.Approval) {}
    fun draftWritten(conversation: Conversation, item: Item.Draft) {}
    fun seen(conversationId: String) {}
    object None : AgentAlerts
}
interface HubStrings {
    fun onComputer(name: String): String
    val fakeName: String
    object English : HubStrings { override fun onComputer(name: String) = "on $name"; override val fakeName = "Test agent" }
}
class AndroidHubStrings(private val context: Context) : HubStrings {
    override fun onComputer(name: String): String = context.getString(R.string.agents_on_computer, name)
    override val fakeName: String get() = context.getString(R.string.agents_fake_name)
}
class AgentNotifier(context: Context, private val settings: StateFlow<AppSettings>, private val screen: ScreenState,
    private val names: (String) -> String) : AgentAlerts {
    private val context = context.applicationContext
    // Replies post even with the app on screen; approvals and drafts only when it is not.
    private fun allowed(reply: Boolean): Boolean {
        if (!settings.value.notifyAgents || (!reply && screen.current.foreground)) return false
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return false
        return NotificationManagerCompat.from(context).areNotificationsEnabled()
    }
    private fun notificationId(conversationId: String, kind: String): Int = "$kind:$conversationId".hashCode()
    private fun replyText(conversation: Conversation): String? = conversation.items.lastOrNull { it is Item.Assistant && !it.interim && it.text.isNotBlank() }
        ?.let { jsOneLine(Unsafe.untag((it as Item.Assistant).text)).take(400) }
    override fun replyReady(conversation: Conversation, status: TurnStatus) {
        if (!allowed(reply = true)) return
        val text = if (status == TurnStatus.ERROR) context.getString(R.string.agents_notify_failed)
            else replyText(conversation) ?: context.getString(R.string.agents_notify_reply)
        post(conversation, KIND_REPLY, names(conversation.agent), text, openComposer = false)
    }
    override fun approvalWaiting(conversation: Conversation, item: Item.Approval) {
        if (!allowed(reply = false)) return
        post(conversation, KIND_APPROVAL, context.getString(R.string.agents_notify_approval), jsOneLine(Unsafe.untag(item.title)), openComposer = false)
    }
    override fun draftWritten(conversation: Conversation, item: Item.Draft) {
        if (!allowed(reply = false)) return
        val kind = context.getString(when (item.mode) {
            DraftMode.REPLY -> R.string.agents_draft_reply; DraftMode.REPLY_ALL -> R.string.agents_draft_reply_all
            DraftMode.FORWARD -> R.string.agents_draft_forward; DraftMode.NEW -> R.string.agents_draft_new
        })
        val subject = jsOneLine(Unsafe.untag(item.subject))
        post(conversation, KIND_DRAFT, names(conversation.agent), if (subject.isEmpty()) kind else "$kind: $subject", openComposer = true)
    }
    override fun seen(conversationId: String) {
        val manager = NotificationManagerCompat.from(context)
        for (kind in listOf(KIND_REPLY, KIND_APPROVAL, KIND_DRAFT)) manager.cancel(notificationId(conversationId, kind))
    }
    private fun post(conversation: Conversation, kind: String, title: String, text: String, openComposer: Boolean) {
        val id = notificationId(conversation.id, kind)
        val open = Intent(context, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra(MainActivity.EXTRA_CONVERSATION_ID, conversation.id)
        conversation.message?.id?.let { open.putExtra(MainActivity.EXTRA_MESSAGE_ID, it) }
        if (openComposer) open.putExtra(MainActivity.EXTRA_SHOW_COMPOSER, true)
        val pending = PendingIntent.getActivity(context, id, open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val builder = NotificationCompat.Builder(context, Notifications.CHANNEL_AGENTS)
            .setSmallIcon(R.drawable.ic_stat_rukoo).setContentTitle(title).setContentText(text)
            .setStyle(NotificationCompat.BigTextStyle().bigText(text)).setContentIntent(pending).setAutoCancel(true)
            .setCategory(if (kind == KIND_REPLY) NotificationCompat.CATEGORY_MESSAGE else NotificationCompat.CATEGORY_REMINDER)
        conversation.title.takeIf { it.isNotEmpty() }?.let { builder.setSubText(it) }
        if (kind != KIND_REPLY) builder.addAction(0, context.getString(R.string.agents_notify_show), pending)
        // The permission can go away between the check and the post.
        try { NotificationManagerCompat.from(context).notify(id, builder.build()) } catch (_: SecurityException) {}
    }
    private companion object {
        const val KIND_REPLY = "reply"; const val KIND_APPROVAL = "approval"
        const val KIND_DRAFT = "draft"
    }
}
