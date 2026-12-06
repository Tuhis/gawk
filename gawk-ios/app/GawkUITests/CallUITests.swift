import XCTest

/// R93 (docs/97 IV7, IV10–IV14): the call in the room player, on
/// `call-fixtures.sh`'s rooms — voice through a real bridge with a native
/// Mumble user speaking, and a camera — as the web's R91 has it: the lobby,
/// voice joined listening, Unmute, the stage, the bar's Leave and the
/// after-call screen, Share screen, and Start a call. Needs
/// `GAWK_UI_RELAY_URL` and `GAWK_UI_CALL_ROOM` (and
/// `GAWK_UI_CALL_STREAM_ROOM` for the faces over a stream).
///
/// The Simulator has no camera, so the app's camera runs its test pattern
/// (`CameraCapture`), and a shared screen is the debug build's test source.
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

    private func button(_ label: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label == %@", label)).firstMatch
    }

    /// Taps iOS's own permission alert's Allow, when it shows.
    private func allowSystemAlert() {
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        for label in ["Allow", "OK", "Allow While Using App"] {
            let b = springboard.buttons.matching(identifier: label).firstMatch
            if b.waitForExistence(timeout: 4) {
                b.tap()
                return
            }
        }
    }

    /// docs/95 §5.10: a call link looks first, then the lobby's Join call.
    private func openAndJoin(_ code: String, shotLobby: Bool = false) {
        openLink(UIEnv.link("gawk://room/\(code)"), in: app)
        XCTAssertTrue(element("call.lobby").waitForExistence(timeout: UIWait.media), "the lobby")
        XCTAssertTrue(element("lobby.who").waitForExistence(timeout: UIWait.step), "who is here")
        if shotLobby { shot("call-lobby", app) }
        app.buttons["lobby.join"].tap()
        XCTAssertTrue(element("call.self").waitForExistence(timeout: UIWait.media), "your corner circle")
    }

    /// docs/95 D6, D7, D9, OD3: in the call, listening at once; the others
    /// edge to edge — Mika (a native Mumble user) and Cam's camera — and you
    /// in the corner. Unmute opens the microphone; the microphone's
    /// settings say who can hear you; People has no Voice section; Leave
    /// lands on the after-call screen, and Rejoin goes straight back.
    func testTheLobbyListeningUnmuteAndLeave() throws {
        openAndJoin(try UIEnv.require("GAWK_UI_CALL_ROOM")[0], shotLobby: true)
        XCTAssertTrue(element("call.stage").waitForExistence(timeout: UIWait.media), "the people stage")
        XCTAssertTrue(labelled("Mika’s camera, off, Mumble").waitForExistence(timeout: UIWait.media), "Mika")
        XCTAssertTrue(labelled("Cam’s camera").waitForExistence(timeout: UIWait.media), "Cam's face")
        // Voice joined on the way in, listening (D6).
        XCTAssertTrue(element("call.unmute").waitForExistence(timeout: UIWait.media), "Unmute, listening")
        let status = element("call.status")
        XCTAssertTrue(status.waitForExistence(timeout: UIWait.step), "the listening line")
        XCTAssertEqual(status.label, "You’re listening. The others can’t hear you until you unmute.")
        XCTAssertTrue(
            labelled("Mika’s camera, off, Mumble, speaking").waitForExistence(timeout: UIWait.media),
            "Mika's speaking ring: her tone plays")
        // Cam's picture: the face's viewer dials once the view ticket is in.
        sleep(5)
        shot("call-stage", app)

        element("call.unmute").tap()
        allowSystemAlert()
        XCTAssertTrue(element("call.mic").waitForExistence(timeout: UIWait.media), "unmuted: the microphone toggle")
        shot("call-unmuted", app)

        element("call.micSettings").tap()
        XCTAssertTrue(element("mic.notice").waitForExistence(timeout: UIWait.step), "who can hear you")
        shot("call-mic-settings", app)
        app.buttons["Close"].firstMatch.tap()

        app.buttons["room.people"].tap()
        XCTAssertTrue(labelled("Mika").waitForExistence(timeout: UIWait.step), "People")
        XCTAssertFalse(element("people.voice.leave").exists, "no Voice section in a call")
        shot("call-people", app)
        app.buttons["Close"].firstMatch.tap()

        element("call.leave").tap()
        XCTAssertTrue(element("call.left").waitForExistence(timeout: UIWait.step), "the after-call screen")
        XCTAssertTrue(element("left.count").waitForExistence(timeout: UIWait.media), "who is still there")
        shot("call-left", app)
        app.buttons["left.rejoin"].tap()
        XCTAssertTrue(element("call.self").waitForExistence(timeout: UIWait.media), "back in, no lobby")
    }

    /// docs/97 D7: the camera button turns your camera on (the test pattern
    /// here): your corner circle shows it.
    func testTurnTheCameraOn() throws {
        openAndJoin(try UIEnv.require("GAWK_UI_CALL_ROOM")[0])
        XCTAssertTrue(element("call.camera").waitForExistence(timeout: UIWait.step))
        element("call.camera").tap()
        XCTAssertTrue(labelled("Your camera").waitForExistence(timeout: UIWait.media), "your face")
        let off = button("Turn camera off")
        XCTAssertTrue(off.waitForExistence(timeout: UIWait.media), "the camera is on")
        sleep(3)
        shot("call-camera-on", app)
        off.tap()
        XCTAssertTrue(button("Turn camera on").waitForExistence(timeout: UIWait.step))
    }

    /// docs/95 D8, OD19: one screen is big with the faces in a column
    /// beside it. Share screen (the test source) makes two: an upright phone
    /// shows one at a time with tabs and everyone below, your preview on
    /// your own screen (OD18).
    func testFacesOverAStreamAndShareScreen() throws {
        let room = try UIEnv.require("GAWK_UI_CALL_STREAM_ROOM")[0]
        openAndJoin(room)
        let count = element("room.streaming")
        expectation(for: NSPredicate(format: "label == %@", "1 streaming"), evaluatedWith: count)
        waitForExpectations(timeout: UIWait.media)
        XCTAssertTrue(element("call.faces").waitForExistence(timeout: UIWait.media), "the faces")
        XCTAssertTrue(labelled("Cam’s camera").waitForExistence(timeout: UIWait.media))
        sleep(3)
        shot("call-faces", app)

        element("call.share").tap()
        expectation(for: NSPredicate(format: "label == %@", "2 streaming"), evaluatedWith: count)
        waitForExpectations(timeout: UIWait.media)
        XCTAssertTrue(element("call.phoneScreens").waitForExistence(timeout: UIWait.media), "one screen at a time")
        XCTAssertTrue(button("Stop sharing").waitForExistence(timeout: UIWait.step))
        sleep(4)
        shot("call-share-phone", app)
        button("Stop sharing").tap()
        expectation(for: NSPredicate(format: "label == %@", "1 streaming"), evaluatedWith: count)
        waitForExpectations(timeout: UIWait.media)
    }

    /// docs/95 D2, §5.4: Start a call on the Watch tab opens a room with
    /// nobody in it but you: the invite card.
    func testStartACall() throws {
        let start = app.buttons["watch.startCall"]
        XCTAssertTrue(start.waitForExistence(timeout: UIWait.step), "Start a call")
        shot("watch-start-call", app)
        start.tap()
        XCTAssertTrue(element("call.invite").waitForExistence(timeout: UIWait.media), "the invite card")
        XCTAssertTrue(element("call.self").exists, "you, in the corner")
        sleep(2)
        shot("call-invite", app)
        element("call.leave").tap()
        XCTAssertTrue(element("call.left").waitForExistence(timeout: UIWait.step), "the after-call screen")
        app.buttons["left.close"].tap()
        XCTAssertTrue(start.waitForExistence(timeout: UIWait.step), "back on Watch")
    }
}
