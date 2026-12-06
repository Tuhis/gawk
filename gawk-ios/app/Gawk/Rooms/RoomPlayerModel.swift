import Foundation
import Observation

/// A room being watched (docs/70 D19, D20; docs/67 D21): the core's
/// `RoomWatcher` for the roster, and a player per stream, at most four
/// playing at once.
@MainActor
@Observable
final class RoomPlayerModel {
    enum Layout: String, CaseIterable {
        case grid = "Grid"
        /// R83 (docs/87): every stream at its own shape. Plays like Grid.
        case fit = "Fit"
        case focus = "Focus"

        /// Grid and Fit show every stream, up to four playing.
        var showsAll: Bool { self != .focus }
    }

    /// docs/67 D21's decode budget.
    static let maxPlaying = 4

    let code: String
    /// The relay dialed: the server picked in Settings, or a link's, or
    /// the party's local relay the room switched to (R74).
    private(set) var relayUrl: String
    private(set) var insecure: Bool
    /// The relay's pins (R74; empty: the system store), for the roster
    /// session and every tile.
    private(set) var certHashes: [String]
    private(set) var nickname: String
    /// R74 (docs/76 item 43.7): on home, following offers, so the roster
    /// session and every tile say `lr=1`.
    private(set) var followOffers: Bool
    /// The party's local relay this room is watched on, when it switched.
    private(set) var localRelay: LocalRelaySwitcher.Held?
    /// R74: a fresh offer home sent on the room session.
    @ObservationIgnored var onOffer: (@MainActor (LocalRelayOffer) -> Void)?
    /// R74 (docs/76 item 43.5): the PoP never let the room in, so it went
    /// back to home; the switch leaves that PoP for the app session.
    @ObservationIgnored var onLocalRelayFailed: (@MainActor () -> Void)?
    /// Home, kept while the room is watched on a PoP, for the way back.
    @ObservationIgnored private var home: WatchModel.Endpoint?
    /// The PoP's room session sent the room: it let the room in.
    @ObservationIgnored private var joinedOnLocalRelay = false
    /// Which roster session the callbacks are for: one stopped for a
    /// switch may still have a callback on its way.
    @ObservationIgnored private var watcherGeneration = 0

    private(set) var room: RoomView?
    private(set) var reconnectAttempt: UInt32?
    /// Over for good, with the core's reason.
    private(set) var endedReason: String?

    var layout: Layout = .grid {
        didSet { reconcile() }
    }
    /// The stream Focus shows; the first one until a tap picks another.
    var focusedId: String? {
        didSet { reconcile() }
    }
    var preset: Preset = .balanced {
        didSet { engines.values.forEach { $0.setPreset(preset) } }
    }

    /// One engine per stream that has played, kept while the stream is in
    /// the room so a paused tile holds its last frame.
    private(set) var engines: [String: PlayerEngine] = [:]
    /// The streams playing, oldest swap first.
    private(set) var playing: [String] = []
    /// Each stream's shape (width ÷ height) by broadcast ID, from its decoded
    /// video (docs/87 D7). Kept here, not in the engine, so a paused or
    /// restarted stream keeps it; a move within the deadband is ignored.
    private(set) var shapes: [String: Double] = [:]

    /// The shapes in room order, 16:9 for a stream not seen yet.
    var aspects: [Double] { tiles.map { shapes[$0.broadcastId] ?? FitLayout.defaultAspect } }

    /// A stream's decoded size (docs/87 D7).
    func noteVideoSize(_ id: String, width: Int, height: Int) {
        guard width > 0, height > 0 else { return }
        let next = FitLayout.clampAspect(Double(width) / Double(height))
        if FitLayout.aspectChanged(shapes[id], next) { shapes[id] = next }
    }

    @ObservationIgnored private var watcher: RoomWatcher?
    /// R93 (docs/97): the call — voice, your camera, everyone's faces.
    let call = CallModel()
    /// Called with each new room picture, and whether it's the first.
    @ObservationIgnored var onRoom: ((_ room: RoomView, _ first: Bool) -> Void)?

    init(
        code: String, relayUrl: String, insecure: Bool, nickname: String, certHashes: [String] = [],
        followOffers: Bool = false, localRelay: LocalRelaySwitcher.Held? = nil, home: WatchModel.Endpoint? = nil
    ) {
        self.code = code
        self.relayUrl = relayUrl
        self.insecure = insecure
        self.certHashes = certHashes
        self.nickname = nickname
        self.followOffers = followOffers
        self.localRelay = localRelay
        self.home = home
    }

    var tiles: [RoomTile] { room?.tiles ?? [] }

    /// Streams, counting away ones, as the web's count does.
    var streamingCount: Int { tiles.count }

    var focused: RoomTile? {
        tiles.first { $0.broadcastId == focusedId } ?? tiles.first
    }

    func isPlaying(_ id: String) -> Bool { playing.contains(id) }

    func start() {
        guard watcher == nil else { return }
        endedReason = nil
        watcherGeneration += 1
        let listener = Listener(model: self, generation: watcherGeneration)
        watcher = RoomWatcher.start(
            relayUrl: relayUrl, code: code, nickname: nickname, insecure: insecure, listener: listener,
            certHashes: certHashes, followOffers: followOffers, call: true)
        call.attach(watcher)
        call.faceOptions = { [weak self] id, ticket in
            ViewerOptions(
                relayUrl: self?.relayUrl ?? "", broadcastId: id, preset: .lowestLatency,
                insecure: self?.insecure ?? false, certHashes: self?.certHashes ?? [], followOffers: false,
                cameraTicket: ticket)
        }
    }

    /// R74 (docs/76 item 43.3): a party's local relay answered, so the
    /// room and its streams are watched with the same code there: one
    /// reconnect, once.
    func switchTo(_ pop: LocalRelaySwitcher.Held) {
        guard localRelay == nil, watcher != nil else { return }
        home = WatchModel.Endpoint(url: relayUrl, insecure: insecure, certHashes: certHashes)
        joinedOnLocalRelay = false
        relayUrl = pop.url
        certHashes = pop.certHashes
        insecure = false
        followOffers = false
        localRelay = pop
        restart()
    }

    /// The chip's "Use … instead" (docs/76 item 43.6): back to home for
    /// this room, without `lr=1`; the switch holds the opt-out for it.
    func useHome() {
        guard localRelay != nil, let home else { return }
        goHome(home)
    }

    /// Fresh offers count only on home, while following them.
    func offered(_ offer: LocalRelayOffer) {
        if followOffers { onOffer?(offer) }
    }

    /// Leaves the room: the roster session and every player stop.
    func stop() {
        call.stop()
        watcher?.stop()
        watcher = nil
        engines.values.forEach { $0.stop() }
        engines = [:]
        playing = []
    }

    /// A tap on a tile: Focus focuses it; Grid and Fit swap a paused one in for the
    /// one that has played longest (D19). False when that changes nothing
    /// (the focused stream, a playing tile): the tap was on the video.
    @discardableResult
    func tap(_ id: String) -> Bool {
        switch layout {
        case .focus:
            guard focused?.broadcastId != id else { return false }
            focusedId = id
        case .grid, .fit:
            guard !playing.contains(id) else { return false }
            if playing.count >= Self.maxPlaying {
                pauseEngine(playing.removeFirst())
            }
            playing.append(id)
            play(id)
        }
        return true
    }

    /// People's Edit (D20): the room hears the new name.
    func setNickname(_ name: String) {
        nickname = name
        watcher?.setNickname(nickname: name)
    }

    /// People's tap on a stream: Focus on it.
    func focus(_ id: String) {
        focusedId = id
        layout = .focus
    }

    func apply(_ room: RoomView) {
        let first = self.room == nil
        self.room = room
        reconnectAttempt = nil
        if localRelay != nil { joinedOnLocalRelay = true }
        onRoom?(room, first)
        reconcile()
        call.showFaces(call.pictured(call.people(in: room)))
    }

    func reconnecting(_ attempt: UInt32) {
        reconnectAttempt = attempt
    }

    func ended(_ reason: String) {
        // R74 (docs/76 item 43.5): a PoP that never let the room in (it
        // refused the join, or never answered) sends the room back to
        // home, once. An end after it joined is the room's own.
        if localRelay != nil, !joinedOnLocalRelay, let home {
            onLocalRelayFailed?()
            goHome(home)
            return
        }
        endedReason = reason
        stop()
    }

    private func goHome(_ home: WatchModel.Endpoint) {
        localRelay = nil
        self.home = nil
        relayUrl = home.url
        insecure = home.insecure
        certHashes = home.certHashes
        // No lr=1 back home: the room just gave up on the PoP home offered
        // (or opted out of it), and home would hold its demand for an offer
        // it will not follow (item 43.7).
        followOffers = false
        restart()
    }

    /// The roster session and every playing stream again, on the current
    /// relay: one reconnect. The roster on screen stays until the new one.
    private func restart() {
        // The call belongs to the old room session (a new participant on
        // the new relay): it ends with it.
        call.stop()
        watcher?.stop()
        watcher = nil
        engines.values.forEach { $0.stop() }
        engines = [:]
        let was = playing
        start()
        for id in was { play(id) }
    }

    /// Which streams play: in Grid and Fit the ones already playing that are still
    /// here, topped up in room order to four; in Focus the focused one only.
    private func reconcile() {
        let ids = tiles.map(\.broadcastId)
        for gone in engines.keys where !ids.contains(gone) {
            engines.removeValue(forKey: gone)?.stop()
        }
        for gone in shapes.keys where !ids.contains(gone) {
            shapes.removeValue(forKey: gone)
        }
        let want: [String]
        switch layout {
        case .focus:
            want = focused.map { [$0.broadcastId] } ?? []
        case .grid, .fit:
            var kept = playing.filter(ids.contains)
            for id in ids where kept.count < Self.maxPlaying && !kept.contains(id) {
                kept.append(id)
            }
            want = kept
        }
        for id in playing where !want.contains(id) { pauseEngine(id) }
        for id in want where !playing.contains(id) { play(id) }
        playing = want
    }

    private func play(_ id: String) {
        if let engine = engines[id] {
            engine.start(options(id))
            return
        }
        // A tile's own state is the roster's (live or away), so the
        // player's only event a tile uses is its video size (Fit).
        let engine = PlayerEngine { [weak self] event in
            guard case .videoSize(let width, let height) = event else { return }
            Task { @MainActor in self?.noteVideoSize(id, width: width, height: height) }
        }
        engines[id] = engine
        engine.start(options(id))
    }

    private func pauseEngine(_ id: String) {
        engines[id]?.pause()
    }

    private func options(_ id: String) -> ViewerOptions {
        ViewerOptions(
            relayUrl: relayUrl, broadcastId: id, preset: preset, insecure: insecure, certHashes: certHashes,
            followOffers: followOffers)
    }

    /// The core's roster callbacks, hopping to the main actor. A roster
    /// session stopped for a switch is not the model's any more: its late
    /// callbacks are dropped.
    private final class Listener: RoomListener, @unchecked Sendable {
        private weak var model: RoomPlayerModel?
        private let generation: Int

        @MainActor init(model: RoomPlayerModel, generation: Int) {
            self.model = model
            self.generation = generation
        }

        func onRoom(room: RoomView) {
            let gen = generation
            Task { @MainActor [weak model] in
                guard let model, model.watcherGeneration == gen else { return }
                model.apply(room)
            }
        }

        func onReconnecting(attempt: UInt32) {
            let gen = generation
            Task { @MainActor [weak model] in
                guard let model, model.watcherGeneration == gen else { return }
                model.reconnecting(attempt)
            }
        }

        func onEnded(reason: String) {
            let gen = generation
            Task { @MainActor [weak model] in
                guard let model, model.watcherGeneration == gen else { return }
                model.ended(reason)
            }
        }

        func onLocalRelayOffer(offer: LocalRelayOffer) {
            let gen = generation
            Task { @MainActor [weak model] in
                guard let model, model.watcherGeneration == gen else { return }
                model.offered(offer)
            }
        }

        func onVoice(status: VoiceStatus) {
            let gen = generation
            Task { @MainActor [weak model] in
                guard let model, model.watcherGeneration == gen else { return }
                model.call.voiceChanged(status)
            }
        }

        func onCameraViewTicket(ticketHex: String, freshSession: Bool) {
            let gen = generation
            Task { @MainActor [weak model] in
                guard let model, model.watcherGeneration == gen else { return }
                model.call.viewTicketChanged(ticketHex, freshSession: freshSession)
            }
        }

        func onCamera(status: CameraStatus) {
            let gen = generation
            Task { @MainActor [weak model] in
                guard let model, model.watcherGeneration == gen else { return }
                model.call.cameraChanged(status)
            }
        }
    }
}
