package fi.ioio.gawk.ui

import android.Manifest
import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.projection.MediaProjectionConfig
import android.media.projection.MediaProjectionManager
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.FilterChip
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import fi.ioio.gawk.BuildConfig
import fi.ioio.gawk.broadcast.BroadcastController
import fi.ioio.gawk.broadcast.BroadcastService
import fi.ioio.gawk.broadcast.BroadcastUi
import fi.ioio.gawk.broadcast.Encoders
import fi.ioio.gawk.broadcast.Phase
import fi.ioio.gawk.data.AppSettings
import fi.ioio.gawk.data.Safety
import uniffi.gawk_android_core.encoderRefusal
import uniffi.gawk_client.Quality
import uniffi.gawk_client.RoomGrant
import uniffi.gawk_client.parseRoomInput

/** The Broadcast tab (docs/70 B1–B4; docs/99 D19): one button, then one code. */
@Composable
fun BroadcastScreen(settings: AppSettings) {
    val ui by BroadcastController.ui.collectAsState()
    if (ui.active) LiveView(ui) else Ready(settings, ui)
}

/** A scrolling page with its one primary button pinned under it (docs/70 D10, D14). */
@Composable
private fun Pinned(pinned: @Composable () -> Unit, content: @Composable () -> Unit) {
    Column(Modifier.fillMaxSize()) {
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(16.dp)) {
            Text("Broadcast", color = Tokens.text, fontSize = 28.sp)
            content()
        }
        Column(
            Modifier.fillMaxWidth().background(Tokens.bg).padding(horizontal = 16.dp, vertical = 10.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) { pinned() }
    }
}

@Composable
private fun Ready(settings: AppSettings, ui: BroadcastUi) {
    val context = LocalContext.current
    val prefs by settings.prefs.collectAsState()
    var roomInput by remember(prefs.roomCode) { mutableStateOf(prefs.roomCode) }
    var newRoom by remember { mutableStateOf(false) }
    // A pasted gated-room link's attach key (`?rt=`), for this start only.
    var roomKey by remember { mutableStateOf("") }
    var askAudio by remember { mutableStateOf(false) }
    val refusal = remember { encoderRefusal(Encoders.list(), Encoders.allowSoftware) }

    val consent = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
        if (result.resultCode == Activity.RESULT_OK) {
            BroadcastService.start(context, result.resultCode, result.data, test = false, roomNew = newRoom, roomKey = roomKey)
        }
    }

    fun goLive() {
        val parsed = parseRoomInput(roomInput)
        roomKey = (parsed?.grant as? RoomGrant.Attach)?.key.orEmpty()
        settings.update { it.copy(sawCaptureNote = true, roomCode = parsed?.code.orEmpty()) }
        BroadcastController.clearNotes()
        if (prefs.testSource && BuildConfig.DEBUG) {
            BroadcastService.start(context, 0, null, test = true, roomNew = newRoom, roomKey = roomKey)
            return
        }
        // D9: the whole display, by configuration.
        val mgr = context.getSystemService(MediaProjectionManager::class.java)
        consent.launch(mgr.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay()))
    }

    val permissions = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { goLive() }

    fun start() {
        val wanted = listOf(Manifest.permission.RECORD_AUDIO, Manifest.permission.POST_NOTIFICATIONS)
            .filter { context.checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
        if (Manifest.permission.RECORD_AUDIO in wanted) {
            askAudio = true
        } else if (wanted.isNotEmpty()) {
            permissions.launch(wanted.toTypedArray())
        } else {
            goLive()
        }
    }

    if (askAudio) {
        // D12: the system asks for the microphone permission, though no
        // microphone is captured; say why first. Refused, the broadcast is
        // video-only.
        AlertDialog(
            onDismissRequest = { askAudio = false },
            title = { Text("Send your games' sound?") },
            text = { Text("Android asks for the microphone permission to send the sound your games make. gawk never records your microphone.") },
            confirmButton = {
                TextButton(onClick = {
                    askAudio = false
                    permissions.launch(arrayOf(Manifest.permission.RECORD_AUDIO, Manifest.permission.POST_NOTIFICATIONS))
                }) { Text("Continue") }
            },
            dismissButton = {
                TextButton(onClick = {
                    askAudio = false
                    goLive()
                }) { Text("Video only") }
            },
        )
    }

    val again = ui.lastCode != null && ui.phase is Phase.Ended
    Pinned(pinned = {
        PrimaryButton(
            if (again) "Go live again" else "Go live",
            // R100 (docs/103 D20): the community rules before the first broadcast.
            onClick = { Safety.gate(::start) },
            enabled = refusal == null || (prefs.testSource && BuildConfig.DEBUG),
            live = true,
            modifier = Modifier.testTag("broadcast.goLive"),
        )
        Text(
            if (again) "Viewers keep code ${ui.lastCode} for a few minutes." else "You'll get a code to send to friends.",
            color = Tokens.muted,
            fontSize = 13.sp,
            modifier = Modifier.padding(top = 8.dp),
        )
    }) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(top = 12.dp)) {
        refusal?.let { Banner(BannerKind.Warning, it) }
        ui.refusal?.let { Banner(BannerKind.Warning, "Couldn't go live", it.reason) }
        if (ui.refusal == null) (ui.phase as? Phase.Ended)?.reason?.let { Banner(BannerKind.Warning, it) }
        ui.failure?.let { Banner(BannerKind.Warning, it) }
        if (!prefs.sawCaptureNote) {
            Banner(
                BannerKind.Info,
                "Your whole screen is broadcast, with its sound.",
                "Notifications show too, so turn on Do Not Disturb to keep them off the stream.",
            ) { SecondaryButton("Got it", { settings.update { it.copy(sawCaptureNote = true) } }) }
        }

        SectionHeader("Quality")
        Card {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilterChip(
                    selected = prefs.quality == Quality.STANDARD,
                    onClick = { settings.update { it.copy(quality = Quality.STANDARD) } },
                    label = { Text("Standard") },
                )
                FilterChip(
                    selected = prefs.quality == Quality.CELLULAR,
                    onClick = { settings.update { it.copy(quality = Quality.CELLULAR) } },
                    label = { Text("Cellular") },
                )
            }
        }
        Footer(qualityLine(prefs.quality))

        SectionHeader("Room")
        Card {
            OutlinedTextField(
                value = roomInput,
                onValueChange = { roomInput = it },
                placeholder = { Text("Room code or link") },
                singleLine = true,
                enabled = !newRoom,
                modifier = Modifier.fillMaxWidth(),
            )
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Create a new room", color = Tokens.text, modifier = Modifier.weight(1f))
                Switch(checked = newRoom, onCheckedChange = { newRoom = it })
            }
        }
        Footer(if (newRoom || roomInput.isNotBlank()) "Your stream joins the room when you go live." else "Not in a room")

        if (BuildConfig.DEBUG) {
            SectionHeader("Development")
            Card {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("Test source", color = Tokens.text, modifier = Modifier.weight(1f))
                    Switch(
                        checked = prefs.testSource,
                        onCheckedChange = { on -> settings.update { it.copy(testSource = on) } },
                        modifier = Modifier.testTag("broadcast.testSource"),
                    )
                }
            }
        }

    }
    }
}

private fun qualityLine(q: Quality): String = when (q) {
    Quality.STANDARD -> "Up to 1080p at 60 fps, 8 Mbps. On a metered network gawk starts on Cellular."
    Quality.CELLULAR -> "720p at 30 fps, 3 Mbps."
}

@Composable
private fun LiveView(ui: BroadcastUi) {
    val context = LocalContext.current
    Pinned(pinned = {
        PrimaryButton(
            if (ui.phase == Phase.Ending) "Ending…" else "End broadcast",
            onClick = { BroadcastService.send(context, BroadcastService.ACTION_END) },
            enabled = ui.phase != Phase.Ending,
            modifier = Modifier.testTag("broadcast.end"),
        )
    }) {
    Column(verticalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.padding(top = 12.dp)) {
        when (val p = ui.phase) {
            Phase.Connecting -> Text("Going live…", color = Tokens.muted, fontSize = 17.sp)
            Phase.Ending -> Text("Ending…", color = Tokens.muted, fontSize = 17.sp)
            is Phase.Resuming -> Banner(BannerKind.Warning, "Reconnecting · attempt ${p.attempt}", "Your viewers keep the code while gawk reconnects.")
            else -> {}
        }
        ui.code?.let { code ->
            SectionHeader("Your code")
            Card {
                CodeBoxes(code)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    SecondaryButton("Copy code", { copy(context, code) })
                    ui.joinLink?.let { link ->
                        SecondaryButton("Copy link", { copy(context, link) })
                        SecondaryButton("Share", {
                            context.startActivity(
                                Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, link), null),
                            )
                        })
                    }
                }
                ui.joinLink?.let { Text(it, style = Tokens.link, color = Tokens.muted) }
            }
            Text("Switch to your game. gawk keeps broadcasting in the background.", color = Tokens.muted, fontSize = 13.sp)
        }
        ui.thermalNote?.let { Banner(BannerKind.Warning, it) }
        if (ui.screening) Banner(BannerKind.Info, "This server automatically screens streams for explicit content.")

        SectionHeader("Stream")
        Card {
            Row2("Watching", ui.viewers.toString())
            ui.counters?.let { c ->
                if (c.width > 0u) Row2("Video", "${c.width}×${c.height} · ${c.fps} fps")
                Row2("Encoder", ui.encoderName.ifEmpty { "H.264 hardware · up to ${c.peakBitrateBps / 1_000_000u} Mbps" })
                Row2(
                    "Upload",
                    when {
                        !c.uploadAvailable -> "Measuring…"
                        c.uplinkWarning -> "Upload is struggling"
                        else -> "Upload steady · %.1f Mbps".format(c.uploadBps.toDouble() / 1e6)
                    },
                    if (c.uplinkWarning) Tokens.warnText else Tokens.text,
                )
            }
            Row2(
                "Sound",
                when {
                    ui.noAppAudio -> "No app audio"
                    ui.audioState == "active" -> "App audio"
                    ui.audioState == "unavailable" || ui.audioState == "off" -> "Video only"
                    else -> "Audio error"
                },
                if (ui.noAppAudio) Tokens.warnText else Tokens.text,
            )
        }
        ui.room?.let { room ->
            SectionHeader("Room")
            Card {
                Row2("Room ${room.code}", if (ui.roomAttached) "Streaming" else "Watching")
                Row2("People", room.participants.toString())
            }
        }
        ui.roomNote?.let { Banner(BannerKind.Warning, it) }
    }
    }
}

private fun copy(context: Context, text: String) {
    context.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("gawk", text))
}
