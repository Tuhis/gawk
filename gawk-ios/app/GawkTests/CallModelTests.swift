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
}
