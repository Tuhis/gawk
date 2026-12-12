package fi.ioio.gawk.broadcast

import android.graphics.Color
import android.graphics.Paint
import android.view.Surface
import uniffi.gawk_android_core.Broadcaster
import kotlin.math.PI
import kotlin.math.sin

/**
 * D9's synthetic source, for phase E (debug builds only): a moving pattern
 * with a frame counter and the clock, drawn into the broadcaster's
 * persistent input surface with a software canvas (which, unlike a hardware
 * one, takes the buffer size the encoder in place asks for on every frame), and turned between
 * portrait and landscape on a timer (D11's rotation path), plus a tone fed
 * to the same audio lane. Everything from the encoder down is the real
 * pipeline.
 */
class SyntheticSource(
    private val broadcaster: Broadcaster,
    /** A new Surface over the persistent input surface (`NativeBridge.inputSurface`). */
    private val newSurface: () -> Surface?,
    private var width: Int,
    private var height: Int,
    private val rotateEveryMs: Long = 20_000,
) {
    @Volatile private var running = false
    private val threads = mutableListOf<Thread>()

    fun start() {
        running = true
        threads += Thread(::video, "gawk-test-video").apply { start() }
        threads += Thread(::audio, "gawk-test-audio").apply { start() }
    }

    fun stop() {
        running = false
        threads.forEach { it.join(500) }
        threads.clear()
    }

    private fun video() {
        val text = Paint().apply { color = Color.WHITE; textSize = 48f; isAntiAlias = true }
        val bar = Paint().apply { color = Color.rgb(0x6b, 0x8a, 0xfe) }
        val started = System.nanoTime()
        var frame = 0L
        // A Surface's hardware canvas keeps the buffer size it first saw;
        // after a turn a fresh one draws at the encoder's new size.
        var surface = newSurface() ?: return
        var lastTurn = System.currentTimeMillis()
        while (running) {
            val now = System.currentTimeMillis()
            if (rotateEveryMs > 0 && now - lastTurn >= rotateEveryMs) {
                lastTurn = now
                val turned = broadcaster.displayResized(height.toUInt(), width.toUInt())
                width = turned.width.toInt()
                height = turned.height.toInt()
                surface.release()
                surface = newSurface() ?: return
            }
            val canvas = runCatching { surface.lockCanvas(null) }.getOrNull()
            if (canvas == null) {
                Thread.sleep(16)
                continue
            }
            try {
                canvas.drawColor(Color.rgb(0x0a, 0x0b, 0x0d))
                val t = (System.nanoTime() - started) / 1e9
                val x = ((sin(t * 2 * PI / 4) + 1) / 2 * (canvas.width - 80)).toFloat()
                canvas.drawRect(x, 0f, x + 80f, canvas.height.toFloat(), bar)
                canvas.drawText("gawk test source", 40f, 120f, text)
                canvas.drawText("frame $frame", 40f, 190f, text)
                canvas.drawText("%.3f s".format(t), 40f, 260f, text)
                canvas.drawText("${canvas.width}×${canvas.height}", 40f, 330f, text)
            } finally {
                runCatching { surface.unlockCanvasAndPost(canvas) }
            }
            frame++
            Thread.sleep(16)
        }
        surface.release()
    }

    private fun audio() {
        val rate = 48_000
        val block = rate / 50
        var phase = 0.0
        var next = System.nanoTime()
        while (running) {
            val samples = FloatArray(block * 2)
            for (i in 0 until block) {
                val v = (sin(phase) * 0.2).toFloat()
                samples[2 * i] = v
                samples[2 * i + 1] = v
                phase += 2 * PI * 440 / rate
            }
            broadcaster.pushAudio(floatBytes(samples), 2u, rate.toUInt(), next)
            next += 20_000_000
            val wait = (next - System.nanoTime()) / 1_000_000
            if (wait > 0) Thread.sleep(wait)
        }
    }
}
