package fi.ioio.gawk.broadcast

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import android.view.Surface
import android.view.WindowManager
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import fi.ioio.gawk.MainActivity
import fi.ioio.gawk.R
import fi.ioio.gawk.core.NativeBridge
import fi.ioio.gawk.data.AppSettings
import uniffi.gawk_android_core.BroadcastStartException
import uniffi.gawk_android_core.Broadcaster
import uniffi.gawk_android_core.thermalQuality
import uniffi.gawk_client.BroadcastOptions
import uniffi.gawk_client.Quality
import uniffi.gawk_client.refusesIdentity

/**
 * The broadcast (docs/99 D9–D14), in a foreground service of type
 * `mediaProjection`: the projection's VirtualDisplay draws the whole display
 * into the Rust broadcaster's persistent input surface, playback capture
 * feeds its audio lane, and the notification carries the code and a Stop.
 *
 * Every way a broadcast ends goes through [stopBroadcast]: the app's Stop
 * (`end`: R78's 4014, viewers told now), the notification's Stop, the
 * status-bar chip or a revocation (`onStop`), and a terminal close. The
 * resume token stays stored for the grace (G12), and the next start, with
 * new consent (API 34 asks every session), reclaims the code with it (G6).
 */
class BroadcastService : Service() {
    private val main = Handler(Looper.getMainLooper())
    private var stopFallback: Runnable? = null
    private lateinit var settings: AppSettings
    private var projection: MediaProjection? = null
    private var display: VirtualDisplay? = null
    private var inputSurface: Surface? = null
    private var broadcaster: Broadcaster? = null
    private var audio: AudioCapture? = null
    private var synthetic: SyntheticSource? = null
    private var relay: String = ""
    private var quality: Quality = Quality.STANDARD
    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    private var thermalListener: PowerManager.OnThermalStatusChangedListener? = null
    private var pendingResize: Runnable? = null
    private var displaySize: Pair<Int, Int>? = null
    private var stopping = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        settings = AppSettings.get(this)
        channel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_START -> start(intent)
            ACTION_STOP -> stopBroadcast(endForViewers = false)
            ACTION_END -> stopBroadcast(endForViewers = true)
            ACTION_REPOST -> notifyLive()
        }
        return START_NOT_STICKY
    }

    private fun start(intent: Intent) {
        if (broadcaster != null) return
        val test = intent.getBooleanExtra(EXTRA_TEST_SOURCE, false)
        // Foreground first (D14), with the type the capture needs.
        val type = if (test) {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE
        } else {
            ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION
        }
        ServiceCompat.startForeground(this, NOTIFICATION_ID, notification("Going live…"), type)

        val prefs = settings.prefs.value
        relay = prefs.relay
        val server = settings.server(relay)
        // D11, D18: a metered network starts on Cellular.
        quality = if (metered()) Quality.CELLULAR else prefs.quality
        val (width, height) = displaySize()
        val identity = settings.secrets.identity(relay)
        val roomCode = intent.getStringExtra(EXTRA_ROOM) ?: prefs.roomCode
        val options = BroadcastOptions(
            relayUrl = relay,
            publishSecret = settings.secrets.publishSecret(relay),
            broadcastId = identity?.first.orEmpty(),
            resumeTokenHex = identity?.second.orEmpty(),
            quality = quality,
            roomCode = if (intent.getBooleanExtra(EXTRA_ROOM_NEW, false)) "" else roomCode,
            roomAttachSecret = intent.getStringExtra(EXTRA_ROOM_KEY).orEmpty(),
            nickname = prefs.nickname,
            insecure = prefs.insecure,
            telemetry = prefs.telemetry,
            captureSource = if (test) "test-source" else "media-projection",
            roomNew = intent.getBooleanExtra(EXTRA_ROOM_NEW, false),
            roomCreatorTokenHex = if (roomCode.isEmpty()) "" else settings.secrets.creatorToken(relay, roomCode),
            certHashes = server.certHashes,
            followOffers = false,
            wallHidden = false,
            roomVoice = false,
            roomCameras = false,
        )
        BroadcastController.starting()
        val listener = BroadcastController.session(
            onIdentity = { code, token -> settings.secrets.setIdentity(relay, code, token) },
            onRoomCreated = { code, token ->
                settings.secrets.setCreatorToken(relay, code, token)
                settings.update { it.copy(roomCode = code) }
            },
            onEnded = { status ->
                if (refusesIdentity(status)) settings.secrets.clearIdentity(relay)
                main.post { teardown() }
            },
        )
        val b = try {
            Broadcaster.start(options, Encoders.list(), Encoders.allowSoftware, width.toUInt(), height.toUInt(), listener)
        } catch (e: BroadcastStartException) {
            val reason = when (e) {
                is BroadcastStartException.NoEncoder -> e.reason
                is BroadcastStartException.Surface -> e.reason
            }
            BroadcastController.update { it.copy(phase = Phase.Ended(reason), failure = reason) }
            teardown()
            return
        }
        broadcaster = b
        val surface = NativeBridge.inputSurface(b.id().toLong())
        if (surface == null) {
            BroadcastController.update { it.copy(failure = "The encoder's input surface is missing.") }
            stopBroadcast(endForViewers = false)
            return
        }
        inputSurface = surface
        val size = b.plan(width.toUInt(), height.toUInt(), quality)
        if (test) {
            val id = b.id().toLong()
            synthetic = SyntheticSource(b, { NativeBridge.inputSurface(id) }, size.width.toInt(), size.height.toInt())
                .also { it.start() }
        } else {
            val data = intent.getParcelableExtra(EXTRA_RESULT_DATA, Intent::class.java)
            val code = intent.getIntExtra(EXTRA_RESULT_CODE, 0)
            val mgr = getSystemService(MediaProjectionManager::class.java)
            val p = data?.let { runCatching { mgr.getMediaProjection(code, it) }.getOrNull() }
            if (p == null) {
                BroadcastController.update { it.copy(failure = "Screen capture wasn't allowed.") }
                stopBroadcast(endForViewers = false)
                return
            }
            projection = p
            p.registerCallback(projectionCallback, main)
            val dpi = resources.displayMetrics.densityDpi
            // D9: the whole display, mirrored, into the persistent surface.
            display = p.createVirtualDisplay(
                "gawk", size.width.toInt(), size.height.toInt(), dpi,
                DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR, surface, null, main,
            )
            audio = AudioCapture(this, p, b).also { if (!it.start()) Log.i(TAG, "broadcasting video only") }
        }
        watchNetwork()
        watchThermals()
        main.post(tick)
    }

    private val projectionCallback = object : MediaProjection.Callback() {
        // G12: the system's Stop (the chip, the notification) or a revocation.
        override fun onStop() = stopBroadcast(endForViewers = false)

        // D11: a rotation is a resolution change, debounced 500 ms.
        override fun onCapturedContentResize(width: Int, height: Int) {
            pendingResize?.let(main::removeCallbacks)
            pendingResize = Runnable {
                val b = broadcaster ?: return@Runnable
                val size = b.displayResized(width.toUInt(), height.toUInt())
                displaySize = size.width.toInt() to size.height.toInt()
                display?.resize(size.width.toInt(), size.height.toInt(), resources.displayMetrics.densityDpi)
            }.also { main.postDelayed(it, 500) }
        }

        override fun onCapturedContentVisibilityChanged(isVisible: Boolean) {
            // D14: the display is captured, so this is logged only (V-1).
            Log.i(TAG, "captured content visible: $isVisible")
        }
    }

    /** Once a second: the live numbers, the notification, and the size a quality change asks for. */
    private val tick = object : Runnable {
        override fun run() {
            val b = broadcaster ?: return
            val counters = b.counters()
            BroadcastController.update {
                it.copy(
                    counters = counters,
                    audioState = b.audioState(),
                    noAppAudio = b.appAudioSilent(),
                    encoderName = b.encoderName(),
                )
            }
            val size = b.captureSize()
            val d = display
            if (size != null && d != null && displaySize != size.width.toInt() to size.height.toInt()) {
                displaySize = size.width.toInt() to size.height.toInt()
                d.resize(size.width.toInt(), size.height.toInt(), resources.displayMetrics.densityDpi)
            }
            notifyLive()
            main.postDelayed(this, 1_000)
        }
    }

    /** D18: a change of the default network reconnects with the token now. */
    private fun watchNetwork() {
        val cm = getSystemService(ConnectivityManager::class.java)
        var first = true
        var current: Network? = null
        val cb = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                if (first) {
                    first = false
                    current = network
                    return
                }
                if (network != current) {
                    current = network
                    broadcaster?.pathChanged()
                }
            }
        }
        cm.registerDefaultNetworkCallback(cb)
        networkCallback = cb
    }

    /** D11: heat steps down, never stops the broadcast. */
    private fun watchThermals() {
        val pm = getSystemService(PowerManager::class.java)
        val l = PowerManager.OnThermalStatusChangedListener { status ->
            val next = thermalQuality(status, quality) ?: return@OnThermalStatusChangedListener
            quality = next
            broadcaster?.setQuality(next)
            BroadcastController.update { it.copy(thermalNote = "Your phone is hot, so the broadcast went down to Cellular quality.") }
        }
        pm.addThermalStatusListener(mainExecutor, l)
        thermalListener = l
    }

    private fun metered(): Boolean {
        val cm = getSystemService(ConnectivityManager::class.java)
        val caps = cm.getNetworkCapabilities(cm.activeNetwork) ?: return false
        return !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)
    }

    /** The display's real size, as captured. */
    private fun displaySize(): Pair<Int, Int> {
        val b = getSystemService(WindowManager::class.java).maximumWindowMetrics.bounds
        return b.width() to b.height()
    }

    /** Ends the broadcast; the core's `Ended` tears the rest down. */
    private fun stopBroadcast(endForViewers: Boolean) {
        if (stopping) return
        stopping = true
        BroadcastController.update { if (it.active) it.copy(phase = Phase.Ending) else it }
        val b = broadcaster
        if (b == null) {
            teardown()
            return
        }
        if (endForViewers) b.end() else b.stop()
        // A core that never answers still lets the service go. Kept, so a
        // teardown that happened anyway cancels it: run later, it would
        // mark the next broadcast Ended.
        val fallback = Runnable { teardown() }
        stopFallback = fallback
        main.postDelayed(fallback, 5_000)
    }

    private fun teardown() {
        stopFallback?.let(main::removeCallbacks)
        stopFallback = null
        main.removeCallbacks(tick)
        pendingResize?.let(main::removeCallbacks)
        synthetic?.stop()
        synthetic = null
        audio?.stop()
        audio = null
        display?.release()
        display = null
        projection?.unregisterCallback(projectionCallback)
        projection?.stop()
        projection = null
        inputSurface?.release()
        inputSurface = null
        networkCallback?.let { getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(it) }
        networkCallback = null
        thermalListener?.let { getSystemService(PowerManager::class.java).removeThermalStatusListener(it) }
        thermalListener = null
        broadcaster?.destroy()
        broadcaster = null
        BroadcastController.update { if (it.phase is Phase.Ended) it else it.copy(phase = Phase.Ended(null)) }
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    override fun onDestroy() {
        stopFallback?.let(main::removeCallbacks)
        stopFallback = null
        if (broadcaster != null) {
            broadcaster?.stop()
            teardown()
        }
        super.onDestroy()
    }

    // --- The notification (D14) ----------------------------------------

    private fun channel() {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(
            NotificationChannel(CHANNEL, "Broadcast", NotificationManager.IMPORTANCE_LOW).apply {
                description = "Your code while you're live"
            },
        )
    }

    private fun notifyLive() {
        val ui = BroadcastController.ui.value
        val text = when {
            ui.phase is Phase.Resuming -> "Reconnecting…"
            ui.code != null -> "Live · code ${ui.code}"
            else -> "Going live…"
        }
        getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, notification(text))
    }

    private fun notification(text: String): Notification {
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE,
        )
        val stop = PendingIntent.getService(
            this, 1, Intent(this, BroadcastService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE,
        )
        // D14: on API 34 the user can swipe it away; a delete re-posts it,
        // so the code stays one pull-down away.
        val repost = PendingIntent.getService(
            this, 2, Intent(this, BroadcastService::class.java).setAction(ACTION_REPOST), PendingIntent.FLAG_IMMUTABLE,
        )
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_gawk)
            .setContentTitle("gawk")
            .setContentText(text)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(open)
            .setDeleteIntent(repost)
            .addAction(0, "Stop", stop)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .build()
    }

    companion object {
        private const val TAG = "gawk"
        private const val CHANNEL = "broadcast"
        private const val NOTIFICATION_ID = 1
        const val ACTION_START = "fi.ioio.gawk.broadcast.START"
        const val ACTION_STOP = "fi.ioio.gawk.broadcast.STOP"
        const val ACTION_END = "fi.ioio.gawk.broadcast.END"
        private const val ACTION_REPOST = "fi.ioio.gawk.broadcast.REPOST"
        const val EXTRA_RESULT_CODE = "resultCode"
        const val EXTRA_RESULT_DATA = "resultData"
        const val EXTRA_TEST_SOURCE = "testSource"
        const val EXTRA_ROOM = "room"
        const val EXTRA_ROOM_KEY = "roomKey"
        const val EXTRA_ROOM_NEW = "roomNew"

        /** After consent (the projection's result), or for the debug test source. */
        fun start(
            context: Context,
            resultCode: Int,
            data: Intent?,
            test: Boolean,
            roomNew: Boolean = false,
            roomKey: String = "",
        ) {
            val i = Intent(context, BroadcastService::class.java)
                .setAction(ACTION_START)
                .putExtra(EXTRA_RESULT_CODE, resultCode)
                .putExtra(EXTRA_RESULT_DATA, data)
                .putExtra(EXTRA_TEST_SOURCE, test)
                .putExtra(EXTRA_ROOM_NEW, roomNew)
                .putExtra(EXTRA_ROOM_KEY, roomKey)
            context.startForegroundService(i)
        }

        fun send(context: Context, action: String) {
            context.startService(Intent(context, BroadcastService::class.java).setAction(action))
        }
    }
}
