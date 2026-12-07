// Ported in part from Beautiful UI (beautifului.dev), MIT License, Copyright (c) 2026 Shane Levine.
package nl.bvdm.rukoo.ui.components

import androidx.activity.compose.BackHandler
import androidx.annotation.StringRes
import androidx.compose.animation.*
import androidx.compose.animation.core.*
import androidx.compose.foundation.*
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.interaction.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.*
import androidx.compose.foundation.shape.*
import androidx.compose.foundation.text.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.*
import androidx.compose.ui.draw.*
import androidx.compose.ui.focus.*
import androidx.compose.ui.geometry.*
import androidx.compose.ui.graphics.*
import androidx.compose.ui.graphics.drawscope.*
import androidx.compose.ui.graphics.painter.Painter
import androidx.compose.ui.graphics.shadow.Shadow
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.*
import androidx.compose.ui.layout.*
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.*
import androidx.compose.ui.text.style.*
import androidx.compose.ui.unit.*
import androidx.compose.ui.window.*
import kotlin.math.abs
import kotlinx.coroutines.*
import nl.bvdm.rukoo.R
import nl.bvdm.rukoo.ui.icons.*
import nl.bvdm.rukoo.ui.theme.*

@Composable internal inline fun CenteredRow(modifier: Modifier = Modifier, gap: Dp = 0.dp, content: @Composable RowScope.() -> Unit) =
    Row(modifier, Arrangement.spacedBy(gap), Alignment.CenterVertically, content)
@Composable internal inline fun SpacedColumn(gap: Dp, modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) =
    Column(modifier, Arrangement.spacedBy(gap), content = content)
@Composable internal fun EllipsizedText(text: String, style: TextStyle, color: Color, modifier: Modifier = Modifier, maxLines: Int = 1) =
    Text(text, modifier, style = style, color = color, maxLines = maxLines, overflow = TextOverflow.Ellipsis)
@OptIn(ExperimentalMaterial3Api::class) @Composable
internal fun RefreshableList(refreshing: Boolean, onRefresh: () -> Unit, modifier: Modifier, content: @Composable BoxScope.() -> Unit) {
    val state = rememberPullToRefreshState()
    PullToRefreshBox(isRefreshing = refreshing, onRefresh = onRefresh, modifier = modifier, state = state, indicator = {
        PullToRefreshDefaults.Indicator(state = state, isRefreshing = refreshing, modifier = Modifier.align(Alignment.TopCenter),
            containerColor = Rk.colors.raised, color = Rk.colors.text2)
    }, content = content)
}
@Composable fun Modifier.rkClickable(shape: Shape, enabled: Boolean = true, role: Role? = Role.Button, onClickLabel: String? = null,
    indication: Indication? = Rk.indication(shape), interactionSource: MutableInteractionSource? = null, onLongClickLabel: String? = null,
    onLongClick: (() -> Unit)? = null, onClick: () -> Unit): Modifier {
    val source = interactionSource ?: remember { MutableInteractionSource() }
    return clip(shape).combinedClickable(interactionSource = source, indication = indication, enabled = enabled, onClickLabel = onClickLabel, role = role,
        onLongClickLabel = onLongClickLabel, onLongClick = onLongClick, onClick = onClick)
}
/** agent.css `.bui-btn:active`: snaps to [scale] while pressed, without a transition. */
@Composable fun Modifier.pressScale(interactionSource: MutableInteractionSource, scale: Float = 0.96f): Modifier {
    val pressed = interactionSource.collectIsPressedAsState()
    return graphicsLayer { (if (pressed.value) scale else 1f).let { scaleX = it; scaleY = it } }
}
@Composable fun RkIcon(icon: ImageVector, contentDescription: String?, modifier: Modifier = Modifier, size: Dp = 18.dp,
    tint: Color = LocalContentColor.current) = Icon(icon, contentDescription, modifier.size(size), tint = tint)
@Composable fun RkTopBar(title: String, modifier: Modifier = Modifier, subtitle: String? = null, navigation: (@Composable () -> Unit)? = null,
    actions: @Composable RowScope.() -> Unit = {}, titleStyle: TextStyle = Rk.type.text14.title, height: Dp = 56.dp, background: Color = Rk.colors.panel,
    hairline: Boolean = true, windowInsets: WindowInsets = WindowInsets.statusBars,
    /** Washes the bar from the top and puts a 10dp dot before the title: an inbox category's tab (styles.css .list-head.cat-head). */
    tint: Color? = null, subtitleMaxLines: Int = 1, subtitleColor: Color = Rk.colors.text3) {
    val c = Rk.colors
    val wash = if (tint != null) Modifier.background(Brush.verticalGradient(listOf(tint.copy(alpha = 0.18f), Color.Transparent))) else Modifier
    Column(modifier.fillMaxWidth().background(background).then(wash).windowInsetsPadding(windowInsets)) {
        CompositionLocalProvider(LocalContentColor provides c.text) {
            CenteredRow(Modifier.fillMaxWidth().heightIn(min = height).padding(start = if (navigation != null) 4.dp else 18.dp, end = 4.dp)) {
                if (navigation != null) { navigation(); Spacer(Modifier.width(4.dp)) }
                Column(Modifier.weight(1f)) {
                    CenteredRow {
                        if (tint != null) { Box(Modifier.size(10.dp).background(tint, CircleShape)); Spacer(Modifier.width(8.dp)) }
                        EllipsizedText(title, titleStyle, c.text)
                    }
                    if (subtitle != null) EllipsizedText(subtitle, Rk.type.text12, subtitleColor, maxLines = subtitleMaxLines)
                }
                Row(verticalAlignment = Alignment.CenterVertically, content = actions)
            }
        }
        if (hairline) Hairline()
    }
}
data class QuickFilter(val key: String, val label: String, val count: Int = 0)
/** The list's quick filters (app.js `renderListTools`). */
@Composable fun QuickFilterRow(filters: List<QuickFilter>, selectedKey: String, onSelect: (String) -> Unit, modifier: Modifier = Modifier,
    hairline: Boolean = true) {
    Column(modifier.fillMaxWidth()) {
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            val showCounts = maxWidth >= 380.dp
            val scroll = rememberScrollState()
            val fadeWidth = 18.dp
            Row(Modifier.fillMaxWidth().graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen).drawWithContent {
                drawContent()
                if (scroll.canScrollForward) {
                    val fade = fadeWidth.toPx()
                    drawRect(brush = Brush.horizontalGradient(0f to Color.Black, ((size.width - fade) / size.width) to Color.Black, 1f to Color.Transparent),
                        blendMode = BlendMode.DstIn)
                }
            }.horizontalScroll(scroll).padding(start = 14.dp, end = 10.dp), // No vertical padding: each tab's 48dp target leaves room around its pill.
                horizontalArrangement = Arrangement.spacedBy(2.dp), verticalAlignment = Alignment.CenterVertically) {
                for (filter in filters) FilterTab(filter, filter.key == selectedKey, showCounts) { onSelect(filter.key) }
            }
        }
        if (hairline) Hairline()
    }
}
@Composable private fun FilterTab(filter: QuickFilter, selected: Boolean, showCount: Boolean, onClick: () -> Unit) {
    val c = Rk.colors
    val shape = Rk.shapes.control
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    val hovered by source.collectIsHoveredAsState()
    val content = if (selected) c.onPrimary else c.text2
    // The fill comes from the interaction state and the indication only draws the focus ring, so a focused tab keeps its ring when selected.
    val fill = if (selected) c.primary else if (pressed) c.active else if (hovered) c.hover else Color.Transparent
    Row(Modifier.minimumInteractiveComponentSize().heightIn(min = 32.dp).background(fill, shape).clip(shape)
        .selectable(selected = selected, interactionSource = source, indication = Rk.focusIndication(shape), role = Role.Tab, onClick = onClick)
        .padding(horizontal = 10.dp), horizontalArrangement = Arrangement.spacedBy(5.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(filter.label, style = if (selected) Rk.type.text12_5.semibold else Rk.type.text12_5.medium, color = content, maxLines = 1)
        if (showCount && filter.count > 0) {
            Text(filter.count.toString(), style = Rk.type.text11.medium.tabular, color = content.copy(alpha = 0.6f), maxLines = 1)
        }
    }
}
@Composable fun Hairline(modifier: Modifier = Modifier, vertical: Boolean = false, color: Color = Rk.colors.border) {
    if (vertical) Box(modifier.width(1.dp).background(color)) else Box(modifier.fillMaxWidth().height(1.dp).background(color))
}
/** A settings group title (`.group-title`). */
@Composable fun SectionTitle(text: String, modifier: Modifier = Modifier) =
    ListHeader(text, modifier.padding(start = 4.dp, top = 18.dp, bottom = 6.dp, end = 4.dp), Rk.type.text12.semibold)
@Composable internal fun ListHeader(text: String, modifier: Modifier, style: TextStyle, color: Color = Rk.colors.text3) =
    EllipsizedText(text, style, color, modifier)
@Composable fun PanelHeading(text: String, modifier: Modifier = Modifier, count: Int? = null) = CenteredRow(modifier, gap = 8.dp) {
    EllipsizedText(text, Rk.type.panelBody.semibold, Rk.colors.ink, Modifier.weight(1f, fill = false))
    if (count != null) CountPill(count.toString())
}
// ---------- app family: rounded rectangles (styles.css .btn, .tbtn, .icon-btn, .link-btn); pills belong to the panel ----------
/** `.btn` kinds. One filled button per surface: [PRIMARY] is ink on canvas, never blue. */
enum class RkButtonKind { DEFAULT, PRIMARY, SECONDARY, GHOST, QUIET, DANGER }
enum class RkButtonSize(val height: Dp, val padding: Dp) { SMALL(28.dp, 12.dp), REGULAR(32.dp, 14.dp), LARGE(36.dp, 16.dp), FIELD(RkFieldHeight, 14.dp) }
private class ButtonFill(val background: Color, val content: Color, val pressed: Color, val shadow: RkShadow? = null, val ring: Color? = null)
/** A rounded app button (`.btn`): weight 600, icon 16 before the label, press scale 0.96. */
@Composable fun RkButton(label: String, onClick: () -> Unit, modifier: Modifier = Modifier, kind: RkButtonKind = RkButtonKind.DEFAULT,
    size: RkButtonSize = RkButtonSize.REGULAR, icon: ImageVector? = null, trailingIcon: ImageVector? = null, enabled: Boolean = true) {
    val c = Rk.colors
    val fill = when (kind) {
        RkButtonKind.DEFAULT -> ButtonFill(c.chip, c.text, c.active)
        RkButtonKind.PRIMARY -> ButtonFill(c.primary, c.onPrimary, c.onPrimary.copy(alpha = 0.10f))
        RkButtonKind.SECONDARY -> ButtonFill(c.panel, c.text, c.hover, Rk.elevation.shadowSm, c.borderStrong)
        RkButtonKind.GHOST -> ButtonFill(Color.Transparent, c.text2, c.active)
        RkButtonKind.QUIET -> ButtonFill(Color.Transparent, c.text, c.hover)
        RkButtonKind.DANGER -> ButtonFill(c.danger, c.onDanger, Color.Black.copy(alpha = 0.10f))
    }
    val style = if (size == RkButtonSize.SMALL) Rk.type.text12_5.semibold else Rk.type.text13.semibold
    ButtonFrame(modifier, Rk.shapes.control, fill, enabled, 0.55f, 0.96f, size.height, PaddingValues(horizontal = size.padding), 8.dp, onClick) {
        if (icon != null) RkIcon(icon, null, size = 16.dp)
        Text(label, style = style, maxLines = 1, overflow = TextOverflow.Ellipsis)
        if (trailingIcon != null) RkIcon(trailingIcon, null, size = 16.dp)
    }
}
/** A toolbar button with a label (`.tbtn`), such as Reply in the reader's bottom bar. */
@Composable fun RkToolbarButton(label: String, icon: ImageVector?, onClick: () -> Unit, modifier: Modifier = Modifier, primary: Boolean = false,
    danger: Boolean = false, showLabel: Boolean = true, collapsible: Boolean = false, enabled: Boolean = true) {
    val c = Rk.colors
    val fill = if (primary) ButtonFill(c.primary, c.onPrimary, c.onPrimary.copy(alpha = 0.10f))
    else if (danger) ButtonFill(Color.Transparent, c.danger, c.active) else ButtonFill(Color.Transparent, c.text, c.active)
    val iconTint = if (primary || danger) fill.content else c.text2
    ButtonFrame(if (showLabel && !collapsible) modifier else modifier.semantics { contentDescription = label }, Rk.shapes.control, fill, enabled, 0.35f, 1f,
        36.dp, PaddingValues(horizontal = if (showLabel) 10.dp else 8.dp), if (collapsible) 0.dp else 6.dp, onClick) {
        if (icon != null) RkIcon(icon, null, size = 18.dp, tint = iconTint)
        if (showLabel) {
            if (collapsible) CollapsingLabel(label, Rk.type.text13.medium)
            else Text(label, style = Rk.type.text13.medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}
@Composable private fun CollapsingLabel(text: String, style: TextStyle) {
    Layout(content = { Text(text, Modifier.padding(start = 6.dp).clearAndSetSemantics {}, style = style, maxLines = 1) }) { measurables, constraints ->
        val label = measurables.single()
        if (label.maxIntrinsicWidth(constraints.maxHeight) > constraints.maxWidth) return@Layout layout(0, 0) {}
        val placeable = label.measure(constraints.copy(minWidth = 0))
        layout(placeable.width, placeable.height) { placeable.place(0, 0) }
    }
}
/** An action that reads as a link (`.link-btn`), underlined on press. */
@Composable fun RkLinkButton(label: String, onClick: () -> Unit, modifier: Modifier = Modifier, icon: ImageVector? = null,
    style: TextStyle = Rk.type.text13.medium, color: Color = Rk.colors.link, enabled: Boolean = true) {
    val source = remember { MutableInteractionSource() }
    val pressed by source.collectIsPressedAsState()
    CenteredRow(modifier.minimumInteractiveComponentSize().alpha(if (enabled) 1f else 0.45f)
        .rkClickable(Rk.shapes.chip, enabled = enabled, indication = Rk.focusIndication(Rk.shapes.chip), interactionSource = source, onClick = onClick)
        .padding(horizontal = 4.dp, vertical = 2.dp), gap = 5.dp) {
        if (icon != null) RkIcon(icon, null, size = 15.dp, tint = color)
        EllipsizedText(label, style.copy(textDecoration = if (pressed) TextDecoration.Underline else null), color)
    }
}
enum class RkIconButtonSize(val box: Dp, val icon: Dp, val radius: Dp) { REGULAR(32.dp, 18.dp, 8.dp), SMALL(28.dp, 16.dp, 8.dp), XS(22.dp, 14.dp, 6.dp) }
/** An icon-only action (`.icon-btn`) with a 48dp touch target around its visual box. */
@OptIn(ExperimentalMaterial3Api::class) @Composable
fun RkIconButton(icon: ImageVector, contentDescription: String, onClick: () -> Unit, modifier: Modifier = Modifier,
    size: RkIconButtonSize = RkIconButtonSize.REGULAR, selected: Boolean = false, enabled: Boolean = true, tint: Color? = null, news: NewsTone? = null,
    newsRing: Color = Rk.colors.panel, tooltip: Boolean = true) {
    val c = Rk.colors
    val shape = RoundedCornerShape(size.radius)
    val button: @Composable () -> Unit = {
        Box(modifier.minimumInteractiveComponentSize().alpha(if (enabled) 1f else 0.35f), contentAlignment = Alignment.Center) {
            Box(Modifier.size(size.box).background(if (selected) c.active else Color.Transparent, shape)
                .rkClickable(shape, enabled = enabled, onClickLabel = null, onClick = onClick).semantics { this.contentDescription = contentDescription },
                contentAlignment = Alignment.Center) {
                RkIcon(icon, null, size = size.icon, tint = tint ?: if (selected) c.text else c.text2)
            }
            // The 7dp dot sits 4dp in from the top right of the visual box, as on the desktop sparkle button.
            if (news != null) { val shift = size.box / 2 - 7.5.dp; NewsDot(news, ring = newsRing, modifier = Modifier.offset(x = shift, y = -shift)) }
        }
    }
    if (tooltip && enabled) TooltipBox(positionProvider = TooltipDefaults.rememberPlainTooltipPositionProvider(),
        tooltip = { PlainTooltip(containerColor = c.toastBackground, contentColor = c.toastText) { Text(contentDescription, style = Rk.type.text12) } },
        state = rememberTooltipState()) { button() } else button()
}
enum class RkPillKind { PRIMARY, SECONDARY, GHOST, ACCENT, DANGER, QUIET, LINK }
enum class RkPillSize { XS, SM, MD }
/** The agent panel's pill button; rounded rectangles stay in the app chrome (SKILL.md "How to build it"). */
@Composable fun RkPillButton(label: String, onClick: () -> Unit, modifier: Modifier = Modifier, kind: RkPillKind = RkPillKind.SECONDARY,
    size: RkPillSize = RkPillSize.SM, icon: ImageVector? = null, enabled: Boolean = true) {
    val c = Rk.colors
    val e = Rk.elevation
    val fill = when (kind) {
        RkPillKind.PRIMARY -> ButtonFill(c.ink, c.canvas, c.canvas.copy(alpha = 0.12f))
        RkPillKind.SECONDARY -> ButtonFill(c.surface, c.ink, c.inset, e.btn, e.btn.ring)
        RkPillKind.GHOST -> ButtonFill(c.hover2, c.ink, c.lineStrong)
        RkPillKind.ACCENT -> ButtonFill(c.accent, Color.White, c.accentInk)
        RkPillKind.DANGER -> ButtonFill(c.redTint, c.red, c.red.copy(alpha = 0.22f), ring = c.redRing)
        RkPillKind.QUIET -> ButtonFill(Color.Transparent, c.ink, c.hover)
        RkPillKind.LINK -> ButtonFill(Color.Transparent, c.accentInk, Color.Transparent)
    }
    val link = kind == RkPillKind.LINK
    val (style, gap, padding) = when (size) {
        RkPillSize.XS -> Triple(Rk.type.text12.panel, 4.dp, PaddingValues(horizontal = 10.dp))
        RkPillSize.SM -> Triple(Rk.type.text13.medium.panel, 6.dp, PaddingValues(horizontal = 12.dp))
        RkPillSize.MD -> Triple(Rk.type.text14.medium.panel, 8.dp, PaddingValues(horizontal = 16.dp, vertical = 9.dp))
    }
    val height = if (link || size == RkPillSize.MD) null else if (size == RkPillSize.XS) 28.dp else 32.dp
    ButtonFrame(modifier, Rk.shapes.pill, fill, enabled, 0.5f, 0.96f, height, if (link) PaddingValues(0.dp) else padding, gap, onClick,
        highlight = if (kind == RkPillKind.PRIMARY || kind == RkPillKind.ACCENT) e.filledHighlight else null) {
        if (icon != null) RkIcon(icon, null, size = if (size == RkPillSize.MD) 15.dp else 13.dp)
        Text(label, style = style, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}
@Composable private fun ButtonFrame(modifier: Modifier, shape: Shape, fill: ButtonFill, enabled: Boolean, disabledAlpha: Float, pressScale: Float, height: Dp?,
    padding: PaddingValues, gap: Dp, onClick: () -> Unit, highlight: Color? = null, content: @Composable () -> Unit) {
    val indication = RukooIndication(fill.pressed, fill.pressed.copy(alpha = fill.pressed.alpha * 0.6f), Rk.colors.focus, shape)
    val source = remember { MutableInteractionSource() }
    var m = modifier.minimumInteractiveComponentSize().alpha(if (enabled) 1f else disabledAlpha)
    if (pressScale != 1f) m = m.pressScale(source, pressScale)
    if (fill.shadow != null) m = m.rkShadow(fill.shadow, shape)
    m = m.background(fill.background, shape)
    if (fill.ring != null) m = m.border(1.dp, fill.ring, shape)
    // The inner top highlight of filled buttons: inset 0 1px 0 white/0.14.
    if (highlight != null) m = m.drawWithContent {
        drawContent()
        val inset = size.height / 2
        drawLine(highlight, Offset(inset, 0.5f), Offset(size.width - inset, 0.5f), strokeWidth = 1.dp.toPx())
    }
    m = m.rkClickable(shape, enabled = enabled, indication = indication, interactionSource = source, onClick = onClick)
    // A minimum, not a fixed height: at large font scales the label grows the button instead of clipping.
    if (height != null) m = m.heightIn(min = height)
    CompositionLocalProvider(LocalContentColor provides fill.content) {
        Row(m.padding(padding), Arrangement.spacedBy(gap, Alignment.CenterHorizontally), Alignment.CenterVertically) { content() }
    }
}
enum class SourceKind { EMAIL, WEB, OTHER }
/** A source (bui.js `contextCards`): a card naming the email or page an answer came from. */
@Composable fun ContextCard(title: String, modifier: Modifier = Modifier, kind: SourceKind = SourceKind.OTHER, host: String? = null, excerpt: String? = null,
    sourceLabel: String? = null, onOpen: (() -> Unit)? = null, delayMs: Int = 0, animateEntry: Boolean = true) {
    val c = Rk.colors
    val shape = Rk.shapes.card
    var m = modifier.fillMaxWidth().then(if (animateEntry) Modifier.fadeUp(400, delayMs) else Modifier).rkSurface(Rk.elevation.card, shape, c.surface)
    if (onOpen != null) m = m.rkClickable(shape, onClick = onOpen)
    Column(m) {
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            val hostMax = maxWidth * 0.4f
            CenteredRow(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp), gap = 10.dp) {
                val icon = if (kind == SourceKind.EMAIL) PanelIcons.Mail else if (kind == SourceKind.WEB) PanelIcons.Globe else PanelIcons.List
                RkIcon(icon, null, size = 13.dp, tint = c.ink3)
                EllipsizedText(title, Rk.type.text13.medium.panel, c.ink, Modifier.weight(1f))
                if (host != null) EllipsizedText(host, Rk.type.text12.panel, c.ink3, Modifier.widthIn(max = hostMax))
            }
        }
        if (excerpt != null) {
            Hairline()
            EllipsizedText(excerpt, Rk.type.text12_5.panel.lineHeight(1.625f), c.ink2, Modifier.padding(start = 12.dp, end = 12.dp, top = 8.dp), maxLines = 4)
        }
        if (sourceLabel != null) {
            SourceChip(sourceLabel, email = kind == SourceKind.EMAIL, animateEntry = animateEntry,
                modifier = Modifier.padding(start = 12.dp, end = 12.dp, top = 6.dp, bottom = 12.dp))
        } else if (excerpt != null) Spacer(Modifier.height(12.dp))
    }
}
@Composable fun SourceChip(label: String, modifier: Modifier = Modifier, email: Boolean = false, animateEntry: Boolean = true) {
    val c = Rk.colors
    CenteredRow(modifier.then(if (animateEntry) Modifier.popIn(200, 150) else Modifier).heightIn(min = 24.dp)
        .rkSurface(Rk.elevation.btn, Rk.shapes.pill, c.inset).padding(start = 5.dp, end = 8.dp), gap = 6.dp) {
        SourceBadge(label, email = email, emailIcon = PanelIcons.Mail)
        EllipsizedText(label, Rk.type.text12.medium.panel, c.ink2)
        RkIcon(PanelIcons.ArrowOut, null, size = 9.dp, tint = c.ink3)
    }
}
@Composable fun RkExpandable(expanded: Boolean, modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    val motion = Rk.motion
    AnimatedVisibility(visible = expanded, modifier = modifier,
        enter = expandVertically(motion.tween(RukooDurations.EXPAND, RukooEasing.OutStrong)) +
            fadeIn(motion.tween(RukooDurations.EXPAND, RukooEasing.OutStrong)),
        exit = shrinkVertically(motion.tween(200, RukooEasing.OutStrong)) + fadeOut(motion.tween(150, RukooEasing.Out))) { Column(content = content) }
}
/** The detail drawer under a tool row (bui.js `toolChip` details), beside a 1dp rail. */
@Composable fun CollapsibleRail(expanded: Boolean, modifier: Modifier = Modifier, content: @Composable ColumnScope.() -> Unit) {
    val line = Rk.colors.line
    RkExpandable(expanded, modifier) {
        Column(Modifier.padding(start = 8.dp, top = 2.dp, bottom = 2.dp)
            .drawBehind { drawLine(line, Offset(0.5f, 0f), Offset(0.5f, size.height), strokeWidth = 1.dp.toPx()) }
            .padding(start = 12.dp, top = 2.dp, bottom = 2.dp), verticalArrangement = Arrangement.spacedBy(4.dp), content = content)
    }
}
@Composable fun RailText(text: String, modifier: Modifier = Modifier, mono: Boolean = false) {
    val c = Rk.colors
    SelectionContainer(modifier) {
        Text(text, style = if (mono) Rk.type.mono.copy(fontSize = Rk.type.text11.fontSize, fontFamily = RukooMono) else Rk.type.text11_5.panel.lineHeight(1.6f),
            color = c.ink2)
    }
}
@Composable fun ExpandChevron(expanded: Boolean, modifier: Modifier = Modifier, size: Dp = 14.dp, tint: Color = Rk.colors.ink3) {
    val turn by animateFloatAsState(if (expanded) 180f else 0f, Rk.motion.tween(RukooDurations.CHEVRON, RukooEasing.Default), label = "chevron")
    RkIcon(PanelIcons.Chevron, null, modifier.rotate(turn), size = size, tint = tint)
}
@Composable fun PanelCard(modifier: Modifier = Modifier, padding: Dp = 12.dp, content: @Composable ColumnScope.() -> Unit) =
    Column(modifier.fillMaxWidth().rkSurface(Rk.elevation.card, Rk.shapes.card, Rk.colors.surface).padding(padding), content = content)
/** A quiet full-width row with a hairline (bui.js `offerRow`). */
@Composable fun OfferRow(label: String, onClick: () -> Unit, modifier: Modifier = Modifier, sub: String? = null, leading: (@Composable () -> Unit)? = null) {
    val c = Rk.colors
    val shape = Rk.shapes.card
    val source = remember { MutableInteractionSource() }
    CenteredRow(modifier.fillMaxWidth().pressScale(source, 0.99f).rkSurface(Rk.elevation.hairline, shape, Color.Transparent)
        .rkClickable(shape, interactionSource = source, onClick = onClick).padding(start = 9.dp, end = 10.dp, top = 8.dp, bottom = 8.dp), gap = 10.dp) {
        if (leading != null) leading()
        Column(Modifier.weight(1f)) {
            EllipsizedText(label, Rk.type.text12_5.medium.panel, c.ink, maxLines = 2)
            if (sub != null) EllipsizedText(sub, Rk.type.text11_5.panel, c.ink3)
        }
        RkIcon(PanelIcons.ChevronRight, null, size = 13.dp, tint = c.ink3)
    }
}
/** An entity chip (bui.js `entityChip`): a person, an email or an agent inline. */
@Composable fun EntityChip(label: String, modifier: Modifier = Modifier, sub: String? = null, monogram: String? = label, monogramHueKey: String? = null,
    agent: Boolean = false, leading: (@Composable () -> Unit)? = null, onClick: (() -> Unit)? = null, onClickLabel: String? = null,
    onRemove: (() -> Unit)? = null, removeLabel: String? = null, pending: Boolean = false, animateEntry: Boolean = true) {
    val c = Rk.colors
    val shape = Rk.shapes.pill
    val source = remember { MutableInteractionSource() }
    var m = modifier.then(if (animateEntry) Modifier.popIn(200) else Modifier).heightIn(min = 28.dp).background(c.field, shape).border(1.dp, c.line, shape)
    if (onClick != null) m = m.pressScale(source, 0.97f).rkClickable(shape, onClickLabel = onClickLabel, interactionSource = source, onClick = onClick)
    CenteredRow(m.padding(start = 4.dp, end = if (onRemove != null && !pending) 3.dp else 8.dp), gap = 6.dp) {
        if (leading != null) leading() else if (monogram != null) Monogram(monogram, hueKey = monogramHueKey, agent = agent, size = 18.dp)
        val nameStyle = Rk.type.text12.medium.panel
        if (pending) ShimmerText(label, style = nameStyle, modifier = Modifier.widthIn(max = 144.dp))
        else EllipsizedText(label, nameStyle, c.ink, Modifier.widthIn(max = 144.dp))
        if (sub != null) EllipsizedText(sub, Rk.type.text11_5.panel, c.ink3, Modifier.weight(1f, fill = false))
        if (onRemove != null && !pending) {
            Box(Modifier.size(22.dp).rkClickable(CircleShape, onClick = onRemove).semantics { contentDescription = removeLabel ?: label },
                contentAlignment = Alignment.Center) { RkIcon(PanelIcons.named("x"), null, size = 11.dp, tint = c.ink3) }
        }
    }
}
/** The dashed add chip (bui.js `addChip`), such as "Add this email" after it was left out. */
@Composable fun AddChip(label: String, onClick: () -> Unit, modifier: Modifier = Modifier) {
    val c = Rk.colors
    val dash = c.lineStrong
    val source = remember { MutableInteractionSource() }
    CenteredRow(modifier.pressScale(source, 0.97f).heightIn(min = 28.dp).drawBehind {
        val stroke = 1.dp.toPx()
        drawRoundRect(color = dash, topLeft = Offset(stroke / 2, stroke / 2), size = Size(size.width - stroke, size.height - stroke),
            cornerRadius = CornerRadius(size.height / 2),
            style = Stroke(stroke, pathEffect = PathEffect.dashPathEffect(floatArrayOf(3.dp.toPx(), 3.dp.toPx()))))
    }.rkClickable(Rk.shapes.pill, interactionSource = source, onClick = onClick).padding(start = 8.dp, end = 10.dp), gap = 5.dp) {
        RkIcon(PanelIcons.Plus, null, size = 11.dp, tint = c.ink3)
        EllipsizedText(label, Rk.type.text12.medium.panel, c.ink2)
    }
}
/** A small pill action of the app chrome (`.chip-btn`), 28 high where desktop has 24. */
@Composable fun RkChipButton(label: String, onClick: () -> Unit, modifier: Modifier = Modifier, icon: ImageVector? = null, enabled: Boolean = true) {
    val c = Rk.colors
    val shape = Rk.shapes.pill
    val source = remember { MutableInteractionSource() }
    CompositionLocalProvider(LocalContentColor provides c.text2) {
        CenteredRow(modifier.pressScale(source, 0.97f).heightIn(min = 28.dp).background(c.chip, shape)
            .rkClickable(shape, enabled = enabled, interactionSource = source, onClick = onClick)
            .padding(start = if (icon != null) 8.dp else 10.dp, end = 10.dp), gap = 5.dp) {
            if (icon != null) RkIcon(icon, null, size = 14.dp)
            Text(label, style = Rk.type.text12.medium, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}
/** A quick-action or suggestion chip under the empty chat (bui.js `suggestionChips`), 32 high where desktop has 26. */
@Composable fun SuggestionChip(label: String, onClick: () -> Unit, modifier: Modifier = Modifier, icon: ImageVector? = null, delayMs: Int = 0,
    animateEntry: Boolean = true) {
    val c = Rk.colors
    val shape = Rk.shapes.pill
    val source = remember { MutableInteractionSource() }
    CenteredRow(modifier.then(if (animateEntry) Modifier.popIn(200, delayMs) else Modifier).pressScale(source, 0.97f).heightIn(min = 32.dp)
        .background(c.raised, shape).border(1.dp, c.line, shape).rkClickable(shape, interactionSource = source, onClick = onClick)
        .padding(start = 10.dp, end = 12.dp), gap = 6.dp) {
        if (icon != null) RkIcon(icon, null, size = 13.dp, tint = c.ink3)
        EllipsizedText(label, Rk.type.text12.medium.panel, c.ink2)
    }
}
@Composable private fun fieldSurface(focused: Boolean, invalid: Boolean): Modifier {
    val c = Rk.colors
    val shape = Rk.shapes.control
    val border = if (invalid) c.danger else if (focused) c.accent else c.borderStrong
    val field = Modifier.fillMaxWidth()
    val ring = if (focused) field.dropShadow(shape, Shadow(radius = 0.dp, spread = 3.dp, color = if (invalid) c.redTint else c.accentSoft)) else field
    return ring.background(c.panel, shape).border(1.dp, border, shape)
}
private fun Modifier.focusOn(requester: FocusRequester?) = if (requester != null) focusRequester(requester) else this
@Composable private fun LabeledField(modifier: Modifier, enabled: Boolean, error: String?, label: String? = null, help: String? = null,
    content: @Composable () -> Unit) {
    val c = Rk.colors
    SpacedColumn(5.dp, modifier.alpha(if (enabled) 1f else 0.55f)) {
        if (label != null) Text(label, style = Rk.type.text12_5, color = c.text2)
        content()
        if (error != null) Text(error, style = Rk.type.text13, color = c.danger) else if (help != null) Text(help, style = Rk.type.text12, color = c.text3)
    }
}
/** A form field (`.field`): an optional label above an input on `panel` with a 1dp `borderStrong` edge. */
@Composable fun RkTextField(value: String, onValueChange: (String) -> Unit, modifier: Modifier = Modifier, label: String? = null, placeholder: String? = null,
    help: String? = null, error: String? = null, singleLine: Boolean = true, minLines: Int = 1, maxLines: Int = if (singleLine) 1 else Int.MAX_VALUE,
    password: Boolean = false, showPasswordLabel: String = stringResource(R.string.components_show_password),
    hidePasswordLabel: String = stringResource(R.string.components_hide_password), mono: Boolean = false, enabled: Boolean = true, readOnly: Boolean = false,
    keyboardOptions: KeyboardOptions = KeyboardOptions.Default, keyboardActions: KeyboardActions = KeyboardActions.Default,
    focusRequester: FocusRequester? = null, trailing: (@Composable () -> Unit)? = null) {
    val c = Rk.colors
    val source = remember { MutableInteractionSource() }
    val focused by source.collectIsFocusedAsState()
    var revealed by rememberSaveable { mutableStateOf(false) }
    val field = fieldSurface(focused, error != null)
    val style = Rk.type.text13_5.let { if (mono) it.copy(fontFamily = RukooMono, fontFeatureSettings = null) else it }.copy(color = c.text)
    LabeledField(modifier, enabled, error, label, help) {
        BasicTextField(value = value, onValueChange = onValueChange, modifier = Modifier.focusOn(focusRequester).fillMaxWidth(), enabled = enabled,
            readOnly = readOnly, textStyle = style, singleLine = singleLine, minLines = minLines, maxLines = maxLines,
            keyboardOptions = if (password) keyboardOptions.copy(keyboardType = KeyboardType.Password, autoCorrectEnabled = false) else keyboardOptions,
            keyboardActions = keyboardActions, visualTransformation = if (password && !revealed) PasswordVisualTransformation() else VisualTransformation.None,
            interactionSource = source, cursorBrush = SolidColor(c.accent), decorationBox = { inner ->
                CenteredRow(field.heightIn(min = 44.dp)) {
                    Box(Modifier.weight(1f).padding(horizontal = 12.dp, vertical = 10.dp)) {
                        if (value.isEmpty() && placeholder != null) EllipsizedText(placeholder, style, c.text3)
                        inner()
                    }
                    if (password) {
                        RkIconButton(icon = if (revealed) RukooIcons.EyeOff else RukooIcons.Eye,
                            contentDescription = if (revealed) hidePasswordLabel else showPasswordLabel, onClick = { revealed = !revealed },
                            size = RkIconButtonSize.SMALL)
                    }
                    if (trailing != null) trailing()
                }
            })
    }
}
@Composable fun RkTextField(value: TextFieldValue, onValueChange: (TextFieldValue) -> Unit, modifier: Modifier = Modifier, placeholder: String? = null,
    error: String? = null, enabled: Boolean = true, keyboardOptions: KeyboardOptions = KeyboardOptions.Default,
    keyboardActions: KeyboardActions = KeyboardActions.Default, focusRequester: FocusRequester? = null) {
    val c = Rk.colors
    val source = remember { MutableInteractionSource() }
    val focused by source.collectIsFocusedAsState()
    val field = fieldSurface(focused, error != null)
    val style = Rk.type.text13_5.copy(color = c.text)
    LabeledField(modifier, enabled, error) {
        BasicTextField(value = value, onValueChange = onValueChange, modifier = Modifier.focusOn(focusRequester).fillMaxWidth(), enabled = enabled,
            textStyle = style, singleLine = true, keyboardOptions = keyboardOptions, keyboardActions = keyboardActions, interactionSource = source,
            cursorBrush = SolidColor(c.accent), decorationBox = { inner ->
                Box(field.heightIn(min = 44.dp).padding(horizontal = 12.dp, vertical = 10.dp), contentAlignment = Alignment.CenterStart) {
                    if (value.text.isEmpty() && placeholder != null) EllipsizedText(placeholder, style, c.text3)
                    inner()
                }
            })
    }
}
val RkFieldHeight = 40.dp
@Composable fun RkSearchField(value: String, onValueChange: (String) -> Unit, placeholder: String, modifier: Modifier = Modifier,
    onSearch: (() -> Unit)? = null, clearLabel: String = stringResource(R.string.components_clear), focusRequester: FocusRequester? = null) {
    val c = Rk.colors
    val style = Rk.type.text13_5.copy(color = c.text)
    BasicTextField(value = value, onValueChange = onValueChange, modifier = modifier.focusOn(focusRequester).fillMaxWidth(), textStyle = style,
        singleLine = true, keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
        keyboardActions = KeyboardActions(onSearch = { onSearch?.invoke() }), cursorBrush = SolidColor(c.accent), decorationBox = { inner ->
            CenteredRow(Modifier.fillMaxWidth().heightIn(min = RkFieldHeight).background(c.chip, Rk.shapes.control).padding(start = 12.dp, end = 2.dp),
                gap = 8.dp) {
                RkIcon(RukooIcons.Search, null, size = 16.dp, tint = c.text3)
                Box(Modifier.weight(1f).padding(vertical = 8.dp)) {
                    if (value.isEmpty()) EllipsizedText(placeholder, style, c.text3)
                    inner()
                }
                if (value.isNotEmpty()) RkIconButton(RukooIcons.Close, clearLabel, onClick = { onValueChange("") }, size = RkIconButtonSize.SMALL)
            }
        })
}
/** The working label (bui.js `shimmer`): a highlight sweeps across the text every [periodMs]. */
@Composable fun ShimmerText(text: String, modifier: Modifier = Modifier, style: TextStyle = Rk.type.panelBody.medium, periodMs: Int = RukooDurations.SHIMMER) {
    val c = Rk.colors
    if (Rk.motion.reduced) {
        Text(text, modifier, style = style, color = c.ink2, maxLines = 1, overflow = TextOverflow.Ellipsis)
        return
    }
    val t = rememberInfiniteTransition(label = "shimmer").animateFloat(initialValue = 0f, targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(periodMs, easing = LinearEasing)), label = "shimmer")
    val dim = c.ink3
    val bright = c.ink
    Text(text, modifier.graphicsLayer(compositingStrategy = CompositingStrategy.Offscreen).drawWithContent {
        drawContent()
        // CSS: a 200%-wide gradient (ink3 35%, ink 50%, ink3 65%) whose position runs 150% → -50%.
        val w = size.width
        val start = -1.5f * w + 2f * w * t.value
        drawRect(brush = Brush.horizontalGradient(0f to dim, 0.35f to dim, 0.5f to bright, 0.65f to dim, 1f to dim, startX = start, endX = start + 2f * w),
            blendMode = BlendMode.SrcIn)
    }, style = style, color = c.ink3, maxLines = 1, overflow = TextOverflow.Ellipsis)
}
/** The panel spinner (`.bui-spin`). */
@Composable fun Spinner(modifier: Modifier = Modifier, size: Dp = 12.dp, color: Color = Rk.colors.ink2, track: Color = Rk.colors.lineStrong,
    strokeWidth: Dp = 1.5.dp) {
    val angle: State<Float>? = if (Rk.motion.reduced) null else rememberInfiniteTransition(label = "spin").animateFloat(initialValue = 0f,
        targetValue = 360f, animationSpec = infiniteRepeatable(tween(RukooDurations.SPINNER, easing = LinearEasing)), label = "spin")
    Canvas(modifier.size(size)) {
        val w = strokeWidth.toPx()
        val inset = w / 2
        val arcSize = Size(this.size.width - w, this.size.height - w)
        rotate(angle?.value ?: 0f) {
            drawArc(track, 0f, 360f, false, Offset(inset, inset), arcSize, style = Stroke(w))
            // A CSS border-top colors the quarter between the diagonals: from 225° to 315°.
            drawArc(color, 225f, 90f, false, Offset(inset, inset), arcSize, style = Stroke(w, cap = StrokeCap.Butt))
        }
    }
}
/** The pixel loader (bui.js `loadingState`): a 3x3 grid, each cell delayed by `((i % 3) + |i / 3 - 1|) * 90ms`. */
@Composable fun PixelLoader(modifier: Modifier = Modifier, color: Color = Rk.colors.ink) {
    val t: State<Float>? = if (Rk.motion.reduced) null else rememberInfiniteTransition(label = "pixels").animateFloat(initialValue = 0f, targetValue = 1f,
        animationSpec = infiniteRepeatable(tween(650, easing = LinearEasing), RepeatMode.Restart), label = "pixels")
    Canvas(modifier.size(15.dp)) {
        val cell = 4.dp.toPx()
        val gap = 1.5.dp.toPx()
        for (i in 0 until 9) {
            val alpha = if (t == null) 1f else pixelOpacity(((t.value - ((i % 3) + abs(i / 3 - 1)) * 90f / 650f) % 1f + 1f) % 1f)
            drawRoundRect(color = color, topLeft = Offset((i % 3) * (cell + gap), (i / 3) * (cell + gap)), size = Size(cell, cell),
                cornerRadius = CornerRadius(1.dp.toPx()), alpha = alpha)
        }
    }
}
/** `bui-pixel-on`: 0.15 rising to 1 at 18%, held to 42%, back to 0.15 at 62%, then resting. */
internal fun pixelOpacity(p: Float): Float = when {
    p < 0.18f -> 0.15f + (1f - 0.15f) * (p / 0.18f)
    p < 0.42f -> 1f
    p < 0.62f -> 1f - (1f - 0.15f) * ((p - 0.42f) / 0.2f)
    else -> 0.15f
}
/** Letters in a badge scale with the badge, not the user's font size, so they never overflow the circle. */
@Composable private fun badgeText(size: Dp, ratio: Float) = with(LocalDensity.current) { (size * ratio).toSp() }
object AvatarSize {
    val Small = 22.dp; val Medium = 28.dp
    val Large = 40.dp
}
/** An agent's avatar is a rounded square (styles.css `.avatar.is-agent`), so an agent never passes for a person. */
val AgentAvatarShape = RoundedCornerShape(percent = 28)
/** A person's avatar (ui.js `avatar`): initials on a hue generated from the address. */
@Composable fun Avatar(name: String?, address: String?, modifier: Modifier = Modifier, size: Dp = AvatarSize.Large, logo: Painter? = null,
    agent: Boolean = false) {
    if (logo != null) return LogoDisc(logo, size, modifier, ratio = 0.7f)
    val c = Rk.colors
    val hue = rukooHue(address?.takeIf { it.isNotBlank() } ?: name)
    Box(modifier.size(size).background(c.avatarBackground(hue), if (agent) AgentAvatarShape else CircleShape), contentAlignment = Alignment.Center) {
        // 11.5px on a 32px avatar on desktop: about 36% of the disc.
        Text(rukooInitials(name, address), color = c.avatarText(hue),
            style = Rk.type.text12.copy(fontSize = badgeText(size, 0.36f), fontWeight = RukooWeights.Title, letterSpacing = 0.01.em, lineHeight = 1.em),
            maxLines = 1)
    }
}
/** The agent panel's monogram (bui.js `monogram`). */
@Composable fun Monogram(label: String, modifier: Modifier = Modifier, size: Dp = 16.dp, hueKey: String? = null, agent: Boolean = false,
    logo: Painter? = null) {
    if (logo != null) return LogoDisc(logo, size, modifier, ratio = 0.72f)
    val c = Rk.colors
    val hue = rukooHue(hueKey ?: label)
    Box(modifier.size(size).background(if (agent) c.accentTint else c.avatarBackground(hue), CircleShape), contentAlignment = Alignment.Center) {
        Text(rukooMonogramText(label), color = if (agent) c.accentInk else c.avatarText(hue), style = Rk.type.text12.copy(fontSize = badgeText(size, 0.56f),
            fontWeight = RukooWeights.Semibold, letterSpacing = 0.01.em, lineHeight = 1.em), maxLines = 1)
    }
}
@Composable fun AccountAvatar(label: String, color: Color?, modifier: Modifier = Modifier, size: Dp = 30.dp) {
    val c = Rk.colors
    Box(modifier.size(size).background(color?.let { c.accountBackground(it) } ?: c.chip, CircleShape), contentAlignment = Alignment.Center) {
        Text(rukooMonogramText(label).take(2), color = color?.let { c.accountText(it) } ?: c.text2,
            style = Rk.type.text12.copy(fontSize = badgeText(size, 0.4f), fontWeight = RukooWeights.Title, lineHeight = 1.em), maxLines = 1)
    }
}
/** The 14dp badge of a source chip (agent.css:1632-1658). */
@Composable fun SourceBadge(label: String, modifier: Modifier = Modifier, email: Boolean = false, emailIcon: ImageVector? = null, size: Dp = 14.dp) {
    val c = Rk.colors
    val shape = RoundedCornerShape(4.dp)
    if (email) {
        Box(modifier.size(size).background(c.accentTint, shape), contentAlignment = Alignment.Center) {
            if (emailIcon != null) RkIcon(emailIcon, null, size = size * 0.65f, tint = c.accentInk)
        }
        return
    }
    val hue = rukooHue(label)
    Box(modifier.size(size).background(c.sourceBadgeBackground(hue), shape), contentAlignment = Alignment.Center) {
        Text(rukooMonogramText(label).take(1), color = c.sourceBadgeText(hue),
            style = Rk.type.text12.copy(fontSize = badgeText(size, 0.5f), fontWeight = FontWeight(700), lineHeight = 1.em), maxLines = 1)
    }
}
@Composable private fun LogoDisc(logo: Painter, size: Dp, modifier: Modifier, ratio: Float) {
    val c = Rk.colors
    Box(modifier.size(size).clip(CircleShape).background(c.logoBackground).border(1.dp, c.logoRing, CircleShape), contentAlignment = Alignment.Center) {
        Image(logo, null, Modifier.fillMaxSize().scale(ratio), contentScale = ContentScale.Fit)
    }
}
private class DividerInset(val inset: Dp) : ParentDataModifier {
    override fun Density.modifyParentData(parentData: Any?): Any = this@DividerInset
}
fun Modifier.settingsDividerInset(inset: Dp): Modifier = this.then(DividerInset(inset))
/** A settings card (`.card`) that draws the separators between its rows. */
@Composable fun SettingsCard(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    val c = Rk.colors
    val shape = Rk.shapes.panel
    // Separator positions are found while measuring and drawn afterwards: (y, start inset) in px.
    val separators = remember { mutableStateOf(emptyList<Pair<Int, Float>>()) }
    val line = c.border
    Layout(content = content, modifier = modifier.fillMaxWidth().background(c.panel, shape).border(1.dp, c.border, shape).clip(shape).drawWithContent {
        drawContent()
        val end = size.width - 16.dp.toPx()
        for ((y, start) in separators.value) drawLine(line, Offset(start, y + 0.5f), Offset(end, y + 0.5f), strokeWidth = 1.dp.toPx())
    }) { measurables, constraints ->
        val placeables = measurables.map { it.measure(constraints.copy(minHeight = 0)) }
        val width = if (constraints.hasBoundedWidth) constraints.maxWidth else placeables.maxOfOrNull { it.width } ?: 0
        val found = ArrayList<Pair<Int, Float>>()
        var y = 0
        placeables.forEachIndexed { i, p ->
            if (i > 0) found += y to ((measurables[i].parentData as? DividerInset)?.inset ?: 16.dp).toPx()
            y += p.height
        }
        if (found != separators.value) separators.value = found
        layout(width, y) {
            var top = 0
            for (p in placeables) { p.place(0, top); top += p.height }
        }
    }
}
/** A settings row (`.row`). */
@Composable fun SettingsRow(title: String, modifier: Modifier = Modifier, description: String? = null, value: String? = null,
    leading: (@Composable () -> Unit)? = null, trailing: (@Composable () -> Unit)? = null, onClick: (() -> Unit)? = null, enabled: Boolean = true,
    titleColor: Color = Rk.colors.text) {
    var m = modifier.fillMaxWidth()
    if (leading != null) m = m.settingsDividerInset(60.dp)
    if (onClick != null) m = m.rkClickable(RectangleShape, enabled = enabled, onClick = onClick)
    RowBody(m, title, description, value, leading, trailing, enabled, titleColor)
}
@Composable fun SettingsSwitchRow(title: String, checked: Boolean, onCheckedChange: (Boolean) -> Unit, modifier: Modifier = Modifier,
    description: String? = null, enabled: Boolean = true) {
    val m = modifier.fillMaxWidth().toggleable(value = checked, enabled = enabled, role = Role.Switch, interactionSource = null,
        indication = Rk.indication(RectangleShape), onValueChange = onCheckedChange)
    RowBody(m, title, description, null, null, { RkSwitch(checked, null, enabled = enabled) }, enabled, Rk.colors.text)
}
@Composable private fun RowBody(modifier: Modifier, title: String, description: String?, value: String?, leading: (@Composable () -> Unit)?,
    trailing: (@Composable () -> Unit)?, enabled: Boolean, titleColor: Color) {
    val c = Rk.colors
    CenteredRow(modifier.heightIn(min = 56.dp).alpha(if (enabled) 1f else 0.45f).padding(horizontal = 16.dp, vertical = 12.dp), gap = 14.dp) {
        if (leading != null) leading()
        SpacedColumn(2.dp, Modifier.weight(1f)) {
            Text(title, style = Rk.type.text13_5.medium, color = titleColor)
            if (description != null) Text(description, style = Rk.type.text12_5, color = c.text2)
            if (value != null) EllipsizedText(value, Rk.type.text12_5, c.accent)
        }
        if (trailing != null) trailing()
    }
}
@Composable fun SettingsChevron() { RkIcon(RukooIcons.ChevronRight, null, size = 16.dp, tint = Rk.colors.text3) }
@Composable fun SettingsTrailingValue(text: String) { Text(text, style = Rk.type.text12_5.tabular, color = Rk.colors.text3, maxLines = 1) }
/** Rukoo's switch (`.switch`), not Material's. */
@Composable fun RkSwitch(checked: Boolean, onCheckedChange: ((Boolean) -> Unit)?, modifier: Modifier = Modifier, enabled: Boolean = true) {
    val c = Rk.colors
    val on by animateFloatAsState(if (checked) 1f else 0f, Rk.motion.tween(RukooDurations.SWITCH, RukooEasing.App), label = "switch")
    var m = modifier.alpha(if (enabled) 1f else 0.45f)
    if (onCheckedChange != null) m = m.minimumInteractiveComponentSize().toggleable(value = checked, enabled = enabled, role = Role.Switch,
        interactionSource = null, indication = Rk.focusIndication(Rk.shapes.pill), onValueChange = onCheckedChange)
    Box(m, contentAlignment = Alignment.Center) {
        Box(Modifier.size(36.dp, 20.dp).background(lerp(c.borderStrong, c.accent, on), Rk.shapes.pill), contentAlignment = Alignment.CenterStart) {
            Box(Modifier.offset(x = 3.dp + 16.dp * on).size(14.dp)
                .dropShadow(CircleShape, Shadow(radius = 2.dp, color = Color.Black.copy(alpha = 0.3f), offset = DpOffset(0.dp, 1.dp)))
                .background(c.knob, CircleShape))
        }
    }
}
@OptIn(ExperimentalLayoutApi::class) @Composable
internal fun ActionRow(modifier: Modifier = Modifier.fillMaxWidth(), wrap: Boolean = true, alignCenter: Boolean = true, content: @Composable () -> Unit) {
    val end = Arrangement.spacedBy(8.dp, Alignment.End)
    if (wrap) FlowRow(modifier, horizontalArrangement = end, verticalArrangement = Arrangement.spacedBy(8.dp),
        itemVerticalAlignment = if (alignCenter) Alignment.CenterVertically else Alignment.Top) { content() }
    else Row(modifier, horizontalArrangement = end) { content() }
}
@OptIn(ExperimentalLayoutApi::class) @Composable
internal fun SheetScaffold(twoPane: Boolean, title: String, onDismiss: () -> Unit, subtitle: String? = null, holdClose: (() -> Boolean)? = null,
    buttons: (@Composable (close: () -> Unit) -> Unit)? = null, content: @Composable ColumnScope.(close: () -> Unit) -> Unit) {
    val c = Rk.colors
    @Composable fun ColumnScope.Body(close: () -> Unit) {
        Column(Modifier.padding(horizontal = 20.dp).padding(bottom = 10.dp)) {
            EllipsizedText(title, Rk.type.dialogTitle, c.text, maxLines = 2)
            // The subtitle can be the host disclosure ("Direct message · hosted by …"), so it is read: text2.
            if (subtitle != null) EllipsizedText(subtitle, Rk.type.text12_5, c.text2, maxLines = 2)
        }
        SpacedColumn(12.dp, Modifier.weight(1f, fill = false).fillMaxWidth().verticalScroll(rememberScrollState())) { content(close) }
        if (buttons != null) ActionRow(Modifier.fillMaxWidth().padding(start = 20.dp, end = 20.dp, top = 14.dp, bottom = 4.dp)) { buttons(close) }
    }
    // The sheet is a window over the root's toast host, so it shows toasts itself, above the button row (RukooRoot leaves its host out).
    val toasts = LocalRkToast.current
    val toastAt = Modifier.padding(bottom = if (buttons != null) 44.dp else 0.dp)
    if (twoPane) {
        Dialog(onDismissRequest = { if (holdClose?.invoke() != true) onDismiss() }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
            val shape = Rk.shapes.window
            Box(Modifier.padding(24.dp).widthIn(max = 480.dp)) {
                Column(Modifier.fillMaxWidth().popIn(RukooDurations.DIALOG, fromScale = 0.97f).rkSurface(Rk.elevation.overlay, shape, c.raised)
                    .border(1.dp, c.border, shape).padding(top = 20.dp, bottom = 14.dp)) { Body(onDismiss) }
                RkToastHost(toasts, Modifier.align(Alignment.BottomCenter).then(toastAt))
            }
        }
    } else RkBottomSheet(onDismissRequest = onDismiss, holdClose = holdClose) {
        val close: () -> Unit = { dismiss() }
        Box(Modifier.fillMaxWidth()) {
            Column(Modifier.fillMaxWidth().padding(top = 4.dp, bottom = 8.dp)) { Body(close) }
            RkToastHost(toasts, Modifier.align(Alignment.BottomCenter).then(toastAt))
        }
    }
}
@Composable internal fun FormSheet(twoPane: Boolean, @StringRes title: Int, onDismiss: () -> Unit, @StringRes submit: Int, busy: Boolean, enabled: Boolean,
    onSubmit: () -> Unit, content: @Composable ColumnScope.() -> Unit) = SheetScaffold(twoPane, stringResource(title), onDismiss, buttons = { close ->
    RkButton(stringResource(R.string.common_actions_cancel), close, kind = RkButtonKind.SECONDARY)
    if (busy) Spinner(size = 14.dp)
    RkButton(stringResource(submit), onSubmit, enabled = enabled && !busy, kind = RkButtonKind.PRIMARY)
}) { content() }
/** A dialog (ui.js `dialog`); [extraLabel] adds a third choice such as Send anyway, and the buttons then wrap. */
@OptIn(ExperimentalLayoutApi::class) @Composable
fun ConfirmDialog(title: String, confirmLabel: String, onConfirm: () -> Unit, onDismiss: () -> Unit, modifier: Modifier = Modifier,
    text: String? = null, dismissLabel: String = stringResource(R.string.common_actions_cancel), danger: Boolean = false, confirmEnabled: Boolean = true,
    extraLabel: String? = null, onExtra: (() -> Unit)? = null, content: (@Composable ColumnScope.() -> Unit)? = null) {
    Dialog(onDismissRequest = onDismiss) {
        val c = Rk.colors
        val shape = Rk.shapes.window
        SpacedColumn(10.dp, modifier.popIn(140).widthIn(max = 420.dp).fillMaxWidth().rkSurface(Rk.elevation.overlay, shape, c.raised)
            .border(1.dp, c.border, shape).padding(start = 20.dp, end = 20.dp, top = 20.dp, bottom = 16.dp)) {
            Text(title, style = Rk.type.dialogTitle, color = c.text)
            if (text != null) Text(text, style = Rk.type.text13.copy(lineHeight = Rk.type.text13.fontSize * 1.5f), color = c.text2)
            content?.invoke(this)
            Spacer(Modifier.height(6.dp))
            val three = extraLabel != null && onExtra != null
            ActionRow(wrap = three, alignCenter = false) {
                RkButton(dismissLabel, onDismiss, kind = RkButtonKind.SECONDARY)
                if (extraLabel != null && onExtra != null) RkButton(extraLabel, onExtra, kind = RkButtonKind.SECONDARY)
                RkButton(confirmLabel, onConfirm, kind = if (danger) RkButtonKind.DANGER else RkButtonKind.PRIMARY, enabled = confirmEnabled)
            }
        }
    }
}
class RkSheetScope internal constructor(column: ColumnScope, private val close: () -> Unit) : ColumnScope by column {
    fun dismiss() = close()
}
@OptIn(ExperimentalMaterial3Api::class) @Composable
fun RkBottomSheet(onDismissRequest: () -> Unit, modifier: Modifier = Modifier, title: String? = null, holdClose: (() -> Boolean)? = null,
    content: @Composable RkSheetScope.() -> Unit) {
    val c = Rk.colors
    val hold by rememberUpdatedState(holdClose)
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true, confirmValueChange = { it != SheetValue.Hidden || hold?.invoke() != true })
    val scope = rememberCoroutineScope()
    val close: () -> Unit = { scope.launch { sheetState.hide() }.invokeOnCompletion { if (!sheetState.isVisible) onDismissRequest() } }
    ModalBottomSheet(onDismissRequest = onDismissRequest, modifier = modifier, sheetState = sheetState, shape = Rk.shapes.sheet, containerColor = c.raised,
        contentColor = c.text, tonalElevation = 0.dp, scrimColor = c.scrim,
        dragHandle = { Box(Modifier.padding(top = 8.dp, bottom = 6.dp).size(36.dp, 4.dp).background(c.borderStrong, Rk.shapes.pill)) }) {
        // Back skips confirmValueChange, so a sheet that asks first takes Back itself.
        BackHandler(enabled = holdClose != null) { if (hold?.invoke() != true) close() }
        Column(Modifier.fillMaxWidth().padding(bottom = 8.dp)) {
            if (title != null) SheetHeading(title)
            RkSheetScope(this, close).content()
        }
    }
}
@OptIn(ExperimentalMaterial3Api::class) @Composable
internal fun DrawerSheet(onDismiss: () -> Unit, content: @Composable ColumnScope.(afterHide: (() -> Unit) -> Unit) -> Unit) {
    val c = Rk.colors
    val sheetState = rememberModalBottomSheetState()
    val scope = rememberCoroutineScope()
    ModalBottomSheet(onDismissRequest = onDismiss, sheetState = sheetState, shape = Rk.shapes.sheet, containerColor = c.bg, contentColor = c.text,
        tonalElevation = 0.dp, scrimColor = c.scrim,
        dragHandle = { Box(Modifier.padding(top = 8.dp, bottom = 2.dp).size(36.dp, 4.dp).background(c.borderStrong, Rk.shapes.pill)) }) {
        val afterHide: (() -> Unit) -> Unit = { action -> scope.launch { sheetState.hide() }.invokeOnCompletion { action() } }
        // Back closes the drawer from either height, including when fully expanded.
        BackHandler { afterHide(onDismiss) }
        Column(Modifier.fillMaxWidth()) { content(afterHide) }
    }
}
@Composable fun SheetRow(label: String, onClick: () -> Unit, modifier: Modifier = Modifier, icon: ImageVector? = null, hint: String? = null,
    tag: String? = null, checked: Boolean = false, danger: Boolean = false, enabled: Boolean = true, leading: (@Composable () -> Unit)? = null) {
    val c = Rk.colors
    CenteredRow(modifier.fillMaxWidth().heightIn(min = 48.dp).alpha(if (enabled) 1f else 0.45f)
        .rkClickable(RectangleShape, enabled = enabled, onClick = onClick).padding(horizontal = 16.dp, vertical = 6.dp), gap = 12.dp) {
        if (icon != null) RkIcon(icon, null, size = 18.dp, tint = if (danger) c.danger else c.text2)
        leading?.invoke()
        Column(Modifier.weight(1f)) {
            EllipsizedText(label, if (checked) Rk.type.text13.semibold else Rk.type.text13, if (danger) c.danger else c.text)
            if (hint != null) EllipsizedText(hint, Rk.type.text12, c.text3, maxLines = 2)
        }
        if (tag != null) Text(tag, style = Rk.type.text11.tabular, color = c.text3, maxLines = 1)
        if (checked) RkIcon(RukooIcons.Check, null, size = 16.dp, tint = c.text2)
    }
}
@Composable fun SheetHeading(text: String, modifier: Modifier = Modifier, color: Color = Rk.colors.text3) =
    ListHeader(text, modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 10.dp, bottom = 4.dp), Rk.type.text11_5.semibold, color)
@Composable fun SheetDivider(modifier: Modifier = Modifier) { Hairline(modifier.padding(vertical = 4.dp)) }
/** A short anchored menu drawn like the panel's (bui.js `glideMenu`). */
@Composable fun RkDropdownMenu(expanded: Boolean, onDismissRequest: () -> Unit, modifier: Modifier = Modifier, offset: DpOffset = DpOffset(0.dp, 4.dp),
    content: @Composable ColumnScope.() -> Unit) {
    if (!expanded) return
    val density = LocalDensity.current
    // The popup window clips what it draws, so the card sits inside a margin that holds its blur.
    val room = 24.dp
    val provider = remember(offset, density) { with(density) { MenuPositionProvider(offset.x.roundToPx(), offset.y.roundToPx(), room.roundToPx()) } }
    Popup(popupPositionProvider = provider, onDismissRequest = onDismissRequest, properties = PopupProperties(focusable = true)) {
        Box(Modifier.pointerInput(Unit) { detectTapGestures { onDismissRequest() } }.padding(room)) {
            Column(Modifier.popIn(RukooDurations.POPOVER).then(modifier).widthIn(min = 176.dp, max = 320.dp).width(IntrinsicSize.Max).heightIn(max = 420.dp)
                .rkSurface(Rk.elevation.raised, Rk.shapes.card, Rk.colors.surface)
                .pointerInput(Unit) { detectTapGestures { } } // Taps on the card itself don't close the menu.
                .verticalScroll(rememberScrollState()).padding(vertical = 4.dp), content = content)
        }
    }
}
private class MenuPositionProvider(private val dx: Int, private val gap: Int, private val room: Int) : PopupPositionProvider {
    override fun calculatePosition(anchorBounds: IntRect, windowSize: IntSize, layoutDirection: LayoutDirection, popupContentSize: IntSize): IntOffset {
        val cardWidth = popupContentSize.width - 2 * room
        val cardHeight = popupContentSize.height - 2 * room
        val start = if (layoutDirection == LayoutDirection.Ltr) anchorBounds.left + dx else anchorBounds.right - cardWidth - dx
        val x = start.coerceIn(0, (windowSize.width - cardWidth).coerceAtLeast(0))
        val below = anchorBounds.bottom + gap
        val above = anchorBounds.top - gap - cardHeight
        val y = if (below + cardHeight <= windowSize.height || above < 0) below else above
        return IntOffset(x - room, y - room)
    }
}
@Composable fun RkMenuItem(label: String, onClick: () -> Unit, modifier: Modifier = Modifier, icon: ImageVector? = null,
    leading: (@Composable () -> Unit)? = null, tag: String? = null, checked: Boolean = false, danger: Boolean = false, enabled: Boolean = true) {
    val c = Rk.colors
    CenteredRow(modifier.fillMaxWidth().padding(horizontal = 4.dp).heightIn(min = 48.dp).alpha(if (enabled) 1f else 0.45f)
        .rkClickable(Rk.shapes.chip, enabled = enabled, onClick = onClick).padding(horizontal = 8.dp), gap = 8.dp) {
        if (leading != null) leading() else if (icon != null) RkIcon(icon, null, size = 16.dp, tint = if (danger) c.danger else c.ink2)
        EllipsizedText(label, Rk.type.text12_5.medium, if (danger) c.danger else c.ink, Modifier.weight(1f))
        if (tag != null) Text(tag, style = Rk.type.text11.tabular, color = c.ink3, maxLines = 1)
        if (checked) RkIcon(RukooIcons.Check, null, size = 13.dp, tint = c.ink2)
    }
}
/** An empty state (`.empty`). */
@Composable fun EmptyPlaceholder(title: String, modifier: Modifier = Modifier, hint: String? = null, icon: ImageVector? = RukooIcons.MailOpen,
    actionLabel: String? = null, onAction: (() -> Unit)? = null) {
    val c = Rk.colors
    Column(modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 48.dp), horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(6.dp)) {
        if (icon != null) RkIcon(icon, null, Modifier.alpha(0.6f).padding(bottom = 6.dp), size = 40.dp, tint = c.text3)
        Text(title, style = Rk.type.text14.semibold, color = c.text2, textAlign = TextAlign.Center)
        if (hint != null) Text(hint, style = Rk.type.text12_5, color = c.text3, textAlign = TextAlign.Center)
        if (actionLabel != null && onAction != null) RkLinkButton(actionLabel, onAction, style = Rk.type.text12_5.medium)
    }
}
enum class RkStatus { DONE, BUSY, FAILED, PROPOSED, NEUTRAL }
/** A status pill (agent.css `.bui-task__pill`): color only on pills, dots and icons, never on large areas. */
@Composable fun StatusPill(label: String, status: RkStatus, modifier: Modifier = Modifier, dot: Boolean = false) {
    val c = Rk.colors
    val (background, content) = when (status) {
        RkStatus.DONE -> c.greenTint to c.green
        RkStatus.BUSY -> c.orangeTint to c.orange
        RkStatus.FAILED -> c.redTint to c.red
        RkStatus.PROPOSED -> c.field to c.ink2
        RkStatus.NEUTRAL -> c.field to c.ink3
    }
    val shape = Rk.shapes.pill
    var m = modifier.heightIn(min = 22.dp).background(background, shape)
    if (status == RkStatus.PROPOSED) m = m.border(1.dp, c.line, shape)
    CenteredRow(m.padding(horizontal = 8.dp), gap = 6.dp) {
        if (dot) Box(Modifier.size(6.dp).background(content, CircleShape))
        EllipsizedText(label, Rk.type.text11_5.medium, content)
    }
}
enum class DoneTone { APPROVED, DECLINED, EXPIRED }
/** The pill an approval card shrinks to after the decision (agent.css `.bui-donepill`). */
@Composable fun DonePill(label: String, tone: DoneTone, modifier: Modifier = Modifier, animateEntry: Boolean = true) {
    val c = Rk.colors
    val (background, content, circle) = when (tone) {
        DoneTone.APPROVED -> Triple(c.greenTint, c.green, c.green)
        DoneTone.DECLINED -> Triple(c.redTint, c.red, c.red)
        DoneTone.EXPIRED -> Triple(c.field, c.ink2, c.ink3)
    }
    val icon = PanelIcons.named(if (tone == DoneTone.APPROVED) "check" else if (tone == DoneTone.DECLINED) "x" else "minus", 3f)
    CenteredRow(modifier.then(if (animateEntry) Modifier.popIn(260) else Modifier).background(background, Rk.shapes.pill)
        .padding(start = 4.dp, top = 4.dp, bottom = 4.dp, end = 10.dp), gap = 6.dp) {
        Box(Modifier.size(18.dp).background(circle, CircleShape), contentAlignment = Alignment.Center) { RkIcon(icon, null, size = 11.dp, tint = Color.White) }
        EllipsizedText(label, Rk.type.text12_5.medium, content)
    }
}
enum class DotTone { READY, BUSY, OFFLINE, UNREAD, MUTED, OK, WARN, DANGER, NONE }
@Composable fun StatusDot(tone: DotTone, modifier: Modifier = Modifier, size: Dp = 6.dp, pulsing: Boolean = false) {
    val c = Rk.colors
    val color = when (tone) {
        DotTone.READY -> c.green
        DotTone.BUSY -> c.orange
        DotTone.OFFLINE -> c.red
        DotTone.UNREAD -> c.accent
        DotTone.MUTED -> c.text3.copy(alpha = 0.7f)
        DotTone.OK -> c.ok
        DotTone.WARN -> c.warn
        DotTone.DANGER -> c.danger
        DotTone.NONE -> Color.Transparent
    }
    val alpha = if (pulsing && !Rk.motion.reduced) rememberInfiniteTransition(label = "pulse").animateFloat(initialValue = 1f, targetValue = 0.3f,
        animationSpec = infiniteRepeatable(tween(RukooDurations.PULSE / 2, easing = RukooEasing.Default), RepeatMode.Reverse), label = "pulse") else null
    Box(modifier.size(size).graphicsLayer { this.alpha = alpha?.value ?: 1f }.background(color, CircleShape))
}
enum class NewsTone { UNREAD, WAITING }
@Composable fun NewsDot(tone: NewsTone, ring: Color, modifier: Modifier = Modifier) {
    Box(modifier.popIn(RukooDurations.DIALOG).size(11.dp).background(ring, CircleShape).padding(2.dp)
        .background(if (tone == NewsTone.UNREAD) Rk.colors.accent else Rk.colors.warn, CircleShape))
}
@Composable fun CountPill(count: String, modifier: Modifier = Modifier) {
    val c = Rk.colors
    val shape = RoundedCornerShape(6.dp)
    Box(modifier.heightIn(min = 20.dp).widthIn(min = 20.dp).background(c.inset, shape).border(1.dp, c.line, shape).padding(horizontal = 6.dp),
        contentAlignment = Alignment.Center) { Text(count, style = Rk.type.text11_5.medium.tabular, color = c.ink2, maxLines = 1) }
}
/** The entry pop of small things (`bui-pop-in`), once, when first composed. */
@Composable fun Modifier.popIn(durationMs: Int = RukooDurations.POPOVER, delayMs: Int = 0, fromScale: Float = 0.95f): Modifier {
    if (Rk.motion.reduced) return this
    val progress = remember { Animatable(0f) }
    LaunchedEffect(Unit) { progress.animateTo(1f, tween(durationMs, delayMs, RukooEasing.OutStrong)) }
    return graphicsLayer {
        val p = progress.value
        alpha = p
        (fromScale + (1f - fromScale) * p).let { scaleX = it; scaleY = it }
    }
}
/** The entry of cards and rows (`bui-fade-up`), once; [delayMs] staggers items that appear together. */
@Composable fun Modifier.fadeUp(durationMs: Int = RukooDurations.FADE_UP, delayMs: Int = 0): Modifier {
    if (Rk.motion.reduced) return this
    val progress = remember { Animatable(0f) }
    LaunchedEffect(Unit) { progress.animateTo(1f, tween(durationMs, delayMs, RukooEasing.OutStrong)) }
    return graphicsLayer {
        val p = progress.value
        alpha = p
        translationY = (1f - p) * 8.dp.toPx()
    }
}
@Composable internal fun StatusBanner(color: Color, gap: Dp, content: @Composable ColumnScope.() -> Unit) =
    SpacedColumn(gap, Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 6.dp).background(color, Rk.shapes.card).padding(12.dp), content)
class RkToast internal constructor(val id: Long, val message: String, val actionLabel: String?, val durationMs: Long, val onAction: (() -> Unit)?)
@Stable
class RkToastState {
    var current: RkToast? by mutableStateOf(null)
        private set
    private var nextId = 0L
    fun showToast(message: String, actionLabel: String? = null, durationMs: Long? = null, onAction: (() -> Unit)? = null) {
        val action = if (actionLabel != null && onAction != null) actionLabel else null
        current = RkToast(id = ++nextId, message = message, actionLabel = action, durationMs = durationMs ?: if (action != null) 8000L else 2600L,
            onAction = if (action != null) onAction else null)
    }
    fun showError(message: String) = showToast(message, durationMs = 5000L)
    fun dismiss(id: Long? = null) { if (id == null || current?.id == id) current = null }
    internal fun runAction(toast: RkToast) {
        if (current?.id != toast.id) return
        current = null
        toast.onAction?.invoke()
    }
}
val LocalRkToast = staticCompositionLocalOf { RkToastState() }
@Composable fun rememberRkToastState(): RkToastState = remember { RkToastState() }
@Composable fun RkToastHost(state: RkToastState, modifier: Modifier = Modifier) {
    val c = Rk.colors
    val toast = state.current
    // Keeps the last toast on screen while it fades out.
    var shown by remember { mutableStateOf<RkToast?>(null) }
    if (toast != null) shown = toast
    var pressed by remember(toast?.id) { mutableStateOf(false) }
    var hovered by remember(toast?.id) { mutableStateOf(false) }
    var resumed by remember(toast?.id) { mutableStateOf(false) }
    val paused = pressed || hovered
    if (toast != null) {
        LaunchedEffect(toast.id, paused, resumed) {
            if (paused) return@LaunchedEffect
            delay(if (resumed) 2500L else toast.durationMs)
            state.dismiss(toast.id)
        }
    }
    val rise = with(LocalDensity.current) { 16.dp.roundToPx() }
    Box(modifier.fillMaxWidth().navigationBarsPadding().imePadding().padding(bottom = 24.dp), contentAlignment = Alignment.BottomCenter) {
        AnimatedVisibility(visible = toast != null, enter = fadeIn(Rk.motion.tween(RukooDurations.TOAST, RukooEasing.Css)) +
            slideInVertically(Rk.motion.tween(RukooDurations.TOAST, RukooEasing.Css)) { rise }, exit = fadeOut(tween(120))) {
            val t = shown ?: return@AnimatedVisibility
            val shape = Rk.shapes.card
            Row(Modifier.padding(horizontal = 16.dp).widthIn(max = 560.dp).heightIn(min = 40.dp).pointerInput(t.id) {
                // Watch without consuming, so the action button still gets its tap.
                awaitPointerEventScope {
                    while (true) {
                        when (awaitPointerEvent(PointerEventPass.Initial).type) {
                            PointerEventType.Press -> pressed = true
                            PointerEventType.Release -> { pressed = false; resumed = true }
                            PointerEventType.Enter -> hovered = true
                            PointerEventType.Exit -> { hovered = false; resumed = true }
                        }
                    }
                }
            }.dropShadow(shape, Shadow(radius = 30.dp, color = Color.Black.copy(alpha = 0.3f), offset = DpOffset(0.dp, 10.dp)))
                .background(c.toastBackground, shape).semantics { liveRegion = LiveRegionMode.Polite }
                .padding(start = 16.dp, end = if (t.actionLabel != null) 6.dp else 16.dp),
                horizontalArrangement = Arrangement.spacedBy(14.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(t.message, style = Rk.type.text13, color = c.toastText, modifier = Modifier.weight(1f, fill = false).padding(vertical = 10.dp))
                if (t.actionLabel != null) {
                    val actionShape = Rk.shapes.chip
                    val indication = RukooIndication(c.toastActionPressed, c.toastActionPressed, c.toastAction, actionShape)
                    Box(Modifier.rkClickable(actionShape, indication = indication) { state.runAction(t) }.padding(horizontal = 10.dp, vertical = 8.dp)) {
                        Text(t.actionLabel, style = Rk.type.text13.title, color = c.toastAction)
                    }
                }
            }
        }
    }
}
