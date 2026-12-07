package nl.bvdm.rukoo.ui.agent

import android.content.*
import android.content.res.Resources
import android.graphics.BitmapFactory
import android.net.Uri
import android.provider.OpenableColumns
import android.webkit.MimeTypeMap
import androidx.annotation.*
import androidx.compose.runtime.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.platform.*
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.core.content.FileProvider
import androidx.lifecycle.*
import java.io.File
import java.net.URI
import java.time.*
import java.time.format.*
import java.util.Locale
import kotlin.math.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*
import nl.bvdm.rukoo.R
import nl.bvdm.rukoo.agents.*
import nl.bvdm.rukoo.agents.model.*
import nl.bvdm.rukoo.core.*
import nl.bvdm.rukoo.mail.MailEngine
import nl.bvdm.rukoo.mail.model.Address
import nl.bvdm.rukoo.ui.ComposerState
import nl.bvdm.rukoo.ui.Mailto
import nl.bvdm.rukoo.ui.components.RkToastState
import nl.bvdm.rukoo.ui.mail.DialogChoice
import nl.bvdm.rukoo.ui.mail.DialogRequest
import nl.bvdm.rukoo.ui.reader.Attachments
import nl.bvdm.rukoo.ui.root.AppViewModel

sealed interface Txt {
    data class Res(@param:StringRes val id: Int, val args: List<Any> = emptyList()) : Txt
    data class Plural(@param:PluralsRes val id: Int, val count: Int, val args: List<Any> = emptyList()) : Txt
    data class Raw(val text: String) : Txt
}
fun Txt.resolve(resources: Resources): String = when (this) {
    is Txt.Res -> if (args.isEmpty()) resources.getString(id) else resources.getString(id, *args.toTypedArray())
    is Txt.Plural -> resources.getQuantityString(id, count, *args.toTypedArray())
    is Txt.Raw -> text
}
/** The words of [this] in the interface language; reading the configuration recomposes it when the language changes. */
@Composable @ReadOnlyComposable fun Txt.text(): String { LocalConfiguration.current; return resolve(LocalContext.current.resources) }
data class ShownApproval(val title: Txt, val detail: String, val fields: List<ShownField>, val choices: List<ShownChoice>)
data class ShownField(val label: Txt, val value: Txt, val key: String?, val truncated: Int)
data class ShownChoice(val id: String, val label: Txt, val kind: ChoiceKind)
/** Desktop panel.js's translations of what main and the adapters write in English (localizeApproval, localizeNotice, ...). */
object AgentText {
    fun product(kind: AgentKind): String = when (kind) {
        AgentKind.HERMES -> "Hermes Agent"; AgentKind.OPENCLAW -> "OpenClaw"; AgentKind.CLAUDE -> "Claude Code"; AgentKind.CODEX -> "Codex"
        AgentKind.FAKE -> "Fake agent"
    }
    private val BLOCKED = setOf(AgentState.UNCONFIGURED, AgentState.DISABLED, AgentState.MISSING, AgentState.UNAUTHORIZED)
    fun blocked(state: AgentState): Boolean = state in BLOCKED
    fun status(state: AgentState): Txt = Txt.Res(when (state) {
        AgentState.CHECKING -> R.string.agentui_status_starting; AgentState.READY -> R.string.agentui_status_ready
        AgentState.OFFLINE -> R.string.agentui_status_offline; AgentState.UNCONFIGURED -> R.string.agentui_status_unconfigured
        AgentState.DISABLED -> R.string.agentui_status_disabled; AgentState.MISSING -> R.string.agentui_status_missing
        AgentState.UNAUTHORIZED -> R.string.agentui_status_unauthorized; AgentState.UNKNOWN -> R.string.agentui_status_unknown
    })
    fun setup(state: AgentState, name: String): Txt? = when (state) {
        AgentState.UNCONFIGURED -> R.string.agentui_setup_unconfigured; AgentState.DISABLED -> R.string.agentui_setup_disabled
        AgentState.MISSING -> R.string.agentui_setup_missing; AgentState.UNAUTHORIZED -> R.string.agentui_setup_unauthorized
        else -> null
    }?.let { Txt.Res(it, listOf(name)) }
    private val ERRORS = mapOf(ErrorCodes.OFFLINE to R.string.agentui_errors_offline, ErrorCodes.UNAUTHORIZED to R.string.agentui_errors_unauthorized,
        ErrorCodes.NOT_CONFIGURED to R.string.agentui_errors_not_configured, ErrorCodes.NOT_INSTALLED to R.string.agentui_errors_not_installed,
        ErrorCodes.DISABLED to R.string.agentui_errors_disabled, ErrorCodes.SPAWN_FAILED to R.string.agentui_errors_spawn_failed,
        ErrorCodes.BUSY to R.string.agentui_errors_busy, ErrorCodes.WINDOW to R.string.agentui_errors_window,
        ErrorCodes.TIMEOUT to R.string.agentui_errors_timeout, ErrorCodes.PROTOCOL to R.string.agentui_errors_protocol,
        ErrorCodes.RATE_LIMITED to R.string.agentui_errors_rate_limited, ErrorCodes.STOPPED to R.string.agentui_errors_stopped,
        ErrorCodes.UNKNOWN to R.string.agentui_errors_unknown)
    fun isErrorCode(code: String?): Boolean = code != null && code in ERRORS
    fun error(code: String?, name: String): Txt = (ERRORS[code] ?: R.string.agentui_errors_unknown).let { id ->
        if (id == R.string.agentui_errors_unknown || id == R.string.agentui_errors_stopped) Txt.Res(id) else Txt.Res(id, listOf(name))
    }
    private val MAIL_RESULTS = mapOf("archive" to R.plurals.agentui_mail_archive, "trash" to R.plurals.agentui_mail_trash,
        "move" to R.plurals.agentui_mail_move, "mark_read" to R.plurals.agentui_mail_mark_read, "mark_unread" to R.plurals.agentui_mail_mark_unread,
        "star" to R.plurals.agentui_mail_star, "unstar" to R.plurals.agentui_mail_unstar, "undo" to R.plurals.agentui_mail_undo)
    // What the hub writes for a one-click unsubscribe (agents/MailActions.execute); the notice has no sender field.
    private val UNSUBSCRIBED_MANY = Regex("^Unsubscribed from (\\d+) senders$")
    private val UNSUBSCRIBED_ONE = Regex("^Unsubscribed from (.+)$")
    fun notice(item: Item.Notice, name: String): Txt {
        val title = Unsafe.untag(item.params?.title)
        when (item.code) {
            "approval-too-long" -> return Txt.Res(R.string.agentui_notices_approval_too_long, listOf(title))
            "kept-approval" -> return Txt.Res(R.string.agentui_notices_kept_approval, listOf(title, name))
            "new-session" -> return Txt.Res(R.string.agentui_notices_new_session, listOf(name))
            "new-thread" -> return Txt.Res(R.string.agentui_notices_new_thread, listOf(name))
            "no-phone-tools" -> return Txt.Res(R.string.agentui_notices_no_phone_tools, listOf(name))
            "start-over-missed" -> return Txt.Res(R.string.agentui_notices_start_over_missed)
        }
        if (item.code != null && (isErrorCode(item.code) || item.tone == Tone.ERROR)) return error(item.code, name)
        val m = item.mail
        if (m != null && m.failed == 0) {
            val mailed = m.mailed ?: 0; val opened = m.opened ?: 0
            if (m.action == "unsubscribe_email" && mailed > 0 && mailed == m.count)
                return if (mailed == 1 && !m.to.isNullOrBlank()) Txt.Res(R.string.agentui_mail_unsubscribe_email_one, listOf(m.to))
                else Txt.Res(R.string.agentui_mail_unsubscribe_email_many, listOf(mailed))
            if (m.action == "unsubscribe_page" && opened > 0 && opened == m.count)
                return if (opened == 1 && !m.sender.isNullOrBlank()) Txt.Res(R.string.agentui_mail_unsubscribe_page_one, listOf(m.sender))
                else Txt.Res(R.string.agentui_mail_unsubscribe_page_many, listOf(opened))
            val plural = MAIL_RESULTS[m.action]
            if (plural != null && m.count > 0 && (m.action != "move" || !m.folder.isNullOrBlank()))
                return Txt.Plural(plural, m.count, listOf(m.count, m.folder.orEmpty()))
            if (m.action == "unsubscribe" && m.count > 0) {
                UNSUBSCRIBED_MANY.matchEntire(item.text)?.let { r ->
                    r.groupValues[1].toInt().let { n -> return Txt.Plural(R.plurals.agentui_mail_unsubscribed_senders, n, listOf(n)) }
                }
                UNSUBSCRIBED_ONE.matchEntire(item.text)?.let { return Txt.Res(R.string.agentui_mail_unsubscribed_one, listOf(it.groupValues[1])) }
            }
        }
        return Txt.Raw(item.text)
    }
    // A mail card's title per action (tools.js mailTitle), and the verb on its button (tools.js VERBS).
    private val MAIL_TITLES = mapOf("archive" to R.plurals.agentui_mail_title_archive, "trash" to R.plurals.agentui_mail_title_trash,
        "move" to R.plurals.agentui_mail_title_move, "mark_read" to R.plurals.agentui_mail_title_mark_read,
        "mark_unread" to R.plurals.agentui_mail_title_mark_unread, "star" to R.plurals.agentui_mail_title_star,
        "unstar" to R.plurals.agentui_mail_title_unstar)
    private val MAIL_VERBS = mapOf("archive" to R.string.agentui_mail_verb_archive, "trash" to R.string.agentui_mail_verb_trash,
        "move" to R.string.agentui_mail_verb_move, "mark_read" to R.string.agentui_mail_verb_mark_read,
        "mark_unread" to R.string.agentui_mail_verb_mark_unread, "star" to R.string.agentui_mail_verb_star,
        "unstar" to R.string.agentui_mail_verb_unstar, "unsubscribe" to R.string.agentui_mail_verb_unsubscribe)
    // What the mail_action tool writes for an unsubscribe card's title and for its rows (tools.js mailTitle, mailAction).
    private val UNSUBSCRIBE_MANY = Regex("^Unsubscribe from (\\d+) senders$")
    private val UNSUBSCRIBE_ONE = Regex("^Unsubscribe from (.+)$")
    private val MORE_ROW = Regex("^and (\\d+) more$")
    private const val NO_SUBJECT = "(no subject)"
    private fun mailApproval(item: Item.Approval, mail: MailApproval): ShownApproval? {
        val n = mail.ids.size
        val title: Txt = when (mail.action) {
            "unsubscribe" -> UNSUBSCRIBE_MANY.matchEntire(item.title)?.let { r ->
                r.groupValues[1].toInt().let { s -> Txt.Plural(R.plurals.agentui_mail_title_unsubscribe_senders, s, listOf(s)) }
            } ?: UNSUBSCRIBE_ONE.matchEntire(item.title)?.let { Txt.Res(R.string.agentui_mail_title_unsubscribe_one, listOf(it.groupValues[1])) }
            "move" -> if (mail.folder.isNullOrBlank()) null else Txt.Plural(R.plurals.agentui_mail_title_move, n, listOf(n, mail.folder))
            else -> MAIL_TITLES[mail.action]?.let { Txt.Plural(it, n, listOf(n)) }
        } ?: return null
        val fields = item.fields.map { f ->
            val more = MORE_ROW.matchEntire(f.value)?.takeIf { f.label.isEmpty() }?.groupValues?.get(1)?.toInt()
            val value = when {
                more != null -> Txt.Plural(R.plurals.agentui_mail_more, more, listOf(more)); f.value == NO_SUBJECT -> Txt.Res(R.string.agentui_no_subject)
                else -> Txt.Raw(f.value)
            }
            ShownField(Txt.Raw(f.label), value, f.key, f.truncated ?: 0)
        }
        val choices = item.choices.map { c ->
            val label = when (c.id) {
                "approve" -> MAIL_VERBS[mail.action]?.let { Txt.Res(it) }; "decline" -> Txt.Res(R.string.agentui_choices_cancel)
                else -> null
            } ?: Txt.Raw(c.label)
            ShownChoice(c.id, label, c.kind)
        }
        return ShownApproval(title, item.detail, fields, choices)
    }
    fun place(agent: AgentDescriptor, computers: Map<String, String>): Txt? {
        val pairing = AgentIds.parseComputer(agent.id)?.first ?: return null
        val name = computers[pairing]?.takeIf { it.isNotBlank() } ?: return agent.subtitle.takeIf { it.isNotBlank() }?.let { Txt.Raw(it) }
        return Txt.Res(R.string.agentui_panel_on_computer, listOf(name))
    }
    private val TITLES = mapOf(ToolKind.COMMAND to R.string.agentui_approval_command, ToolKind.READ_FILE to R.string.agentui_approval_read_file,
        ToolKind.CHANGE_FILES to R.string.agentui_approval_change_files, ToolKind.WEB to R.string.agentui_approval_web,
        ToolKind.PERMISSIONS to R.string.agentui_approval_permissions)
    private val FIELDS = mapOf("command" to R.string.agentui_approval_field_command, "folder" to R.string.agentui_approval_field_folder,
        "file" to R.string.agentui_approval_field_file, "path" to R.string.agentui_approval_field_path, "url" to R.string.agentui_approval_field_url,
        "query" to R.string.agentui_approval_field_query, "pattern" to R.string.agentui_approval_field_pattern,
        "content" to R.string.agentui_approval_field_content, "before" to R.string.agentui_approval_field_before,
        "after" to R.string.agentui_approval_field_after, "diff" to R.string.agentui_approval_field_diff,
        "reason" to R.string.agentui_approval_field_reason)
    private val CHOICES = mapOf("allow" to R.string.agentui_choices_allow, "deny" to R.string.agentui_choices_deny,
        "once" to R.string.agentui_choices_once, "session" to R.string.agentui_choices_session, "always" to R.string.agentui_choices_always,
        "approve" to R.string.agentui_choices_approve, "decline" to R.string.agentui_choices_decline, "accept" to R.string.agentui_choices_accept,
        "acceptForSession" to R.string.agentui_choices_accept_for_session, "cancel" to R.string.agentui_choices_cancel)
    // The hub's English labels of standard buttons, matched back to their keys; a label the agent wrote itself stays as it is.
    private val CHOICE_LABELS = mapOf("allow" to "allow", "deny" to "deny", "allow once" to "once", "allow for this turn" to "session",
        "always allow" to "always", "approve" to "approve", "decline" to "decline", "allow for this chat" to "acceptForSession", "cancel" to "cancel")
    private val RAW_PARAM = Regex("^[a-z][a-z0-9]*(_[a-z0-9]+)+$")
    fun approval(item: Item.Approval, name: String): ShownApproval {
        val mail = item.mail
        if (item.kind == ApprovalKind.MAIL && mail != null) mailApproval(item, mail)?.let { return it }
        val shown: (String) -> String = if (item.kind == ApprovalKind.PROPOSAL) Unsafe::untag else { v -> v }; val tool = item.tool
        val title: Txt = when {
            tool != null && tool.kind in TITLES -> Txt.Res(TITLES.getValue(tool.kind), listOf(name))
            tool != null && tool.kind == ToolKind.MCP && (!tool.server.isNullOrEmpty() || !tool.tool.isNullOrEmpty()) ->
                Txt.Res(R.string.agentui_approval_tool, listOf(name, listOfNotNull(tool.server, tool.tool).filter { it.isNotEmpty() }.joinToString(" · ")))
            tool != null && tool.name.isNotEmpty() -> Txt.Res(R.string.agentui_approval_tool, listOf(name, ToolNames.mcpLabel(tool.name) ?: tool.name))
            else -> Txt.Raw(shown(item.title))
        }
        val fields = item.fields.map { f ->
            val label = FIELDS[f.key]?.let { Txt.Res(it) } ?: shown(f.label).let { raw ->
                if (RAW_PARAM.matches(raw)) Txt.Raw(raw.replaceFirstChar(Char::uppercaseChar).replace('_', ' ')) else Txt.Raw(raw)
            }
            ShownField(label, Txt.Raw(shown(f.value)), f.key, f.truncated ?: 0)
        }
        val detail = shown(item.detail).let { d -> if (d.isNotBlank() && fields.any { (it.value as? Txt.Raw)?.text?.trim() == d.trim() }) "" else d }
        return ShownApproval(title, detail, fields, item.choices.map { c ->
            val key = if (item.kind == ApprovalKind.RUNTIME && c.id in CHOICES) c.id else CHOICE_LABELS[c.label.trim().lowercase()]
            ShownChoice(c.id, key?.let { CHOICES[it] }?.let { Txt.Res(it) } ?: Txt.Raw(c.label), c.kind)
        })
    }
    private class ToolStrings(@param:StringRes val done: Int, @param:StringRes val running: Int) {
        fun text(active: Boolean) = Txt.Res(if (active) running else done)
    }
    private val RUKOO_TOOLS = mapOf(
        "get_context" to ToolStrings(R.string.agentui_tools_get_context, R.string.agentui_tools_running_get_context),
        "get_context_view" to ToolStrings(R.string.agentui_tools_get_context_view, R.string.agentui_tools_running_get_context_view),
        "read_message" to ToolStrings(R.string.agentui_tools_read_message, R.string.agentui_tools_running_read_message),
        "search_mail" to ToolStrings(R.string.agentui_tools_search_mail, R.string.agentui_tools_running_search_mail),
        "write_draft" to ToolStrings(R.string.agentui_tools_write_draft, R.string.agentui_tools_running_write_draft),
        "get_draft" to ToolStrings(R.string.agentui_tools_get_draft, R.string.agentui_tools_running_get_draft),
        "show_plan" to ToolStrings(R.string.agentui_tools_show_plan, R.string.agentui_tools_running_show_plan),
        "show_sources" to ToolStrings(R.string.agentui_tools_show_sources, R.string.agentui_tools_running_show_sources),
        "propose_action" to ToolStrings(R.string.agentui_tools_propose_action, R.string.agentui_tools_running_propose_action),
        "mail_action" to ToolStrings(R.string.agentui_tools_mail_action, R.string.agentui_tools_running_mail_action),
        "read_attachment" to ToolStrings(R.string.agentui_tools_read_attachment, R.string.agentui_tools_running_read_attachment),
        "read_chat_file" to ToolStrings(R.string.agentui_tools_read_chat_file, R.string.agentui_tools_running_read_chat_file),
        "read_skill" to ToolStrings(R.string.agentui_tools_read_skill, R.string.agentui_tools_running_read_skill),
        "list_events" to ToolStrings(R.string.agentui_tools_list_events, R.string.agentui_tools_running_list_events),
        "find_free_time" to ToolStrings(R.string.agentui_tools_find_free_time, R.string.agentui_tools_running_find_free_time),
        "create_event" to ToolStrings(R.string.agentui_tools_create_event, R.string.agentui_tools_running_create_event),
        "get_booking_link" to ToolStrings(R.string.agentui_tools_get_booking_link, R.string.agentui_tools_running_get_booking_link),
        "read_meeting_transcript" to
            ToolStrings(R.string.agentui_tools_read_meeting_transcript, R.string.agentui_tools_running_read_meeting_transcript),
        "search_meetings" to ToolStrings(R.string.agentui_tools_search_meetings, R.string.agentui_tools_running_search_meetings),
        "read_meeting_notes" to ToolStrings(R.string.agentui_tools_read_meeting_notes, R.string.agentui_tools_running_read_meeting_notes),
        "get_meeting_frame" to ToolStrings(R.string.agentui_tools_get_meeting_frame, R.string.agentui_tools_running_get_meeting_frame),
        "get_meeting_clip" to ToolStrings(R.string.agentui_tools_get_meeting_clip, R.string.agentui_tools_running_get_meeting_clip),
        "get_meeting_media_link" to ToolStrings(R.string.agentui_tools_get_meeting_media_link, R.string.agentui_tools_running_get_meeting_media_link),
        "name_meeting_speaker" to ToolStrings(R.string.agentui_tools_name_meeting_speaker, R.string.agentui_tools_running_name_meeting_speaker),
    )
    private val GENERIC_TOOLS = mapOf(
        "command" to ToolStrings(R.string.agentui_tools_generic_command, R.string.agentui_tools_running_generic_command),
        "code" to ToolStrings(R.string.agentui_tools_generic_code, R.string.agentui_tools_running_generic_code),
        "webSearch" to ToolStrings(R.string.agentui_tools_generic_web_search, R.string.agentui_tools_running_generic_web_search),
        "webPage" to ToolStrings(R.string.agentui_tools_generic_web_page, R.string.agentui_tools_running_generic_web_page),
        "browser" to ToolStrings(R.string.agentui_tools_generic_browser, R.string.agentui_tools_running_generic_browser),
        "readFile" to ToolStrings(R.string.agentui_tools_generic_read_file, R.string.agentui_tools_running_generic_read_file),
        "changeFiles" to ToolStrings(R.string.agentui_tools_generic_change_files, R.string.agentui_tools_running_generic_change_files),
        "subagent" to ToolStrings(R.string.agentui_tools_generic_subagent, R.string.agentui_tools_running_generic_subagent),
        "findFiles" to ToolStrings(R.string.agentui_tools_generic_find_files, R.string.agentui_tools_running_generic_find_files),
        "todo" to ToolStrings(R.string.agentui_tools_generic_todo, R.string.agentui_tools_running_generic_todo),
        "lookupTools" to ToolStrings(R.string.agentui_tools_generic_lookup_tools, R.string.agentui_tools_running_generic_lookup_tools),
        "memory" to ToolStrings(R.string.agentui_tools_generic_memory, R.string.agentui_tools_running_generic_memory),
        "skill" to ToolStrings(R.string.agentui_tools_generic_skill, R.string.agentui_tools_running_generic_skill),
        "pastChats" to ToolStrings(R.string.agentui_tools_generic_past_chats, R.string.agentui_tools_running_generic_past_chats),
        "schedule" to ToolStrings(R.string.agentui_tools_generic_schedule, R.string.agentui_tools_running_generic_schedule),
        "sendMessage" to ToolStrings(R.string.agentui_tools_generic_send_message, R.string.agentui_tools_running_generic_send_message),
        "image" to ToolStrings(R.string.agentui_tools_generic_image, R.string.agentui_tools_running_generic_image),
        "vision" to ToolStrings(R.string.agentui_tools_generic_vision, R.string.agentui_tools_running_generic_vision),
    )
    private val unknown = ToolStrings(R.string.agentui_tools_unknown, R.string.agentui_tools_running_unknown)
    fun tool(label: ToolLabel): Txt = when (label) {
        is ToolLabel.Rukoo -> (RUKOO_TOOLS[label.tool] ?: unknown).text(label.running)
        is ToolLabel.Generic -> (GENERIC_TOOLS[label.key] ?: unknown).text(label.running)
        is ToolLabel.Literal -> Txt.Raw(label.text)
        is ToolLabel.Unknown -> unknown.text(label.running)
    }
    fun actionLabel(action: QuickAction): Txt =
        action.label?.takeIf { it.isNotBlank() }?.let { Txt.Raw(it) } ?: QuickActions.labelRes(action.key)?.let { Txt.Res(it) } ?: Txt.Raw(action.key)
    fun actionDescription(action: QuickAction): Txt = when {
        action.custom -> action.description?.takeIf { it.isNotBlank() }?.let { Txt.Raw(it) } ?: actionLabel(action)
        !action.label.isNullOrBlank() -> QuickActions.labelRes(action.key)?.let { Txt.Res(it) } ?: Txt.Raw(action.key)
        else -> QuickActions.descriptionRes(action.key)?.let { Txt.Res(it) } ?: Txt.Raw(action.description.orEmpty())
    }
    private val EFFORTS = mapOf("minimal" to R.string.agentui_effort_minimal, "low" to R.string.agentui_effort_low,
        "medium" to R.string.agentui_effort_medium, "high" to R.string.agentui_effort_high, "xhigh" to R.string.agentui_effort_xhigh,
        "max" to R.string.agentui_effort_max, "ultra" to R.string.agentui_effort_ultra)
    fun effort(effort: String): Txt = EFFORTS[effort]?.let { Txt.Res(it) } ?: Txt.Raw(effort)
    fun plan(status: TaskStatus): Txt = Txt.Res(when (status) {
        TaskStatus.PROPOSED -> R.string.agentui_plan_proposed; TaskStatus.TODO -> R.string.agentui_plan_todo
        TaskStatus.RUNNING -> R.string.agentui_plan_running; TaskStatus.DONE -> R.string.agentui_plan_done
        TaskStatus.FAILED -> R.string.agentui_plan_failed; TaskStatus.SKIPPED -> R.string.agentui_plan_skipped
    })
    fun draft(mode: DraftMode): Txt = Txt.Res(when (mode) {
        DraftMode.REPLY -> R.string.agentui_draft_reply; DraftMode.REPLY_ALL -> R.string.agentui_draft_reply_all
        DraftMode.FORWARD -> R.string.agentui_draft_forward; DraftMode.NEW -> R.string.agentui_draft_new
    })
}
enum class ToolChipKind(val icon: String) {
    MAIL("mail"), SEARCH("search"), DRAFT("pen"), PLAN("list-check"), SOURCES("layers"), APPROVAL("shield"),
    COMMAND("terminal"), WEB("globe"), FILE("file"), CALENDAR("calendar"), LINK("link"), MEETING("mic"), TOOL("wrench"),
}
sealed interface ToolLabel {
    data class Rukoo(val tool: String, val running: Boolean) : ToolLabel
    data class Generic(val key: String, val running: Boolean) : ToolLabel
    data class Literal(val text: String) : ToolLabel
    data class Unknown(val running: Boolean) : ToolLabel
}
/** Desktop panel.js's tool naming (RUKOO_TOOLS, GENERIC_TOOLS, mcpLabel, toolKind, toolProps). */
object ToolNames {
    private val RUKOO_PREFIX = Regex("^(mcp__rukoo__|mcp_rukoo_|rukoo[._:])", RegexOption.IGNORE_CASE)
    private val RUKOO_TOOLS: Map<String, ToolChipKind> = mapOf("get_context" to ToolChipKind.MAIL, "read_message" to ToolChipKind.MAIL,
        "search_mail" to ToolChipKind.SEARCH, "write_draft" to ToolChipKind.DRAFT, "get_draft" to ToolChipKind.DRAFT, "show_plan" to ToolChipKind.PLAN,
        "show_sources" to ToolChipKind.SOURCES, "propose_action" to ToolChipKind.APPROVAL, "mail_action" to ToolChipKind.APPROVAL,
        "read_attachment" to ToolChipKind.FILE, "read_chat_file" to ToolChipKind.FILE, "read_skill" to ToolChipKind.FILE,
        "list_events" to ToolChipKind.CALENDAR, "find_free_time" to ToolChipKind.CALENDAR, "create_event" to ToolChipKind.CALENDAR,
        "get_booking_link" to ToolChipKind.LINK, "read_meeting_transcript" to ToolChipKind.MEETING, "search_meetings" to ToolChipKind.SEARCH,
        "read_meeting_notes" to ToolChipKind.MEETING, "get_meeting_frame" to ToolChipKind.MEETING, "get_meeting_clip" to ToolChipKind.MEETING,
        "get_meeting_media_link" to ToolChipKind.MEETING, "name_meeting_speaker" to ToolChipKind.MEETING)
    // These put their own card in the transcript, so once they succeed a chip saying the same is noise.
    private val CARD_TOOLS = setOf("write_draft", "show_plan", "show_sources", "propose_action", "mail_action", "create_event")
    private fun re(pattern: String) = Regex(pattern, RegexOption.IGNORE_CASE)
    // The agents' own common tools across Claude Code, Codex and Hermes, matched in this order.
    private val GENERIC: List<Pair<Regex, String>> = listOf(
        re("^(bash|terminal|shell|powershell|command|commandexecution|exec(_command)?|run_command|local_shell)$") to "command",
        re("^(execute_code|code_execution)$") to "code", re("^(websearch|web_search|websearchtool|search_web|x_search)$") to "webSearch",
        re("^(webfetch|web_fetch|web_extract|fetch_url)$") to "webPage", re("^browser") to "browser",
        re("^(read|read_file|view|cat|notebookread)$") to "readFile",
        re("^(write|edit|multiedit|filechange|apply_patch|write_file|patch|notebookedit)$") to "changeFiles",
        re("^(task|agent|delegate_task|subagent.*|collabagenttoolcall)$") to "subagent",
        re("^(glob|grep|ls|search_files)$") to "findFiles", re("^(todowrite|todo)$") to "todo",
        re("^(toolsearch|tool_describe|tools_list)$") to "lookupTools", re("^(memory|honcho_.+|mem0_.+)$") to "memory",
        re("^(skill|skill_view|skills_list|skill_manage)$") to "skill", re("^session_search$") to "pastChats",
        re("^cronjob$") to "schedule", re("^send_message$") to "sendMessage",
        re("^(image_generate|imagegeneration)$") to "image", re("^(vision_analyze|imageview)$") to "vision",
    )
    private val MCP_LONG = Regex("^mcp__([^_].*?)__(.+)$")
    private val MCP_SHORT = Regex("^mcp_([a-z0-9-]+)_(.+)$", RegexOption.IGNORE_CASE)
    private val COMMAND_NAME = Regex("bash|shell|powershell|terminal|command|exec")
    private val WEB_NAME = Regex("web|fetch|browse|url")
    private val FILE_NAME = Regex("read|write|edit|file|glob|grep|patch")
    fun rukooTool(name: String): String = RUKOO_PREFIX.replaceFirst(name, "")
    fun isRukoo(item: Item.Tool): Boolean = rukooTool(item.name).let { tool -> tool in RUKOO_TOOLS && (item.rukoo || tool != item.name) }
    fun cardToolDone(item: Item.Tool): Boolean =
        rukooTool(item.name).let { tool -> item.status == ToolStatus.DONE && tool in CARD_TOOLS && (item.rukoo || tool != item.name) }
    /** "mcp__strap__strap_search" reads as "strap: search", "mcp__todoist__add_task" as "todoist: add task". */
    fun mcpLabel(name: String): String? {
        val m = MCP_LONG.find(name) ?: MCP_SHORT.find(name) ?: return null; val server = m.groupValues[1]
        var tool = m.groupValues[2]
        if (tool.lowercase().startsWith("${server.lowercase()}_")) tool = tool.substring(server.length + 1)
        return "${server.replace('_', ' ')}: ${tool.replace('_', ' ')}"
    }
    fun kind(item: Item.Tool): ToolChipKind {
        RUKOO_TOOLS[rukooTool(item.name)]?.let { return it }
        val n = item.name.lowercase()
        return when {
            COMMAND_NAME.containsMatchIn(n) || item.label.startsWith("ran a command", ignoreCase = true) -> ToolChipKind.COMMAND
            WEB_NAME.containsMatchIn(n) -> ToolChipKind.WEB; FILE_NAME.containsMatchIn(n) -> ToolChipKind.FILE
            "mail" in n -> ToolChipKind.MAIL; "search" in n -> ToolChipKind.SEARCH
            else -> ToolChipKind.TOOL
        }
    }
    fun label(item: Item.Tool, email: Boolean = true): ToolLabel {
        val running = item.status == ToolStatus.RUNNING
        if (isRukoo(item)) return rukooTool(item.name).let { ToolLabel.Rukoo(if (it == "get_context" && !email) "get_context_view" else it, running) }
        GENERIC.firstOrNull { it.first.containsMatchIn(item.name) }?.let { return ToolLabel.Generic(it.second, running) }
        mcpLabel(item.name)?.let { return ToolLabel.Literal(it) }
        val own = if (item.label.isNotEmpty() && item.label != item.name) item.label else item.name.replace('_', ' ').trim()
        return if (own.isNotEmpty()) ToolLabel.Literal(own) else ToolLabel.Unknown(running)
    }
}
object ChatFormat {
    private val FENCE = Regex("^\\s*(```|~~~)")
    private val SAFE_LINK = Regex("^(https?:|mailto:)", RegexOption.IGNORE_CASE)
    private val OPEN_LINK = Regex("^(https?://|mailto:|obsidian://)", RegexOption.IGNORE_CASE)
    private val PREVIEW_MARK = Regex("^\\s*(?:[-*+>]|#{1,6}|\\d+[.)])\\s+")
    private val PREVIEW_EMPHASIS = Regex("\\*\\*|__|`")
    /** Characters shown after one 9ms tick: two, or a 40th of a big backlog (bui.js streamText). Never splits a surrogate pair. */
    fun revealStep(text: String, count: Int): Int {
        val length = text.length
        if (count >= length) return length
        var next = minOf(length, count + max(2, ceil((length - count) / 40.0).toInt()))
        if (next < length && Character.isHighSurrogate(text[next - 1])) next++
        return next
    }
    fun settleCut(text: String, from: Int): Int {
        var cut = from; var fence = false
        var offset = from; val lines = text.substring(from).split('\n')
        for (k in 0 until lines.size - 1) { // the last line can still grow
            if (FENCE.containsMatchIn(lines[k])) fence = !fence
            offset += lines[k].length + 1
            if (!fence && lines[k].isBlank()) cut = offset
        }
        return cut
    }
    fun closeOpen(text: String): String {
        var s = text
        for (marker in listOf("**", "`")) {
            if ((s.split(marker).size - 1) % 2 == 0) continue
            s = if (s.trimEnd().endsWith(marker)) s.trimEnd().dropLast(marker.length) else s + marker
        }
        return s
    }
    /** Links in agent text: only http, https and mailto (bui.js SAFE_LINK); plans and sources may also open Obsidian (openAgentLink). */
    fun safeLink(url: String?): Boolean = url != null && SAFE_LINK.containsMatchIn(url.trim())
    fun openableLink(url: String?): Boolean = url != null && OPEN_LINK.containsMatchIn(url.trim())
    fun seconds(startedAt: Long, endedAt: Long): Long = max(1L, ((endedAt - startedAt) / 1000.0).roundToLong())
    fun elapsed(ms: Long): String {
        val t = max(0L, ms) / 1000.0
        return if (t < 60) String.format(Locale.ROOT, "%.1fs", t) else String.format(Locale.ROOT, "%dm %.1fs", (t / 60).toLong(), t % 60)
    }
    fun hostOf(url: String): String = try {
        val u = URI(url.trim()); val scheme = u.scheme?.lowercase().orEmpty()
        if (scheme == "http" || scheme == "https") (u.host ?: url).removePrefix("www.") else scheme.ifEmpty { url }
    } catch (_: Exception) { url }
    fun people(list: List<Address>): String = list.mapNotNull { a -> a.name.ifBlank { a.address }.takeIf { it.isNotBlank() } }.joinToString(", ")
    fun person(a: Address?): String = a?.name?.takeIf { it.isNotBlank() } ?: a?.address.orEmpty()
    fun plainPreview(text: String): String = PREVIEW_EMPHASIS.replace(PREVIEW_MARK.replaceFirst(text, ""), "")
    /** The chat list's time (ui.js listTime): the time today, "8 Oct" this year, else the date in numbers. 24-hour. */
    fun listTime(ts: Long, now: Long, locale: Locale, zone: ZoneId = ZoneId.systemDefault()): String {
        val day = Instant.ofEpochMilli(ts).atZone(zone); val today = Instant.ofEpochMilli(now).atZone(zone)
        return when {
            day.toLocalDate() == today.toLocalDate() -> DateTimeFormatter.ofPattern("HH:mm", locale).format(day)
            day.year == today.year -> DateTimeFormatter.ofPattern("d MMM", locale).format(day).removeSuffix(".")
            else -> DateTimeFormatter.ofLocalizedDate(FormatStyle.SHORT).withLocale(locale).format(day)
        }
    }
}
data class ToolChipModel(val key: String, val label: ToolLabel, val status: ToolStatus, val kind: ToolChipKind, val rukoo: Boolean, val count: Int,
    val detail: String)
sealed interface TranscriptRow {
    val key: String
    data class Single(val item: Item) : TranscriptRow { override val key: String get() = item.id }
    data class Tools(override val key: String, val chips: List<ToolChipModel>) : TranscriptRow
    data class Working(val since: Long) : TranscriptRow { override val key: String get() = "working" }
}
/** Desktop panel.js's addItem, drawRun and showPending, as a pure function of the items. */
object TranscriptModel {
    fun rows(items: List<Item>, running: Boolean, email: Boolean = true): List<TranscriptRow> {
        val waitsFor = waitingTools(items); val approvals = items.filterIsInstance<Item.Approval>().associateBy { it.id }
        val out = ArrayList<TranscriptRow>(items.size + 1); var run = ArrayList<Item.Tool>()
        fun flush() {
            if (run.isEmpty()) return
            val visible = run.filterNot { tool ->
                ToolNames.cardToolDone(tool) || waitsFor[tool.id]?.let { approvals[it]?.status != ApprovalStatus.APPROVED } == true
            }
            val chips = fold(visible, email)
            if (chips.isNotEmpty()) out += TranscriptRow.Tools("tools:${run.first().id}", chips)
            run = ArrayList()
        }
        for (item in items) if (item is Item.Tool) run += item else { flush(); out += TranscriptRow.Single(item) }
        flush(); val last = items.lastOrNull()
        if (running && (last == null || last is Item.User)) out += TranscriptRow.Working(last?.at ?: 0L)
        return out
    }
    /** A runtime approval right after a tool still running (or ended after the card came) is that tool asking: tool id to approval id. */
    private fun waitingTools(items: List<Item>): Map<String, String> = HashMap<String, String>().apply {
        for (i in 1 until items.size) {
            val approval = items[i] as? Item.Approval ?: continue
            if (approval.kind != ApprovalKind.RUNTIME) continue
            val prev = items[i - 1] as? Item.Tool ?: continue
            if (prev.status == ToolStatus.RUNNING || (prev.endedAt != null && approval.at > 0 && prev.endedAt >= approval.at)) this[prev.id] = approval.id
        }
    }
    private fun fold(tools: List<Item.Tool>, email: Boolean): List<ToolChipModel> = ArrayList<ToolChipModel>().apply {
        for (tool in tools) {
            val label = ToolNames.label(tool, email); val kind = ToolNames.kind(tool)
            val last = lastOrNull()
            if (last != null && last.label == label && last.status == tool.status && last.kind == kind) {
                this[lastIndex] = last.copy(count = last.count + 1, detail = listOf(last.detail, tool.detail).filter { it.isNotEmpty() }.joinToString("\n"))
            } else this += ToolChipModel(tool.id, label, tool.status, kind, tool.rukoo || ToolNames.isRukoo(tool), 1, tool.detail)
        }
    }
}
data class InputToken(val sigil: Char, val query: String, val start: Int, val end: Int)
data class SlashCommand(val name: String, val icon: String, val skill: Boolean, val action: QuickAction? = null, val description: String = "")
sealed interface SkillPart { data class Text(val text: String) : SkillPart; data class Skill(val skill: OwnSkill) : SkillPart }
/** The chat input's `/` and `$` rules (bui.js chatComposer, actions.js commandsFor). */
object ChatInputLogic {
    private val TOKEN = Regex("(^|\\s)([/$])([\\w:-]*)$")
    private val SKILL_SENT = Regex("(^|\\s)\\$(?=[a-zA-Z0-9:_-]*[a-zA-Z])([a-zA-Z0-9][a-zA-Z0-9:_-]*)(?=[\\s,.;!?)]|$)")
    // While typing, a name at the very end is still being written, so it stays text.
    private val SKILL_TYPED = Regex("(^|\\s)\\$(?=[a-zA-Z0-9:_-]*[a-zA-Z])([a-zA-Z0-9][a-zA-Z0-9:_-]*)(?=[\\s,.;!?)])")
    const val SKILL_ROWS_MAX = 200
    /** The token just before the caret, at the start of a word. A `$` followed by a digit is an amount, not a skill. */
    fun token(text: String, caret: Int): InputToken? {
        val at = caret.coerceIn(0, text.length); val m = TOKEN.find(text.substring(0, at)) ?: return null
        val sigil = m.groupValues[2][0]; val query = m.groupValues[3]
        if (sigil == '$' && query.firstOrNull()?.isDigit() == true) return null
        return InputToken(sigil, query.lowercase(), m.range.first + m.groupValues[1].length, at)
    }
    fun commands(actions: List<QuickAction>, skills: List<RukooSkill>, emailOpen: Boolean, unsubscribe: Boolean): List<SlashCommand> =
        QuickActions.commands(actions, emailOpen, unsubscribe).map { SlashCommand(it.key, it.icon, skill = false, action = it) } +
            QuickActions.skillCommands(skills, actions).map { SlashCommand(it.name, "file", skill = true, description = it.description) }
    fun matching(commands: List<SlashCommand>, query: String): List<SlashCommand> = commands.filter { it.name.lowercase().startsWith(query) }
    fun wholeCommand(text: String, commands: List<SlashCommand>): SlashCommand? =
        QuickActions.slashName(text.trim())?.let { name -> commands.firstOrNull { it.name.equals(name, ignoreCase = true) } }
    fun skillMatches(skills: List<OwnSkill>, query: String): List<OwnSkill> {
        if (query.isEmpty()) return skills.take(SKILL_ROWS_MAX)
        return skills.mapNotNull { k ->
            val name = k.name.lowercase()
            val score = when {
                name.startsWith(query) -> 0; name.split('-', '_', ':').any { it.startsWith(query) } -> 1
                query in name -> 2; query in k.description.lowercase() -> 3
                else -> return@mapNotNull null
            }
            k to score
        }.sortedWith(compareBy<Pair<OwnSkill, Int>> { it.second }.thenBy { it.first.name }).take(SKILL_ROWS_MAX).map { it.first }
    }
    fun skillParts(text: String, skills: List<OwnSkill>, typing: Boolean = false): List<SkillPart> {
        val known = skills.associateBy { it.name }
        if (known.isEmpty() || '$' !in text) return if (text.isEmpty()) emptyList() else listOf(SkillPart.Text(text))
        var at = 0
        return ArrayList<SkillPart>().apply {
            for (m in (if (typing) SKILL_TYPED else SKILL_SENT).findAll(text)) {
                val skill = known[m.groupValues[2]] ?: continue; val start = m.range.first + m.groupValues[1].length
                if (start < at) continue
                if (start > at) this += SkillPart.Text(text.substring(at, start))
                this += SkillPart.Skill(skill); at = start + 1 + m.groupValues[2].length
            }
            if (at < text.length) this += SkillPart.Text(text.substring(at))
        }
    }
    fun skillRanges(text: String, skills: List<OwnSkill>): List<IntRange> {
        var at = 0
        return skillParts(text, skills, typing = true).mapNotNull { part ->
            val length = when (part) { is SkillPart.Text -> part.text.length; is SkillPart.Skill -> part.skill.name.length + 1 }
            (if (part is SkillPart.Skill) at until at + length else null).also { at += length }
        }
    }
    fun skillLabel(name: String): String =
        name.split(Regex("[\\s:_-]+")).filter { it.isNotEmpty() }.joinToString(" ") { it.replaceFirstChar(Char::uppercaseChar) }
}
object ModelMenus {
    fun effortsOf(list: ModelOptions?, model: String?): List<String> = when {
        list == null -> emptyList(); model == null -> list.efforts
        else -> list.models.firstOrNull { it.id == model }?.efforts ?: list.custom
    }
    fun modelName(list: ModelOptions?, id: String): String = list?.models?.firstOrNull { it.id == id }?.label ?: id.substringAfterLast("::")
    fun shownModel(list: ModelOptions?, model: String?): String? =
        model ?: list?.defaultModel?.takeIf { it.isNotBlank() } ?: list?.models?.firstOrNull { it.isDefault }?.id
    /** After a pick (panel.js pickChoice): a key left out keeps its value, and an effort the new model doesn't offer goes back to the default. */
    fun nextChoice(current: Pair<String?, String?>, model: Change<String?>?, effort: Change<String?>?, list: ModelOptions?): Pair<String?, String?> {
        val nextModel = if (model != null) model.value else current.first; var nextEffort = if (effort != null) effort.value else current.second
        if (model != null && nextEffort != null && list != null && list.error == null && nextEffort !in effortsOf(list, nextModel)) nextEffort = null
        return nextModel to nextEffort
    }
    fun defaultEffort(list: ModelOptions?, model: String?): String? {
        val id = model ?: list?.defaultModel?.takeIf { it.isNotBlank() } ?: return null
        return list?.models?.firstOrNull { it.id == id }?.defaultEffort?.takeIf { it.isNotBlank() }
    }
}
@Serializable data class PendingEmail(val id: String, val messageId: String? = null, val subject: String = "", val from: Address? = null)
@Serializable data class PendingFile(val id: String, val name: String, val size: Long = 0, val kind: String = "file")
data class AddingFile(val name: String, val size: Long?)
data class AddedEmails(val emails: List<PendingEmail>, val added: Int, val had: Int, val full: Boolean)
/** The rules for emails added to a chat message (panel.js addEmails, inChat, deliver). */
object ChatAttachments {
    /** One email can be in several folders under several ids, so its Message-ID counts as well (panel.js sameMessageId). */
    fun sameMessageId(a: String?, b: String?): Boolean {
        if (a.isNullOrBlank() || b.isNullOrBlank()) return false
        fun norm(s: String) = s.filterNot { it == '<' || it == '>' || it.isWhitespace() }.lowercase()
        return norm(a) == norm(b)
    }
    fun same(e: PendingEmail, id: String?, messageId: String?): Boolean = e.id == id || sameMessageId(e.messageId, messageId)
    fun inChat(e: PendingEmail, conversation: Conversation?, emailId: String?, ref: MessageRef?, detached: Boolean): Boolean {
        if (conversation != null) {
            val own = conversation.message
            if (own != null && same(e, own.id, own.messageId)) return true
            return conversation.continued.any { same(e, it.id, it.messageId) }
        }
        if (detached) return false
        return e.id == emailId || (ref != null && same(e, ref.id, ref.messageId))
    }
    fun add(current: List<PendingEmail>, offered: List<PendingEmail>, max: Int, inChat: (PendingEmail) -> Boolean): AddedEmails {
        val out = current.toMutableList(); var added = 0
        var had = 0; var full = false
        for (e in offered) when {
            inChat(e) || out.any { same(it, e.id, e.messageId) } -> had++
            out.size >= max -> full = true
            else -> { out += e; added++ }
        }
        return AddedEmails(out, added, had, full)
    }
    fun missing(e: Throwable, code: String = "email-missing"): Set<String>? {
        val ex = e as? AgentException ?: return null
        if (ex.code != code) return null
        val ids = runCatching { RukooJson.parseToJsonElement(ex.detail) as? JsonArray }.getOrNull() ?: return emptySet()
        return ids.mapNotNull { (it as? JsonPrimitive)?.contentOrNull }.toSet()
    }
    fun restore(sent: List<PendingEmail>, now: List<PendingEmail>, gone: Set<String>): List<PendingEmail> = restoreBy(sent, now, gone) { it.id }
    fun restoreFiles(sent: List<PendingFile>, now: List<PendingFile>, gone: Set<String>): List<PendingFile> = restoreBy(sent, now, gone) { it.id }
    private fun <T> restoreBy(sent: List<T>, now: List<T>, gone: Set<String>, id: (T) -> String): List<T> {
        val back = sent.filter { id(it) !in gone }
        return back + now.filter { n -> back.none { id(it) == id(n) } }
    }
    data class Taken(val files: List<PendingFile>, val refused: List<StageResult>, val full: Boolean, val dropped: List<String>)
    fun take(current: List<PendingFile>, results: List<StageResult>, max: Int): Taken {
        val files = current.toMutableList(); val refused = mutableListOf<StageResult>()
        val dropped = mutableListOf<String>(); var full = false
        for (r in results) {
            val f = r.file
            when {
                r.error == "too-many" -> full = true
                r.error != null || f == null -> refused += r
                files.size >= max -> { full = true; dropped += f.id }
                else -> files += PendingFile(f.id, f.name, f.size, f.kind)
            }
        }
        return Taken(files, refused, full, dropped)
    }
}
object DraftCards {
    fun composerOf(key: String?): String? = key?.substringBefore(':')?.takeIf { it.isNotEmpty() }
    fun composerFor(item: Item.Draft, composer: ComposerState?): ComposerState? = composerOf(item.composerKey)?.let { id -> composer?.takeIf { it.id == id } }
    fun canUndo(item: Item.Draft, composer: ComposerState?): Boolean =
        !item.undone && composerFor(item, composer)?.let { it.draftedBy != null || it.editedAgent != null } == true
    suspend fun markUndone(hub: AgentHub, composerId: String, since: Long = 0L) {
        for (row in hub.conversations.value) {
            val conversation = hub.get(row.id) ?: continue
            for (item in conversation.items) {
                if (item is Item.Draft && !item.undone && item.at >= since && composerOf(item.composerKey) == composerId)
                    hub.patchDraft(conversation.id, item.id, undone = true)
            }
        }
    }
}
@Serializable data class ChatLocal(val agent: String? = null, val model: String? = null, val effort: String? = null, val detachedFor: String? = null,
    val keepFor: String? = null, val lookedUpFor: String? = null, val emails: List<PendingEmail> = emptyList(), val files: List<PendingFile> = emptyList())
data class ChatSnapshot(val conversation: Conversation? = null, val emailId: String? = null, val email: MessageRef? = null, val agent: String = "",
    val agentName: String = "", val blocked: Boolean = false, val models: ModelOptions? = null, val openMessageId: String? = null)
/** The chat's behavior (desktop panel.js): sending, quick actions and skills, the model and effort, sources, drafts and agent switching. */
class ChatController(private val app: AppViewModel, private val scope: CoroutineScope, private val toast: RkToastState,
    private val resources: () -> Resources, val local: MutableState<ChatLocal>, val input: MutableState<TextFieldValue>,
    fileAccess: ChatFileAccess, private val staging: ChatStaging, private val openExternal: (String) -> Unit) {
    private val hub get() = app.services.agents
    private val mail: MailEngine get() = app.services.mail
    var snapshot = ChatSnapshot()
    val attachments = ChatAttachmentActions(app, scope, toast, resources, local, fileAccess, staging) { email ->
        ChatAttachments.inChat(email, snapshot.conversation, snapshot.emailId, snapshot.email, detached())
    }
    var onSent: () -> Unit = {}
    private var sending = false
    fun holding(): Boolean = staging.holding()
    private fun say(text: Txt) = toast.showToast(text.resolve(resources()))
    private fun sayError(e: Throwable) {
        toast.showError(AgentText.error((e as? AgentException)?.code ?: ErrorCodes.UNKNOWN, snapshot.agentName).resolve(resources()))
    }
    fun contextEmail(): MessageRef? = snapshot.conversation.let { if (it != null) it.message else snapshot.email?.takeIf { !detached() } }
    fun detached(): Boolean = snapshot.conversation == null && local.value.detachedFor != null && local.value.detachedFor == snapshot.emailId
    fun quickActions(): List<QuickAction> = hub.quickActions()
    fun commands(): List<SlashCommand> =
        contextEmail().let { email -> ChatInputLogic.commands(hub.quickActions(), hub.skills(), email != null, email?.unsubscribe == true) }
    fun hasAttachments(): Boolean = local.value.emails.isNotEmpty() || local.value.files.isNotEmpty()
    fun submit(): Boolean {
        val text = input.value.text.trim()
        if ((text.isEmpty() && !hasAttachments()) || snapshot.blocked || holding()) return false
        val command = ChatInputLogic.wholeCommand(text, commands())
        val sent = if (command == null) send(SendRequest(text = text), restore = input.value.text) else runCommand(command)
        if (sent) input.value = TextFieldValue()
        return sent
    }
    fun runCommand(command: SlashCommand): Boolean {
        if (waitForFiles()) return false
        return command.action?.let { runAction(it) } ?: send(SendRequest(skill = command.name), restore = null)
    }
    // A quick action or skill picked while a file is on its way doesn't start; the user hears why.
    private fun waitForFiles(): Boolean = holding().also { if (it) say(Txt.Res(R.string.agentui_panel_wait_files)) }
    fun runAction(action: QuickAction): Boolean {
        if (waitForFiles()) return false
        if (action.needsEmail && !(action.custom && action.always) && contextEmail() == null) { say(Txt.Res(R.string.agentui_panel_needs_email)); return false }
        val label = AgentText.actionLabel(action).resolve(resources())
        return send(SendRequest(text = action.prompt, action = action.action, display = label), restore = null)
    }
    // The attached files and emails are taken here, before anything waits, so they are the ones on screen.
    private fun send(request: SendRequest, restore: String?): Boolean {
        if (sending || snapshot.blocked || holding()) return false
        sending = true; val picked = attachments.takeForSend()
        scope.launch {
            try {
                val conversation = ensureConversation()
                hub.send(conversation.id, request.copy(files = picked.files.map { it.id }, emails = picked.emails.map { it.id })); onSent()
            } catch (e: Exception) {
                val gone = attachments.restore(picked, e)
                if (e is CancellationException) throw e
                if (restore != null && input.value.text.isEmpty()) input.value = TextFieldValue(restore, TextRange(restore.length))
                if (gone == null) sayError(e) else toast.showToast(gone.resolve(resources()), durationMs = 6000L)
            } finally { sending = false }
        }
        return true
    }
    private suspend fun ensureConversation(): Conversation {
        snapshot.conversation?.let { return it }
        val l = local.value; val ref = if (detached()) null else snapshot.email
        app.chatStarting() // from here the chat is the user's: the two-pane follow leaves it where it is
        val created = hub.create(snapshot.agent, ref, l.model, l.effort); local.value = local.value.copy(model = null, effort = null)
        return created.also { app.chatCreated(it.id) }
    }
    private fun withConversation(onFailed: () -> Unit = {}, action: suspend (String) -> Unit) {
        val id = snapshot.conversation?.id ?: return
        scope.launch { if (attempt { action(id) } == null) onFailed() }
    }
    fun stop() = withConversation { hub.stop(it) }
    fun decide(itemId: String, choiceId: String, onFailed: () -> Unit = {}) = withConversation(onFailed) { hub.decide(it, itemId, choiceId) }
    fun undoNotice(itemId: String, onFailed: () -> Unit = {}) = withConversation(onFailed) { hub.undo(it, itemId) }
    fun openSource(source: SourceRef) {
        if (source.messageId != null) showMessage(source.messageId, source.messageHeader, source.accountId, R.string.agentui_panel_source_gone)
        else source.url?.let(::openLink)
    }
    private fun showMessage(id: String, header: String?, account: String?, gone: Int) {
        scope.launch {
            val found = attempt { locate(id, header, account) }
            if (found == null) say(Txt.Res(gone)) else { local.value = local.value.copy(keepFor = found); app.openMessage(found) }
        }
    }
    private suspend fun locate(id: String?, header: String?, accountId: String?): String? {
        if (id != null) mail.summary(id)?.let { return it.id }
        if (!header.isNullOrBlank()) mail.findByMessageId(header, accountId).firstOrNull()?.let { return it.id }
        return null
    }
    fun openLink(url: String) {
        if (Mailto.isMailto(url)) {
            if (app.services.composer.current()?.dirty == true) say(Txt.Res(R.string.agentui_panel_composer_busy)) else app.newMessage(Mailto.parse(url))
        } else if (ChatFormat.openableLink(url)) openExternal(url)
    }
    fun showDraft(item: Item.Draft) {
        when {
            DraftCards.composerFor(item, app.services.composer.current()) != null -> app.showComposer()
            item.messageRef != null -> showMessage(item.messageRef, null, null, R.string.agentui_draft_gone)
            else -> say(Txt.Res(R.string.agentui_draft_gone))
        }
    }
    /** Undo takes the agent's text back out of the composer, as the composer's own Undo does (composer.js undoAgent). */
    fun undoDraft(item: Item.Draft) {
        val composer = app.services.composer; val open = composer.current()
        if (!DraftCards.canUndo(item, open)) { say(Txt.Res(R.string.agentui_draft_gone)); return }
        val draft = open!!
        fun undoCurrent() {
            val since = if (composer.current()?.id == draft.id) composer.undoAgentDraftSince() else null
            if (since == null) say(Txt.Res(R.string.agentui_draft_gone)) else scope.launch { attempt { DraftCards.markUndone(hub, draft.id, since) } }
        }
        val edited = draft.editedAgent
        if (edited == null) undoCurrent() else scope.launch {
            val r = resources()
            val answer = app.mailUi.ask(DialogRequest(r.getString(R.string.composer_agent_undo_title, edited),
                r.getString(R.string.composer_agent_undo_help), r.getString(R.string.composer_agent_undo), r.getString(R.string.common_actions_cancel)))
            if (answer.choice == DialogChoice.CONFIRM) undoCurrent()
        }
    }
    fun newChat() {
        local.value = local.value.copy(detachedFor = null, model = null, effort = null, lookedUpFor = snapshot.openMessageId)
        app.openChat(null, null)
    }
    fun detach() { if (snapshot.conversation == null) local.value = local.value.copy(detachedFor = snapshot.emailId) }
    fun attach() { local.value = local.value.copy(detachedFor = null) }
    fun pickAgent(id: String) {
        val conversation = snapshot.conversation
        local.value = if (id != snapshot.agent) local.value.copy(agent = id, model = null, effort = null) else local.value.copy(agent = id)
        if (conversation == null || conversation.agent == id) return
        val email = conversation.message?.id; app.openChat(null, email, withoutEmail = email == null)
        local.value = local.value.copy(lookedUpFor = app.state.value.chatEmailId, detachedFor = null)
    }
    fun pickChoice(model: Change<String?>?, effort: Change<String?>?) {
        val conversation = snapshot.conversation
        val current = if (conversation != null) conversation.model to conversation.effort else local.value.model to local.value.effort
        val (nextModel, nextEffort) = ModelMenus.nextChoice(current, model, effort, snapshot.models)
        if (conversation == null) local.value = local.value.copy(model = nextModel, effort = nextEffort)
        else scope.launch { attempt { hub.setChoice(conversation.id, Change(nextModel), Change(nextEffort)) } }
    }
    fun continueChat(offer: RelatedChat) {
        val emailId = snapshot.emailId ?: return
        scope.launch {
            val continued = attempt { hub.continueFrom(offer.id, emailId) } ?: return@launch
            local.value = local.value.copy(model = null, effort = null, detachedFor = null, lookedUpFor = emailId)
            app.openChat(continued.id, emailId)
        }
    }
    private suspend fun <T> attempt(block: suspend () -> T): T? = recoverUnlessCancelled({ sayError(it); null }) { block() }
}
class ChatAttachmentActions internal constructor(private val app: AppViewModel, private val scope: CoroutineScope, private val toast: RkToastState,
    private val resources: () -> Resources, private val local: MutableState<ChatLocal>, private val fileAccess: ChatFileAccess,
    private val staging: ChatStaging, private val inChat: (PendingEmail) -> Boolean) {
    private val hub get() = app.services.agents
    private fun show(text: Txt) = toast.showToast(text.resolve(resources()))
    internal class Picked(val emails: List<PendingEmail>, val files: List<PendingFile>)
    internal fun takeForSend(): Picked {
        val current = local.value
        if (current.emails.isNotEmpty() || current.files.isNotEmpty()) local.value = current.copy(emails = emptyList(), files = emptyList())
        return Picked(current.emails, current.files)
    }
    internal fun restore(picked: Picked, error: Exception): Txt? {
        val emails = ChatAttachments.missing(error); val files = ChatAttachments.missing(error, "file-missing")
        val current = local.value
        local.value = current.copy(emails = ChatAttachments.restore(picked.emails, current.emails, emails.orEmpty()),
            files = ChatAttachments.restoreFiles(picked.files, current.files, files.orEmpty()))
        return when {
            files != null -> Txt.Plural(R.plurals.agentui_files_gone, files.size, listOf(files.size))
            emails != null -> Txt.Res(R.string.agentui_files_email_gone)
            else -> null
        }
    }
    fun addPicked(uris: List<Uri>) { if (uris.isNotEmpty()) staging.stage(ChatFiles.MAX_FILES - local.value.files.size) { fileAccess.sources(uris) } }
    fun takeFiles(results: List<StageResult>) {
        if (results.isEmpty()) return
        val taken = ChatAttachments.take(local.value.files, results, ChatFiles.MAX_FILES)
        local.value = local.value.copy(files = taken.files); taken.dropped.forEach(::unstage)
        val r = resources(); val notes = taken.refused.map { refusal(it).resolve(r) }.toMutableList()
        if (taken.full) notes += Txt.Res(R.string.agentui_files_too_many, listOf(ChatFiles.MAX_FILES)).resolve(r)
        if (notes.isNotEmpty()) toast.showToast(notes.joinToString(" "), durationMs = 6000L)
    }
    private fun refusal(r: StageResult): Txt = Txt.Res(when (r.error) {
        "blocked" -> R.string.agentui_files_blocked; "too-big" -> R.string.agentui_files_too_big
        "full" -> R.string.agentui_files_full; else -> R.string.agentui_files_unreadable
    }, listOf(r.name))
    fun removeFile(id: String) { local.value = local.value.copy(files = local.value.files.filter { it.id != id }); unstage(id) }
    // In the view model's scope: the chip is gone even when the pane leaves the screen right after.
    private fun unstage(id: String) { app.viewModelScope.launch { hub.unstageFile(id) } }
    suspend fun stagedFile(id: String): File? = hub.stagedFile(id)
    fun sentFile(conversationId: String, fileId: String): File? = hub.chatFile(conversationId, fileId)
    fun openFile(conversationId: String, file: ShownFile) {
        scope.launch {
            val path = hub.chatFile(conversationId, file.id)?.takeIf { withContext(Dispatchers.IO) { it.isFile } }
            if (path == null) show(Txt.Res(R.string.agentui_files_open_gone))
            else if (!fileAccess.open(path, file.name, Attachments.viewType(file.name, file.type))) show(Txt.Res(R.string.reader_attachments_no_app))
        }
    }
    fun addEmails(ids: List<String>) {
        if (ids.isEmpty()) return
        scope.launch {
            val offered = ids.distinct().mapNotNull { id ->
                val m = orNullUnlessCancelled { app.services.mail.summary(id) } ?: return@mapNotNull null
                PendingEmail(m.id, m.messageId, m.subject, m.from)
            }
            val result = ChatAttachments.add(local.value.emails, offered, Hub.MAX_EMAILS, inChat)
            local.value = local.value.copy(emails = result.emails)
            when {
                result.full -> toast.showToast(Txt.Res(R.string.agentui_files_too_many_emails, listOf(Hub.MAX_EMAILS)).resolve(resources()), durationMs = 6000L)
                result.added == 0 && result.had > 0 -> show(Txt.Plural(R.plurals.agentui_panel_in_chat_already, result.had))
            }
        }
    }
    fun removeEmail(id: String) { local.value = local.value.copy(emails = local.value.emails.filter { it.id != id }) }
    fun dropEmailsInChat() {
        val kept = local.value.emails.filterNot(inChat)
        if (kept.size != local.value.emails.size) local.value = local.value.copy(emails = kept)
    }
}
/** Picked files on their way into the chat input (panel.js `P.adding` and pickFiles). */
class ChatStaging(private val hub: () -> AgentHub, private val io: CoroutineDispatcher = Dispatchers.IO) : ViewModel() {
    private val _adding = MutableStateFlow<List<AddingFile>>(emptyList())
    private val _picking = MutableStateFlow(0)
    private val _results = MutableStateFlow<List<StageResult>>(emptyList())
    val adding: StateFlow<List<AddingFile>> = _adding.asStateFlow(); val picking: StateFlow<Int> = _picking.asStateFlow()
    val results: StateFlow<List<StageResult>> = _results.asStateFlow()
    fun holding(): Boolean = _adding.value.isNotEmpty() || _picking.value > 0 || _results.value.isNotEmpty()
    fun stage(room: Int, sources: () -> List<FileSource>) {
        _picking.update { it + 1 }
        viewModelScope.launch {
            var counted = true; var pending = emptyList<AddingFile>()
            try {
                val list = withContext(io) { sources() }; val left = (room - _adding.value.size).coerceAtLeast(0)
                pending = list.take(left).map { AddingFile(ChatFiles.cleanName(it.name), it.claimedSize) }
                _adding.update { it + pending }; _picking.update { it - 1 }
                counted = false; val staged = hub().stageFiles(list, left)
                // The pending chips give way to the files the hub has, all at once, so none blinks out in between.
                _results.update { it + staged }
                _adding.update { now -> now.filterNot { a -> pending.any { it === a } } }
                pending = emptyList()
            } catch (e: CancellationException) { throw e } catch (e: Exception) { AppLog.w("ChatStaging", "staging picked files failed", e) } finally {
                if (counted) _picking.update { it - 1 }
                if (pending.isNotEmpty()) _adding.update { now -> now.filterNot { a -> pending.any { it === a } } }
            }
        }
    }
    fun take(): List<StageResult> = _results.getAndUpdate { emptyList() }
}
class ChatFileAccess(private val context: () -> Context) {
    fun sources(uris: List<Uri>): List<FileSource> {
        val resolver = context().applicationContext.contentResolver // the application's: the copy can outlive the screen that picked the files
        return uris.map { uri ->
            var name: String? = null; var size: Long? = null
            try {
                resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
                    if (c.moveToFirst()) {
                        if (!c.isNull(0)) name = c.getString(0)
                        if (!c.isNull(1)) size = c.getLong(1).takeIf { it >= 0 }
                    }
                }
            } catch (e: Exception) { AppLog.w("ChatFiles", "a picked file has no name", e) }
            var shown = name?.takeIf { it.isNotBlank() } ?: uri.lastPathSegment?.substringAfterLast('/')?.takeIf { it.isNotBlank() } ?: "file"
            if (ChatFiles.extname(shown).isEmpty()) {
                val ext = runCatching { MimeTypeMap.getSingleton().getExtensionFromMimeType(resolver.getType(uri)) }.getOrNull()
                if (!ext.isNullOrEmpty()) shown = "$shown.$ext"
            }
            FileSource(shown, size) { resolver.openInputStream(uri) }
        }
    }
    fun open(file: File, name: String, type: String): Boolean {
        val ctx = context(); val uri = FileProvider.getUriForFile(ctx, "${ctx.packageName}.files", file, name)
        val intent = Intent(Intent.ACTION_VIEW).setDataAndType(uri, type).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        intent.clipData = ClipData.newRawUri(name, uri)
        return try {
            ctx.startActivity(Intent.createChooser(intent, name).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK))
            true
        } catch (_: ActivityNotFoundException) { false }
    }
    companion object {
        // A thumbnail's long side may be at most this many times its short side: a 128 x 60000 image would otherwise decode at full size.
        private const val LONG_SIDE = 4
        fun thumbnail(file: File, px: Int): ImageBitmap? = try {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeFile(file.path, bounds)
            val short = minOf(bounds.outWidth, bounds.outHeight); val long = maxOf(bounds.outWidth, bounds.outHeight)
            if (short <= 0 || px <= 0) null else {
                var sample = 1
                while (short / (sample * 2) >= px || long / sample > px * LONG_SIDE) sample *= 2
                BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = sample })?.asImageBitmap()
            }
        } catch (e: Exception) { null } catch (e: OutOfMemoryError) { null }
    }
}
