package fi.ioio.gawk

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.PlayCircle
import androidx.compose.material.icons.filled.Sensors
import androidx.compose.material.icons.filled.Settings
import androidx.compose.material3.Icon
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.testTagsAsResourceId
import fi.ioio.gawk.broadcast.BroadcastController
import fi.ioio.gawk.data.AppSettings
import fi.ioio.gawk.data.Safety
import fi.ioio.gawk.data.Server
import fi.ioio.gawk.player.PlayerActivity
import fi.ioio.gawk.ui.AgreementDialog
import fi.ioio.gawk.ui.BroadcastScreen
import fi.ioio.gawk.ui.GawkTheme
import fi.ioio.gawk.ui.SettingsScreen
import fi.ioio.gawk.ui.Tokens
import fi.ioio.gawk.ui.WatchScreen
import kotlinx.coroutines.flow.MutableStateFlow
import uniffi.gawk_client.GawkLink
import uniffi.gawk_client.LinkException
import uniffi.gawk_client.parseGawkLink

/** The three tabs (docs/99 D19, docs/70's structure and labels). */
enum class Tab(val label: String) { Watch("Watch"), Broadcast("Broadcast"), Settings("Settings") }

class MainActivity : ComponentActivity() {
    private val tab = MutableStateFlow(Tab.Watch)
    /** A `gawk://server` link's server, shown in Settings for a click (docs/68 G4). */
    private val pendingServer = MutableStateFlow<Server?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        val settings = AppSettings.get(this)
        // A recreation (rotation) still carries the launch intent; its link
        // was handled the first time. Later links arrive in onNewIntent.
        if (savedInstanceState == null) handle(intent)
        setContent {
            GawkTheme {
                val current by tab.collectAsState()
                val server by pendingServer.collectAsState()
                Scaffold(
                    containerColor = Tokens.bg,
                    bottomBar = {
                        NavigationBar(containerColor = Tokens.s1) {
                            Tab.entries.forEach { t ->
                                NavigationBarItem(
                                    selected = current == t,
                                    onClick = { tab.value = t },
                                    icon = {
                                        Icon(
                                            when (t) {
                                                Tab.Watch -> Icons.Filled.PlayCircle
                                                Tab.Broadcast -> Icons.Filled.Sensors
                                                Tab.Settings -> Icons.Filled.Settings
                                            },
                                            contentDescription = null,
                                        )
                                    },
                                    label = { Text(t.label) },
                                    modifier = Modifier.testTag("tab.${t.name}"),
                                    colors = NavigationBarItemDefaults.colors(
                                        selectedIconColor = Tokens.text,
                                        selectedTextColor = Tokens.text,
                                        unselectedIconColor = Tokens.muted,
                                        unselectedTextColor = Tokens.muted,
                                        indicatorColor = Tokens.s3,
                                    ),
                                )
                            }
                        }
                    },
                ) { padding ->
                    Box(
                        Modifier.fillMaxSize().background(Tokens.bg).padding(padding)
                            .semantics { testTagsAsResourceId = true },
                    ) {
                        when (current) {
                            Tab.Watch -> WatchScreen(settings)
                            Tab.Broadcast -> BroadcastScreen(settings)
                            Tab.Settings -> SettingsScreen(settings, server) { pendingServer.value = null }
                        }
                        // R100 (docs/103 D20): the community rules first.
                        AgreementDialog()
                    }
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handle(intent)
    }

    /**
     * Debug builds only: the emulator tests (docs/99 D22) point the app at
     * the relay built in the job (`--es devRelay https://10.0.2.2:4933`),
     * with the dev certificate lane and the synthetic source, without
     * driving the Settings screen.
     */
    private fun devConfig(intent: Intent?) {
        if (!BuildConfig.DEBUG || intent == null) return
        intent.getStringExtra("devTab")?.let { t -> Tab.entries.firstOrNull { it.name == t }?.let { tab.value = it } }
        // R100: the emulator tests that test something else start agreed.
        Safety.applyDevExtras(agreed = intent.getBooleanExtra("devAgreed", false))
        val relay = intent.getStringExtra("devRelay") ?: return
        val settings = AppSettings.get(this)
        settings.update { p ->
            p.copy(
                relay = relay,
                servers = p.servers.filter { it.url != relay } + Server(relay, "dev"),
                insecure = intent.getBooleanExtra("devInsecure", true),
                testSource = intent.getBooleanExtra("devTestSource", p.testSource),
                sawCaptureNote = true,
            )
        }
        // Go live on the synthetic source at once: the emulator's broadcast test.
        if (intent.getBooleanExtra("devGoLive", false)) {
            tab.value = Tab.Broadcast
            fi.ioio.gawk.broadcast.BroadcastService.start(
                this, 0, null, test = true, roomNew = intent.getBooleanExtra("devRoomNew", false),
            )
        }
    }

    /**
     * A `gawk://` link (docs/99 D18, docs/68 D1), read by the shared parser:
     * a watch or room link opens the player, naming its server when it isn't
     * the default; a broadcast link fills in the Broadcast tab; a server
     * link is offered in Settings.
     */
    private fun handle(intent: Intent?) {
        devConfig(intent)
        val raw = intent?.dataString ?: return
        val parsed = try {
            parseGawkLink(raw)
        } catch (_: LinkException) {
            return
        }
        val settings = AppSettings.get(this)
        // docs/68 D1: a link without `relay=` means the default fleet, not
        // whatever server is selected here.
        val defaultRelay = settings.allServers().first().url
        when (val link = parsed.link) {
            // R100 (docs/103 D20): after the community rules.
            is GawkLink.Watch -> Safety.gate { PlayerActivity.watch(this, link.id, link.relay ?: defaultRelay) }
            is GawkLink.Room -> {
                link.nick?.let { n -> if (settings.prefs.value.nickname.isEmpty()) settings.update { it.copy(nickname = n) } }
                Safety.gate { PlayerActivity.room(this, link.code, link.relay ?: defaultRelay) }
            }
            is GawkLink.Broadcast -> {
                // docs/68 D4: a link prefills and never starts; while live it
                // doesn't change the broadcast's server. D5: the default or
                // a saved server is selected; an unknown one waits for the
                // user to add it (the server card), and until then the room
                // and nickname apply against the current server.
                val want = link.relay ?: defaultRelay
                val live = BroadcastController.ui.value.active
                val known = settings.allServers().any { it.url == want }
                settings.update { p ->
                    p.copy(
                        roomCode = link.room ?: p.roomCode,
                        nickname = link.nick ?: p.nickname,
                        relay = if (!live && known) want else p.relay,
                    )
                }
                if (!live && !known) {
                    pendingServer.value = Server(want, fi.ioio.gawk.data.hostOf(want))
                    tab.value = Tab.Settings
                } else {
                    tab.value = Tab.Broadcast
                }
            }
            is GawkLink.Server -> {
                pendingServer.value = Server(link.relay, link.label.orEmpty(), link.certHashes)
                tab.value = Tab.Settings
            }
        }
    }
}
