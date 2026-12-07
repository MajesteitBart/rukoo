package nl.bvdm.rukoo.ui.composer
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.relocation.*
import androidx.compose.foundation.shape.*
import androidx.compose.foundation.text.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.LocalMinimumInteractiveComponentSize
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.*
import androidx.compose.ui.draw.*
import androidx.compose.ui.focus.*
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.*
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.input.*
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.*
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.*
import nl.bvdm.rukoo.R
import nl.bvdm.rukoo.mail.compose.*
import nl.bvdm.rukoo.mail.model.*
import nl.bvdm.rukoo.ui.ComposerController
import nl.bvdm.rukoo.ui.ComposerState
import nl.bvdm.rukoo.ui.components.*
import nl.bvdm.rukoo.ui.icons.RukooIcons
import nl.bvdm.rukoo.ui.mail.*
import nl.bvdm.rukoo.ui.root.AppViewModel
import nl.bvdm.rukoo.ui.root.Pane
import nl.bvdm.rukoo.ui.theme.*
import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import java.io.File
import java.io.IOException
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.sync.*
import kotlinx.serialization.builtins.ListSerializer
import nl.bvdm.rukoo.core.*
@Composable fun ComposerPane(app: AppViewModel, modifier: Modifier = Modifier) {
    val state by app.services.composer.state.collectAsStateWithLifecycle()
    val d = state ?: return
    Column(modifier.background(Rk.colors.panel).onFocusChanged { if (it.hasFocus) app.interacted(Pane.COMPOSER) }) { key(d.id) { Composer(app, d) } }
}
private fun ComposerState.edited(): ComposerState = copy(dirty = true, draftedBy = null, editedAgent = draftedBy ?: editedAgent)
@OptIn(ExperimentalLayoutApi::class) @Composable private fun ColumnScope.Composer(app: AppViewModel, d: ComposerState) {
    val c = Rk.colors; val composer = app.services.composer
    val mail = app.services.mail; val context = LocalContext.current
    val edit: ((ComposerState) -> ComposerState) -> Unit = { change -> composer.update { change(it).edited() } }
    val contacts by produceState(emptyList<Address>()) { value = runCatching { mail.contacts() }.getOrDefault(emptyList()) }
    val body = remember(d.id) { RichBodyState() }
    val focus = remember { RecipientKind.entries.associateWith { FocusRequester() } }
    var shown by rememberSaveable(d.id) { mutableIntStateOf(0) }; var next by remember { mutableStateOf<RecipientKind?>(null) }
    fun reveal(kind: RecipientKind) { shown = shown or kind.bit; next = kind }
    LaunchedEffect(next) { next?.let { runCatching { focus.getValue(it).requestFocus() } }; next = null }
    var focused by rememberSaveable(d.id) { mutableStateOf(false) }
    val locked = app.sending // Read-only while Send runs, as desktop makes it inert: what goes out is what is on screen.
    // Copied in the view model's scope, so folding while a large file comes in doesn't lose it.
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
        if (uris.isNotEmpty()) app.attachFiles(context.applicationContext, uris, d.id)
    }
    // Text typed in a recipient field that isn't a chip yet is part of the draft: saved with it, sent with it.
    fun setPending(field: String, text: String) = composer.update {
        if (it.id != d.id || it.typed[field].orEmpty() == text) it
        else it.copy(typed = if (text.isEmpty()) it.typed - field else it.typed + (field to text)).edited()
    }
    CenteredRow(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = 4.dp)) { // spec 6 §4.7 "On a phone"; the save state lives up here.
        RkIconButton(RukooIcons.Close, stringResource(R.string.common_actions_close), onClick = app::closeComposer, enabled = !locked)
        val title = when (d.replyKind) {
            ReplyKind.REPLY -> R.string.composer_titles_reply; ReplyKind.REPLY_ALL -> R.string.composer_titles_reply_all
            ReplyKind.FORWARD -> R.string.composer_titles_forward; ReplyKind.DRAFT -> R.string.composer_titles_draft
            ReplyKind.NEW -> R.string.composer_titles_new
        }
        Text(stringResource(title), style = Rk.type.text14.title, color = c.text, maxLines = 1, modifier = Modifier.weight(1f).padding(start = 6.dp))
        val savedAt by composer.savedAt.collectAsStateWithLifecycle(); val dates = rememberMailDates()
        savedAt?.takeIf { d.dirty }?.let { at -> EllipsizedText(stringResource(R.string.composer_status_saved_at, dates.time(at)), Rk.type.text12, c.text3,
            Modifier.padding(end = 12.dp)) }
    }
    Hairline()
    Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
        FromField(app, d, enabled = !locked); val visible = RecipientKind.entries.filter { it.visible(d, shown) }
        for (kind in visible) key(kind) {
            RecipientField(stringResource(kind.label), kind.addresses(d), { list -> edit { kind.update(it, list) } }, contacts,
                d.typed[kind.field].orEmpty(), { setPending(kind.field, it) }, !locked, focus.getValue(kind)) {
                if (kind == RecipientKind.TO) for (extra in RecipientKind.entries - visible.toSet()) {
                    RkLinkButton(stringResource(extra.label), { reveal(extra) }, style = Rk.type.text12_5, color = c.text2, enabled = !locked)
                }
            }
        }
        SubjectField(d.subject, readOnly = locked) { text -> edit { it.copy(subject = text) } }
        RichBodyField(composer, d, body, readOnly = locked, onFocus = { app.interacted(Pane.COMPOSER) }) { text, html ->
            edit { it.copy(body = text, bodyHtml = html) }
        }
        val accounts by mail.accounts.collectAsStateWithLifecycle() // The account's signature follows the From's account.
        val signature = remember(d.accountId, accounts) { d.accountId?.let(mail::signatureFor) }
        if (signature != null) SignatureBlock(signature.text, excluded = d.signatureExcluded, enabled = !locked) { excluded ->
            composer.update { it.copy(signatureExcluded = excluded, dirty = true) }
        }
        if (d.quote.isNotBlank()) Quote(d) { excluded -> if (!locked) composer.update { it.copy(quoteExcluded = excluded, dirty = true) } }
        if (d.attachments.isNotEmpty()) {
            FlowRow(Modifier.padding(top = 12.dp, bottom = 8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp)) {
                for (a in d.attachments) AttachmentChip(a, removable = !locked) { edit { it.copy(attachments = it.attachments - a) } }
            }
        }
        Spacer(Modifier.heightIn(min = 24.dp))
    }
    if (body.focused && !locked) { Hairline(); FormatRow(body) } // Above the bottom bar while the text has focus: right above the keyboard.
    Hairline()
    BottomBar(app, d, locked, onAttach = { picker.launch(arrayOf("*/*")) }, onShowCc = { reveal(RecipientKind.CC) }, onShowBcc = { reveal(RecipientKind.BCC) })
    LinkDialog(body)
    // Replies start in the text, a new message or a forward at To, the first time this draft opens; an agent's composer stays unfocused.
    LaunchedEffect(d.id) {
        if (focused) return@LaunchedEffect
        focused = true
        if (d.draftedBy != null) return@LaunchedEffect
        runCatching { if (d.to.isEmpty() || d.replyKind == ReplyKind.FORWARD) focus.getValue(RecipientKind.TO).requestFocus() else body.focus() }
    }
}
@Composable private fun SignatureBlock(text: String, excluded: Boolean, enabled: Boolean, onExclude: (Boolean) -> Unit) {
    val c = Rk.colors; val label = stringResource(R.string.composer_signature_label)
    if (excluded) {
        RkLinkButton(stringResource(R.string.composer_signature_add), { onExclude(false) }, style = Rk.type.text12, color = c.text2, enabled = enabled,
            modifier = Modifier.padding(top = 8.dp))
        return
    }
    Row(Modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.Top) {
        Text(text.ifBlank { label }, style = Rk.type.emailBody, color = c.text3,
            modifier = Modifier.weight(1f).padding(top = 6.dp).semantics { contentDescription = "$label: ${text.ifBlank { label }}" })
        RkIconButton(RukooIcons.Close, stringResource(R.string.composer_signature_remove), onClick = { onExclude(true) }, size = RkIconButtonSize.XS,
            enabled = enabled)
    }
}
@Composable private fun Quote(d: ComposerState, onExclude: (Boolean) -> Unit) {
    val c = Rk.colors; var open by rememberSaveable(d.id) { mutableStateOf(false) }
    val shown by produceState<String?>(null, d.quote, open) {
        if (!open) return@produceState
        value = withContext(Dispatchers.Default) {
            val (head, text) = nl.bvdm.rukoo.mail.compose.Quote.parts(d.quote)
            listOf(head, text).filter { it.isNotBlank() }.joinToString("\n\n")
        }
    }
    Column(Modifier.padding(top = 12.dp)) {
        val pillLabel = stringResource(if (open) R.string.composer_quote_hide else R.string.composer_quote_show)
        Box(Modifier.heightIn(min = 24.dp).background(c.chip, RoundedCornerShape(12.dp))
            .rkClickable(RoundedCornerShape(12.dp), onClickLabel = pillLabel) { open = !open }
            .semantics { contentDescription = pillLabel }.padding(horizontal = 10.dp), contentAlignment = Alignment.Center) {
            Text(if (d.quoteExcluded) stringResource(R.string.composer_quote_excluded_pill) else "···", color = c.text2, maxLines = 1,
                style = Rk.type.text12.weight(700).copy(letterSpacing = TextUnit(0.08f, TextUnitType.Em),
                textDecoration = if (d.quoteExcluded) TextDecoration.LineThrough else null))
        }
        if (open) {
            val rail = c.borderStrong
            Column(Modifier.padding(top = 10.dp)
                .drawBehind { drawLine(rail, Offset(1.dp.toPx(), 0f), Offset(1.dp.toPx(), size.height), strokeWidth = 2.dp.toPx()) }.padding(start = 14.dp)) {
                CenteredRow {
                    Text(stringResource(R.string.composer_quote_title), style = Rk.type.text12, color = c.text3, modifier = Modifier.weight(1f))
                    RkLinkButton(stringResource(if (d.quoteExcluded) R.string.composer_quote_include else R.string.composer_quote_exclude),
                        { onExclude(!d.quoteExcluded) }, style = Rk.type.text12)
                }
                SelectionContainer {
                    Text(shown.orEmpty(), style = Rk.type.text13, color = c.text2,
                        modifier = Modifier.padding(top = 4.dp).alpha(if (d.quoteExcluded) 0.4f else 1f))
                }
            }
        }
    }
}
@Composable private fun AttachmentChip(a: OutgoingAttachment, removable: Boolean, onRemove: () -> Unit) {
    val c = Rk.colors; val shape = Rk.shapes.control
    val locale = LocalConfiguration.current.locales[0]
    CenteredRow(Modifier.heightIn(min = 32.dp).widthIn(max = 320.dp).background(c.panel2, shape).border(1.dp, c.border, shape)
        .padding(start = 8.dp, end = 3.dp), gap = 6.dp) {
        RkIcon(RukooIcons.Clip, null, size = 14.dp, tint = c.text3)
        EllipsizedText(a.filename, Rk.type.text12_5, c.text, Modifier.weight(1f, fill = false))
        if (a.size > 0) Text(MailDates.fileSize(a.size, locale), style = Rk.type.text11_5.tabular, color = c.text3, maxLines = 1)
        RkIconButton(RukooIcons.Close, stringResource(R.string.composer_attachments_remove, a.filename), onClick = onRemove, size = RkIconButtonSize.XS,
            enabled = removable)
    }
}
@Composable private fun BottomBar(app: AppViewModel, d: ComposerState, locked: Boolean, onAttach: () -> Unit, onShowCc: () -> Unit, onShowBcc: () -> Unit) {
    val c = Rk.colors; var menu by remember { mutableStateOf(false) }
    BoxWithConstraints(Modifier.fillMaxWidth()) {
        val narrow = maxWidth < 440.dp
        CenteredRow(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(start = 6.dp, end = 12.dp)) {
            RkIconButton(RukooIcons.Clip, stringResource(R.string.composer_attachments_pick), onClick = onAttach, enabled = !locked)
            RkIconButton(RukooIcons.Trash, stringResource(R.string.composer_actions_discard), onClick = app::discardDraft, enabled = !locked)
            Box {
                RkIconButton(RukooIcons.More, stringResource(R.string.common_actions_more_options), onClick = { menu = true }, enabled = !locked)
                RkDropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                    RkMenuItem(stringResource(R.string.composer_actions_save_draft), icon = RukooIcons.Drafts, onClick = { menu = false; app.saveDraft() })
                    RkMenuItem(stringResource(R.string.composer_actions_add_cc), icon = RukooIcons.Person, onClick = { menu = false; onShowCc() })
                    RkMenuItem(stringResource(R.string.composer_actions_add_bcc), icon = RukooIcons.People, onClick = { menu = false; onShowBcc() })
                    RkMenuItem(stringResource(R.string.composer_actions_discard), icon = RukooIcons.Trash, danger = true,
                        onClick = { menu = false; app.discardDraft() })
                }
            }
            CenteredRow(Modifier.weight(1f).padding(horizontal = 6.dp), gap = 6.dp) {
                val agent = d.draftedBy ?: d.editedAgent
                if (agent != null) {
                    RkIcon(RukooIcons.Sparkle, null, size = 14.dp, tint = c.accent)
                    // A narrow bar keeps the agent's name next to the sparkle, so it still says who wrote the text.
                    EllipsizedText(if (narrow) agent
                        else stringResource(if (d.draftedBy != null) R.string.composer_agent_drafted else R.string.composer_agent_drafted_edited, agent),
                        Rk.type.text12, c.text2, Modifier.weight(1f, fill = false))
                    RkLinkButton(stringResource(R.string.composer_agent_undo), app::undoAgentDraft, style = Rk.type.text12)
                }
            }
            RkButton(if (app.sending) stringResource(R.string.composer_status_sending) else stringResource(R.string.composer_actions_send),
                onClick = app::send, kind = RkButtonKind.PRIMARY, size = RkButtonSize.LARGE, trailingIcon = RukooIcons.Send, enabled = !app.sending)
        }
    }
}
internal enum class RecipientKind(val field: String, val label: Int) {
    TO("to", R.string.reader_headers_to), CC("cc", R.string.reader_headers_cc), BCC("bcc", R.string.reader_headers_bcc);
    val bit: Int get() = 1 shl ordinal
    fun addresses(draft: ComposerState) = when (this) { TO -> draft.to; CC -> draft.cc; BCC -> draft.bcc }
    fun update(draft: ComposerState, addresses: List<Address>) =
        when (this) { TO -> draft.copy(to = addresses); CC -> draft.copy(cc = addresses); BCC -> draft.copy(bcc = addresses) }
    // Include unfinished text when a saved draft reopens.
    fun visible(draft: ComposerState, shown: Int) = this == TO || shown and bit != 0 || addresses(draft).isNotEmpty() || !draft.typed[field].isNullOrBlank()
}
@Composable internal fun FromField(app: AppViewModel, d: ComposerState, enabled: Boolean) {
    val c = Rk.colors; val mail = app.services.mail
    val accounts by mail.accounts.collectAsStateWithLifecycle()
    val identities = remember(accounts) { accounts.flatMap { a -> mail.identities(a.id).map { a to it } } }
    var picking by remember { mutableStateOf(false) }; val from = d.from ?: d.accountId?.let(app::defaultFrom)
    FieldRow(stringResource(R.string.reader_headers_from)) {
        CenteredRow(Modifier.weight(1f).heightIn(min = 40.dp).rkClickable(Rk.shapes.chip, enabled = enabled && identities.size > 1) { picking = true }) {
            EllipsizedText(from?.display().orEmpty(), Rk.type.text13_5, c.text, Modifier.weight(1f, fill = false))
            if (identities.size > 1) RkIcon(RukooIcons.ChevronDown, null, Modifier.padding(start = 4.dp), size = 14.dp, tint = c.text3)
        }
    }
    if (picking) RkBottomSheet(onDismissRequest = { picking = false }, title = stringResource(R.string.reader_headers_from)) {
        for ((account, identity) in identities) {
            SheetRow(Address(identity.name, identity.address).display(), hint = if (accounts.size > 1) account.email else null,
                checked = d.accountId == account.id && from?.address.equals(identity.address, ignoreCase = true), onClick = {
                    app.services.composer.update { it.copy(accountId = account.id, from = Address(identity.name, identity.address), dirty = true) }
                    dismiss()
                })
        }
    }
}
private val LabelWidth = 84.dp // Desktop's 76px label column, wide enough for Dutch "Onderwerp" at the phone's larger type.
@Composable private fun FieldRow(label: String, content: @Composable RowScope.() -> Unit) {
    Column {
        CenteredRow(Modifier.fillMaxWidth().heightIn(min = 44.dp).padding(vertical = 2.dp)) {
            EllipsizedText(label, Rk.type.text12_5.medium, Rk.colors.text2, Modifier.width(LabelWidth)); content()
        }
        Hairline()
    }
}
@OptIn(ExperimentalLayoutApi::class) @Composable
internal fun RecipientField(label: String, list: List<Address>, onChange: (List<Address>) -> Unit, contacts: List<Address>, text: String,
    onText: (String) -> Unit, enabled: Boolean = true, focus: FocusRequester, trailing: @Composable () -> Unit = {}) {
    val c = Rk.colors; var hasFocus by remember { mutableStateOf(false) }
    // Typed into local state; while focused only a clear (Send taking the text) comes back in, so an older echo can't overwrite typing.
    var local by remember { mutableStateOf(text) }
    LaunchedEffect(text) { if (text != local && (!hasFocus || text.isEmpty())) local = text }
    fun setText(value: String) { local = value; onText(value) }
    val suggestions = remember(local, contacts, list) { Recipients.suggest(contacts, local, list) }
    fun commit() {
        val more = Recipients.parse(local)
        if (more.isNotEmpty()) onChange(Recipients.merge(list, more))
        setText("")
    }
    Column {
        CenteredRow(Modifier.fillMaxWidth().heightIn(min = 44.dp).padding(vertical = 4.dp)) {
            Text(label, style = Rk.type.text12_5.medium, color = c.text2, modifier = Modifier.width(LabelWidth), maxLines = 1)
            FlowRow(Modifier.weight(1f).heightIn(min = 36.dp).pointerInput(Unit) { detectTapGestures { runCatching { focus.requestFocus() } } },
                horizontalArrangement = Arrangement.spacedBy(4.dp), verticalArrangement = Arrangement.spacedBy(4.dp),
                itemVerticalAlignment = Alignment.CenterVertically) {
                for (a in list) RecipientChip(a, removable = enabled) { onChange(list - a) }
                BasicTextField(value = local, onValueChange = { value ->
                    val (done, rest) = Recipients.split(value)
                    if (done.isNotEmpty()) onChange(Recipients.merge(list, done))
                    setText(rest)
                }, enabled = enabled, singleLine = true, textStyle = Rk.type.text13_5.copy(color = c.text), cursorBrush = SolidColor(c.accent),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Next, autoCorrectEnabled = false),
                    keyboardActions = KeyboardActions(onNext = { commit() }), // As wide as its text, at least 80dp: it stays on the chips' line while it fits.
                    modifier = Modifier.widthIn(min = 80.dp).width(IntrinsicSize.Max).heightIn(min = 32.dp).focusRequester(focus)
                        .onFocusChanged { if (hasFocus && !it.isFocused) commit(); hasFocus = it.isFocused }.padding(vertical = 6.dp))
            }
            CenteredRow { trailing() }
        }
        if (hasFocus && suggestions.isNotEmpty()) {
            Column(Modifier.fillMaxWidth().padding(start = LabelWidth - 8.dp, bottom = 6.dp).background(c.raised, Rk.shapes.card)
                .border(1.dp, c.border, Rk.shapes.card).padding(4.dp)) {
                for (s in suggestions) {
                    Column(Modifier.fillMaxWidth().heightIn(min = 44.dp).rkClickable(Rk.shapes.chip) {
                        onChange(Recipients.merge(list, listOf(s))); setText("")
                    }.padding(horizontal = 10.dp, vertical = 6.dp)) {
                        EllipsizedText(ListModel.person(s), Rk.type.text13, c.text)
                        if (s.name.isNotBlank()) EllipsizedText(s.address, Rk.type.text12, c.text3)
                    }
                }
            }
        }
        Hairline()
    }
}
@Composable private fun RecipientChip(a: Address, removable: Boolean, onRemove: () -> Unit) {
    val c = Rk.colors; val shape = RoundedCornerShape(14.dp)
    CenteredRow(Modifier.heightIn(min = 28.dp).background(c.chip, shape).then(if (Recipients.isValid(a.address)) Modifier
        else Modifier.border(1.5.dp, c.danger, shape)).padding(start = 10.dp, end = if (removable) 3.dp else 10.dp), gap = 4.dp) {
        EllipsizedText(ListModel.person(a), Rk.type.text12_5, c.text, Modifier.widthIn(max = 220.dp))
        if (removable) {
            val remove = stringResource(R.string.composer_recipient_remove, a.address)
            Box(Modifier.size(22.dp).rkClickable(CircleShape, onClick = onRemove).semantics { contentDescription = remove },
                contentAlignment = Alignment.Center) {
                RkIcon(RukooIcons.named("close", 2.2f), null, size = 11.dp, tint = c.text3)
            }
        }
    }
}
@Composable internal fun SubjectField(subject: String, readOnly: Boolean, onChange: (String) -> Unit) {
    var text by remember { mutableStateOf(subject) }
    LaunchedEffect(subject) { if (subject != text) text = subject } // An agent's write lands in the controller; the field follows it.
    FieldRow(stringResource(R.string.reader_headers_subject)) {
        BasicTextField(value = text, onValueChange = { text = it; onChange(it) }, readOnly = readOnly, singleLine = true,
            textStyle = Rk.type.text13_5.copy(color = Rk.colors.text), cursorBrush = SolidColor(Rk.colors.accent),
            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Next),
            modifier = Modifier.weight(1f).padding(vertical = 10.dp))
    }
}
@Stable class RichBodyState {
    internal var editor: RichEditText? = null
        private set
    var focused by mutableStateOf(false)
        internal set
    var format by mutableStateOf(FormatState())
        internal set
    var link by mutableStateOf<LinkRequest?>(null)
        internal set
    private var focusWanted = false
    internal fun bind(view: RichEditText) { editor = view; if (focusWanted) { focusWanted = false; focus() } }
    internal fun unbind(view: RichEditText) { if (editor === view) editor = null }
    fun focus() { val view = editor ?: return run { focusWanted = true }; view.post { if (view.requestFocus()) view.showKeyboard() } }
    fun toggle(mark: Mark) { editor?.toggleMark(mark) }; fun toggle(block: Block) { editor?.toggleBlock(block) }
    fun clear() { editor?.clearFormatting() }; fun askLink() { editor?.requestLink() }
    fun applyLink(url: String, words: String?) {
        val request = link ?: return; link = null
        editor?.applyLink(request, url, words); focus()
    }
    fun removeLink() {
        val request = link ?: return; link = null
        editor?.removeLink(request); focus()
    }
    fun dismissLink() { link = null; focus() }
}
@Composable internal fun RichBodyField(composer: ComposerController, d: ComposerState, body: RichBodyState, readOnly: Boolean, onFocus: () -> Unit,
    onChange: (String, String?) -> Unit) {
    val c = Rk.colors; val scope = rememberCoroutineScope()
    val requester = remember { BringIntoViewRequester() }
    val hint = stringResource(R.string.composer_body_placeholder); val label = stringResource(R.string.composer_body_label)
    val margin = with(LocalDensity.current) { 24.dp.toPx() }
    AndroidView(modifier = Modifier.fillMaxWidth().padding(top = 14.dp).heightIn(min = 120.dp).bringIntoViewRequester(requester), factory = { context ->
        RichEditText(context).apply {
            listener = object : RichEditText.Listener {
                override fun onChanged(text: String, html: String?) = onChange(text, html)
                override fun onState(state: FormatState) { body.format = state }
                override fun onCursor(top: Int, bottom: Int) {
                    val w = width.toFloat()
                    scope.launch { runCatching { requester.bringIntoView(Rect(0f, top - margin / 2, w, bottom + margin)) } }
                }
                override fun onLink(request: LinkRequest) { body.link = request }
                override fun onSelection(start: Int, end: Int) { Cursors.put(d.id, start, end) }
                override fun onFocus(focused: Boolean) { body.focused = focused; if (focused) onFocus() }
            }
            val now = composer.current()?.takeIf { it.id == d.id } ?: d; val (start, end) = Cursors.get(d.id)
            load(now.body, now.bodyHtml, now.richDoc(), start, end)
            contentDescription = label; body.bind(this)
        }
    }, update = { view ->
        view.applyTheme(c.text.toArgb(), c.text3.toArgb(), c.accent.toArgb(), c.link.toArgb(), c.text2.toArgb())
        view.locked = readOnly
        if (view.hint?.toString() != hint) view.hint = hint
        if (view.contentDescription?.toString() != label) view.contentDescription = label
    }, onRelease = { view -> body.unbind(view) })
    LaunchedEffect(d.body, d.bodyHtml) { // An agent's draft or an Undo changed the text: show it, unless the editor itself reported it.
        val view = body.editor ?: return@LaunchedEffect
        val now = composer.current()?.takeIf { it.id == d.id } ?: return@LaunchedEffect
        if (!view.shows(now.body, now.bodyHtml)) view.load(now.body, now.bodyHtml, now.richDoc())
    }
    val ime = WindowInsets.ime.getBottom(LocalDensity.current) // The keyboard coming up shrinks the column: the cursor's line stays in view.
    LaunchedEffect(ime) { if (body.focused) body.editor?.reportCursor() }
}
private object Cursors {
    private val map = LinkedHashMap<String, Pair<Int, Int>>()
    @Synchronized fun put(id: String, start: Int, end: Int) {
        map.remove(id); map[id] = start to end
        while (map.size > 20) map.remove(map.keys.first())
    }
    @Synchronized fun get(id: String): Pair<Int, Int> = map[id] ?: (0 to 0)
}
@Composable internal fun FormatRow(body: RichBodyState, modifier: Modifier = Modifier) {
    val f = body.format; val label = stringResource(R.string.composer_format_label)
    CompositionLocalProvider(LocalMinimumInteractiveComponentSize provides 44.dp) {
        CenteredRow(modifier.fillMaxWidth().heightIn(min = 48.dp).horizontalScroll(rememberScrollState()).padding(horizontal = 4.dp)
            .semantics { contentDescription = label }) {
            FormatButton(RukooIcons.Bold, R.string.composer_format_bold, Mark.BOLD in f.marks) { body.toggle(Mark.BOLD) }
            FormatButton(RukooIcons.Italic, R.string.composer_format_italic, Mark.ITALIC in f.marks) { body.toggle(Mark.ITALIC) }
            FormatButton(RukooIcons.Underline, R.string.composer_format_underline, Mark.UNDERLINE in f.marks) { body.toggle(Mark.UNDERLINE) }
            FormatButton(RukooIcons.Strike, R.string.composer_format_strikethrough, Mark.STRIKE in f.marks) { body.toggle(Mark.STRIKE) }
            Separator()
            FormatButton(RukooIcons.Heading, R.string.composer_format_heading, f.block == Block.HEADING) { body.toggle(Block.HEADING) }
            FormatButton(RukooIcons.Ul, R.string.composer_format_bullets, f.block == Block.BULLET) { body.toggle(Block.BULLET) }
            FormatButton(RukooIcons.Ol, R.string.composer_format_numbered, f.block == Block.NUMBER) { body.toggle(Block.NUMBER) }
            Separator()
            FormatButton(RukooIcons.Link, R.string.composer_format_link, f.link) { body.askLink() }
            FormatButton(RukooIcons.ClearFormat, R.string.composer_format_clear, false) { body.clear() }
        }
    }
}
@Composable private fun FormatButton(icon: ImageVector, label: Int, on: Boolean, onClick: () -> Unit) =
    RkIconButton(icon, stringResource(label), onClick = onClick, selected = on)
@Composable private fun Separator() = Box(Modifier.size(width = 1.dp, height = 16.dp).background(Rk.colors.border)) // `.format-row .sep`
@OptIn(ExperimentalFoundationApi::class) @Composable internal fun LinkDialog(body: RichBodyState) {
    val request = body.link ?: return
    var address by remember(request) { mutableStateOf(request.url.removePrefix("mailto:").takeIf { request.url.startsWith("mailto:") } ?: request.url) }
    var words by remember(request) { mutableStateOf("") }; var tried by remember(request) { mutableStateOf(false) }
    val target = RichText.linkTarget(address); val focus = remember { FocusRequester() }
    val confirm = { tried = true; if (target != null) body.applyLink(target, words.takeIf { request.needsText }) }
    ConfirmDialog(title = stringResource(if (request.editing) R.string.composer_link_edit_title else R.string.composer_link_title),
        confirmLabel = stringResource(if (request.editing) R.string.common_actions_save else R.string.composer_link_insert), onConfirm = confirm,
        onDismiss = body::dismissLink, confirmEnabled = address.isNotBlank()) {
        SpacedColumn(10.dp) {
            RkTextField(value = address, onValueChange = { address = it }, label = stringResource(R.string.composer_link_address),
                placeholder = "https://", error = if (tried && target == null) stringResource(R.string.composer_link_invalid) else null,
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = if (request.needsText) ImeAction.Next else ImeAction.Done,
                autoCorrectEnabled = false), keyboardActions = KeyboardActions(onDone = { confirm() }), focusRequester = focus)
            if (request.needsText) {
                RkTextField(value = words, onValueChange = { words = it }, label = stringResource(R.string.composer_link_text),
                    placeholder = stringResource(R.string.composer_link_text_hint),
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions(onDone = { confirm() }))
            }
            if (request.editing) RkLinkButton(stringResource(R.string.composer_link_remove), body::removeLink, style = Rk.type.text12_5,
                color = Rk.colors.danger)
        }
    }
    LaunchedEffect(request) { runCatching { focus.requestFocus() } }
}
object Recipients {
    private val EMAIL = Regex("^[^\\s@<>(),;:\"]+@[^\\s@<>(),;:\"]+\\.[^\\s@<>(),;:\"]+$")
    private val PARTS = Regex("(?:\"[^\"]*\"|<[^>]*>|[^,;])+") // Separators outside quotes and angle brackets: "Last, First" <a@b.c> stays one.
    private val NAMED = Regex("^(.*?)<([^>]+)>$")
    fun isValid(address: String): Boolean = EMAIL.matches(address.trim())
    fun parse(text: String): List<Address> = PARTS.findAll(text).mapNotNull { match ->
        val item = match.value.trim(); val named = NAMED.find(item)
        val address = (named?.groupValues?.get(2) ?: item).trim()
        if (item.isEmpty() || address.isEmpty()) null else Address(named?.groupValues?.get(1)?.trim()?.removeSurrounding("\"")?.trim().orEmpty(), address)
    }.toList()
    fun split(text: String): Pair<List<Address>, String> {
        val cut = lastSeparator(text)
        if (cut >= 0) return parse(text.substring(0, cut)) to text.substring(cut + 1).trimStart()
        if (text.endsWith(' ') && !text.contains('"') && !text.contains('<') && isValid(text.trim())) return parse(text) to ""
        return emptyList<Address>() to text
    }
    private fun lastSeparator(text: String): Int { // The last comma, semicolon or line break outside quotes and angle brackets.
        var quoted = false; var angled = false
        var last = -1
        text.forEachIndexed { i, ch ->
            when {
                ch == '"' && !angled -> quoted = !quoted
                ch == '<' && !quoted -> angled = true
                ch == '>' && !quoted -> angled = false
                (ch == ',' || ch == ';' || ch == '\n') && !quoted && !angled -> last = i
            }
        }
        return last
    }
    fun merge(list: List<Address>, more: List<Address>): List<Address> {
        val seen = list.map { it.address.lowercase() }.toMutableSet()
        return list + more.filter { seen.add(it.address.lowercase()) }
    }
    fun suggest(contacts: List<Address>, query: String, exclude: List<Address>): List<Address> {
        val q = query.trim().lowercase()
        if (q.isEmpty()) return emptyList()
        val taken = exclude.map { it.address.lowercase() }.toSet()
        return contacts.asSequence().filter { it.address.lowercase() !in taken && "${it.name} ${it.address}".lowercase().contains(q) }.take(6).toList()
    }
}
object ComposerFiles {
    private val UNSAFE = Regex("[\\\\/:*?\"<>|\\p{Cc}]") // Path separators, characters Windows and FAT refuse, and control characters.
    fun safeName(name: String): String = name.replace(UNSAFE, "_").trim().trim('.').ifEmpty { "file" }.take(150)
    fun copyIn(context: Context, uri: Uri, composerId: String): OutgoingAttachment? {
        val resolver = context.contentResolver
        var name = "file"; var size = 0L
        resolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) { cursor.getString(0)?.let { name = it }; if (!cursor.isNull(1)) size = cursor.getLong(1) }
        }
        val safe = safeName(name)
        val dir = File(context.filesDir, "attachments/compose/${safeName(composerId)}/${Ids.rand(8)}").apply { mkdirs() }; val file = File(dir, safe)
        resolver.openInputStream(uri)?.use { input -> file.outputStream().use { input.copyTo(it) } } ?: return null
        return OutgoingAttachment(safe, resolver.getType(uri) ?: "application/octet-stream", file.absolutePath, if (size > 0) size else file.length())
    }
}
class DraftStore(private val file: File?, private val io: CoroutineDispatcher = Dispatchers.IO, private val now: () -> Long = System::currentTimeMillis) {
    private val _drafts = MutableStateFlow(file?.let(::restore).orEmpty())
    val drafts: StateFlow<List<ComposerState>> = _drafts.asStateFlow(); private val writes = Mutex()
    private fun restore(file: File): List<ComposerState> = runCatching { JsonFiles.read(file, SERIALIZER, emptyList()) }.getOrDefault(emptyList())
    fun get(id: String): ComposerState? = _drafts.value.firstOrNull { it.id == id }
    fun contains(id: String): Boolean = get(id) != null
    // A save returns once written and shows after, under the lock: the screen is never ahead of the file, a remove can't pass a save.
    private suspend fun commit(next: (List<ComposerState>) -> List<ComposerState>): Boolean = writes.withLock {
        val list = next(_drafts.value)
        if (list == _drafts.value) return@withLock true
        if (file != null) try { withContext(io) { JsonFiles.write(file, SERIALIZER, list) } } catch (e: IOException) {
            AppLog.w(TAG, "could not save the drafts", e); return@withLock false
        }
        _drafts.value = list; true
    }
    suspend fun save(draft: ComposerState): Boolean {
        val kept = draft.copy(dirty = false, savedAt = now())
        return commit { list -> listOf(kept) + list.filterNot { it.id == draft.id } }
    }
    suspend fun remove(id: String): Boolean = commit { list -> list.filterNot { it.id == id } }
    companion object {
        const val FILE_NAME = "drafts.json"
        val InMemory: DraftStore by lazy { DraftStore(null) } // For fakes and previews: nothing is written.
        private const val TAG = "Drafts"; private val SERIALIZER = ListSerializer(ComposerState.serializer())
    }
}
