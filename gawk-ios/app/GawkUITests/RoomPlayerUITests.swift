import XCTest

/// The room player (docs/70 IX6) on `room-fixtures.sh`'s rooms: Grid at
/// five, the swap, Focus, People and the nickname, and an away stream.
/// Needs `GAWK_UI_RELAY_URL` and `GAWK_UI_ROOM_CODE` (and
/// `GAWK_UI_AWAY_ROOM` for the away card).
@MainActor
final class RoomPlayerUITests: XCTestCase {
    private var app: XCUIApplication!

    override func setUp() async throws {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
        _ = try UIEnv.require("GAWK_UI_RELAY_URL", "GAWK_UI_ROOM_CODE")
        app = launchApp(extra: ["-gawkControlIdle", "60", "-gawkNickname", "Tester"])
    }

    private func open(_ code: String, streams: Int) {
        openLink(UIEnv.link("gawk://room/\(code)"), in: app)
        let count = app.descendants(matching: .any)["room.streaming"]
        expectation(for: NSPredicate(format: "label == %@", "\(streams) streaming"), evaluatedWith: count)
        waitForExpectations(timeout: UIWait.media)
    }

    /// The first element whose label starts with `prefix` (rows combine
    /// their texts: "P1, Streaming").
    private func labelled(_ prefix: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", prefix)).firstMatch
    }

    /// Your own row, under `name` or the relay's numbered variant of it.
    private func yours(_ name: String) -> XCUIElement {
        app.descendants(matching: .any).matching(
            NSPredicate(format: "label BEGINSWITH %@ AND label CONTAINS '(you)'", name)).firstMatch
    }

    private var tiles: XCUIElementQuery {
        app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'room.tile.'"))
    }

    private func playing() -> [String] {
        tiles.allElementsBoundByIndex.filter { $0.label.hasSuffix(", playing") }.map(\.identifier)
    }

    /// D19: five streams in two columns, four playing; a tap on the paused
    /// one plays it and pauses the one that played longest.
    func testGridPlaysFourOfFive() throws {
        open(try UIEnv.require("GAWK_UI_ROOM_CODE")[0], streams: 5)
        XCTAssertEqual(tiles.count, 5)
        XCTAssertEqual(Set(tiles.allElementsBoundByIndex.map { $0.frame.minX }).count, 2, "two columns")
        let before = playing()
        XCTAssertEqual(before.count, 4, "four play at once")
        XCTAssertTrue(app.staticTexts["room.hint"].exists || app.descendants(matching: .any)["room.hint"].exists)
        shot("room-grid", app)

        let paused = try XCTUnwrap(tiles.allElementsBoundByIndex.first { $0.label.hasSuffix("Tap to play") })
        let pausedId = paused.identifier
        paused.tap()
        let after = playing()
        XCTAssertTrue(after.contains(pausedId), "the tapped one plays")
        XCTAssertFalse(after.contains(before[0]), "the oldest was paused")
        XCTAssertEqual(after.count, 4)
    }

    /// The grid never scrolls: every tile lies inside the window in both
    /// orientations, and the tiles keep 16:9 (the black around them is the
    /// letterbox).
    func testTheGridFitsTheScreen() throws {
        open(try UIEnv.require("GAWK_UI_ROOM_CODE")[0], streams: 5)
        for orientation in [UIDeviceOrientation.portrait, .landscapeLeft] {
            XCUIDevice.shared.orientation = orientation
            // The window's frame turns with the device, so it's read with
            // the tiles, not before the rotation lands.
            var seen = ""
            let fits = NSPredicate { _, _ in
                let window = self.app.windows.firstMatch.frame
                let frames = self.tiles.allElementsBoundByIndex.map(\.frame)
                seen = "window \(window), tiles \(frames)"
                return frames.count == 5 && frames.allSatisfy { window.insetBy(dx: -1, dy: -1).contains($0) }
            }
            let fitted = expectation(for: fits, evaluatedWith: nil)
            if XCTWaiter.wait(for: [fitted], timeout: UIWait.step) != .completed {
                shot("room-grid-overflow-\(orientation.rawValue)", app)
                XCTFail("\(orientation.rawValue): \(seen)")
            }
            for frame in tiles.allElementsBoundByIndex.map(\.frame) {
                XCTAssertEqual(frame.width / frame.height, 16 / 9, accuracy: 0.02, "\(orientation.rawValue): \(frame)")
            }
            XCTAssertFalse(app.scrollViews["room.grid"].exists, "the grid doesn't scroll")
            shot("room-grid-fits-\(orientation.rawValue)", app)
        }
        XCUIDevice.shared.orientation = .portrait
    }

    /// R83 Fit (docs/87): every tile inside the window at its stream's
    /// shape in both orientations, without scrolling, and it plays like
    /// Grid: four at once, no two tiles overlapping. gawk-devpub's fixtures
    /// are 320×240, so a playing tile turns 4:3 (Grid keeps 16:9 tiles and
    /// letterboxes them); the paused stream has never played, so it is 16:9.
    func testFitFitsTheScreen() throws {
        open(try UIEnv.require("GAWK_UI_ROOM_CODE")[0], streams: 5)
        app.buttons["room.layout.fit"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["room.fit"].waitForExistence(timeout: UIWait.step))
        for orientation in [UIDeviceOrientation.portrait, .landscapeLeft] {
            XCUIDevice.shared.orientation = orientation
            var seen = ""
            let fits = NSPredicate { _, _ in
                let window = self.app.windows.firstMatch.frame
                let all = self.tiles.allElementsBoundByIndex
                let frames = all.map(\.frame)
                let playing = all.filter { $0.label.hasSuffix(", playing") }.map(\.frame)
                let paused = all.filter { !$0.label.hasSuffix(", playing") }.map(\.frame)
                seen = "window \(window), tiles \(frames), playing \(playing)"
                let ratio = { (f: CGRect) in f.width / f.height }
                // No two tiles overlap (1 pt in from each edge).
                let apart = frames.indices.allSatisfy { i in
                    frames.indices.allSatisfy { j in
                        j <= i || !frames[i].insetBy(dx: 1, dy: 1).intersects(frames[j].insetBy(dx: 1, dy: 1))
                    }
                }
                return frames.count == 5
                    && frames.allSatisfy { window.insetBy(dx: -1, dy: -1).contains($0) }
                    && apart
                    && playing.count == 4 && paused.count == 1
                    && playing.allSatisfy { abs(ratio($0) - 4 / 3) < 0.03 }
                    // Never played (nothing taps before the loop): the 16:9
                    // default, not another stream's shape (D7, D12).
                    && paused.allSatisfy { abs(ratio($0) - 16 / 9) < 0.03 }
            }
            let fitted = expectation(for: fits, evaluatedWith: nil)
            if XCTWaiter.wait(for: [fitted], timeout: UIWait.step) != .completed {
                shot("room-fit-overflow-\(orientation.rawValue)", app)
                XCTFail("\(orientation.rawValue): \(seen)")
            }
            shot("room-fit-\(orientation.rawValue)", app)
        }
        XCUIDevice.shared.orientation = .portrait
        XCTAssertEqual(playing().count, 4, "Fit plays four, as Grid does")
    }

    /// A tap on the video brings the controls back, as a tap on the black
    /// around it does (the owner, review of #475). Proved by using one: a
    /// touch where Close is leaves the room, and hidden controls let it
    /// through to the grid. `isHittable` can't tell here: it reads the
    /// accessibility tree, which can say "no" for seconds after the
    /// controls are back on screen (CI, 2026-12-30).
    func testATapOnTheVideoShowsTheControls() throws {
        app.terminate()
        app = launchApp(extra: ["-gawkControlIdle", "8", "-gawkNickname", "Tester"])
        open(try UIEnv.require("GAWK_UI_ROOM_CODE")[0], streams: 5)
        let close = app.buttons["room.close"]
        let at = close.frame
        let playing = try XCTUnwrap(tiles.allElementsBoundByIndex.first { $0.label.hasSuffix(", playing") })
        XCTAssertTrue(wait(for: close, hittable: false, timeout: UIWait.step), "hidden after the idle time")
        playing.tap()
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: at.midX, dy: at.midY)).tap()
        XCTAssertTrue(close.waitForNonExistence(timeout: UIWait.step), "a tap on the video shows them, and Close closes")
        shot("room-tap-video", app)
    }

    /// D19: Focus shows the strip under the focused stream.
    func testFocusShowsTheStrip() throws {
        open(try UIEnv.require("GAWK_UI_ROOM_CODE")[0], streams: 5)
        app.buttons["room.layout.focus"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["room.strip"].waitForExistence(timeout: UIWait.step))
        XCTAssertEqual(playing().count, 1, "only the focused stream plays")
        shot("room-focus", app)
    }

    /// D20: People lists the room; Edit renames you in the room (the roster
    /// says so) and in Settings.
    func testPeopleAndANewNickname() throws {
        open(try UIEnv.require("GAWK_UI_ROOM_CODE")[0], streams: 5)
        app.buttons["room.people"].tap()
        // All the way out: the list is lazy, and rows below the fold
        // don't exist yet.
        XCTAssertTrue(labelled("P1").waitForExistence(timeout: UIWait.step))
        labelled("P1").swipeUp()
        // The relay keeps names unique, and an earlier test's "Tester" may
        // still be leaving: yours can come back as "Tester 2".
        XCTAssertTrue(yours("Tester").waitForExistence(timeout: UIWait.step), "your row")
        for n in ["P1", "P2", "P3", "P4", "P5"] {
            XCTAssertTrue(labelled(n).exists, n)
        }
        shot("room-people", app)
        app.buttons["people.edit"].tap()
        // An alert's field keeps no SwiftUI identifier.
        let field = app.alerts.textFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: UIWait.step), "the nickname alert")
        clearAndType("Kuusi", into: field)
        app.alerts.buttons["Save"].tap()
        XCTAssertTrue(yours("Kuusi").waitForExistence(timeout: UIWait.step), "the roster renamed you")
        app.buttons["Close"].firstMatch.tap()
        app.buttons["room.close"].tap()
        app.tabBars.buttons["Settings"].tap()
        XCTAssertEqual(app.textFields["settings.nickname"].value as? String, "Kuusi")
    }

    /// D19: an away stream shows its card.
    func testAnAwayStreamShowsItsCard() throws {
        let away = try UIEnv.require("GAWK_UI_AWAY_ROOM")[0]
        openLink(UIEnv.link("gawk://room/\(away)"), in: app)
        XCTAssertTrue(
            app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Mika, away'")).firstMatch
                .waitForExistence(timeout: UIWait.media))
        shot("room-away", app)
    }
}

extension XCTestCase {
    /// Replaces a field's text.
    @MainActor
    func clearAndType(_ text: String, into field: XCUIElement) {
        focus(field)
        let current = (field.value as? String) ?? ""
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: current.count) + text)
    }
}
