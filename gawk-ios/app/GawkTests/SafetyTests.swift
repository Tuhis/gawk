@testable import Gawk
import XCTest

/// R100 RB6 (docs/103 §5.4–§5.8): the agreement's gate, what a block hides
/// in the room player, and Report's absence without the identity's bit.
/// The matching itself is the core's (`gawk-client`'s tests); these check
/// that the app applies it.
@MainActor
final class SafetyTests: XCTestCase {
    private let relay = "https://relay.example:4433"

    private func voice(_ session: UInt32, _ pid: UInt16, _ name: String) -> VoiceMember {
        VoiceMember(
            session: session, name: name, participantId: pid, native: pid == 0, selfMute: false, selfDeaf: false,
            serverMute: false, serverDeaf: false, suppressed: false, listening: false)
    }

    /// Mika (7) streams K7XQ2M with camera CAM777 and is in voice; Sam (8)
    /// is you.
    private func room(takesReports: Bool = false, snapshotId: UInt64 = 0) -> RoomView {
        RoomView(
            code: "QX7P2K", displayName: "", participants: 2,
            tiles: [
                RoomTile(broadcastId: "K7XQ2M", label: "Mika", live: true, viewerCount: 1),
                RoomTile(broadcastId: "S8S8S8", label: "Sam", live: true, viewerCount: 1),
            ],
            people: [
                RoomPerson(id: 7, nickname: "Mika", streaming: true),
                RoomPerson(id: 8, nickname: "Sam", streaming: true),
            ],
            yourId: 8, creator: false, dynamic: true, attachOk: true, voiceCapable: true, camerasCapable: true,
            voiceAvailable: true, voice: [voice(41, 7, "Mika"), voice(42, 8, "Sam")],
            cameras: [RoomCameraInfo(participantId: 7, broadcastId: "CAM777", live: true)],
            streamOwners: [
                StreamOwner(broadcastId: "K7XQ2M", participantId: 7),
                StreamOwner(broadcastId: "S8S8S8", participantId: 8),
            ],
            takesReports: takesReports, snapshotId: snapshotId)
    }

    /// `room()` in snapshot `id` with Mika renamed Mikko.
    private func renamed(_ id: UInt64) -> RoomView {
        var r = room(snapshotId: id)
        r.people[0].nickname = "Mikko"
        r.voice[0] = voice(41, 7, "Mikko")
        return r
    }

    /// Review of #1114, round 2: the core follows a blocked person's rename
    /// while the room is shown, and Settings › Blocked shows the new name.
    func testBlockedListShowsAFollowedRename() {
        let safety = Safety(store: SafetyStore.inMemory())
        safety.blockPerson(relay: relay, room: room(snapshotId: 5), participantId: 7)
        _ = safety.roomBlocks(relay: relay, room: room(snapshotId: 5))
        _ = safety.roomBlocks(relay: relay, room: renamed(5))
        XCTAssertEqual(safety.blocks.map(\.nickname), ["Mikko"])
    }

    /// Review of #1114, round 2: Block confirmed after the room started
    /// again (a new snapshot) blocks the person the sheet named, from the
    /// view it opened with, not whoever has their ID now; in the same
    /// snapshot it takes the current view, so a rename is followed.
    func testBlockConfirmedAfterANewSnapshotBlocksWhoTheSheetNamed() {
        // Left meanwhile, in the same snapshot: the opening view's Mika.
        var left = room(snapshotId: 5)
        left.people.removeAll { $0.id == 7 }
        left.voice.removeAll { $0.participantId == 7 }
        for (now, want) in [(renamed(6), "Mika"), (renamed(5), "Mikko"), (left, "Mika")] {
            let safety = Safety(store: SafetyStore.inMemory())
            let model = RoomPlayerModel(code: "QX7P2K", relayUrl: relay, insecure: true, nickname: "Sam")
            defer { model.stop() }
            model.apply(room(snapshotId: 5))
            let request = model.blockRequest(participant: 7, name: "Mika", safety: safety)
            model.apply(now)
            request.confirm()
            XCTAssertEqual(safety.blocks.map(\.nickname), [want], "\(now.snapshotId), \(now.people.map(\.nickname))")
            XCTAssertEqual(safety.blocks.first?.broadcastIds.contains("CAM777"), true, "the streams the sheet saw")
        }
    }

    /// #1158: a person report carries only the participant ID, which a new
    /// snapshot (the room on another pod) may have given to someone else.
    /// Opened before one and sent after, it sends nothing (the sheet shows
    /// it couldn't be sent); a rename in the same snapshot still sends.
    /// The model has no session here, so "still sends" is the session's
    /// own NoAnswer, not the stale-snapshot refusal.
    func testAPersonReportIsNotSentAcrossANewSnapshot() {
        for (now, refused) in [(renamed(6), true), (renamed(5), false)] {
            let model = RoomPlayerModel(code: "QX7P2K", relayUrl: relay, insecure: true, nickname: "Sam")
            defer { model.stop() }
            model.apply(room(takesReports: true, snapshotId: 5))
            let request = model.reportRequest(participant: 7, name: "Mika", safety: Safety(store: SafetyStore.inMemory()))
            model.apply(now)
            XCTAssertThrowsError(try request.send(.harassment, "")) { error in
                XCTAssertEqual(error is RoomChangedSinceOpened, refused, "snapshot \(now.snapshotId): \(error)")
            }
        }
    }

    /// D20: the gate runs the action at once once agreed; before that it
    /// shows the rules, Agree runs it and Not now drops it.
    func testTheGateAsksOnceAndNotNowDropsTheAction() {
        let safety = Safety(store: SafetyStore.inMemory())
        var ran = 0
        safety.gate { ran += 1 }
        XCTAssertTrue(safety.agreementShown)
        XCTAssertEqual(ran, 0)
        safety.notNow()
        XCTAssertFalse(safety.agreementShown)
        XCTAssertEqual(ran, 0, "Not now returns without opening anything")

        safety.gate { ran += 1 }
        safety.agree()
        XCTAssertEqual(ran, 1)
        safety.gate { ran += 1 }
        XCTAssertFalse(safety.agreementShown, "agreed once")
        XCTAssertEqual(ran, 2)
    }

    /// The router opens nothing until the gate lets it.
    func testTheRouterWaitsForTheAgreement() {
        let safety = Safety(store: SafetyStore.inMemory())
        let router = AppRouter()
        router.gate = { safety.gate($0) }
        router.open(.player(code: "K7XQ2M", relay: nil))
        XCTAssertNil(router.screen)
        XCTAssertTrue(safety.agreementShown)
        safety.agree()
        XCTAssertEqual(router.screen, .player(code: "K7XQ2M", relay: nil))
    }

    /// D18: a blocked person's stream is not subscribed, their camera not
    /// dialled, their voice muted, and they leave the stage; People keeps
    /// them, collapsed.
    func testABlockedPersonIsHiddenFromTheRoom() {
        let safety = Safety(store: SafetyStore.inMemory())
        safety.blockPerson(relay: relay, room: room(), participantId: 7)
        let blocks = safety.roomBlocks(relay: relay, room: room())
        XCTAssertEqual(blocks.people, [7])
        XCTAssertEqual(blocks.voiceSessions, [41])
        let shown = RoomPlayerModel.hiding(blocks, in: room())
        XCTAssertEqual(shown.tiles.map(\.broadcastId), ["S8S8S8"])
        XCTAssertTrue(shown.cameras.isEmpty)
        XCTAssertEqual(shown.voice.map(\.session), [42])
        XCTAssertEqual(shown.streamOwners.map(\.participantId), [8])
        XCTAssertEqual(shown.people.map(\.id), [7, 8], "People shows them collapsed")

        let call = CallModel()
        call.hiddenPeople = Set(blocks.people)
        XCTAssertFalse(call.stagePeople(in: shown).contains { $0.participantId == 7 }, "not on the stage")
        XCTAssertNotNil(safety.block(for: 7, relay: relay, room: room()))

        safety.unblock(safety.blocks[0].id)
        XCTAssertEqual(RoomPlayerModel.hiding(safety.roomBlocks(relay: relay, room: room()), in: room()), room())
    }

    /// A stream block takes the tile and nothing else.
    func testAStreamBlockHidesOnlyTheStream() {
        let safety = Safety(store: SafetyStore.inMemory())
        safety.blockStream(relay: relay, broadcastId: "K7XQ2M", label: "Mika", roomCode: "QX7P2K")
        let shown = RoomPlayerModel.hiding(safety.roomBlocks(relay: relay, room: room()), in: room())
        XCTAssertEqual(shown.tiles.map(\.broadcastId), ["S8S8S8"])
        XCTAssertEqual(shown.cameras.count, 1)
        XCTAssertEqual(shown.voice.count, 2)
        XCTAssertTrue(safety.isStreamBlocked(relay: relay, broadcastId: "K7XQ2M"))
        safety.unblockStream(relay: relay, broadcastId: "K7XQ2M")
        XCTAssertFalse(safety.isStreamBlocked(relay: relay, broadcastId: "K7XQ2M"))
    }

    /// D19: Report only where the session's identity has the bit.
    func testReportIsOfferedOnlyWithTheBit() {
        XCTAssertFalse(offersReport(identity: nil))
        XCTAssertFalse(offersReport(identity: SessionIdentity(takesReports: false, termsUrl: nil)))
        XCTAssertTrue(offersReport(identity: SessionIdentity(takesReports: true, termsUrl: nil)))
        let model = RoomPlayerModel(code: "QX7P2K", relayUrl: relay, insecure: false, nickname: "Sam")
        XCTAssertFalse(model.reportOffered, "no room yet")
        model.apply(room(takesReports: false))
        XCTAssertFalse(model.reportOffered)
        XCTAssertFalse(model.call.reportOffered)
        model.apply(room(takesReports: true))
        XCTAssertTrue(model.reportOffered)
        XCTAssertTrue(model.call.reportOffered)
    }

    /// §5.4, §5.7: the sheets' words come from the core, the same in both
    /// apps.
    func testTheSheetsSayWhatTheDocSays() {
        let copy = reportSheetCopy(relayUrl: relay, subject: .person(nickname: "Mika"))
        XCTAssertEqual(copy.title, "Report Mika")
        XCTAssertEqual(copy.whereItGoes, "The operator of relay.example reviews reports.")
        XCTAssertEqual(reportCategories().map { reportCategoryLabel(category: $0) }, [
            "Sexual content", "Violence or gore", "Harassment or hate", "Spam or scam",
            "Illegal content or child safety", "Something else",
        ])
        XCTAssertEqual(communityRules().zeroTolerance, "There is no tolerance for objectionable content or abusive users.")
        XCTAssertEqual(appContact(), "info@tuhismedia.fi")
    }
}
