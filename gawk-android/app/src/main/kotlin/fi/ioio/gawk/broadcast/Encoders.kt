package fi.ioio.gawk.broadcast

import android.media.MediaCodecInfo
import android.media.MediaCodecList
import android.os.Build
import fi.ioio.gawk.BuildConfig
import uniffi.gawk_android_core.EncoderDescription

/**
 * What `MediaCodecList` says about the `video/avc` encoders (docs/99 D10).
 * Facts only: which one runs, and how, is the Rust core's
 * `mediacodec_policy` (OD8: no Kotlin encoder policy). The NDK has no codec
 * list, which is why these cross at all.
 */
object Encoders {
    fun list(): List<EncoderDescription> =
        MediaCodecList(MediaCodecList.REGULAR_CODECS).codecInfos
            .filter { it.isEncoder && it.supportedTypes.any { t -> t.equals("video/avc", ignoreCase = true) } }
            .map { info ->
                val caps = info.getCapabilitiesForType("video/avc")
                EncoderDescription(
                    name = info.name,
                    hardware = info.isHardwareAccelerated,
                    cbr = caps.encoderCapabilities?.isBitrateModeSupported(
                        MediaCodecInfo.EncoderCapabilities.BITRATE_MODE_CBR,
                    ) == true,
                    profiles = caps.profileLevels.map { it.profile }.distinct(),
                )
            }

    /** An emulator (`ro.kernel.qemu`'s images): ranchu or goldfish hardware. */
    val isEmulator: Boolean
        get() = Build.HARDWARE.contains("ranchu") || Build.HARDWARE.contains("goldfish") ||
            Build.PRODUCT.startsWith("sdk_") || Build.FINGERPRINT.contains("generic")

    /** D10's phase E exception: a software encoder, on an emulator, in a debug build only. */
    val allowSoftware: Boolean get() = BuildConfig.DEBUG && isEmulator
}
