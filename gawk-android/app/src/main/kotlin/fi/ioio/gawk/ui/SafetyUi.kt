package fi.ioio.gawk.ui

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.DialogProperties
import fi.ioio.gawk.data.Safety
import java.text.DateFormat
import java.util.Date
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import uniffi.gawk_client.ReportCategory
import uniffi.gawk_client.ReportSubject
import uniffi.gawk_client.appContact
import uniffi.gawk_client.appContactMailto
import uniffi.gawk_client.blockSheetCopy
import uniffi.gawk_client.blockTitle
import uniffi.gawk_client.communityRules
import uniffi.gawk_client.reportCategories
import uniffi.gawk_client.reportCategoryLabel
import uniffi.gawk_client.reportNoteClamp
import uniffi.gawk_client.reportNoteLength
import uniffi.gawk_client.reportNoteMax
import uniffi.gawk_client.reportSheetCopy
import uniffi.gawk_client.serverHost

/**
 * What a Report sheet is about and how it sends (docs/103 §5.4). [send]
 * blocks for up to ten seconds, so it runs on the IO dispatcher, and throws
 * when the relay didn't ack. [block] is the thank-you's Block.
 */
class ReportRequest(
    val subject: ReportSubject,
    val relay: String,
    val send: (ReportCategory, String) -> Unit,
    val block: BlockRequest? = null,
)

/** A Block confirmation (docs/103 §5.6); an empty [nickname] is "Block this stream". */
class BlockRequest(val relay: String, val nickname: String, val confirm: () -> Unit)

/** The app's contact at a sheet's foot (D22). */
@Composable
fun ContactLine() {
    val context = LocalContext.current
    Text(
        "Contact: ${appContact()}",
        color = Tokens.accentText,
        fontSize = 13.sp,
        modifier = Modifier.testTag("safety.contact").clickable {
            context.startActivity(Intent(Intent.ACTION_SENDTO, Uri.parse(appContactMailto())))
        },
    )
}

/** Report (docs/103 §5.4): one category, a note counted to 280, Send; then the thank-you with Block. */
@Composable
fun ReportDialog(request: ReportRequest, close: () -> Unit) {
    val copy = remember(request) { reportSheetCopy(request.relay, request.subject) }
    var category by remember { mutableStateOf<ReportCategory?>(null) }
    var note by remember { mutableStateOf("") }
    var sending by remember { mutableStateOf(false) }
    var sent by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    var blocking by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    if (blocking && request.block != null) BlockDialog(request.block, close = { blocking = false }, done = close)
    AlertDialog(
        onDismissRequest = close,
        modifier = Modifier.testTag("report.sheet"),
        properties = DialogProperties(usePlatformDefaultWidth = false),
        title = { Text(copy.title) },
        text = {
            Column(
                Modifier.verticalScroll(rememberScrollState()).padding(horizontal = 4.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                if (sent) {
                    Text(copy.thanks, color = Tokens.text, modifier = Modifier.testTag("report.thanks"))
                } else {
                    reportCategories().forEach { c ->
                        Row(
                            Modifier.fillMaxWidth().heightIn(min = 44.dp)
                                .selectable(category == c, role = Role.RadioButton) { category = c }
                                .testTag("report.category.${reportCategoryLabel(c)}"),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            RadioButton(selected = category == c, onClick = null)
                            Text(reportCategoryLabel(c), color = Tokens.text, modifier = Modifier.padding(start = 8.dp))
                        }
                    }
                    OutlinedTextField(
                        value = note,
                        onValueChange = { v -> note = if (reportNoteLength(v) > reportNoteMax()) reportNoteClamp(v) else v },
                        placeholder = { Text(copy.notePlaceholder) },
                        minLines = 2,
                        maxLines = 5,
                        modifier = Modifier.fillMaxWidth().testTag("report.note"),
                    )
                    Text(
                        "${reportNoteLength(note)}/${reportNoteMax()}",
                        color = Tokens.muted,
                        fontSize = 12.sp,
                        modifier = Modifier.align(Alignment.End),
                    )
                    if (failed) {
                        Text(copy.failed, color = Tokens.warnText, fontSize = 13.sp, modifier = Modifier.testTag("report.failed"))
                    }
                    Text(copy.whereItGoes, color = Tokens.muted, fontSize = 13.sp, modifier = Modifier.testTag("report.where"))
                }
                ContactLine()
            }
        },
        confirmButton = {
            if (sent) {
                TextButton(onClick = close, modifier = Modifier.testTag("report.done")) { Text("Done") }
            } else {
                TextButton(
                    enabled = category != null && !sending,
                    modifier = Modifier.testTag("report.send"),
                    onClick = {
                        val c = category ?: return@TextButton
                        sending = true
                        failed = false
                        val text = note.trim()
                        scope.launch {
                            val ok = withContext(Dispatchers.IO) { runCatching { request.send(c, text) }.isSuccess }
                            sending = false
                            sent = ok
                            failed = !ok
                        }
                    },
                ) { Text(if (sending) "Sending…" else copy.send) }
            }
        },
        dismissButton = {
            if (sent && request.block != null) {
                TextButton(onClick = { blocking = true }, modifier = Modifier.testTag("report.block")) {
                    Text(blockSheetCopy(request.block.relay, request.block.nickname).title, color = Tokens.dangerText)
                }
            } else if (!sent) {
                TextButton(onClick = close) { Text("Cancel") }
            }
        },
    )
}

/** Block's confirmation (docs/103 §5.6): what happens, its limits (OD15), Block and Cancel. */
@Composable
fun BlockDialog(request: BlockRequest, close: () -> Unit, done: () -> Unit = {}) {
    val copy = remember(request) { blockSheetCopy(request.relay, request.nickname) }
    AlertDialog(
        onDismissRequest = close,
        modifier = Modifier.testTag("block.sheet"),
        title = { Text(copy.title) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(copy.body, color = Tokens.text)
                Text(copy.help, color = Tokens.muted, fontSize = 13.sp)
                ContactLine()
            }
        },
        confirmButton = {
            TextButton(
                onClick = {
                    request.confirm()
                    close()
                    done()
                },
                modifier = Modifier.testTag("block.confirm"),
            ) { Text(copy.block, color = Tokens.dangerText) }
        },
        dismissButton = { TextButton(onClick = close) { Text("Cancel") } },
    )
}

/**
 * A stream's "More" menu (docs/103 §5.4, §5.6): Report stream, only where
 * the session offers it (D19, [onReport] null otherwise), and Block stream.
 */
@Composable
fun StreamSafetyMenu(tag: String, onReport: (() -> Unit)?, onBlock: () -> Unit, modifier: Modifier = Modifier) {
    var open by remember { mutableStateOf(false) }
    Box(modifier) {
        IconButton(onClick = { open = true }, modifier = Modifier.testTag("$tag.more")) {
            Icon(Icons.Filled.MoreVert, contentDescription = "More", tint = Color.White)
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            if (onReport != null) {
                DropdownMenuItem(
                    text = { Text("Report stream") },
                    onClick = {
                        open = false
                        onReport()
                    },
                    modifier = Modifier.testTag("$tag.report"),
                )
            }
            DropdownMenuItem(
                text = { Text("Block stream", color = Tokens.dangerText) },
                onClick = {
                    open = false
                    onBlock()
                },
                modifier = Modifier.testTag("$tag.block"),
            )
        }
    }
}

/** The community rules' text (docs/103 §5.7). */
@Composable
fun CommunityRulesText(modifier: Modifier = Modifier) {
    val rules = remember { communityRules() }
    Column(modifier.testTag("rules.text"), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        rules.paragraphs.forEach { p ->
            Text(
                buildAnnotatedString {
                    if (p.lead.isNotEmpty()) {
                        withStyle(SpanStyle(fontWeight = FontWeight.Bold)) { append(p.lead) }
                        append(" ")
                    }
                    append(p.text)
                },
                color = Tokens.text,
                fontSize = 15.sp,
            )
        }
    }
}

/** Settings › About › Community rules, to read. */
@Composable
fun CommunityRulesScreen(back: () -> Unit) {
    Column(Modifier.fillMaxSize().padding(16.dp)) {
        TextButton(onClick = back) { Text("Close") }
        Text(communityRules().title, color = Tokens.text, fontSize = 22.sp)
        CommunityRulesText(Modifier.verticalScroll(rememberScrollState()).padding(vertical = 12.dp))
    }
}

/** D20: the rules before the first watch, room or broadcast; Not now returns. */
@Composable
fun AgreementDialog() {
    val shown by Safety.agreementShown.collectAsState()
    if (!shown) return
    val rules = remember { communityRules() }
    AlertDialog(
        onDismissRequest = { Safety.notNow() },
        modifier = Modifier.testTag("rules.sheet"),
        properties = DialogProperties(dismissOnClickOutside = false),
        title = { Text(rules.title) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                CommunityRulesText(Modifier.weight(1f, fill = false).verticalScroll(rememberScrollState()))
                Text(
                    rules.zeroTolerance,
                    color = Tokens.text,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.testTag("rules.zeroTolerance"),
                )
            }
        },
        confirmButton = {
            TextButton(onClick = { Safety.agree() }, modifier = Modifier.testTag("rules.agree")) { Text(rules.agree) }
        },
        dismissButton = {
            TextButton(onClick = { Safety.notNow() }, modifier = Modifier.testTag("rules.notNow")) { Text(rules.notNow) }
        },
    )
}

/** Settings › Blocked (docs/103 §5.6): by server, the nickname as seen (or "Stream *code*") and when, with Unblock. */
@Composable
fun BlockedScreen(back: () -> Unit) {
    val blocks by Safety.blocks.collectAsState()
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp)) {
        TextButton(onClick = back) { Text("Close") }
        Text("Blocked", color = Tokens.text, fontSize = 22.sp)
        if (blocks.isEmpty()) {
            Text("You haven't blocked anyone.", color = Tokens.muted, modifier = Modifier.padding(vertical = 12.dp))
        }
        blocks.groupBy { it.server }.forEach { (server, entries) ->
            SectionHeader(serverHost(server))
            Card {
                entries.forEach { b ->
                    Row(Modifier.fillMaxWidth().testTag("blocked.row.${b.id}"), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(blockTitle(b), color = Tokens.text)
                            Text(
                                DateFormat.getDateInstance().format(Date(b.blockedAtMs.toLong())),
                                color = Tokens.muted,
                                fontSize = 12.sp,
                            )
                        }
                        TextButton(onClick = { Safety.unblock(b.id) }, modifier = Modifier.testTag("blocked.unblock.${b.id}")) {
                            Text("Unblock")
                        }
                    }
                }
            }
        }
    }
}
