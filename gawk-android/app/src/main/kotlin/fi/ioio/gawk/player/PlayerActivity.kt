package fi.ioio.gawk.player

import android.app.PictureInPictureParams
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.os.Bundle
import android.util.Rational
import android.view.SurfaceHolder
import android.view.SurfaceView
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowBack
import androidx.compose.material.icons.filled.BarChart
import androidx.compose.material.icons.filled.PictureInPictureAlt
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import fi.ioio.gawk.data.AppSettings
import fi.ioio.gawk.data.Safety
import fi.ioio.gawk.ui.BlockDialog
import fi.ioio.gawk.ui.BlockRequest
import fi.ioio.gawk.ui.GawkTheme
import fi.ioio.gawk.ui.ReportDialog
import fi.ioio.gawk.ui.ReportRequest
import fi.ioio.gawk.ui.StreamSafetyMenu
import fi.ioio.gawk.ui.Tokens
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import uniffi.gawk_client.ReportCategory
import uniffi.gawk_client.ReportException
import uniffi.gawk_client.ReportSubject
import uniffi.gawk_client.RoomReportTarget
import uniffi.gawk_client.RoomTile
import uniffi.gawk_client.RoomView
import uniffi.gawk_client.RoomWatch
import uniffi.gawk_client.RoomWatchListener
import uniffi.gawk_client.ViewerEnd
import uniffi.gawk_client.ViewerStats
import uniffi.gawk_client.ViewerStatus

/**
 * The player (docs/99 D16, D17, D19): one stream, or a room's streams in a
 * grid with one in focus. Video is decoded in Rust straight onto each
 * tile's SurfaceView; going home enters Picture in Picture, which keeps the
 * surface, and a `mediaPlayback` service keeps the sound going with the
 * screen locked.
 */
class PlayerActivity : ComponentActivity() {
    private lateinit var settings: AppSettings
    private val sessions = mutableMapOf<String, ViewerSession>()
    private var room: RoomWatch? = null
    private val roomView = MutableStateFlow<RoomView?>(null)
    private val roomEnded = MutableStateFlow<String?>(null)
    private val inPip = MutableStateFlow(false)
    private lateinit var relay: String
    private var title = "gawk"

    /** What this player shows: a stream's code, or a room's. */
    private data class Target(val relay: String, val code: String, val room: String)
    private val target = MutableStateFlow<Target?>(null)
    /** Main thread only. */
    private var roomGen = 0L
    private val owner = PlaybackService.newOwner()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        settings = AppSettings.get(this)
        updatePip(16, 9)
        open(intent)
        setContent {
            GawkTheme {
                val t by target.collectAsState()
                // Keyed: a new link's screen starts afresh.
                t?.let { key(it) { if (it.room.isNotEmpty()) RoomScreen() else StreamScreen(it.code) } }
            }
        }
    }

    /**
     * singleTask: a second watch or room link while this player is open
     * (in PiP, say) arrives here, and replaces what it plays.
     */
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        // An intent that names nothing (the "Watching" notification) only
        // brings the player to the front.
        if (!intent.hasExtra(EXTRA_CODE) && !intent.hasExtra(EXTRA_ROOM)) return
        setIntent(intent)
        if (targetOf(intent) == target.value) return
        closeAll()
        open(intent)
    }

    private fun targetOf(intent: Intent) = Target(
        relay = intent.getStringExtra(EXTRA_RELAY) ?: settings.prefs.value.relay,
        code = intent.getStringExtra(EXTRA_CODE).orEmpty(),
        room = intent.getStringExtra(EXTRA_ROOM).orEmpty(),
    )

    private fun open(intent: Intent) {
        val t = targetOf(intent)
        val prefs = settings.prefs.value
        relay = t.relay
        val roomCode = t.room
        roomView.value = null
        roomEnded.value = null
        title = if (roomCode.isNotEmpty()) "Room $roomCode" else t.code
        // A room watch's queued callbacks can outlive it (a switch to
        // another room): only the current one's reach the screen. The
        // generation changes on the main thread (closeAll), and the
        // callbacks check it there too.
        val gen = roomGen
        if (roomCode.isNotEmpty()) {
            room = RoomWatch.start(
                relayUrl = relay,
                code = roomCode,
                nickname = prefs.nickname,
                insecure = prefs.insecure,
                listener = object : RoomWatchListener {
                    override fun onRoom(room: RoomView) {
                        runOnUiThread { if (gen == roomGen) roomView.value = room }
                    }

                    override fun onReconnecting(attempt: UInt) {}

                    override fun onEnded(reason: String) {
                        runOnUiThread { if (gen == roomGen) roomEnded.value = reason.ifEmpty { "The room is over." } }
                    }
                },
                certHashes = settings.server(relay).certHashes,
                creatorTokenHex = settings.secrets.creatorToken(relay, roomCode),
            )
        }
        PlaybackService.start(this, title, owner) { finish() }
        target.value = t
    }

    /** Every viewer and the room watch stop (a surface detached later is a no-op by ID). */
    private fun closeAll() {
        roomGen++
        sessions.values.forEach { it.close() }
        sessions.clear()
        room?.stop()
        room?.destroy()
        room = null
    }

    /** The viewer for [code], made once and shared by recompositions. */
    private fun session(code: String): ViewerSession = sessions.getOrPut(code) {
        val p = settings.prefs.value
        ViewerSession(relay, code, p.preset, p.insecure, settings.server(relay).certHashes)
    }

    private fun updatePip(w: Int, h: Int) {
        // D17: going home enters PiP; the stream's aspect, clamped to what
        // PiP allows.
        val ratio = Rational(w.coerceAtLeast(1), h.coerceAtLeast(1)).let {
            when {
                it.toFloat() > 2.39f -> Rational(239, 100)
                it.toFloat() < 1 / 2.39f -> Rational(100, 239)
                else -> it
            }
        }
        setPictureInPictureParams(
            PictureInPictureParams.Builder().setAspectRatio(ratio).setAutoEnterEnabled(true).build(),
        )
    }

    override fun onPictureInPictureModeChanged(isInPictureInPictureMode: Boolean, newConfig: Configuration) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig)
        inPip.value = isInPictureInPictureMode
    }

    override fun onDestroy() {
        closeAll()
        // Only while this player still owns it: a newer player may have
        // started it again since (a recreated activity).
        PlaybackService.stop(this, owner)
        super.onDestroy()
    }

    // --- One stream --------------------------------------------------------

    @Composable
    private fun StreamScreen(code: String) {
        // R100 (docs/103 D18): a blocked stream shows a card with Unblock
        // instead of playing.
        val blocks by Safety.blocks.collectAsState()
        val blocked = remember(blocks) { Safety.isStreamBlocked(relay, code) }
        if (blocked) {
            BlockedCard(close = { finish() }, unblock = { Safety.unblockStream(relay, code) })
        } else {
            Playing(code)
        }
    }

    @Composable
    private fun BlockedCard(close: () -> Unit, unblock: () -> Unit) {
        Box(Modifier.fillMaxSize().background(Color.Black), contentAlignment = Alignment.Center) {
            Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.testTag("player.card")) {
                Text("You blocked this stream", color = Tokens.text, fontSize = 17.sp)
                Row {
                    TextButton(onClick = close) { Text("Close") }
                    TextButton(onClick = unblock, modifier = Modifier.testTag("player.unblock")) { Text("Unblock") }
                }
            }
        }
    }

    /** R100 (docs/103 §5.4, §5.6): a stream's Report and Block, in a room or alone. */
    private fun streamReport(target: RoomReportTarget.Stream?, code: String, label: String, roomCode: String): ReportRequest {
        val watch = room
        val session = sessions[code]
        val send = fun(c: ReportCategory, n: String) {
            when {
                target != null -> (watch ?: throw ReportException.NoAnswer()).report(c, target, n)
                else -> (session ?: throw ReportException.NoAnswer()).report(c, n)
            }
        }
        return ReportRequest(ReportSubject.Stream, relay, send, streamBlock(code, label, roomCode))
    }

    private fun streamBlock(code: String, label: String, roomCode: String) = BlockRequest(relay, label) {
        Safety.blockStream(relay, code, label, roomCode)
        sessions.remove(code)?.close()
    }

    @Composable
    private fun Playing(code: String) {
        val s = remember { session(code) }
        val ui by s.ui.collectAsState()
        LaunchedEffect(ui.videoSize) {
            ui.videoSize?.let { updatePip(it.width.toInt(), it.height.toInt()) }
        }
        val pip by inPip.collectAsState()
        var chrome by remember { mutableStateOf(true) }
        var stats by remember { mutableStateOf(false) }
        var reporting by remember { mutableStateOf<ReportRequest?>(null) }
        var blocking by remember { mutableStateOf<BlockRequest?>(null) }
        reporting?.let { ReportDialog(it) { reporting = null } }
        blocking?.let { BlockDialog(it, close = { blocking = null }) }
        LaunchedEffect(chrome) {
            if (chrome) {
                delay(Tokens.CONTROL_IDLE_MS)
                chrome = false
            }
        }
        Box(
            Modifier.fillMaxSize().background(Color.Black)
                .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) { chrome = !chrome },
        ) {
            VideoSurface(s, Modifier.fillMaxSize())
            StatusOverlay(ui.status, ui.unsupportedCodec, code, Modifier.align(Alignment.Center))
            if (!pip) {
                AnimatedVisibility(chrome, enter = fadeIn(), exit = fadeOut(), modifier = Modifier.fillMaxSize()) {
                    Chrome(
                        title = code,
                        live = ui.status is ViewerStatus.Live,
                        onStats = { stats = !stats },
                        onReport = if (ui.reportOffered) ({ reporting = streamReport(null, code, "", "") }) else null,
                        onBlock = { blocking = streamBlock(code, "", "") },
                    )
                }
                if (stats) StatsSheet(ui.stats, Modifier.align(Alignment.BottomCenter))
            }
        }
    }

    @Composable
    private fun Chrome(title: String, live: Boolean, onStats: () -> Unit, onReport: (() -> Unit)?, onBlock: () -> Unit) {
        Box(Modifier.fillMaxSize().safeDrawingPadding()) {
            Row(
                Modifier.fillMaxWidth().padding(8.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                IconButton(onClick = { finish() }) {
                    Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Close", tint = Color.White)
                }
                Text(title, color = Color.White, fontSize = 16.sp, modifier = Modifier.weight(1f))
                if (live) {
                    Text(
                        "Live",
                        color = Tokens.text,
                        fontSize = 12.sp,
                        modifier = Modifier.background(Tokens.live, RoundedCornerShape(4.dp)).padding(horizontal = 6.dp, vertical = 2.dp),
                    )
                }
                IconButton(onClick = onStats) {
                    Icon(Icons.Filled.BarChart, contentDescription = "Stats", tint = Color.White)
                }
                IconButton(onClick = { enterPictureInPictureMode(PictureInPictureParams.Builder().build()) }) {
                    Icon(Icons.Filled.PictureInPictureAlt, contentDescription = "Picture in Picture", tint = Color.White)
                }
                StreamSafetyMenu("player", onReport, onBlock)
            }
        }
    }

    // --- A room (D19's grid and focus) ----------------------------------

    @Composable
    private fun RoomScreen() {
        val view by roomView.collectAsState()
        val ended by roomEnded.collectAsState()
        val pip by inPip.collectAsState()
        var focus by remember { mutableStateOf<String?>(null) }
        // R100 (docs/103 D18): a blocked stream is never subscribed.
        val allBlocks by Safety.blocks.collectAsState()
        val hidden = remember(view, allBlocks) { view?.let { Safety.roomBlocks(relay, it).streams.toSet() }.orEmpty() }
        val tiles = view?.tiles.orEmpty().filter { it.live && it.broadcastId !in hidden }.take(MAX_PLAYING_TILES)
        var reporting by remember { mutableStateOf<ReportRequest?>(null) }
        var blocking by remember { mutableStateOf<BlockRequest?>(null) }
        reporting?.let { ReportDialog(it) { reporting = null } }
        blocking?.let { BlockDialog(it, close = { blocking = null }) }
        val roomCode = view?.code.orEmpty()
        val offered = view?.takesReports == true
        val tileMenu: @Composable (RoomTile, Modifier) -> Unit = { tile, m ->
            StreamSafetyMenu(
                "room.tile.${tile.broadcastId}",
                onReport = if (offered) ({
                    reporting = streamReport(RoomReportTarget.Stream(tile.broadcastId), tile.broadcastId, tile.label, roomCode)
                }) else null,
                onBlock = { blocking = streamBlock(tile.broadcastId, tile.label, roomCode) },
                modifier = m,
            )
        }
        // Viewers for tiles that left the room stop.
        LaunchedEffect(tiles.map { it.broadcastId }) {
            val keep = tiles.map { it.broadcastId }.toSet()
            sessions.keys.filter { it !in keep }.forEach { sessions.remove(it)?.close() }
            if (focus != null && focus !in keep) focus = null
        }
        Box(Modifier.fillMaxSize().background(Color.Black)) {
            when {
                ended != null -> Message(ended!!, Modifier.align(Alignment.Center))
                view == null -> Message("Connecting…", Modifier.align(Alignment.Center))
                tiles.isEmpty() -> Message("No one is streaming in this room right now.", Modifier.align(Alignment.Center))
                focus != null || tiles.size == 1 || pip -> {
                    val id = focus ?: tiles.first().broadcastId
                    val tile = tiles.firstOrNull { it.broadcastId == id } ?: tiles.first()
                    Box(Modifier.fillMaxSize().clickable { if (tiles.size > 1) focus = null }) {
                        VideoSurface(session(tile.broadcastId), Modifier.fillMaxSize())
                        if (!pip) {
                            Label(tile.label, Modifier.align(Alignment.BottomStart).safeDrawingPadding().padding(12.dp))
                            tileMenu(tile, Modifier.align(Alignment.BottomEnd).safeDrawingPadding())
                        }
                    }
                }
                else -> LazyVerticalGrid(
                    columns = GridCells.Fixed(if (tiles.size <= 2) 1 else 2),
                    modifier = Modifier.fillMaxSize().safeDrawingPadding().padding(4.dp),
                    verticalArrangement = Arrangement.spacedBy(4.dp),
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    items(tiles, key = { it.broadcastId }) { tile ->
                        Box(Modifier.aspectRatio(16f / 9f).background(Color.Black).clickable { focus = tile.broadcastId }) {
                            VideoSurface(session(tile.broadcastId), Modifier.fillMaxSize())
                            Label(tile.label, Modifier.align(Alignment.BottomStart).padding(6.dp))
                            tileMenu(tile, Modifier.align(Alignment.TopEnd))
                        }
                    }
                }
            }
            if (!pip) {
                Row(Modifier.safeDrawingPadding().padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
                    IconButton(onClick = { finish() }) {
                        Icon(Icons.AutoMirrored.Filled.ArrowBack, contentDescription = "Close", tint = Color.White)
                    }
                    Text(
                        view?.displayName?.ifEmpty { null } ?: title,
                        color = Color.White,
                        fontSize = 16.sp,
                    )
                    Text("  ${view?.participants ?: 0} watching", color = Tokens.muted, fontSize = 13.sp)
                }
            }
        }
    }

    @Composable
    private fun Label(text: String, modifier: Modifier) {
        Text(
            text,
            color = Color.White,
            fontSize = 12.sp,
            modifier = modifier.background(Color(0x99000000), RoundedCornerShape(4.dp)).padding(horizontal = 6.dp, vertical = 2.dp),
        )
    }

    @Composable
    private fun Message(text: String, modifier: Modifier) {
        Text(text, color = Tokens.muted, fontSize = 15.sp, modifier = modifier.padding(24.dp))
    }

    /**
     * A SurfaceView whose surface is handed to the viewer's decoder by ID,
     * letterboxed to the picture's own size (MediaCodec scales a picture to
     * whatever surface it gets, so a surface the wrong shape stretches it).
     */
    @Composable
    private fun VideoSurface(session: ViewerSession, modifier: Modifier) {
        val ui by session.ui.collectAsState()
        val size = ui.videoSize
        Box(modifier, contentAlignment = Alignment.Center) {
            val fit = if (size != null && size.width > 0u && size.height > 0u) {
                Modifier.aspectRatio(size.width.toFloat() / size.height.toFloat())
            } else {
                Modifier.fillMaxSize()
            }
            Surface(session, fit)
        }
    }

    @Composable
    private fun Surface(session: ViewerSession, modifier: Modifier) {
        // Keyed: a factory runs once per view, so a call site whose session
        // changes (the focused room tile leaving) gets a new SurfaceView and
        // a surfaceCreated for the new session, not the old view.
        key(session) {
            val callback = remember {
                object : SurfaceHolder.Callback {
                    override fun surfaceCreated(holder: SurfaceHolder) = session.attach(holder.surface)
                    override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {}
                    override fun surfaceDestroyed(holder: SurfaceHolder) = session.detach()
                }
            }
            AndroidView(
                factory = { ctx -> SurfaceView(ctx).apply { holder.addCallback(callback) } },
                modifier = modifier,
            )
            DisposableEffect(Unit) {
                onDispose { session.detach() }
            }
        }
    }

    @Composable
    private fun StatusOverlay(status: ViewerStatus, unsupported: String?, code: String, modifier: Modifier) {
        val text = when {
            unsupported != null -> "This player can't play this stream's video format ($unsupported)."
            status is ViewerStatus.Connecting -> "Connecting to $code…"
            status is ViewerStatus.Reconnecting && status.draining -> "Stream server is updating"
            status is ViewerStatus.Reconnecting -> "Reconnecting · attempt ${status.attempt}"
            status is ViewerStatus.BroadcastStopped ->
                "The broadcaster stopped. Keep this open and the stream comes back if they start again on this code."
            status is ViewerStatus.Ended -> when (status.reason) {
                ViewerEnd.TERMINATED_BY_OPERATOR -> "Broadcast ended by a moderator."
                ViewerEnd.NOT_FOUND -> "No one is streaming at code $code right now."
                ViewerEnd.GAVE_UP -> "Lost the stream"
                else -> "The stream is over."
            }
            else -> null
        } ?: return
        Text(text, color = Tokens.text, fontSize = 15.sp, modifier = modifier.padding(24.dp))
    }

    @Composable
    private fun StatsSheet(stats: ViewerStats?, modifier: Modifier) {
        Column(
            modifier.fillMaxWidth().safeDrawingPadding().padding(12.dp)
                .background(Tokens.s1.copy(alpha = 0.92f), RoundedCornerShape(12.dp)).padding(16.dp),
        ) {
            Text("Stats", color = Tokens.text, fontSize = 16.sp)
            fun row(name: String, value: String) = name to value
            val rows = if (stats == null) {
                listOf(row("Playout delay", "Measuring…"))
            } else {
                listOf(
                    row("Playout delay", "%.0f ms".format(stats.offsetMs)),
                    row("Jitter", stats.jitterMs?.let { "%.1f ms".format(it) } ?: "Measuring…"),
                    row("Round trip", stats.rttMs?.let { "%.0f ms".format(it) } ?: "Measuring…"),
                    row("Frames", stats.framesCompleted.toString()),
                    row("Dropped", stats.framesDropped.toString()),
                    row("Recovered by parity", stats.framesRecoveredByParity.toString()),
                    row("Gap resyncs", stats.gapResyncs.toString()),
                    row("Drops to live", stats.dropsToLive.toString()),
                    row("Watching", stats.viewerCount?.toString() ?: "—"),
                )
            }
            rows.forEach { (k, v) ->
                Row(Modifier.fillMaxWidth().padding(top = 6.dp)) {
                    Text(k, color = Tokens.muted, fontSize = 13.sp, modifier = Modifier.weight(1f))
                    Text(v, color = Tokens.text, fontSize = 13.sp)
                }
            }
        }
    }

    companion object {
        private const val EXTRA_CODE = "code"
        private const val EXTRA_ROOM = "room"
        private const val EXTRA_RELAY = "relay"

        /** V-8 is open: at most four decoders at once, as iOS caps tiles. */
        private const val MAX_PLAYING_TILES = 4

        fun watch(context: Context, code: String, relay: String? = null) {
            context.startActivity(
                Intent(context, PlayerActivity::class.java).putExtra(EXTRA_CODE, code).putExtra(EXTRA_RELAY, relay),
            )
        }

        fun room(context: Context, code: String, relay: String? = null) {
            context.startActivity(
                Intent(context, PlayerActivity::class.java).putExtra(EXTRA_ROOM, code).putExtra(EXTRA_RELAY, relay),
            )
        }
    }
}
