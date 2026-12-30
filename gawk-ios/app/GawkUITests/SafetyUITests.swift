import XCTest

/// R100 RB6 (docs/103 §5.4–§5.8): the community rules' agreement, Settings'
/// Blocked, Contact and Community rules, and Report and Block on a stream.
/// The agreement and Settings need no relay; the player's need
/// `GAWK_UI_RELAY_URL` and `GAWK_UI_BROADCAST_ID`, and Report's sheet a
/// relay started with `-reports` (`GAWK_UI_REPORTS=1`).
@MainActor
final class SafetyUITests: XCTestCase {
    override func setUp() async throws {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
    }

    /// Join with a well-formed code: what the agreement gates first.
    private func join(_ app: XCUIApplication) {
        typeCode("K7XQ2M", in: app)
        app.buttons["watch.join"].tap()
    }

    /// Contrast is not judged on text running past `clippedAt`, the foot of
    /// a scroll view with a pinned panel under it: the auditor reads the
    /// part it can't see off the panel (CI, 2026-12-25: the rules' last
    /// line, "Contact:", above Agree). `AccessibilityUITests` exempts rows
    /// under a pinned button the same way.
    private func audit(_ app: XCUIApplication, _ screen: String, clippedAt: CGFloat? = nil) {
        do {
            try app.performAccessibilityAudit(for: .all.subtracting([.dynamicType, .textClipped])) { issue in
                if issue.auditType == .contrast, let clippedAt, let element = issue.element,
                    element.frame.maxY > clippedAt {
                    return true
                }
                print("AUDIT \(screen) [\(issue.auditType.rawValue)]: \(issue.compactDescription) | \(issue.detailedDescription) | \(issue.element?.label ?? "-") \(issue.element?.frame ?? .zero)")
                return false
            }
        } catch {
            XCTFail("\(screen): \(error)")
        }
    }

    /// D20: the rules come up before the first watch, with the
    /// zero-tolerance line above Agree; Not now keeps the user out; Agree
    /// is remembered; a new rules version asks again.
    func testTheAgreementComesOnceAndAgainOnANewVersion() {
        var app = launchApp(relay: false, agreed: false)
        join(app)
        let sheet = app.descendants(matching: .any)["rules.sheet"]
        XCTAssertTrue(sheet.waitForExistence(timeout: UIWait.step), "the rules before the first watch")
        XCTAssertEqual(
            app.staticTexts["rules.zeroTolerance"].label,
            "There is no tolerance for objectionable content or abusive users.")
        XCTAssertTrue(app.buttons["rules.agree"].exists)
        shot("rules-agreement", app)
        audit(app, "Community rules", clippedAt: app.descendants(matching: .any)["rules.text"].frame.maxY)

        app.buttons["rules.notNow"].tap()
        XCTAssertTrue(wait(for: sheet, hittable: false), "Not now closes the rules")
        XCTAssertFalse(app.buttons["player.close"].exists, "and nothing opened")
        XCTAssertFalse(app.descendants(matching: .any)["player.connecting"].exists)

        join(app)
        XCTAssertTrue(sheet.waitForExistence(timeout: UIWait.step), "asked again after Not now")
        app.buttons["rules.agree"].tap()
        XCTAssertTrue(wait(for: sheet, hittable: false), "Agree closes the rules")
        app.terminate()

        // Agreed: never asked again.
        app = launchApp(reset: false, relay: false, agreed: false)
        join(app)
        XCTAssertFalse(sheet.waitForExistence(timeout: 3), "agreed once is enough")
        app.terminate()

        // An older version agreed: asked again.
        app = launchApp(reset: false, relay: false, agreed: false, extra: ["-gawkRulesAccepted", "0"])
        join(app)
        XCTAssertTrue(sheet.waitForExistence(timeout: UIWait.step), "a new version asks again")
    }

    /// The agreement gates a broadcast too.
    func testTheAgreementComesBeforeTheFirstBroadcast() throws {
        let app = launchApp(relay: false, agreed: false, extra: ["-gawkTestSource"])
        app.tabBars.buttons["Broadcast"].tap()
        let goLive = app.buttons["broadcast.goLive"]
        XCTAssertTrue(goLive.waitForExistence(timeout: UIWait.step))
        guard goLive.isEnabled else { throw XCTSkip("no capture source on this runner") }
        goLive.tap()
        XCTAssertTrue(app.descendants(matching: .any)["rules.sheet"].waitForExistence(timeout: UIWait.step))
        app.buttons["rules.notNow"].tap()
        XCTAssertFalse(app.buttons["broadcast.end"].exists, "Not now starts nothing")
    }

    /// §5.8, D21: About has Community rules in the app and Contact as a
    /// mailto; Blocked lists nothing yet.
    func testSettingsHasBlockedContactAndTheRules() {
        let app = launchApp(relay: false)
        app.tabBars.buttons["Settings"].tap()
        // A Link, which XCUITest doesn't list as a button.
        let contact = app.descendants(matching: .any).matching(identifier: "settings.contact").firstMatch
        bringIntoView(contact, in: app)
        XCTAssertTrue(contact.label.contains("info@tuhismedia.fi"), contact.label)
        XCTAssertFalse(app.staticTexts["Terms of use"].exists, "the old row is gone")

        app.buttons["settings.rules"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["rules.text"].waitForExistence(timeout: UIWait.step))
        XCTAssertFalse(app.buttons["rules.agree"].exists, "read only here")
        shot("settings-rules", app)
        app.navigationBars.buttons.firstMatch.tap()

        let blocked = app.buttons["settings.blocked"]
        bringIntoView(blocked, in: app)
        blocked.tap()
        XCTAssertTrue(app.staticTexts["You haven't blocked anyone."].waitForExistence(timeout: UIWait.step))
        audit(app, "Blocked")
    }

    /// D18, D19: on a relay without `-reports` the player offers Block but
    /// no Report; Block shows the card, Unblock plays again, and the block
    /// was listed in Settings meanwhile.
    func testBlockAStreamWithoutReportOnARelayThatTakesNone() throws {
        let code = try UIEnv.require("GAWK_UI_RELAY_URL", "GAWK_UI_BROADCAST_ID")[1]
        if UIEnv.value("GAWK_UI_REPORTS") != nil { throw XCTSkip("this relay takes reports") }
        let app = launchApp(extra: ["-gawkControlIdle", "30"])
        openLink(UIEnv.link("gawk://watch/\(code)"), in: app)
        XCTAssertTrue(app.descendants(matching: .any)["player.live"].waitForExistence(timeout: UIWait.media))
        revealControls(app)
        // A menu's items keep their labels but not their identifiers, so
        // they're found by label and chosen through `choose`, like the
        // player's Stats: on a slow runner a tap on an item can be dropped
        // (CI, 2026-12-28: the sheet never came).
        let settings = app.buttons["player.settings"]
        openMenu(settings, showing: app.buttons["Block stream"])
        XCTAssertFalse(app.buttons["Report stream"].exists, "no Report without the bit")
        let confirm = app.buttons["block.confirm"]
        choose("Block stream", from: settings, in: app) { confirm.exists }
        XCTAssertTrue(app.staticTexts["Block this stream"].exists)
        shot("block-sheet", app)
        audit(app, "Block")
        confirm.tap()
        XCTAssertTrue(app.staticTexts["You blocked this stream"].waitForExistence(timeout: UIWait.step))
        app.buttons["player.unblock"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["player.live"].waitForExistence(timeout: UIWait.media))
    }

    /// §5.4 on a relay with `-reports`: a category, a note, Send, and the
    /// thank-you with Block.
    func testReportAStream() throws {
        let code = try UIEnv.require("GAWK_UI_RELAY_URL", "GAWK_UI_BROADCAST_ID", "GAWK_UI_REPORTS")[1]
        let app = launchApp(extra: ["-gawkControlIdle", "30"])
        openLink(UIEnv.link("gawk://watch/\(code)"), in: app)
        XCTAssertTrue(app.descendants(matching: .any)["player.live"].waitForExistence(timeout: UIWait.media))
        revealControls(app)
        let send = app.buttons["report.send"]
        choose("Report stream", from: app.buttons["player.settings"], in: app) { send.exists }
        XCTAssertFalse(send.isEnabled, "a category first")
        XCTAssertTrue(app.staticTexts["report.where"].label.hasPrefix("The operator of "))
        app.buttons["report.category.Spam or scam"].tap()
        enter("a scam link", into: app.textFields["report.note"])
        shot("report-sheet", app)
        audit(app, "Report")
        send.tap()
        XCTAssertTrue(app.staticTexts["report.thanks"].waitForExistence(timeout: UIWait.step))
        XCTAssertTrue(app.buttons["report.block"].exists, "the thank-you offers Block")
        app.buttons["report.done"].tap()
    }

    /// Scrolls the list until `element` can take a tap.
    private func bringIntoView(_ element: XCUIElement, in app: XCUIApplication) {
        for _ in 0..<8 where !canTap(element) {
            app.swipeUp()
        }
        XCTAssertTrue(canTap(element), "\(element)")
    }
}
