package fi.ioio.gawk.ui

import android.content.Intent
import android.net.Uri
import android.provider.Settings
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.FilterChip
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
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
import fi.ioio.gawk.data.AppSettings
import fi.ioio.gawk.data.Safety
import fi.ioio.gawk.data.Server
import fi.ioio.gawk.data.hostOf
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import uniffi.gawk_android_core.coreInfo
import uniffi.gawk_android_core.thirdPartyNotices
import uniffi.gawk_client.Notices
import uniffi.gawk_client.Preset
import uniffi.gawk_client.ServerProbe
import uniffi.gawk_client.appContact
import uniffi.gawk_client.appContactMailto
import uniffi.gawk_client.probeServer

/** The Settings tab (docs/70's Settings; docs/99 D18, D19). */
@Composable
fun SettingsScreen(settings: AppSettings, pendingServer: Server?, onPendingHandled: () -> Unit) {
    val context = LocalContext.current
    val prefs by settings.prefs.collectAsState()
    var editing by remember { mutableStateOf<Server?>(null) }
    var adding by remember { mutableStateOf(false) }
    var licences by remember { mutableStateOf(false) }
    // R100 (docs/103 §5.6, §5.7): Settings › Blocked and the community rules.
    var blocked by remember { mutableStateOf(false) }
    var rules by remember { mutableStateOf(false) }
    val blocks by Safety.blocks.collectAsState()
    LaunchedEffect(pendingServer) {
        if (pendingServer != null) {
            editing = pendingServer
            onPendingHandled()
        }
    }
    if (licences) {
        LicencesScreen { licences = false }
        return
    }
    if (blocked) {
        BlockedScreen { blocked = false }
        return
    }
    if (rules) {
        CommunityRulesScreen { rules = false }
        return
    }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp)) {
        Text("Settings", color = Tokens.text, fontSize = 28.sp)

        SectionHeader("Server")
        Card {
            settings.allServers(prefs).forEach { s ->
                Row(
                    Modifier.fillMaxWidth().clickable { settings.update { it.copy(relay = s.url) } },
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    RadioButton(selected = prefs.relay == s.url, onClick = { settings.update { it.copy(relay = s.url) } })
                    Column(Modifier.weight(1f)) {
                        Text(s.label.ifEmpty { hostOf(s.url) }, color = Tokens.text)
                        Text(hostOf(s.url), color = Tokens.muted, fontSize = 12.sp)
                    }
                    TextButton(onClick = { editing = s }) { Text("Edit") }
                }
            }
            TextButton(onClick = { adding = true }) { Text("Add a server") }
        }
        Footer("The default is the official gawk fleet. A publish secret is only sent to the server it was saved for.")

        SectionHeader("Nickname")
        Card {
            OutlinedTextField(
                value = prefs.nickname,
                onValueChange = { v -> settings.update { it.copy(nickname = v.take(32)) } },
                placeholder = { Text("Nickname") },
                singleLine = true,
                modifier = Modifier.fillMaxWidth(),
            )
        }
        Footer("Shown to others in a room.")
        Card {
            Row(
                Modifier.fillMaxWidth().clickable { blocked = true }.testTag("settings.blocked"),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("Blocked", color = Tokens.text, modifier = Modifier.weight(1f))
                if (blocks.isNotEmpty()) Text("${blocks.size}", color = Tokens.muted)
            }
        }

        SectionHeader("Playout delay")
        Card {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                FilterChip(prefs.preset == Preset.BALANCED, { settings.update { it.copy(preset = Preset.BALANCED) } }, { Text("Balanced") })
                FilterChip(
                    prefs.preset == Preset.LOWEST_LATENCY,
                    { settings.update { it.copy(preset = Preset.LOWEST_LATENCY) } },
                    { Text("Lowest latency") },
                )
            }
        }

        SectionHeader("Privacy")
        Card {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Send diagnostics", color = Tokens.text, modifier = Modifier.weight(1f))
                Switch(prefs.telemetry, { on -> settings.update { it.copy(telemetry = on) } })
            }
        }
        Footer("Off by default. Session statistics go to the server's operator, never what's on your screen.")

        SectionHeader("Battery")
        Card {
            Text(
                "Battery optimisation",
                color = Tokens.text,
                modifier = Modifier.fillMaxWidth().clickable {
                    context.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))
                },
            )
        }
        Footer("Some phones stop apps behind a game to save battery. If a broadcast stops by itself, exempt gawk here.")

        if (BuildConfig.DEBUG) {
            SectionHeader("Development")
            Card {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("Accept a local relay's dev certificate", color = Tokens.text, modifier = Modifier.weight(1f))
                    Switch(prefs.insecure, { on -> settings.update { it.copy(insecure = on) } })
                }
            }
        }

        SectionHeader("About")
        Card {
            val info = remember { coreInfo() }
            Row2("Version", info.version)
            // R100 (docs/103 §5.8): the app's rules in the app, and its contact.
            Text(
                "Community rules",
                color = Tokens.text,
                modifier = Modifier.fillMaxWidth().clickable { rules = true }.testTag("settings.rules"),
            )
            Row(
                Modifier.fillMaxWidth().clickable {
                    context.startActivity(Intent(Intent.ACTION_SENDTO, Uri.parse(appContactMailto())))
                }.testTag("settings.contact"),
            ) {
                Text("Contact", color = Tokens.text, modifier = Modifier.weight(1f))
                Text(appContact(), color = Tokens.muted)
            }
            Text("Open-source licences", color = Tokens.text, modifier = Modifier.fillMaxWidth().clickable { licences = true })
        }
    }

    if (adding) ServerDialog(settings, null) { adding = false }
    editing?.let { s -> ServerDialog(settings, s) { editing = null } }
}

/** Add or edit a server (R37): its URL, a label, and a publish secret kept in Keystore. */
@Composable
private fun ServerDialog(settings: AppSettings, server: Server?, close: () -> Unit) {
    val isDefault = server != null && settings.allServers().first().url == server.url
    var url by remember { mutableStateOf(server?.url.orEmpty()) }
    var label by remember { mutableStateOf(server?.label.orEmpty()) }
    var secret by remember { mutableStateOf(server?.let { settings.secrets.publishSecret(it.url) }.orEmpty()) }
    var probe by remember { mutableStateOf<String?>(null) }
    // R100 (docs/103 D21): the operator's terms, from the server's identity.
    var terms by remember { mutableStateOf<String?>(null) }
    val context = LocalContext.current
    LaunchedEffect(url) {
        probe = null
        terms = null
        if (url.startsWith("https://")) {
            val pins = server?.certHashes.orEmpty()
            val r = withContext(Dispatchers.IO) { probeServer(url, settings.prefs.value.insecure, pins) }
            probe = when (r) {
                is ServerProbe.Reachable -> "Reachable · ${r.rttMs} ms" + (r.name?.let { " · $it" } ?: "")
                ServerProbe.Unreachable -> "Not reachable"
            }
            terms = (r as? ServerProbe.Reachable)?.termsUrl
        }
    }
    AlertDialog(
        onDismissRequest = close,
        title = { Text(if (server == null) "Add a server" else "Edit server") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(url, { url = it.trim() }, label = { Text("Server") }, singleLine = true, enabled = server == null)
                if (!isDefault) OutlinedTextField(label, { label = it }, label = { Text("Name") }, singleLine = true)
                OutlinedTextField(secret, { secret = it }, label = { Text("Publish secret") }, singleLine = true)
                Text("Only needed if the server asks for one. It stays on this phone and is sent to this server only.", color = Tokens.muted, fontSize = 12.sp)
                probe?.let { Text(it, color = Tokens.muted, fontSize = 12.sp) }
                terms?.let { t ->
                    // Beside the host, never in its place (docs/40 F6).
                    Text(
                        "Terms · ${hostOf(url)}",
                        color = Tokens.accentText,
                        fontSize = 13.sp,
                        modifier = Modifier.clickable {
                            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(t)))
                        }.testTag("server.terms"),
                    )
                }
            }
        },
        confirmButton = {
            TextButton(onClick = {
                if (url.startsWith("https://")) {
                    settings.secrets.setPublishSecret(url, secret)
                    if (!isDefault) {
                        settings.update { p ->
                            val others = p.servers.filter { it.url != url }
                            p.copy(servers = others + Server(url, label.ifEmpty { hostOf(url) }, server?.certHashes.orEmpty()), relay = url)
                        }
                    }
                }
                close()
            }) { Text(if (server == null) "Add and use" else "Save") }
        },
        dismissButton = {
            Row {
                if (server != null && !isDefault) {
                    TextButton(onClick = {
                        settings.secrets.setPublishSecret(server.url, "")
                        settings.update { p ->
                            p.copy(
                                servers = p.servers.filter { it.url != server.url },
                                relay = if (p.relay == server.url) settings.allServers().first().url else p.relay,
                            )
                        }
                        close()
                    }) { Text("Delete server") }
                }
                TextButton(onClick = close) { Text("Cancel") }
            }
        },
    )
}

/** Settings → Open-source licences (R72's posture, docs/99 D23). */
@Composable
private fun LicencesScreen(back: () -> Unit) {
    var notices by remember { mutableStateOf<Notices?>(null) }
    LaunchedEffect(Unit) { notices = withContext(Dispatchers.Default) { thirdPartyNotices() } }
    Column(Modifier.fillMaxSize().padding(16.dp)) {
        TextButton(onClick = back) { Text("Close") }
        Text("Open-source licences", color = Tokens.text, fontSize = 22.sp)
        val n = notices ?: return@Column
        Text(n.intro, color = Tokens.muted, fontSize = 13.sp, modifier = Modifier.padding(vertical = 8.dp))
        LazyColumn {
            items(n.packages) { p ->
                Column(Modifier.padding(vertical = 6.dp)) {
                    Text("${p.name} ${p.version}", color = Tokens.text, fontSize = 14.sp)
                    Text(p.license, color = Tokens.muted, fontSize = 12.sp)
                }
            }
        }
    }
}
