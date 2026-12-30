import Foundation

/// What a typed code turned out to be (docs/70 D4).
enum JoinTarget: Equatable {
    case room
    /// Not a room: the player, which says "Streamer offline" if it's
    /// nothing at all.
    case broadcast
}

/// A room session dialed only to ask whether `code` is a room.
@MainActor
protocol RoomProbe: AnyObject {
    func stop()
}

/// Starts a probe for `code` and calls `answer` once with what it learnt:
/// `true` for a room state, `false` for a refusal or an end.
typealias RoomProbeStarter = @MainActor (_ code: String, _ answer: @escaping @MainActor (Bool) -> Void) -> RoomProbe

/// The web's `#/join` (`JoinResolver.tsx`), for the Watch code box (docs/70
/// D4, K7): a room session is the probe. A room state means a room; a
/// refusal or an end means it isn't one; neither within the guard means the
/// player too. The probe is stopped before the answer is returned, and the
/// screen it leads to opens its own session.
@MainActor
enum JoinResolver {
    nonisolated static let guardTime: Duration = .seconds(8)

    static func resolve(
        code: String, guardTime: Duration = guardTime, start: RoomProbeStarter
    ) async -> JoinTarget {
        let state = State()
        return await withCheckedContinuation { continuation in
            state.continuation = continuation
            state.probe = start(code) { isRoom in state.finish(isRoom ? .room : .broadcast) }
            // An answer from inside `start` came before the probe was kept.
            if state.done { state.probe?.stop() }
            state.timer = Task {
                try? await Task.sleep(for: guardTime)
                state.finish(.broadcast)
            }
        }
    }

    @MainActor
    private final class State {
        var continuation: CheckedContinuation<JoinTarget, Never>?
        var probe: RoomProbe?
        var timer: Task<Void, Never>?
        var done = false

        func finish(_ target: JoinTarget) {
            guard !done else { return }
            done = true
            timer?.cancel()
            probe?.stop()
            continuation?.resume(returning: target)
            continuation = nil
        }
    }
}

/// The probe the app uses: the core's `RoomWatcher`, joined with no
/// nickname as the web's is, and beside it a peek (R97, docs/100 D2): a
/// call that asks refuses a code-only join with 403, but its peek still
/// answers, so its code opens the room (and its lobby) rather than the
/// player. Either one saying "room" decides; "not a room" needs both.
@MainActor
final class CoreRoomProbe: RoomProbe {
    private var watcher: RoomWatcher?
    private var peeker: RoomPeeker?

    init(
        relay: String, code: String, insecure: Bool, certHashes: [String] = [],
        answer: @escaping @MainActor (Bool) -> Void
    ) {
        let both = ProbeVerdict(answer: answer)
        watcher = RoomWatcher.start(
            relayUrl: relay, code: code, nickname: "", insecure: insecure,
            listener: ProbeListener(answer: { both.joined($0) }), certHashes: certHashes)
        peeker = RoomPeeker.start(
            relayUrl: relay, code: code, insecure: insecure, listener: ProbePeekListener(answer: { both.peeked($0) }),
            certHashes: certHashes)
    }

    func stop() {
        watcher?.stop()
        watcher = nil
        peeker?.stop()
        peeker = nil
    }

    static func starter(relay: String, insecure: Bool, certHashes: [String] = []) -> RoomProbeStarter {
        { code, answer in
            CoreRoomProbe(relay: relay, code: code, insecure: insecure, certHashes: certHashes, answer: answer)
        }
    }
}

/// The probe's two answers made one: the first "room" wins; "not a room"
/// once the join and the peek both said so.
@MainActor
final class ProbeVerdict {
    private let answer: @MainActor (Bool) -> Void
    private var joinedNo = false
    private var peekedNo = false
    private var done = false

    init(answer: @escaping @MainActor (Bool) -> Void) {
        self.answer = answer
    }

    func joined(_ isRoom: Bool) {
        if isRoom { return finish(true) }
        joinedNo = true
        if peekedNo { finish(false) }
    }

    func peeked(_ isRoom: Bool) {
        if isRoom { return finish(true) }
        peekedNo = true
        if joinedNo { finish(false) }
    }

    private func finish(_ isRoom: Bool) {
        guard !done else { return }
        done = true
        answer(isRoom)
    }
}

/// The peek's side of the probe: any record is a room (an ended one too:
/// the room screen says so); a peek with nothing is not.
private final class ProbePeekListener: PeekListener, @unchecked Sendable {
    private let answer: @MainActor (Bool) -> Void

    init(answer: @escaping @MainActor (Bool) -> Void) {
        self.answer = answer
    }

    func onPeek(peek: PeekInfo) {
        Task { @MainActor [answer] in answer(true) }
    }

    func onClosed(end: PeekEnd) {
        Task { @MainActor [answer] in answer(end != .unavailable) }
    }
}

/// The watcher's callbacks, on the room's thread, hopping to the main actor.
private final class ProbeListener: RoomListener, @unchecked Sendable {
    private let answer: @MainActor (Bool) -> Void

    init(answer: @escaping @MainActor (Bool) -> Void) {
        self.answer = answer
    }

    func onRoom(room: RoomView) {
        Task { @MainActor [answer] in answer(true) }
    }

    func onReconnecting(attempt: UInt32) {}

    func onEnded(reason: String) {
        Task { @MainActor [answer] in answer(false) }
    }

    /// The probe follows no offer (it is started without `followOffers`).
    func onLocalRelayOffer(offer: LocalRelayOffer) {}

    /// The probe joins no call (it is started without `call`).
    func onVoice(status: VoiceStatus) {}
    func onCameraViewTicket(ticketHex: String, freshSession: Bool) {}
    func onCamera(status: CameraStatus) {}

    /// R97: the probe asks for no Ask to join; it can only be removed,
    /// which ends it like any other end.
    func onKnockAnswered(answer: KnockAnswered) {}
    func onPass(passHex: String) {}
    func onRemoved() {}
    func onAskRefused(action: AskAction, gone: Bool) {}
}
