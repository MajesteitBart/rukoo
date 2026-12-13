// Ported in part from Beautiful UI (beautifului.dev), MIT License, Copyright (c) 2026 Shane Levine.
package nl.bvdm.rukoo.ui.theme

import androidx.compose.animation.core.tween as coreTween
import android.app.Activity
import android.content.*
import android.database.ContentObserver
import android.os.Handler
import android.os.Looper
import android.provider.Settings
import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.interaction.*
import androidx.compose.foundation.shape.*
import androidx.compose.foundation.text.selection.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.*
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.*
import androidx.compose.ui.graphics.shadow.Shadow
import androidx.compose.ui.node.*
import androidx.compose.ui.platform.*
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.*
import androidx.compose.ui.text.style.LineHeightStyle
import androidx.compose.ui.unit.*
import androidx.core.view.WindowCompat
import kotlinx.coroutines.launch
import nl.bvdm.rukoo.R
import nl.bvdm.rukoo.settings.ThemeMode

/** The desktop's `hue(text)` (ui.js:127-131, bui.js hueOf): one hue per address, so a sender has the same color everywhere. */
fun rukooHue(text: String?): Int = (text ?: "").lowercase().codePoints().toArray().fold(7) { h, cp -> (h * 31 + Character.toChars(cp)[0].code) % 360 }
private val NoiseInName = Regex("""\(.*?\)|["'<>\[\]]""")
private val WordSplit = Regex("""[\s._-]+""")
/** Avatar initials (ui.js `initials`): without a name the address's local part, then the first letters of the first and last word. */
fun rukooInitials(name: String?, address: String? = null): String {
    val raw = (name?.takeIf { it.isNotBlank() } ?: address?.takeIf { it.isNotBlank() } ?: "?").replace(NoiseInName, " ").trim()
    return firstAndLast(splitName(raw, name.isNullOrBlank() && raw.contains('@')).ifEmpty { listOf("?") })
}
/** Monogram text (bui.js `monogram`): one or two characters as is, uppercased; else initials, a bare address by its local part. */
fun rukooMonogramText(label: String?): String {
    val text = label ?: ""
    if (text.codePointCount(0, text.length) in 1..2) return text.uppercase()
    val raw = text.ifEmpty { "?" }.replace(NoiseInName, " ").trim()
    val words = splitName(raw, raw.contains('@') && !raw.contains(' '))
    return if (words.isEmpty()) "?" else firstAndLast(words)
}
private fun splitName(raw: String, address: Boolean) = if (address) listOf(raw.substringBefore('@')) else raw.split(WordSplit).filter { it.isNotEmpty() }
private fun firstAndLast(words: List<String>): String {
    val first = words.first().codePoints().toArray()
    val last = if (words.size > 1) words.last().codePoints().toArray() else IntArray(0)
    fun str(cp: Int?) = cp?.let { String(Character.toChars(it)) }
    return ((str(first.getOrNull(0)) ?: "?") + (str(last.getOrNull(0) ?: first.getOrNull(1)) ?: "")).uppercase()
}
object RukooWeights {
    val Normal = FontWeight(400); val Medium = FontWeight(500)
    val Semibold = FontWeight(600); val Title = FontWeight(650)
    val Bold = FontWeight(700)
    internal val all = listOf(400, 500, 600, 650, 700)
}
@OptIn(ExperimentalTextApi::class)
private fun inter(opticalSize: Float) = FontFamily(RukooWeights.all.map { w ->
    Font(R.font.inter_variable, weight = FontWeight(w),
        variationSettings = FontVariation.Settings(FontVariation.weight(w), FontVariation.Setting("opsz", opticalSize)))
})
// The fonts and line style come before anything that builds a RukooType, since the file's initializer runs top to bottom.
val Inter: FontFamily = inter(14f)
val InterDisplay: FontFamily = inter(20f)
val RukooMono: FontFamily = FontFamily(Font(R.font.jetbrains_mono_regular, FontWeight(400)), Font(R.font.jetbrains_mono_medium, FontWeight(500)))
internal const val FeaturesApp = "cv11"
// Text sits centred in its line box, like CSS, so rows don't shift when a style's line height changes.
private val CenteredLines = LineHeightStyle(LineHeightStyle.Alignment.Center, LineHeightStyle.Trim.None)
/** A desktop size in px becomes sp one step up: 11 to 14.5 gain 1sp (13px body → 14sp); titles gain less (16→17, 18→20, 20→21, 26→27). */
private fun style(sp: Float, family: FontFamily = Inter, tracking: Float = 0f) = TextStyle(fontFamily = family, fontWeight = RukooWeights.Normal,
    fontSize = sp.sp, lineHeight = 1.4.em, letterSpacing = tracking.em, fontFeatureSettings = FeaturesApp, lineHeightStyle = CenteredLines)
/** The type scale, named by the desktop px so CSS ports one to one: "12.5px/500 text-3" is `Rk.type.text12_5.medium` in `Rk.colors.text3`. */
@Immutable
class RukooType internal constructor() {
    val text11 = style(12f); val text11_5 = style(12.5f)
    val text12 = style(13f); val text12_5 = style(13.5f)
    val text13 = style(14f); val text13_5 = style(14.5f)
    val text14 = style(15f); val text14_5 = style(15.5f)
    val text16 = style(17f); val text18 = style(20f, InterDisplay, -0.015f)
    val text20 = style(21f, InterDisplay, -0.018f); val text26 = style(27f, InterDisplay, -0.02f)
    val body = text13; val pageTitle = text18.title
    val readerSubject = text20.title.lineHeight(1.3f); val setupTitle = text26.title
    val dialogTitle = text16.title; val meta = text11_5.tabular
    val emailBody = text14_5.lineHeight(1.6f)
    val panelBody = text13.panel; val panelProse = text13.panel.lineHeight(1.625f)
    val mono = text11_5.copy(fontFamily = RukooMono, lineHeight = 1.55.em, fontFeatureSettings = null, letterSpacing = 0.em)
    companion object { val Default = RukooType() }
}
val TextStyle.medium: TextStyle get() = copy(fontWeight = RukooWeights.Medium)
val TextStyle.semibold: TextStyle get() = copy(fontWeight = RukooWeights.Semibold)
val TextStyle.title: TextStyle get() = copy(fontWeight = RukooWeights.Title)
val TextStyle.bold: TextStyle get() = copy(fontWeight = RukooWeights.Bold)
fun TextStyle.weight(weight: Int): TextStyle = copy(fontWeight = FontWeight(weight))
fun TextStyle.lineHeight(ratio: Float): TextStyle = copy(lineHeight = ratio.em)
val TextStyle.tabular: TextStyle get() = copy(fontFeatureSettings = withFeature(fontFeatureSettings, "tnum"))
val TextStyle.panel: TextStyle
    get() = copy(lineHeight = 1.5.em, letterSpacing = (-0.01).em, fontFeatureSettings = withFeature(fontFeatureSettings ?: FeaturesApp, "ss01"))
internal fun withFeature(current: String?, feature: String): String {
    val parts = current?.split(',')?.map { it.trim() }?.filter { it.isNotEmpty() }.orEmpty()
    return (if (feature in parts) parts else parts + feature).joinToString(", ")
}
/** Desktop color tokens (styles.css :root, :root.light; agent.css .bui) by name. A selected row is grey ([sel]); the primary button is ink. */
@Immutable
data class RukooColors(val isDark: Boolean, val bg: Color, val panel: Color, val panel2: Color, val raised: Color, val border: Color,
    val borderStrong: Color, val lineSoft: Color, val hover: Color, val active: Color, val sel: Color, val chip: Color, val text: Color,
    val text2: Color, val text3: Color,
    /** Team chat's caption grey (styles.css --ch-text-3): times and counts in chat pass 4.5:1; mail keeps [text3]. */
    val chatText3: Color, val accent: Color, val accentSoft: Color, val link: Color, val primary: Color, val onPrimary: Color, val danger: Color,
    val star: Color, val ok: Color, val warn: Color, val focus: Color, val green: Color, val greenTint: Color, val orange: Color,
    val orangeTint: Color, val red: Color, val redTint: Color, val skill: Color,
) {
    // Beautiful UI names (agent.css:10-23).
    val page get() = panel; val canvas get() = panel
    val surface get() = raised; val inset get() = panel2
    val hover2 get() = active; val ink get() = text
    val ink2 get() = text2; val ink3 get() = text3
    val line get() = border; val lineStrong get() = borderStrong
    val field get() = chip; val accentInk get() = link
    val accentTint get() = accentSoft
    // Literal colors outside the token blocks. The toast is dark in both themes on purpose (components.md).
    val toastBackground get() = Color(0xFF22252D); val toastText get() = Color(0xFFF2F4F8)
    val toastAction get() = Color(0xFF9CC0FF); val toastActionPressed get() = Color(0x14FFFFFF)
    val swipeRead get() = Color(0xFF2F6FE0); val swipeDelete get() = Color(0xFFD9474B)
    val swipeArchive get() = Color(0xFF1F9D5C); val swipeStar get() = Color(0xFFD99A00)
    val swipeMove get() = Color(0xFF7A5AF5); val swipeCategory get() = Color(0xFF0E9AA7)
    val scrim get() = Color(0x730A0C12); val knob get() = Color.White
    val onAccent get() = Color.White
    /** White on light's red, the dark ink on dark's lighter red, so a filled [danger] button keeps 4.5:1 in both (styles.css .dialog .buttons). */
    val onDanger get() = onPrimary
    val onCountPill get() = panel
    fun forChat(): RukooColors = copy(text3 = chatText3)
    val logoBackground get() = Color.White; val logoRing get() = Color(0x14000000)
    val redRing get() = red.copy(alpha = 0.28f)
    // Generated colors (spec 6 §2.4). Never hand-pick a color for a person or folder.
    private fun hsl(hue: Int, s: Float, l: Float) = Color.hsl(hue.toFloat(), s, l)
    fun avatarBackground(hue: Int): Color = if (isDark) hsl(hue, 0.38f, 0.27f) else hsl(hue, 0.60f, 0.93f)
    fun avatarText(hue: Int): Color = if (isDark) hsl(hue, 0.70f, 0.84f) else hsl(hue, 0.45f, 0.32f)
    fun folderDot(hue: Int): Color = hsl(hue, 0.62f, 0.55f)
    fun sourceBadgeBackground(hue: Int): Color = if (isDark) hsl(hue, 0.38f, 0.30f) else hsl(hue, 0.55f, 0.90f)
    fun sourceBadgeText(hue: Int): Color = if (isDark) hsl(hue, 0.70f, 0.86f) else hsl(hue, 0.45f, 0.32f)
    /** Account avatar in the switcher: color-mix(acc 24%, panel) on color-mix(acc 80%, text). */
    fun accountBackground(account: Color): Color = lerp(panel, account, 0.24f)
    fun accountText(account: Color): Color = lerp(text, account, 0.80f)
    companion object {
        val Dark = RukooColors(isDark = true, bg = Color(0xFF141519), panel = Color(0xFF1B1C21), panel2 = Color(0xFF212228), raised = Color(0xFF25262D),
            border = Color(0xFF2A2C33), borderStrong = Color(0xFF3A3D47), lineSoft = Color(0x992A2C33), hover = Color(0xFF23252C), active = Color(0xFF2C2F38),
            sel = Color(0xFF2C2F38), chip = Color(0xFF2A2C34), text = Color(0xFFECEDF1), text2 = Color(0xFFA7ADBA), text3 = Color(0xFF7A808E),
            chatText3 = Color(0xFF8A909E), accent = Color(0xFF7AA5F5), accentSoft = Color(0x267AA5F5), link = Color(0xFF8AB0FF), primary = Color(0xFFE9ECF5),
            onPrimary = Color(0xFF15171C), danger = Color(0xFFFF6B6B), star = Color(0xFFFFC23D), ok = Color(0xFF4CCF8B), warn = Color(0xFFF5B84C),
            focus = Color(0xFF7AA5F5), green = Color(0xFF3CBB72), greenTint = Color(0x243CBB72), orange = Color(0xFFF68F3C), orangeTint = Color(0x24F68F3C),
            red = Color(0xFFEE5C61), redTint = Color(0x24EE5C61), skill = Color(0xFFB261BE))
        val Light = RukooColors(isDark = false, bg = Color(0xFFF3F4F6), panel = Color(0xFFFFFFFF), panel2 = Color(0xFFF8F9FB), raised = Color(0xFFFFFFFF),
            border = Color(0xFFE6E8EC), borderStrong = Color(0xFFD2D6DE), lineSoft = Color(0x99E6E8EC), hover = Color(0xFFF2F3F6), active = Color(0xFFEBEDF1),
            sel = Color(0xFFEBEDF1), chip = Color(0xFFEFF1F4), text = Color(0xFF16181D), text2 = Color(0xFF565C69), text3 = Color(0xFF868B98),
            chatText3 = Color(0xFF666B7A), accent = Color(0xFF2F66D6), accentSoft = Color(0x1A2F66D6), link = Color(0xFF2F63C8), primary = Color(0xFF1C2340),
            onPrimary = Color(0xFFFFFFFF), danger = Color(0xFFD23B3B), star = Color(0xFFE8A200), ok = Color(0xFF1F9D5C), warn = Color(0xFFC27C00),
            focus = Color(0xFF2F66D6), green = Color(0xFF199A4D), greenTint = Color(0xFFE8F5ED), orange = Color(0xFFEF720D), orangeTint = Color(0xFFFDF1E5),
            red = Color(0xFFE3474C), redTint = Color(0xFFFCECEC), skill = Color(0xFFB261BE))
    }
}
/** Account colors in the order new accounts get them (engine.js:18), with the key of their name in Settings (settings.colors.*). */
object AccountColors {
    val all: List<Pair<String, Color>> = listOf("turquoise" to Color(0xFF2FD6C0), "blue" to Color(0xFF4A7DFF), "orange" to Color(0xFFFF8A3D),
        "purple" to Color(0xFFC56CF0), "yellow" to Color(0xFFF5C542), "red" to Color(0xFFFF5D73), "lightBlue" to Color(0xFF5EC2FF))
    fun parse(hex: String?): Color {
        val digits = hex?.removePrefix("#")?.takeIf { it.length == 6 } ?: return all[0].second
        return digits.toLongOrNull(16)?.let { Color(0xFF000000 or it) } ?: all[0].second
    }
}
object FileTileColors {
    val default = Color(0xFF6B7385); val pdf = Color(0xFFD9474B)
    val doc = Color(0xFF2F6FE0); val sheet = Color(0xFF1F9D5C)
    val slides = Color(0xFFE07B2F); val image = Color(0xFF8A5CD6)
    val archive = Color(0xFF8D7A52); val calendar = Color(0xFF2A8FA8)
    val mail = Color(0xFF2A8FA8)
}
@Immutable
class RkShadow(val ring: Color?, val layers: List<Shadow>)
private fun layer(y: Float, blur: Float, color: Color) = Shadow(radius = blur.dp, color = color, spread = 0.dp, offset = DpOffset(0.dp, y.dp))
private fun black(alpha: Float) = Color.Black.copy(alpha = alpha)
private fun navy(alpha: Float) = Color(0xFF141828).copy(alpha = alpha)
private fun white(alpha: Float) = Color.White.copy(alpha = alpha)
/** The desktop's elevation tokens. Never use `Modifier.shadow(elevation)`: Android's tonal shadow is invisible in dark mode, hence the white rings. */
@Immutable
class RukooElevation private constructor(val hairline: RkShadow, val btn: RkShadow, val card: RkShadow, val raised: RkShadow, val overlay: RkShadow,
    val shadow: RkShadow, val shadowSm: RkShadow) {
    val filledHighlight: Color get() = white(0.14f)
    companion object {
        val Dark = RukooElevation(hairline = RkShadow(RukooColors.Dark.border, emptyList()), btn = RkShadow(white(0.10f), listOf(layer(1f, 2f, black(0.30f)))),
            card = RkShadow(white(0.11f), listOf(layer(2f, 6f, black(0.20f)), layer(1f, 2f, black(0.20f)))),
            raised = RkShadow(white(0.13f), listOf(layer(2f, 10f, black(0.22f)))), overlay = RkShadow(white(0.15f), listOf(layer(8f, 28f, black(0.34f)))),
            shadow = RkShadow(null, listOf(layer(12f, 32f, black(0.45f)), layer(2f, 6f, black(0.30f)))),
            shadowSm = RkShadow(white(0.04f), listOf(layer(1f, 2f, black(0.35f)))))
        val Light = with(RukooColors.Light) {
            RukooElevation(hairline = RkShadow(border, emptyList()), btn = RkShadow(borderStrong, listOf(layer(0f, 4f, Color(0x0A000000)))),
                card = RkShadow(border, listOf(layer(18f, 47f, Color(0x08000000)), layer(4f, 10.5f, Color(0x05000000)), layer(1.2f, 3.1f, Color(0x03000000)))),
                raised = RkShadow(border,
                    listOf(layer(17.54f, 23.39f, Color(0x0A000000)), layer(5.25f, 7f, Color(0x05000000)), layer(1.16f, 1.5f, Color(0x03000000)))),
                overlay = RkShadow(border, listOf(layer(25f, 50f, Color(0x0D000000)), layer(6f, 12f, Color(0x08000000)), layer(1.5f, 3f, Color(0x05000000)))),
                shadow = RkShadow(null, listOf(layer(12f, 32f, navy(0.14f)), layer(2f, 6f, navy(0.06f)))),
                shadowSm = RkShadow(navy(0.06f), listOf(layer(1f, 2f, navy(0.07f)))))
        }
    }
}
fun Modifier.rkShadow(shadow: RkShadow, shape: Shape): Modifier = shadow.layers.fold(this) { m, layer -> m.dropShadow(shape, layer) }
fun Modifier.rkSurface(shadow: RkShadow?, shape: Shape, color: Color, clip: Boolean = true): Modifier {
    var m = (if (shadow != null) rkShadow(shadow, shape) else this).background(color, shape)
    if (shadow?.ring != null) m = m.border(1.dp, shadow.ring, shape)
    return if (clip) m.clip(shape) else m
}
class RukooIndication(private val pressed: Color, private val hovered: Color, private val focus: Color, private val shape: Shape = RectangleShape) :
    IndicationNodeFactory {
    override fun create(interactionSource: InteractionSource): DelegatableNode = RukooIndicationNode(interactionSource, pressed, hovered, focus, shape)
    override fun equals(other: Any?): Boolean =
        other is RukooIndication && other.pressed == pressed && other.hovered == hovered && other.focus == focus && other.shape == shape
    override fun hashCode(): Int = ((pressed.hashCode() * 31 + hovered.hashCode()) * 31 + focus.hashCode()) * 31 + shape.hashCode()
}
private class RukooIndicationNode(private val source: InteractionSource, private val pressed: Color, private val hovered: Color,
    private val focus: Color, private val shape: Shape) : Modifier.Node(), DrawModifierNode {
    private val pressAlpha = Animatable(0f)
    private val hoverAlpha = Animatable(0f)
    private var focused = false
    override fun onAttach() {
        coroutineScope.launch {
            val presses = mutableListOf<PressInteraction.Press>()
            val hovers = mutableListOf<HoverInteraction.Enter>()
            val focuses = mutableListOf<FocusInteraction.Focus>()
            source.interactions.collect { interaction: Interaction ->
                when (interaction) {
                    is PressInteraction.Press -> presses += interaction
                    is PressInteraction.Release -> presses -= interaction.press
                    is PressInteraction.Cancel -> presses -= interaction.press
                    is HoverInteraction.Enter -> hovers += interaction
                    is HoverInteraction.Exit -> hovers -= interaction.enter
                    is FocusInteraction.Focus -> focuses += interaction
                    is FocusInteraction.Unfocus -> focuses -= interaction.focus
                }
                launch { if (presses.isNotEmpty()) pressAlpha.snapTo(1f) else pressAlpha.animateTo(0f, coreTween(120)) }
                launch { hoverAlpha.animateTo(if (hovers.isNotEmpty()) 1f else 0f, coreTween(120)) }
                if (focused != focuses.isNotEmpty()) {
                    focused = focuses.isNotEmpty()
                    invalidateDraw()
                }
            }
        }
    }
    override fun ContentDrawScope.draw() {
        val outline = shape.createOutline(size, layoutDirection, this)
        if (hoverAlpha.value > 0f) drawOutline(outline, hovered, alpha = hoverAlpha.value)
        if (pressAlpha.value > 0f) drawOutline(outline, pressed, alpha = pressAlpha.value)
        drawContent()
        if (focused) {
            val inset = 2.dp.toPx()
            val ring = shape.createOutline(Size(size.width - inset, size.height - inset), layoutDirection, this)
            translate(inset / 2, inset / 2) { drawOutline(ring, focus, style = Stroke(2.dp.toPx())) }
        }
    }
}
/** The desktop's curves (agent.css:47-51, styles.css). Built-in curves are too weak for Rukoo's motion. */
object RukooEasing {
    val OutStrong: Easing = CubicBezierEasing(0.23f, 1f, 0.32f, 1f)
    val Default: Easing = CubicBezierEasing(0.4f, 0f, 0.2f, 1f); val Out: Easing = CubicBezierEasing(0f, 0f, 0.2f, 1f)
    val App: Easing = CubicBezierEasing(0.2f, 0.8f, 0.2f, 1f)
    val Css: Easing = CubicBezierEasing(0.25f, 0.1f, 0.25f, 1f)
}
object RukooDurations {
    const val DIALOG = 140; const val TOAST = 160
    const val SWITCH = 140; const val POPOVER = 180
    const val SEGMENTED = 200; const val FADE_UP = 300
    const val CARD = 380; const val EXPAND = 300
    const val CHEVRON = 300; const val STAGGER = 80
    const val SHIMMER = 1800; const val SHIMMER_THINKING = 1400
    const val SPINNER = 700; const val PULSE = 1000
}
@Immutable
class RukooMotion(val reduced: Boolean) {
    fun <T> tween(durationMs: Int, easing: Easing = RukooEasing.OutStrong, delayMs: Int = 0): FiniteAnimationSpec<T> =
        if (reduced) snap() else coreTween(durationMillis = durationMs, delayMillis = delayMs, easing = easing)
}
internal fun animationsRemoved(context: Context): Boolean =
    Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 0f
@Composable
fun rememberReducedMotion(): Boolean {
    val context = LocalContext.current
    var reduced by remember(context) { mutableStateOf(animationsRemoved(context)) }
    DisposableEffect(context) {
        val observer = object : ContentObserver(Handler(Looper.getMainLooper())) {
            override fun onChange(selfChange: Boolean) { reduced = animationsRemoved(context) }
        }
        context.contentResolver.registerContentObserver(Settings.Global.getUriFor(Settings.Global.ANIMATOR_DURATION_SCALE), false, observer)
        onDispose { context.contentResolver.unregisterContentObserver(observer) }
    }
    return reduced
}
@Immutable
class RukooShapes internal constructor() {
    val chip = RoundedCornerShape(Radius.chip); val control = RoundedCornerShape(Radius.control)
    val card = RoundedCornerShape(Radius.card); val panel = RoundedCornerShape(Radius.panel)
    val window = RoundedCornerShape(Radius.window)
    val sheet = RoundedCornerShape(topStart = Radius.window, topEnd = Radius.window)
    val pill = RoundedCornerShape(50)
    companion object { val Default = RukooShapes() }
}
object Radius {
    val chip = 6.dp; val control = 8.dp
    val card = 10.dp; val panel = 12.dp
    val window = 14.dp
}
@Immutable
class RukooSpacing internal constructor() {
    val transcriptGap = 14.dp
    companion object { val Default = RukooSpacing() }
}
val LocalRukooColors = staticCompositionLocalOf { RukooColors.Dark }
val LocalRukooType = staticCompositionLocalOf { RukooType.Default }
val LocalRukooShapes = staticCompositionLocalOf { RukooShapes.Default }
val LocalRukooSpacing = staticCompositionLocalOf { RukooSpacing.Default }
val LocalRukooElevation = staticCompositionLocalOf { RukooElevation.Dark }
val LocalRukooMotion = staticCompositionLocalOf { RukooMotion(reduced = false) }
object Rk {
    val colors: RukooColors @Composable @ReadOnlyComposable get() = LocalRukooColors.current
    val type: RukooType @Composable @ReadOnlyComposable get() = LocalRukooType.current
    val shapes: RukooShapes @Composable @ReadOnlyComposable get() = LocalRukooShapes.current
    val spacing: RukooSpacing @Composable @ReadOnlyComposable get() = LocalRukooSpacing.current
    val elevation: RukooElevation @Composable @ReadOnlyComposable get() = LocalRukooElevation.current
    val motion: RukooMotion @Composable @ReadOnlyComposable get() = LocalRukooMotion.current
    @Composable @ReadOnlyComposable
    fun indication(shape: Shape): Indication {
        val c = LocalRukooColors.current
        return RukooIndication(pressed = c.active, hovered = c.hover, focus = c.focus, shape = shape)
    }
    @Composable @ReadOnlyComposable
    fun focusIndication(shape: Shape): Indication = RukooIndication(Color.Transparent, Color.Transparent, LocalRukooColors.current.focus, shape)
}
/** Team chat's surfaces read chat's caption grey as `text3`, so times and counts pass 4.5:1 (desktop `.chat { --text-3: var(--ch-text-3) }`). */
@Composable
fun ChatInk(content: @Composable () -> Unit) {
    val colors = LocalRukooColors.current
    val chat = remember(colors) { colors.forChat() }
    CompositionLocalProvider(LocalRukooColors provides chat, content = content)
}
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RukooTheme(theme: ThemeMode = ThemeMode.SYSTEM, content: @Composable () -> Unit) {
    val dark = when (theme) {
        ThemeMode.SYSTEM -> isSystemInDarkTheme()
        ThemeMode.DARK -> true
        ThemeMode.LIGHT -> false
    }
    val colors = if (dark) RukooColors.Dark else RukooColors.Light
    val elevation = if (dark) RukooElevation.Dark else RukooElevation.Light
    val reduced = rememberReducedMotion()
    val motion = remember(reduced) { RukooMotion(reduced) }
    val type = RukooType.Default
    val scheme = remember(colors) { materialColors(colors) }
    // Edge to edge: the system bar icons follow the app's theme, so a light app on a dark phone still gets dark icons.
    val view = LocalView.current
    if (!view.isInEditMode) {
        SideEffect {
            val window = view.context.findActivity()?.window ?: return@SideEffect
            WindowCompat.getInsetsController(window, view).apply {
                isAppearanceLightStatusBars = !dark
                isAppearanceLightNavigationBars = !dark
            }
        }
    }
    MaterialTheme(colorScheme = scheme, typography = MaterialTokens.typography, shapes = MaterialTokens.shapes) {
        CompositionLocalProvider(LocalRukooColors provides colors, LocalRukooType provides type, LocalRukooShapes provides RukooShapes.Default,
            LocalRukooSpacing provides RukooSpacing.Default, LocalRukooElevation provides elevation, LocalRukooMotion provides motion,
            LocalIndication provides RukooIndication(colors.active, colors.hover, colors.focus), LocalRippleConfiguration provides null,
            LocalTextSelectionColors provides TextSelectionColors(handleColor = colors.accent, backgroundColor = colors.accentSoft),
            LocalContentColor provides colors.text, LocalTextStyle provides type.body, content = content)
    }
}
private tailrec fun Context.findActivity(): Activity? = if (this is Activity) this else if (this is ContextWrapper) baseContext.findActivity() else null
/** Material roles mapped onto Rukoo tokens. Rukoo's own filled button is ink and is drawn by RkButton, never by Material's Button. */
internal fun materialColors(c: RukooColors): ColorScheme = (if (c.isDark) darkColorScheme() else lightColorScheme()).copy(primary = c.accent,
    onPrimary = c.onAccent, primaryContainer = c.accentSoft, onPrimaryContainer = c.link, inversePrimary = c.toastAction, secondary = c.text2,
    onSecondary = c.panel, secondaryContainer = c.active, onSecondaryContainer = c.text, tertiary = c.link, onTertiary = c.onAccent,
    tertiaryContainer = c.accentSoft, onTertiaryContainer = c.link, background = c.bg, onBackground = c.text, surface = c.panel, onSurface = c.text,
    surfaceVariant = c.chip, onSurfaceVariant = c.text2, surfaceTint = Color.Transparent, inverseSurface = c.toastBackground,
    inverseOnSurface = c.toastText, error = c.danger, onError = Color.White, errorContainer = c.redTint, onErrorContainer = c.red,
    outline = c.borderStrong, outlineVariant = c.border, scrim = Color(0xFF0A0C12), surfaceBright = c.raised, surfaceDim = c.bg,
    // Sheets, menus and dialogs float on `raised`; the drawer passes `bg` itself (spec 6 §5.2).
    surfaceContainerLowest = c.panel, surfaceContainerLow = c.raised, surfaceContainer = c.raised, surfaceContainerHigh = c.raised,
    surfaceContainerHighest = c.chip)
// An object, so the file's initializer never builds RukooType.Default (whose styles read this file's fonts) halfway through.
private object MaterialTokens {
    val typography = RukooType.Default.let { t ->
        Typography(displayLarge = t.text26.title, displayMedium = t.text26.title, displaySmall = t.text20.title, headlineLarge = t.text26.title,
            headlineMedium = t.text20.title, headlineSmall = t.text18.title, titleLarge = t.text18.title, titleMedium = t.text14.semibold,
            titleSmall = t.text13.semibold, bodyLarge = t.text13_5, bodyMedium = t.text13, bodySmall = t.text12, labelLarge = t.text13.medium,
            labelMedium = t.text12.medium, labelSmall = t.text11.medium)
    }
    val shapes = Shapes(extraSmall = RoundedCornerShape(Radius.chip), small = RoundedCornerShape(Radius.control), medium = RoundedCornerShape(Radius.card),
        large = RoundedCornerShape(Radius.panel), extraLarge = RoundedCornerShape(Radius.window))
}
