package fi.ioio.gawk.ui

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeoutOrNull
import uniffi.gawk_client.RoomView
import uniffi.gawk_client.RoomWatch
import uniffi.gawk_client.RoomWatchListener

/** What a typed code turned out to be (docs/70 D4). */
enum class JoinTarget { Room, Broadcast }

/**
 * The web's `#/join` (`JoinResolver.tsx`), as the iOS app does it: a room
 * session is the probe. A room state means a room; a refusal or an end
 * means it isn't one; neither within the guard means the player too, which
 * says "Streamer offline" if it's nothing at all. The probe is stopped
 * before the answer is returned, and the screen it leads to opens its own
 * session.
 */
object JoinResolver {
    private const val GUARD_MS = 8_000L

    suspend fun resolve(relay: String, code: String, nickname: String, insecure: Boolean, certHashes: List<String>): JoinTarget {
        val answer = CompletableDeferred<Boolean>()
        val probe = RoomWatch.start(
            relayUrl = relay,
            code = code,
            nickname = nickname,
            insecure = insecure,
            listener = object : RoomWatchListener {
                override fun onRoom(room: RoomView) {
                    answer.complete(true)
                }

                override fun onReconnecting(attempt: UInt) {}

                override fun onEnded(reason: String) {
                    answer.complete(false)
                }
            },
            certHashes = certHashes,
        )
        return try {
            if (withTimeoutOrNull(GUARD_MS) { answer.await() } == true) JoinTarget.Room else JoinTarget.Broadcast
        } finally {
            probe.stop()
            probe.destroy()
        }
    }
}
