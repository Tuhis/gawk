package fi.ioio.gawk.player

import android.view.Surface
import fi.ioio.gawk.core.NativeBridge
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import uniffi.gawk_client.H264Sample
import uniffi.gawk_client.Nv12Frame
import uniffi.gawk_client.PcmBlock
import uniffi.gawk_client.Preset
import uniffi.gawk_client.ReportCategory
import uniffi.gawk_client.ReportException
import uniffi.gawk_client.VideoSize
import uniffi.gawk_client.Viewer
import uniffi.gawk_client.ViewerListener
import uniffi.gawk_client.ViewerOptions
import uniffi.gawk_client.ViewerStats
import uniffi.gawk_client.ViewerStatus
import uniffi.gawk_client.offersReport

/** One watched stream's state, as the player draws it. */
data class ViewerUi(
    val status: ViewerStatus = ViewerStatus.Connecting,
    val stats: ViewerStats? = null,
    val unsupportedCodec: String? = null,
    /** The decoded picture's size, once known: the surface is letterboxed to it. */
    val videoSize: VideoSize? = null,
    /** R100 (docs/103 D19): the session's relay takes reports, so Report is offered. */
    val reportOffered: Boolean = false,
)

/**
 * One watched broadcast (docs/99 D15, D16): the shared Rust viewer, which
 * decodes every codec with MediaCodec straight to the [Surface] attached
 * here and plays audio through AAudio. Kotlin hears status and stats only;
 * the listener's four media methods are never called on Android and are
 * no-ops by design (D15: `ViewerListener` is a foreign trait shared with
 * Swift).
 */
class ViewerSession(
    relay: String,
    code: String,
    preset: Preset,
    insecure: Boolean,
    certHashes: List<String>,
) : AutoCloseable {
    private val _ui = MutableStateFlow(ViewerUi())
    val ui: StateFlow<ViewerUi> = _ui.asStateFlow()

    private val listener = object : ViewerListener {
        override fun onStatus(status: ViewerStatus) = _ui.update { it.copy(status = status) }
        // Stats come twice a second; the picture size rides along with them.
        override fun onStats(stats: ViewerStats) {
            // A Stats already in flight can arrive after close(); the
            // destroyed viewer can't be asked then.
            // R100: the relay's identity rides the session; the tick reads it.
            val (size, identity) = synchronized(this@ViewerSession) {
                if (closed) return else viewer.videoSize() to viewer.relayIdentity()
            }
            _ui.update { it.copy(stats = stats, videoSize = size, reportOffered = offersReport(identity)) }
        }
        override fun onUnsupportedCodec(codec: String) = _ui.update { it.copy(unsupportedCodec = codec) }
        override fun onH264(sample: H264Sample) {}
        override fun onNv12(frame: Nv12Frame) {}
        override fun onAudio(pcm: PcmBlock) {}
        override fun onFlush() {}
    }

    private val viewer: Viewer = Viewer.start(
        ViewerOptions(
            relayUrl = relay,
            broadcastId = code,
            preset = preset,
            insecure = insecure,
            certHashes = certHashes,
            followOffers = false,
            cameraTicket = "",
        ),
        listener,
    )

    /** Cached: a surface can go after [close] destroyed the viewer, and detaching by ID is then a no-op. */
    val id: Long = viewer.id().toLong()

    /** The player's surface arrived (a new SurfaceView, PiP keeps it). */
    fun attach(surface: Surface) = NativeBridge.attachSurface(id, surface)

    /** The surface went (background without PiP): decoding stops, audio carries on (D16). */
    fun detach() = NativeBridge.detachSurface(id)

    fun setPreset(preset: Preset) = viewer.setPreset(preset)

    /**
     * R100 (docs/103 D4): reports this stream on its session and waits for
     * the relay's ack, at most ten seconds. Blocking: off the main thread.
     * Throws when it wasn't acked.
     */
    fun report(category: ReportCategory, note: String) {
        val v = synchronized(this) { if (closed) null else viewer } ?: throw ReportException.NoAnswer()
        v.report(category, note)
    }

    private var closed = false

    @Synchronized
    override fun close() {
        if (closed) return
        closed = true
        viewer.stop()
        viewer.destroy()
    }
}
