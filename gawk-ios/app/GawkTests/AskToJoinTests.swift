import XCTest

@testable import Gawk

/// R97 AJ8 (docs/100 §5.2–§5.6): the knock's states and words, the chime's
/// rule, the in-call queue, and the invite card's confirmation, mirroring
/// the web's `lobbyCopy.test.ts`, `KnockFlow` and the AJ7 unit cases.
@MainActor
final class AskToJoinTests: XCTestCase {
    private func room(
        askCapable: Bool = true, askToJoin: Bool = false, keeper: Bool = false, creator: Bool = true,
        dynamic: Bool = true, knocks: [Knocker] = []
    ) -> RoomView {
        RoomView(
            code: "K7XQ2P", displayName: "", participants: 1, tiles: [],
            people: [RoomPerson(id: 7, nickname: "Aino", streaming: false)], yourId: 7, creator: creator,
            dynamic: dynamic, attachOk: true, voiceCapable: false, camerasCapable: true,
            askCapable: askCapable, askToJoin: askToJoin, keeper: keeper, knocks: knocks)
    }

    private func knocker(_ id: UInt16, _ name: String) -> Knocker {
        Knocker(knockId: id, nickname: name, waitedSecs: 0, askedBefore: false)
    }

    private func info(_ phase: KnockPhase, answerable: Bool = true, pass: String = "", retry: UInt16 = 0) -> KnockInfo {
        KnockInfo(phase: phase, answerable: answerable, passHex: pass, retryAfterSecs: retry)
    }

    // MARK: The knock (§5.3)

    /// Each record has its card; a decline with no cooldown is "not in
    /// this call again", as on the web.
    func testEachKnockStateHasItsCard() {
        let now = Date(timeIntervalSince1970: 1000)
        XCTAssertEqual(KnockModel.state(for: info(.waiting), now: now), .waiting(answerable: true))
        XCTAssertEqual(
            KnockModel.state(for: info(.waiting, answerable: false), now: now), .waiting(answerable: false),
            "nobody inside can answer yet: still waiting")
        XCTAssertEqual(
            KnockModel.state(for: info(.declined, retry: 30), now: now),
            .declined(until: now.addingTimeInterval(30)))
        XCTAssertEqual(KnockModel.state(for: info(.declined, retry: 0), now: now), .refused)
        XCTAssertEqual(KnockModel.state(for: info(.expired), now: now), .expired)
        XCTAssertEqual(KnockModel.state(for: info(.ended), now: now), .ended)
        XCTAssertEqual(KnockModel.state(for: info(.refused), now: now), .refused)
        XCTAssertNil(KnockModel.state(for: info(.admitted, pass: "5a"), now: now), "the pass's, not a card's")
    }

    /// A knock refused before it began: 403 refused for now, 404 over,
    /// anything else can be asked again.
    func testARefusedKnockSaysWhy() {
        XCTAssertEqual(KnockModel.refused(status: 403, message: "x"), .refused)
        XCTAssertEqual(KnockModel.refused(status: 404, message: "x"), .ended)
        XCTAssertEqual(KnockModel.refused(status: 429, message: "busy"), .lost(message: "busy"))
    }

    /// Let in hands the pass over once and ends the knock: a late
    /// snapshot of the same knock changes nothing (D17: the room view
    /// mounts once).
    func testLetInHandsThePassOverOnce() {
        let k = KnockModel()
        var passes: [String] = []
        k.onAdmitted = { passes.append($0) }
        let gen = k.currentGeneration
        k.knocked(info(.waiting, answerable: false), generation: gen)
        XCTAssertEqual(k.state, .waiting(answerable: false))
        k.knocked(info(.admitted, pass: "5a5a"), generation: gen)
        k.knocked(info(.admitted, pass: "5a5a"), generation: gen)
        k.closed(.answered, generation: gen)
        XCTAssertEqual(passes, ["5a5a"])
        XCTAssertEqual(k.state, .idle)
    }

    /// 409: the call no longer asks, so it is joined as before.
    func testACallThatNoLongerAsksIsJoined() {
        let k = KnockModel()
        var joined = false
        k.onNotAsking = { joined = true }
        k.closed(.notAsking, generation: k.currentGeneration)
        XCTAssertTrue(joined)
    }

    /// A knock that dropped with no answer offers Ask again; a cancelled
    /// one hears nothing more.
    func testALostKnockOffersAskAgainAndCancelIsQuiet() {
        let k = KnockModel()
        let gen = k.currentGeneration
        k.knocked(info(.waiting), generation: gen)
        k.closed(.lost, generation: gen)
        XCTAssertEqual(k.state, .lost(message: nil))
        k.stop()
        k.knocked(info(.declined, retry: 30), generation: gen)
        XCTAssertEqual(k.state, .idle, "a stopped knock's late record is not shown")
    }

    func testTheKnocksWords() {
        XCTAssertEqual(CallCopy.knockWaitingLine(count: nil), "You join as soon as someone lets you in.")
        XCTAssertEqual(CallCopy.knockWaitingLine(count: 1), "1 person is here. You join as soon as they let you in.")
        XCTAssertEqual(
            CallCopy.knockWaitingLine(count: 3), "3 people are here. You join as soon as one of them lets you in.")
        XCTAssertEqual(CallCopy.askAgainLabel(secondsLeft: 0), "Ask again")
        XCTAssertEqual(CallCopy.askAgainLabel(secondsLeft: 29), "Ask again · 0:29")
        XCTAssertEqual(CallCopy.askAgainLabel(secondsLeft: 61), "Ask again · 1:01")
        XCTAssertTrue(CallCopy.removedBody(staticRoom: true).contains("room’s secret"))
        XCTAssertTrue(CallCopy.removedBody(staticRoom: false).contains("person who started it"))
        // OD5: a call that asks shows the count only.
        XCTAssertEqual(CallCopy.whoIsHere(count: 3, names: []), "3 people are here")
    }

    // MARK: Inside (§5.4, D16)

    /// The chime's rule: once per new knock ID, never again for it.
    func testANewKnockIsNewOnce() {
        var t = KnockTracker()
        XCTAssertEqual(t.arrived([knocker(3, "Mikko")]).map(\.knockId), [3])
        XCTAssertEqual(t.arrived([knocker(3, "Mikko")]).map(\.knockId), [])
        XCTAssertEqual(t.arrived([knocker(3, "Mikko"), knocker(5, "Sanna")]).map(\.knockId), [5])
        XCTAssertEqual(t.arrived([]).map(\.knockId), [])
        XCTAssertEqual(t.arrived([knocker(3, "Mikko")]).map(\.knockId), [], "never repeated for the same knock")
    }

    /// A knock chimes once, the queue folds, an answer hides its knock at
    /// once, and the queue that drops it lets go of the hiding.
    func testTheQueueChimesOnceAndHidesWhatYouAnswered() {
        let m = RoomPlayerModel(code: "K7XQ2P", relayUrl: "https://127.0.0.1:9", insecure: true, nickname: "Aino")
        var chimes = 0
        m.chime = { chimes += 1 }
        m.apply(room(askToJoin: true, knocks: [knocker(3, "Mikko")]))
        m.apply(room(askToJoin: true, knocks: [knocker(3, "Mikko"), knocker(5, "Sanna")]))
        XCTAssertEqual(chimes, 2, "one per new knock")
        XCTAssertEqual(m.waiting.map(\.knockId), [3, 5])
        m.letIn(3)
        XCTAssertEqual(m.waiting.map(\.knockId), [5], "hidden until the queue drops it")
        m.apply(room(askToJoin: true, knocks: [knocker(5, "Sanna")]))
        XCTAssertEqual(chimes, 2)
        m.letIn(0)
        XCTAssertTrue(m.waiting.isEmpty, "Let everyone in")
        m.askRefused(.letIn, gone: true)
        XCTAssertTrue(m.waiting.isEmpty, "Gone is quiet")
        XCTAssertNil(m.askNote)
    }

    /// The answer line names who answered; you are "You"; nobody is named
    /// for a cancel or an expiry.
    func testTheAnswerLine() {
        func a(_ outcome: KnockAnswerKind, by: String, you: Bool = false) -> KnockAnswered {
            KnockAnswered(knockId: 3, outcome: outcome, name: "Sanna", byId: 9, byName: by, byYou: you)
        }
        XCTAssertEqual(CallCopy.knockAnswerLine(a(.letIn, by: "Kimmo")), "Kimmo let Sanna in.")
        XCTAssertEqual(CallCopy.knockAnswerLine(a(.declined, by: "Kimmo")), "Kimmo declined Sanna.")
        XCTAssertEqual(CallCopy.knockAnswerLine(a(.letIn, by: "Aino", you: true)), "You let Sanna in.")
        XCTAssertNil(CallCopy.knockAnswerLine(a(.expired, by: "")))
        XCTAssertNil(CallCopy.knockAnswerLine(a(.cancelled, by: "")))
        XCTAssertEqual(CallCopy.waitedLabel(seconds: 12), "just now")
        XCTAssertEqual(CallCopy.waitedLabel(seconds: 150), "2 min")
        XCTAssertEqual(CallCopy.knocksWantToJoin(3), "3 people want to join")
    }

    /// D26: the switch's line names the secret in a static room.
    func testTheSwitchLineNamesTheSecretInAStaticRoom() {
        XCTAssertTrue(CallCopy.askSwitchLine(staticRoom: true).hasSuffix("Only people with the room’s secret can change this."))
        XCTAssertTrue(CallCopy.askSwitchLine(staticRoom: false).contains("Only you can change this."))
    }

    // MARK: The invite card (D15)

    /// Asked for and confirmed: the call asks. Asked for and the relay
    /// granted no ROOM_CAP_ASK, or its AskToJoin said off: say so, never
    /// imply it is closed. Not asked for: nothing.
    func testTheInviteCardSaysWhatTheRelayMadeOfIt() {
        XCTAssertEqual(
            CallCopy.inviteAskLine(requested: true, room: room(askToJoin: true, keeper: true)), CallCopy.inviteAskOn)
        XCTAssertEqual(
            CallCopy.inviteAskLine(requested: true, room: room(askCapable: false)), CallCopy.inviteAskUnsupported,
            "an older relay minted an open call")
        XCTAssertEqual(
            CallCopy.inviteAskLine(requested: true, room: room(askToJoin: false, keeper: true)),
            CallCopy.inviteAskUnsupported, "the relay said off")
        XCTAssertNil(
            CallCopy.inviteAskLine(requested: true, room: room(askToJoin: false, keeper: false)),
            "the AskToJoin event has not arrived yet")
        XCTAssertNil(CallCopy.inviteAskLine(requested: false, room: room(askCapable: false)))
    }

    /// OD1: the option starts unticked and is remembered on the device.
    func testStartACallsOptionIsUntickedAndRemembered() {
        let suite = "fi.ioio.gawk.tests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        XCTAssertFalse(AppSettings(defaults: defaults).callAsk)
        AppSettings(defaults: defaults).callAsk = true
        XCTAssertTrue(AppSettings(defaults: defaults).callAsk)
        defaults.removePersistentDomain(forName: suite)
    }

    /// The chime is a playable WAV.
    func testTheChimeIsAWav() {
        let d = KnockChime.wav()
        XCTAssertEqual(String(decoding: d.prefix(4), as: UTF8.self), "RIFF")
        XCTAssertGreaterThan(d.count, 44 + 1000)
    }
}
