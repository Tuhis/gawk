package fi.ioio.gawk.broadcast

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import uniffi.gawk_client.BroadcastCounters
import uniffi.gawk_client.BroadcastListener
import uniffi.gawk_client.BroadcastRoomEvent
import uniffi.gawk_client.BroadcastStatus
import uniffi.gawk_client.RoomView
import uniffi.gawk_client.endReason

/** Where the broadcast is (docs/99 D14's states, as the UI shows them). */
sealed interface Phase {
    data object Idle : Phase
    data object Connecting : Phase
    data object Live : Phase
    data class Resuming(val attempt: Int) : Phase
    data object Ending : Phase
    data class Ended(val reason: String?) : Phase
}

/** A refused start or reclaim, for "Couldn't go live". */
data class Refusal(val status: Int?, val reason: String)

data class BroadcastUi(
    val phase: Phase = Phase.Idle,
    val code: String? = null,
    val joinLink: String? = null,
    val viewers: Int = 0,
    val counters: BroadcastCounters? = null,
    val audioState: String = "off",
    /** D12: 5 s of digital silence while capturing. */
    val noAppAudio: Boolean = false,
    val encoderName: String = "",
    val room: RoomView? = null,
    val roomAttached: Boolean = false,
    val roomNeedsKey: Boolean = false,
    /** A room event worth a line: detached, ended, refused. */
    val roomNote: String? = null,
    val failure: String? = null,
    val refusal: Refusal? = null,
    /** R40: the relay screens streams automatically. */
    val screening: Boolean = false,
    /** D11: the broadcast stepped down for heat. */
    val thermalNote: String? = null,
    /** The code of the last broadcast, for "Go live again". */
    val lastCode: String? = null,
) {
    val active: Boolean get() = phase != Phase.Idle && phase !is Phase.Ended
}

/**
 * The broadcast's state, process-wide: the service drives it, the
 * Broadcast tab and the notification read it. It is also the Rust core's
 * [BroadcastListener] (called on the broadcaster's thread).
 */
object BroadcastController {
    private val _ui = MutableStateFlow(BroadcastUi())
    val ui: StateFlow<BroadcastUi> = _ui.asStateFlow()

    /** Called by the core when the identity pairs up: store it for R17. */
    @Volatile var onIdentity: ((code: String, tokenHex: String) -> Unit)? = null
    @Volatile var onEnded: ((reclaimStatus: UShort?) -> Unit)? = null
    @Volatile var onRoomCreated: ((code: String, tokenHex: String) -> Unit)? = null

    fun update(change: (BroadcastUi) -> BroadcastUi) = _ui.update(change)

    fun starting() = _ui.update {
        BroadcastUi(phase = Phase.Connecting, lastCode = it.lastCode ?: it.code)
    }

    fun clearNotes() = _ui.update { it.copy(failure = null, refusal = null, roomNote = null) }

    val listener = object : BroadcastListener {
        override fun onStatus(status: BroadcastStatus) {
            when (status) {
                is BroadcastStatus.Connecting -> _ui.update { it.copy(phase = Phase.Connecting) }
                is BroadcastStatus.Live -> _ui.update {
                    it.copy(phase = Phase.Live, code = status.code, joinLink = status.joinLink, lastCode = status.code)
                }
                is BroadcastStatus.Resuming -> _ui.update { it.copy(phase = Phase.Resuming(status.attempt.toInt())) }
                is BroadcastStatus.Ended -> {
                    val reason = endReason(status.error, status.reclaimStatus)
                    _ui.update {
                        it.copy(
                            phase = Phase.Ended(reason),
                            // Refused before it ever went live: "Couldn't go live".
                            refusal = if (reason != null && it.phase == Phase.Connecting) {
                                Refusal(status.reclaimStatus?.toInt(), reason)
                            } else {
                                it.refusal
                            },
                        )
                    }
                    onEnded?.invoke(status.reclaimStatus)
                }
            }
        }

        override fun onIdentity(code: String, resumeTokenHex: String) {
            onIdentity?.invoke(code, resumeTokenHex)
        }

        override fun onViewerCount(count: UInt) = _ui.update { it.copy(viewers = count.toInt()) }

        override fun onRoomState(room: RoomView, attached: Boolean, needsKey: Boolean) = _ui.update {
            it.copy(room = room, roomAttached = attached, roomNeedsKey = needsKey)
        }

        override fun onRoomEvent(event: BroadcastRoomEvent) {
            when (event) {
                is BroadcastRoomEvent.Created -> onRoomCreated?.invoke(event.code, event.creatorTokenHex)
                is BroadcastRoomEvent.Attached -> _ui.update { it.copy(roomNote = null) }
                is BroadcastRoomEvent.Detached -> _ui.update {
                    it.copy(
                        roomNote = if (event.byCreator) "The room's creator removed your stream." else null,
                        room = if (event.byCreator) null else it.room,
                        roomAttached = false,
                    )
                }
                is BroadcastRoomEvent.Ended -> _ui.update {
                    it.copy(room = null, roomAttached = false, roomNote = event.reason.ifEmpty { "The room ended." })
                }
                is BroadcastRoomEvent.Rejected -> _ui.update { it.copy(roomNote = event.message.ifEmpty { event.reason }) }
                is BroadcastRoomEvent.Reconnecting -> {}
            }
        }

        override fun onFailure(text: String) = _ui.update { it.copy(failure = text) }

        override fun onRelayNotices(screening: Boolean) = _ui.update { it.copy(screening = screening) }
    }
}
