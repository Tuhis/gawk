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
}
