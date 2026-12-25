package fi.ioio.gawk

import android.app.Application
import fi.ioio.gawk.core.NativeBridge
import fi.ioio.gawk.data.Safety
import uniffi.gawk_android_core.initializeCore

class GawkApp : Application() {
    override fun onCreate() {
        super.onCreate()
        NativeBridge.init(this)
        initializeCore()
        // R100 (docs/103 D17, D20): blocks and the rules' agreement.
        Safety.init(this)
    }
}
