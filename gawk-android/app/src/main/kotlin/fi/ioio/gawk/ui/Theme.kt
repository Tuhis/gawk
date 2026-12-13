package fi.ioio.gawk.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.unit.sp

/**
 * The gawk tokens (docs/99 D19, after docs/70 §3.1): the web app's, copied,
 * not re-picked, and the desktop's additions from `main.slint`'s `T`.
 *
 * Every value is written exactly as its source writes it, and the comment
 * after it names that source: `scripts/check-theme.sh` reads both and fails
 * when they differ. Dark only, as on iOS (docs/70 D2).
 */
object Tokens {
    val bg = css("#0a0b0d") // global.css --bg
    val s1 = css("#121317") // global.css --surface-1
    val s2 = css("#171920") // global.css --surface-2
    val s3 = css("#1d2029") // main.slint s3
    val border = css("#262a33") // global.css --border
    val borderSoft = css("#1c2028") // global.css --border-soft

    val text = css("#e8eaed") // global.css --text
    val muted = css("#9aa1ad") // global.css --muted
    /** Chevrons and placeholders only: it fails 4.5:1 for body text. */
    val faint = css("#626873") // global.css --faint

    val accent = css("#6b8afe") // global.css --accent
    val accentText = css("#aebeff") // main.slint accent-text
    val accentSoft = css("rgba(107, 138, 254, 0.14)") // global.css --accent-soft

    val live = css("#e5484d") // global.css --live
    val liveSoft = css("#e5484d24") // main.slint live-soft
    val liveText = css("#ff8589") // main.slint live-text
    val dangerText = css("#f0686c") // main.slint danger-text

    val ok = css("#30a46c") // global.css --ok
    val okText = css("#8fdcb2") // main.slint ok-text

    val warn = css("#d0a215") // global.css --warning
    val warnSoft = css("#d0a21517") // main.slint warn-soft
    val warnText = css("#e6c14d") // main.slint warn-text

    /** Controls over video hide after this long without a touch (the web's `CONTROL_IDLE_MS`). */
    const val CONTROL_IDLE_MS = 3_000L

    /** A code in the six boxes. */
    val codeBox = TextStyle(fontFamily = FontFamily.Monospace, fontWeight = FontWeight.SemiBold, fontSize = 28.sp)
    /** A join link written out. */
    val link = TextStyle(fontFamily = FontFamily.Monospace, fontSize = 13.sp)
}

/**
 * A colour from a CSS literal as the token sources write it: `#rrggbb`,
 * `#rrggbbaa` or `rgba(r, g, b, a)`.
 */
fun css(value: String): Color {
    val v = value.trim()
    if (v.startsWith("#")) {
        val hex = v.substring(1)
        val r = hex.substring(0, 2).toInt(16)
        val g = hex.substring(2, 4).toInt(16)
        val b = hex.substring(4, 6).toInt(16)
        val a = if (hex.length == 8) hex.substring(6, 8).toInt(16) else 255
        return Color(r, g, b, a)
    }
    require(v.startsWith("rgba(") && v.endsWith(")")) { "not a CSS colour: $value" }
    val parts = v.removePrefix("rgba(").removeSuffix(")").split(',').map { it.trim() }
    return Color(parts[0].toInt(), parts[1].toInt(), parts[2].toInt(), (parts[3].toFloat() * 255).toInt())
}

@Composable
fun GawkTheme(content: @Composable () -> Unit) {
    @Suppress("UNUSED_VARIABLE") val dark = isSystemInDarkTheme()
    MaterialTheme(
        colorScheme = darkColorScheme(
            primary = Tokens.text,
            onPrimary = Tokens.bg,
            secondary = Tokens.accent,
            onSecondary = Tokens.bg,
            secondaryContainer = Tokens.s3,
            onSecondaryContainer = Tokens.text,
            background = Tokens.bg,
            onBackground = Tokens.text,
            surface = Tokens.bg,
            onSurface = Tokens.text,
            surfaceVariant = Tokens.s1,
            onSurfaceVariant = Tokens.muted,
            surfaceContainer = Tokens.s1,
            surfaceContainerHigh = Tokens.s2,
            surfaceContainerHighest = Tokens.s3,
            outline = Tokens.border,
            outlineVariant = Tokens.borderSoft,
            error = Tokens.live,
            onError = Tokens.text,
        ),
        content = content,
    )
}
