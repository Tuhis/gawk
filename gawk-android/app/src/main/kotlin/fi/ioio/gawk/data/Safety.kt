package fi.ioio.gawk.data

import android.content.Context
import java.io.File
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import uniffi.gawk_client.BlockEntry
import uniffi.gawk_client.RoomBlocks
import uniffi.gawk_client.RoomView
import uniffi.gawk_client.SafetyStore

/**
 * Report, block and the community rules (R100, docs/103 §5.4–§5.8): the
 * core's [SafetyStore] (blocks and the rules' acceptance, on this phone
 * only, D17), what Settings › Blocked lists, and the agreement asked before
 * the first watch, room or broadcast (D20). Main thread only.
 */
object Safety {
    private var store: SafetyStore? = null
    private val _blocks = MutableStateFlow<List<BlockEntry>>(emptyList())
    /** Every block, grouped by server, newest first. */
    val blocks: StateFlow<List<BlockEntry>> = _blocks.asStateFlow()
    private val _agreement = MutableStateFlow(false)
    /** D20: the rules are up, waiting for Agree or Not now. */
    val agreementShown: StateFlow<Boolean> = _agreement.asStateFlow()
    private var afterAgreeing: (() -> Unit)? = null

    /** Opens the store in the app's own files; once per process. */
    fun init(context: Context) {
        if (store == null) use(SafetyStore.open(File(context.filesDir, "safety.json").path))
    }

    /** Tests: a store that writes nothing. */
    fun use(s: SafetyStore) {
        store = s
        afterAgreeing = null
        _agreement.value = false
        _blocks.value = s.blocks()
    }

    private val s: SafetyStore get() = checkNotNull(store) { "Safety.init first" }

    // --- The agreement (D20) ---

    /** Runs [action] now once this version of the rules is agreed to; otherwise shows them first. */
    fun gate(action: () -> Unit) {
        if (s.needsRulesAgreement()) {
            afterAgreeing = action
            _agreement.value = true
        } else {
            action()
        }
    }

    fun agree() {
        s.acceptRules()
        _agreement.value = false
        val next = afterAgreeing
        afterAgreeing = null
        next?.invoke()
    }

    /** Not now: back to where the user was, nothing opened. */
    fun notNow() {
        afterAgreeing = null
        _agreement.value = false
    }

    // --- Blocks (D17, D18) ---

    fun blockStream(relay: String, broadcastId: String, label: String, roomCode: String = "") {
        s.blockStream(relay, broadcastId, label, roomCode)
        _blocks.value = s.blocks()
    }

    fun unblock(id: String) {
        s.unblock(id)
        _blocks.value = s.blocks()
    }

    fun unblockStream(relay: String, broadcastId: String) {
        s.blocksForStream(relay, broadcastId).forEach { s.unblock(it.id) }
        _blocks.value = s.blocks()
    }

    fun isStreamBlocked(relay: String, broadcastId: String): Boolean = s.isStreamBlocked(relay, broadcastId)

    /** D18 for a room, decided by the core from the roster. */
    fun roomBlocks(relay: String, room: RoomView): RoomBlocks = s.roomBlocks(relay, room)

    /** Debug builds only: the emulator tests start agreed, or at an older rules version. */
    fun applyDevExtras(agreed: Boolean) {
        if (agreed) s.acceptRules()
    }
}
