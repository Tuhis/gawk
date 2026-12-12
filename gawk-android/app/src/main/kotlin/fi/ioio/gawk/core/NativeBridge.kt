package fi.ioio.gawk.core

import android.content.Context
import android.view.Surface

/**
 * The one hand-written JNI entry (docs/99 D8), beside the UniFFI bindings,
 * for what UniFFI can't carry: surfaces both ways, and the app [Context]
 * the certificate verifier needs before the first dial (D13). The Rust side
 * is `gawk-android/rust/crates/core/src/jni.rs`.
 */
object NativeBridge {
    init {
        System.loadLibrary("gawk_android_core")
    }

    /** The verifier's init; idempotent. */
    @JvmStatic external fun init(context: Context)

    /** A broadcaster's persistent input surface (D9), or null. */
    @JvmStatic external fun inputSurface(broadcasterId: Long): Surface?

    /** A player's surface for viewer [viewerId] (D15, D16). */
    @JvmStatic external fun attachSurface(viewerId: Long, surface: Surface)

    @JvmStatic external fun detachSurface(viewerId: Long)
}
