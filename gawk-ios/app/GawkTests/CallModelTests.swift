import AVFoundation
import XCTest

@testable import Gawk

/// R94 (docs/98 D6): the faces a call shows dial once the room's view
/// ticket is in, whether they were wanted before it arrived or after.
@MainActor
final class CallModelTests: XCTestCase {
    private func call() -> CallModel {
        let c = CallModel()
        c.faceOptions = { id, ticket in
            ViewerOptions(
                relayUrl: "https://127.0.0.1:9", broadcastId: id, preset: .lowestLatency, insecure: true,
                certHashes: [], followOffers: false, cameraTicket: ticket)
        }
        return c
    }

    func testFacesWantedBeforeTheTicketDialWhenItArrives() {
        let c = call()
        defer { c.stop() }
        c.showFaces(["CAM234"])
        XCTAssertTrue(c.faceEngines.isEmpty, "no ticket yet: nothing to dial with")
        c.viewTicketChanged("ab01", freshSession: true)
        XCTAssertEqual(Set(c.faceEngines.keys), ["CAM234"], "the wanted face dials with the ticket")
        XCTAssertEqual(c.faceStates["CAM234"], .connecting)
    }

    func testAFaceNoLongerShownIsDropped() {
        let c = call()
        defer { c.stop() }
        c.viewTicketChanged("ab01", freshSession: true)
        c.showFaces(["CAM234", "CAM567"])
        XCTAssertEqual(c.faceEngines.count, 2)
        c.showFaces(["CAM567"])
        XCTAssertEqual(Set(c.faceEngines.keys), ["CAM567"])
    }

    /// PR #947 round 1: a room session started again (the PlayerCard's
    /// Retry, a relay switch) is a new watcher. The call's audio must play
    /// from and send to that one, not the stopped one it was first built on.
    func testAJoinAfterTheRoomRestartsUsesTheNewWatcher() async throws {
        initializeCore()
        let m = RoomPlayerModel(code: "CALL22", relayUrl: "https://127.0.0.1:9", insecure: true, nickname: "t")
        defer { m.stop() }
        m.start()
        let first = try XCTUnwrap(m.call.watcher)
        await m.call.join(listenOnly: true, withCamera: false)
        XCTAssertTrue((m.call.audioIO as AnyObject?) === first)

        m.stop()
        XCTAssertNil(m.call.audioIO, "the stopped session's audio is let go")
        m.start()
        let second = try XCTUnwrap(m.call.watcher)
        XCTAssertFalse(first === second)
        await m.call.join(listenOnly: true, withCamera: false)
        XCTAssertTrue((m.call.audioIO as AnyObject?) === second, "audio follows the new watcher")
    }

    private func status(_ phase: VoicePhase, session: UInt32) -> VoiceStatus {
        VoiceStatus(
            phase: phase, message: "", listenOnly: true, muted: false, deafened: false,
            serverMute: false, serverDeaf: false, suppressed: false, session: session)
    }

    private func member(_ session: UInt32, _ name: String) -> VoiceMember {
        VoiceMember(
            session: session, name: name, participantId: 0, native: true, selfMute: false, selfDeaf: false,
            serverMute: false, serverDeaf: false, suppressed: false, listening: false)
    }

    private func callRoom(voice: [VoiceMember] = []) -> RoomView {
        RoomView(
            code: "CALL22", displayName: "", participants: 2, tiles: [], people: [], yourId: 1, creator: false,
            dynamic: true, attachOk: true, voiceCapable: true, camerasCapable: true, voiceAvailable: true,
            voice: voice)
    }

    /// PR #947 round 2: the stopped watcher's Idle arrives after the new one
    /// started and is dropped, so `stop()` itself leaves voice idle and the
    /// camera off. The new session's first room picture then joins voice
    /// again (docs/95 D6) instead of leaving the old session's bar up.
    func testAStoppedCallStartsFreshAndTheNextRoomJoinsVoiceAgain() {
        initializeCore()
        let m = RoomPlayerModel(code: "CALL22", relayUrl: "https://127.0.0.1:9", insecure: true, nickname: "t")
        defer { m.stop() }
        m.start()
        m.call.voiceChanged(status(.connected, session: 3))
        XCTAssertTrue(m.call.inVoice)
        m.stop()
        XCTAssertEqual(m.call.voice.phase, .idle)
        XCTAssertEqual(m.call.camera.phase, .off)
        XCTAssertFalse(m.call.inVoice)
        m.start()
        m.call.roomChanged(callRoom())
        XCTAssertTrue(m.call.autoJoined, "voice joined again on the new session")
    }

    /// PR #947 rounds 2 and 3 (docs/98 D14): a volume remembered for a
    /// Mumble name reaches the playout for that person's session. The core
    /// keeps its gains for the watcher's life, so a session it has not been
    /// told about gets its gain sent even at 1, and a session that left is
    /// forgotten: Mumble hands its ID to the next person, who must not keep
    /// the last one's 50 %. The slider stores under the Mumble name, not
    /// the room nickname, which can change.
    func testRememberedVolumesFollowTheMumbleSession() {
        let name = "VolumeTest-\(UUID().uuidString)"
        UserDefaults.standard.set(0.5, forKey: "gawk.voice.volume.\(name)")
        defer { UserDefaults.standard.removeObject(forKey: "gawk.voice.volume.\(name)") }
        let c = CallModel()
        var applied: [UInt32: Float] = [:]
        var sends = 0
        c.applyGain = { applied[$0] = $1; sends += 1 }
        c.roomChanged(callRoom(voice: [member(5, name)]))
        XCTAssertEqual(sends, 0, "not in voice yet")
        c.voiceChanged(status(.connected, session: 3))
        XCTAssertEqual(applied, [5: 0.5])
        c.roomChanged(callRoom(voice: [member(5, name)]))
        c.voiceChanged(status(.connected, session: 4))
        XCTAssertEqual(sends, 1, "the core still has it: once is enough")

        // They leave; someone else gets session 5.
        let other = "VolumeOther-\(UUID().uuidString)"
        c.roomChanged(callRoom(voice: []))
        c.roomChanged(callRoom(voice: [member(5, other)]))
        XCTAssertEqual(applied[5], 1, "the newcomer on a reused ID plays at full volume")

        // The slider stores under the Mumble name of the session.
        c.setVolume(0.25, session: 5, name: "Room nickname")
        defer { UserDefaults.standard.removeObject(forKey: "gawk.voice.volume.\(other)") }
        XCTAssertEqual(c.volume(of: other), 0.25)
        XCTAssertEqual(c.volume(session: 5, name: "Room nickname"), 0.25)
        XCTAssertNil(UserDefaults.standard.object(forKey: "gawk.voice.volume.Room nickname"))
    }

    /// PR #947 round 3: the self view mirrors only the front camera, and
    /// the model, which the view observes, knows which one is in use.
    func testSwitchCameraFlipsTheObservedPosition() {
        let c = CallModel()
        XCTAssertEqual(c.cameraPosition, .front)
        c.switchCamera()
        XCTAssertEqual(c.cameraPosition, .back)
        c.switchCamera()
        XCTAssertEqual(c.cameraPosition, .front)
    }
}

/// PR #947 round 2 (docs/95 §5.9): a peek that keeps failing after it was
/// seen backs off between tries, and four refusals read as unavailable.
@MainActor
final class PeekModelTests: XCTestCase {
    func testAFailingPeekBacksOffAndGivesUp() {
        initializeCore()
        let p = PeekModel()
        defer { p.stop() }
        p.backoff = { _ in .seconds(60) }
        p.start(relay: "https://127.0.0.1:9", code: "CALL22", insecure: true, certHashes: [])
        XCTAssertEqual(p.dials, 1)
        let info = PeekInfo(ended: false, voice: true, cameras: true, count: 2, names: ["Aino"])
        p.peeked(info, generation: p.currentGeneration)
        XCTAssertEqual(p.state, .seen(info))
        p.closed(.lost, generation: p.currentGeneration)
        XCTAssertEqual(p.dials, 1, "no redial at once: it waits")
        for _ in 0..<3 { p.closed(.unavailable, generation: p.currentGeneration) }
        XCTAssertEqual(p.state, .unavailable, "four failures with no record between them")
        XCTAssertEqual(p.dials, 1)
    }
}
