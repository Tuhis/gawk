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

    /// The room's code; empty while a call this player started is minted
    /// (docs/95 D2), then the code the relay gave it.
    private(set) var code: String
    /// docs/95 D2: this player starts a call — `/room/new?call=1` — on its
    /// first start; every later start joins the code it got.
    private(set) var mintCall: Bool
    /// The relay's publish secret, which a call's mint presents (D3 b).
    @ObservationIgnored private let publishSecret: String
    /// The creator grant of a call this player started, so Rejoin is the
    /// creator again (docs/95 §5.10).
    private(set) var creatorToken = ""
    /// R97 (docs/100 D4, D26): the room's grants this player joins with —
    /// an Ask to join pass (from a Let in, or kept from an earlier join)
    /// and a static room's attach key, which walks in and makes you one of
    /// its keepers. Credentials: never logged.
    @ObservationIgnored private(set) var passHex: String
    @ObservationIgnored let attachKey: String
    /// R97 (docs/100 D1, D15): this player's call mint asked for Ask to
    /// join, so the invite card says what the relay made of it.
    let askRequested: Bool
    /// The pass this player was started with: a refusal before any room
    /// means it is spent (a new open period, a removal).
    @ObservationIgnored private let startedWithPass: Bool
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
    /// R94 (docs/98): the call — voice, your camera, everyone's faces.
    let call = CallModel()
    /// Called with each new room picture, and whether it's the first.
    @ObservationIgnored var onRoom: ((_ room: RoomView, _ first: Bool) -> Void)?

    // MARK: Report and block (R100, docs/103)

    /// D18 for a room picture, from the core's matching (`Safety`); the
    /// screen sets it. Unset, nothing is hidden.
    @ObservationIgnored var blocker: ((RoomView) -> RoomBlocks)?
    /// The room as the relay last sent it; `room` is it with the blocked
    /// streams, cameras and voices taken out.
    @ObservationIgnored private(set) var rawRoom: RoomView?
    /// `rawRoom`'s snapshot, for a report's send off the main actor.
    @ObservationIgnored let currentSnapshot = CurrentSnapshot()
    /// What D18 hides here now.
    private(set) var blocks = RoomBlocks(streams: [], cameras: [], people: [], voiceSessions: [])
    /// The Report and Block sheets over the room player (a tile's or a
    /// face's menu sets them).
    var reporting: ReportRequest?
    var blocking: BlockRequest?

    init(
        code: String, relayUrl: String, insecure: Bool, nickname: String, certHashes: [String] = [],
        followOffers: Bool = false, localRelay: LocalRelaySwitcher.Held? = nil, home: WatchModel.Endpoint? = nil,
        mintCall: Bool = false, publishSecret: String = "", creatorToken: String = "",
        passHex: String = "", attachKey: String = "", askRequested: Bool = false
    ) {
        self.code = code
        self.mintCall = mintCall
        self.publishSecret = publishSecret
        self.creatorToken = creatorToken
        self.passHex = passHex
        self.attachKey = attachKey
        self.askRequested = mintCall && askRequested
        self.startedWithPass = !passHex.isEmpty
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
            relayUrl: relayUrl, code: mintCall ? "" : code, nickname: nickname, insecure: insecure,
            listener: listener, certHashes: certHashes, followOffers: followOffers, call: true,
            mintCall: mintCall, createSecret: "", publishSecret: mintCall ? publishSecret : "",
            creatorTokenHex: creatorToken, attachSecret: mintCall ? "" : attachKey,
            passHex: mintCall ? "" : passHex, mintAsk: mintCall && askRequested)
        call.attach(watcher)
        call.faceOptions = { [weak self] id, ticket in
            ViewerOptions(
                relayUrl: self?.relayUrl ?? "", broadcastId: id, preset: .lowestLatency,
                insecure: self?.insecure ?? false, certHashes: self?.certHashes ?? [], followOffers: false,
                cameraTicket: ticket)
        }
    }

    /// A room with a shared screen stays on home: the broadcast lives there,
    /// and attaching it presents its resume token, which a party's local
    /// relay must never receive (docs/76 §8).
    static func mayMove(share: SharePhase) -> Bool { share == .idle }

    /// R74 (docs/76 item 43.3): a party's local relay answered, so the
    /// room and its streams are watched with the same code there: one
    /// reconnect, once.
    func switchTo(_ pop: LocalRelaySwitcher.Held) {
        guard localRelay == nil, watcher != nil, Self.mayMove(share: share) else { return }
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

    /// Leaves the room: the roster session and every player stop, and a
    /// screen shared into it ends.
    func stop() {
        if share != .idle { stopShare() }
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
        if isCall, layout == .fit {
            // docs/95 D8: in a call, a tap on a screen makes it the big one.
            focusedId = id
            setScreens(.one)
            return true
        }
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

    /// People's End (docs/95 D15): the creator ends the call for everyone.
    func endRoom() {
        watcher?.endRoom()
    }

    /// People's tap on a stream: Focus on it.
    func focus(_ id: String) {
        focusedId = id
        layout = .focus
    }

    /// The server this room's blocks are kept under: home, even while it
    /// is watched on a party's local relay.
    var server: String { home?.url ?? relayUrl }

    /// D19: this room session's relay takes reports.
    var reportOffered: Bool { room?.takesReports ?? false }

    /// Sends a report about `target` on the room session (docs/103 D4).
    /// Blocking for up to ten seconds: the Report sheet runs it off the
    /// main actor.
    func reportSender(_ target: RoomReportTarget) -> @Sendable (ReportCategory, String) throws -> Void {
        let watcher = watcher
        return { category, note in
            guard let watcher else { throw ReportError.NoAnswer }
            try watcher.report(category: category, target: target, note: note)
        }
    }

    /// A block changed: the room is shown again through the new blocks.
    func blocksChanged() {
        guard let raw = rawRoom else { return }
        show(raw)
        reconcile()
        call.showFaces(call.pictured(call.people(in: room ?? raw)))
    }

    /// `raw` with what D18 hides taken out: the blocked streams (never
    /// subscribed), cameras (never dialled) and voices (muted on this
    /// device too), and the stream owners of blocked people. People keeps
    /// everyone: it shows a blocked person as one collapsed row.
    nonisolated static func hiding(_ b: RoomBlocks, in raw: RoomView) -> RoomView {
        guard !(b.streams.isEmpty && b.cameras.isEmpty && b.people.isEmpty && b.voiceSessions.isEmpty) else {
            return raw
        }
        var r = raw
        r.tiles = raw.tiles.filter { !b.streams.contains($0.broadcastId) }
        r.cameras = raw.cameras.filter { !b.cameras.contains($0.broadcastId) && !b.people.contains($0.participantId) }
        r.voice = raw.voice.filter { !b.voiceSessions.contains($0.session) }
        r.streamOwners = raw.streamOwners.filter {
            !b.people.contains($0.participantId) && !b.streams.contains($0.broadcastId)
        }
        return r
    }

    private func show(_ raw: RoomView) {
        let b = blocker?(raw) ?? RoomBlocks(streams: [], cameras: [], people: [], voiceSessions: [])
        if b != blocks { blocks = b }
        let hidden = Set(b.people)
        if call.hiddenPeople != hidden { call.hiddenPeople = hidden }
        if call.reportOffered != raw.takesReports { call.reportOffered = raw.takesReports }
        watcher?.voiceSetBlocked(sessions: b.voiceSessions)
        room = Self.hiding(b, in: raw)
    }

    func apply(_ room: RoomView) {
        let first = self.room == nil
        if !room.code.isEmpty, room.code != code {
            // docs/95 D2: the call this player started has its code; every
            // later start (a reconnect of the model, Rejoin) joins it.
            code = room.code
        }
        if !room.code.isEmpty { mintCall = false }
        if !room.creatorTokenHex.isEmpty { creatorToken = room.creatorTokenHex }
        rawRoom = room
        currentSnapshot.set(room.snapshotId)
        show(room)
        reconnectAttempt = nil
        if localRelay != nil { joinedOnLocalRelay = true }
        knocksChanged(room.knocks)
        onRoom?(room, first)
        applyCallLayout()
        reconcile()
        let shown = self.room ?? room
        call.showFaces(call.pictured(call.people(in: shown)))
        call.roomChanged(shown)
    }

    // MARK: Ask to join (R97, docs/100 §5.4–§5.6)

    /// A keeper removed you (D13); `endedReason` follows.
    private(set) var removed = false
    /// Joined with a pass that the relay refused before any room: it is
    /// spent, and the screen asks again.
    private(set) var passRefused = false
    /// The line under the prompt and People's Waiting list for a few
    /// seconds: who answered a knock, or why a command was refused.
    private(set) var askNote: String?
    /// Knocks this player answered, hidden until the queue drops them.
    private(set) var answering: Set<UInt16> = []
    @ObservationIgnored private var tracker = KnockTracker()
    @ObservationIgnored private var noteGeneration = 0
    /// A pass arrived (the room grant a later join presents): the screen
    /// keeps it for this relay and room.
    @ObservationIgnored var onPass: ((String) -> Void)?
    /// Plays the chime; tests count it instead.
    @ObservationIgnored var chime: () -> Void = { KnockChime.play() }

    /// Who waits to be let in, oldest first, without the ones this player
    /// just answered.
    var waiting: [Knocker] {
        (room?.knocks ?? []).filter { !answering.contains($0.knockId) }
    }

    /// D16: one chime when a knock ID first appears, not while deafened.
    private func knocksChanged(_ knocks: [Knocker]) {
        answering.formIntersection(knocks.map(\.knockId))
        let new = tracker.arrived(knocks)
        if !new.isEmpty, !call.voice.deafened { chime() }
    }

    /// Let in (0: everyone waiting). The first answer wins (D5).
    func letIn(_ knockId: UInt16) {
        if knockId == 0 {
            answering.formUnion(waiting.map(\.knockId))
        } else {
            answering.insert(knockId)
        }
        watcher?.knockAdmit(knockId: knockId)
    }

    func decline(_ knockId: UInt16) {
        answering.insert(knockId)
        watcher?.knockDecline(knockId: knockId)
    }

    /// The keepers' switch (D12, D26). Off lets in everyone waiting.
    func setAskToJoin(_ on: Bool) {
        watcher?.setAskToJoin(on: on)
    }

    /// A keeper's Remove from call (D13).
    func remove(_ participantId: UInt16) {
        watcher?.removeParticipant(participantId: participantId)
    }

    func knockAnswered(_ answer: KnockAnswered) {
        if let line = CallCopy.knockAnswerLine(answer) { note(line) }
    }

    func passArrived(_ pass: String) {
        passHex = pass
        onPass?(pass)
    }

    func wasRemoved() {
        removed = true
        passHex = ""
    }

    func askRefused(_ action: AskAction, gone: Bool) {
        // Gone: someone else answered first. The queue says the rest.
        guard !gone else { return }
        answering = []
        note(CallCopy.askRefused(action))
    }

    private func note(_ line: String) {
        askNote = line
        noteGeneration += 1
        let gen = noteGeneration
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(4))
            guard let self, self.noteGeneration == gen else { return }
            self.askNote = nil
        }
    }

    // MARK: The call's stage (docs/95 D8)

    /// A room with cameras is a call: its stage arranges itself.
    var isCall: Bool { room?.camerasCapable == true }

    /// The room view's portrait phone with two or more screens: one screen
    /// at a time, tabs, faces below (board S3).
    var phoneTabs = false {
        didSet { if phoneTabs != oldValue { applyCallLayout() } }
    }

    /// docs/95 D8: no layout to pick in a call. Focus with fewer than two
    /// screens, and on the phone's tabs page; else the remembered choice,
    /// All screens (Fit) or One big (Focus).
    func applyCallLayout() {
        guard isCall else { return }
        let next: Layout = tiles.count >= 2 && !phoneTabs && call.screens == .all ? .fit : .focus
        if layout != next { layout = next }
    }

    func setScreens(_ choice: ScreensChoice) {
        call.screens = choice
        applyCallLayout()
    }

    // MARK: Share screen (docs/93 D18 as docs/95 D10 has it)

    enum SharePhase: Equatable {
        case idle, starting, sharing, stopping
    }

    private(set) var share: SharePhase = .idle
    /// Why the last share did not start or ended early.
    private(set) var shareError: String?
    /// The broadcast this player shares, once the relay named it.
    private(set) var sharedId: String?
    @ObservationIgnored private weak var shareSession: BroadcastSession?
    @ObservationIgnored private weak var shareCapture: Capture?

    /// Whether this room can take a share from here: it is on the server
    /// picked in Settings, where the Broadcast tab's broadcast goes.
    func canShare(settingsRelay: String) -> Bool {
        localRelay == nil && relayUrl == settingsRelay
    }

    /// The call bar's Share screen: the Broadcast tab's own capture and
    /// publish session, with no room of its own; this room's session
    /// attaches it once the relay named it. The call goes on.
    func startShare(session: BroadcastSession, capture: Capture, settings: AppSettings) {
        guard share == .idle, watcher != nil else { return }
        shareError = nil
        if session.isActive {
            shareError = CallCopy.shareBusy
            return
        }
        guard canShare(settingsRelay: settings.relayURL) else {
            shareError = CallCopy.shareOtherServer
            return
        }
        session.clearPendingRoom()
        session.onIdentity = { [weak self] id, token in self?.shared(id, token: token) }
        shareSession = session
        shareCapture = capture
        share = .starting
        capture.start(session: session, settings: settings)
    }

    /// The relay named the broadcast (on every start and resume): attach it.
    private func shared(_ id: String, token: String) {
        guard share == .starting || share == .sharing else { return }
        sharedId = id
        share = .sharing
        watcher?.shareAttach(broadcastId: id, resumeTokenHex: token)
    }

    /// Stop sharing: the room lets go of it and the broadcast ends; the
    /// room, voice and camera stay.
    func stopShare() {
        guard share != .idle else { return }
        share = .stopping
        watcher?.shareDetach()
        if let session = shareSession, let capture = shareCapture {
            capture.end(session)
        }
    }

    /// The broadcast is over (Stop sharing, the Live Activity, iOS's own
    /// stop, or a failure).
    func shareEnded(failure: String?) {
        guard share != .idle else { return }
        if share != .stopping, let failure, !failure.isEmpty {
            shareError = "\(CallCopy.shareFailed): \(failure)"
        }
        watcher?.shareDetach()
        shareSession?.onIdentity = nil
        share = .idle
        sharedId = nil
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
        // R97: a pass refused before any room is spent (a new open period,
        // or a removal): the screen forgets it and asks again.
        if room == nil, startedWithPass, !removed { passRefused = true }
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

        func onKnockAnswered(answer: KnockAnswered) {
            let gen = generation
            Task { @MainActor [weak model] in
                guard let model, model.watcherGeneration == gen else { return }
                model.knockAnswered(answer)
            }
        }

        func onPass(passHex: String) {
            let gen = generation
            Task { @MainActor [weak model] in
                guard let model, model.watcherGeneration == gen else { return }
                model.passArrived(passHex)
            }
        }

        func onRemoved() {
            let gen = generation
            Task { @MainActor [weak model] in
                guard let model, model.watcherGeneration == gen else { return }
                model.wasRemoved()
            }
        }

        func onAskRefused(action: AskAction, gone: Bool) {
            let gen = generation
            Task { @MainActor [weak model] in
                guard let model, model.watcherGeneration == gen else { return }
                model.askRefused(action, gone: gone)
            }
        }
    }
}
