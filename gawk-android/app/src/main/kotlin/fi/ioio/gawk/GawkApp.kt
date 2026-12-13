package fi.ioio.gawk

import android.app.Application
import fi.ioio.gawk.core.NativeBridge
import uniffi.gawk_android_core.initializeCore

class GawkApp : Application() {
    override fun onCreate() {
        super.onCreate()
        NativeBridge.init(this)
        initializeCore()
    }
}
