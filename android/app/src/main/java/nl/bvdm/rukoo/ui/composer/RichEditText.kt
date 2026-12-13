package nl.bvdm.rukoo.ui.composer
import android.text.style.BulletSpan as PlatformBulletSpan
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.*
import android.graphics.drawable.GradientDrawable
import android.graphics.fonts.*
import android.text.*
import android.text.style.*
import android.util.TypedValue
import android.view.*
import android.view.inputmethod.*
import android.widget.EditText
import java.util.EnumMap
import nl.bvdm.rukoo.R
import nl.bvdm.rukoo.mail.compose.*
import nl.bvdm.rukoo.ui.composer.RichEditing.MARKER
@SuppressLint("ViewConstructor", "AppCompatCustomView")
class RichEditText(context: Context) : EditText(context) {
    interface Listener {
        fun onChanged(text: String, html: String?); fun onState(state: FormatState)
        fun onCursor(top: Int, bottom: Int); fun onLink(request: LinkRequest)
        fun onSelection(start: Int, end: Int); fun onFocus(focused: Boolean)
    }
    private var ready = false; var listener: Listener? = null // [ready] is set at the end of init: the platform constructor calls overrides.
    val palette = RichPalette(); private val fonts = RichFonts.of(context)
    private val formatting = RichSpanEditor(palette, fonts, ::invalidate); var locked = false
    private var internal = 0 // Above zero while this class changes the text itself; the watcher leaves those changes alone.
    private inline fun <T> withoutWatcher(edit: () -> T): T { internal++; return try { edit() } finally { internal-- } }
    private inline fun change(edit: () -> Unit) {
        withoutWatcher(edit)
        emit(); publishState()
    }
    private val pending = EnumMap<Mark, Boolean>(Mark::class.java); private var pendingAt = -1
    private var shown: Pair<String, String?>? = null; private var state = FormatState()
    private var changeStart = 0; private var changeRemoved = ""
    private var changeAdded = 0; private var cursorBefore = -1
    private var enterBlock = Block.TEXT; private var enterWasEmpty = false
    private var enterRestEmpty = false; private var joinedBlock = Block.TEXT
    private val watcher = object : TextWatcher {
        override fun beforeTextChanged(s: CharSequence, start: Int, count: Int, after: Int) {
            if (internal > 0) return
            changeStart = start; changeRemoved = s.subSequence(start, start + count).toString()
            changeAdded = after; cursorBefore = if (selectionStart == selectionEnd) selectionStart else -1
            val ps = paragraphStart(s, start); val pe = RichText.paragraphEnd(s, start)
            enterBlock = formatting.blockAt(s, ps); enterWasEmpty = RichEditing.isEmptyParagraph(s.subSequence(ps, pe))
            enterRestEmpty = RichEditing.isEmptyParagraph(s.subSequence(minOf(start + count, pe), pe))
            joinedBlock = if (count == 1 && after == 0 && s[start] == '\n') formatting.blockAt(s, start + 1) else Block.TEXT
        }
        override fun onTextChanged(s: CharSequence, start: Int, before: Int, count: Int) { if (internal <= 0) applyPending(start, before, count) }
        override fun afterTextChanged(s: Editable) {
            if (internal > 0) return
            if (withoutWatcher { afterEdit(s) }) finishComposing(deferred = true)
            emit(); publishState()
            reportCursor()
        }
    }
    // Edits while locked are refused, except this class's own.
    private val lockFilter = InputFilter { _, _, _, dest, dstart, dend -> if (locked && internal == 0) dest.subSequence(dstart, dend) else null }
    private val selectionMenu = object : ActionMode.Callback {
        override fun onCreateActionMode(mode: ActionMode, menu: Menu): Boolean {
            if (locked) return true
            // Before Cut and Copy: what people look for when they select a word in an email.
            addGlyph(menu, ID_BOLD, R.string.composer_format_bold_glyph, R.string.composer_format_bold, StyleSpan(Typeface.BOLD))
            addGlyph(menu, ID_ITALIC, R.string.composer_format_italic_glyph, R.string.composer_format_italic, StyleSpan(Typeface.ITALIC))
            addGlyph(menu, ID_UNDERLINE, R.string.composer_format_underline_glyph, R.string.composer_format_underline, UnderlineSpan())
            menu.add(Menu.NONE, ID_LINK, ORDER, context.getString(R.string.composer_format_link))
            return true
        }
        override fun onPrepareActionMode(mode: ActionMode, menu: Menu): Boolean = false; override fun onDestroyActionMode(mode: ActionMode) {}
        override fun onActionItemClicked(mode: ActionMode, item: MenuItem): Boolean {
            when (item.itemId) {
                ID_BOLD -> toggleMark(Mark.BOLD); ID_ITALIC -> toggleMark(Mark.ITALIC)
                ID_UNDERLINE -> toggleMark(Mark.UNDERLINE); ID_LINK -> { requestLink(); mode.finish() }
                else -> return false
            }
            return true
        }
        private fun addGlyph(menu: Menu, id: Int, glyph: Int, label: Int, style: Any) {
            val title = SpannableString(context.getString(glyph)).apply { setSpan(style, 0, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE) }
            menu.add(Menu.NONE, id, ORDER, title).contentDescription = context.getString(label)
        }
    }
    init {
        background = null; setPadding(0, 0, 0, 0)
        includeFontPadding = false; typeface = fonts.regular
        setTextSize(TypedValue.COMPLEX_UNIT_SP, TEXT_SP)
        lineHeight = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, TEXT_SP * LINE_HEIGHT, resources.displayMetrics).toInt()
        fontFeatureSettings = "cv11"
        inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_MULTI_LINE or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES or
            InputType.TYPE_TEXT_FLAG_AUTO_CORRECT
        imeOptions = EditorInfo.IME_FLAG_NO_EXTRACT_UI or EditorInfo.IME_FLAG_NO_FULLSCREEN
        gravity = Gravity.TOP or Gravity.START; minLines = 5
        isVerticalScrollBarEnabled = false; overScrollMode = OVER_SCROLL_NEVER
        importantForAutofill = IMPORTANT_FOR_AUTOFILL_NO
        palette.indent = (TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, TEXT_SP, resources.displayMetrics) * 1.9f).toInt()
        filters = arrayOf(lockFilter); customSelectionActionModeCallback = selectionMenu
        addTextChangedListener(watcher); ready = true
    }
    private var themeKey: List<Int>? = null
    fun applyTheme(text: Int, hint: Int, accent: Int, link: Int, marker: Int) {
        val key = listOf(text, hint, accent, link, marker)
        if (key == themeKey) return
        themeKey = key; setTextColor(text)
        setHintTextColor(hint); highlightColor = (accent and 0x00FFFFFF) or 0x4D000000
        palette.link = link; palette.marker = marker
        val density = resources.displayMetrics.density
        textCursorDrawable = GradientDrawable().apply {
            setColor(accent)
            setSize((2 * density).toInt(), TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, TEXT_SP * 1.3f, resources.displayMetrics).toInt())
        }
        textSelectHandle?.mutate()?.setTint(accent); textSelectHandleLeft?.mutate()?.setTint(accent)
        textSelectHandleRight?.mutate()?.setTint(accent); invalidate()
    }
    fun load(body: String, html: String?, doc: RichDoc, selectionStart: Int = -1, selectionEnd: Int = selectionStart) {
        withoutWatcher {
            pending.clear(); setText(formatting.render(doc))
            val e = text
            formatting.syncBlocks(e); ensureMarker(e)
            val n = e.length; val a = if (selectionStart < 0) n else selectionStart.coerceIn(0, n)
            val b = if (selectionStart < 0) n else selectionEnd.coerceIn(0, n); setSelection(minOf(a, b), maxOf(a, b))
        }
        shown = body to html; publishState()
    }
    fun shows(body: String, html: String?): Boolean = shown == (body to html); fun document(): RichDoc = text?.let(formatting::document) ?: RichDoc("")
    private fun emit() {
        val doc = document()
        val key = RichText.plain(doc) to (if (doc.isPlain) null else RichText.toHtml(doc))
        if (key == shown) return
        shown = key; listener?.onChanged(key.first, key.second)
    }
    private fun afterEdit(e: Editable): Boolean {
        val start = changeStart; val removed = changeRemoved
        val added = changeAdded; var restructured = false
        val end = (start + added).coerceAtMost(e.length)
        if (added == 0 && removed == "\n" && cursorBefore == start + 1 && RichEditing.backspaceRemovesBlock(joinedBlock)) {
            // Backspace at the start of a list item or heading: the line break comes back and the block goes.
            e.insert(start, "\n"); formatting.syncBlocks(e)
            formatting.setParagraphBlock(e, start + 1, Block.TEXT); setSelection(start + 1)
            restructured = true
        } else if (added == 0 && removed == MARKER.toString() && cursorBefore == start + 1) {
            val ps = paragraphStart(e, start)
            formatting.syncBlocks(e)
            if (ps == start && formatting.blockAt(e, ps) != Block.TEXT) { formatting.setParagraphBlock(e, ps, Block.TEXT); restructured = true }
        } else if (removed.contains('\n')) {
            // Lines were deleted or replaced: one paragraph is left, with the first one's block; the others' shrunk spans go.
            val ps = paragraphStart(e, start)
            for (s in e.getSpans(ps, end, BlockSpan::class.java)) if (e.getSpanStart(s) == e.getSpanEnd(s)) e.removeSpan(s as Any)
            formatting.syncBlocks(e); formatting.setParagraphBlock(e, ps, enterBlock)
        } else if (removed.isEmpty() && added == 1 && end <= e.length && e[start] == '\n') {
            restructured = enter(e, start)
        } else if (added > 0 && selectionStart == selectionEnd && selectionStart == end) { restructured = shortcut(e, end) }
        formatting.syncBlocks(e)
        if (ensureMarker(e)) formatting.syncBlocks(e)
        formatting.stripForeign(e, start, end); formatting.dropEmptyMarks(e)
        return restructured
    }
    private fun enter(e: Editable, at: Int): Boolean = when (val r = RichEditing.enter(enterBlock, enterWasEmpty, enterRestEmpty)) {
        RichEditing.Enter.EndList -> {
            e.delete(at, at + 1); formatting.syncBlocks(e)
            formatting.setParagraphBlock(e, paragraphStart(e, at), Block.TEXT); setSelection(at.coerceAtMost(e.length))
            true
        }
        is RichEditing.Enter.Next -> if (enterBlock == Block.TEXT) false else {
            formatting.syncBlocks(e); formatting.setParagraphBlock(e, paragraphStart(e, at), enterBlock)
            formatting.setParagraphBlock(e, at + 1, r.block)
            true
        }
    }
    private fun shortcut(e: Editable, cursor: Int): Boolean {
        val last = e[cursor - 1]; val ps = paragraphStart(e, cursor)
        val before = e.subSequence(ps, cursor).toString()
        if (last == ' ') {
            formatting.syncBlocks(e)
            if (formatting.blockAt(e, ps) != Block.TEXT) return false
            val hit = RichEditing.blockShortcut(before) ?: return false
            e.delete(ps, ps + hit.length); formatting.syncBlocks(e)
            formatting.setParagraphBlock(e, ps, hit.block)
            return true
        }
        if (last != '*' && last != '_' && last != '~') return false
        val hit = RichEditing.inlineShortcut(before) ?: return false
        // The closing delimiter goes first, so the opening one's offset still holds.
        e.delete(ps + hit.close, ps + hit.close + hit.width); e.delete(ps + hit.open, ps + hit.open + hit.width)
        val b = ps + hit.close - hit.width
        formatting.setMark(e, hit.mark, ps + hit.open, b, true)
        pending[hit.mark] = false; pendingAt = b // What comes next is typed without it, as in chat apps.
        setSelection(b)
        return true
    }
    private fun applyPending(start: Int, before: Int, count: Int) {
        if (pending.isEmpty() || count == 0 || pendingAt < start || pendingAt > start + before) return
        val e = text ?: return
        val end = start + count
        withoutWatcher { for ((mark, on) in pending) formatting.setMark(e, mark, start, end, on) }
        pendingAt = end
    }
    fun toggleMark(mark: Mark) = editMarks(listOf(mark), toggle = true); fun clearFormatting() = editMarks(Mark.entries, toggle = false)
    private fun editMarks(marks: List<Mark>, toggle: Boolean) {
        if (locked) return
        finishComposing()
        val editor = text ?: return
        val (start, end) = selection()
        if (start < 0) return
        if (start == end) {
            for (mark in marks) pending[mark] = toggle && !markActive(editor, mark, start, end)
            pendingAt = start; publishState()
        } else change { for (mark in marks) formatting.setMark(editor, mark, start, end, toggle && !markActive(editor, mark, start, end)) }
    }
    private fun markActive(editor: Spanned, mark: Mark, start: Int, end: Int): Boolean =
        if (start == end) pending[mark] ?: RichEditing.activeAt(formatting.ranges(editor, mark), start)
        else RichEditing.covered(editor, formatting.ranges(editor, mark), start, end)
    private fun ensureMarker(e: Editable): Boolean {
        val n = e.length; val ps = paragraphStart(e, n)
        val block = formatting.blockAt(e, ps); val content = e.subSequence(ps, n)
        if (block != Block.TEXT && content.isEmpty()) {
            val cursor = selectionStart == n && selectionEnd == n; e.insert(n, MARKER.toString())
            if (cursor) setSelection(n + 1)
            return true
        }
        if (block == Block.TEXT && content.isNotEmpty() && content.all { it == MARKER }) { e.delete(ps, n); return true }
        return false
    }
    fun toggleBlock(block: Block) {
        if (locked) return
        finishComposing()
        val e = text ?: return
        val (a, b) = selectableRange()
        change { formatting.toggleBlocks(e, a, b, block); if (ensureMarker(e)) formatting.syncBlocks(e) }
        reportCursor()
    }
    private fun selection(): Pair<Int, Int> = minOf(selectionStart, selectionEnd) to maxOf(selectionStart, selectionEnd)
    private fun selectableRange() = selection().let { (a, b) -> a.coerceAtLeast(0) to b.coerceAtLeast(0) }
    private fun paragraphStart(text: CharSequence, offset: Int): Int = text.lastIndexOf('\n', offset.coerceIn(0, text.length) - 1) + 1
    internal fun backspaceAtBlockStart(): Boolean {
        if (!ready || locked) return false
        val e = text ?: return false; val a = selectionStart
        if (a < 0 || a != selectionEnd) return false
        val ps = paragraphStart(e, a)
        for (i in ps until a) if (e[i] != MARKER) return false
        if (!RichEditing.backspaceRemovesBlock(formatting.blockAt(e, ps))) return false
        change {
            formatting.syncBlocks(e); formatting.setParagraphBlock(e, ps, Block.TEXT)
            if (ensureMarker(e)) formatting.syncBlocks(e)
        }
        return true
    }
    fun requestLink() {
        if (locked) return
        val e = text ?: return
        val (a, b) = selectableRange()
        val request = formatting.linkAt(e, a, b, includeStart = true)?.let { LinkRequest(e.getSpanStart(it), e.getSpanEnd(it), it.url, editing = true) }
            ?: e.subSequence(a, b).toString().trim()
                .let { s -> LinkRequest(a, b, if (RichText.linkTarget(s) != null && s.contains('.') && !s.contains(' ')) s else "", false) }
        listener?.onLink(request)
    }
    fun applyLink(request: LinkRequest, url: String, words: String?) {
        if (locked) return
        finishComposing()
        val e = text ?: return
        val a = request.start.coerceIn(0, e.length); var b = request.end.coerceIn(a, e.length)
        change {
            if (a == b) {
                val shown = words?.trim()?.takeIf { it.isNotEmpty() } ?: url.removePrefix("mailto:")
                e.insert(a, shown); b = a + shown.length
            }
            formatting.removeLinks(e, a, b)
            e.setSpan(LinkSpan(url, palette), a, b, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            setSelection(b); formatting.syncBlocks(e)
            if (ensureMarker(e)) formatting.syncBlocks(e)
        }
    }
    fun removeLink(request: LinkRequest) {
        if (locked) return
        val e = text ?: return
        val a = request.start.coerceIn(0, e.length); change { formatting.removeLinks(e, a, request.end.coerceIn(a, e.length)) }
    }
    private fun publishState() {
        if (!ready) return
        val e = text ?: return
        val (a, b) = selection()
        if (a < 0) return
        val next = FormatState(Mark.entries.filterTo(HashSet()) { markActive(e, it, a, b) }, formatting.selectedBlock(e, a, b),
            formatting.linkAt(e, a, b) != null)
        if (next != state) { state = next; listener?.onState(next) }
    }
    fun reportCursor() {
        if (!ready || !hasFocus()) return
        post {
            val l = layout ?: return@post; val line = l.getLineForOffset(selectionEnd.coerceIn(0, text?.length ?: 0))
            listener?.onCursor(l.getLineTop(line) + totalPaddingTop, l.getLineBottom(line) + totalPaddingTop)
        }
    }
    override fun onSelectionChanged(selStart: Int, selEnd: Int) {
        super.onSelectionChanged(selStart, selEnd)
        if (!ready) return
        if (pending.isNotEmpty() && (selStart != selEnd || selStart != pendingAt)) pending.clear()
        if (internal > 0) return
        publishState(); listener?.onSelection(selStart, selEnd)
        reportCursor()
    }
    override fun onFocusChanged(focused: Boolean, direction: Int, previouslyFocusedRect: android.graphics.Rect?) {
        super.onFocusChanged(focused, direction, previouslyFocusedRect)
        if (!ready) return
        listener?.onFocus(focused)
        if (focused) reportCursor()
    }
    override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection? {
        val base = super.onCreateInputConnection(outAttrs) ?: return null
        return object : InputConnectionWrapper(base, true) {
            override fun deleteSurroundingText(beforeLength: Int, afterLength: Int): Boolean =
                if (beforeLength == 1 && afterLength == 0 && backspaceAtBlockStart()) true else super.deleteSurroundingText(beforeLength, afterLength)
            override fun deleteSurroundingTextInCodePoints(beforeLength: Int, afterLength: Int): Boolean =
                if (beforeLength == 1 && afterLength == 0 && backspaceAtBlockStart()) true
                else super.deleteSurroundingTextInCodePoints(beforeLength, afterLength)
        }
    }
    override fun onKeyDown(keyCode: Int, event: KeyEvent): Boolean =
        (keyCode == KeyEvent.KEYCODE_DEL && backspaceAtBlockStart()) || super.onKeyDown(keyCode, event)
    // Pasted text comes in plain: another app's colors and sizes are not formatting this composer writes.
    override fun onTextContextMenuItem(id: Int): Boolean = super.onTextContextMenuItem(if (id == android.R.id.paste) android.R.id.pasteAsPlainText else id)
    private fun finishComposing(deferred: Boolean = false) {
        val editor = text ?: return
        if (BaseInputConnection.getComposingSpanStart(editor) < 0) return
        val restart = Runnable {
            BaseInputConnection.removeComposingSpans(editor)
            context.getSystemService(InputMethodManager::class.java)?.restartInput(this)
        }
        if (deferred) post(restart) else restart.run()
    }
    fun showKeyboard() { post { context.getSystemService(InputMethodManager::class.java)?.showSoftInput(this, InputMethodManager.SHOW_IMPLICIT) } }
}
private const val TEXT_SP = 14.5f; private const val LINE_HEIGHT = 1.6f
// The selection menu's item order and ids; the platform's own ids are android.R.id values, far from these.
private const val ORDER = 1; private const val ID_BOLD = 0x52_4B_01
private const val ID_ITALIC = 0x52_4B_02; private const val ID_UNDERLINE = 0x52_4B_03
private const val ID_LINK = 0x52_4B_04
data class FormatState(val marks: Set<Mark> = emptySet(), val block: Block = Block.TEXT, val link: Boolean = false)
data class LinkRequest(val start: Int, val end: Int, val url: String, val editing: Boolean) { val needsText: Boolean get() = start == end && !editing }
class RichPalette {
    var link: Int = 0; var marker: Int = 0
    var indent: Int = 0
}
internal sealed interface RichSpan
internal sealed interface MarkSpan : RichSpan { val mark: Mark }
internal sealed interface BlockSpan : RichSpan { val block: Block }
internal class RichFonts private constructor(context: Context) {
    companion object {
        @Volatile private var shared: RichFonts? = null
        fun of(context: Context): RichFonts = shared ?: synchronized(this) { shared ?: RichFonts(context.applicationContext).also { shared = it } }
    }
    private fun make(context: Context, weight: Int): Typeface = runCatching {
        val font = Font.Builder(context.resources, R.font.inter_variable).setFontVariationSettings("'wght' $weight, 'opsz' 14").setWeight(weight).build()
        Typeface.CustomFallbackBuilder(FontFamily.Builder(font).build()).setStyle(FontStyle(weight, FontStyle.FONT_SLANT_UPRIGHT))
            .setSystemFallback("sans-serif").build()
    }.getOrElse { Typeface.create(Typeface.SANS_SERIF, weight, false) }
    val regular: Typeface = make(context, 400); val title: Typeface = make(context, 650)
    val bold: Typeface = make(context, 700)
}
internal abstract class RichMetricSpan : MetricAffectingSpan() {
    final override fun updateDrawState(tp: TextPaint) = apply(tp); final override fun updateMeasureState(tp: TextPaint) = apply(tp)
    protected abstract fun apply(tp: TextPaint)
}
internal class BoldSpan(private val fonts: RichFonts) : RichMetricSpan(), MarkSpan {
    override val mark = Mark.BOLD
    override fun apply(tp: TextPaint) { tp.typeface = fonts.bold }
}
internal class ItalicSpan : RichMetricSpan(), MarkSpan {
    override val mark = Mark.ITALIC
    override fun apply(tp: TextPaint) { tp.textSkewX = -0.22f } // Inter is bundled upright: the browser's synthetic italic.
}
internal class UnderlineMarkSpan : CharacterStyle(), MarkSpan, UpdateAppearance {
    override val mark get() = Mark.UNDERLINE
    override fun updateDrawState(tp: TextPaint) { tp.isUnderlineText = true }
}
internal class StrikeSpan : CharacterStyle(), MarkSpan, UpdateAppearance {
    override val mark get() = Mark.STRIKE
    override fun updateDrawState(tp: TextPaint) { tp.isStrikeThruText = true }
}
internal class LinkSpan(val url: String, private val palette: RichPalette) : CharacterStyle(), RichSpan, UpdateAppearance {
    override fun updateDrawState(tp: TextPaint) { tp.color = palette.link; tp.isUnderlineText = true }
}
internal sealed class ListMarkerSpan(protected val palette: RichPalette) : LeadingMarginSpan, BlockSpan {
    final override fun getLeadingMargin(first: Boolean): Int = palette.indent
    final override fun drawLeadingMargin(c: Canvas, p: Paint, x: Int, dir: Int, top: Int, baseline: Int, bottom: Int, text: CharSequence, start: Int,
        end: Int, first: Boolean, layout: Layout?) {
        if (!first || (text is Spanned && text.getSpanStart(this) != start)) return
        val color = p.color; p.color = palette.marker
        try { drawMarker(c, p, x, dir, baseline) } finally { p.color = color }
    }
    protected abstract fun drawMarker(canvas: Canvas, paint: Paint, x: Int, dir: Int, baseline: Int)
}
internal class BulletBlockSpan(palette: RichPalette) : ListMarkerSpan(palette) {
    override val block = Block.BULLET
    override fun drawMarker(canvas: Canvas, paint: Paint, x: Int, dir: Int, baseline: Int) {
        val style = paint.style; paint.style = Paint.Style.FILL
        canvas.drawCircle(x + dir * palette.indent * 0.45f, baseline - paint.textSize * 0.32f, paint.textSize * 0.14f, paint)
        paint.style = style
    }
}
internal class NumberBlockSpan(palette: RichPalette) : ListMarkerSpan(palette) {
    override val block = Block.NUMBER
    var number = 1
    override fun drawMarker(canvas: Canvas, paint: Paint, x: Int, dir: Int, baseline: Int) {
        val align = paint.textAlign; val direction = if (dir >= 0) 1 else -1
        paint.textAlign = if (direction > 0) Paint.Align.RIGHT else Paint.Align.LEFT
        canvas.drawText("$number.", x + direction * (palette.indent - paint.textSize * 0.45f), baseline.toFloat(), paint)
        paint.textAlign = align
    }
}
internal class HeadingBlockSpan(private val fonts: RichFonts) : RichMetricSpan(), BlockSpan {
    override val block get() = Block.HEADING
    override fun apply(tp: TextPaint) { tp.textSize *= 1.3f; if (tp.typeface !== fonts.bold) tp.typeface = fonts.title }
}
internal class RichSpanEditor(private val palette: RichPalette, private val fonts: RichFonts, private val invalidate: () -> Unit) {
    fun render(doc: RichDoc): SpannableStringBuilder {
        val ssb = SpannableStringBuilder(doc.text); val n = doc.text.length
        for (m in doc.marks) if (m.end > m.start && m.end <= n) ssb.setSpan(markSpan(m.mark), m.start, m.end, Spanned.SPAN_EXCLUSIVE_INCLUSIVE)
        for (l in doc.links) if (l.end > l.start && l.end <= n) ssb.setSpan(LinkSpan(l.url, palette), l.start, l.end, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        val starts = RichText.paragraphStarts(doc.text)
        for (i in starts.indices) {
            val block = doc.block(i)
            if (block != Block.TEXT) ssb.setSpan(blockSpan(block), starts[i], if (i + 1 < starts.size) starts[i + 1] else n, Spanned.SPAN_INCLUSIVE_EXCLUSIVE)
        }
        return ssb
    }
    fun document(e: Spanned): RichDoc {
        val offsets = IntArray(e.length + 1)
        val plain = buildString(e.length) { for (i in e.indices) { if (e[i] != RichEditing.MARKER) append(e[i]); offsets[i + 1] = length } }
        val marks = Mark.entries.flatMap { mark -> ranges(e, mark, offsets::get).map { MarkRange(it.start, it.end, mark) } }
        val links = e.getSpans(0, e.length, LinkSpan::class.java).map { LinkRange(offsets[e.getSpanStart(it)], offsets[e.getSpanEnd(it)], it.url) }
            .filter { it.end > it.start }.sortedBy { it.start }
        return RichDoc(plain, marks.sortedWith(compareBy({ it.start }, { it.mark })), links, blocks(e))
    }
    fun linkAt(e: Spanned, start: Int, end: Int, includeStart: Boolean = false): LinkSpan? = e.getSpans(start, end, LinkSpan::class.java).firstOrNull {
        val a = e.getSpanStart(it); val b = e.getSpanEnd(it)
        if (start != end) a < end && b > start else (a < start && start <= b) || (includeStart && a == start && b > a)
    }
    fun markSpan(mark: Mark): MarkSpan =
        when (mark) { Mark.BOLD -> BoldSpan(fonts); Mark.ITALIC -> ItalicSpan(); Mark.UNDERLINE -> UnderlineMarkSpan(); Mark.STRIKE -> StrikeSpan() }
    fun ranges(e: Spanned, mark: Mark, offset: (Int) -> Int = { it }): List<RichEditing.Range> = RichEditing.merge(e.getSpans(0, e.length, MarkSpan::class.java)
        .filter { it.mark == mark }.map { RichEditing.Range(offset(e.getSpanStart(it)), offset(e.getSpanEnd(it))) })
    fun setMark(e: Editable, mark: Mark, start: Int, end: Int, on: Boolean) {
        if (start >= end) return
        val near = e.getSpans(start, end, MarkSpan::class.java).filter { it.mark == mark }
        val ranges = near.map { RichEditing.Range(e.getSpanStart(it), e.getSpanEnd(it)) }
        near.forEach { e.removeSpan(it as Any) }
        for (r in if (on) RichEditing.add(ranges, start, end) else RichEditing.remove(ranges, start, end)) {
            e.setSpan(markSpan(mark), r.start, r.end, Spanned.SPAN_EXCLUSIVE_INCLUSIVE)
        }
    }
    fun dropEmptyMarks(e: Editable) {
        for (s in e.getSpans(0, e.length, MarkSpan::class.java)) if (e.getSpanStart(s) >= e.getSpanEnd(s)) e.removeSpan(s as Any)
    }
    fun blockSpan(block: Block): BlockSpan = when (block) {
        Block.BULLET -> BulletBlockSpan(palette); Block.NUMBER -> NumberBlockSpan(palette)
        Block.HEADING -> HeadingBlockSpan(fonts); Block.TEXT -> error("A text paragraph has no span")
    }
    fun blocks(e: Spanned): List<Block> = paragraphBlocks(e, e.getSpans(0, e.length, BlockSpan::class.java))
    private fun paragraphBlocks(e: Spanned, spans: Array<BlockSpan>): List<Block> =
        RichEditing.paragraphBlocks(e, spans.map { RichEditing.BlockRange(e.getSpanStart(it), e.getSpanEnd(it), it.block) })
    fun blockAt(s: CharSequence, paragraphStart: Int): Block {
        if (s !is Spanned) return Block.TEXT
        val p = paragraphStart.coerceIn(0, s.length); var best: BlockSpan? = null
        var bestScore = -1
        for (span in s.getSpans(p, p, BlockSpan::class.java)) {
            val st = s.getSpanStart(span); val en = s.getSpanEnd(span)
            if (if (en > st) st <= p && p < en else st == p) {
                val score = if (en > st) 2 else 1
                if (score > bestScore) { best = span; bestScore = score }
            }
        }
        return best?.block ?: Block.TEXT
    }
    fun syncBlocks(e: Editable) {
        val n = e.length; val spans = e.getSpans(0, n, BlockSpan::class.java)
        val blocks = paragraphBlocks(e, spans); val starts = RichEditing.paragraphStarts(e)
        val numbers = RichEditing.numbers(blocks); val kept = BooleanArray(starts.size)
        var renumbered = false
        fun endOf(i: Int) = if (i + 1 < starts.size) starts[i + 1] else n
        for (s in spans) {
            val i = starts.binarySearch(e.getSpanStart(s))
            if (i >= 0 && !kept[i] && blocks[i] == s.block && e.getSpanEnd(s) == endOf(i)) {
                kept[i] = true
                if (s is NumberBlockSpan && s.number != numbers[i]) { s.number = numbers[i]; renumbered = true }
            } else e.removeSpan(s as Any)
        }
        for (i in starts.indices) {
            if (kept[i] || blocks[i] == Block.TEXT) continue
            val span = blockSpan(blocks[i])
            if (span is NumberBlockSpan) span.number = numbers[i]
            e.setSpan(span, starts[i], endOf(i), Spanned.SPAN_INCLUSIVE_EXCLUSIVE)
        }
        if (renumbered) invalidate()
    }
    private fun IntArray.paragraph(offset: Int) = binarySearch(offset).let { if (it >= 0) it else -it - 2 }
    fun selectedBlock(e: Spanned, a: Int, b: Int): Block {
        val starts = RichEditing.paragraphStarts(e); val blocks = blocks(e)
        val first = starts.paragraph(a); val last = starts.paragraph(b)
        return blocks.getOrElse(first) { Block.TEXT }.takeIf { first == last || RichEditing.allBlocks(blocks, first, last, it) } ?: Block.TEXT
    }
    fun toggleBlocks(e: Editable, a: Int, b: Int, block: Block) {
        syncBlocks(e); val starts = RichEditing.paragraphStarts(e)
        val first = starts.paragraph(a); val last = starts.paragraph(b)
        val target = if (RichEditing.allBlocks(blocks(e), first, last, block)) Block.TEXT else block
        for (i in first..last) replaceBlock(e, starts[i], target)
        syncBlocks(e)
    }
    fun setParagraphBlock(e: Editable, paragraphStart: Int, block: Block) { replaceBlock(e, paragraphStart, block); syncBlocks(e) }
    private fun replaceBlock(e: Editable, paragraphStart: Int, block: Block) {
        val p = paragraphStart.coerceIn(0, e.length)
        for (s in e.getSpans(p, p, BlockSpan::class.java)) {
            val st = e.getSpanStart(s)
            if (st == p || (st < p && e.getSpanEnd(s) > p)) e.removeSpan(s as Any)
        }
        if (block == Block.TEXT) return
        e.setSpan(blockSpan(block), p, RichText.paragraphEnd(e, p).let { if (it < e.length) it + 1 else it }, Spanned.SPAN_INCLUSIVE_EXCLUSIVE)
    }
    fun removeLinks(e: Editable, a: Int, b: Int) {
        for (link in e.getSpans(a, b, LinkSpan::class.java)) {
            val st = e.getSpanStart(link); val en = e.getSpanEnd(link)
            if (en <= a || st >= b) continue
            e.removeSpan(link)
            if (st < a) e.setSpan(LinkSpan(link.url, palette), st, a, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            if (en > b) e.setSpan(LinkSpan(link.url, palette), b, en, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
    }
    // Formatting another app put on inserted text (a paste, a keyboard's clipboard); the keyboard's own composing spans stay.
    fun stripForeign(e: Editable, start: Int, end: Int) {
        if (end <= start) return
        for (span in e.getSpans(start, end, Any::class.java)) {
            if (span is RichSpan || e.getSpanFlags(span) and Spanned.SPAN_COMPOSING != 0) continue
            val foreign = span is StyleSpan || span is UnderlineSpan || span is StrikethroughSpan || span is URLSpan || span is ForegroundColorSpan ||
                span is BackgroundColorSpan || span is AbsoluteSizeSpan || span is RelativeSizeSpan || span is TypefaceSpan || span is SubscriptSpan ||
                span is SuperscriptSpan || span is TextAppearanceSpan || span is PlatformBulletSpan || span is QuoteSpan || span is AlignmentSpan ||
                span is LeadingMarginSpan
            if (foreign) e.removeSpan(span)
        }
    }
}
object RichEditing {
    /** The zero-width space that keeps an empty last list item visible (Android draws no bullet on an empty last line). */
    const val MARKER = '​'
    data class BlockShortcut(val block: Block, val length: Int)
    fun blockShortcut(before: String): BlockShortcut? {
        val text = before.replace(MARKER.toString(), ""); val lead = before.length - text.length
        return when (text) {
            "- ", "* " -> BlockShortcut(Block.BULLET, lead + 2); "1. " -> BlockShortcut(Block.NUMBER, lead + 3)
            "# " -> BlockShortcut(Block.HEADING, lead + 2); "## " -> BlockShortcut(Block.HEADING, lead + 3)
            "### " -> BlockShortcut(Block.HEADING, lead + 4); else -> null
        }
    }
    data class InlineShortcut(val mark: Mark, val open: Int, val close: Int, val width: Int) {
        val innerStart get() = open + width; val innerEnd get() = close
    }
    // The opening delimiter may not follow a letter or the same delimiter, so 2*3*4, snake_case and a closing ** stay as typed.
    private val BOLD = Regex("(?<![*])\\*\\*([^*\\s](?:[^*\\n]*?[^*\\s])?)\\*\\*$")
    private val ITALIC_STAR = Regex("(?<![*\\p{L}\\p{N}])\\*([^*\\s](?:[^*\\n]*?[^*\\s])?)\\*$")
    private val ITALIC_UNDERSCORE = Regex("(?<![_\\p{L}\\p{N}])_([^_\\s](?:[^_\\n]*?[^_\\s])?)_$")
    private val STRIKE = Regex("(?<![~])~~([^~\\s](?:[^~\\n]*?[^~\\s])?)~~$")
    fun inlineShortcut(before: String): InlineShortcut? {
        val patterns = when (before.lastOrNull()) {
            '*' -> listOf(BOLD to Mark.BOLD, ITALIC_STAR to Mark.ITALIC)
            '_' -> listOf(ITALIC_UNDERSCORE to Mark.ITALIC)
            '~' -> listOf(STRIKE to Mark.STRIKE)
            else -> return null
        }
        for ((re, mark) in patterns) {
            val m = re.find(before) ?: continue; val width = if (mark == Mark.BOLD || mark == Mark.STRIKE) 2 else 1
            val inner = m.groups[1]!!.range
            return InlineShortcut(mark, inner.first - width, inner.last + 1, width)
        }
        return null
    }
    sealed interface Enter { data object EndList : Enter; data class Next(val block: Block) : Enter }
    fun enter(block: Block, wasEmpty: Boolean, restEmpty: Boolean): Enter = when (block) {
        Block.BULLET, Block.NUMBER -> if (wasEmpty) Enter.EndList else Enter.Next(block)
        Block.HEADING -> Enter.Next(if (restEmpty) Block.TEXT else Block.HEADING)
        Block.TEXT -> Enter.Next(Block.TEXT)
    }
    fun backspaceRemovesBlock(block: Block): Boolean = block != Block.TEXT
    fun isEmptyParagraph(paragraph: CharSequence): Boolean = paragraph.all { it == MARKER }
    data class Range(val start: Int, val end: Int)
    fun covered(text: CharSequence, ranges: List<Range>, start: Int, end: Int): Boolean {
        var any = false
        for (i in start until end) {
            val ch = text[i]
            if (ch == '\n' || ch == MARKER) continue
            any = true
            if (ranges.none { it.start <= i && i < it.end }) return false
        }
        return any
    }
    fun add(ranges: List<Range>, start: Int, end: Int): List<Range> = merge(ranges + Range(start, end))
    fun remove(ranges: List<Range>, start: Int, end: Int): List<Range> = merge(ranges.flatMap { r ->
        if (r.end <= start || r.start >= end) listOf(r)
        else listOfNotNull(Range(r.start, start).takeIf { r.start < start }, Range(end, r.end).takeIf { r.end > end })
    })
    fun merge(ranges: List<Range>): List<Range> {
        val out = ArrayList<Range>()
        for (r in ranges.filter { it.end > it.start }.sortedBy { it.start }) {
            val last = out.lastOrNull()
            if (last != null && r.start <= last.end) out[out.size - 1] = Range(last.start, maxOf(last.end, r.end)) else out += r
        }
        return out
    }
    fun activeAt(ranges: List<Range>, cursor: Int): Boolean = ranges.any { it.start < cursor && cursor <= it.end }
    data class BlockRange(val start: Int, val end: Int, val block: Block)
    fun paragraphBlocks(text: CharSequence, ranges: List<BlockRange>): List<Block> {
        val starts = paragraphStarts(text); val blocks = Array(starts.size) { Block.TEXT }
        val rank = LongArray(starts.size) { -1L }
        for (r in ranges) {
            if (r.block == Block.TEXT) continue
            var i = starts.binarySearch(r.start).let { if (it >= 0) it else -it - 1 } // The first paragraph starting at or after r.start.
            while (i < starts.size) {
                val s = starts[i]
                if (!(if (r.end > r.start) s >= r.start && s < r.end else s == r.start)) break
                // A span with text beats one that shrank to nothing; between those, the later start wins.
                val score = (if (r.end > r.start) 1L shl 32 else 0L) + r.start
                if (score > rank[i]) { rank[i] = score; blocks[i] = r.block }
                i++
            }
        }
        return blocks.toList()
    }
    fun paragraphStarts(text: CharSequence): IntArray {
        val out = IntArray(text.count { it == '\n' } + 1); var k = 1
        for (i in text.indices) if (text[i] == '\n') out[k++] = i + 1
        return out
    }
    fun numbers(blocks: List<Block>): IntArray {
        var n = 0
        return IntArray(blocks.size) { i -> (if (blocks[i] == Block.NUMBER) n + 1 else 0).also { n = it } }
    }
    fun allBlocks(blocks: List<Block>, first: Int, last: Int, block: Block): Boolean = (first..last).all { blocks.getOrNull(it) == block }
}
