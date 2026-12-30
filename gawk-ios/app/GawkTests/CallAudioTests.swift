import AVFoundation
import XCTest

@testable import Gawk

/// docs/98 D1–D3: the call's audio engine.
final class CallAudioTests: XCTestCase {
    private struct Silent: VoiceIO {
        func voiceRender(frames: UInt32) -> [Float] { [Float](repeating: 0, count: Int(frames)) }
        func voicePushMic(samples: [Float]) {}
    }

    private struct Busy: Error {}

    /// PR #947 review: a start whose engine fails (the microphone held by a
    /// phone call) undoes the session hold, the source node and the input
    /// tap, so the Join retry the error invites starts clean instead of
    /// installing a second tap on bus 0, which AVAudioEngine traps on.
    func testAFailedStartUndoesItsSetUpSoARetryStartsClean() throws {
        for microphone in [false, true] {
            let audio = CallAudio(watcher: Silent())
            audio.startEngine = { _ in throw Busy() }
            XCTAssertThrowsError(try audio.start(microphone: microphone))
            XCTAssertFalse(CallAudioSession.isHeld, "microphone \(microphone): the session is let go")
            XCTAssertFalse(audio.hasSource, "microphone \(microphone): the source node is detached")
            XCTAssertThrowsError(try audio.start(microphone: microphone), "the retry runs the same way")
            XCTAssertFalse(CallAudioSession.isHeld)
            audio.stop()
        }
    }
}
