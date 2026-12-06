import XCTest

/// R91 (docs/95 IV7): the call in the room player, on `call-fixtures.sh`'s
/// rooms — voice through a real bridge with a native Mumble user speaking,
/// and a camera. Needs `GAWK_UI_RELAY_URL` and `GAWK_UI_CALL_ROOM` (and
/// `GAWK_UI_CALL_STREAM_ROOM` for the faces over a stream).
///
/// The Simulator has no camera, so the app's camera runs its test pattern
/// (`CameraCapture`), and voice is joined Listen only: a microphone would
/// stop the test at the system's permission prompt.
@MainActor
final class CallUITests: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() async throws {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        _ = try UIEnv.require("GAWK_UI_RELAY_URL", "GAWK_UI_CALL_ROOM")
        app = launchApp(extra: ["-gawkControlIdle", "60", "-gawkNickname", "Tester"])
    }

    private func element(_ id: String) -> XCUIElement {
        app.descendants(matching: .any)[id]
    }

    private func labelled(_ prefix: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", prefix)).firstMatch
    }

    private func open(_ code: String) {
        openLink(UIEnv.link("gawk://room/\(code)"), in: app)
        XCTAssertTrue(element("call.join").waitForExistence(timeout: UIWait.media), "the call bar's Join voice")
    }

    /// D10, D12: nothing streamed, so the call's people fill the stage —
    /// Mika (a native Mumble user) and Cam's camera — under the Join voice
    /// glass. Then the join sheet, Listen only, and the in-call controls,
    /// with Mika's speaking ring lit by her tone.
    func testTheCallStageJoinListenAndLeave() throws {
        open(try UIEnv.require("GAWK_UI_CALL_ROOM")[0])
        XCTAssertTrue(element("call.stage").waitForExistence(timeout: UIWait.media), "the people stage")
        XCTAssertTrue(labelled("Mika’s camera, off, Mumble").waitForExistence(timeout: UIWait.media), "Mika")
        // Cam's face plays once its viewer is live.
        XCTAssertTrue(labelled("Cam’s camera").waitForExistence(timeout: UIWait.media), "Cam's face")
        // Its picture: the face's viewer dials once the view ticket is in.
        sleep(8)
        shot("call-stage", app)

        element("call.join").tap()
        XCTAssertTrue(app.buttons["join.listen"].waitForExistence(timeout: UIWait.step), "the join sheet")
        shot("call-join-sheet", app)
        app.buttons["join.listen"].tap()
        XCTAssertTrue(element("call.leave").waitForExistence(timeout: UIWait.media), "in voice")
        XCTAssertTrue(element("call.listening").exists, "Listening only")
        // Mika's tone: her ring lights in the playout.
        XCTAssertTrue(
            labelled("Mika’s camera, off, Mumble, speaking").waitForExistence(timeout: UIWait.media),
            "Mika's speaking ring")
        shot("call-in-voice", app)

        app.buttons["room.people"].tap()
        XCTAssertTrue(element("people.voice.leave").waitForExistence(timeout: UIWait.step), "the voice section")
        shot("call-people-voice", app)
        app.buttons["Close"].firstMatch.tap()

        element("call.leave").tap()
        XCTAssertTrue(element("call.join").waitForExistence(timeout: UIWait.step), "out of voice")
    }

    /// D7, D11: the camera button turns your camera on (the test pattern
    /// here); the room lists it and your face shows the self view.
    func testTurnTheCameraOn() throws {
        open(try UIEnv.require("GAWK_UI_CALL_ROOM")[0])
        XCTAssertTrue(element("call.camera").waitForExistence(timeout: UIWait.step))
        element("call.camera").tap()
        XCTAssertTrue(labelled("Your camera").waitForExistence(timeout: UIWait.media), "your face")
        let off = app.buttons.matching(NSPredicate(format: "label == %@", "Turn camera off")).firstMatch
        XCTAssertTrue(off.waitForExistence(timeout: UIWait.media), "the camera is on")
        sleep(3)
        shot("call-camera-on", app)
        off.tap()
        XCTAssertTrue(
            app.buttons.matching(NSPredicate(format: "label == %@", "Turn camera on")).firstMatch
                .waitForExistence(timeout: UIWait.step))
    }

    /// D12: with a stream, the faces float in a column over it.
    func testFacesFloatOverAStream() throws {
        let room = try UIEnv.require("GAWK_UI_CALL_STREAM_ROOM")[0]
        openLink(UIEnv.link("gawk://room/\(room)"), in: app)
        let count = app.descendants(matching: .any)["room.streaming"]
        expectation(for: NSPredicate(format: "label == %@", "1 streaming"), evaluatedWith: count)
        waitForExpectations(timeout: UIWait.media)
        XCTAssertTrue(element("call.faces").waitForExistence(timeout: UIWait.media), "the faces")
        XCTAssertTrue(labelled("Cam’s camera").waitForExistence(timeout: UIWait.media))
        sleep(3)
        shot("call-faces", app)
        XCUIDevice.shared.orientation = .landscapeLeft
        sleep(2)
        shot("call-faces-landscape", app)
        XCUIDevice.shared.orientation = .portrait
    }
}
