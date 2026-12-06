import XCTest

@testable import Gawk

/// docs/97 §3.6 (the web's R91 on iOS): a call's words and the stage that
/// arranges itself.
@MainActor
final class CallStageTests: XCTestCase {
    /// The web's `whoIsHere` cases (`lobbyCopy.test.ts`).
    func testWhoIsHereSaysUpToThreeNames() {
        XCTAssertEqual(CallCopy.whoIsHere(count: 0, names: []), "Nobody is here yet.")
        XCTAssertEqual(CallCopy.whoIsHere(count: 1, names: []), "1 person is here")
        XCTAssertEqual(CallCopy.whoIsHere(count: 4, names: []), "4 people are here")
        XCTAssertEqual(CallCopy.whoIsHere(count: 1, names: ["Aino"]), "Aino is here")
        XCTAssertEqual(CallCopy.whoIsHere(count: 2, names: ["Aino", "Kimmo"]), "Aino and Kimmo are here")
        XCTAssertEqual(
            CallCopy.whoIsHere(count: 3, names: ["Aino", "Kimmo", "Jussi"]), "Aino, Kimmo and Jussi are here")
        XCTAssertEqual(
            CallCopy.whoIsHere(count: 5, names: ["Aino", "Kimmo", "Jussi"]), "Aino, Kimmo and 3 others are here")
        XCTAssertEqual(CallCopy.whoIsHere(count: 2, names: ["Aino"]), "Aino and 1 other are here")
        XCTAssertEqual(CallCopy.whoIsHere(count: 3, names: ["", "Kimmo"]), "Kimmo and 2 others are here")
        XCTAssertEqual(CallCopy.stillThere(count: 0), "Nobody is in the call now.")
        XCTAssertEqual(CallCopy.stillThere(count: 1), "1 person is still there")
        XCTAssertEqual(CallCopy.stillThere(count: 5), "5 people are still there")
    }

    private func room(tiles: Int, cameras: Bool) -> RoomView {
        RoomView(
            code: "CALL22", displayName: "", participants: 2,
            tiles: (0..<tiles).map { RoomTile(broadcastId: "AAAAA\($0 + 2)", label: "s\($0)", live: true, viewerCount: 0) },
            people: [], yourId: 1, creator: false, dynamic: true, attachOk: true,
            voiceCapable: false, camerasCapable: cameras)
    }

    /// docs/95 D8: Focus with fewer than two screens; with two or more the
    /// remembered All screens (Fit) or One big (Focus); the phone's tabs
    /// page is Focus. A room without cameras keeps the layout picked.
    func testACallsStageArrangesItself() {
        let m = RoomPlayerModel(code: "CALL22", relayUrl: "https://127.0.0.1:9", insecure: true, nickname: "t")
        defer { m.stop() }
        m.setScreens(.all)
        m.apply(room(tiles: 1, cameras: true))
        XCTAssertEqual(m.layout, .focus, "one screen: big")
        m.apply(room(tiles: 3, cameras: true))
        XCTAssertEqual(m.layout, .fit, "several: All screens")
        m.setScreens(.one)
        XCTAssertEqual(m.layout, .focus, "One big")
        m.setScreens(.all)
        m.phoneTabs = true
        XCTAssertEqual(m.layout, .focus, "the phone's page shows one at a time")
        m.phoneTabs = false
        XCTAssertEqual(m.layout, .fit)

        let plain = RoomPlayerModel(code: "ROOM22", relayUrl: "https://127.0.0.1:9", insecure: true, nickname: "t")
        defer { plain.stop() }
        plain.layout = .grid
        plain.apply(room(tiles: 3, cameras: false))
        XCTAssertEqual(plain.layout, .grid, "no cameras: as before")
    }

    /// docs/95 D8: in All screens a tap on a screen makes it the big one.
    func testATapInAllScreensMakesThatScreenBig() {
        let m = RoomPlayerModel(code: "CALL22", relayUrl: "https://127.0.0.1:9", insecure: true, nickname: "t")
        defer { m.stop() }
        m.setScreens(.all)
        m.apply(room(tiles: 2, cameras: true))
        XCTAssertTrue(m.tap("AAAAA3"))
        XCTAssertEqual(m.layout, .focus)
        XCTAssertEqual(m.focused?.broadcastId, "AAAAA3")
        m.setScreens(.all)
    }
}
