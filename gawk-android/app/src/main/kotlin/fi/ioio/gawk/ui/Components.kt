package fi.ioio.gawk.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

@Composable
fun SectionHeader(text: String) {
    Text(
        text.uppercase(),
        color = Tokens.muted,
        fontSize = 12.sp,
        fontWeight = FontWeight.SemiBold,
        modifier = Modifier.padding(start = 4.dp, top = 20.dp, bottom = 6.dp),
    )
}

@Composable
fun Footer(text: String) {
    Text(text, color = Tokens.muted, fontSize = 12.sp, modifier = Modifier.padding(start = 4.dp, top = 6.dp))
}

/** A grouped card, the list rows' ground. */
@Composable
fun Card(content: @Composable ColumnScope.() -> Unit) {
    Column(
        Modifier.fillMaxWidth().background(Tokens.s1, RoundedCornerShape(12.dp))
            .border(1.dp, Tokens.borderSoft, RoundedCornerShape(12.dp)).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
        content = content,
    )
}

enum class BannerKind { Info, Warning }

@Composable
fun Banner(kind: BannerKind, title: String, message: String? = null, action: (@Composable () -> Unit)? = null) {
    val (bg, fg) = when (kind) {
        BannerKind.Info -> Tokens.accentSoft to Tokens.accentText
        BannerKind.Warning -> Tokens.warnSoft to Tokens.warnText
    }
    Column(
        Modifier.fillMaxWidth().padding(vertical = 4.dp).background(bg, RoundedCornerShape(10.dp)).padding(12.dp),
    ) {
        Text(title, color = fg, fontSize = 14.sp, fontWeight = FontWeight.Medium)
        message?.let { Text(it, color = Tokens.muted, fontSize = 13.sp, modifier = Modifier.padding(top = 2.dp)) }
        action?.let { Box(Modifier.padding(top = 8.dp)) { it() } }
    }
}

@Composable
fun PrimaryButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, live: Boolean = false) {
    Button(
        onClick = onClick,
        enabled = enabled,
        modifier = modifier.fillMaxWidth().height(52.dp),
        shape = RoundedCornerShape(12.dp),
        colors = ButtonDefaults.buttonColors(containerColor = Tokens.text, contentColor = Tokens.bg),
    ) {
        if (live) {
            Box(Modifier.size(10.dp).background(Tokens.live, CircleShape))
            Spacer(Modifier.width(10.dp))
        }
        Text(text, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
    }
}

@Composable
fun SecondaryButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, danger: Boolean = false) {
    OutlinedButton(
        onClick = onClick,
        modifier = modifier,
        shape = RoundedCornerShape(10.dp),
        colors = ButtonDefaults.outlinedButtonColors(contentColor = if (danger) Tokens.dangerText else Tokens.text),
    ) { Text(text) }
}

/** A code in six boxes (docs/70's code boxes). */
@Composable
fun CodeBoxes(code: String) {
    Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
        code.forEach { c ->
            Box(
                Modifier.size(width = 40.dp, height = 52.dp).background(Tokens.s2, RoundedCornerShape(8.dp))
                    .border(1.dp, Tokens.border, RoundedCornerShape(8.dp)),
                contentAlignment = Alignment.Center,
            ) { Text(c.toString(), style = Tokens.codeBox, color = Tokens.text) }
        }
    }
}

@Composable
fun Row2(label: String, value: String, valueColor: Color = Tokens.text) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(label, color = Tokens.muted, fontSize = 14.sp, softWrap = false)
        Text(
            value,
            color = valueColor,
            fontSize = 14.sp,
            textAlign = androidx.compose.ui.text.style.TextAlign.End,
            modifier = Modifier.weight(1f),
        )
    }
}
