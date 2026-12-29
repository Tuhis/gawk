import Foundation
import Observation

/// Report, block and the community rules (R100, docs/103 §5.4–§5.8): the
/// core's `SafetyStore` (blocks and the rules' acceptance, on this device
/// only), what Settings › Blocked lists, and the agreement asked before the
/// first watch, room, call or broadcast (D20).
@MainActor
@Observable
final class Safety {
    @ObservationIgnored let store: SafetyStore
    /// Every block, grouped by server, newest first (Settings › Blocked).
    private(set) var blocks: [BlockEntry] = []
    /// D20: the rules sheet is up, waiting for Agree or Not now.
    var agreementShown = false
    /// What Agree goes on to do.
    @ObservationIgnored private var afterAgreeing: (() -> Void)?

    init(store: SafetyStore = Safety.openStore()) {
        self.store = store
        blocks = store.blocks()
    }

    /// The store's file, beside the app's other data.
    nonisolated static var storeURL: URL {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        return dir.appendingPathComponent("safety.json")
    }

    static func openStore() -> SafetyStore {
        SafetyStore.open(path: storeURL.path)
    }

    // MARK: The agreement (D20)

    /// Runs `action` now when this version of the rules is agreed to;
    /// otherwise shows the rules first, and Agree runs it.
    func gate(_ action: @escaping () -> Void) {
        if store.needsRulesAgreement() {
            afterAgreeing = action
            agreementShown = true
        } else {
            action()
        }
    }

    func agree() {
        store.acceptRules()
        agreementShown = false
        let next = afterAgreeing
        afterAgreeing = nil
        next?()
    }

    /// Not now: back to where the user was, nothing opened.
    func notNow() {
        afterAgreeing = nil
        agreementShown = false
    }

    // MARK: Blocks (D17, D18)

    func blockStream(relay: String, broadcastId: String, label: String, roomCode: String = "") {
        _ = store.blockStream(relayUrl: relay, broadcastId: broadcastId, label: label, roomCode: roomCode)
        blocks = store.blocks()
    }

    func blockPerson(relay: String, room: RoomView, participantId: UInt16) {
        _ = store.blockPerson(relayUrl: relay, room: room, participantId: participantId)
        blocks = store.blocks()
    }

    func blockVoiceUser(relay: String, roomCode: String, session: UInt32, name: String) {
        _ = store.blockVoiceUser(relayUrl: relay, roomCode: roomCode, session: session, name: name)
        blocks = store.blocks()
    }

    func unblock(_ id: String) {
        store.unblock(id: id)
        blocks = store.blocks()
    }

    /// D18 for a room. Reads `blocks` so a view or model that asks is
    /// redrawn when a block changes.
    func roomBlocks(relay: String, room: RoomView) -> RoomBlocks {
        _ = blocks
        let out = store.roomBlocks(relayUrl: relay, room: room)
        // The core may have moved a block to a renamed person's new name
        // (docs/103 D17): Settings › Blocked shows it.
        let now = store.blocks()
        if now != blocks { blocks = now }
        return out
    }

    func isStreamBlocked(relay: String, broadcastId: String) -> Bool {
        _ = blocks
        return store.isStreamBlocked(relayUrl: relay, broadcastId: broadcastId)
    }

    /// Unblocks everything that hides a standalone stream (its card's
    /// Unblock).
    func unblockStream(relay: String, broadcastId: String) {
        for b in store.blocksForStream(relayUrl: relay, broadcastId: broadcastId) { store.unblock(id: b.id) }
        blocks = store.blocks()
    }

    /// The block that hides `participantId` in `room` (the collapsed row's
    /// Unblock).
    func block(for participantId: UInt16, relay: String, room: RoomView) -> BlockEntry? {
        _ = blocks
        return store.blockForPerson(relayUrl: relay, room: room, participantId: participantId)
    }

    /// The Blocked list's sections: each server's blocks under its host.
    var blocksByServer: [(server: String, entries: [BlockEntry])] {
        var out: [(server: String, entries: [BlockEntry])] = []
        for b in blocks {
            if let i = out.firstIndex(where: { $0.server == b.server }) {
                out[i].entries.append(b)
            } else {
                out.append((b.server, [b]))
            }
        }
        return out
    }

    #if DEBUG
    /// UI tests (docs/67 D26): `-gawkReset` starts with no blocks and no
    /// agreement; `-gawkAgreed` agrees to this version of the rules, as the
    /// suites that test something else start; `-gawkRulesAccepted <n>`
    /// records an older version, as after an update that moved it.
    nonisolated static func applyLaunchArguments(_ args: [String]) {
        let url = storeURL
        if args.contains("-gawkReset") { try? FileManager.default.removeItem(at: url) }
        if let i = args.firstIndex(of: "-gawkRulesAccepted"), i + 1 < args.count, let v = Int(args[i + 1]) {
            try? FileManager.default.createDirectory(
                at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? Data("{\"rulesAccepted\": \(v)}".utf8).write(to: url)
        }
    }

    func applyAgreedArgument(_ args: [String]) {
        if args.contains("-gawkAgreed") { store.acceptRules() }
    }
    #endif
}
