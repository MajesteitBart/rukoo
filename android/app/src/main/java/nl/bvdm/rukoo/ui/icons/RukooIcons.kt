// Ported in part from Beautiful UI (beautifului.dev), MIT License, Copyright (c) 2026 Shane Levine.
package nl.bvdm.rukoo.ui.icons

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.size
import androidx.compose.material3.LocalContentColor
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.*
import androidx.compose.ui.unit.*
import java.util.concurrent.ConcurrentHashMap
import javax.xml.parsers.DocumentBuilderFactory
import kotlin.math.*
import org.w3c.dom.Element

/** The app's line icons, ported from `src/renderer/icons.js`: a 24 grid, 1.6 round strokes, `currentColor` as the tint. */
object RukooIcons {
    private val set = IconSet("mail", fallback = null)
    fun named(name: String, strokeWidth: Float? = null): ImageVector = set.get(name, strokeWidth)
    val Menu get() = named("menu"); val Search get() = named("search")
    val More get() = named("more"); val Star get() = named("star")
    val StarFilled get() = named("starFilled"); val Clip get() = named("clip")
    val Compose get() = named("compose"); val Up get() = named("up")
    val Down get() = named("down"); val Stack get() = named("stack")
    val Back get() = named("back"); val Close get() = named("close")
    val Reply get() = named("reply"); val ReplyAll get() = named("replyAll")
    val Forward get() = named("forward"); val Trash get() = named("trash")
    val Send get() = named("send"); val Settings get() = named("settings")
    val Inbox get() = named("inbox"); val Unread get() = named("unread")
    val Drafts get() = named("drafts"); val Sent get() = named("sent")
    val Junk get() = named("junk"); val Archive get() = named("archive")
    val Folder get() = named("folder"); val Check get() = named("check")
    val Eye get() = named("eye"); val EyeOff get() = named("eyeOff")
    val Bold get() = named("bold"); val Italic get() = named("italic")
    val Underline get() = named("underline"); val Strike get() = named("strike")
    val Heading get() = named("heading"); val Ol get() = named("ol")
    val Ul get() = named("ul"); val Sync get() = named("sync")
    val Plus get() = named("plus"); val Download get() = named("download")
    val Person get() = named("person"); val MailOpen get() = named("mailOpen")
    val Info get() = named("info"); val ChevronDown get() = named("chevronDown")
    val ChevronRight get() = named("chevronRight"); val ChevronUpDown get() = named("chevronUpDown")
    val MarkUnread get() = named("markUnread"); val Move get() = named("move")
    val PopOut get() = named("popOut"); val Code get() = named("code")
    val Link get() = named("link"); val Vip get() = named("vip")
    val Edit get() = named("edit"); val ClearFormat get() = named("clearFormat")
    val Replied get() = named("replied"); val Export get() = named("export")
    val Ban get() = named("ban"); val Unsubscribe get() = named("unsubscribe")
    val Sparkle get() = named("sparkle"); val Clock get() = named("clock")
    val Bell get() = named("bell"); val BellOff get() = named("bellOff")
    val People get() = named("people")
}
/** The agent panel's icons, from `ICONS` in `src/renderer/agent/bui.js` (Beautiful UI and Lucide paths, MIT), each with its own stroke width. */
object PanelIcons {
    private val set = IconSet("panel", fallback = "wrench")
    fun named(name: String, strokeWidth: Float? = null): ImageVector = set.get(name, strokeWidth)
    val Plus get() = named("plus"); val Stop get() = named("stop")
    val Check get() = named("check"); val X get() = named("x")
    val Chevron get() = named("chevron"); val ChevronRight get() = named("chevron-right")
    val File get() = named("file"); val Image get() = named("image")
    val Globe get() = named("globe"); val Sparkle get() = named("sparkle")
    val Mail get() = named("mail"); val List get() = named("list")
    val ArrowOut get() = named("arrow-out"); val Terminal get() = named("terminal")
    val Copy get() = named("copy"); val Shield get() = named("shield")
    val Wrench get() = named("wrench"); val Person get() = named("person")
    val Calendar get() = named("calendar"); val Info get() = named("info")
    val Bolt get() = named("bolt"); val Skill get() = named("skill")
    val Sliders get() = named("sliders")
}
internal class IconPart(val pathData: String, val fill: Boolean, val stroke: Boolean, val width: Float?)
internal class IconSpec(val strokeWidth: Float, val parts: List<IconPart>) {
    fun build(name: String, strokeWidth: Float = this.strokeWidth): ImageVector = ImageVector.Builder(name, 24.dp, 24.dp, 24f, 24f).apply {
        for (part in parts) addPath(pathData = addPathNodes(part.pathData), fill = if (part.fill) Ink else null, stroke = if (part.stroke) Ink else null,
            strokeLineWidth = part.width ?: strokeWidth, strokeLineCap = StrokeCap.Round, strokeLineJoin = StrokeJoin.Round)
    }.build()
    private companion object { val Ink = SolidColor(Color.Black) }
}
/** A built icon set with a cache per stroke width, so `named("x", 3f)` doesn't rebuild on every frame. */
internal class IconSet(resource: String, private val fallback: String?) {
    private val specs = loadSymbols(resource)
    private val cache = ConcurrentHashMap<String, ImageVector>()
    fun get(name: String, strokeWidth: Float? = null): ImageVector {
        val key = specs[name]?.let { name } ?: fallback ?: error("No icon named $name")
        val spec = specs.getValue(key)
        val width = strokeWidth ?: spec.strokeWidth
        return cache.getOrPut("$key@$width") { spec.build(key, width) }
    }
}
private fun Element.elements() = (0 until childNodes.length).mapNotNull { childNodes.item(it) as? Element }
private fun Element.widthOverride() = getAttribute("stroke-width").toFloatOrNull()
private fun loadSymbols(resource: String): Map<String, IconSpec> {
    val stream = checkNotNull(IconSet::class.java.getResourceAsStream("/rukoo/icons/$resource.svg"))
    val svg = stream.use { DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(it).documentElement }
    val width = checkNotNull(svg.widthOverride())
    return svg.elements().associate { symbol ->
        val parts = symbol.elements().map { shape ->
            fun number(name: String) = shape.getAttribute(name).toFloat()
            val path = when (shape.tagName) {
                "path" -> shape.getAttribute("d")
                "circle" -> circlePath(number("cx"), number("cy"), number("r"))
                "rect" -> rectPath(number("x"), number("y"), number("width"), number("height"), shape.getAttribute("rx").toFloatOrNull() ?: 0f)
                else -> error("Unknown icon element: ${shape.tagName}")
            }
            IconPart(path, shape.getAttribute("fill") == "currentColor", shape.getAttribute("stroke") != "none", shape.widthOverride())
        }
        symbol.getAttribute("id") to IconSpec(symbol.widthOverride() ?: width, parts)
    }
}
private fun f(v: Float): String = if (v == v.toLong().toFloat()) v.toLong().toString() else v.toString()
internal fun circlePath(cx: Float, cy: Float, r: Float): String =
    "M${f(cx - r)} ${f(cy)}a${f(r)} ${f(r)} 0 1 0 ${f(2 * r)} 0a${f(r)} ${f(r)} 0 1 0 ${f(-2 * r)} 0z"
internal fun ellipsePath(cx: Float, cy: Float, rx: Float, ry: Float): String =
    "M${f(cx - rx)} ${f(cy)}a${f(rx)} ${f(ry)} 0 1 0 ${f(2 * rx)} 0a${f(rx)} ${f(ry)} 0 1 0 ${f(-2 * rx)} 0z"
internal fun rectPath(x: Float, y: Float, w: Float, h: Float, rx: Float = 0f): String {
    if (rx <= 0f) return "M${f(x)} ${f(y)}h${f(w)}v${f(h)}h${f(-w)}z"
    val r = minOf(rx, w / 2, h / 2)
    return "M${f(x + r)} ${f(y)}h${f(w - 2 * r)}a${f(r)} ${f(r)} 0 0 1 ${f(r)} ${f(r)}v${f(h - 2 * r)}" +
        "a${f(r)} ${f(r)} 0 0 1 ${f(-r)} ${f(r)}h${f(-(w - 2 * r))}a${f(r)} ${f(r)} 0 0 1 ${f(-r)} ${f(-r)}" +
        "v${f(-(h - 2 * r))}a${f(r)} ${f(r)} 0 0 1 ${f(r)} ${f(-r)}z"
}
/** Full-color provider tiles for account setup, from `providerLogos` in `src/renderer/icons.js` (a 48 grid, drawn at 56 on desktop). */
object ProviderLogos {
    private fun ImageVector.Builder.part(d: String, fill: Long? = null, stroke: Long? = null, width: Float = 1f) {
        addPath(pathData = addPathNodes(d), fill = fill?.let { SolidColor(Color(it)) }, stroke = stroke?.let { SolidColor(Color(it)) },
            strokeLineWidth = width)
    }
    private fun logo(name: String, block: ImageVector.Builder.() -> Unit): ImageVector = ImageVector.Builder(name, 56.dp, 56.dp, 48f, 48f).apply(block).build()
    val Google: ImageVector by lazy {
        logo("google") {
            part("M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.6 5.4 2.7 13.3l7.9 6.1C12.5 13.6 17.8 9.5 24 9.5z", fill = 0xFFEA4335)
            part("M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 2.9-2.2 5.4-4.7 7.1l7.6 5.9c4.4-4.1 6.9-10.1 6.9-17.5z", fill = 0xFF4285F4)
            part("M10.6 28.6A14.5 14.5 0 0 1 9.5 24c0-1.6.3-3.2.8-4.6l-7.9-6.1A23.9 23.9 0 0 0 0 24c0 3.9.9 7.5 2.6 10.7z", fill = 0xFFFBBC05)
            part("M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.6-5.9c-2.1 1.4-4.9 2.3-8.3 2.3-6.2 0-11.5-4.2-13.4-9.9l-8 6.1C6.6 42.6 14.6 48 24 48z", fill = 0xFF34A853)
        }
    }
    val Yahoo: ImageVector by lazy {
        logo("yahoo") { part(rectPath(5f, 10f, 38f, 28f, 3f), fill = 0xFF4B0099); part("m6 13 18 13 18-13", stroke = 0xFFFFFFFF, width = 3.5f) }
    }
    val Outlook: ImageVector by lazy {
        logo("outlook") {
            part(rectPath(20f, 11f, 22f, 26f, 2f), stroke = 0xFF1D72C6, width = 2.4f)
            part("m21 14 10 8 10-8", stroke = 0xFF1D72C6, width = 2.4f)
            part("M4 9.5 25 5v38L4 38.5z", fill = 0xFF1D72C6)
            part(ellipsePath(14.5f, 24f, 5f, 6.5f), stroke = 0xFFFFFFFF, width = 3f)
        }
    }
    val Exchange: ImageVector by lazy {
        logo("exchange") {
            part("M4 9 25 5v38L4 39z", fill = 0xFF1D72C6)
            part("M10 16h9M10 24h8M10 32h9M10 16v16", stroke = 0xFFFFFFFF, width = 3f)
            part(rectPath(26f, 11f, 17f, 26f, 2f), fill = 0xFF2F8AE0)
            part("m29 17 10 14M39 17 29 31M31 15h7M31 33h7", stroke = 0xFFFFFFFF, width = 2f)
        }
    }
    val Office365: ImageVector by lazy { logo("office365") { part("M8 11 30 4l10 4v32l-10 4-22-7 22 3V10l-15 4v18l-7 3z", fill = 0xFFEB3C00) } }
    val Other: ImageVector by lazy {
        logo("other") { part(rectPath(6f, 11f, 36f, 26f, 2f), stroke = 0xFF9A9A9A, width = 3f); part("m7 12 17 13 17-13", stroke = 0xFF9A9A9A, width = 3f) }
    }
    val Demo: ImageVector by lazy {
        logo("demo") {
            part(circlePath(24f, 24f, 20f), fill = 0xFF2FD6C0)
            part("M14 18h20v13H14z", stroke = 0xFF04332D, width = 2.6f)
            part("m15 19 9 7 9-7", stroke = 0xFF04332D, width = 2.6f)
        }
    }
    fun forProvider(id: String?): ImageVector = when (id) {
        "google" -> Google
        "yahoo" -> Yahoo
        "outlook" -> Outlook
        "exchange" -> Exchange
        "office365" -> Office365
        "demo" -> Demo
        else -> Other
    }
}
/** Effort levels on the dial (panel.js `METER`); unknown efforts have no level and show only the centre. */
object EffortLevels {
    private val meter = mapOf("minimal" to 0f, "low" to 0.15f, "medium" to 0.35f, "high" to 0.55f, "xhigh" to 0.75f, "max" to 0.9f, "ultra" to 1f)
    fun levelOf(effort: String?): Float? = effort?.lowercase()?.let { meter[it] }
}
/** The effort dial (bui.js `gauge`): an upper half circle of radius 8.5 around (12, 17) on a 24 grid, a needle from 0 (left) to 1 (right). */
@Composable
fun Gauge(level: Float?, modifier: Modifier = Modifier, size: Dp = 13.dp, color: Color = LocalContentColor.current) {
    Canvas(modifier.size(size)) {
        val unit = this.size.minDimension / 24f
        val stroke = 2f * unit
        val cx = 12f * unit; val cy = 17f * unit
        val r = 8.5f * unit
        drawArc(color = color, startAngle = 180f, sweepAngle = 180f, useCenter = false, topLeft = Offset(cx - r, cy - r), size = Size(2 * r, 2 * r),
            style = Stroke(stroke, cap = StrokeCap.Round))
        if (level == null || level.isNaN()) drawCircle(color, radius = 1.3f * unit, center = Offset(cx, cy)) else {
            val a = PI * (1 - level.coerceIn(0f, 1f))
            val end = Offset(cx + 6.5f * unit * cos(a).toFloat(), cy - 6.5f * unit * sin(a).toFloat())
            drawLine(color, Offset(cx, cy), end, strokeWidth = stroke, cap = StrokeCap.Round)
        }
    }
}
