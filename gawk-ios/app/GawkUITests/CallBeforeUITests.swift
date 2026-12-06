import XCTest

/// The "before" of R91 (docs/95): the app as it was, in the call's rooms.
/// Screenshots only; this file lives on the comparison branch alone.
@MainActor
final class CallBeforeUITests: XCTestCase {
    func testTheCallRoomsBeforeTheCall() throws {
        let rooms = try UIEnv.require("GAWK_UI_RELAY_URL", "GAWK_UI_CALL_ROOM", "GAWK_UI_CALL_STREAM_ROOM")
        XCUIDevice.shared.orientation = .portrait
        let app = launchApp(extra: ["-gawkControlIdle", "60", "-gawkNickname", "Tester"])
        openLink(UIEnv.link("gawk://room/\(rooms[1])"), in: app)
        XCTAssertTrue(app.buttons["room.people"].waitForExistence(timeout: UIWait.media))
        sleep(5)
        shot("call-stage", app)
        app.buttons["room.people"].tap()
        sleep(2)
        shot("call-people-voice", app)
        app.buttons["Close"].firstMatch.tap()
        app.buttons["room.close"].tap()
        openLink(UIEnv.link("gawk://room/\(rooms[2])"), in: app)
        let count = app.descendants(matching: .any)["room.streaming"]
        expectation(for: NSPredicate(format: "label == %@", "1 streaming"), evaluatedWith: count)
        waitForExpectations(timeout: UIWait.media)
        sleep(5)
        shot("call-faces", app)
    }
}
