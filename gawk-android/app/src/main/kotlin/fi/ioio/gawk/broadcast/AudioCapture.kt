package fi.ioio.gawk.broadcast

import android.Manifest
import android.annotation.SuppressLint
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioPlaybackCaptureConfiguration
import android.media.AudioRecord
import android.media.AudioTimestamp
import android.media.projection.MediaProjection
import android.util.Log
import uniffi.gawk_android_core.Broadcaster

/**
 * App audio by playback capture (docs/99 D12): what the device plays for
 * media, games and unknown usages, never the microphone (OD10). Apps that
 * opt out are silent; the core notices 5 s of digital silence and the live
 * status says "No app audio". The format comes from the stream
 * (`AudioRecord.format`), not from the request. Audio never fails a
 * broadcast: without the permission, or if the record won't start, the
 * broadcast is video-only.
 */
class AudioCapture(
    private val context: Context,
    private val projection: MediaProjection,
    private val broadcaster: Broadcaster,
) {
    @Volatile private var running = false
    private var thread: Thread? = null
    private var record: AudioRecord? = null

    @SuppressLint("MissingPermission")
    fun start(): Boolean {
        if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            return false
        }
        val config = AudioPlaybackCaptureConfiguration.Builder(projection)
            .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
            .addMatchingUsage(AudioAttributes.USAGE_GAME)
            .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
            .build()
        val format = AudioFormat.Builder()
            .setEncoding(AudioFormat.ENCODING_PCM_FLOAT)
            .setSampleRate(48_000)
            .setChannelMask(AudioFormat.CHANNEL_IN_STEREO)
            .build()
        val rec = runCatching {
            AudioRecord.Builder()
                .setAudioFormat(format)
                .setAudioPlaybackCaptureConfig(config)
                .setBufferSizeInBytes(48_000 * 2 * 4 / 5)
                .build()
        }.getOrElse {
            Log.w(TAG, "playback capture: $it")
            return false
        }
        if (rec.state != AudioRecord.STATE_INITIALIZED) {
            rec.release()
            return false
        }
        record = rec
        running = true
        thread = Thread({ loop(rec) }, "gawk-audio-capture").apply { start() }
        return true
    }

    private fun loop(rec: AudioRecord) {
        runCatching { rec.startRecording() }.onFailure {
            Log.w(TAG, "startRecording: $it")
            return
        }
        // D12: what arrived, not what was asked for.
        val rate = rec.format.sampleRate.takeIf { it > 0 } ?: 48_000
        val channels = rec.format.channelCount.coerceAtLeast(1)
        val buf = FloatArray(rate / 50 * channels) // 20 ms
        val ts = AudioTimestamp()
        var framesRead = 0L
        while (running) {
            val n = rec.read(buf, 0, buf.size, AudioRecord.READ_BLOCKING)
            if (n <= 0) {
                if (n < 0) break
                continue
            }
            val frames = n / channels
            // The monotonic time of this block's first frame (D9's one clock).
            val at = if (rec.getTimestamp(ts, AudioTimestamp.TIMEBASE_MONOTONIC) == AudioRecord.SUCCESS) {
                ts.nanoTime + (framesRead - ts.framePosition) * 1_000_000_000L / rate
            } else {
                System.nanoTime() - frames * 1_000_000_000L / rate
            }
            framesRead += frames
            if (!running) break
            broadcaster.pushAudio(floatBytes(buf, n), channels.toUInt(), rate.toUInt(), at)
        }
        runCatching { rec.stop() }
    }

    /**
     * Returns only once the capture thread has ended: the caller destroys
     * the broadcaster next, and a `pushAudio` after that would throw on a
     * plain thread. Stopping the recorder first ends a blocking read.
     */
    fun stop() {
        running = false
        record?.let { runCatching { it.stop() } }
        // The stop ends a blocking read; the bound is for a device whose
        // read ignores it (an ANR otherwise), and then the loop's
        // `running` check still keeps it from pushing.
        thread?.join(2_000)
        if (thread?.isAlive == true) Log.w(TAG, "playback capture: the read outlived stop()")
        thread = null
        record?.release()
        record = null
    }

    private companion object {
        const val TAG = "gawk"
    }
}

/** The first [n] samples as little-endian bytes, what `pushAudio` takes. */
fun floatBytes(samples: FloatArray, n: Int = samples.size): ByteArray {
    val out = java.nio.ByteBuffer.allocate(n * 4).order(java.nio.ByteOrder.LITTLE_ENDIAN)
    out.asFloatBuffer().put(samples, 0, n)
    return out.array()
}
