package fi.ioio.gawk.data

import android.content.Context
import androidx.datastore.core.DataStore
import androidx.datastore.preferences.core.Preferences
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.flow.first
import org.json.JSONArray
import org.json.JSONObject
import uniffi.gawk_android_core.coreInfo
import uniffi.gawk_client.Preset
import uniffi.gawk_client.Quality

private val Context.store: DataStore<Preferences> by preferencesDataStore(name = "settings")

/** A saved server (R37, docs/40): its relay URL, a label, and its pins (R74). */
data class Server(val url: String, val label: String, val certHashes: List<String> = emptyList())

/**
 * What the app remembers (docs/99 D18), in Jetpack DataStore: the selected
 * server and the saved ones, quality, the playout preset, the telemetry
 * opt-in, the nickname and the room to attach. Secrets and resume tokens
 * are [SecretStore]'s, never here.
 */
data class Prefs(
    val relay: String,
    val servers: List<Server>,
    val quality: Quality,
    val preset: Preset,
    val telemetry: Boolean,
    val nickname: String,
    val roomCode: String,
    val sawCaptureNote: Boolean,
    /** Debug builds: accept a local relay's dev certificate (docs/41). */
    val insecure: Boolean,
    /** Debug builds: broadcast D9's synthetic source instead of the screen. */
    val testSource: Boolean,
)

class AppSettings private constructor(private val context: Context) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val defaultRelay = coreInfo().defaultRelayUrl
    private val _prefs = MutableStateFlow(runBlocking { read(context.store.data.first()) })
    val prefs: StateFlow<Prefs> = _prefs.asStateFlow()
    val secrets = SecretStore(context)

    private fun read(p: Preferences): Prefs = Prefs(
        relay = p[RELAY] ?: defaultRelay,
        servers = p[SERVERS]?.let(::parseServers) ?: emptyList(),
        quality = p[QUALITY]?.let { runCatching { Quality.valueOf(it) }.getOrNull() } ?: Quality.STANDARD,
        preset = p[PRESET]?.let { runCatching { Preset.valueOf(it) }.getOrNull() } ?: Preset.BALANCED,
        telemetry = p[TELEMETRY] ?: false,
        nickname = p[NICKNAME] ?: "",
        roomCode = p[ROOM] ?: "",
        sawCaptureNote = p[SAW_NOTE] ?: false,
        insecure = p[INSECURE] ?: false,
        testSource = p[TEST_SOURCE] ?: false,
    )

    /** Saves run one at a time, each writing the newest prefs, so disk never ends on an older edit. */
    private val saves = Mutex()

    fun update(change: (Prefs) -> Prefs) {
        // Atomic: the broadcaster's thread (a room created) and the UI edit too.
        _prefs.update(change)
        scope.launch {
            saves.withLock { save(_prefs.value) }
        }
    }

    private suspend fun save(next: Prefs) {
        context.store.edit {
            it[RELAY] = next.relay
            it[SERVERS] = serversJson(next.servers)
            it[QUALITY] = next.quality.name
            it[PRESET] = next.preset.name
            it[TELEMETRY] = next.telemetry
            it[NICKNAME] = next.nickname
            it[ROOM] = next.roomCode
            it[SAW_NOTE] = next.sawCaptureNote
            it[INSECURE] = next.insecure
            it[TEST_SOURCE] = next.testSource
        }
    }

    /** The default fleet first, then the saved servers. */
    fun allServers(p: Prefs = prefs.value): List<Server> =
        listOf(Server(defaultRelay, "gawk")) + p.servers.filter { it.url != defaultRelay }

    fun server(url: String): Server = allServers().firstOrNull { it.url == url } ?: Server(url, hostOf(url))

    companion object {
        private val RELAY = stringPreferencesKey("relay")
        private val SERVERS = stringPreferencesKey("servers")
        private val QUALITY = stringPreferencesKey("quality")
        private val PRESET = stringPreferencesKey("preset")
        private val TELEMETRY = booleanPreferencesKey("telemetry")
        private val NICKNAME = stringPreferencesKey("nickname")
        private val ROOM = stringPreferencesKey("room")
        private val SAW_NOTE = booleanPreferencesKey("sawCaptureNote")
        private val INSECURE = booleanPreferencesKey("insecure")
        private val TEST_SOURCE = booleanPreferencesKey("testSource")

        @Volatile private var instance: AppSettings? = null

        fun get(context: Context): AppSettings =
            instance ?: synchronized(this) {
                instance ?: AppSettings(context.applicationContext).also { instance = it }
            }

        private fun parseServers(raw: String): List<Server> = runCatching {
            val a = JSONArray(raw)
            (0 until a.length()).map { i ->
                val o = a.getJSONObject(i)
                val pins = o.optJSONArray("certHashes")
                Server(
                    o.getString("url"),
                    o.optString("label"),
                    if (pins == null) emptyList() else (0 until pins.length()).map { pins.getString(it) },
                )
            }
        }.getOrDefault(emptyList())

        private fun serversJson(servers: List<Server>): String = JSONArray().apply {
            servers.forEach { s ->
                put(JSONObject().put("url", s.url).put("label", s.label).put("certHashes", JSONArray(s.certHashes)))
            }
        }.toString()
    }
}

/** A relay URL's host, for labels. */
fun hostOf(url: String): String = runCatching { java.net.URI(url).host }.getOrNull() ?: url
